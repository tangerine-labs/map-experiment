// The one store the scene and the interface share. State is replaced, never
// changed in place, so a part that has not changed is still the same object.
//
//   camera    { lon, lat, distance, pitch, bearing }: the point looked at in
//             degrees, metres from it to the camera, degrees from straight down,
//             and the compass direction looked in, clockwise from true north
//   viewport  { width, height } of the canvas in CSS pixels
//
// Added by overlays.js:
//   overlays       ids of the overlays that are switched on
//   overlayErrors  { id: message } for those that could not be loaded
//   labels         names on the map: [{ key, text, colour, position: [x, y, z] }]
//   selection      what the popup shows: { anchor: [x, y, z], sections, overlays }, or null

export function createStore(initial) {
  let state = initial;
  const listeners = new Set();
  return {
    get: () => state,
    set(patch) {
      state = { ...state, ...patch };
      for (const listener of [...listeners]) listener(state);
    },
    /** Calls `listener(state)` after every change. Returns a function that stops it. */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
