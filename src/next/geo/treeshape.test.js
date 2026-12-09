import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parseTrees } from '../data/trees.js';
import { DETAIL, LINEAR, reachAt, treeSize, writeTree } from './treeshape.js';

const RINGS = 6;
const SECTORS = 12;

// A table of one tree, as data/trees.js gives it. `profile` is rings of reaches in metres.
function tableOf({ profile = null, conifer = false, lean = [0, 0], topLean = [0, 0] } = {}) {
  const bytes = new Uint8Array(RINGS * SECTORS);
  if (profile) profile.forEach((ring, k) => ring.forEach((metres, j) => (bytes[k * SECTORS + j] = metres / 0.05)));
  return {
    count: 1,
    columns: {
      ground: Int16Array.of(250),
      h: Uint16Array.of(1600),
      crown_r: Uint16Array.of(400),
      trunk_r: Uint8Array.of(40),
      z: Uint16Array.of(480, 700, 1000, 1300, 1450, 1600),
      lean: Int8Array.from(lean, (metres) => metres * 10),
      top_lean: Int8Array.from(topLean, (metres) => metres * 10),
      flags: Uint8Array.of((profile ? 5 : 0) + (conifer ? 2 : 0)),
      leaf: Uint8Array.of(255, 128, 0),
      bark: Uint8Array.of(100, 100, 100),
      profile_base: Uint16Array.of(profile ? 800 : 0),
      profile: bytes,
    },
    scale: { ground: 0.01, h: 0.01, crown_r: 0.01, trunk_r: 0.01, z: 0.01, lean: 0.1, top_lean: 0.1, profile_base: 0.01, profile: 0.05 },
    flags: { lidar: 1, conifer: 2, profile: 4 },
    levels: [0.65, 1, 0.85, 0.65, 0.4],
    profile: { rings: RINGS, sectors: SECTORS, scale: 0.05 },
  };
}

// Build the tree at (100, -50) and return its vertices as [x, y, z] and its triangles.
function build(table, detail) {
  const [vertices, triangles] = treeSize(table, 0, detail);
  // One vertex and one triangle of room before and after, to see nothing else is touched.
  const out = {
    position: new Float32Array((vertices + 2) * 3).fill(NaN),
    colour: new Float32Array((vertices + 2) * 3).fill(NaN),
    index: new Uint32Array((triangles + 2) * 3).fill(4e9),
  };
  writeTree(table, 0, detail, 100, -50, out, 1, 1);
  const points = [];
  for (let v = 1; v <= vertices; v++) points.push([...out.position.subarray(v * 3, v * 3 + 3)]);
  return { out, points, vertices, triangles };
}

// A crown that reaches 6 m to the east, 3 m to the north and 1 m elsewhere,
// and narrows to half of that at the highest ring.
const lopsided = Array.from({ length: RINGS }, (_, k) =>
  Array.from({ length: SECTORS }, (_, j) => (j === 0 ? 6 : j === 3 ? 3 : 1) * (1 - k / 10)),
);

describe('reachAt', () => {
  const bytes = Uint8Array.from(lopsided.flat(), (metres) => Math.round(metres / 0.05));
  const stored = (k, j) => bytes[k * SECTORS + j] * 0.05;

  test('gives the measured reach at a measured height and direction', () => {
    for (let k = 0; k < RINGS; k++) {
      const out = reachAt(bytes, 0, RINGS, SECTORS, 0.05, k / RINGS, 12, []);
      for (let j = 0; j < SECTORS; j++) expect(out[j]).toBeCloseTo(stored(k, j), 9);
      const fine = reachAt(bytes, 0, RINGS, SECTORS, 0.05, k / RINGS, 24, []);
      for (let j = 0; j < SECTORS; j++) expect(fine[j * 2]).toBeCloseTo(stored(k, j), 9);
    }
  });

  test('stays between its neighbours in between', () => {
    const fine = reachAt(bytes, 0, RINGS, SECTORS, 0.05, 0, 24, []);
    for (let j = 0; j < SECTORS; j++) {
      const a = stored(0, j);
      const b = stored(0, (j + 1) % SECTORS);
      expect(fine[j * 2 + 1]).toBeGreaterThanOrEqual(Math.min(a, b) - 1e-9);
      expect(fine[j * 2 + 1]).toBeLessThanOrEqual(Math.max(a, b) + 1e-9);
    }
    const half = reachAt(bytes, 0, RINGS, SECTORS, 0.05, 0.5 / RINGS, 12, []);
    expect(half[0]).toBeLessThan(stored(0, 0));
    expect(half[0]).toBeGreaterThan(stored(1, 0));
  });

  test('closes the crown at the top', () => {
    const last = reachAt(bytes, 0, RINGS, SECTORS, 0.05, 5 / RINGS, 12, []);
    const above = reachAt(bytes, 0, RINGS, SECTORS, 0.05, 5.5 / RINGS, 12, []);
    const top = reachAt(bytes, 0, RINGS, SECTORS, 0.05, 1, 12, []);
    expect(above[0]).toBeLessThan(last[0]);
    expect(above[0]).toBeGreaterThan(last[0] * 0.8); // rounded, not a cone
    expect(top.every((value) => value === 0)).toBe(true);
  });

  test('reads the tree it is pointed at', () => {
    const two = new Uint8Array(2 * RINGS * SECTORS);
    two.set(bytes, RINGS * SECTORS);
    expect(reachAt(two, RINGS * SECTORS, RINGS, SECTORS, 0.05, 0, 12, [])[0]).toBeCloseTo(6, 9);
    expect(reachAt(two, 0, RINGS, SECTORS, 0.05, 0, 12, [])[0]).toBe(0);
  });
});

