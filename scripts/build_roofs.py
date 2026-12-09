# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "rasterio>=1.4", "numpy", "pandas", "pyarrow", "scipy"]
# ///
"""Cut roof shapes out of the full-resolution lidar surface.

Each building's lidar surface is sliced into height bands above its eaves level.
Every connected patch of one band becomes a polygon that the viewer extrudes to
that band's height, so a pitched roof turns into a few stacked steps and a tower
on a podium into two blocks. No shape fitting is involved.

Inputs:
  data/derived/buildings.parquet  (scripts/build_buildings.py)
  DHM surface and terrain at 0.4 m, fetched from Datafordeler and cached in
  data/raw/dhm/. Needs DATAFORDELER_API_KEY in .env.

Output:
  data/derived/roofs.parquet  one row per roof part: building id, base and top height

Run with:  uv run scripts/build_roofs.py
"""

from concurrent.futures import ThreadPoolExecutor

import geopandas as gpd
import numpy as np
import rasterio.features
import shapely
from rasterio.transform import from_origin
from scipy.ndimage import median_filter

from build_buildings import DHM_CACHE, TILE, fetch_coverage
from common import AREA_UTM, DERIVED

PIXELS = 2500  # per 1 km tile: the 0.4 m native resolution of the elevation model
RES = TILE / PIXELS
MIN_STEP = 1.5  # metres; the smallest height difference drawn as its own step
MAX_BANDS = 6  # steps per building; taller ranges get proportionally taller steps
MIN_PART = 3.0  # m2; smaller patches (chimneys, noise) are left out
SIMPLIFY = 0.4  # metres; smooths the pixel staircase along slanted edges


def height_above_ground(x: int, y: int) -> np.ndarray:
    cache = DHM_CACHE / f"ndsm04_{x}_{y}.npz"
    if cache.exists():
        return np.load(cache)["cm"].astype(np.float32) / 100
    above = fetch_coverage("dhm_overflade", x, y, PIXELS) - fetch_coverage("dhm_terraen", x, y, PIXELS)
    above = np.clip(np.nan_to_num(above, nan=0, posinf=0, neginf=0), 0, 320)
    DHM_CACHE.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(cache, cm=np.round(above * 100).astype(np.int16))
    return above


def main() -> None:
    buildings = gpd.read_parquet(DERIVED / "buildings.parquet")
    geoms = buildings.geometry.values
    measured = (buildings["hsrc"] == "lidar").values & buildings["hlow"].notna().values
    # Buildings without a lidar reading get an unreachable eaves level, so no parts.
    low = np.where(measured, buildings["hlow"].values, np.inf)
    step = np.maximum(MIN_STEP, (buildings["hmax"].values - buildings["hlow"].values) / MAX_BANDS)
    step = np.where(measured, step, 1.0)
    top_limit = buildings["hmax"].values

    index = shapely.STRtree(geoms)
    west, south, east, north = AREA_UTM
    tiles = [
        (x, y, hits)
        for x in range(west, east, TILE)
        for y in range(south, north, TILE)
        if len(hits := index.query(shapely.box(x, y, x + TILE, y + TILE), predicate="intersects"))
    ]
    print(f"{len(tiles)} elevation tiles at {RES} m")

    part_geoms, part_ids, part_bands = [], [], []
    with ThreadPoolExecutor(max_workers=3) as pool:
        rasters = pool.map(lambda tile: height_above_ground(tile[0], tile[1]), tiles)
        for done, ((x, y, hits), above) in enumerate(zip(tiles, rasters), 1):
            transform = from_origin(x, y + TILE, RES, RES)
            labels = rasterio.features.rasterize(
                [(geoms[i], int(i) + 1) for i in hits], out_shape=(PIXELS, PIXELS), transform=transform, dtype="int32"
            )
            inside = labels > 0
            owner = labels[inside] - 1
            height = median_filter(above, size=3)[inside]
            band = np.clip(np.floor((height - low[owner]) / step[owner]), 0, MAX_BANDS).astype(np.int32)
            code = np.zeros(labels.shape, dtype=np.int32)
            code[inside] = np.where(band > 0, (owner + 1) * 8 + band, 0)
            for geometry, value in rasterio.features.shapes(code, mask=code > 0, transform=transform):
                part_geoms.append(shapely.geometry.shape(geometry))
                part_ids.append(int(value) // 8 - 1)
                part_bands.append(int(value) % 8)
            if done % 20 == 0 or done == len(tiles):
                print(f"  {done}/{len(tiles)} tiles, {len(part_geoms)} patches")

    ids, bands = np.array(part_ids), np.array(part_bands)
    parts = gpd.GeoDataFrame(
        {
            "id": ids,
            # The footprint itself is drawn up to the middle of the lowest band.
            "base": np.round(low[ids] + 0.5 * step[ids], 1),
            "top": np.round(np.minimum(low[ids] + (bands + 0.5) * step[ids], top_limit[ids]), 1),
        },
        geometry=part_geoms,
        crs=25832,
    )
    parts = parts[(parts.area >= MIN_PART) & (parts["top"] > parts["base"])]
    parts.geometry = parts.geometry.simplify(SIMPLIFY)
    parts = parts[~parts.geometry.is_empty].reset_index(drop=True)
    parts.to_parquet(DERIVED / "roofs.parquet")
    print(f"wrote {len(parts)} roof parts on {parts['id'].nunique()} of {len(buildings)} buildings")


if __name__ == "__main__":
    main()
