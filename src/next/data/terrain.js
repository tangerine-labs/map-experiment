// The ground's heights: a coarse grid of the whole area, and kilometre tiles at
// full detail that are fetched as they are asked for and dropped when there are
// too many (see tiles.js). Heights are looked up here, from the same numbers the
// scene draws.
import { createTiling, heightIn } from '../geo/grid.js';
import { createTileStore } from './tiles.js';

/** The heights in a file: `columns` x `rows` little-endian 16-bit integers. */
export function parseHeights(buffer, columns, rows) {
  if (buffer.byteLength !== columns * rows * 2) {
    throw new Error(`Expected ${columns} x ${rows} heights (${columns * rows * 2} bytes) and got ${buffer.byteLength} bytes`);
  }
  const view = new DataView(buffer);
  const heights = new Int16Array(columns * rows);
  for (let i = 0; i < heights.length; i++) heights[i] = view.getInt16(i * 2, true);
  return heights;
}

async function fetchBuffer(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  return response.arrayBuffer();
}

/**
 * `terrain` is the manifest's entry and `base` the URL of the data folder.
 * `limit` is how many tiles are kept. `onLoad(kx, ky, grid)` and `onDrop(kx, ky)`
 * tell the scene when a tile arrives and when it is let go. `load` fetches a
 * URL's bytes.
 */
export async function loadTerrain({ terrain, base, limit, onLoad, onDrop, load = fetchBuffer }) {
  const tiling = createTiling(terrain);
  const { samples, path } = terrain.tiles;
  const { columns, rows, file } = terrain.coarse;
  const coarse = tiling.coarseGrid(parseHeights(await load(base + file), columns, rows));

  const squares = new Map(); // key -> [kx, ky], of the squares asked for
  const tiles = createTileStore({
    limit,
    has: (key) => tiling.has(...squares.get(key)),
    async load(key) {
      const [kx, ky] = squares.get(key);
      const url = base + path.replace('{east}', kx).replace('{north}', ky);
      return { kx, ky, grid: tiling.tileGrid(kx, ky, parseHeights(await load(url), samples, samples)) };
    },
    onLoad: (key, { kx, ky, grid }) => onLoad(kx, ky, grid),
    onDrop: (key, { kx, ky }) => onDrop(kx, ky),
  });

  return {
    tiling,
    coarse,

    /**
     * Ask for these squares ([kx, ky] pairs, most wanted first). Tiles asked for
     * before stay while there is room.
     */
    want(list) {
      for (const [kx, ky] of list) squares.set(tiling.key(kx, ky), [kx, ky]);
      tiles.want(list.map(([kx, ky]) => tiling.key(kx, ky)));
    },

    /** Metres above sea level at a UTM point: from its tile if loaded, else the coarse grid; 0 outside both. */
    heightAt(east, north) {
      const tile = tiles.get(tiling.key(...tiling.squareAt(east, north)));
      return (tile && heightIn(tile.grid, east, north)) ?? heightIn(coarse, east, north) ?? 0;
    },

    /** How many tiles are loaded and how many are on their way. */
    count: tiles.count,
  };
}
