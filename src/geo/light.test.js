import { describe, expect, test } from 'vitest';
import { MODE_LIST, legend, rgb } from '../modes.js';
import { HORIZON, PRESETS, lighting, shadowBox, shadowReach, skyColour, skyLight, shownColour, sunDirection, toneMapped } from './light.js';

describe('the sky', () => {
  const sun = sunDirection(42, 215);
  const away = sunDirection(0, 35); // on the horizon, opposite the sun

  test('is the colour of the haze at the horizon and below it', () => {
    skyColour(away, sun).forEach((value, k) => expect(value).toBeCloseTo(HORIZON[k], 2));
    const below = Math.hypot(away[0], 0.5, away[2]);
    skyColour([away[0] / below, -0.5 / below, away[2] / below], sun).forEach((value, k) => expect(value).toBeCloseTo(HORIZON[k], 2));
  });

  test('is bluer and darker overhead, and brightest towards the sun', () => {
    const [red, green, blue] = skyColour([0, 1, 0], sun);
    expect(blue).toBeGreaterThan(green);
    expect(green).toBeGreaterThan(red);
    expect(blue).toBeLessThan(HORIZON[2]);
    const opposite = sunDirection(42, 35);
    skyColour(sun, sun).forEach((value, k) => expect(value).toBeGreaterThan(skyColour(opposite, sun)[k]));
  });

  test('lights a level surface with less than the sun must add, and bluer than white', () => {
    const [red, green, blue] = skyLight(sun);
    expect(blue).toBeGreaterThan(red);
    for (const value of [red, green, blue]) {
      expect(value).toBeGreaterThan(0.3);
      expect(value).toBeLessThan(0.7);
    }
    // Finer steps give the same answer.
    skyLight(sun, 96).forEach((value, k) => expect(value).toBeCloseTo([red, green, blue][k], 3));
  });
});

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a, b) => a.map((value, k) => value - b[k]);

describe('sunDirection', () => {
  test('points up by the elevation and round from north by the azimuth', () => {
    const close = (a, b) => a.forEach((value, k) => expect(value).toBeCloseTo(b[k]));
    close(sunDirection(90, 0), [0, 1, 0]);
    close(sunDirection(0, 0), [0, 0, -1]); // north is minus z
    close(sunDirection(0, 90), [1, 0, 0]); // east
    close(sunDirection(0, 180), [0, 0, 1]); // south
    close(sunDirection(30, 270), [-Math.cos(Math.PI / 6), 0.5, 0]); // west, a third of the way up
  });

  test('is a unit vector', () => {
    expect(Math.hypot(...sunDirection(42, 215))).toBeCloseTo(1);
  });
});

describe('shadowReach', () => {
  test('grows with the distance and as the camera looks lower', () => {
    expect(shadowReach(1000, 0)).toBeCloseTo(800);
    expect(shadowReach(2000, 0)).toBeCloseTo(1600);
    expect(shadowReach(1000, 60)).toBeCloseTo(1850);
    expect(shadowReach(1000, 80)).toBeGreaterThan(shadowReach(1000, 60));
  });
});

