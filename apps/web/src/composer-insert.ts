import { useSyncExternalStore } from 'react';

// Composer insertion registry (issue #1331 T06, R13; per-thread keying from
// #4136 item 4). The composer dock owns the thread draft; surfaces like the
// secret check sheet must never write it directly. Every mounted composer
// registers its thread id + insert function here keyed BY THREAD, so
// concurrent composers in split workspaces never overwrite each other —
// a single global slot made every thread but the last-mounted one
// uninsertable and let threads observe each other's scan lifecycle.
// Consumers look up their own thread's target, matching the "Open the thread
// to ask its agent" fallback rule.

export interface ComposerInsertTarget {
  threadId: string;
  insert: (text: string) => void;
}

const targets = new Map<string, ComposerInsertTarget>();
const listeners = new Set<() => void>();
let version = 0;

function publish() {
  version++;
  for (const listener of listeners) listener();
}

export function registerComposerInsert(target: ComposerInsertTarget | null): () => void {
  if (target) targets.set(target.threadId, target);
  publish();
  return () => {
    if (target && targets.get(target.threadId) === target) {
      targets.delete(target.threadId);
      publish();
    }
  };
}

// The version counter is the store snapshot: target objects are stable per
// registration, but the lookup result for a thread must re-render consumers
// when any registration cycle completes, and useSyncExternalStore requires a
// primitive-comparable snapshot for correctness under concurrent readers.
export function useComposerInsert(threadId: string | undefined): ComposerInsertTarget | null {
  useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => version,
    () => version,
  );
  return threadId ? targets.get(threadId) ?? null : null;
}
