import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';
import { checkManifest } from './manifest.js';
import { cellsOf, describeTree, loadTrees, parseTrees } from './trees.js';

// A small table laid out like the real one, but with fewer fields and with a
// gap, to show that offsets are read from the index and nothing is assumed.
const INDEX = {
  count: 2,
  record_bytes: 40,
  byte_order: 'little-endian',
  crs: 'EPSG:25832',
  origin: [716000, 6168000],
  fields: [
    { name: 'x', type: 'uint32', offset: 0, count: 1, scale: 0.01 },
    { name: 'y', type: 'uint32', offset: 4, count: 1, scale: 0.01 },
    { name: 'ground', type: 'int16', offset: 8, count: 1, scale: 0.01 },
    { name: 'h', type: 'uint16', offset: 10, count: 1, scale: 0.01 },
    { name: 'crown_r', type: 'uint16', offset: 12, count: 1, scale: 0.01 },
    { name: 'trunk_r', type: 'uint8', offset: 14, count: 1, scale: 0.01 },
    // An odd offset: the records are not aligned.
    { name: 'z', type: 'uint16', offset: 15, count: 3, scale: 0.01 },
    { name: 'lean', type: 'int8', offset: 21, count: 2, scale: 0.1 },
    { name: 'top_lean', type: 'int8', offset: 23, count: 2, scale: 0.1 },
    { name: 'flags', type: 'uint8', offset: 25, count: 1 },
    { name: 'leaf', type: 'uint8', offset: 26, count: 3 },
    { name: 'bark', type: 'uint8', offset: 29, count: 3 },
    // Byte 32 is not used.
    { name: 'place', type: 'uint16', offset: 33, count: 1 },
    { name: 'profile_base', type: 'uint16', offset: 35, count: 1, scale: 0.01 },
    { name: 'profile', type: 'uint8', offset: 37, count: 3, scale: 0.05 },
  ],
  flags: { lidar: 1, conifer: 2, profile: 4 },
  levels: { radii: [0.7, 1] },
  profile: { rings: 1, sectors: 3, scale: 0.05 },
  tables: { place: [null, 'Kongens Have'] },
};

const RECORDS = [
  { x: 908012, y: 834567, ground: -120, h: 1830, crown_r: 520, trunk_r: 49, z: [550, 800, 1830], lean: [3, -12], top_lean: [-128, 127], flags: 5, leaf: [58, 114, 47], bark: [107, 74, 50], place: 1, profile_base: 760, profile: [255, 0, 104] },
  { x: 4294967295, y: 0, ground: 32767, h: 65535, crown_r: 90, trunk_r: 21, z: [135, 230, 450], lean: [0, 0], top_lean: [0, 0], flags: 2, leaf: [1, 2, 3], bark: [4, 5, 6], place: 0, profile_base: 0, profile: [0, 0, 0] },
];

const WRITE = { uint8: 'setUint8', int8: 'setInt8', uint16: 'setUint16', int16: 'setInt16', uint32: 'setUint32' };
const BYTES = { uint8: 1, int8: 1, uint16: 2, int16: 2, uint32: 4 };

function pack(records, index = INDEX) {
  const view = new DataView(new ArrayBuffer(records.length * index.record_bytes));
  records.forEach((record, i) => {
    for (const field of index.fields) {
      [record[field.name]].flat().forEach((value, k) => {
        view[WRITE[field.type]](i * index.record_bytes + field.offset + k * BYTES[field.type], value, true);
      });
    }
  });
  return view.buffer;
}

