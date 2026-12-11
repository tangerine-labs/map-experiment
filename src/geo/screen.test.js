import { describe, expect, test } from 'vitest';
import { declutter, hiddenBehind, toScreen, unpackDepth } from './screen.js';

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

describe('unpackDepth', () => {
  // The bytes three writes for a depth between 0 (near) and 1 (far), as its shader packs them.
  const pack = (z) => {
    const whole = Math.floor(z * 16777216);
    const rest = z * 16777216 - whole;
    return [whole >> 16, (whole >> 8) & 255, whole & 255, Math.round(rest * 255)];
  };
  const depthBuffer = (metres, near, far) => (far * (metres - near)) / (metres * (far - near));

  test('gives the metres in front of the camera', () => {
    for (const [metres, near, far] of [[1, 1, 1000], [250, 1, 1000], [999, 1, 1000], [1480, 14.8, 13500], [9000, 14.8, 13500], [30, 0.5, 4000]]) {
      expect(unpackDepth(...pack(depthBuffer(metres, near, far)), near, far)).toBeCloseTo(metres, 1);
    }
  });

  test('is the near plane for black and endless for a pixel nothing was drawn on', () => {
    expect(unpackDepth(0, 0, 0, 0, 2, 500)).toBe(2);
    expect(unpackDepth(255, 255, 255, 255, 2, 500)).toBe(Infinity);
  });
});

describe('hiddenBehind', () => {
  // The eye 100 m up and 1000 m south of a place on the ground.
  const eye = [0, 100, 1000];
  const place = [0, 0, 0];
  const depth = Math.hypot(100, 1000);

  test('a place that is itself seen is not hidden', () => {
    expect(hiddenBehind(eye, place, depth, depth, 50)).toBe(false);
    expect(hiddenBehind(eye, place, depth, depth + 300, 50)).toBe(false);
    expect(hiddenBehind(eye, place, depth, Infinity, 50)).toBe(false);
  });

  test('nor is one with a house on it or right in front of it', () => {
    // What is seen stands 40 m this side of the place.
    expect(hiddenBehind(eye, place, depth, depth * 0.96, 50)).toBe(false);
  });

  test('one behind a hill or a row of houses further off is', () => {
    expect(hiddenBehind(eye, place, depth, depth * 0.9, 50)).toBe(true);
    expect(hiddenBehind(eye, place, depth, depth * 0.5, 50)).toBe(true);
  });

  test('seen from straight above, nothing on the place hides it', () => {
    expect(hiddenBehind([0, 1000, 0], place, 1000, 950, 50)).toBe(false);
  });

  test('the slack is on the map, and can be widened', () => {
    expect(hiddenBehind(eye, place, depth, depth * 0.9, 150)).toBe(false);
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
