import { useSyncExternalStore } from 'react';

// Composer insertion registry (issue #1331 T06, R13). The composer dock owns
// the thread draft; surfaces like the secret check sheet must never write it
// directly. The mounted composer registers its thread id + insert function
// here; consumers enable insertion only when the registered thread matches
// theirs, matching the "Open the thread to ask its agent" fallback rule.

export interface ComposerInsertTarget {
  threadId: string;
  insert: (text: string) => void;
}

let current: ComposerInsertTarget | null = null;
const listeners = new Set<() => void>();

function publish() {
  for (const listener of listeners) listener();
}

export function registerComposerInsert(target: ComposerInsertTarget | null): () => void {
  current = target;
  publish();
  return () => {
    if (current === target) {
      current = null;
      publish();
    }
  };
}

export function useComposerInsert(): ComposerInsertTarget | null {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => current,
    () => current,
  );
}
