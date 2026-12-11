// What the details panel says of a building: its measured heights, what the
// registers say of it, and what its walls and roof are made of. Words only: the
// panel itself is ui/details.js.
import { ROOF, WALL, materialName } from '../materials.js';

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

/** The section (see ui/details.js) for a building. `p` is its row from a detail tile's list. */
export function buildingSection(p) {
  const metres = (value) => `${value.toFixed(1)} m`;
  const walls = materialName(WALL, p.wall);
  const roofing = materialName(ROOF, p.roofing);
  const notes = [];
  if (p.db != null) notes.push(`Noise is the modelled 2022 level at the most exposed of ${p.dw} dwelling${p.dw === 1 ? '' : 's'}.`);
  if (p.est) notes.push('Height estimated from the floor count: this building is not in the lidar survey.');
  return {
    kicker: null,
    title: p.name ?? `${p.h.toFixed(1)} m tall`,
    rows: [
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
    ].filter(Boolean),
    notes,
    link: { href: `https://www.openstreetmap.org/${p.osm[0] === 'w' ? 'way' : 'relation'}/${p.osm.slice(1)}`, text: 'View on OpenStreetMap' },
    secondary: false,
  };
}
