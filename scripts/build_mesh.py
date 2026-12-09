# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["geopandas>=1.0", "shapely>=2.0", "pyproj>=3.6", "numpy", "pandas", "pyarrow", "pillow>=10"]
# ///
"""Turn the municipality's 3D city model into whole-building meshes for the viewer.

The city model has every building's real roof and wall faces, but it dates from 2011,
covers only Copenhagen Municipality and does not say which building a face belongs to.
So each face is given to a footprint, and a building is drawn from the model only if
the model still agrees with the newer lidar survey there:

  - its roof faces cover at least MIN_COVER of the footprint, and
  - the roof's median and 90th-percentile heights are within MAX_DIFFERENCE of the
    lidar's (buildings.parquet: h50 and h).

Every other building keeps its extruded footprint and lidar roof.

Heights in a mesh are above the building's own ground, taken from the model's bottom
faces. The viewer lifts each building onto its terrain, where the ground under a
building is level; that level is read from the terrain tiles and stored with the mesh.

Inputs:
  data/raw/citymodel/faces.npz    (scripts/fetch_citymodel.py)
  data/derived/buildings.parquet  (scripts/build_buildings.py)
  public/tiles/terrain/           (scripts/build_terrain.py)

Outputs:
  public/tiles/mesh/15/{x}/{y}.bin     the meshes, cut by map tile (format below)
  public/tiles/mesh/metadata.json      which tiles exist
  data/derived/mesh_buildings.parquet  one row per footprint with model faces: the
                                       numbers behind the decision, and `agrees`

A mesh tile holds the buildings whose centre is in it:
  bytes 0-3    "CPHM"
  bytes 4-7    length of the JSON header, uint32
  then         the JSON header, padded with spaces to a multiple of 4 bytes:
               vertices and triangles (counts), wide (true if indices are uint32),
               ids (building ids, as in the building tiles), and one list per value
               used for colouring (h, year, save, listed, green, db; null if unknown),
               and g, the height of the terrain under each building in metres
  then         vertices: int16 x, y, z and uint16 building (an index into ids).
               x and y are in units of 1/EXTENT of the tile from its north-west
               corner, y southwards; z is centimetres above ground.
  then         triangles: three vertex indices each, uint16 or uint32

Run with:  uv run scripts/build_mesh.py
"""

import json
import shutil

import geopandas as gpd
import numpy as np
import pandas as pd
import pyproj
import shapely
from PIL import Image

from common import DERIVED, RAW, ROOT

TILES = ROOT / "public" / "tiles"
WORLD = 20037508.342789244  # half the width of the Web Mercator world, metres
MIN_COVER = 0.8  # share of the footprint the model's roof faces must cover
MAX_DIFFERENCE = 1.5  # metres between the model's and the lidar's roof heights
NEAR = 1.5  # metres; a face this close to a footprint can belong to it
ZOOM = 15
EXTENT = 16384  # units across a tile: about 4 cm on the ground
COLOUR_VALUES = {"h": "h", "year": "year", "save": "save", "listed": "listed", "green": "green", "db": "noise"}


def weighted_quantile(values: np.ndarray, weights: np.ndarray, q: float) -> float:
    order = np.argsort(values)
    cumulative = np.cumsum(weights[order])
    return float(values[order][np.searchsorted(cumulative, q * cumulative[-1])])


def centres(triangles: np.ndarray):
    return shapely.points(triangles[:, :, :2].mean(axis=1))


def inside(triangles: np.ndarray, tree: shapely.STRtree) -> np.ndarray:
    """The footprint each triangle's centre falls in, or -1."""
    points, footprints = tree.query(centres(triangles), predicate="within")
    owner = np.full(len(triangles), -1)
    owner[points] = footprints
    return owner


