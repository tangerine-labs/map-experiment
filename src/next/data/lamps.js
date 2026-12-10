// The street lamps of Københavns Kommune's lighting register, as the overlay
// file has them (public/overlays/lights.geojson, written by
// scripts/build_overlays.py): a point per mast, with the mast's description and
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
 * The lamps of a GeoJSON collection of points, as a table:
 *
 *   count     how many
 *   lon, lat  degrees, one of each per lamp
 *   mast      metres, the mast's height: the register's where it gives one, else USUAL_MAST
 *   measured  how many of the heights are the register's
 */
export function parseLamps(collection) {
  const points = collection.features.filter((feature) => feature.geometry?.type === 'Point');
  const lon = new Float64Array(points.length);
  const lat = new Float64Array(points.length);
  const mast = new Float32Array(points.length);
  let measured = 0;
  points.forEach((feature, i) => {
    [lon[i], lat[i]] = feature.geometry.coordinates;
    const height = mastHeight(feature.properties?.type);
    if (height !== null) measured++;
    mast[i] = height ?? USUAL_MAST;
  });
  return { count: points.length, lon, lat, mast, measured };
}

/** Fetch and read the lamps at `url`. */
export async function loadLamps(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load the street lamps (${response.status})`);
  return parseLamps(await response.json());
}
