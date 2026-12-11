// The buildings' tiles (scripts/build_building_tiles.py): which there are, which
// to fetch for a view, and what their lists say about a building. Two levels:
// "coarse" tiles of 2 km, where a building is a plain block, and "detail" tiles
// of 500 m with its real shape. A tile is named by its south-west corner in whole
// metres, "east_north", and is a mesh (binary glTF, handed on as bytes) and a
// list of its buildings in columns.
import { squaresNear } from '../geo/grid.js';
import { createTileStore } from './tiles.js';

// What a list says about the tile and where each building is in the mesh, not about a building.
const STRUCTURE = new Set(['tile', 'size', 'buildings', 'vertexStart', 'indexStart', 'parts']);

/** The tiling described by the manifest's `buildings` entry. */
export function createBuildingTiling(entry) {
  const level = ({ size, mesh, list, tiles }) => {
    const listed = new Set(tiles.map(([east, north]) => `${east}_${north}`));
    const url = (template, key) => template.replace('{east}_{north}', key);
    return {
      size,
      has: (key) => listed.has(key),
      /** South-west corner of a tile, [east, north] in metres. */
      corner: (key) => key.split('_').map(Number),
      /** The tiles there are within `radius` metres of a UTM point, nearest first. */
      near: (e, n, radius) => squaresNear(e, n, radius, size).map(([ix, iy]) => `${ix * size}_${iy * size}`).filter((key) => listed.has(key)),
      meshUrl: (key) => url(mesh, key),
      listUrl: (key) => url(list, key),
    };
  };
  const coarse = level(entry.levels.coarse);
  const detail = level(entry.levels.detail);
  const across = coarse.size / detail.size; // detail tiles along one side of a coarse one

  return {
    coarse,
    detail,
    /** How many detail tiles a coarse one is cut into. */
    parts: across * across,
    /** The detail tile that is part `k` of a coarse tile: counted eastwards, then northwards. */
    partKey(coarseKey, k) {
      const [east, north] = coarse.corner(coarseKey);
      return `${east + (k % across) * detail.size}_${north + Math.floor(k / across) * detail.size}`;
    },
    /** The coarse tile a detail tile lies in, and which part of it it is. */
    placeOf(detailKey) {
      const [east, north] = detail.corner(detailKey);
      const e = Math.floor(east / coarse.size) * coarse.size;
      const n = Math.floor(north / coarse.size) * coarse.size;
      return { coarse: `${e}_${n}`, part: (east - e) / detail.size + ((north - n) / detail.size) * across };
    },
  };
}

/**
 * The runs of a coarse tile's indices that are left to draw once the parts in
 * `hidden` (a set of part numbers) are drawn by their detail tiles: [{ start,
 * count }], with runs that touch joined into one.
 */
export function visibleRuns(list, hidden) {
  const runs = [];
  for (let k = 0; k + 1 < list.parts.length; k++) {
    const start = list.indexStart[list.parts[k]];
    const end = list.indexStart[list.parts[k + 1]];
    if (hidden.has(k) || end === start) continue;
    const last = runs.at(-1);
    if (last && last.start + last.count === start) last.count += end - start;
    else runs.push({ start, count: end - start });
  }
  return runs;
}

/** Which part of its coarse tile building `k` of the tile's list is in. */
export function partOf(list, k) {
  let part = 0;
  while (list.parts[part + 1] <= k) part++;
  return part;
}

/** Everything a list says about its building `k`, as { column: value }. */
export function propertiesOf(list, k) {
  const properties = {};
  for (const column in list) {
    if (!STRUCTURE.has(column)) properties[column] = list[column][k];
  }
  return properties;
}

async function fetchFrom(url, read) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  return read(response);
}

const KEPT_LISTS = 8; // lists fetched to describe a building whose detail tile is not loaded

/**
 * `buildings` is the manifest's entry and `base` the URL of the data folder.
 * `limits` is how many tiles of each level are kept, and `concurrency` how many
 * are fetched at a time. `onLoad(level, key, { list, mesh })` and `onDrop(level,
 * key)` tell the scene when a tile arrives and when it is let go; `mesh` is the
 * .glb file's bytes.
 */
export function loadBuildings({
  buildings,
  base,
  limits,
  concurrency,
  onLoad,
  onDrop,
  fetchJson = (url) => fetchFrom(url, (response) => response.json()),
  fetchBuffer = (url) => fetchFrom(url, (response) => response.arrayBuffer()),
}) {
  const tiling = createBuildingTiling(buildings);
  const store = (name) =>
    createTileStore({
      limit: limits[name],
      concurrency: concurrency[name],
      has: tiling[name].has,
      async load(key) {
        const [list, mesh] = await Promise.all([fetchJson(base + tiling[name].listUrl(key)), fetchBuffer(base + tiling[name].meshUrl(key))]);
        return { list, mesh };
      },
      onLoad: (key, tile) => onLoad(name, key, tile),
      onDrop: (key) => onDrop(name, key),
    });
  const stores = { coarse: store('coarse'), detail: store('detail') };
  const lists = new Map(); // detail key -> promise of its list, for describe()

  function detailList(key) {
    const loaded = stores.detail.get(key);
    if (loaded) return loaded.list;
    if (!lists.has(key)) {
      lists.set(key, fetchJson(base + tiling.detail.listUrl(key)));
      if (lists.size > KEPT_LISTS) lists.delete(lists.keys().next().value);
    }
    return lists.get(key);
  }

  return {
    tiling,

    /**
     * Ask for the tiles around a UTM point: coarse ones within `coarseRadius`
     * metres and detailed ones within `detailRadius`.
     */
    want({ east, north, coarseRadius, detailRadius }) {
      stores.coarse.want(coarseRadius ? tiling.coarse.near(east, north, coarseRadius) : []);
      stores.detail.want(detailRadius ? tiling.detail.near(east, north, detailRadius) : []);
    },

    /**
     * Everything known about building `k` of a loaded tile. A coarse tile knows
     * little, so the rest is read from the list of the detail tile the building
     * is in, fetched if need be.
     */
    async describe(level, key, k) {
      const { list } = stores[level].get(key);
      if (level === 'detail') return propertiesOf(list, k);
      const full = await detailList(tiling.partKey(key, partOf(list, k)));
      return propertiesOf(full, full.id.indexOf(list.id[k]));
    },

    /** Per level, how many tiles are loaded and how many are on their way. */
    count: () => ({ coarse: stores.coarse.count(), detail: stores.detail.count() }),
  };
}
