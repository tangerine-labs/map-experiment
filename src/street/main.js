// A spike, to be thrown away: a few square kilometres of the city by night at
// street level, drawn with three's WebGPU renderer. The ground is triangles by
// kind of surface, the street lamps are lights, and the frame goes through
// screen-space reflections, ambient occlusion and bloom. A car drives on it.
//
//   arrows / WASD   drive          space  handbrake
//   P               autopilot along the route          R  start again          N  next route
//   C               camera: chase, bonnet, high
//   1 2 3 4 5 6     reflections, occlusion, bloom, wet ground, smooth edges, mirrored surroundings on and off
//
//   L               lamps: their light worked out with buildings in the way, or three's lights
//
// ?lamps=lights starts with three's lights. For those, ?lights=plain uses the
// ordinary ones (fewer lamps lit) in place of the clustered, and ?lit=N sets how many.
//
// The picture is drawn with fewer pixels than the screen has where that is what it
// takes to show 60 frames a second (pace.js); ?share=1 draws every pixel regardless.
import {
  ACESFilmicToneMapping,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CubeCamera,
  CubeRenderTarget,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  FogExp2,
  Group,
  HalfFloatType,
  IcosahedronGeometry,
  LinearMipmapLinearFilter,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  Node,
  PerspectiveCamera,
  PMREMGenerator,
  PointLight,
  Raycaster,
  RenderPipeline,
  Scene,
  SphereGeometry,
  SpotLight,
  SRGBColorSpace,
  Vector3,
  WebGPURenderer,
} from 'three/webgpu';
import { attribute, cubeTexture, float, metalness, mix, mrt, mx_noise_float, normalView, output, packNormalToRGB, pass, positionLocal, positionWorld, roughness, sample, smoothstep, uniform, unpackRGBToNormal, vec2, velocity, vec3, vec4 } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { createBuildingTiling } from '../data/buildings.js';
import { loadManifest } from '../data/manifest.js';
import { loadTrees } from '../data/trees.js';
import { createFrame } from '../geo/projection.js';
import { SURFACES, surfaceIndex } from '../materials.js';
import { PROPERTIES, buildingColour } from '../modes.js';
import { HEIGHT, LENGTH, WIDTH, createCar } from './car.js';
import { WHEELBASE, ahead, bump, follow as steerAlong, forwardSpeed, parked, step } from './drive.js';
import { createLampLight } from '../scene/lamplight.js';
import { createPace, shareFor } from './pace.js';
import { DRIVABLE, ROUTES, clock, createGraph, nearestNode, pathLength, shortestPath } from './route.js';
import { loadWorld } from './world.js';

const DATA = `${import.meta.env.BASE_URL}data/`;
const race = document.getElementById('race');
const OVERLAYS = `${import.meta.env.BASE_URL}overlays/`;
const query = new URLSearchParams(location.search);
const hud = document.getElementById('hud');

// --- Rendering choices ---------------------------------------------------------
// What each kind of ground is made of: its own colour, how rough it is dry, and
// whether rain pools on it. None of this is in OpenStreetMap.
const GROUND = {
  water: { colour: '#04070b', roughness: 0.04, wet: false },
  land: { colour: '#55534f', roughness: 0.9, wet: true },
  green: { colour: '#1c2f17', roughness: 1, wet: false },
  wood: { colour: '#152612', roughness: 1, wet: false },
  sand: { colour: '#6b6146', roughness: 1, wet: false },
  pier: { colour: '#4a4844', roughness: 0.85, wet: true },
  plaza: { colour: '#6a665f', roughness: 0.8, wet: true },
  path: { colour: '#5a5a5e', roughness: 0.85, wet: true },
  rail: { colour: '#252528', roughness: 0.7, wet: false },
  road: { colour: '#3c3d40', roughness: 0.8, wet: true },
  road_major: { colour: '#3e3e40', roughness: 0.75, wet: true },
};
const PUDDLE_ROUGHNESS = 0.06;
const LAMP_COLOUR = '#ffcf9a';
const LAMP_CANDELA = 130;
const LAMP_REACH = 45; // metres a lamp lights
const LAMPS_LIT = Number(query.get('lit')) || (query.get('lights') === 'plain' ? 24 : 160);
const BUILDING_REACH = 600; // metres from the way to be driven that buildings are loaded within
const FOG = '#0b0e15';
const START_PIXELS = 2.1e6; // pixels drawn before anything is known of how fast they are drawn
const PROBE_SIZE = 128; // pixels along a side of each of the six pictures of the surroundings
const PROBE_EVERY = 20; // frames between drawing them anew
const PROBE_FAR = 400; // metres they show: the fog has all but hidden what is further
// Where the drive starts, as longitude and latitude: ?at=12.59,55.68. Nyhavn unless said.
// A route to drive against the clock (?route=harbour, and the first of them if nothing is asked for),
// or, with ?at=lon,lat or ?road=Name, somewhere to drive about.
const ROUTE = query.has('at') || query.has('road') ? null : (ROUTES.find((route) => route.id === query.get('route')) ?? ROUTES[0]);
const START = ROUTE ? [(ROUTE.from[0] + ROUTE.to[0]) / 2, (ROUTE.from[1] + ROUTE.to[1]) / 2] : (query.get('at') ?? '12.5905,55.6800').split(',').map(Number);

const wetness = uniform(1);

