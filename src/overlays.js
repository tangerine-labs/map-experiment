// Wiring for the overlays and their names: loads an overlay when it is switched
// on, stands it on the ground, hands it to the scene and to the interface, and
// answers which of its dots and areas lie under a point of the screen.
import { NIGHT_NAME, OVERLAYS, areasAt, createOverlayLoader, drawnAt, nearestPoint, nightColour, overlaySources, pointRadius, pointRim, settle } from './data/overlays.js';
import { hiddenBehind, toScreen } from './geo/screen.js';
import { distanceToZoom, metresPerPixel } from './geo/view.js';
import { createOverlayScene, liftAt } from './scene/overlays.js';
import { connectLabels } from './ui/labels.js';

const CLICK_SLACK = 4; // pixels around a dot that still count as a click on it
const DEPTH_SLACK = 2; // metres a dot may be behind what the pointer is on and still be clicked

// A name is hidden when what is seen at its spot stands in front of the spot by
// more than this on the map: 50 m, or from far away the length of 12 pixels
// there. So a building on the spot or beside it hides nothing, and a hill or a
// row of houses between the camera and the spot does.
const NAME_SLACK = 50;
const NAME_SLACK_PIXELS = 12;
const NAME_DELAY = 150; // milliseconds from a frame to the look at which names are hidden
const NAME_SCALE = 4; // the picture of depths that is looked at is this many times smaller than the view

/**
 * `base` is the URL of the overlays folder, ending in a slash. `terrain` is
 * from data/terrain.js, `projector` from scene/projector.js, `depths` from
 * scene/picking.js, and `labels` is the page element that holds the names.
 * Adds to the state:
 *
 *   overlays       ids of the overlays that are switched on
 *   overlayErrors  { id: message } for those that could not be loaded
 *   labels         the names to show (see ui/labels.js)
 *
 * Returns:
 *   terrainChanged(kx, ky)   call when a terrain square's heights change
 *   pick(x, y, solid)        the dot and the areas under a pixel
 *   sources()                the credits for the overlays that are on
 *   get(id)                  an overlay's numbers, while it is on
 *   load(id)                 a promise of an overlay's numbers, on or off: read once, whoever asks
 *   mark(position)           ring a spot on the ground, or none with null
 *   stats()                  what is drawn and what it cost, for measuring
 */
