import { describe, expect, test } from 'vitest';
import { poolLight, poolPlane, poolSize } from './lamp.js';

describe('poolLight', () => {
  test('is full at the foot of the mast and none at the edge of the pool and beyond', () => {
    expect(poolLight(0, 5, 15)).toBe(1);
    expect(poolLight(15, 5, 15)).toBe(0);
    expect(poolLight(40, 5, 15)).toBe(0);
  });

  test('falls off all the way out, and reaches the edge without a step', () => {
    let last = 1;
    for (let distance = 0.25; distance < 15; distance += 0.25) {
      const light = poolLight(distance, 5, 15);
      expect(light).toBeLessThan(last);
      last = light;
    }
    expect(poolLight(14.75, 5, 15)).toBeLessThan(0.001);
  });

  test('near the mast is the light of a bare lamp: the cube of the cosine of the angle from straight down', () => {
    // One mast height out the angle is 45 degrees.
    expect(poolLight(5, 5, 1e6)).toBeCloseTo(Math.cos(Math.PI / 4) ** 3, 6);
    expect(poolLight(2, 5, 15)).toBeCloseTo((1 + 0.16) ** -1.5 * (1 - (2 / 15) ** 2) ** 2, 9);
  });

  test('is the same shape for every mast when the reach is so many mast heights', () => {
    for (const share of [0.1, 0.5, 0.9]) expect(poolLight(share * 9, 3, 9)).toBeCloseTo(poolLight(share * 24, 8, 24), 12);
  });
});

describe('poolSize', () => {
  test('leaves a pool that is large enough on screen as it is', () => {
    expect(poolSize(15, 4)).toEqual([15, 1]);
    expect(poolSize(15, 15)).toEqual([15, 1]);
  });

  test('draws a smaller one larger and dimmer, with the same light in all', () => {
    const [radius, share] = poolSize(15, 30);
    expect(radius).toBe(30);
    expect(share).toBeCloseTo(0.25);
    expect(share * radius ** 2).toBeCloseTo(15 ** 2);
  });
});

describe('poolPlane', () => {
  test("on level ground is level, at the ground's height", () => {
    expect(poolPlane(7, 7, 7, 7, 7, 5)).toEqual({ height: 7, eastward: 0, southward: 0, lift: 0 });
  });

  test('on an even slope leans with it and lies in it', () => {
    // Rising 1 in 10 to the east and falling 1 in 5 to the south.
    const plane = poolPlane(20, 20.5, 19.5, 21, 19, 5);
    expect(plane.height).toBeCloseTo(20);
    expect(plane.eastward).toBeCloseTo(0.1);
    expect(plane.southward).toBeCloseTo(-0.2);
    expect(plane.lift).toBeCloseTo(0);
  });

  test('over a bump is lifted by as much as the ground stands above it, so it is not cut off', () => {
    const plane = poolPlane(11, 10, 10, 10, 10, 5);
    expect(plane.height).toBeCloseTo(10.2);
    expect(plane.lift).toBeCloseTo(0.8);
    // In a hollow the rim is what stands above the plane.
    expect(poolPlane(9, 10, 10, 10, 10, 5).lift).toBeCloseTo(0.2);
  });

  test('never leaves any of the five points above the lifted plane', () => {
    const samples = [[3, 4, 1, 2, 6], [0, 0, 2, 0, 0], [5, 4.2, 6.1, 5.5, 4.9]];
    for (const [centre, east, west, north, south] of samples) {
      const { height, eastward, southward, lift } = poolPlane(centre, east, west, north, south, 4);
      const top = (dx, dz) => height + lift + eastward * dx + southward * dz;
      expect(top(0, 0)).toBeGreaterThanOrEqual(centre - 1e-9);
      expect(top(4, 0)).toBeGreaterThanOrEqual(east - 1e-9);
      expect(top(-4, 0)).toBeGreaterThanOrEqual(west - 1e-9);
      expect(top(0, -4)).toBeGreaterThanOrEqual(north - 1e-9);
      expect(top(0, 4)).toBeGreaterThanOrEqual(south - 1e-9);
    }
  });
});
