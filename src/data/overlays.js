// The overlays from Copenhagen Municipality's open map layers: what each one is,
// how it is drawn and what a click on it shows; loading a layer's GeoJSON and
// turning it into numbers in the viewer's frame; and finding what lies at a
// point. The files are written by scripts/build_overlays.py.
//
// A loaded point overlay is
//   { item, kind: 'point', positions, properties }
// with `positions` holding x, y, z per point and `properties[i]` the i-th
// point's. A loaded area overlay is
//   { item, kind: 'area', features, edges, profiles, segments, labels }
// with `segments` holding x, y, z, x, y, z per straight piece of outline. An
// outline is cut into no more pieces than it takes to follow the ground:
// `edges` are the outlines' own edges and `profiles` where each is bent. In
// both kinds y is the ground: 0 until settle() has put it there.
import { toScreen } from '../geo/screen.js';

const CC_BY = 'CC BY 4.0';
const CC0 = 'CC0 1.0';

// kind: 'area' is outlines with names, 'point' a dot per feature. `title` and
// `fields` ([property, label, format]) fill the details of a clicked feature.
// `minzoom` is the zoom a point overlay is drawn from. `licence` is the one the
// municipality's catalogue states (scripts/fetch_kk.py).
export const GROUPS = [
  {
    id: 'planning',
    title: 'Boundaries and planning',
    open: true,
    items: [
      { id: 'districts', kind: 'area', label: 'Districts', colour: '#1d3557', labels: true },
      { id: 'neighbourhoods', kind: 'area', label: 'Neighbourhoods', colour: '#457b9d', labels: true },
      { id: 'committees', kind: 'area', label: 'Local committee areas', colour: '#6a4c93', labels: true },
      {
        id: 'voting', kind: 'area', label: 'Voting areas', colour: '#bc6c25', labels: true,
        fields: [['place', 'Polling place']],
      },
      {
        id: 'localplans', kind: 'area', label: 'Local plans', colour: '#d1495b',
        fields: [['no', 'Plan number'], ['status', 'Status'], ['use', 'Use'], ['adopted', 'Adopted']],
        linkText: 'Open the plan document',
      },
    ],
  },
  {
    id: 'inventory',
    title: 'City inventory',
    items: [
      { id: 'bins', kind: 'point', label: 'Litter bins', colour: '#5c677d', minzoom: 13, title: (p) => p.type ?? 'Litter bin', fields: [['place', 'Place']] },
      { id: 'bikeracks', kind: 'point', label: 'Bike racks', colour: '#0077b6', minzoom: 13, title: () => 'Bike rack', fields: [['spaces', 'Spaces'], ['street', 'Street'], ['owner', 'Owner']] },
      { id: 'lights', kind: 'point', label: 'Street lights', colour: '#f4b400', minzoom: 14, licence: CC0, title: () => 'Street light', fields: [['type', 'Mast'], ['installed', 'Installed']] },
      { id: 'chargers', kind: 'point', label: 'EV chargers', colour: '#2a9d8f', title: (p) => `${p.operator ?? 'EV'} charger`, fields: [['power', 'Type'], ['outlets', 'Outlets'], ['street', 'Street'], ['no', 'Number']] },
      { id: 'signals', kind: 'point', label: 'Traffic signals', colour: '#d62828', fields: [['type', 'Junction type']] },
      { id: 'toilets', kind: 'point', label: 'Public toilets', colour: '#7b2cbf', licence: CC0, fields: [['addr', 'Address'], ['type', 'Type'], ['hours', 'Hours'], ['season', 'Season']] },
      { id: 'playgrounds', kind: 'point', label: 'Playgrounds', colour: '#f77f00', fields: [['addr', 'Address'], ['type', 'Type'], ['about', 'About']], linkText: 'On the municipality\'s site' },
      { id: 'dogs', kind: 'point', label: 'Dog areas', colour: '#a47148', fields: [['type', 'Type']] },
      { id: 'waterpoints', kind: 'point', label: 'Fountains and drinking water', colour: '#00b4d8', fields: [['type', 'Type', (v) => (v === 'Drikkepost' ? 'Drinking fountain' : 'Fountain')], ['place', 'Place']] },
      { id: 'monuments', kind: 'point', label: 'Monuments', colour: '#3d405b' },
      { id: 'recycling', kind: 'point', label: 'Recycling centres', colour: '#588157', fields: [['type', 'Type'], ['addr', 'Address']] },
    ],
  },
];

