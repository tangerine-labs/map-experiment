# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "rasterio>=1.4", "numpy", "pandas", "pyarrow"]
# ///
"""Give every building a roof colour and a wall colour, without looking at any of them.

Roof colour is measured: the median colour of the spring orthophoto (GeoDanmark
Ortofoto, 0.5 m per pixel here) inside the footprint. Wall colour cannot be seen
from above, so it is inferred from the register: the wall material code picks a
small set of typical shades (for brick, the construction year picks the set) and
a hash of the building's id picks one shade from it, so a street is not one flat
colour and the choice is the same on every run.

Both are stored as a colour and as an index into a short palette, so a viewer can
use either. Nothing else is made up: no windows and no facade patterns.

Inputs:
  data/derived/buildings.parquet  footprints with wall material and year (scripts/build_buildings.py)
  GeoDanmark Ortofoto, fetched here from Datafordeler's WMS and cached in
  data/raw/orto/. Needs DATAFORDELER_API_KEY in .env.

Output:
  data/derived/colours.parquet    one row per footprint, in the same order and with the
                                  same id (row number) and osm_id as buildings.parquet:
                                    wall, roofing  BBR's material codes (byg032, byg033)
                                    wall_set       the set of shades the wall colour is from
                                    wc, rc         wall and roof colour as palette indexes
                                    wall_colour    the wall shade picked; not measured
                                    roof_colour    the roof colour measured in the orthophoto
  data/derived/palettes.json      the roof and wall palettes

Run with:  uv run scripts/build_colours.py
"""

import json
import urllib.error
import urllib.parse
import urllib.request
import zlib
from concurrent.futures import ThreadPoolExecutor

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio
import rasterio.features
import shapely
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

from common import AREA_UTM, DERIVED, RAW, env

WMS = "https://wms.datafordeler.dk/GeoDanmarkOrto/orto_foraar/1.0.0/WMS"
LAYER = "orto_foraar_12_5"  # the latest spring flight, 12.5 cm; resampled by the service
TILE = 1000  # metres per orthophoto tile
PIXELS = 2000  # 0.5 m per pixel: plenty for a colour, and 0.2 GB for the whole area
ORTO_CACHE = RAW / "orto"
INSET = 1.0  # metres trimmed off the footprint, so walls and the street do not leak in
ROOF_COLOURS = 48  # size of the roof palette

# Wall shades by BBR wall material (byg032). Brick is split by construction year:
# plastered and painted fronts before industrial brick, red brick in the decades
# around 1900, yellow brick in the mid-century estates, a mix since.
BRICK = 1
BRICK_ERAS = [
    (1860, ["#d9b77a", "#e3d3b0", "#c98f6b", "#b9c0b4", "#d6c9a8"]),
    (1930, ["#9c4a36", "#8a3f30", "#a85a3c", "#7a3b2e", "#c9a25e"]),
    (1980, ["#cfae6d", "#c9a25e", "#d8bd84", "#b8935a", "#9c4a36"]),
    (9999, ["#a0553d", "#c9b48a", "#7d6a5c", "#d9d2c3", "#5e5a57"]),
]
BRICK_UNDATED = BRICK_ERAS[1][1]
WALL_SHADES = {
    2: ["#d8d4c8", "#e6e1d3", "#c9c3b3"],  # lightweight concrete blocks
    3: ["#b5b3ab", "#c9c7bd", "#9a9a94"],  # fibre cement boards
    10: ["#b5b3ab", "#c9c7bd", "#9a9a94"],
    4: ["#d9b25a", "#c96f3b", "#e8e0cc"],  # half-timbering
    5: ["#3a3633", "#7a2e22", "#8a6f52", "#5b4a3a"],  # wood: tarred, red-painted, bare
    6: ["#bdb9b0", "#a9a6a0", "#cfcac0"],  # concrete elements
    8: ["#8f979c", "#6f777d", "#aab2b6"],  # metal
    11: ["#dcdcd6", "#c8c8c2"],  # PVC
    12: ["#6f8f9c", "#5a7a88", "#86a3ad"],  # glass
}
WALL_UNKNOWN = ["#bfb8a8", "#a8a294", "#cfc8b8"]  # other, none, or no register record


