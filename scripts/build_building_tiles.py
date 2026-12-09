# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "numpy", "pandas", "pyarrow", "pillow>=10", "mapbox-earcut>=1.0"]
# ///
"""Build every building as triangles, in one format, for the three.js viewer.

Each building is drawn from the best source there is for it:

  model      The municipality's 3D city model, where build_mesh.py accepts it: the
             model's own roof and wall faces.
  footprint  Everything else: the footprint's walls from the ground up to the eaves,
             and on top the stacked roof levels of roof_shapes.parquet, each a step
             with its own walls. Where a building has no roof levels it is a block
             with a flat top at its measured height.

Nothing is drawn that is not in the data: no windows, no facades.

Coordinates are ETRS89 / UTM 32N (EPSG:25832) in metres, x east, y north, z up, and
heights are metres above sea level (DVR90). A building stands on the level ground the
viewer's height grids have under it (build_heights.py, read back through ground.py):
its measured heights, which are above its own ground, are added to that level, so
walls reach the ground the viewer draws.

Tiles are squares on the grid of the elevation model (AREA_UTM in common.py), at two
levels: "detail", 500 m, with the geometry above, and "coarse", 2 km, where each
building of at least COARSE_MIN_AREA is one block, its footprint up to its height. A
tile is named by its south-west corner in whole metres, {level}/{east}_{north}. A
building is never cut: it belongs whole to the tile its footprint's centre is in, and
can reach beyond that tile's edge. In a coarse tile the buildings are in the order of
the detail tiles they are in, so the viewer can leave out those of one detail tile, as
one run of triangles, once it has that tile.

Inputs:
  data/raw/citymodel/faces.npz       (scripts/fetch_citymodel.py)
  data/derived/buildings.parquet     (scripts/build_buildings.py)
  data/derived/roof_shapes.parquet   (scripts/build_roof_shapes.py)
  data/derived/roof_methods.parquet
  public/data/terrain/               (scripts/build_heights.py)

Outputs, in public/data/buildings/:
  {level}/{east}_{north}.glb   the triangles of one tile, as binary glTF (scripts/glb.py)
  {level}/{east}_{north}.json  its buildings, in the order the mesh numbers them
  index.json                   the frame, the two levels and their tiles, and what the
                               attributes and columns mean
and the "buildings" entry of public/data/manifest.json: what the viewer needs to find
the tiles.

A .glb has one node with one mesh of one primitive: indexed triangles, wound
anticlockwise seen from outside, with two vertex attributes and nothing else.
  POSITION   int16 x, y, z (KHR_mesh_quantization). The node's scale is the size of
             one unit in metres and its translation is where the tile's zero lies,
             measured from the tile's south-west corner at sea level. So a corner is at
             (east, north, 0) + translation + scale * POSITION.
  _BUILDING  uint16 x 2: the building, as its place in the tile's .json, and the
             kind of face: 0 wall, 1 roof
Vertices and triangles are sorted by building, so each building is one run of both.

A .json has one list per column, each with one value per building (null if unknown):
  id           the building's row in buildings.parquet, as in the old tiles
  vertexStart, indexStart
               one entry more than there are buildings: building k has the vertices
               vertexStart[k] up to vertexStart[k + 1] and the indices (three per
               triangle) indexStart[k] up to indexStart[k + 1]
  src          0 drawn from the city model, 1 from the footprint (at both levels this
               says how the detail level draws it)
  rm           roof treatment: 0 model, 1 flat, 2 inset, 3 measured; null for a
               footprint that never had roof parts
  g            the ground level it stands on, metres above sea level
  h, h50, hmax, est, area, osm, year, use, floors, save, dw, db, dbn, listed, green,
  name, architect
               as in the old building tiles (scripts/build_tiles.py); heights are above g
  wall, roofing
               BBR's material codes for the outer walls and the roof covering
A coarse tile's .json has only id, the two ranges and the columns the viewer colours
by (COARSE_COLUMNS), and
  parts        one entry more than there are detail tiles in a coarse one: the
               buildings parts[k] up to parts[k + 1] are those of detail tile k, counted
               eastwards then northwards from the coarse tile's south-west corner

Run with:  uv run scripts/build_building_tiles.py
"""

import json
import shutil
import time

import geopandas as gpd
import mapbox_earcut
import numpy as np
import pandas as pd
import shapely
from shapely.geometry.polygon import orient

