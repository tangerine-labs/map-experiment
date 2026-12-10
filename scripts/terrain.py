# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "rasterio>=1.4", "numpy", "pandas", "pyarrow"]
# ///
"""Shared by the data scripts: the terrain model as one raster, and levelling it under buildings.

Inputs:
  DHM terrain model, fetched here from Datafordeler's WCS at 2 m and cached in
  data/raw/dhm/. Needs DATAFORDELER_API_KEY in .env.
  data/derived/buildings.parquet  footprints (scripts/build_buildings.py)

scripts/build_heights.py turns the raster into the height grids the viewer draws.

The ground under each building is levelled to one height. A building's walls and
roof are drawn from one ground level, so on sloping ground its foot would hang in the
air on one side and sink into the hill on the other. On a level base it stands.
"""

from concurrent.futures import ThreadPoolExecutor

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio.features
import shapely
from rasterio.transform import from_origin

from build_buildings import DHM_CACHE, TILE, fetch_coverage
from common import AREA_UTM, DERIVED

FETCH_PIXELS = 500  # per 1 km tile: 2 m, averaged down to RES below
RES = 4  # metres per pixel of the mosaic
# The terrain reaches this far beyond the map area, and over the outer FEATHER metres
# it is eased down to sea level. Without that the ground would end in a cliff where
# the data stops, as high as the land there.
MARGIN = 2000
FEATHER = 1000
# Road and railway cuttings reach a few metres below sea level. Anything deeper was
# an excavation open on the day of the survey, and would sink the building that has
# since been put up in it.
LOWEST = -8

WEST, SOUTH, EAST, NORTH = (AREA_UTM[0] - MARGIN, AREA_UTM[1] - MARGIN, AREA_UTM[2] + MARGIN, AREA_UTM[3] + MARGIN)


def terrain(x: int, y: int) -> np.ndarray:
    """Ground elevation for one 1 km tile at RES, in metres. Cached as centimetres."""
    cache = DHM_CACHE / f"dtm{RES}_{x}_{y}.npz"
    if cache.exists():
        return np.load(cache)["cm"].astype(np.float32) / 100
    raw = fetch_coverage("dhm_terraen", x, y, FETCH_PIXELS).astype(np.float32)
    # Open sea has no terrain: it comes back as not-a-number or a large negative value.
    raw[~np.isfinite(raw) | (raw < -100)] = 0
    factor = FETCH_PIXELS * RES // TILE
    side = FETCH_PIXELS // factor
    metres = raw.reshape(side, factor, side, factor).mean(axis=(1, 3))
    DHM_CACHE.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(cache, cm=np.round(metres * 100).astype(np.int16))
    return metres


def mosaic() -> np.ndarray:
    """The whole area as one raster, north up, eased to sea level along its edge."""
    tiles = [(x, y) for x in range(WEST, EAST, TILE) for y in range(SOUTH, NORTH, TILE)]
    print(f"{len(tiles)} terrain tiles of 1 km2")
    side = TILE // RES
    out = np.zeros(((NORTH - SOUTH) // RES, (EAST - WEST) // RES), np.float32)
    with ThreadPoolExecutor(4) as pool:
        for (x, y), metres in zip(tiles, pool.map(lambda tile: terrain(*tile), tiles)):
            row, col = (NORTH - y - TILE) // RES, (x - WEST) // RES
            out[row : row + side, col : col + side] = metres

    def ramp(count: int) -> np.ndarray:
        from_edge = (np.minimum(np.arange(count), count - 1 - np.arange(count)) + 0.5) * RES
        return np.clip(from_edge / FEATHER, 0, 1).astype(np.float32)

    return np.maximum(out, LOWEST) * np.minimum.outer(ramp(out.shape[0]), ramp(out.shape[1]))


def level_buildings(level: np.ndarray, west: float, north: float, pixel: float, crs: int = 25832) -> None:
    """Flatten the ground under every footprint to its median height, in place.

    `level` is a raster in the projection `crs` with its top left corner at
    `west`, `north`. The viewer interpolates between pixel centres, so a
    footprint takes every pixel it touches and one more ring around it: then all four
    pixels around any point inside it are at the building's height.
    """
    footprints = gpd.read_parquet(DERIVED / "buildings.parquet").to_crs(crs).geometry.explode(index_parts=False)
    footprints = footprints[footprints.geom_type == "Polygon"]
    # An enclosed courtyard is levelled with its building: the centre of a block built
    # around one lies in the courtyard. Largest first, so that a building standing in
    # a courtyard is drawn over it and keeps its own height.
    filled = shapely.polygons(shapely.get_exterior_ring(footprints.values))
    order = np.argsort(-shapely.area(filled))
    owner = rasterio.features.rasterize(
        ((filled[i], int(footprints.index[i]) + 1) for i in order),
        out_shape=level.shape,
        transform=from_origin(west, north, pixel, pixel),
        all_touched=True,
        dtype=np.int32,
    )
    under = owner > 0
    height = pd.Series(level[under]).groupby(owner[under]).median()
    before = level[under].copy()
    level[under] = height.reindex(owner[under]).to_numpy(np.float32)

    # The ring: a free pixel next to buildings takes the mean of their heights.
    padded_level = np.pad(np.where(under, level, 0), 1)
    padded_under = np.pad(under, 1)
    total = np.zeros(level.shape, np.float32)
    count = np.zeros(level.shape, np.int8)
    rows, cols = level.shape
    for dr in (0, 1, 2):
        for dc in (0, 1, 2):
            total += padded_level[dr : dr + rows, dc : dc + cols]
            count += padded_under[dr : dr + rows, dc : dc + cols]
    ring = ~under & (count > 0)
    level[ring] = total[ring] / count[ring]

    moved = np.abs(level[under] - before)
    print(
        f"levelled the ground under {len(height)} buildings: moved {np.median(moved):.2f} m at the median pixel, "
        f"{np.percentile(moved, 99):.2f} m at the 99th percentile"
    )

