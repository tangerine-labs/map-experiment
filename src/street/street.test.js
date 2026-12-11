import { describe, expect, it } from 'vitest';
import { ahead, bump, follow, forwardSpeed, parked, step } from './drive.js';
import { clock, createGraph, nearestNode, pathLength, shortestPath } from './route.js';

const run = (car, controls, seconds) => {
  for (let t = 0; t < seconds; t += 1 / 60) Object.assign(car, step(car, controls, 1 / 60));
  return car;
};

describe('driving', () => {
  it('pulls away along its heading and tops out', () => {
    const car = run(parked(0, 0, 0), { throttle: 1 }, 5);
    expect(car.x).toBeGreaterThan(40);
    expect(Math.abs(car.z)).toBeLessThan(1e-6);
    expect(forwardSpeed(run(car, { throttle: 1 }, 120))).toBeLessThan(56);
  });

  it('brakes to a stand, then backs', () => {
    const car = run(parked(0, 0, 0), { throttle: 1 }, 3);
    expect(forwardSpeed(run(car, { throttle: -1 }, 3))).toBeLessThanOrEqual(0);
    expect(forwardSpeed(run(car, { throttle: -1 }, 2))).toBeLessThan(-2);
  });

  it('turns right with the wheel to the right, towards +z', () => {
    const car = run(run(parked(0, 0, 0), { throttle: 1 }, 2), { throttle: 0.3, steer: 1 }, 1);
    expect(car.heading).toBeGreaterThan(0.2);
    expect(car.z).toBeGreaterThan(0.5);
  });

  it('slides further with the handbrake on', () => {
    const slide = (handbrake) => {
      const car = run(parked(0, 0, 0), { throttle: 1 }, 4);
      car.heading += 0.6; // thrown sideways
      step(car, { handbrake }, 0.2);
      return Math.abs(-car.vx * Math.sin(car.heading) + car.vz * Math.cos(car.heading));
    };
    expect(slide(true)).toBeGreaterThan(slide(false) + 1);
  });

  it('comes back off what it runs into', () => {
    const car = run(parked(0, 0, 0), { throttle: 1 }, 2);
    const before = forwardSpeed(car);
    bump(car);
    expect(forwardSpeed(car)).toBeCloseTo(-before / 4);
  });

  it('counts off the points of a path as the car comes to them', () => {
    const path = [[0, 0, 0], [20, 0, 0], [40, 0, 0], [60, 0, 0]];
    expect(ahead(parked(0, 0, 0), path, 0)).toBe(1);
    expect(ahead(parked(35, 0, 9), path, 1)).toBe(3);
    expect(ahead(parked(5, 0, 0), path, 3)).toBe(3);
    expect(ahead(parked(60, 0, 0), path, 3)).toBe(3);
  });

  it('follows a path round a corner and stops at its end', () => {
    const path = [[0, 0, 0], [60, 0, 0], [60, 0, 60]];
    const car = parked(0, 0, 0);
    let along = 1;
    for (let t = 0; t < 40; t += 1 / 60) {
      const controls = follow(car, path, along);
      along = controls.along;
      Object.assign(car, step(car, controls, 1 / 60));
    }
    expect(Math.hypot(car.x - 60, car.z - 60)).toBeLessThan(10);
    expect(Math.abs(forwardSpeed(car))).toBeLessThan(1);
  });
});

describe('routes', () => {
  // A square of roads with one side missing, a footpath across it, and a road apart from the rest.
  const roads = [
    { kind: 'residential', points: [[0, 0, 0], [50, 0, 0], [100, 0, 0]] },
    { kind: 'residential', points: [[100.01, 0, 0], [100, 0, 100]] },
    { kind: 'tertiary', points: [[100, 0, 100.02], [0, 0, 100]] },
    { kind: 'footway', points: [[0, 0, 0], [0, 0, 100]] },
    { kind: 'residential', points: [[500, 0, 500], [600, 0, 500]] },
  ];
  const graph = createGraph(roads);

  it('joins roads that meet, also when their ends are a hair apart', () => {
    const path = shortestPath(graph, nearestNode(graph, 1, 1), nearestNode(graph, 1, 99));
    expect(pathLength(path)).toBeCloseTo(300, 0);
    expect(path[0]).toEqual([0, 0, 0]);
    expect(path.at(-1)).toEqual([0, 0, 100]);
  });

  it('keeps off what is not a road for cars, and finds no way to a road apart', () => {
    expect(graph.x.length).toBe(7);
    expect(shortestPath(graph, nearestNode(graph, 0, 0), nearestNode(graph, 600, 500))).toBeNull();
  });

  it('does not join a bridge to the road under it', () => {
    const crossing = createGraph([
      { kind: 'primary', points: [[0, 0, 0], [10, 0, 0], [20, 0, 0]] },
      { kind: 'primary', points: [[10, 6, -10], [10, 6, 0], [10, 6, 10]] },
    ]);
    expect(shortestPath(crossing, nearestNode(crossing, 0, 0), nearestNode(crossing, 10, 10))).toBeNull();
  });

  it('writes a time as minutes, seconds and hundredths', () => {
    expect(clock(83.456)).toBe('1:23.46');
    expect(clock(5)).toBe('0:05.00');
    expect(clock(59.999)).toBe('1:00.00');
  });
});
