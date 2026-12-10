// The street lamps of Københavns Kommune's lighting register, as the overlay of
// street lights has them (public/overlays/lights.geojson, written by
// scripts/build_overlays.py, read by data/overlays.js): a point per mast, with the mast's description and
// the date it was put up. The register says nothing of the lamp itself, neither
// its power nor its colour. What it does say, for three masts in four, is how
// tall the mast is: it is written into the description.

/** The mast height that stands in for the masts whose description gives none: the median of those that do. */
export const USUAL_MAST = 5;

const LOWEST_MAST = 2; // metres: below this the number is something else, such as a bollard light's
const HIGHEST_MAST = 25; // the tallest in the register are 24 m

// "Rørmast konisk 5,0m", "Parklygte, 3m", "Rørmast 8,5/1,0m" (mast and arm),
// "Ørestadsmast 7,5/2,4/0,8m", "Rørmast CYL 5.0m": the first number of a run of
// numbers that ends in "m" is the mast's height.
const HEIGHT = /(\d+(?:[.,]\d+)?)(?:\/(?:\dx)?\d+(?:[.,]\d+)?)*\s?m(?![a-zæøå])/i;

/**
 * The height in metres of a mast from its description in the register, or null
 * where the description has none.
 */
export function mastHeight(description) {
  const found = HEIGHT.exec(description ?? '');
  if (!found) return null;
  const height = Number(found[1].replace(',', '.'));
  return height >= LOWEST_MAST && height <= HIGHEST_MAST ? height : null;
}

/**
 * The lamps of the loaded overlay of street lights (data/overlays.js), as a
 * table. The overlay is the one reading of the file: the dots on the map and
 * the light at night are both made from it.
 *
 *   count     how many
 *   x, z      metres in the viewer's frame, one of each per lamp
 *   mast      metres, the mast's height: the register's where it gives one, else USUAL_MAST
 *   measured  how many of the heights are the register's
 */
export function lampsOf({ positions, properties }) {
  const count = properties.length;
  const x = new Float32Array(count);
  const z = new Float32Array(count);
  const mast = new Float32Array(count);
  let measured = 0;
  for (let i = 0; i < count; i++) {
    x[i] = positions[i * 3];
    z[i] = positions[i * 3 + 2];
    const height = mastHeight(properties[i]?.type);
    if (height !== null) measured++;
    mast[i] = height ?? USUAL_MAST;
  }
  return { count, x, z, mast, measured };
}
