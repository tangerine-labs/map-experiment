# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["shapely>=2.1", "pyproj>=3.6", "numpy", "geopandas", "pyarrow"]
# ///
"""Work out, for every street lamp, how far its light gets before a building stops it.

A lamp's light is drawn without shadow maps. In their place each lamp has a ring of
distances: in each of ANGLES directions around it, level with the ground, how far it
is to the first building. A point further from the lamp than that, in its direction,
is in the building's shadow. The street viewer reads the ring as one row of a texture.

It is a shadow in plan only: a building shades everything behind it, however low the
building and however high the point, and nothing but buildings casts one.

Input:
  public/overlays/lights.geojson     the municipality's lamps (scripts/build_overlays.py)
  data/derived/buildings.parquet     the buildings' footprints (scripts/build_buildings.py)

Output:
  public/data/lamps/lamps.bin   little-endian: uint32 lamps N, uint32 ANGLES, float32 REACH;
                                N times float32 x east and z south of the viewer's origin
                                in metres, and float32 the mast's height; then N rows of
                                ANGLES bytes, the distance in direction k as a share of
                                REACH in 255ths, 255 where nothing is in the way. Direction
                                k points 360 k / ANGLES degrees from east towards south.
  public/data/manifest.json     its "lamps" entry

Run with:  uv run scripts/build_lamp_light.py
"""

import json
import re
import time

import geopandas as gpd
import numpy as np
import shapely
from pyproj import Transformer

from common import DERIVED, ORIGIN_UTM, ROOT
from manifest import write_entry

OUT = ROOT / "public" / "data" / "lamps"

ANGLES = 128
REACH = 48.0  # metres: a little further than a lamp is drawn to light
BATCH = 1500  # lamps at a time

USUAL_MAST = 5.0  # as src/data/lamps.js: the height used where the register gives none
HEIGHT = re.compile(r"(\d+(?:[.,]\d+)?)(?:/(?:\dx)?\d+(?:[.,]\d+)?)*\s?m(?![a-zæøå])", re.I)


def mast_height(description: str | None) -> float:
    """The mast's height from its description in the register, as src/data/lamps.js reads it."""
    found = HEIGHT.search(description or "")
    if not found:
        return USUAL_MAST
    height = float(found.group(1).replace(",", "."))
    return height if 2 <= height <= 25 else USUAL_MAST


def main() -> None:
    started = time.time()
    features = json.loads((ROOT / "public" / "overlays" / "lights.geojson").read_text())["features"]
    lonlat = np.array([feature["geometry"]["coordinates"] for feature in features])
    east, north = Transformer.from_crs(4326, 25832, always_xy=True).transform(lonlat[:, 0], lonlat[:, 1])
    mast = np.array([mast_height(feature["properties"].get("type")) for feature in features], np.float32)
    count = len(features)

    footprints = shapely.make_valid(gpd.read_parquet(DERIVED / "buildings.parquet").geometry.values)
    tree = shapely.STRtree(footprints)
    lamps = shapely.points(east, north)
    # A lamp that stands inside a footprint hangs on that building or over its yard: that building does not shade it.
    lamp_in, building_in = tree.query(lamps, predicate="within")
    own = set(zip(lamp_in.tolist(), building_in.tolist()))

    angle = np.arange(ANGLES) * 2 * np.pi / ANGLES
    # East and north of a direction that turns from east towards south.
    reach = np.column_stack([np.cos(angle), -np.sin(angle)]) * REACH
    rings = np.full((count, ANGLES), 255, np.uint8)
    for start in range(0, count, BATCH):
        stop = min(start + BATCH, count)
        at = np.column_stack([east[start:stop], north[start:stop]])
        ends = at[:, None, :] + reach[None, :, :]
        rays = shapely.linestrings(np.stack([np.broadcast_to(at[:, None, :], ends.shape), ends], axis=2).reshape(-1, 2, 2))
        ray, building = tree.query(rays, predicate="intersects")
        lamp = start + ray // ANGLES
        keep = np.fromiter(((l, b) not in own for l, b in zip(lamp.tolist(), building.tolist())), bool, len(ray))
        ray, building, lamp = ray[keep], building[keep], lamp[keep]
        distance = shapely.distance(lamps[lamp], shapely.intersection(rays[ray], footprints[building]))
        nearest = np.full(len(rays), REACH)
        np.minimum.at(nearest, ray, distance)
        rings[start:stop] = np.round(np.clip(nearest / REACH, 0, 1) * 255).reshape(-1, ANGLES)
        print(f"{stop} of {count} lamps, {time.time() - started:.0f} s")

    OUT.mkdir(parents=True, exist_ok=True)
    places = np.column_stack([east - ORIGIN_UTM[0], ORIGIN_UTM[1] - north, mast]).astype("<f4")
    data = np.array([count, ANGLES], "<u4").tobytes() + np.float32(REACH).tobytes() + places.tobytes() + rings.tobytes()
    (OUT / "lamps.bin").write_bytes(data)
    write_entry("lamps", {"file": "lamps/lamps.bin", "count": count, "angles": ANGLES, "reach": REACH})
    shaded = (rings < 255).mean()
    print(f"{count} lamps, {len(data) / 1e6:.1f} MB; a building stops the light in {shaded:.0%} of the directions")


if __name__ == "__main__":
    main()
