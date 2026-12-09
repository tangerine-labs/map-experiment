# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "rasterio>=1.4", "pillow>=10", "numpy", "pandas", "pyarrow", "scipy"]
# ///
"""Measure every municipal tree in the lidar surface and write the numbers a viewer needs to draw it.

The municipality's tree register gives a point per tree. Around each point the
0.4 m lidar surface is read to find how tall the tree is, how wide its crown is,
which way the crown leans and how quickly it narrows towards the top. A tree is
then a trunk and five stacked crown levels, all given as numbers in the output,
so a viewer can build it from prisms, cones or anything else.

Each tree found in the lidar also gets a crown profile: how far its crown reaches
in each of 12 directions at each of 6 heights, read from the same surface. With
that a viewer can give every crown its own measured outline. A tree the lidar does
not show gets no profile.

What the lidar cannot see is the underside of a crown: it only records the highest
surface. The crown's lower edge is therefore assumed (see CROWN_BASE).

Inputs:
  data/raw/kk/trae_basis.geojson  the tree register        (scripts/fetch_kk.py)
  data/derived/buildings.parquet  footprints, masked out   (scripts/build_buildings.py)
  public/data/terrain/            the ground the viewer draws (scripts/build_heights.py)
  DHM surface and terrain at 0.4 m, cached in data/raw/dhm/ by scripts/build_roofs.py;
  tiles that script did not need are fetched here (DATAFORDELER_API_KEY in .env).

Output:
  data/derived/trees.parquet     one row per register tree, in the register's order
  public/data/trees/trees.bin    the same trees as fixed-width binary records
  public/data/trees/index.json   the layout of those records, the tables their text
                                 fields point into, and the sources and licences
  public/data/manifest.json      gets a "trees" entry that says where those two are

Run with:  uv run scripts/build_trees.py
"""

import colorsys
import json
import zlib
from functools import lru_cache

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio.features
import shapely
from rasterio.transform import from_origin
from scipy.ndimage import distance_transform_edt, grey_closing, median_filter

from build_buildings import DHM_CACHE, TILE
from build_roofs import PIXELS, RES, height_above_ground
from common import AREA_UTM, DERIVED, RAW, ROOT, read_manifest, write_manifest

OUT = ROOT / "public" / "data" / "trees"
DATA = ROOT / "public" / "data"

REACH = 12.0  # metres; the widest crown radius looked for
WINDOW = round(REACH / RES)  # pixels from a tree to the edge of the window read around it
PAD = WINDOW + 8  # pixels of the neighbouring elevation tiles added around each tile
RING = 0.8  # metres; the crown is followed outward from the trunk in rings this wide
TOP_SEARCH = 2.0  # metres around the register point in which the tree's top is looked for
MIN_HEIGHT = 2.0  # metres; anything lower is not taken as a tree in the lidar
CLOSE = 5  # pixels; gaps this wide in a crown are filled
# A pixel can be part of a tree's crown when the tree is at most this much
# farther away than the nearest register tree, so neighbouring crowns overlap a little.
SHARE = (1.3, 1.0)  # times the nearest tree's distance, plus metres
COVER = 0.33  # share of a ring that has to be crown for the crown to go on
FLOOR = 0.3  # share of the tree's height below which the surface is not crown
RISE = 0.15  # share of the tree's height the surface may rise outward before it is a neighbour
MIN_CROWN = 0.6  # metres; smallest crown radius drawn

# The crown profile: the crown's reach in SECTORS directions at LEVELS heights.
SECTORS = 12  # sector j is centred on j * 30 degrees, anticlockwise from east
LEVELS = 6  # evenly spaced from the profile's base up to, but not including, the top
PROFILE_STEP = 0.05  # metres per unit of the byte a reach is stored in: up to 12.75 m
SUBPIXELS = 5  # a pixel is split this many times each way when shared between sectors

# Trees the lidar does not show (planted after the survey, or gone since) are
# drawn as a newly planted tree of the size the municipality plants.
SAPLING = {"h": 4.5, "r": 0.9}

# Where the crown starts, as a share of the tree's height. The lidar sees only the
# top surface, so this is a guess: street and park trees are pruned up, conifers
# keep their branches lower down.
CROWN_BASE = {"broadleaf": 0.30, "conifer": 0.12}

