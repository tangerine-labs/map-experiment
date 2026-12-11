// Draws the overlays: a point overlay as dots, an area overlay as outlines, each
// in one draw call. The numbers come from data/overlays.js, which also stands
// them on the ground; this module draws straight from those arrays and is told
// when they change.
//
// A dot or a stroke faces the camera, so drawn at ground level its lower half
// would be behind the ground in front of it. Each is therefore lifted by its
// own half height on the screen, turned into metres at the centre of the view:
// a dot stands on its spot like a pin's head. The strokes (strips of triangles)
// are also pulled towards the camera with polygonOffset, which keeps them clear
// of the ground further off, where a pixel is more metres.
//
// Neither takes part in the light: they are drawn in their own colours, cast no
// shadow and are not darkened by one. So the night does not darken them either,
// and it is done here: dots are dimmed, and outlines in dark colours are made
// lighter, since a dark line on a dark map cannot be seen (setNight).
import { BufferAttribute, BufferGeometry, DataTexture, Group, LinearFilter, LinearMipmapLinearFilter, Points, PointsMaterial, SRGBColorSpace } from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LINE_WIDTH, NIGHT_LINE, OVERLAYS, drawnAt, nightColour, pointRadius, pointRim } from '../data/overlays.js';
import { metresPerPixel } from '../geo/view.js';
import { HIGHLIGHT_COLOUR } from '../modes.js';

const DISC = 64; // pixels across the dot's image
const RIM = 0.2; // the white rim's share of the dot's radius
const MARK = 6; // pixels the ring around a chosen spot stands out from a dot
const RING = 0.62; // where the ring starts, as a share of its outer radius

const CLEAR = 0.3; // metres everything is kept off the ground at the least

// By night a dot is drawn with this share of its light, so that it does not
// glare on the dark map: its white rim comes out a light grey, 178 of 255.
const NIGHT_DOTS = 0.45;

// three's wide line is a rectangle with a square at each end for a round cap:
// six triangles. An outline is drawn without the caps, as the two triangles of
// the rectangle: at this width a cap is a pixel, and a third of the triangles
// are enough.
const STROKE = [2, 4, 3, 4, 5, 3];
export const TRIANGLES_PER_PIECE = STROKE.length / 3;

/**
 * Metres above the ground that an overlay of a kind is drawn. `view` is
 * { zoom, distance, height }, with the viewport's height in pixels.
 */
export function liftAt(kind, { zoom, distance, height }) {
  const pixels = kind === 'point' ? pointRadius(zoom) + pointRim(zoom) : LINE_WIDTH;
  return CLEAR + pixels * metresPerPixel(distance, height);
}

// A round image, computed, for a point's sprite: white, with `colour` from
// `from` to `to` of its radius, and see-through inside `hole`.
function discTexture(colour, { from = 0, to = 1 - RIM, hole = 0 } = {}) {
  const rgb = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
  const data = new Uint8Array(DISC * DISC * 4);
  const SUB = 4; // samples per pixel each way, to smooth the edges
  for (let row = 0; row < DISC; row++) {
    for (let column = 0; column < DISC; column++) {
      let inside = 0;
      let core = 0;
      for (let i = 0; i < SUB * SUB; i++) {
        const x = ((column + ((i % SUB) + 0.5) / SUB) / DISC) * 2 - 1;
        const y = ((row + (Math.floor(i / SUB) + 0.5) / SUB) / DISC) * 2 - 1;
        // The disc stops short of the edge so that its outline is smoothed too.
        const r = Math.hypot(x, y) / 0.94;
        if (r < 1 && r >= hole) inside++;
        if (r < to && r >= from) core++;
      }
      const at = (row * DISC + column) * 4;
      const share = core / (SUB * SUB);
      for (let c = 0; c < 3; c++) data[at + c] = Math.round(255 + (rgb[c] - 255) * share);
      data[at + 3] = Math.round((255 * inside) / (SUB * SUB));
    }
  }
  const texture = new DataTexture(data, DISC, DISC);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

// Higher for the overlays listed first in the panel.
const rank = (item) => OVERLAYS.length - OVERLAYS.indexOf(item);

// Colours as chosen, not run through the scene's tone mapping, so that a dot
// matches its swatch in the panel. They do fade into the haze with the ground.
const spriteMaterial = (map) => new PointsMaterial({ map, sizeAttenuation: true, alphaTest: 0.5, alphaToCoverage: true, toneMapped: false, fog: true });

function pointObject(overlay) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(overlay.positions, 3));
  geometry.computeBoundingSphere();
  return new Points(geometry, spriteMaterial(discTexture(overlay.item.colour)));
}

function strokeGeometry(segments) {
  const geometry = new LineSegmentsGeometry().setPositions(segments);
  geometry.setIndex(STROKE);
  return geometry;
}

