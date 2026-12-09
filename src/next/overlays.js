// Wiring for the overlays, their names and the popup: loads an overlay when it
// is switched on, stands it on the ground, hands it to the scene and to the
// interface, and answers what lies under a point of the screen.
import './overlays.css';
import { OVERLAYS, areasAt, createOverlayLoader, drawnAt, nearestPoint, overlayById, overlaySources, pointRadius, pointRim, popupContent, settle } from './data/overlays.js';
import { groundHit } from './geo/screen.js';
import { distanceToZoom } from './geo/view.js';
import { createOverlayScene, liftAt } from './scene/overlays.js';
import { createProjector } from './scene/projector.js';
import { connectLabels } from './ui/labels.js';
import { connectOverlayPanel } from './ui/overlays.js';
import { connectPopup } from './ui/popup.js';

const CLICK_SLACK = 4; // pixels around a dot that still count as a click on it

/**
 * `base` is the URL of the overlays folder, ending in a slash. `terrain` is
 * from data/terrain.js. `elements` are the page elements for the { panel,
 * labels, popup }. Adds to the state:
 *
 *   overlays       ids of the overlays that are switched on
 *   overlayErrors  { id: message } for those that could not be loaded
 *   labels         the names to show (see ui/labels.js)
 *   selection      what the popup shows, or null (see ui/popup.js)
 *
 * Returns:
 *   terrainChanged(kx, ky)   call when a terrain square's heights change
 *   pick(x, y, options)      what lies under a pixel
 *   describe(found, solid)   the popup's sections for a pick
 *   sources()                the credits for the overlays that are on
 *   get(id)                  an overlay's numbers, while it is on
 */
export function connectOverlays({ state, scene, camera, frame, terrain, base, beforeDraw, invalidate, elements }) {
  state.set({ overlays: [], overlayErrors: {}, labels: [], selection: null });

  const { tiling } = terrain;
  const ground = (x, z) => terrain.heightAt(...frame.toUtm(x, z));
  const squareOf = (x, z) => tiling.key(...tiling.squareAt(...frame.toUtm(x, z)));
  const loader = createOverlayLoader({ base, frame, squareOf });
  const drawing = createOverlayScene({ scene });
  const projector = createProjector({ camera, state });

  const shown = new Map(); // id -> the loaded overlay, for those that are on
  const zoomOf = ({ camera: view, viewport }) => distanceToZoom(view.distance, view.lat, viewport.height);

  function listLabels() {
    const labels = OVERLAYS.filter((item) => shown.has(item.id)).flatMap((item) =>
      shown.get(item.id).labels?.map((label) => ({ key: `${item.id}/${label.feature}`, text: label.text, colour: item.colour, position: label.position })) ?? [],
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
    if (selection?.overlays.includes(id)) state.set({ selection: null });
  }

  let asked = [];
  let seen = { camera: null, viewport: null, selection: null };
  const follow = (next) => {
    if (next.camera !== seen.camera || next.viewport !== seen.viewport) {
      drawing.setView({ zoom: zoomOf(next), distance: next.camera.distance, height: next.viewport.height });
    }
    if (next.selection !== seen.selection) invalidate(); // the popup is placed as a frame is drawn
    seen = next;
    if (next.overlays === asked) return;
    const before = asked;
    asked = next.overlays;
    for (const id of before) if (!asked.includes(id)) switchOff(id);
    for (const id of asked) if (!before.includes(id)) switchOn(id);
  };
  follow(state.get());
  state.subscribe(follow);

  connectOverlayPanel(elements.panel, state);
  const labels = connectLabels(elements.labels, state);
  const popup = connectPopup(elements.popup, state);
  beforeDraw(() => {
    const view = projector.view();
    labels.update(view);
    popup.update(view);
  });

  return {
    terrainChanged(kx, ky) {
      const square = tiling.key(kx, ky);
      let names = false;
      for (const [id, overlay] of shown) {
        if (!settle(overlay, ground, square)) continue;
        drawing.moved(id);
        names ||= Boolean(overlay.labels?.length);
      }
      if (names) listLabels();
    },

    /**
     * What lies under the pixel x, y:
     *   point   the nearest dot there, { id, index, properties, position, depth }, or null
     *   areas   the areas that hold the ground there, [{ id, index, properties }],
     *           in the order of the panel
     *   ground  where the line of sight meets the ground, { point, distance }, or null
     * Dots further away than `maxDepth` metres are passed over: give the depth
     * of something solid under the pointer to let it hide the dots behind it.
     */
    pick(x, y, { maxDepth = Infinity } = {}) {
      const current = state.get();
      const zoom = zoomOf(current);
      const { distance } = current.camera;
      const view = projector.view();
      const lift = liftAt('point', { zoom, distance, height: current.viewport.height });
      const { origin, direction, far } = projector.ray(x, y);
      const hit = groundHit(origin, direction, ground, { far });

      // A dot's radius on the screen falls with its depth, as it is drawn.
      const radius = pointRadius(zoom) + pointRim(zoom);
      const reach = (depth) => (radius * distance) / depth + CLICK_SLACK;
      let point = null;
      const areas = [];
      for (const [id, overlay] of shown) {
        if (overlay.kind === 'point') {
          if (!drawnAt(overlay.item, zoom)) continue;
          const nearest = nearestPoint(overlay, view, x, y, reach, { lift, maxDepth });
          if (!nearest || point?.pixels <= nearest.pixels) continue;
          const at = nearest.index * 3;
          const position = [overlay.positions[at], overlay.positions[at + 1], overlay.positions[at + 2]];
          point = { id, properties: overlay.properties[nearest.index], position, ...nearest };
        } else if (hit) {
          for (const index of areasAt(overlay, hit.point[0], hit.point[2])) areas.push({ id, index, properties: overlay.features[index].properties });
        }
      }
      const order = (area) => OVERLAYS.indexOf(overlayById(area.id));
      areas.sort((a, b) => order(a) - order(b));
      return { point, areas, ground: hit };
    },

    /**
     * The selection for a pick, or null if there is nothing to show: the dot,
     * or failing that `solid` (the sections for whatever else is under the
     * pointer, a building say), and below it the areas.
     */
    describe(found, solid = []) {
      const sections = found.point ? [popupContent(overlayById(found.point.id), found.point.properties)] : [...solid];
      for (const area of found.areas) sections.push(popupContent(overlayById(area.id), area.properties, sections.length > 0));
      const anchor = found.ground?.point ?? found.point?.position;
      if (!sections.length || !anchor) return null;
      // `overlays` is whose features it shows: it closes when one is switched off.
      const overlays = [...(found.point ? [found.point.id] : []), ...found.areas.map((area) => area.id)];
      return { anchor, sections, overlays };
    },

    sources: () => overlaySources(state.get().overlays),

    /** The loaded overlay with this id (see data/overlays.js), if it is on. */
    get: (id) => shown.get(id),

    /** For measuring: time spent loading each overlay and placing labels. */
    timings: { load: loader.timings, labels: labels.cost },
  };
}
