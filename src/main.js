import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import './style.css';
import { UNKNOWN_COLOUR, element, legendNodes, link, table } from './dom.js';
import { createMeshLayer } from './mesh.js';
import { createOverlays } from './overlays.js';

maplibregl.setWorkerUrl(workerUrl);

// Vector basemap from OpenFreeMap (OpenStreetMap data, no API key).
const BASEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const TILES = `${location.origin}${import.meta.env.BASE_URL}tiles`;

// How much taller than life the ground is drawn. The map area rises to about 50 m over
// several kilometres, so at 1 the hills are true to scale and gentle.
const TERRAIN_EXAGGERATION = 1;

const ATTRIBUTION =
  'Heights and terrain from Danmarks Højdemodel, © Danmarks Meteorologiske Institut, Kort og Grunddata. ' +
  'Building data from Bygnings- og Boligregistret (BBR). Both CC BY 4.0. ' +
  'Footprints © OpenStreetMap contributors. ' +
  '3D city model and other municipal layers © Københavns Kommune, CC BY 4.0 and CC0';

const PLAIN_COLOUR = 'hsl(35, 14%, 87%)';
const PLAIN_ROOF_COLOUR = 'hsl(18, 24%, 70%)'; // roof parts, so the steps read against the walls
const HOVER_COLOUR = '#4b8bd6';

const LISTED_COLOUR = '#5b2a86';
const SAVE_COLOURS = ['#c2453d', '#f0a35e', '#f3e3a9']; // high, medium, low preservation value
const GREEN_ROOF_COLOUR = '#3a9d5d';

// Colour modes for the buildings. A mode with `stops` ([value, colour] pairs) is a
// ramp over one property, which the legend draws evenly spaced. A mode with
// `categories` ([label, colour] pairs) brings its own `colour` expression.
// `unknown` is the legend text for buildings without a value.
const MODES = {
  plain: null,
  height: {
    property: 'h',
    stops: [[0, '#ece7da'], [10, '#f2c879'], [20, '#e8894a'], [40, '#c2453d'], [80, '#6a1f4e']],
    label: (value, last) => (last ? `${value}+` : value === 0 ? '0 m' : `${value}`),
  },
  year: {
    property: 'year',
    stops: [[1700, '#3b0f70'], [1850, '#8c2981'], [1900, '#de4968'], [1940, '#fe9f6d'], [1975, '#fde8a5'], [2020, '#58b8a8']],
    label: (value, last, first) => (first ? `≤${value}` : `${value}`),
    unknown: 'Year not recorded',
  },
  heritage: {
    categories: [
      ['Listed', LISTED_COLOUR],
      ['High preservation value (1–3)', SAVE_COLOURS[0]],
      ['Medium (4–6)', SAVE_COLOURS[1]],
      ['Low (7–9)', SAVE_COLOURS[2]],
    ],
    colour: [
      'case',
      ['has', 'listed'], LISTED_COLOUR,
      ['has', 'save'], ['step', ['get', 'save'], SAVE_COLOURS[0], 4, SAVE_COLOURS[1], 7, SAVE_COLOURS[2]],
      UNKNOWN_COLOUR,
    ],
    unknown: 'Not assessed, or outside Copenhagen Municipality',
  },
  noise: {
    property: 'db',
    stops: [[45, '#3f8f5b'], [55, '#b8d46b'], [60, '#f7d154'], [65, '#f08a4b'], [70, '#d1495b'], [75, '#6a1f4e']],
    label: (value, last, first) => (first ? `≤${value}` : last ? `${value}+ dB` : `${value}`),
    unknown: 'No dwellings, or outside Copenhagen Municipality',
  },
  roof: {
    categories: [['Whole building from the 2011 city model', '#264653'], ['Flat: one block', '#8d99ae'], ['Pitched: footprint shrunk to the measured areas', '#2a9d8f'], ['Irregular: measured shape, tidied', '#e76f51']],
    colour: ['match', ['get', 'rm'], 'model', '#264653', 'flat', '#8d99ae', 'inset', '#2a9d8f', 'measured', '#e76f51', UNKNOWN_COLOUR],
    unknown: 'No roof detail: low or small building',
  },
  green: {
    categories: [['Green roof', GREEN_ROOF_COLOUR]],
    colour: ['case', ['has', 'green'], GREEN_ROOF_COLOUR, UNKNOWN_COLOUR],
    unknown: 'No green roof registered',
  },
};

