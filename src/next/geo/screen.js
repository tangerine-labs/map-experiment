// Between the scene and the screen: where a point of the scene is drawn, how
// far away what a pixel shows is, whether something stands in front of a place,
// and which of a set of labels fit without covering each other. Pure maths.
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
 * Metres in front of the camera of what a pixel shows, from the four bytes that
 * three packs a depth into (MeshDepthMaterial with RGBADepthPacking). `near` and
 * `far` are the camera's. Infinity for a pixel on which nothing was drawn.
 */
export function unpackDepth(red, green, blue, alpha, near, far) {
  if (red === 255 && green === 255 && blue === 255 && alpha === 255) return Infinity;
  const z = red / 256 + green / 65536 + blue / 16777216 + alpha / 4278190080; // 0 at the near plane, 1 at the far
  return (near * far) / (far - z * (far - near));
}

/**
 * Whether a place is hidden by something in front of it. `eye` and `place` are
 * [x, y, z] in the scene, `depth` is how far in front of the camera the place
 * is, and `seen` how far what its pixel shows is. Something standing on the
 * place or right by it does not hide it: only what stands more than `slack`
 * metres nearer the eye, measured on the map.
 */
export function hiddenBehind(eye, place, depth, seen, slack) {
  if (!(seen < depth)) return false;
  return Math.hypot(place[0] - eye[0], place[2] - eye[2]) * (1 - seen / depth) > slack;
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
