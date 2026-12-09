# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = []
# ///
"""Download building records from BBR, the Danish building register, for the map area.

Uses Datafordeler's GraphQL service and needs DATAFORDELER_API_KEY in .env.
Output: data/raw/bbr/buildings.jsonl, one existing building per line with its
construction year, use code, floor count, wall and roof material codes and
coordinate (EPSG:25832).

Run with:  uv run scripts/fetch_bbr.py
"""

import json
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

from common import AREA_UTM, RAW, env

ENDPOINT = "https://graphql.datafordeler.dk/BBR/v3"
OUT = RAW / "bbr" / "buildings.jsonl"
PAGE_SIZE = 1000  # the service maximum
EXISTING = "6"  # BBR status code for a building that has been built and is in use

QUERY = """
query ($t: DafDateTime, $after: String, $area: String!) {
  BBR_Bygning(
    first: %d, after: $after, registreringstid: $t, virkningstid: $t,
    where: { status: { eq: "%s" }, byg404Koordinat: { intersects: { wkt: $area, crs: 25832 } } }
  ) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id_lokalId
      kommunekode
      byg021BygningensAnvendelse
      byg026Opfoerelsesaar
      byg027OmTilbygningsaar
      byg032YdervaeggensMateriale
      byg033Tagdaekningsmateriale
      byg054AntalEtager
      byg041BebyggetAreal
      byg404Koordinat { wkt }
    }
  }
}
""" % (PAGE_SIZE, EXISTING)


def post(url: str, payload: dict) -> dict:
    request = urllib.request.Request(
        url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}
    )
    for attempt in range(5):
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                body = json.loads(response.read())
        except urllib.error.HTTPError as error:
            # Never let the URL into an error message: it carries the API key.
            if error.code < 500 and error.code != 429:
                raise SystemExit(f"BBR request failed: HTTP {error.code} {error.read()[:300]!r}") from None
            time.sleep(5 * (attempt + 1))
            continue
        except urllib.error.URLError as error:
            print(f"  network error ({error.reason}), retrying")
            time.sleep(5 * (attempt + 1))
            continue
        if body.get("errors"):
            raise SystemExit(f"BBR query error: {json.dumps(body['errors'])[:500]}")
        return body["data"]
    raise SystemExit("BBR kept failing; try again later")


def main() -> None:
    url = f"{ENDPOINT}?apiKey={env('DATAFORDELER_API_KEY')}"
    west, south, east, north = AREA_UTM
    area = f"POLYGON(({west} {south}, {east} {south}, {east} {north}, {west} {north}, {west} {south}))"
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    partial = OUT.with_suffix(".partial")
    count, after = 0, None
    with partial.open("w") as out:
        while True:
            page = post(url, {"query": QUERY, "variables": {"t": now, "after": after, "area": area}})["BBR_Bygning"]
            for node in page["nodes"]:
                out.write(json.dumps(node, ensure_ascii=False) + "\n")
            count += len(page["nodes"])
            if count % 10000 < PAGE_SIZE:
                print(f"  {count} buildings")
            if not page["pageInfo"]["hasNextPage"]:
                break
            after = page["pageInfo"]["endCursor"]
    partial.replace(OUT)
    print(f"{count} BBR buildings written to {OUT.relative_to(OUT.parents[3])}")


if __name__ == "__main__":
    main()
