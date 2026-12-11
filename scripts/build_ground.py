# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["shapely>=2.0", "pyproj>=3.6", "rasterio>=1.4", "numpy", "pillow>=10"]
# ///
"""Draw the ground as flat-coloured images for the viewer to drape on the terrain.

Input:
  data/raw/osm/ground_{row}_{col}.json  OpenStreetMap ways and relations (scripts/fetch_osm.py)

Output:
  public/data/ground/tiles/{west}_{south}.webp  one image per square kilometre of the DHM
                                                grid, named by its south-west corner in
                                                metres (EPSG:25832)
  public/data/ground/overview.webp              the whole area in one coarser image, for
                                                the first frame
  public/data/ground/index.json                 the grid, the files with their sizes, the
                                                palette and the attribution
  public/data/manifest.json                     its "ground" entry: where the images are and
                                                what ground each covers, read by the viewer
                                                (scripts/manifest.py)

Every image is north up: the first row of pixels is the northern edge, the first column
the western edge. A pixel is a square of PIXEL metres, and pixel edges lie on whole metres.

Drawn, from the bottom up: sea, land, green areas, lakes and canals, piers, pedestrian
squares, then paths, railways and roads. Only what OpenStreetMap contains is drawn:
no labels, no shading, no buildings (those are 3D). Tunnels are left out.

The sea is not in OpenStreetMap as an area. It is what lies to the right of the
coastline ways, which are drawn with land on their left; see land_polygons().

The viewer has one set of images, the day's, and darkens it at night itself
(src/scene/terrain.js). NIGHT_PALETTE is what the ground should look like then:
with --night the same drawing is made in those colours, into data/derived/ground-night
and without touching the manifest, to compare the viewer's night against.

Run with:  uv run scripts/build_ground.py [--night]
"""

import argparse
import json
import shutil
import time

import numpy as np
import rasterio.features
import shapely
from PIL import Image
from pyproj import Transformer
from rasterio.transform import from_origin

from common import AREA_UTM, DERIVED, RAW, ROOT
from manifest import write_entry

OUT = ROOT / "public" / "data" / "ground"

TILE = 1000  # metres: the DHM kilometre grid
PIXEL = 1.0  # metres per pixel in the tiles
SUPER = 4  # each pixel is the average of SUPER x SUPER samples, which smooths the edges
OVERVIEW_PIXEL = 8  # metres per pixel in the overview
COAST_MARGIN = 100  # metres beyond the area that the coastline is followed

ATTRIBUTION = "© OpenStreetMap contributors, ODbL"
ATTRIBUTION_URL = "https://www.openstreetmap.org/copyright"

# --- Palette --------------------------------------------------------------------
# Every colour of the ground, in the order of the indices drawn into the raster.
# The night variant is a second dict with the same keys.
PALETTE = {
    "water": "#a9cbe0",
    "land": "#ebe8e1",
    "green": "#cfe1c0",  # parks, cemeteries, grass, meadow, scrub, allotments
    "wood": "#bbd5ad",  # forest
    "sand": "#f0e8cc",  # beaches
    "pier": "#dedad2",  # piers, breakwaters and bridge decks
    "plaza": "#f4f2ed",  # pedestrian squares and streets
    "path": "#f7f5f1",  # footpaths, cycle tracks, tracks
    "rail": "#b4b1ab",
    "road": "#ffffff",
    "road_major": "#fbf0d0",  # motorways, trunk and primary roads
}
# The ground by night, without the street lamps: water the darkest, then woods and
# grass, then bare land, and roads the lightest. A rendering choice, like the day's.
NIGHT_PALETTE = {
    "water": "#0b1420",
    "land": "#23252c",
    "green": "#1c2a22",
    "wood": "#17241d",
    "sand": "#2b2a26",
    "pier": "#26272b",
    "plaza": "#2c2d33",
    "path": "#303138",
    "rail": "#1d1e23",
    "road": "#34353d",
    "road_major": "#3a3833",
}
assert list(NIGHT_PALETTE) == list(PALETTE)
COLOUR = {name: index for index, name in enumerate(PALETTE)}

