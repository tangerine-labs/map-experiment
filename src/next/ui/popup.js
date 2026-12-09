// The popup for what was clicked. `state.selection` is null or
//   { anchor: [x, y, z], sections: [{ kicker, title, rows, link, secondary }] }
// with the anchor in the scene's frame; the popup's tip stays on it. A section
// is a kicker line, a heading, a table of [label, value] rows and a link
// ({ href, text } or null); a `secondary` one is set off below the first. Like the
// labels, it is moved in update(), as part of drawing a frame.
import { toScreen } from '../geo/screen.js';

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function sectionNodes({ kicker, title, rows, link, secondary }) {
  const nodes = [element('p', secondary ? 'kicker section' : 'kicker', kicker), element(secondary ? 'h3' : 'h2', '', title)];
  if (rows.length) {
    const table = document.createElement('table');
    for (const [label, value] of rows) {
      const tr = table.insertRow();
      tr.insertCell().textContent = label;
      tr.insertCell().textContent = value;
    }
    nodes.push(table);
  }
  if (link) {
    const a = element('a', '', link.text);
    a.href = link.href;
    a.target = '_blank';
    a.rel = 'noopener';
    nodes.push(a);
  }
  return nodes;
}

/** `popup` is the element to fill and move; it is laid over the canvas. */
export function connectPopup(popup, state) {
  const content = element('div', 'popup-content');
  const close = element('button', 'popup-close', '×');
  close.type = 'button';
  close.title = 'Close';
  close.setAttribute('aria-label', close.title);
  close.addEventListener('click', () => state.set({ selection: null }));
  const box = element('div', 'popup-box');
  box.append(close, content);
  popup.replaceChildren(box, element('div', 'popup-tip'));
  popup.hidden = true;

  let selection = null;
  let placed = '';
  const at = [0, 0, 0];

  const show = (next) => {
    if (next.selection === selection) return;
    selection = next.selection;
    popup.hidden = !selection;
    // Out of sight until update() has put it in its place.
    popup.style.visibility = 'hidden';
    placed = '';
    content.replaceChildren(...(selection ? selection.sections.flatMap(sectionNodes) : []));
    content.scrollTop = 0;
  };
  state.subscribe(show);
  show(state.get());

  /** Move the popup for a view ({ matrix, width, height }, see geo/screen.js). */
  function update(view) {
    if (!selection) return;
    const seen = toScreen(view.matrix, view.width, view.height, ...selection.anchor, at);
    const place = seen ? `translate(${Math.round(at[0])}px, ${Math.round(at[1])}px) translate(-50%, -100%)` : '';
    if (place === placed) return;
    placed = place;
    popup.style.visibility = seen ? 'visible' : 'hidden';
    if (seen) popup.style.transform = place;
  }

  return { update };
}
