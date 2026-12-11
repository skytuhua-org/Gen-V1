import {useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type FocusEvent, type ReactNode, type RefObject} from 'react';
import {Activity, ArrowRightLeft, Box, Brain, Clock, CornerUpLeft, Cpu, FolderGit2, GitBranch, GitPullRequest, Server, Sparkles, Users, type LucideIcon} from 'lucide-react';
import {Popover} from '../../../../packages/ui-shell/Popover';
import {projectColor} from '../project-colors';
import {createThreadHoverCache, createThreadHoverDataController, type ThreadHoverCache, type ThreadHoverDataState, type ThreadHoverLoad} from './data';
import {hoverScopeKey, scopedThreadHoverFacts, type ThreadHoverFacts, type ThreadHoverScope} from './facts';
import {createThreadHoverInteraction} from './interaction';
import './thread-hover.css';

type ThreadHoverTriggerProps = ButtonHTMLAttributes<HTMLButtonElement> & {ref: RefObject<HTMLButtonElement | null>};
export interface ThreadHoverCardProps<Target = unknown> {
  facts: ThreadHoverFacts<Target>;
  loadFacts?: ThreadHoverLoad<Target>;
  cache?: ThreadHoverCache<Target>;
  /** Parent owns drag/menu/modal availability; no global inventory is consulted. */
  blocked?: boolean;
  projectColors?: Record<string, string>;
  onOpenPR?: (target: Target, owner: ThreadHoverScope) => void;
  /** Side of the trigger the card prefers; flips to the opposite side when space is short. */
  preferredSide?: 'above' | 'below' | 'left' | 'right';
  children: (trigger: ThreadHoverTriggerProps) => ReactNode;
}

const focusable = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]';
const controls = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>(focusable))
  .filter(node => node.tabIndex >= 0 && node.getClientRects().length && !node.closest('[inert], [hidden]'));

