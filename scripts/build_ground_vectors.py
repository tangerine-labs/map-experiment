# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["shapely>=2.1", "pyproj>=3.6", "rasterio>=1.4", "numpy", "pillow>=10"]
# ///
"""Build the ground as triangles, one mesh per kind of surface, for the street-level viewer.

The same OpenStreetMap drawing as scripts/build_ground.py makes into images, kept as
shapes: what that script paints over is here cut away, so every point of a tile lies
in exactly one kind of surface (water, land, green, road and so on, the names of
build_ground.PALETTE). The shapes are cut along the lines of the terrain's height
samples and each corner takes the terrain's height, so the ground follows the terrain
as closely as the terrain's own mesh does.

Input:
  data/raw/osm/ground_{row}_{col}.json     OpenStreetMap ways and relations (scripts/fetch_osm.py)
  public/data/terrain/{east}_{north}.bin   the terrain's kilometre tiles (scripts/build_heights.py)

Output, per square kilometre of the terrain's grid:
  public/data/groundmesh/{east}_{north}.bin   the triangles
  public/data/groundmesh/{east}_{north}.json  the roads of the square as centre lines
  public/data/groundmesh/index.json           which squares there are, and the layout of a file

A .bin file is little-endian:
  uint32  number of kinds, K
  K times: uint32 kind (index into "kinds" of index.json), uint32 vertices, uint32 indices
  then for each kind in turn: its vertices as int16 x, y, z and its indices as uint32,
  each block padded to a multiple of 4 bytes.
A vertex is x metres east and z metres north of the square's south-west corner, in
steps of 1/32 m, and y metres above sea level in steps of 1/100 m.

Run with:  uv run scripts/build_ground_vectors.py --around 12.5912,55.6797 --reach 1
           (the square around that longitude and latitude and its neighbours 1 square away)
           uv run scripts/build_ground_vectors.py --all
"""

import argparse
import json
import time

import numpy as np
import shapely
from pyproj import Transformer

import build_ground
from build_ground import HIGHWAYS, PALETTE, bridge_layer, classify, line, load_elements, to_utm
from common import ROOT

PUBLIC = ROOT / "public" / "data"
OUT = PUBLIC / "groundmesh"

XZ_STEP = 1 / 32  # metres
Y_STEP = 1 / 100
KINDS = list(PALETTE)


def terrain_layout() -> dict:
    return json.loads((PUBLIC / "manifest.json").read_text())["terrain"]


def load_heights(terrain: dict, kx: int, ky: int) -> np.ndarray | None:
    """The heights of a square in metres, (rows, columns) with the northern row first."""
    tiles = terrain["tiles"]
    path = PUBLIC / tiles["path"].replace("{east}", str(kx)).replace("{north}", str(ky))
    if not path.exists():
        return None
    n = tiles["samples"]
    return np.frombuffer(path.read_bytes(), "<i2").reshape(n, n) * terrain["encoding"]["unit"]


def height_at(heights: np.ndarray, spacing: float, x: np.ndarray, north_down: np.ndarray) -> np.ndarray:
    """Heights at points `x` metres east of the grid's west edge and `north_down` metres south of its north edge."""
    n = heights.shape[0]
    column = np.clip(x / spacing, 0, n - 1)
    row = np.clip(north_down / spacing, 0, n - 1)
    c = np.minimum(np.floor(column).astype(int), n - 2)
    r = np.minimum(np.floor(row).astype(int), n - 2)
    fc, fr = column - c, row - r
    top = heights[r, c] * (1 - fc) + heights[r, c + 1] * fc
    bottom = heights[r + 1, c] * (1 - fc) + heights[r + 1, c + 1] * fc
    return top * (1 - fr) + bottom * fr


def partition(tree, geometries, colours, box) -> dict[int, shapely.Geometry]:
    """What is seen of each kind inside `box` once everything is drawn in order: kind -> polygons."""
    inside = np.sort(tree.query(box, predicate="intersects"))
    # Neighbours in the drawing order of one kind are one shape.
    runs = []
    for i in inside:
        clipped = shapely.intersection(geometries[i], box)
        if clipped.is_empty:
            continue
        if runs and runs[-1][0] == colours[i]:
            runs[-1][1].append(clipped)
        else:
            runs.append((int(colours[i]), [clipped]))
    seen = {}
    covered = shapely.Polygon()
    for kind, parts in reversed(runs):
        shape = shapely.union_all(parts)
        visible = shapely.difference(shape, covered)
        if not visible.is_empty:
            seen.setdefault(kind, []).append(visible)
        covered = shapely.union(covered, shape)
    # What nothing covers is the sea, as in the images.
    sea = shapely.difference(box, covered)
    if not sea.is_empty:
        seen.setdefault(KINDS.index("water"), []).append(sea)
    return {kind: polygons_only(shapely.union_all(parts)) for kind, parts in seen.items()}


