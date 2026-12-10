import { describe, expect, test } from 'vitest';
import { nightFromSearch, searchWithNight } from './night.js';

describe('the night in the URL', () => {
  test('is read from the query', () => {
    expect(nightFromSearch('?night=1')).toBe(true);
    expect(nightFromSearch('?night')).toBe(true);
    expect(nightFromSearch('?a=b&night=1')).toBe(true);
    expect(nightFromSearch('')).toBe(false);
    expect(nightFromSearch('?night=0')).toBe(false);
    expect(nightFromSearch('?night=false')).toBe(false);
    expect(nightFromSearch('?nightly=1')).toBe(false);
  });

  test('is written to the query, keeping what else is there', () => {
    expect(searchWithNight('', true)).toBe('?night=1');
    expect(searchWithNight('?a=b', true)).toBe('?a=b&night=1');
    expect(searchWithNight('?night=1', true)).toBe('?night=1');
    expect(searchWithNight('?night=1', false)).toBe('');
    expect(searchWithNight('?a=b&night=1', false)).toBe('?a=b');
    expect(searchWithNight('', false)).toBe('');
  });

  test('reads back what it wrote', () => {
    for (const on of [true, false]) expect(nightFromSearch(searchWithNight('?a=b', on))).toBe(on);
  });
});