export function ThreadHoverCard<Target>({facts, loadFacts, cache: suppliedCache, blocked = false, projectColors, onOpenPR, preferredSide, children}: ThreadHoverCardProps<Target>) {
  const anchor = useRef<HTMLButtonElement>(null), content = useRef<HTMLDivElement>(null);
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const id = useId(), [open, setOpen] = useState(false), [present, setPresent] = useState(false), [height, setHeight] = useState(282);
  const [dragging, setDragging] = useState(false), [state, setState] = useState<ThreadHoverDataState<Target>>({status: 'idle'});
  const [localCache] = useState(createThreadHoverCache<Target>);
  const interaction = useMemo(() => createThreadHoverInteraction(setOpen), []);
  const controller = useMemo(() => loadFacts ? createThreadHoverDataController({load: loadFacts, cache: suppliedCache ?? localCache, onChange: setState}) : null, [loadFacts, suppliedCache, localCache]);
  const scopeKey = hoverScopeKey(facts.scope), visible = open && !blocked && !dragging;
  const available = useRef(!blocked && !dragging); available.current = !blocked && !dragging;

  useLayoutEffect(() => {interaction.setBlocked(blocked || dragging);}, [interaction, blocked, dragging]);
  useEffect(() => () => interaction.dispose(), [interaction]);
  useEffect(() => {
    const document = anchor.current?.ownerDocument;
    if (!document) return;
    const start = () => {interaction.setBlocked(true); setDragging(true);};
    const end = () => setDragging(false);
    document.addEventListener('dragstart', start, true); document.addEventListener('dragend', end, true); document.addEventListener('drop', end, true);
    return () => {document.removeEventListener('dragstart', start, true); document.removeEventListener('dragend', end, true); document.removeEventListener('drop', end, true);};
  }, [interaction]);
  useEffect(() => {
    if (!visible) return;
    const ownerDocument = anchor.current?.ownerDocument;
    if (!ownerDocument) return;
    // Pointer hover can open the card while focus stays elsewhere. Let the
    // focused control handle Escape first, and never move its focus.
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) { event.preventDefault(); event.stopPropagation(); interaction.dismiss(); }
    };
    ownerDocument.addEventListener('keydown', escape);
    return () => ownerDocument.removeEventListener('keydown', escape);
  }, [visible, interaction]);
  useEffect(() => {
    if (!visible || !controller) return;
    controller.activate(facts.scope);
    return () => controller.deactivate();
    // Scope identity, rather than a parent's newly allocated facts object, owns reads.
  }, [controller, visible, scopeKey]);
  useEffect(() => {
    if (!visible) return;
    const element = anchor.current;
    if (!element) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.target !== element) continue;
        const visibleArea = entry.intersectionRect.width * entry.intersectionRect.height;
        if (visibleArea === 0) {
          const active = element.ownerDocument.activeElement;
          if (active && content.current?.contains(active)) element.focus();
          interaction.dismiss();
        }
      }
    }, {root: null, rootMargin: '0px', threshold: [0]});
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible, interaction]);
  useEffect(() => {
    if (visible) {setPresent(true); return;}
    const timer = setTimeout(() => setPresent(false), 120);
    return () => clearTimeout(timer);
  }, [visible]);

  const current = state.status !== 'idle' && hoverScopeKey(state.scope) === scopeKey ? state : null;
  const details = scopedThreadHoverFacts(current?.status === 'ready' ? {...facts, ...current.facts, scope: facts.scope, title: facts.title} : facts);
  const loading = Boolean(controller && (!current || current.status === 'loading'));
  const error = current?.status === 'error';

  useLayoutEffect(() => {
    if (!visible || !body) return;
    const element = body;
    const measure = () => setHeight(element.offsetHeight + 26);
    measure(); const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, [visible, body]);

  const within = (target: EventTarget | null) => Boolean(target && (anchor.current?.contains(target as Node) || content.current?.contains(target as Node)));
  const blur = (event: FocusEvent) => {if (!within(event.relatedTarget)) interaction.focus(false);};
  const canOpen = () => available.current && !anchor.current?.disabled && !anchor.current?.closest('[role="menu"], [role="listbox"]');
  const dismiss = () => interaction.dismiss();
  const enterCard = () => {
    const element = content.current;
    if (element) (controls(element)[0] ?? element).focus();
  };
  const rows: [string, LucideIcon, ReactNode][] = [
    ['Machine', Server, details.machine], ['Environment', Box, details.environment], ['Working copy', FolderGit2, details.workingCopy], ['Branch', GitBranch, details.branch],
    ['Runtime', Cpu, details.runtime], ['Model', Sparkles, details.model], ['Reasoning', Brain, details.reasoning], ['Activity', Activity, details.activity],
    ['Last activity', Clock, details.lastActivity && <time dateTime={details.lastActivity.at}>{details.lastActivity.label}</time>],
    ['Source / handoff', ArrowRightLeft, details.sourceHandoff], ['Parent', CornerUpLeft, details.parent && (details.parent.title ? <span title={details.parent.threadId}>{details.parent.title}</span> : details.parent.threadId)],
    ['Subagents', Users, details.childCount !== undefined && Number.isSafeInteger(details.childCount) && details.childCount > 0 ? String(details.childCount) : undefined],
  ];
  const knownRows = rows.filter(([, , value]) => value !== undefined && value !== null && value !== '');

  return <>
    {children({ref: anchor, 'aria-haspopup': 'dialog', 'aria-expanded': visible, 'aria-controls': visible ? id : undefined,
      onPointerEnter: event => {if (event.pointerType !== 'touch' && canOpen()) interaction.pointerEnter('trigger');},
      onPointerLeave: () => interaction.pointerLeave('trigger'),
      onPointerDown: dismiss,
      onContextMenu: dismiss,
      onFocus: event => {
        if (!canOpen()) return;
        const trigger = event.currentTarget;
        // Chromium applies :focus-visible after the focus event; inspect it once
        // style is current so keyboard focus cannot miss the entry while mouse focus stays closed.
        requestAnimationFrame(() => {
          if (trigger.isConnected && trigger.ownerDocument.activeElement === trigger && trigger.matches(':focus-visible') && canOpen()) interaction.focus(true);
        });
      },
      onBlur: blur,
      onKeyDown: event => {
        if (!visible || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {event.preventDefault(); event.stopPropagation(); dismiss();}
        else if ((event.key === 'Tab' && !event.shiftKey) || event.key === 'ArrowDown') {event.preventDefault(); enterCard();}
      },
    })}
    <Popover anchor={anchor} contentRef={content} open={visible} present={visible || present} width={320} height={height} align="start" preferredSide={preferredSide ?? 'below'}
      id={id} className="thread-hover-card" role="dialog" aria-modal="false" aria-label={`Thread details: ${details.title}`} tabIndex={-1}
      onDismiss={dismiss} onPointerEnter={() => interaction.pointerEnter('card')} onPointerLeave={() => interaction.pointerLeave('card')}
      onFocus={() => interaction.focus(true)} onBlur={blur}
      onKeyDown={event => {
        if (event.key !== 'Tab' || event.nativeEvent.isComposing || !content.current) return;
        const items = controls(content.current), active = content.current.ownerDocument.activeElement;
        if (event.shiftKey && (active === items[0] || active === content.current)) {event.preventDefault(); anchor.current?.focus();}
        else if (!event.shiftKey && (active === items.at(-1) || !items.length)) {
          const next = controls(content.current.ownerDocument.body).find(node => !content.current?.contains(node) && anchor.current &&
            Boolean(anchor.current.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
          dismiss(); if (next) {event.preventDefault(); next.focus();}
        }
      }}>
      <div ref={setBody} className="thread-hover-body">
        <h2 className="thread-hover-title">{details.title}</h2>
        {details.project?.name && <div className="thread-hover-project">
          <span className={details.project.monogram ? 'thread-hover-monogram' : 'thread-hover-dot'} aria-hidden="true"
            style={{'--project-color': projectColor(details.scope.authority, details.scope.projectId ?? undefined, projectColors)} as CSSProperties}>{details.project.monogram}</span>
          <span className="thread-hover-project-name">{details.project.name}</span>
        </div>}
        {knownRows.length > 0 && <dl className="thread-hover-facts">{knownRows.map(([label, Icon, value]) => <div className="thread-hover-fact" key={label}>
          <dt title={label}><Icon size={14} aria-hidden="true"/><span className="sr-only">{label}</span></dt>
          <dd title={typeof value === 'string' ? value : undefined}>{value}</dd>
        </div>)}</dl>}
        {details.pullRequests && details.pullRequests.length > 0 && <ul className="thread-hover-prs" aria-label="Linked pull requests">
          {details.pullRequests.map(pr => <li key={pr.id}>
            {onOpenPR ? <button type="button" className="thread-hover-pr" aria-label={`Open PR ${pr.label}`} title={pr.label} onClick={() => onOpenPR(pr.target, details.scope)}>
              <GitPullRequest size={14} aria-hidden="true"/><span className="thread-hover-pr-title">{pr.label}</span>
              {(pr.state || pr.checks) && <span className="thread-hover-pr-status">{[pr.state, pr.checks].filter(Boolean).join(' · ')}</span>}
            </button> : <div className="thread-hover-pr" title={pr.label}><GitPullRequest size={14} aria-hidden="true"/>
              <span className="thread-hover-pr-title">{pr.label}</span>
              {(pr.state || pr.checks) && <span className="thread-hover-pr-status">{[pr.state, pr.checks].filter(Boolean).join(' · ')}</span>}</div>}
          </li>)}
        </ul>}
        {details.pullRequestError && <div className="thread-hover-error"><p className="thread-hover-message" role="status">{details.pullRequestError}</p><button type="button" onClick={() => controller?.activate(facts.scope)}>Retry pull requests</button></div>}
        {loading && <p className="thread-hover-message" role="status">Loading details…</p>}
        {error && <div className="thread-hover-error"><p className="thread-hover-message" role="status">Details unavailable.</p><button type="button" onClick={() => controller?.activate(facts.scope)}>Retry</button></div>}
        {!loading && !error && !knownRows.length && !details.pullRequests?.length && <p className="thread-hover-message">No additional details.</p>}
      </div>
    </Popover>
  </>;
}
