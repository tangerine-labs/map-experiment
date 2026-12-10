import { describe, expect, test } from 'vitest';
import { PAN_PIXELS, TILT_DEGREES, TURN_DEGREES, keyStep, panMetres, stepView, zoomAbout } from './keys.js';
import { metresPerPixel, screenPoint } from './view.js';

describe('keyStep', () => {
  test('the arrows move the view', () => {
    expect(keyStep('ArrowLeft')).toEqual({ pan: [-PAN_PIXELS, 0] });
    expect(keyStep('ArrowRight')).toEqual({ pan: [PAN_PIXELS, 0] });
    expect(keyStep('ArrowUp')).toEqual({ pan: [0, PAN_PIXELS] });
    expect(keyStep('ArrowDown')).toEqual({ pan: [0, -PAN_PIXELS] });
  });

  test('with shift they turn and tilt it', () => {
    expect(keyStep('ArrowLeft', true)).toEqual({ turn: -TURN_DEGREES });
    expect(keyStep('ArrowRight', true)).toEqual({ turn: TURN_DEGREES });
    expect(keyStep('ArrowUp', true)).toEqual({ tilt: TILT_DEGREES });
    expect(keyStep('ArrowDown', true)).toEqual({ tilt: -TILT_DEGREES });
  });

  test('plus and minus zoom, with or without shift', () => {
    expect(keyStep('+', true)).toEqual({ zoom: 1 });
    expect(keyStep('=')).toEqual({ zoom: 1 });
    expect(keyStep('-')).toEqual({ zoom: -1 });
    expect(keyStep('_', true)).toEqual({ zoom: -1 });
  });

  test('other keys are not the map\'s', () => {
    expect(keyStep('a')).toBeNull();
    expect(keyStep('Enter')).toBeNull();
    expect(keyStep('Escape')).toBeNull();
    expect(keyStep('toString')).toBeNull();
  });
});

describe('panMetres', () => {
  const viewport = { width: 1440, height: 900 };

  test('looking straight down, north up: a pixel is as much ground either way', () => {
    const view = { distance: 1000, pitch: 0, bearing: 0 };
    const perPixel = metresPerPixel(1000, 900);
    const [east, north] = panMetres(view, 900, 100, 0);
    expect(east).toBeCloseTo(100 * perPixel, 9);
    expect(north).toBeCloseTo(0, 9);
    expect(panMetres(view, 900, 0, 100)[1]).toBeCloseTo(100 * perPixel, 9);
  });

  test('follows the bearing: right of a view that looks east is south', () => {
    const [east, north] = panMetres({ distance: 1000, pitch: 0, bearing: 90 }, 900, 100, 0);
    expect(east).toBeCloseTo(0, 9);
    expect(north).toBeLessThan(0);
    const forward = panMetres({ distance: 1000, pitch: 0, bearing: 90 }, 900, 0, 100);
    expect(forward[0]).toBeGreaterThan(0);
    expect(forward[1]).toBeCloseTo(0, 9);
  });

  test('the ground it moves by is what the screen shows that many pixels from the middle', () => {
    for (const view of [{ distance: 800, pitch: 0, bearing: 30 }, { distance: 800, pitch: 60, bearing: -140 }]) {
      // A small step, where the view is as good as flat.
      const right = panMetres(view, viewport.height, 10, 0);
      const up = panMetres(view, viewport.height, 0, 10);
      const [rx, ry] = screenPoint(view, viewport, [...right, 0]);
      const [ux, uy] = screenPoint(view, viewport, [...up, 0]);
      expect(rx - 720).toBeCloseTo(10, 6);
      expect(ry - 450).toBeCloseTo(0, 6);
      expect(ux - 720).toBeCloseTo(0, 6);
      expect(450 - uy).toBeGreaterThan(9);
      expect(450 - uy).toBeLessThan(10.2);
    }
  });

  test('a step forward stays finite however low the camera looks', () => {
    const [east, north] = panMetres({ distance: 500, pitch: 89.9, bearing: 0 }, 900, 0, 100);
    expect(Math.hypot(east, north)).toBeLessThan(100 * metresPerPixel(500, 900) * 4);
  });
});

describe('stepView', () => {
  const view = { lon: 12.5, lat: 55.6, distance: 1000, pitch: 40, bearing: 10 };

  test('a zoom level halves or doubles the distance', () => {
    expect(stepView(view, { zoom: 1 }).distance).toBe(500);
    expect(stepView(view, { zoom: -1 }).distance).toBe(2000);
  });

  test('turns and tilts, and leaves the rest', () => {
    expect(stepView(view, { turn: 15 })).toEqual({ ...view, bearing: 25 });
    expect(stepView(view, { tilt: -10 })).toEqual({ ...view, pitch: 30 });
    expect(stepView({ ...view, pitch: 5 }, { tilt: -10 }).pitch).toBe(0);
  });
});

describe('zoomAbout', () => {
  test('a level closer brings the point looked at half way to the point that stays', () => {
    expect(zoomAbout([0, 10, 0], [100, 10, -40], 1)).toEqual([50, 10, -20]);
  });

  test('a level back takes it as far away again', () => {
    expect(zoomAbout([0, 0, 0], [100, 0, -40], -1)).toEqual([-100, 0, 40]);
  });

  test('about the point looked at itself, nothing moves', () => {
    expect(zoomAbout([3, 4, 5], [3, 4, 5], 1)).toEqual([3, 4, 5]);
  });
});
