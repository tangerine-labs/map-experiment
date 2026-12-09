// The details of the building that was clicked, `state.selected`: the same
// fields and words as the legacy viewer's popup, and what the register says its
// walls and roof are made of.
import { ROOF, WALL, materialName } from '../materials.js';
import { element, link, table } from './dom.js';

// BBR use codes, grouped by their first digit.
const USE_GROUPS = {
  1: 'Housing',
  2: 'Industry, farming and utilities',
  3: 'Offices, shops and transport',
  4: 'Culture, education and health',
  5: 'Leisure',
  9: 'Garage or outbuilding',
};

const SAVE_WORDS = ['high', 'high', 'high', 'medium', 'medium', 'medium', 'low', 'low', 'low'];

/** The page elements that describe a building. `p` is its row from a detail tile's list. */
export function buildingContent(p) {
  const metres = (value) => `${value.toFixed(1)} m`;
  const walls = materialName(WALL, p.wall);
  const roofing = materialName(ROOF, p.roofing);
  const nodes = [
    element('h2', '', p.name ?? `${p.h.toFixed(1)} m tall`),
    table([
      p.name && ['Height', metres(p.h)],
      p.hmax != null && ['Highest roof point', metres(p.hmax)],
      p.h50 != null && ['Median roof height', metres(p.h50)],
      ['Built', p.year ?? 'not recorded'],
      p.floors != null && ['Floors', p.floors],
      p.use != null && ['Use', USE_GROUPS[Math.floor(p.use / 100)] ?? `code ${p.use}`],
      walls && ['Wall material', walls],
      roofing && ['Roof material', roofing],
      p.architect && ['Architect', p.architect],
      ['Footprint', `${p.area.toLocaleString()} m²`],
      p.listed && ['Protection', 'Listed building'],
      p.save != null && ['Preservation value', `${p.save} of 9 (${SAVE_WORDS[p.save - 1]})`],
      p.green && ['Roof', 'Green roof'],
      p.db != null && ['Road noise, day', `${p.db.toFixed(0)} dB`],
      p.dbn != null && ['Road noise, night', `${p.dbn.toFixed(0)} dB`],
    ]),
  ];
  if (p.db != null) {
    nodes.push(element('p', 'note', `Noise is the modelled 2022 level at the most exposed of ${p.dw} dwelling${p.dw === 1 ? '' : 's'}.`));
  }
  if (p.est) {
    nodes.push(element('p', 'note', 'Height estimated from the floor count: this building is not in the lidar survey.'));
  }
  nodes.push(link(`https://www.openstreetmap.org/${p.osm[0] === 'w' ? 'way' : 'relation'}/${p.osm.slice(1)}`, 'View on OpenStreetMap'));
  return nodes;
}

/** Show the selected building in `panel`, which is hidden while there is none. */
export function connectBuilding(panel, state) {
  const close = element('button', 'close', '×');
  close.type = 'button';
  close.title = 'Close';
  close.setAttribute('aria-label', close.title);
  close.addEventListener('click', () => state.set({ selected: null }));

  let shown = null;
  const show = ({ selected }) => {
    if (selected === shown) return;
    shown = selected;
    // The details may still be on their way; the panel opens when they are here.
    const properties = selected?.kind === 'building' ? selected.properties : null;
    panel.hidden = !properties;
    panel.replaceChildren(...(properties ? [close, ...buildingContent(properties)] : []));
  };
  state.subscribe(show);
  show(state.get());
}