from build_mesh import heights_above_ground, model_faces
from common import AREA_UTM, DERIVED, RAW, ROOT
from glb import LIMIT, write_glb
from ground import ground_level
from manifest import write_entry

OUT = ROOT / "public" / "data" / "buildings"
# Per level: the side of a tile and the size of one position unit across the ground,
# in metres. A tile's positions are counted from the middle of what is in it, and
# int16 reaches 655 m (detail) or 1638 m (coarse) to each side of that: room for
# buildings that hang some hundred metres over the tile's edge. The build stops if one
# does not fit.
LEVELS = {"detail": {"size": 500, "step": 0.02}, "coarse": {"size": 2000, "step": 0.05}}
HEIGHT_STEP = 0.01  # metres per position unit upwards
COARSE_MIN_AREA = 30  # m2; smaller footprints are left out of the coarse level, as MIN_AREA does at zoom 13 in build_tiles.py
COARSE_SIMPLIFY = 0.5  # metres; outline points that move a coarse block's wall less than this are dropped
STEEP = 0.05  # a face whose normal rises or falls less than this share of its length is upright
PROBE = 0.1  # metres to each side of an upright face that are looked at to find its outside
WALL, ROOF = 0, 1
SOURCES = ["model", "footprint"]
ROOF_TREATMENTS = ["model", "flat", "inset", "measured"]

# Column -> column of buildings.parquet, by how the value is written. As in build_tiles.py.
INTEGERS = {"area": "area", "year": "year", "use": "use", "floors": "floors", "save": "save", "dw": "dwellings", "wall": "wall", "roofing": "roofing"}
DECIMALS = {"h": "h", "db": "noise", "dbn": "noise_night"}
FLAGS = {"listed": "listed", "green": "green"}
TEXTS = {"osm": "osm_id", "name": "name", "architect": "architect"}
# What a coarse tile says about its buildings: what the viewer colours them by. The
# rest is in the detail tile a building is in.
COARSE_COLUMNS = ["id", "rm", "h", "year", "save", "db", "listed", "green", "wall", "roofing"]


def face_outward(triangles: np.ndarray, is_wall: np.ndarray) -> np.ndarray:
    """The city model's triangles, each wound anticlockwise seen from outside.

    The model winds most of its faces clockwise and a few per cent the other way. A
    roof face is turned to face up. An upright face is turned away from the side where
    there is roof above it, which is the inside; where both sides or neither have roof
    above (a wall between two houses, a face under an overhang), it is taken to be
    wound like most of the model and reversed.
    """
    normal = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    unit = normal / np.maximum(np.linalg.norm(normal, axis=1), 1e-12)[:, None]
    across = np.linalg.norm(unit[:, :2], axis=1)
    sloping = np.abs(unit[:, 2]) > STEEP
    upright = (is_wall | ~sloping) & (across > 1e-6)
    flip = unit[:, 2] < 0

    # The roof as a surface: the height of the highest sloping roof face over a point.
    faces = triangles[~is_wall & sloping]
    face_normal = normal[~is_wall & sloping]
    tree = shapely.STRtree(shapely.polygons(faces[:, :, :2]))

    def roof_over(points: np.ndarray) -> np.ndarray:
        point, face = tree.query(shapely.points(points), predicate="within")
        offset = points[point] - faces[face, 0, :2]
        height = faces[face, 0, 2] - (face_normal[face, :2] * offset).sum(axis=1) / face_normal[face, 2]
        highest = np.full(len(points), -np.inf)
        np.maximum.at(highest, point, height)
        return highest

    centre = triangles[upright].mean(axis=1)
    step = PROBE * unit[upright, :2] / across[upright, None]
    solid_ahead = roof_over(centre[:, :2] + step) > centre[:, 2] - STEEP
    solid_behind = roof_over(centre[:, :2] - step) > centre[:, 2] - STEEP
    flip[upright] = solid_ahead | ~solid_behind  # facing inwards, or undecided
    decided = solid_ahead != solid_behind
    print(
        f"winding: {(unit[~upright, 2] < 0).mean():.1%} of the model's roof faces turned to face up; "
        f"{decided.mean():.1%} of its upright faces have roof on one side only, {(solid_ahead & decided).sum() / decided.sum():.1%} of those turned; "
        f"the other {(~decided).sum()} reversed like most of the model"
    )
    return np.where(flip[:, None, None], triangles[:, [0, 2, 1]], triangles)


