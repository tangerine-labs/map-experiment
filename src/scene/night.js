// Day and night. Follows `state.night` and changes the light of the whole scene
// with it: the sky, the sun or the moonlight and the haze (sky.js), the tint of
// the ground's picture (terrain.js) and of the trees, all from one preset of
// geo/light.js. At night it also draws the light of the street lamps
// (lamps.js), which are asked for the first time night falls and not before.
//
// A change is made once, when the flag changes, and asks for one frame. Nothing
// here runs between frames.
import { PRESETS } from '../geo/light.js';
import { createLampScene } from './lamps.js';

/**
 * `sky`, `ground` and `camera` are the scene's parts of those names, `terrain`
 * is the loaded ground of data/terrain.js, `trees()` returns the tree scene once
 * there is one, and `loadLamps()` returns a promise of the lamps (data/lamps.js).
 * `beforeDraw` and `invalidate` are the renderer's. Returns
 *
 *   ready()  whether everything the current light needs has arrived
 *   stats()  the light now, what the last change took, and what the lamps draw
 */
export function createNight({ scene, state, frame, sky, ground, terrain, camera, trees = () => null, loadLamps, invalidate, beforeDraw }) {
  let on = false;
  let lamps = null;
  let asked = false;
  let failed = false;
  let dressed = null; // the tree scene whose colours are set for the light now
  let lastChange = 0; // milliseconds
  let lampsTook = 0;

  function dressTrees() {
    const forest = trees();
    if (!forest || forest === dressed?.forest && dressed.on === on) return;
    forest.material.color.setRGB(...PRESETS[on ? 'night' : 'day'].trees);
    dressed = { forest, on };
  }

  async function fetchLamps() {
    asked = true;
    try {
      const started = performance.now();
      const table = await loadLamps();
      const built = performance.now();
      lamps = createLampScene({ scene, frame, lamps: table, heightAt: terrain.heightAt, squareAt: terrain.tiling.squareAt, invalidate });
      lampsTook = { fetch: built - started, build: performance.now() - built, measured: table.measured };
      lamps.show(on);
    } catch (error) {
      failed = true;
      console.error(error);
    }
  }

  function set(next) {
    if (next === on) return;
    const started = performance.now();
    on = next;
    const preset = PRESETS[on ? 'night' : 'day'];
    sky.setPreset(on ? 'night' : 'day');
    ground.setTint(preset.ground, preset.groundContrast);
    dressTrees();
    lamps?.show(on);
    if (on && !asked) fetchLamps();
    lastChange = performance.now() - started;
    invalidate();
  }

  ground.onChange((kx, ky) => lamps?.settle(kx, ky));
  beforeDraw(() => {
    dressTrees(); // the trees arrive after the first frame
    const { camera: view, viewport } = state.get();
    lamps?.step(view, viewport, camera);
  });
  state.subscribe(({ night }) => set(Boolean(night)));
  set(Boolean(state.get().night));

  return {
    ready: () => !on || lamps !== null || failed,
    stats: () => ({ night: on, lastChange, lampsTook, lamps: lamps?.stats() ?? null }),
  };
}