# --- Orthophoto ---------------------------------------------------------------


def orthophoto(x: int, y: int) -> np.ndarray:
    """One tile of the orthophoto as an array of (rows, columns, 3). Cached as JPEG."""
    cache = ORTO_CACHE / f"orto_{x}_{y}.jpg"
    if not cache.exists():
        params = {
            "apikey": env("DATAFORDELER_API_KEY"),
            "SERVICE": "WMS", "REQUEST": "GetMap", "VERSION": "1.3.0",
            "LAYERS": LAYER, "STYLES": "", "FORMAT": "image/jpeg", "CRS": "EPSG:25832",
            "BBOX": f"{x},{y},{x + TILE},{y + TILE}", "WIDTH": PIXELS, "HEIGHT": PIXELS,
        }
        request = urllib.request.Request(f"{WMS}?{urllib.parse.urlencode(params)}")
        for attempt in range(4):
            try:
                with urllib.request.urlopen(request, timeout=180) as response:
                    data = response.read()
                    is_image = response.headers.get("Content-Type", "").startswith("image/")
                if is_image:
                    ORTO_CACHE.mkdir(parents=True, exist_ok=True)
                    cache.write_bytes(data)
                    break
            except urllib.error.HTTPError as error:
                # Never let the URL into an error message: it carries the API key.
                if error.code < 500 and error.code != 429:
                    raise SystemExit(f"Orthophoto request failed: HTTP {error.code} {error.read()[:300]!r}") from None
            except (urllib.error.URLError, TimeoutError):
                pass
        else:
            raise SystemExit(f"Orthophoto tile {x},{y} kept failing; run again to resume")
    with MemoryFile(cache.read_bytes()) as memory, memory.open() as dataset:
        return np.moveaxis(dataset.read([1, 2, 3]), 0, -1)


def roof_colours(geometries: gpd.GeoSeries) -> np.ndarray:
    """The median orthophoto colour inside each footprint, as (n, 3) floats; NaN where unseen."""
    geoms = geometries.values
    inner = shapely.buffer(geoms, -INSET)
    inner = np.where(shapely.is_empty(inner), geoms, inner)
    index = shapely.STRtree(geoms)
    anchors = shapely.get_coordinates(shapely.point_on_surface(geoms))
    west, south, east, north = AREA_UTM
    tiles = [
        (x, y, hits)
        for x in range(west, east, TILE)
        for y in range(south, north, TILE)
        if len(hits := index.query(shapely.box(x, y, x + TILE, y + TILE), predicate="intersects"))
    ]
    print(f"{len(tiles)} orthophoto tiles of 1 km2 contain buildings")

    scale = TILE / PIXELS
    parts = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        photos = pool.map(lambda tile: orthophoto(tile[0], tile[1]), tiles)
        for done, ((x, y, hits), photo) in enumerate(zip(tiles, photos), 1):
            labels = rasterio.features.rasterize(
                [(inner[i], int(i) + 1) for i in hits],
                out_shape=(PIXELS, PIXELS),
                transform=from_origin(x, y + TILE, scale, scale),
                dtype="int32",
            )
            inside = labels > 0
            samples = pd.DataFrame(photo[inside], columns=["r", "g", "b"]).assign(i=labels[inside] - 1)
            # Footprints too small or thin to cover a pixel centre: sample one point.
            missed = np.setdiff1d(hits, samples["i"].unique())
            col = np.floor((anchors[missed, 0] - x) / scale).astype(int)
            row = np.floor((y + TILE - anchors[missed, 1]) / scale).astype(int)
            here = (col >= 0) & (col < PIXELS) & (row >= 0) & (row < PIXELS)
            points = pd.DataFrame(photo[row[here], col[here]], columns=["r", "g", "b"]).assign(i=missed[here])
            grouped = pd.concat([samples, points]).groupby("i")
            parts.append(grouped[["r", "g", "b"]].median().assign(n=grouped.size()))
            if done % 25 == 0 or done == len(tiles):
                print(f"  {done}/{len(tiles)} tiles")

    # A building on a tile edge was measured in each tile; keep the larger piece.
    best = pd.concat(parts).sort_values("n", ascending=False)
    best = best[~best.index.duplicated()]
    return best[["r", "g", "b"]].reindex(range(len(geoms))).to_numpy(dtype=float)


