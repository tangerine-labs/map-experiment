import { describe, expect, test } from 'vitest';
import { createFrame, gridConvergence, lonLatToUtm, utmToLonLat } from './projection.js';

// Worked out with pyproj 3.7 (PROJ), EPSG:4326 -> EPSG:25832:
//   uv run --with pyproj python -c "from pyproj import Transformer; ..."
// lon, lat, east, north, meridian convergence in degrees
const KNOWN = [
  [12.5743, 55.6632, 724802.9953433516, 6174388.817247779, 2.9526547558553182], // where the viewer opens
  [12.4536, 55.6162, 717475.4790644543, 6168776.848847984, 2.8512714751883554], // south-west of the area
  [12.6495, 55.7321, 729126.6189818318, 6182297.546350134, 3.017298833804671], // north-east of the area
  [12.568337, 55.676098, 724354.2653198278, 6175803.919453682, 2.94817716280275], // Rådhuspladsen
  [9.0, 56.0, 500000.0, 6206079.587128013, 0], // on the central meridian
  [8.0, 54.9, 435873.57307525445, 6084121.475904092, -0.8181773682322587], // west of it
];

// EPSG:25832 -> EPSG:4326: east, north, lon, lat
const KNOWN_BACK = [
  [723000, 6175000, 12.546190953640842, 55.66951188590598], // the viewer's origin
  [719186, 6182154, 12.491389346430674, 55.73540968039235],
  [716000, 6168000, 12.429607097634872, 55.60988901436061],
  [730000, 6183000, 12.663970015967616, 55.737985276976836],
];

describe('UTM zone 32', () => {
  test.each(KNOWN)('%f, %f goes to the metres PROJ gives', (lon, lat, east, north) => {
    const [e, n] = lonLatToUtm(lon, lat);
    expect(Math.abs(e - east)).toBeLessThan(0.001);
    expect(Math.abs(n - north)).toBeLessThan(0.001);
  });

  test.each(KNOWN_BACK)('%d, %d goes to the degrees PROJ gives', (east, north, lon, lat) => {
    const [lo, la] = utmToLonLat(east, north);
    expect(Math.abs(lo - lon)).toBeLessThan(1e-8); // about a millimetre
    expect(Math.abs(la - lat)).toBeLessThan(1e-8);
  });

  test.each(KNOWN)('%f, %f survives the round trip', (lon, lat) => {
    const [lo, la] = utmToLonLat(...lonLatToUtm(lon, lat));
    expect(lo).toBeCloseTo(lon, 9);
    expect(la).toBeCloseTo(lat, 9);
  });

  test.each(KNOWN)('grid north at %f, %f is turned as PROJ says', (lon, lat, east, north, convergence) => {
    expect(gridConvergence(lon, lat)).toBeCloseTo(convergence, 3);
  });
});

describe('the local frame', () => {
  const frame = createFrame([723000, 6175000]);

  test('has x east and z south of the origin', () => {
    expect(frame.toLocal(723000, 6175000)).toEqual([0, 0]);
    expect(frame.toLocal(723100, 6175000)).toEqual([100, 0]);
    expect(frame.toLocal(723000, 6175100)).toEqual([0, -100]);
  });

  test('converts back', () => {
    expect(frame.toUtm(...frame.toLocal(719186, 6182154))).toEqual([719186, 6182154]);
    const [lon, lat] = frame.localToLonLat(...frame.lonLatToLocal(12.5743, 55.6632));
    expect(lon).toBeCloseTo(12.5743, 9);
    expect(lat).toBeCloseTo(55.6632, 9);
  });
});
