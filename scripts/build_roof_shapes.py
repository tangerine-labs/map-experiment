# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "numpy", "pandas", "pyarrow"]
# ///
"""Tidy the roof parts: keep the heights the lidar measured, take the edges from the footprint.

The parts cut by build_roofs.py trace the 0.4 m pixel grid, so their sides are ragged,
and they stop short of the walls because the pixels along a wall mix roof and ground.
The lidar is good at how much of a roof lies above each height and poor at where the
edges are; the footprint is the opposite. So each building gets one of three treatments:

  flat      The roof rises less than FLAT_SPREAD above the eaves. The parts are dropped
            and the footprint is drawn as one block.
  inset     An ordinary pitched roof. Each height level becomes the footprint shrunk
            inward until it has the area the lidar measured at that level, so the steps
            run parallel to the walls.
  measured  Anything the inset shape does not fit (a tower on a podium, a stepped
            block). The measured shape is kept, extended to the wall where it runs
            along it, and its pixel staircase is smoothed.

"Fit" is judged in metres of height: the volume between the inset roof and the measured
one, spread over the footprint. The inset shape is used when that is within MAX_ERROR.

Inputs:
  data/derived/buildings.parquet  (scripts/build_buildings.py)
  data/derived/roofs.parquet      the measured parts, left untouched (scripts/build_roofs.py)

Outputs:
  data/derived/roof_shapes.parquet   one row per roof level: building id, base, top, method.
                                     Levels are nested: each one lies inside the one below.
  data/derived/roof_methods.parquet  one row per building that had parts: method and the
                                     numbers behind the choice

Run with:  uv run scripts/build_roof_shapes.py
"""

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from common import DERIVED

FLAT_SPREAD = 2.0  # metres between eaves and top; less than this is drawn as a flat roof
MAX_ERROR = 0.5  # metres; the mean height difference an inset roof may have from the measured one
WALL = 1.5  # metres; a roof edge this close to the wall is taken to be on it
SMOOTH = 0.8  # metres; removes the pixel staircase from measured edges
MIN_LEVEL = 3.0  # m2; smaller levels are left out


def polygons(geometry):
    """The polygon parts of a geometry, as one (multi)polygon."""
    parts = [p for p in shapely.get_parts(geometry) if p.geom_type == "Polygon" and not p.is_empty]
    return shapely.union_all(parts) if parts else shapely.Polygon()


def shrink_to_area(footprint, area: float):
    """The footprint shrunk inward, corners kept sharp, until it has the given area."""
    if footprint.buffer(-WALL, join_style="mitre").area <= area:
        return footprint  # the level reaches the walls, give or take the mixed edge pixels
    near, far = WALL, np.sqrt(footprint.area)
    for _ in range(16):
        middle = (near + far) / 2
        if footprint.buffer(-middle, join_style="mitre").area > area:
            near = middle
        else:
            far = middle
    return polygons(footprint.buffer(-near, join_style="mitre"))


def to_the_wall(level, footprint, wall_zone):
    """A measured level with its edges along the wall moved onto the wall, and smoothed."""
    level = level.union(level.buffer(WALL).intersection(wall_zone))
    # Closing then opening removes the pixel steps without moving straight edges;
    # mitred joins keep the corners square.
    corners = {"join_style": "mitre", "mitre_limit": 2}
    level = level.buffer(SMOOTH, **corners).buffer(-2 * SMOOTH, **corners).buffer(SMOOTH, **corners)
    return polygons(level.simplify(SMOOTH / 2).intersection(footprint))


def shape_building(footprint, parts: pd.DataFrame, spread: float):
    """Returns (method, mean height error of the inset roof, [(top, geometry), ...])."""
    if spread < FLAT_SPREAD:
        return "flat", np.nan, []
    base = parts["base"].iloc[0]
    tops = np.sort(parts["top"].unique())
    measured = []
    for top in tops:
        level = polygons(shapely.union_all(parts.geometry.values[parts["top"].values >= top]).intersection(footprint))
        if level.area >= MIN_LEVEL:
            measured.append((top, level))
    if not measured:
        return "flat", np.nan, []

    inset, volume, below = [], 0.0, base
    for top, level in measured:
        shape = shrink_to_area(footprint, level.area)
        volume += shape.symmetric_difference(level).area * (top - below)
        inset.append((top, shape))
        below = top
    error = volume / footprint.area
    if error <= MAX_ERROR:
        return "inset", error, inset

    wall_zone = footprint.difference(footprint.buffer(-WALL))
    levels, outer = [], footprint
    for top, level in measured:
        outer = to_the_wall(level, outer, wall_zone)  # inside the level below, so they stay nested
        if outer.area < MIN_LEVEL:
            break
        levels.append((top, outer))
    return "measured", error, levels


def main() -> None:
    buildings = gpd.read_parquet(DERIVED / "buildings.parquet")
    roofs = gpd.read_parquet(DERIVED / "roofs.parquet")
    footprints = buildings.geometry.values
    spread = (buildings["hmax"] - buildings["hlow"]).values

    rows, methods = [], []
    groups = roofs.groupby("id")
    for done, (i, parts) in enumerate(groups, 1):
        method, error, levels = shape_building(footprints[i], parts, spread[i])
        methods.append({"id": i, "method": method, "spread": round(float(spread[i]), 1), "inset_error": error, "levels": len(levels)})
        base = parts["base"].iloc[0]
        rows += [{"id": i, "base": base, "top": top, "method": method, "geometry": shape} for top, shape in levels]
        if done % 10000 == 0 or done == len(groups):
            print(f"  {done}/{len(groups)} buildings")

    shapes = gpd.GeoDataFrame(rows, crs=buildings.crs)
    shapes.to_parquet(DERIVED / "roof_shapes.parquet")
    methods = pd.DataFrame(methods).set_index("id")
    methods.to_parquet(DERIVED / "roof_methods.parquet")

    share = methods["method"].value_counts(normalize=True)
    print(f"wrote {len(shapes)} roof levels on {shapes['id'].nunique()} buildings")
    print("methods:", ", ".join(f"{name} {value:.0%}" for name, value in share.items()))
    before, after = shapely.get_num_coordinates(roofs.geometry.values).sum(), shapely.get_num_coordinates(shapes.geometry.values).sum()
    print(f"outline points: {before} before, {after} after")


if __name__ == "__main__":
    main()
