// A spike, to be thrown away: a few square kilometres of the city by night at
// street level, drawn with three's WebGPU renderer. The ground is triangles by
// kind of surface, the street lamps are lights, and the frame goes through
// screen-space reflections, ambient occlusion and bloom. A car drives on it.
//
//   arrows / WASD   drive          space  brake
//   P               autopilot along the longest road
//   C               camera: chase, bonnet, high
//   1 2 3 4 5 6     reflections, occlusion, bloom, wet ground, smooth edges, mirrored surroundings on and off
//
//   L               lamps: their light worked out with buildings in the way, or three's lights
//
// ?lamps=lights starts with three's lights. For those, ?lights=plain uses the
// ordinary ones (fewer lamps lit) in place of the clustered, and ?lit=N sets how many.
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
import { createLampLight } from './lamplight.js';
import { loadWorld } from './world.js';

const DATA = `${import.meta.env.BASE_URL}data/`;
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
const BUILDING_REACH = 1100; // metres from the start that buildings are loaded within
const FOG = '#0b0e15';
const PROBE_SIZE = 128; // pixels along a side of each of the six pictures of the surroundings
const PROBE_EVERY = 20; // frames between drawing them anew
// Where the drive starts, as longitude and latitude: ?at=12.59,55.68. Nyhavn unless said.
const START = (query.get('at') ?? '12.5905,55.6800').split(',').map(Number);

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

async function addBuildings(scene, manifest, frame, [x, z], lamplight) {
  const tiling = createBuildingTiling(manifest.buildings).detail;
  const material = new MeshStandardNodeMaterial({ side: DoubleSide, shadowSide: DoubleSide, vertexColors: true, flatShading: true });
  const surface = attribute('surface', 'vec2');
  material.roughnessNode = surface.x;
  material.metalnessNode = surface.y;
  material.emissiveNode = lamplight.light({ albedo: attribute('color', 'vec3'), roughness: surface.x, metalness: surface.y });
  const loader = new GLTFLoader();
  const colour = new Color();
  const keys = tiling.near(...frame.toUtm(x, z), BUILDING_REACH);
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
      if (Math.hypot(x - chosen.x, z - chosen.z) > 12) choose(x, z);
      const edge = chosen.reach - 12;
      for (const light of lights) {
        if (!light.visible) continue;
        const d = Math.hypot(light.position.x - x, light.position.z - z);
        light.intensity = lit ? LAMP_CANDELA * Math.min(1, Math.max(0, (edge - d) / 30)) : 0;
      }
    },
    reach: () => chosen.reach,
  };
}

function createCar(scene) {
  const car = new Group();
  const paint = new MeshPhysicalNodeMaterial({ color: '#a80f1c', metalness: 0.7, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.04 });
  const glass = new MeshPhysicalNodeMaterial({ color: '#05070a', metalness: 0, roughness: 0.03 });
  const rubber = new MeshStandardNodeMaterial({ color: '#0c0c0d', roughness: 0.9 });
  const add = (geometry, material, x, y, z) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    car.add(mesh);
    return mesh;
  };
  // The car faces along +x.
  add(new BoxGeometry(4.3, 0.55, 1.8), paint, 0, 0.6, 0);
  add(new BoxGeometry(2.1, 0.5, 1.6), glass, -0.25, 1.1, 0);
  add(new BoxGeometry(1.9, 0.05, 1.55), paint, -0.25, 1.37, 0);
  const wheel = new CylinderGeometry(0.33, 0.33, 0.24, 16).rotateX(Math.PI / 2);
  for (const [x, z] of [[1.35, 0.82], [1.35, -0.82], [-1.35, 0.82], [-1.35, -0.82]]) add(wheel, rubber, x, 0.33, z);

  const glow = (colour, strength) => {
    const material = new MeshBasicNodeMaterial();
    material.colorNode = vec3(...new Color(colour).toArray()).mul(strength);
    return material;
  };
  const white = glow('#dfe8ff', 12);
  const red = glow('#ff1408', 3);
  for (const z of [0.62, -0.62]) {
    add(new BoxGeometry(0.06, 0.14, 0.36), white, 2.16, 0.68, z).castShadow = false;
    add(new BoxGeometry(0.06, 0.12, 0.42), red, -2.16, 0.72, z).castShadow = false;
    const beam = new SpotLight('#dfe8ff', 1100, 90, 0.42, 0.8, 2);
    beam.position.set(2.2, 0.7, z);
    beam.target.position.set(30, -1.6, z * 1.4);
    car.add(beam, beam.target);
    if (z > 0) {
      beam.castShadow = true;
      beam.shadow.mapSize.set(1024, 1024);
      beam.shadow.camera.near = 0.5;
      beam.shadow.camera.far = 90;
      beam.shadow.bias = -0.0005;
    }
  }
  const tail = new PointLight('#ff1408', 3, 8, 2);
  tail.position.set(-2.5, 0.7, 0);
  car.add(tail);
  scene.add(car);
  return car;
}

