# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["ezdxf>=1.3", "numpy"]
# ///
"""Download Copenhagen Municipality's 3D city model and extract its faces.

The model ("København 3D bymodel", CC BY 4.0) has real roof shapes for the whole
municipality as it stood in 2011: 49 DXF drawings of 3D faces in EPSG:25832 with
DVR90 heights, on separate layers for roofs, walls and the bottom of each building.

Catalogue: https://www.opendata.dk/city-of-copenhagen/kobenhavn-3d-bymodel

Output, in data/raw/citymodel/:
  faces.npz  "roof", "wall" and "bottom": triangles as float64 arrays of shape (n, 3, 3)

The download is 164 MB and unpacks to 1.4 GB; reading it takes a couple of minutes.

Run with:  uv run scripts/fetch_citymodel.py
"""

import shutil
import urllib.request
import zipfile
from array import array

import numpy as np
from ezdxf.addons import iterdxf
from ezdxf.math import Vec3
from ezdxf.math.triangulation import mapbox_earcut_3d

from common import RAW

URL = (
    "https://admin.opendata.dk/dataset/64685a65-b5e9-4119-9deb-806db0d3e8e8/resource/"
    "e344d60c-865e-49e5-8d0d-def778171af4/download/bymodel3dkobenhavnbygningerdxf.zip"
)
OUT = RAW / "citymodel"
LAYERS = {"99 Bygning Tagflade": "roof", "99 Bygning Facadeflade": "wall", "99 Bygning Bundflade": "bottom"}


def download() -> None:
    archive = OUT / "buildings-dxf.zip"
    if not archive.exists():
        print("downloading the city model (164 MB)")
        request = urllib.request.Request(URL, headers={"User-Agent": "map-data-fetch"})
        part = archive.with_suffix(".part")
        with urllib.request.urlopen(request, timeout=120) as response, open(part, "wb") as file:
            shutil.copyfileobj(response, file, 1 << 20)
        part.rename(archive)
    folder = OUT / "dxf"
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir()
    with zipfile.ZipFile(archive) as bundle:
        for info in bundle.infolist():
            # Nothing may land outside the folder, and no links.
            if not (folder / info.filename).resolve().is_relative_to(folder.resolve()) or (info.external_attr >> 16) & 0o170000 == 0o120000:
                raise SystemExit(f"refusing to extract {info.filename!r}")
        bundle.extractall(folder)


def read_faces(path, faces: dict) -> None:
    """Append the faces of one drawing, as triangles."""
    drawing = iterdxf.opendxf(str(path))
    try:
        for entity in drawing.modelspace():
            out = faces.get(LAYERS.get(entity.dxf.layer))
            if out is None:
                continue
            kind = entity.dxftype()
            if kind == "3DFACE":
                a, b, c, d = entity.dxf.vtx0, entity.dxf.vtx1, entity.dxf.vtx2, entity.dxf.vtx3
                triangles = [(a, b, c)] + ([(a, c, d)] if d != c and d != a else [])
            elif kind in ("POLYLINE", "LWPOLYLINE") and entity.is_closed:
                # A few faces with more than four corners were left as outlines.
                points = [Vec3(v.dxf.location) for v in entity.vertices] if kind == "POLYLINE" else list(entity.vertices_in_wcs())
                if len(points) > 1 and points[0].isclose(points[-1]):
                    points.pop()
                try:
                    triangles = list(mapbox_earcut_3d(points)) if len(points) >= 3 else []
                except Exception:
                    triangles = []
            else:
                continue
            for triangle in triangles:
                for point in triangle:
                    out.extend((point[0], point[1], point[2]))
    finally:
        drawing.close()


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    if (OUT / "faces.npz").exists() and set(np.load(OUT / "faces.npz").files) == set(LAYERS.values()):
        print("city model already extracted")
        return
    download()
    faces = {name: array("d") for name in LAYERS.values()}
    # Oversigt.dxf is a key map of the districts in another coordinate system.
    drawings = sorted(p for p in (OUT / "dxf").rglob("*.dxf") if p.name.lower() != "oversigt.dxf")
    for done, path in enumerate(drawings, 1):
        read_faces(path, faces)
        print(f"  {done}/{len(drawings)} {path.name}")
    arrays = {name: np.frombuffer(values, dtype=np.float64).reshape(-1, 3, 3) for name, values in faces.items()}
    west, south = arrays["roof"][:, :, 0].min(), arrays["roof"][:, :, 1].min()
    if not (700_000 < west < 740_000 and 6_160_000 < south < 6_190_000):
        raise SystemExit("the model's coordinates are not in EPSG:25832 around Copenhagen")
    np.savez(OUT / "faces.npz", **arrays)
    shutil.rmtree(OUT / "dxf")  # 1.4 GB of text; the archive stays for a re-run
    print({name: len(values) for name, values in arrays.items()}, "triangles")


if __name__ == "__main__":
    main()
