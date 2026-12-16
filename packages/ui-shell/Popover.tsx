import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { placePopover, type OverlayAnchor, type OverlaySide, type PopoverPlacement } from './overlay-position';
import { retainFocus } from './focus-retention';
import { useExitLifecycle } from './use-exit-lifecycle';
import './tokens.css';
import './popover-motion.css';

const popoverAnchors = new WeakMap<Element, () => Element | null>();

const popoverFocusProxies = new WeakMap<Element, HTMLElement>();
const restoredFocusAnchors = new WeakSet<Element>();
export function setPopoverFocusProxy(anchor: Element, proxy: HTMLElement) {
  popoverFocusProxies.set(anchor, proxy);
}

export function markPopoverFocusRestored(anchor: HTMLElement) {
  restoredFocusAnchors.add(anchor);
}

function visible(element: HTMLElement | null | undefined): element is HTMLElement {
  if (!element?.isConnected || !element.getClientRects().length) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return style?.visibility !== 'hidden' && style?.display !== 'none';
}

function escapeFocusTarget(anchor: HTMLElement | null): HTMLElement | null {
  if (!anchor) return null;
  const proxy = popoverFocusProxies.get(anchor);
  return !visible(anchor) && visible(proxy) ? proxy : anchor;
}

function isDescendantPopover(container: Element | null, target: Node): boolean {
  if (!container) return false;
  let current = target instanceof Element ? target.closest('.ui-popover') : null;
  const seen = new Set<Element>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const parentAnchor = popoverAnchors.get(current)?.();
    if (!parentAnchor) return false;
    if (container.contains(parentAnchor)) return true;
    current = parentAnchor.closest('.ui-popover');
  }
  return false;
}

const inputModalities = new WeakMap<Document, { value: 'pointer' | 'keyboard' }>();

function inputModality(document: Document) {
  let state = inputModalities.get(document);
  if (!state) {
    const created: { value: 'pointer' | 'keyboard' } = { value: 'pointer' };
    inputModalities.set(document, created);
    const pointer = () => { created.value = 'pointer'; }, keyboard = () => { created.value = 'keyboard'; };
    document.addEventListener('pointerdown', pointer, true);
    document.addEventListener('pointerover', pointer, true);
    document.addEventListener('keydown', keyboard, true);
    return created;
  }
  return state;
}

if (typeof document !== 'undefined') inputModality(document);

const nonmodalFocusSelector = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], summary, [tabindex="0"]';

function nonmodalControl(element: HTMLElement): boolean {
  if (!visible(element) || element.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return style?.visibility !== 'collapse';
}

function nonmodalControls(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(nonmodalFocusSelector)).filter(nonmodalControl);
}

function pointerFocusReceiver(target: Node): HTMLElement | null {
  const element = target instanceof Element ? target.closest<HTMLElement>(nonmodalFocusSelector) : null;
  return element && nonmodalControl(element) ? element : null;
}

export function nextNonmodalFocusable(anchor: HTMLElement | null): HTMLElement | null {
  if (!anchor) return null;
  const document = anchor.ownerDocument;
  const candidates = Array.from(document.querySelectorAll<HTMLElement>(nonmodalFocusSelector)).filter(element =>
    element !== anchor && !anchor.contains(element) && !element.closest('.ui-popover') && nonmodalControl(element) &&
    Boolean(anchor.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING));
  return candidates[0] ?? escapeFocusTarget(anchor);
}

function nonmodalReceiver(anchor: HTMLElement | null): HTMLElement | null {
  return nextNonmodalFocusable(anchor);
}

export interface PopoverProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  anchor: RefObject<HTMLElement | null>;
  /** Optional viewport geometry within the real anchor, such as a visible text range. */
  getAnchorRect?: () => OverlayAnchor;
  /** Optional inner layout region the popup should stay inside horizontally, such as the chat column. */
  getBoundary?: () => OverlayAnchor | null;
  contentRef?: RefObject<HTMLDivElement | null>;
  initialFocus?: RefObject<HTMLElement | null>;
  focusMode?: 'contained' | 'nonmodal';
  open: boolean;
  present?: boolean;
  width: number;
  height: number;
  contentSized?: boolean;
  preferredSide?: OverlaySide;
  align?: 'start' | 'end';
  layoutRevision?: number;
  onDismiss: () => void;
  onReady?: () => void;
  children: ReactNode;
}

