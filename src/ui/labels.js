// Names on the map, as page elements in the system font. `state.labels` lists
// them, most important first: { key, text, colour, nightColour, position:
// [x, y, z] }, with the colour of the letters by day and by night. Their
// places on the screen are worked out in update(), which the app calls as part
// of drawing a frame: nothing here runs while the picture stands still. A name
// whose spot is behind a hill or a building is left out: the app says which
// with hide().
//
// A frame only ever changes an element's transform and visibility, neither of
// which makes the browser lay the page out again. A label's size is measured
// once, when it is made.
import { declutter, toScreen } from '../geo/screen.js';
import { viewRange } from '../geo/view.js';

const MARGIN = 3; // pixels kept free around a label

/** `container` is the element that holds the labels, laid over the canvas. */
export function connectLabels(container, state) {
  const elements = new Map(); // key -> { node, width, height, x, y, shown }
  let listed = null; // the state's labels that `entries` was made from
  let entries = [];
  let boxes = new Float32Array(0);
  let shown = new Uint8Array(0);
  const at = [0, 0, 0];
  const cost = { frames: 0, milliseconds: 0, last: 0, shown: 0 };
  let hidden = new Set(); // keys of the labels that something stands in front of

  // Make the elements for new labels and drop those of labels that are gone.
  function sync(labels) {
    listed = labels;
    const keep = new Set(labels.map((label) => label.key));
    for (const [key, entry] of elements) {
      if (keep.has(key)) continue;
      entry.node.remove();
      elements.delete(key);
    }
    const made = [];
    for (const label of labels) {
      if (elements.has(label.key)) continue;
      const node = document.createElement('span');
      node.className = 'map-label';
      node.textContent = label.text;
      // The stylesheet picks one of the two (style.css).
      node.style.setProperty('--ink', label.colour);
      node.style.setProperty('--night-ink', label.nightColour ?? label.colour);
      node.style.visibility = 'hidden';
      const entry = { node, width: 0, height: 0, x: NaN, y: NaN, shown: false };
      elements.set(label.key, entry);
      made.push(entry);
    }
    // Add them all, then measure them all: one layout for the lot.
    container.append(...made.map((entry) => entry.node));
    for (const entry of made) {
      entry.width = entry.node.offsetWidth;
      entry.height = entry.node.offsetHeight;
    }
    entries = labels.map((label) => elements.get(label.key));
    if (boxes.length < labels.length * 4) {
      boxes = new Float32Array(labels.length * 4);
      shown = new Uint8Array(labels.length);
    }
  }

  /** Place the labels for a view ({ matrix, width, height }, see geo/screen.js). */
  function update(view) {
    const started = performance.now();
    const { labels, camera } = state.get();
    if (labels !== listed) sync(labels);
    const { fogNear, fogFar } = viewRange(camera.distance);
    const furthest = (fogNear + fogFar) / 2; // beyond this the ground is mostly haze

    for (let i = 0; i < labels.length; i++) {
      const [x, y, z] = labels[i].position;
      const entry = entries[i];
      const b = i * 4;
      const seen = !hidden.has(labels[i].key) && toScreen(view.matrix, view.width, view.height, x, y, z, at) && at[2] <= furthest;
      // Whole pixels, so the text stays sharp.
      const left = Math.round(at[0] - entry.width / 2);
      const top = Math.round(at[1] - entry.height / 2);
      if (!seen || left > view.width || top > view.height || left + entry.width < 0 || top + entry.height < 0) {
        boxes[b] = 1;
        boxes[b + 2] = 0;
        continue;
      }
      boxes[b] = left - MARGIN;
      boxes[b + 1] = top - MARGIN;
      boxes[b + 2] = left + entry.width + MARGIN;
      boxes[b + 3] = top + entry.height + MARGIN;
    }
    cost.shown = declutter(boxes, labels.length, shown);

    for (let i = 0; i < labels.length; i++) {
      const entry = entries[i];
      const on = shown[i] === 1;
      if (on) {
        const x = boxes[i * 4] + MARGIN;
        const y = boxes[i * 4 + 1] + MARGIN;
        if (x !== entry.x || y !== entry.y) {
          entry.x = x;
          entry.y = y;
          entry.node.style.transform = `translate(${x}px, ${y}px)`;
        }
      }
      if (on !== entry.shown) {
        entry.shown = on;
        entry.node.style.visibility = on ? 'visible' : 'hidden';
      }
    }
    cost.last = performance.now() - started;
    cost.milliseconds += cost.last;
    cost.frames++;
  }

  /** Leave out the labels with these keys (a Set). Returns whether that is a change. */
  function hide(keys) {
    const changed = keys.size !== hidden.size || [...keys].some((key) => !hidden.has(key));
    hidden = keys;
    return changed;
  }

  return { update, hide, cost };
}
