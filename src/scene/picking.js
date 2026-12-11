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
// in the colour of its depth (depthMaterial below): into the single pixel, or,
// for many places at once, the whole view into a small picture.
//
// A pixel is not read back at once: the graphics card is asked for it, and
// answers when it has drawn everything it was handed before. So every answer
// here is a promise. A frame of the scene is 10 ms of drawing, so the pointer is
// looked under before the frame is drawn, never after it in the same turn:
// then the wait is for the one pixel alone.
import { Color, DoubleSide, NoBlending, NodeMaterial, RenderTarget, WebGLCoordinateSystem } from 'three/webgpu';
import { cameraFar, cameraNear, positionView, vec4, viewZToPerspectiveDepth } from 'three/tsl';
import { unpackDepth } from '../geo/screen.js';
import { TREE_MARK } from './trees.js';

// Draws a shape in the colour of its depth: 0 at the camera's near plane and 1
// at the far one, as the depth buffer has it, written out over the four bytes
// of a pixel so that unpackDepth (geo/screen.js) can put it together again.
function depthMaterial() {
  const depth = viewZToPerspectiveDepth(positionView.z, cameraNear, cameraFar);
  const steps = depth.mul(16777216); // 24 bits in red, green and blue, and what is left over in alpha
  const whole = steps.floor();
  const red = whole.div(65536).floor();
  const rest = whole.sub(red.mul(65536));
  const green = rest.div(256).floor();
  const blue = rest.sub(green.mul(256));
  const material = new NodeMaterial();
  material.fragmentNode = depth.greaterThanEqual(1).select(vec4(1), vec4(red.div(255), green.div(255), blue.div(255), steps.sub(whole)));
  // Both sides, as the buildings are drawn: a few of the city model's walls are wound inwards.
  material.side = DoubleSide;
  material.fog = false;
  // A tree's twin is "transparent" (see trees.js), and this material is then
  // taken for that too: the bytes are still written as they are, and once.
  material.blending = NoBlending;
  material.forceSinglePass = true;
  return material;
}

const same = (a, b) => a === b || (a && b && a.kind === b.kind && a.id === b.id);

/**
 * Keeps `state.hover` ({ kind, id } or null). `buildings` is the building
 * scene, and `beforeDraw` the renderer's. Returns, the first three as promises,
 *
 *   at(x, y)       what a point of the canvas (CSS pixels) shows: { kind: 'tree',
 *                  id } with the tree's number, what the building scene's
 *                  `resolve` gives for a building, or null
 *   depthAt(x, y)  metres in front of the camera of what it shows, the ground
 *                  included; Infinity where there is nothing
 *   depths(scale)  the same for the whole view at once, from a picture `scale`
 *                  times smaller than the canvas: a function (x, y) -> metres
 *   lastTime()     the milliseconds the last at() took, from the asking to the answer
 *
 * What is asked in one turn is drawn in that turn, in the order asked, with the
 * camera as it stands then; only the answers come later.
 */
export function createPicking({ canvas, renderer, pickScene, camera, buildings, state, beforeDraw }) {
  const target = new RenderTarget(1, 1);
  const depthColours = depthMaterial();
  const clear = new Color();
  // Whether a picture read back has its bottom row first, as with WebGL, or its top row.
  const bottomFirst = renderer.coordinateSystem === WebGLCoordinateSystem;
  let picture = null; // the target for depths(), made when first asked for
  let took = 0;

  // Draw the pick scene into `into`: in its own colours, or in those of `material`.
  function draw(into, material) {
    const colour = renderer.getClearColor(clear).getHex();
    const alpha = renderer.getClearAlpha();
    // Nothing drawn reads as no building and no tree, or as the far end of the view.
    renderer.setClearColor(material ? 0xffffff : 0x000000, material ? 1 : 0);
    pickScene.overrideMaterial = material;
    renderer.setRenderTarget(into);
    renderer.render(pickScene, camera);
    renderer.setRenderTarget(null);
    pickScene.overrideMaterial = null;
    renderer.setClearColor(colour, alpha);
  }

  // Draw the one pixel at x, y and ask for it: a promise of its four bytes.
  function read(x, y, material) {
    const { width, height } = state.get().viewport;
    camera.setViewOffset(width, height, Math.floor(x), Math.floor(y), 1, 1);
    draw(target, material);
    const pixel = renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
    camera.clearViewOffset();
    return pixel;
  }

  async function at(x, y) {
    const started = performance.now();
    const pixel = await read(x, y, null);
    took = performance.now() - started;
    if (pixel[3] === TREE_MARK) return { kind: 'tree', id: pixel[0] + pixel[1] * 256 + pixel[2] * 65536 };
    return buildings.resolve(pixel);
  }

  async function depthAt(x, y) {
    const { near, far } = camera;
    return unpackDepth(...(await read(x, y, depthColours)), near, far);
  }

  async function depths(scale) {
    const { width, height } = state.get().viewport;
    const columns = Math.max(1, Math.round(width / scale));
    const rows = Math.max(1, Math.round(height / scale));
    if (!picture) picture = new RenderTarget(columns, rows);
    if (picture.width !== columns || picture.height !== rows) picture.setSize(columns, rows);
    draw(picture, depthColours);
    const { near, far } = camera;
    const bytes = await renderer.readRenderTargetPixelsAsync(picture, 0, 0, columns, rows);
    return (x, y) => {
      const column = Math.floor((x / width) * columns);
      const down = Math.floor((y / height) * rows);
      const row = bottomFirst ? rows - 1 - down : down;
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
  let asked = 0; // counts the looks, so that an answer overtaken by a later look is dropped
  const look = () => {
    cancelAnimationFrame(scheduled);
    scheduled = 0;
    if (!waiting) return;
    const [x, y] = waiting;
    waiting = null;
    const turn = ++asked;
    at(x, y)
      .then((hit) => turn === asked && setHover(hit))
      .catch((error) => console.error(error));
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
    asked++;
    setHover(null);
  });
  // A frame that is about to be drawn would make a pick after it wait for it.
  beforeDraw(look);

  return { at, depthAt, depths, lastTime: () => took };
}
