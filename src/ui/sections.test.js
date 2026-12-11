import { describe, expect, test } from 'vitest';
import { buildingSection } from './building.js';
import { treeSection } from './tree.js';

describe('buildingSection', () => {
  const plain = { h: 12.34, area: 1234, osm: 'w42', year: null };

  test('titles a building without a name by its height and says what is known of it', () => {
    const section = buildingSection(plain);
    expect(section.title).toBe('12.3 m tall');
    expect(section.kicker).toBeNull();
    expect(section.rows).toEqual([['Built', 'not recorded'], ['Footprint', `${(1234).toLocaleString()} m²`]]);
    expect(section.notes).toEqual([]);
    expect(section.link).toEqual({ href: 'https://www.openstreetmap.org/way/42', text: 'View on OpenStreetMap' });
    expect(section.secondary).toBe(false);
  });

  test('lists every field in the order of the panel', () => {
    const section = buildingSection({
      ...plain, osm: 'r7', name: 'Rådhuset', hmax: 105.6, h50: 20, year: 1905, floors: 4, use: 320, wall: 1, roofing: 5,
      architect: 'Martin Nyrop', listed: 1, save: 1, green: 1, db: 68.4, dbn: 59.6, dw: 1, est: 1,
    });
    expect(section.title).toBe('Rådhuset');
    expect(section.rows.map(([label]) => label)).toEqual([
      'Height', 'Highest roof point', 'Median roof height', 'Built', 'Floors', 'Use', 'Wall material', 'Roof material', 'Architect',
      'Footprint', 'Protection', 'Preservation value', 'Roof', 'Road noise, day', 'Road noise, night',
    ]);
    const row = Object.fromEntries(section.rows);
    expect(row.Height).toBe('12.3 m');
    expect(row.Use).toBe('Offices, shops and transport');
    expect(row['Wall material']).toBe('Brick');
    expect(row['Roof material']).toBe('Clay tiles');
    expect(row['Preservation value']).toBe('1 of 9 (high)');
    expect(row['Road noise, day']).toBe('68 dB');
    expect(section.notes).toEqual([
      'Noise is the modelled 2022 level at the most exposed of 1 dwelling.',
      'Height estimated from the floor count: this building is not in the lidar survey.',
    ]);
    expect(section.link.href).toBe('https://www.openstreetmap.org/relation/7');
  });

  test('names a use it has no group for by its code', () => {
    expect(Object.fromEntries(buildingSection({ ...plain, use: 710 }).rows).Use).toBe('code 710');
  });
});

describe('treeSection', () => {
  test('says what the register says, and what the lidar measured', () => {
    const section = treeSection({ name: 'Lind', species: 'Tilia europaea', kind: 'street', place: 'Vestergade', planted: 1987, height: 14.26, crown: 7.5 });
    expect(section.kicker).toBe('Municipal tree');
    expect(section.title).toBe('Lind');
    expect(section.rows).toEqual([
      ['Species', 'Tilia europaea'], ['Planted', 1987], ['Kind', 'Street tree'], ['Place', 'Vestergade'], ['Height', '14.3 m'], ['Crown width', '7.5 m'],
    ]);
    expect(section.notes[0]).toMatch(/measured in the lidar survey/);
    expect(section.link).toBeNull();
  });

  test('says so of a tree the lidar does not show', () => {
    const section = treeSection({ name: null, species: null, kind: 'other', place: null, planted: null, height: null, crown: null });
    expect(section.title).toBe('Tree, species not recorded');
    expect(section.rows).toEqual([['Kind', 'Not classified']]);
    expect(section.notes[0]).toMatch(/Not in the lidar survey/);
  });
});
