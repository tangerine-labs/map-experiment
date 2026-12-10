// The ground: its heights and the image draped on them. A coarse grid of the
// whole area with one image of it, and kilometre tiles at full detail, each
// with its own image, that are fetched as they are asked for and dropped when
// there are too many (see tiles.js). Heights are looked up here, from the same
// numbers the scene draws.
import { createImageTiling, createTiling, heightIn } from '../geo/grid.js';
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

// An image decoded off the main thread, with its southern edge as its first
// row, which is how the graphics card counts. With `shrink`, also the same
// image `shrink` times smaller, each of its pixels the average of what it covers.
async function fetchImage(url, shrink) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  const blob = await response.blob();
  const options = { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
  const image = await createImageBitmap(blob, options);
  if (!shrink) return image;
  const small = await createImageBitmap(blob, {
    ...options,
    resizeWidth: Math.max(1, Math.round(image.width / shrink)),
    resizeHeight: Math.max(1, Math.round(image.height / shrink)),
    resizeQuality: 'high',
  });
  return { image, small };
}

/**
 * `terrain` and `ground` are the manifest's entries and `base` the URL of the
 * data folder. `limit` is how many tiles are kept. `onLoad(kx, ky, grid, image)`
 * and `onDrop(kx, ky)` tell the scene when a tile arrives and when it is let go;
 * `image` is the picture of the tile's square, or null if it could not be had.
 * `load` fetches a URL's bytes and `loadImage(url, shrink)` a picture.
 */
export async function loadTerrain({ terrain, ground, base, limit, onLoad, onDrop, load = fetchBuffer, loadImage = fetchImage }) {
  const tiling = createTiling(terrain);
  const images = createImageTiling(ground);
  if (images.size !== terrain.tiles.size) throw new Error('The ground images are not on the grid of the terrain tiles');
  const { samples, path, size } = terrain.tiles;
  const { columns, rows, file } = terrain.coarse;
  // The picture of the whole area is not waited for: the ground is drawn plain until it is here.
  const overview = loadImage(base + images.overview.file, size / ground.overview.pixel);
  overview.catch(() => {});
  const coarse = tiling.coarseGrid(parseHeights(await load(base + file), columns, rows));

  // A tile without its picture is still a tile: the overview goes on showing there.
  const imageOf = (kx, ky) => {
    if (!images.has(kx * size, ky * size)) return null;
    return loadImage(base + images.file(kx * size, ky * size)).catch((error) => {
      console.error(error);
      return null;
    });
  };

  const squares = new Map(); // key -> [kx, ky], of the squares asked for
  const tiles = createTileStore({
    limit,
    has: (key) => tiling.has(...squares.get(key)),
    async load(key) {
      const [kx, ky] = squares.get(key);
      const url = base + path.replace('{east}', kx).replace('{north}', ky);
      const [heights, image] = await Promise.all([load(url), imageOf(kx, ky)]);
      return { kx, ky, grid: tiling.tileGrid(kx, ky, parseHeights(heights, samples, samples)), image };
    },
    onLoad: (key, { kx, ky, grid, image }) => onLoad(kx, ky, grid, image),
    onDrop: (key, { kx, ky }) => onDrop(kx, ky),
  });

  return {
    tiling,
    images,
    coarse,
    /** A promise of the picture of the whole area, { image, small }: `small` has a pixel per tile. */
    overview,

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