const DRIVABLE = new Set(['primary', 'secondary', 'tertiary', 'residential', 'unclassified']);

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
      const turn = Math.abs(Math.atan2(Math.sin(Math.atan2(q[2] - p[2], q[0] - p[0]) - heading), Math.cos(Math.atan2(q[2] - p[2], q[0] - p[0]) - heading)));
      if (!best || turn < best.turn) best = { road, along: at + direction, direction, turn };
    }
  }
  return best && best.turn < 2.4 ? best : null;
}

// The longest road that passes within `reach` metres of a point, as a line to drive along.
function longestRoad(roads, [x, z], reach = 350) {
  const length = (points) => points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i][0], p[2] - points[i][2]), 0);
  return roads.filter((road) => DRIVABLE.has(road.kind) && !road.bridge && road.points.some((p) => Math.hypot(p[0] - x, p[2] - z) < reach)).map((road) => ({ road, length: length(road.points) })).sort((a, b) => b.length - a.length)[0];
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

  // ?road=Knippelsbro starts on the longest stretch of that name, bridge or not.
  const named = world.roads.filter((road) => road.name === query.get('road') && road.points.length > 2).sort((a, b) => b.points.length - a.points.length)[0];
  const route = named ? { road: named } : longestRoad(world.roads, frame.lonLatToLocal(...START));
  const from = route.road.points[Math.floor(route.road.points.length / 2)];
  const buildings = await addBuildings(scene, manifest, frame, [from[0], from[2]], lamplight);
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

  const car = createCar(scene);

  // What smooth surfaces mirror where the screen has nothing to show them: the
  // street around the car, drawn anew into six small pictures every so often.
  // A rougher surface reads a smaller, blurrier copy of them (their mipmaps).
  // three's own way of blurring an environment takes most of a second each
  // time, which is why the pictures are not handed to it as `scene.environment`.
  // There are two sets of pictures: one is drawn into while the other is the one mirrored, by turns,
  // since the street being drawn into them mirrors its surroundings too.
  const sets = [0, 1].map(() => new CubeRenderTarget(PROBE_SIZE, { type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter }));
  const probes = sets.map((set) => new CubeCamera(0.5, 800, set));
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
  let probed = -Infinity;
  function mirror(frameNumber) {
    const wanted = on.probe ? surroundings : null;
    if (scene.environmentNode !== wanted) {
      scene.environmentNode = wanted;
      scene.traverse((object) => object.material && (object.material.needsUpdate = true));
    }
    if (!on.probe || frameNumber - probed < PROBE_EVERY) return;
    probed = frameNumber;
    const next = 1 - newest;
    probes[next].position.set(car.position.x, car.position.y + 1.6, car.position.z);
    car.visible = false;
    probes[next].update(renderer, scene);
    car.visible = true;
    newest = next;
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

  const occlusion = ao(depth, normal, camera);
  const reflections = ssr(colour, depth, normal, { metalnessNode: metalRough.r, roughnessNode: metalRough.g, reflectNonMetals: true, camera });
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

  function resize() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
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
  let auto = query.get('auto') !== '0';
  addEventListener('keydown', (event) => {
    keys.add(event.code);
    if (event.code === 'KeyP') auto = !auto;
    if (event.code === 'KeyC') view = views[(views.indexOf(view) + 1) % views.length];
    const toggle = { Digit1: 'reflections', Digit2: 'occlusion', Digit3: 'bloom', Digit4: 'wet', Digit5: 'smooth', Digit6: 'probe', KeyL: 'baked' }[event.code];
    if (toggle) {
      on[toggle] = !on[toggle];
      compose();
    }
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)) {
      if (event.code !== 'Space' && event.code !== 'KeyP') auto = false;
      event.preventDefault();
    }
  });
  addEventListener('keyup', (event) => keys.delete(event.code));
  const held = (...codes) => codes.some((code) => keys.has(code));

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

  const state = { x: from[0], z: from[2], heading: 0, speed: 0, steer: 0, along: 0, direction: 1 };
  // Where the autopilot is on its road: the index of the point it is heading for.
  let road = route.road;
  let points = road.points;
  state.along = Math.floor(points.length / 2) + 1;
  state.heading = Math.atan2(points[state.along][2] - from[2], points[state.along][0] - from[0]);

  function drive(dt) {
    let throttle = 0;
    let steer = 0;
    if (auto) {
      let target = points[state.along];
      while (Math.hypot(target[0] - state.x, target[2] - state.z) < 6) {
        if (state.along + state.direction < 0 || state.along + state.direction >= points.length) {
          const next = nextRoad(world.roads, road, target, state.heading);
          if (next) {
            road = next.road;
            points = road.points;
            state.along = next.along - next.direction;
            state.direction = next.direction;
          } else {
            state.direction *= -1;
          }
        }
        state.along += state.direction;
        target = points[state.along];
      }
      const wanted = Math.atan2(target[2] - state.z, target[0] - state.x);
      const off = Math.atan2(Math.sin(wanted - state.heading), Math.cos(wanted - state.heading));
      steer = Math.max(-1, Math.min(1, off * 2));
      throttle = state.speed < (Math.abs(off) > 0.5 ? 5 : 13) ? 0.6 : 0;
    } else {
      throttle = (held('KeyW', 'ArrowUp') ? 1 : 0) - (held('KeyS', 'ArrowDown') ? 0.7 : 0);
      steer = (held('KeyD', 'ArrowRight') ? 1 : 0) - (held('KeyA', 'ArrowLeft') ? 1 : 0);
    }
    const brake = held('Space') ? 14 : 0;
    state.speed += (throttle * 7 - state.speed * 0.12 - Math.sign(state.speed) * (brake + 0.3)) * dt;
    if (Math.abs(state.speed) < 0.05 && !throttle) state.speed = 0;
    const limit = 0.55 / (1 + Math.abs(state.speed) * 0.06);
    state.steer += (steer * limit - state.steer) * Math.min(1, dt * 6);
    state.heading += (state.speed / 2.7) * Math.tan(state.steer) * dt;
    const nx = state.x + Math.cos(state.heading) * state.speed * dt;
    const nz = state.z + Math.sin(state.heading) * state.speed * dt;
    // A building stops the car, when it is driven by hand: the autopilot keeps to the roads,
    // and some of those pass through gateways.
    const c = Math.cos(state.heading);
    const d = Math.sin(state.heading);
    const hit = !auto && [[2.15, 0.9], [2.15, -0.9], [-2.15, 0.9], [-2.15, -0.9], [2.15, 0], [-2.15, 0]].some(([along, across]) => solid(nx + c * along - d * across, nz + d * along + c * across));
    if (hit) {
      state.speed *= -0.25;
    } else {
      state.x = nx;
      state.z = nz;
    }

    const cos = Math.cos(state.heading);
    const sin = Math.sin(state.heading);
    const y = surfaceAt(state.x, state.z, car.position.y);
    const pitch = Math.atan2(surfaceAt(state.x + cos * 1.35, state.z + sin * 1.35, y) - surfaceAt(state.x - cos * 1.35, state.z - sin * 1.35, y), 2.7);
    car.position.set(state.x, y, state.z);
    car.rotation.set(0, -state.heading, pitch, 'YZX');
  }

  const eye = new Vector3();
  const look = new Vector3();
  let settled = false;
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
    camera.lookAt(look);
    moon.target.position.set(Math.round(state.x / 4) * 4, y, Math.round(state.z / 4) * 4);
    moon.position.copy(moon.target.position).add(moonFrom);
  }

  let ticks = 0;
  let last = performance.now();
  let frames = 0;
  let since = last;
  let fps = 0;
  const describe = () =>
    [
      `${fps.toFixed(0)} fps   ${renderer.info.render.drawCalls ?? renderer.info.render.calls} calls   ${((renderer.info.render.triangles ?? 0) / 1e6).toFixed(2)} M triangles`,
      `${(state.speed * 3.6).toFixed(0)} km/h on ${road.name ?? road.kind}${auto ? '   (autopilot, P)' : ''}`,
      `${world.lamps.count} lamps: ${on.baked ? 'all lit, stopped by buildings' : `${LAMPS_LIT} lit within ${lamps.reach().toFixed(0)} m, through buildings`} (L)   ${tiles} building tiles   ${trees} trees`,
      `1 reflections ${on.reflections ? 'on' : 'off'}   2 occlusion ${on.occlusion ? 'on' : 'off'}   3 bloom ${on.bloom ? 'on' : 'off'}   4 wet ${on.wet ? 'on' : 'off'}   5 smooth edges ${on.smooth ? 'on' : 'off'}   6 mirror the surroundings ${on.probe ? 'on' : 'off'}   C camera: ${view}`,
    ].join('\n');

  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    drive(dt);
    follow(dt);
    lamps.step(state.x + Math.cos(state.heading) * 40, state.z + Math.sin(state.heading) * 40, !on.baked);
    mirror(ticks++);
    pipeline.render();
    frames++;
    if (now - since > 500) {
      fps = (frames * 1000) / (now - since);
      frames = 0;
      since = now;
      hud.textContent = describe();
    }
    window.__street = { fps, state, solid, ready: true };
  });
}

start().catch((error) => {
  console.error(error);
  hud.textContent = `Could not start: ${error.message}`;
});
