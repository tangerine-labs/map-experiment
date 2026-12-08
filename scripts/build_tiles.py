# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "mapbox-vector-tile>=2.1", "numpy", "pandas", "pyarrow"]
# ///
"""Build vector tiles of the buildings for the viewer.

Input:
  data/derived/buildings.parquet  footprints with lidar heights and register data
                                  (scripts/build_buildings.py)

Output:
  public/tiles/buildings/{z}/{x}/{y}.pbf  uncompressed Mapbox Vector Tiles, layer "buildings"
  public/tiles/buildings/metadata.json    bounds and zoom range, read by the viewer

Run with:  uv run scripts/build_tiles.py
"""

import json
import math
import shutil

import geopandas as gpd
import mapbox_vector_tile
import numpy as np
import pandas as pd
import shapely

from common import DERIVED, ROOT

OUT = ROOT / "public" / "tiles" / "buildings"

LAYER = "buildings"
EXTENT = 4096
BUFFER = 64  # tile units; keeps cut edges outside the tile so no walls are drawn on seams
MAX_ZOOM = 14  # the viewer overzooms beyond this (about 0.34 m per tile unit here)
# Smallest footprint kept at each zoom, in m2. Small sheds are dropped when zoomed out.
MIN_AREA = {11: 400, 12: 120, 13: 30, 14: 0}
WORLD = 20037508.342789244  # half the Web Mercator world width, in metres


def load_buildings():
    buildings = gpd.read_parquet(DERIVED / "buildings.parquet")
    lon_lat_bounds = [round(float(v), 5) for v in buildings.to_crs(4326).total_bounds]
    geoms = shapely.make_valid(buildings.to_crs(3857).geometry.values)

    props = []
    for i, row in enumerate(buildings.itertuples(index=False)):
        # Absent values are left out of the tile; the viewer treats them as unknown.
        p = {"id": i, "osm": row.osm_id, "h": float(row.h), "area": int(row.area)}
        if row.hsrc == "estimate":
            p["est"] = 1
        else:
            p["h50"], p["hmax"] = float(row.h50), float(row.hmax)
        for key in ("year", "use", "floors"):
            value = getattr(row, key)
            if pd.notna(value):
                p[key] = int(value)
        for key in ("name", "architect"):
            value = getattr(row, key)
            if isinstance(value, str):
                p[key] = value
        props.append(p)
    return geoms, props, lon_lat_bounds


def tile_bounds(z: int, x: int, y: int):
    size = 2 * WORLD / 2**z
    west = -WORLD + x * size
    north = WORLD - y * size
    return west, north - size, west + size, north


def tile_range(bounds, z: int):
    size = 2 * WORLD / 2**z
    x0 = math.floor((bounds[0] + WORLD) / size)
    x1 = math.floor((bounds[2] + WORLD) / size)
    y0 = math.floor((WORLD - bounds[3]) / size)
    y1 = math.floor((WORLD - bounds[1]) / size)
    return x0, x1, y0, y1


def build() -> None:
    geoms, props, lon_lat_bounds = load_buildings()
    areas = np.array([p["area"] for p in props])
    total = shapely.total_bounds(geoms)
    print(f"{len(geoms)} buildings")

    if OUT.exists():
        shutil.rmtree(OUT)

    for z in sorted(MIN_AREA):
        keep = np.flatnonzero(areas >= MIN_AREA[z])
        tree = shapely.STRtree(geoms[keep])
        x0, x1, y0, y1 = tile_range(total, z)
        tiles = features_written = size = 0
        for x in range(x0, x1 + 1):
            (OUT / str(z) / str(x)).mkdir(parents=True, exist_ok=True)
            for y in range(y0, y1 + 1):
                west, south, east, north = tile_bounds(z, x, y)
                pad = (east - west) * BUFFER / EXTENT
                box = (west - pad, south - pad, east + pad, north + pad)
                features = []
                for i in keep[tree.query(shapely.box(*box))]:
                    clipped = shapely.clip_by_rect(geoms[i], *box)
                    if not clipped.is_empty:
                        features.append({"geometry": clipped, "properties": props[i]})
                # Every tile in the range is written, empty ones included, so the
                # viewer never requests a file that is not there.
                data = b""
                if features:
                    data = mapbox_vector_tile.encode(
                        [{"name": LAYER, "features": features}],
                        default_options={
                            "quantize_bounds": (west, south, east, north),
                            "extents": EXTENT,
                        },
                    )
                (OUT / str(z) / str(x) / f"{y}.pbf").write_bytes(data)
                tiles += 1
                features_written += len(features)
                size += len(data)
        print(f"z{z}: {tiles} tiles, {features_written} features, {size / 1e6:.1f} MB")

    (OUT / "metadata.json").write_text(
        json.dumps(
            {
                "layer": LAYER,
                "minzoom": min(MIN_AREA),
                "maxzoom": MAX_ZOOM,
                "bounds": lon_lat_bounds,
                "buildings": len(geoms),
            },
            indent=2,
        )
        + "\n"
    )


if __name__ == "__main__":
    build()
