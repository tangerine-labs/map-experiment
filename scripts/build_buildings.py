# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "rasterio>=1.4", "numpy", "pandas", "pyarrow"]
# ///
"""Measure building heights from Danmarks Højdemodel and join the building register.

Inputs:
  data/raw/osm/*.json            OSM footprints          (scripts/fetch_osm.py)
  data/raw/bbr/buildings.jsonl   BBR building records    (scripts/fetch_bbr.py)
  data/raw/kk/*.geojson          Copenhagen Municipality layers (scripts/fetch_kk.py)
  DHM surface and terrain models, fetched here from Datafordeler's WCS at 1 m and
  cached in data/raw/dhm/. Needs DATAFORDELER_API_KEY in .env.

Output:
  data/derived/buildings.parquet  one row per footprint (EPSG:25832) with heights,
                                  construction year, use and floors, and inside
                                  Copenhagen Municipality also preservation value,
                                  green roof and road noise

Run with:  uv run scripts/build_buildings.py
"""

import json
import re
import urllib.error
import urllib.parse
import urllib.request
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

WCS = "https://wcs.datafordeler.dk/DHMNedboer/dhm_wcs/1.0.0/WCS"
TILE = 1000  # metres per elevation tile; fetched at 1 m per pixel
DHM_CACHE = RAW / "dhm"
OSM_TAGS = ["name", "building", "height", "building:levels", "start_date", "architect", "wikidata"]
STOREY = 3.2  # metres per floor, used only where lidar has no reading for a building


# --- Footprints ---------------------------------------------------------------


def ring(points) -> list[tuple[float, float]]:
    return [(p["lon"], p["lat"]) for p in points]


def relation_polygon(members):
    """Assemble a multipolygon relation: outer rings minus inner rings."""
    lines = {"outer": [], "inner": []}
    for member in members:
        if member["type"] == "way" and len(member.get("geometry") or []) >= 2:
            role = "inner" if member.get("role") == "inner" else "outer"
            lines[role].append(shapely.LineString(ring(member["geometry"])))
    outer = shapely.union_all(shapely.get_parts(shapely.polygonize(lines["outer"])))
    inner = shapely.union_all(shapely.get_parts(shapely.polygonize(lines["inner"])))
    return shapely.difference(outer, inner)


def load_footprints() -> gpd.GeoDataFrame:
    seen, rows = set(), []
    # Only the footprints: the folder also holds what the ground image is drawn from.
    for path in sorted((RAW / "osm").glob("buildings_*.json")):
        for element in json.loads(path.read_bytes())["elements"]:
            osm_id = f"{element['type'][0]}{element['id']}"
            tags = element.get("tags", {})
            if osm_id in seen or tags.get("building") == "no" or tags.get("location") == "underground":
                continue
            seen.add(osm_id)
            if element["type"] == "way":
                points = ring(element.get("geometry") or [])
                if len(points) < 4 or points[0] != points[-1]:
                    continue
                geometry = shapely.Polygon(points)
            else:
                geometry = relation_polygon(element.get("members", []))
            rows.append({"osm_id": osm_id, "geometry": geometry, **{t: tags.get(t) for t in OSM_TAGS}})

    buildings = gpd.GeoDataFrame(rows, crs=4326).to_crs(25832)
    buildings.geometry = shapely.make_valid(buildings.geometry.values)
    # make_valid can return lines and points next to the polygons; keep the polygons.
    buildings.geometry = [
        shapely.union_all([p for p in shapely.get_parts(g) if p.geom_type == "Polygon"])
        for g in buildings.geometry.values
    ]
    buildings = buildings[~buildings.geometry.is_empty & buildings.intersects(shapely.box(*AREA_UTM))]
    buildings = buildings.reset_index(drop=True)
    buildings["area"] = buildings.area.round().astype(int)
    return buildings


# --- Lidar heights ------------------------------------------------------------


