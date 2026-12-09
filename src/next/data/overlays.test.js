import { describe, expect, test, vi } from 'vitest';
import { createFrame, lonLatToUtm } from '../geo/projection.js';
import {
  GROUPS,
  OVERLAYS,
  areasAt,
  buildOverlay,
  createOverlayLoader,
  drawnAt,
  inPolygon,
  nearestPoint,
  outlineSegments,
  overlayById,
  overlaySources,
  pointRadius,
  pointRim,
  popupContent,
  settle,
} from './overlays.js';

const ORIGIN = [723000, 6175000];
const frame = createFrame(ORIGIN);
// Kilometre squares, named like the terrain's.
const squareOf = (x, z) => `${Math.floor(x / 1000)}_${Math.floor(-z / 1000)}`;

// Longitude and latitude of a point given in the viewer's frame.
const lonLat = (x, z) => frame.localToLonLat(x, z);
const point = (x, z, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: lonLat(x, z) } });
const polygon = (rings, properties = {}) => ({
  type: 'Feature',
  properties,
  geometry: { type: 'Polygon', coordinates: rings.map((ring) => ring.map(([x, z]) => lonLat(x, z))) },
});
const collection = (features) => ({ type: 'FeatureCollection', features });

const square = (x, z, size) => [[x, z], [x + size, z], [x + size, z + size], [x, z + size], [x, z]];

describe('the overlay definitions', () => {
  test('are the legacy viewer\'s, in its order, without the trees', () => {
    expect(GROUPS.map((group) => [group.title, group.items.map((item) => item.id)])).toEqual([
      ['Boundaries and planning', ['districts', 'neighbourhoods', 'committees', 'voting', 'localplans']],
      ['City inventory', ['bins', 'bikeracks', 'lights', 'chargers', 'signals', 'toilets', 'playgrounds', 'dogs', 'waterpoints', 'monuments', 'recycling']],
    ]);
    expect(OVERLAYS).toHaveLength(16);
    expect(overlayById('lights').label).toBe('Street lights');
  });

  test('draw the busy point layers only close up', () => {
    expect(drawnAt(overlayById('lights'), 13.9)).toBe(false);
    expect(drawnAt(overlayById('lights'), 14)).toBe(true);
    expect(drawnAt(overlayById('bins'), 13)).toBe(true);
    expect(drawnAt(overlayById('toilets'), 9)).toBe(true);
    expect(drawnAt(overlayById('districts'), 9)).toBe(true);
  });

  test('size dots by zoom as the legacy viewer does', () => {
    expect([10, 11, 13, 15, 16.5, 18, 20].map(pointRadius)).toEqual([2, 2, 3, 4, 5.5, 7, 7]);
    expect([12, 13, 14.5, 16, 17].map(pointRim)).toEqual([0.5, 0.5, 1, 1.5, 1.5]);
  });
});

describe('overlaySources', () => {
  test('credits what is on, one line per licence', () => {
    expect(overlaySources([])).toEqual([]);
    expect(overlaySources(['districts'])).toEqual([{ text: 'Districts © Københavns Kommune', licence: 'CC BY 4.0' }]);
    expect(overlaySources(['toilets', 'bins', 'lights', 'districts', 'voting'])).toEqual([
      { text: 'Districts, voting areas and litter bins © Københavns Kommune', licence: 'CC BY 4.0' },
      { text: 'Street lights and public toilets © Københavns Kommune', licence: 'CC0 1.0' },
    ]);
  });
});