def palette_of(colours: np.ndarray, size: int) -> tuple[np.ndarray, np.ndarray]:
    """Reduce colours to `size` representative ones (k-means). Returns palette and index per colour."""
    rng = np.random.default_rng(0)
    centres = colours[rng.choice(len(colours), size, replace=False)].copy()
    for _ in range(30):
        nearest = np.argmin(((colours[:, None, :] - centres[None, :, :]) ** 2).sum(axis=2), axis=1)
        for k in range(size):
            if (members := colours[nearest == k]).size:
                centres[k] = members.mean(axis=0)
    # Dark to light, so the palette reads sensibly and the output is stable.
    order = np.argsort(centres.sum(axis=1))
    rank = np.empty(size, dtype=int)
    rank[order] = np.arange(size)
    return centres[order], rank[nearest]


# --- Walls --------------------------------------------------------------------


def wall_palette() -> tuple[list[str], dict]:
    """All wall shades as one list, and where each set of shades starts in it."""
    sets = {f"brick{i}": shades for i, (_, shades) in enumerate(BRICK_ERAS)}
    sets |= {f"m{code}": shades for code, shades in WALL_SHADES.items()}
    sets["unknown"] = WALL_UNKNOWN
    palette, start = [], {}
    for name, shades in sets.items():
        start[name] = (len(palette), len(shades))
        palette += shades
    return palette, start


def wall_set(material, year) -> str:
    if material == BRICK:
        if pd.isna(year):
            return "brick1"
        return next(f"brick{i}" for i, (before, _) in enumerate(BRICK_ERAS) if year < before)
    return f"m{int(material)}" if material in WALL_SHADES else "unknown"


def hex_colour(rgb) -> str:
    return "#" + "".join(f"{int(round(v)):02x}" for v in rgb)


def main() -> None:
    buildings = gpd.read_parquet(DERIVED / "buildings.parquet")

    measured = roof_colours(buildings.geometry)
    seen = ~np.isnan(measured[:, 0])
    print(f"{seen.mean():.1%} of footprints have a measured roof colour")
    roofs, rc = palette_of(measured[seen], ROOF_COLOURS)
    error = np.abs(roofs[rc] - measured[seen]).mean()
    print(f"roof palette of {ROOF_COLOURS}: mean error {error:.1f} of 255 per channel")

    walls, start = wall_palette()
    sets = [wall_set(m, y) for m, y in zip(buildings["wall"], buildings["year"])]
    pick = [zlib.crc32(osm_id.encode()) for osm_id in buildings["osm_id"]]
    wc = [start[s][0] + p % start[s][1] for s, p in zip(sets, pick)]
    print("wall shade sets:", pd.Series(sets).value_counts().to_dict())

    colours = pd.DataFrame(
        {
            "id": np.arange(len(buildings)),
            "osm_id": buildings["osm_id"].values,
            # Absent where no register record was matched to the footprint.
            "wall": buildings["wall"].astype("Int16").values,
            "roofing": buildings["roofing"].astype("Int16").values,
            "wall_set": sets,
            "wc": wc,
            "wall_colour": [walls[i] for i in wc],
        }
    )
    colours["rc"] = pd.array(np.full(len(colours), pd.NA), dtype="Int16")
    colours.loc[seen, "rc"] = rc
    colours["roof_colour"] = None
    colours.loc[seen, "roof_colour"] = [hex_colour(c) for c in measured[seen]]
    colours.to_parquet(DERIVED / "colours.parquet")
    (DERIVED / "palettes.json").write_text(
        json.dumps({"roofs": [hex_colour(c) for c in roofs], "walls": walls}, indent=2) + "\n"
    )
    print(f"wrote {len(colours)} rows to data/derived/colours.parquet")


if __name__ == "__main__":
    main()
