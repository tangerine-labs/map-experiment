// Which building is under the pointer. The buildings are drawn once more, each
// in a colour that says which it is, into a target of a single pixel: the one
// under the pointer. Tiles the pointer is not over are culled before they are
// drawn, so this costs a few draw calls and one pixel read, whatever is on screen.
import { WebGLRenderTarget } from 'three';

const CLICK_SLACK = 4; // pixels the pointer may move between press and release of a click

/**
 * Keeps `state.hover` (a building's id, or null) and calls `onSelect(hit)` on a
 * click, where `hit` is what the building scene's `resolve` gives, or null.
 * `buildings` is the building scene. Returns `at(x, y)`, the hit at a point of
 * the canvas in CSS pixels, and `lastTime()`, the milliseconds the last pick took.
 */
export function createPicking({ canvas, renderer, camera, buildings, state, onSelect }) {
  const target = new WebGLRenderTarget(1, 1);
  const pixel = new Uint8Array(4);
  let took = 0;

  function at(x, y) {
    const started = performance.now();
    const { width, height } = state.get().viewport;
    camera.setViewOffset(width, height, Math.floor(x), Math.floor(y), 1, 1);
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(buildings.pickScene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
    renderer.setRenderTarget(null);
    camera.clearViewOffset();
    took = performance.now() - started;
    return buildings.resolve(pixel);
  }

  const position = (event) => {
    const box = canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };

  const setHover = (id) => {
    if (id === state.get().hover) return;
    canvas.style.cursor = id === null ? '' : 'pointer';
    state.set({ hover: id });
  };

  // At most one pick per frame the browser shows, however often the pointer reports.
  let waiting = null;
  let scheduled = 0;
  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch' || event.buttons) return;
    waiting = position(event);
    scheduled ||= requestAnimationFrame(() => {
      scheduled = 0;
      setHover(at(...waiting)?.id ?? null);
    });
  });
  canvas.addEventListener('pointerleave', () => {
    cancelAnimationFrame(scheduled);
    scheduled = 0;
    setHover(null);
  });

  let pressed = null;
  canvas.addEventListener('pointerdown', (event) => {
    pressed = event.button === 0 ? position(event) : null;
  });
  canvas.addEventListener('pointerup', (event) => {
    if (!pressed || event.button !== 0) return;
    const [x, y] = position(event);
    const moved = Math.hypot(x - pressed[0], y - pressed[1]);
    pressed = null;
    if (moved <= CLICK_SLACK) onSelect(at(x, y));
  });

  return { at, lastTime: () => took };
}
