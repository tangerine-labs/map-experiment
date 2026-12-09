// The overlays from Copenhagen Municipality's open map layers: what each one is,
// how it is drawn, the switches in the panel and what a click on it shows.
// The data is built by scripts/build_overlays.py.

import { element, legendNodes, link, table } from './dom.js';

const FONT = ['Noto Sans Regular']; // one of the basemap's fonts

const TREE_KINDS = {
  street: ['Street tree', '#2f7d4f'],
  park: ['Park tree', '#7fb069'],
  private: ['Private tree', '#c9a227'],
  other: ['Not classified', '#8d99ae'],
};

// kind: 'area' and 'point' are GeoJSON files; 'citytrees' is vector tiles. `title` and `fields` ([property, label, format]) fill the popup.
const GROUPS = [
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
        id: 'localplans', kind: 'area', label: 'Local plans', colour: '#d1495b', fill: 0.12,
        fields: [['no', 'Plan number'], ['status', 'Status'], ['use', 'Use'], ['adopted', 'Adopted']],
        linkText: 'Open the plan document',
      },
    ],
  },
  {
    title: 'City inventory',
    items: [
      {
        id: 'citytrees', kind: 'citytrees', label: 'Municipal trees', minzoom: 14,
        legend: { categories: Object.values(TREE_KINDS) },
        title: (p) => p.name ?? 'Tree, species not recorded',
        fields: [['species', 'Species'], ['planted', 'Planted'], ['kind', 'Kind', (v) => TREE_KINDS[v][0]], ['place', 'Place']],
      },
      { id: 'bins', kind: 'point', label: 'Litter bins', colour: '#5c677d', minzoom: 13, title: (p) => p.type ?? 'Litter bin', fields: [['place', 'Place']] },
      { id: 'bikeracks', kind: 'point', label: 'Bike racks', colour: '#0077b6', minzoom: 13, title: () => 'Bike rack', fields: [['spaces', 'Spaces'], ['street', 'Street'], ['owner', 'Owner']] },
      { id: 'lights', kind: 'point', label: 'Street lights', colour: '#f4b400', minzoom: 14, title: () => 'Street light', fields: [['type', 'Mast'], ['installed', 'Installed']] },
      { id: 'chargers', kind: 'point', label: 'EV chargers', colour: '#2a9d8f', title: (p) => `${p.operator ?? 'EV'} charger`, fields: [['power', 'Type'], ['outlets', 'Outlets'], ['street', 'Street'], ['no', 'Number']] },
      { id: 'signals', kind: 'point', label: 'Traffic signals', colour: '#d62828', fields: [['type', 'Junction type']] },
      { id: 'toilets', kind: 'point', label: 'Public toilets', colour: '#7b2cbf', fields: [['addr', 'Address'], ['type', 'Type'], ['hours', 'Hours'], ['season', 'Season']] },
      { id: 'playgrounds', kind: 'point', label: 'Playgrounds', colour: '#f77f00', fields: [['addr', 'Address'], ['type', 'Type'], ['about', 'About']], linkText: 'On the municipality\'s site' },
      { id: 'dogs', kind: 'point', label: 'Dog areas', colour: '#a47148', fields: [['type', 'Type']] },
      { id: 'waterpoints', kind: 'point', label: 'Fountains and drinking water', colour: '#00b4d8', fields: [['type', 'Type', (v) => (v === 'Drikkepost' ? 'Drinking fountain' : 'Fountain')], ['place', 'Place']] },
      { id: 'monuments', kind: 'point', label: 'Monuments', colour: '#3d405b' },
      { id: 'recycling', kind: 'point', label: 'Recycling centres', colour: '#588157', fields: [['type', 'Type'], ['addr', 'Address']] },
    ],
  },
];

const pointRadius = ['interpolate', ['linear'], ['zoom'], 11, 2, 15, 4, 18, 7];
const pointPaint = (colour) => ({
  'circle-color': colour,
  'circle-radius': pointRadius,
  'circle-stroke-color': '#ffffff',
  'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 13, 0.5, 16, 1.5],
});