# --- What is drawn ----------------------------------------------------------------
# Tag value -> colour, for areas.
NATURAL = {
    "water": "water",
    "wood": "wood",
    "scrub": "green",
    "heath": "green",
    "grassland": "green",
    "wetland": "green",
    "beach": "sand",
    "sand": "sand",
}
LANDUSE = {
    "basin": "water",
    "reservoir": "water",
    "forest": "wood",
    "grass": "green",
    "meadow": "green",
    "cemetery": "green",
    "allotments": "green",
    "recreation_ground": "green",
    "village_green": "green",
}
LEISURE = {"park": "green", "garden": "green", "golf_course": "green", "dog_park": "green"}
WATER_AREAS = {"riverbank", "dock"}  # waterway values that are areas
STRUCTURES = {"pier", "breakwater", "groyne", "bridge"}  # man_made values

# Waterway value -> width in metres, for those drawn as lines.
WATERWAYS = {"river": 8, "canal": 6, "stream": 2.5, "ditch": 1.5, "drain": 1.5}

# Highway value -> (colour, width in metres, rank). A higher rank is drawn later, on top.
# OpenStreetMap has widths for few roads, so each class gets a typical one. The two
# carriageways of a divided road are separate ways, each with its own width.
HIGHWAYS = {
    "steps": ("path", 2, 0),
    "path": ("path", 2, 0),
    "footway": ("path", 2, 0),
    "bridleway": ("path", 2, 0),
    "cycleway": ("path", 2.5, 1),
    "track": ("path", 3, 2),
    "pedestrian": ("plaza", 5, 3),
    "service": ("road", 3.5, 5),
    "living_street": ("road", 5.5, 6),
    "residential": ("road", 6.5, 7),
    "unclassified": ("road", 6.5, 7),
    "tertiary_link": ("road", 6, 8),
    "tertiary": ("road", 8, 9),
    "secondary_link": ("road", 6, 10),
    "secondary": ("road", 10, 11),
    "primary_link": ("road_major", 7, 12),
    "primary": ("road_major", 11, 13),
    "trunk_link": ("road_major", 7, 14),
    "trunk": ("road_major", 11, 15),
    "motorway_link": ("road_major", 7, 16),
    "motorway": ("road_major", 12, 17),
}
# Pavements and crossings mapped as their own ways run along almost every street and
# would only blur its edge at this scale.
SKIP_FOOTWAYS = {"sidewalk", "crossing"}
# Railway value -> width in metres of one track. Drawn at rank 4: over paths, under roads.
RAILWAYS = {"rail": 3, "light_rail": 3, "subway": 3, "tram": 2}
RAIL_RANK = 4

# Drawing order of the groups. Within "green" the larger area is drawn first, so a
# wood in a park and a lawn in a wood both show.
LAND, GREEN, WATER, STRUCTURE, PLAZA, LINES = range(6)


def load_elements() -> list[dict]:
    """Every way and relation of the download, once."""
    files = sorted((RAW / "osm").glob("ground_*.json"))
    if not files:
        raise SystemExit(f"{RAW / 'osm'} has no ground files. Run scripts/fetch_osm.py first.")
    elements = {}
    for path in files:
        for element in json.loads(path.read_bytes())["elements"]:
            elements[element["type"], element["id"]] = element
    return list(elements.values())


def line(geometry) -> shapely.LineString | None:
    points = [(p["lon"], p["lat"]) for p in geometry or [] if p]
    return shapely.LineString(points) if len(points) >= 2 else None


def area(element) -> shapely.Geometry | None:
    """The polygon of a closed way or a multipolygon relation, or None if it has none."""
    if element["type"] == "way":
        ring = line(element.get("geometry"))
        if ring is None or len(ring.coords) < 4 or not ring.is_closed:
            return None
        return shapely.Polygon(ring)
    rings = {"outer": [], "inner": []}
    for member in element.get("members", []):
        if member["type"] == "way" and (part := line(member.get("geometry"))) is not None:
            rings["inner" if member.get("role") == "inner" else "outer"].append(part)
    if not rings["outer"]:
        return None
    # The rings of a relation come as loose ways, in any order and direction.
    outer, inner = (shapely.union_all(shapely.get_parts(shapely.polygonize(shapely.get_parts(shapely.union_all(lines))))) for lines in (rings["outer"], rings["inner"]))
    return shapely.difference(outer, inner)


