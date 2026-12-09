// The overlays from Copenhagen Municipality's open map layers: what each one is,
// how it is drawn and what a click on it shows; loading a layer's GeoJSON and
// turning it into numbers in the viewer's frame; and finding what lies at a
// point. The files are written by scripts/build_overlays.py.
//
// A loaded point overlay is
//   { item, kind: 'point', positions, properties, squares }
// with `positions` holding x, y, z per point and `properties[i]` the i-th
// point's. A loaded area overlay is
//   { item, kind: 'area', features, segments, squares, labels }
// with `segments` holding x, y, z, x, y, z per piece of outline. In both, y is
// the ground: 0 until settle() has put it there. `squares` says which of the
// numbers stand on which square of the terrain, so that a square whose heights
// change can be settled alone.
import { toScreen } from '../geo/screen.js';

const CC_BY = 'CC BY 4.0';
const CC0 = 'CC0 1.0';

// kind: 'area' is outlines with names, 'point' a dot per feature. `title` and
// `fields` ([property, label, format]) fill the popup. `minzoom` is the zoom a
// point overlay is drawn from. `licence` is the one the municipality's
// catalogue states (scripts/fetch_kk.py).
export const GROUPS = [
  {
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

/** Whether an overlay is drawn at a zoom (the legacy viewer's zoom levels). */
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

/**
 * The credits for the overlays in `ids`, one per licence, in the shape
 * ui/attribution.js shows.
 */
export function overlaySources(ids) {
  const on = OVERLAYS.filter((item) => ids.includes(item.id));
  return [CC_BY, CC0].flatMap((licence) => {
    const names = on.filter((item) => (item.licence ?? CC_BY) === licence).map((item) => item.label.toLowerCase());
    if (!names.length) return [];
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
    return [{ text: `${list[0].toUpperCase()}${list.slice(1)} © Københavns Kommune`, licence }];
  });
}

/**
 * What a click on a feature shows: { kicker, title, rows, link, secondary }.
 * `rows` are [label, value] pairs and `link` is { href, text } or null.
 * `secondary` is for a section below the popup's main subject.
 */
export function popupContent(item, properties, secondary = false) {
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

const STEP = 8; // metres between the points an outline is bent to the ground at

function addTo(squares, key, index) {
  const list = squares.get(key);
  if (list) list.push(index);
  else squares.set(key, [index]);
}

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

/**
 * Cut the outlines of `rings` into pieces at most `step` metres long. Returns
 * x, 0, z, x, 0, z per piece.
 */
export function outlineSegments(rings, step = STEP) {
  const pieces = (ring, i) => Math.max(1, Math.ceil(Math.hypot(ring[i + 2] - ring[i], ring[i + 3] - ring[i + 1]) / step));
  let count = 0;
  for (const ring of rings) for (let i = 0; i + 3 < ring.length; i += 2) count += pieces(ring, i);
  const segments = new Float32Array(count * 6);
  let at = 0;
  for (const ring of rings) {
    for (let i = 0; i + 3 < ring.length; i += 2) {
      const n = pieces(ring, i);
      const dx = (ring[i + 2] - ring[i]) / n;
      const dz = (ring[i + 3] - ring[i + 1]) / n;
      for (let k = 0; k < n; k++, at += 6) {
        segments[at] = ring[i] + dx * k;
        segments[at + 2] = ring[i + 1] + dz * k;
        // The last piece ends on the corner itself, so that rings stay closed.
        segments[at + 3] = k === n - 1 ? ring[i + 2] : ring[i] + dx * (k + 1);
        segments[at + 5] = k === n - 1 ? ring[i + 3] : ring[i + 1] + dz * (k + 1);
      }
    }
  }
  return segments;
}

// Which numbers stand on which terrain square: key -> indices of the points in
// `positions` (x, y, z each).
function squaresOf(positions, squareOf) {
  const squares = new Map();
  for (let i = 0; i < positions.length; i += 3) addTo(squares, squareOf(positions[i], positions[i + 2]), i / 3);
  return squares;
}

/**
 * Turn an overlay's GeoJSON into numbers in the viewer's frame. `frame` is from
 * geo/projection.js and `squareOf(x, z)` names the terrain square under a point.
 * Features of a geometry the overlay's kind does not draw are left out.
 */
export function buildOverlay(item, geojson, frame, squareOf) {
  if (item.kind === 'point') {
    const features = geojson.features.filter((feature) => feature.geometry?.type === 'Point');
    const positions = new Float32Array(features.length * 3);
    features.forEach((feature, i) => {
      const [x, z] = frame.lonLatToLocal(...feature.geometry.coordinates);
      positions[i * 3] = x;
      positions[i * 3 + 2] = z;
    });
    return { item, kind: 'point', positions, properties: features.map((feature) => feature.properties), squares: squaresOf(positions, squareOf) };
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
  const segments = outlineSegments(features.flatMap((feature) => feature.polygons.flat()));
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
  return { item, kind: 'area', features, segments, squares: squaresOf(segments, squareOf), labels };
}

/**
 * Stand an overlay on the ground. `ground(x, z)` is the height there. With
 * `square`, only the numbers on that terrain square are moved. Returns whether
 * any height changed.
 */
export function settle(overlay, ground, square) {
  const values = overlay.kind === 'point' ? overlay.positions : overlay.segments;
  let changed = false;
  const place = (index) => {
    const at = index * 3;
    const y = Math.fround(ground(values[at], values[at + 2]));
    if (y !== values[at + 1]) {
      values[at + 1] = y;
      changed = true;
    }
  };
  if (square === undefined) for (let i = 0; i < values.length / 3; i++) place(i);
  else for (const index of overlay.squares.get(square) ?? []) place(index);
  for (const label of overlay.labels ?? []) {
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
export function createOverlayLoader({ base, frame, squareOf, load = fetchJson, now = () => performance.now() }) {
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
          const overlay = buildOverlay(item, geojson, frame, squareOf);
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