describe('popupContent', () => {
  test('names an area by its name and lists the fields it has', () => {
    expect(popupContent(overlayById('districts'), { name: 'Amager Vest', at: [12.5, 55.6] })).toEqual({
      kicker: 'Districts', title: 'Amager Vest', rows: [], link: null, secondary: false,
    });
    expect(popupContent(overlayById('voting'), { name: '10. Kreds, Søerne', place: 'Skolen ved Søerne' }, true)).toEqual({
      kicker: 'Voting areas', title: '10. Kreds, Søerne', rows: [['Polling place', 'Skolen ved Søerne']], link: null, secondary: true,
    });
  });

  test('leaves out fields a feature lacks and links where there is a link', () => {
    const plan = { name: 'Saxogade Syd', no: '020', status: 'Vedtaget i BR', adopted: '1980-12-16', link: 'https://example.test/plan.pdf' };
    expect(popupContent(overlayById('localplans'), plan)).toEqual({
      kicker: 'Local plans',
      title: 'Saxogade Syd',
      rows: [['Plan number', '020'], ['Status', 'Vedtaget i BR'], ['Adopted', '1980-12-16']],
      link: { href: 'https://example.test/plan.pdf', text: 'Open the plan document' },
      secondary: false,
    });
    // A link without a text for it is not shown.
    expect(popupContent(overlayById('monuments'), { name: 'Stående kvinde', link: 'https://example.test' }).link).toBeNull();
  });

  test('titles point features as the legacy viewer does', () => {
    const title = (id, properties) => popupContent(overlayById(id), properties).title;
    expect(title('bins', { type: 'Affaldskasse' })).toBe('Affaldskasse');
    expect(title('bins', {})).toBe('Litter bin');
    expect(title('bikeracks', { street: 'Abel Cathrines Gade' })).toBe('Bike rack');
    expect(title('lights', {})).toBe('Street light');
    expect(title('chargers', { operator: 'CLEVER A/S' })).toBe('CLEVER A/S charger');
    expect(title('chargers', {})).toBe('EV charger');
    expect(title('monuments', {})).toBe('Monuments');
    expect(title('toilets', { name: 'Ved Hvidtfeldtmonumentet' })).toBe('Ved Hvidtfeldtmonumentet');
  });

  test('translates the two kinds of water point', () => {
    const rows = (type) => popupContent(overlayById('waterpoints'), { name: 'x', type, place: 'Amager Strandpark' }).rows;
    expect(rows('Drikkepost')).toEqual([['Type', 'Drinking fountain'], ['Place', 'Amager Strandpark']]);
    expect(rows('Springvand i søer og bassiner')[0]).toEqual(['Type', 'Fountain']);
  });

  test('keeps numbers as they are', () => {
    expect(popupContent(overlayById('bikeracks'), { spaces: 7, street: 'Abel Cathrines Gade', owner: 'Offentligt' }).rows).toEqual([
      ['Spaces', 7], ['Street', 'Abel Cathrines Gade'], ['Owner', 'Offentligt'],
    ]);
  });
});

describe('outlineSegments', () => {
  test('cuts long edges into pieces and keeps the corners exact', () => {
    const ring = Float32Array.of(0, 0, 20, 0, 20, 5, 0, 0);
    const segments = outlineSegments([ring], 8);
    // 20 m -> 3 pieces, 5 m -> 1, 20.6 m -> 3.
    expect(segments).toHaveLength(7 * 6);
    const pieces = [];
    for (let i = 0; i < segments.length; i += 6) pieces.push([...segments.subarray(i, i + 6)]);
    expect(pieces[0]).toEqual([0, 0, 0, Math.fround(20 / 3), 0, 0]);
    expect(pieces[2].slice(3)).toEqual([20, 0, 0]);
    expect(pieces[3]).toEqual([20, 0, 0, 20, 0, 5]);
    expect(pieces[6].slice(3)).toEqual([0, 0, 0]);
    // Each piece starts where the one before it ended.
    for (let i = 1; i < pieces.length; i++) expect(pieces[i].slice(0, 3)).toEqual(pieces[i - 1].slice(3));
    for (const [x0, , z0, x1, , z1] of pieces) expect(Math.hypot(x1 - x0, z1 - z0)).toBeLessThanOrEqual(8);
  });

  test('keeps an edge of no length as one piece', () => {
    expect(outlineSegments([Float32Array.of(1, 1, 1, 1)], 8)).toHaveLength(6);
  });
});

