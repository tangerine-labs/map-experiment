import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { FAR_STEP, createImageTiling, createTiling, heightIn, imageUv, sampleStep } from './grid.js';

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

describe('sampleStep', () => {
  test('a tile near the eye is drawn from every sample, a far one from fewer', () => {
    expect(sampleStep(300)).toBe(1);
    expect(sampleStep(1199)).toBe(1);
    expect(sampleStep(1201)).toBe(FAR_STEP);
    expect(sampleStep(20000)).toBe(FAR_STEP);
  });

  test('between the two distances a tile stays as it is', () => {
    expect(sampleStep(1100, 1)).toBe(1);
    expect(sampleStep(1100, FAR_STEP)).toBe(FAR_STEP);
    expect(sampleStep(999, FAR_STEP)).toBe(1);
    expect(sampleStep(1201, 1)).toBe(FAR_STEP);
  });

  test('the step divides a real tile, whose 251 samples are 250 steps', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../public/data/manifest.json', import.meta.url)));
    expect((manifest.terrain.tiles.samples - 1) % FAR_STEP).toBe(0);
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

describe('the ground images', () => {
  const GROUND = {
    overview: { file: 'ground/overview.webp', bounds: [714000, 6166000, 717000, 6168000], pixel: 8 },
    tiles: { path: 'ground/tiles/{west}_{south}.webp', size: 1000, pixel: 1, pixels: 1000, list: [[714000, 6166000], [715000, 6167000]] },
  };
  const images = createImageTiling(GROUND);

  test('names an image by its south-west corner in metres', () => {
    expect(images.has(714000, 6166000)).toBe(true);
    expect(images.has(715000, 6166000)).toBe(false);
    expect(images.file(715000, 6167000)).toBe('ground/tiles/715000_6167000.webp');
    expect(images.bounds(715000, 6167000)).toEqual([715000, 6167000, 716000, 6168000]);
    expect(images.overview).toEqual({ file: 'ground/overview.webp', bounds: [714000, 6166000, 717000, 6168000] });
  });

  test('places a point from the western and southern edges, not mirrored', () => {
    const bounds = images.bounds(715000, 6167000);
    expect(imageUv(bounds, 715000, 6167000)).toEqual([0, 0]);
    expect(imageUv(bounds, 716000, 6168000)).toEqual([1, 1]);
    // A quarter of the way east and three quarters of the way north.
    expect(imageUv(bounds, 715250, 6167750)).toEqual([0.25, 0.75]);
    expect(imageUv(images.overview.bounds, 714750, 6167000)).toEqual([0.25, 0.5]);
  });

  test("a terrain tile's samples start 2 m into its image and end 2 m past it", () => {
    const tiling = createTiling(TERRAIN);
    const [west, south, east, north] = tiling.bounds(715, 6167);
    const bounds = images.bounds(715 * 1000, 6167 * 1000);
    expect(imageUv(bounds, west, south)).toEqual([0.002, 0.002]);
    const [u, v] = imageUv(bounds, east, north);
    expect(u).toBeCloseTo(1.002);
    expect(v).toBeCloseTo(1.002);
  });

  // The manifest in the repository: the images are on the terrain tiles' kilometre grid.
  test('the real images cover the squares of the real terrain', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../public/data/manifest.json', import.meta.url), 'utf8'));
    const real = createImageTiling(manifest.ground);
    const tiling = createTiling(manifest.terrain);
    expect(real.size).toBe(manifest.terrain.tiles.size);
    expect(manifest.ground.tiles.pixels * manifest.ground.tiles.pixel).toBe(real.size);
    // The terrain reaches 2 km further than the map area, and the images cover the area.
    const [west, south, east, north] = manifest.area;
    for (const [kx, ky] of manifest.terrain.tiles.list) {
      const inside = kx * real.size >= west && kx * real.size < east && ky * real.size >= south && ky * real.size < north;
      expect(real.has(kx * real.size, ky * real.size)).toBe(inside);
    }
    expect(real.overview.bounds).toEqual(manifest.area);
    // The point 500.5 m east and 0.5 m south of a square's north-west corner is the
    // middle of pixel 500 in the image's first row.
    const [kx, ky] = tiling.squareAt(723500.5, 6175999.5);
    const [u, v] = imageUv(real.bounds(kx * real.size, ky * real.size), 723500.5, 6175999.5);
    expect(Math.floor(u * manifest.ground.tiles.pixels)).toBe(500);
    expect(Math.floor((1 - v) * manifest.ground.tiles.pixels)).toBe(0);
  });
});
