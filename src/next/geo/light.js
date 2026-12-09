// Where the sun stands and what its shadow map has to cover. Pure maths.
//
// Coordinates are the viewer's: x east, y up, z south, in metres.

const RAD = Math.PI / 180;

/**
 * Unit vector towards the sun: `elevation` degrees above the horizon and
 * `azimuth` degrees clockwise from grid north.
 */
export function sunDirection(elevation, azimuth) {
  const flat = Math.cos(elevation * RAD);
  return [flat * Math.sin(azimuth * RAD), Math.sin(elevation * RAD), -flat * Math.cos(azimuth * RAD)];
}

const SMALLEST = 64; // metres: half the side of the smallest box
const STEPS = 16; // the box moves in steps of this share of its half-side
const MARGIN = 50; // metres of room in front of the highest and behind the lowest thing

/**
 * How far from the point looked at shadows are needed, for a camera `distance`
 * metres from it and `pitch` degrees from straight down: what the screen shows
 * of the ground, which is more the lower the camera looks.
 */
export function shadowReach(distance, pitch) {
  return distance * (0.8 + 1.4 * Math.sin(Math.min(pitch, 90) * RAD) ** 2);
}

/**
 * The box that the sun's shadow map covers, seen from the sun: a square of
 * `mapSize` texels around the point looked at.
 *
 *   sun       unit vector towards the sun
 *   target    the point looked at, [x, y, z]
 *   reach     metres around it that need shadows (shadowReach)
 *   mapSize   texels along a side of the shadow map
 *   low, high the heights between which everything that casts or takes a shadow lies
 *
 * Two things keep shadow edges still while the view moves. The box has one of a
 * few sizes, each 1.41 times the last, so the size of a texel on the ground
 * changes only at those steps. And the box stands on a grid that is fixed to
 * the ground and whose lines are a whole number of texels apart, so a texel
 * covers the same ground wherever the box is. The steps are coarse, a sixteenth
 * of the box's half-side: a shadow map drawn for one place serves until the
 * view has moved that far, and for any turn about the point looked at.
 *
 * Returns the camera to draw the map from, as { position, target, halfSize,
 * near, far, texel, key }: it looks from `position` at `target` and sees
 * `halfSize` metres to every side between `near` and `far`. `texel` is a
 * texel's size in metres and `key` names the box: equal keys, equal boxes.
 */
export function shadowBox({ sun, target, reach, mapSize, low, high }) {
  const [sx, sy, sz] = sun;
  const flat = Math.hypot(sx, sz);
  // Across and up as the sun sees it: `across` is level, and `up` leans away from the sun.
  const across = [sz / flat, 0, -sx / flat];
  const up = [(-sx * sy) / flat, flat, (-sy * sz) / flat];

  // The box reaches at least `reach` from the target wherever between two
  // steps the target is, so it is half a step larger than that.
  const level = Math.max(0, Math.ceil(2 * Math.log2(reach / (1 - 0.5 / STEPS) / SMALLEST)));
  const size = SMALLEST * 2 ** (level / 2);
  const step = size / STEPS; // mapSize / (2 * STEPS) texels

  const a = Math.round((target[0] * across[0] + target[2] * across[2]) / step);
  const b = Math.round((target[0] * up[0] + target[1] * up[1] + target[2] * up[2]) / step);
  // How far along the sun's direction the things in the box lie: a point at
  // height y and `v` along `up` is (y - v * up.y) / sun.y towards the sun.
  const nearest = (high - (b * step - size) * up[1]) / sy;
  const furthest = (low - (b * step + size) * up[1]) / sy;
  const at = (along) => [0, 1, 2].map((k) => a * step * across[k] + b * step * up[k] + along * sun[k]);

  return {
    position: at(nearest + MARGIN),
    target: at(furthest),
    halfSize: size,
    near: MARGIN / 2,
    far: nearest - furthest + 2 * MARGIN,
    texel: (2 * size) / mapSize,
    key: `${level}/${a}/${b}`,
  };
}

// --- The sky ------------------------------------------------------------------
//
// The sky is a few numbers, not a model of the air: pale haze at the horizon,
// blue overhead, and a glow around the sun. Colours here are linear light, red,
// green and blue, as they are meant to reach the screen.

/** The sky at the horizon, which is also the colour of the haze. */
export const HORIZON = [0.8, 0.85, 0.9];
const ZENITH = [0.17, 0.27, 0.42];
const RISE = 1; // how soon above the horizon the sky turns blue: lower is sooner
const GLOW = [0.3, 0.27, 0.22]; // added towards the sun,
const GLOW_WIDTH = 28 * RAD; // falling off over this angle

/** The sky's colour in a direction (a unit vector), with the sun at `sun`. Below the horizon it is the horizon's. */
export function skyColour([x, y, z], sun) {
  const blue = Math.max(y, 0) ** RISE;
  const angle = Math.acos(Math.min(Math.max(x * sun[0] + y * sun[1] + z * sun[2], -1), 1));
  const glow = Math.exp(-((angle / GLOW_WIDTH) ** 2));
  return HORIZON.map((horizon, k) => horizon + (ZENITH[k] - horizon) * blue + GLOW[k] * glow);
}

/**
 * The light the whole sky gives a level, matte surface, as the share of its own
 * colour that the surface shows: the sky's colour averaged over the directions
 * above the horizon, each weighted by how squarely its light falls.
 */
export function skyLight(sun, steps = 48) {
  const total = [0, 0, 0];
  let weight = 0;
  for (let i = 0; i < steps; i++) {
    const elevation = ((i + 0.5) / steps) * (Math.PI / 2);
    const flat = Math.cos(elevation);
    const height = Math.sin(elevation);
    for (let j = 0; j < steps * 2; j++) {
      const around = ((j + 0.5) / (steps * 2)) * 2 * Math.PI;
      const colour = skyColour([flat * Math.cos(around), height, flat * Math.sin(around)], sun);
      // A band of sky at this elevation is `flat` wide, and its light falls at `height`.
      const w = flat * height;
      for (let k = 0; k < 3; k++) total[k] += colour[k] * w;
      weight += w;
    }
  }
  return total.map((value) => value / weight);
}
