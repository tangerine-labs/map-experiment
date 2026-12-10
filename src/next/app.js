// Wiring only: load the data, build the scene and the interface, and connect
// them through the store. The scene never touches the page outside its canvas,
// and the interface never touches three.
import './style.css';
import { loadBuildings } from './data/buildings.js';
import { loadLamps } from './data/lamps.js';
import { loadManifest } from './data/manifest.js';
import { loadTerrain } from './data/terrain.js';
import { describeTree, loadTrees } from './data/trees.js';
import { createFrame, gridConvergence } from './geo/projection.js';
import { viewRange } from './geo/view.js';
import { DEFAULT_MODE } from './modes.js';
import { createBuildingScene } from './scene/buildings.js';
import { createCamera } from './scene/camera.js';
import { createNight } from './scene/night.js';
import { createPicking } from './scene/picking.js';
import { createRenderer } from './scene/renderer.js';
import { createSky } from './scene/sky.js';
import { createTerrainScene } from './scene/terrain.js';
import { createTreeScene } from './scene/trees.js';
import { createStore } from './state.js';
import { showAttribution } from './ui/attribution.js';
import { connectBuilding } from './ui/building.js';
import { connectCompass } from './ui/compass.js';
import { cameraFromHash, connectHash } from './ui/hash.js';
import { connectLayers } from './ui/layers.js';
import { connectModes } from './ui/modes.js';
import { connectNight, nightFromSearch } from './ui/night.js';
import { connectScale } from './ui/scale.js';
import { connectTree } from './ui/tree.js';

const DATA = `${import.meta.env.BASE_URL}data/`;

// Where the legacy viewer opens.
const START = '#15.3/55.6632/12.5743/-17/60';

const MAX_TILES = 48; // detailed terrain tiles kept; each is a square kilometre, with its picture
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
  const state = createStore({ camera: null, viewport: { width: 1, height: 1 }, mode: DEFAULT_MODE, hover: null, selected: null, trees: true, night: nightFromSearch(location.search) });

  const { renderer, scene, pickScene, invalidate, beforeDraw, setCamera, frames, drawn } = createRenderer({
    canvas: document.getElementById('scene'),
    state,
  });
  const { viewport } = state.get();
  state.set({ camera: cameraFromHash(location.hash, viewport) ?? cameraFromHash(START, viewport) });

  let ground = null;
  const terrain = await loadTerrain({
    terrain: manifest.terrain,
    ground: manifest.ground,
    base: DATA,
    limit: MAX_TILES,
    onLoad(kx, ky, grid, image) {
      ground.show(kx, ky, grid, image);
      invalidate();
    },
    onDrop: (kx, ky) => ground.hide(kx, ky),
  });
  ground = createTerrainScene({
    scene,
    pickScene,
    frame,
    tiling: terrain.tiling,
    images: terrain.images,
    coarse: terrain.coarse,
    anisotropy: Math.min(MAX_ANISOTROPY, renderer.capabilities.getMaxAnisotropy()),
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
    shadowSize: Math.min(SHADOW_SIZE, renderer.capabilities.maxTextureSize),
  });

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
  const mark = ({ mode, hover, selected }) => {
    city.setMode(mode);
    const ids = (kind) => [hover, selected].filter((thing) => thing?.kind === kind).map((thing) => thing.id);
    city.setHighlight(ids('building'));
    const trees = [...new Set(ids('tree'))];
    if (forest && trees.join() !== marked) {
      marked = trees.join();
      forest.mark(trees);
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

  // A click selects the building or the tree under it. A building's details
  // follow when they are read; a tree's are in the table already.
  const picking = createPicking({
    canvas: renderer.domElement,
    renderer,
    pickScene,
    camera,
    buildings: city,
    state,
    async onSelect(hit) {
      if (hit?.kind !== 'building') {
        state.set({ selected: hit && { kind: hit.kind, id: hit.id } });
        return;
      }
      const chosen = { kind: 'building', id: hit.id, properties: null };
      state.set({ selected: chosen });
      const properties = await buildings.describe(hit.level, hit.key, hit.k);
      if (state.get().selected === chosen) state.set({ selected: { ...chosen, properties } });
    },
  });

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

  // Day or night, with the street lamps fetched the first time night falls.
  const night = createNight({
    scene, state, frame, sky, ground, terrain, camera, invalidate, beforeDraw,
    trees: () => forest,
    loadLamps: () => loadLamps(`${import.meta.env.BASE_URL}overlays/lights.geojson`),
  });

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

  showAttribution(document.getElementById('attribution'));
  connectLayers(document.getElementById('layers'), state);
  connectNight(document.getElementById('night'), state);
  connectCompass(document.getElementById('compass'), state);
  connectScale(document.getElementById('scale'), state);
  connectHash(state);
  connectModes(document.getElementById('mode'), document.getElementById('legend'), state);
  connectBuilding(document.getElementById('building'), state);
  connectTree(document.getElementById('tree'), state, (id) => treeTable && describeTree(treeTable, id));

  // Handy in the browser console.
  window.app = { state, manifest, frame, terrain, ground, sky, frames, buildings, city, picking, drawn, renderer, scene, camera, invalidate, night, info: renderer.info };
}

start().catch((error) => {
  console.error(error);
  const message = document.getElementById('message');
  message.textContent = `The map could not be shown: ${error.message}`;
  message.hidden = false;
});
