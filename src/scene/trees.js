// Draws the trees of the municipal register, in four ways by how far they are
// from the point looked at:
//
//   near  every tree with its own crown, built here from its measured profile
//         (geo/treeshape.js) and merged into one mesh per cell of the map; the
//         cells nearest of all at a finer level of detail
//   mid   one simple crown and trunk drawn once per tree (instanced), sized by
//         the tree's height and crown radius
//   far   the same with a crown of eight triangles
//   dot   four triangles, for trees more than two kilometres from the camera,
//         out to where the haze hides them
//
// How far the first three reach is set by triangle budgets, not by fixed
// distances, so a dense park and a bare street cost the same. Cells are built a few
// milliseconds at a time between frames, and a cell that is not built yet is
// drawn the mid way meanwhile. Built cells are kept until there are too many.
//
// Everything shares one matte, flat-shaded material. Flat shading gives each
// triangle its own brightness, which shows the bumps of a measured crown where
// smooth shading would blur them into a balloon, and it needs no normals.
import {
  BufferAttribute,
  BufferGeometry,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  NoBlending,
  PerspectiveCamera,
  RingGeometry,
  Sphere,
  Vector3,
} from 'three/webgpu';
import { cellsOf } from '../data/trees.js';
import { DETAIL, LINEAR, treeSize, writeTree } from '../geo/treeshape.js';
import { viewRange } from '../geo/view.js';
import { HIGHLIGHT_COLOUR } from '../modes.js';
import { screenOutput } from './output.js';

/**
 * The alpha of a pixel of the pick scene that shows a tree. Its red, green and
 * blue are then the tree's number, lowest byte first.
 */
export const TREE_MARK = 254;

const CELL = 250; // metres across a cell
const MAX_NEAR_CELLS = 22; // each is a draw call

// Triangles spent on near trees, and the share of them at the finer level.
const NEAR_TRIANGLES = 330000;
const HIGH_SHARE = 0.5;
const HIGH_RADIUS = 260; // metres from the point looked at
const HIGH_DISTANCE = 700; // no finer level when the camera is further than this from that point,
const NEAR_DISTANCE = 2200; // and no near trees at all beyond this
const nearRadius = (distance) => Math.min(Math.max(distance * 1.5, 300), 800);

const MID_TREES = 3200; // trees drawn the mid way, about 42 triangles each
const MID_DISTANCE = 6000;
const midRadius = (distance) => Math.min(Math.max(distance * 4, 1200), 4000);
const DOT_DISTANCE = 2000; // metres from the camera beyond which a tree is a few pixels
const HAZE_CUT = 0.9; // trees are left out where the haze is this strong
// Tree triangles in all. Where the view holds more, near trees give way, down to a floor.
const ALL_TRIANGLES = 600000;
const NEAR_FLOOR = 120000;

const CACHE_TRIANGLES = 1500000; // built cells kept
const BUILD_MS = 6; // time spent building per frame

// Instanced trees outside the camera's view are left out. The view is taken
// this much wider than it is, and the choice is made again when the camera has
// turned or moved by less than that.
const VIEW_MARGIN = 12; // degrees on every side
const TURN = 6; // degrees
const MOVE = 0.06; // share of the camera's distance

const RAD = Math.PI / 180;

const RING_GAP = 0.6; // metres between a marked tree's crown and the ring around it
const RING_LIFT = 0.3; // metres the ring lies above the ground at the trunk

