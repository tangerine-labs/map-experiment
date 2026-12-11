// Keeps the view in the URL as "#zoom/latitude/longitude/bearing/pitch", the
// format the viewer has always written, so that old links go on working.
import { distanceToZoom, formatHash, parseHash, zoomToDistance } from '../geo/view.js';

const WRITE_DELAY = 200; // milliseconds after the view last changed

/** The camera for a hash, or null if it is not a view. Zoom depends on the viewport's height. */
export function cameraFromHash(hash, viewport) {
  const view = parseHash(hash);
  if (!view) return null;
  const { zoom, ...camera } = view;
  return { ...camera, distance: zoomToDistance(zoom, view.lat, viewport.height) };
}

function hashFromCamera({ distance, ...camera }, viewport) {
  return formatHash({ ...camera, zoom: distanceToZoom(distance, camera.lat, viewport.height) });
}

/** Write the view to the URL as it changes, and follow the URL when the user edits it. */
export function connectHash(state) {
  let timer = 0;
  const write = () => {
    const { camera, viewport } = state.get();
    const hash = hashFromCamera(camera, viewport);
    if (hash !== location.hash) history.replaceState(history.state, '', hash);
  };
  state.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(write, WRITE_DELAY);
  });
  write();

  addEventListener('hashchange', () => {
    const camera = cameraFromHash(location.hash, state.get().viewport);
    if (camera) state.set({ camera });
  });
}
