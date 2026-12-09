import { describe, expect, test } from 'vitest';
import { ROOF, SURFACES, WALL, materialName, surfaceIndex } from './materials.js';
import { MODE_LIST, UNKNOWN_COLOUR, buildingColour, legend, ramp, rgb } from './modes.js';

// A building with nothing known but its height.
const BARE = { h: 5, year: null, save: null, listed: 0, db: null, green: 0, rm: null, wall: null, roofing: null };
const both = (mode, properties) => [buildingColour(mode, properties, WALL), buildingColour(mode, properties, ROOF)];
const UNKNOWN = rgb(UNKNOWN_COLOUR);

describe('rgb and ramp', () => {
  test('reads a colour', () => {
    expect(rgb('#4b8bd6')).toEqual([0x4b, 0x8b, 0xd6]);
  });

  test('blends between the stops and holds the end colours beyond them', () => {
    const stops = [[0, '#000000'], [10, '#64c800'], [30, '#64c8ff']];
    expect(ramp(stops, -5)).toEqual([0, 0, 0]);
    expect(ramp(stops, 5)).toEqual([50, 100, 0]);
    expect(ramp(stops, 10)).toEqual([100, 200, 0]);
    expect(ramp(stops, 20)).toEqual([100, 200, 127.5]);
    expect(ramp(stops, 99)).toEqual([100, 200, 255]);
  });
});

describe('the modes of the legacy viewer', () => {
  test('are offered in its order, with its words, and material after them', () => {
    expect(MODE_LIST).toEqual([
      { id: 'plain', label: 'Nothing' },
      { id: 'height', label: 'Height' },
      { id: 'year', label: 'Year built' },
      { id: 'heritage', label: 'Preservation value' },
      { id: 'noise', label: 'Road noise' },
      { id: 'green', label: 'Green roofs' },
      { id: 'roof', label: 'Roof treatment' },
      { id: 'material', label: 'Wall and roof material' },
    ]);
  });

  test('plain: its wall and roof colours, hsl(35, 14%, 87%) and hsl(18, 24%, 70%)', () => {
    expect(both('plain', BARE)).toEqual([[226, 223, 217], [197, 171, 160]]);
    expect(legend('plain')).toBeNull();
  });

  test('height: a ramp from 0 to 80 m, walls and roofs alike', () => {
    expect(both('height', { ...BARE, h: 0 })).toEqual([rgb('#ece7da'), rgb('#ece7da')]);
    expect(buildingColour('height', { ...BARE, h: 10 }, WALL)).toEqual(rgb('#f2c879'));
    expect(buildingColour('height', { ...BARE, h: 30 }, ROOF)).toEqual([(0xe8 + 0xc2) / 2, (0x89 + 0x45) / 2, (0x4a + 0x3d) / 2]);
    expect(buildingColour('height', { ...BARE, h: 150 }, WALL)).toEqual(rgb('#6a1f4e'));
    expect(legend('height')).toEqual({
      ramp: { colours: ['#ece7da', '#f2c879', '#e8894a', '#c2453d', '#6a1f4e'], ticks: ['0 m', '10', '20', '40', '80+'] },
      sections: [],
    });
  });

  test('year: a ramp from 1700 to 2020, grey where not recorded', () => {
    expect(buildingColour('year', { ...BARE, year: 1620 }, WALL)).toEqual(rgb('#3b0f70'));
    expect(buildingColour('year', { ...BARE, year: 1900 }, WALL)).toEqual(rgb('#de4968'));
    expect(buildingColour('year', { ...BARE, year: 1920 }, ROOF)).toEqual([(0xde + 0xfe) / 2, (0x49 + 0x9f) / 2, (0x68 + 0x6d) / 2]);
    expect(both('year', BARE)).toEqual([UNKNOWN, UNKNOWN]);
    expect(legend('year')).toEqual({
      ramp: { colours: ['#3b0f70', '#8c2981', '#de4968', '#fe9f6d', '#fde8a5', '#58b8a8'], ticks: ['≤1700', '1850', '1900', '1940', '1975', '2020'] },
      sections: [{ title: null, rows: [['Year not recorded', UNKNOWN_COLOUR]] }],
    });
  });

  test('heritage: listed first, then preservation value in three steps', () => {
    const colour = (properties) => buildingColour('heritage', { ...BARE, ...properties }, WALL);
    expect(colour({ listed: 1, save: 8 })).toEqual(rgb('#5b2a86'));
    expect([1, 3].map((save) => colour({ save }))).toEqual([rgb('#c2453d'), rgb('#c2453d')]);
    expect([4, 6].map((save) => colour({ save }))).toEqual([rgb('#f0a35e'), rgb('#f0a35e')]);
    expect([7, 9].map((save) => colour({ save }))).toEqual([rgb('#f3e3a9'), rgb('#f3e3a9')]);
    expect(colour({})).toEqual(UNKNOWN);
    expect(legend('heritage').sections).toEqual([
      {
        title: null,
        rows: [['Listed', '#5b2a86'], ['High preservation value (1–3)', '#c2453d'], ['Medium (4–6)', '#f0a35e'], ['Low (7–9)', '#f3e3a9']],
      },
      { title: null, rows: [['Not assessed, or outside Copenhagen Municipality', UNKNOWN_COLOUR]] },
    ]);
  });

  test('noise: a ramp from 45 to 75 dB, grey without dwellings', () => {
    expect(buildingColour('noise', { ...BARE, db: 40 }, WALL)).toEqual(rgb('#3f8f5b'));
    expect(buildingColour('noise', { ...BARE, db: 62.5 }, ROOF)).toEqual([(0xf7 + 0xf0) / 2, (0xd1 + 0x8a) / 2, (0x54 + 0x4b) / 2]);
    expect(buildingColour('noise', { ...BARE, db: 80 }, WALL)).toEqual(rgb('#6a1f4e'));
    expect(buildingColour('noise', BARE, WALL)).toEqual(UNKNOWN);
    expect(legend('noise').ramp.ticks).toEqual(['≤45', '55', '60', '65', '70', '75+ dB']);
    expect(legend('noise').sections[0].rows[0][0]).toBe('No dwellings, or outside Copenhagen Municipality');
  });

  test('green roofs', () => {
    expect(both('green', { ...BARE, green: 1 })).toEqual([rgb('#3a9d5d'), rgb('#3a9d5d')]);
    expect(buildingColour('green', BARE, ROOF)).toEqual(UNKNOWN);
    expect(legend('green').sections.map(({ rows }) => rows)).toEqual([[['Green roof', '#3a9d5d']], [['No green roof registered', UNKNOWN_COLOUR]]]);
  });

  test('roof treatment', () => {
    const colours = [0, 1, 2, 3, null].map((rm) => buildingColour('roof', { ...BARE, rm }, WALL));
    expect(colours).toEqual([rgb('#264653'), rgb('#8d99ae'), rgb('#2a9d8f'), rgb('#e76f51'), UNKNOWN]);
    expect(legend('roof').sections[0].rows.map(([label]) => label)).toEqual([
      'Whole building from the 2011 city model',
      'Flat: one block',
      'Pitched: footprint shrunk to the measured areas',
      'Irregular: measured shape, tidied',
    ]);
    expect(legend('roof').sections[1].rows[0][0]).toBe('No roof detail: low or small building');
  });
});