# Radius of the crown levels as a share of the crown radius, bottom to top: one
# level narrowing in underneath, the full width, then three narrowing to the top.
LEVEL_RADII = (0.65, 1.0, 0.85, 0.65, 0.4)
# The levels above the widest one start where the measured crown has narrowed to
# these shares of its radius, but always leave the top rounded off a little.
LEVEL_STARTS = (0.93, 0.75, 0.53)
LEVEL_LATEST = (0.66, 0.80, 0.92)  # as a share of the way from the widest level to the top
LEVEL_EVEN = (0.40, 0.65, 0.85)  # the same, for trees the lidar does not show

CONIFERS = {
    "Fyr", "Gran", "Ædelgran", "Lærk", "Taks", "Thuja", "Vandgran", "Dværgcypres", "Ceder", "Douglasgran", "Hemlock",
    "Ene", "Araucarie", "Nøddetaks", "Blommetaks", "Flodceder", "Rødtræ", "Taxodium, ikke navngivet på dansk",
    "Sequoiadendron, ikke navngivet på dansk",
}
# Hue, lightness and saturation of the leaves; each tree is moved a little from these.
LEAVES = {
    "broadleaf": (0.27, 0.36, 0.42),
    "conifer": (0.37, 0.25, 0.38),
    "light": (0.22, 0.44, 0.45),  # birch, willow, robinia, ash, honey locust: pale, airy crowns
    "dark": (0.30, 0.29, 0.40),  # beech, chestnut, elm, alder, oak
}
LIGHT = {"Birk", "Pil", "Robinie", "Ask", "Tretorn", "Poppel", "Sølvblad"}
DARK = {"Bøg", "Hestekastanie", "Kastanie", "Elm", "El", "Eg", "Avnbøg"}
LEAF_STEPS = 4  # shades of each leaf colour, so the trees share few distinct colours
BARKS = ("#6b4a32", "#5c4433", "#7a5a3c", "#4f3b2c")
PALE_BARK = "#b9b3a4"  # birch

TREE_KINDS = {"gadetræ": "street", "parktræ": "park", "privat træ": "private"}
# Register columns a viewer shows about a tree, by their name in the output. The
# values stay as the municipality wrote them, in Danish.
TEXTS = {
    "name": "dansk_navn", "species": "traeart", "genus": "slaegtsnavn", "place": "stednavn",
    "crown_class": "kronediameter", "girth_class": "stammeomfang",
}
NOT_GIVEN = ("", "-", "Ikke registreret", "Ikke fastlagt")


def load_register() -> gpd.GeoDataFrame:
    path = RAW / "kk" / "trae_basis.geojson"
    if not path.exists():
        raise SystemExit(f"{path} is missing. Run scripts/fetch_kk.py first.")
    columns = ["uuid", "kategori", "planteaar", *TEXTS.values()]
    # The file is in EPSG:25832, which GeoJSON has no way of saying.
    frame = gpd.read_file(path, columns=columns).set_crs(25832, allow_override=True)
    geoms = frame.geometry.values
    return frame[~(shapely.is_missing(geoms) | shapely.is_empty(geoms))].reset_index(drop=True)


def chance(keys: pd.Series, salt: str) -> np.ndarray:
    """A number from 0 to 1 per tree that is the same on every run."""
    return np.array([zlib.crc32(f"{salt}{key}".encode()) for key in keys]) / 2**32


def colours(trees: pd.DataFrame) -> pd.DataFrame:
    genus = trees["slaegtsnavn"].fillna("")
    group = np.select(
        [genus.isin(CONIFERS), genus.isin(LIGHT), genus.isin(DARK)], ["conifer", "light", "dark"], default="broadleaf"
    )
    step = np.floor(chance(trees["uuid"], "leaf") * LEAF_STEPS)
    warm = (step / (LEAF_STEPS - 1) - 0.5) * 2  # -1 to 1
    leaf = []
    for name, shift in zip(group, warm):
        hue, light, saturation = LEAVES[name]
        r, g, b = colorsys.hls_to_rgb(hue - 0.035 * shift, light + 0.045 * shift, saturation)
        leaf.append(f"#{round(r * 255):02x}{round(g * 255):02x}{round(b * 255):02x}")
    bark = np.array(BARKS)[np.floor(chance(trees["uuid"], "bark") * len(BARKS)).astype(int)]
    bark = np.where(genus == "Birk", PALE_BARK, bark)
    return pd.DataFrame({"conifer": group == "conifer", "leaf": leaf, "bark": bark}, index=trees.index)


