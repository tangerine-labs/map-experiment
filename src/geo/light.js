// Where the sun stands, what its shadow map has to cover, and the light of day
// and of night as numbers. Pure maths.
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
// The sky is a few numbers, not a model of the air: haze at the horizon, a
// darker colour overhead, and by day a glow around the sun. Colours here are
// linear light, red, green and blue, as they are meant to reach the screen.
//
// A preset is all the numbers of one light: the day's, or the night's. Both
// have the same keys.
//
//   sun         where the one light that has a direction stands, in degrees above
//               the horizon and clockwise from true north: the sun, or at night
//               the moonlight. No moon is drawn.
//   horizon     the sky at the horizon, which is also the colour of the haze
//   zenith      the sky overhead
//   rise        how soon above the horizon the sky turns to the zenith's colour:
//               lower is sooner
//   glow        added towards the sun, falling off over `glowWidth` degrees
//   lit         the light on a level, matte surface from everything together, as
//               the share of its own colour that it shows: 1 leaves the colour
//               as it is
//   skyStrength how much of the sky's light reaches a surface, and how bright
//               the sky shows in a mirror, as a share of the sky that is drawn
//   fill        the light from the sky opposite the sun: degrees above the
//               horizon, and the share of its own colour that a surface squarely
//               facing it shows
//   street      what a mirror shows below the horizon: the ground, lit
//   shadows     how dark the sun's shadows are, from 0 (none) to 1
//   exposure    the tone mapping's exposure
//   ground      what the ground's picture is multiplied by
//   groundContrast  how much further the darker colours of the picture are
//               darkened, from 0 (not at all): see scene/terrain.js
//   trees       what the colours of leaves and bark are multiplied by
//   coloured    what the buildings' colours are multiplied by while a colour
//               mode is on: more than 1 lights them above the rest of the
//               scene, so that the mode's darkest colours can still be told
//               from black and from each other
//   dither      whether the sky is drawn with a fixed grain, which a gradient
//               between two dark colours needs so as not to show as bands
export const PRESETS = {
  // An afternoon in early summer.
  day: {
    sun: { elevation: 42, azimuth: 215 },
    horizon: [0.8, 0.85, 0.9],
    zenith: [0.17, 0.27, 0.42],
    rise: 1,
    glow: [0.3, 0.27, 0.22],
    glowWidth: 28,
    lit: [1, 1, 1],
    skyStrength: 0.65,
    fill: { elevation: 30, strength: 0.18 },
    street: [0.62, 0.6, 0.56],
    shadows: 1,
    exposure: 1,
    ground: [1, 1, 1],
    groundContrast: 0,
    trees: [1, 1, 1],
    coloured: 1,
    dither: false,
  },
  // A clear night with the moon high in the south-east. Everything is a
  // rendering choice; only the street lamps (scene/lamps.js) are data.
  night: {
    sun: { elevation: 55, azimuth: 140 },
    horizon: [0.045, 0.058, 0.082],
    zenith: [0.012, 0.017, 0.032],
    rise: 0.7,
    glow: [0, 0, 0],
    glowWidth: 28,
    lit: [0.21, 0.22, 0.25],
    skyStrength: 3,
    fill: { elevation: 30, strength: 0.04 },
    street: [0.02, 0.022, 0.028],
    shadows: 0,
    exposure: 1,
    ground: [0.145, 0.155, 0.18],
    groundContrast: 1.6,
    trees: [0.32, 0.3, 0.38],
    coloured: 2.2,
    dither: true,
  },
};

/** The day's sky at the horizon. */
export const HORIZON = PRESETS.day.horizon;

/**
 * The sky's colour in a direction (a unit vector), with the sun at `sun`, for a
 * preset. Below the horizon it is the horizon's.
 */
export function skyColour([x, y, z], sun, preset = PRESETS.day) {
  const { horizon, zenith, rise, glow, glowWidth } = preset;
  const blue = Math.max(y, 0) ** rise;
  const angle = Math.acos(Math.min(Math.max(x * sun[0] + y * sun[1] + z * sun[2], -1), 1));
  const glowing = Math.exp(-((angle / (glowWidth * RAD)) ** 2));
  return horizon.map((low, k) => low + (zenith[k] - low) * blue + glow[k] * glowing);
}

