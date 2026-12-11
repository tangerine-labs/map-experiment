// Longitude and latitude <-> ETRS89 / UTM zone 32N (EPSG:25832) <-> the viewer's
// local frame. Pure maths, no dependencies.
//
// The transverse Mercator formulas are the Krüger series, good to a tenth of a
// millimetre inside the zone. WGS84 and ETRS89 longitude and latitude are taken
// as the same thing, as the data scripts do; they differ by about 0.7 m, growing
// 2.5 cm a year.

const A = 6378137; // GRS80 semi-major axis, metres
const F = 1 / 298.257222101; // GRS80 flattening
const K0 = 0.9996;
const LON0 = 9; // central meridian of zone 32, degrees
const FALSE_EASTING = 500000;

const N = F / (2 - F);
const RADIUS = (A / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64) * K0;
const ALPHA = [N / 2 - (2 * N ** 2) / 3 + (5 * N ** 3) / 16, (13 * N ** 2) / 48 - (3 * N ** 3) / 5, (61 * N ** 3) / 240];
const BETA = [N / 2 - (2 * N ** 2) / 3 + (37 * N ** 3) / 96, N ** 2 / 48 + N ** 3 / 15, (17 * N ** 3) / 480];
const DELTA = [
  2 * N - (2 * N ** 2) / 3 - 2 * N ** 3 + (116 * N ** 4) / 45,
  (7 * N ** 2) / 3 - (8 * N ** 3) / 5 - (227 * N ** 4) / 45,
  (56 * N ** 3) / 15 - (136 * N ** 4) / 35,
  (4279 * N ** 4) / 630,
];
const E = (2 * Math.sqrt(N)) / (1 + N);

const RAD = Math.PI / 180;

/** [east, north] in metres from degrees. */
export function lonLatToUtm(lon, lat) {
  const sin = Math.sin(lat * RAD);
  const dLon = (lon - LON0) * RAD;
  const t = Math.sinh(Math.atanh(sin) - E * Math.atanh(E * sin));
  const xi = Math.atan2(t, Math.cos(dLon));
  const eta = Math.atanh(Math.sin(dLon) / Math.hypot(1, t));
  let east = eta;
  let north = xi;
  ALPHA.forEach((alpha, i) => {
    const j = 2 * (i + 1);
    east += alpha * Math.cos(j * xi) * Math.sinh(j * eta);
    north += alpha * Math.sin(j * xi) * Math.cosh(j * eta);
  });
  return [FALSE_EASTING + RADIUS * east, RADIUS * north];
}

/** [lon, lat] in degrees from metres. */
export function utmToLonLat(east, north) {
  const xi = north / RADIUS;
  const eta = (east - FALSE_EASTING) / RADIUS;
  let xi0 = xi;
  let eta0 = eta;
  BETA.forEach((beta, i) => {
    const j = 2 * (i + 1);
    xi0 -= beta * Math.sin(j * xi) * Math.cosh(j * eta);
    eta0 -= beta * Math.cos(j * xi) * Math.sinh(j * eta);
  });
  const chi = Math.asin(Math.sin(xi0) / Math.cosh(eta0));
  let lat = chi;
  DELTA.forEach((delta, i) => {
    lat += delta * Math.sin(2 * (i + 1) * chi);
  });
  return [LON0 + Math.atan2(Math.sinh(eta0), Math.cos(xi0)) / RAD, lat / RAD];
}

/**
 * Degrees by which grid north (the UTM north axis) lies clockwise of true north.
 * About 3 degrees in Copenhagen. A true bearing is the grid bearing plus this.
 */
export function gridConvergence(lon, lat) {
  return Math.atan(Math.tan((lon - LON0) * RAD) * Math.sin(lat * RAD)) / RAD;
}

/**
 * The viewer's frame: metres from `origin` ([east, north] in UTM), with x east,
 * y up and z south, so that north is minus z.
 */
export function createFrame([east0, north0]) {
  const toLocal = (east, north) => [east - east0, north0 - north];
  const toUtm = (x, z) => [x + east0, north0 - z];
  return {
    origin: [east0, north0],
    toLocal,
    toUtm,
    lonLatToLocal: (lon, lat) => toLocal(...lonLatToUtm(lon, lat)),
    localToLonLat: (x, z) => utmToLonLat(...toUtm(x, z)),
  };
}
