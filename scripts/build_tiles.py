# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "mapbox-vector-tile>=2.1", "numpy", "pandas", "pyarrow"]
# ///
"""Build vector tiles of the buildings for the viewer.

Inputs:
  data/derived/buildings.parquet  footprints with lidar heights, register data and
                                  the municipality's building data
                                  (scripts/build_buildings.py)
  data/derived/roof_shapes.parquet   roof levels, tidied (scripts/build_roof_shapes.py)
  data/derived/roof_methods.parquet  how each building's roof was treated
  data/derived/mesh_buildings.parquet  which buildings the viewer draws from the city
                                       model instead (scripts/build_mesh.py)

Output, as uncompressed Mapbox Vector Tiles:
  public/tiles/buildings/{z}/{x}/{y}.pbf  layer "buildings", zooms 11 to 14
  public/tiles/roofs/15/{x}/{y}.pbf       layer "roofs", shown from zoom 15
  public/tiles/buildings/metadata.json    bounds and zoom ranges, read by the viewer

Run with:  uv run scripts/build_tiles.py
"""

import json

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from common import DERIVED
from tiles import TILES, write_tiles

MAX_ZOOM = 14  # the viewer overzooms beyond this (about 0.34 m per tile unit here)
# Smallest footprint kept at each zoom, in m2. Small sheds are dropped when zoomed out.
MIN_AREA = {11: 400, 12: 120, 13: 30, 14: 0}
ROOF_ZOOM = 15  # roof parts are only worth drawing close up

# Tile property -> column of buildings.parquet. Short names keep the tiles small.
INTEGERS = {"year": "year", "use": "use", "floors": "floors", "save": "save", "dw": "dwellings"}
DECIMALS = {"db": "noise", "dbn": "noise_night"}
FLAGS = {"listed": "listed", "green": "green"}
TEXTS = {"name": "name", "architect": "architect"}
COLOUR_KEYS = ["year", "save", "listed", "green", "db", "rm"]  # copied onto roof parts


def load_buildings(roofs: gpd.GeoDataFrame, meshed: set):
    buildings = gpd.read_parquet(DERIVED / "buildings.parquet")
    method = pd.read_parquet(DERIVED / "roof_methods.parquet")["method"].to_dict()
    # Where a building has roof parts, its footprint is drawn only up to their base.
    body_height = roofs.groupby("id")["base"].first().to_dict()
    lon_lat_bounds = [round(float(v), 5) for v in buildings.to_crs(4326).total_bounds]
    geoms = shapely.make_valid(buildings.to_crs(3857).geometry.values)

    props = []
    for i, row in enumerate(buildings.itertuples(index=False)):
        # Absent values are left out of the tile; the viewer treats them as unknown.
        p = {"id": i, "osm": row.osm_id, "h": float(row.h), "hb": float(body_height.get(i, row.h)), "area": int(row.area)}
        if i in meshed:
            # Close up the viewer draws the city model's mesh in place of this footprint.
            p["mesh"], p["rm"] = 1, "model"
        elif i in method:
            p["rm"] = method[i]  # how the roof was treated: flat, inset or measured
        if row.hsrc == "estimate":
            p["est"] = 1
        else:
            p["h50"], p["hmax"] = float(row.h50), float(row.hmax)
        for key, column in INTEGERS.items():
            value = getattr(row, column)
            if pd.notna(value):
                p[key] = int(value)
        for key, column in DECIMALS.items():
            value = getattr(row, column)
            if pd.notna(value):
                p[key] = float(value)
        for key, column in FLAGS.items():
            if getattr(row, column):
                p[key] = 1
        for key, column in TEXTS.items():
            value = getattr(row, column)
            if isinstance(value, str):
                p[key] = value
        props.append(p)
    return geoms, props, lon_lat_bounds


def load_roofs(roofs: gpd.GeoDataFrame, buildings: list[dict]):
    geoms = shapely.make_valid(roofs.to_crs(3857).geometry.values)
    # make_valid can return lines and points next to the polygons; keep the polygons.
    geoms = np.array([shapely.union_all([p for p in shapely.get_parts(g) if p.geom_type == "Polygon"]) for g in geoms])
    props = []
    for row in roofs.itertuples(index=False):
        # The id and the values used for colouring repeat the building's, so parts
        # hover and colour with it.
        building = buildings[row.id]
        p = {"id": int(row.id), "h": float(row.top), "b": float(row.base)}
        p |= {key: building[key] for key in COLOUR_KEYS if key in building}
        props.append(p)
    return geoms, props


def build() -> None:
    check = pd.read_parquet(DERIVED / "mesh_buildings.parquet")
    meshed = set(check.index[check["agrees"]])
    roofs = gpd.read_parquet(DERIVED / "roof_shapes.parquet")
    roofs = roofs[~roofs["id"].isin(meshed)].reset_index(drop=True)
    geoms, props, lon_lat_bounds = load_buildings(roofs, meshed)
    bounds = shapely.total_bounds(geoms)
    print(f"{len(geoms)} buildings, {len(meshed)} of them drawn from the city model; {len(roofs)} roof levels on the rest")

    write_tiles("buildings", geoms, props, MIN_AREA, bounds, areas=np.array([p["area"] for p in props]))
    write_tiles("roofs", *load_roofs(roofs, props), {ROOF_ZOOM: 0}, bounds)

    (TILES / "buildings" / "metadata.json").write_text(
        json.dumps(
            {
                "layer": "buildings",
                "minzoom": min(MIN_AREA),
                "maxzoom": MAX_ZOOM,
                "roofs": {"layer": "roofs", "zoom": ROOF_ZOOM},
                "bounds": lon_lat_bounds,
                "buildings": len(geoms),
            },
            indent=2,
        )
        + "\n"
    )


if __name__ == "__main__":
    build()
