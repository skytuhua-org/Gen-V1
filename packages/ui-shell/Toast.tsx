import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { topModal, subscribeTopModal } from './Modal';
import { isComposing } from './list-navigation';
import { refocusWithin } from './focus-retention';
import { readMotionPolicy } from './motion-policy';
import './tokens.css';
import './feedback.css';

type ToastTone = 'info' | 'success' | 'error';
export interface ToastOptions { tone?: ToastTone; /** Stable caller-owned dedupe identity; retained dedupeKey remains accepted for existing callers. */ key?: string; title?: string; dedupeKey?: string; action?: { label: string; onClick: () => void }; durationMs?: number; /** Suppresses the implicit live role when the message is announced through a dedicated persistent status region instead. */ silent?: boolean }
interface ToastEntry extends ToastOptions { id: number; message: string; leaving: boolean }

const VISIBLE_MS = 6000, MAX_VISIBLE = 3;
let entries: ToastEntry[] = [], nextId = 1;
const listeners = new Set<() => void>();
const publish = (next: ToastEntry[]) => { entries = next; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Shows a transient notification; repeating a message or explicit key restarts it instead of stacking. */
export function toast(message: string, options: ToastOptions = {}) {
  const text = message.trim();
  if (!text) return 0;
  const id = nextId++;
  const key = options.key ?? options.dedupeKey, entryKey = (entry: ToastEntry) => entry.key ?? entry.dedupeKey;
  const distinct = entries.filter(entry => key === undefined
    ? entryKey(entry) !== undefined || entry.message !== text
    : entryKey(entry) !== key);
  const next = [...distinct, { ...options, id, message: text, leaving: false }];
  let visible = next.filter(entry => !entry.leaving).length;
  const overflow = visible - MAX_VISIBLE;
  if (overflow > 0 && !listeners.size) {
    // Without a mounted toaster there is no exit animation to remove evicted entries.
    let remaining = overflow;
    publish(next.filter(entry => entry.leaving || remaining-- <= 0));
    return id;
  }
  publish(next.map(entry => (visible > MAX_VISIBLE && !entry.leaving ? (visible--, { ...entry, leaving: true }) : entry)));
  return id;
}
export function dismissToast(id: number) { publish(entries.map(entry => entry.id === id ? { ...entry, leaving: true } : entry)); }
const remove = (id: number) => publish(entries.filter(entry => entry.id !== id));

const icons = { info: Info, success: CheckCircle2, error: AlertCircle };

function ToastItem({ entry, paused }: { entry: ToastEntry; paused: boolean }) {
  const element = useRef<HTMLDivElement>(null), remaining = useRef(entry.durationMs ?? (entry.tone === 'error' ? Infinity : entry.action ? 10000 : VISIBLE_MS));
  useEffect(() => {
    if (paused || entry.leaving || remaining.current === Infinity) return;
    const started = Date.now(), timer = setTimeout(() => dismissToast(entry.id), remaining.current);
    return () => { clearTimeout(timer); remaining.current = Math.max(0, remaining.current - (Date.now() - started)); };
  }, [paused, entry.leaving, entry.id]);
  useEffect(() => {
    if (!entry.leaving) return;
    const running = (element.current?.getAnimations?.() ?? []).filter(animation => typeof CSSAnimation !== 'undefined' && animation instanceof CSSAnimation);
    if (!running.length) { remove(entry.id); return; }
    let cancelled = false;
    void Promise.allSettled(running.map(animation => animation.finished)).then(() => { if (!cancelled) remove(entry.id); });
    return () => { cancelled = true; };
  }, [entry.leaving, entry.id]);
  const tone = entry.tone ?? 'info', Icon = icons[tone];
  return <div ref={element} className="ui-toast" data-toast-id={entry.id} data-tone={tone} data-state={entry.leaving ? 'closed' : 'open'} role={entry.silent === true ? undefined : tone === 'error' ? 'alert' : 'status'}>
    <Icon size={15} aria-hidden="true" /><span>{entry.title ? <><strong className="ui-toast-title">{entry.title}</strong> </> : null}{entry.message}</span>
    {entry.action && <button type="button" className="ui-toast-action" onClick={() => {
      try {
        entry.action?.onClick();
      } catch (cause) {
        toast(cause instanceof Error && cause.message.trim() ? cause.message : 'The action could not be completed.', { tone: 'error' });
        return;
      }
      dismissToast(entry.id);
    }}>{entry.action.label}</button>}
    <button type="button" className="ui-toast-close" aria-label="Dismiss notification" onClick={() => dismissToast(entry.id)}><X size={14} /></button>
  </div>;
}

/** Mount once per window. Timers pause while the stack is hovered or holds focus. */
export function Toaster({ dock }: { dock?: HTMLElement | null } = {}) {
  const list = useSyncExternalStore(subscribe, () => entries, () => entries);
  const modal = useSyncExternalStore(subscribeTopModal, topModal, () => null);
  const [portal, setPortal] = useState<HTMLDivElement>();
  useLayoutEffect(() => {
    const container = document.createElement('div');
    // Full-viewport fixed layer: centers the stack without depending on the
    // containing block (a modal's enter-animation transform makes it the fixed
    // containing block) and clips overflow so portaled toasts never inflate an
    // ancestor dialog's scrollWidth.
    container.className = 'ui-toaster-host';
    setPortal(container);
    return () => container.remove();
  }, []);
  const [hovered, setHovered] = useState(false), [focused, setFocused] = useState(false);
  const stack = useRef<HTMLDivElement>(null), returnFocus = useRef<HTMLElement | null>(null), prevTops = useRef(new Map<number, number>());
  useEffect(() => {
    const focusNewest = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'n' && !(event.isComposing || event.keyCode === 229)) {
        const root = stack.current;
        if (!root) return;
        const open = [...root.querySelectorAll<HTMLElement>('.ui-toast[data-state="open"]')].at(-1);
        const target = open?.querySelector<HTMLElement>('.ui-toast-action') ?? open?.querySelector<HTMLElement>('.ui-toast-close');
        if (!target) return;
        const active = root.ownerDocument.activeElement;
        if (active instanceof HTMLElement && !root.contains(active)) returnFocus.current = active;
        target.focus({ preventScroll: true });
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', focusNewest);
    return () => window.removeEventListener('keydown', focusNewest);
  }, []);
  useLayoutEffect(() => {
    const root = stack.current;
    if (!root) return;
    const reduced = readMotionPolicy() !== 'full';
    const tops = new Map<number, number>();
    for (const child of root.querySelectorAll<HTMLElement>('.ui-toast')) {
      const id = Number(child.dataset.toastId);
      if (!id) continue;
      const top = child.getBoundingClientRect().top;
      tops.set(id, top);
      if (reduced || child.dataset.state === 'closed') continue;
      const before = prevTops.current.get(id);
      if (before === undefined || before === top) continue;
      child.animate([{ transform: `translateY(${before - top}px)` }, { transform: 'none' }], { duration: 160, easing: 'cubic-bezier(.4, 0, .2, 1)' });
    }
    prevTops.current = tops;
  }, [list]);
  useLayoutEffect(() => {
    if (!portal) return;
    const host = modal ?? portal.ownerDocument.body;
    if (portal.parentElement === host) return;
    host.append(portal);
    setHovered(false);
    setFocused(portal.contains(portal.ownerDocument.activeElement));
  }, [modal, portal]);
  useLayoutEffect(() => {
    if (!portal) return;
    // The clearance only applies to the owner-registered dock while the stack is
    // not dialog-hosted; hidden, inert or detached owners measure as absent.
    if (!dock || modal) { portal.style.paddingBottom = portal.style.paddingLeft = portal.style.paddingRight = ''; return; }
    const update = () => {
      const rect = dock.isConnected ? dock.getBoundingClientRect() : null;
      if (!rect || rect.height < 1 || dock.closest('[inert]') || dock.closest('[hidden]')) { portal.style.paddingBottom = portal.style.paddingLeft = portal.style.paddingRight = ''; return; }
      const clearance = Math.max(24, Math.ceil(window.innerHeight - rect.top + 12));
      portal.style.paddingBottom = `max(${clearance}px, env(safe-area-inset-bottom))`;
      // Centered on the chat, not on the window: the sidebar and the side panel take space on one side.
      portal.style.paddingLeft = `${Math.max(0, rect.left)}px`;
      portal.style.paddingRight = `${Math.max(0, window.innerWidth - rect.right)}px`;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(dock);
    for (let owner = dock.parentElement; owner && owner !== portal.ownerDocument.body; owner = owner.parentElement) {
      if (getComputedStyle(owner).display !== 'contents') observer.observe(owner);
    }
    window.addEventListener('resize', update);
    return () => { observer.disconnect(); window.removeEventListener('resize', update); portal.style.paddingBottom = portal.style.paddingLeft = portal.style.paddingRight = ''; };
  }, [dock, modal, portal]);
  useEffect(() => { if (!list.length) setHovered(false); }, [list.length]);
  useLayoutEffect(() => {
    // Removing or replacing a focused toast can happen without a blur event.
    const root = stack.current;
    if (!root) return;
    const active = root.ownerDocument.activeElement;
    if (!root.contains(active)) {
      setFocused(false);
      // Focus was inside and its node vanished: land on the newest remaining
      // toast's close button instead of dropping to body.
      if (root.dataset.prevHadFocus === 'true' && active === root.ownerDocument.body) {
        const buttons = root.querySelectorAll<HTMLElement>('.ui-toast:not([data-state="closed"]) .ui-toast-close');
        const next = buttons[buttons.length - 1];
        if (next) next.focus({ preventScroll: true });
        else if (modal) refocusWithin(modal);
      }
    }
  }, [list, modal]);
  useLayoutEffect(() => {
    if (list.length) return;
    const target = returnFocus.current;
    if (!target) return;
    returnFocus.current = null;
    if (target.isConnected) target.focus({ preventScroll: true });
  }, [list.length]);
  const notifications = <div ref={stack} className="ui-toaster" role="region" aria-label="Notifications" aria-keyshortcuts="Alt+N" onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocus={() => { setFocused(true); if (stack.current) stack.current.dataset.prevHadFocus = 'true'; }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) { setFocused(false); event.currentTarget.dataset.prevHadFocus = 'false'; } }}
    onKeyDown={event => {
      if (event.key !== 'Escape') return;
      const target = event.target as HTMLElement;
      const item = target.closest<HTMLElement>('.ui-toast');
      if (item) {
        if (modal) { event.preventDefault(); event.stopPropagation(); }
        if (!isComposing(event)) {
          const id = Number(item.dataset.toastId);
          if (id) dismissToast(id);
        }
        return;
      }
      if (target === event.currentTarget) {
        const newest = [...list].reverse().find(entry => !entry.leaving);
        if (newest) dismissToast(newest.id);
      }
    }}>
    {list.map(entry => <ToastItem key={entry.id} entry={entry} paused={hovered || focused} />)}
  </div>;
  return portal ? createPortal(notifications, portal) : notifications;
}
