import {ActionMenu} from '../../../packages/ui-shell/ActionMenu';
import {MoreHorizontal} from 'lucide-react';
import {SecureArtifactProvider} from './secure-artifact-context';
import {ArtifactDiffPrefs, ArtifactInline} from './task-context';
import {getPreferences} from '../../../packages/contracts/preferences';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { StateProvider } from '@json-render/react';
import {ArtifactPresentation} from './ArtifactPresentation';
import { Archive, Check, CircleDot, Info, LoaderCircle, TriangleAlert, Code2, Maximize2, Minimize2, Pin, X, PanelRightOpen } from 'lucide-react';
import type {ActionStatePreflight} from './task-context';
import { validateSchema } from './schema-validator';
import type { ArtifactRecord, Snapshot, UserStateRecord } from '../../../packages/contracts';
import { ApiError, command } from './api';
import { useArtifactState } from './artifact-state';
import { createArtifactInputResolver } from './artifact-inputs';
import { ArtifactActions, ArtifactTitle } from './registry';
import { Widget, type WidgetHandle } from './Widget';
import { useModalRegion } from './focus';
import { useWorkspace } from './workspace-context';
import { DocumentAssetProvider, hasPendingDocumentAssets } from './signature-assets';
import { DocumentEvidenceProvider, type DocumentHandoffState } from './document-evidence';
import { animateTask, useArtifactEntrance } from './task-motion';
import {ARTIFACT_STATUS_FLASH, type ArtifactStatusFlash} from './task-status';
import { readMotionPolicy } from './motion-policy';
import { PendingStatus } from './LoadingState';
import {SurfaceBoundary} from './SurfaceBoundary';
import { DecodeText } from './DecodeText';
import {useDesktop,useDesktopCloseGuard,useDetachedSurface,usePendingSurface} from './desktop-context';
import {journalFlush} from './journal';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

