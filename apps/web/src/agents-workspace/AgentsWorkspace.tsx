import {Fragment, createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode} from 'react';
import {ArrowUp, Bot, ChevronDown, ChevronRight, ExternalLink, Search, Slash, SlidersHorizontal, Square, X} from 'lucide-react';
import {Select} from '../../../../packages/ui-shell/Select';
import {isComposing} from '../../../../packages/ui-shell/list-navigation';
import {agentStatuses, type AgentStatus, type AgentSummary} from '../../../../packages/contracts/agent-inventory';
import {useDesktop, useDetachedSurface, usePendingSurface} from '../desktop-context';
import {ComposerView} from '../ComposerView';
import {ComposerCommands,ComposerSkillBindings,type ComposerCommandsHandle} from '../ComposerCommands';
import {PastedTextChip} from '../PastedText';
import {insertDraftText} from '../saved-drafts';
import {command} from '../api';
import {LoadingState} from '../LoadingState';
import {AgentsSkeleton, ConversationSkeleton} from '../ViewSkeletons';
import {Markdown} from '../Markdown';
import {projectColor} from '../project-colors';
import {groupAgents, type AgentNode, type AgentsWorkspaceController, type ProjectRow} from './controller';
import type {SharedAgentComposers} from './composer';
import {AgentWorkPanel} from './AgentWorkPanel';
import {agentProjectCatalog} from './project-catalog';
import './agents-workspace.css';
import {ErrorState} from '../../../../packages/ui-shell/Feedback';
import {plainSummary} from '../plain-summary';

export interface AgentsWorkspaceProps {
 controller: AgentsWorkspaceController;
 composers: SharedAgentComposers;
 onOpenConversation(threadId: string, intent?: 'model'): void;
 preferences?: {density?: 'compact' | 'comfortable'; projectColors?: Record<string, string>; composerSpellcheck?: boolean};
 projects?: readonly {id: string; name: string}[];
 hasConversations?: boolean;
 /** Same path as the sidebar New thread action; the zero-agent hero hides its action without it. */
 onNewConversation?: () => void;
 /** Label of the new-thread keybinding for the hero subline. */
 newThreadShortcut?: string;
}
const Visibility = createContext<(id: string, visible: boolean) => void>(() => {});
const statusLabel = (value: AgentStatus) => value.replaceAll('_', ' ');
/** Column count for the agent grid at a given content width: four >= 1080, two 768–1079, one below 768. */
const columnsForWidth = (width: number): 1 | 2 | 4 => width >= 1080 ? 4 : width >= 768 ? 2 : 1;

