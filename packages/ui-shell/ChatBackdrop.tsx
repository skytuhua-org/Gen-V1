import { useEffect, useRef } from 'react';

const MAX_SHIFT_PX = 12;
const SPRING_STIFFNESS = 0.11;
const SETTLE_EPSILON = 0.04;

function motionEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  const doc = document.documentElement;
  if (['reduced', 'off'].includes(doc.dataset.motion ?? '')) return false;
  const shell = document.querySelector<HTMLElement>('.app-shell');
  if (shell?.dataset.panelAnimations === 'false') return false;
  return true;
}

/** Subtle GPU-composited halftone/dithered aurora backdrop with spring-damped mouse parallax. */
export function ChatBackdrop() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = ref.current;
    const owner = node?.closest<HTMLElement>('.chat-view-surface');
    if (!node || !owner) return;

    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;
    let frame = 0;
    let active = motionEnabled();

    const apply = (x: number, y: number) => {
      node.style.setProperty('--bg-px', `${x.toFixed(2)}px`);
      node.style.setProperty('--bg-py', `${y.toFixed(2)}px`);
    };

    const tick = () => {
      frame = 0;
      const dx = targetX - currentX;
      const dy = targetY - currentY;
      if (Math.abs(dx) < SETTLE_EPSILON && Math.abs(dy) < SETTLE_EPSILON) {
        currentX = targetX;
        currentY = targetY;
        apply(currentX, currentY);
        return;
      }
      currentX += dx * SPRING_STIFFNESS;
      currentY += dy * SPRING_STIFFNESS;
      apply(currentX, currentY);
      frame = requestAnimationFrame(tick);
    };

    const schedule = () => {
      if (!frame && active) frame = requestAnimationFrame(tick);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!active || event.pointerType === 'touch') return;
      const rect = owner.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1));
      targetX = nx * MAX_SHIFT_PX;
      targetY = ny * MAX_SHIFT_PX;
      schedule();
    };

    const onPointerLeave = () => {
      targetX = 0;
      targetY = 0;
      schedule();
    };

    const syncPolicy = () => {
      active = motionEnabled();
      if (!active) {
        if (frame) { cancelAnimationFrame(frame); frame = 0; }
        targetX = 0; targetY = 0; currentX = 0; currentY = 0;
        apply(0, 0);
      }
    };

    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    media?.addEventListener('change', syncPolicy);
    const docObserver = new MutationObserver(syncPolicy);
    docObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    const shell = document.querySelector<HTMLElement>('.app-shell');
    const shellObserver = shell ? new MutationObserver(syncPolicy) : null;
    if (shell && shellObserver) shellObserver.observe(shell, { attributes: true, attributeFilter: ['data-panel-animations'] });

    owner.addEventListener('pointermove', onPointerMove, { passive: true });
    owner.addEventListener('pointerleave', onPointerLeave, { passive: true });

    return () => {
      if (frame) cancelAnimationFrame(frame);
      owner.removeEventListener('pointermove', onPointerMove);
      owner.removeEventListener('pointerleave', onPointerLeave);
      media?.removeEventListener('change', syncPolicy);
      docObserver.disconnect();
      shellObserver?.disconnect();
    };
  }, []);

  return (
    <div ref={ref} className="chat-halftone-bg" aria-hidden="true">
      <div className="chat-halftone-aurora" />
      <div className="chat-halftone-accent" />
      <div className="chat-halftone-vignette" />
    </div>
  );
}
