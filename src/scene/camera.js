// The camera and the controls that move it. This module owns `state.camera`: it
// writes the view there as the controls change it, and moves the camera when
// anything else writes one.
//
// The pointer is three's MapControls: a drag moves the view, the wheel zooms, a
// drag with the right button (or with ctrl) turns and tilts. One finger moves
// the view; two fingers zoom by pinching and turn and tilt it by moving
// together, sideways and up or down. Added here are the keys of web maps
// (geo/keys.js), for which the canvas has to have the focus; the double
// click, which comes a zoom level closer to the place clicked (with shift, a
// level back); and two fingers turning about each other, which turn the map
// with them (geo/twist.js).
import { MathUtils, PerspectiveCamera, Vector3 } from 'three/webgpu';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { gridConvergence } from '../geo/projection.js';
import { keyStep, panMetres, stepView, zoomAbout } from '../geo/keys.js';
import { createTwist, fingerAngle } from '../geo/twist.js';
import { distanceForHeight, FOV, viewRange, wrapBearing } from '../geo/view.js';

const MIN_DISTANCE = 20; // metres
const MAX_DISTANCE = 30000; // the whole area fits in view from about 22 km
const MAX_PITCH = 80; // degrees from straight down
// Straight down, the controls can no longer tell which way is up on the screen.
// Stopping a hair short of it keeps the bearing.
const MIN_PITCH = 0.05;
const CLEARANCE = 2; // metres the camera is kept above the ground

const { clamp, degToRad, radToDeg } = MathUtils;

/**
 * `frame` converts between degrees and scene coordinates, `area` is the box
 * [west, south, east, north] in UTM that the looked-at point is kept inside, and
 * `heightAt(east, north)` is the ground. Call the returned `update()` at the
 * start of every frame.
 */
