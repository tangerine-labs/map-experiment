import { describe, expect, test, vi } from 'vitest';
import { createBuildingTiling, loadBuildings, partOf, propertiesOf, visibleRuns } from './buildings.js';

// One coarse tile of 2 km with two of its sixteen detail tiles built on, and a
// coarse tile further east.
const ENTRY = {
  levels: {
    coarse: {
      size: 2000,
      mesh: 'buildings/coarse/{east}_{north}.glb',
      list: 'buildings/coarse/{east}_{north}.json',
      tiles: [[722000, 6174000], [726000, 6174000]],
    },
    detail: {
      size: 500,
      mesh: 'buildings/detail/{east}_{north}.glb',
      list: 'buildings/detail/{east}_{north}.json',
      tiles: [[722000, 6174000], [723500, 6174500]],
    },
  },
};

// Three buildings: 40 in part 0, and 41 and 42 in part 7 (the fourth tile of the second row).
const COARSE_LIST = {
  tile: [722000, 6174000],
  size: 2000,
  buildings: 3,
  vertexStart: [0, 8, 20, 28],
  indexStart: [0, 36, 90, 126],
  parts: [0, 1, 1, 1, 1, 1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3],
  id: [40, 41, 42],
  h: [12.5, 3, 20],
  year: [1900, null, 1975],
};

const DETAIL_LIST = {
  tile: [723500, 6174500],
  size: 500,
  buildings: 3,
  vertexStart: [0, 4, 8, 12],
  indexStart: [0, 6, 12, 18],
  id: [7, 41, 42],
  h: [2, 3, 20],
  name: [null, null, 'Tower'],
  osm: ['w7', 'w41', 'r42'],
};

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('createBuildingTiling', () => {
  const tiling = createBuildingTiling(ENTRY);

  test('names a tile by its south-west corner and finds its files', () => {
    expect(tiling.coarse.has('722000_6174000')).toBe(true);
    expect(tiling.coarse.has('724000_6174000')).toBe(false);
    expect(tiling.detail.corner('723500_6174500')).toEqual([723500, 6174500]);
    expect(tiling.detail.meshUrl('723500_6174500')).toBe('buildings/detail/723500_6174500.glb');
    expect(tiling.coarse.listUrl('722000_6174000')).toBe('buildings/coarse/722000_6174000.json');
  });

  test('lists the tiles there are near a point, nearest first', () => {
    expect(tiling.detail.near(723600, 6174600, 100)).toEqual(['723500_6174500']);
    expect(tiling.detail.near(723600, 6174600, 2000)).toEqual(['723500_6174500', '722000_6174000']);
    expect(tiling.coarse.near(725900, 6175000, 500)).toEqual(['726000_6174000']);
    expect(tiling.coarse.near(700000, 6100000, 500)).toEqual([]);
  });

  test('knows which part of a coarse tile a detail tile is', () => {
    expect(tiling.parts).toBe(16);
    expect(tiling.placeOf('722000_6174000')).toEqual({ coarse: '722000_6174000', part: 0 });
    expect(tiling.placeOf('723500_6174500')).toEqual({ coarse: '722000_6174000', part: 7 });
    expect(tiling.partKey('722000_6174000', 7)).toBe('723500_6174500');
    expect(tiling.partKey('722000_6174000', 15)).toBe('723500_6175500');
  });
});

describe('visibleRuns', () => {
  test('draws everything as one run while no detail tile has arrived', () => {
    expect(visibleRuns(COARSE_LIST, new Set())).toEqual([{ start: 0, count: 126 }]);
  });

  test('leaves out the parts that detail tiles draw', () => {
    expect(visibleRuns(COARSE_LIST, new Set([7]))).toEqual([{ start: 0, count: 36 }]);
    expect(visibleRuns(COARSE_LIST, new Set([0]))).toEqual([{ start: 36, count: 90 }]);
    expect(visibleRuns(COARSE_LIST, new Set([0, 7]))).toEqual([]);
    expect(visibleRuns(COARSE_LIST, new Set([3]))).toEqual([{ start: 0, count: 126 }]);
  });
});