/** Personal-only leaf: the outer host selects compact bootstrap before mounting any legacy App. */
export function AgentsWorkspace({controller, composers, onOpenConversation, preferences, projects = [], hasConversations: _hasConversations, onNewConversation, newThreadShortcut = 'Ctrl+Shift+O'}: AgentsWorkspaceProps) {
 const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot), [searchOpen, setSearchOpen] = useState(Boolean(state.scope.text)), [text, setText] = useState(state.scope.text ?? '');
 const rows = useMemo(() => groupAgents(state.agents), [state.agents]);
 const catalog = useMemo(() => agentProjectCatalog(projects, state.agents), [projects, state.agents]);
 const viewport = useRef<HTMLDivElement>(null), toolbar = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null), latestScope = useRef(state.scope); latestScope.current = state.scope;
 const pushed = useRef(state.scope.text ?? undefined);
 const visible = useMemo(() => {
  const ids = new Set<string>(); let frame = 0;
  return {set: (id: string, value: boolean) => {if (value) ids.add(id); else ids.delete(id); cancelAnimationFrame(frame); frame = requestAnimationFrame(() => controller.setVisible([...ids]));}, dispose: () => {cancelAnimationFrame(frame); controller.setVisible([]);}};
 }, [controller]);
 useEffect(() => () => visible.dispose(), [visible]);
 useEffect(() => {
  if (text === (latestScope.current.text ?? '')) return;
  const timer = setTimeout(() => {const next = text.trim().slice(0, 200) || undefined; pushed.current = next; void controller.setScope({...latestScope.current, text: next});}, 200);
  return () => clearTimeout(timer);
 }, [text, controller]);
 // AUD-13: adopt controller-side scope text (external setScope) unless the search box holds an active edit.
 useEffect(() => {
  if ((state.scope.text ?? '') === (pushed.current ?? '') || document.activeElement === search.current) return;
  pushed.current = state.scope.text ?? undefined;
  setText(state.scope.text ?? '');
 }, [state.scope.text]);
 useEffect(() => {const external = controller.getSnapshot().scope.text ?? undefined; pushed.current = external; setText(external ?? '');}, [controller]);
 useLayoutEffect(() => {if (viewport.current) viewport.current.scrollTop = controller.view('$workspace').top;}, [controller]);
 const clearFilters = () => {
  pushed.current = undefined;
  setText('');
  toolbar.current?.querySelector<HTMLElement>('[aria-label="Project filter"]')?.focus({preventScroll: true});
  void controller.setScope({});
 };
 return <Visibility.Provider value={visible.set}><section className="agents-workspace" aria-label="Agent workspace" data-density={preferences?.density ?? 'comfortable'}>
  <div className="agents-toolbar" role="toolbar" aria-label="Agent filters" ref={toolbar}>
   <Select aria-label="Project filter" value={state.scope.projectId === undefined ? '$all' : state.scope.projectId === null ? '$none' : state.scope.projectId} options={[{value: '$all', label: 'All projects'}, ...[...catalog].map(([value, label]) => ({value, label})), {value: '$none', label: 'No project'}]} onValueChange={value => {void controller.setScope({...state.scope, projectId: value === '$all' ? undefined : value === '$none' ? null : value});}}/>
   <Select aria-label="Status filter" value={state.scope.statuses?.[0] ?? '$all'} options={[{value: '$all', label: 'All statuses'}, ...agentStatuses.map(value => ({value, label: statusLabel(value)}))]} onValueChange={value => {void controller.setScope({...state.scope, statuses: value === '$all' ? undefined : [value as AgentStatus]});}}/>
   <button type="button" className="agents-icon" aria-label={searchOpen ? 'Close agent search' : 'Search agents'} aria-expanded={searchOpen} onClick={() => {setSearchOpen(!searchOpen); if (searchOpen) setText(''); else requestAnimationFrame(() => search.current?.focus());}}>{searchOpen ? <X size={16}/> : <Search size={16}/>}</button>
   {searchOpen && <input ref={search} type="search" aria-label="Filter agents" placeholder="Find agent…" maxLength={200} value={text} onChange={event => setText(event.target.value)}/>}
   <span className="agents-connectivity" role="status" data-connected={state.connected} title={state.pending ? 'Connecting to the agent service' : state.connected ? 'Connected to the agent service' : 'Reconnecting to the agent service'}><span className="agents-connectivity-dot" aria-hidden="true"/>{state.pending ? '' : state.connected ? 'Live' : 'Reconnecting…'}</span>
  </div>
  {state.error && <ErrorState className="agents-error" message={state.error} retryLabel="Retry connection" onRetry={() => {void controller.start();}} />}
  <div className="agents-projects" ref={viewport} onScroll={event => controller.setView('$workspace', {top: event.currentTarget.scrollTop})}>
   <LoadingState pending={state.pending} hasContent={Boolean(state.scopeKey) || rows.length > 0} label="Loading agents…" skeleton={<AgentsSkeleton/>}>
   {Boolean(state.scopeKey) && !rows.length && <AgentsEmptyState filtered={Boolean(state.scope.text || state.scope.statuses || state.scope.projectId !== undefined)} onClear={clearFilters} onNewConversation={onNewConversation} newThreadShortcut={newThreadShortcut}/>}
   {rows.map(row => <Project key={row.id ?? '$none'} row={row} controller={controller} composers={composers} onOpenConversation={onOpenConversation} preferences={preferences}/>)}
   </LoadingState>
  </div>
 </section></Visibility.Provider>;
}

function AgentsEmptyState({filtered, onClear, onNewConversation, newThreadShortcut}: {filtered: boolean; onClear: () => void; onNewConversation?: () => void; newThreadShortcut: string}) {
 if (filtered) return <div className="agents-empty-filtered" role="region" aria-label="No matching agents"><Bot size={20} aria-hidden="true"/><span>No agents match these filters.</span><button type="button" className="agents-empty-clear" onClick={onClear}>Clear filters</button></div>;
 return <div className="agents-empty-state" role="region" aria-label="No active agents">
  <div className="agents-empty-tile" aria-hidden="true"><Bot size={23} strokeWidth={1.4}/></div>
  <h2>No active agents</h2>
  <p>Agents appear here once a conversation starts working. Start one from the sidebar or press {newThreadShortcut}.</p>
  {onNewConversation && <div className="agents-empty-actions"><button type="button" onClick={onNewConversation}>New conversation</button></div>}
 </div>;
}

