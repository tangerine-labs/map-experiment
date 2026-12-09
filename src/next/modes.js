// The ways buildings can be coloured, as data and pure functions: what a mode is
// called, its legend, and the colour it gives a building's walls and roofs from
// the building's properties. The modes, breaks, palettes and legend words are
// those of the legacy viewer (src/main.js), plus "material".
//
// Properties are a building's row in its tile's list (data/buildings.js): h,
// year, save, listed, db, green, rm, wall, roofing; null where unknown.
import { ROOF, ROOF_MATERIALS, WALL_MATERIALS, materialOf } from './materials.js';

/** The properties the modes read. */
export const PROPERTIES = ['h', 'year', 'save', 'listed', 'db', 'green', 'rm', 'wall', 'roofing'];

export const UNKNOWN_COLOUR = '#c4c4c4';
export const HIGHLIGHT_COLOUR = '#4b8bd6'; // the building under the pointer, and the one clicked

const PLAIN_COLOUR = '#e2dfd9'; // hsl(35, 14%, 87%)
const PLAIN_ROOF_COLOUR = '#c5aba0'; // hsl(18, 24%, 70%), so roofs read against the walls

const LISTED_COLOUR = '#5b2a86';
const SAVE_COLOURS = ['#c2453d', '#f0a35e', '#f3e3a9']; // high, medium, low preservation value
const GREEN_ROOF_COLOUR = '#3a9d5d';
const ROOF_TREATMENT_COLOURS = ['#264653', '#8d99ae', '#2a9d8f', '#e76f51']; // model, flat, inset, measured

/** [red, green, blue], 0 to 255, of a colour written #rrggbb. */
export function rgb(hex) {
  const value = parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

/**
 * The colour at `value` on a ramp of [value, colour] stops: blended between the
 * stops on either side, channel by channel as the legacy viewer does, and the end
 * colours beyond them.
 */
export function ramp(stops, value) {
  if (value <= stops[0][0]) return rgb(stops[0][1]);
  for (let i = 1; i < stops.length; i++) {
    if (value > stops[i][0]) continue;
    const t = (value - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
    const from = rgb(stops[i - 1][1]);
    const to = rgb(stops[i][1]);
    return from.map((channel, c) => channel + (to[c] - channel) * t);
  }
  return rgb(stops.at(-1)[1]);
}

// A mode with `stops` is a ramp over one property, which the legend draws evenly
// spaced with `tick` naming each stop. A mode with `categories` ([label, colour]
// pairs) or `sections` of them brings its own `colour(properties, kind)`.
// `unknown` is the legend text for buildings without a value.
const MODES = {
  plain: {
    label: 'Nothing',
    colour: (p, kind) => (kind === ROOF ? PLAIN_ROOF_COLOUR : PLAIN_COLOUR),
  },
  height: {
    label: 'Height',
    property: 'h',
    stops: [[0, '#ece7da'], [10, '#f2c879'], [20, '#e8894a'], [40, '#c2453d'], [80, '#6a1f4e']],
    tick: (value, last) => (last ? `${value}+` : value === 0 ? '0 m' : `${value}`),
  },
  year: {
    label: 'Year built',
    property: 'year',
    stops: [[1700, '#3b0f70'], [1850, '#8c2981'], [1900, '#de4968'], [1940, '#fe9f6d'], [1975, '#fde8a5'], [2020, '#58b8a8']],
    tick: (value, last, first) => (first ? `≤${value}` : `${value}`),
    unknown: 'Year not recorded',
  },
  heritage: {
    label: 'Preservation value',
    categories: [
      ['Listed', LISTED_COLOUR],
      ['High preservation value (1–3)', SAVE_COLOURS[0]],
      ['Medium (4–6)', SAVE_COLOURS[1]],
      ['Low (7–9)', SAVE_COLOURS[2]],
    ],
    colour: (p) => (p.listed ? LISTED_COLOUR : p.save != null ? SAVE_COLOURS[p.save < 4 ? 0 : p.save < 7 ? 1 : 2] : UNKNOWN_COLOUR),
    unknown: 'Not assessed, or outside Copenhagen Municipality',
  },
  noise: {
    label: 'Road noise',
    property: 'db',
    stops: [[45, '#3f8f5b'], [55, '#b8d46b'], [60, '#f7d154'], [65, '#f08a4b'], [70, '#d1495b'], [75, '#6a1f4e']],
    tick: (value, last, first) => (first ? `≤${value}` : last ? `${value}+ dB` : `${value}`),
    unknown: 'No dwellings, or outside Copenhagen Municipality',
  },
  green: {
    label: 'Green roofs',
    categories: [['Green roof', GREEN_ROOF_COLOUR]],
    colour: (p) => (p.green ? GREEN_ROOF_COLOUR : UNKNOWN_COLOUR),
    unknown: 'No green roof registered',
  },
  roof: {
    label: 'Roof treatment',
    categories: [
      ['Whole building from the 2011 city model', ROOF_TREATMENT_COLOURS[0]],
      ['Flat: one block', ROOF_TREATMENT_COLOURS[1]],
      ['Pitched: footprint shrunk to the measured areas', ROOF_TREATMENT_COLOURS[2]],
      ['Irregular: measured shape, tidied', ROOF_TREATMENT_COLOURS[3]],
    ],
    colour: (p) => ROOF_TREATMENT_COLOURS[p.rm] ?? UNKNOWN_COLOUR,
    unknown: 'No roof detail: low or small building',
  },
  material: {
    label: 'Wall and roof material',
    sections: [
      ['Walls', materialCategories(WALL_MATERIALS)],
      ['Roofs', materialCategories(ROOF_MATERIALS)],
    ],
    colour: (p, kind) => materialOf(kind, kind === ROOF ? p.roofing : p.wall)?.colour ?? UNKNOWN_COLOUR,
    unknown: 'Other, none, or not in the register',
  },
};

// One legend row per shade: the two kinds of fibre cement share theirs.
function materialCategories(table) {
  const rows = new Map();
  for (const { name, group, colour } of Object.values(table)) rows.set(group ?? name, colour);
  return [...rows];
}

/** The modes in menu order, as { id, label }. */
export const MODE_LIST = Object.entries(MODES).map(([id, { label }]) => ({ id, label }));

export const DEFAULT_MODE = 'plain';

/**
 * What `mode` colours a building's walls (`kind` 0) or roofs (1), as [red, green,
 * blue] from 0 to 255.
 */
export function buildingColour(mode, properties, kind) {
  const spec = MODES[mode];
  if (spec.colour) return rgb(spec.colour(properties, kind));
  const value = properties[spec.property];
  return value == null ? rgb(UNKNOWN_COLOUR) : ramp(spec.stops, value);
}

/**
 * The legend of a mode, or null where there is nothing to explain:
 *   ramp      { colours, ticks }: the stops' colours and the words under them
 *   sections  [{ title, rows }], each row a [label, colour]; title may be null
 */
export function legend(mode) {
  const spec = MODES[mode];
  if (!spec.stops && !spec.categories && !spec.sections) return null;
  const sections = (spec.sections ?? (spec.categories ? [[null, spec.categories]] : [])).map(([title, rows]) => ({ title, rows }));
  if (spec.unknown) sections.push({ title: null, rows: [[spec.unknown, UNKNOWN_COLOUR]] });
  const last = spec.stops?.length - 1;
  return {
    ramp: spec.stops ? { colours: spec.stops.map(([, colour]) => colour), ticks: spec.stops.map(([value], i) => spec.tick(value, i === last, i === 0)) } : null,
    sections,
  };
}