export function Popover({ anchor, getAnchorRect, getBoundary, contentRef, initialFocus, focusMode = 'contained', open, present, width, height, contentSized = false, preferredSide, align, layoutRevision,
  onDismiss, onReady, children, className = '', style, onKeyDown, ...attributes }: PopoverProps) {
  const ownRef = useRef<HTMLDivElement>(null), content = contentRef ?? ownRef;
  const dismiss = useRef(onDismiss); dismiss.current = onDismiss;
  const ready = useRef(onReady); ready.current = onReady;
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const origin = useRef('pointer'), activation = useRef('pointer'), previousOpen = useRef(false), initialFocusDone = useRef(false), readyDone = useRef(false);
  if (open && !previousOpen.current) {
    const modality = anchor.current ? inputModality(anchor.current.ownerDocument).value : 'pointer';
    const keyboard = modality === 'keyboard';
    activation.current = keyboard ? 'keyboard' : 'pointer'; origin.current = keyboard ? 'keyboard' : modality; initialFocusDone.current = false; readyDone.current = false;
  }
  previousOpen.current = open;
  // Without an owner-managed `present`, stay mounted until the CSS exit finishes.
  const leaving = useExitLifecycle(open, content, present !== undefined);
  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const element = anchor.current, document = element.ownerDocument, window = document.defaultView!;
    // A body portal would be inert behind a native modal, including in a plug-in frame.
    const portalRoot = element.closest<HTMLElement>('dialog[open], [role="dialog"][aria-modal="true"]') ?? document.body;
    setRoot(portalRoot);
    const place = () => {
      if (!element.isConnected) return;
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0, visibleTop = viewport?.offsetTop ?? 0;
      const visibleHeight = viewport?.height ?? window.innerHeight;
      const top = Math.max(visibleTop, document.documentElement.dataset.nativeTitlebar === 'true' ? 42 : 0);
      // DOMRects/visualViewport use viewport pixels. Fixed CSS lengths inside a
      // zoomed portal root are scaled again; normalize only that CSS zoom, not
      // native browser zoom (whose viewport coordinates already agree).
      let zoom = 1;
      for (let owner: HTMLElement | null = portalRoot; owner; owner = owner.parentElement) {
        const value = Number.parseFloat(window.getComputedStyle(owner).zoom);
        if (Number.isFinite(value) && value > 0) zoom *= value;
      }
      const popup = contentSized && content.current
        ? content.current.scrollHeight + Number.parseFloat(window.getComputedStyle(content.current).borderTopWidth) + Number.parseFloat(window.getComputedStyle(content.current).borderBottomWidth)
        : height;
      const physical = placePopover({ anchor: getAnchorRect?.() ?? element.getBoundingClientRect(), width: width * zoom, height: Math.min(height, popup) * zoom, preferredSide, align, boundary: getBoundary?.() ?? undefined,
        viewport: { left, top, width: viewport?.width ?? window.innerWidth, height: Math.max(0, visibleTop + visibleHeight - top) } });
      const next = {...physical, left: physical.left / zoom, top: physical.top / zoom, width: physical.width / zoom, height: physical.height / zoom};
      setPlacement(previous => previous && Object.keys(next).every(key => previous[key as keyof PopoverPlacement] === next[key as keyof PopoverPlacement]) ? previous : next);
    };
    place();
    const onScroll = (event: Event) => { if (!content.current?.contains(event.target as Node)) place(); };
    const observer = new ResizeObserver(place);
    for (let owner: HTMLElement | null = element; owner; owner = owner.parentElement) observer.observe(owner);
    if (contentSized && content.current) observer.observe(content.current);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    document.fonts?.addEventListener('loadingdone', place);
    // An ancestor entrance transform (dialog scale-in) temporarily hijacks fixed positioning; re-place when it ends.
    portalRoot.addEventListener('animationend', place);
    portalRoot.addEventListener('transitionend', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
      document.fonts?.removeEventListener('loadingdone', place);
      portalRoot.removeEventListener('animationend', place);
      portalRoot.removeEventListener('transitionend', place);
    };
  }, [open, anchor, getAnchorRect, getBoundary, content, width, height, contentSized, preferredSide, align, layoutRevision, root]);

  useLayoutEffect(() => {
    const node = content.current;
    if (!open || !node) return;
    popoverAnchors.set(node, () => anchor.current);
    return () => { popoverAnchors.delete(node); };
  }, [open, root, placement, anchor, content]);

  useLayoutEffect(() => {
    if (!open || !root || !placement) return;
    const markReady = () => {
      if (readyDone.current) return;
      readyDone.current = true;
      ready.current?.();
    };
    if (initialFocusDone.current) { markReady(); return; }
    if (anchor.current && restoredFocusAnchors.has(anchor.current)) {
      restoredFocusAnchors.delete(anchor.current);
      initialFocusDone.current = true;
      markReady();
      return;
    }
    if (focusMode === 'nonmodal') {
      if (activation.current !== 'keyboard') initialFocusDone.current = true;
      else if (initialFocus?.current) {
        initialFocusDone.current = true;
        const first = content.current ? nonmodalControls(content.current)[0] : undefined;
        if (first) first.focus();
        else { dismiss.current(); escapeFocusTarget(anchor.current)?.focus({ preventScroll: true }); }
      }
    } else if (initialFocus?.current) {
      initialFocusDone.current = true;
      initialFocus.current.focus();
    }
    markReady();
  }, [open, root, placement, initialFocus, focusMode, anchor, content]);

  useEffect(() => {
    if (!open || !anchor.current) return;
    const document = anchor.current.ownerDocument;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (anchor.current?.contains(target) || content.current?.contains(target)) return;
      if (isDescendantPopover(content.current, target)) return;
      const focusInside = Boolean(content.current?.contains(document.activeElement));
      dismiss.current();
      if (event.type === 'pointerdown' && focusInside && !pointerFocusReceiver(target)) {
        document.defaultView?.requestAnimationFrame(() => escapeFocusTarget(anchor.current)?.focus({ preventScroll: true }));
      }
    };
    const anchorTab = (event: KeyboardEvent) => {
      if (focusMode !== 'nonmodal' || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault(); dismiss.current(); escapeFocusTarget(anchor.current)?.focus({ preventScroll: true }); return;
      }
      if (event.key !== 'Tab' || event.shiftKey) return;
      const first = content.current ? nonmodalControls(content.current)[0] : undefined;
      event.preventDefault();
      if (first) first.focus();
      else { dismiss.current(); nonmodalReceiver(anchor.current)?.focus({ preventScroll: true }); }
    };
    const effectiveAnchorKeydown = (event: KeyboardEvent) => {
      if (event.target !== anchor.current && event.target !== escapeFocusTarget(anchor.current)) return;
      anchorTab(event);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', effectiveAnchorKeydown);
    // A focused control that disables drops focus to <body>; contained popovers
    // pull it back inside. Nonmodal control owners own that recovery instead.
    const release = focusMode === 'nonmodal' ? undefined : retainFocus(document, () => content.current);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', effectiveAnchorKeydown);
      release?.();
    };
  }, [open, anchor, content, focusMode]);

  if (!(present ?? (open || leaving)) || !root || !placement) return null;
  const { side, ...geometry } = placement;
  const popupGeometry = contentSized ? { ...geometry, height: 'auto', maxHeight: geometry.height } : geometry;
  return createPortal(<div {...attributes} ref={content} className={`ui-popover ${className}`} data-side={side} data-escape-scope
    data-state={open ? 'open' : 'closed'} data-motion-origin={origin.current} aria-hidden={!open} inert={!open}
    style={{ ...style, ...popupGeometry, position: 'fixed', '--popover-max-height': `${geometry.height}px` } as CSSProperties & { '--popover-max-height': string }} onKeyDown={event => {
      onKeyDown?.(event);
      if (focusMode === 'nonmodal' && event.key === 'Tab' && !event.defaultPrevented && !event.nativeEvent.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey) {
        const controls = content.current ? nonmodalControls(content.current) : [], active = content.current?.ownerDocument.activeElement as HTMLElement | null;
        if (event.shiftKey && active === controls[0]) {
          event.preventDefault(); dismiss.current(); escapeFocusTarget(anchor.current)?.focus({ preventScroll: true });
        } else if (!event.shiftKey && active === controls[controls.length - 1]) {
          const view = content.current?.ownerDocument.defaultView;
          dismiss.current();
          view?.requestAnimationFrame(() => nonmodalReceiver(anchor.current)?.focus({ preventScroll: true }));
        }
      }
      if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229 && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault(); event.stopPropagation(); dismiss.current(); escapeFocusTarget(anchor.current)?.focus(focusMode === 'nonmodal' ? { preventScroll: true } : undefined);
      }
    }}>{children}</div>, root);
}

export function supportsInPlacePopover(element: HTMLElement) {
  return typeof element.showPopover === 'function' && typeof element.hidePopover === 'function';
}

export function isInPlacePopoverOpen(element: Element | null) {
  return element?.getAttribute('popover') === 'manual' && element.matches(':popover-open');
}

interface InPlacePopoverProps extends Omit<HTMLAttributes<HTMLDivElement>, 'popover'> {
  contentRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  open: boolean;
  onUnavailable: () => void;
}

/** The native top layer preserves document order, ownership and mounted children. */
export function InPlacePopover({ contentRef, enabled, open, onUnavailable, ...attributes }: InPlacePopoverProps) {
  const fallback = useRef(onUnavailable);
  fallback.current = onUnavailable;
  useLayoutEffect(() => {
    const element = contentRef.current;
    if (!enabled || !element) return;
    try {
      if (!supportsInPlacePopover(element)) { fallback.current(); return; }
      if (open && !isInPlacePopoverOpen(element)) element.showPopover();
      if (!open && isInPlacePopoverOpen(element)) element.hidePopover();
    } catch {
      fallback.current();
    }
  }, [contentRef, enabled, open]);
  return <div {...attributes} ref={contentRef} popover={enabled ? 'manual' : undefined}/>;
}
