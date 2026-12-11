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

What OpenStreetMap says is on a bridge is not part of the ground: the ground goes on
under it. A bridge is its own meshes, the kinds "deck_road", "deck_path" and so on, and
"deck_side" for its edge. A deck's height is measured: the terrain's plus what the lidar
surface model has above the terrain there (the cache of scripts/build_buildings.py).
For a road or path on a bridge that is read along its centre line: every 2 m the height
that 35 in 100 of the samples across the deck are under, which leaves out cars, railings
and towers, then evened out along the bridge. A deck is level across, and what is within
15 m of such a line takes its height. A bridge with no road on it, a railway's, is read
sample by sample. Where one bridge crosses over another, both get the upper one's height.

Input:
  data/raw/osm/ground_{row}_{col}.json     OpenStreetMap ways and relations (scripts/fetch_osm.py)
  data/raw/dhm/ndsm_{east}_{north}.npz     lidar surface above terrain at 1 m (scripts/build_buildings.py)
  public/data/terrain/{east}_{north}.bin   the terrain's kilometre tiles (scripts/build_heights.py)

Output, per square kilometre of the terrain's grid:
  public/data/groundmesh/{east}_{north}.bin   the triangles
  public/data/groundmesh/{east}_{north}.json  the roads of the square as centre lines
  public/data/groundmesh/index.json           which squares there are, and the layout of a file

A .bin file is little-endian:
  uint32  number of kinds, K
  K times: uint32 kind (index into "kinds" of index.json), uint32 vertices, uint32 indices
  then for each kind in turn: its vertices as int16 x, y, z and its indices, as uint16
  where the kind has no more than 65536 vertices and as uint32 where it has more,
  each block padded to a multiple of 4 bytes.

The files hold what the pages read and no more: of a road its class, its name, whether
it is on a bridge and its line.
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
import rasterio.features
import shapely
from pyproj import Transformer
from rasterio.transform import from_origin

import build_ground
from build_ground import HIGHWAYS, PALETTE, bridge_layer, classify, line, load_elements, to_utm
from common import RAW, ROOT

PUBLIC = ROOT / "public" / "data"
OUT = PUBLIC / "groundmesh"

XZ_STEP = 1 / 32  # metres
Y_STEP = 1 / 100
GROUND_KINDS = list(PALETTE)
KINDS = GROUND_KINDS + [f"deck_{kind}" for kind in GROUND_KINDS] + ["deck_side"]
DECK = len(GROUND_KINDS)  # a deck's kind is this much above its surface's
DECK_SIDE = KINDS.index("deck_side")

DECK_WINDOW = 3  # metres to each side that a deck's height is taken over
DECK_SHARE = 35  # the percentile of the lidar samples in the window that is the deck
DECK_DEPTH = 0.8  # metres the edge of a deck hangs down
DECK_PAD = 8  # metres around a square that the lidar is read for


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


class Lidar:
    """The lidar surface's height above the terrain at any point, from the cached tiles."""

    def __init__(self):
        self.tiles = {}

    def tile(self, kx: int, ky: int) -> np.ndarray | None:
        if (kx, ky) not in self.tiles:
            path = RAW / "dhm" / f"ndsm_{kx * 1000}_{ky * 1000}.npz"
            self.tiles[kx, ky] = np.load(path)["cm"] if path.exists() else None
        return self.tiles[kx, ky]

    def at(self, east: np.ndarray, north: np.ndarray) -> np.ndarray:
        """Metres above the terrain; nan where there is no tile."""
        out = np.full(east.shape, np.nan, np.float32)
        kx, ky = np.floor(east / 1000).astype(int), np.floor(north / 1000).astype(int)
        for x, y in set(zip(kx.ravel().tolist(), ky.ravel().tolist())):
            tile = self.tile(x, y)
            if tile is None:
                continue
            here = (kx == x) & (ky == y)
            column = np.clip((east[here] - x * 1000).astype(int), 0, 999)
            row = np.clip((y * 1000 + 1000 - north[here]).astype(int), 0, 999)
            out[here] = tile[row, column] / 100
        return out