describe('buildOverlay', () => {
  test('puts points in the viewer\'s frame: x east, z south, metres from the origin', () => {
    const geojson = collection([point(100, -200, { type: 'a' }), point(-1500.5, 2300.25, { type: 'b' })]);
    const overlay = buildOverlay(overlayById('bins'), geojson, frame, squareOf);
    expect(overlay.kind).toBe('point');
    expect(overlay.properties).toEqual([{ type: 'a' }, { type: 'b' }]);
    const expected = [100, 0, -200, -1500.5, 0, 2300.25];
    expected.forEach((value, i) => expect(overlay.positions[i]).toBeCloseTo(value, 2));
    expect(overlay.squares).toEqual(new Map([['0_0', [0]], ['-2_-3', [1]]]));
  });

  test('agrees with the projection for a real coordinate', () => {
    // Rådhuspladsen, about.
    const overlay = buildOverlay(overlayById('bins'), collection([{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [12.5683, 55.6761] } }]), frame, squareOf);
    const [east, north] = lonLatToUtm(12.5683, 55.6761);
    expect(overlay.positions[0]).toBeCloseTo(east - ORIGIN[0], 2);
    expect(overlay.positions[2]).toBeCloseTo(ORIGIN[1] - north, 2);
  });

  test('leaves out what a point overlay cannot draw', () => {
    const geojson = collection([polygon([square(0, 0, 10)]), { type: 'Feature', properties: {}, geometry: null }, point(1, 2)]);
    expect(buildOverlay(overlayById('bins'), geojson, frame, squareOf).positions).toHaveLength(3);
  });

  test('turns areas into rings, outlines and names', () => {
    const big = polygon([square(0, 0, 100), square(40, 40, 20)], { name: 'Big', at: lonLat(20, 20) });
    const small = polygon([square(200, 0, 10)], { name: 'Small', at: lonLat(205, 5) });
    const multi = {
      type: 'Feature',
      properties: { name: 'Two parts', at: lonLat(-45, 5) },
      // A third number per coordinate is ignored, and a ring left open is closed.
      geometry: {
        type: 'MultiPolygon',
        coordinates: [[square(-50, 0, 10)], [square(-80, 0, 10).slice(0, 4)]].map((rings) => rings.map((ring) => ring.map(([x, z]) => [...lonLat(x, z), 0]))),
      },
    };
    const overlay = buildOverlay(overlayById('districts'), collection([small, big, multi, point(0, 0)]), frame, squareOf);

    expect(overlay.kind).toBe('area');
    expect(overlay.features).toHaveLength(3);
    const [s, b, m] = overlay.features;
    expect(b.polygons).toHaveLength(1);
    expect(b.polygons[0]).toHaveLength(2);
    expect(b.size).toBeCloseTo(100 * 100 - 20 * 20, 0);
    b.box.forEach((value, i) => expect(value).toBeCloseTo([0, 0, 100, 100][i], 2));
    expect(s.size).toBeCloseTo(100, 0);
    expect(m.polygons).toHaveLength(2);
    expect(m.polygons[1][0]).toHaveLength(10);
    expect(m.size).toBeCloseTo(200, 0);

    // Outlines in pieces of at most 8 m: 13 to a 100 m side, 3 to a 20 m side
    // and 2 to a 10 m side.
    expect(overlay.segments).toHaveLength((4 * 13 + 4 * 3 + 3 * 4 * 2) * 6);

    // Names, the largest area first.
    expect(overlay.labels.map((label) => [label.text, label.feature])).toEqual([['Big', 1], ['Two parts', 2], ['Small', 0]]);
    expect(overlay.labels[0].position[0]).toBeCloseTo(20, 2);
    expect(overlay.labels[0].position[2]).toBeCloseTo(20, 2);
  });

  test('gives no names to an overlay that is not labelled', () => {
    const plan = polygon([square(0, 0, 100)], { name: 'Plan', at: lonLat(50, 50) });
    expect(buildOverlay(overlayById('localplans'), collection([plan]), frame, squareOf).labels).toEqual([]);
  });
});

describe('settle', () => {
  const ground = (x, z) => 10 + x / 100 + (z > 500 ? 5 : 0);

  test('stands every point on the ground, and says whether anything moved', () => {
    const overlay = buildOverlay(overlayById('bins'), collection([point(100, 0), point(300, 1000)]), frame, squareOf);
    expect(settle(overlay, ground)).toBe(true);
    expect(overlay.positions[1]).toBeCloseTo(11, 3);
    expect(overlay.positions[4]).toBeCloseTo(18, 3);
    expect(settle(overlay, ground)).toBe(false);
  });

  test('moves only what stands on the square asked for', () => {
    const overlay = buildOverlay(overlayById('bins'), collection([point(100, -100), point(1300, -100)]), frame, squareOf);
    expect(settle(overlay, ground, '1_0')).toBe(true);
    expect(overlay.positions[1]).toBe(0);
    expect(overlay.positions[4]).toBeCloseTo(23, 3);
    expect(settle(overlay, ground, '5_5')).toBe(false);
  });

  test('bends outlines to the ground and lifts the names, replacing a moved name\'s position', () => {
    const area = polygon([square(0, 0, 100)], { name: 'Area', at: lonLat(50, 50) });
    const overlay = buildOverlay(overlayById('districts'), collection([area]), frame, squareOf);
    const before = overlay.labels[0].position;
    expect(settle(overlay, ground)).toBe(true);
    for (let i = 0; i < overlay.segments.length; i += 3) {
      expect(overlay.segments[i + 1]).toBeCloseTo(ground(overlay.segments[i], overlay.segments[i + 2]), 3);
    }
    expect(overlay.labels[0].position).not.toBe(before);
    expect(overlay.labels[0].position[1]).toBeCloseTo(10.5, 3);
    const settled = overlay.labels[0].position;
    expect(settle(overlay, ground)).toBe(false);
    expect(overlay.labels[0].position).toBe(settled);
  });
});

