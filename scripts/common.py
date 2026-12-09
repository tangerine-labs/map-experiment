"""Shared by the data scripts: the map area, project paths and credentials."""

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# The data folder is not in the repository. MAP_DATA_DIR points the scripts at one kept
# elsewhere, such as the main checkout's when working in a git worktree.
DATA = Path(os.environ.get("MAP_DATA_DIR") or ROOT / "data")
RAW = DATA / "raw"
DERIVED = DATA / "derived"

# The map area: a box around Copenhagen Municipality that also takes in Frederiksberg
# and the edges of the neighbouring municipalities.
# west, south, east, north in degrees (WGS84)
AREA_LONLAT = (12.4536, 55.6162, 12.6495, 55.7321)

# A box in ETRS89 / UTM 32N (EPSG:25832) that contains the one above, on whole
# kilometres: the grid the elevation rasters are fetched on.
AREA_UTM = (716000, 6168000, 730000, 6183000)

# Where the three.js viewer puts its zero: near the middle of the area, on a whole
# kilometre. It draws in metres east and north of this point, which keeps the
# coordinates small enough for the graphics card's 32-bit numbers.
ORIGIN_UTM = (723000, 6175000)


def env(name: str) -> str:
    """Read a credential from the environment or the project's .env file."""
    if name not in os.environ:
        env_file = ROOT / ".env"
        if env_file.exists():
            for line in env_file.read_text().splitlines():
                key, _, value = line.partition("=")
                if key.strip() == name:
                    os.environ[name] = value.strip().strip("\"'")
    if not os.environ.get(name):
        raise SystemExit(f"{name} is not set. Add it to .env in the project folder.")
    return os.environ[name]
