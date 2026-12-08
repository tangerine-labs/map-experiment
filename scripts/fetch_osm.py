# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = []
# ///
"""Download OpenStreetMap building footprints for the map area from the Overpass API.

Output: data/raw/osm/buildings_{row}_{col}.json (Overpass JSON with full geometry).
The area is split into a grid so each request stays small. Existing files are kept.

Run with:  uv run scripts/fetch_osm.py
"""

import json
import time
import urllib.error
import urllib.parse
import urllib.request

from common import AREA_LONLAT, RAW

OUT = RAW / "osm"
OVERPASS = "https://overpass-api.de/api/interpreter"
GRID = 3  # GRID x GRID requests


def cells():
    west, south, east, north = AREA_LONLAT
    dx, dy = (east - west) / GRID, (north - south) / GRID
    for row in range(GRID):
        for col in range(GRID):
            yield row, col, (south + row * dy, west + col * dx, south + (row + 1) * dy, west + (col + 1) * dx)


def fetch(bbox) -> bytes:
    s, w, n, e = bbox
    query = (
        "[out:json][timeout:180];"
        f'(way["building"]({s},{w},{n},{e});relation["building"]["type"="multipolygon"]({s},{w},{n},{e}););'
        "out geom;"
    )
    request = urllib.request.Request(
        OVERPASS,
        data=urllib.parse.urlencode({"data": query}).encode(),
        headers={"User-Agent": "copenhagen-3d-map-build/0.1"},
    )
    for attempt in range(6):
        try:
            with urllib.request.urlopen(request, timeout=240) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            if error.code not in (429, 502, 503, 504):
                raise
            wait = 20 * (attempt + 1)
            print(f"  Overpass busy ({error.code}), retrying in {wait} s")
            time.sleep(wait)
    raise RuntimeError("Overpass kept refusing the request")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    total = 0
    for row, col, bbox in cells():
        target = OUT / f"buildings_{row}_{col}.json"
        if not target.exists():
            data = fetch(bbox)
            json.loads(data)  # fail here, not later, if the response is not JSON
            target.write_bytes(data)
            time.sleep(2)
        count = len(json.loads(target.read_bytes())["elements"])
        total += count
        print(f"{target.name}: {count} elements")
    print(f"{total} elements in total (buildings on cell borders are counted twice)")


if __name__ == "__main__":
    main()