// A shape to scale by a tree's size: `rings` are [height, radius] pairs from the
// bottom up. It ends in a point at the heights `bottom` and `top`; a bottom of
// 'flat' closes it level with its lowest ring, and null leaves an end open.
function crownGeometry(sides, rings, bottom, top) {
  const position = [];
  const colour = [];
  const index = [];
  const shade = (y) => 0.72 + 0.28 * Math.min(Math.max(y, 0), 1);
  const add = (x, y, z) => {
    position.push(x, y, z);
    colour.push(shade(y), shade(y), shade(y));
    return position.length / 3 - 1;
  };
  const firsts = rings.map(([y, r]) => {
    const first = position.length / 3;
    for (let j = 0; j < sides; j++) add(r * Math.cos((j / sides) * 2 * Math.PI), y, -r * Math.sin((j / sides) * 2 * Math.PI));
    return first;
  });
  for (let k = 0; k + 1 < firsts.length; k++) {
    for (let j = 0; j < sides; j++) {
      const n = (j + 1) % sides;
      index.push(firsts[k] + j, firsts[k] + n, firsts[k + 1] + j, firsts[k] + n, firsts[k + 1] + n, firsts[k + 1] + j);
    }
  }
  if (bottom === 'flat') {
    for (let j = 1; j + 1 < sides; j++) index.push(firsts[0], firsts[0] + j + 1, firsts[0] + j);
  } else if (bottom !== null) {
    const point = add(0, bottom, 0);
    for (let j = 0; j < sides; j++) index.push(firsts[0] + ((j + 1) % sides), firsts[0] + j, point);
  }
  if (top !== null) {
    const point = add(0, top, 0);
    const last = firsts[firsts.length - 1];
    for (let j = 0; j < sides; j++) index.push(last + j, last + ((j + 1) % sides), point);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colour), 3));
  geometry.setIndex(index);
  return geometry;
}

// The shapes drawn once per tree. A unit of height is the crown's depth, from
// where it starts on the trunk to the tree's top; a unit of width its radius.
const SHAPES = {
  // Five-level crown in short: narrow underneath, widest a third up, rounded off.
  crown: () => crownGeometry(6, [[0, 0.45], [0.3, 1], [0.7, 0.7]], 'flat', 1),
  conifer: () => crownGeometry(6, [[0, 1]], 'flat', 1),
  // A unit of height is the trunk's length, and of width its radius at the ground.
  trunk: () => crownGeometry(4, [[0, 1], [1, 0.6]], null, null),
  // From a distance: two pyramids base to base, reaching down towards the ground
  // in place of a trunk.
  far: () => crownGeometry(4, [[0.3, 0.95]], -0.35, 1),
  // From further still, and always seen from above: the upper pyramid alone.
  dot: () => crownGeometry(4, [[-0.1, 0.95]], null, 1),
};

/**
 * Adds the trees of `table` (see data/trees.js) to `scene`. `frame` is the
 * viewer's frame, `invalidate()` asks for a frame, and `reshaped()` says that
 * the trees that cast shadows have changed: the near ones, which are chosen by
 * where the camera looks and not by what is in view, so that turning the view
 * leaves the shadows as they are. Every
 * tree drawn is drawn into `pickScene` too, in a colour that is its number
 * (TREE_MARK). Returns
 *
 *   material            what every tree is drawn with: its colour multiplies theirs
 *   look(view, camera)  follow the state's camera `view`; `camera` is the three camera
 *   step()              call at the start of every frame: builds what is waiting
 *   show(on)            draw the trees or not
 *   mark(trees)         ring these trees (their numbers) on the ground, and no others
 *   treeOf(hit)         the number of the tree a three.js raycast `hit`, or -1
 *   stats()             what is drawn, for measuring
 */