export function createCamera({ canvas, frame, area, heightAt, state, invalidate }) {
  const camera = new PerspectiveCamera(FOV, 1, 1, 1000);
  const controls = new MapControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.2;
  controls.minDistance = MIN_DISTANCE;
  controls.maxDistance = MAX_DISTANCE;
  controls.minPolarAngle = degToRad(MIN_PITCH);
  controls.maxPolarAngle = degToRad(MAX_PITCH);
  controls.addEventListener('change', invalidate);

  const [minX, maxZ] = frame.toLocal(area[0], area[1]);
  const [maxX, minZ] = frame.toLocal(area[2], area[3]);
  const groundAt = (x, z) => heightAt(...frame.toUtm(x, z));

  let written = null; // the view this module last put in the state

  // Put the looked-at point inside the area and on the ground, carrying the
  // camera along, and keep the camera itself out of the ground.
  function settle() {
    const target = controls.target;
    const x = clamp(target.x, minX, maxX);
    const z = clamp(target.z, minZ, maxZ);
    const y = groundAt(x, z);
    camera.position.x += x - target.x;
    camera.position.y += y - target.y;
    camera.position.z += z - target.z;
    target.set(x, y, z);
    camera.position.y = Math.max(camera.position.y, groundAt(camera.position.x, camera.position.z) + CLEARANCE);
    camera.lookAt(target);
  }

  function read() {
    const [lon, lat] = frame.localToLonLat(controls.target.x, controls.target.z);
    return {
      lon,
      lat,
      distance: controls.getDistance(),
      pitch: radToDeg(controls.getPolarAngle()),
      // The controls turn about grid north; the state's bearing is from true north.
      bearing: wrapBearing(-radToDeg(controls.getAzimuthalAngle()) + gridConvergence(lon, lat)),
    };
  }

  function apply(view) {
    const [x, z] = frame.lonLatToLocal(view.lon, view.lat);
    const distance = clamp(view.distance, MIN_DISTANCE, MAX_DISTANCE);
    const pitch = degToRad(clamp(view.pitch, MIN_PITCH, MAX_PITCH));
    const turn = -degToRad(view.bearing - gridConvergence(view.lon, view.lat));
    controls.target.set(x, groundAt(x, z), z);
    camera.position.set(
      x + distance * Math.sin(pitch) * Math.sin(turn),
      controls.target.y + distance * Math.cos(pitch),
      z + distance * Math.sin(pitch) * Math.cos(turn),
    );
    camera.lookAt(controls.target);
    invalidate();
  }

  const same = (a, b) => a && Object.keys(b).every((key) => Math.abs(a[key] - b[key]) < 1e-9);

  function update() {
    controls.update();
    settle();
    const view = read();
    const range = viewRange(view.distance);
    camera.near = range.near;
    camera.far = range.far;
    camera.updateProjectionMatrix();
    if (!same(written, view)) {
      written = view;
      state.set({ camera: view });
    }
  }

  function resize({ width, height }) {
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  let viewport = null;
  state.subscribe((next) => {
    if (next.viewport !== viewport) {
      // A window of another height shows the same ground at the same scale, so
      // the hash stays what it was.
      const before = viewport.height;
      viewport = next.viewport;
      resize(viewport);
      if (viewport.height !== before && next.camera === written) {
        state.set({ camera: { ...written, distance: distanceForHeight(written.distance, before, viewport.height) } });
        return;
      }
    }
    if (next.camera !== written) {
      written = next.camera;
      apply(next.camera);
    }
  });
  viewport = state.get().viewport;
  resize(viewport);

  // --- Keys and the double click ---------------------------------------------------

  // The view with the point looked at moved to x, z of the scene.
  const lookingAt = (view, x, z) => {
    const [lon, lat] = frame.localToLonLat(x, z);
    return { ...view, lon, lat };
  };

  canvas.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = keyStep(event.key, event.shiftKey);
    if (!step) return;
    event.preventDefault();
    const view = state.get().camera;
    if (!step.pan) {
      state.set({ camera: stepView(view, step) });
      return;
    }
    // East and north by the grid, which the scene's x and z follow.
    const bearing = view.bearing - gridConvergence(view.lon, view.lat);
    const [east, north] = panMetres({ ...view, bearing }, viewport.height, ...step.pan);
    state.set({ camera: lookingAt(view, controls.target.x + east, controls.target.z - north) });
  });

  // Where the line of sight through a point of the canvas meets the level of
  // the point looked at: [x, z], or null where it looks above the horizon or
  // further off than the view reaches.
  const sight = new Vector3();
  function levelAt(clientX, clientY) {
    const box = canvas.getBoundingClientRect();
    sight.set(((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2, 0.5).unproject(camera).sub(camera.position);
    const along = (controls.target.y - camera.position.y) / sight.y;
    if (!(sight.y < 0) || along * sight.length() > 4 * controls.getDistance()) return null;
    return [camera.position.x + sight.x * along, camera.position.z + sight.z * along];
  }

  // --- Two fingers turning about each other ---------------------------------------

  const fingers = new Map(); // pointer id -> [x, y]
  const twist = createTwist();
  const pair = () => fingerAngle(...fingers.values());
  canvas.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'touch') return;
    fingers.set(event.pointerId, [event.clientX, event.clientY]);
    if (fingers.size === 2) twist.start(pair());
    else twist.end();
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!fingers.has(event.pointerId)) return;
    fingers.set(event.pointerId, [event.clientX, event.clientY]);
    if (fingers.size !== 2) return;
    const by = twist.move(pair());
    // The map turns with the fingers, so the view turns the other way.
    if (by) state.set({ camera: stepView(state.get().camera, { turn: -by }) });
  });
  const lift = (event) => {
    if (fingers.delete(event.pointerId)) twist.end();
  };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);

  canvas.addEventListener('dblclick', (event) => {
    event.preventDefault();
    const levels = event.shiftKey ? -1 : 1;
    const view = stepView(state.get().camera, { zoom: levels });
    const at = levelAt(event.clientX, event.clientY);
    // The place clicked stays under the pointer; without one, the middle does.
    const [x, z] = at ? zoomAbout([controls.target.x, controls.target.z], at, levels) : [controls.target.x, controls.target.z];
    state.set({ camera: lookingAt(view, x, z) });
  });

  written = state.get().camera;
  apply(written);
  update();

  return { camera, update };
}
