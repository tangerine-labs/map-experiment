// What the keyboard and a double click do to the view, as numbers. Pure maths.
//
// The keys are those web maps have always had: the arrows move the view, plus
// and minus zoom, and with shift the arrows turn and tilt it.
import { metresPerPixel } from './view.js';

export const PAN_PIXELS = 100; // an arrow key moves the view by this much of the screen
export const TURN_DEGREES = 15; // shift with left or right turns it by this
export const TILT_DEGREES = 10; // shift with up or down tilts it by this

const RAD = Math.PI / 180;
const STEEPEST = 75; // degrees: beyond this a step forward is taken as if the camera looked this low

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
const ZOOMS = { '+': 1, '=': 1, '-': -1, _: -1 };

/**
 * What a key asks for, or null if it is not one of the map's:
 *
 *   { pan: [right, forward] }  move the view by so many pixels
 *   { zoom: levels }           come closer by so many zoom levels (negative: go back)
 *   { turn: degrees }          turn the view clockwise
 *   { tilt: degrees }          look lower, further from straight down
 */
export function keyStep(key, shift = false) {
  if (Object.hasOwn(ZOOMS, key)) return { zoom: ZOOMS[key] };
  if (!Object.hasOwn(ARROWS, key)) return null;
  const arrow = ARROWS[key];
  if (!shift) return { pan: [arrow[0] * PAN_PIXELS, arrow[1] * PAN_PIXELS] };
  return arrow[0] ? { turn: arrow[0] * TURN_DEGREES } : { tilt: arrow[1] * TILT_DEGREES };
}

/**
 * How far the point looked at moves on the ground, as [east, north] in metres,
 * when the view moves `right` and `forward` pixels on the screen. `view` is
 * { distance, pitch, bearing } as in the state, with the bearing from the north
 * that east and north are measured by. A pixel up the screen is more ground the
 * lower the camera looks.
 */
export function panMetres({ distance, pitch, bearing }, viewportHeight, right, forward) {
  const perPixel = metresPerPixel(distance, viewportHeight);
  const across = right * perPixel;
  const along = (forward * perPixel) / Math.cos(Math.min(pitch, STEEPEST) * RAD);
  const b = bearing * RAD;
  return [across * Math.cos(b) + along * Math.sin(b), -across * Math.sin(b) + along * Math.cos(b)];
}

/**
 * The view after a step that does not move the point looked at: zoom, turn or
 * tilt. The camera keeps the result within its limits.
 */
export function stepView(view, { zoom = 0, turn = 0, tilt = 0 }) {
  return { ...view, distance: view.distance / 2 ** zoom, bearing: view.bearing + turn, pitch: Math.max(view.pitch + tilt, 0) };
}

/**
 * Coming closer by `levels` zoom levels while a point other than the middle
 * stays where it is on the screen: the point looked at moves towards it. `at`
 * and `target` are the point and the point looked at, in any coordinates;
 * returns the new point looked at.
 */
export function zoomAbout(target, at, levels) {
  const scale = 1 / 2 ** levels;
  return target.map((value, k) => at[k] + (value - at[k]) * scale);
}
