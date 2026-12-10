// The light of a street lamp on the ground, and the patch of ground it lies on.
// Pure maths.

/**
 * How brightly a lamp lights the ground `distance` metres from the foot of its
 * mast, as a share of the light at the foot. The lamp is a bare point `height`
 * metres up that shines alike in all directions: the light thins with the
 * square of the way from the lamp and falls ever more slantwise, which together
 * is the cube of the cosine of the angle from straight down. Past `reach` there
 * is none, and it is eased down to that, so the pool has no edge.
 */
export function poolLight(distance, height, reach) {
  if (distance >= reach) return 0;
  const bare = (1 + (distance / height) ** 2) ** -1.5;
  const ease = (1 - (distance / reach) ** 2) ** 2;
  return bare * ease;
}

/**
 * A pool that would be smaller on screen than `least` metres across its radius
 * is drawn that large instead, and as much dimmer as it is larger in area, so
 * the same light reaches the screen. Returns [radius, share of brightness].
 */
export function poolSize(radius, least) {
  if (radius >= least) return [radius, 1];
  return [least, (radius / least) ** 2];
}

/**
 * The plane to lay a pool on: through ground that is `centre` high at the lamp
 * and `east`, `west`, `north` and `south` high at `step` metres from it. Returns
 * { height, eastward, southward, lift }: the plane's height at the lamp, its
 * rise per metre to the east and to the south, and how far the ground at any of
 * the five points stands above it.
 */
export function poolPlane(centre, east, west, north, south, step) {
  const height = (centre + east + west + north + south) / 5;
  const eastward = (east - west) / (2 * step);
  const southward = (south - north) / (2 * step);
  const lift = Math.max(centre - height, east - height - eastward * step, west - height + eastward * step, south - height - southward * step, north - height + southward * step);
  return { height, eastward, southward, lift };
}
