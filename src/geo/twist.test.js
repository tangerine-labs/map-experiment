import { describe, expect, test } from 'vitest';
import { createTwist, fingerAngle } from './twist.js';

describe('fingerAngle', () => {
  test('is measured clockwise on the screen, where y points down', () => {
    expect(fingerAngle([0, 0], [10, 0])).toBeCloseTo(0, 9);
    expect(fingerAngle([0, 0], [0, 10])).toBeCloseTo(90, 9);
    expect(fingerAngle([0, 0], [-10, 0])).toBeCloseTo(180, 9);
    expect(fingerAngle([5, 5], [5, -5])).toBeCloseTo(-90, 9);
  });
});

describe('createTwist', () => {
  test('nothing counts until the fingers have turned the threshold', () => {
    const twist = createTwist(10);
    twist.start(0);
    expect(twist.move(4)).toBe(0);
    expect(twist.move(8)).toBe(0);
    expect(twist.move(5)).toBe(0);
  });

  test('past the threshold it turns by what is over, and then by every bit', () => {
    const twist = createTwist(10);
    twist.start(20);
    expect(twist.move(26)).toBe(0);
    expect(twist.move(33)).toBeCloseTo(3, 9);
    expect(twist.move(36)).toBeCloseTo(3, 9);
    expect(twist.move(31)).toBeCloseTo(-5, 9);
  });

  test('the other way round as well', () => {
    const twist = createTwist(10);
    twist.start(0);
    expect(twist.move(-6)).toBe(0);
    expect(twist.move(-14)).toBeCloseTo(-4, 9);
    expect(twist.move(-20)).toBeCloseTo(-6, 9);
  });

  test('a whole twist adds up to the angle turned less the threshold', () => {
    const twist = createTwist(10);
    twist.start(0);
    let sum = 0;
    for (let angle = 3; angle <= 30; angle += 3) sum += twist.move(angle);
    expect(sum).toBeCloseTo(20, 9);
  });

  test('takes the short way round where the direction wraps', () => {
    const twist = createTwist(0);
    twist.start(175);
    expect(twist.move(-175)).toBeCloseTo(10, 9);
    expect(twist.move(170)).toBeCloseTo(-15, 9);
  });

  test('a new twist starts from nothing, and no twist turns nothing', () => {
    const twist = createTwist(10);
    expect(twist.move(50)).toBe(0);
    twist.start(0);
    twist.move(30);
    twist.end();
    expect(twist.move(60)).toBe(0);
    twist.start(60);
    expect(twist.move(65)).toBe(0);
  });
});