describe('parseTrees', () => {
  test('takes unaligned little-endian records apart into one array per field', () => {
    const table = parseTrees(pack(RECORDS), INDEX);
    expect(table.count).toBe(2);
    expect(table.origin).toEqual([716000, 6168000]);
    for (const field of INDEX.fields) {
      const values = table.columns[field.name];
      expect([...values], field.name).toEqual(RECORDS.flatMap((record) => record[field.name]));
      expect(table.width[field.name]).toBe(field.count);
      expect(table.scale[field.name]).toBe(field.scale ?? 1);
    }
    expect(table.columns.x).toBeInstanceOf(Uint32Array);
    expect(table.columns.ground).toBeInstanceOf(Int16Array);
    expect(table.columns.lean).toBeInstanceOf(Int8Array);
    expect(table.columns.profile).toBeInstanceOf(Uint8Array);
    expect(table.profile).toEqual({ rings: 1, sectors: 3, scale: 0.05 });
    expect(table.levels).toEqual([0.7, 1]);
    expect(table.tables.place[table.columns.place[0]]).toBe('Kongens Have');
    // In metres: the stored value times the scale.
    expect(table.columns.x[0] * table.scale.x).toBeCloseTo(9080.12, 6);
    expect(table.columns.lean[1] * table.scale.lean).toBeCloseTo(-1.2, 6);
  });

  test('refuses a buffer that does not match the index', () => {
    expect(() => parseTrees(new ArrayBuffer(79), INDEX)).toThrow(/2 tree records of 40 bytes and got 79/);
    expect(() => parseTrees(pack(RECORDS), { ...INDEX, count: 3 })).toThrow(/3 tree records/);
  });

  test('refuses what it cannot read', () => {
    const buffer = pack(RECORDS);
    const withField = (name, change) => ({ ...INDEX, fields: INDEX.fields.map((field) => (field.name === name ? { ...field, ...change } : field)) });
    expect(() => parseTrees(buffer, { ...INDEX, crs: 'EPSG:3857' })).toThrow(/EPSG:3857/);
    expect(() => parseTrees(buffer, { ...INDEX, byte_order: 'big-endian' })).toThrow(/little-endian/);
    expect(() => parseTrees(buffer, withField('h', { type: 'float32' }))).toThrow(/h has the unknown type float32/);
    expect(() => parseTrees(buffer, withField('profile', { offset: 38 }))).toThrow(/profile does not fit/);
    expect(() => parseTrees(buffer, { ...INDEX, fields: INDEX.fields.filter((field) => field.name !== 'lean') })).toThrow(/lack lean/);
    expect(() => parseTrees(buffer, { ...INDEX, profile: { rings: 2, sectors: 3 } })).toThrow(/rings x sectors/);
    expect(() => parseTrees(buffer, { ...INDEX, levels: { radii: [1] } })).toThrow(/levels/);
  });
});

describe('cellsOf', () => {
  test('sorts the trees into square cells from the origin', () => {
    const at = (east, north) => ({ ...RECORDS[1], x: east * 100, y: north * 100 });
    const table = parseTrees(pack([at(10, 10), at(260, 10), at(249.99, 249.99), at(250, 250), at(13999, 14999)], { ...INDEX, count: 5 }), { ...INDEX, count: 5 });
    const cells = cellsOf(table, 250);
    expect(cells.map(({ cx, cy, trees }) => [cx, cy, [...trees]])).toEqual([
      [0, 0, [0, 2]],
      [1, 0, [1]],
      [1, 1, [3]],
      [55, 59, [4]],
    ]);
    expect(cells[0]).toMatchObject({ east: 716125, north: 6168125 });
    expect(cells[3]).toMatchObject({ east: 729875, north: 6182875 });
    expect(cells[0].trees).toBeInstanceOf(Uint32Array);
  });
});

describe('loadTrees', () => {
  const entry = { index: 'trees/index.json', file: 'trees/trees.bin', count: 2, record_bytes: 40 };
  const files = () => vi.fn(async (url, as) => (as === 'json' ? INDEX : pack(RECORDS)));

  test('fetches the index and the records from the data folder', async () => {
    const load = files();
    const table = await loadTrees({ trees: entry, base: 'data/', load });
    expect(table.count).toBe(2);
    expect(load.mock.calls).toEqual([
      ['data/trees/index.json', 'json'],
      ['data/trees/trees.bin', 'arrayBuffer'],
    ]);
  });

  test('refuses a table the manifest does not describe', async () => {
    await expect(loadTrees({ trees: { ...entry, count: 3 }, base: 'data/', load: files() })).rejects.toThrow(/manifest/);
  });
});

