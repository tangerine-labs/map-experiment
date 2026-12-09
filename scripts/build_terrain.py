# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "rasterio>=1.4", "numpy", "pandas", "pyarrow", "mapbox-vector-tile>=2.1", "pillow>=10"]
# ///
"""Build elevation tiles of the ground for the viewer's terrain.

Inputs:
  DHM terrain model, fetched here from Datafordeler's WCS at 2 m and cached in
  data/raw/dhm/. Needs DATAFORDELER_API_KEY in .env.
  data/derived/buildings.parquet  footprints (scripts/build_buildings.py)

Output:
  public/tiles/terrain/{z}/{x}/{y}.png  elevation in metres above sea level (DVR90),
                                        in the Mapbox Terrain-RGB encoding, zooms 10 to 14
  public/tiles/terrain/metadata.json    bounds and zoom range, read by the viewer

The ground under each building is levelled to one height. The viewer stands every
extruded shape on the ground under that shape's own centre, and a building is several
shapes: its footprint, each of its roof parts, and the pieces of both where a tile
boundary cuts them. On sloping ground they would each get a different height and the
roof would hang above the walls or sink into them. On a level base they all agree.

Run with:  uv run scripts/build_terrain.py
"""

import json
import shutil
from concurrent.futures import ThreadPoolExecutor

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio.features
import shapely
from PIL import Image
from pyproj import Transformer
from rasterio.transform import from_origin

from build_buildings import DHM_CACHE, TILE, fetch_coverage
from common import AREA_UTM, DERIVED
from tiles import TILES, tile_bounds, tile_range

FETCH_PIXELS = 500  # per 1 km tile: 2 m, averaged down to RES below
RES = 4  # metres per pixel of the mosaic; a zoom 14 tile pixel is about 5.4 m here
# The terrain reaches this far beyond the map area, and over the outer FEATHER metres
# it is eased down to sea level. Without that the ground would end in a cliff where
# the data stops, as high as the land there.
MARGIN = 2000
FEATHER = 1000
MIN_ZOOM, MAX_ZOOM = 10, 14  # the viewer overzooms beyond this
SIZE = 256  # pixels per tile
STEP = 0.1  # metres: heights are rounded to this, which is also the encoding's unit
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


def sample(raster: np.ndarray, east: np.ndarray, north: np.ndarray) -> np.ndarray:
    """Bilinear lookup at UTM coordinates; sea level outside the raster."""
    col = (east - WEST) / RES - 0.5
    row = (NORTH - north) / RES - 0.5
    inside = (col >= 0) & (col <= raster.shape[1] - 1) & (row >= 0) & (row <= raster.shape[0] - 1)
    col = np.clip(col, 0, raster.shape[1] - 1)
    row = np.clip(row, 0, raster.shape[0] - 1)
    c0 = np.minimum(col.astype(np.int64), raster.shape[1] - 2)
    r0 = np.minimum(row.astype(np.int64), raster.shape[0] - 2)
    fc, fr = col - c0, row - r0
    top = raster[r0, c0] * (1 - fc) + raster[r0, c0 + 1] * fc
    bottom = raster[r0 + 1, c0] * (1 - fc) + raster[r0 + 1, c0 + 1] * fc
    return np.where(inside, top * (1 - fr) + bottom * fr, 0).astype(np.float32)


