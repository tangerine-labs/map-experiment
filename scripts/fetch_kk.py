# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["truststore"]
# ///
"""Download Copenhagen Municipality's open map layers.

The municipality serves its map data from a public WFS (no key needed). Each layer
listed here is saved whole, as GeoJSON in EPSG:25832, to data/raw/kk/{layer}.geojson. Layers
already on disk are skipped; delete a file to fetch it again.

Catalogue: https://www.opendata.dk/city-of-copenhagen

Run with:  uv run scripts/fetch_kk.py
"""

import json
import urllib.parse
import urllib.request

import truststore

from common import RAW

# Verify certificates the way the operating system does: the lighting server leaves
# out an intermediate certificate, which Python's own check cannot fill in.
truststore.inject_into_ssl()

WFS = "https://wfs-kbhkort.kk.dk/k101/ows"
WFS_LIGHTING = "https://geohub.kk.dk/k101/ows"  # the street lighting register lives on its own server
OUT = RAW / "kk"
PAGE = 50000  # features per request

# Layer -> (server, its dataset in the catalogue, the licence stated there).
# The map is published, so only layers with a stated licence are used. The catalogue
# states it either on the dataset or on each of its files (older and newer entries
# differ), so both have to be checked. The WFS has more layers that are not in the
# catalogue at all (official footprints, solar potential, lidar-detected trees,
# surface temperature, the 2024 municipal plan, school districts, benches); those
# are left out.
LAYERS = {
    # Joined onto the buildings (scripts/build_buildings.py)
    # The catalogue entry for SAVE links to the municipality's map of this layer
    # rather than to the layer itself.
    "fredede_bygninger_save": (WFS, "fredede-og-bevaringsvaerdige-bygninger-save", "CC BY 4.0"),
    "groenne_tage": (WFS, "gronne-tage", "CC BY 4.0"),
    "vejstoej_boliger_2022": (WFS, "vejstoej_2022", "CC0 1.0"),  # road noise per dwelling
    # Drawn as overlays (scripts/build_overlays.py)
    "trae_basis": (WFS, "trae-basis-kommunale-traeer", "CC BY 4.0"),
    "lokalplaner_kk": (WFS, "lokalplaner", "CC BY 4.0"),
    "bydel": (WFS, "bydele", "CC BY 4.0"),
    "kvarter": (WFS, "kvarter", "CC BY 4.0"),
    "lokaludvalgsgraense": (WFS, "lokaludvalgsgraenser", "CC BY 4.0"),
    "afstemningsomraade": (WFS, "afstemningsomrader-i-kobenhavn", "CC BY 4.0"),
    "affaldskurve_puma": (WFS, "affaldskurve", "CC BY 4.0"),
    "toilet_puma_agg_tmf_kk": (WFS, "toiletter-tmf", "CC0 1.0"),
    "legeplads": (WFS, "legepladser1", "CC BY 4.0"),
    "cykelstativ": (WFS, "cykelstativer", "CC BY 4.0"),
    "monumenter": (WFS, "monumenter", "CC BY 4.0"),
    "trafiksignal_oversigt": (WFS, "trafiksignaler", "CC BY 4.0"),
    "elbil_ladestander_i_drift": (WFS, "ladestandere-elbil", "CC BY 4.0"),
    "dp_vandinstallationer_p": (WFS, "drikkevandsposter-og-springvand", "CC BY 4.0"),
    "genbrugsstation": (WFS, "genbrugsstationer", "CC BY 4.0"),
    "hundeomraader": (WFS, "hundeomrader", "CC BY 4.0"),
    "belysningsmast": (WFS_LIGHTING, "belysningsdata", "CC0 1.0"),
}


def request(layer: str, **extra) -> dict:
    params = {
        "service": "WFS", "version": "2.0.0", "request": "GetFeature",
        "typeNames": f"k101:{layer}", "outputFormat": "application/json",
        "srsName": "EPSG:25832", **extra,
    }
    url = f"{LAYERS[layer][0]}?{urllib.parse.urlencode(params)}"
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "map-data-fetch"}), timeout=600) as response:
                return json.loads(response.read())
        except (OSError, json.JSONDecodeError) as error:
            last = error
    raise SystemExit(f"{layer}: download kept failing ({last})")


def fetch(layer: str) -> list:
    """All features of a layer. Asks for everything at once and pages only if the
    server holds some back."""
    first = request(layer)
    features, total = first["features"], first.get("numberMatched") or first.get("totalFeatures")
    if not isinstance(total, int) or len(features) >= total:
        return features
    features = []
    while len(features) < total:
        page = request(layer, count=PAGE, startIndex=len(features))["features"]
        if not page:
            raise SystemExit(f"{layer}: got {len(features)} of {total} features")
        features += page
    return features


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for layer in LAYERS:
        path = OUT / f"{layer}.geojson"
        if path.exists():
            print(f"{layer}: already downloaded")
            continue
        features = fetch(layer)
        collection = {"type": "FeatureCollection", "features": features}
        tmp = path.with_suffix(".part")
        tmp.write_text(json.dumps(collection, ensure_ascii=False))
        tmp.rename(path)
        print(f"{layer}: {len(features)} features, {path.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