class Profiles:
    """The height above the terrain along every road and path that is on a bridge."""

    STEP = 2.0  # metres between the places a deck is read
    REACH = 15.0  # metres from a centre line that its height holds

    def __init__(self, lines: np.ndarray, widths: list[float], lidar: Lidar):
        self.lines = lines
        self.tree = shapely.STRtree(lines)
        self.stations, self.heights = [], []
        for way, width in zip(lines, widths):
            length = way.length
            stations = np.linspace(0, length, max(2, int(np.ceil(length / self.STEP)) + 1))
            centre = shapely.get_coordinates(shapely.line_interpolate_point(way, stations))
            ahead = shapely.get_coordinates(shapely.line_interpolate_point(way, np.minimum(stations + 0.5, length)))
            behind = shapely.get_coordinates(shapely.line_interpolate_point(way, np.maximum(stations - 0.5, 0)))
            along = ahead - behind
            along /= np.maximum(np.hypot(along[:, 0], along[:, 1]), 1e-9)[:, None]
            across = np.column_stack([-along[:, 1], along[:, 0]])
            offsets = np.arange(-width / 2, width / 2 + 0.01, 1.0)
            shifts = np.array([-1.0, 0.0, 1.0])
            points = centre[:, None, None, :] + across[:, None, None, :] * offsets[None, :, None, None] + along[:, None, None, :] * shifts[None, None, :, None]
            samples = lidar.at(points[..., 0], points[..., 1]).reshape(len(stations), -1)
            samples[np.isnan(samples).all(axis=1)] = 0
            heights = np.nanpercentile(samples, DECK_SHARE, axis=1)
            # Evened out along the bridge: what stands out over a few metres is not the deck.
            padded = np.pad(heights, 3, mode="edge")
            heights = np.median(np.lib.stride_tricks.sliding_window_view(padded, 7), axis=1)
            padded = np.pad(heights, 2, mode="edge")
            heights = np.lib.stride_tricks.sliding_window_view(padded, 5).mean(axis=1)
            self.stations.append(stations)
            self.heights.append(heights)

    def at(self, east: np.ndarray, north: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """The height above the terrain of the decks near each point, and how far the nearest centre line is.

        Every centre line within REACH counts, the nearer the more, so the lanes and
        cycle tracks of one bridge make one even deck.
        """
        shape = east.shape
        east, north = east.ravel(), north.ravel()
        height = np.zeros(east.shape)
        weight = np.zeros(east.shape)
        distance = np.full(east.shape, np.inf)
        if len(self.lines) and east.size:
            points = shapely.points(east, north)
            point, way = self.tree.query(points, predicate="dwithin", distance=self.REACH)
            apart = shapely.distance(points[point], self.lines[way])
            along = shapely.line_locate_point(self.lines[way], points[point])
            high = np.zeros(len(point))
            for i in np.unique(way):
                here = way == i
                high[here] = np.interp(along[here], self.stations[i], self.heights[i])
            share = (1 - apart / self.REACH) ** 2 + 1e-6
            np.add.at(height, point, high * share)
            np.add.at(weight, point, share)
            np.minimum.at(distance, point, apart)
        return (height / np.maximum(weight, 1e-9)).reshape(shape), distance.reshape(shape)


class Decks:
    """How far above the terrain the bridges of one square are, from the lidar surface model."""

    def __init__(self, shape, west: float, south: float, size: float):
        self.west, self.north = int(np.floor(west)) - DECK_PAD, int(np.ceil(south + size)) + DECK_PAD
        n = int(np.ceil(size)) + 2 * DECK_PAD
        above = np.zeros((n, n), np.float32)
        for kx in range(self.west // 1000, (self.west + n) // 1000 + 1):
            for ky in range((self.north - n) // 1000, self.north // 1000 + 1):
                path = RAW / "dhm" / f"ndsm_{kx * 1000}_{ky * 1000}.npz"
                if not path.exists():
                    continue
                tile = np.load(path)["cm"].astype(np.float32) / 100
                # The part of the tile that lies in the window, in rows and columns of each.
                c0, c1 = max(self.west, kx * 1000), min(self.west + n, kx * 1000 + 1000)
                r0, r1 = max(self.north - n, ky * 1000), min(self.north, ky * 1000 + 1000)
                if c0 >= c1 or r0 >= r1:
                    continue
                above[self.north - r1 : self.north - r0, c0 - self.west : c1 - self.west] = tile[ky * 1000 + 1000 - r1 : ky * 1000 + 1000 - r0, c0 - kx * 1000 : c1 - kx * 1000]
        self.mask(above, shape, n)

    def mask(self, above, shape, n):
        mask = rasterio.features.rasterize([(shape, 1)], out_shape=(n, n), transform=from_origin(self.west, self.north, 1, 1), all_touched=True).astype(bool)
        on_deck = np.where(mask, above, np.nan)
        w = DECK_WINDOW
        padded = np.pad(on_deck, w, constant_values=np.nan)
        rows, columns = np.nonzero(np.any(np.lib.stride_tricks.sliding_window_view(np.pad(mask, w), (2 * w + 1, 2 * w + 1)), axis=(2, 3)))
        self.above = np.zeros((n, n), np.float32)
        if len(rows):
            windows = np.lib.stride_tricks.sliding_window_view(padded, (2 * w + 1, 2 * w + 1))[rows, columns].reshape(len(rows), -1)
            self.above[rows, columns] = np.nanpercentile(windows, DECK_SHARE, axis=1)

    def at(self, east: np.ndarray, north: np.ndarray) -> np.ndarray:
        """Metres above the terrain at points in EPSG:25832, between the pixels' centres."""
        n = self.above.shape[0]
        column = np.clip(east - self.west - 0.5, 0, n - 1.001)
        row = np.clip(self.north - north - 0.5, 0, n - 1.001)
        c, r = np.floor(column).astype(int), np.floor(row).astype(int)
        fc, fr = column - c, row - r
        a = self.above
        return (a[r, c] * (1 - fc) + a[r, c + 1] * fc) * (1 - fr) + (a[r + 1, c] * (1 - fc) + a[r + 1, c + 1] * fc) * fr


def partition(tree, geometries, colours, box, sea: bool = True) -> dict[int, shapely.Geometry]:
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
    open_sea = shapely.difference(box, covered) if sea else shapely.Polygon()
    if not open_sea.is_empty:
        seen.setdefault(KINDS.index("water"), []).append(open_sea)
    return {kind: polygons_only(shapely.union_all(parts)) for kind, parts in seen.items()}


def polygons_only(geometry) -> shapely.Geometry:
    parts = [part for part in shapely.get_parts(geometry) if part.geom_type == "Polygon" and part.area > 1e-4]
    return shapely.MultiPolygon(parts)


def triangles(shape, west: float, south: float, size: float, spacing: float) -> np.ndarray:
    """`shape` as triangles, cut along the terrain's sample lines: (n, 3, 2) east and north."""
    whole, cut = cells_of(shape, west, south, size, spacing)
    iy, ix = np.nonzero(whole)
    return np.concatenate([squares(ix, iy, np.ones(len(ix), int), west, south, spacing), cut])


def squares(ix, iy, cells, west: float, south: float, spacing: float) -> np.ndarray:
    """Two triangles for each square of `cells` cells a side whose south-west cell is ix, iy: (n, 3, 2)."""
    x0, y0 = west + ix * spacing, south + iy * spacing
    x1, y1 = x0 + cells * spacing, y0 + cells * spacing
    a = np.stack([np.column_stack([x0, y0]), np.column_stack([x1, y0]), np.column_stack([x1, y1])], axis=1)
    b = np.stack([np.column_stack([x0, y0]), np.column_stack([x1, y1]), np.column_stack([x0, y1])], axis=1)
    return np.concatenate([a, b]).reshape(-1, 3, 2)


def cells_of(shape, west: float, south: float, size: float, spacing: float) -> tuple[np.ndarray, np.ndarray]:
    """The cells between the terrain's samples that lie wholly in `shape`, as (n, n) from the
    south-west, and the rest of the shape as triangles cut along the cells' edges: (m, 3, 2)."""
    n = round(size / spacing)
    edges = np.arange(n + 1) * spacing
    xs, ys = np.meshgrid(west + edges[:-1], south + edges[:-1])
    cells = shapely.box(xs.ravel(), ys.ravel(), xs.ravel() + spacing, ys.ravel() + spacing)
    shapely.prepare(shape)
    touched = shapely.intersects(shape, cells)
    whole = touched & shapely.contains_properly(shape, cells)
    cut = touched & ~whole

    out = []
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
    return whole.reshape(n, n), np.concatenate(out) if out else np.zeros((0, 3, 2))


FLAT = 0.03  # metres the ground may differ from the two triangles that stand in for a square of it
LARGEST = 32  # cells along the side of the largest such square


def merge_flat(wholes: dict[int, np.ndarray], heights: np.ndarray) -> tuple[dict[int, list], np.ndarray]:
    """Draw flat ground with fewer triangles.

    `wholes` is, for each kind, the cells that lie wholly in it; `heights` the terrain's
    samples at the cells' corners, from the south-west. A square of 2, 4, ... LARGEST
    cells a side that is all of one kind, and whose samples all lie within FLAT of the
    two triangles across it, is drawn as those two triangles. Returns for each kind its
    squares as [(ix, iy, cells), ...] in arrays, and the heights to use at the corners:
    where the side of a square passes a sample, the sample is moved onto the side, so
    that the smaller squares along it meet it without a gap.
    """
    n = next(iter(wholes.values())).shape[0] if wholes else 0
    levels = []
    size = 2
    while size <= LARGEST and size <= n:
        levels.append(size)
        size *= 2
    # Bottom up: which squares of each size are of one kind and flat.
    fits = {}
    for kind, whole in wholes.items():
        below = whole
        for s in levels:
            m = n // s
            k = np.arange(s + 1) / s
            j, i = np.meshgrid(k, k, indexing="ij")  # j north, i east, as shares of the square
            block = np.lib.stride_tricks.sliding_window_view(heights, (s + 1, s + 1))[: m * s : s, : m * s : s]
            h00, hs0, h0s, hss = (block[:, :, a, b][:, :, None, None] for a, b in ((0, 0), (0, s), (s, 0), (s, s)))
            lower = h00 + (hs0 - h00) * i + (hss - hs0) * j  # the triangle south-east of the diagonal
            upper = h00 + (h0s - h00) * j + (hss - h0s) * i
            flat = (np.abs(block - np.where(j <= i, lower, upper)) <= FLAT / 2).all(axis=(2, 3))
            half = below.shape[0] // 2 * 2
            quads = below[:half, :half].reshape(half // 2, 2, half // 2, 2).all(axis=(1, 3))[:m, :m]
            below = quads & flat
            fits[kind, s] = below
    # Top down: the largest square that fits is the one drawn.
    out = {kind: [] for kind in wholes}
    moved = heights.copy()
    fixed = np.zeros(heights.shape, bool)
    taken = {kind: np.zeros((n, n), bool) for kind in wholes}
    for s in reversed(levels):
        for kind in wholes:
            fit = fits[kind, s]
            covered = taken[kind][: fit.shape[0] * s, : fit.shape[1] * s].reshape(fit.shape[0], s, fit.shape[1], s).any(axis=(1, 3))
            iy, ix = np.nonzero(fit & ~covered)
            if not len(ix):
                continue
            out[kind].append((ix * s, iy * s, np.full(len(ix), s)))
            for y, x in zip(iy * s, ix * s):
                taken[kind][y : y + s, x : x + s] = True
                t = np.arange(1, s) / s
                # Each side, from one corner to the other, and the samples it passes.
                for (r0, c0), (r1, c1) in (((y, x), (y, x + s)), ((y + s, x), (y + s, x + s)), ((y, x), (y + s, x)), ((y, x + s), (y + s, x + s))):
                    rows = np.linspace(r0, r1, s + 1).astype(int)[1:-1]
                    columns = np.linspace(c0, c1, s + 1).astype(int)[1:-1]
                    free = ~fixed[rows, columns]
                    moved[rows[free], columns[free]] = (moved[r0, c0] + (moved[r1, c1] - moved[r0, c0]) * t)[free]
                    fixed[rows, columns] = True
    for kind, whole in wholes.items():
        iy, ix = np.nonzero(whole & ~taken[kind])
        out[kind].append((ix, iy, np.ones(len(ix), int)))
    return out, moved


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
        data = indices.astype("<u2" if len(vertices) <= 65536 else "<u4").tobytes()
        blocks.append(data + b"\0" * (-len(data) % 4))
    return b"".join(blocks)


def surface(tris: np.ndarray, west: float, south: float, height) -> tuple[np.ndarray, np.ndarray]:
    """Triangles in the plane as packed vertices and indices; `height(east, north)` gives each corner's."""
    points = tris.reshape(-1, 2)
    x = np.round((points[:, 0] - west) / XZ_STEP).astype(np.int64)
    z = np.round((points[:, 1] - south) / XZ_STEP).astype(np.int64)
    unique, indices = np.unique(x * 100000 + z, return_inverse=True)
    ux, uz = unique // 100000, unique % 100000
    y = height(west + ux * XZ_STEP, south + uz * XZ_STEP)
    faces = indices.reshape(-1, 3)
    faces = faces[(faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])]
    return np.column_stack([ux, np.round(y / Y_STEP), uz]), faces.ravel()


def deck_sides(outline, box, west: float, south: float, height) -> tuple[np.ndarray, np.ndarray] | None:
    """The edge of the decks inside `box` as a wall hanging down from it."""
    edges = shapely.segmentize(shapely.intersection(outline, box), 2.0)
    vertices, faces = [], []
    for part in shapely.get_parts(edges):
        if part.geom_type != "LineString":
            continue
        xy = shapely.get_coordinates(part)
        top = height(xy[:, 0], xy[:, 1])
        x, z = (xy[:, 0] - west) / XZ_STEP, (xy[:, 1] - south) / XZ_STEP
        start = sum(len(v) for v in vertices)
        vertices.append(np.column_stack([np.concatenate([x, x]), np.concatenate([top, top - DECK_DEPTH]) / Y_STEP, np.concatenate([z, z])]))
        k = len(xy)
        i = start + np.arange(k - 1)
        faces.append(np.column_stack([i, i + 1, i + 1 + k, i, i + 1 + k, i + k]).ravel())
    if not vertices:
        return None
    return np.round(np.concatenate(vertices)), np.concatenate(faces)


def build_tile(kx, ky, terrain, ground, decks, profiles, road_tree, roads, facts) -> dict | None:
    tiles = terrain["tiles"]
    size, spacing, offset = tiles["size"], tiles["spacing"], terrain["offset"]
    heights = load_heights(terrain, kx, ky)
    if heights is None:
        return None
    west, south = kx * size + offset, ky * size + offset
    box = shapely.box(west, south, west + size, south + size)

    def on_ground(east, north):
        return height_at(heights, spacing, east - west, south + size - north)

    meshes, counts = [], {}

    def add(kind, vertices, indices):
        if len(indices):
            meshes.append((kind, vertices, indices))
            counts[KINDS[kind]] = len(indices) // 3

    parts = {kind: cells_of(shape, west, south, size, spacing) for kind, shape in sorted(partition(*ground, box).items()) if not shape.is_empty}
    merged, moved = merge_flat({kind: whole for kind, (whole, _) in parts.items()}, heights[::-1])
    heights = moved[::-1]  # on_ground reads these from here on
    for kind, (_, cut) in parts.items():
        blocks = [squares(ix, iy, cells, west, south, spacing) for ix, iy, cells in merged[kind]]
        add(kind, *surface(np.concatenate([*blocks, cut]), west, south, on_ground))

    # The bridges, each corner as high above the ground as the lidar has the deck.
    deck_tree, deck_shapes, deck_colours = decks
    crossing = deck_tree.query(box, predicate="intersects")
    on_deck = on_ground
    if len(crossing):
        whole = shapely.union_all(deck_shapes[crossing])
        above = Decks(shapely.intersection(whole, box.buffer(DECK_PAD)), west, south, size)

        def on_deck(east, north):
            east, north = np.asarray(east, float), np.asarray(north, float)
            height, distance = profiles.at(east, north)
            return on_ground(east, north) + np.where(distance < Profiles.REACH, height, above.at(east, north))

        for kind, shape in sorted(partition(*decks, box, sea=False).items()):
            if not shape.is_empty:
                add(DECK + kind, *surface(triangles(shape, west, south, size, spacing), west, south, on_deck))
        if (sides := deck_sides(whole.boundary, box, west, south, on_deck)) is not None:
            add(DECK_SIDE, *sides)

    name = f"{kx}_{ky}"
    data = pack(meshes)
    (OUT / f"{name}.bin").write_bytes(data)

    ways = []
    for i in np.sort(road_tree.query(box, predicate="intersects")):
        for part in shapely.get_parts(shapely.intersection(roads[i], box)):
            if part.geom_type != "LineString" or part.length < 0.05:
                continue
            xy = shapely.get_coordinates(part)
            ys = (on_deck if facts[i].get("bridge") else on_ground)(xy[:, 0], xy[:, 1])
            points = np.column_stack([xy[:, 0] - west, ys, xy[:, 1] - south])
            kept = {key: facts[i][key] for key in ("kind", "name", "bridge") if key in facts[i]}
            ways.append({**kept, "points": np.round(points, 2).tolist()})
    (OUT / f"{name}.json").write_text(json.dumps({"roads": ways}, separators=(",", ":"), ensure_ascii=False))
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
    geometries, colours = build_ground.shapes("ground")
    ground = (shapely.STRtree(geometries), geometries, colours)
    deck_shapes, deck_colours = build_ground.shapes("decks")
    decks = (shapely.STRtree(deck_shapes), deck_shapes, deck_colours)
    roads, facts = road_lines(load_elements())
    road_tree = shapely.STRtree(roads)
    bridges = [i for i, fact in enumerate(facts) if fact.get("bridge")]
    profiles = Profiles(roads[bridges], [facts[i]["width"] for i in bridges], Lidar())
    print(f"{len(bridges)} stretches of road and path on bridges read from the lidar")
    print(f"shapes ready after {time.time() - started:.0f} s; {len(roads)} road centre lines")

    OUT.mkdir(parents=True, exist_ok=True)
    index_path = OUT / "index.json"
    built = {tuple(square) for square in json.loads(index_path.read_text())["tiles"]} if index_path.exists() else set()
    total = 0
    for kx, ky in squares:
        t0 = time.time()
        tile = build_tile(kx, ky, terrain, ground, decks, profiles, road_tree, roads, facts)
        if tile is None:
            continue
        built.add((kx, ky))
        total += tile["bytes"]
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
        "tiles": sorted(built),
    }
    index_path.write_text(json.dumps(index, separators=(",", ":")))
    print(f"{len(built)} squares in {index_path}; {total / 1e6:.0f} MB of triangles written")


if __name__ == "__main__":
    main()
