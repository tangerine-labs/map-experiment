// The switches in the panel: a collapsible group per theme, with a switch for
// each overlay and one for the trees. Which overlays are on is `state.overlays`,
// and whether the trees are drawn `state.trees`; this keeps the switches and the
// state in step.
import { GROUPS, drawnAt } from '../data/overlays.js';
import { distanceToZoom } from '../geo/view.js';
import { element } from './dom.js';

// What is part of the scene rather than an overlay, by the group it is listed
// in: a flag in the state each, with a line that says what is drawn. The
// municipal trees stand where the overlay of them used to be listed; that one
// coloured them street, park or private, which is now in a tree's details.
const SCENE = { inventory: [{ flag: 'trees', label: 'Municipal trees', about: 'Greens by genus, not measured. Click a tree for its kind.' }] };

/** Fill `panel` with the switches. */
export function connectOverlayPanel(panel, state) {
  const rows = [];
  const flags = [];

  const switchRow = (text, onChange) => {
    const row = element('div', 'overlay');
    const label = element('label');
    const input = element('input');
    input.type = 'checkbox';
    input.addEventListener('change', () => onChange(input.checked));
    label.append(input, text);
    row.append(label);
    return { row, label, input };
  };

  for (const group of GROUPS) {
    const details = element('details', 'group');
    details.open = Boolean(group.open);
    details.append(element('summary', '', group.title));
    for (const { flag, label, about } of SCENE[group.id] ?? []) {
      const { row, input } = switchRow(label, (on) => state.set({ [flag]: on }));
      row.append(element('span', 'about', about));
      details.append(row);
      flags.push({ flag, input });
    }
    for (const item of group.items) {
      const { row, label, input } = switchRow(item.label, (on) => {
        const others = state.get().overlays.filter((id) => id !== item.id);
        state.set({ overlays: on ? [...others, item.id] : others });
      });
      const dot = element('span', item.kind === 'area' ? 'dot outline' : 'dot');
      dot.style.color = item.colour;
      label.append(dot);
      const hint = element('span', 'hint');
      hint.hidden = true;
      row.append(hint);
      details.append(row);
      rows.push({ item, input, hint, shown: '' });
    }
    panel.append(details);
  }

  const show = (next) => {
    const { overlays, overlayErrors, camera, viewport } = next;
    for (const { flag, input } of flags) input.checked = Boolean(next[flag]);
    const zoom = distanceToZoom(camera.distance, camera.lat, viewport.height);
    for (const row of rows) {
      const on = overlays.includes(row.item.id);
      const text = !on ? '' : overlayErrors[row.item.id] ? 'could not be loaded' : drawnAt(row.item, zoom) ? '' : 'zoom in to see';
      if (row.input.checked !== on) row.input.checked = on;
      if (row.shown === text) continue;
      row.shown = text;
      row.hint.textContent = text;
      row.hint.hidden = !text;
    }
  };
  state.subscribe(show);
  show(state.get());
}