def polygons_only(geometry) -> shapely.Geometry:
    parts = [part for part in shapely.get_parts(geometry) if part.geom_type == "Polygon" and part.area > 1e-4]
    return shapely.MultiPolygon(parts)


def triangles(shape, west: float, south: float, size: float, spacing: float) -> np.ndarray:
    """`shape` as triangles, cut along the terrain's sample lines: (n, 3, 2) east and north."""
    n = round(size / spacing)
    edges = np.arange(n + 1) * spacing
    xs, ys = np.meshgrid(west + edges[:-1], south + edges[:-1])
    cells = shapely.box(xs.ravel(), ys.ravel(), xs.ravel() + spacing, ys.ravel() + spacing)
    shapely.prepare(shape)
    touched = shapely.intersects(shape, cells)
    whole = touched & shapely.contains_properly(shape, cells)
    cut = touched & ~whole

    out = []
    if whole.any():
        x0, y0 = xs.ravel()[whole], ys.ravel()[whole]
        x1, y1 = x0 + spacing, y0 + spacing
        a = np.stack([np.column_stack([x0, y0]), np.column_stack([x1, y0]), np.column_stack([x1, y1])], axis=1)
        b = np.stack([np.column_stack([x0, y0]), np.column_stack([x1, y1]), np.column_stack([x0, y1])], axis=1)
        out += [a, b]
    if cut.any():
        pieces = shapely.intersection(shape, cells[cut])
        pieces = shapely.get_parts(pieces)
        pieces = pieces[(shapely.get_type_id(pieces) == 3) & (shapely.area(pieces) > 1e-6)]
        if len(pieces):
            tris = shapely.get_parts(shapely.get_parts(shapely.constrained_delaunay_triangles(pieces)))
            tris = tris[shapely.area(tris) > 1e-8]
            coords = shapely.get_coordinates(tris).reshape(-1, 4, 2)[:, :3]
            # Counter-clockwise seen from above, whatever the triangulation gave.
            e1, e2 = coords[:, 1] - coords[:, 0], coords[:, 2] - coords[:, 0]
            clockwise = e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0] < 0
            coords[clockwise] = coords[clockwise][:, ::-1]
            out.append(coords)
    return np.concatenate(out) if out else np.zeros((0, 3, 2))


def road_lines(elements) -> tuple[np.ndarray, list[dict]]:
    """The centre line of every road, path and track that is drawn, in EPSG:25832, with what OpenStreetMap says of it."""
    lines, facts = [], []
    for element in elements:
        tags = element.get("tags", {})
        kind = tags.get("highway")
        if element["type"] != "way" or kind not in HIGHWAYS:
            continue
        drawn = classify(element)
        if drawn is None or drawn[1] is None:
            continue
        way = line(element.get("geometry"))
        if way is None:
            continue
        lines.append(way)
        fact = {"id": element["id"], "kind": kind, "width": drawn[1], "surface": drawn[0]}
        if name := tags.get("name"):
            fact["name"] = name
        if tags.get("oneway") in ("yes", "-1") or tags.get("junction") == "roundabout":
            fact["oneway"] = -1 if tags.get("oneway") == "-1" else 1
        if speed := tags.get("maxspeed"):
            fact["maxspeed"] = speed
        if lanes := tags.get("lanes"):
            fact["lanes"] = lanes
        if layer := bridge_layer(tags):
            fact["bridge"] = layer
        facts.append(fact)
    return to_utm(np.array(lines, dtype=object)), facts


def pack(meshes: list[tuple[int, np.ndarray, np.ndarray]]) -> bytes:
    blocks = [np.uint32(len(meshes)).tobytes()]
    for kind, vertices, indices in meshes:
        blocks.append(np.array([kind, len(vertices), len(indices)], "<u4").tobytes())
    for _, vertices, indices in meshes:
        data = vertices.astype("<i2").tobytes()
        blocks.append(data + b"\0" * (-len(data) % 4))
        blocks.append(indices.astype("<u4").tobytes())
    return b"".join(blocks)