/** Every overlay, in the order of the panel. */
export const OVERLAYS = GROUPS.flatMap((group) => group.items);

const BY_ID = new Map(OVERLAYS.map((item) => [item.id, item]));

export const overlayById = (id) => BY_ID.get(id);

/** Whether an overlay is drawn at a zoom (see geo/view.js for what a zoom is). */
export const drawnAt = (item, zoom) => zoom >= (item.minzoom ?? 0);

const ramp = (stops) => (zoom) => {
  if (zoom <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z1, v1] = stops[i];
    const [z0, v0] = stops[i - 1];
    if (zoom <= z1) return v0 + ((zoom - z0) / (z1 - z0)) * (v1 - v0);
  }
  return stops[stops.length - 1][1];
};

/** Radius of a point's dot in pixels at the centre of the view, and the width of its white rim. */
export const pointRadius = ramp([[11, 2], [15, 4], [18, 7]]);
export const pointRim = ramp([[13, 0.5], [16, 1.5]]);

export const LINE_WIDTH = 1.8; // pixels, for the outlines

// By night the map under the overlays is dark, and an outline or a name in a
// dark colour would be lost on it. These are how light a colour is made then,
// as the brightness of a grey from 0 to 255.
export const NIGHT_LINE = 110;
export const NIGHT_NAME = 185;

const brightness = ([red, green, blue]) => 0.2126 * red + 0.7152 * green + 0.0722 * blue;

/**
 * A colour (#rrggbb) for the night: itself if it is at least as bright as
 * `least`, and otherwise mixed with white until it is. Its hue stays.
 */
