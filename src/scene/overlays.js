// Draws the overlays: a point overlay as dots, an area overlay as outlines, each
// in one draw call. The numbers come from data/overlays.js, which also stands
// them on the ground; this module draws straight from those arrays and is told
// when they change.
//
// A dot is a square of two triangles that faces the camera, drawn once per
// point (instanced) with a round image on it, and an outline is three's wide
// line: a rectangle per piece, as wide on the screen wherever it is.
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
import { BufferAttribute, BufferGeometry, DataTexture, Group, InstancedBufferAttribute, Line2NodeMaterial, LinearFilter, LinearMipmapNearestFilter, Mesh, PointsNodeMaterial, SRGBColorSpace } from 'three/webgpu';
import { Fn, instancedBufferAttribute, materialColor, vec4 } from 'three/tsl';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { LINE_WIDTH, NIGHT_LINE, OVERLAYS, drawnAt, nightColour, pointRadius, pointRim } from '../data/overlays.js';
import { metresPerPixel } from '../geo/view.js';
import { HIGHLIGHT_COLOUR } from '../modes.js';
import { screenOutput } from './output.js';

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
  // A small dot takes the one smaller copy of the image nearest its size, not a
  // blend of two: the thin white rim is fainter in each smaller copy, and a dot
  // a few pixels across needs what is left of it.
  texture.minFilter = LinearMipmapNearestFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

// Higher for the overlays listed first in the panel.
const rank = (item) => OVERLAYS.length - OVERLAYS.indexOf(item);

// Colours as chosen, not run through the scene's tone mapping, so that a dot
// matches its swatch in the panel. They do fade into the haze with the ground.
const ownColours = ({ hazed = true } = {}) => screenOutput({ toneMapped: false, hazed });

// The corners of a dot's square, and the same for all of them.
const SQUARE = new BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3);
const SQUARE_UV = new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2);

// A dot's colour: its image's, with the round image's edge smoothed over one
// pixel whatever the dot's size. The image is see-through outside the circle
// and half so on it; how fast it fades from one pixel to the next says how many
// pixels the dot is across, and from that comes how much of this pixel is
// inside the circle. The graphics card fills that share of it
// (alphaToCoverage). three's own way to do this, `alphaTest` with
// `alphaToCoverage`, takes the fading across a pixel for the width of the edge,
// and a dot a few pixels across, where that is the whole image, came out half
// see-through and without its white rim.
const dotColour = Fn(() => {
  const colour = vec4(materialColor);
  const inside = colour.a.sub(0.5).div(colour.a.fwidth().max(1e-4)).add(0.5).clamp();
  inside.lessThanEqual(0).discard();
  return vec4(colour.rgb, inside);
});

// Dots at `positions` (x, y, z after one another) with the image `map` on them.
// The material's `size` is a dot's width in metres; `userData.positions` is
// what to mark as changed when the numbers are. `hazed` and `depthTest` are as
// for a material.
function dots(positions, map, { hazed = true, depthTest = true } = {}) {
  const places = new InstancedBufferAttribute(positions, 3);
  const material = new PointsNodeMaterial({ map, sizeAttenuation: true, alphaToCoverage: true, transparent: false, fog: false, depthTest });
  material.colorNode = dotColour();
  material.positionNode = instancedBufferAttribute(places);
  material.outputNode = ownColours({ hazed });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', SQUARE);
  geometry.setAttribute('uv', SQUARE_UV);
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  // What is drawn is where the points are, not where the square is.
  const around = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
  around.computeBoundingSphere();
  geometry.boundingSphere = around.boundingSphere;
  const mesh = new Mesh(geometry, material);
  mesh.count = places.count;
  mesh.userData.positions = places;
  return mesh;
}

const pointObject = (overlay) => dots(overlay.positions, discTexture(overlay.item.colour));

function strokeGeometry(segments) {
  const geometry = new LineSegmentsGeometry().setPositions(segments);
  geometry.setIndex(STROKE);
  return geometry;
}

function lineObject(overlay) {
  const material = new Line2NodeMaterial({
    color: overlay.item.colour,
    linewidth: LINE_WIDTH,
    alphaToCoverage: false, // that is for the round caps, which are not drawn
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    // Where outlines of two overlays run together, the one listed first in the
    // panel is drawn in front, rather than the two taking turns.
    polygonOffsetUnits: -8 - 4 * rank(overlay.item),
  });
  material.outputNode = ownColours();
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
    if (object.userData.positions) object.material.color.setScalar(night ? NIGHT_DOTS : 1);
    else object.material.color.set(night ? nightColour(item.colour, NIGHT_LINE) : item.colour);
  }

  // The ring around what was clicked: seen through whatever stands in front of it.
  const ring = dots(new Float32Array(3), discTexture(HIGHLIGHT_COLOUR, { from: RING, to: 0.88, hole: RING - 0.08 }), { hazed: false, depthTest: false });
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
        entry.object.userData.positions.needsUpdate = true;
        return;
      }
      // An outline has as many pieces as the ground asks for: start afresh.
      entry.object.geometry.dispose();
      entry.object.geometry = strokeGeometry(entry.overlay.segments);
    },

    mark(position) {
      ring.visible = position !== null;
      if (!position) return;
      ring.userData.positions.set(position);
      ring.userData.positions.needsUpdate = true;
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