export function createTreeScene({ scene, pickScene, frame, table, invalidate, reshaped = () => {} }) {
  const { columns: c, scale: s, count } = table;
  const material = new MeshStandardNodeMaterial({ vertexColors: true, flatShading: true, roughness: 1, metalness: 0, fog: false });
  material.outputNode = screenOutput({ faceted: true });
  const group = new Group();
  const nearGroup = new Group();
  group.add(nearGroup);
  scene.add(group);

  // For picking, every mesh has a twin of the same triangles in the pick scene.
  // A twin is not blended with what is behind it; being "transparent" only
  // lets its alpha, the mark of a tree, through to the pixel.
  const pick = { fog: false, toneMapped: false, transparent: true, blending: NoBlending, opacity: TREE_MARK / 255 };
  const pickMaterial = new MeshBasicMaterial(pick);
  const pickNearMaterial = new MeshBasicMaterial({ ...pick, vertexColors: true });
  const pickGroup = new Group();
  const pickNearGroup = new Group();
  pickGroup.add(pickNearGroup);
  pickScene.add(pickGroup);

  // Per tree, what the instanced shapes need: where the crown starts, its size
  // and a turn about the trunk so that no two look alike. In scene coordinates.
  const crownAt = new Float32Array(count * 3);
  const trunkAt = new Float32Array(count * 3);
  const size = new Float32Array(count * 3); // crown radius, crown depth, trunk radius
  const turn = new Float32Array(count * 2); // cosine and sine
  const leaf = new Float32Array(count * 3);
  const bark = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const [x, z] = frame.toLocal(table.origin[0] + c.x[i] * s.x, table.origin[1] + c.y[i] * s.y);
    const ground = c.ground[i] * s.ground;
    const under = c.z[i * 6] * s.z;
    const h = c.h[i] * s.h;
    crownAt.set([x + c.lean[i * 2] * s.lean, ground + under, z - c.lean[i * 2 + 1] * s.lean], i * 3);
    trunkAt.set([x, ground, z], i * 3);
    size.set([c.crown_r[i] * s.crown_r, h - under, c.trunk_r[i] * s.trunk_r], i * 3);
    const angle = (Math.imul(i + 1, 2654435761) >>> 0) / 2 ** 32 * 2 * Math.PI;
    turn.set([Math.cos(angle), Math.sin(angle)], i * 2);
    for (let k = 0; k < 3; k++) {
      leaf[i * 3 + k] = LINEAR[c.leaf[i * 3 + k]];
      bark[i * 3 + k] = LINEAR[c.bark[i * 3 + k]];
    }
  }
  const conifer = (i) => (c.flags[i] & table.flags.conifer) !== 0;

  // The cells, each with what it costs to build at either level of detail.
  const cells = cellsOf(table, CELL).map((cell, id) => {
    const [x, z] = frame.toLocal(cell.east, cell.north);
    let low = Infinity;
    let high = -Infinity;
    const cost = { high: [0, 0], low: [0, 0] };
    for (const i of cell.trees) {
      low = Math.min(low, c.ground[i] * s.ground);
      high = Math.max(high, (c.ground[i] + c.h[i]) * s.ground);
      for (const level of ['high', 'low']) {
        const [vertices, triangles] = treeSize(table, i, DETAIL[level]);
        cost[level][0] += vertices;
        cost[level][1] += triangles;
      }
    }
    const middle = (low + high) / 2 - 0.5;
    // Crowns reach over the cell's edge, by up to 13 m.
    const sphere = new Sphere(new Vector3(x, middle, z), Math.hypot(CELL / 2 + 13, CELL / 2 + 13, (high - low) / 2 + 1));
    return { ...cell, id, x, z, sphere, cost, distance: 0 };
  });

  // --- Instanced shapes ---------------------------------------------------------

  function instanced(shape, capacity) {
    const mesh = new InstancedMesh(shape(), material, capacity);
    // None of the lists is marked as one that changes often: the renderer would
    // hand such a list to the graphics card again with every frame and every
    // pick, changed or not. They go there when upload() says they have changed.
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    mesh.count = 0;
    mesh.frustumCulled = false; // what is out of view is left out when the list is made
    mesh.userData.trees = new Uint32Array(capacity); // the tree each instance is, for picking
    mesh.userData.triangles = mesh.geometry.index.count / 3;
    mesh.receiveShadow = true;
    group.add(mesh);
    // The twin stands where the mesh does, and has the trees' numbers for colours.
    const twin = new InstancedMesh(mesh.geometry, pickMaterial, capacity);
    twin.instanceMatrix = mesh.instanceMatrix;
    twin.instanceColor = new InstancedBufferAttribute(new Uint8Array(capacity * 3), 3, true);
    twin.count = 0;
    twin.frustumCulled = false;
    pickGroup.add(twin);
    mesh.userData.twin = twin;
    return mesh;
  }
  const midCapacity = MID_TREES + 8000; // room for cells that are waiting to be built
  const shapes = {
    crown: instanced(SHAPES.crown, midCapacity),
    conifer: instanced(SHAPES.conifer, midCapacity),
    trunk: instanced(SHAPES.trunk, midCapacity),
    far: instanced(SHAPES.far, count),
    dot: instanced(SHAPES.dot, count),
  };
  // Further off than the mid trees, a tree's shadow is too small to tell.

  // Put tree i in `mesh` at `at`, `wide` across and `tall` high, turned about its axis.
  function place(mesh, i, at, wide, tall, colours) {
    const n = mesh.count;
    if (n >= mesh.userData.trees.length) return;
    const m = mesh.instanceMatrix.array;
    const o = n * 16;
    const cos = turn[i * 2];
    const sin = turn[i * 2 + 1];
    m[o] = wide * cos;
    m[o + 1] = 0;
    m[o + 2] = -wide * sin;
    m[o + 3] = 0;
    m[o + 4] = 0;
    m[o + 5] = tall;
    m[o + 6] = 0;
    m[o + 7] = 0;
    m[o + 8] = wide * sin;
    m[o + 9] = 0;
    m[o + 10] = wide * cos;
    m[o + 11] = 0;
    m[o + 12] = at[i * 3];
    m[o + 13] = at[i * 3 + 1];
    m[o + 14] = at[i * 3 + 2];
    m[o + 15] = 1;
    const colour = mesh.instanceColor.array;
    colour[n * 3] = colours[i * 3];
    colour[n * 3 + 1] = colours[i * 3 + 1];
    colour[n * 3 + 2] = colours[i * 3 + 2];
    mesh.userData.trees[n] = i;
    const number = mesh.userData.twin.instanceColor.array;
    number[n * 3] = i & 255;
    number[n * 3 + 1] = (i >> 8) & 255;
    number[n * 3 + 2] = i >> 16;
    mesh.count = n + 1;
  }

  function placeMid(cell) {
    for (const i of cell.trees) {
      place(conifer(i) ? shapes.conifer : shapes.crown, i, crownAt, size[i * 3], size[i * 3 + 1], leaf);
      // The trunk runs from under the ground to a little way into the crown.
      const at = shapes.trunk.count;
      place(shapes.trunk, i, trunkAt, size[i * 3 + 2], crownAt[i * 3 + 1] - trunkAt[i * 3 + 1] + 0.2 * size[i * 3 + 1] + 0.5, bark);
      if (at < shapes.trunk.count) shapes.trunk.instanceMatrix.array[at * 16 + 13] -= 0.5;
    }
  }

  const placeIn = (mesh) => (cell) => {
    for (const i of cell.trees) place(mesh, i, crownAt, size[i * 3], size[i * 3 + 1], leaf);
  };
  const perTree = Object.fromEntries(Object.entries(shapes).map(([name, mesh]) => [name, mesh.userData.triangles]));

  function upload(mesh) {
    const { twin } = mesh.userData;
    for (const attribute of [mesh.instanceMatrix, mesh.instanceColor, twin.instanceColor]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, mesh.count * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    twin.count = mesh.count;
    twin.visible = mesh.visible = mesh.count > 0;
  }

  // --- Near cells ---------------------------------------------------------------

  const built = new Map(); // "cell id:level" -> Mesh, least recently wanted first
  let builtTriangles = 0;
  let queue = []; // { cell, level } waiting to be built, nearest first
  let job = null; // the one being built
  const timing = { longest: 0, total: 0, chunks: 0, cells: 0 };

  const keyOf = (cell, level) => `${cell.id}:${level}`;

  function startJob({ cell, level }) {
    const [vertices, triangles] = cell.cost[level];
    return {
      cell,
      level,
      next: 0,
      vertex: 0,
      triangle: 0,
      out: {
        position: new Float32Array(vertices * 3),
        colour: new Float32Array(vertices * 3),
        index: new (vertices > 65535 ? Uint32Array : Uint16Array)(triangles * 3),
      },
      number: new Uint8Array(vertices * 3), // the tree each vertex belongs to, for picking
      // The first triangle of each tree, and the end of the last: tells which tree a triangle is.
      starts: new Uint32Array(cell.trees.length + 1),
    };
  }

  // Build some more of the job's trees, until `deadline`. True when it is done.
  function work(deadline) {
    const { cell, out, starts } = job;
    const detail = DETAIL[job.level];
    while (job.next < cell.trees.length) {
      const i = cell.trees[job.next];
      // Positions are measured from the cell's middle, which is where its mesh is put.
      writeTree(table, i, detail, trunkAt[i * 3] - cell.x, trunkAt[i * 3 + 2] - cell.z, out, job.vertex, job.triangle);
      const [vertices, triangles] = treeSize(table, i, detail);
      for (let v = job.vertex * 3; v < (job.vertex + vertices) * 3; v += 3) {
        job.number[v] = i & 255;
        job.number[v + 1] = (i >> 8) & 255;
        job.number[v + 2] = i >> 16;
      }
      starts[job.next] = job.triangle;
      job.vertex += vertices;
      job.triangle += triangles;
      job.next++;
      if ((job.next & 7) === 0 && performance.now() >= deadline) return false;
    }
    starts[job.next] = job.triangle;
    return true;
  }

  function finish() {
    const { cell, level, out, starts } = job;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(out.position, 3));
    geometry.setAttribute('color', new BufferAttribute(out.colour, 3));
    geometry.setIndex(new BufferAttribute(out.index, 1));
    geometry.boundingSphere = new Sphere(new Vector3(0, cell.sphere.center.y, 0), cell.sphere.radius);
    const mesh = new Mesh(geometry, material);
    mesh.position.set(cell.x, 0, cell.z);
    mesh.updateMatrixWorld();
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    mesh.castShadow = mesh.receiveShadow = true;
    const twinGeometry = new BufferGeometry();
    twinGeometry.setAttribute('position', geometry.attributes.position);
    twinGeometry.setAttribute('color', new BufferAttribute(job.number, 3, true));
    twinGeometry.setIndex(geometry.index);
    twinGeometry.boundingSphere = geometry.boundingSphere;
    const twin = new Mesh(twinGeometry, pickNearMaterial);
    twin.position.copy(mesh.position);
    twin.updateMatrixWorld();
    twin.matrixAutoUpdate = false;
    twin.visible = false;
    pickNearGroup.add(twin);
    mesh.userData = { trees: cell.trees, starts, triangles: job.triangle, twin };
    nearGroup.add(mesh);
    built.set(keyOf(cell, level), mesh);
    builtTriangles += job.triangle;
    timing.cells++;
    job = null;
  }

  // Let go of the cells wanted longest ago, down to what may be kept.
  function trim(wanted) {
    for (const [key, mesh] of built) {
      if (builtTriangles <= CACHE_TRIANGLES) break;
      if (wanted.has(key)) continue;
      built.delete(key);
      builtTriangles -= mesh.userData.triangles;
      nearGroup.remove(mesh);
      pickNearGroup.remove(mesh.userData.twin);
      mesh.geometry.dispose();
      mesh.userData.twin.geometry.dispose();
    }
  }

  // --- Marked trees ---------------------------------------------------------------

  // A ring on the ground around the crown, for the tree under the pointer and
  // the one clicked: it shows whatever way the tree itself is drawn.
  const ringMaterial = new MeshBasicNodeMaterial({ color: HIGHLIGHT_COLOUR, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, fog: false });
  ringMaterial.outputNode = screenOutput();
  const ringGeometry = new RingGeometry(1, 1.15, 48).rotateX(-Math.PI / 2);
  const rings = [0, 1].map(() => {
    const ring = new Mesh(ringGeometry, ringMaterial);
    ring.visible = false;
    group.add(ring);
    return ring;
  });

  // --- Choosing what is drawn how -------------------------------------------------

  let visible = true;
  let last = null; // what the choice was last made for
  let lookedAt = null; // { view, camera }
  const wide = new PerspectiveCamera();
  const frustum = new Frustum();
  const matrix = new Matrix4();
  const forward = new Vector3();
  let lists = { mid: '', far: '', dot: '' };
  let casting = ''; // the near cells drawn: what casts shadows
  const drawn = { high: 0, low: 0, nearTriangles: 0, waiting: 0 };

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

  function choose() {
    const { view, camera } = lookedAt;
    const [tx, tz] = frame.lonLatToLocal(view.lon, view.lat);
    const { distance } = view;
    camera.getWorldDirection(forward);
    last = { tx, tz, distance, forward: forward.clone(), position: camera.position.clone() };
    viewOf(camera);

    for (const cell of cells) cell.distance = Math.hypot(cell.x - tx, cell.z - tz);
    const order = [...cells].sort((a, b) => a.distance - b.distance);
    const range = viewRange(distance);
    const hazeCut = range.fogNear + HAZE_CUT * (range.fogFar - range.fogNear) + distance;
    const nearOut = distance < NEAR_DISTANCE ? nearRadius(distance) : 0;
    const highOut = distance < HIGH_DISTANCE ? HIGH_RADIUS : 0;
    const midOut = distance < MID_DISTANCE ? midRadius(distance) : 0;

    // Sort the cells into the four ways of drawing, with so many triangles for
    // the near ones.
    const sort = (nearBudget) => {
      const wanted = new Map(); // key -> { cell, level }
      const mid = [];
      const far = [];
      const dot = [];
      let nearTriangles = 0;
      let highTriangles = 0;
      let midTrees = 0;
      let others = 0;
      let nearOpen = true;
      let highOpen = true;
      for (const cell of order) {
        if (nearOpen && cell.distance < nearOut && wanted.size < MAX_NEAR_CELLS) {
          let level = 'low';
          if (highOpen && cell.distance < highOut && (highTriangles === 0 || highTriangles + cell.cost.high[1] <= nearBudget * HIGH_SHARE)) level = 'high';
          else highOpen = false;
          const triangles = cell.cost[level][1];
          if (nearTriangles === 0 || nearTriangles + triangles <= nearBudget) {
            nearTriangles += triangles;
            if (level === 'high') highTriangles += triangles;
            wanted.set(keyOf(cell, level), { cell, level });
            continue;
          }
        }
        nearOpen = false;
        if (cell.distance > hazeCut) break;
        if (!frustum.intersectsSphere(cell.sphere)) continue;
        if (cell.distance < midOut && midTrees + cell.trees.length <= MID_TREES) {
          midTrees += cell.trees.length;
          mid.push(cell);
          others += cell.trees.length * (perTree.crown + perTree.trunk);
        } else if (cell.sphere.center.distanceTo(camera.position) < DOT_DISTANCE) {
          far.push(cell);
          others += cell.trees.length * perTree.far;
        } else {
          dot.push(cell);
          others += cell.trees.length * perTree.dot;
        }
      }
      return { wanted, mid, far, dot, nearTriangles, total: nearTriangles + others };
    };
    let sorted = sort(NEAR_TRIANGLES);
    if (sorted.total > ALL_TRIANGLES && sorted.nearTriangles > NEAR_FLOOR) {
      sorted = sort(Math.max(sorted.nearTriangles - (sorted.total - ALL_TRIANGLES), NEAR_FLOOR));
    }
    const { wanted, mid, far, dot } = sorted;
    const waiting = [];

    // Show the near cells that are built. One that is not is drawn at the other
    // level if that is built, or else the mid way, while it waits.
    for (const mesh of built.values()) mesh.visible = false;
    drawn.high = drawn.low = drawn.nearTriangles = 0;
    queue = [];
    for (const [key, { cell, level }] of wanted) {
      let mesh = built.get(key);
      if (mesh) {
        built.delete(key);
        built.set(key, mesh);
      } else {
        if (!(job && job.cell === cell && job.level === level)) queue.push({ cell, level });
        mesh = built.get(keyOf(cell, level === 'high' ? 'low' : 'high'));
        if (!mesh) waiting.push(cell);
      }
      if (mesh) {
        mesh.visible = true;
        drawn[mesh === built.get(key) ? level : level === 'high' ? 'low' : 'high']++;
        drawn.nearTriangles += mesh.userData.triangles;
      }
    }
    if (job && !wanted.has(keyOf(job.cell, job.level))) job = null;
    drawn.waiting = waiting.length;
    trim(wanted);

    // The instanced lists, filled again only when they have changed.
    const midList = [...waiting, ...mid];
    const midKey = midList.map((cell) => cell.id).join();
    if (midKey !== lists.mid) {
      shapes.crown.count = shapes.conifer.count = shapes.trunk.count = 0;
      midList.forEach(placeMid);
      upload(shapes.crown);
      upload(shapes.conifer);
      upload(shapes.trunk);
    }
    const farKey = far.map((cell) => cell.id).join();
    if (farKey !== lists.far) {
      shapes.far.count = 0;
      far.forEach(placeIn(shapes.far));
      upload(shapes.far);
    }
    const dotKey = dot.map((cell) => cell.id).join();
    if (dotKey !== lists.dot) {
      shapes.dot.count = 0;
      dot.forEach(placeIn(shapes.dot));
      upload(shapes.dot);
    }
    lists = { mid: midKey, far: farKey, dot: dotKey };

    let cast = '';
    for (const [key, mesh] of built) {
      mesh.userData.twin.visible = mesh.visible;
      if (mesh.visible) cast += ` ${key}`;
    }
    if (cast !== casting) {
      casting = cast;
      reshaped();
    }
  }

  // Whether the camera has moved enough since the last choice to make another.
  function moved({ view, camera }) {
    if (!last) return true;
    const [tx, tz] = frame.lonLatToLocal(view.lon, view.lat);
    const reach = Math.max(view.distance * MOVE, 10);
    if (Math.hypot(tx - last.tx, tz - last.tz) > reach) return true;
    if (Math.abs(Math.log(view.distance / last.distance)) > MOVE) return true;
    if (camera.position.distanceTo(last.position) > Math.max(reach, 25) * 2) return true;
    return camera.getWorldDirection(forward).angleTo(last.forward) > TURN * RAD;
  }

  return {
    material,

    look(view, camera) {
      lookedAt = { view, camera };
      if (visible && moved(lookedAt)) choose();
    },

    step() {
      if (!visible || !lookedAt) return;
      if (!job && !queue.length) return;
      const started = performance.now();
      const deadline = started + BUILD_MS;
      let finished = false;
      do {
        job ??= startJob(queue.shift());
        if (!work(deadline)) break;
        finish();
        finished = true;
      } while (queue.length && performance.now() < deadline);
      // A cell that is ready takes the place of what stood in for it.
      if (finished) choose();
      const took = performance.now() - started;
      timing.longest = Math.max(timing.longest, took);
      timing.total += took;
      timing.chunks++;
      if (job || queue.length) invalidate();
    },

    show(on) {
      if (on === visible) return;
      visible = on;
      group.visible = pickGroup.visible = on;
      if (on && lookedAt) choose();
      reshaped();
      invalidate();
    },

    mark(trees) {
      rings.forEach((ring, k) => {
        const i = trees[k];
        ring.visible = i !== undefined;
        if (!ring.visible) return;
        const radius = size[i * 3] + RING_GAP;
        ring.position.set(trunkAt[i * 3], trunkAt[i * 3 + 1] + RING_LIFT, trunkAt[i * 3 + 2]);
        ring.scale.set(radius, 1, radius);
      });
      invalidate();
    },

    treeOf({ object, faceIndex, instanceId }) {
      const { trees, starts } = object.userData;
      if (!trees) return -1;
      if (instanceId !== undefined) return trees[instanceId];
      if (!starts) return -1;
      let low = 0;
      let high = trees.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (starts[middle] <= faceIndex) low = middle;
        else high = middle - 1;
      }
      return trees[low];
    },

    stats() {
      const instances = Object.fromEntries(Object.entries(shapes).map(([name, mesh]) => [name, mesh.count]));
      const instanceTriangles = Object.values(shapes).reduce((sum, mesh) => sum + mesh.count * mesh.userData.triangles, 0);
      return {
        cells: { ...drawn, queued: queue.length + (job ? 1 : 0), kept: built.size, keptTriangles: builtTriangles },
        instances,
        triangles: drawn.nearTriangles + instanceTriangles,
        building: { ...timing },
      };
    },
  };
}
