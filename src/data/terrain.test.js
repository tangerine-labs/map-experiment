import { describe, expect, test, vi } from 'vitest';
import { checkManifest } from './manifest.js';
import { loadTerrain, parseHeights } from './terrain.js';

// 2 x 2 km at 500 m: tiles of 3 x 3 samples, and a coarse grid at 1 km.
const TERRAIN = {
  extent: [714000, 6166000, 716000, 6168000],
  offset: 2,
  encoding: { type: 'int16', endian: 'little', unit: 0.1 },
  coarse: { file: 'terrain/coarse.bin', spacing: 1000, columns: 3, rows: 3 },
  tiles: {
    path: 'terrain/{east}_{north}.bin',
    size: 1000,
    spacing: 500,
    samples: 3,
    list: [[714, 6166], [715, 6166], [714, 6167], [715, 6167]],
  },
};

const GROUND = {
  overview: { file: 'ground/overview.webp', bounds: [714000, 6166000, 716000, 6168000], pixel: 8 },
  tiles: { path: 'ground/tiles/{west}_{south}.webp', size: 1000, pixel: 1, pixels: 1000, list: [[714000, 6166000], [715000, 6166000], [714000, 6167000]] },
};

const BUILDINGS = {
  levels: {
    coarse: { size: 2000, mesh: 'buildings/coarse/{east}_{north}.glb', list: 'buildings/coarse/{east}_{north}.json', tiles: [[714000, 6166000]] },
    detail: { size: 500, mesh: 'buildings/detail/{east}_{north}.glb', list: 'buildings/detail/{east}_{north}.json', tiles: [[714000, 6166000]] },
  },
};

const TREES = { index: 'trees/index.json', file: 'trees/trees.bin', count: 3, record_bytes: 125 };

const bytes = (values) => {
  const view = new DataView(new ArrayBuffer(values.length * 2));
  values.forEach((value, i) => view.setInt16(i * 2, value, true));
  return view.buffer;
};

// Coarse heights are 10 m everywhere; a tile's are 20 m, or what `tiles` says.
function files(tiles = {}) {
  return vi.fn(async (url) => {
    if (url === 'data/terrain/coarse.bin') return bytes(Array(9).fill(100));
    const name = url.match(/^data\/terrain\/(\d+_\d+)\.bin$/)?.[1];
    if (!name) throw new Error(`Unexpected ${url}`);
    return bytes(tiles[name] ?? Array(9).fill(200));
  });
}

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('parseHeights', () => {
  test('reads little-endian 16-bit integers, negative ones too', () => {
    const buffer = Uint8Array.of(0x0f, 0x02, 0xb0, 0xff, 0x00, 0x00, 0xff, 0x7f, 0x00, 0x80, 0x01, 0x00).buffer;
    expect([...parseHeights(buffer, 3, 2)]).toEqual([527, -80, 0, 32767, -32768, 1]);
  });

  test('refuses a file of the wrong size', () => {
    expect(() => parseHeights(new ArrayBuffer(10), 3, 2)).toThrow(/3 x 2/);
    expect(() => parseHeights(new ArrayBuffer(14), 3, 2)).toThrow(/14 bytes/);
  });
});

describe('checkManifest', () => {
  const whole = { crs: 'EPSG:25832', terrain: TERRAIN, ground: GROUND, buildings: BUILDINGS, trees: TREES };

  test('accepts the layout the viewer reads', () => {
    expect(checkManifest(whole)).toBe(whole);
  });

  test('refuses another projection or encoding', () => {
    expect(() => checkManifest({ ...whole, crs: 'EPSG:3857' })).toThrow(/EPSG:3857/);
    expect(() => checkManifest({ ...whole, terrain: { encoding: { type: 'float32', endian: 'little' } } })).toThrow(/terrain/);
    expect(() => checkManifest(undefined)).toThrow();
  });

  test('refuses a manifest without the ground image, the buildings or the trees', () => {
    expect(() => checkManifest({ ...whole, ground: undefined })).toThrow(/ground/);
    expect(() => checkManifest({ ...whole, ground: { ...GROUND, overview: { file: 'ground/overview.webp' } } })).toThrow(/ground/);
    expect(() => checkManifest({ ...whole, buildings: undefined })).toThrow(/buildings/);
    expect(() => checkManifest({ ...whole, buildings: { levels: { coarse: BUILDINGS.levels.coarse } } })).toThrow(/buildings/);
    expect(() => checkManifest({ ...whole, trees: undefined })).toThrow(/trees/);
    expect(() => checkManifest({ ...whole, trees: { ...TREES, count: 0 } })).toThrow(/trees/);
  });
});

