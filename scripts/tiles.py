"""Shared by the tile scripts: cutting geometries into Mapbox Vector Tiles."""

import math
import shutil

import mapbox_vector_tile
import numpy as np
import shapely

from common import ROOT

TILES = ROOT / "public" / "tiles"

EXTENT = 4096
BUFFER = 64  # tile units; keeps cut edges outside the tile so no walls are drawn on seams
WORLD = 20037508.342789244  # half the Web Mercator world width, in metres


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


def write_tiles(layer: str, geoms, props, zooms: dict, bounds=None, areas=None) -> None:
    """Write one tile set from Web Mercator geometries.

    `zooms` maps each zoom to the smallest area (m2, as given in `areas` or else
    measured on the geometry) kept there. `bounds` is the area to cover with tiles,
    by default the extent of the geometries.
    """
    out = TILES / layer
    if out.exists():
        shutil.rmtree(out)
    geoms = np.asarray(geoms)
    if bounds is None:
        bounds = shapely.total_bounds(geoms)
    if areas is None:
        areas = shapely.area(geoms)
    for z, min_area in sorted(zooms.items()):
        keep = np.flatnonzero(areas >= min_area)
        tree = shapely.STRtree(geoms[keep])
        x0, x1, y0, y1 = tile_range(bounds, z)
        tiles = features_written = size = 0
        for x in range(x0, x1 + 1):
            (out / str(z) / str(x)).mkdir(parents=True, exist_ok=True)
            for y in range(y0, y1 + 1):
                west, south, east, north = tile_bounds(z, x, y)
                pad = (east - west) * BUFFER / EXTENT
                box = (west - pad, south - pad, east + pad, north + pad)
                features = []
                for i in keep[tree.query(shapely.box(*box))]:
                    clipped = shapely.clip_by_rect(geoms[i], *box)
                    if clipped.geom_type == "GeometryCollection":
                        # Clipping can leave stray lines and points next to the polygons.
                        clipped = shapely.union_all([g for g in shapely.get_parts(clipped) if g.geom_type == "Polygon"])
                    if not clipped.is_empty:
                        features.append({"geometry": clipped, "properties": props[i]})
                # Every tile in the range is written, empty ones included, so the
                # viewer never requests a file that is not there.
                data = b""
                if features:
                    data = mapbox_vector_tile.encode(
                        [{"name": layer, "features": features}],
                        default_options={
                            "quantize_bounds": (west, south, east, north),
                            "extents": EXTENT,
                        },
                    )
                (out / str(z) / str(x) / f"{y}.pbf").write_bytes(data)
                tiles += 1
                features_written += len(features)
                size += len(data)
        print(f"{layer} z{z}: {tiles} tiles, {features_written} features, {size / 1e6:.1f} MB")