export function connectOverlays({ state, scene, projector, frame, terrain, base, beforeDraw, invalidate, depths, labels: labelsElement }) {
  state.set({ overlays: [], overlayErrors: {}, labels: [] });

  const { tiling } = terrain;
  const ground = (x, z) => terrain.heightAt(...frame.toUtm(x, z));
  const loader = createOverlayLoader({ base, frame });
  const drawing = createOverlayScene({ scene });

  const shown = new Map(); // id -> the loaded overlay, for those that are on
  const order = []; // ids in the order they were first switched on
  const zoomOf = ({ camera: view, viewport }) => distanceToZoom(view.distance, view.lat, viewport.height);

  function listLabels() {
    const labels = OVERLAYS.filter((item) => shown.has(item.id)).flatMap((item) =>
      shown.get(item.id).labels?.map((label) => ({ key: `${item.id}/${label.feature}`, text: label.text, colour: item.colour, nightColour: nightColour(item.colour, NIGHT_NAME), position: label.position })) ?? [],
    );
    state.set({ labels });
  }

  async function switchOn(id) {
    try {
      const overlay = await loader.load(id);
      if (!state.get().overlays.includes(id) || shown.has(id)) return;
      // The ground may have changed since the overlay was last on.
      if (settle(overlay, ground)) drawing.moved(id);
      shown.set(id, overlay);
      drawing.show(overlay);
      listLabels();
      invalidate();
    } catch (error) {
      console.error(error);
      if (state.get().overlays.includes(id)) state.set({ overlayErrors: { ...state.get().overlayErrors, [id]: error.message } });
    }
  }

  function switchOff(id) {
    if (shown.delete(id)) {
      drawing.hide(id);
      listLabels();
      invalidate();
    }
    const { overlayErrors, selection } = state.get();
    if (id in overlayErrors) {
      const { [id]: gone, ...rest } = overlayErrors;
      state.set({ overlayErrors: rest });
    }
    // What is shown of an overlay goes with it.
    if (selection?.overlays.includes(id)) state.set({ selection: null });
  }

  let asked = [];
  let seen = { camera: null, viewport: null, night: false };
  const follow = (next) => {
    if (Boolean(next.night) !== Boolean(seen.night)) {
      drawing.setNight(Boolean(next.night));
      invalidate();
    }
    if (next.camera !== seen.camera || next.viewport !== seen.viewport) {
      drawing.setView({ zoom: zoomOf(next), distance: next.camera.distance, height: next.viewport.height });
    }
    seen = next;
    if (next.overlays === asked) return;
    const before = asked;
    asked = next.overlays;
    for (const id of before) if (!asked.includes(id)) switchOff(id);
    for (const id of asked) {
      if (!order.includes(id)) order.push(id);
      if (!before.includes(id)) switchOn(id);
    }
  };
  follow(state.get());
  state.subscribe(follow);

  // --- The ground changes under them as terrain tiles come and go --------------

  const changed = new Map(); // square -> its box in the viewer's frame, since the last frame
  function resettle() {
    let names = false;
    for (const box of changed.values()) {
      for (const [id, overlay] of shown) {
        if (!settle(overlay, ground, box)) continue;
        drawing.moved(id);
        names ||= Boolean(overlay.labels?.length);
      }
    }
    changed.clear();
    if (names) listLabels();
  }

  // --- Names, and which of them something stands in front of -------------------

  const labels = connectLabels(labelsElement, state);
  const at = [0, 0, 0];
  let timer = 0;
  let looks = 0;

  async function lookForHidden() {
    timer = 0;
    const current = state.get();
    if (!current.labels.length) return;
    const started = performance.now();
    // The view as it is now: the picture of depths is drawn for it at once,
    // whenever it is that the graphics card hands it back.
    const { matrix, width, height } = projector.view();
    const view = { matrix: [...matrix], width, height };
    const eye = projector.eye();
    const depthAt = await depths(NAME_SCALE);
    const hidden = new Set();
    for (const { key, position } of current.labels) {
      if (!toScreen(view.matrix, view.width, view.height, ...position, at)) continue;
      const slack = Math.max(NAME_SLACK, NAME_SLACK_PIXELS * metresPerPixel(at[2], view.height));
      if (hiddenBehind(eye, position, at[2], depthAt(at[0], at[1]), slack)) hidden.add(key);
    }
    // Showing and hiding names changes the page, not the picture: no frame is drawn for it.
    if (labels.hide(hidden)) labels.update(projector.view());
    looks++;
    labels.cost.look = performance.now() - started;
  }

  beforeDraw(() => {
    if (changed.size) resettle();
    labels.update(projector.view());
    // The names are placed with every frame; which are hidden is looked at a
    // moment after it, and so once more when the view has come to rest.
    if (state.get().labels.length) timer ||= setTimeout(() => lookForHidden().catch((error) => console.error(error)), NAME_DELAY);
  });

  return {
    terrainChanged(kx, ky) {
      const [west, south, east, north] = tiling.bounds(kx, ky);
      const [x0, z1] = frame.toLocal(west, south);
      const [x1, z0] = frame.toLocal(east, north);
      changed.set(tiling.key(kx, ky), [x0, z0, x1, z1]);
      if (shown.size) invalidate();
    },

    /**
     * The overlays' features under the pixel x, y:
     *   point  the nearest dot there, { id, index, properties, position, depth }, or null
     *   areas  the areas that hold `place`, [{ id, index, properties }]: the one
     *          switched on last comes first
     * `depth` is how many metres in front of the camera the solid thing under
     * the pixel is, the ground included, and `place` where that is, [x, y, z]
     * or null (see scene/picking.js). A dot behind it is passed over.
     */
    pick(x, y, { depth = Infinity, place = null } = {}) {
      const current = state.get();
      const zoom = zoomOf(current);
      const { distance } = current.camera;
      const view = projector.view();
      const lift = liftAt('point', { zoom, distance, height: current.viewport.height });

      // A dot's radius on the screen falls with its depth, as it is drawn. It
      // stands its own radius above the ground, so the ground it stands on is
      // behind it by about as much.
      const radius = pointRadius(zoom) + pointRim(zoom);
      const reach = (far) => (radius * distance) / far + CLICK_SLACK;
      const maxDepth = depth + lift + DEPTH_SLACK;
      let point = null;
      const areas = [];
      for (const [id, overlay] of shown) {
        if (overlay.kind === 'point') {
          if (!drawnAt(overlay.item, zoom)) continue;
          const nearest = nearestPoint(overlay, view, x, y, reach, { lift, maxDepth });
          if (!nearest || point?.pixels <= nearest.pixels) continue;
          const from = nearest.index * 3;
          const position = [overlay.positions[from], overlay.positions[from + 1], overlay.positions[from + 2]];
          point = { id, properties: overlay.properties[nearest.index], position, ...nearest };
        } else if (place) {
          for (const index of areasAt(overlay, place[0], place[2])) areas.push({ id, index, properties: overlay.features[index].properties });
        }
      }
      areas.sort((a, b) => order.indexOf(b.id) - order.indexOf(a.id));
      return { point, areas };
    },

    sources: () => overlaySources(state.get().overlays),

    /**
     * A promise of the overlay with this id, whether it is on or not. The file
     * is fetched and read once, for this and for switching it on.
     */
    load: (id) => loader.load(id),

    /** The loaded overlay with this id (see data/overlays.js), if it is on. */
    get: (id) => shown.get(id),

    mark(position) {
      drawing.mark(position);
      invalidate();
    },

    stats: () => ({ ...drawing.count(), load: loader.timings, labels: labels.cost, looks }),
  };
}