describe('shadowBox', () => {
  const sun = sunDirection(42, 215);
  const box = (target, reach = 1000) => shadowBox({ sun, target, reach, mapSize: 4096, low: -30, high: 300 });

  // What the sun's camera sees of a point: how far across and up from the middle
  // of the map, and how far in front of the camera.
  const seen = ({ position, target }, point) => {
    const forward = minus(target, position).map((value) => value / Math.hypot(...minus(target, position)));
    const flat = Math.hypot(forward[0], forward[2]);
    const across = [-forward[2] / flat, 0, forward[0] / flat];
    const up = [across[1] * forward[2] - across[2] * forward[1], across[2] * forward[0] - across[0] * forward[2], across[0] * forward[1] - across[1] * forward[0]];
    const from = minus(point, position);
    return { across: dot(from, across), up: dot(from, up), depth: dot(from, forward) };
  };

  test('looks along the sunlight', () => {
    const { position, target } = box([120, 4, -80]);
    const towards = minus(position, target);
    const length = Math.hypot(...towards);
    towards.forEach((value, k) => expect(value / length).toBeCloseTo(sun[k]));
  });

  test('covers the ground within reach of the target, and whatever stands in the box between the lowest and the highest height', () => {
    for (const target of [[0, 0, 0], [3511, 12, -2740], [-6999, 3, 7400]]) {
      const fit = box(target);
      for (const [dx, dz] of [[1000, 0], [-1000, 0], [0, 1000], [0, -1000], [707, 707], [-707, -707]]) {
        const ground = seen(fit, [target[0] + dx, target[1], target[2] + dz]);
        expect(Math.abs(ground.across)).toBeLessThanOrEqual(fit.halfSize);
        expect(Math.abs(ground.up)).toBeLessThanOrEqual(fit.halfSize);
        for (const y of [-30, 300]) {
          const { depth } = seen(fit, [target[0] + dx * 1.3, y, target[2] + dz * 1.3]);
          expect(depth).toBeGreaterThan(fit.near);
          expect(depth).toBeLessThan(fit.far);
        }
      }
    }
  });

  test('is one of a few sizes, the same over a range of reaches', () => {
    expect(box([0, 0, 0], 1300).halfSize).toBe(box([0, 0, 0], 1100).halfSize);
    expect(box([0, 0, 0], 2000).halfSize).toBeCloseTo(box([0, 0, 0], 1000).halfSize * 2);
    expect(box([0, 0, 0], 1000).halfSize).toBeLessThan(1000 * 1.5);
    expect(box([0, 0, 0], 900).halfSize).toBe(1024);
    expect(box([0, 0, 0], 1).halfSize).toBe(64);
  });

  test('stays where it is while the target moves less than a step, whichever way the camera turns', () => {
    const first = box([1000, 5, 1000]);
    const step = first.halfSize / 16;
    expect(box([1000 + step / 4, 5, 1000 - step / 4]).key).toBe(first.key);
    expect(box([1000 + step / 4, 5, 1000 - step / 4])).toEqual(first);
    expect(box([1000 + 3 * step, 5, 1000]).key).not.toBe(first.key);
    expect(box([1000, 5, 1000], 5000).key).not.toBe(first.key);
  });

  test('moves by whole texels, so a texel covers the same ground wherever the box is', () => {
    const first = box([0, 0, 0]);
    for (const target of [[777, 0, -1234], [-3501, 20, 9000], [13, 2, 14]]) {
      const moved = box(target);
      expect(moved.texel).toBe(first.texel);
      // The same point of the ground, seen from both: a whole number of texels apart.
      const a = seen(first, [0, 0, 0]);
      const b = seen(moved, [0, 0, 0]);
      for (const side of ['across', 'up']) {
        const texels = (a[side] - b[side]) / first.texel;
        expect(Math.abs(texels - Math.round(texels))).toBeLessThan(1e-6);
      }
    }
  });
});