describe('writeTree', () => {
  for (const [name, detail] of Object.entries(DETAIL)) {
    for (const [kind, table] of [
      ['measured', tableOf({ profile: lopsided })],
      ['turned', tableOf()],
      ['conifer', tableOf({ conifer: true })],
    ]) {
      test(`fills exactly the vertices and triangles treeSize counts: ${kind}, ${name}`, () => {
        const { out, vertices, triangles } = build(table, detail);
        const filled = (array, from, to) => [...array.subarray(from * 3, to * 3)].every((value) => !Number.isNaN(value) && value !== 4e9);
        expect(filled(out.position, 1, vertices + 1)).toBe(true);
        expect(filled(out.colour, 1, vertices + 1)).toBe(true);
        expect(filled(out.index, 1, triangles + 1)).toBe(true);
        for (const array of [out.position, out.colour]) {
          expect([...array.subarray(0, 3), ...array.subarray((vertices + 1) * 3)].every(Number.isNaN)).toBe(true);
        }
        expect([...out.index.subarray(0, 3), ...out.index.subarray((triangles + 1) * 3)].every((value) => value === 4e9)).toBe(true);
        const used = new Set(out.index.subarray(3, (triangles + 1) * 3));
        expect(Math.min(...used)).toBe(1);
        expect(Math.max(...used)).toBe(vertices);
        expect(used.size).toBe(vertices);
      });
    }
  }

  test('puts sector 0 to the east and turns anticlockwise, north being minus z', () => {
    for (const detail of Object.values(DETAIL)) {
      const { points } = build(tableOf({ profile: lopsided }), detail);
      const xs = points.map(([x]) => x - 100);
      const zs = points.map(([, , z]) => z + 50);
      expect(Math.max(...xs)).toBeCloseTo(6, 5); // east
      expect(Math.min(...zs)).toBeCloseTo(-3, 5); // north
      expect(Math.min(...xs)).toBeCloseTo(-1, 5); // west
      expect(Math.max(...zs)).toBeCloseTo(1, 5); // south
    }
  });

  test('stands on the ground and ends at the measured height', () => {
    for (const table of [tableOf({ profile: lopsided }), tableOf(), tableOf({ conifer: true })]) {
      const { points } = build(table, DETAIL.high);
      const ys = points.map(([, y]) => y);
      expect(Math.max(...ys)).toBeCloseTo(2.5 + 16, 5);
      expect(Math.min(...ys)).toBeCloseTo(2.5 - 0.5, 5); // the trunk goes half a metre into the ground
    }
  });

  test('draws the lowest ring of a profile at its base, as measured', () => {
    const { points } = build(tableOf({ profile: lopsided }), DETAIL.low);
    const ring = points.filter(([, y]) => Math.abs(y - (2.5 + 8)) < 1e-4);
    expect(ring).toHaveLength(12);
    ring.forEach(([x, , z], j) => {
      const reach = j === 0 ? 6 : j === 3 ? 3 : 1;
      expect(x - 100).toBeCloseTo(reach * Math.cos((j * Math.PI) / 6), 5);
      expect(z + 50).toBeCloseTo(-reach * Math.sin((j * Math.PI) / 6), 5);
    });
  });

  test('draws a tree without a profile round, from its crown radius and levels', () => {
    const { points } = build(tableOf(), DETAIL.high);
    const crown = points.filter(([, y]) => y > 2.5 + 4.8 + 0.5);
    const widest = Math.max(...crown.map(([x, , z]) => Math.hypot(x - 100, z + 50)));
    expect(widest).toBeCloseTo(4, 5);
    const at = crown.filter(([x, , z]) => Math.abs(Math.hypot(x - 100, z + 50) - 4) < 1e-4);
    expect(at).toHaveLength(8);
    expect(at[0][1]).toBeCloseTo(2.5 + (7 + 10) / 2, 5); // the middle of the widest level
  });

  test('draws a conifer without a profile as a cone', () => {
    const { points } = build(tableOf({ conifer: true }), DETAIL.high);
    const crown = points.filter(([, y]) => y > 2.5 + 4.8 + 0.5);
    expect(crown).toHaveLength(1); // nothing between the skirt and the top
    expect(crown[0]).toEqual([100, 18.5, -50]);
  });

  test('leans the trunk towards the crown and the top with it', () => {
    const { points } = build(tableOf({ lean: [2, 1], topLean: [3, -1] }), DETAIL.high);
    const top = points.find(([, y]) => Math.abs(y - 18.5) < 1e-4);
    expect(top[0]).toBeCloseTo(103, 5);
    expect(top[2]).toBeCloseTo(-49, 5);
    const trunk = points.slice(-12);
    const foot = trunk.slice(0, 6);
    const head = trunk.slice(6);
    const middle = (ring, axis) => ring.reduce((sum, point) => sum + point[axis], 0) / ring.length;
    expect(middle(foot, 0)).toBeCloseTo(100, 5);
    expect(middle(head, 0)).toBeCloseTo(101, 5); // half the lean east
    expect(middle(head, 2)).toBeCloseTo(-50.5, 5); // and north
    expect(Math.hypot(foot[0][0] - 100, foot[0][2] + 50)).toBeCloseTo(0.4, 5);
  });

  test('colours leaves and bark in linear light, darker underneath', () => {
    const { out, vertices } = build(tableOf({ profile: lopsided }), DETAIL.high);
    const colours = [];
    for (let v = 1; v <= vertices; v++) colours.push([...out.colour.subarray(v * 3, v * 3 + 3)]);
    const top = colours.find(([r]) => Math.abs(r - 1) < 1e-6);
    expect(top[1]).toBeCloseTo(LINEAR[128], 6);
    expect(top[2]).toBe(0);
    expect(LINEAR[128]).toBeCloseTo(0.2158605, 6);
    expect(colours[0][0]).toBeLessThan(0.6); // where the underside meets the trunk
    const bark = colours.at(-12);
    expect(bark[0]).toBeCloseTo(LINEAR[100], 6);
    expect(bark[0]).toBe(bark[2]);
  });
});

