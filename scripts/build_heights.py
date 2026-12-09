# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "rasterio>=1.4", "numpy", "pandas", "pyarrow", "mapbox-vector-tile>=2.1", "pillow>=10"]
# ///
"""Write the ground as height grids in UTM for the three.js viewer.

Inputs:
  The 4 m terrain mosaic of scripts/build_terrain.py, from the DHM terrain model
  cached in data/raw/dhm/ (fetched on the first run; needs DATAFORDELER_API_KEY).
  data/derived/buildings.parquet  footprints (scripts/build_buildings.py)

Output:
  public/data/terrain/{east}_{north}.bin  one file per square kilometre, named by its
                                          south-west corner in km (EPSG:25832)
  public/data/terrain/coarse.bin          the whole area at 40 m, drawn first
  public/data/manifest.json               its "terrain" entry: grids and tile list, read
                                          by the viewer (scripts/manifest.py)

Every file is a grid of little-endian 16-bit integers in decimetres above sea level
(DVR90), rows from north to south and columns from west to east. The samples are the
mosaic's own, so they sit at the centres of its 4 m pixels: 2 m east and
north of the kilometre lines, then every 4 m. A tile has 251 x 251 of them, the last
row and column being the first of the tile beyond, so neighbours meet without a gap.
Tiles that are sea level throughout are not written.

The ground under each building, and in a courtyard it encloses, is levelled to the
median height there, as in the Terrain-RGB tiles but on this grid (level_buildings in
build_terrain.py). These files are the one statement of where the ground is: the
viewer draws them, and scripts/build_building_tiles.py reads each building's ground
level back from them (scripts/ground.py), so a wall ends where the ground is drawn.

Run with:  uv run scripts/build_heights.py
"""

import shutil

import numpy as np

from build_buildings import TILE
from build_terrain import EAST, NORTH, RES, SOUTH, WEST, level_buildings, mosaic
from common import ROOT
from manifest import write_entry

OUT = ROOT / "public" / "data"
COARSE = 10  # the coarse grid keeps every 10th corner: 40 m
UNIT = 0.1  # metres per stored unit


def thin(grid: np.ndarray, step: int) -> np.ndarray:
    """Every `step`th row of the grid, each the mean of the rows within half a step."""
    weights = np.ones(step + 1, np.float32)
    weights[[0, -1]] = 0.5
    padded = np.pad(grid, ((step // 2, step // 2), (0, 0)), mode="edge")
    last = grid.shape[0] - 1
    return sum(w * padded[k : k + last + 1 : step] for k, w in enumerate(weights / step))


def stored(metres: np.ndarray) -> np.ndarray:
    return np.round(metres / UNIT).astype("<i2")


def main() -> None:
    raster = mosaic()
    # A sample is the centre of a pixel of the mosaic, which is what the levelling takes it for.
    level_buildings(raster, WEST, NORTH, RES, crs=25832)
    # One more row in the north and column in the east, for the tiles on those edges.
    grid = np.pad(raster, ((1, 0), (0, 1)), mode="edge")
    fine = stored(grid)
    coarse = stored(thin(thin(grid, COARSE).T, COARSE).T)

    out = OUT / "terrain"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    side = TILE // RES
    tiles, size = [], 0
    for x in range(WEST, EAST, TILE):
        for y in range(SOUTH, NORTH, TILE):
            row, col = (NORTH - y - TILE) // RES, (x - WEST) // RES
            heights = fine[row : row + side + 1, col : col + side + 1]
            if not heights.any():
                continue
            path = out / f"{x // TILE}_{y // TILE}.bin"
            path.write_bytes(heights.tobytes())
            size += path.stat().st_size
            tiles.append([x // TILE, y // TILE])
    (out / "coarse.bin").write_bytes(coarse.tobytes())

    top = np.unravel_index(fine.argmax(), fine.shape)
    highest = round(float(fine.max()) * UNIT, 1)
    write_entry(
        "terrain",
        {
            "extent": [WEST, SOUTH, EAST, NORTH],
            # Samples lie this far east and north of the kilometre lines.
            "offset": RES // 2,
            "encoding": {"type": "int16", "endian": "little", "unit": UNIT, "datum": "DVR90"},
            "levelled": "under each building the ground is at one height",
            "coarse": {
                "file": "terrain/coarse.bin",
                "spacing": RES * COARSE,
                "columns": coarse.shape[1],
                "rows": coarse.shape[0],
            },
            "tiles": {
                "path": "terrain/{east}_{north}.bin",
                "size": TILE,
                "spacing": RES,
                "samples": side + 1,
                "list": tiles,
            },
            "highest": {
                "height": highest,
                "at": [WEST + RES // 2 + int(top[1]) * RES, NORTH + RES // 2 - int(top[0]) * RES],
            },
        },
    )
    print(
        f"heights: {len(tiles)} tiles of 1 km2 at {RES} m, {size / 1e6:.1f} MB, and a "
        f"{coarse.shape[1]} x {coarse.shape[0]} grid at {RES * COARSE} m, {coarse.nbytes / 1e3:.0f} kB; "
        f"highest ground {highest} m"
    )


if __name__ == "__main__":
    main()