def fetch_coverage(coverage: str, x: int, y: int, pixels: int = TILE) -> np.ndarray:
    params = {
        "apikey": env("DATAFORDELER_API_KEY"),
        "SERVICE": "WCS", "REQUEST": "GetCoverage", "VERSION": "1.0.0",
        "COVERAGE": coverage, "FORMAT": "GTiff",
        "CRS": "EPSG:25832", "RESPONSE_CRS": "EPSG:25832",
        "BBOX": f"{x},{y},{x + TILE},{y + TILE}", "WIDTH": pixels, "HEIGHT": pixels,
    }
    request = urllib.request.Request(f"{WCS}?{urllib.parse.urlencode(params)}")
    for attempt in range(4):
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                data = response.read()
            with MemoryFile(data) as memory, memory.open() as dataset:
                return dataset.read(1)
        except urllib.error.HTTPError as error:
            # Never let the URL into an error message: it carries the API key.
            if error.code < 500 and error.code != 429:
                raise SystemExit(f"DHM request failed: HTTP {error.code} {error.read()[:300]!r}") from None
        except (urllib.error.URLError, rasterio.errors.RasterioIOError, TimeoutError):
            pass
    raise SystemExit(f"DHM tile {coverage} {x},{y} kept failing; run again to resume")


def height_above_ground(x: int, y: int) -> np.ndarray:
    """Surface minus terrain for one tile, in metres. Cached as centimetres."""
    cache = DHM_CACHE / f"ndsm_{x}_{y}.npz"
    if cache.exists():
        return np.load(cache)["cm"].astype(np.float32) / 100
    surface = fetch_coverage("dhm_overflade", x, y)
    terrain = fetch_coverage("dhm_terraen", x, y)
    above = np.clip(surface - terrain, 0, 320)
    above[~np.isfinite(above)] = 0
    DHM_CACHE.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(cache, cm=np.round(above * 100).astype(np.int16))
    return above


def lidar_heights(geometries: gpd.GeoSeries) -> pd.DataFrame:
    """Per-footprint height statistics from the 1 m surface-minus-terrain raster.

    Returns a frame indexed like `geometries` with hlow (15th percentile, about eaves
    level), h50, h (90th percentile), hmax
    (99th percentile, so a single antenna or bird does not set it) and npx, the
    number of 1 m samples inside the footprint.
    """
    geoms = geometries.values
    index = shapely.STRtree(geoms)
    anchors = shapely.get_coordinates(shapely.point_on_surface(geoms))
    west, south, east, north = AREA_UTM
    tiles = [
        (x, y, hits)
        for x in range(west, east, TILE)
        for y in range(south, north, TILE)
        if len(hits := index.query(shapely.box(x, y, x + TILE, y + TILE), predicate="intersects"))
    ]
    print(f"{len(tiles)} elevation tiles of 1 km2 contain buildings")

    labels_all, values_all = [], []
    with ThreadPoolExecutor(max_workers=4) as pool:
        rasters = pool.map(lambda tile: height_above_ground(tile[0], tile[1]), tiles)
        for done, ((x, y, hits), above) in enumerate(zip(tiles, rasters), 1):
            labels = rasterio.features.rasterize(
                [(geoms[i], int(i) + 1) for i in hits],
                out_shape=(TILE, TILE),
                transform=from_origin(x, y + TILE, 1, 1),
                dtype="int32",
            )
            inside = labels > 0
            labels_all.append(labels[inside] - 1)
            values_all.append(above[inside])
            # Footprints too small or thin to cover a pixel centre: sample one point.
            missed = np.setdiff1d(hits, labels_all[-1])
            col = np.floor(anchors[missed, 0] - x).astype(int)
            row = np.floor(y + TILE - anchors[missed, 1]).astype(int)
            here = (col >= 0) & (col < TILE) & (row >= 0) & (row < TILE)
            labels_all.append(missed[here])
            values_all.append(above[row[here], col[here]])
            if done % 25 == 0 or done == len(tiles):
                print(f"  {done}/{len(tiles)} tiles")

    samples = pd.DataFrame({"i": np.concatenate(labels_all), "v": np.concatenate(values_all)})
    grouped = samples.groupby("i")["v"]
    stats = pd.DataFrame(
        {
            "hlow": grouped.quantile(0.15),
            "h50": grouped.quantile(0.5),
            "h": grouped.quantile(0.9),
            "hmax": grouped.quantile(0.99),
            "npx": grouped.size(),
        }
    ).reindex(range(len(geoms)))
    stats.index = geometries.index
    return stats


# --- Building register --------------------------------------------------------