def bridge_layer(tags) -> int:
    """How high above the ground a way runs: 0 unless it is on a bridge."""
    if tags.get("bridge", "no") == "no":
        return 0
    try:
        return max(1, int(float(tags.get("layer", 1))))
    except ValueError:
        return 1


def classify(element):
    """What to draw for one element: (colour, width or None for an area, order), or None."""
    tags = element.get("tags", {})
    is_area = element["type"] == "relation" or tags.get("area") == "yes"
    underground = tags.get("tunnel", "no") not in ("no", "building_passage") or tags.get("location") == "underground"

    if (kind := tags.get("highway")) is not None:
        if kind in ("pedestrian", "footway") and is_area:
            return "plaza", None, (PLAZA,)
        if kind not in HIGHWAYS or is_area or underground or tags.get("footway") in SKIP_FOOTWAYS:
            return None
        colour, width, rank = HIGHWAYS[kind]
        return colour, width, (LINES, bridge_layer(tags), rank)
    if (kind := tags.get("railway")) in RAILWAYS:
        if underground:
            return None
        return "rail", RAILWAYS[kind], (LINES, bridge_layer(tags), RAIL_RANK)
    if (kind := tags.get("waterway")) is not None:
        if kind in WATER_AREAS:
            return "water", None, (WATER,)
        if kind in WATERWAYS and not underground and element["type"] == "way":
            return "water", WATERWAYS[kind], (WATER,)
        return None
    if tags.get("man_made") in STRUCTURES:
        # A pier is mapped as an outline where it is wide and as a single line where not.
        return "pier", None if area(element) is not None else 2.5, (STRUCTURE,)
    colour = NATURAL.get(tags.get("natural")) or LANDUSE.get(tags.get("landuse")) or LEISURE.get(tags.get("leisure"))
    if colour is None and tags.get("amenity") == "grave_yard":
        colour = "green"
    if colour is None:
        return None
    return colour, None, (WATER,) if colour == "water" else (GREEN,)


def to_utm(geometries: np.ndarray) -> np.ndarray:
    transformer = Transformer.from_crs(4326, 25832, always_xy=True)
    return shapely.transform(geometries, lambda lonlat: np.column_stack(transformer.transform(lonlat[:, 0], lonlat[:, 1])))


def land_polygons(coastlines: np.ndarray, box: shapely.Polygon) -> np.ndarray:
    """The land inside `box`, from coastline ways in EPSG:25832.

    The coastline and the edge of the box cut the box into faces. A coastline way has
    land on its left and sea on its right, so each stretch of coast votes for the face
    on either side of it, weighted by its length. Every face touches a coastline, and
    a face that got votes both ways would mean a way drawn backwards: that is reported.
    """
    network = shapely.union_all([*shapely.intersection(coastlines, box), box.exterior])
    faces = shapely.get_parts(shapely.polygonize(shapely.get_parts(network)))
    tree = shapely.STRtree(faces)

    votes = np.zeros((len(faces), 2))  # land, sea
    for way in coastlines:
        xy = shapely.get_coordinates(way)
        step = np.diff(xy, axis=0)
        length = np.hypot(step[:, 0], step[:, 1])
        keep = length > 0.5
        middle, step, length = (xy[:-1] + step / 2)[keep], step[keep], length[keep]
        left = np.column_stack([-step[:, 1], step[:, 0]]) / length[:, None]
        for side, offset in enumerate((0.25, -0.25)):
            points = shapely.points(middle + left * offset)
            point, face = tree.query(points, predicate="within")
            np.add.at(votes[:, side], face, length[point])

    is_land = votes[:, 0] > votes[:, 1]
    total = votes.sum(axis=1)
    disputed = np.minimum(votes[:, 0], votes[:, 1]) > 0.02 * np.maximum(total, 1)
    print(
        f"coastline: {len(coastlines)} ways cut the area into {len(faces)} faces, {is_land.sum()} of them land "
        f"({shapely.area(faces[is_land]).sum() / 1e6:.1f} of {box.area / 1e6:.1f} km2)"
    )
    if (total == 0).any() or disputed.any():
        raise SystemExit(
            f"coastline: {(total == 0).sum()} faces touch no coastline and {disputed.sum()} have coast facing both ways; "
            "land and sea cannot be told apart"
        )
    return faces[is_land]


