import {SecureArtifactProvider} from './secure-artifact-context';
import {ArtifactDiffPrefs, ArtifactInline} from './task-context';
import {getPreferences} from '../../../packages/contracts/preferences';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { StateProvider } from '@json-render/react';
import {ArtifactPresentation} from './ArtifactPresentation';
import { Archive, CircleDot, Code2, LoaderCircle, MoreHorizontal, PanelRightOpen, Pin, TriangleAlert, X } from 'lucide-react';
import { validateSchema } from './schema-validator';
import type { ArtifactRecord, Snapshot, UserStateRecord } from '../../../packages/contracts';
import { ApiError, command } from './api';
import { useArtifactState } from './artifact-state';
import { createArtifactInputResolver } from './artifact-inputs';
import { ArtifactActions, ArtifactTitle } from './registry';
import { Widget, type WidgetHandle } from './Widget';
import { useWorkspace } from './workspace-context';
import { DocumentEvidenceProvider } from './document-evidence';
import { animateTask } from './task-motion';
import { readMotionPolicy } from './motion-policy';
import { PendingStatus } from './LoadingState';
import {SurfaceBoundary} from './SurfaceBoundary';
import {useDesktop,useDesktopCloseGuard,useDetachedSurface,usePendingSurface} from './desktop-context';
import {journalFlush} from './journal';
import {errorMessage} from '../../../packages/ui-shell/format-utils';
import {ActionMenu, type ActionMenuItem} from '../../../packages/ui-shell/ActionMenu';

export function ArtifactUndoRow({ artifact, focusUndo, refresh, onRestored, onExpired, announce }: { artifact: ArtifactRecord; focusUndo: boolean; refresh: (snapshot?: Snapshot) => Promise<void>; onRestored: (artifactId: string) => void; onExpired: (artifactId: string) => void; announce: (text: string) => void }) {
 const row = useRef<HTMLDivElement>(null), undo = useRef<HTMLButtonElement>(null), expired = useRef(false);
 const [leaving, setLeaving] = useState(false), [pending, setPending] = useState(false), [failure, setFailure] = useState<'retry' | 'missing' | ''>('');
 const finish = () => { if (!expired.current) { expired.current = true; onExpired(artifact.id); } };
 useLayoutEffect(() => {
  const animation = animateTask(row.current, [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }], 160);
  if (focusUndo) undo.current?.focus({ preventScroll: true });
  return () => animation?.cancel();
 }, []);
 useEffect(() => {
  const exitTimer = window.setTimeout(() => setLeaving(true), 8000);
  return () => window.clearTimeout(exitTimer);
 }, []);
 useEffect(() => {
  if (!leaving) return;
  const policy = readMotionPolicy(), duration = policy === 'off' ? 0 : policy === 'reduced' ? 1 : 140;
  const removeTimer = window.setTimeout(finish, duration);
  return () => window.clearTimeout(removeTimer);
 }, [leaving]);
 const restore = async () => {
  if (pending || leaving) return;
  setPending(true); setFailure('');
  try {
   await command('artifact.restore', { artifactId: artifact.id }, artifact.threadId);
   await refresh();
   announce(`${artifact.title} restored.`);
   onRestored(artifact.id);
  } catch (error) {
   await refresh().catch(() => {});
   if (error instanceof ApiError && error.code === 'INVALID_INPUT') { onRestored(artifact.id); return; }
   setFailure(error instanceof ApiError && error.code === 'NOT_FOUND' ? 'missing' : 'retry');
  } finally { setPending(false); }
 };
 return <div ref={row} className={`artifact-undo artifact-width-${artifact.presentation?.width ?? 'standard'}`} role="status" aria-live="polite" data-leaving={leaving || undefined} data-artifact-undo={artifact.id}>
  <Archive size={14} aria-hidden="true" />
  <span className="artifact-undo-message">{artifact.title} archived.</span>
  {failure && <span className="artifact-undo-error" role="alert">{failure === 'missing' ? 'The artifact is no longer available.' : 'The artifact could not be restored. Try again.'}</span>}
  {failure !== 'missing' && <button ref={undo} className="artifact-undo-button" disabled={pending || leaving} aria-label={failure ? 'Retry' : `Undo archiving ${artifact.title}`} onClick={() => void restore()}>{pending ? 'Restoring…' : failure ? 'Retry' : 'Undo'}</button>}
 </div>;
}

