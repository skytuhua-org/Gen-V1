import { useLayoutEffect, useState, type RefObject } from 'react';

/** Owner-less exit lifecycle: a closed overlay stays mounted, showing its last
 *  content, until its running CSS exit animations finish. `holdExit` (Popover's
 *  owner-managed `present`) suppresses the retained exit phase entirely. */
export function useExitLifecycle(open: boolean, ref: RefObject<HTMLElement | null>, holdExit = false) {
  const [exit, setExit] = useState({ open, leaving: false });
  if (exit.open !== open) setExit({ open, leaving: !open && !holdExit });
  const leaving = exit.leaving && !open;
  useLayoutEffect(() => {
    if (!leaving) return;
    const running = ref.current?.getAnimations?.() ?? [];
    const done = () => setExit(current => current.leaving ? { ...current, leaving: false } : current);
    if (!running.length) { done(); return; }
    let cancelled = false;
    void Promise.allSettled(running.map(animation => animation.finished)).then(() => { if (!cancelled) done(); });
    return () => { cancelled = true; };
  }, [leaving, ref]);
  return leaving;
}