class Faces:
    """Triangles being collected, with the building and kind of each."""

    def __init__(self) -> None:
        self.triangles, self.owner, self.kind = [], [], []

    def add(self, triangles: np.ndarray, owner: int, kind: int) -> None:
        if len(triangles):
            self.triangles.append(triangles)
            self.owner.append(np.full(len(triangles), owner))
            self.kind.append(np.full(len(triangles), kind, np.uint8))

    def arrays(self):
        return np.concatenate(self.triangles), np.concatenate(self.owner), np.concatenate(self.kind)


def snap(values: np.ndarray, step: float) -> np.ndarray:
    """Coordinates moved onto the points a tile's positions can hold.

    Done before a shape is cut into triangles and before a triangle's facing is
    worked out, so that rounding cannot turn a thin triangle over afterwards. A tile's
    corner is on whole metres and both steps divide a metre, so these are the same
    points in every tile.
    """
    return np.rint(values / step) * step


def polygons(geometry) -> list:
    """The polygons of a geometry, outer rings anticlockwise and holes clockwise."""
    return [orient(part, 1.0) for part in shapely.get_parts(geometry) if part.geom_type == "Polygon" and not part.is_empty]


def rings(polygon, step: float) -> list[np.ndarray]:
    """A polygon's rings as points, without the repeated closing one."""
    return [snap(np.asarray(ring.coords)[:-1, :2], step) for ring in (polygon.exterior, *polygon.interiors)]


def walls(geometry, bottom: float, top: float, step: float) -> np.ndarray:
    """Upright faces along every edge of a shape, from one height to another, facing out."""
    out = []
    if top > bottom:
        for polygon in polygons(geometry):
            for ring in rings(polygon, step):
                a, b = ring, np.roll(ring, -1, axis=0)

                def corner(points, height):
                    return np.column_stack([points, np.full(len(points), height)])

                low_a, low_b, high_a, high_b = corner(a, bottom), corner(b, bottom), corner(a, top), corner(b, top)
                out += [np.stack([low_a, low_b, high_b], axis=1), np.stack([low_a, high_b, high_a], axis=1)]
    return np.concatenate(out) if out else np.empty((0, 3, 3))


def cap(geometry, height: float, step: float) -> np.ndarray:
    """A shape as flat triangles at one height, facing up."""
    out = []
    for polygon in polygons(geometry):
        outline = rings(polygon, step)
        points = np.concatenate(outline)
        ends = np.cumsum([len(ring) for ring in outline]).astype(np.uint32)
        index = mapbox_earcut.triangulate_float64(points - points[0], ends).reshape(-1, 3)
        triangles = points[index]
        edge_1, edge_2 = triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]
        clockwise = edge_1[:, 0] * edge_2[:, 1] - edge_1[:, 1] * edge_2[:, 0] < 0
        triangles[clockwise] = triangles[clockwise][:, [0, 2, 1]]
        out.append(np.concatenate([triangles, np.full((len(triangles), 3, 1), height)], axis=2))
    return np.concatenate(out) if out else np.empty((0, 3, 3))


def around(inner, outer):
    """The part of a shape that the shape standing on it leaves open to the sky."""
    try:
        return outer.difference(inner)
    except shapely.errors.GEOSException:
        return outer  # drawn whole; the part under the next level is hidden by it


def from_footprint(faces: Faces, i: int, footprint, levels, height: float, ground: float) -> None:
    """Walls up to the eaves and the roof levels stacked on them, or a flat block.

    `levels` is the building's rows of roof_shapes.parquet, lowest first, as
    (base, top, shape); heights are above the building's ground.
    """
    step = LEVELS["detail"]["step"]
    if not levels:
        faces.add(walls(footprint, ground, ground + height, step), i, WALL)
        faces.add(cap(footprint, ground + height, step), i, ROOF)
        return
    below, shape = levels[0][0], footprint
    faces.add(walls(footprint, ground, ground + below, step), i, WALL)
    for _, top, level in levels:
        # What the level below shows around this one, then this one's own sides.
        faces.add(cap(around(level, shape), ground + below, step), i, ROOF)
        faces.add(walls(level, ground + below, ground + top, step), i, WALL)
        below, shape = top, level
    faces.add(cap(shape, ground + below, step), i, ROOF)


