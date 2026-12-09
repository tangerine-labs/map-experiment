// The one store the scene and the interface share. State is replaced, never
// changed in place, so a part that has not changed is still the same object.
//
//   camera    { lon, lat, distance, pitch, bearing }: the point looked at in
//             degrees, metres from it to the camera, degrees from straight down,
//             and the compass direction looked in, clockwise from true north
//   viewport  { width, height } of the canvas in CSS pixels
//   mode      the colour mode of the buildings, an id from modes.js
//   hover     the id of the building under the pointer, or null
//   selected  the building that was clicked, { id, properties }, or null;
//             `properties` is null until its details have been read
//   trees     whether the trees are drawn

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
