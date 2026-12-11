// Draws the buildings: every one of them real triangles with the same material,
// whether its shape comes from the city model or from its footprint. A coarse
// tile shows plain blocks until the detail tiles over it arrive; each of those
// then takes over its part of the coarse tile, so nothing is drawn twice and
// nothing is missing in between.
//
// One material draws them all. What differs from surface to surface is data on
// the vertices: the colour, which the colour mode decides, and a place in a small
// lookup texture that holds the roughness and metalness of each kind of surface
// (materials.js). The texture is made here from that table; it is not an image.
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardNodeMaterial,
  NearestFilter,
} from 'three/webgpu';
import { attribute, cameraPosition, positionWorld, smoothstep, texture, uv } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { visibleRuns } from '../data/buildings.js';
import { SURFACES, surfaceIndex } from '../materials.js';
import { HIGHLIGHT_COLOUR, PROPERTIES, buildingColour, rgb } from '../modes.js';
import { screenOutput } from './output.js';

const REFLECTION = 1; // how strongly buildings mirror the sky, times the scene's own setting
const SHADOW_SLOPE = 2; // how far a face is moved back in the shadow map, in steps of its own slope there
// A lamp shows as a glint in a smooth wall up to the first of these distances from the camera, in
// metres, and not at all from the second: further off the wall is only lit, more or less.
const GLINT = [400, 900];
// And the wall is lit by the lamps up to the first of these distances, and not from the second:
// from there a lamp's light on a wall is smaller than a pixel, and nothing is worked out for it.
const LAMPLIT = [1400, 2200];
const MAX_SLOTS = 255; // tiles that can be told apart when picking

