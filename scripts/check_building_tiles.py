# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "numpy", "pandas", "pyarrow", "pillow>=10", "mapbox-earcut>=1.0"]
# ///
"""Check the building tiles against the data they were built from.

Reads every tile of public/data/buildings/ back and compares it with
buildings.parquet, roof_shapes.parquet and mesh_buildings.parquet:

  - every expected building is in exactly one tile of each level, the one its
    footprint's centre is in, and index.json states what the files hold
  - each .glb parses, its vertices and triangles are sorted by building, and the
    ranges in the .json are the runs found in the mesh
  - no triangle is without area and no tile or building is without triangles
  - coordinates lie in the map area and heights between the ground and the sky
  - a building's ground level is the height of the viewer's terrain under it
    (public/data/terrain/), and the terrain is level along its outline
  - a building drawn from its footprint stands on its ground level, reaches the height
    the data gives it, faces outwards (it encloses a positive volume) and, where it
    is a flat block, has the volume of its footprint times its height
  - the values in the .json are those of buildings.parquet, a coarse tile has the
    columns it should, and its buildings are in the order of their detail tiles

Buildings drawn from the city model are not closed solids, so for them the base, the
top and the facing are reported, not required.

With --validator, each .glb is also run through the Khronos glTF validator (fetched
with npx; needs Node). Without it, the files are only parsed by scripts/glb.py.

Run with:  uv run scripts/check_building_tiles.py [--validator]
"""

import gzip
import json
import subprocess
import sys

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from build_building_tiles import COARSE_COLUMNS, COARSE_MIN_AREA, COARSE_SIMPLIFY, LEVELS, OUT, ROOF
from common import AREA_UTM, DERIVED
from glb import read_glb
from ground import ground_level
from manifest import read_manifest

HIGHEST = 330  # metres above its ground that a building can reach (build_mesh.py cuts at 320)
EDGE = 1000  # metres outside the map area that a building may reach
VALIDATE = """
const fs = require('fs'), path = require('path');
const validator = require(path.join(process.env.PATH.split(path.delimiter)[0], '..', 'gltf-validator'));
(async () => {
  const totals = {files: 0, errors: 0, warnings: 0, infos: 0, hints: 0}, codes = {};
  for (const file of fs.readFileSync(0, 'utf8').split('\\n').filter(Boolean)) {
    const report = await validator.validateBytes(new Uint8Array(fs.readFileSync(file)), {maxIssues: 0});
    totals.files += 1;
    totals.errors += report.issues.numErrors; totals.warnings += report.issues.numWarnings;
    totals.infos += report.issues.numInfos; totals.hints += report.issues.numHints;
    for (const issue of report.issues.messages) codes[issue.code] = (codes[issue.code] || 0) + 1;
  }
  console.log(JSON.stringify({...totals, codes}));
})();
"""