// BBR use codes, grouped by their first digit.
const USE_GROUPS = {
  1: 'Housing',
  2: 'Industry, farming and utilities',
  3: 'Offices, shops and transport',
  4: 'Culture, education and health',
  5: 'Leisure',
  9: 'Garage or outbuilding',
};

// The colour expression for a mode; `hover` adds the highlight under the pointer.
function buildingColour(modeName, plain = PLAIN_COLOUR, hover = true) {
  const mode = MODES[modeName];
  let colour = plain;
  if (mode?.colour) {
    colour = mode.colour;
  } else if (mode) {
    const ramp = ['interpolate', ['linear'], ['get', mode.property], ...mode.stops.flat()];
    colour = mode.unknown ? ['case', ['has', mode.property], ramp, UNKNOWN_COLOUR] : ramp;
  }
  return hover ? ['case', ['boolean', ['feature-state', 'hover'], false], HOVER_COLOUR, colour] : colour;
}

function showLegend(modeName) {
  const legend = document.getElementById('legend');
  legend.hidden = !MODES[modeName];
  legend.replaceChildren(...(MODES[modeName] ? legendNodes(MODES[modeName]) : []));
}

async function loadStyle() {
  const [style, meta, meshMeta, ground] = await Promise.all([
    fetch(BASEMAP_STYLE).then((r) => r.json()),
    fetch(`${TILES}/buildings/metadata.json`).then((r) => r.json()),
    fetch(`${TILES}/mesh/metadata.json`).then((r) => r.json()),
    fetch(`${TILES}/terrain/metadata.json`).then((r) => r.json()),
  ]);

  // Keep the ground purely vector: drop the raster relief the basemap uses when zoomed out.
  const rasterSources = Object.keys(style.sources).filter((id) => style.sources[id].type === 'raster');
  style.layers = style.layers.filter((layer) => !rasterSources.includes(layer.source));
  rasterSources.forEach((id) => delete style.sources[id]);

  // Softer light than the default, so roofs stay close to their set colour and
  // walls are shaded just enough to read as 3D.
  style.light = { anchor: 'viewport', color: '#ffffff', intensity: 0.25, position: [1.5, 200, 40] };

  // The ground itself: elevation from the lidar terrain model. The basemap is draped
  // over it and the buildings stand on it. Outside its bounds the ground is sea level.
  style.sources.terrain = {
    type: 'raster-dem',
    tiles: [`${TILES}/terrain/{z}/{x}/{y}.png`],
    tileSize: ground.tileSize,
    encoding: ground.encoding,
    minzoom: ground.minzoom,
    maxzoom: ground.maxzoom,
    bounds: ground.bounds,
  };
  style.terrain = { source: 'terrain', exaggeration: TERRAIN_EXAGGERATION };

  style.sources.buildings = {
    type: 'vector',
    tiles: [`${TILES}/buildings/{z}/{x}/{y}.pbf`],
    minzoom: meta.minzoom,
    maxzoom: meta.maxzoom,
    bounds: meta.bounds,
    promoteId: 'id',
    attribution: ATTRIBUTION,
  };
  // Roof parts cut from the lidar surface, drawn on top of the footprints close up.
  style.sources.roofs = {
    type: 'vector',
    tiles: [`${TILES}/roofs/{z}/{x}/{y}.pbf`],
    minzoom: meta.roofs.zoom,
    maxzoom: meta.roofs.zoom,
    bounds: meta.bounds,
    promoteId: 'id',
  };

  const lidarBuildings = {
    id: 'lidar-buildings',
    type: 'fill-extrusion',
    source: 'buildings',
    'source-layer': meta.layer,
    minzoom: meta.minzoom,
    filter: ['!', ['has', 'mesh']],
    paint: {
      // Zoomed out, a block at the building's roof height. Close up, the footprint
      // stops at eaves level and the roof parts carry on from there.
      'fill-extrusion-height': ['step', ['zoom'], ['get', 'h'], meta.roofs.zoom, ['get', 'hb']],
      'fill-extrusion-color': buildingColour('plain'),
      'fill-extrusion-vertical-gradient': true,
    },
  };
  const roofParts = {
    id: 'lidar-roofs',
    type: 'fill-extrusion',
    source: 'roofs',
    'source-layer': meta.roofs.layer,
    minzoom: meta.roofs.zoom,
    paint: {
      'fill-extrusion-base': ['get', 'b'],
      'fill-extrusion-height': ['get', 'h'],
      'fill-extrusion-color': buildingColour('plain', PLAIN_ROOF_COLOUR),
      'fill-extrusion-vertical-gradient': false,
    },
  };

  // Buildings the city model covers. Zoomed out they are blocks like the rest;
  // close up the mesh layer draws them, and this layer turns invisible but
  // still answers what is under the pointer.
  const modelBuildings = {
    id: 'model-buildings',
    type: 'fill-extrusion',
    source: 'buildings',
    'source-layer': meta.layer,
    minzoom: meta.minzoom,
    filter: ['has', 'mesh'],
    paint: {
      'fill-extrusion-height': ['get', 'h'],
      'fill-extrusion-color': buildingColour('plain'),
      'fill-extrusion-vertical-gradient': true,
      'fill-extrusion-opacity': ['step', ['zoom'], 1, meshMeta.zoom, 0],
    },
  };

  // Replace the basemap's own extrusions (heights guessed from OSM tags) with the
  // measured ones. Its flat footprint layer stays, so buildings outside the
  // measured area still show on the ground.
  const at = style.layers.findIndex((layer) => layer.id === 'building-3d');
  if (at >= 0) style.layers.splice(at, 1, lidarBuildings, roofParts, modelBuildings);
  else style.layers.push(lidarBuildings, roofParts, modelBuildings);

  return { style, meshMeta };
}