describe('the presets', () => {
  const { day, night } = PRESETS;
  const directions = [[0, 1, 0], sunDirection(0, 35), sunDirection(20, 120), sunDirection(42, 215), sunDirection(70, 300)];

  test('have the same keys, so that one can stand in for the other', () => {
    expect(Object.keys(night)).toEqual(Object.keys(day));
    for (const preset of [day, night]) {
      for (const key of ['horizon', 'zenith', 'glow', 'lit', 'street', 'ground', 'trees']) expect(preset[key]).toHaveLength(3);
    }
  });

  test('the day is the light the legend is true in: a level surface shows its own colour, untinted', () => {
    expect(day.lit).toEqual([1, 1, 1]);
    expect(day.ground).toEqual([1, 1, 1]);
    expect(day.groundContrast).toBe(0);
    expect(day.trees).toEqual([1, 1, 1]);
    expect(day.exposure).toBe(1);
    expect(day.shadows).toBe(1);
  });

  test('the night sky is darker than the day sky everywhere, and darkest overhead', () => {
    const { sun } = lighting(night);
    for (const direction of directions) {
      skyColour(direction, sun, night).forEach((value, k) => expect(value).toBeLessThan(skyColour(direction, lighting(day).sun, day)[k] / 4));
    }
    const overhead = skyColour([0, 1, 0], sun, night);
    const low = skyColour(sunDirection(0, 35), sun, night);
    overhead.forEach((value, k) => expect(value).toBeLessThan(low[k]));
    low.forEach((value, k) => expect(value).toBeCloseTo(night.horizon[k]));
  });

  test('the night sky has no bright spot: no moon is drawn, and nothing glows where the light comes from', () => {
    const { sun } = lighting(night);
    expect(skyColour(sun, sun, night)).toEqual(skyColour([-sun[0], sun[1], -sun[2]], sun, night));
  });

  test('the night sky darkens evenly from the horizon up, with no step that would show as a band', () => {
    const { sun } = lighting(night);
    let last = skyColour(sunDirection(0, 0), sun, night);
    for (let elevation = 1; elevation <= 90; elevation++) {
      const next = skyColour(sunDirection(elevation, 0), sun, night);
      next.forEach((value, k) => {
        expect(value).toBeLessThanOrEqual(last[k]);
        expect(last[k] - value).toBeLessThan(0.004);
      });
      last = next;
    }
  });

  test("at night a level surface gets a fraction of the day's light, a little cooler, and no shadows", () => {
    night.lit.forEach((value) => {
      expect(value).toBeGreaterThan(0.1);
      expect(value).toBeLessThan(0.4);
    });
    expect(night.lit[2]).toBeGreaterThan(night.lit[0]);
    // Cool, but not so blue that a colour mode's hues are lost: red keeps three quarters of blue's light.
    expect(night.lit[0] / night.lit[2]).toBeGreaterThan(0.75);
    expect(night.shadows).toBe(0);
  });

  test('a mirror never shows the night sky brighter than a white surface in the open', () => {
    night.horizon.forEach((value, k) => expect(value * night.skyStrength).toBeLessThanOrEqual(night.lit[k]));
    night.street.forEach((value, k) => expect(value * night.skyStrength).toBeLessThanOrEqual(night.lit[k]));
  });

  test('the ground and the trees are darkened at night, never lightened', () => {
    for (const key of ['ground', 'trees']) night[key].forEach((value) => expect(value).toBeLessThan(1));
    expect(night.groundContrast).toBeGreaterThan(0);
  });
});

