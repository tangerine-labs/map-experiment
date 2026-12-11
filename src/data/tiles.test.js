import { describe, expect, test, vi } from 'vitest';
import { createTileStore } from './tiles.js';

const settle = () => new Promise((resolve) => setTimeout(resolve));

// A store whose tiles load when the test says so: `finish(key)` or `fail(key)`.
function open(options = {}) {
  const waiting = new Map();
  const load = vi.fn((key) => new Promise((resolve, reject) => waiting.set(key, { resolve, reject })));
  const onLoad = vi.fn();
  const onDrop = vi.fn();
  const store = createTileStore({ limit: 2, load, onLoad, onDrop, ...options });
  const finish = async (key) => {
    waiting.get(key).resolve(`tile ${key}`);
    await settle();
  };
  const fail = async (key) => {
    waiting.get(key).reject(new Error('gone'));
    await settle();
  };
  return { store, load, onLoad, onDrop, finish, fail };
}

describe('createTileStore', () => {
  test('fetches what is wanted, once, and hands it over', async () => {
    const { store, load, onLoad, finish } = open();
    store.want(['a', 'b']);
    store.want(['a']);
    expect(load.mock.calls).toEqual([['a'], ['b']]);
    expect(store.count()).toEqual({ loaded: 0, loading: 2 });
    await finish('a');
    expect(onLoad.mock.calls).toEqual([['a', 'tile a']]);
    expect(store.get('a')).toBe('tile a');
    expect(store.get('b')).toBeUndefined();
    store.want(['a']);
    expect(load).toHaveBeenCalledTimes(2);
  });

  test('does not ask for a tile that does not exist', () => {
    const { store, load } = open({ has: (key) => key !== 'sea' });
    store.want(['sea', 'a']);
    expect(load.mock.calls).toEqual([['a']]);
    expect(store.count().loading).toBe(1);
  });

  test('drops the tiles wanted longest ago when there are too many', async () => {
    const { store, onDrop, finish } = open();
    store.want(['a']);
    await finish('a');
    store.want(['b']);
    await finish('b');
    expect(onDrop).not.toHaveBeenCalled();
    store.want(['a']); // used again, so now the newer of the two
    store.want(['c']);
    await finish('c');
    expect(onDrop.mock.calls).toEqual([['b', 'tile b']]);
    expect(store.count().loaded).toBe(2);
  });

  test('keeps every tile that is wanted now, even over the limit', async () => {
    const { store, onDrop, finish } = open({ limit: 1 });
    store.want(['a', 'b', 'c']);
    for (const key of ['a', 'b', 'c']) await finish(key);
    expect(onDrop).not.toHaveBeenCalled();
    store.want(['c']);
    expect(onDrop).toHaveBeenCalledTimes(2);
  });

  test('fetches a few at a time, in the order of the latest wish', async () => {
    const { store, load, finish } = open({ limit: 9, concurrency: 2 });
    store.want(['a', 'b', 'c', 'd']);
    expect(load.mock.calls).toEqual([['a'], ['b']]);
    expect(store.count().loading).toBe(4);
    // The view moves on before c and d were asked for: e comes first, c is forgotten.
    store.want(['e', 'd', 'a']);
    await finish('a');
    expect(load.mock.calls).toEqual([['a'], ['b'], ['e']]);
    await finish('b');
    expect(load.mock.calls).toEqual([['a'], ['b'], ['e'], ['d']]);
    await finish('e');
    await finish('d');
    expect(load).toHaveBeenCalledTimes(4);
    expect(store.count()).toEqual({ loaded: 4, loading: 0 });
  });

  test('carries on when a tile fails, and does not ask for it again', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { store, load, onLoad, fail } = open({ concurrency: 1 });
    store.want(['a', 'b']);
    await fail('a');
    expect(error).toHaveBeenCalled();
    expect(onLoad).not.toHaveBeenCalled();
    expect(load.mock.calls).toEqual([['a'], ['b']]);
    store.want(['a', 'b']);
    expect(load).toHaveBeenCalledTimes(2);
    expect(store.count()).toEqual({ loaded: 0, loading: 1 });
    error.mockRestore();
  });
});
