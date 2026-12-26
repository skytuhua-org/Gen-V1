import { afterEach, describe, expect, it, vi } from 'vitest';
import { readJson, readString, remove, writeString } from '../apps/web/src/local-store';

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const store = {
    get length() { return data.size; },
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, String(value)); },
    removeItem: (key: string) => { data.delete(key); },
    key: (index: number) => [...data.keys()][index] ?? null,
    clear: () => data.clear(),
    data,
  };
  vi.stubGlobal('localStorage', store);
  return store;
}
afterEach(() => vi.unstubAllGlobals());

describe('storage-unavailable path', () => {
  it('readString and readJson return fallbacks and writes report failure', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    });
    expect(readString('x')).toBeNull();
    expect(readJson('x', { a: 1 })).toEqual({ a: 1 });
    expect(writeString('x', 'y')).toBe(false);
    expect(remove('x')).toBe(false);
  });
  it('readJson falls back on malformed stored JSON', () => {
    fakeStorage({ k: '{broken' });
    expect(readJson('k', 'fallback')).toBe('fallback');
  });
});