describe('material', () => {
  test('colours walls by the wall material and roofs by the roofing, each one fixed shade', () => {
    expect(both('material', { ...BARE, wall: 1, roofing: 5 })).toEqual([rgb('#a65e44'), rgb('#b5533c')]);
    expect(both('material', { ...BARE, wall: 12, roofing: 20 })).toEqual([rgb('#6f8f9c'), rgb('#3a9d5d')]);
    // The same code means different things on a wall and on a roof.
    expect(both('material', { ...BARE, wall: 5, roofing: 1 })).toEqual([rgb('#7a5a40'), rgb('#5a5a5c')]);
  });

  test('is neutral where the register has no material, "none" or "other"', () => {
    expect(both('material', BARE)).toEqual([UNKNOWN, UNKNOWN]);
    expect(both('material', { ...BARE, wall: 90, roofing: 80 })).toEqual([UNKNOWN, UNKNOWN]);
    expect(both('material', { ...BARE, wall: 1 })).toEqual([rgb('#a65e44'), UNKNOWN]);
  });

  test('has a legend for walls and one for roofs, fibre cement once in each', () => {
    const { ramp: none, sections } = legend('material');
    expect(none).toBeNull();
    expect(sections.map(({ title }) => title)).toEqual(['Walls', 'Roofs', null]);
    expect(sections[0].rows.map(([label]) => label)).toEqual([
      'Brick', 'Lightweight concrete blocks', 'Fibre cement', 'Half-timbering', 'Wood', 'Concrete elements', 'Metal', 'Plastic', 'Glass',
    ]);
    expect(sections[1].rows).toContainEqual(['Clay tiles', '#b5533c']);
    expect(sections[1].rows.filter(([label]) => label.startsWith('Fibre cement'))).toHaveLength(1);
    expect(sections[2].rows).toEqual([['Other, none, or not in the register', UNKNOWN_COLOUR]]);
  });

  test('names the codes, the register\'s "none" and "other" too', () => {
    expect(materialName(WALL, 1)).toBe('Brick');
    expect(materialName(ROOF, 7)).toBe('Thatch');
    expect(materialName(ROOF, 90)).toBe('Other');
    expect(materialName(WALL, 80)).toBe('None');
    expect(materialName(WALL, null)).toBeUndefined();
  });
});

describe('surfaces', () => {
  test('every kind of surface has a place, unknown walls and roofs first', () => {
    expect(surfaceIndex(WALL, null)).toBe(0);
    expect(surfaceIndex(ROOF, undefined)).toBe(1);
    expect(surfaceIndex(WALL, 90)).toBe(0);
    expect(surfaceIndex(ROOF, 80)).toBe(1);
    const places = new Set([1, 2, 3, 4, 5, 6, 8, 10, 11, 12].map((code) => surfaceIndex(WALL, code)));
    [1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 20].forEach((code) => places.add(surfaceIndex(ROOF, code)));
    expect(places.size).toBe(21);
    expect(Math.max(...places)).toBe(SURFACES.length - 1);
  });

  test('glass and metal are smoother than brick, wood and thatch, and only metal is metallic', () => {
    const surface = (kind, code) => SURFACES[surfaceIndex(kind, code)];
    const rough = [surface(WALL, 1), surface(WALL, 5), surface(ROOF, 7), surface(WALL, null), surface(ROOF, null)];
    const smooth = [surface(WALL, 12), surface(WALL, 8), surface(ROOF, 6), surface(ROOF, 12)];
    expect(Math.min(...rough.map(({ roughness }) => roughness))).toBeGreaterThan(Math.max(...smooth.map(({ roughness }) => roughness)));
    expect(SURFACES.filter(({ metalness }) => metalness > 0)).toEqual([surface(WALL, 8), surface(ROOF, 6)]);
    expect(SURFACES.every(({ roughness, metalness }) => roughness >= 0 && roughness <= 1 && metalness >= 0 && metalness <= 1)).toBe(true);
  });
});
