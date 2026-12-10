import { describe, expect, test } from 'vitest';
import { HORIZON, shadowBox, shadowReach, skyColour, skyLight, sunDirection } from './light.js';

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
