// What is under the pointer, and how far away it is. The scene's twin, the pick
// scene, holds the same shapes as the scene: the ground, the buildings and the
// trees. It is drawn in one of two ways.
//
// To find out what a pixel shows, it is drawn into a target of a single pixel,
// the one asked about: a building or a tree in a colour that says which it is,
// and the ground in the colour that means nothing, so what stands behind a rise
// in the ground is not found through it. Tiles the pixel is not on are culled
// before they are drawn, so this costs a few draw calls and one pixel read,
// whatever is on screen.
//
// To find out how far away what a pixel shows is, it is drawn with every shape
// in the colour of its depth (three's own depth material): into the single
// pixel, or, for many places at once, the whole view into a small picture.
//
// Reading a pixel back waits until the graphics card has drawn everything it
// was handed before. A frame of the scene is 10 ms of that, so the pointer is
// looked under before the frame is drawn, never after it in the same turn:
// then the wait is for the one pixel alone.
import { Color, DoubleSide, MeshDepthMaterial, RGBADepthPacking, WebGLRenderTarget } from 'three';
import { unpackDepth } from '../geo/screen.js';
import { TREE_MARK } from './trees.js';

const same = (a, b) => a === b || (a && b && a.kind === b.kind && a.id === b.id);

/**
 * Keeps `state.hover` ({ kind, id } or null). `buildings` is the building
 * scene, and `beforeDraw` the renderer's. Returns
 *
 *   at(x, y)       what a point of the canvas (CSS pixels) shows: { kind: 'tree',
 *                  id } with the tree's number, what the building scene's
 *                  `resolve` gives for a building, or null
 *   depthAt(x, y)  metres in front of the camera of what it shows, the ground
 *                  included; Infinity where there is nothing
 *   depths(scale)  the same for the whole view at once, from a picture `scale`
 *                  times smaller than the canvas: a function (x, y) -> metres
 *   lastTime()     the milliseconds the last at() took
 */
export function createPicking({ canvas, renderer, pickScene, camera, buildings, state, beforeDraw }) {
  const target = new WebGLRenderTarget(1, 1);
  const pixel = new Uint8Array(4);
  // Both sides, as the buildings are drawn: a few of the city model's walls are wound inwards.
  const depthMaterial = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
  const clear = new Color();
  let picture = null; // the target for depths(), made when first asked for
  let bytes = new Uint8Array(0);
  let took = 0;

  // Draw the pick scene into `into`: in its own colours, or in those of `material`.
  function draw(into, material) {
    const colour = renderer.getClearColor(clear).getHex();
    const alpha = renderer.getClearAlpha();
    // Nothing drawn reads as no building and no tree, or as the far end of the view.
    renderer.setClearColor(material ? 0xffffff : 0x000000, material ? 1 : 0);
    pickScene.overrideMaterial = material;
    renderer.setRenderTarget(into);
    renderer.clear();
    renderer.render(pickScene, camera);
    renderer.setRenderTarget(null);
    pickScene.overrideMaterial = null;
    renderer.setClearColor(colour, alpha);
  }

  function read(x, y, material) {
    const { width, height } = state.get().viewport;
    camera.setViewOffset(width, height, Math.floor(x), Math.floor(y), 1, 1);
    draw(target, material);
    renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
    camera.clearViewOffset();
    return pixel;
  }

  function at(x, y) {
    const started = performance.now();
    read(x, y, null);
    took = performance.now() - started;
    if (pixel[3] === TREE_MARK) return { kind: 'tree', id: pixel[0] + pixel[1] * 256 + pixel[2] * 65536 };
    return buildings.resolve(pixel);
  }

  function depthAt(x, y) {
    read(x, y, depthMaterial);
    return unpackDepth(...pixel, camera.near, camera.far);
  }

  function depths(scale) {
    const { width, height } = state.get().viewport;
    const columns = Math.max(1, Math.round(width / scale));
    const rows = Math.max(1, Math.round(height / scale));
    if (!picture) picture = new WebGLRenderTarget(columns, rows);
    if (picture.width !== columns || picture.height !== rows) picture.setSize(columns, rows);
    if (bytes.length !== columns * rows * 4) bytes = new Uint8Array(columns * rows * 4);
    draw(picture, depthMaterial);
    renderer.readRenderTargetPixels(picture, 0, 0, columns, rows, bytes);
    const { near, far } = camera;
    return (x, y) => {
      const column = Math.floor((x / width) * columns);
      const row = rows - 1 - Math.floor((y / height) * rows); // the picture's first row is the bottom one
      if (column < 0 || row < 0 || column >= columns || row >= rows) return Infinity;
      const i = (row * columns + column) * 4;
      return unpackDepth(bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3], near, far);
    };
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
  let waiting = null; // where the pointer was last reported, until it has been looked under
  let scheduled = 0;
  const look = () => {
    cancelAnimationFrame(scheduled);
    scheduled = 0;
    if (!waiting) return;
    const [x, y] = waiting;
    waiting = null;
    setHover(at(x, y));
  };
  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch' || event.buttons) return;
    waiting = position(event);
    scheduled ||= requestAnimationFrame(look);
  });
  canvas.addEventListener('pointerleave', () => {
    cancelAnimationFrame(scheduled);
    scheduled = 0;
    waiting = null;
    setHover(null);
  });
  // A frame that is about to be drawn would make a pick after it wait for it.
  beforeDraw(look);

  return { at, depthAt, depths, lastTime: () => took };
}
