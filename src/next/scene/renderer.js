// The WebGL renderer and the scene it draws. A frame is drawn only when
// something asks for one with invalidate(): while nothing changes, nothing runs.
import { NeutralToneMapping, Scene, WebGLRenderer } from 'three';

const MAX_PIXEL_RATIO = 2;

/**
 * `canvas` is the element to draw on; its size on the page is left to the
 * stylesheet and followed here. The size goes into `state.viewport`.
 */
export function createRenderer({ canvas, state }) {
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  // Leaves a colour as it is up to nearly full brightness and only then eases it
  // towards white, so what the legend shows is what is drawn (see sky.js).
  renderer.toneMapping = NeutralToneMapping;
  const scene = new Scene();
  // What picking draws in place of the scene: the same shapes, each in a colour
  // that says what it is (see picking.js). The parts of the scene fill it.
  const pickScene = new Scene();

  const steps = [];
  let camera = null;
  let pending = 0;
  let frames = 0;
  let drawn = { calls: 0, triangles: 0, shadows: false };

  function draw() {
    cancelAnimationFrame(pending);
    pending = 0;
    for (const step of steps) step();
    const shadows = renderer.shadowMap.enabled && renderer.shadowMap.needsUpdate;
    renderer.render(scene, camera);
    frames++;
    drawn = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, shadows };
  }

  function invalidate() {
    if (camera && !pending) pending = requestAnimationFrame(draw);
  }

  let size = '';
  function resize() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const ratio = Math.min(globalThis.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    if (!width || !height || size === `${width} ${height} ${ratio}`) return;
    size = `${width} ${height} ${ratio}`;
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    state.set({ viewport: { width, height } });
    // Resizing clears the canvas, so draw before the browser paints it.
    if (camera) draw();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  return {
    renderer,
    scene,
    pickScene,
    invalidate,
    /** Run `step()` at the start of every frame, before drawing. */
    beforeDraw: (step) => steps.push(step),
    /** Set the camera to draw from. Nothing is drawn before this. */
    setCamera(value) {
      camera = value;
      invalidate();
    },
    /** How many frames have been drawn. */
    frames: () => frames,
    /**
     * Draw calls and triangles of the last frame. `shadows` says whether the
     * shadow map was drawn again in it, which they then include.
     */
    drawn: () => drawn,
  };
}
