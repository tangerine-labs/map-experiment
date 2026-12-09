import { describe, expect, test } from 'vitest';
import { distanceToZoom, formatHash, metresPerPixel, parseHash, viewRange, wrapBearing, zoomToDistance } from './view.js';

describe('zoom and distance', () => {
  test('a zoom is the metres per pixel MapLibre draws at', () => {
    // At zoom 15.3 and 55.6632 degrees north: 40075016.686 m * cos(lat) / (512 * 2^15.3)
    const distance = zoomToDistance(15.3, 55.6632, 800);
    expect(metresPerPixel(distance, 800)).toBeCloseTo(1.0944, 4);
    // With a field of view of 36.87 degrees the eye is 1.5 screen heights away.
    expect(distance).toBeCloseTo(1.0944 * 1200, 0);
  });

  test('a taller viewport sees the same zoom from further away', () => {
    expect(zoomToDistance(14, 55.7, 1600)).toBeCloseTo(2 * zoomToDistance(14, 55.7, 800), 6);
  });

  test('one zoom level halves the distance', () => {
    expect(zoomToDistance(15, 55.7, 800)).toBeCloseTo(zoomToDistance(14, 55.7, 800) / 2, 6);
  });

  test('round trip', () => {
    expect(distanceToZoom(zoomToDistance(15.3, 55.6632, 937), 55.6632, 937)).toBeCloseTo(15.3, 10);
  });
});

describe('wrapBearing', () => {
  test.each([[0, 0], [190, -170], [-190, 170], [180, 180], [-180, 180], [540, 180], [-17, -17], [363, 3]])('%d is %d', (from, to) => {
    expect(wrapBearing(from)).toBeCloseTo(to, 10);
  });
});

describe('the URL hash', () => {
  test('reads what MapLibre writes', () => {
    expect(parseHash('#15.3/55.6632/12.5743/-17/60')).toEqual({ zoom: 15.3, lat: 55.6632, lon: 12.5743, bearing: -17, pitch: 60 });
    expect(parseHash('#12/55.68/12.57')).toEqual({ zoom: 12, lat: 55.68, lon: 12.57, bearing: 0, pitch: 0 });
    expect(parseHash('#12/55.68/12.57/30')).toEqual({ zoom: 12, lat: 55.68, lon: 12.57, bearing: 30, pitch: 0 });
  });

  test.each(['', '#', '#about', '#12/55.68', '#12/north/12.57', '#12/55.68/12.57/0/0/0', '#12//12.57'])('does not read "%s"', (hash) => {
    expect(parseHash(hash)).toBeNull();
  });

  test('writes what MapLibre writes', () => {
    expect(formatHash({ zoom: 15.3, lat: 55.6632, lon: 12.5743, bearing: -17, pitch: 60 })).toBe('#15.3/55.6632/12.5743/-17/60');
    expect(formatHash({ zoom: 15.2999, lat: 55.66320004, lon: 12.57429996, bearing: -17.04, pitch: 59.6 })).toBe('#15.3/55.6632/12.5743/-17/60');
    expect(formatHash({ zoom: 12, lat: 55.68, lon: 12.57, bearing: 0, pitch: 0 })).toBe('#12/55.68/12.57');
    expect(formatHash({ zoom: 12, lat: 55.68, lon: 12.57, bearing: 30, pitch: 0 })).toBe('#12/55.68/12.57/30');
    expect(formatHash({ zoom: 12, lat: 55.68, lon: 12.57, bearing: 0, pitch: 45 })).toBe('#12/55.68/12.57/0/45');
  });

  test('leaves out a pitch and a bearing that round to nothing', () => {
    expect(formatHash({ zoom: 12, lat: 55.68, lon: 12.57, bearing: -0.01, pitch: 0.05 })).toBe('#12/55.68/12.57');
  });

  test('keeps more decimals of the centre the further in it is', () => {
    const centre = { lat: 55.123456789, lon: 12.123456789, bearing: 0, pitch: 0 };
    expect(formatHash({ zoom: 10, ...centre })).toBe('#10/55.1235/12.1235');
    expect(formatHash({ zoom: 18, ...centre })).toBe('#18/55.123457/12.123457');
  });

  test('round trip', () => {
    const hash = '#16.42/55.67601/12.56834/123.4/72';
    expect(formatHash(parseHash(hash))).toBe(hash);
  });
});

describe('viewRange', () => {
  test.each([20, 500, 5000, 30000])('from %d m the fog is solid before the far plane and starts beyond the point looked at', (distance) => {
    const { near, far, fogNear, fogFar } = viewRange(distance);
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThan(distance);
    expect(fogNear).toBeGreaterThan(distance);
    expect(fogFar).toBeGreaterThan(fogNear);
    expect(far).toBeGreaterThan(fogFar);
  });
});
