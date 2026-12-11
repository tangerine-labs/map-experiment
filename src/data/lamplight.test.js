import { describe, expect, it } from 'vitest';
import { lampBox, lampGrid, packRings, parseLampLight } from './lamplight.js';

// A file as scripts/build_lamp_light.py writes it.
function file(places, rings, angles, reach = 48) {
  const count = places.length;
  const buffer = new ArrayBuffer(12 + count * 12 + count * angles);
  const view = new DataView(buffer);
  view.setUint32(0, count, true);
  view.setUint32(4, angles, true);
  view.setFloat32(8, reach, true);
  places.flat().forEach((value, k) => view.setFloat32(12 + k * 4, value, true));
  new Uint8Array(buffer, 12 + count * 12).set(rings.flat());
  return buffer;
}

describe('the table of street lamps', () => {
  it('is read as places and rings', () => {
    const table = parseLampLight(file([[10, -20, 5], [30, 40, 8.5]], [[1, 2, 3, 4], [5, 6, 7, 8]], 4));
    expect(table.count).toBe(2);
    expect(table.angles).toBe(4);
    expect(table.ringReach).toBe(48);
    expect([...table.places]).toEqual([10, -20, 5, 30, 40, 8.5]);
    expect([...table.rings]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('is refused when it is cut short', () => {
    expect(() => parseLampLight(file([[0, 0, 5]], [[1, 2, 3, 4]], 4).slice(0, 26))).toThrow();
  });
});

describe('rings packed for a texture', () => {
  it('stand side by side, each closed with a copy of its other end', () => {
    const rings = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const packed = packRings(rings, 3, 4, 13); // room for two rings of 4 + 2 in a row
    expect(packed).toMatchObject({ width: 12, height: 2, across: 2, stride: 6 });
    expect([...packed.data]).toEqual([4, 1, 2, 3, 4, 1, 8, 5, 6, 7, 8, 5, 12, 9, 10, 11, 12, 9, 255, 255, 255, 255, 255, 255]);
  });

  it('are one open ring when there are no lamps', () => {
    const packed = packRings(new Uint8Array(0), 0, 128);
    expect(packed.height).toBe(1);
    expect(packed.data.every((value) => value === 255)).toBe(true);
  });
});

describe('the grid of lamps', () => {
  const box = { x: 0, z: 0, width: 100, depth: 50 };

  it('lists a lamp in every cell its light reaches, and in no other', () => {
    const grid = lampGrid({ x: [5], z: [5], count: 1, box, cell: 10, slots: 4, reach: 12 });
    expect(grid).toMatchObject({ columns: 10, rows: 5, fullest: 1, dropped: 0 });
    const listed = (ix, iz) => grid.lists[(iz * grid.columns + ix) * 4];
    expect(listed(0, 0)).toBe(0);
    expect(listed(1, 0)).toBe(0); // 5 m off
    expect(listed(1, 1)).toBe(0); // its corner is 7 m off
    expect(listed(2, 0)).toBe(-1); // 15 m off
    expect(listed(2, 2)).toBe(-1);
  });

  it('lists the nearest first and drops what does not fit', () => {
    const grid = lampGrid({ x: [1, 5, 9, 4], z: [5, 5, 5, 5], count: 4, box, cell: 10, slots: 2, reach: 3 });
    expect([...grid.lists.subarray(0, 2)]).toEqual([1, 3]);
    expect(grid.fullest).toBe(4);
    expect(grid.dropped).toBeGreaterThanOrEqual(2);
  });

  it('ends every list with -1', () => {
    const grid = lampGrid({ x: [5], z: [5], count: 1, box, cell: 10, slots: 4, reach: 1 });
    expect([...grid.lists.subarray(0, 4)]).toEqual([0, -1, -1, -1]);
  });
});

describe('the box of the lamps', () => {
  it('holds all that their light reaches', () => {
    expect(lampBox([10, 30], [-5, 20], 2, 45)).toEqual({ x: -35, z: -50, width: 110, depth: 115 });
  });

  it('is something where there are no lamps', () => {
    expect(lampBox([], [], 0, 45).width).toBeGreaterThan(0);
  });
});
