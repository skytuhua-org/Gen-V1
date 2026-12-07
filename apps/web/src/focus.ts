import { useLayoutEffect, useRef, type RefObject } from 'react';

const focusable = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], area[href], summary, iframe, audio[controls], video[controls], [contenteditable]:not([contenteditable="false"]), [tabindex]';

// Positive tab indices visit before the rest, in ascending order; everything
// else follows in DOM order (Array.prototype.sort is stable).
const tabOrder = (element: HTMLElement) => { const index = Number.parseInt(element.getAttribute('tabindex') ?? '', 10); return index > 0 ? index : Number.MAX_SAFE_INTEGER; };

// Reference-counted inert locks shared by every active modal region. A sibling
// stays inert until the final lock releases, so closing overlapping modals out
// of order can never un-inert a sibling another modal still owns. The pre-lock
// inert state is restored only when the count returns to zero.
const inertLocks = new WeakMap<HTMLElement, { count: number; original: boolean }>();
const lockInert = (element: HTMLElement) => {
  const entry = inertLocks.get(element);
  if (entry) { entry.count += 1; return; }
  inertLocks.set(element, { count: 1, original: element.inert });
  element.inert = true;
};
const unlockInert = (element: HTMLElement) => {
  const entry = inertLocks.get(element);
  if (!entry) return;
  entry.count -= 1;
  if (entry.count <= 0) { element.inert = entry.original; inertLocks.delete(element); }
};

// Layers portaled to document.body that belong to the active interaction layer
// rather than the background: popovers opened from inside the modal, toast
// actions (which must stay operable), and tooltip bubbles.
const layerExempt = (sibling: Element) => sibling instanceof HTMLDialogElement
  || sibling.classList.contains('ui-popover')
  || sibling.classList.contains('ui-toaster-host')
  || sibling.classList.contains('ui-tooltip');

// A focus restoration target must still be a real, user-visible control:
// connected, enabled, rendered, and outside every inert/hidden/aria-hidden
// branch. Otherwise focus moves to the safe shell fallback instead.
const restorable = (element: HTMLElement | null): element is HTMLElement => Boolean(
  element && element.isConnected && !element.matches(':disabled')
  && !element.closest('[inert], [hidden], [aria-hidden="true"]')
  && element.getClientRects().length > 0,
);

// Apply modal behavior to the existing DOM branch, preserving artifact identity.
export function useModalRegion(ref: RefObject<HTMLElement | null>, active: boolean, close: () => void, initial: string, companion?: RefObject<HTMLElement | null>) {
  const closeRef = useRef(close); closeRef.current = close;
  useLayoutEffect(() => {
    const region = ref.current;
    if (!active || !region) return;
    const previous = document.activeElement as HTMLElement | null;
    const mine = new Set<HTMLElement>();
    // Popovers portal to document.body outside the region branch, but they are
    // opened from inside the active region (everything else is inert), so they
    // must stay interactive or every menu in the modal is dead. Body-portaled
    // toast actions are interactive layer content too: containment must not
    // yank focus away from them while the modal is open.
    const layer = (node: Node | null) => node instanceof Element ? node.closest('.ui-popover, .ui-toaster-host') : null;
    const chain: HTMLElement[] = [];
    const obscure = () => {
      for (let branch: HTMLElement = region; branch.parentElement && branch !== document.body; branch = branch.parentElement) {
        // Native dialogs own their top-layer modality. Marking the dialog
        // itself inert would disable it even after showModal().
        for (const sibling of branch.parentElement.children) if (sibling !== branch && sibling !== companion?.current && sibling instanceof HTMLElement && !layerExempt(sibling) && !mine.has(sibling)) {
          mine.add(sibling); lockInert(sibling);
        }
        if (!chain.includes(branch.parentElement)) chain.push(branch.parentElement);
      }
    };
    obscure();
    // New siblings can only appear as direct children of the region's ancestor
    // chain, so the observer watches exactly those parents — streaming content
    // deeper in the document no longer re-runs the inertness walk.
    const observer = new MutationObserver(obscure);
    for (const parent of chain) observer.observe(parent, { childList: true });
    const controls = () => Array.from(region.querySelectorAll<HTMLElement>(focusable)).filter(element => element.getClientRects().length && !element.matches(':disabled') && !element.getAttribute('tabindex')?.startsWith('-') && !element.closest('[inert], [hidden]')).sort((a, b) => tabOrder(a) - tabOrder(b));
    const nativeModal = () => document.querySelector('dialog:modal') !== null;
    const focus = () => { if (!nativeModal()) (region.querySelector<HTMLElement>(initial) ?? controls()[0] ?? region).focus(); };
    focus();
    const key = (event: KeyboardEvent) => {
      if (nativeModal()) return;
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        if (layer(event.target as Node)) return;
        const child=event.target instanceof Element?event.target.closest('[data-escape-scope]'):null;
        if(child&&child!==region&&region.contains(child))return;
        event.preventDefault(); event.stopPropagation(); closeRef.current();
      }
      if (event.key !== 'Tab') return;
      const items = controls(); const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    const contain = (event: FocusEvent) => { if (!nativeModal() && !region.contains(event.target as Node) && !layer(event.target as Node)) focus(); };
    document.addEventListener('keydown', key, true); document.addEventListener('focusin', contain);
    return () => {
      observer.disconnect(); document.removeEventListener('keydown', key, true); document.removeEventListener('focusin', contain);
      mine.forEach(unlockInert);
      if (restorable(previous)) previous.focus();
      else if (!region.contains(document.activeElement)) document.body.focus();
    };
  }, [ref, active, initial, companion]);
}