function groundMaterial({ colour, roughness: dry, wet }, lamplight) {
  const material = new MeshStandardNodeMaterial({ color: colour, roughness: dry, metalness: 0 });
  material.emissiveNode = lamplight.light({ albedo: vec3(...new Color(colour).toArray()), roughness: float(dry), metalness: float(0) });
  if (wet) {
    // Puddles: where a slow noise over the ground is high, the surface is water.
    const pools = smoothstep(0.05, 0.4, mx_noise_float(positionWorld.xz.mul(0.07)).add(mx_noise_float(positionWorld.xz.mul(0.45)).mul(0.35)));
    // Wet all over, which smooths it some, and a mirror where the water stands.
    material.roughnessNode = mix(dry, mix(dry * 0.6, PUDDLE_ROUGHNESS, pools), wetness);
    material.colorNode = vec3(...new Color(colour).toArray()).mul(mix(1, 0.55, pools.mul(wetness)));
    material.emissiveNode = lamplight.light({ albedo: material.colorNode, roughness: material.roughnessNode, metalness: float(0) });
  }
  return material;
}

// A bridge's deck is made of what the ground of its kind is; it is seen from below
// too, and where it meets the ground at its ends the deck is what is drawn.
function deckMaterial(spec, lamplight) {
  const material = groundMaterial(spec, lamplight);
  material.side = material.shadowSide = DoubleSide;
  material.polygonOffset = true;
  material.polygonOffsetFactor = material.polygonOffsetUnits = -2;
  return material;
}

/** Draws the ground and returns the meshes of the bridges, which are driven on. */
function addGround(scene, ground, lamplight) {
  const materials = Object.fromEntries(Object.entries(GROUND).map(([kind, spec]) => [kind, groundMaterial(spec, lamplight)]));
  for (const [kind, spec] of Object.entries(GROUND)) materials[`deck_${kind}`] = deckMaterial(spec, lamplight);
  materials.deck_side = deckMaterial({ colour: '#4a4844', roughness: 0.85, wet: false }, lamplight);
  const decks = [];
  for (const { kind, position, index } of ground) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(position, 3));
    geometry.setIndex(new BufferAttribute(index, 1));
    geometry.computeVertexNormals();
    const mesh = new Mesh(geometry, materials[kind]);
    mesh.receiveShadow = true;
    if (kind.startsWith('deck_')) {
      mesh.castShadow = true;
      if (kind !== 'deck_side') decks.push(mesh);
    }
    scene.add(mesh);
  }
  return decks;
}

async function addBuildings(scene, manifest, frame, path, lamplight) {
  const tiling = createBuildingTiling(manifest.buildings).detail;
  const material = new MeshStandardNodeMaterial({ side: DoubleSide, shadowSide: DoubleSide, vertexColors: true, flatShading: true });
  const surface = attribute('surface', 'vec2');
  material.roughnessNode = surface.x;
  material.metalnessNode = surface.y;
  material.emissiveNode = lamplight.light({ albedo: attribute('color', 'vec3'), roughness: surface.x, metalness: surface.y });
  const loader = new GLTFLoader();
  const colour = new Color();
  // The tiles near any part of the way, looked for every 200 m or so along it.
  const stops = [path[0]];
  for (const point of path) if (Math.hypot(point[0] - stops.at(-1)[0], point[2] - stops.at(-1)[2]) > 200) stops.push(point);
  stops.push(path.at(-1));
  const keys = [...new Set(stops.flatMap(([x, , z]) => tiling.near(...frame.toUtm(x, z), BUILDING_REACH)))];
  const meshes = [];
  await Promise.all(
    keys.map(async (key) => {
      const [list, glb] = await Promise.all([fetch(DATA + tiling.listUrl(key)).then((r) => r.json()), fetch(DATA + tiling.meshUrl(key)).then((r) => r.arrayBuffer())]);
      const mesh = (await loader.parseAsync(glb, '')).scene.children[0];
      const geometry = mesh.geometry;
      const count = geometry.attributes.position.count;
      const about = geometry.attributes._building; // [building, kind] per vertex
      const colours = new Float32Array(count * 3);
      const surfaces = new Float32Array(count * 2);
      const properties = {};
      for (let k = 0; k < list.id.length; k++) {
        for (const name of PROPERTIES) properties[name] = list[name][k];
        const shades = [0, 1].map((kind) => colour.setRGB(...buildingColour('material', properties, kind).map((c) => c / 255), SRGBColorSpace).toArray());
        const places = [surfaceIndex(0, list.wall[k]), surfaceIndex(1, list.roofing[k])];
        for (let v = list.vertexStart[k]; v < list.vertexStart[k + 1]; v++) {
          const kind = about.getY(v);
          colours.set(shades[kind], v * 3);
          surfaces[v * 2] = SURFACES[places[kind]].roughness;
          surfaces[v * 2 + 1] = SURFACES[places[kind]].metalness;
        }
      }
      geometry.deleteAttribute('_building');
      geometry.setAttribute('color', new BufferAttribute(colours, 3));
      geometry.setAttribute('surface', new BufferAttribute(surfaces, 2));
      mesh.material = material;
      mesh.castShadow = mesh.receiveShadow = true;
      // The file is in metres east, north and up from the tile's corner.
      const holder = new Group();
      const [hx, hz] = frame.toLocal(...tiling.corner(key));
      holder.position.set(hx, 0, hz);
      holder.rotation.x = -Math.PI / 2;
      holder.add(mesh);
      scene.add(holder);
      meshes.push(mesh);
    }),
  );
  return meshes;
}

