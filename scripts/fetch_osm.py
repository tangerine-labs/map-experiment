# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["pyproj>=3.6"]
# ///
"""Download OpenStreetMap data for the map area from the Overpass API.

Output:
  data/raw/osm/buildings_{row}_{col}.json  building footprints
  data/raw/osm/ground_{row}_{col}.json     what the ground image is drawn from: coastline,
                                           water, green areas, roads, paths, railways,
                                           pedestrian areas and piers

Both are Overpass JSON with full geometry. The area is split into a grid so each request
stays small; anything on a cell border is in both cells. Existing files are kept.

Run with:  uv run scripts/fetch_osm.py
"""

import json
import time
import urllib.error
import urllib.parse
import urllib.request

from pyproj import Transformer

from common import AREA_LONLAT, AREA_UTM, RAW

OUT = RAW / "osm"
OVERPASS = "https://overpass-api.de/api/interpreter"
GRID = 3  # GRID x GRID requests

# The ground image covers the whole kilometre grid, which is a little larger than
# AREA_LONLAT and turned against it, so its ways are fetched this far beyond the grid.
GROUND_MARGIN = 300  # metres

BUILDINGS = ('way["building"]', 'relation["building"]["type"="multipolygon"]')

# Kept broad on purpose: scripts/build_ground.py decides what is drawn and how.
GROUND_AREAS = (
    '["natural"~"^(water|wood|scrub|heath|grassland|wetland|beach|sand)$"]',
    '["landuse"~"^(basin|reservoir|forest|grass|meadow|cemetery|allotments|recreation_ground|village_green)$"]',
    '["leisure"~"^(park|garden|pitch|golf_course|playground|dog_park)$"]',
    '["amenity"="grave_yard"]',
    '["waterway"]',
    '["man_made"~"^(pier|breakwater|groyne|bridge)$"]',
)
GROUND = (
    'way["natural"="coastline"]',
    'way["highway"]',
    'relation["highway"]["type"="multipolygon"]',
    'way["railway"~"^(rail|light_rail|subway|tram|narrow_gauge)$"]',
    *(f"way{tags}" for tags in GROUND_AREAS),
    *(f'relation{tags}["type"="multipolygon"]' for tags in GROUND_AREAS),
)


def ground_lonlat():
    """The box in degrees that contains the kilometre grid and the margin around it."""
    west, south, east, north = AREA_UTM
    m = GROUND_MARGIN
    lon, lat = Transformer.from_crs(25832, 4326, always_xy=True).transform(
        [west - m, east + m, east + m, west - m], [south - m, south - m, north + m, north + m]
    )
    return min(lon), min(lat), max(lon), max(lat)


def cells(area):
    west, south, east, north = area
    dx, dy = (east - west) / GRID, (north - south) / GRID
    for row in range(GRID):
        for col in range(GRID):
            yield row, col, (south + row * dy, west + col * dx, south + (row + 1) * dy, west + (col + 1) * dx)


def fetch(statements, bbox) -> bytes:
    s, w, n, e = bbox
    query = "[out:json][timeout:180];(" + "".join(f"{statement}({s},{w},{n},{e});" for statement in statements) + ");out geom;"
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


def download(name: str, statements, area) -> None:
    total = 0
    for row, col, bbox in cells(area):
        target = OUT / f"{name}_{row}_{col}.json"
        if not target.exists():
            data = fetch(statements, bbox)
            # Fail here, not later, if the response is not JSON or the server gave up
            # part of the way: Overpass then answers 200 with a remark and what it had.
            if remark := json.loads(data).get("remark"):
                raise RuntimeError(f"Overpass did not finish {target.name}: {remark}")
            target.write_bytes(data)
            time.sleep(2)
        count = len(json.loads(target.read_bytes())["elements"])
        total += count
        print(f"{target.name}: {count} elements")
    print(f"{total} {name} elements in total (those on cell borders are counted twice)")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    download("buildings", BUILDINGS, AREA_LONLAT)
    download("ground", GROUND, ground_lonlat())


if __name__ == "__main__":
    main()
