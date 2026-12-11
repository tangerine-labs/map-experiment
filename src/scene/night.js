// Day and night. Follows `state.night` and changes the light of the whole scene
// with it: the sky, the sun or the moonlight and the haze (sky.js), the tint of
// the ground's picture (terrain.js) and of the trees, all from one preset of
// geo/light.js. While a colour mode is on, the buildings get the preset's extra
// light for that (`coloured`), which by day is none. At night it also draws the light of the street lamps
// (lamps.js), which are asked for the first time night falls and not before, and
// lights the buildings with them (walllight.js), from a file of its own that says
// where a building stops each lamp's light.
//
// A change is made once, when the flag changes, and asks for one frame. Nothing
// here runs between frames.
import { PRESETS } from '../geo/light.js';
import { createLampScene } from './lamps.js';
import { createWallLight } from './walllight.js';

/**
 * `sky`, `ground`, `buildings` and `camera` are the scene's parts of those names, `terrain`
 * is the loaded ground of data/terrain.js, `trees()` returns the tree scene once
 * there is one, `loadLamps()` returns a promise of the lamps (data/lamps.js) and
 * `loadLampLight()` one of the lamps with what stops their light (data/lamplight.js).
 * `widest` is the most texels a texture may have along a side.
 * `beforeDraw` and `invalidate` are the renderer's, and `plain` is the id of the
 * colour mode that colours nothing. Returns
 *
 *   wallLight()  the lamps' light that the buildings show at night, or null
 *   ready()  whether everything the current light needs has arrived
 *   stats()  the light now, what the last change took, and what the lamps draw
 */
export function createNight({ scene, state, frame, sky, ground, buildings, terrain, camera, plain, trees = () => null, loadLamps, loadLampLight, widest, invalidate, beforeDraw }) {
  let on = false;
  let boost = 1; // what the buildings' colours are multiplied by now
  let lamps = null;
  let asked = false;
  let failed = false;
  let walls = null; // the lamps' light on the buildings
  let wallsFailed = false;
  let wallsTook = 0;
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

  // The buildings are drawn without the lamps' light until it arrives.
  async function fetchLampLight() {
    try {
      const started = performance.now();
      const table = await loadLampLight();
      const built = performance.now();
      walls = createWallLight({ table, frame, heightAt: terrain.heightAt, squareAt: terrain.tiling.squareAt, widest });
      wallsTook = { fetch: built - started, build: performance.now() - built };
      buildings.setLampLight(on ? walls.lamplight : null);
    } catch (error) {
      wallsFailed = true;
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
    buildings.setLampLight(on ? walls?.lamplight ?? null : null);
    if (on && !asked) {
      fetchLamps();
      fetchLampLight();
    }
    lastChange = performance.now() - started;
    invalidate();
  }

  // Buildings in a colour mode are lit a little above the rest at night.
  function lightBuildings(mode) {
    const next = mode === plain ? 1 : PRESETS[on ? 'night' : 'day'].coloured;
    if (next === boost) return;
    boost = next;
    buildings.material.color.setScalar(boost);
    invalidate();
  }

  ground.onChange((kx, ky) => {
    lamps?.settle(kx, ky);
    if (walls?.settle(kx, ky) && on) invalidate();
  });
  beforeDraw(() => {
    walls?.step();
    dressTrees(); // the trees arrive after the first frame
    const { camera: view, viewport } = state.get();
    lamps?.step(view, viewport, camera);
  });
  const follow = ({ night, mode }) => {
    set(Boolean(night));
    lightBuildings(mode);
  };
  state.subscribe(follow);
  follow(state.get());

  return {
    ready: () => !on || ((lamps !== null || failed) && (walls !== null || wallsFailed)),
    /** The lamps' light on the buildings (lamplight.js), once it has arrived. */
    wallLight: () => walls?.lamplight ?? null,
    stats: () => ({ night: on, boost, lastChange, lampsTook, lamps: lamps?.stats() ?? null, wallsTook, walls: walls?.stats() ?? null }),
  };
}