@lru_cache(maxsize=12)
def surface(x: int, y: int, fetch: bool) -> np.ndarray | None:
    """Height above ground for one elevation tile. A tile that is not on disk is
    downloaded only when `fetch` is set; otherwise it counts as open ground."""
    west, south, east, north = AREA_UTM
    inside = west <= x < east and south <= y < north
    if inside and (fetch or (DHM_CACHE / f"ndsm04_{x}_{y}.npz").exists()):
        return height_above_ground(x, y)
    return None


def mosaic(x: int, y: int) -> np.ndarray:
    """The elevation tile at (x, y) with PAD pixels of its neighbours around it.

    Neighbours with neither trees nor buildings are not on disk and are not
    worth a download for their edge alone, so a crown stops at such a tile."""
    out = np.zeros((PIXELS + 2 * PAD, PIXELS + 2 * PAD), dtype=np.float32)
    for east in (-1, 0, 1):
        for north in (-1, 0, 1):
            tile = surface(x + east * TILE, y + north * TILE, fetch=east == north == 0)
            if tile is None:
                continue
            row, col = PAD - north * PIXELS, PAD + east * PIXELS  # where the tile's corner lands
            rows = slice(max(row, 0), min(row + PIXELS, out.shape[0]))
            cols = slice(max(col, 0), min(col + PIXELS, out.shape[1]))
            out[rows, cols] = tile[rows.start - row : rows.stop - row, cols.start - col : cols.stop - col]
    return out


# The window read around each tree: every pixel's offset, distance and ring.
OFFSET = np.arange(-WINDOW, WINDOW + 1)
DROW, DCOL = (a.ravel() for a in np.meshgrid(OFFSET, OFFSET, indexing="ij"))
DISTANCE = np.hypot(DROW, DCOL) * RES
RINGS = int(REACH / RING)
IN_RING = (np.minimum((DISTANCE / RING).astype(int), RINGS)[None, :] == np.arange(RINGS)[:, None]).astype(np.float32)
NEAR = DISTANCE <= TOP_SEARCH


def sector_shares() -> np.ndarray:
    """The share of each window pixel that lies in each sector, as (SECTORS, pixels).

    A pixel is 0.4 m wide, which near the trunk is wider than a sector, so each
    pixel is split into SUBPIXELS x SUBPIXELS points that are counted separately."""
    sub = (np.arange(SUBPIXELS) + 0.5) / SUBPIXELS - 0.5
    shares = np.zeros((SECTORS, len(DROW)), dtype=np.float32)
    for down in sub:
        for right in sub:
            angle = np.arctan2(-(DROW + down), DCOL + right)  # anticlockwise from east
            sector = np.floor(angle / (2 * np.pi / SECTORS) + 0.5).astype(int) % SECTORS
            shares[sector, np.arange(len(DROW))] += 1 / SUBPIXELS**2
    return shares


IN_SECTOR = sector_shares()


def smooth(height: np.ndarray) -> np.ndarray:
    """Drop single stray returns, then close the gaps in the crowns: the survey is
    flown before the leaves are out, so the lidar falls through between branches."""
    return grey_closing(median_filter(height, size=3), size=CLOSE)


