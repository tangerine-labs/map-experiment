// Wiring only: load the data, build the scene and the interface, and connect
// them through the store. The scene never touches the page outside its canvas,
// and the interface never touches three.
import './style.css';
import { loadManifest } from './data/manifest.js';
import { loadTerrain } from './data/terrain.js';
import { loadTrees } from './data/trees.js';
import { createFrame, gridConvergence } from './geo/projection.js';
import { viewRange } from './geo/view.js';
import { createCamera } from './scene/camera.js';
import { createRenderer } from './scene/renderer.js';
import { createSky } from './scene/sky.js';
import { createTerrainScene } from './scene/terrain.js';
import { createTreeScene } from './scene/trees.js';
import { createStore } from './state.js';
import { showAttribution } from './ui/attribution.js';
import { connectCompass } from './ui/compass.js';
import { cameraFromHash, connectHash } from './ui/hash.js';
import { connectLayers } from './ui/layers.js';
import { connectScale } from './ui/scale.js';

const DATA = `${import.meta.env.BASE_URL}data/`;

// Where the legacy viewer opens.
const START = '#15.3/55.6632/12.5743/-17/60';

const MAX_TILES = 48; // detailed terrain tiles kept; each is a square kilometre
// Detailed tiles are loaded within this many metres of the point looked at: more
// from further away, up to a limit. From high up the coarse grid is all it takes.
const detailRadius = (distance) => (distance > 8000 ? 0 : Math.min(Math.max(distance * 1.5, 1500), 3000));

async function start() {
  const manifest = await loadManifest(DATA);
  const frame = createFrame(manifest.origin);
  const state = createStore({ camera: null, viewport: { width: 1, height: 1 }, trees: true });

  const { renderer, scene, invalidate, beforeDraw, setCamera, frames } = createRenderer({
    canvas: document.getElementById('scene'),
    state,
  });
  const { viewport } = state.get();
  state.set({ camera: cameraFromHash(location.hash, viewport) ?? cameraFromHash(START, viewport) });

  let ground = null;
  const terrain = await loadTerrain({
    terrain: manifest.terrain,
    base: DATA,
    limit: MAX_TILES,
    onLoad(kx, ky, grid) {
      ground.show(kx, ky, grid);
      invalidate();
    },
    onDrop: (kx, ky) => ground.hide(kx, ky),
  });
  ground = createTerrainScene({ scene, frame, tiling: terrain.tiling, coarse: terrain.coarse });

  const [lon, lat] = frame.localToLonLat(0, 0);
  const sky = createSky({ scene, renderer, convergence: gridConvergence(lon, lat) });

  const { camera, update } = createCamera({
    canvas: renderer.domElement,
    frame,
    area: manifest.area,
    heightAt: terrain.heightAt,
    state,
    invalidate,
  });
  beforeDraw(update);

  // Follow the view: haze at the right distance, detailed ground around the
  // point looked at.
  let seen = null;
  let forest = null;
  const follow = ({ camera: view, trees }) => {
    forest?.show(trees);
    if (view === seen) return;
    seen = view;
    sky.setRange(viewRange(view.distance));
    const [east, north] = frame.toUtm(...frame.lonLatToLocal(view.lon, view.lat));
    const radius = detailRadius(view.distance);
    terrain.want(radius ? terrain.tiling.near(east, north, radius) : []);
    forest?.look(view, camera);
  };
  state.subscribe(follow);
  follow(state.get());

  setCamera(camera);

  // The trees arrive after the ground is on screen.
  loadTrees({ trees: manifest.trees, base: DATA })
    .then((table) => {
      forest = createTreeScene({ scene, frame, table, invalidate });
      beforeDraw(forest.step);
      forest.show(state.get().trees);
      forest.look(state.get().camera, camera);
      invalidate();
      window.app.trees = forest;
    })
    .catch((error) => console.error(error));

  showAttribution(document.getElementById('attribution'));
  connectLayers(document.getElementById('layers'), state);
  connectCompass(document.getElementById('compass'), state);
  connectScale(document.getElementById('scale'), state);
  connectHash(state);

  // Handy in the browser console.
  window.app = { state, manifest, frame, terrain, frames, info: renderer.info };
}

start().catch((error) => {
  console.error(error);
  const message = document.getElementById('message');
  message.textContent = `The map could not be shown: ${error.message}`;
  message.hidden = false;
});