describe('shownColour', () => {
  const { day, night } = PRESETS;
  const brightness = ([red, green, blue]) => 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  // Every colour of every legend.
  const colours = MODE_LIST.flatMap(({ id }) => {
    const spec = legend(id);
    return spec ? [...(spec.ramp?.colours ?? []), ...spec.sections.flatMap(({ rows }) => rows.map(([, colour]) => colour))] : [];
  });

  test('by day a colour is shown nearly as it is, colour mode or not: a little darker and stronger', () => {
    expect(day.coloured).toBe(1);
    for (const coloured of [false, true]) {
      for (const colour of colours) {
        const shown = shownColour(rgb(colour), day, coloured);
        const light = Math.min(...rgb(colour)) >= 128;
        shown.forEach((value, k) => {
          expect(value).toBeLessThanOrEqual(rgb(colour)[k]);
          // A light colour loses up to 11 of 255 in a channel; a dark one up to 31, most in its weakest.
          expect(value).toBeGreaterThan(rgb(colour)[k] - (light ? 11 : 31.5));
        });
      }
    }
  });

  test('the tone mapping takes the weakest channel off a dark colour, and 0.04 off a bright one', () => {
    toneMapped([0.01, 0.001, 0.04]).forEach((value, k) => expect(value).toBeCloseTo([0.009, 0, 0.039][k], 4));
    toneMapped([0.5, 0.3, 0.2]).forEach((value, k) => expect(value).toBeCloseTo([0.46, 0.26, 0.16][k], 9));
    // No step where the one rule gives way to the other.
    expect(toneMapped([0.0799, 0.2, 0.2])[0]).toBeCloseTo(toneMapped([0.0801, 0.2, 0.2])[0], 3);
  });

  test('by night it is darker, and a little cooler', () => {
    const [red, green, blue] = shownColour([200, 200, 200], night);
    expect(red).toBeLessThan(120);
    expect(red).toBeGreaterThan(60);
    expect(blue).toBeGreaterThan(red);
    expect(green).toBeGreaterThan(red);
  });

  test('a grey wall by night is what was measured on screen', () => {
    // #c4c4c4 on a flat roof, read back from the canvas: 78, 81, 89 plain, and 113, 116, 125 with 1.8 times the light.
    shownColour([196, 196, 196], night).forEach((value, k) => expect(Math.abs(value - [78, 81, 89][k])).toBeLessThan(1.5));
    shownColour([196, 196, 196], { ...night, coloured: 1.8 }, true).forEach((value, k) => expect(Math.abs(value - [113, 116, 125][k])).toBeLessThan(1.5));
  });

  test('while a colour mode is on, the night lights the buildings more, and still well below the day', () => {
    expect(night.coloured).toBeGreaterThan(1);
    for (const colour of colours) {
      const plain = brightness(shownColour(rgb(colour), night));
      const lit = brightness(shownColour(rgb(colour), night, true));
      expect(lit).toBeGreaterThan(plain * 1.25);
      expect(lit).toBeLessThan(brightness(rgb(colour)) * 0.75);
    }
  });

  test('so that the darkest colour of any legend is told from black', () => {
    const darkest = (coloured) => Math.min(...colours.map((colour) => brightness(shownColour(rgb(colour), night, coloured))));
    expect(darkest(false)).toBeLessThan(10);
    expect(darkest(true)).toBeGreaterThan(13);
    // A dark grey is what the tone mapping takes most from: roofing felt, in the material mode.
    expect(brightness(shownColour(rgb('#5a5a5c'), night))).toBeLessThan(14);
    expect(brightness(shownColour(rgb('#5a5a5c'), night, true))).toBeGreaterThan(30);
  });
});

describe('lighting', () => {
  test.each(['day', 'night'])('by %s, sky, fill and sun together light a level surface as the preset says', (name) => {
    const preset = PRESETS[name];
    const { sun, sunColour, fill, fillColour, fromSky } = lighting(preset, 3);
    const sky = skyLight(sun, 48, preset);
    preset.lit.forEach((lit, k) => {
      expect(fromSky[k]).toBeCloseTo(sky[k] * preset.skyStrength + (fillColour[k] / Math.PI) * fill[1]);
      expect(fromSky[k] + (sunColour[k] / Math.PI) * sun[1]).toBeCloseTo(lit);
      // The sun, or the moonlight, adds light: the sky alone gives less than the whole.
      expect(sunColour[k]).toBeGreaterThan(0);
    });
  });

  test('turns the sun with the grid, and puts the fill opposite it', () => {
    const { sun, fill } = lighting(PRESETS.day, 3);
    sun.forEach((value, k) => expect(value).toBeCloseTo(sunDirection(42, 212)[k]));
    fill.forEach((value, k) => expect(value).toBeCloseTo(sunDirection(30, 32)[k]));
  });

  test("by day the sun is warm and the sky's light blue; the moonlight is much weaker than the sun", () => {
    const day = lighting(PRESETS.day);
    expect(day.sunColour[0]).toBeGreaterThan(day.sunColour[2]);
    expect(day.fromSky[2]).toBeGreaterThan(day.fromSky[0]);
    const night = lighting(PRESETS.night);
    night.sunColour.forEach((value, k) => expect(value).toBeLessThan(day.sunColour[k] / 3));
  });
});