// Where buildings stand, as a grid of metre squares over `box` ({ x, z, size }):
// every square that a triangle of a building is over. A car cannot be there.
function createSolid(meshes, box) {
  const n = Math.ceil(box.size);
  const taken = new Uint8Array(n * n);
  const p = [new Vector3(), new Vector3(), new Vector3()];
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    const position = mesh.geometry.attributes.position;
    const index = mesh.geometry.index;
    const corners = index ? index.count : position.count;
    for (let t = 0; t < corners; t += 3) {
      for (let k = 0; k < 3; k++) p[k].fromBufferAttribute(position, index ? index.getX(t + k) : t + k).applyMatrix4(mesh.matrixWorld);
      const [ax, az, bx, bz, cx, cz] = [p[0].x - box.x, p[0].z - box.z, p[1].x - box.x, p[1].z - box.z, p[2].x - box.x, p[2].z - box.z];
      const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      if (Math.abs(area) < 1e-6) continue; // a wall, seen from above: its roof covers the same squares
      for (let iz = Math.max(0, Math.floor(Math.min(az, bz, cz))); iz <= Math.min(n - 1, Math.floor(Math.max(az, bz, cz))); iz++) {
        for (let ix = Math.max(0, Math.floor(Math.min(ax, bx, cx))); ix <= Math.min(n - 1, Math.floor(Math.max(ax, bx, cx))); ix++) {
          const x = ix + 0.5;
          const z = iz + 0.5;
          const u = ((bx - ax) * (z - az) - (bz - az) * (x - ax)) / area;
          const v = ((cx - bx) * (z - bz) - (cz - bz) * (x - bx)) / area;
          const w = 1 - u - v;
          if (u >= -0.02 && v >= -0.02 && w >= -0.02) taken[iz * n + ix] = 1;
        }
      }
    }
  }
  return (x, z) => {
    const ix = Math.floor(x - box.x);
    const iz = Math.floor(z - box.z);
    return ix >= 0 && iz >= 0 && ix < n && iz < n && taken[iz * n + ix] === 1;
  };
}

// The municipality's trees inside `box`, each a trunk and a crown of its
// measured height and width. The shapes are plain: this is not the viewer's
// drawing of them (scene/trees.js), which knows their kinds.
function addTrees(scene, table, frame, box, lamplight) {
  const { columns: c, scale: s, origin, count } = table;
  const inside = [];
  for (let i = 0; i < count; i++) {
    const [x, z] = frame.toLocal(origin[0] + c.x[i] * s.x, origin[1] + c.y[i] * s.y);
    if (x >= box.x && z >= box.z && x <= box.x + box.size && z <= box.z + box.size) inside.push([i, x, z]);
  }
  const bark = new MeshStandardNodeMaterial({ color: '#2b241d', roughness: 1 });
  bark.emissiveNode = lamplight.light({ albedo: vec3(...new Color('#2b241d').toArray()), roughness: float(1), metalness: float(0) });
  const leaf = new MeshStandardNodeMaterial({ color: '#1d2a18', roughness: 1, flatShading: true });
  leaf.emissiveNode = lamplight.light({ albedo: vec3(...new Color('#1d2a18').toArray()), roughness: float(1), metalness: float(0) });
  // In patches of 250 m, so that the patches out of view are not drawn.
  const PATCH = 250;
  const patches = new Map();
  for (const tree of inside) {
    const key = `${Math.floor(tree[1] / PATCH)},${Math.floor(tree[2] / PATCH)}`;
    if (!patches.has(key)) patches.set(key, []);
    patches.get(key).push(tree);
  }
  const trunkShape = new CylinderGeometry(0.7, 1, 1, 6).translate(0, 0.5, 0);
  const crownShape = new IcosahedronGeometry(1, 1);
  const matrix = new Matrix4();
  for (const patch of patches.values()) {
    const trunks = new InstancedMesh(trunkShape, bark, patch.length);
    const crowns = new InstancedMesh(crownShape, leaf, patch.length);
    patch.forEach(([i, x, z], k) => {
      const ground = c.ground[i] * s.ground;
      const height = c.h[i] * s.h;
      const radius = Math.max(0.6, c.crown_r[i] * s.crown_r);
      const trunk = Math.max(0.08, c.trunk_r[i] * s.trunk_r);
      const bole = height * 0.35;
      trunks.setMatrixAt(k, matrix.makeScale(trunk, bole + 0.3, trunk).setPosition(x, ground, z));
      crowns.setMatrixAt(k, matrix.makeScale(radius, (height - bole) / 2, radius).setPosition(x, ground + bole + (height - bole) / 2, z));
    });
    trunks.computeBoundingSphere();
    crowns.computeBoundingSphere();
    crowns.castShadow = true;
    scene.add(trunks, crowns);
  }
  return inside.length;
}

// The night sky: a dome that is dark overhead and carries the city's glow at the
// horizon. It is also what smooth surfaces mirror where nothing else is in view.
function createSky(scene, renderer) {
  const up = positionLocal.normalize().y;
  const material = new MeshBasicNodeMaterial({ side: BackSide, fog: false, depthWrite: false });
  material.colorNode = mix(vec3(0.07, 0.05, 0.04), vec3(0.012, 0.016, 0.03), smoothstep(-0.05, 0.45, up));
  const dome = new Mesh(new SphereGeometry(6000, 32, 16), material);
  dome.frustumCulled = false;
  const alone = new Scene();
  alone.add(dome);
  scene.environment = new PMREMGenerator(renderer).fromScene(alone).texture;
  scene.environmentIntensity = 2.5;
  scene.add(dome);
  return dome;
}