def load_bbr() -> gpd.GeoDataFrame:
    records = pd.read_json(RAW / "bbr" / "buildings.jsonl", lines=True, dtype=False)
    wkt = records["byg404Koordinat"].map(lambda v: v and v.get("wkt"))
    records = records[wkt.notna()]
    year = pd.to_numeric(records["byg026Opfoerelsesaar"], errors="coerce")
    return gpd.GeoDataFrame(
        {
            # BBR uses 1000 and other round early values where the year is unknown.
            "year": year.where((year > 1000) & (year <= pd.Timestamp.now().year)),
            "use": pd.to_numeric(records["byg021BygningensAnvendelse"], errors="coerce"),
            "floors": pd.to_numeric(records["byg054AntalEtager"], errors="coerce"),
            # Material codes of the outer walls and the roof covering (BBR fields byg032 and byg033).
            "wall": pd.to_numeric(records["byg032YdervaeggensMateriale"], errors="coerce"),
            "roofing": pd.to_numeric(records["byg033Tagdaekningsmateriale"], errors="coerce"),
            "bbr_area": pd.to_numeric(records["byg041BebyggetAreal"], errors="coerce").fillna(0),
        },
        geometry=shapely.from_wkt(wkt[wkt.notna()].values),
        crs=25832,
    )


def join_bbr(buildings: gpd.GeoDataFrame) -> pd.DataFrame:
    """Give each footprint the register record whose coordinate falls inside it.

    Where several records fall inside one footprint (a block drawn as one outline),
    the one with the largest built area wins, with gaps filled from the others.
    """
    joined = gpd.sjoin(load_bbr(), buildings[["geometry"]], predicate="within")
    joined = joined.sort_values("bbr_area", ascending=False)
    return joined.groupby("index_right")[["year", "use", "floors", "wall", "roofing"]].first()


# --- Copenhagen Municipality layers ---------------------------------------------


def load_kk(layer: str, columns: list[str]) -> gpd.GeoDataFrame:
    path = RAW / "kk" / f"{layer}.geojson"
    if not path.exists():
        raise SystemExit(f"{path} is missing. Run scripts/fetch_kk.py first.")
    # The files are in EPSG:25832, which GeoJSON has no way of saying.
    layer = gpd.read_file(path, columns=columns).set_crs(25832, allow_override=True)
    layer = layer[layer.geometry.notna()].reset_index(drop=True)
    if layer.geom_type.iloc[0].endswith("Polygon"):
        layer.geometry = shapely.make_valid(layer.geometry.values)
    return layer


def best_overlap(buildings: gpd.GeoDataFrame, other: gpd.GeoDataFrame, min_share: float = 0.5) -> pd.Series:
    """For each footprint, the row of `other` that overlaps it most.

    The municipality's layers use its own footprints, so the two sets never line
    up exactly. A pair counts as the same building when the overlap covers at least
    `min_share` of the smaller of the two outlines.
    """
    pairs = gpd.sjoin(buildings[["geometry"]], other[["geometry"]], predicate="intersects")
    ours = buildings.geometry.loc[pairs.index].values
    theirs = other.geometry.loc[pairs["index_right"]].values
    overlap = shapely.area(shapely.intersection(ours, theirs))
    smaller = np.minimum(shapely.area(ours), shapely.area(theirs))
    pairs = pairs.assign(overlap=overlap)[overlap >= min_share * smaller]
    return pairs.sort_values("overlap", ascending=False).groupby(level=0)["index_right"].first()


def known_year(years) -> pd.Series:
    """Construction years, without the 0 and 1000 the registers use for "unknown"."""
    years = pd.to_numeric(years, errors="coerce")
    return years.where((years > 1000) & (years <= pd.Timestamp.now().year))