def on_bridge(tags) -> bool:
    """Whether an element is carried by a bridge, or is the outline of one."""
    return tags.get("man_made") == "bridge" or (("highway" in tags or "railway" in tags) and bridge_layer(tags) > 0)


def shapes(part: str = "all"):
    """Everything to draw, in drawing order: polygons in EPSG:25832 and a colour index for each.

    `part` is "all", or "ground" for what lies on the ground alone, or "decks" for
    what is on a bridge alone; the decks come without the land.
    """
    elements = load_elements()
    geometries, colours, widths, orders, coast = [], [], [], [], []
    for element in elements:
        tags = element.get("tags", {})
        if tags.get("natural") == "coastline" and element["type"] == "way":
            if (way := line(element.get("geometry"))) is not None:
                coast.append(way)
            continue
        if (drawn := classify(element)) is None:
            continue
        if part != "all" and on_bridge(tags) != (part == "decks"):
            continue
        colour, width, order = drawn
        geometry = area(element) if width is None else line(element.get("geometry"))
        if geometry is None or geometry.is_empty:
            continue
        geometries.append(geometry)
        colours.append(COLOUR[colour])
        widths.append(width or 0)
        orders.append(order)
    print(f"{len(elements)} OpenStreetMap elements, {len(geometries)} drawn, {len(coast)} coastline ways")

    geometries = to_utm(np.array(geometries, dtype=object))
    widths = np.array(widths, float)
    lines = widths > 0
    geometries[lines] = shapely.buffer(geometries[lines], widths[lines] / 2, quad_segs=4)
    # Mending an outline that crosses itself can leave stray lines and points behind;
    # buffering by nothing keeps the polygons only.
    geometries[~lines] = shapely.buffer(shapely.make_valid(geometries[~lines]), 0)
    drawable = ~shapely.is_empty(geometries)
    geometries, colours, orders = geometries[drawable], np.array(colours)[drawable], [order for order, keep in zip(orders, drawable) if keep]

    if part == "decks":
        drawing_order = sorted(range(len(orders)), key=orders.__getitem__)
        return geometries[drawing_order], np.array(colours, np.uint8)[drawing_order]

    west, south, east, north = AREA_UTM
    m = COAST_MARGIN
    land = land_polygons(to_utm(np.array(coast, dtype=object)), shapely.box(west - m, south - m, east + m, north + m))

    size = shapely.area(geometries)
    keys = [(LAND, 0.0)] * len(land) + [order + (-size[i],) if order == (GREEN,) else order for i, order in enumerate(orders)]
    geometries = np.concatenate([land, geometries])
    colours = np.concatenate([np.full(len(land), COLOUR["land"]), colours]).astype(np.uint8)
    drawing_order = sorted(range(len(keys)), key=keys.__getitem__)
    return geometries[drawing_order], colours[drawing_order]


def render(tree: shapely.STRtree, geometries, colours, west: int, south: int, rgb: np.ndarray) -> np.ndarray:
    """One tile as pixels of red, green and blue, as floats: (rows, columns, 3)."""
    count = round(TILE / PIXEL)
    samples = count * SUPER
    # The tree answers in any order; the index order is the drawing order.
    inside = np.sort(tree.query(shapely.box(west, south, west + TILE, south + TILE), predicate="intersects"))
    index = np.full((samples, samples), COLOUR["water"], np.uint8)
    if len(inside):
        rasterio.features.rasterize(
            zip(geometries[inside], colours[inside].tolist()),
            out=index,
            transform=from_origin(west, south + TILE, PIXEL / SUPER, PIXEL / SUPER),
        )
    return rgb[index].reshape(count, SUPER, count, SUPER, 3).mean(axis=(1, 3), dtype=np.float32)


