// The manifest written by the data scripts (build_heights.py the terrain,
// build_trees.py the trees): where the data is and how it is laid out.

const CRS = 'EPSG:25832';

/** Check that a manifest is one this viewer can read. Returns it, or throws. */
export function checkManifest(manifest) {
  if (manifest?.crs !== CRS) throw new Error(`The data is in ${manifest?.crs}, and the viewer needs ${CRS}`);
  const encoding = manifest.terrain?.encoding;
  if (encoding?.type !== 'int16' || encoding.endian !== 'little') {
    throw new Error('The terrain heights are not little-endian 16-bit integers');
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