def join_municipal(buildings: gpd.GeoDataFrame) -> pd.DataFrame:
    """Attributes from the municipality's layers, indexed like `buildings`.

    Only footprints inside Copenhagen Municipality get any: the layers stop at its
    boundary, so Frederiksberg and the neighbouring municipalities stay empty.
    """
    out = pd.DataFrame(index=buildings.index)

    def attach(layer: gpd.GeoDataFrame, columns: dict) -> None:
        match = best_overlap(buildings, layer)
        for column, values in columns.items():
            out[column] = pd.Series(values.loc[match.values].values, index=match.index)

    # Preservation value on the SAVE scale, 1 (highest) to 9; other values mean "not assessed".
    save = load_kk("fredede_bygninger_save", ["bevaringsvaerdi", "fredet", "opfoerelse_aar"])
    value = pd.to_numeric(save["bevaringsvaerdi"], errors="coerce")
    attach(save, {
        "save": value.where(value.between(1, 9)),
        "listed": save["fredet"] == "Fredet",
        "save_year": known_year(save["opfoerelse_aar"]),
    })

    green = load_kk("groenne_tage", ["tagkonstruktion"])
    attach(green, {"green": pd.Series(True, index=green.index)})

    # Road noise is modelled per dwelling, one point for each. A building gets the
    # level at its most exposed dwelling.
    noise = load_kk("vejstoej_boliger_2022", ["lden", "lnight"])
    noise.geometry = noise.geometry.centroid
    inside = gpd.sjoin(noise, buildings[["geometry"]], predicate="within").groupby("index_right")
    out["noise"] = inside["lden"].max().round(1)
    out["noise_night"] = inside["lnight"].max().round(1)
    out["dwellings"] = inside.size()

    out["listed"] = out["listed"].fillna(False).astype(bool)
    out["green"] = out["green"].fillna(False).astype(bool)
    return out


# --- Assemble -----------------------------------------------------------------


def leading_number(tag) -> float | None:
    """The number at the start of an OSM tag value such as "12.5 m", if there is one."""
    match = re.match(r"\s*(\d+(\.\d+)?)", tag) if isinstance(tag, str) else None
    return float(match.group(1)) if match else None


def tagged_height(row) -> float | None:
    """A height from OSM tags or floor counts, for buildings lidar did not see."""
    height, levels = leading_number(row["height"]), leading_number(row["building:levels"])
    if height:
        return height
    if levels:
        return levels * STOREY
    if pd.notna(row["floors"]) and row["floors"] > 0:
        return float(row["floors"]) * STOREY
    return None


def main() -> None:
    buildings = load_footprints()
    print(f"{len(buildings)} OSM footprints in the area")

    buildings = buildings.join(lidar_heights(buildings.geometry))
    buildings = buildings.join(join_bbr(buildings))
    print(f"{buildings['year'].notna().mean():.0%} of footprints matched a register record with a year")

    buildings = buildings.join(join_municipal(buildings))
    # The municipal layers carry register data of their own; use it where the
    # coordinate join above found nothing.
    buildings["year"] = buildings["year"].fillna(buildings["save_year"])
    print(f"{buildings['year'].notna().mean():.0%} have a year after adding the municipal layers")
    counts = {c: int(buildings[c].notna().sum()) for c in ("save", "noise")}
    counts |= {c: int(buildings[c].sum()) for c in ("listed", "green")}
    print("footprints with municipal data:", counts)

    # A footprint that reads as ground level was built after the lidar survey (or is
    # mapped wrongly). Where tags or the register say it is a real building, use
    # that estimate and mark it.
    buildings["hsrc"] = "lidar"
    estimate = buildings.apply(tagged_height, axis=1)
    use_estimate = (buildings["h"].fillna(0) < 2) & (estimate >= 5)
    buildings.loc[use_estimate, ["h", "hmax", "h50", "hlow"]] = np.nan
    buildings.loc[use_estimate, "h"] = estimate[use_estimate]
    buildings.loc[use_estimate, "hsrc"] = "estimate"
    print(f"{int(use_estimate.sum())} buildings missing from the lidar use a floor-count estimate")

    buildings["h"] = buildings["h"].fillna(0)
    for column in ("h", "hmax", "h50", "hlow"):
        buildings[column] = buildings[column].round(1)

    DERIVED.mkdir(parents=True, exist_ok=True)
    columns = ["osm_id", "name", "building", "architect", "wikidata", "area", "h", "hlow", "h50", "hmax", "npx", "hsrc", "year", "use", "floors", "wall", "roofing",
               "save", "listed", "green", "noise", "noise_night", "dwellings", "geometry"]
    buildings[columns].to_parquet(DERIVED / "buildings.parquet")
    print(f"wrote {len(buildings)} buildings to data/derived/buildings.parquet")
    print(buildings[["h", "h50", "hmax", "year", "floors"]].describe().round(1).to_string())


if __name__ == "__main__":
    main()