def check_against_lidar(buildings: gpd.GeoDataFrame, roof: np.ndarray, owner: np.ndarray, ground: pd.Series) -> pd.DataFrame:
    """Per footprint with roof faces: how the model's roof compares with the lidar's."""
    edges = roof[:, 1:, :2] - roof[:, :1, :2]
    plan_area = 0.5 * np.abs(edges[:, 0, 0] * edges[:, 1, 1] - edges[:, 0, 1] * edges[:, 1, 0])
    keep = (owner >= 0) & (plan_area > 1e-4) & np.isin(owner, ground.index)  # vertical faces have no area in plan
    order = np.argsort(owner[keep], kind="stable")
    owner, plan_area = owner[keep][order], plan_area[keep][order]
    height = roof[keep][order][:, :, 2].mean(axis=1) - ground.loc[owner].values

    ids, starts = np.unique(owner, return_index=True)
    areas = buildings.geometry.area.values
    rows = []
    for i, start, end in zip(ids, starts, np.append(starts[1:], len(owner))):
        heights, weights = height[start:end], plan_area[start:end]
        rows.append({
            "id": i,
            "ground": round(float(ground[i]), 2),
            "cover": weights.sum() / areas[i],
            "h50_model": weighted_quantile(heights, weights, 0.5),
            "h_model": weighted_quantile(heights, weights, 0.9),
        })
    check = pd.DataFrame(rows).set_index("id")
    lidar = buildings.loc[check.index]
    check["h50_lidar"], check["h_lidar"] = lidar["h50"], lidar["h"]
    check["agrees"] = (
        (lidar["hsrc"] == "lidar")
        & (check["cover"] >= MIN_COVER)
        & ((check["h50_model"] - check["h50_lidar"]).abs() <= MAX_DIFFERENCE)
        & ((check["h_model"] - check["h_lidar"]).abs() <= MAX_DIFFERENCE)
    )
    return check


def nearest_accepted(triangles: np.ndarray, footprints, accepted: np.ndarray) -> np.ndarray:
    """The accepted footprint within NEAR of each triangle's centre, or -1."""
    tree = shapely.STRtree(footprints[accepted])
    points, hits = tree.query_nearest(centres(triangles), max_distance=NEAR, all_matches=False)
    owner = np.full(len(triangles), -1)
    owner[points] = accepted[hits]
    return owner


def hanging_from_roof(wall: np.ndarray, roof: np.ndarray, roof_owner: np.ndarray) -> np.ndarray:
    """The footprint whose roof each wall triangle hangs from, or -1.

    A wall shares its top corners with the roof above it, which says whose wall it is
    even where the footprint is drawn some metres off the model's outline. A wall face
    goes to the footprint whose roof faces touch the most of its corners: at least two
    (an edge), and more than any other footprint's.
    """
    corners = np.rint(np.concatenate([roof.reshape(-1, 3), wall.reshape(-1, 3)]) * 1000).astype(np.int64)  # millimetres
    _, corner = np.unique(corners, axis=0, return_inverse=True)
    corner = corner.ravel()
    roof_corner, wall_corner = corner[: len(roof) * 3], corner[len(roof) * 3 :]
    on_roof = pd.DataFrame({"corner": roof_corner, "owner": np.repeat(roof_owner, 3)}).drop_duplicates()

    # A four-cornered face was stored as two triangles in a row that share a diagonal;
    # the lower one touches the roof at one corner only, so the face is judged whole.
    second_half = np.zeros(len(wall), dtype=bool)
    second_half[1:] = (wall[1:, 0] == wall[:-1, 0]).all(axis=1) & (wall[1:, 1] == wall[:-1, 2]).all(axis=1)
    face = np.cumsum(~second_half) - 1

    of_face = pd.DataFrame({"face": np.repeat(face, 3), "corner": wall_corner}).drop_duplicates()
    votes = of_face.merge(on_roof, on="corner").groupby(["face", "owner"]).size().rename("corners").reset_index()
    votes = votes.sort_values(["face", "corners"], ascending=[True, False])
    first = votes.drop_duplicates("face")
    second = votes[votes.duplicated("face")].drop_duplicates("face").set_index("face")["corners"]
    runner_up = second.reindex(first["face"]).fillna(0).values
    clear = first[(first["corners"].values >= 2) & (first["corners"].values > runner_up)]
    owner_of_face = np.full(face[-1] + 1, -1)
    owner_of_face[clear["face"].values] = clear["owner"].values
    return owner_of_face[face]


