import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import { isComposing } from './list-navigation';
import { retainFocus } from './focus-retention';
import './controls.css';

export interface ModalProps { open: boolean; title: string; onClose: () => void; children: ReactNode; className?: string; initialFocusRef?: RefObject<HTMLElement | null>; closeDisabled?: boolean; titleRef?: RefObject<HTMLHeadingElement | null> }

const openModals = new Set<HTMLDialogElement>();
const modalListeners = new Set<() => void>();

export const topModal = () => [...openModals].at(-1) ?? null;
export function subscribeTopModal(listener: () => void) {
  modalListeners.add(listener);
  return () => { modalListeners.delete(listener); };
}
function publishModals() {
  for (const listener of modalListeners) listener();
}

export function Modal({ open, title, onClose, children, className = '', initialFocusRef, closeDisabled, titleRef }: ModalProps) {
  const dialog = useRef<HTMLDialogElement>(null), close = useRef(onClose), pressedBackdrop = useRef(false), armedEscape = useRef<Element | null>(null);
  const titleId = useId(); close.current = onClose;
  // The closed dialog stays mounted, showing its last open content, until the CSS exit finishes.
  const shown = useRef({ title, children });
  if (open) shown.current = { title, children };
  const [exit, setExit] = useState({ open, leaving: false });
  if (exit.open !== open) setExit({ open, leaving: !open });
  const leaving = exit.leaving && !open;
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    const previous = element.ownerDocument.activeElement as HTMLElement | null;
    element.showModal();
    openModals.add(element); publishModals();
    // showModal() focuses the first focusable control (the header Close).
    // A dialog naming an initial-focus target claims it instead.
    const initial = initialFocusRef?.current;
    if (initial && element.contains(initial)) initial.focus({ preventScroll: true });
    const closed = () => close.current();
    element.addEventListener('close', closed);
    // A focused control that disables drops focus to <body>, escaping the native
    // trap. Pull it back inside; defer a frame so an open nested popover's own
    // retention claims focus first and is not yanked out to the modal's first control.
    const release = retainFocus(element.ownerDocument, () => element, callback => requestAnimationFrame(callback));
    return () => {
      release();
      element.removeEventListener('close', closed); element.close();
      openModals.delete(element); publishModals();
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!leaving) return;
    const running = dialog.current?.getAnimations?.() ?? [];
    const done = () => setExit(current => current.leaving ? { ...current, leaving: false } : current);
    if (!running.length) { done(); return; }
    let cancelled = false;
    void Promise.allSettled(running.map(animation => animation.finished)).then(() => { if (!cancelled) done(); });
    return () => { cancelled = true; };
  }, [leaving]);
  if (!open && !leaving) return null;
  const onBackdrop = (event: { target: EventTarget; currentTarget: HTMLDialogElement; clientX: number; clientY: number }) => {
    if (event.target !== event.currentTarget) return false;
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
  };
  return <dialog ref={dialog} aria-labelledby={titleId} className={`ui-modal ${className}`} data-escape-scope inert={!open}
    onCancel={event => {
      // Escape is normally driven from keydown below, which prevents this event
      // from being synthesized at all. cancel can therefore only arrive when the
      // keydown never reached the dialog — focus momentarily outside it — and
      // then it is the only close trigger, never a duplicate.
      event.preventDefault();
      onClose();
    }}
    onPointerDown={event => { pressedBackdrop.current = onBackdrop(event); }}
    onClick={event => { if (pressedBackdrop.current && onBackdrop(event)) onClose(); pressedBackdrop.current = false; }}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        // An open modal owns Escape: do not let it bubble to ancestor
        // collapse handlers (e.g. the docked summary hosting this dialog).
        event.stopPropagation();
        if (isComposing(event)) { event.preventDefault(); return; }
        const target = event.target;
        // Esc inside a native picker (date/time input, open select) must close
        // the picker, not the dialog. The picker's open state is not observable,
        // so only the first Esc is consumed; the next one dismisses the dialog.
        const picker = target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && ['date', 'datetime-local', 'month', 'time', 'week'].includes(target.type));
        if (picker && armedEscape.current !== target) { armedEscape.current = target; event.preventDefault(); return; }
        // Prevent the native cancel/close pair and drive the close from here:
        // a native close fires the close event, whose listener would invoke
        // onClose a second time for the same keypress.
        event.preventDefault();
        onClose();
      } else armedEscape.current = null;
      if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey && dialog.current) {
        const scope = dialog.current;
        const focusable = Array.from(scope.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, summary, [contenteditable="true"], [tabindex]')).filter(element => {
          if (element.tabIndex < 0 || element.matches(':disabled') || element.closest('[inert], [hidden], [aria-hidden="true"]') || !element.getClientRects().length) return false;
          const visibility = element.ownerDocument.defaultView?.getComputedStyle(element).visibility;
          return visibility !== 'hidden' && visibility !== 'collapse';
        });
        if (!focusable.length) return;
        const first = focusable[0]!, last = focusable[focusable.length - 1]!, active = scope.ownerDocument.activeElement as HTMLElement | null;
        if (event.shiftKey ? (active === first || !scope.contains(active)) : (active === last || !scope.contains(active))) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
      }
    }}>
    <header className="ui-modal-header"><h2 id={titleId} ref={titleRef} tabIndex={titleRef ? -1 : undefined}>{shown.current.title}</h2><button type="button" className="ui-modal-close" aria-label="Close dialog" disabled={closeDisabled} onClick={onClose}><X size={17} /></button></header>
    {shown.current.children}
  </dialog>;
}
