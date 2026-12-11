import { describe, expect, test } from 'vitest';
import { distanceForHeight, distanceToZoom, formatHash, metresPerPixel, parseHash, screenPoint, viewRange, wrapBearing, zoomToDistance } from './view.js';

describe('zoom and distance', () => {
  test('a zoom is the metres per pixel a web map draws at', () => {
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

describe('framing', () => {
  // Where the viewer that wrote the old links put points around the centre of
  // #15.5/55.6790/12.5770/30/60 in a window of 1440 x 900, measured in it
  // before it was replaced.
  // Offsets are metres east and north, as 1 / 111320 of a degree of latitude.
  const viewport = { width: 1440, height: 900 };
  const view = { distance: zoomToDistance(15.5, 55.679, 900), pitch: 60, bearing: 30 };
  const before = [
    [[0, 0], [720, 450]],
    [[300, 0], [967.7, 379.2]],
    [[-300, 0], [416.0, 533.8]],
    [[0, 300], [585.9, 332.2]],
    [[0, -300], [910.8, 616.6]],
  ];

  test.each(before)('the point %j m from the centre is where an old link showed it', (offset, [x, y]) => {
    const [px, py] = screenPoint(view, viewport, offset);
    // Within four pixels of 900: the measured points lay on the terrain, a few
    // metres above or below the centre, and the offsets are not exact metres.
    expect(Math.abs(px - x)).toBeLessThan(4);
    expect(Math.abs(py - y)).toBeLessThan(4);
  });

  test('the area in view is that of an old link within a few percent', () => {
    // The quadrilateral between the four points, by the shoelace formula.
    const area = (corners) => Math.abs(corners.reduce((sum, [x, y], k) => {
      const [nx, ny] = corners[(k + 1) % corners.length];
      return sum + x * ny - nx * y;
    }, 0)) / 2;
    const order = [1, 3, 2, 4];
    const ours = area(order.map((k) => screenPoint(view, viewport, before[k][0])));
    const theirs = area(order.map((k) => before[k][1]));
    expect(Math.abs(ours / theirs - 1)).toBeLessThan(0.02);
  });

  test('a point above the ground shows higher on the screen', () => {
    expect(screenPoint(view, viewport, [0, 0, 50])[1]).toBeLessThan(450);
  });

  test('a window of another height keeps the zoom', () => {
    const distance = distanceForHeight(view.distance, 900, 600);
    expect(distanceToZoom(distance, 55.679, 600)).toBeCloseTo(15.5, 10);
  });
});

describe('wrapBearing', () => {
  test.each([[0, 0], [190, -170], [-190, 170], [180, 180], [-180, 180], [540, 180], [-17, -17], [363, 3]])('%d is %d', (from, to) => {
    expect(wrapBearing(from)).toBeCloseTo(to, 10);
  });
});

describe('the URL hash', () => {
  test('reads an old link', () => {
    expect(parseHash('#15.3/55.6632/12.5743/-17/60')).toEqual({ zoom: 15.3, lat: 55.6632, lon: 12.5743, bearing: -17, pitch: 60 });
    expect(parseHash('#12/55.68/12.57')).toEqual({ zoom: 12, lat: 55.68, lon: 12.57, bearing: 0, pitch: 0 });
    expect(parseHash('#12/55.68/12.57/30')).toEqual({ zoom: 12, lat: 55.68, lon: 12.57, bearing: 30, pitch: 0 });
  });

  test.each(['', '#', '#about', '#12/55.68', '#12/north/12.57', '#12/55.68/12.57/0/0/0', '#12//12.57'])('does not read "%s"', (hash) => {
    expect(parseHash(hash)).toBeNull();
  });

  test('writes it as old links are written', () => {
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
