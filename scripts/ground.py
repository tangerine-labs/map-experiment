"""Shared by the data scripts: the height of the ground the three.js viewer draws.

Reads the height grids that scripts/build_heights.py wrote to public/data/terrain/,
through the manifest's "terrain" entry, and looks heights up the way the viewer does
(src/next/geo/grid.js): between the four samples around a point. Anything that has to
stand on the drawn ground takes its level from here.
"""

import numpy as np

from manifest import MANIFEST, read_manifest


def ground_level(east: np.ndarray, north: np.ndarray) -> np.ndarray:
    """Metres above sea level at UTM points, from the full-detail tiles; 0 where there is none."""
    terrain = read_manifest().get("terrain")
    if not terrain:
        raise SystemExit("public/data/manifest.json has no terrain: run scripts/build_heights.py first")
    encoding, tiles = terrain["encoding"], terrain["tiles"]
    if encoding["type"] != "int16" or encoding["endian"] != "little":
        raise SystemExit("the terrain heights are not little-endian 16-bit integers")
    size, spacing, samples, offset = tiles["size"], tiles["spacing"], tiles["samples"], terrain["offset"]
    listed = {tuple(tile) for tile in tiles["list"]}
    east, north = np.asarray(east, float), np.asarray(north, float)
    kx = np.floor((east - offset) / size).astype(np.int64)
    ky = np.floor((north - offset) / size).astype(np.int64)
    out = np.zeros(len(east))
    order = np.lexsort((ky, kx))
    starts = np.flatnonzero(np.r_[True, (kx[order][1:] != kx[order][:-1]) | (ky[order][1:] != ky[order][:-1])])
    for start, end in zip(starts, np.r_[starts[1:], len(order)]):
        points = order[start:end]
        x, y = int(kx[points[0]]), int(ky[points[0]])
        if (x, y) not in listed:
            continue
        path = MANIFEST.parent / tiles["path"].format(east=x, north=y)
        heights = np.frombuffer(path.read_bytes(), "<i2").reshape(samples, samples).astype(float) * encoding["unit"]
        # Rows run from north to south, from the tile's northern edge.
        column = (east[points] - (x * size + offset)) / spacing
        row = ((y + 1) * size + offset - north[points]) / spacing
        c = np.clip(np.floor(column).astype(np.int64), 0, samples - 2)
        r = np.clip(np.floor(row).astype(np.int64), 0, samples - 2)
        fc, fr = column - c, row - r
        top = heights[r, c] * (1 - fc) + heights[r, c + 1] * fc
        bottom = heights[r + 1, c] * (1 - fc) + heights[r + 1, c + 1] * fc
        out[points] = top * (1 - fr) + bottom * fr
    return out