def measure(height: np.ndarray, nearest: np.ndarray, rows: np.ndarray, cols: np.ndarray) -> dict:
    """Measure the trees at the given pixels. `nearest` holds, per pixel, the
    distance to the nearest register tree, or -1 on buildings."""
    h = height[rows[:, None] + DROW, cols[:, None] + DCOL]
    near = nearest[rows[:, None] + DROW, cols[:, None] + DCOL]
    own = (near >= 0) & (DISTANCE[None, :] <= SHARE[0] * near + SHARE[1])

    top = np.where(own & NEAR, h, 0).max(axis=1)
    # What counts as crown: well above cars and hedges, and above the lower third
    # of the tree, where the lidar is as likely to have hit the ground between branches.
    floor = np.maximum(np.minimum(2.5, 0.6 * top), FLOOR * top)
    canopy = own & (h >= floor[:, None])

    # Follow the crown outward ring by ring and stop where it ends: where less
    # than a third of the ring is crown, where the ring is mostly nearer to other
    # trees, or where the surface starts rising again into a neighbour's crown.
    ring_all = IN_RING.sum(axis=1)
    ring_own = own.astype(np.float32) @ IN_RING.T
    ring_canopy = canopy.astype(np.float32) @ IN_RING.T
    ring_height = (np.where(canopy, h, 0) @ IN_RING.T) / np.maximum(ring_canopy, 1)
    lowest = np.minimum.accumulate(np.where(ring_canopy > 0, ring_height, np.inf), axis=1)
    rising = np.zeros_like(ring_height, dtype=bool)
    rising[:, 1:] = ring_height[:, 1:] > lowest[:, :-1] + np.maximum(1.5, RISE * top)[:, None]
    inner = np.arange(RINGS) * RING
    limit = 0.6 * top + 1.0  # no crown is taken to be much wider than the tree is tall
    stop = (ring_own < 0.15 * ring_all) | (ring_canopy < COVER * ring_own) | rising | (inner[None, :] >= limit[:, None])
    stop[:, :2] = False  # the register point can be a metre off, so always look this far
    edge = np.where(stop.any(axis=1), stop.argmax(axis=1), RINGS) * RING
    crown = canopy & (DISTANCE[None, :] < edge[:, None])

    pixels = crown.sum(axis=1)
    radius = np.sqrt(pixels * RES**2 / np.pi)  # of the circle with the crown's area
    found = (top >= MIN_HEIGHT) & (pixels >= 4)
    count = np.maximum(pixels, 1)

    # The crown's heights from the top down: the n-th says how high the crown
    # still is n pixels wide.
    ranked = -np.sort(-np.where(crown, h, -1), axis=1)

    def height_at(share: float) -> np.ndarray:
        """How high up the crown has narrowed to this share of its radius."""
        nth = np.clip(np.round(share**2 * count).astype(int) - 1, 0, count - 1)
        return ranked[np.arange(len(ranked)), nth]

    def centre(mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        n = np.maximum(mask.sum(axis=1), 1)
        return (mask @ DCOL) * RES / n, -(mask @ DROW) * RES / n  # east, north

    tree_height = np.maximum(height_at(0.14), MIN_HEIGHT)  # the 98th percentile, so one stray return is not the top
    crown_edge = height_at(0.98)

    # The profile: at each of LEVELS heights, the crown surface at or above that
    # height is shared out between the sectors, and a sector's reach is the radius
    # of the slice of a circle with the same area. Nothing is filled in or smoothed
    # beyond what smooth() did to the surface.
    profile = np.zeros((len(rows), LEVELS, SECTORS), dtype=np.float32)
    for level in range(LEVELS):
        at = crown_edge + (tree_height - crown_edge) * level / LEVELS
        area = (crown & (h >= at[:, None])).astype(np.float32) @ IN_SECTOR.T * RES**2
        profile[:, level, :] = np.sqrt(area * SECTORS / np.pi)

    upper = crown & (h >= height_at(LEVEL_STARTS[1])[:, None])
    return {
        "found": found,
        "h": tree_height,
        "r": np.clip(radius, MIN_CROWN, limit),
        "edge": crown_edge,
        "starts": np.stack([height_at(share) for share in LEVEL_STARTS], axis=1),
        "lean": np.stack(centre(crown), axis=1),
        "top_lean": np.stack(centre(upper), axis=1),
        "profile": profile,
    }


def shorten(vectors: np.ndarray, longest: np.ndarray) -> np.ndarray:
    length = np.hypot(vectors[:, 0], vectors[:, 1])
    return vectors * np.minimum(1, longest / np.maximum(length, 1e-6))[:, None]


def measure_all(trees: gpd.GeoDataFrame, only_tiles=None) -> tuple[np.ndarray, dict]:
    buildings = gpd.read_parquet(DERIVED / "buildings.parquet", columns=["geometry"]).geometry.values
    building_index = shapely.STRtree(buildings)
    px, py = trees.geometry.x.values, trees.geometry.y.values
    n = len(trees)

    found = np.zeros(n, dtype=bool)
    out = {
        "h": np.zeros(n), "r": np.zeros(n), "edge": np.zeros(n),
        "starts": np.zeros((n, 3)), "lean": np.zeros((n, 2)), "top_lean": np.zeros((n, 2)),
        "profile": np.zeros((n, LEVELS, SECTORS), dtype=np.float32),
    }
    tile_x = (px // TILE).astype(int) * TILE
    tile_y = (py // TILE).astype(int) * TILE
    tiles = only_tiles or sorted(set(zip(tile_x.tolist(), tile_y.tolist())))
    for done, (x, y) in enumerate(tiles, 1):
        west, north = x - PAD * RES, y + TILE + PAD * RES
        side = PIXELS + 2 * PAD
        height = smooth(mosaic(x, y))

        # How far each pixel is from the nearest register tree: neighbours with
        # touching crowns share the canopy between them.
        col = np.floor((px - west) / RES).astype(int)
        row = np.floor((north - py) / RES).astype(int)
        around = (col >= 0) & (col < side) & (row >= 0) & (row < side)
        bare = np.ones((side, side), dtype=bool)
        bare[row[around], col[around]] = False
        nearest = distance_transform_edt(bare).astype(np.float32) * RES
        box = shapely.box(west, north - side * RES, west + side * RES, north)
        hits = building_index.query(box, predicate="intersects")
        if len(hits):
            on_building = rasterio.features.rasterize(
                buildings[hits], out_shape=(side, side), transform=from_origin(west, north, RES, RES), dtype="uint8"
            )
            nearest[on_building > 0] = -1

        here = np.flatnonzero((tile_x == x) & (tile_y == y))
        for part in np.array_split(np.arange(len(here)), max(1, len(here) // 1500)):
            result = measure(height, nearest, row[here[part]], col[here[part]])
            found[here[part]] = result.pop("found")
            for key, values in result.items():
                out[key][here[part]] = values
        if done % 20 == 0 or done == len(tiles):
            print(f"  {done}/{len(tiles)} elevation tiles, {found.sum()} trees found in the lidar")
    return found, out


def ground_height(east: np.ndarray, north: np.ndarray) -> np.ndarray:
    """Metres above sea level under each point, read from the viewer's height grids
    (scripts/build_heights.py) the way the viewer reads them, so that a tree stands
    on the ground as it is drawn."""
    terrain = read_manifest().get("terrain")
    if not terrain:
        raise SystemExit("public/data/manifest.json has no terrain. Run scripts/build_heights.py first.")
    encoding, tiles = terrain["encoding"], terrain["tiles"]
    if (encoding["type"], encoding["endian"]) != ("int16", "little"):
        raise SystemExit("The terrain heights are not little-endian 16-bit integers.")
    west, south, _, _ = terrain["extent"]
    size, spacing, samples, offset = tiles["size"], tiles["spacing"], tiles["samples"], terrain["offset"]
    step = size // spacing  # samples from one tile to the next; a tile's last row and column are its neighbour's first

    # Only the tiles under the points, side by side. A tile that has no file is sea level.
    col, row = (east - offset) / spacing, (north - offset) / spacing  # in samples, northward
    x0, x1 = int(col.min() // step), int((col.max() + 1) // step)
    y0, y1 = int(row.min() // step), int((row.max() + 1) // step)
    listed = {tuple(tile) for tile in tiles["list"]}
    stored = np.zeros(((y1 - y0 + 1) * step + 1, (x1 - x0 + 1) * step + 1), dtype=np.float32)
    for x in range(x0, x1 + 1):
        for y in range(y0, y1 + 1):
            if (x, y) not in listed:
                continue
            path = DATA / tiles["path"].format(east=x, north=y)
            tile = np.frombuffer(path.read_bytes(), dtype="<i2").reshape(samples, samples)
            # Rows in a file run from north to south; here they run northward.
            stored[(y - y0) * step : (y - y0) * step + samples, (x - x0) * step : (x - x0) * step + samples] = tile[::-1]
    col, row = col - x0 * step, row - y0 * step
    c0, r0 = np.floor(col).astype(int), np.floor(row).astype(int)
    fc, fr = col - c0, row - r0
    near = stored[r0, c0] * (1 - fc) + stored[r0, c0 + 1] * fc
    far = stored[r0 + 1, c0] * (1 - fc) + stored[r0 + 1, c0 + 1] * fc
    return (near * (1 - fr) + far * fr) * encoding["unit"]


# --- The binary table -----------------------------------------------------------

# name: (type, count, metres or other unit per stored unit, unit, what it is)
FIELDS = {
    "x": ("u4", 1, 0.01, "m", "Easting, EPSG:25832, less origin[0]. From the register."),
    "y": ("u4", 1, 0.01, "m", "Northing, EPSG:25832, less origin[1]. From the register."),
    "ground": ("i2", 1, 0.01, "m", "Ground under the tree above sea level (DVR90), from the viewer's height grids."),
    "h": ("u2", 1, 0.01, "m", "Height above ground. Measured where the lidar flag is set, else the 4.5 m of a newly planted tree."),
    "crown_r": ("u2", 1, 0.01, "m", "Crown radius: of the circle with the crown's area. Measured where lidar is set, else 0.9 m."),
    "trunk_r": ("u1", 1, 0.01, "m", "Trunk radius. Assumed from the height (0.02 h + 0.12 m, between 0.2 and 0.6), not measured."),
    "z": ("u2", 6, 0.01, "m", "Heights above ground where the five crown levels start, bottom to top, and where the last ends. z[0], the crown's underside, is assumed; the rest follow the measured crown where lidar is set."),
    "lean": ("i1", 2, 0.1, "m", "East and north offset of the crown's middle from the trunk. Measured; zero without lidar."),
    "top_lean": ("i1", 2, 0.1, "m", "East and north offset of the middle of the crown's upper part from the trunk. Measured; zero without lidar."),
    "flags": ("u1", 1, None, None, "Bit 0 lidar: measured in the lidar surface (unset: only in the register, drawn as newly planted). Bit 1 conifer: by the register's genus. Bit 2 profile: the profile fields hold a measurement."),
    "leaf": ("u1", 3, None, "rgb", "Leaf colour. Not measured: one of four greens by genus, varied per tree."),
    "bark": ("u1", 3, None, "rgb", "Bark colour. Not measured: one of four browns, pale for birch."),
    "kind": ("u1", 1, None, None, "Index into tables.kind."),
    "planted": ("u2", 1, 1, "year", "Planting year from the register; 0 where not recorded."),
    "name": ("u2", 1, None, None, "Index into tables.name: Danish name."),
    "species": ("u2", 1, None, None, "Index into tables.species: botanical name."),
    "genus": ("u2", 1, None, None, "Index into tables.genus: Danish genus name."),
    "place": ("u2", 1, None, None, "Index into tables.place: street, park or churchyard."),
    "crown_class": ("u1", 1, None, None, "Index into tables.crown_class: the register's own crown width class, metres."),
    "girth_class": ("u1", 1, None, None, "Index into tables.girth_class: the register's trunk girth class, centimetres."),
    "profile_base": ("u2", 1, 0.01, "m", "Height above ground of the profile's lowest ring. Zero without a profile."),
    "profile": ("u1", LEVELS * SECTORS, PROFILE_STEP, "m", "Crown reach from the trunk per ring and sector, ring by ring from the lowest. Zero without a profile."),
}
RECORD = np.dtype([(name, "<" + kind, (count,)) if count > 1 else (name, "<" + kind) for name, (kind, count, *_) in FIELDS.items()])
TYPES = {"u1": "uint8", "i1": "int8", "u2": "uint16", "i2": "int16", "u4": "uint32"}

SOURCES = [
    {
        "what": "Position, kind, names, planting year, place, crown width and trunk girth classes",
        "source": "Copenhagen Municipality, tree register (trae_basis)",
        "url": "https://www.opendata.dk/city-of-copenhagen/trae-basis-kommunale-traeer",
        "licence": "CC BY 4.0",
    },
    {
        "what": "Height, crown radius, crown levels, lean and crown profile; ground height",
        "source": "Danmarks Højdemodel, surface and terrain models at 0.4 m, Klimadatastyrelsen via Datafordeler; measured here",
        "licence": "CC BY 4.0",
    },
    {
        "what": "Building outlines, used only to leave roofs out of the crowns",
        "source": "OpenStreetMap contributors",
        "licence": "ODbL",
    },
]


def table_of(values: pd.Series) -> tuple[list, np.ndarray]:
    """The distinct texts of a column, sorted, after None at index 0; and each row's index."""
    text = values.map(lambda v: " ".join(v.split()) if isinstance(v, str) else None)
    text = text.where(~text.isin(NOT_GIVEN), None)
    distinct = sorted(text.dropna().unique())
    index = text.map({value: i + 1 for i, value in enumerate(distinct)}).fillna(0).astype(int).values
    return [None, *distinct], index


def rgb(colours: pd.Series) -> np.ndarray:
    return np.array([[int(c[i : i + 2], 16) for i in (1, 3, 5)] for c in colours], dtype=np.uint8)


def write_binary(table: gpd.GeoDataFrame, trees: gpd.GeoDataFrame, profile: np.ndarray, edge: np.ndarray) -> None:
    """Write the trees as fixed-width records, with index.json to read them by."""
    n = len(table)
    origin = AREA_UTM[:2]
    records = np.zeros(n, dtype=RECORD)

    def stored(name: str, values: np.ndarray) -> None:
        """Round to the field's unit, and stop if a value does not fit its type."""
        whole = np.round(np.asarray(values, dtype=float) / (FIELDS[name][2] or 1))
        limits = np.iinfo(RECORD[name].base)
        if whole.min() < limits.min or whole.max() > limits.max:
            raise SystemExit(f"{name} runs from {whole.min()} to {whole.max()}, which does not fit {RECORD[name].base}")
        records[name] = whole

    lidar = table["lidar"].values
    stored("x", table.geometry.x.values - origin[0])
    stored("y", table.geometry.y.values - origin[1])
    stored("ground", table["ground"].values)
    stored("h", table["h"].values)
    stored("crown_r", table["crown_r"].values)
    stored("trunk_r", table["trunk_r"].values)
    stored("z", table[[f"z{i}" for i in range(6)]].values)
    stored("lean", table[["lean_e", "lean_n"]].values)
    stored("top_lean", table[["top_e", "top_n"]].values)
    records["flags"] = lidar * 1 + table["conifer"].values * 2 + lidar * 4
    records["leaf"], records["bark"] = rgb(table["leaf"]), rgb(table["bark"])
    # The height is rounded to 0.1 m, so on a very flat crown the base could end up above it.
    stored("profile_base", np.where(lidar, np.minimum(edge, table["h"].values), 0))
    stored("profile", np.where(lidar[:, None], profile.reshape(n, -1), 0))

    kinds = [None, *sorted(set(TREE_KINDS.values())), "other"]
    records["kind"] = [kinds.index(kind) for kind in trees["kategori"].map(TREE_KINDS).fillna("other")]
    planted = pd.to_numeric(trees["planteaar"], errors="coerce")
    stored("planted", planted.where((planted > 1500) & (planted <= pd.Timestamp.now().year), 0).fillna(0).values)
    tables = {"kind": kinds}
    for name, column in TEXTS.items():
        tables[name], index = table_of(trees[column])
        stored(name, index)

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "trees.bin").write_bytes(records.tobytes())
    index = {
        "file": "trees.bin",
        "count": n,
        "record_bytes": RECORD.itemsize,
        "byte_order": "little-endian",
        "order": "The register's order; a tree's number is its position in the file.",
        "crs": "EPSG:25832",
        "origin": list(origin),
        "fields": [
            {
                "name": name, "type": TYPES[kind], "offset": RECORD.fields[name][1], "count": count,
                **({"scale": scale} if scale else {}), **({"unit": unit} if unit else {}), "about": about,
            }
            for name, (kind, count, scale, unit, about) in FIELDS.items()
        ],
        "flags": {"lidar": 1, "conifer": 2, "profile": 4},
        "levels": {
            "about": "The five crown levels: level i runs from z[i] to z[i + 1] with radius radii[i] * crown_r. "
            "Levels 0 to 4 are centred on the trunk plus 0.5 lean, lean, lean, 0.5 (lean + top_lean) and top_lean.",
            "radii": list(LEVEL_RADII),
        },
        "profile": {
            "about": "Reach of the crown from the trunk, for trees with the profile flag. Ring k is at height "
            "profile_base + k / rings * (h - profile_base) above ground; the crown ends at h. Sector j is centred on "
            "j * 360 / sectors degrees, anticlockwise from east, and is that wide. The byte at k * sectors + j "
            "times scale is the radius, in metres, of the slice of a circle with the same area as the crown "
            "surface in that sector at or above that height, so rings never widen upward. Read from the 0.4 m "
            "surface around the grid cell the register point falls in, after gaps under 2 m in the crown are closed. "
            "The lidar records only the highest surface: nothing below ring 0 is measured.",
            "rings": LEVELS,
            "sectors": SECTORS,
            "scale": PROFILE_STEP,
            "trees": int(lidar.sum()),
        },
        "tables": tables,
        "notes": [
            "The lidar is flown in spring before the leaves are out, so crowns are under-measured: "
            "the laser falls through bare branches, and heights and reaches are those of the branches it hit.",
            "Trees without the lidar flag are in the register but not in the lidar surface: planted after "
            "the survey, too thin to show without leaves, or gone. Their size is a placeholder, not a measurement.",
            "Text values are as the municipality wrote them, in Danish. Index 0 of every table is null: not recorded.",
        ],
        "sources": SOURCES,
    }
    (OUT / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n")
    write_manifest({"trees": {"index": "trees/index.json", "file": "trees/trees.bin", "count": n, "record_bytes": RECORD.itemsize}})
    print(f"wrote {n} records of {RECORD.itemsize} bytes to public/data/trees/trees.bin ({n * RECORD.itemsize / 1e6:.1f} MB)")


def main() -> None:
    trees = load_register()
    n = len(trees)
    print(f"{n} register trees")
    found, out = measure_all(trees)

    look = colours(trees)
    h = np.where(found, out["h"], SAPLING["h"])
    r = np.where(found, out["r"], SAPLING["r"])
    base = np.where(look["conifer"], CROWN_BASE["conifer"], CROWN_BASE["broadleaf"]) * h
    depth = h - base
    # The widest level starts where the lidar sees the crown's edge, but within
    # the lower part of the crown; trees not in the lidar get an even shape.
    edge = np.where(found, out["edge"], base + 0.3 * depth)
    wide = np.clip(edge, base + np.maximum(0.15 * depth, 0.2), base + 0.4 * depth)
    levels = [base, wide]
    for measured, latest, even in zip(out["starts"].T, LEVEL_LATEST, LEVEL_EVEN):
        start = np.where(found, measured, wide + even * (h - wide))
        # Every level is at least this thick. The step is smaller than the gaps
        # in LEVEL_LATEST, so the two limits never cross.
        earliest = levels[-1] + np.minimum(np.maximum(0.08 * depth, 0.2), 0.12 * (h - wide))
        levels.append(np.clip(start, earliest, wide + latest * (h - wide)))
    levels.append(h)
    lean = shorten(np.where(found[:, None], out["lean"], 0), 0.4 * r)
    top_lean = lean + shorten(np.where(found[:, None], out["top_lean"], 0) - lean, 0.3 * r)

    table = gpd.GeoDataFrame(
        {
            "uuid": trees["uuid"],
            "lidar": found,  # False: not in the lidar, drawn as a newly planted tree
            "h": np.round(h, 1),
            "crown_r": np.round(r, 1),
            "trunk_r": np.round(np.clip(0.02 * h + 0.12, 0.2, 0.6), 2),
            # Heights where each crown level starts, bottom to top, and where the last ends.
            **{f"z{i}": np.round(z * 20) / 20 for i, z in enumerate(levels)},
            # How far the crown's middle, and the middle of its upper part, sit from the trunk.
            "lean_e": np.round(lean[:, 0], 1), "lean_n": np.round(lean[:, 1], 1),
            "top_e": np.round(top_lean[:, 0], 1), "top_n": np.round(top_lean[:, 1], 1),
            "conifer": look["conifer"], "leaf": look["leaf"], "bark": look["bark"],
            "ground": np.round(ground_height(trees.geometry.x.values, trees.geometry.y.values), 2),
        },
        geometry=trees.geometry.values,
        crs=25832,
    )
    table.to_parquet(DERIVED / "trees.parquet")
    write_binary(table, trees, out["profile"], out["edge"])
    seen = table[table["lidar"]]
    print(f"wrote {n} trees, {len(seen)} measured in the lidar ({len(seen) / n:.0%})")
    print(f"  height: median {seen['h'].median():.1f} m, 90% under {seen['h'].quantile(0.9):.1f} m, tallest {seen['h'].max():.1f} m")
    print(f"  crown radius: median {seen['crown_r'].median():.1f} m, 90% under {seen['crown_r'].quantile(0.9):.1f} m")


if __name__ == "__main__":
    main()
