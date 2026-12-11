// Draws the light of the street lamps: under every lamp of the municipality's
// register a pool of warm light on the ground, and nothing else. No lamp lights
// a wall, a roof or a tree, and no mast is drawn.
//
// The pools are one shape drawn once per lamp (instanced): a square lying on the
// ground, which adds its light to what is under it. How the light falls off
// from the foot of the mast is worked out (geo/lamp.js) into a small texture;
// it is not an image. A pool is as wide as its mast is tall, times POOL_REACH,
// and every pool is as bright at its foot as every other: the register knows the
// mast and not the lamp.
//
// A pool lies on the plane that fits the ground around its lamp, so on a slope
// it leans with the slope. The ground is read when the lamps arrive and again
// for the lamps of a square kilometre when that square's detailed terrain comes
// or goes (settle). Which pools are drawn is chosen again when the camera has
// moved or turned a little: those in view, each dimmed by the haze between it
// and the camera, since a square that adds light cannot be hazed like a solid
// thing. Nothing is done per frame while the view stands still.
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  Frustum,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  MeshBasicNodeMaterial,
  PerspectiveCamera,
  Sphere,
  Vector3,
} from 'three/webgpu';
import { poolLight, poolPlane, poolSize } from '../geo/lamp.js';
import { viewRange } from '../geo/view.js';
import { screenOutput } from './output.js';

// --- Rendering choices: the register has no lamp power, colour or optics ---------
/** A pool's radius, in heights of its mast: a 5 m mast lights 15 m around its foot. */
export const POOL_REACH = 3;
/** What a pool adds to the screen at the foot of the mast, as a share of full brightness. */
export const POOL_BRIGHTNESS = 0.42;
/** The colour of the light, as on screen: the warm white of a street lamp. */
export const LAMP_COLOUR = '#ffc46b';

const LIFT = 0.12; // metres a pool lies above the plane of the ground, so the two are told apart
const CELL = 250; // metres across a cell of the grid the lamps are sorted into
const TEXELS = 64; // across the texture of a pool
const LEAST_PIXELS = 1; // a pool is drawn at least this many pixels in radius, and dimmer for it
const HAZE_CUT = 0.98; // pools are left out where the haze is this strong

// The view is taken this much wider than it is, and the choice of pools is made
// again when the camera has turned or moved by less than that.
const VIEW_MARGIN = 10; // degrees on every side
const TURN = 4; // degrees
const MOVE = 0.04; // share of the camera's distance

const RAD = Math.PI / 180;

// How the light falls off from the foot of the mast to the edge of the pool, in
// the texture's opacity. The same for every lamp: a pool is scaled by its mast.
function poolTexture() {
  const data = new Uint8Array(TEXELS * TEXELS * 4).fill(255);
  for (let row = 0; row < TEXELS; row++) {
    for (let column = 0; column < TEXELS; column++) {
      const distance = (Math.hypot(column + 0.5 - TEXELS / 2, row + 0.5 - TEXELS / 2) / (TEXELS / 2)) * POOL_REACH;
      data[(row * TEXELS + column) * 4 + 3] = Math.round(255 * poolLight(distance, 1, POOL_REACH));
    }
  }
  const texture = new DataTexture(data, TEXELS, TEXELS);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

// A square of 2 by 2 lying flat, its middle at the origin.
function squareGeometry() {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, 0, -1, -1, 0, 1, 1, 0, 1, 1, 0, -1]), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 0, 1, 1, 1, 1, 0]), 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  return geometry;
}

// A share of full brightness on screen as the linear light the renderer works in.
const linear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * Adds the pools of `lamps` (the table of data/lamps.js) to `scene`, hidden
 * until show(true). `frame` is the viewer's frame, `heightAt(east, north)` the
 * ground, `squareAt(east, north)` the square kilometre of terrain a point lies
 * in, as [kx, ky], and `invalidate()` asks for a frame. Returns
 *
 *   show(on)                   draw the pools or not
 *   settle(kx, ky)             say that the ground of a square has changed its shape
 *   step(view, viewport, camera)  call at the start of every frame: chooses the pools
 *                              to draw if the view has changed enough. `view` and
 *                              `viewport` are the state's, `camera` is the three camera
 *   stats()                    what is drawn, for measuring
 */