function VirtualSlot({children, className, label}: {children: ReactNode; className: string; label: string}) {
 const ref = useRef<HTMLDivElement>(null), [near, setNear] = useState(false), [held, setHeld] = useState(false);
 useEffect(() => {
  const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {rootMargin: '200px'});
  if (ref.current) observer.observe(ref.current); return () => observer.disconnect();
 }, []);
 const mounted = near || held;
 useLayoutEffect(() => {
  const slot = ref.current;
  // Arrow navigation and the reveal control can focus the stable slot before its card mounts.
  if (mounted && slot && slot.ownerDocument.activeElement === slot) {
   slot.querySelector<HTMLElement>(':scope > .agents-agent')?.focus({preventScroll: true});
  }
 }, [mounted]);
 const reveal = () => {ref.current?.focus(); setHeld(true);};
 return <div ref={ref} tabIndex={-1} className={className} onFocusCapture={() => setHeld(true)} onBlurCapture={event => {if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHeld(false);}}>
  {mounted ? children : <button type="button" className="agents-virtual-reveal" onFocus={reveal} onClick={reveal}>Show {label}</button>}
 </div>;
}
function Project({row, controller, ...props}: {row: ProjectRow} & Omit<AgentsWorkspaceProps, 'projects'>) {
 const color = projectColor({kind: 'local'}, row.id ?? undefined, props.preferences?.projectColors);
 const count = (nodes: AgentNode[]): number => nodes.reduce((total, node) => total + Number(node.agent.status === 'working') + count(node.children), 0);
 const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
  if (isComposing(event) || event.altKey || event.metaKey || event.ctrlKey) return;
  const key = event.key;
  if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'ArrowUp' && key !== 'ArrowDown') return;
  const target = event.target as HTMLElement;
  if (target.closest('.agents-transcript, textarea, input, select')) return;
  const slots = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(':scope > .agents-grid-slot'));
  const current = slots.findIndex(slot => slot === target || slot.contains(target));
  const columns = columnsForWidth(event.currentTarget.clientWidth);
  const step = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : key === 'ArrowDown' ? columns : -columns;
  const next = current < 0 ? (step > 0 ? 0 : slots.length - 1) : current + step;
  if (next < 0 || next >= slots.length) return;
  event.preventDefault();
  const destination = slots[next].querySelector<HTMLElement>('.agents-agent') ?? slots[next];
  destination.focus();
  destination.scrollIntoView({block: 'nearest'});
 };
 return <section className="agents-project" role="region" aria-label={`Project ${row.name}`}>
  <header className="agents-project-header"><span className="agents-project-mark" style={{'--project-color': color} as CSSProperties} aria-hidden="true">{row.name.slice(0, 1).toUpperCase()}</span><h2>{row.name}</h2><span>{count(row.parents)} working</span></header>
  <div className="agents-project-slot">
   <div className="agents-agent-grid" role="region" aria-label={`${row.name} agents`} tabIndex={0} onKeyDown={navigate}>
    {row.parents.map(node => <VirtualSlot className="agents-grid-slot" key={node.agent.agentId} label={node.agent.title}><Agent node={node} controller={controller} {...props}/></VirtualSlot>)}
   </div>
  </div>
 </section>;
}
function Agent({node, controller, composers, onOpenConversation, preferences}: {node: AgentNode} & Omit<AgentsWorkspaceProps, 'projects'>) {
 const {agent, children} = node;
 useSyncExternalStore(controller.subscribe, controller.getSnapshot);
 const view = controller.view(agent.agentId), child = Boolean(agent.parentId), groupId = useId();
 const toggle = () => controller.setView(agent.agentId, {collapsed: !view.collapsed}, true);
 return <section className={`agents-agent${child ? ' agents-child' : ''}`} tabIndex={-1} role="group" aria-label={`Agent ${agent.title}`} data-agent-id={agent.agentId}>

  <header className="agents-agent-header"><div className="agents-agent-title"><h3>{agent.title}</h3><span className="agents-agent-state" data-state={agent.status}>{statusLabel(agent.status)}</span></div>
   {!child && agent.threadId && <AgentWorkPanel threadId={agent.threadId}/>}
   {!child && agent.threadId && <button type="button" className="agents-icon" aria-label={`Open conversation ${agent.title}`} onClick={() => onOpenConversation(agent.threadId!)}><ExternalLink size={13}/></button>}
  </header>
  <div className="agents-activity">{agent.modelId && <span className="agents-model">{agent.modelId}</span>}<p>{plainSummary(agent.currentAction || (agent.status === 'completed' ? 'Work completed' : statusLabel(agent.status)))}</p>{agent.reportedPercent !== null && <progress max={100} value={agent.reportedPercent} aria-label={`${agent.title} progress`}/>}</div>
  {agent.threadId ? <Transcript agent={agent} controller={controller}/> : <p className="agents-empty">Transcript unavailable.</p>}
  {composers.supports(agent) ? <InlineComposer agent={agent} composers={composers} controller={controller} onOpenConversation={onOpenConversation} preferences={preferences}/> : child && <p className="agents-readonly">{agent.status === 'working' ? 'Follow-up unavailable' : 'Read-only'}</p>}
  {Boolean(children.length) && <div className="agents-children"><button type="button" className="agents-disclosure" aria-expanded={!view.collapsed} aria-controls={groupId} onClick={toggle}>{view.collapsed ? <ChevronRight size={15}/> : <ChevronDown size={15}/>}Subagents · {children.length}</button><div id={groupId} hidden={view.collapsed}>{children.map(child => <Agent key={child.agent.agentId} node={child} controller={controller} composers={composers} onOpenConversation={onOpenConversation} preferences={preferences}/>)}</div></div>}
 </section>;
}
function Transcript({agent, controller}: {agent: AgentSummary; controller: AgentsWorkspaceController}) {
 useSyncExternalStore(controller.subscribe, controller.getSnapshot);
 const state = controller.transcript(agent.agentId), view = controller.view(agent.agentId), setVisible = useContext(Visibility), log = useRef<HTMLDivElement>(null), previous = useRef({height: 0, first: '', initialized: false});
 useEffect(() => {
  const observer = new IntersectionObserver(([entry]) => setVisible(agent.agentId, entry.isIntersecting), {rootMargin: '80px'});
  if (log.current) observer.observe(log.current);
  return () => {observer.disconnect(); setVisible(agent.agentId, false);};
 }, [agent.agentId, setVisible]);
 useLayoutEffect(() => {
  const element = log.current; if (!element || !state.loaded) return;
  const old = previous.current, first = state.messages[0]?.id ?? '';
  const anchor = view.anchorId && [...element.querySelectorAll<HTMLElement>('[data-message-id]')].find(node => node.dataset.messageId === view.anchorId);
  if (view.atEnd) element.scrollTop = element.scrollHeight;
  else if (anchor && view.anchorOffset !== undefined) element.scrollTop += anchor.getBoundingClientRect().top - element.getBoundingClientRect().top - view.anchorOffset;
  else if (!old.initialized) element.scrollTop = view.top;
  else if (old.first !== first) element.scrollTop = view.top + element.scrollHeight - old.height;
  previous.current = {height: element.scrollHeight, first, initialized: true};
  controller.setView(agent.agentId, {top: element.scrollTop});
 }, [state.messages, state.loaded, controller, agent.agentId, view.atEnd]);
 return <div className="agents-transcript-wrap"><div className="agents-transcript" role="log" aria-label={`${agent.title} messages`} aria-live="off" tabIndex={0} ref={log} onFocus={() => controller.setView(agent.agentId, {focus: 'transcript'})} onScroll={event => {
  const element = event.currentTarget, atEnd = element.scrollHeight - element.clientHeight - element.scrollTop < 24;
  const top = element.getBoundingClientRect().top, anchor = [...element.querySelectorAll<HTMLElement>('[data-message-id]')].find(node => node.getBoundingClientRect().bottom > top);
  controller.setView(agent.agentId, {top: element.scrollTop, atEnd, anchorId: anchor?.dataset.messageId, anchorOffset: anchor ? anchor.getBoundingClientRect().top - top : undefined, ...(atEnd ? {unread: false} : {})});
 }}>
  {state.cursor && <button type="button" className="agents-earlier" disabled={state.pending} onClick={() => {void controller.loadEarlier(agent.agentId);}}>Load earlier messages</button>}
  <LoadingState pending={state.pending && !state.error} hasContent={state.loaded} label="Loading messages…" skeleton={<ConversationSkeleton/>}>
  {!state.loaded && !state.error && <p className="agents-transcript-empty">Messages load as they come into view.</p>}
  {state.loaded && !state.messages.length && <p className="agents-transcript-empty">No messages yet.</p>}
  {state.messages.map(message => <Fragment key={message.id}>{state.gaps.some(gap => gap.beforeId === message.id) && <button type="button" className="agents-earlier" disabled={state.pending} onClick={() => {void controller.loadEarlier(agent.agentId, message.id);}}>Load missing messages</button>}<article className={`agents-message agents-message-${message.role}`} data-message-id={message.id}><span className="agents-message-role">{message.role}</span><div className="agents-message-body">{message.content.trim() ? <Markdown text={message.content}/> : <p className="agents-message-empty">Shared a result card. Open the conversation to view.</p>}</div></article></Fragment>)}
  </LoadingState>
  {state.error && <ErrorState className="agents-error" message={state.error} retryLabel="Retry history" onRetry={() => {void controller.retryHistory(agent.agentId);}} />}
 </div>{view.unread && <button type="button" className="agents-new-output" onClick={() => {controller.setView(agent.agentId, {atEnd: true, unread: false}, true); log.current?.scrollTo({top: log.current.scrollHeight});}}>New output</button>}</div>;
}
function InlineComposer({agent, composers, controller,onOpenConversation, preferences}: {agent: AgentSummary; composers: SharedAgentComposers; controller: AgentsWorkspaceController;onOpenConversation:AgentsWorkspaceProps['onOpenConversation']; preferences?: AgentsWorkspaceProps['preferences']}) {
 const state = useSyncExternalStore(listener => composers.subscribe(agent, listener), () => composers.getSnapshot(agent)), input = useRef<HTMLTextAreaElement>(null), commands=useRef<ComposerCommandsHandle>(null);
 useEffect(() => {void composers.prepare(agent);}, [composers, agent.threadId, agent.agentId, agent.revision]);
 const desktop = useDesktop(), surface = agent.threadId ? {kind: 'thread' as const, threadId: agent.threadId} : null;
 const detached = useDetachedSurface(surface), pending = usePendingSurface(surface), held = Boolean(detached || pending || desktop?.closing);
 const currentHeld = useRef(held); currentHeld.current = held;
 const modeOwner = useRef({held, revision: 0, active: true});
 if (modeOwner.current.held !== held) modeOwner.current = {...modeOwner.current, held, revision: modeOwner.current.revision + 1};
 useEffect(() => {modeOwner.current.active = true; return () => {modeOwner.current.active = false; modeOwner.current.revision++;};}, []);
 const send = () => {if (!currentHeld.current) void composers.submit(agent);};
 const insertPasteText = (text: string) => {const area = input.current; const result = insertDraftText(area?.value ?? state.draft, text, area?.selectionStart ?? 0); void composers.edit(agent, result.text); requestAnimationFrame(() => {area?.focus(); area?.setSelectionRange(result.caret, result.caret);});};
 const [mode, setMode] = useState<'build' | 'plan'>(agent.mode ?? 'build');
 useEffect(() => {if (agent.mode) setMode(agent.mode);}, [agent.mode]);
 const toggleMode = () => {
  if (held || agent.status === 'working' || !agent.threadId) return;
  const next = mode === 'plan' ? 'build' : 'plan';
  const revision = modeOwner.current.revision, owner = desktop ? desktop.ownership(surface) : 0;
  setMode(next);
  void command('thread.mode', {mode: next}, agent.threadId, undefined, () => modeOwner.current.active && !currentHeld.current && modeOwner.current.revision === revision && owner !== undefined && (!desktop || desktop.ownership(surface) === owner)).catch(() => {setMode(mode);});
 };
 const openCommands = () => {
  if (held || !state.ready) return;
  const hasTrailingToken = /(?:^|\s)\/[^\s/\\]*$/u.test(state.draft);
  const next = hasTrailingToken ? state.draft : !state.draft || /\s$/u.test(state.draft) ? `${state.draft}/` : `${state.draft} /`;
  if (next !== state.draft) void composers.edit(agent, next);
  requestAnimationFrame(() => {
   const el = input.current;
   if (!el) return;
   el.focus();
   el.setSelectionRange(next.length, next.length);
  });
 };
 return <><div inert={held}><ComposerView className="agents-composer" onSubmit={event => {event.preventDefault(); send();}}>
  <textarea ref={input} aria-label={`Message to ${agent.title}`} spellCheck={preferences?.composerSpellcheck === true} placeholder={agent.parentId ? 'Follow up…' : 'Ask anything…'} rows={1} value={state.draft} disabled={held || !state.ready} onFocus={() => controller.setView(agent.agentId, {focus: 'composer'})} onChange={event => {void composers.edit(agent, event.target.value);}} onKeyDown={event => {if(commands.current?.keyDown(event))return;if (isComposing(event) || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return; if (event.key === 'Enter') {event.preventDefault(); send();}}}/>
  {Boolean(state.pastes?.length) && <div className="pasted-text-chips" role="group" aria-label="Pasted texts">{state.pastes!.map(paste => <PastedTextChip key={paste.id} paste={paste} disabled={held || state.busy || !state.ready} onEdit={text => composers.editPaste(agent, paste.id, text)} onRemove={() => composers.removePaste(agent, paste.id)} onInsert={text=>{insertPasteText(text);void composers.removePaste(agent,paste.id);}}/>)}</div>}

  {!agent.parentId&&<><ComposerSkillBindings bindings={state.skills??[]} retry={state.retry} disabled={held} onRemove={id=>{void composers.removeSkill(agent,id).catch(()=>{});}}/><ComposerCommands ref={commands} input={input} draft={state.draft} threadId={agent.threadId??undefined} projectId={agent.projectId??undefined} mode={mode} disabled={held||!state.ready||state.busy||state.stopping} onDraft={text=>{void composers.edit(agent,text);}} onModel={()=>{if(agent.threadId)onOpenConversation(agent.threadId,'model');}} onMode={async next=>{if(agent.status==='working')throw Error('Wait for the active run to finish to change mode.');const revision=modeOwner.current.revision,owner=desktop?desktop.ownership(surface):0;if(agent.threadId)await command('thread.mode',{mode:next},agent.threadId,undefined,()=>modeOwner.current.active&&!currentHeld.current&&modeOwner.current.revision===revision&&owner!==undefined&&(!desktop||desktop.ownership(surface)===owner));setMode(next);}} skills={state.skills??[]} onSkill={(_entry,binding)=>composers.addSkill(agent,binding)}/></>}
  <div className="agents-composer-actions">
   {!agent.parentId && <div className="agents-composer-tools">
    <button type="button" className="agents-composer-tool" aria-label={`Commands for ${agent.title}`} title="Commands and skills (/)" disabled={held || !state.ready} onClick={openCommands}><Slash size={12}/></button>
    {agent.threadId && <button type="button" className="agents-composer-pill" title="Choose model" disabled={held} onClick={() => onOpenConversation(agent.threadId!, 'model')}><SlidersHorizontal size={11}/><span>{state.modelId || agent.modelId || 'Model'}</span></button>}
    {agent.threadId && <button type="button" className="agents-composer-pill" aria-pressed={mode === 'plan'} title={mode === 'plan' ? 'Switch to Build' : 'Switch to Plan'} disabled={held || agent.status === 'working'} onClick={toggleMode}><span>{mode === 'plan' ? 'Plan' : 'Build'}</span></button>}
   </div>}
   <span className="agents-composer-status" role="status">{state.ticket ? `${state.ticket.status.replaceAll('_', ' ')}${state.ticket.error ? ': ' + state.ticket.error : ''}` : state.busy ? 'Sending…' : ''}</span>
   {!agent.parentId && agent.status === 'working' && <button type="button" className="agents-composer-stop" aria-label={`Stop ${agent.title}`} title={state.stopping ? 'Stopping…' : 'Stop'} disabled={held || state.stopping} onClick={() => {if (!currentHeld.current) void composers.stop(agent);}}><Square size={11}/></button>}
   <button type="submit" className="agents-composer-send" aria-label={`${state.retry ? 'Retry send to' : 'Send to'} ${agent.title}`} title={state.retry ? 'Retry send' : 'Send'} disabled={held || !composers.canSend(agent) || !state.retry && !state.draft.trim() && !(state.pastes?.length ?? 0)}><ArrowUp size={13}/></button>
  </div>
  {!agent.parentId && !(state.modelId || agent.modelId) && <p className="agents-readonly">Choose a model in this conversation to send.</p>}
  {state.error && <ErrorState className="agents-error" message={state.error} />}
 </ComposerView></div>{detached ? <button type="button" onClick={() => {void desktop?.bridge.focus(detached.id).catch(() => {});}}>Focus existing window</button> : pending && <p role="status">Opening conversation window…</p>}</>;
}
