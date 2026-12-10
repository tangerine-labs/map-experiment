// The details of what was clicked: one panel for a building, a tree, a dot of
// an overlay and the areas around them. `state.selection` is null or has
//   sections: [{ kicker, title, rows, link, notes, secondary }]
// A section is a kicker line (or null), a heading, a table of [label, value]
// rows, small print (`notes`, a list of sentences, or none) and a link
// ({ href, text } or null). The first section is the thing itself; a
// `secondary` one, an area it lies in, is set off below it.
//
// The panel has a fixed place on the page: to the right on a wide screen, along
// the bottom on a narrow one. It never leaves the viewport and nothing has to
// be moved as the view moves.
import { element, link, table } from './dom.js';

function sectionNodes({ kicker, title, rows, link: target, notes = [], secondary }) {
  const nodes = [];
  if (kicker) nodes.push(element('p', 'kicker', kicker));
  nodes.push(element(secondary ? 'h3' : 'h2', '', title));
  if (rows.length) nodes.push(table(rows));
  nodes.push(...notes.map((text) => element('p', 'note', text)));
  if (target) nodes.push(link(target.href, target.text));
  const section = element('section', secondary ? 'secondary' : '');
  section.append(...nodes);
  return section;
}

/** Show the selection in `panel`, which is hidden while there is nothing to show. */
export function connectDetails(panel, state) {
  const content = element('div', 'details-content');
  const close = element('button', 'close', '×');
  close.type = 'button';
  close.title = 'Close';
  close.setAttribute('aria-label', close.title);
  close.addEventListener('click', () => state.set({ selection: null }));
  panel.replaceChildren(close, content);

  let sections = null;
  const show = ({ selection }) => {
    const next = selection?.sections ?? null;
    if (next === sections) return;
    sections = next;
    // A building's details may still be on their way; the panel opens when they are here.
    panel.hidden = !sections?.length;
    content.replaceChildren(...(sections ?? []).map(sectionNodes));
    content.scrollTop = 0;
  };
  state.subscribe(show);
  show(state.get());

  addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.get().selection) state.set({ selection: null });
  });
}
