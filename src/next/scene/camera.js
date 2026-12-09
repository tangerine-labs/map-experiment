// The camera and the pointer controls that move it. This module owns
// `state.camera`: it writes the view there as the controls change it, and moves
// the camera when anything else writes one.
import { MathUtils, PerspectiveCamera } from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { gridConvergence } from '../geo/projection.js';
import { distanceForHeight, FOV, viewRange, wrapBearing } from '../geo/view.js';

const MIN_DISTANCE = 20; // metres
const MAX_DISTANCE = 30000; // the whole area fits in view from about 22 km
const MAX_PITCH = 80; // degrees from straight down, as in the legacy viewer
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
      // A window of another height shows the same ground at the same scale, as
      // the legacy viewer does, so the hash stays what it was.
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
  written = state.get().camera;
  apply(written);
  update();

  return { camera, update };
}
