// Tiles that are fetched as they are asked for and let go when there are too
// many: the part that the ground's tiles and the buildings' share. It knows
// nothing of what a tile is; a tile has a key and a value that `load` fetches.

/**
 * `limit` is how many tiles are kept. `load(key)` returns a promise of a tile's
 * value, and at most `concurrency` of them run at a time, those wanted most
 * first. `has(key)` says whether there is a tile to fetch at all.
 * `onLoad(key, value)` and `onDrop(key, value)` tell when a tile arrives and when
 * it is let go.
 */
export function createTileStore({ limit, concurrency = Infinity, has = () => true, load, onLoad, onDrop = () => {} }) {
  const tiles = new Map(); // loaded tiles by key, least recently wanted first
  const loading = new Set();
  const failed = new Set(); // not asked for again
  let wanted = new Set();
  let queue = []; // wanted and not yet asked for, most wanted first

  function drop() {
    for (const [key, value] of tiles) {
      if (tiles.size <= limit) break;
      if (wanted.has(key)) continue;
      tiles.delete(key);
      onDrop(key, value);
    }
  }

  async function fetchTile(key) {
    loading.add(key);
    try {
      const value = await load(key);
      tiles.set(key, value);
      onLoad(key, value);
      drop();
    } catch (error) {
      // Whatever stands in for the tile goes on doing so.
      console.error(error);
      failed.add(key);
    } finally {
      loading.delete(key);
      pump();
    }
  }

  function pump() {
    while (queue.length && loading.size < concurrency) fetchTile(queue.shift());
  }

  return {
    /**
     * Ask for these tiles, most wanted first. Tiles asked for before stay while
     * there is room; those not yet fetched and no longer wanted are forgotten.
     */
    want(keys) {
      wanted = new Set(keys);
      for (const key of [...keys].reverse()) {
        const value = tiles.get(key);
        if (value !== undefined) {
          tiles.delete(key);
          tiles.set(key, value);
        }
      }
      queue = [...wanted].filter((key) => !tiles.has(key) && !loading.has(key) && !failed.has(key) && has(key));
      pump();
      drop();
    },

    /** A loaded tile's value, or undefined. */
    get: (key) => tiles.get(key),

    /** How many tiles are loaded and how many are being fetched or waiting to be. */
    count: () => ({ loaded: tiles.size, loading: loading.size + queue.length }),
  };
}
