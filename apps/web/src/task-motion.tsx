import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Markdown } from './Markdown';
import './task-motion.css';
import { readMotionPolicy, observeMotionPolicy, resolveMotionDuration } from './motion-policy';

export const TASK_MOTION = Object.freeze({ step: 180, status: 220, height: 180, branch: 180, chunk: 120, sibling: 60, popover: 140, path: 450, check: 90 });
export const reducedMotion = () => readMotionPolicy() !== 'full';
export function animateTask(element: Element | null, frames: Keyframe[], duration: number, tokens?: { duration: string; easing: string }) {
  if (!element) return;
  const policy = readMotionPolicy();
  if (policy === 'off') return;
  const style = tokens ? getComputedStyle(element) : undefined;
  const tokenDuration = tokens ? style?.getPropertyValue(tokens.duration).trim() : undefined;
  const easing = tokens && style?.getPropertyValue(tokens.easing).trim() || 'cubic-bezier(.22,1,.36,1)';
  duration = resolveMotionDuration(duration, tokenDuration || undefined, Number(document.documentElement.style.getPropertyValue('--motion-speed')));
  const travelling = frames.some(frame => Object.keys(frame).some(key => !['opacity', 'offset', 'easing', 'composite'].includes(key)));
  if (policy === 'reduced') {
    if (!frames.some(frame => frame.opacity !== undefined)) return;
    frames = frames.map(frame => ({ ...(frame.opacity !== undefined ? { opacity: frame.opacity } : {}), ...(frame.offset !== undefined ? { offset: frame.offset } : {}) }));
    duration = Math.min(duration, 80);
  }
  const animation = element.animate(frames, { duration, easing: policy === 'reduced' ? 'ease-out' : easing });
  const stopObservingMotion = observeMotionPolicy(next => {
    if (next === 'off' || next === 'reduced' && policy === 'full' && travelling) {
      cleanup();
      // Finish the existing handoff so callers can remove their temporary shells.
      // Default fill:none releases the effect while preserving promise/event completion.
      // A caller's cancel event may still be queued when the policy changes.
      if (animation.playState === 'running' || animation.playState === 'paused') animation.finish();
    }
  });
  const cleanup = () => {
    stopObservingMotion(); animation.removeEventListener('finish', cleanup); animation.removeEventListener('cancel', cleanup);
  };
  animation.addEventListener('finish', cleanup); animation.addEventListener('cancel', cleanup);
  return animation;
}

// Opacity-only reveal so opening/closing never animates layout geometry.
export function MotionRegion({ open, children, id, duration = TASK_MOTION.height, className = '', animate = true }: { open: boolean; children: ReactNode; id?: string; duration?: number; className?: string; animate?: boolean }) {
  const outer = useRef<HTMLDivElement>(null);
  const previousOpen = useRef(open);
  useLayoutEffect(() => {
    const shell = outer.current;
    if (!shell) return;
    shell.dataset.motionPhase = open ? 'open' : 'closed';
    const changed = previousOpen.current !== open;
    previousOpen.current = open;
    if (!changed || !open || !animate || reducedMotion()) return;
    const animation = animateTask(shell, [{ opacity: 0 }, { opacity: 1 }], Math.min(duration, 180));
    return () => { animation?.cancel(); };
  }, [open, duration, animate]);
  return <div ref={outer} id={id} className={`task-motion-region ${className}`} data-open={open} data-motion-phase={open ? 'open' : 'closed'} aria-hidden={!open} inert={!open}><div className="task-motion-inner">{children}</div></div>;
}

export function IncomingAnswer({ text, pending = false }: { text: string; pending?: boolean }) {
  const active = pending && Boolean(text);
  return <div className="task-incoming-answer" data-answer-pending={active}><Markdown text={text} />{active && <span className="task-answer-tail-fallback" aria-hidden="true" />}</div>;
}
