// Switches for what is drawn. Each is a flag in the state.

const LAYERS = [{ flag: 'trees', label: 'Trees' }];

/** Fill `element` with a checkbox per layer, kept in step with the state. */
export function connectLayers(element, state) {
  const boxes = LAYERS.map(({ flag, label }) => {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.addEventListener('change', () => state.set({ [flag]: box.checked }));
    const row = document.createElement('label');
    row.append(box, label);
    element.append(row);
    return { flag, box };
  });
  const show = (next) => {
    for (const { flag, box } of boxes) box.checked = Boolean(next[flag]);
  };
  state.subscribe(show);
  show(state.get());
}