/**
 * The light the whole sky gives a level, matte surface, as the share of its own
 * colour that the surface shows: the sky's colour averaged over the directions
 * above the horizon, each weighted by how squarely its light falls.
 */
export function skyLight(sun, steps = 48, preset = PRESETS.day) {
  const total = [0, 0, 0];
  let weight = 0;
  for (let i = 0; i < steps; i++) {
    const elevation = ((i + 0.5) / steps) * (Math.PI / 2);
    const flat = Math.cos(elevation);
    const height = Math.sin(elevation);
    for (let j = 0; j < steps * 2; j++) {
      const around = ((j + 0.5) / (steps * 2)) * 2 * Math.PI;
      const colour = skyColour([flat * Math.cos(around), height, flat * Math.sin(around)], sun, preset);
      // A band of sky at this elevation is `flat` wide, and its light falls at `height`.
      const w = flat * height;
      for (let k = 0; k < 3; k++) total[k] += colour[k] * w;
      weight += w;
    }
  }
  return total.map((value) => value / weight);
}

// A colour channel of the screen, 0 to 255, as linear light from 0 to 1, and back.
const toLinear = (value) => (value <= 10.31475 ? value / 3294.6 : ((value / 255 + 0.055) / 1.055) ** 2.4);
const toScreen = (light) => 255 * (light <= 0.0031308 ? 12.92 * light : 1.055 * light ** (1 / 2.4) - 0.055);

/**
 * What the renderer's tone mapping (three's neutral one) does to a colour in
 * linear light, below the brightness where it starts to ease towards white
 * (0.76): it takes a little off every channel, as much as the weakest channel
 * has or 0.04 at the most. A bright colour hardly changes. A dark one loses
 * its weakest channel altogether, and so comes out darker and stronger.
 */
export function toneMapped(light) {
  const least = Math.min(...light);
  const off = least < 0.08 ? least - 6.25 * least * least : 0.04;
  return light.map((value) => value - off);
}

/**
 * The colour on screen of a level, matte surface in the open that is painted
 * `colour` ([red, green, blue], 0 to 255), in the light of a preset and under
 * the sky alone or the full sun: what a legend's swatch comes out as on a flat
 * roof. With `coloured` it is a building while a colour mode is on.
 */
export function shownColour(colour, preset, coloured = false) {
  const boost = coloured ? preset.coloured : 1;
  return toneMapped(colour.map((value, k) => toLinear(value) * preset.lit[k] * boost)).map((light) => toScreen(Math.min(light, 1)));
}

/**
 * The lights of a preset, for a place where grid north lies `convergence`
 * degrees clockwise of true north:
 *
 *   sun         unit vector towards the sun (or the moonlight)
 *   sunColour   its colour, for a light of strength 1
 *   fill        unit vector towards the light from the sky opposite the sun
 *   fillColour  its colour, likewise
 *   fromSky     what a level surface gets from the sky and the fill together
 *
 * A light of strength 1 shining squarely on a matte surface shows 1 / pi of the
 * surface's colour. The sun gives a level surface what the others leave short
 * of `lit`, so by day its colour is the warm complement of the sky's blue.
 */
export function lighting(preset, convergence = 0) {
  const sun = sunDirection(preset.sun.elevation, preset.sun.azimuth - convergence);
  const fill = sunDirection(preset.fill.elevation, preset.sun.azimuth - convergence + 180);
  const fromSky = skyLight(sun, 48, preset).map((sky) => sky * preset.skyStrength + preset.fill.strength * fill[1]);
  return {
    sun,
    sunColour: fromSky.map((others, k) => ((preset.lit[k] - others) * Math.PI) / sun[1]),
    fill,
    fillColour: [1, 1, 1].map((white) => white * preset.fill.strength * Math.PI),
    fromSky,
  };
}