describe('loadTerrain', () => {
  const open = (options = {}) => {
    const onLoad = vi.fn();
    const onDrop = vi.fn();
    const load = options.load ?? files(options.tiles);
    // A picture is stood in for by its address.
    const loadImage = options.loadImage ?? vi.fn(async (url, shrink) => (shrink ? { image: url, small: `${url} / ${shrink}` } : url));
    return loadTerrain({ terrain: TERRAIN, ground: options.ground ?? GROUND, base: 'data/', limit: options.limit ?? 4, onLoad, onDrop, load, loadImage }).then((terrain) => ({ terrain, onLoad, onDrop, load, loadImage }));
  };

  test('starts with the coarse grid alone', async () => {
    const { terrain, load } = await open();
    expect(load).toHaveBeenCalledTimes(1);
    expect(terrain.heightAt(714900, 6166900)).toBeCloseTo(10);
    expect(terrain.count()).toEqual({ loaded: 0, loading: 0 });
  });

  test('fetches the picture of the whole area, and a copy with a pixel per tile', async () => {
    const { terrain, loadImage } = await open();
    expect(loadImage.mock.calls).toEqual([['data/ground/overview.webp', 125]]);
    expect(await terrain.overview).toEqual({ image: 'data/ground/overview.webp', small: 'data/ground/overview.webp / 125' });
  });

  test('gives a tile the picture of its square, named by its corner in metres', async () => {
    const { terrain, onLoad, loadImage } = await open();
    terrain.want([[715, 6166]]);
    await settle();
    expect(loadImage.mock.calls[1]).toEqual(['data/ground/tiles/715000_6166000.webp']);
    expect(onLoad.mock.calls[0][3]).toBe('data/ground/tiles/715000_6166000.webp');
  });

  test('shows a tile without its picture when there is none or it fails', async () => {
    const loadImage = vi.fn(async (url, shrink) => {
      if (!shrink) throw new Error('gone');
      return { image: url, small: url };
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { terrain, onLoad } = await open({ loadImage });
    terrain.want([[714, 6166], [715, 6167]]); // the second has no picture in the list
    await settle();
    expect(onLoad.mock.calls.map((call) => call[3])).toEqual([null, null]);
    expect(loadImage).toHaveBeenCalledTimes(2);
    expect(terrain.count()).toEqual({ loaded: 2, loading: 0 });
    error.mockRestore();
  });

  test('refuses pictures that are not on the grid of the tiles', async () => {
    await expect(open({ ground: { ...GROUND, tiles: { ...GROUND.tiles, size: 500 } } })).rejects.toThrow(/grid/);
  });

  test('gives sea level outside the terrain', async () => {
    const { terrain } = await open();
    expect(terrain.heightAt(700000, 6166900)).toBe(0);
  });

  test('loads the tiles asked for, once, and tells the scene', async () => {
    const { terrain, load, onLoad } = await open();
    terrain.want([[714, 6166], [715, 6166]]);
    terrain.want([[714, 6166]]);
    expect(terrain.count()).toEqual({ loaded: 0, loading: 2 });
    await settle();
    expect(load.mock.calls.map(([url]) => url)).toEqual(['data/terrain/coarse.bin', 'data/terrain/714_6166.bin', 'data/terrain/715_6166.bin']);
    expect(onLoad).toHaveBeenCalledTimes(2);
    expect(onLoad.mock.calls[0].slice(0, 2)).toEqual([714, 6166]);
    expect(onLoad.mock.calls[0][2]).toMatchObject({ west: 714002, north: 6167002, spacing: 500, columns: 3 });
    expect(terrain.count()).toEqual({ loaded: 2, loading: 0 });
  });

  test('looks heights up in a loaded tile, and in the coarse grid elsewhere', async () => {
    // Rows from north to south: the tile is flat but for 52.7 m in its middle.
    const { terrain } = await open({ tiles: { '714_6166': [0, 0, 0, 0, 527, 0, 0, 0, 0] } });
    terrain.want([[714, 6166]]);
    await settle();
    expect(terrain.heightAt(714502, 6166502)).toBeCloseTo(52.7);
    expect(terrain.heightAt(714752, 6166502)).toBeCloseTo(26.35);
    expect(terrain.heightAt(714502, 6166752)).toBeCloseTo(26.35);
    expect(terrain.heightAt(714002, 6166002)).toBe(0);
    expect(terrain.heightAt(715900, 6166900)).toBeCloseTo(10);
  });

  test('does not ask for a square that has no tile', async () => {
    const { terrain, load } = await open();
    terrain.want([[720, 6170]]);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
  });

  test('drops the tiles wanted longest ago when there are too many', async () => {
    const { terrain, onDrop } = await open({ limit: 2 });
    terrain.want([[714, 6166]]);
    await settle();
    terrain.want([[715, 6166]]);
    await settle();
    expect(onDrop).not.toHaveBeenCalled();
    terrain.want([[714, 6166]]); // used again, so now the newer of the two
    terrain.want([[714, 6167]]);
    await settle();
    expect(onDrop.mock.calls).toEqual([[715, 6166]]);
    expect(terrain.count().loaded).toBe(2);
    expect(terrain.heightAt(714500, 6166500)).toBeCloseTo(20);
    expect(terrain.heightAt(715500, 6166500)).toBeCloseTo(10);
  });

  test('keeps every tile that is wanted now, even over the limit', async () => {
    const { terrain, onDrop } = await open({ limit: 1 });
    terrain.want([[714, 6166], [715, 6166], [714, 6167]]);
    await settle();
    expect(onDrop).not.toHaveBeenCalled();
    expect(terrain.count().loaded).toBe(3);
    terrain.want([[714, 6167]]);
    expect(onDrop).toHaveBeenCalledTimes(2);
  });

  test('carries on with the coarse grid when a tile fails to load', async () => {
    const good = files();
    const load = vi.fn((url) => (url.includes('714_6166') ? Promise.reject(new Error('gone')) : good(url)));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { terrain, onLoad } = await open({ load });
    terrain.want([[714, 6166]]);
    await settle();
    expect(onLoad).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    expect(terrain.heightAt(714500, 6166500)).toBeCloseTo(10);
    expect(terrain.count()).toEqual({ loaded: 0, loading: 0 });
    error.mockRestore();
  });
});