export function createLampScene({ scene, frame, lamps, heightAt, squareAt, invalidate }) {
  const { count } = lamps;
  const material = new MeshBasicNodeMaterial({
    map: poolTexture(),
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  // Added to the screen as it is: not tone mapped, and not hazed, since each
  // pool is dimmed by the haze when it is chosen.
  material.outputNode = screenOutput({ toneMapped: false, hazed: false });
  const mesh = new InstancedMesh(squareGeometry(), material, count);
  // Neither list is marked as one that changes often: the renderer would hand
  // such a list to the graphics card again with every frame, changed or not.
  mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(count * 3), 3);
  mesh.count = 0;
  mesh.frustumCulled = false; // what is out of view is left out when the list is made
  mesh.visible = false;
  mesh.renderOrder = 1;
  scene.add(mesh);
  const tone = [1, 3, 5].map((at) => parseInt(LAMP_COLOUR.slice(at, at + 2), 16) / 255);

  // Per lamp: where it stands, the radius of its pool, and the plane of the ground there.
  const { x, z } = lamps;
  const radius = new Float32Array(count);
  const plane = new Float32Array(count * 3); // height, rise per metre eastward and southward
  const byCell = new Map(); // "column/row" -> its lamps
  const squares = new Map(); // "kx/ky" -> the lamps on that square of terrain
  const into = (map, key, i) => (map.get(key) ?? map.set(key, []).get(key)).push(i);
  for (let i = 0; i < count; i++) {
    radius[i] = lamps.mast[i] * POOL_REACH;
    into(byCell, `${Math.floor(x[i] / CELL)}/${Math.floor(z[i] / CELL)}`, i);
    into(squares, squareAt(...frame.toUtm(x[i], z[i])).join('/'), i);
  }

  function settleLamp(i) {
    const step = radius[i] / 2;
    const at = (dx, dz) => heightAt(...frame.toUtm(x[i] + dx, z[i] + dz));
    const { height, eastward, southward, lift } = poolPlane(at(0, 0), at(step, 0), at(-step, 0), at(0, -step), at(0, step), step);
    plane[i * 3] = height + lift + LIFT;
    plane[i * 3 + 1] = eastward;
    plane[i * 3 + 2] = southward;
  }
  for (let i = 0; i < count; i++) settleLamp(i);
  const cells = [];
  for (const [key, list] of byCell) {
    const [column, row] = key.split('/').map(Number);
    let low = Infinity;
    let high = -Infinity;
    let reach = 0;
    for (const i of list) {
      low = Math.min(low, plane[i * 3]);
      high = Math.max(high, plane[i * 3]);
      reach = Math.max(reach, radius[i]);
    }
    // Room for the ground to move by when detailed terrain arrives.
    const centre = new Vector3((column + 0.5) * CELL, (low + high) / 2, (row + 0.5) * CELL);
    cells.push({ lamps: Int32Array.from(list), sphere: new Sphere(centre, Math.hypot(CELL / 2 + reach, CELL / 2 + reach, (high - low) / 2 + 10)) });
  }

  let visible = false;
  let unsettled = new Set(); // squares whose ground has changed
  let last = null; // what the choice was last made for
  const wide = new PerspectiveCamera();
  const frustum = new Frustum();
  const matrix = new Matrix4();
  const forward = new Vector3();
  const drawn = { pools: 0, cells: 0, choices: 0, settled: 0, longest: 0 };

  // The camera's view with a margin around it, as a frustum.
  function viewOf(camera) {
    const half = (camera.fov / 2) * RAD;
    const across = Math.atan(Math.tan(half) * camera.aspect);
    const margin = VIEW_MARGIN * RAD;
    const up = Math.min(half + margin, 85 * RAD);
    wide.fov = (2 * up) / RAD;
    wide.aspect = Math.tan(Math.min(across + margin, 85 * RAD)) / Math.tan(up);
    wide.near = camera.near;
    wide.far = camera.far;
    wide.position.copy(camera.position);
    wide.quaternion.copy(camera.quaternion);
    wide.updateMatrixWorld();
    wide.updateProjectionMatrix();
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(wide.projectionMatrix, wide.matrixWorldInverse));
  }

  // Whether the camera has moved enough since the last choice to make another.
  function moved(view, viewport, camera) {
    if (!last) return true;
    if (viewport.height !== last.height || viewport.width !== last.width) return true;
    if (Math.abs(Math.log(view.distance / last.distance)) > MOVE) return true;
    if (camera.position.distanceTo(last.position) > Math.max(view.distance * MOVE, 5)) return true;
    return camera.getWorldDirection(forward).angleTo(last.forward) > TURN * RAD;
  }

  function choose(view, viewport, camera) {
    const started = performance.now();
    camera.getWorldDirection(forward);
    last = { distance: view.distance, width: viewport.width, height: viewport.height, forward: forward.clone(), position: camera.position.clone() };
    viewOf(camera);

    const { fogNear, fogFar } = viewRange(view.distance);
    const furthest = fogNear + HAZE_CUT * (fogFar - fogNear);
    // Metres across a pixel, per metre in front of the camera.
    const pixel = (2 * Math.tan((camera.fov / 2) * RAD)) / viewport.height;
    const { x: cx, y: cy, z: cz } = camera.position;
    const { x: fx, y: fy, z: fz } = forward;
    const matrices = mesh.instanceMatrix.array;
    const colours = mesh.instanceColor.array;
    let n = 0;
    let shown = 0;
    for (const cell of cells) {
      if (!frustum.intersectsSphere(cell.sphere)) continue;
      const { center } = cell.sphere;
      if ((center.x - cx) * fx + (center.y - cy) * fy + (center.z - cz) * fz - cell.sphere.radius > furthest) continue;
      shown++;
      for (const i of cell.lamps) {
        const y = plane[i * 3];
        const depth = (x[i] - cx) * fx + (y - cy) * fy + (z[i] - cz) * fz;
        if (depth > furthest) continue;
        const clear = 1 - Math.min(Math.max((depth - fogNear) / (fogFar - fogNear), 0), 1);
        const [size, share] = poolSize(radius[i], LEAST_PIXELS * pixel * Math.max(depth, camera.near));
        const o = n * 16;
        matrices[o] = size;
        matrices[o + 1] = size * plane[i * 3 + 1];
        matrices[o + 2] = 0;
        matrices[o + 3] = 0;
        matrices[o + 4] = 0;
        matrices[o + 5] = 1;
        matrices[o + 6] = 0;
        matrices[o + 7] = 0;
        matrices[o + 8] = 0;
        matrices[o + 9] = size * plane[i * 3 + 2];
        matrices[o + 10] = size;
        matrices[o + 11] = 0;
        matrices[o + 12] = x[i];
        matrices[o + 13] = y;
        matrices[o + 14] = z[i];
        matrices[o + 15] = 1;
        // The pool is added to the screen as it is there, so its brightness is
        // set as a share of the screen's, and handed over as linear light.
        const bright = POOL_BRIGHTNESS * clear * share;
        colours[n * 3] = linear(tone[0] * bright);
        colours[n * 3 + 1] = linear(tone[1] * bright);
        colours[n * 3 + 2] = linear(tone[2] * bright);
        n++;
      }
    }
    mesh.count = n;
    for (const attribute of [mesh.instanceMatrix, mesh.instanceColor]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, n * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    mesh.visible = visible && n > 0;
    drawn.pools = n;
    drawn.cells = shown;
    drawn.choices++;
    drawn.longest = Math.max(drawn.longest, performance.now() - started);
  }

  return {
    show(on) {
      if (on === visible) return;
      visible = on;
      mesh.visible = on && mesh.count > 0;
      last = null;
      invalidate();
    },

    settle(kx, ky) {
      if (!squares.has(`${kx}/${ky}`)) return;
      unsettled.add(`${kx}/${ky}`);
      if (visible) invalidate();
    },

    step(view, viewport, camera) {
      if (!visible) return;
      if (unsettled.size) {
        for (const key of unsettled) {
          for (const i of squares.get(key)) settleLamp(i);
          drawn.settled += squares.get(key).length;
        }
        unsettled = new Set();
        last = null;
      }
      if (moved(view, viewport, camera)) choose(view, viewport, camera);
    },

    stats: () => ({ lamps: count, ...drawn }),
  };
}
