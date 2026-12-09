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
import { BufferAttribute, BufferGeometry, DataTexture, Group, LinearFilter, LinearMipmapLinearFilter, Points, PointsMaterial, SRGBColorSpace } from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LINE_WIDTH, OVERLAYS, drawnAt, pointRadius, pointRim } from '../data/overlays.js';
import { metresPerPixel } from '../geo/view.js';

const DISC = 64; // pixels across the dot's image
const RIM = 0.2; // the white rim's share of the dot's radius

const CLEAR = 0.3; // metres everything is kept off the ground at the least

/**
 * Metres above the ground that an overlay of a kind is drawn. `view` is
 * { zoom, distance, height }, with the viewport's height in pixels.
 */
export function liftAt(kind, { zoom, distance, height }) {
  const pixels = kind === 'point' ? pointRadius(zoom) + pointRim(zoom) : LINE_WIDTH;
  return CLEAR + pixels * metresPerPixel(distance, height);
}

// A dot in `colour` with a white rim, computed: the points' sprite.
function discTexture(colour) {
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
        const r = Math.hypot(x, y);
        // The disc stops short of the edge so that its outline is smoothed too.
        if (r < 0.94) inside++;
        if (r < 0.94 * (1 - RIM)) core++;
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

function pointObject(overlay) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(overlay.positions, 3));
  geometry.computeBoundingSphere();
  // Colours as chosen, not run through the scene's tone mapping, so that a dot
  // matches its swatch in the panel. They do fade into the haze with the ground.
  const material = new PointsMaterial({
    map: discTexture(overlay.item.colour),
    sizeAttenuation: true,
    alphaTest: 0.5,
    alphaToCoverage: true,
    toneMapped: false,
    fog: true,
  });
  return new Points(geometry, material);
}

function lineObject(overlay) {
  const geometry = new LineSegmentsGeometry().setPositions(overlay.segments);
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
  return new LineSegments2(geometry, material);
}

/**
 * Adds a group for the overlays to `scene`. Returns:
 *   show(overlay)   draw a loaded overlay
 *   hide(id)        stop drawing it
 *   moved(id)       its heights were changed in place: send them to the GPU
 *   setView(view)   follow the camera: { zoom, distance, height }, with the
 *                   viewport's height in pixels
 */
export function createOverlayScene({ scene }) {
  const group = new Group();
  scene.add(group);

  const drawn = new Map(); // id -> { overlay, object, on }
  let view = null;

  function fit({ overlay, object, on }) {
    object.visible = on && (overlay.kind !== 'point' || drawnAt(overlay.item, view.zoom));
    object.position.y = liftAt(overlay.kind, view);
    if (overlay.kind === 'point') {
      // A size in metres that comes to the wanted pixels at the centre of the
      // view, so dots shrink with distance as they do in the legacy viewer.
      const pixels = 2 * (pointRadius(view.zoom) + pointRim(view.zoom));
      object.material.size = (pixels * 2 * view.distance) / view.height;
    }
  }

  return {
    show(overlay) {
      const { id, kind } = overlay.item;
      let entry = drawn.get(id);
      if (!entry) {
        entry = { overlay, object: kind === 'point' ? pointObject(overlay) : lineObject(overlay), on: true };
        entry.object.renderOrder = 1 + rank(overlay.item);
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
      const { attributes } = entry.object.geometry;
      if (entry.overlay.kind === 'point') attributes.position.needsUpdate = true;
      else attributes.instanceStart.data.needsUpdate = true;
    },

    setView(next) {
      view = next;
      for (const entry of drawn.values()) fit(entry);
    },
  };
}