def level_buildings(level: np.ndarray, west: float, north: float, pixel: float, crs: int = 3857) -> None:
    """Flatten the ground under every footprint to its median height, in place.

    `level` is a raster in the projection `crs` (Web Mercator for the Terrain-RGB
    tiles, EPSG:25832 for the height grids of build_heights.py) with its top left
    corner at `west`, `north`. The viewer interpolates between pixel centres, so a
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


def encode(metres: np.ndarray) -> Image.Image:
    """Mapbox Terrain-RGB: height = -10000 + (R * 65536 + G * 256 + B) * 0.1."""
    value = np.round((metres + 10000) / STEP).astype(np.uint32)
    rgb = np.stack([value >> 16 & 255, value >> 8 & 255, value & 255], axis=-1)
    return Image.fromarray(rgb.astype(np.uint8), "RGB")


def main() -> None:
    raster = mosaic()
    print(f"ground from {raster.min():.1f} to {raster.max():.1f} m")

    to_mercator = Transformer.from_crs(25832, 3857, always_xy=True)
    to_utm = Transformer.from_crs(3857, 25832, always_xy=True)
    to_lonlat = Transformer.from_crs(25832, 4326, always_xy=True)
    corners_x = [WEST, EAST, EAST, WEST]
    corners_y = [SOUTH, SOUTH, NORTH, NORTH]
    mx, my = to_mercator.transform(corners_x, corners_y)
    bounds = (min(mx), min(my), max(mx), max(my))

    # Every tile of the lowest zoom that touches the area, at the highest zoom's
    # resolution. The coarser zooms are then averages of it, so they do not alias.
    x0, x1, y0, y1 = tile_range(bounds, MIN_ZOOM)
    scale = 2 ** (MAX_ZOOM - MIN_ZOOM)
    west, _, _, north = tile_bounds(MIN_ZOOM, x0, y0)
    _, south, east, _ = tile_bounds(MIN_ZOOM, x1, y1)
    width, height = (x1 - x0 + 1) * scale * SIZE, (y1 - y0 + 1) * scale * SIZE
    pixel = (east - west) / width
    level = np.zeros((height, width), np.float32)
    xs = west + (np.arange(width) + 0.5) * pixel
    # Only the rows and columns over the area need the projection worked out.
    cols = np.flatnonzero((xs > bounds[0] - pixel) & (xs < bounds[2] + pixel))
    ys = north - (np.arange(height) + 0.5) * pixel
    rows = np.flatnonzero((ys > bounds[1] - pixel) & (ys < bounds[3] + pixel))
    grid_x, grid_y = np.meshgrid(xs[cols], ys[rows])
    utm_x, utm_y = to_utm.transform(grid_x, grid_y)
    level[rows[0] : rows[-1] + 1, cols[0] : cols[-1] + 1] = sample(raster, utm_x, utm_y)
    level_buildings(level, west, north, pixel)

    out = TILES / "terrain"
    if out.exists():
        shutil.rmtree(out)
    for z in range(MAX_ZOOM, MIN_ZOOM - 1, -1):
        # Every tile in the range is written, flat ones included, so the viewer never
        # requests a file that is not there.
        tx0, tx1, ty0, ty1 = tile_range(bounds, z)
        origin_x, origin_y = x0 * 2 ** (z - MIN_ZOOM), y0 * 2 ** (z - MIN_ZOOM)
        size = 0
        for tx in range(tx0, tx1 + 1):
            (out / str(z) / str(tx)).mkdir(parents=True, exist_ok=True)
            for ty in range(ty0, ty1 + 1):
                row, col = (ty - origin_y) * SIZE, (tx - origin_x) * SIZE
                path = out / str(z) / str(tx) / f"{ty}.png"
                encode(level[row : row + SIZE, col : col + SIZE]).save(path, optimize=True)
                size += path.stat().st_size
        print(f"terrain z{z}: {(tx1 - tx0 + 1) * (ty1 - ty0 + 1)} tiles, {size / 1e6:.1f} MB")
        level = level.reshape(level.shape[0] // 2, 2, level.shape[1] // 2, 2).mean(axis=(1, 3))

    lon, lat = to_lonlat.transform(corners_x, corners_y)
    meta = {
        "minzoom": MIN_ZOOM,
        "maxzoom": MAX_ZOOM,
        "tileSize": SIZE,
        "encoding": "mapbox",
        "bounds": [round(v, 5) for v in (min(lon), min(lat), max(lon), max(lat))],
        "highest": round(float(raster.max()), 1),
    }
    (out / "metadata.json").write_text(json.dumps(meta, indent=2) + "\n")


if __name__ == "__main__":
    main()
