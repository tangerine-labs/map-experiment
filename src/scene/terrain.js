// Draws the ground. Every square kilometre is a patch from the coarse grid until
// its full-detail tile arrives, which then takes the patch's place. Each patch
// has a skirt hanging from its edge, which closes the cracks where a detailed
// patch meets a coarse one. Beyond the last patch the ground goes on flat at
// sea level, where the terrain data has been eased down to.
//
// A detailed tile far from the eye is drawn from every second sample
// (sampleStep in geo/grid.js). Its skirt closes the cracks against a neighbour
// drawn in full, and its picture and its light are the same.
//
// The ground image (scripts/build_ground.py) is draped on it: the picture of the
// whole area on the coarse patches, and on each detailed tile its own picture at
// a metre a pixel. A picture is placed by the ground it covers, so a tile whose
// samples start 2 m in from the kilometre line starts 2 pixels into its picture.
import { Box3, BufferAttribute, BufferGeometry, Color, Group, LinearFilter, Mesh, MeshBasicMaterial, MeshStandardNodeMaterial, SRGBColorSpace, Texture, Vector3 } from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { imageUv, sampleStep } from '../geo/grid.js';
import { screenOutput } from './output.js';

const LAND_COLOUR = '#ebe8e1'; // the picture's own colour for land, drawn until the picture is here
const SKIRT = 20; // metres the skirt hangs down
const FLAT_REACH = 500000; // metres of flat ground beyond the terrain, out past the haze

const indexCache = new Map();

// Triangles for a grid of n x n vertices followed by the 4(n - 1) skirt vertices
// under its rim. The same for every patch of a size, so worked out once.
function indices(n) {
  if (indexCache.has(n)) return indexCache.get(n);
  const rim = rimOf(n);
  const total = n * n + rim.length;
  const index = new (total > 65535 ? Uint32Array : Uint16Array)(((n - 1) * (n - 1) + rim.length) * 6);
  let at = 0;
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c;
      index.set([a, a + n, a + 1, a + n, a + n + 1, a + 1], at);
      at += 6;
    }
  }
  rim.forEach((vertex, k) => {
    const next = (k + 1) % rim.length;
    index.set([vertex, rim[next], n * n + k, rim[next], n * n + next, n * n + k], at);
    at += 6;
  });
  indexCache.set(n, index);
  return index;
}

// The vertices along the edge of the grid, clockwise seen from above.
function rimOf(n) {
  const rim = [];
  for (let c = 0; c < n - 1; c++) rim.push(c);
  for (let r = 0; r < n - 1; r++) rim.push(r * n + n - 1);
  for (let c = n - 1; c > 0; c--) rim.push((n - 1) * n + c);
  for (let r = n - 1; r > 0; r--) rim.push(r * n);
  return rim;
}

/**
 * Geometry for `samples` x `samples` samples of `grid`, starting at `row`,
 * `column`, with a vertex at every `step`th of them. The slope at a vertex is
 * taken from the samples next to it, also beyond the window where the grid has
 * them, so patches cut from one grid are lit alike where they meet, and a patch
 * is lit alike at any step. `bounds` is the ground covered by the picture that
 * is drawn on it.
 */
function patchGeometry(grid, frame, row, column, samples, bounds, step = 1) {
  const { heights, columns, rows, spacing, unit } = grid;
  const n = (samples - 1) / step + 1;
  const rim = rimOf(n);
  const position = new Float32Array((n * n + rim.length) * 3);
  const normal = new Float32Array(position.length);
  const uv = new Float32Array((n * n + rim.length) * 2);
  for (let r = 0; r < n; r++) {
    const R = row + r * step;
    const north = Math.max(R - 1, 0);
    const south = Math.min(R + 1, rows - 1);
    for (let c = 0; c < n; c++) {
      const C = column + c * step;
      const west = Math.max(C - 1, 0);
      const east = Math.min(C + 1, columns - 1);
      const [x, z] = frame.toLocal(grid.west + C * spacing, grid.north - R * spacing);
      const eastward = ((heights[R * columns + east] - heights[R * columns + west]) * unit) / ((east - west) * spacing);
      const northward = ((heights[north * columns + C] - heights[south * columns + C]) * unit) / ((south - north) * spacing);
      const length = Math.hypot(eastward, 1, northward);
      const at = (r * n + c) * 3;
      position[at] = x;
      position[at + 1] = heights[R * columns + C] * unit;
      position[at + 2] = z;
      normal[at] = -eastward / length;
      normal[at + 1] = 1 / length;
      normal[at + 2] = northward / length;
      uv.set(imageUv(bounds, grid.west + C * spacing, grid.north - R * spacing), (r * n + c) * 2);
    }
  }
  rim.forEach((vertex, k) => {
    const from = vertex * 3;
    const to = (n * n + k) * 3;
    position.set(position.subarray(from, from + 3), to);
    position[to + 1] -= SKIRT;
    // Lit like the rim it hangs from, so it does not show as a dark line.
    normal.set(normal.subarray(from, from + 3), to);
    uv.set(uv.subarray(vertex * 2, vertex * 2 + 2), (n * n + k) * 2);
  });

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
  geometry.setIndex(new BufferAttribute(indices(n), 1));
  geometry.computeBoundingSphere();
  return geometry;
}

