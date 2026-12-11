// Wiring only: load the data, build the scene and the interface, and connect
// them through the store. The scene never touches the page outside its canvas,
// and the interface never touches three.
import './style.css';
import { loadBuildings } from './data/buildings.js';
import { parseLampLight } from './data/lamplight.js';
import { lampsOf } from './data/lamps.js';
import { loadManifest } from './data/manifest.js';
import { loadTerrain } from './data/terrain.js';
import { loadTrees } from './data/trees.js';
import { createFrame, gridConvergence } from './geo/projection.js';
import { viewRange } from './geo/view.js';
import { DEFAULT_MODE } from './modes.js';
import { connectOverlays } from './overlays.js';
import { createBuildingScene } from './scene/buildings.js';
import { createCamera } from './scene/camera.js';
import { createNight } from './scene/night.js';
import { createPicking } from './scene/picking.js';
import { createProjector } from './scene/projector.js';
import { createRenderer } from './scene/renderer.js';
import { createSky } from './scene/sky.js';
import { createTerrainScene } from './scene/terrain.js';
import { createTreeScene } from './scene/trees.js';
import { connectSelection } from './select.js';
import { createStore } from './state.js';
import { NIGHT_SOURCE, SOURCES, showAttribution } from './ui/attribution.js';
import { connectCompass } from './ui/compass.js';
import { connectDetails } from './ui/details.js';
import { cameraFromHash, connectHash } from './ui/hash.js';
import { connectModes } from './ui/modes.js';
import { connectNight, nightFromSearch } from './ui/night.js';
import { connectOverlayPanel } from './ui/overlays.js';
import { connectScale } from './ui/scale.js';
import { connectZoom } from './ui/zoom.js';

const DATA = `${import.meta.env.BASE_URL}data/`;
const OVERLAYS = `${import.meta.env.BASE_URL}overlays/`;

// The view the page opens with, unless the URL names another.
const START = '#15.3/55.6632/12.5743/-17/60';

const MAX_TILES = 48; // detailed terrain tiles kept; each is a square kilometre, with its picture
const NARROW = 640; // CSS pixels: up to this width the page is laid out for a phone (style.css)
const SHADOW_SIZE = 4096; // texels along a side of the sun's shadow map
const MAX_ANISOTROPY = 8; // samples along the line of sight for the ground's picture at a low angle
// Detailed tiles are loaded within this many metres of the point looked at: more
// from further away, up to a limit. From high up the coarse grid is all it takes.
const detailRadius = (distance) => (distance > 8000 ? 0 : Math.min(Math.max(distance * 1.2, 1200), 2200));

// Building tiles kept: every coarse one there is, and detailed ones of 500 m.
const MAX_BUILDING_TILES = { coarse: 64, detail: 120 };
const BUILDING_FETCHES = { coarse: 2, detail: 4 }; // at a time
// Buildings get their real shape within this many metres of the point looked at.
// From far away they are the coarse tiles' blocks, which is all that can be seen.
const buildingRadius = (distance) => (distance > 5000 ? 0 : Math.min(Math.max(distance * 2, 1000), 2200));