def block(faces: Faces, i: int, footprint, height: float, ground: float) -> None:
    """The footprint up to the building's height, for the coarse level."""
    simple = footprint.simplify(COARSE_SIMPLIFY)
    if simple.is_empty or not simple.is_valid:
        simple = footprint
    step = LEVELS["coarse"]["step"]
    faces.add(walls(simple, ground, ground + height, step), i, WALL)
    faces.add(cap(simple, ground + height, step), i, ROOF)


def columns(buildings: gpd.GeoDataFrame, accepted: np.ndarray, ground: np.ndarray) -> dict[str, list]:
    """What the viewer shows and colours by, one list per column over all buildings."""

    def values(column: str, convert) -> list:
        return [None if pd.isna(v) else convert(v) for v in buildings[column]]

    method = pd.read_parquet(DERIVED / "roof_methods.parquet")["method"].reindex(buildings.index)
    treatment = [None if pd.isna(m) else ROOF_TREATMENTS.index(m) for m in method]
    from_model = np.zeros(len(buildings), dtype=bool)
    from_model[accepted] = True
    measured = (buildings["hsrc"] != "estimate").values
    out = {
        "id": list(range(len(buildings))),
        "src": [0 if m else 1 for m in from_model],
        "rm": [0 if m else t for m, t in zip(from_model, treatment)],
        "g": [round(float(v), 1) for v in ground],
        "h": values("h", float),
        # An estimated height has no roof measurements behind it.
        "h50": [float(v) if known else None for v, known in zip(buildings["h50"], measured)],
        "hmax": [float(v) if known else None for v, known in zip(buildings["hmax"], measured)],
        "est": [0 if known else 1 for known in measured],
    }
    out |= {name: values(column, int) for name, column in INTEGERS.items()}
    out |= {name: values(column, float) for name, column in DECIMALS.items() if name != "h"}
    out |= {name: [int(v) for v in buildings[column]] for name, column in FLAGS.items()}
    out |= {name: values(column, str) for name, column in TEXTS.items()}
    return out