// The table in the repository, checked against values read from the same file
// with Python's struct module from the documented offsets ('<IIhHHB6H2b2bB3B3BBHHHHHBBH72B').
// A rebuild from a newer register changes them.
describe('the real table', () => {
  const folder = new URL('../../../public/data/', import.meta.url);
  const manifest = checkManifest(JSON.parse(readFileSync(new URL('manifest.json', folder), 'utf8')));
  const index = JSON.parse(readFileSync(new URL(manifest.trees.index, folder), 'utf8'));
  const file = readFileSync(new URL(manifest.trees.file, folder));
  const table = parseTrees(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), index);
  const { columns, width } = table;
  const record = (i, names) => Object.fromEntries(names.map((name) => {
    const values = [...columns[name].subarray(i * width[name], (i + 1) * width[name])];
    return [name, width[name] === 1 ? values[0] : values];
  }));

  test('is the one the manifest describes', () => {
    expect(table.count).toBe(manifest.trees.count);
    expect(index.record_bytes).toBe(manifest.trees.record_bytes);
    expect(table.count).toBe(74604);
    expect(table.profile).toEqual({ rings: 6, sectors: 12, scale: 0.05 });
    expect(table.levels).toEqual([0.65, 1, 0.85, 0.65, 0.4]);
  });

  test('a small measured street tree', () => {
    const names = ['x', 'y', 'ground', 'h', 'crown_r', 'trunk_r', 'z', 'lean', 'top_lean', 'flags', 'leaf', 'bark', 'kind', 'planted', 'name', 'species', 'genus', 'place', 'profile_base'];
    expect(record(31337, names)).toEqual({
      x: 819143, y: 1154425, ground: 1292, h: 230, crown_r: 100, trunk_r: 20, z: [70, 135, 145, 155, 190, 230],
      lean: [3, -2], top_lean: [1, -4], flags: 5, leaf: [58, 114, 47], bark: [107, 74, 50], kind: 3, planted: 2000,
      name: 213, species: 537, genus: 55, place: 254, profile_base: 143,
    });
    expect([...columns.profile.subarray(31337 * 72, 31337 * 72 + 12)]).toEqual([21, 25, 21, 4, 3, 9, 20, 20, 21, 20, 27, 25]);
    expect(columns.profile.subarray(31337 * 72, 31338 * 72).reduce((a, b) => a + b)).toBe(686);
    expect(table.tables.name[213]).toBe('Kejserlind');
    expect(table.tables.place[254]).toBe('Kvarteret ved Skt. Kjelds Plads');
  });

  test('a large measured park tree', () => {
    expect(record(50000, ['x', 'y', 'ground', 'h', 'crown_r', 'trunk_r', 'z', 'lean', 'top_lean', 'flags', 'profile_base'])).toEqual({
      x: 814221, y: 468416, ground: 426, h: 2190, crown_r: 870, trunk_r: 56, z: [655, 890, 1190, 1525, 1810, 2185],
      lean: [0, 9], top_lean: [3, -3], flags: 5, profile_base: 890,
    });
    expect([...columns.profile.subarray(50000 * 72, 50000 * 72 + 12)]).toEqual([163, 160, 204, 176, 158, 197, 204, 172, 105, 114, 173, 196]);
    expect(columns.profile.subarray(50000 * 72, 50001 * 72).reduce((a, b) => a + b)).toBe(8914);
    expect(table.tables.place[columns.place[50000]]).toBe('Nokken');
  });

  test('the last tree, which the lidar does not show', () => {
    expect(record(74603, ['x', 'y', 'ground', 'h', 'crown_r', 'trunk_r', 'z', 'flags', 'leaf', 'bark', 'kind', 'planted', 'name', 'place', 'profile_base'])).toEqual({
      x: 770570, y: 630886, ground: 270, h: 450, crown_r: 90, trunk_r: 21, z: [135, 230, 320, 375, 415, 450],
      flags: 0, leaf: [63, 109, 47], bark: [122, 90, 60], kind: 3, planted: 2026, name: 40, place: 69, profile_base: 0,
    });
    expect(columns.profile.subarray(74603 * 72).every((value) => value === 0)).toBe(true);
    expect(table.tables.name[40]).toBe('Alnus spaethii, ikke navngivet på dansk');
  });

  test('says in plain values what is known of a tree', () => {
    expect(describeTree(table, 31337)).toEqual({
      name: 'Kejserlind',
      species: table.tables.species[537],
      genus: table.tables.genus[55],
      kind: 'street',
      place: 'Kvarteret ved Skt. Kjelds Plads',
      planted: 2000,
      height: expect.closeTo(2.3, 6),
      crown: expect.closeTo(2, 6),
    });
    // The last tree is not in the lidar: its size is not a measurement.
    expect(describeTree(table, 74603)).toMatchObject({ name: 'Alnus spaethii, ikke navngivet på dansk', kind: 'street', planted: 2026, height: null, crown: null });
  });

  test('every tree with a profile is measured, and no other', () => {
    let profiles = 0;
    for (let i = 0; i < table.count; i++) {
      const has = (columns.flags[i] & table.flags.profile) !== 0;
      expect(has).toBe((columns.flags[i] & table.flags.lidar) !== 0);
      if (has) profiles++;
    }
    expect(profiles).toBe(index.profile.trees);
  });
});