describe('lists', () => {
  test('partOf finds the part a building is in', () => {
    expect([0, 1, 2].map((k) => partOf(COARSE_LIST, k))).toEqual([0, 7, 7]);
  });

  test('propertiesOf gives a building its row, without the tile\'s own entries', () => {
    expect(propertiesOf(COARSE_LIST, 1)).toEqual({ id: 41, h: 3, year: null });
  });
});

describe('loadBuildings', () => {
  const open = () => {
    const onLoad = vi.fn();
    const onDrop = vi.fn();
    const fetchJson = vi.fn(async (url) => (url.includes('/coarse/') ? COARSE_LIST : DETAIL_LIST));
    const fetchBuffer = vi.fn(async () => new ArrayBuffer(4));
    const buildings = loadBuildings({
      buildings: ENTRY,
      base: 'data/',
      limits: { coarse: 4, detail: 4 },
      concurrency: { coarse: 2, detail: 2 },
      onLoad,
      onDrop,
      fetchJson,
      fetchBuffer,
    });
    return { buildings, onLoad, fetchJson, fetchBuffer };
  };

  test('fetches the list and the mesh of the tiles around a point', async () => {
    const { buildings, onLoad, fetchJson, fetchBuffer } = open();
    buildings.want({ east: 723600, north: 6174600, coarseRadius: 1000, detailRadius: 200 });
    await settle();
    expect(fetchJson.mock.calls.map(([url]) => url)).toEqual(['data/buildings/coarse/722000_6174000.json', 'data/buildings/detail/723500_6174500.json']);
    expect(fetchBuffer.mock.calls.map(([url]) => url)).toEqual(['data/buildings/coarse/722000_6174000.glb', 'data/buildings/detail/723500_6174500.glb']);
    expect(onLoad.mock.calls.map(([level, key]) => [level, key])).toEqual([['coarse', '722000_6174000'], ['detail', '723500_6174500']]);
    expect(onLoad.mock.calls[0][2].list).toBe(COARSE_LIST);
    expect(buildings.count()).toEqual({ coarse: { loaded: 1, loading: 0 }, detail: { loaded: 1, loading: 0 } });
  });

  test('wants no detail from far away', async () => {
    const { buildings, onLoad } = open();
    buildings.want({ east: 723600, north: 6174600, coarseRadius: 9000, detailRadius: 0 });
    await settle();
    expect(onLoad.mock.calls.map(([level, key]) => [level, key])).toEqual([['coarse', '722000_6174000'], ['coarse', '726000_6174000']]);
  });

  test('describes a building of a detail tile from its list', async () => {
    const { buildings } = open();
    buildings.want({ east: 723600, north: 6174600, coarseRadius: 0, detailRadius: 200 });
    await settle();
    expect(await buildings.describe('detail', '723500_6174500', 2)).toEqual({ id: 42, h: 20, name: 'Tower', osm: 'r42' });
  });

  test('describes a building of a coarse tile from the detail list it is in, fetching it once', async () => {
    const { buildings, fetchJson } = open();
    buildings.want({ east: 723600, north: 6174600, coarseRadius: 1000, detailRadius: 0 });
    await settle();
    expect(await buildings.describe('coarse', '722000_6174000', 2)).toEqual({ id: 42, h: 20, name: 'Tower', osm: 'r42' });
    expect(await buildings.describe('coarse', '722000_6174000', 1)).toEqual({ id: 41, h: 3, name: null, osm: 'w41' });
    expect(fetchJson.mock.calls.map(([url]) => url)).toEqual(['data/buildings/coarse/722000_6174000.json', 'data/buildings/detail/723500_6174500.json']);
  });
});
