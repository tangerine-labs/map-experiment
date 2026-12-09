// What is under the pointer: a building, a tree or neither. The scene's twin,
// the pick scene, is drawn into a target of a single pixel: the one under the
// pointer. In it a building or a tree has a colour that says which it is, and
// the ground the colour that means nothing, so what stands behind a rise in the
// ground is not found through it. Tiles the pointer is not over are culled
// before they are drawn, so this costs a few draw calls and one pixel read,
// whatever is on screen.
import { WebGLRenderTarget } from 'three';
import { TREE_MARK } from './trees.js';

const CLICK_SLACK = 4; // pixels the pointer may move between press and release of a click

const same = (a, b) => a === b || (a && b && a.kind === b.kind && a.id === b.id);

/**
 * Keeps `state.hover` ({ kind, id } or null) and calls `onSelect(hit)` on a
 * click. A hit is { kind: 'tree', id } with the tree's number, what the building
 * scene's `resolve` gives for a building, or null. `buildings` is the building
 * scene. Returns `at(x, y)`, the hit at a point of the canvas in CSS pixels, and
 * `lastTime()`, the milliseconds the last pick took.
 */
export function createPicking({ canvas, renderer, pickScene, camera, buildings, state, onSelect }) {
  const target = new WebGLRenderTarget(1, 1);
  const pixel = new Uint8Array(4);
  let took = 0;

  function at(x, y) {
    const started = performance.now();
    const { width, height } = state.get().viewport;
    camera.setViewOffset(width, height, Math.floor(x), Math.floor(y), 1, 1);
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(pickScene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
    renderer.setRenderTarget(null);
    camera.clearViewOffset();
    took = performance.now() - started;
    if (pixel[3] === TREE_MARK) return { kind: 'tree', id: pixel[0] + pixel[1] * 256 + pixel[2] * 65536 };
    return buildings.resolve(pixel);
  }

  const position = (event) => {
    const box = canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };

  const setHover = (hit) => {
    if (same(hit, state.get().hover)) return;
    canvas.style.cursor = hit === null ? '' : 'pointer';
    state.set({ hover: hit && { kind: hit.kind, id: hit.id } });
  };

  // At most one pick per frame the browser shows, however often the pointer reports.
  let waiting = null;
  let scheduled = 0;
  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch' || event.buttons) return;
    waiting = position(event);
    scheduled ||= requestAnimationFrame(() => {
      scheduled = 0;
      setHover(at(...waiting));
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
