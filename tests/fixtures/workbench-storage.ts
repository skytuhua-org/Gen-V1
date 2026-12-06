import {vi} from 'vitest';
import type {JournalRecord} from '../../apps/web/src/journal';

/** IndexedDB boundary double; the production journal owns staging, generations and CAS. */
export function installStorage(rows = new Map<string, JournalRecord>()) {
  const staged = new Map<string, string>();
  vi.stubGlobal('localStorage', {getItem: (key: string) => staged.get(key) ?? null, setItem: (key: string, value: string) => staged.set(key, value), removeItem: (key: string) => staged.delete(key)});
  const database = {transaction: () => {
    let pending = 0, aborted = false;
    const writes = new Map<string, JournalRecord>();
    const tx = {error: Error('Storage failed'), oncomplete: undefined as (() => void) | undefined, onabort: undefined as (() => void) | undefined, onerror: undefined as (() => void) | undefined,
      abort: () => {aborted = true;}, objectStore: () => ({
        get: (key: string) => {
          pending++;
          const request = {result: rows.get(key), onsuccess: undefined as (() => void) | undefined};
          queueMicrotask(() => {request.onsuccess?.(); if (--pending === 0) queueMicrotask(() => {if (aborted) tx.onabort?.(); else {for (const [key, value] of writes) rows.set(key, value); tx.oncomplete?.();}});});
          return request;
        },
        put: (value: JournalRecord, key: string) => {writes.set(key, value);},
      }),
    };
    return tx;
  }};
  vi.stubGlobal('indexedDB', {open: () => {const request = {result: database, onsuccess: undefined as (() => void) | undefined}; queueMicrotask(() => request.onsuccess?.()); return request;}});
  return {rows, staged};
}