const SAVE_WORDS = ['high', 'high', 'high', 'medium', 'medium', 'medium', 'low', 'low', 'low'];

function buildingContent(p) {
  const metres = (value) => `${value.toFixed(1)} m`;
  const nodes = [
    element('h2', '', p.name ?? `${p.h.toFixed(1)} m tall`),
    table([
      p.name && ['Height', metres(p.h)],
      p.hmax !== undefined && ['Highest roof point', metres(p.hmax)],
      p.h50 !== undefined && ['Median roof height', metres(p.h50)],
      ['Built', p.year ?? 'not recorded'],
      p.floors !== undefined && ['Floors', p.floors],
      p.use !== undefined && ['Use', USE_GROUPS[Math.floor(p.use / 100)] ?? `code ${p.use}`],
      p.architect && ['Architect', p.architect],
      ['Footprint', `${p.area.toLocaleString()} m²`],
      p.listed && ['Protection', 'Listed building'],
      p.save !== undefined && ['Preservation value', `${p.save} of 9 (${SAVE_WORDS[p.save - 1]})`],
      p.green && ['Roof', 'Green roof'],
      p.db !== undefined && ['Road noise, day', `${p.db.toFixed(0)} dB`],
      p.dbn !== undefined && ['Road noise, night', `${p.dbn.toFixed(0)} dB`],
    ]),
  ];
  if (p.db !== undefined) {
    nodes.push(element('p', 'note', `Noise is the modelled 2022 level at the most exposed of ${p.dw} dwelling${p.dw === 1 ? '' : 's'}.`));
  }
  if (p.est) {
    nodes.push(element('p', 'note', 'Height estimated from the floor count: this building is not in the lidar survey.'));
  }
  nodes.push(link(`https://www.openstreetmap.org/${p.osm[0] === 'w' ? 'way' : 'relation'}/${p.osm.slice(1)}`, 'View on OpenStreetMap'));
  return nodes;
}