// A screen colour channel (0 to 255) as the linear light the renderer works in, 0 to 65535.
const LINEAR = Uint16Array.from({ length: 256 }, (_, value) => {
  const c = value / 255;
  return Math.round(65535 * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
});

// Roughness in the green channel and metalness in the blue, as three reads them;
// one texel per kind of surface.
function surfaceTexture() {
  const data = new Uint8Array(SURFACES.length * 4);
  SURFACES.forEach(({ roughness, metalness }, i) => data.set([0, Math.round(roughness * 255), Math.round(metalness * 255), 255], i * 4));
  const texture = new DataTexture(data, SURFACES.length, 1);
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

/**
 * `tiling` is from data/buildings.js. `invalidate()` asks for a frame, and
 * `reshaped()` says that what stands in the scene, and so its shadows, has
 * changed. Returns `show(level, key, tile)` and `hide(level, key)` for tiles as
 * they come and go, `setDetail(on)`, `setMode(mode)`, `setHighlight(ids)`, and
 * for picking `resolve(pixel)`: the buildings are drawn into `pickScene` too,
 * each in a colour that says which it is.
 */
export function createBuildingScene({ scene, pickScene, frame, tiling, invalidate, reshaped = () => {} }) {
  const surfaces = surfaceTexture();
  // The texture's values are used as they are: the material's own factors stay at 1.
  // Both sides of a face are drawn: a few of the city model's walls are wound
  // inwards, and would be holes otherwise.
  const material = new MeshStandardNodeMaterial({
    side: DoubleSide,
    shadowSide: DoubleSide,
    vertexColors: true,
    flatShading: true,
    roughness: 1,
    metalness: 1,
    roughnessMap: surfaces,
    metalnessMap: surfaces,
    envMapIntensity: REFLECTION,
    fog: false,
  });
  material.outputNode = screenOutput({ faceted: true });
  // How the buildings are drawn into the sun's shadow map: every face, moved
  // away from the sun by more the more steeply the sun's rays graze it, so that
  // a face in the sun does not shade itself in stripes. The renderer draws all
  // that casts a shadow with one material of its own, which it hands over
  // before each thing and after it: the buildings set it up and put it back.
  const intoShadow = (renderer, object, camera, shadowCamera, geometry, depthMaterial) => {
    depthMaterial.polygonOffset = true;
    depthMaterial.polygonOffsetFactor = depthMaterial.polygonOffsetUnits = SHADOW_SLOPE;
  };
  const outOfShadow = (renderer, object, camera, shadowCamera, geometry, depthMaterial) => {
    depthMaterial.polygonOffset = false;
    depthMaterial.polygonOffsetFactor = depthMaterial.polygonOffsetUnits = 0;
  };
  // For picking: each vertex's colour says which building it is (see resolve).
  const pickMaterial = new MeshBasicMaterial({ side: DoubleSide, vertexColors: true, fog: false, toneMapped: false });
  const loader = new GLTFLoader();

  const group = new Group();
  scene.add(group);

  const tiles = { coarse: new Map(), detail: new Map() };
  const pending = new Map(); // tiles being read, by level and key
  const covered = new Map(); // coarse key -> the parts of it that loaded detail tiles draw
  const slots = Array(MAX_SLOTS + 1).fill(null); // slot 0 is "nothing"
  let mode = 'plain';
  let lit = new Set(); // ids of highlighted buildings
  let detailOn = true;
  let lamplit = null; // the lamps whose light the material shows, and the node that works it out

  const partsOver = (coarseKey) => {
    if (!covered.has(coarseKey)) covered.set(coarseKey, new Set());
    return covered.get(coarseKey);
  };

  // Colour buildings `from` up to `to` of a tile for the mode and the highlight.
  const properties = {};
  function paint(tile, from = 0, to = tile.list.id.length) {
    const { list, kinds, colours } = tile;
    const array = colours.array;
    const highlight = rgb(HIGHLIGHT_COLOUR);
    for (let k = from; k < to; k++) {
      for (const name of PROPERTIES) properties[name] = list[name][k];
      const isLit = lit.has(list.id[k]);
      const wall = isLit ? highlight : buildingColour(mode, properties, 0);
      const roof = isLit ? highlight : buildingColour(mode, properties, 1);
      for (let v = list.vertexStart[k]; v < list.vertexStart[k + 1]; v++) {
        const colour = kinds[v] ? roof : wall;
        array[v * 3] = LINEAR[Math.round(colour[0])];
        array[v * 3 + 1] = LINEAR[Math.round(colour[1])];
        array[v * 3 + 2] = LINEAR[Math.round(colour[2])];
      }
    }
    const start = list.vertexStart[from] * 3;
    colours.addUpdateRange(start, list.vertexStart[to] * 3 - start);
    colours.needsUpdate = true;
  }

  // Draw the parts of a coarse tile that no shown detail tile draws.
  function cover(coarseKey) {
    const tile = tiles.coarse.get(coarseKey);
    if (!tile) return;
    const runs = visibleRuns(tile.list, detailOn ? partsOver(coarseKey) : new Set());
    for (const mesh of [tile.mesh, tile.pickMesh]) {
      mesh.geometry.clearGroups();
      for (const { start, count } of runs) mesh.geometry.addGroup(start, count, 0);
      mesh.visible = runs.length > 0;
    }
  }

  function build(level, key, list, mesh) {
    const geometry = mesh.geometry;
    const count = geometry.attributes.position.count;
    const about = geometry.attributes._building; // [building, kind] per vertex
    const kinds = new Uint8Array(count);
    const surface = new Uint8Array(count * 2);
    const id = new Uint8Array(count * 3);
    const slot = slots.indexOf(null, 1);
    if (slot < 0) throw new Error('More building tiles than can be picked from');
    for (let k = 0; k < list.id.length; k++) {
      const places = [surfaceIndex(0, list.wall[k]), surfaceIndex(1, list.roofing[k])];
      for (let v = list.vertexStart[k]; v < list.vertexStart[k + 1]; v++) {
        kinds[v] = about.getY(v);
        surface[v * 2] = Math.round(((places[kinds[v]] + 0.5) / SURFACES.length) * 255);
        surface[v * 2 + 1] = 128;
        id[v * 3] = k & 255;
        id[v * 3 + 1] = k >> 8;
        id[v * 3 + 2] = slot;
      }
    }
    geometry.deleteAttribute('_building');
    const colours = new BufferAttribute(new Uint16Array(count * 3), 3, true);
    geometry.setAttribute('color', colours);
    geometry.setAttribute('uv', new BufferAttribute(surface, 2, true));

    // The same triangles again for picking, with the building in place of the colour.
    const pickGeometry = new BufferGeometry();
    pickGeometry.setAttribute('position', geometry.attributes.position);
    pickGeometry.setAttribute('color', new BufferAttribute(id, 3, true));
    pickGeometry.setIndex(geometry.index);
    pickGeometry.boundingSphere = geometry.boundingSphere;

    // The file is in metres east, north and up from the tile's corner; the scene
    // has y up and north along minus z.
    const [east, north] = tiling[level].corner(key);
    const [x, z] = frame.toLocal(east, north);
    const place = (parent, child) => {
      const holder = new Group();
      holder.position.set(x, 0, z);
      holder.rotation.x = -Math.PI / 2;
      holder.add(child);
      parent.add(holder);
      return holder;
    };
    mesh.material.dispose?.();
    // A coarse tile is drawn in runs, which three does for a list of materials.
    mesh.material = level === 'coarse' ? [material] : material;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.onBeforeShadow = intoShadow;
    mesh.onAfterShadow = outOfShadow;
    const pickMesh = new Mesh(pickGeometry, level === 'coarse' ? [pickMaterial] : pickMaterial);
    pickMesh.position.copy(mesh.position);
    pickMesh.scale.copy(mesh.scale);

    const tile = { level, key, list, kinds, colours, mesh, pickMesh, slot, holder: place(group, mesh), pickHolder: place(pickScene, pickMesh) };
    slots[slot] = tile;
    paint(tile);
    return tile;
  }

  function hide(level, key) {
    pending.delete(`${level}/${key}`);
    const tile = tiles[level].get(key);
    if (!tile) return;
    tiles[level].delete(key);
    slots[tile.slot] = null;
    group.remove(tile.holder);
    pickScene.remove(tile.pickHolder);
    tile.mesh.geometry.dispose();
    tile.pickMesh.geometry.dispose();
    if (level === 'detail') {
      const { coarse, part } = tiling.placeOf(key);
      partsOver(coarse).delete(part);
      cover(coarse);
    }
    reshaped();
    invalidate();
  }

  return {
    material,

    /** Draw a tile that has arrived: `list` is its buildings and `mesh` its .glb file's bytes. */
    async show(level, key, { list, mesh: bytes }) {
      const token = {};
      pending.set(`${level}/${key}`, token);
      const gltf = await loader.parseAsync(bytes, '');
      if (pending.get(`${level}/${key}`) !== token) return; // let go while it was read
      pending.delete(`${level}/${key}`);
      const tile = build(level, key, list, gltf.scene.children[0]);
      tiles[level].set(key, tile);
      if (level === 'detail') {
        tile.holder.visible = tile.pickHolder.visible = detailOn;
        const { coarse, part } = tiling.placeOf(key);
        partsOver(coarse).add(part);
        cover(coarse);
      } else {
        cover(key);
      }
      reshaped();
      invalidate();
    },

    hide,

    /** Whether detail tiles are drawn. From far away the coarse blocks are enough. */
    setDetail(on) {
      if (on === detailOn) return;
      detailOn = on;
      for (const tile of tiles.detail.values()) tile.holder.visible = tile.pickHolder.visible = on;
      for (const key of tiles.coarse.keys()) cover(key);
      reshaped();
      invalidate();
    },

    /**
     * Light the buildings with the street lamps as well, or with null no longer.
     * `lamplight` is from lamplight.js. The material is made anew for it, once:
     * by day it works out nothing for a lamp.
     */
    setLampLight(lamplight) {
      if ((lamplit?.lamplight ?? null) === lamplight) return;
      if (lamplight) {
        const surface = texture(surfaces, uv());
        const away = cameraPosition.distance(positionWorld);
        const near = smoothstep(GLINT[0], GLINT[1], away).oneMinus();
        const share = smoothstep(LAMPLIT[0], LAMPLIT[1], away).oneMinus();
        lamplit = { lamplight, node: lamplight.light({ albedo: attribute('color', 'vec3'), roughness: surface.g, metalness: surface.b, near, share }) };
      } else {
        lamplit = null;
      }
      material.emissiveNode = lamplit?.node ?? null;
      material.needsUpdate = true;
      invalidate();
    },

    /** Colour the buildings by a mode of modes.js. */
    setMode(next) {
      if (next === mode) return;
      mode = next;
      for (const level of [tiles.coarse, tiles.detail]) {
        for (const tile of level.values()) {
          tile.colours.clearUpdateRanges();
          paint(tile);
        }
      }
      invalidate();
    },

    /** Highlight the buildings with these ids, and no others. */
    setHighlight(ids) {
      const next = new Set(ids);
      const changed = [...lit, ...next].filter((id) => lit.has(id) !== next.has(id));
      if (!changed.length) return;
      lit = next;
      for (const level of [tiles.coarse, tiles.detail]) {
        for (const tile of level.values()) {
          for (const id of changed) {
            const k = tile.list.id.indexOf(id);
            if (k >= 0) paint(tile, k, k + 1);
          }
        }
      }
      invalidate();
    },

    /**
     * The building a pixel of the pick scene shows, as { kind: 'building', level,
     * key, k, id } with `k` its place in the tile's list, or null. `pixel` is its
     * red, green, blue.
     */
    resolve([red, green, blue]) {
      const tile = slots[blue];
      const k = red + green * 256;
      return tile && k < tile.list.id.length ? { kind: 'building', level: tile.level, key: tile.key, k, id: tile.list.id[k] } : null;
    },

    /** How many tiles are drawn, for the console. */
    count: () => ({ coarse: tiles.coarse.size, detail: tiles.detail.size }),
  };
}
