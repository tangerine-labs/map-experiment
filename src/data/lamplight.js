// The street lamps with what stops their light (scripts/build_lamp_light.py):
// reading the file, and laying its lamps out for the materials that work the
// light out (scene/lamplight.js). No three here, only arrays. Pure, with tests.

/**
 * The file as it is: `count` lamps, each with its place and, in `angles`
 * directions around it, how far its light gets.
 *
 *   places     x east, z south of the viewer's origin and the mast's height, three numbers a lamp
 *   rings      `angles` bytes a lamp: the distance to the first building in direction k, in
 *              255ths of `ringReach` metres; 255 where nothing is in the way. Direction k
 *              points 360 k / angles degrees from east towards south.
 */
export function parseLampLight(buffer) {
  const head = new DataView(buffer);
  const count = head.getUint32(0, true);
  const angles = head.getUint32(4, true);
  if (buffer.byteLength !== 12 + count * 12 + count * angles) throw new Error('The table of street lamps is not the size it says');
  return {
    count,
    angles,
    ringReach: head.getFloat32(8, true),
    places: new Float32Array(buffer, 12, count * 3),
    rings: new Uint8Array(buffer, 12 + count * 12, count * angles),
  };
}

/**
 * The rings side by side in rows, for a texture: there are more lamps than a
 * texture has rows. Each ring gets a texel more at either end, a copy of its
 * other end, so that a reading between two directions never mixes in the next
 * lamp's. Returns { data, width, height, across, stride }: lamp i's ring starts
 * at column (i mod across) * stride + 1 of row floor(i / across).
 */
export function packRings(rings, count, angles, widest = 4096) {
  const stride = angles + 2;
  const across = Math.max(1, Math.min(Math.floor(widest / stride), count));
  const width = across * stride;
  const height = Math.max(1, Math.ceil(count / across));
  const data = new Uint8Array(width * height).fill(255);
  for (let i = 0; i < count; i++) {
    const at = Math.floor(i / across) * width + (i % across) * stride;
    const ring = rings.subarray(i * angles, (i + 1) * angles);
    data[at] = ring[angles - 1];
    data.set(ring, at + 1);
    data[at + angles + 1] = ring[0];
  }
  return { data, width, height, across, stride };
}

/**
 * A grid over the ground that lists, cell by cell, the lamps that reach it:
 * those within `reach` metres of the cell, the nearest to its middle first, and
 * no more than `slots` of them. `x` and `z` are the lamps' places, `box` is
 * { x, z, width, depth }: the corner with the least x and z, and the size.
 * Returns
 *
 *   columns, rows   cells along x and along z
 *   lists           `slots` numbers a cell, row by row: lamps, then -1 to the end
 *   fullest         the most lamps that reach one cell
 *   dropped         how many listings did not fit
 */
export function lampGrid({ x, z, count, box, cell, slots, reach }) {
  const columns = Math.max(1, Math.ceil(box.width / cell));
  const rows = Math.max(1, Math.ceil(box.depth / cell));
  const found = new Map(); // cell -> [[distance to its middle, lamp], ...]
  const span = reach / cell;
  for (let i = 0; i < count; i++) {
    const cx = (x[i] - box.x) / cell;
    const cz = (z[i] - box.z) / cell;
    for (let iz = Math.max(0, Math.floor(cz - span)); iz <= Math.min(rows - 1, Math.floor(cz + span)); iz++) {
      for (let ix = Math.max(0, Math.floor(cx - span)); ix <= Math.min(columns - 1, Math.floor(cx + span)); ix++) {
        // From the lamp to the nearest point of the cell.
        const dx = Math.max(ix - cx, 0, cx - ix - 1) * cell;
        const dz = Math.max(iz - cz, 0, cz - iz - 1) * cell;
        if (Math.hypot(dx, dz) >= reach) continue;
        const key = iz * columns + ix;
        (found.get(key) ?? found.set(key, []).get(key)).push([Math.hypot(ix + 0.5 - cx, iz + 0.5 - cz), i]);
      }
    }
  }
  const lists = new Float32Array(columns * rows * slots).fill(-1);
  let fullest = 0;
  let dropped = 0;
  for (const [key, list] of found) {
    list.sort((a, b) => a[0] - b[0]);
    fullest = Math.max(fullest, list.length);
    dropped += Math.max(0, list.length - slots);
    for (let slot = 0; slot < Math.min(slots, list.length); slot++) lists[key * slots + slot] = list[slot][1];
  }
  return { columns, rows, lists, fullest, dropped };
}

/** The box that holds every lamp and all that its light reaches, as lampGrid takes it. */
export function lampBox(x, z, count, reach) {
  let west = Infinity;
  let north = Infinity;
  let east = -Infinity;
  let south = -Infinity;
  for (let i = 0; i < count; i++) {
    west = Math.min(west, x[i]);
    east = Math.max(east, x[i]);
    north = Math.min(north, z[i]);
    south = Math.max(south, z[i]);
  }
  if (!count) return { x: 0, z: 0, width: 1, depth: 1 };
  return { x: west - reach, z: north - reach, width: east - west + 2 * reach, depth: south - north + 2 * reach };
}