describe('inPolygon and areasAt', () => {
  const ring = (points) => Float32Array.from(points.flat());

  test('tells inside from outside, holes included', () => {
    const rings = [ring(square(0, 0, 100)), ring(square(40, 40, 20))];
    expect(inPolygon(rings, 10, 10)).toBe(true);
    expect(inPolygon(rings, 50, 50)).toBe(false);
    expect(inPolygon(rings, 150, 50)).toBe(false);
    expect(inPolygon(rings, -1, 50)).toBe(false);
    expect(inPolygon(rings, 50, 101)).toBe(false);
  });

  test('handles a shape that is not convex', () => {
    // An L: the notch at the top right is outside.
    const rings = [ring([[0, 0], [100, 0], [100, 50], [50, 50], [50, 100], [0, 100], [0, 0]])];
    expect(inPolygon(rings, 75, 25)).toBe(true);
    expect(inPolygon(rings, 25, 75)).toBe(true);
    expect(inPolygon(rings, 75, 75)).toBe(false);
  });

  test('finds every area that holds a point', () => {
    const overlay = buildOverlay(
      overlayById('localplans'),
      collection([polygon([square(0, 0, 100)], { name: 'a' }), polygon([square(50, 50, 100)], { name: 'b' }), polygon([square(500, 500, 10)], { name: 'c' })]),
      frame,
      squareOf,
    );
    expect(areasAt(overlay, 25, 25)).toEqual([0]);
    expect(areasAt(overlay, 75, 75)).toEqual([0, 1]);
    expect(areasAt(overlay, 505, 505)).toEqual([2]);
    expect(areasAt(overlay, 300, 300)).toEqual([]);
  });
});

describe('nearestPoint', () => {
  // Looking straight down from 100 m with a 90 degree view onto a 200 x 200
  // pixel screen: a metre on the ground is a pixel, x to the right and z down.
  const NEAR = 1;
  const FAR = 1000;
  const HEIGHT = 100;
  const view = {
    width: 200,
    height: 200,
    // projection * view, where the view turns the scene's (x, y, z) into the camera's (x, -z, y - 100).
    matrix: [1, 0, 0, 0, 0, 0, -(FAR + NEAR) / (FAR - NEAR), -1, 0, -1, 0, 0, 0, 0, (HEIGHT * (FAR + NEAR) - 2 * FAR * NEAR) / (FAR - NEAR), HEIGHT],
  };
  const overlay = buildOverlay(overlayById('bins'), collection([point(0, 0), point(10, 0), point(50, 50), point(-80, 20)]), frame, squareOf);
  const within = (pixels) => () => pixels;

  test('finds the point nearest the pixel', () => {
    expect(nearestPoint(overlay, view, 100, 100, within(5))).toMatchObject({ index: 0, depth: 100 });
    expect(nearestPoint(overlay, view, 107, 100, within(5)).index).toBe(1);
    expect(nearestPoint(overlay, view, 150, 153, within(5))).toMatchObject({ index: 2 });
    expect(nearestPoint(overlay, view, 150, 153, within(5)).pixels).toBeCloseTo(3, 2);
  });

  test('finds nothing where no point is within reach', () => {
    expect(nearestPoint(overlay, view, 130, 130, within(5))).toBeNull();
    expect(nearestPoint(overlay, view, 104, 100, within(3))).toBeNull();
  });

  test('asks for the reach at the point\'s depth, and passes over points beyond a depth', () => {
    const reach = vi.fn(() => 5);
    nearestPoint(overlay, view, 100, 100, reach);
    expect(reach).toHaveBeenCalledWith(100);
    expect(nearestPoint(overlay, view, 100, 100, within(5), { maxDepth: 99 })).toBeNull();
  });

  test('takes the lift into account', () => {
    // Lifted half way to the camera, the point 10 m east is drawn 20 pixels out.
    expect(nearestPoint(overlay, view, 120, 100, within(2), { lift: 50 })).toMatchObject({ index: 1, depth: 50 });
  });
});

describe('createOverlayLoader', () => {
  const files = () => vi.fn(async (url) => {
    if (url === 'overlays/bins.geojson') return collection([point(1, 2, { type: 'Affaldskasse' })]);
    throw new Error(`Could not load ${url} (404)`);
  });

  test('fetches an overlay when it is asked for, and only once', async () => {
    const load = files();
    const loader = createOverlayLoader({ base: 'overlays/', frame, squareOf, load, now: () => 0 });
    expect(load).not.toHaveBeenCalled();
    const [first, second] = await Promise.all([loader.load('bins'), loader.load('bins')]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
    expect(first.item.id).toBe('bins');
    expect(first.properties).toEqual([{ type: 'Affaldskasse' }]);
    expect(loader.timings.bins).toEqual({ fetch: 0, build: 0 });
  });

  test('tries again after a failure', async () => {
    const load = files();
    const loader = createOverlayLoader({ base: 'overlays/', frame, squareOf, load, now: () => 0 });
    await expect(loader.load('lights')).rejects.toThrow(/404/);
    await expect(loader.load('lights')).rejects.toThrow(/404/);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