function lineObject(overlay) {
  const material = new LineMaterial({
    color: overlay.item.colour,
    linewidth: LINE_WIDTH,
    toneMapped: false,
    fog: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    // Where outlines of two overlays run together, the one listed first in the
    // panel is drawn in front, rather than the two taking turns.
    polygonOffsetUnits: -8 - 4 * rank(overlay.item),
  });
  return new LineSegments2(strokeGeometry(overlay.segments), material);
}

/**
 * Adds a group for the overlays to `scene`. Returns:
 *   show(overlay)   draw a loaded overlay
 *   hide(id)        stop drawing it
 *   moved(id)       it was stood on the ground anew: draw its numbers as they are now
 *   mark(position)  put a ring around a spot, [x, y, z] on the ground, or take
 *                   the ring away with null
 *   setView(view)   follow the camera: { zoom, distance, height }, with the
 *                   viewport's height in pixels
 *   setNight(on)    draw for the dark map of the night, or for the day's
 *   count()         how many pieces of outline and how many dots are drawn
 */
export function createOverlayScene({ scene }) {
  const group = new Group();
  scene.add(group);

  const drawn = new Map(); // id -> { overlay, object, on }
  let view = null;
  let night = false;

  // The colours for the time of day: a dot's are multiplied, an outline's is set.
  function dress(object, item) {
    if (object.isPoints) object.material.color.setScalar(night ? NIGHT_DOTS : 1);
    else object.material.color.set(night ? nightColour(item.colour, NIGHT_LINE) : item.colour);
  }

  // The ring around what was clicked: seen through whatever stands in front of it.
  const ring = new Points(new BufferGeometry(), spriteMaterial(discTexture(HIGHLIGHT_COLOUR, { from: RING, to: 0.88, hole: RING - 0.08 })));
  ring.geometry.setAttribute('position', new BufferAttribute(new Float32Array(3), 3));
  ring.material.depthTest = false;
  ring.material.fog = false;
  ring.frustumCulled = false;
  ring.renderOrder = OVERLAYS.length + 2;
  ring.visible = false;
  group.add(ring);

  const dotSize = (pixels) => (pixels * 2 * view.distance) / view.height;

  function fit({ overlay, object, on }) {
    object.visible = on && (overlay.kind !== 'point' || drawnAt(overlay.item, view.zoom));
    object.position.y = liftAt(overlay.kind, view);
    // A size in metres that comes to the wanted pixels at the centre of the
    // view, so dots shrink with distance.
    if (overlay.kind === 'point') object.material.size = dotSize(2 * (pointRadius(view.zoom) + pointRim(view.zoom)));
  }

  function fitRing() {
    ring.position.y = liftAt('point', view);
    ring.material.size = dotSize(2 * (pointRadius(view.zoom) + pointRim(view.zoom) + MARK));
  }

  return {
    show(overlay) {
      const { id, kind } = overlay.item;
      let entry = drawn.get(id);
      if (!entry) {
        entry = { overlay, object: kind === 'point' ? pointObject(overlay) : lineObject(overlay), on: true };
        entry.object.renderOrder = 1 + rank(overlay.item);
        dress(entry.object, overlay.item);
        drawn.set(id, entry);
        group.add(entry.object);
      }
      entry.on = true;
      fit(entry);
    },

    hide(id) {
      const entry = drawn.get(id);
      if (!entry) return;
      entry.on = false;
      entry.object.visible = false;
    },

    moved(id) {
      const entry = drawn.get(id);
      if (!entry) return;
      if (entry.overlay.kind === 'point') {
        entry.object.geometry.attributes.position.needsUpdate = true;
        return;
      }
      // An outline has as many pieces as the ground asks for: start afresh.
      entry.object.geometry.dispose();
      entry.object.geometry = strokeGeometry(entry.overlay.segments);
    },

    mark(position) {
      ring.visible = position !== null;
      if (!position) return;
      ring.geometry.attributes.position.set(position);
      ring.geometry.attributes.position.needsUpdate = true;
      if (view) fitRing();
    },

    setView(next) {
      view = next;
      for (const entry of drawn.values()) fit(entry);
      fitRing();
    },

    setNight(on) {
      night = on;
      for (const { overlay, object } of drawn.values()) dress(object, overlay.item);
      dress(ring, null);
    },

    count() {
      let pieces = 0;
      let dots = 0;
      for (const { overlay, object } of drawn.values()) {
        if (!object.visible) continue;
        if (overlay.kind === 'point') dots += overlay.positions.length / 3;
        else pieces += overlay.segments.length / 6;
      }
      return { pieces, dots, triangles: pieces * TRIANGLES_PER_PIECE };
    },
  };
}