export function Artifact({ artifact: incoming, snapshot, theme, refresh, onDirtyWidget, active = true, suspended = false, embedded = false, onArchived }: { artifact: ArtifactRecord; snapshot: Snapshot; theme: 'light' | 'dark'; refresh: (snapshot?: Snapshot) => Promise<void>; onDirtyWidget?: (id: string, threadId: string, dirty: boolean, discard?: () => Promise<void>) => void; animateEntry?: boolean; active?: boolean; suspended?: boolean; embedded?: boolean; onArchived?: (artifact: ArtifactRecord, focusUndo: boolean) => void }) {
  const workspace = useWorkspace();
  const desktop = useDesktop(), surface = { kind: 'artifact' as const, threadId: incoming.threadId, artifactId: incoming.id };
  const detached = useDetachedSurface(surface), pendingDesktop = usePendingSurface(surface), editorHeld = Boolean(detached || pendingDesktop || suspended || desktop?.closing);
  const inWorkspace = !embedded && workspace.rightPanelOpen && workspace.activeTab === 'artifact' && workspace.activeArtifactId === incoming.id;
  const heldArtifact = useRef(incoming);
  const stateDirty = useRef<{ current: boolean } | null>(null);
  const [widgetDirty, setWidgetDirty] = useState(false);
  const [widgetGeneration, setWidgetGeneration] = useState(0);
  const widgetEdits = useRef(0);
  const holding = widgetDirty || stateDirty.current?.current;
  if (!holding) heldArtifact.current = incoming;
  const artifact = holding ? heldArtifact.current : incoming;
  const documentEvidence = useMemo(() => ({ threadId: artifact.threadId, operations: snapshot.operations.filter(op => op.threadId === artifact.threadId), resources: snapshot.resources.filter(resource => resource.threadId === artifact.threadId) }), [artifact.threadId, snapshot.operations, snapshot.resources]);
  const blockedRevision = holding && incoming.revision !== artifact.revision ? incoming.revision : null;
  const [noticeRevision, setNoticeRevision] = useState<number | null>(null);
  useEffect(() => {
    setNoticeRevision(null);
    if (blockedRevision === null) return;
    const timer = setTimeout(() => setNoticeRevision(blockedRevision), 750);
    return () => clearTimeout(timer);
  }, [blockedRevision]);
  const record = snapshot.userStates.find(item => item.id === artifact.stateId);
  const [resolveInputs] = useState(createArtifactInputResolver);
  const inputs = resolveInputs(artifact, snapshot);
  const state = useArtifactState(artifact, record, inputs, value => { void refresh(value); }, !editorHeld);
  stateDirty.current = state.dirty;
  const [error, setError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const sourceClose = useRef<HTMLButtonElement>(null);
  const sourceCloseTimer = useRef<number | null>(null);
  const [sourceClosing, setSourceClosing] = useState(false);
  const [archiveGuard, setArchiveGuard] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const widget = useRef<WidgetHandle>(null);
  const section = useRef<HTMLElement>(null);
  const chromeHeader = useRef<HTMLElement>(null);
  const entranceBody = useRef<HTMLDivElement>(null);
  const restored = artifact.kind === 'widget' || state.loaded;
  const [prepared, setPrepared] = useState(artifact.kind === 'widget');
  const ready = restored && prepared;
  useLayoutEffect(() => {
    if (!restored || prepared) return;
    // Paint the reservation from recovered values before revealing its contents.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setPrepared(true)); });
    return () => cancelAnimationFrame(frame);
  }, [restored, prepared]);
  const placed = useRef<{ inWorkspace: boolean } | null>(null);
  const pendingApproval = useRef<string | null>(null);
  const [widgetRecord, setWidgetRecord] = useState<UserStateRecord | undefined>(record);
  const standaloneEditor = embedded || desktop?.context.surface.kind === 'artifact' || desktop?.context.surface.kind === 'workspace' && desktop.context.surface.tab === 'artifact';
  const inline = !inWorkspace && !standaloneEditor;
  useLayoutEffect(() => {
    const artifactElement = section.current, header = chromeHeader.current;
    if (!inline || !artifactElement || !header) return;
    const tabs = ready ? artifactElement.querySelector<HTMLElement>('.artifact-content .surface-tabs[role="tablist"][aria-label="Views"]') : null;
    tabs?.setAttribute('data-inline-sticky-views', '');
    const measure = () => {
      artifactElement.style.setProperty('--artifact-header-height', header.offsetHeight + 'px');
      artifactElement.style.setProperty('--artifact-views-height', (tabs?.offsetHeight ?? 0) + 'px');
    };
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    if (tabs) observer.observe(tabs);
    measure();
    return () => {
      observer.disconnect();
      tabs?.removeAttribute('data-inline-sticky-views');
      artifactElement.style.removeProperty('--artifact-header-height');
      artifactElement.style.removeProperty('--artifact-views-height');
    };
  }, [inline, ready, artifact.revision]);
  useLayoutEffect(() => {
    const element = section.current, before = placed.current;
    placed.current = { inWorkspace };
    // Initial mount is not a placement transition: a restored/docked artifact must
    // stay quiet. Only a real dock/return change animates.
    if (!element || !before || before.inWorkspace === inWorkspace) return;
    animateTask(element, inWorkspace
      ? [{ opacity: 0, transform: 'translateX(12px)' }, { opacity: 1, transform: 'translateX(0)' }]
      : [{ opacity: .5, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }], inWorkspace ? 220 : 180);
  }, [inWorkspace]);
  const act = async (type: string, payload: Record<string, unknown>) => {
    if (type === 'artifact.archive' && widgetDirty) { setArchiveGuard(true); return; }
    const focusUndo = type === 'artifact.archive' && Boolean(section.current?.contains(document.activeElement));
    try { setError(''); await command(type, { artifactId: artifact.id, ...payload }, artifact.threadId); await refresh(); if (type === 'artifact.archive') onArchived?.(artifact, focusUndo); } catch (error) { setError(errorMessage(error, 'Action failed')); }
  };
  useLayoutEffect(() => {
    const operationId = pendingApproval.current;
    const decision = operationId ? document.querySelector<HTMLElement>(`[data-operation-id="${CSS.escape(operationId)}"]`) : null;
    if (decision) {
      pendingApproval.current = null;
      queueMicrotask(() => { if (decision.isConnected) { decision.scrollIntoView({ block: 'center', behavior: readMotionPolicy() === 'full' ? 'smooth' : 'auto' }); decision.querySelector<HTMLButtonElement>('button.primary')?.focus(); } });
    }
  }, [snapshot.seq]);
  const submit = async (actionId: string, payload: unknown = {}, clientId: string = state.clientId) => {
    const definition = artifact.actions[actionId];
    if (!definition) throw new Error('This action is no longer available.');
    if (definition.schema && !validateSchema(definition.schema, payload)) throw new Error('The action values do not match its schema.');
    if (artifact.kind === 'widget' && widgetDirty) throw new Error('Checkpoint your widget edits before submitting this action.');
    const send = (baseStateRevision: number, submittedState: unknown) => command('action.submit', { artifactId: artifact.id, revision: artifact.revision, actionId, payload, clientId, baseStateRevision, submittedState, dataRevisions: Object.fromEntries(Object.values(artifact.bindings).map(binding => [binding.mode === 'snapshot' ? binding.ref.id : binding.id, binding.mode === 'snapshot' ? binding.ref.revision : snapshot.data.filter(row => row.id === binding.id).reduce((value, row) => Math.max(value, row.revision), 0)])) }, artifact.threadId);
    const receipt = artifact.kind === 'structured' ? await state.submit(send) as Awaited<ReturnType<typeof send>> : await send(effectiveRecord?.revision ?? 0, effectiveRecord?.values ?? {});
    const result = receipt.result as { approvalRequired?: boolean; operation?: { id: string } } | null;
    if (result?.approvalRequired && result.operation?.id) pendingApproval.current = result.operation.id;
    // The host accepted the request. A failed view update must not offer to submit it again.
    const reportFollowUp = (message: string, cause: unknown) => {
      const current = heldArtifact.current;
      if (current.threadId === artifact.threadId && current.id === artifact.id && current.revision === artifact.revision) {
        setError(cause instanceof Error ? `${message}: ${cause.message}` : message);
      }
    };
    try { await refresh(); }
    catch (cause) { reportFollowUp('Could not refresh the artifact after submission', cause); }
  };
  const discardWidget = artifact.kind === 'widget' ? async () => { if (!widget.current) throw new Error('Keep the owning widget open until its edit lease can be released.'); const owner = widget.current, generation = widgetEdits.current; await owner.releaseLease(); if (widget.current !== owner || widgetEdits.current !== generation) throw new Error('The widget changed while discarding. Your newer edits are retained.'); setWidgetGeneration(value => value + 1); dirtyChanged(false); } : undefined;
  const dirtyChanged = (value: boolean) => { widgetEdits.current++; setWidgetDirty(value); onDirtyWidget?.(artifact.id, artifact.threadId, value, discardWidget); };
  const discardAndArchive = async () => {
    if (archiving) return;
    setArchiving(true); setError('');
    try {
      if (!widget.current) throw new Error('Keep this artifact open until its edit lease can be released.');
      await widget.current.releaseLease();
      const focusUndo = Boolean(section.current?.contains(document.activeElement));
      await command('artifact.archive', { artifactId: artifact.id }, artifact.threadId);
      dirtyChanged(false); setArchiveGuard(false); await refresh(); onArchived?.(artifact, focusUndo);
    } catch (error) { setError(errorMessage(error, 'Archive failed')); } finally { setArchiving(false); }
  };
  const effectiveRecord = widgetRecord && widgetRecord.revision > (record?.revision ?? -1) ? widgetRecord : record;
  const prepareDetach = async () => {
    if (artifact.kind === 'widget') { if (widgetDirty) throw new Error('Checkpoint widget edits before moving this artifact.'); await widget.current?.releaseLease(); } else await state.release();
    await journalFlush();
  };
  useDesktopCloseGuard(`artifact:${artifact.id}`, async () => { if (detached) return; try { await prepareDetach(); } catch (cause) { setError(errorMessage(cause, 'Save the artifact before closing.')); throw cause; } });
  useEffect(() => () => { if (sourceCloseTimer.current !== null) window.clearTimeout(sourceCloseTimer.current); }, []);
  useLayoutEffect(() => {
    const artifactElement = section.current, body = entranceBody.current;
    if (!inWorkspace || !(sourceOpen || sourceClosing) || !artifactElement || !body) return;
    const measure = () => artifactElement.style.setProperty('--artifact-source-body-height', body.offsetHeight + 'px');
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    measure();
    return () => { observer.disconnect(); artifactElement.style.removeProperty('--artifact-source-body-height'); };
  }, [inWorkspace, sourceOpen, sourceClosing]);
  const focusMenuTrigger = () => {
    section.current?.querySelector<HTMLButtonElement>('.artifact-menu-trigger')?.focus();
  };
  const closeSource = () => {
    if (sourceClosing) return;
    setSourceOpen(false);
    setSourceClosing(true);
    const policy = readMotionPolicy();
    const closeDelay = policy === 'off' ? 0 : policy === 'reduced' ? 1 : 100;
    sourceCloseTimer.current = window.setTimeout(() => { setSourceClosing(false); sourceCloseTimer.current = null; }, closeDelay);
    requestAnimationFrame(focusMenuTrigger);
  };
  const toggleSource = () => {
    if (sourceOpen) return closeSource();
    if (sourceCloseTimer.current !== null) { window.clearTimeout(sourceCloseTimer.current); sourceCloseTimer.current = null; }
    setSourceClosing(false);
    setSourceOpen(true);
    requestAnimationFrame(() => sourceClose.current?.focus());
  };
  // Mount the inert tree immediately so disclosure reservations precede journal I/O.
  // Unsaved edits save themselves; only an active save, a failure or a recovered draft needs the header.
  const saveState = state.status === 'Saved' ? 'saved' : state.status.startsWith('Saving') ? 'saving' : state.status === 'Unsaved changes' || state.status.startsWith('Recovered draft') ? 'pending' : 'attention';
  const showSaveState = artifact.kind === 'structured' ? !['Saved', 'Unsaved changes'].includes(state.status) : widgetDirty;
  const menuItems: ActionMenuItem[] = [
    { id: 'source', label: sourceOpen ? 'Hide source' : 'View source', icon: <Code2 size={14} aria-hidden="true" />, onSelect: toggleSource },
    { id: 'pin', label: incoming.pinned ? 'Unpin' : 'Pin', icon: <Pin size={13} aria-hidden="true" />, checked: incoming.pinned, onSelect: () => void act('artifact.pin', { pinned: !incoming.pinned }) },
    { id: 'archive', label: 'Archive', icon: <Archive size={13} aria-hidden="true" />, onSelect: () => void act('artifact.archive', {}) },
  ];
  return <ArtifactInline value={inline}><section ref={section} className={`artifact artifact-width-${artifact.presentation?.width ?? 'standard'} artifact-frame-${artifact.presentation?.frame ?? 'card'} ${inWorkspace ? 'artifact-in-workspace' : ''} ${incoming.lifecycle === 'archived' ? 'artifact-archived' : ''}`} aria-label={artifact.title} data-artifact-id={artifact.id} data-artifact-inline={inline} data-artifact-measuring={!restored || undefined} data-artifact-pending={!ready || undefined}>
    <header ref={chromeHeader} className="artifact-header"><span className="artifact-title"><strong>{artifact.title}</strong></span><div className="artifact-tools">
      {showSaveState && (artifact.kind === 'structured'
        ? <button disabled={editorHeld || !ready} className="save-state" data-save-state={saveState} title={state.status} onClick={() => void state.flush().catch(error => setError(error.message))}>{saveState === 'saving' ? <LoaderCircle size={12} aria-hidden="true" /> : saveState === 'pending' ? <CircleDot size={12} aria-hidden="true" /> : <TriangleAlert size={12} aria-hidden="true" />}<span>{state.status}</span></button>
        : <span className="artifact-state is-dirty">Uncheckpointed edits</span>)}
      {!embedded && <button disabled={editorHeld || !ready} className="icon-button" aria-label={inWorkspace ? 'Return artifact to conversation' : 'Open in side panel'} title={inWorkspace ? 'Return to conversation' : 'Open in side panel'} onClick={() => inWorkspace ? workspace.closeArtifact() : workspace.requestOpenArtifact(artifact.id)}>{inWorkspace ? <X size={14} /> : <PanelRightOpen size={14} />}</button>}
      <ActionMenu label="Artifact actions" icon={<MoreHorizontal size={14} aria-hidden="true" />} iconOnly open={menuOpen} onOpenChange={setMenuOpen} disabled={editorHeld || !ready} triggerClassName="icon-button artifact-menu-trigger" title="Artifact actions" menuWidth={180} items={menuItems} />
    </div></header>
    {(sourceOpen || sourceClosing) && <div id={`artifact-source-${artifact.id}`} className="artifact-source" role="region" tabIndex={-1} aria-label={`Immutable source for ${artifact.title}, revision ${artifact.revision}`} data-closing={sourceClosing || undefined} data-escape-scope onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.stopPropagation(); closeSource(); } }}><div>Immutable source · revision {artifact.revision}<button ref={sourceClose} className="icon-button" aria-label="Close source" title="Close source" onClick={closeSource}><X size={14} /></button></div>{artifact.purpose && <p>{artifact.purpose}</p>}<pre tabIndex={0} aria-label="Artifact source text">{artifact.widget?.html ?? JSON.stringify(artifact.spec, null, 2)}</pre></div>}
    {error && <div role="alert" className="notice">{error}<button className="icon-button" aria-label="Dismiss artifact error" onClick={() => setError('')}><X size={14} /></button></div>}
    {archiveGuard && <div className="notice" role="alert"><div>Checkpoint your widget edits before archiving, or explicitly discard them.<div className="decision-actions"><button className="secondary" onClick={() => { setArchiveGuard(false); section.current?.querySelector<HTMLElement>('.widget-container button, .widget-container iframe')?.focus(); }}>Return to checkpoint</button><button className="quiet" disabled={archiving} onClick={() => void discardAndArchive()}>Discard edits and archive</button></div></div></div>}
    {blockedRevision !== null && noticeRevision === blockedRevision && <p className="notice">An updated interface is ready. Save your edits to load it; this version remains open.</p>}
    {detached && <p className="notice">Editing in a detached window.</p>}<div ref={entranceBody} className="artifact-body" inert={editorHeld} aria-busy={!ready || undefined}><div className="artifact-content" data-conversation-text={`artifact:${artifact.id}`} inert={!ready} aria-hidden={!ready || undefined}><ArtifactTitle value={artifact.title}><SurfaceBoundary label="artifact" resetKey={`${artifact.id}:${artifact.revision}`}><ArtifactActions value={submit}>{artifact.kind === 'widget' ? <Widget key={widgetGeneration} ref={widget} artifact={artifact} inputs={inputs} values={effectiveRecord?.values ?? {}} stateRevision={effectiveRecord?.revision ?? 0} theme={theme} onAction={submit} onDirty={dirtyChanged} onAccepted={(values, revision) => { setWidgetRecord({ id: artifact.stateId, threadId: artifact.threadId, revision, schemaVersion: artifact.widget?.stateSchemaVersion ?? 1, values }); void refresh(); }} /> : <StateProvider store={state.store}><DocumentEvidenceProvider value={documentEvidence}><SecureArtifactProvider value={{ artifactId: artifact.id, threadId: artifact.threadId, revision: artifact.revision, active: active && ready, editable: !editorHeld && ready, saveStatus: state.status }}><ArtifactDiffPrefs value={{ hideWhitespace: getPreferences(snapshot.settings).hideWhitespace, diffColors: getPreferences(snapshot.settings).diffColors }}><ArtifactPresentation spec={artifact.spec} /></ArtifactDiffPrefs></SecureArtifactProvider></DocumentEvidenceProvider></StateProvider>}</ArtifactActions></SurfaceBoundary></ArtifactTitle></div>{!ready && <div className="artifact-restoring"><PendingStatus pending label={`Restoring ${artifact.title}…`} /></div>}</div>
  </section></ArtifactInline>;
}