def shrink(pixels: np.ndarray, factor: int) -> np.ndarray:
    rows, columns, _ = pixels.shape
    return pixels.reshape(rows // factor, factor, columns // factor, factor, 3).mean(axis=(1, 3))


def save(pixels: np.ndarray, path) -> int:
    """Write an image and return its size in bytes.

    Lossless WebP: flat colours with smoothed edges pack well, and a lossy format
    would leave ripples along every road edge to save a fifth of the size.
    """
    Image.fromarray(np.round(pixels).astype(np.uint8), "RGB").save(path, lossless=True, method=6)
    return path.stat().st_size


def manifest_entry(index: dict) -> dict:
    """What the viewer needs of index.json, with paths from the data folder."""
    overview = index["overview"]
    return {
        "index": "ground/index.json",
        "attribution": index["attribution"],
        # Every image is north up and covers its bounds exactly: west, south, east, north.
        "overview": {
            "file": f"ground/{overview['file']}",
            "bounds": overview["bounds"],
            "pixel": overview["pixelSize"],
            "width": overview["width"],
            "height": overview["height"],
        },
        "tiles": {
            "path": "ground/tiles/{west}_{south}.webp",
            "size": index["tileSize"],
            "pixel": index["pixelSize"],
            "pixels": index["tilePixels"],
            # South-west corners in metres.
            "list": [[tile["west"], tile["south"]] for tile in index["tiles"]],
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--night", action="store_true", help="draw in the night palette, into data/derived/ground-night, for comparison only")
    night = parser.parse_args().night
    palette = NIGHT_PALETTE if night else PALETTE
    out = DERIVED / "ground-night" if night else OUT

    started = time.time()
    geometries, colours = shapes()
    tree = shapely.STRtree(geometries)
    rgb = np.array([[int(colour[i : i + 2], 16) for i in (1, 3, 5)] for colour in palette.values()], np.float32)

    if out.exists():
        shutil.rmtree(out)
    (out / "tiles").mkdir(parents=True)

    west, south, east, north = AREA_UTM
    factor = round(OVERVIEW_PIXEL / PIXEL)
    small = round(TILE / OVERVIEW_PIXEL)
    overview = np.zeros(((north - south) // OVERVIEW_PIXEL, (east - west) // OVERVIEW_PIXEL, 3), np.float32)
    tiles = []
    for y in range(south, north, TILE):
        for x in range(west, east, TILE):
            pixels = render(tree, geometries, colours, x, y, rgb)
            name = f"tiles/{x}_{y}.webp"
            tiles.append({"west": x, "south": y, "file": name, "bytes": save(pixels, out / name)})
            row, column = (north - y - TILE) // OVERVIEW_PIXEL, (x - west) // OVERVIEW_PIXEL
            overview[row : row + small, column : column + small] = shrink(pixels, factor)
        print(f"row {y}: {sum(tile['bytes'] for tile in tiles) / 1e6:.1f} MB so far")
    overview_bytes = save(overview, out / "overview.webp")

    index = {
        "crs": "EPSG:25832",
        "bounds": [west, south, east, north],
        "orientation": "north up: the first row of pixels is the northern edge, the first column the western edge",
        "format": "image/webp",
        "tileSize": TILE,
        "pixelSize": PIXEL,
        "tilePixels": round(TILE / PIXEL),
        "naming": "tiles/{west}_{south}.webp, the tile's south-west corner in metres",
        "overview": {
            "file": "overview.webp",
            "bounds": [west, south, east, north],
            "pixelSize": OVERVIEW_PIXEL,
            "width": overview.shape[1],
            "height": overview.shape[0],
            "bytes": overview_bytes,
        },
        "attribution": ATTRIBUTION,
        "attributionUrl": ATTRIBUTION_URL,
        "palette": palette,
        "tiles": tiles,
    }
    (out / "index.json").write_text(json.dumps(index, indent=1) + "\n")
    if not night:
        write_entry("ground", manifest_entry(index))

    sizes = [tile["bytes"] for tile in tiles]
    largest = tiles[int(np.argmax(sizes))]
    print(
        f"{len(tiles)} tiles, {sum(sizes) / 1e6:.1f} MB; the largest is {largest['file']} at {largest['bytes'] / 1e3:.0f} kB; "
        f"overview {overview.shape[1]} x {overview.shape[0]}, {overview_bytes / 1e3:.0f} kB; {time.time() - started:.0f} s"
    )


if __name__ == "__main__":
    main()
