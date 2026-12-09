import { describe, expect, test } from 'vitest';
import { createTiling, heightIn } from './grid.js';

// A small version of the real layout: 3 x 2 km, tiles of 5 x 5 samples at 250 m,
// samples half a pixel in from the kilometre lines.
const TERRAIN = {
  extent: [714000, 6166000, 717000, 6168000],
  offset: 2,
  encoding: { type: 'int16', endian: 'little', unit: 0.1 },
  coarse: { file: 'coarse.bin', spacing: 500, columns: 7, rows: 5 },
  tiles: {
    path: '{east}_{north}.bin',
    size: 1000,
    spacing: 250,
    samples: 5,
    list: [[714, 6166], [715, 6166], [715, 6167], [716, 6167]],
  },
};

describe('heightIn', () => {
  // Heights in decimetres: 0 10 / 20 30, on a 4 m grid with its first sample at 100, 200.
  const grid = { west: 100, north: 200, spacing: 4, columns: 2, rows: 2, heights: Int16Array.of(0, 10, 20, 30), unit: 0.1 };

  test('gives the samples at their own places', () => {
    expect(heightIn(grid, 100, 200)).toBe(0);
    expect(heightIn(grid, 104, 200)).toBe(1);
    expect(heightIn(grid, 100, 196)).toBe(2);
    expect(heightIn(grid, 104, 196)).toBe(3);
  });

  test('interpolates between them', () => {
    expect(heightIn(grid, 102, 200)).toBeCloseTo(0.5);
    expect(heightIn(grid, 102, 198)).toBeCloseTo(1.5);
    expect(heightIn(grid, 101, 197)).toBeCloseTo(0.25 + 1.5);
  });

  test('is null outside the grid', () => {
    expect(heightIn(grid, 99.9, 200)).toBeNull();
    expect(heightIn(grid, 104.1, 198)).toBeNull();
    expect(heightIn(grid, 102, 200.1)).toBeNull();
    expect(heightIn(grid, 102, 195.9)).toBeNull();
    expect(heightIn(grid, NaN, 198)).toBeNull();
  });
});

describe('the tiling', () => {
  const tiling = createTiling(TERRAIN);

  test('covers every square of the extent', () => {
    expect(tiling.squares).toHaveLength(6);
    expect(tiling.squares).toContainEqual([714, 6166]);
    expect(tiling.squares).toContainEqual([716, 6167]);
  });

  test('knows which squares have a tile', () => {
    expect(tiling.has(715, 6167)).toBe(true);
    expect(tiling.has(714, 6167)).toBe(false);
    expect(tiling.has(720, 6170)).toBe(false);
  });

  test('finds the square of a point, half a pixel off the kilometre lines', () => {
    expect(tiling.squareAt(715500, 6166500)).toEqual([715, 6166]);
    expect(tiling.squareAt(715001, 6167001)).toEqual([714, 6166]);
    expect(tiling.squareAt(715002, 6167002)).toEqual([715, 6167]);
  });

  test('places a tile so that it shares its rim with its neighbours', () => {
    const tile = tiling.tileGrid(715, 6166, new Int16Array(25));
    expect(tile).toMatchObject({ west: 715002, north: 6167002, spacing: 250, columns: 5, rows: 5, unit: 0.1 });
    const east = tiling.tileGrid(716, 6166, new Int16Array(25));
    const north = tiling.tileGrid(715, 6167, new Int16Array(25));
    expect(tile.west + (tile.columns - 1) * tile.spacing).toBe(east.west);
    expect(north.north - (north.rows - 1) * north.spacing).toBe(tile.north);
    expect(tiling.bounds(715, 6166)).toEqual([715002, 6166002, 716002, 6167002]);
  });

  test('places the coarse grid over the same ground as the tiles', () => {
    const coarse = tiling.coarseGrid(new Int16Array(35));
    expect(coarse).toMatchObject({ west: 714002, north: 6168002, spacing: 500, columns: 7, rows: 5 });
    expect(coarse.west + (coarse.columns - 1) * coarse.spacing).toBe(tiling.bounds(716, 6167)[2]);
    expect(coarse.north - (coarse.rows - 1) * coarse.spacing).toBe(tiling.bounds(714, 6166)[1]);
  });

  test('lists the tiles near a point, nearest first, without the squares that have none', () => {
    expect(tiling.near(715500, 6166500, 100)).toEqual([[715, 6166]]);
    expect(tiling.near(715900, 6166900, 300)).toEqual([[715, 6166], [715, 6167], [716, 6167]]);
    expect(tiling.near(714500, 6167500, 100)).toEqual([]);
    expect(tiling.near(715500, 6167000, 5000)).toHaveLength(4);
    expect(tiling.near(700000, 6100000, 3000)).toEqual([]);
  });
});
