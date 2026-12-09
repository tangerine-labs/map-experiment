import { describe, expect, test } from 'vitest';
import { declutter, groundHit, toScreen } from './screen.js';

// A camera at the origin looking down minus z, with a 90 degree field of view
// and a square picture: x and y on the screen are x / -z and y / -z.
// Column-major, as three stores it.
const NEAR = 1;
const FAR = 1000;
const LOOKING_NORTH = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, -(FAR + NEAR) / (FAR - NEAR), -1,
  0, 0, (-2 * FAR * NEAR) / (FAR - NEAR), 0,
];

describe('toScreen', () => {
  const out = [0, 0, 0];

  test('puts the point straight ahead in the middle, with its depth', () => {
    expect(toScreen(LOOKING_NORTH, 800, 600, 0, 0, -50, out)).toBe(true);
    expect(out).toEqual([400, 300, 50]);
  });

  test('has x to the right and y up the screen', () => {
    toScreen(LOOKING_NORTH, 800, 600, 10, 5, -10, out);
    expect(out[0]).toBeCloseTo(800);
    expect(out[1]).toBeCloseTo(150);
    toScreen(LOOKING_NORTH, 800, 600, -5, -10, -10, out);
    expect(out[0]).toBeCloseTo(200);
    expect(out[1]).toBeCloseTo(600);
  });

  test('refuses a point behind the camera or beside it', () => {
    expect(toScreen(LOOKING_NORTH, 800, 600, 0, 0, 50, out)).toBe(false);
    expect(toScreen(LOOKING_NORTH, 800, 600, 3, 0, 0, out)).toBe(false);
  });
});

describe('groundHit', () => {
  const flat = () => 0;
  const unit = (x, y, z) => {
    const length = Math.hypot(x, y, z);
    return [x / length, y / length, z / length];
  };

  test('finds where a ray meets flat ground', () => {
    const hit = groundHit([10, 100, 20], unit(3, -4, 0), flat, { far: 1000 });
    expect(hit.point[0]).toBeCloseTo(85, 1);
    expect(hit.point[1]).toBe(0);
    expect(hit.point[2]).toBeCloseTo(20, 5);
    expect(hit.distance).toBeCloseTo(125, 1);
  });

  test('stops at a hill that stands in front of the ground behind it', () => {
    // A ridge 30 m high across x = 500, 100 m wide at its foot.
    const ridge = (x) => Math.max(0, 30 - Math.abs(x - 500) * 0.6);
    const hit = groundHit([0, 50, 0], unit(1000, -50, 0), ridge, { far: 5000 });
    // The ray is at 50 - x / 20; the ridge's near side is at 30 - (500 - x) * 0.6.
    const x = (50 + 270) / (0.6 + 0.05);
    expect(hit.point[0]).toBeCloseTo(x, 1);
    expect(hit.point[1]).toBeCloseTo(50 - x / 20, 1);
  });

  test('follows ground that rises to meet a level ray', () => {
    const slope = (x) => x * 0.1;
    const hit = groundHit([0, 20, 0], [1, 0, 0], slope, { far: 1000 });
    expect(hit.point[0]).toBeCloseTo(200, 1);
    expect(hit.point[1]).toBeCloseTo(20, 1);
  });

  test('gives up on a ray into the sky, one that falls short, and one that starts underground', () => {
    expect(groundHit([0, 100, 0], unit(1, 1, 0), flat, { far: 1e6 })).toBeNull();
    expect(groundHit([0, 100, 0], unit(1, -1, 0), flat, { far: 100 })).toBeNull();
    expect(groundHit([0, -5, 0], unit(1, -1, 0), flat, { far: 100 })).toBeNull();
  });

  test('a level ray above everything ends at its range', () => {
    expect(groundHit([0, 600, 0], [1, 0, 0], flat, { far: 2000 })).toBeNull();
    expect(groundHit([0, 10, 0], [1, 0, 0], flat, { far: 2000 })).toBeNull();
  });
});

describe('declutter', () => {
  const run = (list) => {
    const shown = new Uint8Array(list.length);
    const taken = declutter(Float32Array.from(list.flat()), list.length, shown);
    return { shown: [...shown], taken };
  };

  test('keeps labels that are clear of each other', () => {
    expect(run([[0, 0, 10, 10], [20, 0, 30, 10], [0, 20, 10, 30]])).toEqual({ shown: [1, 1, 1], taken: 3 });
  });

  test('drops a label that overlaps one before it, but not for one that was itself dropped', () => {
    // The second overlaps the first; the third overlaps only the second.
    expect(run([[0, 0, 10, 10], [5, 5, 15, 15], [12, 12, 20, 20]])).toEqual({ shown: [1, 0, 1], taken: 2 });
  });

  test('lets labels touch', () => {
    expect(run([[0, 0, 10, 10], [10, 0, 20, 10]]).shown).toEqual([1, 1]);
  });

  test('skips a box marked as off the screen, and it blocks nothing', () => {
    expect(run([[1, 0, 0, 0], [0, 0, 10, 10]])).toEqual({ shown: [0, 1], taken: 1 });
  });

  test('looks at no more labels than it is told to', () => {
    const shown = new Uint8Array(2);
    expect(declutter(Float32Array.of(0, 0, 1, 1, 5, 5, 6, 6), 1, shown)).toBe(1);
    expect([...shown]).toEqual([1, 0]);
  });
});