def build_tile(kx, ky, terrain, tree, geometries, colours, road_tree, roads, facts) -> dict | None:
    tiles = terrain["tiles"]
    size, spacing, offset = tiles["size"], tiles["spacing"], terrain["offset"]
    heights = load_heights(terrain, kx, ky)
    if heights is None:
        return None
    west, south = kx * size + offset, ky * size + offset
    box = shapely.box(west, south, west + size, south + size)

    meshes, counts = [], {}
    for kind, shape in sorted(partition(tree, geometries, colours, box).items()):
        if shape.is_empty:
            continue
        tris = triangles(shape, west, south, size, spacing)
        if not len(tris):
            continue
        points = tris.reshape(-1, 2)
        x = np.round((points[:, 0] - west) / XZ_STEP).astype(np.int64)
        z = np.round((points[:, 1] - south) / XZ_STEP).astype(np.int64)
        unique, indices = np.unique(x * 100000 + z, return_inverse=True)
        ux, uz = unique // 100000, unique % 100000
        y = height_at(heights, spacing, ux * XZ_STEP, size - uz * XZ_STEP)
        vertices = np.column_stack([ux, np.round(y / Y_STEP), uz])
        faces = indices.reshape(-1, 3)
        faces = faces[(faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])]
        meshes.append((kind, vertices, faces.ravel()))
        counts[KINDS[kind]] = len(faces)

    name = f"{kx}_{ky}"
    data = pack(meshes)
    (OUT / f"{name}.bin").write_bytes(data)

    ways = []
    for i in np.sort(road_tree.query(box, predicate="intersects")):
        for part in shapely.get_parts(shapely.intersection(roads[i], box)):
            if part.geom_type != "LineString" or part.length < 0.05:
                continue
            xy = shapely.get_coordinates(part)
            ys = height_at(heights, spacing, xy[:, 0] - west, south + size - xy[:, 1])
            points = np.column_stack([xy[:, 0] - west, ys, xy[:, 1] - south])
            ways.append({**facts[i], "points": np.round(points, 2).tolist()})
    (OUT / f"{name}.json").write_text(json.dumps({"square": [kx, ky], "roads": ways}, separators=(",", ":")))
    return {"square": [kx, ky], "bytes": len(data), "triangles": counts, "roads": len(ways)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--around", help="longitude,latitude of the square to build")
    parser.add_argument("--reach", type=int, default=1, help="how many squares further out to build with --around")
    parser.add_argument("--all", action="store_true", help="build every square the terrain has")
    args = parser.parse_args()

    terrain = terrain_layout()
    size, offset = terrain["tiles"]["size"], terrain["offset"]
    listed = {tuple(square) for square in terrain["tiles"]["list"]}
    if args.all:
        squares = sorted(listed)
    elif args.around:
        lon, lat = map(float, args.around.split(","))
        east, north = Transformer.from_crs(4326, 25832, always_xy=True).transform(lon, lat)
        cx, cy = int((east - offset) // size), int((north - offset) // size)
        r = args.reach
        squares = [(x, y) for y in range(cy - r, cy + r + 1) for x in range(cx - r, cx + r + 1) if (x, y) in listed]
    else:
        raise SystemExit("Say which squares: --around lon,lat or --all")

    started = time.time()
    geometries, colours = build_ground.shapes()
    tree = shapely.STRtree(geometries)
    roads, facts = road_lines(load_elements())
    road_tree = shapely.STRtree(roads)
    print(f"shapes ready after {time.time() - started:.0f} s; {len(roads)} road centre lines")

    OUT.mkdir(parents=True, exist_ok=True)
    index_path = OUT / "index.json"
    built = {tuple(t["square"]): t for t in json.loads(index_path.read_text())["tiles"]} if index_path.exists() else {}
    for kx, ky in squares:
        t0 = time.time()
        tile = build_tile(kx, ky, terrain, tree, geometries, colours, road_tree, roads, facts)
        if tile is None:
            continue
        built[kx, ky] = tile
        print(f"{kx}_{ky}: {sum(tile['triangles'].values())} triangles, {tile['bytes'] / 1e6:.2f} MB, {tile['roads']} roads, {time.time() - t0:.1f} s")

    index = {
        "attribution": build_ground.ATTRIBUTION,
        "kinds": KINDS,
        "size": size,
        "offset": offset,
        "xzStep": XZ_STEP,
        "yStep": Y_STEP,
        "path": "groundmesh/{east}_{north}.bin",
        "roads": "groundmesh/{east}_{north}.json",
        "tiles": [built[key] for key in sorted(built)],
    }
    index_path.write_text(json.dumps(index, separators=(",", ":")))
    print(f"{len(built)} squares in {index_path}")


if __name__ == "__main__":
    main()
