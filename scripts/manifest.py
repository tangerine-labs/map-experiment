"""Shared by the scripts that write data for the three.js viewer: public/data/manifest.json.

The manifest says what frame the data is in and has one entry per kind of data
("terrain", "buildings", ...), each written by the script that builds that data. A
script replaces its own entry and leaves the others as they are.
"""

import json
import re

from common import AREA_UTM, ORIGIN_UTM, ROOT

MANIFEST = ROOT / "public" / "data" / "manifest.json"


def read_manifest() -> dict:
    return json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {}


def write_entry(name: str, entry: dict) -> None:
    """Put `entry` in the manifest under `name`, keeping every other entry."""
    manifest = {"crs": "EPSG:25832", "origin": list(ORIGIN_UTM), "area": list(AREA_UTM)}
    manifest |= {key: value for key, value in read_manifest().items() if key not in manifest}
    manifest[name] = entry
    # Lists of numbers on one line each: the tile lists are most of the file.
    text = re.sub(r"\[[\s\d.,-]+\]", lambda m: "[" + ", ".join(part.strip() for part in m[0][1:-1].split(",")) + "]", json.dumps(manifest, indent=2))
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(text + "\n")
