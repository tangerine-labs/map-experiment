// Draws the street lamps: under every lamp of the municipality's register a pool
// of warm light on the ground, and near the camera the lamp itself, a mast of
// the register's height with a head that glows. The light on the buildings is
// not drawn here but by the buildings (lamplight.js); no lamp lights a tree.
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
//
// The masts and heads are plain shapes, as in the street spike: the register
// says how tall a mast is and nothing of what it or its lamp looks like. A head
// is light added to the picture, like a pool; one that would be smaller than a
// pixel is drawn as large as one and dimmer, and from further away not at all,
// nor is a mast too thin to show.
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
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
  SphereGeometry,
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

/** A lamp's head, a ball of this radius in metres at the top of its mast, and the mast's at its top and its foot. */
export const HEAD_RADIUS = 0.24;
const MAST_RADIUS = [0.05, 0.08];
const MAST_COLOUR = '#191a1c'; // as on screen: dark metal by night

const LEAST_HEAD = 1; // a head is drawn at least this many pixels in radius, and dimmer for it
const FAINTEST_HEAD = 1 / 16; // and not at all below this share of its brightness
const THINNEST_MAST = 0.5; // pixels across a mast, below which it is not drawn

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
 *   show(on)                   draw the lamps and their pools or not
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

  // The lamps themselves: light for the heads, dark metal for the masts.
  const glow = new MeshBasicNodeMaterial({ transparent: true, blending: AdditiveBlending, depthWrite: false, fog: false });
  glow.outputNode = screenOutput({ toneMapped: false, hazed: false });
  const heads = new InstancedMesh(new SphereGeometry(1, 10, 6), glow, count);
  heads.instanceColor = new InstancedBufferAttribute(new Float32Array(count * 3), 3);
  heads.renderOrder = 2;
  const metal = new MeshBasicNodeMaterial({ color: MAST_COLOUR, fog: false });
  metal.outputNode = screenOutput({ toneMapped: false });
  const masts = new InstancedMesh(new CylinderGeometry(MAST_RADIUS[0], MAST_RADIUS[1], 1, 6, 1, true).translate(0, 0.5, 0), metal, count);
  const trianglesOf = (geometry) => geometry.index.count / 3;
  for (const posts of [heads, masts]) {
    posts.count = 0;
    posts.frustumCulled = false;
    posts.visible = false;
    scene.add(posts);
  }
  const tone = [1, 3, 5].map((at) => parseInt(LAMP_COLOUR.slice(at, at + 2), 16) / 255);

  // Per lamp: where it stands, the radius of its pool, and the plane of the ground there.
  const { x, z } = lamps;
  const radius = new Float32Array(count);
  const plane = new Float32Array(count * 3); // height, rise per metre eastward and southward
  const foot = new Float32Array(count); // the ground at the mast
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
    foot[i] = at(0, 0);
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
  const drawn = { pools: 0, heads: 0, masts: 0, cells: 0, choices: 0, settled: 0, longest: 0 };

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
    const headMatrices = heads.instanceMatrix.array;
    const headColours = heads.instanceColor.array;
    const mastMatrices = masts.instanceMatrix.array;
    // A matrix that scales by `across` and `up` and moves to a place.
    const put = (matrices, o, across, up, px, py, pz) => {
      matrices.fill(0, o, o + 16);
      matrices[o] = matrices[o + 10] = across;
      matrices[o + 5] = up;
      matrices[o + 12] = px;
      matrices[o + 13] = py;
      matrices[o + 14] = pz;
      matrices[o + 15] = 1;
    };
    let n = 0;
    let nHeads = 0;
    let nMasts = 0;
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

        // The lamp itself, where it is large enough on screen to show.
        const top = foot[i] + lamps.mast[i];
        const across = pixel * Math.max((x[i] - cx) * fx + (top - cy) * fy + (z[i] - cz) * fz, camera.near);
        const [ball, glowing] = poolSize(HEAD_RADIUS, LEAST_HEAD * across);
        if (glowing < FAINTEST_HEAD) continue;
        put(headMatrices, nHeads * 16, ball, ball, x[i], top, z[i]);
        // As a pool: its fading out with distance, and the haze, are in its brightness.
        const lit = clear * Math.min(1, (glowing - FAINTEST_HEAD) / (3 * FAINTEST_HEAD)) * glowing;
        headColours[nHeads * 3] = linear(tone[0] * lit);
        headColours[nHeads * 3 + 1] = linear(tone[1] * lit);
        headColours[nHeads * 3 + 2] = linear(tone[2] * lit);
        nHeads++;
        if (MAST_RADIUS[0] + MAST_RADIUS[1] < THINNEST_MAST * across) continue;
        put(mastMatrices, nMasts * 16, 1, lamps.mast[i] - HEAD_RADIUS, x[i], foot[i], z[i]);
        nMasts++;
      }
    }
    mesh.count = n;
    heads.count = nHeads;
    masts.count = nMasts;
    for (const [attribute, length] of [[mesh.instanceMatrix, n], [mesh.instanceColor, n], [heads.instanceMatrix, nHeads], [heads.instanceColor, nHeads], [masts.instanceMatrix, nMasts]]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, length * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    mesh.visible = visible && n > 0;
    heads.visible = visible && nHeads > 0;
    masts.visible = visible && nMasts > 0;
    drawn.pools = n;
    drawn.heads = nHeads;
    drawn.masts = nMasts;
    drawn.cells = shown;
    drawn.choices++;
    drawn.longest = Math.max(drawn.longest, performance.now() - started);
  }

  return {
    show(on) {
      if (on === visible) return;
      visible = on;
      for (const part of [mesh, heads, masts]) part.visible = on && part.count > 0;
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

    /** What is drawn, and of how many triangles a pool, a head and a mast are. */
    stats: () => ({ lamps: count, ...drawn, triangles: { pool: 2, head: trianglesOf(heads.geometry), mast: trianglesOf(masts.geometry) } }),
  };
}