def terrain_level(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """The height of the viewer's terrain at Web Mercator points, in metres; 0 outside it."""
    folder = TILES / "terrain"
    meta = json.loads((folder / "metadata.json").read_text())
    zoom, pixels = meta["maxzoom"], meta["tileSize"]
    column = (x + WORLD) / (2 * WORLD) * 2**zoom * pixels
    row = (WORLD - y) / (2 * WORLD) * 2**zoom * pixels
    tile = pd.DataFrame({"x": (column // pixels).astype(int), "y": (row // pixels).astype(int)})
    level = np.zeros(len(x))
    for (tx, ty), points in tile.groupby(["x", "y"]).indices.items():
        path = folder / str(zoom) / str(tx) / f"{ty}.png"
        if not path.exists():
            continue
        rgb = np.asarray(Image.open(path).convert("RGB")).astype(np.int64)
        metres = -10000 + (rgb[:, :, 0] * 65536 + rgb[:, :, 1] * 256 + rgb[:, :, 2]) * 0.1  # Mapbox Terrain-RGB
        level[points] = metres[row[points].astype(int) - ty * pixels, column[points].astype(int) - tx * pixels]
    return level


def write_tile(path, vertices: np.ndarray, triangles: np.ndarray, header: dict) -> int:
    wide = len(vertices) > 65535
    header = json.dumps({"vertices": len(vertices), "triangles": len(triangles), "wide": wide, **header}, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    data = b"CPHM" + np.uint32(len(header)).tobytes() + header + vertices.tobytes() + triangles.astype("<u4" if wide else "<u2").tobytes()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return len(data)


def model_faces(buildings: gpd.GeoDataFrame, faces):
    """Give the model's faces to footprints and keep the buildings that agree with the lidar.

    Returns (check, triangles, owner, is_wall, ground): the numbers behind the decision
    per footprint with model faces; the roof and wall triangles of the accepted
    buildings, in EPSG:25832 with DVR90 heights; the footprint each belongs to; which
    of them are walls; and the model's ground level under each footprint.
    """
    footprints = buildings.geometry.values
    tree = shapely.STRtree(footprints)

    # Ground level under each building: the model's bottom faces.
    bottom = faces["bottom"]
    owner = inside(bottom, tree)
    ground = pd.Series(bottom[owner >= 0][:, :, 2].mean(axis=1)).groupby(owner[owner >= 0]).median()

    roof = faces["roof"]
    roof_owner = inside(roof, tree)
    check = check_against_lidar(buildings, roof, roof_owner, ground)
    accepted = check.index[check["agrees"]].values
    print(f"{len(check)} footprints have model faces; {len(accepted)} agree with the lidar ({len(accepted) / len(check):.0%})")

    # Faces of the accepted buildings. Roof faces outside every footprint (eaves) go to
    # the accepted footprint they are next to. A wall goes to the accepted footprint
    # whose roof it hangs from; failing that, to the one it is next to.
    loose = roof_owner < 0
    roof_owner[loose] = nearest_accepted(roof[loose], footprints, accepted)
    is_accepted = np.zeros(len(buildings), dtype=bool)
    is_accepted[accepted] = True
    wall = faces["wall"]
    wall_owner = hanging_from_roof(wall, roof, roof_owner)
    hangs = (wall_owner >= 0) & is_accepted[np.maximum(wall_owner, 0)]
    wall_owner[~hangs] = nearest_accepted(wall[~hangs], footprints, accepted)
    print(f"{hangs.sum()} wall triangles hang from an accepted roof, {(wall_owner[~hangs] >= 0).sum()} more are next to an accepted footprint")
    keep_roof = (roof_owner >= 0) & is_accepted[np.maximum(roof_owner, 0)]
    keep_wall = wall_owner >= 0
    triangles = np.concatenate([roof[keep_roof], wall[keep_wall]])
    owner = np.concatenate([roof_owner[keep_roof], wall_owner[keep_wall]])
    is_wall = np.concatenate([np.zeros(keep_roof.sum(), dtype=bool), np.ones(keep_wall.sum(), dtype=bool)])
    print(f"{keep_roof.sum()} roof and {keep_wall.sum()} wall triangles")
    return check, triangles, owner, is_wall, ground


def heights_above_ground(triangles: np.ndarray, owner: np.ndarray, is_wall: np.ndarray, ground: pd.Series) -> np.ndarray:
    """Each corner's height above its building's own ground, in metres.

    The foot of a wall follows the real ground, which slopes; on the level ground a
    building is stood on it goes to zero.
    """
    z = triangles[:, :, 2] - ground.loc[owner].values[:, None]
    z[is_wall[:, None] & (z < NEAR)] = 0
    return np.clip(z, 0, 320)


def main() -> None:
    buildings = gpd.read_parquet(DERIVED / "buildings.parquet")
    footprints = buildings.geometry.values
    check, triangles, owner, is_wall, ground = model_faces(buildings, np.load(RAW / "citymodel" / "faces.npz"))
    check.to_parquet(DERIVED / "mesh_buildings.parquet")
    accepted = check.index[check["agrees"]].values
    z = heights_above_ground(triangles, owner, is_wall, ground)

    # Into Web Mercator, then into units of the tile each building's centre is in.
    to_mercator = pyproj.Transformer.from_crs(25832, 3857, always_xy=True)
    x, y = to_mercator.transform(triangles[:, :, 0].ravel(), triangles[:, :, 1].ravel())
    x, y = x.reshape(-1, 3), y.reshape(-1, 3)
    centre = shapely.get_coordinates(shapely.centroid(footprints))
    centre_x, centre_y = to_mercator.transform(centre[:, 0], centre[:, 1])
    size = 2 * WORLD / 2**ZOOM
    tile_x = np.floor((centre_x + WORLD) / size).astype(int)
    tile_y = np.floor((WORLD - centre_y) / size).astype(int)
    # The terrain is level under a building; a point that is surely inside gives that level.
    within = shapely.get_coordinates(shapely.point_on_surface(footprints[accepted]))
    terrain = np.zeros(len(buildings))
    terrain[accepted] = terrain_level(*to_mercator.transform(within[:, 0], within[:, 1]))
    qx = np.rint((x + WORLD - tile_x[owner][:, None] * size) / size * EXTENT)
    qy = np.rint((WORLD - y - tile_y[owner][:, None] * size) / size * EXTENT)
    if max(np.abs(qx).max(), np.abs(qy).max()) > 32767:
        raise SystemExit("a building reaches further from its tile than the mesh format can hold")

    out = TILES / "mesh"
    if out.exists():
        shutil.rmtree(out)
    tile_key = tile_x[owner] * 100000 + tile_y[owner]
    order = np.argsort(tile_key, kind="stable")
    keys, starts = np.unique(tile_key[order], return_index=True)
    tiles, size_total = [], 0
    for key, start, end in zip(keys, starts, np.append(starts[1:], len(order))):
        rows = order[start:end]
        ids, local = np.unique(owner[rows], return_inverse=True)
        corners = np.stack(
            [qx[rows], qy[rows], np.rint(z[rows] * 100), np.repeat(local[:, None], 3, axis=1)], axis=2
        ).reshape(-1, 4).astype(np.int32)
        vertices, index = np.unique(corners, axis=0, return_inverse=True)
        index = index.reshape(-1, 3)
        # Drop triangles that collapsed to a line or a point when their corners were rounded.
        index = index[(index[:, 0] != index[:, 1]) & (index[:, 1] != index[:, 2]) & (index[:, 0] != index[:, 2])]
        packed = np.empty(len(vertices), dtype=[("x", "<i2"), ("y", "<i2"), ("z", "<i2"), ("b", "<u2")])
        packed["x"], packed["y"], packed["z"], packed["b"] = vertices.T
        values = {"ids": [int(i) for i in ids], "g": [round(float(v), 1) for v in terrain[ids]]}
        rows_of = buildings.iloc[ids]
        for name, column in COLOUR_VALUES.items():
            series = rows_of[column]
            if series.dtype == bool:
                values[name] = [int(v) for v in series]
            else:
                values[name] = [None if pd.isna(v) else round(float(v), 1) for v in series]
        tx, ty = int(key // 100000), int(key % 100000)
        size_total += write_tile(out / str(ZOOM) / str(tx) / f"{ty}.bin", packed, index, values)
        tiles.append([tx, ty])

    (out / "metadata.json").write_text(json.dumps({"zoom": ZOOM, "extent": EXTENT, "buildings": len(accepted), "tiles": tiles}) + "\n")
    print(f"wrote {len(tiles)} mesh tiles, {size_total / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