// The street lamps: a mast and a glowing head for each, and real lights on the
// ones nearest the car. A light is dimmed towards the edge of what is lit, so
// none switches on or off in sight.
function createLamps(scene, lamps) {
  const head = new MeshBasicNodeMaterial();
  head.colorNode = vec3(...new Color(LAMP_COLOUR).toArray()).mul(5);
  const heads = new InstancedMesh(new SphereGeometry(0.24, 10, 6), head, lamps.count);
  const masts = new InstancedMesh(new CylinderGeometry(0.05, 0.08, 1, 6).translate(0, 0.5, 0), new MeshStandardNodeMaterial({ color: '#30302e', roughness: 0.5, metalness: 0.6 }), lamps.count);
  const matrix = new Matrix4();
  for (let i = 0; i < lamps.count; i++) {
    heads.setMatrixAt(i, matrix.makeTranslation(lamps.x[i], lamps.y[i] + lamps.mast[i], lamps.z[i]));
    masts.setMatrixAt(i, matrix.makeScale(1, lamps.mast[i] - 0.2, 1).setPosition(lamps.x[i], lamps.y[i], lamps.z[i]));
  }
  heads.frustumCulled = masts.frustumCulled = false;
  scene.add(heads, masts);

  // Lamps by cell, to find the near ones.
  const CELL = 60;
  const cells = new Map();
  for (let i = 0; i < lamps.count; i++) {
    const key = `${Math.floor(lamps.x[i] / CELL)},${Math.floor(lamps.z[i] / CELL)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(i);
  }

  const lights = Array.from({ length: LAMPS_LIT }, () => {
    const light = new PointLight(LAMP_COLOUR, 0, LAMP_REACH, 2);
    light.visible = false;
    scene.add(light);
    return light;
  });
  const chosen = { x: Infinity, z: Infinity, reach: 0 };

  function choose(x, z) {
    const near = [];
    const span = 7;
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let ix = cx - span; ix <= cx + span; ix++) {
      for (let iz = cz - span; iz <= cz + span; iz++) {
        for (const i of cells.get(`${ix},${iz}`) ?? []) near.push([Math.hypot(lamps.x[i] - x, lamps.z[i] - z), i]);
      }
    }
    near.sort((a, b) => a[0] - b[0]);
    // What is lit reaches as far as the furthest lamp chosen, less the stretch moved before choosing again.
    chosen.reach = near.length > lights.length ? near[lights.length][0] : span * CELL;
    chosen.x = x;
    chosen.z = z;
    lights.forEach((light, k) => {
      light.visible = k < near.length;
      if (!light.visible) return;
      const i = near[k][1];
      light.position.set(lamps.x[i], lamps.y[i] + lamps.mast[i] - 0.3, lamps.z[i]);
    });
  }

  return {
    count: lamps.count,
    /** Light the lamps around a point. */
    step(x, z, lit = true) {
      // Unlit, they are out of the scene: a light of no strength costs as much as any other.
      if (!lit) {
        if (chosen.x !== Infinity) for (const light of lights) light.visible = false;
        chosen.x = chosen.z = Infinity;
        return;
      }
      if (Math.hypot(x - chosen.x, z - chosen.z) > 12) choose(x, z);
      const edge = chosen.reach - 12;
      for (const light of lights) {
        if (!light.visible) continue;
        const d = Math.hypot(light.position.x - x, light.position.z - z);
        light.intensity = LAMP_CANDELA * Math.min(1, Math.max(0, (edge - d) / 30));
      }
    },
    reach: () => chosen.reach,
  };
}

// The road to carry on along from the end of one: the road that starts or ends
// there and turns the least, as { road, along, direction }, or null at a dead end.
function nextRoad(roads, current, [x, , z], heading) {
  let best = null;
  for (const road of roads) {
    if (road === current || !DRIVABLE.has(road.kind) || road.points.length < 2) continue;
    for (const [at, direction] of [[0, 1], [road.points.length - 1, -1]]) {
      const p = road.points[at];
      if (Math.hypot(p[0] - x, p[2] - z) > 1.5) continue;
      const q = road.points[at + direction];
      const way = Math.atan2(q[2] - p[2], q[0] - p[0]) - heading;
      const turn = Math.abs(Math.atan2(Math.sin(way), Math.cos(way)));
      if (!best || turn < best.turn) best = { road, direction, turn };
    }
  }
  return best && best.turn < 2.4 ? best : null;
}

// Somewhere to drive when no route is asked for: from the middle of a road to
// its end, and on along the roads that turn the least, for `length` metres.
function wander(roads, first, length = 4000) {
  const path = first.points.slice(Math.floor(first.points.length / 2));
  let road = first;
  const seen = new Set([first]);
  while (pathLength(path) < length) {
    const [q, p] = [path.at(-2), path.at(-1)];
    const next = nextRoad(roads, road, p, Math.atan2(p[2] - q[2], p[0] - q[0]));
    if (!next || seen.has(next.road)) break;
    seen.add((road = next.road));
    path.push(...(next.direction > 0 ? road.points : [...road.points].reverse()).slice(1));
  }
  return path;
}

// The longest road that passes within `reach` metres of a point.
function longestRoad(roads, [x, z], reach = 350) {
  return roads.filter((road) => DRIVABLE.has(road.kind) && !road.bridge && road.points.length > 3 && road.points.some((p) => Math.hypot(p[0] - x, p[2] - z) < reach)).sort((a, b) => pathLength(b.points) - pathLength(a.points))[0];
}

// What marks a route on the ground: a small light every ten metres along it,
// and a gate of two posts of light where it ends. Returns the gate, to be shown or not.
function markRoute(scene, path) {
  const glow = (colour, strength) => {
    const material = new MeshBasicNodeMaterial();
    material.colorNode = vec3(...new Color(colour).toArray()).mul(strength);
    return material;
  };
  const places = [];
  let left = 0;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const span = Math.hypot(b[0] - a[0], b[2] - a[2]);
    for (; left < span; left += 10) places.push(a.map((v, k) => v + ((b[k] - v) * left) / span));
    left -= span;
  }
  const studs = new InstancedMesh(new BoxGeometry(0.3, 0.05, 0.3), glow('#5fd0ff', 7), places.length);
  const matrix = new Matrix4();
  places.forEach(([x, y, z], i) => studs.setMatrixAt(i, matrix.makeTranslation(x, y + 0.03, z)));
  studs.frustumCulled = false;
  scene.add(studs);

  const [q, end] = [path.at(-2), path.at(-1)];
  const along = Math.atan2(end[2] - q[2], end[0] - q[0]);
  const post = new CylinderGeometry(0.09, 0.09, 6, 8).translate(0, 3, 0);
  const gate = new Group();
  for (const side of [-1, 1]) {
    const mesh = new Mesh(post, glow('#7dffb0', 9));
    mesh.position.set(end[0] - Math.sin(along) * 5.5 * side, end[1], end[2] + Math.cos(along) * 5.5 * side);
    gate.add(mesh);
  }
  scene.add(gate);
  return gate;
}

async function start() {
  const canvas = document.getElementById('scene');
  const renderer = new WebGPURenderer({ canvas, antialias: false });
  if (query.get('lights') !== 'plain') renderer.lighting = new ClusteredLighting(256, 32, 24, 64);
  await renderer.init();
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;

  const manifest = await loadManifest(DATA);
  const frame = createFrame(manifest.origin);
  const world = await loadWorld({ base: DATA, overlays: OVERLAYS, manifest, frame, around: frame.toUtm(...frame.lonLatToLocal(...START)) });

  const scene = new Scene();
  scene.fog = new FogExp2(FOG, 0.0045);
  createSky(scene, renderer);
  // The lamps' light, stopped by buildings (lamplight.js), or three's own lights, which pass through them: key L.
  const [boxX, boxZ] = frame.toLocal(world.bounds.west, world.bounds.north);
  const lamplight = createLampLight({ lamps: world.lamps, box: { x: boxX, z: boxZ, size: world.bounds.east - world.bounds.west }, reach: LAMP_REACH, colour: new Color(LAMP_COLOUR), candela: LAMP_CANDELA });
  const decks = addGround(scene, world.ground, lamplight);
  const lamps = createLamps(scene, world.lamps);

  // The way to be driven: a route from its start to its end by the shortest way along the roads,
  // or from the middle of a road onwards. ?road=Knippelsbro is the longest stretch of that name.
  let path;
  if (ROUTE) {
    const graph = createGraph(world.roads);
    const [a, b] = [ROUTE.from, ROUTE.to].map((lonLat) => nearestNode(graph, ...frame.lonLatToLocal(...lonLat)));
    path = shortestPath(graph, a, b);
    if (!path || path.length < 2) throw new Error(`There is no way along the roads for the route "${ROUTE.id}"`);
  } else {
    const named = world.roads.filter((road) => road.name === query.get('road') && road.points.length > 2).sort((x, y) => y.points.length - x.points.length)[0];
    path = wander(world.roads, named ?? longestRoad(world.roads, frame.lonLatToLocal(...START)));
  }
  const from = path[0];
  const gate = ROUTE ? markRoute(scene, path) : null;
  const buildings = await addBuildings(scene, manifest, frame, path, lamplight);
  const tiles = buildings.length;
  const box = { x: boxX, z: boxZ, size: world.bounds.east - world.bounds.west };
  const solid = createSolid(buildings, box);
  const trees = addTrees(scene, await loadTrees({ trees: manifest.trees, base: DATA }), frame, box, lamplight);

  // Moonlight: weak, with a direction, and it casts shadows around the car.
  const moon = new DirectionalLight('#8fa6d6', 0.3);
  moon.castShadow = true;
  moon.shadow.mapSize.set(2048, 2048);
  Object.assign(moon.shadow.camera, { left: -160, right: 160, top: 160, bottom: -160, near: 1, far: 900 });
  moon.shadow.bias = -0.0004;
  moon.shadow.normalBias = 0.3;
  scene.add(moon, moon.target);
  const moonFrom = new Vector3(-0.45, 0.6, 0.35).normalize().multiplyScalar(400);

  const model = createCar({ scene, lamplight });
  const car = model.group;

  // What smooth surfaces mirror where the screen has nothing to show them: the
  // street around the car, drawn anew into six small pictures every so often.
  // A rougher surface reads a smaller, blurrier copy of them (their mipmaps).
  // three's own way of blurring an environment takes most of a second each
  // time, which is why the pictures are not handed to it as `scene.environment`.
  // There are two sets of pictures: one is drawn into while the other is the one mirrored, by turns,
  // since the street being drawn into them mirrors its surroundings too.
  const sets = [0, 1].map(() => new CubeRenderTarget(PROBE_SIZE, { type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter }));
  const probes = sets.map((set) => {
    const probe = new CubeCamera(0.5, PROBE_FAR, set);
    probe.coordinateSystem = renderer.coordinateSystem;
    probe.updateCoordinateSystem();
    return probe;
  });
  const readers = []; // the nodes that read the pictures, to be pointed at the newer set
  let newest = 0;
  class Surroundings extends Node {
    constructor() {
      super('vec4');
    }
    setup(builder) {
      const { getUV, getTextureLevel } = builder.context;
      const reader = cubeTexture(sets[newest].texture, getUV()).level(getTextureLevel().mul(Math.log2(PROBE_SIZE) - 1));
      readers.push(reader);
      return reader;
    }
  }
  const surroundings = new Surroundings();
  // The six pictures are drawn one a frame, from where the car was at the first of them,
  // so that no frame carries all six: `face` is the next to draw, 6 when the set is done.
  let probed = -Infinity;
  let face = 6;
  function mirror(frameNumber) {
    const wanted = on.probe ? surroundings : null;
    if (scene.environmentNode !== wanted) {
      scene.environmentNode = wanted;
      scene.traverse((object) => object.material && (object.material.needsUpdate = true));
    }
    if (!on.probe) return;
    const probe = probes[1 - newest];
    if (face === 6 && frameNumber - probed >= PROBE_EVERY) {
      probed = frameNumber;
      face = 0;
      probe.position.set(car.position.x, car.position.y + 1.6, car.position.z);
      probe.updateMatrixWorld();
    }
    if (face === 6) return;
    // The smaller, blurrier copies are made when the last of the six is drawn.
    probe.renderTarget.texture.mipmapsAutoUpdate = face === 5;
    car.visible = false;
    renderer.setRenderTarget(probe.renderTarget, face);
    renderer.render(scene, probe.children[face]);
    renderer.setRenderTarget(null);
    car.visible = true;
    if (++face < 6) return;
    newest = 1 - newest;
    for (const reader of readers) reader.value = sets[newest].texture;
  }

  car.position.y = from[1]; // on the road it starts on, which may be a bridge
  const camera = new PerspectiveCamera(58, 1, 0.3, 5000);

  // --- The frame: the scene, then what is worked out from the picture of it ---
  const scenePass = pass(scene, camera);
  scenePass.setMRT(mrt({ output, normal: packNormalToRGB(normalView), metalrough: vec2(metalness, roughness), velocity }));
  const colour = scenePass.getTextureNode('output');
  const depth = scenePass.getTextureNode('depth');
  const packedNormal = scenePass.getTextureNode('normal');
  const normal = sample((uv) => unpackRGBToNormal(packedNormal.sample(uv)));
  const metalRough = scenePass.getTextureNode('metalrough');
  const motion = scenePass.getTextureNode('velocity');

  // At half the picture's size, which cannot be told from the whole of it.
  const occlusion = ao(depth, normal, camera);
  occlusion.resolutionScale = 0.5;
  // three weighs a mirror image by how much of a metal the surface is, so only metal shows one
  // (the car, a metal roof): the rest of the picture is left out of the search, which was most of
  // a frame's cost. The picture is the same for it.
  const reflections = ssr(colour, depth, normal, { metalnessNode: metalRough.r, roughnessNode: metalRough.g, reflectNonMetals: false, camera });
  reflections.maxDistance.value = 60;
  reflections.thickness.value = 0.6;
  reflections.quality.value = 0.6;

  const pipeline = new RenderPipeline(renderer);
  const on = { reflections: query.get('ssr') !== '0', occlusion: query.get('ao') !== '0', bloom: query.get('bloom') !== '0', baked: query.get('lamps') !== 'lights', probe: query.get('probe') !== '0', wet: query.get('wet') !== '0', smooth: query.get('aa') !== '0' };
  function compose() {
    let out = colour;
    if (on.occlusion) out = vec4(out.rgb.mul(occlusion.getTextureNode().r), out.a);
    if (on.reflections) {
      // A mirror image counts for as much as the surface mirrors: all of it on
      // metal, on anything else more the smoother it is and the lower it is looked along.
      const rough = metalRough.g;
      const facing = normal.z.abs().clamp(0, 1);
      const fresnel = facing.oneMinus().pow(5).mul(0.96).add(0.04);
      const share = mix(fresnel, 1, metalRough.r).mul(rough.oneMinus().pow(2)).mul(reflections.a);
      out = vec4(out.rgb.add(reflections.rgb.mul(share)), out.a);
    }
    // Edges are smoothed over time: each frame is drawn a part of a pixel aside and mixed with the last.
    if (on.smooth) out = traa(out, depth, motion, camera);
    if (on.bloom) out = out.add(bloom(out, 0.45, 0.5, 1.2));
    pipeline.outputNode = out;
    pipeline.needsUpdate = true;
    wetness.value = on.wet ? 1 : 0;
    lamplight.strength.value = on.baked ? LAMP_CANDELA : 0;
  }
  compose();

  // The picture is drawn at a share of the screen's pixels, so that a frame is done in time (pace.js):
  // about a full-HD picture's worth to start with, and fewer if frames come late.
  // ?share=0.5 holds it at that.
  const ratio = () => Math.min(devicePixelRatio || 1, 2);
  const held = Number(query.get('share')) || 0;
  const pace = createPace({ share: held || shareFor(START_PIXELS, canvas.clientWidth, canvas.clientHeight, ratio()) });
  // The first frame is drawn at every pixel of the screen. The clustered lights then set aside room
  // for the largest the picture can be; if it grew past what they have, they and every material
  // would be built anew, and that stops everything for a quarter of a second.
  let first = true;
  function resize() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    renderer.setPixelRatio(ratio() * (first ? 1 : pace.share));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  // --- Driving -------------------------------------------------------------------
  const keys = new Set();
  const views = ['chase', 'bonnet', 'high'];
  let view = query.get('view') ?? 'chase';
  // A route starts with the car standing at its start, for whoever drives; the autopilot is P.
  let auto = query.has('auto') ? query.get('auto') !== '0' : !ROUTE;
  addEventListener('keydown', (event) => {
    keys.add(event.code);
    if (event.code === 'KeyP') auto = !auto;
    if (event.code === 'KeyC') view = views[(views.indexOf(view) + 1) % views.length];
    if (event.code === 'KeyR') {
      restart();
      if (ROUTE) auto = false;
    }
    if (event.code === 'KeyN' && ROUTE) location.search = `?route=${ROUTES[(ROUTES.indexOf(ROUTE) + 1) % ROUTES.length].id}`;
    const toggle = { Digit1: 'reflections', Digit2: 'occlusion', Digit3: 'bloom', Digit4: 'wet', Digit5: 'smooth', Digit6: 'probe', KeyL: 'baked' }[event.code];
    if (toggle) {
      on[toggle] = !on[toggle];
      compose();
    }
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)) {
      if (event.code !== 'Space') auto = false;
      event.preventDefault();
    }
  });
  addEventListener('keyup', (event) => keys.delete(event.code));
  const pressed = (...codes) => codes.some((code) => keys.has(code));

  // What the car stands on: the ground, or a bridge's deck if one is over the
  // ground there and no more than a step above where the car is.
  const ray = new Raycaster();
  const down = new Vector3(0, -1, 0);
  const STEP = 1.2;
  function surfaceAt(x, z, from) {
    const ground = world.heightAt(x, z);
    ray.set(new Vector3(x, Math.max(from, ground) + STEP, z), down);
    ray.far = STEP + 4;
    const hit = ray.intersectObjects(decks, false)[0];
    return hit ? Math.max(ground, hit.point.y) : ground;
  }

  // The car (drive.js), the point of the way it is heading for, and the run against the clock:
  // the clock starts when the car first moves and stops at the gate. A run the autopilot had
  // a hand in is not a time to keep.
  const state = parked(0, 0, 0);
  const run = { along: 1, time: 0, going: false, done: false, helped: false, rolled: 0, lean: 0, squat: 0 };
  const bestKey = `street-best-${ROUTE?.id}`;
  let best = ROUTE ? Number(localStorage.getItem(bestKey)) || 0 : 0;
  function restart() {
    Object.assign(state, parked(from[0], from[2], Math.atan2(path[1][2] - from[2], path[1][0] - from[0])));
    Object.assign(run, { along: 1, time: 0, going: false, done: false, helped: false });
    car.position.y = from[1]; // on the road it starts on, which may be a bridge
    settled = false;
  }

  const CORNERS = [[2.15, 0.9], [2.15, -0.9], [-2.15, 0.9], [-2.15, -0.9], [2.15, 0], [-2.15, 0]];
  function drive(dt) {
    let controls;
    if (auto) {
      controls = steerAlong(state, path, run.along);
      run.along = controls.along;
      if (run.going) run.helped = true;
    } else {
      controls = {
        throttle: (pressed('KeyW', 'ArrowUp') ? 1 : 0) - (pressed('KeyS', 'ArrowDown') ? 1 : 0),
        steer: (pressed('KeyD', 'ArrowRight') ? 1 : 0) - (pressed('KeyA', 'ArrowLeft') ? 1 : 0),
      };
      run.along = ahead(state, path, run.along);
    }
    const before = forwardSpeed(state);
    const next = step(state, { ...controls, handbrake: pressed('Space') }, dt);
    // A building stops the car, when it is driven by hand: the autopilot keeps to the roads,
    // and some of those pass through gateways.
    const cos = Math.cos(state.heading);
    const sin = Math.sin(state.heading);
    if (!auto && CORNERS.some(([along, across]) => solid(next.x + cos * along - sin * across, next.z + sin * along + cos * across))) bump(state);
    else Object.assign(state, next);

    const speed = forwardSpeed(state);
    if (ROUTE && !run.done) {
      if (!run.going && Math.abs(speed) > 0.3) {
        run.going = true;
        run.helped = auto;
      }
      if (run.going) run.time += dt;
      const end = path.at(-1);
      if (Math.hypot(end[0] - state.x, end[2] - state.z) < 7 && Math.abs(end[1] - car.position.y) < 3) {
        run.done = true;
        if (!run.helped && (!best || run.time < best)) {
          best = run.time;
          localStorage.setItem(bestKey, String(best));
        }
      }
    }

    const y = surfaceAt(state.x, state.z, car.position.y);
    const pitch = Math.atan2(surfaceAt(state.x + cos * 1.35, state.z + sin * 1.35, y) - surfaceAt(state.x - cos * 1.35, state.z - sin * 1.35, y), WHEELBASE);
    car.position.set(state.x, y, state.z);
    car.rotation.set(0, -state.heading, pitch, 'YZX');
    // The body leans out of a bend and sits back as it pulls away.
    const ease = Math.min(1, dt * 2.5);
    const sideways = (speed * speed * Math.tan(state.steer)) / WHEELBASE;
    run.rolled += speed * dt;
    run.lean += (Math.max(-0.07, Math.min(0.07, sideways * 0.006)) - run.lean) * ease;
    run.squat += (Math.max(-0.03, Math.min(0.03, ((speed - before) / Math.max(dt, 1e-3)) * 0.003)) - run.squat) * ease;
    model.pose(state.steer, run.rolled, run.lean, run.squat);
    lamplight.setCar([state.x, y + HEIGHT / 2 + 0.06, state.z], state.heading, [LENGTH / 2, HEIGHT / 2 - 0.06, WIDTH / 2]);
    if (gate) gate.visible = !run.done || Math.floor(performance.now() / 250) % 2 === 0;
  }

  let settled = false;
  restart();

  const eye = new Vector3();
  const look = new Vector3();
  function follow(dt) {
    const cos = Math.cos(state.heading);
    const sin = Math.sin(state.heading);
    const y = car.position.y;
    const [back, up, ahead, rise] = { chase: [7.5, 2.4, 6, 1], bonnet: [-0.95, 1.05, 30, 0.6], high: [38, 30, 10, 0] }[view];
    eye.set(state.x - cos * back, y + up, state.z - sin * back);
    look.set(state.x + cos * ahead, y + rise, state.z + sin * ahead);
    const ease = settled && view !== 'bonnet' ? Math.min(1, dt * 5) : 1;
    settled = true;
    camera.position.lerp(eye, ease);
    // The faster, the wider the view.
    const fov = 58 + Math.min(16, Math.abs(forwardSpeed(state)) * 0.4);
    if (Math.abs(camera.fov - fov) > 0.05) {
      camera.fov += (fov - camera.fov) * Math.min(1, dt * 3);
      camera.updateProjectionMatrix();
    }
    camera.lookAt(look);
    moon.target.position.set(Math.round(state.x / 4) * 4, y, Math.round(state.z / 4) * 4);
    moon.position.copy(moon.target.position).add(moonFrom);
  }

  // The shadows are drawn once a frame, for the frame itself: not again for each picture of the surroundings.
  const shadows = [];
  scene.traverse((object) => object.isLight && object.castShadow && shadows.push(object.shadow));
  for (const shadow of shadows) shadow.autoUpdate = false;

  // The pace goes by when the graphics card has finished each frame, which is what tells whether it
  // keeps up: the browser goes on asking for frames in time for a good while after it has fallen behind.
  // A new size is taken at the start of the next frame.
  const queue = renderer.backend.device?.queue;
  let finishedAt = 0;
  let resized = false;
  function finished() {
    const at = performance.now();
    if (finishedAt && !held && !document.hidden && pace.frame(at - finishedAt, at) !== null) resized = true;
    finishedAt = at;
  }

  let ticks = 0;
  let last = performance.now();
  let frames = 0;
  let since = last;
  let fps = 0;
  const describe = () =>
    [
      `${fps.toFixed(0)} fps   ${canvas.width} × ${canvas.height} drawn, ${Math.round(pace.share * 100)}% of the screen's   ${renderer.info.render.drawCalls ?? renderer.info.render.calls} calls   ${((renderer.info.render.triangles ?? 0) / 1e6).toFixed(2)} M triangles`,
      `${ROUTE ? `${ROUTE.name}, ${(pathLength(path) / 1000).toFixed(2)} km   R again   N next route   ` : ''}P autopilot ${auto ? 'on' : 'off'}`,
      `${world.lamps.count} lamps: ${on.baked ? 'all lit, stopped by buildings' : `${LAMPS_LIT} lit within ${lamps.reach().toFixed(0)} m, through buildings`} (L)   ${tiles} building tiles   ${trees} trees`,
      `1 reflections ${on.reflections ? 'on' : 'off'}   2 occlusion ${on.occlusion ? 'on' : 'off'}   3 bloom ${on.bloom ? 'on' : 'off'}   4 wet ${on.wet ? 'on' : 'off'}   5 smooth edges ${on.smooth ? 'on' : 'off'}   6 mirror the surroundings ${on.probe ? 'on' : 'off'}   C camera: ${view}`,
    ].join('\n');

  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (resized) {
      resized = false;
      resize();
    }
    drive(dt);
    follow(dt);
    lamps.step(state.x + Math.cos(state.heading) * 40, state.z + Math.sin(state.heading) * 40, !on.baked);
    mirror(ticks++);
    for (const shadow of shadows) shadow.needsUpdate = true;
    pipeline.render();
    if (first) {
      first = false;
      resize();
    }
    if (queue) queue.onSubmittedWorkDone().then(finished);
    else finished();
    frames++;
    if (now - since > 500) {
      fps = (frames * 1000) / (now - since);
      frames = 0;
      since = now;
      hud.textContent = describe();
    }
    if (race) {
      const left = pathLength([[state.x, 0, state.z], ...path.slice(run.along)]);
      const kmh = `${Math.abs(forwardSpeed(state) * 3.6).toFixed(0)} km/h`;
      if (!ROUTE) race.textContent = kmh;
      else if (run.done) race.textContent = `${clock(run.time)}${run.helped ? '  (autopilot)' : best === run.time ? '  best' : ''}\nR to go again`;
      else race.textContent = `${clock(run.time)}   ${kmh}   ${left.toFixed(0)} m to go${best ? `   best ${clock(best)}` : ''}${run.going ? '' : '\nW or ↑ to go'}`;
    }
    window.__street = { fps, state, run, solid, speed: forwardSpeed(state), renderer, share: pace.share, ready: true };
  });
}

start().catch((error) => {
  console.error(error);
  hud.textContent = `Could not start: ${error.message}`;
});
