// What the street-level spike loads: the ground as triangles by kind of surface
// (scripts/build_ground_vectors.py), the terrain's heights under them, the roads'
// centre lines, the buildings' detail tiles and the street lamps. No three here
// but the typed arrays it will be handed.
import { parseHeights } from '../data/terrain.js';
import { createTiling, heightIn } from '../geo/grid.js';

async function get(url, read) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  return read(response);
}
const json = (url) => get(url, (r) => r.json());
const bytes = (url) => get(url, (r) => r.arrayBuffer());
const named = (template, kx, ky) => template.replace('{east}', kx).replace('{north}', ky);

/** The meshes of a ground tile: [{ kind, position: Float32Array, index: Uint32Array }] in the viewer's frame. */
export function parseGround(buffer, index, frame, kx, ky) {
  const view = new DataView(buffer);
  const count = view.getUint32(0, true);
  const [x0, z0] = frame.toLocal(kx * index.size + index.offset, ky * index.size + index.offset);
  const meshes = [];
  let at = 4 + count * 12;
  for (let k = 0; k < count; k++) {
    const kind = index.kinds[view.getUint32(4 + k * 12, true)];
    const vertices = view.getUint32(8 + k * 12, true);
    const indices = view.getUint32(12 + k * 12, true);
    const packed = new Int16Array(buffer, at, vertices * 3);
    at += Math.ceil((vertices * 6) / 4) * 4;
    const position = new Float32Array(vertices * 3);
    for (let v = 0; v < vertices; v++) {
      position[v * 3] = x0 + packed[v * 3] * index.xzStep;
      position[v * 3 + 1] = packed[v * 3 + 1] * index.yStep;
      position[v * 3 + 2] = z0 - packed[v * 3 + 2] * index.xzStep;
    }
    const wide = vertices > 65536;
    meshes.push({ kind, position, index: wide ? new Uint32Array(buffer, at, indices) : new Uint16Array(buffer, at, indices) });
    at += Math.ceil((indices * (wide ? 4 : 2)) / 4) * 4;
  }
  return meshes;
}

/**
 * Everything of the squares around a point. Returns
 *
 *   ground      [{ kind, position, index }]
 *   roads       [{ kind, name, bridge, points: [[x, y, z], ...] }] in the viewer's frame
 *   heightAt    (x, z) -> metres above sea level
 *   bounds      { west, south, east, north } in UTM metres
 *   lamps       { count, x, y, z, mast, angles, ringReach, rings }: `rings` has, for each lamp,
 *               how far its light gets in each of `angles` directions, in 255ths of `ringReach`
 */
export async function loadWorld({ base, overlays, manifest, frame, around, reach = 1 }) {
  const index = await json(`${base}groundmesh/index.json`);
  const tiling = createTiling(manifest.terrain);
  const { samples, path } = manifest.terrain.tiles;
  // The square `around` (a UTM point) lies in, and those up to `reach` squares from it.
  const [cx, cy] = tiling.squareAt(...around);
  const squares = index.tiles.filter(([kx, ky]) => Math.abs(kx - cx) <= reach && Math.abs(ky - cy) <= reach);
  if (!squares.length) throw new Error('There is no ground built there');

  const grids = new Map();
  const ground = [];
  const roads = [];
  await Promise.all(
    squares.map(async ([kx, ky]) => {
      const [mesh, ways, heights] = await Promise.all([bytes(base + named(index.path, kx, ky)), json(base + named(index.roads, kx, ky)), bytes(base + named(path, kx, ky))]);
      grids.set(tiling.key(kx, ky), tiling.tileGrid(kx, ky, parseHeights(heights, samples, samples)));
      ground.push(...parseGround(mesh, index, frame, kx, ky));
      const [x0, z0] = frame.toLocal(kx * index.size + index.offset, ky * index.size + index.offset);
      for (const way of ways.roads) roads.push({ ...way, points: way.points.map(([x, y, z]) => [x0 + x, y, z0 - z]) });
    }),
  );

  const heightAt = (x, z) => {
    const [east, north] = frame.toUtm(x, z);
    const grid = grids.get(tiling.key(...tiling.squareAt(east, north)));
    return (grid && heightIn(grid, east, north)) ?? 0;
  };

  const xs = squares.map(([kx]) => kx);
  const ys = squares.map(([, ky]) => ky);
  const { size, offset } = index;
  const bounds = { west: Math.min(...xs) * size + offset, south: Math.min(...ys) * size + offset, east: (Math.max(...xs) + 1) * size + offset, north: (Math.max(...ys) + 1) * size + offset };

  // The lamps of these squares, each with its ring of distances to the buildings around it.
  const { file } = manifest.lamps;
  const table = await bytes(base + file);
  const head = new DataView(table);
  const all = head.getUint32(0, true);
  const angles = head.getUint32(4, true);
  const ringReach = head.getFloat32(8, true);
  const places = new Float32Array(table, 12, all * 3);
  const allRings = new Uint8Array(table, 12 + all * 12, all * angles);
  const [left, bottom] = frame.toLocal(bounds.west, bounds.south);
  const [right, top] = frame.toLocal(bounds.east, bounds.north);
  const inside = [];
  for (let i = 0; i < all; i++) {
    const x = places[i * 3];
    const z = places[i * 3 + 1];
    if (x >= left && x <= right && z >= top && z <= bottom) inside.push(i);
  }
  const lamps = { count: inside.length, x: [], y: [], z: [], mast: [], angles, ringReach, rings: new Uint8Array(Math.max(1, inside.length) * angles) };
  inside.forEach((i, k) => {
    const x = places[i * 3];
    const z = places[i * 3 + 1];
    lamps.x.push(x);
    lamps.z.push(z);
    lamps.y.push(heightAt(x, z));
    lamps.mast.push(places[i * 3 + 2]);
    lamps.rings.set(allRings.subarray(i * angles, (i + 1) * angles), k * angles);
  });

  return { ground, roads, heightAt, bounds, lamps };
}
