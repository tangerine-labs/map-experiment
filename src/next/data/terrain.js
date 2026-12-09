// The ground's heights: a coarse grid of the whole area, and kilometre tiles at
// full detail that are fetched as they are asked for and dropped when there are
// too many. Heights are looked up here, from the same numbers the scene draws.
import { createTiling, heightIn } from '../geo/grid.js';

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

  const tiles = new Map(); // loaded tiles by key, least recently wanted first
  const loading = new Set();
  let wanted = new Set();

  function drop() {
    for (const [key, tile] of tiles) {
      if (tiles.size <= limit) break;
      if (wanted.has(key)) continue;
      tiles.delete(key);
      onDrop(tile.kx, tile.ky);
    }
  }

  async function fetchTile(kx, ky) {
    const key = tiling.key(kx, ky);
    loading.add(key);
    try {
      const url = base + path.replace('{east}', kx).replace('{north}', ky);
      const grid = tiling.tileGrid(kx, ky, parseHeights(await load(url), samples, samples));
      tiles.set(key, { kx, ky, grid });
      onLoad(kx, ky, grid);
      drop();
    } catch (error) {
      // The coarse grid goes on standing in for the tile.
      console.error(error);
    } finally {
      loading.delete(key);
    }
  }

  return {
    tiling,
    coarse,

    /**
     * Ask for these squares ([kx, ky] pairs, most wanted first). Tiles asked for
     * before stay while there is room.
     */
    want(list) {
      wanted = new Set(list.map(([kx, ky]) => tiling.key(kx, ky)));
      for (const [kx, ky] of [...list].reverse()) {
        const key = tiling.key(kx, ky);
        const tile = tiles.get(key);
        if (tile) {
          tiles.delete(key);
          tiles.set(key, tile);
        }
      }
      for (const [kx, ky] of list) {
        const key = tiling.key(kx, ky);
        if (!tiles.has(key) && !loading.has(key) && tiling.has(kx, ky)) fetchTile(kx, ky);
      }
      drop();
    },

    /** Metres above sea level at a UTM point: from its tile if loaded, else the coarse grid; 0 outside both. */
    heightAt(east, north) {
      const tile = tiles.get(tiling.key(...tiling.squareAt(east, north)));
      return (tile && heightIn(tile.grid, east, north)) ?? heightIn(coarse, east, north) ?? 0;
    },

    /** How many tiles are loaded and how many are on their way. */
    count: () => ({ loaded: tiles.size, loading: loading.size }),
  };
}
