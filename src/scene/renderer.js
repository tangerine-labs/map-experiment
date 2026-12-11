// The WebGPU renderer and the scene it draws. A frame is drawn only when
// something asks for one with invalidate(): while nothing changes, nothing runs.
import { LinearSRGBColorSpace, NoToneMapping, Scene, WebGPURenderer } from 'three/webgpu';

const MAX_PIXEL_RATIO = 2;

/**
 * `canvas` is the element to draw on; its size on the page is left to the
 * stylesheet and followed here. The size goes into `state.viewport`. Returns a
 * promise: the graphics card is asked for first.
 */
export async function createRenderer({ canvas, state }) {
  const renderer = new WebGPURenderer({ canvas, antialias: true, alpha: false });
  // The renderer does nothing to the colours it is handed: every material tone
  // maps and converts its own (see output.js). So the scene is drawn straight
  // onto the canvas, with no picture in between.
  renderer.toneMapping = NoToneMapping;
  renderer.outputColorSpace = LinearSRGBColorSpace;
  // The counts of a frame are started by hand in draw(): they then hold the
  // shadow map's draw calls too, and not those of a pick between two frames.
  renderer.info.autoReset = false;
  await renderer.init();

  const scene = new Scene();
  // What picking draws in place of the scene: the same shapes, each in a colour
  // that says what it is (see picking.js). The parts of the scene fill it.
  const pickScene = new Scene();
  // The sun, once there is one (see sky.js): whether its shadow map is drawn in a frame.
  let sunlight = null;

  const steps = [];
  let camera = null;
  let pending = 0;
  let frames = 0;
  let drawn = { calls: 0, triangles: 0, shadows: false };

  function draw() {
    cancelAnimationFrame(pending);
    pending = 0;
    for (const step of steps) step();
    const shadows = Boolean(sunlight?.castShadow && sunlight.shadow.needsUpdate);
    renderer.info.reset();
    renderer.render(scene, camera);
    frames++;
    drawn = { calls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles, shadows };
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

  const { backend } = renderer;
  return {
    renderer,
    scene,
    pickScene,
    invalidate,
    /** What the graphics card can do: samples along the line of sight of a texture, and texels along a texture's side. */
    limits: {
      anisotropy: renderer.getMaxAnisotropy(),
      textureSize: backend.device ? backend.device.limits.maxTextureDimension2D : backend.gl.getParameter(backend.gl.MAX_TEXTURE_SIZE),
    },
    /** Run `step()` at the start of every frame, before drawing. */
    beforeDraw: (step) => steps.push(step),
    /** Set the camera to draw from. Nothing is drawn before this. */
    setCamera(value) {
      camera = value;
      invalidate();
    },
    /** Name the light whose shadow map drawn() reports on. */
    setSun(light) {
      sunlight = light;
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
