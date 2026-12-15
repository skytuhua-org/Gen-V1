import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useStateStore, type ComponentRenderProps } from '@json-render/react';
import { ChevronDown, RotateCcw, X } from 'lucide-react';
import { disclosureData } from '../../../packages/ui-catalog/workflow';
import { InPlacePopover, isInPlacePopoverOpen, supportsInPlacePopover } from '../../../packages/ui-shell/Popover';
import { ArtifactInline, inputPath, mapActionPayload, SharedTraceLogs, statePath, useTaskAction } from './task-context';
import { animateTask, IncomingAnswer, MotionRegion, TASK_MOTION } from './task-motion';
import {useSecureArtifact} from './secure-artifact-context';
import {QuestionNavigationFocus} from './QuestionNavigation';
import {Markdown} from './Markdown';

function FollowupBranch({ pending, children }: { pending: boolean; children: ReactNode }) {
  const branch = useRef<HTMLDivElement>(null), placeholder = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<'idle' | 'pending' | 'resolving'>(pending ? 'pending' : 'idle');
  const reserved = useRef({ top: 0, width: 0, height: 0, existing: 0 });
  const wasPending = useRef(false), seen = useRef<Set<Element> | undefined>(undefined), delayed = useRef(new Set<Element>());
  // Track real direct children so a repeated publication never replays their
  // insertion effect; only a genuinely new DOM row receives one bounded effect.
  useLayoutEffect(() => {
    const shell = branch.current;
    if (!shell) return;
    const kids = Array.from(shell.children).filter(child => child !== placeholder.current);
    const first = seen.current === undefined;
    if (first) seen.current = new Set();
    const insert = (kid: Element) => animateTask(kid as HTMLElement, [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }], 180, { duration: '--ui-motion-insert', easing: '--ui-ease-enter' });
    for (const kid of kids) {
      if (!seen.current!.has(kid)) {
        seen.current!.add(kid);
        if (!first) {
          if (pending) delayed.current.add(kid); else insert(kid);
        }
      } else if (!pending && delayed.current.delete(kid)) insert(kid);
    }
    for (const kid of Array.from(seen.current!)) if (!kids.includes(kid)) { seen.current!.delete(kid); delayed.current.delete(kid); }
  });
  useLayoutEffect(() => {
    const shell = branch.current!, row = placeholder.current;
    let animation: Animation | undefined, alive = true;
    if (pending && row) {
      for (const property of ['position', 'top', 'left', 'width', 'height', 'min-height', 'pointer-events']) row.style.removeProperty(property);
      wasPending.current = true; setPhase('pending');
      const measure = () => { reserved.current = { top: row.offsetTop, width: row.getBoundingClientRect().width, height: row.getBoundingClientRect().height, existing: Array.from(shell.children).filter(child => child !== row).length }; };
      measure(); const observer = new ResizeObserver(measure); observer.observe(row);
      return () => { alive = false; observer.disconnect(); };
    }
    if (!wasPending.current || !row) return;
    wasPending.current = false;
    setPhase('resolving');
    const before = reserved.current;
    const target = Array.from(shell.children).filter(child => child !== row)[before.existing] as HTMLElement | undefined;
    const after = target ? { top: target.offsetTop, width: target.getBoundingClientRect().width, height: target.getBoundingClientRect().height } : { top: before.top, width: before.width, height: 0 };
    // The real question already owns its DOM and state. Retain only the old
    // visual shell above it for this bounded handoff; never clone its controls.
    Object.assign(row.style, { position: 'absolute', top: `${after.top}px`, left: '0', width: `${after.width}px`, height: `${after.height}px`, minHeight: '0', pointerEvents: 'none' });
    animation = animateTask(row, [{ opacity: Number.parseFloat(getComputedStyle(row).opacity) || 1 }, { opacity: 0 }], 180, { duration: '--ui-motion-insert', easing: '--ui-ease-enter' });
    if (animation) void animation.finished.then(() => { if (alive) setPhase('idle'); }).catch(() => {}); else setPhase('idle');
    return () => { alive = false; animation?.cancel(); };
  }, [pending]);
  return <div ref={branch} className="disclosure-children" data-followup-arrival={pending ? 'pending' : phase}>{children}{(pending || phase !== 'idle') && <div ref={placeholder} className="disclosure-followups-pending" data-phase={pending ? 'pending' : phase} role={pending ? 'status' : undefined} aria-label={pending ? 'Preparing related questions' : undefined} aria-hidden={!pending || undefined} inert={!pending}><span className="disclosure-loading-mark" aria-hidden="true" /><span className="disclosure-skeleton-line" aria-hidden="true" /></div>}</div>;
}