// Flat ground at sea level around the box [west, south, east, north]: a square
// frame, 8 triangles. It lies outside the picture that covers `bounds`, so all
// of it is drawn in the colours of the picture's edge.
function surroundGeometry(frame, [west, south, east, north], bounds) {
  const xs = [west - FLAT_REACH, west, east, east + FLAT_REACH];
  const ns = [north + FLAT_REACH, north, south, south - FLAT_REACH];
  const position = [];
  const uv = [];
  for (const n of ns) {
    for (const e of xs) {
      const [x, z] = frame.toLocal(e, n);
      position.push(x, 0, z);
      uv.push(...imageUv(bounds, e, n));
    }
  }
  const index = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      if (r === 1 && c === 1) continue;
      const a = r * 4 + c;
      index.push(a, a + 4, a + 1, a + 4, a + 5, a + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(16 * 3).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  geometry.setIndex(index);
  return geometry;
}

// A picture as a texture. Its edge pixels go on beyond it, it is in screen
// colours, and it is smoothed along the line of sight as well as across it, so
// that roads seen at a low angle neither shimmer nor blur away.
function textureOf(image, anisotropy) {
  const texture = new Texture(image);
  texture.colorSpace = SRGBColorSpace;
  texture.flipY = false; // the picture comes with its southern edge first (data/terrain.js)
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return texture;
}

// The ground is matte everywhere: nothing of the sky shows in it.
function groundMaterial(map) {
  const material = new MeshStandardNodeMaterial({ color: map ? '#ffffff' : LAND_COLOUR, map, roughness: 1, metalness: 0, fog: false });
  material.outputNode = screenOutput();
  return material;
}

// Dress a ground material for the time of day: its picture multiplied by `tint`,
// and with `contrast` above 0, its darker colours darkened further. That is done
// with the picture itself as the material's occlusion map: the light of the sky
// on a pixel is multiplied by the pixel's own red, which is high for roads and
// bare land and low for water, woods and grass. So at night water is the darkest
// thing on the ground and roads the lightest, from the one picture. By day there
// is no such map, and the ground is drawn exactly as it was.
function dress(material, tint, contrast) {
  material.color.set(material.map ? '#ffffff' : LAND_COLOUR).multiply(tint);
  const shade = contrast > 0 ? material.map : null;
  if (material.aoMap !== shade) {
    material.aoMap = shade;
    material.needsUpdate = true;
  }
  material.aoMapIntensity = contrast;
}

/**
 * Adds the ground to `scene`, drawn from the coarse grid. `tiling` and `images`
 * are from geo/grid.js, and `anisotropy` is how far the graphics card may smooth
 * a picture seen at a low angle. The ground is also added to `pickScene`, in
 * the colour that means nothing, so that it hides what lies behind it. Returns
 *
 *   show(kx, ky, grid, image)  draw a square from its tile's grid, with its picture
 *   hide(kx, ky)               go back to the coarse patch
 *   setOverview(pictures)      the picture of the whole area, { image, small }
 *   setTint(colour, contrast)  multiply the picture by `colour` ([red, green, blue]) and
 *                              darken its darker colours further (see dress above)
 *   refine(eye, most)          draw each detailed tile as finely as its distance from
 *                              `eye` (a Vector3) asks, at most `most` changes a call;
 *                              returns how many are left to change
 *   onChange(listener)         call `listener(kx, ky)` when a square changes its shape
 *   count()                    how many pictures are drawn and how many tiles at each
 *                              step, for measuring
 */
export function createTerrainScene({ scene, pickScene, frame, tiling, images, coarse, anisotropy = 1 }) {
  const size = images.size;
  const whole = images.overview.bounds;
  const material = groundMaterial(null);
  const beyond = groundMaterial(null);
  const tint = new Color(1, 1, 1);
  let contrast = 0;
  const listeners = [];
  const group = new Group();
  scene.add(group);

  const south = coarse.north - (coarse.rows - 1) * coarse.spacing;
  const east = coarse.west + (coarse.columns - 1) * coarse.spacing;
  const surround = new Mesh(surroundGeometry(frame, [coarse.west, south, east, coarse.north], whole), beyond);
  surround.frustumCulled = false;
  surround.receiveShadow = true;
  group.add(surround);

  // The coarse patches are one mesh, each patch a run of its triangles, so the
  // whole area is a handful of draw calls: the runs between the patches that
  // detailed tiles have replaced.
  // The terrain reaches further than the picture. A square outside it is drawn
  // like the flat ground beyond, in the colours of the picture's edge.
  const squares = new Map(); // key -> { start, count, plain, detail: Mesh or null }, in the mesh's order
  const patches = tiling.squares.map(([kx, ky]) => {
    const [w, , e, n] = tiling.bounds(kx, ky);
    const samples = Math.round((e - w) / coarse.spacing) + 1;
    const row = Math.round((coarse.north - n) / coarse.spacing);
    const column = Math.round((w - coarse.west) / coarse.spacing);
    const geometry = patchGeometry(coarse, frame, row, column, samples, whole);
    const count = geometry.index.count;
    const plain = (e + w) / 2 < whole[0] || (e + w) / 2 > whole[2] || n - size / 2 < whole[1] || n - size / 2 > whole[3];
    squares.set(tiling.key(kx, ky), { start: squares.size * count, count, plain, detail: null });
    return geometry;
  });
  const materials = [material, beyond];
  const coarseMesh = new Mesh(mergeGeometries(patches), materials);
  coarseMesh.frustumCulled = false;
  coarseMesh.receiveShadow = true;
  group.add(coarseMesh);
  const nothing = new MeshBasicMaterial({ color: '#000000', fog: false, toneMapped: false });
  const coarseTwin = new Mesh(coarseMesh.geometry, [nothing, nothing]);
  coarseTwin.frustumCulled = false;
  pickScene.add(coarseTwin);

  function drawCoarse() {
    coarseMesh.geometry.clearGroups();
    let run = null;
    for (const { start, count, plain, detail } of squares.values()) {
      const materialIndex = plain ? 1 : 0;
      if (detail) run = null;
      else if (run?.materialIndex === materialIndex) run.count += count;
      else coarseMesh.geometry.groups.push((run = { start, count, materialIndex }));
    }
  }
  drawCoarse();

  let pictures = 0;
  let eye = null; // where the view was last drawn from
  const corner = new Vector3();

  // The box a tile's ground is in, for how far it is from the eye.
  function boxOf(kx, ky) {
    const [w, s, e, n] = tiling.bounds(kx, ky);
    const box = new Box3();
    for (const [east, north] of [[w, n], [e, s]]) {
      const [x, z] = frame.toLocal(east, north);
      box.expandByPoint(corner.set(x, 0, z));
    }
    return box;
  }

  function hide(kx, ky) {
    const square = squares.get(tiling.key(kx, ky));
    if (!square?.detail) return;
    group.remove(square.detail);
    pickScene.remove(square.detail.userData.twin);
    square.detail.geometry.dispose();
    const { map } = square.detail.material;
    if (!materials.includes(square.detail.material)) {
      square.detail.material.dispose();
      map.dispose();
      map.image.close?.();
      pictures--;
    }
    square.detail = null;
    drawCoarse();
    for (const listener of listeners) listener(kx, ky);
  }

  return {
    show(kx, ky, grid, image) {
      hide(kx, ky);
      const square = squares.get(tiling.key(kx, ky));
      // Without a picture of its own, a tile shows its part of the whole area's.
      const bounds = image ? images.bounds(kx * size, ky * size) : whole;
      const shared = square.plain ? beyond : material;
      const box = boxOf(kx, ky);
      const step = eye ? sampleStep(box.distanceToPoint(eye)) : 1;
      square.detail = new Mesh(patchGeometry(grid, frame, 0, 0, grid.columns, bounds, step), image ? groundMaterial(textureOf(image, anisotropy)) : shared);
      if (image) dress(square.detail.material, tint, contrast);
      square.detail.receiveShadow = true;
      Object.assign(square.detail.userData, { twin: new Mesh(square.detail.geometry, nothing), grid, bounds, box, step });
      if (image) pictures++;
      group.add(square.detail);
      pickScene.add(square.detail.userData.twin);
      drawCoarse();
      for (const listener of listeners) listener(kx, ky);
    },
    hide,

    setOverview({ image, small }) {
      material.map = textureOf(image, anisotropy);
      // Beyond the area there is no picture. The ground there takes the colours
      // of the picture's edge, from a copy with a pixel per tile: sea stays sea
      // and land stays land, with nothing in it that could be taken for a street.
      beyond.map = textureOf(small, 1);
      beyond.map.generateMipmaps = false;
      beyond.map.minFilter = LinearFilter;
      for (const each of [material, beyond]) {
        dress(each, tint, contrast);
        each.needsUpdate = true;
      }
    },

    setTint(colour, next = 0) {
      tint.setRGB(...colour);
      contrast = next;
      const own = [...squares.values()].map(({ detail }) => detail?.material).filter(Boolean);
      for (const each of new Set([material, beyond, ...own])) dress(each, tint, contrast);
    },

    refine(from, most = 2) {
      eye = (eye ?? new Vector3()).copy(from);
      let left = 0;
      for (const { detail } of squares.values()) {
        if (!detail) continue;
        const { twin, grid, bounds, box, step } = detail.userData;
        const wanted = sampleStep(box.distanceToPoint(eye), step);
        if (wanted === step) continue;
        if (most-- <= 0) {
          left++;
          continue;
        }
        detail.geometry.dispose();
        detail.geometry = twin.geometry = patchGeometry(grid, frame, 0, 0, grid.columns, bounds, wanted);
        detail.userData.step = wanted;
      }
      return left;
    },

    onChange: (listener) => listeners.push(listener),

    count: () => {
      const steps = {};
      for (const { detail } of squares.values()) if (detail) steps[detail.userData.step] = (steps[detail.userData.step] ?? 0) + 1;
      return { pictures, overview: material.map !== null, steps };
    },
  };
}
