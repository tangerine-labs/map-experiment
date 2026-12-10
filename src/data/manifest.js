// The manifest written by the data scripts through scripts/manifest.py, one
// entry each: build_heights.py the terrain, build_ground.py the picture draped
// on it, build_building_tiles.py the buildings and build_trees.py the trees. It
// says where the data is and how it is laid out.

const CRS = 'EPSG:25832';

const isLevel = (level) => level?.size > 0 && typeof level.mesh === 'string' && typeof level.list === 'string' && Array.isArray(level.tiles);

/** Check that a manifest is one this viewer can read. Returns it, or throws. */
export function checkManifest(manifest) {
  if (manifest?.crs !== CRS) throw new Error(`The data is in ${manifest?.crs}, and the viewer needs ${CRS}`);
  const encoding = manifest.terrain?.encoding;
  if (encoding?.type !== 'int16' || encoding.endian !== 'little') {
    throw new Error('The terrain heights are not little-endian 16-bit integers');
  }
  const ground = manifest.ground;
  if (typeof ground?.overview?.file !== 'string' || ground.overview.bounds?.length !== 4 || typeof ground.tiles?.path !== 'string' || !(ground.tiles.size > 0) || !Array.isArray(ground.tiles.list)) {
    throw new Error('The manifest does not say where the ground image is');
  }
  const levels = manifest.buildings?.levels;
  if (!isLevel(levels?.coarse) || !isLevel(levels.detail)) {
    throw new Error('The manifest does not say where the buildings are');
  }
  const trees = manifest.trees;
  if (typeof trees?.index !== 'string' || typeof trees.file !== 'string' || !(trees.count > 0) || !(trees.record_bytes > 0)) {
    throw new Error('The manifest does not say where the trees are');
  }
  return manifest;
}

/** Fetch the manifest from the data folder at `base` (a URL ending in a slash). */
export async function loadManifest(base) {
  const response = await fetch(`${base}manifest.json`);
  if (!response.ok) throw new Error(`Could not load the manifest (${response.status})`);
  return checkManifest(await response.json());
}
