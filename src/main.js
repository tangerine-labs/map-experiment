import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import './style.css';

maplibregl.setWorkerUrl(workerUrl);

// Vector basemap from OpenFreeMap (OpenStreetMap data, no API key).
const BASEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const TILES = `${location.origin}${import.meta.env.BASE_URL}tiles/buildings`;

const ATTRIBUTION =
  'Heights: <a href="https://github.com/greyscalar/copenhagen-building-lidar-metrics" target="_blank" rel="noopener">Surla 2026</a> (CC BY-NC 4.0). ' +
  'Contains DHM/Punktsky and INSPIRE Buildings data © Klimadatastyrelsen (CC BY 4.0)';

const PLAIN_COLOUR = 'hsl(35, 14%, 87%)';
const HOVER_COLOUR = '#4b8bd6';
// Stops match the legend gradient in style.css.
const HEIGHT_RAMP = [
  'interpolate', ['linear'], ['get', 'h'],
  0, '#ece7da',
  10, '#f2c879',
  20, '#e8894a',
  40, '#c2453d',
  80, '#6a1f4e',
];

const buildingColour = (byHeight) => [
  'case',
  ['boolean', ['feature-state', 'hover'], false], HOVER_COLOUR,
  byHeight ? HEIGHT_RAMP : PLAIN_COLOUR,
];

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
      'fill-extrusion-color': buildingColour(false),
      'fill-extrusion-opacity': 0.92,
      'fill-extrusion-vertical-gradient': true,
    },
  };

  // Replace the basemap's own extrusions (heights guessed from OSM tags) with the
  // lidar ones. Its flat footprint layer stays, so buildings outside the lidar
  // dataset still show on the ground.
  const at = style.layers.findIndex((layer) => layer.id === 'building-3d');
  if (at >= 0) style.layers.splice(at, 1, lidarBuildings);
  else style.layers.push(lidarBuildings);

  return style;
}

function popupContent(p) {
  const root = document.createElement('div');
  root.className = 'building-popup';
  const title = document.createElement('h2');
  title.textContent = `${p.h.toFixed(1)} m tall`;
  const table = document.createElement('table');
  const rows = [
    ['Highest point', `${p.hmax.toFixed(1)} m`],
    ['Median roof height', `${p.h50.toFixed(1)} m`],
    ['Roof slope', `${p.slope}°`],
    ['Footprint', `${p.area.toLocaleString()} m²`],
    ['Lidar points', p.pts.toLocaleString()],
  ];
  for (const [label, value] of rows) {
    const tr = table.insertRow();
    tr.insertCell().textContent = label;
    tr.insertCell().textContent = value;
  }
  root.append(title, table);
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
  new maplibregl.Popup({ maxWidth: '260px' })
    .setLngLat(e.lngLat)
    .setDOMContent(popupContent(e.features[0].properties))
    .addTo(map);
});

const toggle = document.getElementById('colour-by-height');
toggle.addEventListener('change', () => {
  map.setPaintProperty('lidar-buildings', 'fill-extrusion-color', buildingColour(toggle.checked));
  document.getElementById('legend').hidden = !toggle.checked;
});