// Tree 21781 of the real table stands alone and is lopsided. Read with Python,
// its lowest ring reaches 6.6 m east, 0.6 m north, 6.55 m west and 7.1 m south.
describe('a real tree', () => {
  const folder = new URL('../../../public/data/trees/', import.meta.url);
  const file = readFileSync(new URL('trees.bin', folder));
  const table = parseTrees(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), JSON.parse(readFileSync(new URL('index.json', folder), 'utf8')));

  test('is drawn with its measured outline the right way round', () => {
    const i = 21781;
    const [vertices, triangles] = treeSize(table, i, DETAIL.low);
    const out = { position: new Float32Array(vertices * 3), colour: new Float32Array(vertices * 3), index: new Uint32Array(triangles * 3) };
    writeTree(table, i, DETAIL.low, 0, 0, out, 0, 0);
    const base = table.columns.ground[i] * 0.01 + table.columns.profile_base[i] * 0.01;
    // The first vertex is where the underside meets the trunk; the lowest ring follows it.
    const ring = [];
    for (let v = 1; v <= 12; v++) {
      expect(out.position[v * 3 + 1]).toBeCloseTo(base, 4);
      ring.push([out.position[v * 3], out.position[v * 3 + 2]]);
    }
    expect(ring[0][0]).toBeCloseTo(6.6, 4); // east is plus x
    expect(ring[3][1]).toBeCloseTo(-0.6, 4); // north is minus z
    expect(ring[6][0]).toBeCloseTo(-6.55, 4);
    expect(ring[9][1]).toBeCloseTo(7.1, 4);
    expect(ring.map(([x, z]) => +Math.hypot(x, z).toFixed(2))).toEqual([6.6, 2.95, 1.0, 0.6, 0.65, 2.05, 6.55, 7.1, 7.25, 7.1, 7.15, 7.25]);
  });
});
