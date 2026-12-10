import { describe, expect, test } from 'vitest';
import { USUAL_MAST, mastHeight, parseLamps } from './lamps.js';

describe('mastHeight', () => {
  test("reads the height out of the register's description of a mast", () => {
    expect(mastHeight('Rørmast konisk 5,0m Ø60 NEDG RAL7024 A/A 1 luge')).toBe(5);
    expect(mastHeight('Parklygte, 3m Metropol (opstillet første gang')).toBe(3);
    expect(mastHeight('Parklygte 3,6m LP-lygte Ørestad (Louis Poulsen)')).toBe(3.6);
    expect(mastHeight('Rørmast CYL 5.0m Ø89 1L (at 4.0m) NEDG RAL9005 A/A')).toBe(5);
    expect(mastHeight('3,0m SKY mast NEDG 0,8m-ø89 m/ø60 top RAL7024 A/A')).toBe(3);
    expect(mastHeight('Rørmast 24,0m Frederikssundv./Borups alle')).toBe(24);
  });

  test('takes the mast and not its arm where both are given', () => {
    expect(mastHeight('Rørmast 8,5/1,0m t. vandretst. armatur (Keb 6')).toBe(8.5);
    expect(mastHeight('Rørmast 5,25/1,25 m firkantet ER13G2213 (Keb 8')).toBe(5.25);
    expect(mastHeight('Ørestadsmast 7,5/2,4/0,8m FODF RAL7024')).toBe(7.5);
    expect(mastHeight('ICON mast 5/2x0,5 m')).toBe(5);
  });

  test('is null where the description gives no height', () => {
    expect(mastHeight('7 - Gittermast Vinkel')).toBeNull();
    expect(mastHeight('Mast PL004 for plaza vej- og parklampe 3600')).toBeNull();
    expect(mastHeight('M16/200 mast')).toBeNull();
    expect(mastHeight('Lygtepæl Amalienborg')).toBeNull();
    expect(mastHeight(null)).toBeNull();
    expect(mastHeight(undefined)).toBeNull();
  });

  test('does not take a length that cannot be a mast for one', () => {
    expect(mastHeight('Pullert 0,9m')).toBeNull();
    expect(mastHeight('Mast 120m')).toBeNull();
  });
});

describe('parseLamps', () => {
  const point = (lon, lat, type) => ({ type: 'Feature', properties: { type, installed: '2015-08-17' }, geometry: { type: 'Point', coordinates: [lon, lat] } });
  const collection = {
    type: 'FeatureCollection',
    features: [
      point(12.57, 55.68, 'Rørmast konisk 6,0m Ø60 NEDG RAL7024 A/A 1 luge'),
      point(12.58, 55.69, '6 - Gittermast Aflang'),
      { type: 'Feature', properties: {}, geometry: null },
      point(12.59, 55.7, null),
    ],
  };

  test('keeps every point, where it is', () => {
    const lamps = parseLamps(collection);
    expect(lamps.count).toBe(3);
    expect([...lamps.lon]).toEqual([12.57, 12.58, 12.59]);
    expect([...lamps.lat]).toEqual([55.68, 55.69, 55.7]);
  });

  test("gives a mast the register's height, or the usual one where it has none, and says how many are the register's", () => {
    const lamps = parseLamps(collection);
    expect([...lamps.mast]).toEqual([6, USUAL_MAST, USUAL_MAST]);
    expect(lamps.measured).toBe(1);
  });
});
