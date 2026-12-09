# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "mapbox-vector-tile>=2.1", "numpy", "pandas", "pyarrow"]
# ///
"""Build the map overlays from Copenhagen Municipality's layers.

Input:
  data/raw/kk/*.geojson       (scripts/fetch_kk.py)
  data/derived/trees.parquet  the trees' lidar measurements (scripts/build_trees.py)

Output:
  public/tiles/citytrees/14/{x}/{y}.pbf    layer "citytrees": trees the municipality looks after
  public/overlays/{name}.geojson           the small layers: boundaries, plans and city inventory

Property names are translated to short English ones; the values stay as the
municipality wrote them, in Danish.

Run with:  uv run scripts/build_overlays.py
"""

import json

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from common import DERIVED, RAW, ROOT
from tiles import write_tiles

OVERLAYS = ROOT / "public" / "overlays"

CITY_TREE_ZOOM = 14
TREE_KINDS = {"gadetræ": "street", "parktræ": "park", "privat træ": "private"}
SIMPLIFY = 1.0  # metres, for the outlines written as GeoJSON


def load(layer: str, columns: list[str] | None = None) -> gpd.GeoDataFrame:
    path = RAW / "kk" / f"{layer}.geojson"
    if not path.exists():
        raise SystemExit(f"{path} is missing. Run scripts/fetch_kk.py first.")
    # The files are in EPSG:25832, which GeoJSON has no way of saying.
    frame = gpd.read_file(path, columns=columns).set_crs(25832, allow_override=True)
    geoms = frame.geometry.values
    return frame[~(shapely.is_missing(geoms) | shapely.is_empty(geoms))].reset_index(drop=True)


def clean(value):
    """A value ready for a tile or GeoJSON property, or None to leave it out."""
    if value is None or (isinstance(value, float) and np.isnan(value)) or value is pd.NaT:
        return None
    if isinstance(value, str):
        value = " ".join(value.split())
        return None if value in ("", "-", "Ikke registreret", "Ikke fastlagt") else value
    if isinstance(value, pd.Timestamp):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, (np.integer, np.bool_)):
        return int(value)
    if isinstance(value, np.floating):
        return float(value)
    return value


def records(frame: pd.DataFrame, columns: dict) -> list[dict]:
    """One property dict per row. `columns` maps output name to source column."""
    out = [{} for _ in range(len(frame))]
    for name, column in columns.items():
        for props, value in zip(out, frame[column]):
            if (value := clean(value)) is not None:
                props[name] = value
    return out


# --- Tiled layers ---------------------------------------------------------------


def build_city_trees() -> None:
    trees = load("trae_basis", ["kategori", "dansk_navn", "traeart", "planteaar", "stednavn"])
    trees["kind"] = trees["kategori"].map(TREE_KINDS).fillna("other")
    trees["planted"] = pd.to_numeric(trees["planteaar"], errors="coerce").astype("Int64").astype(object).where(lambda s: s.notna(), None)
    # The lidar measurements are in the register's order. Trees the lidar does
    # not show get no height.
    measured = pd.read_parquet(DERIVED / "trees.parquet", columns=["lidar", "h", "crown_r"])
    if len(measured) != len(trees):
        raise SystemExit("trees.parquet does not match the tree register. Run scripts/build_trees.py again.")
    trees["h"] = measured["h"].where(measured["lidar"]).values
    trees["crown"] = (2 * measured["crown_r"]).round(1).where(measured["lidar"]).values
    props = records(
        trees,
        {"kind": "kind", "name": "dansk_navn", "species": "traeart", "planted": "planted", "place": "stednavn", "h": "h", "crown": "crown"},
    )
    print(f"{len(trees)} municipal trees, {sum('name' in p for p in props)} with a species")
    write_tiles("citytrees", trees.to_crs(3857).geometry.values, props, {CITY_TREE_ZOOM: 0})


# --- GeoJSON layers -------------------------------------------------------------

