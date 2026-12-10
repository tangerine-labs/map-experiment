// A scale bar: a round distance, drawn at its length on the ground at the
// centre of the view.
import { metresPerPixel } from '../geo/view.js';

const MAX_WIDTH = 120; // pixels

/** The largest of 1, 2, 5, 10, 20, 50, ... that is at most `metres`. */
function roundDown(metres) {
  const power = 10 ** Math.floor(Math.log10(metres));
  return power * [5, 2, 1].find((step) => step * power <= metres);
}

export function connectScale(element, state) {
  let shown = '';
  const show = ({ camera, viewport }) => {
    const perPixel = metresPerPixel(camera.distance, viewport.height);
    const metres = roundDown(MAX_WIDTH * perPixel);
    const text = metres >= 1000 ? `${metres / 1000} km` : `${metres} m`;
    const width = `${Math.round(metres / perPixel)}px`;
    if (shown === text + width) return;
    shown = text + width;
    element.textContent = text;
    element.style.width = width;
  };
  state.subscribe(show);
  show(state.get());
}