def check_level(name: str, level: dict, buildings: gpd.GeoDataFrame, expected: np.ndarray, from_model: np.ndarray, top: np.ndarray, ground_of: np.ndarray, problems: list) -> list:
    """Check one level's tiles; returns the paths of its meshes.

    `ground_of` is each building's ground level by id: the detail level, which states
    it, fills it in, and the coarse level is checked against it.
    """
    size = LEVELS[name]["size"]
    across = size // LEVELS["detail"]["size"]
    centre = shapely.get_coordinates(shapely.centroid(buildings.geometry.values))
    area = shapely.area(buildings.geometry.values if name == "detail" else shapely.simplify(buildings.geometry.values, COARSE_SIMPLIFY))
    height = buildings["h"].values
    seen, paths = [], []
    stats = {key: 0 for key in ["triangles", "vertices", "mesh", "list", "mesh_gzip", "list_gzip", "largest", "largest_gzip"]}
    model = {"buildings": 0, "on_ground": 0, "roof_up": 0, "roof": 0, "outward": 0, "top_error": []}

    def problem(tile: str, text: str) -> None:
        problems.append(f"{tile}: {text}")

    for east, north, count, triangle_count, vertex_count, mesh_bytes, list_bytes in level["tiles"]:
        tile = f"{name}/{east}_{north}"
        path = OUT / f"{tile}.glb"
        paths.append(path)
        try:
            mesh = read_glb(path)
        except (ValueError, KeyError, OSError) as error:
            problem(tile, f"does not parse: {error}")
            continue
        text = (OUT / f"{tile}.json").read_bytes()
        listed = json.loads(text)
        positions, building, kind, triangles = mesh["positions"], mesh["building"], mesh["kind"], mesh["triangles"]
        ids = np.array(listed["id"])
        raw = path.read_bytes()
        stats["triangles"] += len(triangles)
        stats["vertices"] += len(positions)
        stats["mesh"] += len(raw)
        stats["list"] += len(text)
        zipped = len(gzip.compress(raw, 6))
        stats["mesh_gzip"] += zipped
        stats["list_gzip"] += len(gzip.compress(text, 6))
        stats["largest"], stats["largest_gzip"] = max(stats["largest"], len(raw)), max(stats["largest_gzip"], zipped)
        seen.append(ids)

        if [count, triangle_count, vertex_count, mesh_bytes, list_bytes] != [len(ids), len(triangles), len(positions), len(raw), len(text)]:
            problem(tile, "index.json does not state what the files hold")
        if len(ids) == 0 or len(triangles) == 0 or listed["buildings"] != len(ids) or listed["tile"] != [east, north]:
            problem(tile, "empty, or its list does not describe it")
            continue
        if any(len(values) != len(ids) for key, values in listed.items() if key not in ("tile", "size", "buildings", "vertexStart", "indexStart", "parts")):
            problem(tile, "a column is not as long as the list of buildings")
        if name == "coarse":
            if set(listed) != {"tile", "size", "buildings", "vertexStart", "indexStart", "parts", *COARSE_COLUMNS}:
                problem(tile, "does not have the columns of a coarse tile")
            # Buildings are numbered by the detail tile they are in.
            part = ((centre[ids] - (east, north)) // LEVELS["detail"]["size"]).astype(np.int64) @ (1, across)
            if (np.diff(part) < 0).any() or listed.get("parts") != np.searchsorted(part, np.arange(across * across + 1)).tolist():
                problem(tile, "its buildings are not in the order of their detail tiles, or parts does not say where each begins")
        else:
            ground_of[ids] = listed["g"]
        if ((np.floor(centre[ids] / size) * size) != (east, north)).any():
            problem(tile, "holds a building whose centre is in another tile")
        if east % size or north % size or (east - AREA_UTM[0]) % size or (north - AREA_UTM[1]) % size:
            problem(tile, "is not on the grid")

        # Sorted by building, and the stated ranges are the runs in the mesh.
        numbers = np.arange(len(ids) + 1)
        of_triangle = building[triangles]
        if triangles.max() >= len(positions) or (of_triangle != of_triangle[:, :1]).any():
            problem(tile, "a triangle reaches outside its building's vertices")
            continue
        of_triangle = of_triangle[:, 0]
        vertex_start, index_start = np.array(listed["vertexStart"]), np.array(listed["indexStart"])
        if (np.diff(building.astype(int)) < 0).any() or (np.diff(of_triangle.astype(int)) < 0).any():
            problem(tile, "vertices or triangles are not sorted by building")
            continue
        if not np.array_equal(vertex_start, np.searchsorted(building, numbers)) or not np.array_equal(index_start, 3 * np.searchsorted(of_triangle, numbers)):
            problem(tile, "the ranges in the list are not the runs in the mesh")
            continue
        if (np.diff(vertex_start) < 3).any() or (np.diff(index_start) < 3).any():
            problem(tile, "a building has no triangles")
            continue
        if len(np.unique(triangles)) != len(positions):
            problem(tile, "has vertices no triangle uses")
        if kind.max() > 1:
            problem(tile, "a kind that is neither wall nor roof")

        # In metres from the tile's south-west corner at sea level.
        metres = mesh["translation"] + mesh["scale"] * positions
        a, b, c = (metres[triangles[:, n]] for n in range(3))
        normal = np.cross(b - a, c - a)
        if not np.cross(positions[triangles[:, 1]].astype(np.int64) - positions[triangles[:, 0]], positions[triangles[:, 2]].astype(np.int64) - positions[triangles[:, 0]]).any(axis=1).all():
            problem(tile, "a triangle without area")
        low = metres.min(axis=0) + (east, north, 0)
        high = metres.max(axis=0) + (east, north, 0)
        if low[0] < AREA_UTM[0] - EDGE or low[1] < AREA_UTM[1] - EDGE or high[0] > AREA_UTM[2] + EDGE or high[1] > AREA_UTM[3] + EDGE:
            problem(tile, "reaches outside the map area")

        ground = ground_of[ids]
        if np.isnan(ground).any():
            problem(tile, "holds a building that the detail level gives no ground level")
            continue
        foot = np.minimum.reduceat(metres[:, 2], vertex_start[:-1]) - ground
        roof_top = np.maximum.reduceat(metres[:, 2], vertex_start[:-1]) - ground
        if foot.min() < -0.011 or roof_top.max() > HIGHEST or ground.min() < -10 or ground.max() > 60:
            problem(tile, f"heights out of range: {foot.min():.2f} to {roof_top.max():.2f} m above ground at {ground.min()} to {ground.max()} m")
        # The volume a building encloses above its lowest point, positive if its faces look outwards.
        # Measured from a point under its own middle, which matters where it is not closed.
        middle = np.add.reduceat(metres[:, :2], vertex_start[:-1]) / np.diff(vertex_start)[:, None]
        origin = np.column_stack([middle, foot + ground])[of_triangle]
        relative = [corner - origin for corner in (a, b, c)]
        volume = np.bincount(of_triangle, (relative[0] * np.cross(relative[1], relative[2])).sum(axis=1) / 6, len(ids))
        is_roof = kind[triangles[:, 0]] == ROOF
        roof_down = np.bincount(of_triangle, is_roof & (normal[:, 2] <= 0), len(ids))

        drawn_from_model = from_model[ids] if name == "detail" else np.zeros(len(ids), dtype=bool)
        if "src" in listed and listed["src"] != [0 if m else 1 for m in from_model[ids]]:
            problem(tile, "src disagrees with mesh_buildings.parquet")
        plain = ~drawn_from_model
        expected_top = np.where(np.isnan(top[ids]) | (name == "coarse"), height[ids], top[ids])
        standing = plain & (height[ids] > 0)
        if (np.abs(foot[standing]) > 0.011).any():
            problem(tile, f"building {ids[standing][np.abs(foot[standing]).argmax()]} does not stand on its ground")
        if (np.abs(roof_top - expected_top)[plain] > 0.011).any():
            problem(tile, f"building {ids[plain][np.abs(roof_top - expected_top)[plain].argmax()]} does not reach its height")
        if (roof_down[plain] > 0).any():
            problem(tile, f"building {ids[plain][roof_down[plain].argmax()]} has a roof face that looks down")
        if (volume[standing] <= 0).any():
            problem(tile, f"building {ids[standing][volume[standing].argmin()]} is inside out")
        flat = standing & (np.isnan(top[ids]) | (name == "coarse"))
        difference = np.abs(volume - area[ids] * height[ids])[flat]
        if (difference > 0.02 * (area[ids] * height[ids])[flat] + 2).any():
            problem(tile, f"block {ids[flat][difference.argmax()]} does not have the volume of its footprint times its height")

        model["buildings"] += drawn_from_model.sum()
        model["on_ground"] += (np.abs(foot[drawn_from_model]) <= 0.011).sum()
        model["outward"] += (volume[drawn_from_model] > 0).sum()
        model["roof"] += (is_roof & drawn_from_model[of_triangle]).sum()
        model["roof_up"] += (is_roof & drawn_from_model[of_triangle] & (normal[:, 2] > 0)).sum()
        model["top_error"].append((roof_top - buildings["hmax"].values[ids])[drawn_from_model])

        # The values the viewer shows are those of buildings.parquet.
        rows = buildings.iloc[ids]
        for column, source in {"h": "h", "year": "year", "area": "area", "db": "noise", "save": "save", "floors": "floors", "wall": "wall", "roofing": "roofing"}.items():
            if column not in listed:
                continue
            stated = np.array([np.nan if v is None else v for v in listed[column]], dtype=float)
            if not np.array_equal(stated, rows[source].values.astype(float), equal_nan=True):
                problem(tile, f"column {column} is not what buildings.parquet has")
        if "osm" in listed and listed["osm"] != rows["osm_id"].tolist():
            problem(tile, "column osm is not what buildings.parquet has")

    seen = np.concatenate(seen) if seen else np.empty(0, int)
    ids, times = np.unique(seen, return_counts=True)
    if (times > 1).any():
        problems.append(f"{name}: {(times > 1).sum()} buildings are in more than one tile, such as {ids[times > 1][:5].tolist()}")
    for label, group in (("missing", np.setdiff1d(expected, ids)), ("unexpected", np.setdiff1d(ids, expected))):
        if len(group):
            problems.append(f"{name}: {len(group)} buildings {label}, such as {group[:5].tolist()}")
    totals = level["totals"]
    if [totals["tiles"], totals["buildings"], totals["triangles"], totals["vertices"], totals["meshBytes"], totals["listBytes"]] != [
        len(level["tiles"]), len(seen), stats["triangles"], stats["vertices"], stats["mesh"], stats["list"]
    ]:
        problems.append(f"{name}: the totals in index.json are not the sums of its tiles")

    print(f"{name}: {len(level['tiles'])} tiles of {size} m, {len(seen)} buildings ({len(expected)} expected), {stats['triangles']} triangles, {stats['vertices']} vertices")
    print(
        f"  meshes {stats['mesh'] / 1e6:.1f} MB ({stats['mesh_gzip'] / 1e6:.1f} MB gzipped), building lists {stats['list'] / 1e6:.1f} MB ({stats['list_gzip'] / 1e6:.1f} MB); "
        f"largest mesh {stats['largest'] / 1e6:.2f} MB ({stats['largest_gzip'] / 1e6:.2f} MB)"
    )
    if name == "detail":
        error = np.concatenate(model["top_error"])
        print(f"  {model['buildings']} buildings from the city model, {len(seen) - model['buildings']} from the footprint")
        print(
            f"  of the model's: {model['on_ground'] / model['buildings']:.1%} have a wall down to their ground, {model['outward'] / model['buildings']:.1%} enclose a positive volume, "
            f"{model['roof_up'] / model['roof']:.2%} of roof triangles look up; top against the lidar's highest roof point: "
            f"median {np.median(error):+.2f} m, 5th to 95th percentile {np.percentile(error, 5):+.1f} to {np.percentile(error, 95):+.1f} m"
        )
    return paths


def check_ground(buildings: gpd.GeoDataFrame, ground_of: np.ndarray, problems: list) -> None:
    """Each building's ground level against the terrain the viewer draws."""
    if np.isnan(ground_of).any():
        problems.append(f"ground: {np.isnan(ground_of).sum()} buildings have no ground level")
        return
    footprints = shapely.make_valid(buildings.geometry.values)
    within = shapely.get_coordinates(shapely.point_on_surface(footprints))
    off = np.abs(ground_level(within[:, 0], within[:, 1]) - ground_of)
    if (off > 0.051).any():
        problems.append(f"ground: {(off > 0.051).sum()} buildings do not stand at the height of the terrain under them, such as {np.flatnonzero(off > 0.051)[:5].tolist()}")
    # Along the outline, where the walls come down. The terrain is level there unless
    # another building's ground takes over: a smaller one standing in or against this one.
    points, owner = shapely.get_coordinates(footprints, return_index=True)
    gap = ground_level(points[:, 0], points[:, 1]) - ground_of[owner]
    worst = np.zeros(len(buildings))
    np.maximum.at(worst, owner, np.abs(gap))
    print(
        f"ground: every building's level is the terrain's under it to {off.max():.2f} m; along the outlines the terrain is within 0.1 m of it at "
        f"{(np.abs(gap) <= 0.1).mean():.1%} of the corners and within 0.5 m at {(np.abs(gap) <= 0.5).mean():.1%}; "
        f"{(worst > 0.5).sum()} buildings ({(worst > 0.5).mean():.1%}) have a corner more than 0.5 m off, {(worst > 1.5).sum()} more than 1.5 m"
    )


def check_manifest(index: dict, problems: list) -> None:
    """The manifest's entry lists the tiles of index.json."""
    entry = read_manifest().get("buildings")
    if not entry:
        problems.append("manifest.json: no buildings entry")
        return
    for name, level in index["levels"].items():
        stated = entry["levels"].get(name, {})
        if stated.get("tiles") != [row[:2] for row in level["tiles"]] or stated.get("size") != level["tileSize"] or stated.get("mesh") != "buildings/" + level["mesh"]:
            problems.append(f"manifest.json: the {name} level is not that of index.json")


def validate(paths: list, problems: list) -> None:
    """Run the Khronos validator over the meshes."""
    try:
        run = subprocess.run(
            ["npx", "--yes", "--package", "gltf-validator@2.0.0-dev.3.10", "node", "-e", VALIDATE],
            input="\n".join(str(path) for path in paths), capture_output=True, text=True, timeout=1800,
        )
        report = json.loads(run.stdout.strip().splitlines()[-1])
    except (OSError, subprocess.SubprocessError, ValueError, IndexError) as error:
        problems.append(f"the glTF validator did not run: {error}")
        return
    print(f"glTF validator: {report['files']} files, {report['errors']} errors, {report['warnings']} warnings, {report['infos']} infos, {report['hints']} hints {report['codes'] or ''}")
    if report["files"] != len(paths) or report["errors"] or report["warnings"]:
        problems.append("the glTF validator found errors or warnings")


def main() -> None:
    buildings = gpd.read_parquet(DERIVED / "buildings.parquet")
    everything = np.arange(len(buildings))
    check = pd.read_parquet(DERIVED / "mesh_buildings.parquet")
    from_model = np.zeros(len(buildings), dtype=bool)
    from_model[check.index[check["agrees"]]] = True
    # The top of a footprint building's highest roof level, where it has levels.
    roofs = pd.read_parquet(DERIVED / "roof_shapes.parquet", columns=["id", "top"])
    top = roofs.groupby("id")["top"].max().reindex(everything).values

    index = json.loads((OUT / "index.json").read_text())
    problems: list[str] = []
    if index["buildings"] != len(buildings) or index["crs"] != "EPSG:25832":
        problems.append("index.json: wrong number of buildings or frame")
    ground_of = np.full(len(buildings), np.nan)
    paths = check_level("detail", index["levels"]["detail"], buildings, everything, from_model, top, ground_of, problems)
    paths += check_level("coarse", index["levels"]["coarse"], buildings, everything[buildings["area"].values >= COARSE_MIN_AREA], from_model, top, ground_of, problems)
    check_ground(buildings, ground_of, problems)
    check_manifest(index, problems)
    on_disk = {path for path in OUT.rglob("*") if path.is_file()}
    stated = {OUT / "index.json"} | set(paths) | {path.with_suffix(".json") for path in paths}
    if on_disk != stated:
        problems.append(f"{len(on_disk ^ stated)} files are on disk but not in index.json, or the other way round")
    size = sum(path.stat().st_size for path in on_disk)
    print(f"{len(on_disk)} files, {size / 1e6:.1f} MB in all")

    if "--validator" in sys.argv:
        validate(paths, problems)
    else:
        print("every .glb was parsed with scripts/glb.py; the glTF validator was not run (--validator)")
    if problems:
        kinds = pd.Series(["".join(c for c in text.split(": ", 1)[1] if not c.isdigit()) for text in problems]).value_counts()
        print(f"{len(problems)} problems:")
        for kind, count in kinds.items():
            print(f"  {count} x {kind}")
        for text in problems[:20]:
            print("  " + text)
        raise SystemExit(1)
    print("all checks passed")


if __name__ == "__main__":
    main()