# name: (source layer, {output property: source column}, optional row filter)
AREAS = {
    "districts": ("bydel", {"name": "navn"}, None),
    "neighbourhoods": ("kvarter", {"name": "kvarternavn"}, None),
    "committees": ("lokaludvalgsgraense", {"name": "navn"}, None),
    "voting": ("afstemningsomraade", {"name": "navn", "place": "afstemningsstednavn"}, None),
    "localplans": (
        "lokalplaner_kk",
        {"name": "plannavn", "no": "plannr", "status": "lp_status", "use": "anvendelse", "adopted": "lp_vedtaget_br", "link": "link"},
        # Cancelled and closed plans are left out.
        lambda f: ~f["lp_status"].isin(["Aflyst", "Lukket"]),
    ),
}

POINTS = {
    "lights": ("belysningsmast", {"type": "maste_data", "installed": "installations_dato"}, None),
    "bins": ("affaldskurve_puma", {"type": "type", "place": "stednavn"}, None),
    "toilets": (
        "toilet_puma_agg_tmf_kk",
        {"name": "toilet_lokalitet", "addr": "vejnavn_husnummer", "type": "toilet_betegnelse", "hours": "aabningstid_doegn", "season": "aabningsperiode"},
        lambda f: f["status"].str.startswith("IDrift"),
    ),
    "playgrounds": ("legeplads", {"name": "navn", "addr": "adressebeskrivelse", "type": "legeplads_type", "about": "beskrivelse", "link": "link"}, None),
    "bikeracks": ("cykelstativ", {"street": "vejnavn", "spaces": "antal_pladser", "owner": "stativ_ejer"}, None),
    "monuments": ("monumenter", {"name": "navn"}, None),
    "signals": ("trafiksignal_oversigt", {"name": "krydsets_navn", "type": "kryds_type"}, None),
    "chargers": ("elbil_ladestander_i_drift", {"street": "vejnavn", "no": "husnr", "power": "ladestandertype", "outlets": "antal_udtag", "operator": "operatoer"}, None),
    "waterpoints": (
        "dp_vandinstallationer_p",
        {"name": "navn", "type": "element", "place": "stednavn"},
        lambda f: f["element"].isin(["Drikkepost", "Springvand i søer og bassiner"]) & (f["status"].str.lower() == "aktiv"),
    ),
    "recycling": ("genbrugsstation", {"name": "navn", "type": "kategori", "addr": "adresse"}, None),
    "dogs": ("hundeomraader", {"name": "parknavn", "type": "omraade_type"}, None),
}


def write_geojson(name: str, spec, points: bool) -> None:
    layer, columns, keep = spec
    if not (RAW / "kk" / f"{layer}.geojson").exists():
        print(f"{name}: {layer} was not downloaded, left out")
        return
    frame = load(layer)
    if keep is not None:
        frame = frame[keep(frame)].reset_index(drop=True)
    if points:
        frame.geometry = frame.geometry.centroid  # stored as one-point multipoints
    else:
        frame.geometry = shapely.make_valid(frame.geometry.simplify(SIMPLIFY).values)
    geoms = shapely.set_precision(frame.to_crs(4326).geometry.values, 1e-6)
    features = [
        {"type": "Feature", "id": i, "properties": props, "geometry": json.loads(shapely.to_geojson(geom))}
        for i, (geom, props) in enumerate(zip(geoms, records(frame, columns)))
        if not shapely.is_empty(geom)
    ]
    if not points:
        # Where the viewer puts the area's name: the middle of its roomiest part.
        for feature in features:
            centre = shapely.maximum_inscribed_circle(shapely.geometry.shape(feature["geometry"])).coords[0]
            feature["properties"]["at"] = [round(centre[0], 5), round(centre[1], 5)]
    path = OVERLAYS / f"{name}.geojson"
    path.write_text(json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False, separators=(",", ":")))
    print(f"{name}: {len(features)} features, {path.stat().st_size / 1e6:.2f} MB")


def main() -> None:
    build_city_trees()
    OVERLAYS.mkdir(parents=True, exist_ok=True)
    for name, spec in AREAS.items():
        write_geojson(name, spec, points=False)
    for name, spec in POINTS.items():
        write_geojson(name, spec, points=True)


if __name__ == "__main__":
    main()