export function createOverlays(map, { tiles, files, panel, below }) {
  const items = GROUPS.flatMap((group) => group.items);
  const byLayer = new Map(); // id of a clickable layer -> its item
  const clickable = { point: [], area: [] };
  const added = new Map(); // item id -> ids of its layers, once it has been switched on

  const tileSource = (id, zooms) => ({
    type: 'vector',
    tiles: [`${tiles}/${id}/{z}/{x}/{y}.pbf`],
    minzoom: zooms[0],
    maxzoom: zooms[1],
  });

  // Add an item's source and layers. `click` says how its main layer takes part in
  // clicks: as a 'point' or an 'area'.
  async function add(item) {
    const layers = [];
    const layer = (spec, click, under) => {
      map.addLayer(spec, under ? below : undefined);
      layers.push(spec.id);
      if (click) {
        clickable[click].push(spec.id);
        byLayer.set(spec.id, item);
      }
    };
    const minzoom = item.minzoom ?? 0;

    if (item.kind === 'citytrees') {
      map.addSource(item.id, tileSource(item.id, [14, 14]));
      const colour = ['match', ['get', 'kind'], ...Object.entries(TREE_KINDS).flatMap(([kind, [, c]]) => [kind, c]), '#8d99ae'];
      layer({ id: item.id, type: 'circle', source: item.id, 'source-layer': item.id, minzoom, paint: pointPaint(colour) }, 'point');
    } else if (item.kind === 'point') {
      map.addSource(item.id, { type: 'geojson', data: `${files}/${item.id}.geojson` });
      layer({ id: item.id, type: 'circle', source: item.id, minzoom, paint: pointPaint(item.colour) }, 'point');
    } else {
      const data = await fetch(`${files}/${item.id}.geojson`).then((r) => r.json());
      map.addSource(item.id, { type: 'geojson', data });
      layer({
        id: `${item.id}-fill`, type: 'fill', source: item.id,
        paint: { 'fill-color': item.colour, 'fill-opacity': item.fill ?? 0.06 },
      }, 'area', true);
      layer({
        id: `${item.id}-line`, type: 'line', source: item.id,
        paint: { 'line-color': item.colour, 'line-width': 1.8 },
      });
      if (item.labels) {
        // One name per area, at the spot the build script picked for it.
        map.addSource(`${item.id}-names`, {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: data.features.map((f) => ({
              type: 'Feature',
              properties: { name: f.properties.name },
              geometry: { type: 'Point', coordinates: f.properties.at },
            })),
          },
        });
        layer({
          id: `${item.id}-names`, type: 'symbol', source: `${item.id}-names`,
          layout: { 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 12, 'text-max-width': 8 },
          paint: { 'text-color': item.colour, 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 },
        });
      }
    }
    return layers;
  }

  async function toggle(item, on) {
    if (!added.has(item.id)) added.set(item.id, add(item));
    for (const id of await added.get(item.id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  }

  // The panel: a collapsible group of switches per theme.
  const rows = [];
  for (const group of GROUPS) {
    const details = element('details', 'group');
    details.open = Boolean(group.open);
    details.append(element('summary', '', group.title));
    for (const item of group.items) {
      const row = element('div', 'overlay');
      const label = element('label');
      const input = element('input');
      input.type = 'checkbox';
      label.append(input, item.label);
      if (item.colour) {
        const dot = element('span', item.kind === 'area' ? 'dot outline' : 'dot');
        dot.style.color = item.colour;
        label.append(dot);
      }
      const hint = element('span', 'hint', 'zoom in to see');
      const legend = element('div', 'legend');
      legend.hidden = true;
      if (item.legend) legend.append(...legendNodes(item.legend));
      input.addEventListener('change', () => {
        legend.hidden = !input.checked || !item.legend;
        toggle(item, input.checked);
        updateHints();
      });
      row.append(label, hint, legend);
      details.append(row);
      rows.push({ item, input, hint });
    }
    panel.append(details);
  }

  function updateHints() {
    for (const { item, input, hint } of rows) hint.hidden = !(input.checked && map.getZoom() < (item.minzoom ?? 0));
  }
  map.on('zoom', updateHints);
  updateHints();

  // What a click on one of an overlay's features shows. `secondary` is for a
  // section below the popup's main subject.
  function overlayContent(feature, secondary = false) {
    const item = byLayer.get(feature.layer.id);
    const p = feature.properties;
    const nodes = [
      element('p', secondary ? 'kicker section' : 'kicker', item.label),
      element(secondary ? 'h3' : 'h2', '', item.title ? item.title(p) : (p.name ?? item.label)),
    ];
    const rows = (item.fields ?? [])
      .filter(([key]) => p[key] !== undefined)
      .map(([key, label, format]) => [label, format ? format(p[key]) : p[key]]);
    if (rows.length) nodes.push(table(rows));
    if (p.link && item.linkText) nodes.push(link(p.link, item.linkText));
    return nodes;
  }

  return { clickableLayers: (kind) => clickable[kind], overlayContent };
}