type LogPanelBounds = { left: number; top: number; width: number; maxHeight: number };
type LogPanelPlacement = { bounds: LogPanelBounds; visible: boolean };

function LogInventoryPanel({ label, id, open, onClose, children }: { label: string; id: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const inline = useContext(ArtifactInline), panel = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<LogPanelPlacement | null>(null);
  const unavailable = useRef(false), wasOpen = useRef(open);
  useLayoutEffect(() => {
    const node = panel.current;
    const artifact = inline ? node?.closest('.artifact[data-artifact-inline=true]') : null;
    const transcript = artifact?.closest('.conversation-scroll, .scoped-conversation-transcript');
    if (!node || !artifact || !transcript || !supportsInPlacePopover(node)) {
      setPlacement(null);
      return;
    }
    let frame = 0;
    const measure = () => {
      frame = 0;
      if (unavailable.current) return;
      const card = artifact.getBoundingClientRect(), view = transcript.getBoundingClientRect();
      const left = Math.ceil(card.right + 12);
      const viewTop = Math.max(0, view.top), viewBottom = Math.min(view.bottom, document.documentElement.clientHeight);
      const top = Math.ceil(Math.min(Math.max(card.top, viewTop + 12), viewBottom - 252));
      const width = Math.min(420, Math.floor(Math.min(view.right, document.documentElement.clientWidth) - left - 12));
      const maxHeight = Math.floor(viewBottom - top - 12);
      const visible = card.bottom > viewTop && card.top < viewBottom;
      const next = card.width > 0 && width >= 350 && viewBottom - viewTop >= 264 ? { bounds: { left, top, width, maxHeight }, visible } : null;
      setPlacement(previous => previous && next && previous.visible === visible && previous.bounds.left === left &&
        previous.bounds.top === top && previous.bounds.width === width && previous.bounds.maxHeight === maxHeight ? previous : next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(artifact);
    observer.observe(transcript);
    transcript.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      transcript.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [inline]);

  const side = inline && placement !== null;
  const show = side && open && placement.visible;
  useLayoutEffect(() => {
    const node = panel.current;
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (!show || !opening || !isInPlacePopoverOpen(node)) return;
    const motion = animateTask(node, [{ opacity: .72 }, { opacity: 1 }], TASK_MOTION.popover);
    return () => motion?.cancel();
  }, [open, show]);

  return <InPlacePopover contentRef={panel} className="latency-log-panel" enabled={side} open={show}
    onUnavailable={() => { unavailable.current = true; setPlacement(null); }}
    role={side ? 'region' : undefined} aria-label={side ? label : undefined}
    style={side ? { position: 'fixed', inset: 'auto', margin: 0, ...placement.bounds } : undefined}>
    {side && <button type="button" className="icon-button latency-log-panel-close" aria-label="Close supplied logs" onClick={onClose}><X size={15} aria-hidden="true"/></button>}
    <MotionRegion open={open} id={id} animate={!side} duration={TASK_MOTION.branch} className="disclosure-branch-region">{children}</MotionRegion>
  </InPlacePopover>;
}

export function Disclosure({ element: { props }, children, bindings }: ComponentRenderProps) {
  const store = useStateStore(), action = useTaskAction(), active = useSecureArtifact()?.active !== false;
  const sharedLogInventory = useContext(SharedTraceLogs) === 'inventory';
  const title = String(props.title ?? props.label ?? '');
  const label = sharedLogInventory && title === 'Other logs' ? 'Supplied logs' : title;
  const navigation = useContext(QuestionNavigationFocus), questionKey = String(props.stateKey);
  const navigated = navigation?.keys.has(questionKey);
  const focused = !navigated || navigation?.activeKey === questionKey;
  const onTrail = !navigated || navigation?.trail.has(questionKey);
  const [local, setLocal] = useState(props.defaultOpen === true);
  const field = bindings?.value ?? statePath(props.stateKey);
  const value = store.get(field);
  const open = props.stateKey ? (value ?? props.defaultOpen) === true : local;
  const bound = typeof props.dataBinding === 'string';
  const source = bound ? disclosureData.safeParse(store.get(inputPath(String(props.dataBinding)))) : undefined;
  const data = source?.success ? source.data : undefined;
  const text = data?.answer ?? (typeof props.text === 'string' ? props.text : typeof props.content === 'string' ? props.content : '');
  const requested = useRef(false);
  const id = useId(), answerBody = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const visibleQuestion = Boolean(navigated && focused && open);
  const previousAnswer = useRef({ visibleQuestion, text });
  useLayoutEffect(() => {
    const previous = previousAnswer.current;
    previousAnswer.current = { visibleQuestion, text };
    if (!visibleQuestion || !previous.visibleQuestion || !text || previous.text === text) return;
    const motion = animateTask(answerBody.current, [{opacity:.86},{opacity:1}], 140);
    return () => motion?.cancel();
  }, [text, visibleQuestion]);
  const error = action.error || (data?.status === 'error' ? data.error || 'The answer could not be prepared. Try again.' : '') || (source && !source.success ? 'The connected answer is unavailable.' : '');
  const ready = data?.status === 'ready' || (!bound && Boolean(text));
  const pending = action.busy || data?.status === 'pending' || (requested.current && !ready && !error);
  const answerOpen = open && focused && (!sharedLogInventory || Boolean(text || pending || error));
  const request = (restoreRetryFocus = false) => {
    if (!active || !props.onOpenActionId || pending || ready) return;
    if (restoreRetryFocus && visibleQuestion) navigation?.focusSelectedQuestion();
    requested.current = true;
    void action.run(String(props.onOpenActionId), mapActionPayload(props, store.getSnapshot().values));
  };
  const setOpen = (next: boolean) => { if (props.stateKey) store.set(field, next); else setLocal(next); };
  const closeInventory = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }); };
  const toggle = () => {
    setOpen(!open);
    if (!open && !requested.current && !error) request();
  };
  const closeOnEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing ||
      event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || !open) return;
    const panel = event.currentTarget.querySelector(':scope > .latency-log-panel');
    if (!isInPlacePopoverOpen(panel)) return;
    event.preventDefault();
    event.stopPropagation();
    closeInventory();
  };
  const branch = <FollowupBranch pending={data?.followupsPending === true}>{children}</FollowupBranch>;
  useEffect(() => { if (open && onTrail && !requested.current && !error) request(); }, [open, onTrail, ready, pending, props.onOpenActionId, active]);
  return <div className="disclosure-node" hidden={!onTrail} onKeyDown={sharedLogInventory ? closeOnEscape : undefined} data-question-navigated={navigated || undefined} data-question-focused={navigated ? focused : undefined} data-answer-state={error ? 'error' : pending ? 'pending' : ready ? 'ready' : 'idle'}>
    <div className="disclosure">
      <button ref={trigger} type="button" className="disclosure-trigger" aria-expanded={open} aria-controls={`${id}-answer ${id}-branches`} onClick={toggle}><span className="disclosure-question-mark" aria-hidden="true"><svg viewBox="0 0 12 12" width="12" height="12">{Array.from({ length: 9 }, (_, index) => <rect key={index} x={index % 3 * 4} y={Math.floor(index / 3) * 4} width="3" height="3" rx=".45" opacity={.35 + index % 3 * .3} />)}</svg></span><span className="disclosure-question-title">{label}</span><ChevronDown size={14} className={open ? 'rotated' : ''} /></button>
      <MotionRegion open={answerOpen} id={`${id}-answer`} animate={!navigated}>
        <div className="disclosure-body" ref={answerBody}>
          {navigated ? <Markdown text={text} /> : <IncomingAnswer text={text} pending={pending} />}
          {pending && <span className={`disclosure-pending${text ? ' has-answer' : ''}`} role="status">{!text && <span className="disclosure-loading-mark" aria-hidden="true" />}<span className={navigated && !text ? undefined : 'sr-only'}>{text ? 'Updating answer…' : 'Preparing an answer…'}</span></span>}
          {error && <div className="disclosure-error" role="status"><span>{error}</span>{Boolean(props.onOpenActionId) && <button type="button" className="quiet" disabled={pending} onClick={event => request(event.currentTarget === event.currentTarget.ownerDocument.activeElement)}><RotateCcw size={12} />Try again</button>}</div>}
        </div>
      </MotionRegion>
    </div>
    {sharedLogInventory && !navigated ? <LogInventoryPanel label={label} id={`${id}-branches`} open={open} onClose={closeInventory}>{branch}</LogInventoryPanel> :
      <MotionRegion open={open && Boolean(onTrail)} id={`${id}-branches`} duration={TASK_MOTION.branch} className="disclosure-branch-region">{branch}</MotionRegion>}
  </div>;
}