async function start() {
  const manifest = await loadManifest(DATA);
  const frame = createFrame(manifest.origin);
  const state = createStore({ camera: null, viewport: { width: 1, height: 1 }, mode: DEFAULT_MODE, hover: null, selection: null, trees: true, night: nightFromSearch(location.search) });

  const { renderer, scene, pickScene, limits, invalidate, beforeDraw, setCamera, setSun, frames, drawn } = await createRenderer({
    canvas: document.getElementById('scene'),
    state,
  });
  const { viewport } = state.get();
  state.set({ camera: cameraFromHash(location.hash, viewport) ?? cameraFromHash(START, viewport) });

  let ground = null;
  let overlays = null;
  const terrain = await loadTerrain({
    terrain: manifest.terrain,
    ground: manifest.ground,
    base: DATA,
    limit: MAX_TILES,
    onLoad(kx, ky, grid, image) {
      ground.show(kx, ky, grid, image);
      overlays?.terrainChanged(kx, ky);
      invalidate();
    },
    onDrop(kx, ky) {
      ground.hide(kx, ky);
      overlays?.terrainChanged(kx, ky);
    },
  });
  ground = createTerrainScene({
    scene,
    pickScene,
    frame,
    tiling: terrain.tiling,
    images: terrain.images,
    coarse: terrain.coarse,
    anisotropy: Math.min(MAX_ANISOTROPY, limits.anisotropy),
  });
  terrain.overview
    .then((pictures) => {
      ground.setOverview(pictures);
      invalidate();
    })
    .catch((error) => console.error(error));

  const [lon, lat] = frame.localToLonLat(0, 0);
  const sky = createSky({
    scene,
    renderer,
    convergence: gridConvergence(lon, lat),
    shadowSize: Math.min(SHADOW_SIZE, limits.textureSize),
    preset: state.get().night ? 'night' : 'day',
  });
  setSun(sky.sunlight);

  let city = null;
  const buildings = loadBuildings({
    buildings: manifest.buildings,
    base: DATA,
    limits: MAX_BUILDING_TILES,
    concurrency: BUILDING_FETCHES,
    onLoad: (level, key, tile) => city.show(level, key, tile).catch((error) => console.error(error)),
    onDrop: (level, key) => city.hide(level, key),
  });
  city = createBuildingScene({ scene, pickScene, frame, tiling: buildings.tiling, invalidate, reshaped: sky.touch });
  let forest = null;
  let marked = '';
  let ringed = null;
  const mark = ({ mode, hover, selection }) => {
    city.setMode(mode);
    const ids = (kind) => [hover, selection?.highlight].filter((thing) => thing?.kind === kind).map((thing) => thing.id);
    city.setHighlight(ids('building'));
    const trees = [...new Set(ids('tree'))];
    if (forest && trees.join() !== marked) {
      marked = trees.join();
      forest.mark(trees);
    }
    const spot = selection?.marker ?? null;
    if (overlays && spot !== ringed) {
      ringed = spot;
      overlays.mark(spot);
    }
  };
  state.subscribe(mark);

  const { camera, update } = createCamera({
    canvas: renderer.domElement,
    frame,
    area: manifest.area,
    heightAt: terrain.heightAt,
    state,
    invalidate,
  });
  beforeDraw(update);
  // Ground far from the eye is drawn from fewer of its samples: a few tiles a
  // frame, and another frame while there are more to change.
  beforeDraw(() => {
    if (ground.refine(camera.position) > 0) invalidate();
  });

  const picking = createPicking({ canvas: renderer.domElement, renderer, pickScene, camera, buildings: city, state, beforeDraw });
  const projector = createProjector({ camera, state });

  // Follow the view: haze at the right distance, detailed ground around the
  // point looked at.
  let seen = null;
  const follow = ({ camera: view, trees }) => {
    forest?.show(trees);
    if (view === seen) return;
    seen = view;
    const range = viewRange(view.distance);
    sky.setRange(range);
    const [x, z] = frame.lonLatToLocal(view.lon, view.lat);
    const [east, north] = frame.toUtm(x, z);
    sky.look({ target: [x, terrain.heightAt(east, north), z], distance: view.distance, pitch: view.pitch });
    const radius = detailRadius(view.distance);
    terrain.want(radius ? terrain.tiling.near(east, north, radius) : []);
    const shapes = buildingRadius(view.distance);
    buildings.want({ east, north, coarseRadius: range.fogFar, detailRadius: shapes });
    city.setDetail(shapes > 0);
    forest?.look(view, camera);
  };
  state.subscribe(follow);
  follow(state.get());

  setCamera(camera);

  // The trees arrive after the ground is on screen.
  let treeTable = null;
  loadTrees({ trees: manifest.trees, base: DATA })
    .then((table) => {
      treeTable = table;
      forest = createTreeScene({ scene, pickScene, frame, table, invalidate, reshaped: sky.touch });
      beforeDraw(forest.step);
      forest.show(state.get().trees);
      forest.look(state.get().camera, camera);
      mark(state.get());
      invalidate();
      window.app.trees = forest;
    })
    .catch((error) => console.error(error));

  overlays = connectOverlays({
    state,
    scene,
    projector,
    frame,
    terrain,
    base: OVERLAYS,
    beforeDraw,
    invalidate,
    depths: picking.depths,
    labels: document.getElementById('labels'),
  });

  // Day or night. The street lamps are the overlay of street lights, read the
  // first time either the night or the overlay asks for it.
  const night = createNight({
    scene, state, frame, sky, ground, terrain, camera, invalidate, beforeDraw,
    buildings: city,
    plain: DEFAULT_MODE,
    trees: () => forest,
    loadLamps: () => overlays.load('lights').then(lampsOf),
    loadLampLight: async () => {
      const response = await fetch(DATA + manifest.lamps.file);
      if (!response.ok) throw new Error(`Could not load the street lamps' light (${response.status})`);
      return parseLampLight(await response.arrayBuffer());
    },
    widest: limits.textureSize,
  });

  // One answer to what is under the pointer, and one thing a click does.
  const selection = connectSelection({ canvas: renderer.domElement, state, picking, projector, overlays, buildings, trees: () => treeTable });

  // Credits follow what is on the map.
  let credited = {};
  const credit = (next) => {
    if (next.overlays === credited.overlays && next.night === credited.night) return;
    credited = next;
    showAttribution(document.getElementById('credits'), [...SOURCES, ...(next.night ? [NIGHT_SOURCE] : []), ...overlays.sources()]);
  };
  state.subscribe(credit);
  credit(state.get());
  connectCompass(document.getElementById('compass'), state);
  connectZoom(document.getElementById('zoom'), state);
  connectScale(document.getElementById('scale'), state);
  connectHash(state);
  connectModes(document.getElementById('mode'), document.getElementById('legend'), state);
  connectNight(document.getElementById('night'), state);
  connectOverlayPanel(document.getElementById('overlays'), state);
  connectDetails(document.getElementById('details'), state);
  // On a narrow screen the panel and the credits start folded away.
  if (state.get().viewport.width <= NARROW) for (const id of ['panel', 'attribution']) document.getElementById(id).open = false;

  // Handy in the browser console.
  window.app = { overlays, selection, night, projector, state, manifest, frame, terrain, ground, sky, frames, buildings, city, picking, drawn, renderer, scene, camera, invalidate, info: renderer.info };
}

start().catch((error) => {
  console.error(error);
  const message = document.getElementById('message');
  message.textContent = `The map could not be shown: ${error.message}`;
  message.hidden = false;
});
