import { describe, expect, test, vi } from 'vitest';
import { createFrame, lonLatToUtm } from '../geo/projection.js';
import {
  GROUPS,
  NIGHT_LINE,
  NIGHT_NAME,
  OVERLAYS,
  areasAt,
  bendsOf,
  buildOverlay,
  createOverlayLoader,
  drawnAt,
  featureSection,
  inPolygon,
  nearestPoint,
  nightColour,
  overlayById,
  overlaySources,
  pointRadius,
  pointRim,
  ringEdges,
  settle,
} from './overlays.js';

const ORIGIN = [723000, 6175000];
const frame = createFrame(ORIGIN);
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
  test('are in two groups, in the order of the panel', () => {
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

  test('size dots by zoom', () => {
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

  test('keeps an abbreviation in capitals in the middle of a line', () => {
    expect(overlaySources(['bins', 'chargers'])[0].text).toBe('Litter bins and EV chargers © Københavns Kommune');
    expect(overlaySources(['chargers'])[0].text).toBe('EV chargers © Københavns Kommune');
  });
});

describe('featureSection', () => {
  test('names an area by its name and lists the fields it has', () => {
    expect(featureSection(overlayById('districts'), { name: 'Amager Vest', at: [12.5, 55.6] })).toEqual({
      kicker: 'Districts', title: 'Amager Vest', rows: [], link: null, secondary: false,
    });
    expect(featureSection(overlayById('voting'), { name: '10. Kreds, Søerne', place: 'Skolen ved Søerne' }, true)).toEqual({
      kicker: 'Voting areas', title: '10. Kreds, Søerne', rows: [['Polling place', 'Skolen ved Søerne']], link: null, secondary: true,
    });
  });

  test('leaves out fields a feature lacks and links where there is a link', () => {
    const plan = { name: 'Saxogade Syd', no: '020', status: 'Vedtaget i BR', adopted: '1980-12-16', link: 'https://example.test/plan.pdf' };
    expect(featureSection(overlayById('localplans'), plan)).toEqual({
      kicker: 'Local plans',
      title: 'Saxogade Syd',
      rows: [['Plan number', '020'], ['Status', 'Vedtaget i BR'], ['Adopted', '1980-12-16']],
      link: { href: 'https://example.test/plan.pdf', text: 'Open the plan document' },
      secondary: false,
    });
    // A link without a text for it is not shown.
    expect(featureSection(overlayById('monuments'), { name: 'Stående kvinde', link: 'https://example.test' }).link).toBeNull();
  });

  test('titles point features by what they are', () => {
    const title = (id, properties) => featureSection(overlayById(id), properties).title;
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
    const rows = (type) => featureSection(overlayById('waterpoints'), { name: 'x', type, place: 'Amager Strandpark' }).rows;
    expect(rows('Drikkepost')).toEqual([['Type', 'Drinking fountain'], ['Place', 'Amager Strandpark']]);
    expect(rows('Springvand i søer og bassiner')[0]).toEqual(['Type', 'Fountain']);
  });

  test('keeps numbers as they are', () => {
    expect(featureSection(overlayById('bikeracks'), { spaces: 7, street: 'Abel Cathrines Gade', owner: 'Offentligt' }).rows).toEqual([
      ['Spaces', 7], ['Street', 'Abel Cathrines Gade'], ['Owner', 'Offentligt'],
    ]);
  });
});

describe('ringEdges', () => {
  test('lists the edges of closed rings', () => {
    const ring = Float32Array.of(0, 0, 20, 0, 20, 5, 0, 0);
    expect([...ringEdges([ring, Float32Array.of(1, 1, 1, 1)])]).toEqual([0, 0, 20, 0, 20, 0, 20, 5, 20, 5, 0, 0, 1, 1, 1, 1]);
    expect(ringEdges([])).toHaveLength(0);
  });
});

describe('bendsOf', () => {
  test('leaves a line over level or evenly sloping ground in one piece', () => {
    expect(bendsOf([5, 5, 5, 5, 5], 5, 0.25)).toEqual([0, 4]);
    expect(bendsOf([0, 1, 2, 3, 4], 5, 0.25)).toEqual([0, 4]);
    expect(bendsOf([3, 9], 2, 0.25)).toEqual([0, 1]);
  });

  test('bends it where the ground leaves it by more than the tolerance', () => {
    // A bank 2 m high in the middle of level ground.
    expect(bendsOf([0, 0, 0, 2, 2, 2, 0, 0, 0], 9, 0.25)).toEqual([0, 2, 3, 5, 6, 8]);
    // A dip of 0.2 m is let be; one of 0.3 m is followed.
    expect(bendsOf([1, 0.8, 1], 3, 0.25)).toEqual([0, 2]);
    expect(bendsOf([1, 0.7, 1], 3, 0.25)).toEqual([0, 1, 2]);
  });

  test('looks at no more heights than it is told to', () => {
    expect(bendsOf([0, 0, 0, 50, 50], 3, 0.25)).toEqual([0, 2]);
  });

  test('stays within the tolerance of every height', () => {
    const heights = Array.from({ length: 200 }, (_, i) => 10 * Math.sin(i / 9) + 3 * Math.sin(i / 2.3));
    const bends = bendsOf(heights, heights.length, 0.25);
    expect(bends.length).toBeLessThan(heights.length);
    for (let j = 0; j + 1 < bends.length; j++) {
      const [a, b] = [bends[j], bends[j + 1]];
      for (let k = a; k <= b; k++) expect(Math.abs(heights[k] - (heights[a] + ((heights[b] - heights[a]) * (k - a)) / (b - a)))).toBeLessThanOrEqual(0.25);
    }
  });
});

describe('buildOverlay', () => {
  test('puts points in the viewer\'s frame: x east, z south, metres from the origin', () => {
    const geojson = collection([point(100, -200, { type: 'a' }), point(-1500.5, 2300.25, { type: 'b' })]);
    const overlay = buildOverlay(overlayById('bins'), geojson, frame);
    expect(overlay.kind).toBe('point');
    expect(overlay.properties).toEqual([{ type: 'a' }, { type: 'b' }]);
    const expected = [100, 0, -200, -1500.5, 0, 2300.25];
    expected.forEach((value, i) => expect(overlay.positions[i]).toBeCloseTo(value, 2));
  });

  test('agrees with the projection for a real coordinate', () => {
    // Rådhuspladsen, about.
    const overlay = buildOverlay(overlayById('bins'), collection([{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [12.5683, 55.6761] } }]), frame);
    const [east, north] = lonLatToUtm(12.5683, 55.6761);
    expect(overlay.positions[0]).toBeCloseTo(east - ORIGIN[0], 2);
    expect(overlay.positions[2]).toBeCloseTo(ORIGIN[1] - north, 2);
  });

  test('leaves out what a point overlay cannot draw', () => {
    const geojson = collection([polygon([square(0, 0, 10)]), { type: 'Feature', properties: {}, geometry: null }, point(1, 2)]);
    expect(buildOverlay(overlayById('bins'), geojson, frame).positions).toHaveLength(3);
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
    const overlay = buildOverlay(overlayById('districts'), collection([small, big, multi, point(0, 0)]), frame);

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

    // Outlines: a piece per edge until the ground asks for more.
    expect(overlay.edges).toHaveLength(5 * 4 * 4);
    expect(overlay.segments).toHaveLength(5 * 4 * 6);
    expect([...overlay.segments.subarray(0, 6)].map(Math.round)).toEqual([200, 0, 0, 210, 0, 0]);

    // Names, the largest area first.
    expect(overlay.labels.map((label) => [label.text, label.feature])).toEqual([['Big', 1], ['Two parts', 2], ['Small', 0]]);
    expect(overlay.labels[0].position[0]).toBeCloseTo(20, 2);
    expect(overlay.labels[0].position[2]).toBeCloseTo(20, 2);
  });

  test('gives no names to an overlay that is not labelled', () => {
    const plan = polygon([square(0, 0, 100)], { name: 'Plan', at: lonLat(50, 50) });
    expect(buildOverlay(overlayById('localplans'), collection([plan]), frame).labels).toEqual([]);
  });
});

describe('settle', () => {
  const ground = (x, z) => 10 + x / 100 + (z > 500 ? 5 : 0);

  test('stands every point on the ground, and says whether anything moved', () => {
    const overlay = buildOverlay(overlayById('bins'), collection([point(100, 0), point(300, 1000)]), frame);
    expect(settle(overlay, ground)).toBe(true);
    expect(overlay.positions[1]).toBeCloseTo(11, 3);
    expect(overlay.positions[4]).toBeCloseTo(18, 3);
    expect(settle(overlay, ground)).toBe(false);
  });

  test('moves only what stands in the box asked for', () => {
    const overlay = buildOverlay(overlayById('bins'), collection([point(100, -100), point(1300, -100)]), frame);
    expect(settle(overlay, ground, [1000, -1000, 2000, 0])).toBe(true);
    expect(overlay.positions[1]).toBe(0);
    expect(overlay.positions[4]).toBeCloseTo(23, 3);
    expect(settle(overlay, ground, [5000, 5000, 6000, 6000])).toBe(false);
  });

  test('keeps an outline over sloping ground in as few pieces as it has edges, and lifts the names', () => {
    const area = polygon([square(0, 0, 100)], { name: 'Area', at: lonLat(50, 50) });
    const overlay = buildOverlay(overlayById('districts'), collection([area]), frame);
    const before = overlay.labels[0].position;
    expect(settle(overlay, ground)).toBe(true);
    expect(overlay.segments).toHaveLength(4 * 6);
    for (let i = 0; i < overlay.segments.length; i += 3) {
      expect(overlay.segments[i + 1]).toBeCloseTo(ground(overlay.segments[i], overlay.segments[i + 2]), 3);
    }
    expect(overlay.labels[0].position).not.toBe(before);
    expect(overlay.labels[0].position[1]).toBeCloseTo(10.5, 3);
    const settled = overlay.labels[0].position;
    const segments = overlay.segments;
    expect(settle(overlay, ground)).toBe(false);
    expect(overlay.labels[0].position).toBe(settled);
    expect(overlay.segments).toBe(segments);
  });

  test('bends an outline over a bank, staying close to the ground and closed', () => {
    // A bank 4 m high across x = 300: 40 m wide on top, with sides 8 m wide.
    const bank = (x) => 4 * Math.min(1, Math.max(0, (28 - Math.abs(x - 300)) / 8));
    const area = polygon([square(0, 0, 600)]);
    const overlay = buildOverlay(overlayById('localplans'), collection([area]), frame);
    expect(settle(overlay, bank)).toBe(true);
    const pieces = [];
    for (let i = 0; i < overlay.segments.length; i += 6) pieces.push([...overlay.segments.subarray(i, i + 6)]);
    // The two edges along x go up the bank, along it and down again: five
    // pieces each, or one more where a look falls a hair beside a corner of the
    // bank. The two across it stay whole.
    expect(pieces.length).toBeGreaterThanOrEqual(2 * 5 + 2);
    expect(pieces.length).toBeLessThanOrEqual(2 * 6 + 2);
    for (let i = 0; i < pieces.length; i++) {
      const [x0, y0, z0, x1, y1, z1] = pieces[i];
      expect(pieces[(i + 1) % pieces.length].slice(0, 3)).toEqual([x1, y1, z1]);
      for (let k = 0; k <= 10; k++) {
        const x = x0 + ((x1 - x0) * k) / 10;
        expect(Math.abs(y0 + ((y1 - y0) * k) / 10 - bank(x))).toBeLessThan(0.25);
      }
      expect(Math.abs(z1 - z0) < 1e-3 || Math.abs(x1 - x0) < 1e-3).toBe(true);
    }
  });

  test('bends anew only the edges that reach into the box, and makes new segments when it does', () => {
    const area = polygon([square(0, 0, 600)]);
    const overlay = buildOverlay(overlayById('localplans'), collection([area]), frame);
    settle(overlay, () => 0);
    const flat = overlay.segments;
    const bank = (x) => (Math.abs(x - 300) < 20 ? 4 : 0);
    // A box around the northern edge alone (z = 0).
    expect(settle(overlay, bank, [250, -50, 350, 50])).toBe(true);
    expect(overlay.segments).not.toBe(flat);
    const bent = overlay.segments.length / 6;
    expect(bent).toBeGreaterThan(4);
    // The southern edge crosses the bank too, and is bent when its box is asked for.
    expect(settle(overlay, bank, [250, 550, 350, 650])).toBe(true);
    expect(overlay.segments.length / 6).toBe(4 + 2 * (bent - 4));
    expect(settle(overlay, bank, [5000, 5000, 6000, 6000])).toBe(false);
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
  const overlay = buildOverlay(overlayById('bins'), collection([point(0, 0), point(10, 0), point(50, 50), point(-80, 20)]), frame);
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
    const loader = createOverlayLoader({ base: 'overlays/', frame, load, now: () => 0 });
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
    const loader = createOverlayLoader({ base: 'overlays/', frame, load, now: () => 0 });
    await expect(loader.load('lights')).rejects.toThrow(/404/);
    await expect(loader.load('lights')).rejects.toThrow(/404/);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('nightColour', () => {
  const brightness = (colour) => {
    const [red, green, blue] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };

  test('leaves a colour that is light enough as it is', () => {
    expect(nightColour('#f4b400', NIGHT_LINE)).toBe('#f4b400');
    expect(nightColour('#ffffff', NIGHT_NAME)).toBe('#ffffff');
  });

  test('mixes a dark one with white until it is as light as asked', () => {
    const districts = nightColour('#1d3557', NIGHT_LINE);
    expect(brightness('#1d3557')).toBeLessThan(60);
    expect(brightness(districts)).toBeGreaterThan(NIGHT_LINE - 1);
    expect(brightness(districts)).toBeLessThan(NIGHT_LINE + 1);
    // Still the bluest of its three, in the same order.
    const [red, green, blue] = [1, 3, 5].map((at) => parseInt(districts.slice(at, at + 2), 16));
    expect(blue).toBeGreaterThan(green);
    expect(green).toBeGreaterThan(red);
  });

  test('black comes out a grey', () => {
    expect(nightColour('#000000', 128)).toBe('#808080');
  });

  test('every outline can be seen on the night map, and every name read on its dark halo', () => {
    for (const item of OVERLAYS.filter(({ kind }) => kind === 'area')) {
      expect(brightness(nightColour(item.colour, NIGHT_LINE))).toBeGreaterThan(NIGHT_LINE - 1);
      expect(brightness(nightColour(item.colour, NIGHT_NAME))).toBeGreaterThan(NIGHT_NAME - 1);
    }
  });
});
