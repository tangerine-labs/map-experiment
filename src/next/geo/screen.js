// Between the scene and the screen: where a point of the scene is drawn, where
// a line of sight meets the ground, and which of a set of labels fit without
// covering each other. Pure maths.
//
// A view is { matrix, width, height }: the camera's projection times its view
// matrix as 16 numbers, column by column, and the viewport in CSS pixels.

/**
 * Where the scene point x, y, z is drawn. Writes the pixel position and the
 * depth (metres in front of the camera) to `out` and returns true, or returns
 * false for a point that is not in front of the camera.
 */
export function toScreen(m, width, height, x, y, z, out) {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (!(w > 0)) return false;
  out[0] = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * 0.5 * width;
  out[1] = (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * 0.5 * height;
  out[2] = w;
  return true;
}

/**
 * Where a ray first meets the ground: { point: [x, y, z], distance }, or null
 * if it does not within `far` metres. `origin` and `direction` (a unit vector)
 * are in the scene's frame and `ground(x, z)` is the height of the ground.
 *
 * The ray is walked in steps of `stride` times its height above the ground, at
 * least `minStep`, and the crossing is then closed in on. A ridge narrower than
 * a step can be stepped over; the terrain has none that sharp. `ceiling` is a
 * height the ground never reaches: a ray climbing above it is given up on.
 */
export function groundHit(origin, direction, ground, { far, minStep = 1, stride = 0.5, ceiling = 500 }) {
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = direction;
  const above = (t) => oy + dy * t - ground(ox + dx * t, oz + dz * t);
  let t = 0;
  let height = above(0);
  if (height < 0) return null;
  while (t < far) {
    if (dy >= 0 && oy + dy * t > ceiling) return null;
    const next = Math.min(t + Math.max(minStep, height * stride), far);
    const nextHeight = above(next);
    if (nextHeight <= 0) {
      let low = t;
      let high = next;
      for (let i = 0; i < 24 && high - low > 0.01; i++) {
        const middle = (low + high) / 2;
        if (above(middle) > 0) low = middle;
        else high = middle;
      }
      const x = ox + dx * high;
      const z = oz + dz * high;
      return { point: [x, ground(x, z), z], distance: high };
    }
    if (next === far) break;
    t = next;
    height = nextHeight;
  }
  return null;
}

/**
 * Choose which labels to show: each is taken, in order, unless it overlaps one
 * taken before it. `boxes` holds left, top, right, bottom per label, most
 * important first; `count` is how many of them to look at. Writes 1 or 0 per
 * label to `shown` and returns how many were taken. A box with left > right is
 * skipped: that is how a label that is off the screen is passed in.
 */
export function declutter(boxes, count, shown) {
  let taken = 0;
  for (let i = 0; i < count; i++) {
    const a = i * 4;
    let fits = boxes[a] <= boxes[a + 2];
    for (let j = 0; fits && j < i; j++) {
      const b = j * 4;
      fits = !shown[j] || boxes[a] >= boxes[b + 2] || boxes[a + 2] <= boxes[b] || boxes[a + 1] >= boxes[b + 3] || boxes[a + 3] <= boxes[b + 1];
    }
    shown[i] = fits ? 1 : 0;
    taken += shown[i];
  }
  return taken;
}
