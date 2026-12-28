import { useEffect, useId } from 'react';

const drafts = new Set<string>();

/** Marks typed text that is not saved yet, so closing Settings can ask first. Only the mark is kept, never the text. */
export function useSettingsDraft(dirty: boolean) {
  const id = useId();
  useEffect(() => {
    if (!dirty) return;
    drafts.add(id);
    return () => { drafts.delete(id); };
  }, [dirty, id]);
}

export const hasSettingsDrafts = () => drafts.size > 0;
