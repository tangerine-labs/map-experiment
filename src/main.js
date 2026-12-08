import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import './style.css';

maplibregl.setWorkerUrl(workerUrl);

// Vector basemap from OpenFreeMap (OpenStreetMap data, no API key).
const BASEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const TILES = `${location.origin}${import.meta.env.BASE_URL}tiles/buildings`;

const ATTRIBUTION =
  'Heights from Danmarks Højdemodel, © Danmarks Meteorologiske Institut, Kort og Grunddata. ' +
  'Building data from Bygnings- og Boligregistret (BBR). Both CC BY 4.0. ' +
  'Footprints © OpenStreetMap contributors';

const PLAIN_COLOUR = 'hsl(35, 14%, 87%)';
const HOVER_COLOUR = '#4b8bd6';
const UNKNOWN_COLOUR = '#c4c4c4';

// Colour modes. `stops` are [value, colour] pairs; the legend draws them evenly spaced.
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
    hasUnknown: true,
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

function buildingColour(modeName) {
  const mode = MODES[modeName];
  let colour = PLAIN_COLOUR;
  if (mode) {
    const ramp = ['interpolate', ['linear'], ['get', mode.property], ...mode.stops.flat()];
    colour = mode.hasUnknown ? ['case', ['has', mode.property], ramp, UNKNOWN_COLOUR] : ramp;
  }
  return ['case', ['boolean', ['feature-state', 'hover'], false], HOVER_COLOUR, colour];
}

function showLegend(modeName) {
  const mode = MODES[modeName];
  document.getElementById('legend').hidden = !mode;
  if (!mode) return;
  document.getElementById('ramp').style.background =
    `linear-gradient(to right, ${mode.stops.map(([, colour]) => colour).join(', ')})`;
  document.getElementById('ticks').replaceChildren(
    ...mode.stops.map(([value], i) => {
      const tick = document.createElement('span');
      tick.textContent = mode.label(value, i === mode.stops.length - 1, i === 0);
      return tick;
    }),
  );
  document.getElementById('unknown').hidden = !mode.hasUnknown;
}

async function loadStyle() {
  const [style, meta] = await Promise.all([
    fetch(BASEMAP_STYLE).then((r) => r.json()),
    fetch(`${TILES}/metadata.json`).then((r) => r.json()),
  ]);

  // Keep the ground purely vector: drop the raster relief the basemap uses when zoomed out.
  const rasterSources = Object.keys(style.sources).filter((id) => style.sources[id].type === 'raster');
  style.layers = style.layers.filter((layer) => !rasterSources.includes(layer.source));
  rasterSources.forEach((id) => delete style.sources[id]);

  // Softer light than the default, so roofs stay close to their set colour and
  // walls are shaded just enough to read as 3D.
  style.light = { anchor: 'viewport', color: '#ffffff', intensity: 0.25, position: [1.5, 200, 40] };

  style.sources.buildings = {
    type: 'vector',
    tiles: [`${TILES}/{z}/{x}/{y}.pbf`],
    minzoom: meta.minzoom,
    maxzoom: meta.maxzoom,
    bounds: meta.bounds,
    promoteId: 'id',
    attribution: ATTRIBUTION,
  };

  const lidarBuildings = {
    id: 'lidar-buildings',
    type: 'fill-extrusion',
    source: 'buildings',
    'source-layer': meta.layer,
    minzoom: meta.minzoom,
    paint: {
      'fill-extrusion-height': ['get', 'h'],
      'fill-extrusion-color': buildingColour('plain'),
      'fill-extrusion-opacity': 0.92,
      'fill-extrusion-vertical-gradient': true,
    },
  };

  // Replace the basemap's own extrusions (heights guessed from OSM tags) with the
  // measured ones. Its flat footprint layer stays, so buildings outside the
  // measured area still show on the ground.
  const at = style.layers.findIndex((layer) => layer.id === 'building-3d');
  if (at >= 0) style.layers.splice(at, 1, lidarBuildings);
  else style.layers.push(lidarBuildings);

  return style;
}

function popupContent(p) {
  const root = document.createElement('div');
  root.className = 'building-popup';
  const title = document.createElement('h2');
  title.textContent = p.name ?? `${p.h.toFixed(1)} m tall`;
  const table = document.createElement('table');
  const metres = (value) => `${value.toFixed(1)} m`;
  const rows = [
    p.name && ['Height', metres(p.h)],
    p.hmax !== undefined && ['Highest roof point', metres(p.hmax)],
    p.h50 !== undefined && ['Median roof height', metres(p.h50)],
    ['Built', p.year ?? 'not recorded'],
    p.floors !== undefined && ['Floors', p.floors],
    p.use !== undefined && ['Use', USE_GROUPS[Math.floor(p.use / 100)] ?? `code ${p.use}`],
    p.architect && ['Architect', p.architect],
    ['Footprint', `${p.area.toLocaleString()} m²`],
  ];
  for (const [label, value] of rows.filter(Boolean)) {
    const tr = table.insertRow();
    tr.insertCell().textContent = label;
    tr.insertCell().textContent = value;
  }
  root.append(title, table);

  if (p.est) {
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = 'Height estimated from the floor count: this building is not in the lidar survey.';
    root.append(note);
  }

  const link = document.createElement('a');
  link.href = `https://www.openstreetmap.org/${p.osm[0] === 'w' ? 'way' : 'relation'}/${p.osm.slice(1)}`;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = 'View on OpenStreetMap';
  root.append(link);
  return root;
}

const map = new maplibregl.Map({
  container: 'map',
  style: await loadStyle(),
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

let hovered = null;
const setHover = (id) => {
  if (id === hovered) return;
  const target = { source: 'buildings', sourceLayer: 'buildings' };
  if (hovered !== null) map.setFeatureState({ ...target, id: hovered }, { hover: false });
  if (id !== null) map.setFeatureState({ ...target, id }, { hover: true });
  hovered = id;
  map.getCanvas().style.cursor = id === null ? '' : 'pointer';
};

map.on('mousemove', 'lidar-buildings', (e) => setHover(e.features[0].id));
map.on('mouseleave', 'lidar-buildings', () => setHover(null));

map.on('click', 'lidar-buildings', (e) => {
  new maplibregl.Popup({ maxWidth: '280px' })
    .setLngLat(e.lngLat)
    .setDOMContent(popupContent(e.features[0].properties))
    .addTo(map);
});

for (const input of document.querySelectorAll('input[name="mode"]')) {
  input.addEventListener('change', () => {
    map.setPaintProperty('lidar-buildings', 'fill-extrusion-color', buildingColour(input.value));
    showLegend(input.value);
  });
}
