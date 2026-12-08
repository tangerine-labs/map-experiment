# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["shapely>=2.0", "pyproj>=3.6", "mapbox-vector-tile>=2.1", "numpy"]
# ///
"""Build vector tiles of Copenhagen buildings with lidar-derived heights.

Input (downloaded to data/raw on first run):
  Copenhagen Building LiDAR Metrics, https://github.com/greyscalar/copenhagen-building-lidar-metrics
  - copenhagen.zip -> copenhagen.gpkg  INSPIRE building footprints, EPSG:25832
  - building_metrics_copenhagen.csv    per-building heights from the DHM point cloud

Output:
  public/tiles/buildings/{z}/{x}/{y}.pbf  uncompressed Mapbox Vector Tiles, layer "buildings"
  public/tiles/buildings/metadata.json    bounds and zoom range, read by the viewer

Run with:  uv run scripts/build_tiles.py
"""

import csv
import json
import math
import shutil
import sqlite3
import struct
import urllib.request
import zipfile
from pathlib import Path

import mapbox_vector_tile
import numpy as np
import shapely
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "public" / "tiles" / "buildings"
SOURCE = "https://raw.githubusercontent.com/greyscalar/copenhagen-building-lidar-metrics/main/"
FILES = ["building_metrics_copenhagen.csv", "copenhagen.zip"]

LAYER = "buildings"
EXTENT = 4096
BUFFER = 64  # tile units; keeps cut edges outside the tile so no walls are drawn on seams
MAX_ZOOM = 14  # the viewer overzooms beyond this (about 0.34 m per tile unit here)
# Smallest footprint kept at each zoom, in m2. Small sheds are dropped when zoomed out.
MIN_AREA = {11: 400, 12: 120, 13: 30, 14: 0}
WORLD = 20037508.342789244  # half the Web Mercator world width, in metres


def fetch_inputs() -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    for name in FILES:
        target = RAW / name
        if not target.exists():
            print(f"downloading {name}")
            urllib.request.urlretrieve(SOURCE + name, target)
    if not (RAW / "copenhagen.gpkg").exists():
        with zipfile.ZipFile(RAW / "copenhagen.zip") as archive:
            archive.extract("copenhagen.gpkg", RAW)


def gpkg_to_wkb(blob: bytes) -> bytes:
    """Strip the GeoPackage binary header, leaving standard WKB."""
    envelope = (blob[3] >> 1) & 7
    return blob[8 + {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[envelope]:]


def load_buildings():
    with open(RAW / "building_metrics_copenhagen.csv", newline="") as handle:
        metrics = {int(row["id"]): row for row in csv.DictReader(handle)}

    db = sqlite3.connect(f"file:{RAW / 'copenhagen.gpkg'}?mode=ro", uri=True)
    ids, blobs = [], []
    for building_id, blob in db.execute("select id, geom from building"):
        if building_id in metrics:
            ids.append(building_id)
            blobs.append(gpkg_to_wkb(blob))
    geoms = shapely.from_wkb(blobs)

    to_mercator = Transformer.from_crs(25832, 3857, always_xy=True)
    to_lonlat = Transformer.from_crs(25832, 4326, always_xy=True)

    def project(transformer):
        return lambda xy: np.column_stack(transformer.transform(xy[:, 0], xy[:, 1]))

    lon_lat_bounds = shapely.total_bounds(shapely.transform(geoms, project(to_lonlat)))
    geoms = shapely.make_valid(shapely.transform(geoms, project(to_mercator)))

    props = []
    for building_id in ids:
        row = metrics[building_id]
        props.append(
            {
                "id": building_id,
                "h": round(float(row["decision_height"]), 1),
                "hmax": round(float(row["max_height"]), 1),
                "h50": round(float(row["p50_height"]), 1),
                "slope": round(float(row["roof_slope_deg"])),
                "area": round(float(row["area_m2"])),
                "pts": int(row["n_points"]),
            }
        )
    return geoms, props, [round(float(v), 5) for v in lon_lat_bounds]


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
    fetch_inputs()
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
