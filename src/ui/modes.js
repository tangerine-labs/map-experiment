// The menu of colour modes and the legend of the one chosen. Keeps `state.mode`.
// By night the legend says that its colours are the day's.
import { MODE_LIST, legend } from '../modes.js';
import { element } from './dom.js';

const NIGHT_NOTE = 'By night the buildings are drawn darker than these colours.';

function swatchRow([label, colour]) {
  const row = element('div', 'key');
  const swatch = element('span', 'swatch');
  swatch.style.background = colour;
  row.append(swatch, label);
  return row;
}

// A ramp with its ticks, then lists of swatches.
function legendNodes({ ramp, sections }) {
  const nodes = [];
  if (ramp) {
    const bar = element('div', 'ramp');
    bar.style.background = `linear-gradient(to right, ${ramp.colours.join(', ')})`;
    const ticks = element('div', 'ticks');
    ticks.append(...ramp.ticks.map((text) => element('span', '', text)));
    nodes.push(bar, ticks);
  }
  for (const { title, rows } of sections) {
    if (title) nodes.push(element('div', 'legend-title', title));
    nodes.push(...rows.map(swatchRow));
  }
  return nodes;
}

/** `select` becomes the menu and `legendElement` shows the chosen mode's legend. */
export function connectModes(select, legendElement, state) {
  select.replaceChildren(
    ...MODE_LIST.map(({ id, label }) => {
      const option = element('option', '', label);
      option.value = id;
      return option;
    }),
  );
  select.addEventListener('change', () => state.set({ mode: select.value }));

  let shown = null;
  let dark = null;
  const show = ({ mode, night }) => {
    if (mode === shown && Boolean(night) === dark) return;
    shown = mode;
    dark = Boolean(night);
    select.value = mode;
    const spec = legend(mode);
    legendElement.hidden = !spec;
    legendElement.replaceChildren(...(spec ? legendNodes(spec) : []), ...(spec && dark ? [element('div', 'legend-note', NIGHT_NOTE)] : []));
  };
  state.subscribe(show);
  show(state.get());
}
