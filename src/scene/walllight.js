// The street lamps' light on the buildings of the map: lamplight.js for every
// lamp of the city at once. This places the lamps on the ground and keeps them
// there as the ground's shape changes; the buildings' material shows the light.
//
// The lamps are the same as those of the pools (lamps.js) but read from another
// file, scripts/build_lamp_light.py's, which also says where a building stops
// each lamp's light.
import { Color } from 'three/webgpu';
import { lampBox } from '../data/lamplight.js';
import { createLampLight } from './lamplight.js';
import { LAMP_COLOUR } from './lamps.js';

// --- Rendering choices: the register has no lamp power, colour or optics ---------
/** How far a lamp lights a wall, in metres. */
export const WALL_REACH = 45;
/** The strength of every lamp, in candela, in the map's light: tuned so that a wall beside a lamp is about as bright as the pool under it. */
export const WALL_CANDELA = 28;

/**
 * `table` is the lamps of data/lamplight.js, `heightAt(east, north)` the ground
 * and `squareAt(east, north)` the square kilometre of terrain a point lies in.
 * Returns
 *
 *   lamplight        what lamplight.js returns: hand it to the buildings
 *   settle(kx, ky)   say that the ground of a square has changed its shape; true if lamps stand on it
 *   step()           call before a frame is drawn
 *   stats()
 */
export function createWallLight({ table, frame, heightAt, squareAt, widest }) {
  const { count, angles, ringReach, places, rings } = table;
  const x = new Float32Array(count);
  const z = new Float32Array(count);
  const mast = new Float32Array(count);
  const y = new Float32Array(count);
  const squares = new Map(); // "kx/ky" -> the lamps on that square of terrain
  for (let i = 0; i < count; i++) {
    x[i] = places[i * 3];
    z[i] = places[i * 3 + 1];
    mast[i] = places[i * 3 + 2];
    const [east, north] = frame.toUtm(x[i], z[i]);
    y[i] = heightAt(east, north);
    const key = squareAt(east, north).join('/');
    (squares.get(key) ?? squares.set(key, []).get(key)).push(i);
  }
  const lamplight = createLampLight({
    lamps: { count, x, y, z, mast, rings, angles, ringReach },
    box: lampBox(x, z, count, WALL_REACH),
    reach: Math.min(WALL_REACH, ringReach),
    colour: new Color(LAMP_COLOUR),
    candela: WALL_CANDELA,
    widest,
  });

  let unsettled = new Set();
  let settled = 0;
  return {
    lamplight,
    settle(kx, ky) {
      if (!squares.has(`${kx}/${ky}`)) return false;
      unsettled.add(`${kx}/${ky}`);
      return true;
    },
    step() {
      if (!unsettled.size) return;
      for (const key of unsettled) {
        for (const i of squares.get(key)) lamplight.setGround(i, heightAt(...frame.toUtm(x[i], z[i])));
        settled += squares.get(key).length;
      }
      unsettled = new Set();
      lamplight.placed();
    },
    stats: () => ({ lamps: count, settled, ...lamplight.stats }),
  };
}