function ArtifactStatusNotice({owner, enabled}: {owner: RefObject<HTMLElement | null>; enabled: boolean}) {
  const [notice, setNotice] = useState<(ArtifactStatusFlash & {source: HTMLElement; sequence: number}) | null>(null);
  const sequence = useRef(0);
  useLayoutEffect(() => {
    const root = owner.current;
    if (!root || !enabled) { setNotice(null); return; }
    const receive = (event: Event) => {
      const source = event.target;
      if (!(source instanceof HTMLElement) || source.closest('.artifact') !== root || root.closest('[hidden],[inert]')) return;
      const detail = (event as CustomEvent<ArtifactStatusFlash>).detail;
      setNotice({ ...detail, source, sequence: ++sequence.current });
    };
    root.addEventListener(ARTIFACT_STATUS_FLASH, receive);
    return () => root.removeEventListener(ARTIFACT_STATUS_FLASH, receive);
  }, [owner, enabled]);
  useLayoutEffect(() => {
    const root = owner.current;
    if (!notice || !root) return;
    const clear = () => setNotice(current => current === notice ? null : current);
    const clearIfRevealed = () => {
      if (!root.contains(notice.source) || !notice.source.closest('.task-tab-panel[hidden]')) clear();
    };
    clearIfRevealed();
    const timeout = setTimeout(clear, 4000);
    const observer = new MutationObserver(clearIfRevealed);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
    return () => { clearTimeout(timeout); observer.disconnect(); };
  }, [owner, notice]);
  const status = notice?.status;
  const Icon = status === 'success' ? Check : status === 'error' ? TriangleAlert : status === 'running' || status === 'pending' ? LoaderCircle : Info;
  return <span className="artifact-flash-live" role="status" aria-atomic="true">
    {enabled && notice && <span key={notice.sequence} className={`artifact-flash status-${notice.status}`} title={notice.label}>
      <Icon size={11} aria-hidden="true" className={Icon === LoaderCircle ? 'spinning' : undefined}/><span>{notice.label}</span>
    </span>}
  </span>;
}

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
export function Artifact({ artifact: incoming, snapshot, theme, refresh, onDirtyWidget, animateEntry = false,active=true,suspended=false,embedded=false,onArchived }: { artifact: ArtifactRecord; snapshot: Snapshot; theme: 'light' | 'dark'; refresh: (snapshot?: Snapshot) => Promise<void>; onDirtyWidget?: (id: string, threadId: string, dirty: boolean, discard?: () => Promise<void>) => void; animateEntry?: boolean;active?:boolean;suspended?:boolean;embedded?:boolean;onArchived?: (artifact: ArtifactRecord, focusUndo: boolean) => void }) {
  const workspace = useWorkspace();
  const desktop=useDesktop(),surface={kind:'artifact' as const,threadId:incoming.threadId,artifactId:incoming.id};
  const detached=useDetachedSurface(surface),pendingDesktop=usePendingSurface(surface),editorHeld=Boolean(detached||pendingDesktop||suspended||desktop?.closing);
  const inWorkspace = !embedded && workspace.rightPanelOpen && workspace.activeTab === 'artifact' && workspace.activeArtifactId === incoming.id;
  const heldArtifact = useRef(incoming);
  const stateDirty = useRef<{ current: boolean } | null>(null);
  const [widgetDirty, setWidgetDirty] = useState(false);
  const [widgetGeneration, setWidgetGeneration] = useState(0);
  const widgetEdits = useRef(0);
  const holding = widgetDirty || stateDirty.current?.current;
  if (!holding) heldArtifact.current = incoming;
  const artifact = holding ? heldArtifact.current : incoming;
  const [handoffs, setHandoffs] = useState<Record<string, DocumentHandoffState>>({});
  const handoffChanged = useCallback((id: string, phase: DocumentHandoffState) => setHandoffs(previous => previous[id] === phase ? previous : { ...previous, [id]: phase }), []);
  const documentEvidence = useMemo(() => ({ threadId: artifact.threadId, operations: snapshot.operations.filter(op => op.threadId === artifact.threadId), resources: snapshot.resources.filter(resource => resource.threadId === artifact.threadId), onHandoffState: handoffChanged }), [artifact.threadId, snapshot.operations, snapshot.resources, handoffChanged]);
  const exportIds = Object.values(artifact.spec?.elements ?? {}).filter(node => node.type === 'DocumentPreview' && typeof node.props.exportOperationId === 'string').map(node => node.props.exportOperationId as string);
  const documentHandoff = exportIds.length ? exportIds.some(id => !handoffs[id] || handoffs[id] === 'pending') ? 'pending' : exportIds.some(id => handoffs[id] === 'error') ? 'error' : 'ready' : undefined;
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
  const state = useArtifactState(artifact, record, inputs, value => { void refresh(value); },!editorHeld);
  stateDirty.current = state.dirty;
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState<{ message: string; dismissed?: boolean } | null>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [compactTools, setCompactTools] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const sourceClose = useRef<HTMLButtonElement>(null);
  const sourcePanel = useRef<HTMLDivElement>(null);
  const sourceReturnScroll = useRef<{ viewport: HTMLElement; top: number } | null>(null);
  const sourceCloseTimer = useRef<number | null>(null);
  const [sourceClosing, setSourceClosing] = useState(false);
  const [archiveGuard, setArchiveGuard] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const widget = useRef<WidgetHandle>(null);
  const section = useRef<HTMLElement>(null);
  const chromeHeader = useRef<HTMLElement>(null);
  const sourceButton = useRef<HTMLButtonElement>(null);
  const compactActions = useRef<HTMLDivElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const [saveAnnouncement, setSaveAnnouncement] = useState('');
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
  useArtifactEntrance(section, animateEntry && ready, entranceBody);
  const placed = useRef<{ expanded: boolean; inWorkspace: boolean } | null>(null);
  const expandButton = useRef<HTMLElement | null>(null);
  const pendingApproval = useRef<string | null>(null);
  const [widgetRecord, setWidgetRecord] = useState<UserStateRecord | undefined>(record);
  const standaloneEditor=embedded||desktop?.context.surface.kind==='artifact'||desktop?.context.surface.kind==='workspace'&&desktop.context.surface.tab==='artifact';
  const expanded = incoming.placement === 'expanded'&&!editorHeld&&!standaloneEditor;
  const inline = !expanded && !inWorkspace && !standaloneEditor;
  useLayoutEffect(() => {
    if (sourceClosing) return;
    if (!sourceOpen) {
      const saved = sourceReturnScroll.current;
      sourceReturnScroll.current = null;
      if (saved?.viewport.isConnected) saved.viewport.scrollTop = saved.top;
      return;
    }
    const panel = sourcePanel.current, header = chromeHeader.current;
    const viewport = panel?.closest<HTMLElement>('.conversation-scroll, .scoped-conversation-transcript');
    if (!inline || !panel || !header || !viewport) return;
    const bounds = viewport.getBoundingClientRect();
    const panelTop = panel.getBoundingClientRect().top;
    const visibleTop = Math.max(bounds.top, header.getBoundingClientRect().bottom);
    if (panelTop >= visibleTop && panelTop + header.offsetHeight <= bounds.bottom) return;
    sourceReturnScroll.current ??= { viewport, top: viewport.scrollTop };
    viewport.scrollTop += panelTop - visibleTop;
  }, [inline, sourceClosing, sourceOpen]);
  const compactCard = inline && artifact.kind === 'structured' && artifact.presentation?.frame !== 'canvas';
  useLayoutEffect(() => {
    const artifactElement = section.current, header = chromeHeader.current;
    if (!inline || !artifactElement || !header) return;
    const tabs = ready ? artifactElement.querySelector<HTMLElement>('.artifact-content .surface-tabs[role="tablist"][aria-label="Views"]') : null;
    tabs?.setAttribute('data-inline-sticky-views', '');
    const measure = () => {
      artifactElement.style.setProperty('--artifact-header-height', header.offsetHeight + 'px');
      artifactElement.style.setProperty('--artifact-views-height', (tabs?.offsetHeight ?? 0) + 'px');
      const narrow = header.clientWidth < 480;
      setCompactTools(narrow);
      if (!narrow) setToolsOpen(false);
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
    placed.current = { expanded, inWorkspace };
    // Initial mount is not a placement transition: a restored/docked artifact must
    // stay quiet. Only a real expand/dock/return change animates.
    if (!element || !before || (before.expanded === expanded && before.inWorkspace === inWorkspace)) return;
    // Entering the docked panel slides in from the rail; returning inline settles like a new row.
    animateTask(element, inWorkspace || expanded
      ? [{ opacity: 0, transform: 'translateX(12px)' }, { opacity: 1, transform: 'translateX(0)' }]
      : [{ opacity: .5, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }], inWorkspace || expanded ? 220 : 180);
  }, [expanded, inWorkspace]);
  const act = async (type: string, payload: Record<string, unknown>) => {
    if (type === 'artifact.expand' && payload.expanded) expandButton.current = section.current?.querySelector<HTMLElement>('[aria-label="Expand artifact"]') ?? null;
    if (type === 'artifact.archive' && widgetDirty) { setArchiveGuard(true); return; }
    const focusUndo = type === 'artifact.archive' && Boolean(section.current?.contains(document.activeElement));
    try { setError(''); await command(type, { artifactId: artifact.id, ...payload }, artifact.threadId); await refresh(); if (type === 'artifact.archive') onArchived?.(artifact, focusUndo); } catch (error) { setError(errorMessage(error, 'Action failed')); }
  };
  useModalRegion(section, expanded && restored, () => { void act('artifact.expand', { expanded: false }); }, '[aria-label="Collapse artifact"]');
  useLayoutEffect(() => {
    if (expanded) return;
    const operationId = pendingApproval.current;
    const decision = operationId ? document.querySelector<HTMLElement>(`[data-operation-id="${CSS.escape(operationId)}"]`) : null;
    if (decision) {
      pendingApproval.current = null; expandButton.current = null;
      queueMicrotask(() => { if (decision.isConnected) { decision.scrollIntoView({ block: 'center', behavior: readMotionPolicy() === 'full' ? 'smooth' : 'auto' }); decision.querySelector<HTMLButtonElement>('button.primary')?.focus(); } });
    } else if (expandButton.current) {
      const button = expandButton.current; expandButton.current = null;
      queueMicrotask(() => { if (button.isConnected) button.focus(); });
    }
  }, [expanded, snapshot.seq]);
  const submit = async (actionId: string, payload: unknown = {}, clientId: string = state.clientId, preflight?: ActionStatePreflight) => {
    if (hasPendingDocumentAssets(artifact.threadId, artifact.stateId)) throw new Error('Wait for the signature mark to finish saving before submitting.');
    const definition = artifact.actions[actionId];
    if (!definition) throw new Error('This action is no longer available.');
    if (definition.schema && !validateSchema(definition.schema, payload)) throw new Error('The action values do not match its schema.');
    if (artifact.kind === 'widget' && widgetDirty) throw new Error('Checkpoint your widget edits before submitting this action.');
    const send = (baseStateRevision: number, submittedState: unknown) => {
      if (preflight) {
        if (hasPendingDocumentAssets(artifact.threadId, artifact.stateId)) throw new Error('Wait for the signature mark to finish saving before submitting.');
        preflight(submittedState);
      }
      return command('action.submit', { artifactId: artifact.id, revision: artifact.revision, actionId, payload, clientId, baseStateRevision, submittedState, dataRevisions: Object.fromEntries(Object.values(artifact.bindings).map(binding => [binding.mode === 'snapshot' ? binding.ref.id : binding.id, binding.mode === 'snapshot' ? binding.ref.revision : snapshot.data.filter(row => row.id === binding.id).reduce((value, row) => Math.max(value, row.revision), 0)])) }, artifact.threadId);
    };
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
    if (result?.approvalRequired && expanded) {
      try { await command('artifact.expand', { artifactId: artifact.id, expanded: false }, artifact.threadId); }
      catch (cause) { reportFollowUp('Could not open the approval view', cause); }
    }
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
  const prepareDetach=async()=>{
    if(hasPendingDocumentAssets(artifact.threadId,artifact.stateId))throw new Error('Wait for the signature mark to finish saving before moving this artifact.');
    if(artifact.kind==='widget'){if(widgetDirty)throw new Error('Checkpoint widget edits before moving this artifact.');await widget.current?.releaseLease();}else await state.release();
    await journalFlush();
  };
  useDesktopCloseGuard(`artifact:${artifact.id}`,async()=>{if(detached)return;try{await prepareDetach();}catch(cause){setError(errorMessage(cause, 'Save the artifact before closing.'));throw cause;}});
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
  const closeSource = () => {
    if (sourceClosing) return;
    setSourceOpen(false);
    setSourceClosing(true);
    const policy = readMotionPolicy();
    const closeDelay = policy === 'off' ? 0 : policy === 'reduced' ? 1 : 100;
    sourceCloseTimer.current = window.setTimeout(() => { setSourceClosing(false); sourceCloseTimer.current = null; }, closeDelay);
    requestAnimationFrame(() => {
      const trigger = useToolsMenu ? compactActions.current?.querySelector<HTMLButtonElement>('button') : sourceButton.current;
      trigger?.focus({ preventScroll: true });
    });
  };
  const openSource = () => {
    if (sourceCloseTimer.current !== null) { window.clearTimeout(sourceCloseTimer.current); sourceCloseTimer.current = null; }
    setSourceClosing(false);
    setSourceOpen(true);
  };
  const toggleSource = () => sourceOpen ? closeSource() : openSource();
  const toggleSourceFromMenu = () => {
    toggleSource();
    if (!sourceOpen) requestAnimationFrame(() => sourceClose.current?.focus({ preventScroll: true }));
  };
  // Mount the inert tree immediately so disclosure reservations precede journal I/O.
  const recoveredDraft = state.status.startsWith('Recovered draft');
  const saveState = state.status === 'Saved' ? 'saved' : state.status.startsWith('Saving') ? 'saving' : state.status === 'Unsaved changes' || recoveredDraft ? 'pending' : 'attention';
  const useToolsMenu = compactCard && compactTools;
  const showSaveFeedback = useToolsMenu && ready && (saveState === 'attention' || recoveredDraft);
  const canRetrySave = saveState === 'attention' && saveError && state.dirty.current;
  const saveLabel = useToolsMenu ? state.status : recoveredDraft ? 'Save recovered draft' : canRetrySave ? 'Retry save' : state.status;
  const errorNotice = error || (!saveError?.dismissed ? saveError?.message : undefined);
  useEffect(() => {
    if (ready) setSaveAnnouncement(previous => previous === '' && state.status === 'Saved' ? previous : state.status);
    if (state.status === 'Saved') setSaveError(null);
  }, [ready, state.status]);
  const pinLabel = incoming.pinned ? 'Unpin artifact' : 'Pin artifact';
  const save = () => {
    setSaveError(null);
    void state.flush().catch(cause => {
      if (!useToolsMenu) setSaveError({ message: cause instanceof Error ? cause.message : 'Save failed' });
    });
  };
  const retrySave = () => { saveButton.current?.focus({ preventScroll: true }); save(); };
  const dismissError = () => {
    if (error) setError('');
    else setSaveError(previous => previous && { ...previous, dismissed: true });
  };
  const togglePin = () => void act('artifact.pin', { pinned: !incoming.pinned });
  const archive = () => void act('artifact.archive', {});
  return <ArtifactInline value={inline}><section ref={section} className={`artifact artifact-width-${artifact.presentation?.width ?? 'standard'} artifact-frame-${artifact.presentation?.frame ?? 'card'} ${expanded ? 'artifact-expanded' : ''} ${inWorkspace ? 'artifact-in-workspace' : ''} ${incoming.lifecycle === 'archived' ? 'artifact-archived' : ''}`} aria-label={artifact.title} role={expanded ? 'dialog' : undefined} aria-modal={expanded || undefined} data-artifact-id={artifact.id} data-artifact-inline={inline} data-artifact-measuring={!restored || undefined} data-artifact-pending={!ready || undefined} data-document-handoff={documentHandoff}>
    <header ref={chromeHeader} className="artifact-header" data-compact-card={compactCard || undefined} data-save-feedback={showSaveFeedback || undefined}><span className="artifact-title"><strong title={useToolsMenu ? artifact.title : undefined}>{ready && artifact.kind === 'structured' ? <DecodeText text={artifact.title} animateOnMount={compactCard && animateEntry && active && !editorHeld} animateOnChange={false} tailCharacters={5} maxDuration={150}/> : artifact.title}</strong></span><div className="artifact-tools">
      <ArtifactStatusNotice owner={section} enabled={ready && active && !editorHeld}/>
      {artifact.kind === 'structured' ? <button ref={saveButton} disabled={editorHeld || !ready} className={`save-state ${saveState === 'saved' ? 'is-saved' : ''}`} data-save-state={saveState} title={saveState === 'saved' ? 'Saved state · save now' : state.status} onClick={save}>{saveState === 'saved' ? <Check size={12} aria-hidden="true"/> : saveState === 'saving' ? <LoaderCircle size={12} aria-hidden="true"/> : saveState === 'pending' ? <CircleDot size={12} aria-hidden="true"/> : <TriangleAlert size={12} aria-hidden="true"/>}<span className={useToolsMenu ? 'sr-only' : undefined}>{saveLabel}</span></button> : <span className={`artifact-state ${widgetDirty ? 'is-dirty' : ''}`}>{widgetDirty ? 'Uncheckpointed edits' : 'Checkpointed state'}</span>}
      {useToolsMenu ? <div ref={compactActions} className="artifact-compact-actions"><ActionMenu label="More task actions" iconOnly open={toolsOpen} onOpenChange={setToolsOpen} disabled={editorHeld || !ready} menuWidth={200} icon={<MoreHorizontal size={15} aria-hidden="true"/>} items={[
        { id:'source', label:sourceOpen ? 'Hide artifact source' : 'View artifact source', icon:<Code2 size={14} aria-hidden="true"/>, onSelect:toggleSourceFromMenu },
        { id:'pin', label:pinLabel, icon:<Pin size={14} aria-hidden="true"/>, onSelect:togglePin },
        { id:'archive', label:'Archive artifact', icon:<Archive size={14} aria-hidden="true"/>, onSelect:archive }
      ]}/></div> : <div className="artifact-secondary-tools" inert={editorHeld || !ready}><button ref={sourceButton} className="icon-button" aria-label={sourceOpen ? 'Hide artifact source' : 'View artifact source'} aria-expanded={sourceOpen} aria-controls={`artifact-source-${artifact.id}`} title={sourceOpen ? 'Hide artifact source' : 'View artifact source'} onClick={toggleSource} onKeyDown={event => { if (sourceOpen && event.key === 'Tab' && !event.shiftKey) { event.preventDefault(); sourceClose.current?.focus(); } }}><Code2 size={14} /></button><button className={`icon-button ${incoming.pinned ? 'selected' : ''}`} aria-label={pinLabel} aria-pressed={incoming.pinned} title={pinLabel} onClick={togglePin}><Pin size={13} /></button><button className="icon-button" aria-label="Archive artifact" title="Archive artifact" onClick={archive}><Archive size={13} /></button></div>}
      {!embedded&&<><button disabled={editorHeld || !ready && !expanded} className="icon-button" aria-label={expanded ? 'Collapse artifact' : 'Expand artifact'} title={expanded ? 'Collapse artifact' : 'Expand artifact'} onClick={() => void act('artifact.expand', { expanded: !expanded })}>{expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
      <button disabled={editorHeld || !ready} className="icon-button" aria-label={inWorkspace ? 'Return artifact to conversation' : 'Open artifact in workspace'} title={inWorkspace ? 'Return to conversation' : 'Open in workspace'} onClick={() => inWorkspace ? workspace.closeArtifact() : workspace.requestOpenArtifact(artifact.id)}>{inWorkspace ? <X size={14} /> : <PanelRightOpen size={14} />}</button></>}
    </div>
      {artifact.kind === 'structured' && <div className={`artifact-save-feedback${showSaveFeedback ? '' : ' sr-only'}`}>
        <p role="status">{saveAnnouncement}</p>
        {showSaveFeedback && state.dirty.current && !editorHeld && <button className="quiet" type="button" onClick={retrySave}>Retry save</button>}
      </div>}
    </header>
    {(sourceOpen || sourceClosing) && <div ref={sourcePanel} id={`artifact-source-${artifact.id}`} className="artifact-source" role="region" tabIndex={-1} aria-label={`Immutable source for ${artifact.title}, revision ${artifact.revision}`} data-closing={sourceClosing || undefined} data-escape-scope onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.stopPropagation(); closeSource(); } }}><div>Immutable source · revision {artifact.revision}<button ref={sourceClose} className="icon-button" aria-label="Close source" title="Close source" onClick={closeSource}><X size={14} /></button></div>{artifact.purpose && <p>{artifact.purpose}</p>}<pre tabIndex={0} aria-label="Artifact source text">{artifact.widget?.html ?? JSON.stringify(artifact.spec, null, 2)}</pre></div>}
    {errorNotice && <div role="alert" className="notice">{errorNotice}<button className="icon-button" aria-label="Dismiss artifact error" onClick={dismissError}><X size={14} /></button></div>}
    {archiveGuard && <div className="notice" role="alert"><div>Checkpoint your widget edits before archiving, or explicitly discard them.<div className="decision-actions"><button className="secondary" onClick={() => { setArchiveGuard(false); section.current?.querySelector<HTMLElement>('.widget-container button, .widget-container iframe')?.focus(); }}>Return to checkpoint</button><button className="quiet" disabled={archiving} onClick={() => void discardAndArchive()}>Discard edits and archive</button></div></div></div>}
    {blockedRevision !== null && noticeRevision === blockedRevision && <p className="notice">An updated interface is ready. Save your edits to load it; this version remains open.</p>}
    {detached&&<p className="notice">Editing in a detached window.</p>}<div ref={entranceBody} className="artifact-body" inert={editorHeld} aria-busy={!ready || undefined}><div className="artifact-content" data-conversation-text={`artifact:${artifact.id}`} inert={!ready} aria-hidden={!ready || undefined}><ArtifactTitle value={artifact.title}><SurfaceBoundary label="artifact" resetKey={`${artifact.id}:${artifact.revision}`}><ArtifactActions value={(id,payload,preflight)=>submit(id,payload,state.clientId,preflight)}>{artifact.kind === 'widget' ? <Widget key={widgetGeneration} ref={widget} onEscape={() => { if (expanded) void act('artifact.expand', { expanded: false }); }} artifact={artifact} inputs={inputs} values={effectiveRecord?.values ?? {}} stateRevision={effectiveRecord?.revision ?? 0} theme={theme} onAction={submit} onDirty={dirtyChanged} onAccepted={(values, revision) => { setWidgetRecord({ id: artifact.stateId, threadId: artifact.threadId, revision, schemaVersion: artifact.widget?.stateSchemaVersion ?? 1, values }); void refresh(); }} /> : <StateProvider store={state.store}><DocumentAssetProvider threadId={artifact.threadId} stateId={artifact.stateId} artifactId={artifact.id} artifactTitle={artifact.title} active={ready}><DocumentEvidenceProvider value={documentEvidence}><SecureArtifactProvider value={{artifactId:artifact.id,threadId:artifact.threadId,revision:artifact.revision,active:active&&ready,editable:!editorHeld&&ready,saveStatus:state.status,agentActionIds:Object.keys(artifact.actions).filter(id=>artifact.actions[id].kind==='agent')}}><ArtifactDiffPrefs value={{hideWhitespace:getPreferences(snapshot.settings).hideWhitespace,diffColors:getPreferences(snapshot.settings).diffColors}}><ArtifactPresentation spec={artifact.spec}/></ArtifactDiffPrefs></SecureArtifactProvider></DocumentEvidenceProvider></DocumentAssetProvider></StateProvider>}</ArtifactActions></SurfaceBoundary></ArtifactTitle></div>{!ready && <div className="artifact-restoring"><PendingStatus pending label={`Restoring ${artifact.title}…`} /></div>}</div>
  </section></ArtifactInline>;
}