export function nightColour(colour, least) {
  const rgb = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
  const now = brightness(rgb);
  if (now >= least) return colour;
  const white = (least - now) / (255 - now);
  return `#${rgb.map((value) => Math.round(value + (255 - value) * white).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The credits for the overlays in `ids`, one per licence, in the shape
 * ui/attribution.js shows.
 */
export function overlaySources(ids) {
  const on = OVERLAYS.filter((item) => ids.includes(item.id));
  return [CC_BY, CC0].flatMap((licence) => {
    // In the middle of a sentence: without the capital, unless it is an abbreviation's.
    const names = on.filter((item) => (item.licence ?? CC_BY) === licence).map(({ label }) => (/^[A-Z]{2}/.test(label) ? label : label[0].toLowerCase() + label.slice(1)));
    if (!names.length) return [];
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
    return [{ text: `${list[0].toUpperCase()}${list.slice(1)} © Københavns Kommune`, licence }];
  });
}

/**
 * What a click on a feature shows, as a section of the details panel
 * (ui/details.js): { kicker, title, rows, link, secondary }. `rows` are
 * [label, value] pairs and `link` is { href, text } or null. `secondary` is for
 * a section below the panel's main subject.
 */
export function featureSection(item, properties, secondary = false) {
  const p = properties;
  return {
    kicker: item.label,
    title: item.title ? item.title(p) : (p.name ?? item.label),
    rows: (item.fields ?? [])
      .filter(([key]) => p[key] !== undefined)
      .map(([key, label, format]) => [label, format ? format(p[key]) : p[key]]),
    link: p.link && item.linkText ? { href: p.link, text: item.linkText } : null,
    secondary,
  };
}

// --- From GeoJSON to the viewer's frame ---------------------------------------

const STEP = 4; // metres between the places along an outline where the ground's height is read: the terrain's own spacing
const BEND = 0.25; // metres the ground may leave a straight piece of outline before the piece is cut in two

// A ring as x, z pairs, closed: the last point repeats the first.
function ringOf(coordinates, frame) {
  const closed = coordinates.length > 1 && coordinates[0][0] === coordinates.at(-1)[0] && coordinates[0][1] === coordinates.at(-1)[1];
  const ring = new Float32Array((coordinates.length + (closed ? 0 : 1)) * 2);
  coordinates.forEach(([lon, lat], i) => ring.set(frame.lonLatToLocal(lon, lat), i * 2));
  if (!closed) ring.copyWithin(ring.length - 2, 0, 2);
  return ring;
}

function ringArea(ring) {
  let sum = 0;
  for (let i = 0; i + 3 < ring.length; i += 2) sum += ring[i] * ring[i + 3] - ring[i + 2] * ring[i + 1];
  return sum / 2;
}

/** The edges of `rings` (x, z pairs each, closed), as x, z, x, z per edge. */
export function ringEdges(rings) {
  let count = 0;
  for (const ring of rings) count += Math.max(0, ring.length / 2 - 1);
  const edges = new Float32Array(count * 4);
  let at = 0;
  for (const ring of rings) for (let i = 0; i + 3 < ring.length; i += 2, at += 4) edges.set(ring.subarray(i, i + 4), at);
  return edges;
}

const stack = [];

/**
 * Where to bend a straight line so that it follows the ground. `heights` holds
 * the ground's height at `count` places evenly spaced along the line, both ends
 * included. Returns the places to bend it at, in order, with the two ends: the
 * line is cut at the place it is furthest from the ground, and each part again,
 * until every part is within `tolerance` metres of the ground all along.
 */
export function bendsOf(heights, count, tolerance = BEND) {
  const kept = [0, count - 1];
  stack.length = 0;
  stack.push(0, count - 1);
  while (stack.length) {
    const b = stack.pop();
    const a = stack.pop();
    let worst = tolerance;
    let at = -1;
    for (let k = a + 1; k < b; k++) {
      const off = Math.abs(heights[k] - (heights[a] + ((heights[b] - heights[a]) * (k - a)) / (b - a)));
      if (off > worst) {
        worst = off;
        at = k;
      }
    }
    if (at < 0) continue;
    kept.push(at);
    stack.push(a, at, at, b);
  }
  return kept.sort((p, q) => p - q);
}

let heights = new Float32Array(64);

// One edge on the ground: how far along the edge (0 to 1) and how high, for
// each end of its pieces.
function profileOf(edges, i, ground) {
  const x0 = edges[i * 4];
  const z0 = edges[i * 4 + 1];
  const dx = edges[i * 4 + 2] - x0;
  const dz = edges[i * 4 + 3] - z0;
  const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / STEP));
  if (heights.length < n + 1) heights = new Float32Array(2 * n + 1);
  for (let k = 0; k <= n; k++) heights[k] = ground(x0 + (dx * k) / n, z0 + (dz * k) / n);
  const bends = bendsOf(heights, n + 1);
  const profile = new Float32Array(bends.length * 2);
  bends.forEach((k, j) => {
    profile[j * 2] = k / n;
    profile[j * 2 + 1] = heights[k];
  });
  return profile;
}

const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);

// The pieces of every edge, end to end: x, y, z, x, y, z each.
function segmentsOf(edges, profiles) {
  let count = 0;
  for (const profile of profiles) count += profile.length / 2 - 1;
  const segments = new Float32Array(count * 6);
  let at = 0;
  profiles.forEach((profile, i) => {
    const x0 = edges[i * 4];
    const z0 = edges[i * 4 + 1];
    const x1 = edges[i * 4 + 2];
    const z1 = edges[i * 4 + 3];
    for (let j = 0; j + 3 < profile.length; j += 2, at += 6) {
      const from = profile[j];
      const to = profile[j + 2];
      segments[at] = x0 + (x1 - x0) * from;
      segments[at + 1] = profile[j + 1];
      segments[at + 2] = z0 + (z1 - z0) * from;
      // A piece that ends on the corner ends on it exactly, so that rings stay closed.
      segments[at + 3] = to === 1 ? x1 : x0 + (x1 - x0) * to;
      segments[at + 4] = profile[j + 3];
      segments[at + 5] = to === 1 ? z1 : z0 + (z1 - z0) * to;
    }
  });
  return segments;
}

const FLAT = new Float32Array([0, 0, 1, 0]); // an edge in one piece, at sea level

/**
 * Turn an overlay's GeoJSON into numbers in the viewer's frame. `frame` is from
 * geo/projection.js. Features of a geometry the overlay's kind does not draw
 * are left out.
 */
export function buildOverlay(item, geojson, frame) {
  if (item.kind === 'point') {
    const features = geojson.features.filter((feature) => feature.geometry?.type === 'Point');
    const positions = new Float32Array(features.length * 3);
    features.forEach((feature, i) => {
      const [x, z] = frame.lonLatToLocal(...feature.geometry.coordinates);
      positions[i * 3] = x;
      positions[i * 3 + 2] = z;
    });
    return { item, kind: 'point', positions, properties: features.map((feature) => feature.properties) };
  }

  const features = [];
  for (const { geometry, properties } of geojson.features) {
    const polygons =
      geometry?.type === 'Polygon' ? [geometry.coordinates] : geometry?.type === 'MultiPolygon' ? geometry.coordinates : null;
    if (!polygons) continue;
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    let size = 0;
    const converted = polygons.map((rings) =>
      rings.map((coordinates, hole) => {
        const ring = ringOf(coordinates, frame);
        for (let i = 0; i < ring.length; i += 2) {
          box[0] = Math.min(box[0], ring[i]);
          box[1] = Math.min(box[1], ring[i + 1]);
          box[2] = Math.max(box[2], ring[i]);
          box[3] = Math.max(box[3], ring[i + 1]);
        }
        size += Math.abs(ringArea(ring)) * (hole ? -1 : 1);
        return ring;
      }),
    );
    features.push({ properties, polygons: converted, box, size });
  }
  const edges = ringEdges(features.flatMap((feature) => feature.polygons.flat()));
  const profiles = Array.from({ length: edges.length / 4 }, () => FLAT);
  // One name per area, at the spot the build script picked for it. The larger
  // the area, the sooner its name is placed.
  const labels = !item.labels
    ? []
    : features
        .map((feature, index) => ({ feature, index }))
        .filter(({ feature }) => feature.properties.name && feature.properties.at)
        .sort((a, b) => b.feature.size - a.feature.size)
        .map(({ feature, index }) => {
          const [x, z] = frame.lonLatToLocal(...feature.properties.at);
          return { text: feature.properties.name, position: [x, 0, z], feature: index };
        });
  return { item, kind: 'area', features, edges, profiles, segments: segmentsOf(edges, profiles), labels };
}

/**
 * Stand an overlay on the ground. `ground(x, z)` is the height there. With
 * `box` ([x, z, x, z]: the least and the greatest of each in the viewer's
 * frame), only what reaches into the box is looked at: the ground has changed
 * there and nowhere else. Returns whether anything moved. A point overlay's
 * `positions` are changed in place; an area overlay gets new `segments`, as many
 * pieces as it now takes to follow the ground.
 */
export function settle(overlay, ground, box) {
  let changed = false;
  if (overlay.kind === 'point') {
    const { positions } = overlay;
    for (let at = 0; at < positions.length; at += 3) {
      const x = positions[at];
      const z = positions[at + 2];
      if (box && (x < box[0] || x > box[2] || z < box[1] || z > box[3])) continue;
      const y = Math.fround(ground(x, z));
      if (y === positions[at + 1]) continue;
      positions[at + 1] = y;
      changed = true;
    }
    return changed;
  }

  const { edges, profiles } = overlay;
  for (let i = 0; i < profiles.length; i++) {
    const at = i * 4;
    if (
      box &&
      (Math.max(edges[at], edges[at + 2]) < box[0] ||
        Math.min(edges[at], edges[at + 2]) > box[2] ||
        Math.max(edges[at + 1], edges[at + 3]) < box[1] ||
        Math.min(edges[at + 1], edges[at + 3]) > box[3])
    ) {
      continue;
    }
    const profile = profileOf(edges, i, ground);
    if (same(profile, profiles[i])) continue;
    profiles[i] = profile;
    changed = true;
  }
  if (changed) overlay.segments = segmentsOf(edges, profiles);
  for (const label of overlay.labels) {
    const y = ground(label.position[0], label.position[2]);
    if (y !== label.position[1]) {
      // A new array, so that whoever holds the old one sees that it moved.
      label.position = [label.position[0], y, label.position[2]];
      changed = true;
    }
  }
  return changed;
}

// --- What lies at a point ------------------------------------------------------

function inRing(ring, x, z) {
  let inside = false;
  for (let i = 0; i + 3 < ring.length; i += 2) {
    const z0 = ring[i + 1];
    const z1 = ring[i + 3];
    if (z0 > z !== z1 > z && x < ring[i] + ((z - z0) / (z1 - z0)) * (ring[i + 2] - ring[i])) inside = !inside;
  }
  return inside;
}

/** Whether a point is inside a polygon ([outer ring, ...holes], each x, z pairs). */
export function inPolygon(rings, x, z) {
  return inRing(rings[0], x, z) && !rings.slice(1).some((hole) => inRing(hole, x, z));
}

/** The indices of an area overlay's features that hold the point x, z. */
export function areasAt(overlay, x, z) {
  const found = [];
  overlay.features.forEach(({ box, polygons }, index) => {
    if (x < box[0] || z < box[1] || x > box[2] || z > box[3]) return;
    if (polygons.some((rings) => inPolygon(rings, x, z))) found.push(index);
  });
  return found;
}

const projected = [0, 0, 0];

/**
 * The point of a point overlay drawn nearest to the screen position sx, sy:
 * { index, pixels, depth }, or null if none is near enough. `view` is
 * { matrix, width, height } (see geo/screen.js). `reach(depth)` is how many
 * pixels away a point that far from the camera still counts, since dots are
 * drawn smaller with distance. `lift` is how far above the ground the points
 * are drawn. Points further from the camera than `maxDepth` are passed over:
 * that is how something solid in front of them hides them.
 */
export function nearestPoint(overlay, view, sx, sy, reach, { lift = 0, maxDepth = Infinity } = {}) {
  const { positions } = overlay;
  let best = null;
  let bestSquared = Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    if (!toScreen(view.matrix, view.width, view.height, positions[i], positions[i + 1] + lift, positions[i + 2], projected)) continue;
    const squared = (projected[0] - sx) ** 2 + (projected[1] - sy) ** 2;
    if (squared >= bestSquared || projected[2] > maxDepth || squared > reach(projected[2]) ** 2) continue;
    bestSquared = squared;
    best = { index: i / 3, pixels: Math.sqrt(squared), depth: projected[2] };
  }
  return best;
}

// --- Loading -------------------------------------------------------------------

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  return response.json();
}

/**
 * Loads overlays as they are asked for, each once. `base` is the URL of the
 * overlays folder, ending in a slash. `load` fetches a URL's JSON.
 */
export function createOverlayLoader({ base, frame, load = fetchJson, now = () => performance.now() }) {
  const loading = new Map(); // id -> promise of the overlay
  const timings = {}; // id -> milliseconds spent fetching (and parsing) and building

  return {
    /** A promise of the overlay with this id. A failed load is tried again when next asked for. */
    load(id) {
      if (!loading.has(id)) {
        const item = overlayById(id);
        const started = now();
        const promise = load(`${base}${id}.geojson`).then((geojson) => {
          const fetched = now();
          const overlay = buildOverlay(item, geojson, frame);
          timings[id] = { fetch: fetched - started, build: now() - fetched };
          return overlay;
        });
        promise.catch(() => loading.delete(id));
        loading.set(id, promise);
      }
      return loading.get(id);
    },
    timings,
  };
}