def write_level(name: str, triangles: np.ndarray, owner: np.ndarray, kind: np.ndarray, expected: np.ndarray, centre: np.ndarray, values: dict) -> dict:
    """Cut one level into tiles and write them; returns its entry for index.json."""
    size, step = LEVELS[name]["size"], LEVELS[name]["step"]
    part_size = LEVELS["detail"]["size"]
    across = size // part_size  # detail tiles along one side of a tile of this level
    scale = np.array([step, step, HEIGHT_STEP])
    missing = np.setdiff1d(expected, owner)
    if len(missing):
        raise SystemExit(f"{name}: {len(missing)} buildings have no triangles, such as {missing[:5].tolist()}")
    corner = np.floor(centre / size).astype(np.int64) * size  # south-west corner of each building's tile
    order = np.lexsort((owner, corner[owner, 1], corner[owner, 0]))
    triangles, owner, kind = triangles[order], owner[order], kind[order]
    tile_of = corner[owner]
    starts = np.flatnonzero(np.r_[True, (tile_of[1:] != tile_of[:-1]).any(axis=1)])

    rows, totals = [], np.zeros(5, np.int64)
    for start, end in zip(starts, np.r_[starts[1:], len(owner)]):
        east, north = (int(v) for v in tile_of[start])
        label = f"{name}/{east}_{north}"
        ids, local = np.unique(owner[start:end], return_inverse=True)
        # Number the buildings by the detail tile they are in, then by id.
        part = ((centre[ids] - (east, north)) // part_size).astype(np.int64) @ (1, across)
        order_in_tile = np.lexsort((ids, part))
        place = np.empty(len(ids), np.int64)
        place[order_in_tile] = np.arange(len(ids))
        ids, part, local = ids[order_in_tile], part[order_in_tile], place[local]
        metres = triangles[start:end] - (east, north, 0)
        low, high = metres.min(axis=(0, 1)), metres.max(axis=(0, 1))
        translation = np.rint((low + high) / 2 / scale) * scale
        units = np.rint((metres - translation) / scale).astype(np.int64)
        if np.abs(units).max() > LIMIT:
            worst = ids[local[np.abs(units).max(axis=(1, 2)).argmax()]]
            raise SystemExit(f"{label}: building {worst} reaches further from the tile than positions of {step} m can hold")
        if len(ids) > 65536:
            raise SystemExit(f"{label}: more buildings than _BUILDING can number")

        # One vertex per distinct corner of a building's walls or roof. Sorting the
        # rows sorts the vertices by building.
        corners = np.column_stack([np.repeat(local, 3), np.repeat(kind[start:end], 3), units.reshape(-1, 3)]).astype(np.int32)
        vertices, index = np.unique(corners, axis=0, return_inverse=True)
        index = index.reshape(-1, 3)
        # Drop triangles that rounding left without area.
        a, b, c = (vertices[index[:, n], 2:].astype(np.int64) for n in range(3))
        index = index[np.cross(b - a, c - a).any(axis=1)]
        used = np.unique(index)
        vertices, index = vertices[used], np.searchsorted(used, index)
        index = index[np.argsort(vertices[index[:, 0], 0], kind="stable")]
        of_triangle = vertices[index[:, 0], 0]
        count = np.arange(len(ids) + 1)
        vertex_start, index_start = np.searchsorted(vertices[:, 0], count), 3 * np.searchsorted(of_triangle, count)
        if (np.diff(index_start) == 0).any():
            raise SystemExit(f"{label}: building {ids[np.diff(index_start).argmin()]} has no triangles left after rounding")

        glb_bytes = write_glb(OUT / f"{label}.glb", vertices[:, 2:], vertices[:, 0], vertices[:, 1], index, scale, translation, label)
        sidecar = {"tile": [east, north], "size": size, "buildings": len(ids), "vertexStart": vertex_start.tolist(), "indexStart": index_start.tolist()}
        if across > 1:
            sidecar["parts"] = np.searchsorted(part, np.arange(across * across + 1)).tolist()
        sidecar |= {column: [column_values[i] for i in ids] for column, column_values in values.items()}
        text = json.dumps(sidecar, separators=(",", ":"), ensure_ascii=False).encode()
        (OUT / f"{label}.json").write_bytes(text)
        row = [east, north, len(ids), len(index), len(vertices), glb_bytes, len(text)]
        rows.append(row)
        totals += row[2:]

    print(f"{name}: {len(rows)} tiles, {totals[0]} buildings, {totals[1]} triangles, {totals[3] / 1e6:.1f} MB of meshes and {totals[4] / 1e6:.1f} MB of building lists")
    return {
        "tileSize": size,
        "mesh": f"{name}/{{east}}_{{north}}.glb",
        "list": f"{name}/{{east}}_{{north}}.json",
        "scale": scale.tolist(),
        "tileColumns": ["east", "north", "buildings", "triangles", "vertices", "meshBytes", "listBytes"],
        "tiles": rows,
        "totals": dict(zip(["tiles", "buildings", "triangles", "vertices", "meshBytes", "listBytes"], [len(rows), *totals.tolist()])),
    }


def main() -> None:
    started = time.time()
    buildings = gpd.read_parquet(DERIVED / "buildings.parquet")
    if buildings.crs.to_epsg() != 25832:
        raise SystemExit("the footprints are not in EPSG:25832")
    footprints = shapely.make_valid(buildings.geometry.values)
    everything = np.arange(len(buildings))

    # The level ground under each building, from the height grids the viewer draws.
    within = shapely.get_coordinates(shapely.point_on_surface(footprints))
    ground = np.round(ground_level(within[:, 0], within[:, 1]), 1)

    check, triangles, owner, is_wall, model_ground = model_faces(buildings, np.load(RAW / "citymodel" / "faces.npz"))
    accepted = check.index[check["agrees"]].values
    triangles[:, :, 2] = heights_above_ground(triangles, owner, is_wall, model_ground) + ground[owner][:, None]
    triangles[:, :, :2] = snap(triangles[:, :, :2], LEVELS["detail"]["step"])
    triangles[:, :, 2] = snap(triangles[:, :, 2], HEIGHT_STEP)
    triangles = face_outward(triangles, is_wall)
    kind = np.where(is_wall, WALL, ROOF).astype(np.uint8)

    from_model = np.zeros(len(buildings), dtype=bool)
    from_model[accepted] = True
    roofs = gpd.read_parquet(DERIVED / "roof_shapes.parquet").sort_values(["id", "top"], kind="stable")
    levels: dict[int, list] = {}
    for i, base, top, shape in zip(roofs["id"].values, roofs["base"].values, roofs["top"].values, roofs.geometry.values):
        levels.setdefault(int(i), []).append((float(base), float(top), shape))
    heights = buildings["h"].values
    drawn, coarse = Faces(), Faces()
    large = buildings["area"].values >= COARSE_MIN_AREA
    for i in everything:
        if not from_model[i]:
            from_footprint(drawn, i, footprints[i], levels.get(i), heights[i], ground[i])
        if large[i]:
            block(coarse, i, footprints[i], heights[i], ground[i])
    footprint_triangles, footprint_owner, footprint_kind = drawn.arrays()
    stepped = sum(1 for i in levels if not from_model[i])
    print(f"{len(accepted)} buildings from the city model, {stepped} from the footprint with roof levels, {len(buildings) - len(accepted) - stepped} as flat blocks")

    if OUT.exists():
        shutil.rmtree(OUT)
    centre = shapely.get_coordinates(shapely.centroid(buildings.geometry.values))
    values = columns(buildings, accepted, ground)
    detail = write_level(
        "detail",
        np.concatenate([triangles, footprint_triangles]),
        np.concatenate([owner, footprint_owner]),
        np.concatenate([kind, footprint_kind]),
        everything,
        centre,
        values,
    )
    detail["sources"] = {"model": len(accepted), "footprint": len(buildings) - len(accepted)}
    coarse_level = write_level("coarse", *coarse.arrays(), everything[large], centre, {column: values[column] for column in COARSE_COLUMNS})
    coarse_level |= {"minArea": COARSE_MIN_AREA, "simplified": COARSE_SIMPLIFY, "columns": ["vertexStart", "indexStart", "parts", *COARSE_COLUMNS]}

    index = {
        "crs": "EPSG:25832",
        "heights": "DVR90, metres above sea level",
        "axes": "x east, y north, z up; metres",
        "area": list(AREA_UTM),
        "naming": "{level}/{east}_{north}: the tile's south-west corner in whole metres; .glb is the mesh, .json its buildings",
        "position": "(east, north, 0) + node translation + node scale * POSITION (int16, KHR_mesh_quantization); a level's scale is the same in all its tiles, the translation is each tile's own",
        "winding": "anticlockwise seen from outside",
        "attributes": {
            "POSITION": "int16 VEC3",
            "_BUILDING": {"type": "uint16 VEC2", "components": ["the building's place in the tile's .json", "the kind of face"], "kinds": ["wall", "roof"]},
        },
        "columns": {
            "id": "row in buildings.parquet, the id the old tiles use",
            "vertexStart": "building k has vertices vertexStart[k] up to vertexStart[k + 1]",
            "indexStart": "building k has indices indexStart[k] up to indexStart[k + 1], three per triangle",
            "parts": "coarse only: buildings parts[k] up to parts[k + 1] are in detail tile k of the coarse tile, counted eastwards then northwards from its south-west corner",
            "src": {"meaning": "what the detail level draws the building from", "values": SOURCES},
            "rm": {"meaning": "roof treatment; null if the building never had roof parts", "values": ROOF_TREATMENTS},
            "g": "ground level under the building, metres above sea level; the heights below are above it",
            "h": "height, metres",
            "h50": "median roof height, metres",
            "hmax": "highest roof point, metres",
            "est": "1 if the height is estimated from the floor count",
            "area": "footprint, m2",
            "osm": "OpenStreetMap id: w for way or r for relation, then the number",
            "year": "construction year",
            "use": "BBR use code",
            "floors": "floors",
            "save": "preservation value, 1 to 9",
            "dw": "dwellings the road noise is modelled for",
            "db": "road noise by day, dB",
            "dbn": "road noise by night, dB",
            "listed": "1 if listed",
            "green": "1 if it has a green roof",
            "name": "name",
            "architect": "architect",
            "wall": "BBR code of the outer walls' material (byg032)",
            "roofing": "BBR code of the roof covering (byg033)",
        },
        "buildings": len(buildings),
        "levels": {"detail": detail, "coarse": coarse_level},
    }
    (OUT / "index.json").write_text(json.dumps(index, separators=(",", ":")) + "\n")
    # What the viewer needs to find the tiles; the rest it reads from the tiles themselves.
    write_entry(
        "buildings",
        {
            "index": "buildings/index.json",
            "kinds": ["wall", "roof"],
            "levels": {
                name: {
                    "size": level["tileSize"],
                    "mesh": "buildings/" + level["mesh"],
                    "list": "buildings/" + level["list"],
                    "tiles": [row[:2] for row in level["tiles"]],
                }
                for name, level in index["levels"].items()
            },
        },
    )
    print(f"done in {time.time() - started:.0f} s")


if __name__ == "__main__":
    main()
