// The panel of overlay switches: a collapsible group per theme. Which overlays
// are on is `state.overlays`; this keeps the switches and the state in step.
import { GROUPS, drawnAt } from '../data/overlays.js';
import { distanceToZoom } from '../geo/view.js';

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** Fill `panel` with the switches. */
export function connectOverlayPanel(panel, state) {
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
      const dot = element('span', item.kind === 'area' ? 'dot outline' : 'dot');
      dot.style.color = item.colour;
      label.append(input, item.label, dot);
      const hint = element('span', 'hint');
      hint.hidden = true;
      input.addEventListener('change', () => {
        const others = state.get().overlays.filter((id) => id !== item.id);
        state.set({ overlays: input.checked ? [...others, item.id] : others });
      });
      row.append(label, hint);
      details.append(row);
      rows.push({ item, input, hint, shown: '' });
    }
    panel.append(details);
  }

  const show = ({ overlays, overlayErrors, camera, viewport }) => {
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