const { style, meshMeta } = await loadStyle();
const map = new maplibregl.Map({
  container: 'map',
  style,
  center: [12.5743, 55.6632],
  zoom: 15.3,
  pitch: 60,
  bearing: -17,
  maxPitch: 80,
  hash: true,
});

window.map = map; // handy in the browser console

map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
map.addControl(new maplibregl.ScaleControl(), 'bottom-left');

const mesh = createMeshLayer({ id: 'model-mesh', url: `${TILES}/mesh`, metadata: meshMeta, hoverColour: HOVER_COLOUR });
const colourMesh = (mode) => mesh.setColours(buildingColour(mode, PLAIN_COLOUR, false), buildingColour(mode, PLAIN_ROOF_COLOUR, false));
colourMesh('plain');
map.once('load', () => {
  const layers = map.getStyle().layers;
  map.addLayer(mesh, layers[layers.findIndex((layer) => layer.id === 'model-buildings') + 1]?.id);
});

const LAYERS = ['lidar-buildings', 'lidar-roofs', 'model-buildings'];
const TARGETS = [
  { source: 'buildings', sourceLayer: 'buildings' },
  { source: 'roofs', sourceLayer: 'roofs' },
];

// A building and its roof parts share an id, so they highlight together.
let hovered = null;
const setHover = (id) => {
  if (id === hovered) return;
  for (const target of TARGETS) {
    if (hovered !== null) map.setFeatureState({ ...target, id: hovered }, { hover: false });
    if (id !== null) map.setFeatureState({ ...target, id }, { hover: true });
  }
  hovered = id;
  mesh.setHover(id);
  map.getCanvas().style.cursor = id === null ? '' : 'pointer';
};

map.on('mousemove', LAYERS, (e) => setHover(e.features[0].id));
map.on('mouseleave', LAYERS, () => setHover(null));

document.getElementById('mode').addEventListener('change', (e) => {
  const mode = e.target.value;
  map.setPaintProperty('lidar-buildings', 'fill-extrusion-color', buildingColour(mode));
  map.setPaintProperty('lidar-roofs', 'fill-extrusion-color', buildingColour(mode, PLAIN_ROOF_COLOUR));
  map.setPaintProperty('model-buildings', 'fill-extrusion-color', buildingColour(mode));
  colourMesh(mode);
  showLegend(mode);
});

const { clickableLayers, overlayContent } = createOverlays(map, {
  tiles: TILES,
  files: `${import.meta.env.BASE_URL}overlays`,
  panel: document.getElementById('overlays'),
  below: 'lidar-buildings',
});

const popupAt = (lngLat) => (nodes) => {
  const root = element('div', 'building-popup');
  root.append(...nodes);
  new maplibregl.Popup({ maxWidth: '300px' }).setLngLat(lngLat).setDOMContent(root).addTo(map);
};

// One click handler for everything, so a click opens a single popup: the point
// feature under the cursor if there is one, else the building, and below
// it the areas (districts, plans, ...) of the overlays that are switched on.
map.on('click', (e) => {
  const drawn = (layers) => layers.filter((id) => map.getLayer(id));
  const near = [[e.point.x - 4, e.point.y - 4], [e.point.x + 4, e.point.y + 4]];
  const nodes = [];

  const [point] = map.queryRenderedFeatures(near, { layers: drawn(clickableLayers('point')) });
  const [solid] = map.queryRenderedFeatures(e.point, { layers: LAYERS });
  if (point) {
    nodes.push(...overlayContent(point));
  } else if (solid) {
    // A roof part only knows its building's id; the details are on the footprint.
    const [building] = map.querySourceFeatures('buildings', { sourceLayer: 'buildings', filter: ['==', ['get', 'id'], solid.id] });
    if (building) nodes.push(...buildingContent(building.properties));
  }

  const seen = new Set();
  for (const area of map.queryRenderedFeatures(e.point, { layers: drawn(clickableLayers('area')) })) {
    const key = `${area.layer.id}/${area.id ?? JSON.stringify(area.properties)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    nodes.push(...overlayContent(area, nodes.length > 0));
  }
  if (nodes.length) popupAt(e.lngLat)(nodes);
});
