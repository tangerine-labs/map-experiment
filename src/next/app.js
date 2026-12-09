// Wiring only: load the data, build the scene and the interface, and connect
// them through the store. The scene never touches the page outside its canvas,
// and the interface never touches three.
import './style.css';
import { loadManifest } from './data/manifest.js';
import { loadTerrain } from './data/terrain.js';
import { createFrame, gridConvergence } from './geo/projection.js';
import { viewRange } from './geo/view.js';
import { connectOverlays } from './overlays.js';
import { createCamera } from './scene/camera.js';
import { createRenderer } from './scene/renderer.js';
import { createSky } from './scene/sky.js';
import { createTerrainScene } from './scene/terrain.js';
import { createStore } from './state.js';
import { SOURCES, showAttribution } from './ui/attribution.js';
import { onClick } from './ui/click.js';
import { connectCompass } from './ui/compass.js';
import { cameraFromHash, connectHash } from './ui/hash.js';
import { connectScale } from './ui/scale.js';

const DATA = `${import.meta.env.BASE_URL}data/`;
const OVERLAYS = `${import.meta.env.BASE_URL}overlays/`;

// Where the legacy viewer opens.
const START = '#15.3/55.6632/12.5743/-17/60';

const MAX_TILES = 48; // detailed terrain tiles kept; each is a square kilometre
// Detailed tiles are loaded within this many metres of the point looked at: more
// from further away, up to a limit. From high up the coarse grid is all it takes.
const detailRadius = (distance) => (distance > 8000 ? 0 : Math.min(Math.max(distance * 1.5, 1500), 3000));

async function start() {
  const manifest = await loadManifest(DATA);
  const frame = createFrame(manifest.origin);
  const state = createStore({ camera: null, viewport: { width: 1, height: 1 } });

  const { renderer, scene, invalidate, beforeDraw, setCamera, frames } = createRenderer({
    canvas: document.getElementById('scene'),
    state,
  });
  const { viewport } = state.get();
  state.set({ camera: cameraFromHash(location.hash, viewport) ?? cameraFromHash(START, viewport) });

  let ground = null;
  let overlays = null;
  const terrain = await loadTerrain({
    terrain: manifest.terrain,
    base: DATA,
    limit: MAX_TILES,
    onLoad(kx, ky, grid) {
      ground.show(kx, ky, grid);
      overlays?.terrainChanged(kx, ky);
      invalidate();
    },
    onDrop(kx, ky) {
      ground.hide(kx, ky);
      overlays?.terrainChanged(kx, ky);
    },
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
  const follow = ({ camera: view }) => {
    if (view === seen) return;
    seen = view;
    sky.setRange(viewRange(view.distance));
    const [east, north] = frame.toUtm(...frame.lonLatToLocal(view.lon, view.lat));
    const radius = detailRadius(view.distance);
    terrain.want(radius ? terrain.tiling.near(east, north, radius) : []);
  };
  state.subscribe(follow);
  follow(state.get());

  setCamera(camera);

  overlays = connectOverlays({
    state,
    scene,
    camera,
    frame,
    terrain,
    base: OVERLAYS,
    beforeDraw,
    invalidate,
    elements: {
      panel: document.getElementById('overlays'),
      labels: document.getElementById('labels'),
      popup: document.getElementById('popup'),
    },
  });

  // One click handler for everything, so a click opens a single popup. Other
  // things that can be clicked join in here: a building under the pointer gives
  // its depth to pick(), which then passes over the dots behind it, and its
  // sections to describe(), which puts them between a dot and the areas.
  const whatIsAt = (x, y) => overlays.describe(overlays.pick(x, y));
  onClick(renderer.domElement, (x, y) => state.set({ selection: whatIsAt(x, y) }));

  // Credits follow what is on the map.
  let credited = null;
  const credit = (next) => {
    if (next.overlays === credited) return;
    credited = next.overlays;
    showAttribution(document.getElementById('attribution'), [...SOURCES, ...overlays.sources()]);
  };
  state.subscribe(credit);
  credit(state.get());
  connectCompass(document.getElementById('compass'), state);
  connectScale(document.getElementById('scale'), state);
  connectHash(state);

  // Handy in the browser console.
  window.app = { state, manifest, frame, terrain, frames, renderer, overlays, whatIsAt };
}

start().catch((error) => {
  console.error(error);
  const message = document.getElementById('message');
  message.textContent = `The map could not be shown: ${error.message}`;
  message.hidden = false;
});
