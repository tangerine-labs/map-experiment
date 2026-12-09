"""Shared by the building tile scripts: writing and reading a triangle mesh as binary glTF.

A file holds one mesh with one primitive. Positions are whole numbers (int16, the
KHR_mesh_quantization extension) and the node's scale and translation turn them into
metres. Each vertex also says which building it belongs to and what kind of face it is
on. There are no normals, texture coordinates or materials.

glTF wants each vertex attribute to start on a multiple of four bytes, so in the file a
position takes 8 bytes and the two other attributes 4 bytes each; the padding is zeros.
"""

import json
import struct

import numpy as np

BYTE, SHORT, USHORT, UINT = 5121, 5122, 5123, 5125  # glTF's names for uint8, int16, uint16, uint32
DTYPES = {BYTE: "<u1", SHORT: "<i2", USHORT: "<u2", UINT: "<u4"}
COMPONENTS = {"SCALAR": 1, "VEC3": 3}
VERTICES, INDICES = 34962, 34963  # what a buffer view is for
LIMIT = 32767  # the largest int16


def padded(values: np.ndarray, dtype: str, stride: int) -> bytes:
    """One row per vertex, each padded with zeros to `stride` bytes."""
    values = np.ascontiguousarray(values.reshape(len(values), -1).astype(dtype))
    rows = np.zeros((len(values), stride), np.uint8)
    rows[:, : values.shape[1] * values.itemsize] = values.view(np.uint8).reshape(len(values), -1)
    return rows.tobytes()


def write_glb(path, positions, building, kind, triangles, scale, translation, name: str) -> int:
    """Write one mesh; returns the size of the file in bytes.

    `positions` are whole numbers of shape (n, 3) within int16; a position times `scale`
    plus `translation` is in metres. `building` and `kind` have one value per vertex
    and `triangles` three vertex indices per row.
    """
    positions, triangles = np.asarray(positions), np.asarray(triangles)
    count = len(positions)
    if count == 0 or len(triangles) == 0:
        raise ValueError(f"{name}: nothing to write")
    if np.abs(positions).max() > LIMIT or building.max() > 65535 or kind.max() > 255:
        raise ValueError(f"{name}: a value does not fit its type")
    wide = count > 65535
    parts = [
        padded(positions, "<i2", 8),
        padded(building, "<u2", 4),
        padded(kind, "<u1", 4),
        triangles.astype("<u4" if wide else "<u2").tobytes(),
    ]
    parts[3] += b"\0" * (-len(parts[3]) % 4)
    offsets = np.cumsum([0] + [len(part) for part in parts])
    views = [
        {"buffer": 0, "byteOffset": int(offsets[0]), "byteLength": len(parts[0]), "byteStride": 8, "target": VERTICES},
        {"buffer": 0, "byteOffset": int(offsets[1]), "byteLength": len(parts[1]), "byteStride": 4, "target": VERTICES},
        {"buffer": 0, "byteOffset": int(offsets[2]), "byteLength": len(parts[2]), "byteStride": 4, "target": VERTICES},
        {"buffer": 0, "byteOffset": int(offsets[3]), "byteLength": triangles.size * (4 if wide else 2), "target": INDICES},
    ]
    accessors = [
        {
            "bufferView": 0,
            "componentType": SHORT,
            "count": count,
            "type": "VEC3",
            "min": [int(v) for v in positions.min(axis=0)],
            "max": [int(v) for v in positions.max(axis=0)],
        },
        {"bufferView": 1, "componentType": USHORT, "count": count, "type": "SCALAR"},
        {"bufferView": 2, "componentType": BYTE, "count": count, "type": "SCALAR"},
        {"bufferView": 3, "componentType": UINT if wide else USHORT, "count": int(triangles.size), "type": "SCALAR"},
    ]
    document = {
        "asset": {"version": "2.0", "generator": "scripts/build_building_tiles.py"},
        "extensionsUsed": ["KHR_mesh_quantization"],
        "extensionsRequired": ["KHR_mesh_quantization"],
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": name, "mesh": 0, "scale": [float(v) for v in scale], "translation": [float(v) for v in translation]}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "_BUILDING": 1, "_KIND": 2}, "indices": 3, "mode": 4}]}],
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{"byteLength": int(offsets[-1])}],
    }
    text = json.dumps(document, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    binary = b"".join(parts)
    length = 12 + 8 + len(text) + 8 + len(binary)
    data = b"glTF" + struct.pack("<II", 2, length) + struct.pack("<I", len(text)) + b"JSON" + text + struct.pack("<I", len(binary)) + b"BIN\0" + binary
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return length


def read_glb(path) -> dict:
    """Read a file written by write_glb back, checking its structure on the way.

    Returns the glTF document as "document", the node's "scale" and "translation", and
    the arrays "positions" (n, 3), "building", "kind" and "triangles" (m, 3).
    """
    data = path.read_bytes()
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2 or length != len(data):
        raise ValueError(f"{path}: not a binary glTF 2 file of the length it states")
    text_length, text_kind = struct.unpack_from("<I4s", data, 12)
    binary_length, binary_kind = struct.unpack_from("<I4s", data, 20 + text_length)
    if text_kind != b"JSON" or binary_kind != b"BIN\0" or 28 + text_length + binary_length != length:
        raise ValueError(f"{path}: chunks are not JSON then BIN filling the file")
    document = json.loads(data[20 : 20 + text_length])
    binary = data[28 + text_length :]
    if document["buffers"][0]["byteLength"] != len(binary):
        raise ValueError(f"{path}: the buffer is not as long as stated")

    def accessor(index: int) -> np.ndarray:
        accessor = document["accessors"][index]
        view = document["bufferViews"][accessor["bufferView"]]
        dtype, width = np.dtype(DTYPES[accessor["componentType"]]), COMPONENTS[accessor["type"]]
        stride = view.get("byteStride", dtype.itemsize * width)
        start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        if start + view["byteLength"] > len(binary) or accessor["count"] * stride > view["byteLength"]:
            raise ValueError(f"{path}: accessor {index} reaches outside its buffer")
        rows = np.frombuffer(binary, np.uint8, accessor["count"] * stride, start).reshape(accessor["count"], stride)
        return np.ascontiguousarray(rows[:, : dtype.itemsize * width]).view(dtype).reshape(accessor["count"], width)

    (node,) = document["nodes"]
    (mesh,) = document["meshes"]
    (primitive,) = mesh["primitives"]
    attributes = primitive["attributes"]
    return {
        "document": document,
        "scale": np.array(node["scale"]),
        "translation": np.array(node["translation"]),
        "positions": accessor(attributes["POSITION"]),
        "building": accessor(attributes["_BUILDING"])[:, 0],
        "kind": accessor(attributes["_KIND"])[:, 0],
        "triangles": accessor(primitive["indices"]).reshape(-1, 3),
    }
