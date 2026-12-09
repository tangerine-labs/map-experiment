// The details of the tree that was clicked: the fields and words of the legacy
// viewer's popup for a municipal tree, and its height and crown width where the
// lidar measured them.
import { element, table } from './dom.js';

const KINDS = { street: 'Street tree', park: 'Park tree', private: 'Private tree', other: 'Not classified' };

/** The page elements that describe a tree. `tree` is what describeTree (data/trees.js) gives. */
export function treeContent(tree) {
  const metres = (value) => `${value.toFixed(1)} m`;
  const nodes = [
    element('p', 'kicker', 'Municipal tree'),
    element('h2', '', tree.name ?? 'Tree, species not recorded'),
    table([
      tree.species && ['Species', tree.species],
      tree.planted && ['Planted', tree.planted],
      tree.kind && ['Kind', KINDS[tree.kind] ?? tree.kind],
      tree.place && ['Place', tree.place],
      tree.height != null && ['Height', metres(tree.height)],
      tree.crown != null && ['Crown width', metres(tree.crown)],
    ]),
  ];
  nodes.push(
    element(
      'p',
      'note',
      tree.height != null
        ? 'Height and crown measured in the lidar survey, flown in spring before the leaves were out.'
        : 'Not in the lidar survey: planted after it, or too thin to show. Drawn as a newly planted tree.',
    ),
  );
  return nodes;
}

/**
 * Show the selected tree in `panel`, which is hidden while there is none.
 * `describe(id)` gives what is known of a tree, or null while the trees are
 * still on their way.
 */
export function connectTree(panel, state, describe) {
  const close = element('button', 'close', '×');
  close.type = 'button';
  close.title = 'Close';
  close.setAttribute('aria-label', close.title);
  close.addEventListener('click', () => state.set({ selected: null }));

  let shown = null;
  const show = ({ selected }) => {
    if (selected === shown) return;
    shown = selected;
    const tree = selected?.kind === 'tree' ? describe(selected.id) : null;
    panel.hidden = !tree;
    panel.replaceChildren(...(tree ? [close, ...treeContent(tree)] : []));
  };
  state.subscribe(show);
  show(state.get());
}
