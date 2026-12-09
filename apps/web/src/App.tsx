import { Fragment, useContext, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useMemo, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import {registerComposerInsert} from './composer-insert';
import { Activity, AlertCircle, ArrowUp, Bot, Check, ChevronDown, ChevronRight, CircleStop, FileDown, Folder, FolderKanban, Laptop, LoaderCircle, Menu, PanelLeftOpen, PanelRight, PenLine, Plus, SlidersHorizontal, Sparkles, Square, WifiOff, X } from 'lucide-react';
import {EmptyWorkspace} from './EmptyWorkspace';
import type { ArtifactRecord, CompactionOutcomeV1, InputRequest, ModelInfo, Operation, Snapshot, Thread,Message, TurnTimingV1, WorkspaceEvent } from '../../../packages/contracts';
import { ApiError, authenticated, bootstrap, command, commandIdentity, csrfToken, getModels, getSnapshot, getThreadMessages, read as apiRead, searchThreadMessages, subscribe } from './api';
import { downloadThreadMarkdown } from './thread-export-api';
import {onAccountCatalogChanged,notifyAccountCatalogChanged,mergeAccountModels} from './account-api';
import type {AccountAuthTarget} from '../../../packages/contracts/authentication';
import {isConnectionProviderId,isSubscriptionProviderId} from '../../../packages/contracts/connections';
import {WorkspaceNotificationContext,WorkspaceNotifications} from './WorkspaceNotifications';
import {createWorkspaceNotifications} from './workspace-notifications';
import { ENHANCE_MAX_DRAFT_BYTES, ENHANCE_UNAVAILABLE_TEXT, useComposerEnhance } from './useComposerEnhance';
import { applyRuntimeEvent, createSnapshotRefresh, reduceCompactionFeeds, type CompactionFeed } from './snapshot-events';
import { journalCompareAndSwap, journalGeneration, journalRead, journalReadRecord, journalSubscribe, journalWrite } from './journal';
import {SavedDrafts} from './SavedDrafts';
import {savedDraftSlotState} from './saved-drafts';
import {SourceWorkbenchProvider, SourceMessage, WorkbenchComposer, useSourceWorkbench} from './SourceWorkbench';
import {prepareSourceOwnerHandoff} from './workbench-recovery';
import {useProjectContext} from './project-api';
import { Artifact, ArtifactUndoRow } from './Artifact';
import { Markdown } from './Markdown';
import { formatMessageTime, messageRoleLabel } from './message-meta';
import {CopyButton} from './CopyButton';
import { TurnDuration } from './TurnDuration';
import { groupWorkActivity, WorkActivity } from './WorkActivity';
import { ConversationDayDivider, MessageTime, dayBreaks, useLocalNow } from './message-day';
import { announcementRegionText, runEventAnnouncements } from './run-announcements';
import { storageKeys, readString, readWorkspaceMode, writeString, remove as removeStored } from './local-store';
import { display, schemaDefaults, SchemaFields } from './registry';
import { useModalRegion } from './focus';
import { validateSchema } from './schema-validator';
import { displayThreadTitle } from './thread-title';
import { matchingThreads, type HistoricalThreadMatches } from './thread-search';
import { ThreadSwitcher } from './ThreadSwitcher';
import { mruPush, mruVisible, nextUnreadInOrder } from './thread-switching';
import { getPreferences, mergePreferences } from '../../../packages/contracts/preferences';
import { ShellSidebar, threadStatus } from './ShellSidebar';
import { ProjectPicker } from './ProjectPicker';
import { usePromptHistory } from './usePromptHistory';
import { PromptHistorySearch, type PromptHistorySearchHandle } from './PromptHistorySearch';
import './prompt-history.css';
import { canConnectFolder } from './ConnectFolderNotice';
import { projectColor, projectColorKey } from './project-colors';
import { modelChoiceKey, modelSourceLocks, pickWritesGlobalDefault, projectModelDefaultFor, resolveNewThreadModel, thinkingExplicitKey, type ModelSource } from './project-model-defaults';
import { useShellLayout, matchesShortcut, editableShortcutTarget, focusSidebarSearch, pinWorkspaceTab } from './shell-layout';
import { ariaKeyShortcuts, ariaShortcut, chordFor, resolveKeybindingsForPlatform, shortcutKeys } from './keyboard-bindings';

import {useSidebarCollapse} from './sidebar-collapse';
import {sameSplitWorkspaceView,createSplitWorkspaceLayout,applySplitWorkspaceCommand} from '../../../packages/core/split-workspace-layout';
import { ResizeHandle, WorkspacePanel } from './WorkspacePanel';
import { VerificationPanel } from './VerificationPanel';
import { DependencyCheckCard } from './DependencyCheckCard';
import './dependency-check.css';
import { ControlConsentPanel } from './ControlConsentPanel';
import { ToolProgramPanel } from './ToolProgramPanel';
import { WorkspaceProvider, type WorkspaceContextValue } from './workspace-context';
import './shell.css';
import './connections.css';
import { ContextInspector, compactionOutcomeText } from './ContextInspector';
import {useProjectMemoryPreparation} from './useProjectMemoryPreparation';
import {PlanningQuestion} from './PlanningQuestion';
import {UsageFooter} from './UsageFooter';
import {UsageDialog} from './UsageDialog';
import {runtimeUsageReport} from './usage-presentation';
import {SummaryDock,SummaryLayout} from '../../../packages/ui-shell/SummaryDock';
import {Popover} from '../../../packages/ui-shell/Popover';
import {workspacePanelBounds} from './panel-geometry';
import {createPlanVisibility,selectPlanRecord} from './plan-visibility';
import {ComposerToolbar,ComposerTaskActions,ComposerModelNotice,showTaskActions} from './ComposerToolbar';
import {ComposerView} from './ComposerView';
import {LoadingState} from './LoadingState';
import {RunProgressCard,RunStrip,reconcileRunProgress,threadWorking} from './run-progress';
import {SurfaceBoundary} from './SurfaceBoundary';
import {ComposerSkeleton, ConversationSkeleton, WorkspaceSkeleton} from './ViewSkeletons';
import {ComposerAttachments} from './ComposerAttachments';
import {pastedImageFiles} from './pasted-images';
import {SessionBranchLineage, SessionBranchMenu, useSessionBranchOverview} from './SessionBranchMenu';
import {toast,Toaster} from '../../../packages/ui-shell/Toast';
import {Spinner} from '../../../packages/ui-shell/Feedback';
import {dedupeReplayedFrames} from './thread-messages';
import {TooltipLayer} from '../../../packages/ui-shell/Tooltip';
import {animateTask,reducedMotion} from './task-motion';
import {Select} from '../../../packages/ui-shell/Select';
import {PluginFrame,usePluginCatalog,usePluginCatalogNotice} from './PluginFrame';
import {recordedChangeSummary} from './composer-evidence';
import {useDesktop,useDesktopCloseGuard,useDesktopReady,useDetachedSurface,usePendingSurface,detachedSurface,pendingSurface} from './desktop-context';
import {DesktopBrowserDock} from './DesktopBrowser';
import {journalFlush} from './journal';
import {prepareEditorHandoff} from './editor-handoff';
import {SideChat,type SideChatHandle} from './SideChat';
import {ChatView,ChatHeaderTargetContext} from '../../../packages/ui-shell/ChatView';
import {createConversationScroll,createHistoryAnchor} from './conversation-scroll';
import {ChatScrollIndicator} from './ChatScrollIndicator';
import {usePromptNavigation} from './usePromptNavigation';
import {useComposerPrediction} from './useComposerPrediction';
import {WorkspaceCanvas} from './WorkspaceCanvas';
import {DelegatedAgentTranscript} from './DelegatedAgentTranscript';
import {WorkspaceControls,panelLabels} from './WorkspaceControls';
import {WorkspaceHost,type ConversationHost} from './WorkspaceHost';
import {notifyThreadArchived} from './archive-notification';
import type {SharedAgentComposers, ComposerState, ConversationComposerTarget} from './agents-workspace/composer';
import {ComposerCommands,ComposerSkillBindings,type ComposerCommandsHandle} from './ComposerCommands';
import type {ModelPickerHandle} from './ModelPicker';
import {useComposerSkills,skillDraftKey,readSkillBindings,clearAcceptedSkills} from './composer-skill-drafts';
import {getWorkspace,useWorkspaceState} from './workspace-api';
import {liveThreadPanels,delegatedThread,threadParent,threadProject,findCanvasPanelBounds} from './workspace-canvas-layout';
import {detachPanelToNative,panelDesktopSurface,panelsForDesktopSurface,panelNativeWindow} from './workspace-native';
import type {PanelBinding,PanelPlacement,WorkspacePanelKind,SurfaceRef} from '../../../packages/contracts/workspace.ts';
import type {SplitDropEdge,SplitWorkspaceLayout} from '../../../packages/contracts/split-workspace.ts';
import {WorkspaceSplitLayout,PaneCompactContext} from './WorkspaceSplitLayout';
import {getSplitWorkspace,sendSplitWorkspaceCommand,useSplitWorkspaceState} from './split-workspace-api';
import {readConversationPlacement,capturePlacementExpectation,expectationHolds,resolveMainPaneId,planVisible,conversationPlacementKey,isDefaultPlacement,defaultPlacementRecord,chooseCascadeIndex,raiseStoredFloatingPlacement,type ConversationPlacementRecord,type PendingPlacementIntent,type MainBasis} from './conversation-placement';
import {clampChatRect,readChatLayout,resetChatLayout,type ChatLayout,type ChatRect} from '../../../packages/ui-shell/chat-layout.ts';
const storedChatLayout=():ChatLayout=>{try{return readChatLayout(localStorage);}catch{return {mode:'full',detached:false};}};
import {useSplitWorkspaceProfiles,useSplitLayoutProfileActions} from './split-workspace-profiles';
import {threadPlacementCommand,threadReconciliationCommand} from './split-thread-placement';
import {toolPlacementCommand} from './split-tool-placement';
import {useAppearance} from './useAppearance';
import {EnvironmentSettings} from './EnvironmentSettings';
import {PublishReviewSheet} from './PublishReview';
import {ThreadPullRequestCard} from './ThreadPullRequestCard';
import {loadPublishDraft} from './publish-api';
import {PlanStatus} from './PlanStatus';
import './workspace-integration.css';
import './liquid-glass.css';
import {AgentInbox} from './AgentInbox';
import {BackgroundWork} from './BackgroundWork';
import {ConversationFind,useConversationFindControls} from './ConversationFind';
import {UserPromptDisclosure} from './UserPromptDisclosure';
import {canLoadConversationHistory} from './conversation-find';
import {changeTerminalExcerpts,clearAcceptedExcerpts,editTerminalExcerpt,excerptDraftKey,readTerminalExcerpts,type TerminalExcerpt} from './terminal-excerpts';
import {changePastedTexts,clearAcceptedPastes,pasteDraftKey,readPastedTexts,serializeComposerPrompt,shouldCollapse,normalizePaste,countLines,lineLabel,PASTED_TEXT_MAX_COUNT,PASTED_TEXT_MAX_BYTES,type PastedText} from './pasted-text';
import {insertDraftText} from './saved-drafts';
import type {TerminalExcerptComposer} from './TerminalBody';
import {WorkspaceSurfaceBody, type ReviewRequest} from './WorkspaceSurfaceBody';
import {CiMessageChip} from './CiFailurePanel';
import {createExplorerOpenHandler} from './explorer-open-project';
import {ProjectContextSurface} from './ProjectContextSurface';
import {DesktopBrowserSlot,DesktopBrowserToolbar} from './DesktopBrowser';
import {OperationProjectTrust, OperationProjectTrustStatus, type ProjectTrustReadiness} from './OperationProjectTrust';
import { OperationExecutionReviewPanel } from './OperationExecutionReview';

const apiPost=<T,>(url:string,body:unknown)=>authenticated(()=>fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(body)})).then(apiRead<T>);

import {ActionDetails,AssistantProse,Dialog,messageOf,OperationExecutionPolicy,SettingsWindow} from './app-panels';

const readPlacementRaw=(workspaceId:string):string|null=>readString(conversationPlacementKey(workspaceId));
const writePlacementRecord=(record:ConversationPlacementRecord)=>{writeString(conversationPlacementKey(record.workspaceId),JSON.stringify(record));/* Placement remains usable when storage is unavailable. */};
const mainBasisOf=(layout:SplitWorkspaceLayout,paneId:string):MainBasis=>({paneId,activeViewId:layout.panes[paneId]?.activeViewId??null,viewIds:[...(layout.panes[paneId]?.viewIds??[])],revision:layout.revision});
const DEFAULT_FLOAT_RECT:ChatRect={x:48,y:48,width:480,height:680};

const emptySnapshot: Snapshot = { seq: 0, threads: [], messages: [], artifacts: [], userStates: [], data: [], requests: [], operations: [], resources: [], usage: {}, settings: { theme: 'dark', modelId: null }, activeThreadId: null };
const hasPinnedAccount = (thread: Thread | undefined, snapshot: Snapshot) => Boolean(thread && (thread.accountId !== undefined || thread.modelId || thread.sessionPath || thread.runId || thread.epoch > 0 || snapshot.messages.some(message => message.threadId === thread.id)));
function InputDecision({ request, refresh, snapshot }: { request: InputRequest; refresh: () => Promise<void>; snapshot:Snapshot }) {
  const defaults = schemaDefaults(request.responseSchema);
  const [values, setValues] = useState<Record<string, unknown>>(() => defaults && typeof defaults === 'object' ? defaults as Record<string, unknown> : {});
  const [text, setText] = useState<unknown>(() => defaults ?? '');
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const objectSchema = request.responseSchema.type === 'object' || request.responseSchema.properties;
  const key = request.presentation?`request:${request.id}:planning`:`request:${request.id}:${request.revision}`;
  useEffect(() => {
    let active = true;
    void journalRead<{ schema: string; response: unknown } | null>(key).then(saved => {
      if (!active) return;
      if (saved?.schema === JSON.stringify(request.responseSchema)) { if (objectSchema) setValues(saved.response as Record<string, unknown>); else setText(saved.response); }
      setReady(true);
    }).catch(() => { if (active) { setReady(true); setError('Draft recovery is unavailable. Keep this decision open.'); } });
    return () => { active = false; };
  }, [key]);
  const update = (response: unknown) => {
    if (objectSchema) setValues(response as Record<string, unknown>); else setText(response);
    void journalWrite(key, { schema: JSON.stringify(request.responseSchema), response }).catch(() => setError('The decision draft could not be stored. Keep this decision open.'));
  };
  const respond = async (withdraw = false) => {
    setBusy(true); setError('');
    const version = journalGeneration(key);
    try {
      const response = objectSchema ? values : text;
      if (!withdraw && !validateSchema(request.responseSchema, response, false)) throw new Error('The response does not match the requested schema. Check the required fields and values.');
      await command(withdraw ? 'request.withdraw' : 'request.respond', { requestId: request.id, revision: request.revision, ...(!withdraw ? { response } : {}) }, request.threadId); await journalCompareAndSwap(key, version, null); await refresh();
    } catch (error) { setError(messageOf(error)); } finally { setBusy(false); }
  };
  const detail=async(kind:'explain'|'examples'|'more-options',optionId?:string)=>{setError('');try{await command('request.detail',{requestId:request.id,revision:request.revision,kind,...(optionId?{optionId}:{})},request.threadId);await refresh();}catch(cause){setError(messageOf(cause));throw cause;}};
  if(request.presentation)return <div className="decision"><PlanningQuestion id={request.id} revision={request.revision} title={request.title} prompt={request.prompt} {...request.presentation} value={typeof text==='string'?text:''} onChange={update} resources={snapshot.resources.filter(item=>item.threadId===request.threadId)} onExplain={(optionId,kind)=>detail(kind,optionId)} onMoreOptions={()=>detail('more-options')} onSubmit={()=>respond()} busy={busy||!ready} error={error||request.detailRequests?.find(detail=>detail.status==="failed")?.error} pending={request.detailRequests?.find(item=>item.status==='pending')} /><button className="quiet" disabled={busy||!ready} onClick={()=>void respond(true)}>Withdraw</button></div>;
  return <section className="decision" aria-label={request.title}><header><span className="pending-dot" />{request.title}<span className="badge">Your input</span></header><Markdown text={request.prompt} /><form onSubmit={event => { event.preventDefault(); void respond(); }}><fieldset disabled={busy || !ready}>{objectSchema ? <SchemaFields schema={request.responseSchema} value={values} onChange={update} /> : <SchemaFields schema={{ type: 'object', properties: { response: { ...request.responseSchema, title: 'Response' } }, required: ['response'] }} value={{ response: text }} onChange={value => update(value.response)} />}</fieldset>{error && <p role="status" className="error-text">{error}</p>}<div className="decision-actions"><button type="button" className="quiet" disabled={busy || !ready} onClick={() => void respond(true)}>Withdraw</button><button className="primary" disabled={busy || !ready}>{busy ? 'Submitting…' : 'Continue'}<ArrowUp size={14} /></button></div></form></section>;
}
export function OperationDecision({ operation, refresh, owner, onOpenBackgroundWork }: { operation: Operation; refresh: () => Promise<void>; owner?: Thread; onOpenBackgroundWork?: () => Promise<void> }) {
  const observationKey = JSON.stringify([operation.status, operation.approved, owner?.id, owner?.runId ?? null, owner?.epoch, owner?.status, owner?.accountId ?? null, owner?.modelId ?? null, owner?.projectId ?? null, owner?.workspaceId ?? null]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [unresolved, setUnresolved] = useState(false);
  const [projectTrust, setProjectTrust] = useState<ProjectTrustReadiness>();
  const trustKey = JSON.stringify([operation.threadId, operation.id, operation.revision, observationKey, owner?.mode, owner?.kind, owner?.sideParentId ?? null]);
  const trustReady = operation.kind !== 'repository.test' || projectTrust?.key === trustKey && projectTrust.allowed;
  const caption = operation.description.replace(/\s+(?:and\s+)?(?:resource\s+)?version\s+[a-f0-9]{64}\b/gi, '').replace(/\bSHA-256\s+[a-f0-9]{64}\b/gi, 'its recorded SHA-256').replace(/\b[a-f0-9]{64}\b/gi, 'its recorded hash').replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, 'the recorded operation');
  const approve = operation.status === 'prepared' && !operation.approved;
  const reconcile = operation.status === 'unknown';
  const execute = async (type: string, resolution?: 'failed' | 'cancelled') => { if (type === 'operation.approve' && !trustReady) return; setBusy(true); setError(''); try { const observed = await command(type, { operationId: operation.id, revision: operation.revision, ...(resolution ? { resolution } : {}) }, operation.threadId) as { status?: string } | undefined; if (type === 'operation.reconcile' && !resolution) setUnresolved(observed?.status === 'unknown'); await refresh(); } catch (error) { setError(messageOf(error)); } finally { setBusy(false); } };
  const transfer = operation.foregroundTransfer;
  const decideTransfer = async (decision: 'continue' | 'terminate') => { if (!transfer) return; setBusy(true); setError(''); try { await command('operation.foregroundTransfer', { operationId: operation.id, revision: operation.revision, transferRevision: transfer.revision, decision }, operation.threadId, `foreground-transfer:${operation.id}:${transfer.revision}:${decision}`); await refresh(); if (decision === 'continue') await onOpenBackgroundWork?.(); } catch (error) { setError(messageOf(error)); } finally { setBusy(false); } };
  const transferPanel = transfer ? <div className="foreground-transfer" data-transfer-state={transfer.state}><strong>Continue in background</strong><p className="muted">{transfer.state === 'PENDING' ? <>The foreground wait ended. The original process is under background custody while you choose; without a choice it is stopped after one minute. Continuing never promises survival after Gen closes; the background deadline is {new Date(transfer.deadlineMs).toLocaleString()}.</> : transfer.state === 'CONTINUED' ? 'This original process continues in Background work. It does not survive Gen closing unless a separately approved supervisor is proven.' : transfer.state === 'TERMINATED' ? 'Termination of the original process was requested; inspect Background work for the observed outcome.' : transfer.state === 'SUPERSEDED' ? 'The process finished before a transfer choice was needed.' : 'The transfer choice expired; inspect Background work for the exact outcome.'}</p>{transfer.state === 'PENDING' && <div className="decision-actions"><button type="button" className="quiet" disabled={busy} onClick={() => void decideTransfer('terminate')}>Terminate process</button><button type="button" className="primary" disabled={busy} onClick={() => void decideTransfer('continue')}>Continue in background</button></div>}</div> : null;
  if (operation.status === 'succeeded' || operation.status === 'failed' || operation.status === 'cancelled') {
    const status = operation.status === 'succeeded' ? 'Succeeded' : operation.status === 'failed' ? 'Failed' : 'Cancelled';
    return <section className="decision operation-outcome" data-operation-id={operation.id} data-operation-status={operation.status} aria-label="Operation outcome">{transferPanel}<details className="operation-receipt"><summary>
      {operation.status === 'succeeded' ? <Check size={15} aria-hidden="true" /> : operation.status === 'failed' ? <X size={15} aria-hidden="true" /> : <CircleStop size={15} aria-hidden="true" />}
      <span className="operation-outcome-status">{status}</span><span className="operation-outcome-caption">{caption}</span><ChevronDown size={14} className="operation-outcome-chevron" aria-hidden="true" />
    </summary><div className="operation-receipt-evidence"><p>{caption}</p><OperationExecutionPolicy kind={operation.kind}/><details><summary>Changes and preconditions</summary><pre>{JSON.stringify({ description: operation.description, kind: operation.kind, args: operation.args, resources: operation.resourceIds, preconditions: operation.preconditions }, null, 2)}</pre></details>{operation.result !== undefined && <details><summary>Executor result</summary><pre>{display(operation.result)}</pre></details>}{operation.error && <p className="error-text">{operation.error}</p>}<ActionDetails threadId={operation.threadId} invocationId={`operation:${operation.id}@${operation.revision}`} observationKey={observationKey} /><OperationExecutionReviewPanel operation={operation} owner={owner} lazy /></div></details></section>;
  }
  return <section className="decision" data-operation-id={operation.id} aria-label={approve ? 'Operation approval' : 'Operation outcome'}>{transferPanel}<header><span className="pending-dot" />{reconcile ? 'Inspect uncertain outcome' : approve ? 'Review operation' : 'Operation receipt'}<span className="badge">{approve ? 'Approval needed' : operation.status}</span></header><p>{caption}</p><OperationExecutionPolicy kind={operation.kind}/><details><summary>Changes and preconditions</summary><pre>{JSON.stringify({ description: operation.description, kind: operation.kind, args: operation.args, resources: operation.resourceIds, preconditions: operation.preconditions }, null, 2)}</pre></details>{operation.result !== undefined && <details><summary>Executor result</summary><pre>{display(operation.result)}</pre></details>}{operation.error && <p className="error-text">{operation.error}</p>}<ActionDetails threadId={operation.threadId} invocationId={`operation:${operation.id}@${operation.revision}`} observationKey={observationKey} />{approve && operation.kind === 'repository.test' && <OperationProjectTrust key={trustKey} operation={operation} owner={owner} ownerKey={trustKey} onReady={setProjectTrust}/>}{operation.kind === 'repository.test' && (operation.status === 'running' || operation.status === 'prepared' && operation.approved) && <OperationProjectTrustStatus key={trustKey} operation={operation} owner={owner} ownerKey={trustKey}/>}<OperationExecutionReviewPanel operation={operation} owner={owner} refreshToken={projectTrust}/>{reconcile && <p className="muted">{unresolved ? 'The outcome could not be observed. Mark it failed or cancelled to release this task, or inspect again.' : 'Inspect the actual outcome before resuming. Reconciliation reads evidence without repeating this operation.'}</p>}{error && <p role="status" className="error-text">{error}</p>}{(approve || reconcile) && <div className="decision-actions">{approve && <button className="quiet" disabled={busy} onClick={() => void execute('operation.reject')}>Decline operation</button>}<button className={approve ? 'primary' : 'secondary'} disabled={busy || approve && !trustReady} onClick={() => void execute(reconcile ? 'operation.reconcile' : 'operation.approve')}>{busy ? 'Checking…' : reconcile ? 'Inspect outcome' : 'Approve operation'}{approve && <Check size={14} />}</button>{reconcile && unresolved && <><button className="quiet" disabled={busy} onClick={() => void execute('operation.reconcile', 'cancelled')}>Mark outcome cancelled</button><button className="quiet" disabled={busy} onClick={() => void execute('operation.reconcile', 'failed')}>Mark outcome failed</button></>}</div>}</section>;
}

function ResourcePicker({ threadId, close, refresh, opener }: { threadId: string; close: () => void; refresh: () => Promise<void>; opener: HTMLElement | null }) {
  useEffect(() => () => { requestAnimationFrame(() => { if (opener?.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true }); }); }, [opener]);
  const [path, setPath] = useState('');
  const [kind, setKind] = useState('project');
  const [writable, setWritable] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <Dialog title="Add a resource" close={close}><p className="muted">Choose a local file, project, or SQLite database for this thread. Access is scoped to the path you grant.</p><form onSubmit={event => { event.preventDefault(); setBusy(true); void command('resource.grant', { path, kind, writable }, threadId).then(async () => { await refresh(); close(); }).catch(error => setError(messageOf(error))).finally(() => setBusy(false)); }}><label className="field">Resource type<Select aria-label="Resource type" value={kind} onValueChange={setKind} options={[{value:"project",label:"Project folder"},{value:"file",label:"File"},{value:"database",label:"SQLite database"},{value:"export",label:"Export folder"}]}/></label><label className="field">Absolute local path<input autoFocus required value={path} onChange={event => setPath(event.target.value)} placeholder="C:\Users\you\Documents\project" /></label><label className="check-field"><input type="checkbox" checked={writable} onChange={event => setWritable(event.target.checked)} />Allow approved changes</label><p className="muted">Mutations still require approval for each prepared operation.</p>{error && <p role="alert" className="error-text">{error}</p>}<footer className="dialog-actions"><button type="button" className="quiet" onClick={close}>Cancel</button><button className="primary" disabled={busy}>{busy ? 'Granting…' : 'Add resource'}</button></footer></form></Dialog>;
}

type PrepareThread = (id: string) => Promise<unknown>;
type SendErrorPayload = { content: string; modelId: string; threadId: string; retry: () => Promise<unknown>; accepted: () => Promise<unknown> };
type ComposerFocusRestore={caret:number;origin:Element|null;composing:()=>boolean};
const composerFocusRestores=new Map<string,ComposerFocusRestore>();
function trackComposerFocusRestore(key:string,caret:number,origin:Element|null,composing:()=>boolean=()=>false){
 composerFocusRestores.set(key,{caret,origin,composing});
}
function takeComposerFocusRestore(key:string){
 const restore=composerFocusRestores.get(key);
 if(restore)composerFocusRestores.delete(key);
 return restore;
}
const acceptedSendUpdateError = "The message was sent, but the conversation could not finish updating.";
type ProjectSelection = {threadId?:string;opener:HTMLElement|null;prepare?:PrepareThread;initialActiveProjectId?:string};
type ComposerChangesAvailability=(threadId:string,available:boolean)=>void;
/** Model resolution context handed to composers for provenance and notices (issue #1481). */
interface ComposerModelResolution {
 source?: ModelSource; reasoningDropped?: boolean; thinkingLevel?: string; droppedLevel?: string;
 projectId?: string | null; projectName?: string; projectColor?: string;
 projectDefault?: { modelId: string; thinkingLevel: string | null } | null;
}
const emptyComposerState: ComposerState = {draft: '', ready: false, busy: false, stopping: false, error: '', retry: false};
// Workspace-error banners exit through ui-item-out before unmounting (spec B1).
// The render prop receives the leaving flag so callers can set data-leaving
// without cloneElement, which the UI architecture lint policy forbids.
function DeferredUnmount({open,render}:{open:boolean;render:(leaving:boolean,onExitEnd:()=>void)=>ReactNode}){
 const [leaving,setLeaving]=useState(false),prev=useRef(open);
 if(prev.current!==open){
  prev.current=open;
  if(!open){
   const animated=!reducedMotion()&&document.querySelector('.app-shell')?.getAttribute('data-panel-animations')!=='false';
   if(animated)setLeaving(true);
  }else if(leaving)setLeaving(false);
 }
 if(open)return render(false,()=>setLeaving(false));
 return leaving?render(true,()=>setLeaving(false)):null;
}
// Same-button send/stop swap: the button persists, only its icon cross-fades (spec D6).
function SendStopButton({working,busy,label,title,disabled,ariaKeyShortcuts,ariaDescribedBy,onClick}:{working:boolean;busy:boolean;label:string;title?:string;disabled?:boolean;ariaKeyShortcuts?:string;ariaDescribedBy?:string;onClick:()=>void}){
 const iconKey=working?'stop':busy?'busy':'send';
 const [leaving,setLeaving]=useState<string|null>(null),prev=useRef(iconKey);
 useLayoutEffect(()=>{
  if(prev.current!==iconKey){if(!reducedMotion()&&document.querySelector('.app-shell')?.getAttribute('data-panel-animations')!=='false')setLeaving(prev.current);prev.current=iconKey;}
 },[iconKey]);
 const icon=(key:string)=>key==='stop'?<CircleStop size={20}/>:key==='busy'?<LoaderCircle size={17} className="spinning"/>:<ArrowUp size={19}/>;
 return <button type="button" className={`send-button${working?' stop-button':''}`} aria-label={label} disabled={disabled} title={title} aria-keyshortcuts={ariaKeyShortcuts} aria-describedby={ariaDescribedBy} onClick={onClick}>{leaving&&<span className="send-swap-icon" data-leaving aria-hidden="true" onAnimationEnd={()=>setLeaving(null)}>{icon(leaving)}</span>}<span className="send-swap-icon" key={iconKey}>{icon(iconKey)}</span></button>;
}
function Composer({ starterInput, modelPickerRequest, onModelPickerOpened, sharedComposers, onComposerChangesAvailability, thread, models, modelId, setModelId, snapshot, ensureThread, busy: externalBusy, runAction, refresh, setup, openResource, inspectChanges, reportError,onSide, predictionBlocked, selectProject, usageOpen=false, onShowUsage, onNewTask, modelResolution, onEditProjectDefaults, restoredSurface=false, dockRef, onSendError, openPullRequestPanel, compactionOutcome, onCompactionInspectorOpenChange }: { starterInput?:{current:((value:string)=>void)|null}; usageOpen?:boolean; onShowUsage?:()=>void; modelResolution?:ComposerModelResolution; onEditProjectDefaults?:()=>void; modelPickerRequest?:number; onModelPickerOpened?:(request:number)=>void; sharedComposers?: SharedAgentComposers; onComposerChangesAvailability?:ComposerChangesAvailability; selectProject?:(id:string|undefined,opener?:HTMLElement|null,prepare?:PrepareThread)=>void; predictionBlocked: boolean; thread: Thread | undefined; models: ModelInfo[]; modelId: string; setModelId: (id: string) => void; snapshot: Snapshot; ensureThread: (prepare: PrepareThread) => Promise<string>; busy: boolean; runAction: (action: () => Promise<void>) => Promise<void>; refresh: () => Promise<void>; setup: () => void; openResource: (id: string, opener?: HTMLElement | null) => void; browseProject:(id:string)=>void;inspectChanges:()=>void; reportError: (error: string) => void;onSide:(content:string)=>Promise<void>; onNewTask?:(modelId:string)=>void; restoredSurface?:boolean; dockRef?:(el:HTMLElement|null)=>void; onSendError?: (payload: SendErrorPayload) => void; openPullRequestPanel?:()=>void; compactionOutcome?: CompactionOutcomeV1; onCompactionInspectorOpenChange?:(threadId:string,open:boolean)=>void }) {
  const key = thread?.id ?? 'new';
  const compact = useContext(PaneCompactContext);
  const draftsReasonId = useId();
  const sendReasonId = useId();
  const workbench = useSourceWorkbench();
  const draftProject=useProjectContext(thread?.projectId,thread?.id,thread?.workspaceId);
  // The journal is browser-profile/origin local; project context supplies the actual working copy.
  const savedDraftSlot=savedDraftSlotState(thread,draftProject);
  const savedDraftOwner=savedDraftSlot==='ready'&&thread?{profileId:window.location.origin,accountId:thread.accountId??null,threadId:thread.id,projectId:thread.projectId??null,workingCopyId:thread.projectId?draftProject.context?.workingCopy?.id??null:null}:undefined;
  const draftTarget = useRef(key);
  const pendingSend = useRef(commandIdentity());
  const [localDraft, setDraft] = useState('');
  const working = Boolean(thread?.runId) || thread?.status === 'working';
  const sharedTarget = useMemo<ConversationComposerTarget | undefined>(() => thread ? {kind: 'conversation', projectId:thread.projectId, workspaceId:thread.workspaceId, threadId: thread.id, modelId, working} : undefined, [thread?.id, thread?.projectId, thread?.workspaceId, modelId, working]);
  const sharedState = useSyncExternalStore(useCallback(listener => sharedComposers && sharedTarget ? sharedComposers.subscribe(sharedTarget, listener) : () => {}, [sharedComposers, sharedTarget]), useCallback(() => sharedComposers && sharedTarget ? sharedComposers.getSnapshot(sharedTarget) : emptyComposerState, [sharedComposers, sharedTarget]));
  const shared = Boolean(sharedComposers && sharedTarget), draft = shared ? sharedState.draft : localDraft;
  const busy = externalBusy || shared && (sharedState.busy || sharedState.stopping);
  useEffect(() => {if (sharedComposers && sharedTarget) void sharedComposers.prepare(sharedTarget);}, [sharedComposers, sharedTarget]);
  const draftLatest=useRef(draft);draftLatest.current=draft;
  const [thinkingLevel,setThinkingLevel]=useState(thread?.thinkingLevel??'');const thinkingEdited=useRef(false),thinkingLatest=useRef(thinkingLevel);thinkingLatest.current=thinkingLevel;
  useEffect(()=>{let active=true;void Promise.all([journalRead<string>('thinking:'+key),journalRead<string>(thinkingExplicitKey(key))]).then(([value,flag])=>{if(!active||thinkingEdited.current)return;if(flag!==undefined){thinkingEdited.current=true;setThinkingLevel(value??thread?.thinkingLevel??'');}else setThinkingLevel(modelResolution?.source==='project'?modelResolution.thinkingLevel??value??thread?.thinkingLevel??'':value??thread?.thinkingLevel??'');}).catch(()=>{});return()=>{active=false;};},[key,modelResolution?.source,modelResolution?.thinkingLevel]);
  const chooseThinking=(value:string)=>{thinkingEdited.current=true;setThinkingLevel(value);void journalWrite('thinking:'+draftTarget.current,value).catch(()=>{});void journalWrite(thinkingExplicitKey(draftTarget.current),'1').catch(()=>{});};
  const [localReady, setReady] = useState(false);
  const ready = shared ? sharedState.ready : localReady;
  useLayoutEffect(()=>{
    if(!thread?.id||!onComposerChangesAvailability)return;
    onComposerChangesAvailability(thread.id,ready&&!busy);
    return()=>onComposerChangesAvailability(thread.id,false);
  },[thread?.id,ready,busy,onComposerChangesAvailability]);
  const [localError, setError] = useState('');
  const error = localError || (shared ? sharedState.error : '');
  const [localResumeRequired, setLocalResumeRequired] = useState(false);
  const resumeRequired = localResumeRequired || (shared ? Boolean(sharedState.resumeRequired) : false);
  const [localExcerpts,setLocalExcerpts]=useState<TerminalExcerpt[]>([]),[excerptsReady,setExcerptsReady]=useState(false);
  const excerpts=shared?sharedState.excerpts??[]:localExcerpts;
  useEffect(()=>{if(shared)return;let current=true;setExcerptsReady(false);const accept=(value:unknown)=>{try{setLocalExcerpts(readTerminalExcerpts(value));setExcerptsReady(true);}catch{setExcerptsReady(false);setError('Terminal excerpts could not be recovered. Keep this workspace open.');}};const unsubscribe=journalSubscribe(excerptDraftKey(key),accept);void journalReadRecord(excerptDraftKey(key)).then(record=>{if(current)accept(record?.value);}).catch(()=>{if(current)setError('Terminal excerpts could not be recovered. Keep this workspace open.');});return()=>{current=false;unsubscribe();};},[key,shared]);
  const updateExcerpt=(id:string,text?:string)=>sharedComposers&&sharedTarget?(text===undefined?sharedComposers.removeExcerpt(sharedTarget,id):sharedComposers.editExcerpt(sharedTarget,id,text)):changeTerminalExcerpts(key,current=>text===undefined?current.filter(e=>e.id!==id):current.map(e=>e.id===id?editTerminalExcerpt(e,text):e));
  const [localPastes,setLocalPastes]=useState<PastedText[]>([]),[pastesReady,setPastesReady]=useState(false);
  const pastes=shared?sharedState.pastes??[]:localPastes;
  useEffect(()=>{if(shared)return;let current=true;setPastesReady(false);const accept=(value:unknown)=>{try{setLocalPastes(readPastedTexts(value));setPastesReady(true);}catch{setPastesReady(false);setError('Pasted text drafts could not be recovered. Keep this workspace open.');}};const unsubscribe=journalSubscribe(pasteDraftKey(key),accept);void journalReadRecord(pasteDraftKey(key)).then(record=>{if(current)accept(record?.value);}).catch(()=>{if(current)setError('Pasted text drafts could not be recovered. Keep this workspace open.');});return()=>{current=false;unsubscribe();};},[key,shared]);
  const updatePaste=(id:string,text?:string)=>{justCollapsed.current=undefined;return sharedComposers&&sharedTarget?(text===undefined?sharedComposers.removePaste(sharedTarget,id):sharedComposers.editPaste(sharedTarget,id,text)):changePastedTexts(draftTarget.current,current=>text===undefined?current.filter(p=>p.id!==id):current.map(p=>p.id===id?{...p,text}:p));};
  const justCollapsed=useRef<{id:string;caret:number;draft:string;generation:string|undefined;text:string}|undefined>(undefined),inlineOverride=useRef<number|undefined>(undefined);
  const [pasteCaption,setPasteCaption]=useState(''),[pasteAnnouncement,setPasteAnnouncement]=useState(''),pasteCaptionTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const announcePaste=(lines:number)=>{const mod=/mac/i.test(navigator.platform)?'⌘Z':'Ctrl+Z';setPasteAnnouncement(`Pasted ${lineLabel(lines)} as an attachment. Press ${mod} to paste inline.`);setPasteCaption(`Pasted as attachment · ${mod} to paste inline`);clearTimeout(pasteCaptionTimer.current);pasteCaptionTimer.current=setTimeout(()=>{setPasteCaption('');setPasteAnnouncement('');},6000);};
  const insertPasteText=(text:string)=>{const area=input.current;if(!area)return;const wasBrowsing=promptHistory.browsing;if(wasBrowsing)promptHistory.onDraftChange();const base=wasBrowsing?draftLatest.current:area.value;const result=insertDraftText(base,text,wasBrowsing?base.length:area.selectionStart);area.focus();updateDraft(result.text);requestAnimationFrame(()=>{area.setSelectionRange(result.caret,result.caret);});};
  const [contextOpen, setContextOpen] = useState(false);
  useEffect(() => {
    if (!thread || !contextOpen) return;
    onCompactionInspectorOpenChange?.(thread.id, true);
    return () => onCompactionInspectorOpenChange?.(thread.id, false);
  }, [thread, contextOpen, onCompactionInspectorOpenChange]);
  const memoryPrompt = useMemo(() => {try {return serializeComposerPrompt(draft, pastes, excerpts);} catch {return undefined;}}, [draft, pastes, excerpts]);
  const memoryOwner = thread?.projectId && !threadParent(thread) && !delegatedThread(thread) && draftProject.context?.threadId === thread.id && draftProject.context.project.id === thread.projectId && draftProject.context.project.authority.kind === 'local' ? {projectId: thread.projectId, threadId: thread.id, accountId: thread.accountId ?? null} : undefined;
  const preparedMemory = useProjectMemoryPreparation(memoryOwner && memoryPrompt !== undefined && modelId ? {owner: memoryOwner, prompt: memoryPrompt, modelId, thinkingLevel: thinkingLevel || null, ownerVersion: JSON.stringify([thread?.epoch, thread?.sessionPath, thread?.workspaceId, Object.entries(snapshot.settings.selectedAccounts ?? {}).sort(([left], [right]) => left.localeCompare(right))])} : undefined, contextOpen, busy || working || Boolean(shared && sharedState.retry));
  const contextAnchor = useRef<HTMLButtonElement>(null);
  const preferences = getPreferences(snapshot.settings);

  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null), commands = useRef<ComposerCommandsHandle>(null), modelPicker = useRef<ModelPickerHandle>(null), historySearch = useRef<PromptHistorySearchHandle>(null), openedModelRequest = useRef<number | undefined>(undefined);
  const [skillOwner,setSkillOwner]=useState(key);
  const dismissedModelNotice=useRef<Set<string>>(new Set());const[,setModelNoticeTick]=useState(0);
  useEffect(()=>{dismissedModelNotice.current=new Set();},[key]);
  const localSkills = useComposerSkills(skillOwner, !shared), skills = shared ? sharedState.skills ?? [] : localSkills.skills;
  const skillsReady = shared || localSkills.ready;
  const retry = shared && sharedState.retry;
  const [draftMode,setDraftMode]=useState<'plan'|'build'>('build');
  useEffect(()=>{if(thread)return;let active=true;void journalRead<string>('mode:'+key).then(value=>{if(active)setDraftMode(value==='plan'?'plan':'build');}).catch(()=>{});return()=>{active=false;};},[key,thread?.id]);
  useEffect(()=>{if(modelPickerRequest===undefined||openedModelRequest.current===modelPickerRequest||!models.length||working||busy)return;openedModelRequest.current=modelPickerRequest;modelPicker.current?.open();onModelPickerOpened?.(modelPickerRequest);},[modelPickerRequest,models,working,busy,onModelPickerOpened]);
  const file = useRef<HTMLInputElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const resources = snapshot.resources.filter(item => item.threadId === thread?.id);
  const catalogEmpty = models.length === 0, selectionMissing = !catalogEmpty && Boolean(modelId) && !models.some(model => model.id === modelId), boundCatalogEmpty = catalogEmpty && Boolean(thread?.modelId), unboundCatalogEmpty = catalogEmpty && !thread?.modelId;
  const unavailable = boundCatalogEmpty || unboundCatalogEmpty || selectionMissing || !models.some(model => model.id === modelId);
  const enhanceModelId = thread?.modelId ?? modelId;
  const enhanceSupported = isSubscriptionProviderId(enhanceModelId.split('/')[0]);
  const draftBytes = useMemo(() => new TextEncoder().encode(draft).length, [draft]);
  const enhanceEligible = ready && !busy && !working && !unavailable && enhanceSupported;
  const enhanceButton = useRef<HTMLButtonElement>(null);
  const [composing, setComposing] = useState(false);
  const enhance = useComposerEnhance({
    journalKey: `draft:${draftTarget.current}`,
    owner: () => JSON.stringify([draftTarget.current, thread?.id ?? null, thread?.projectId ?? null, thread?.workspaceId ?? null, enhanceModelId, shared]),
    text: () => draftLatest.current,
    target: () => thread ? { kind: 'thread' as const, threadId: thread.id, ...(thread.modelId ? {} : { modelId }) } : { kind: 'new' as const, modelId },
    eligible: () => enhanceEligible,
    input, button: enhanceButton,
  });
  useEffect(() => { enhance.invalidate(); }, [key, thread?.id, thread?.epoch, thread?.modelId, thread?.accountId, thread?.projectId, thread?.workspaceId, modelId, shared]);
  useEffect(() => { if (busy || working || !ready) enhance.invalidate(); }, [busy, working, ready]);
  const enhanceDisabled = !enhanceEligible || composing || !draft.trim() || draftBytes > ENHANCE_MAX_DRAFT_BYTES;
  const enhanceReason = draft.trim() && !enhance.pending && ready && !busy && !working && !enhanceSupported ? ENHANCE_UNAVAILABLE_TEXT : '';
  const project=resources.find(resource=>resource.kind==='project');const changes=useMemo(()=>recordedChangeSummary(snapshot.data,thread?.id),[snapshot.data,thread?.id]);
  const historyTitles = useMemo(() => new Map(snapshot.threads.map(item => [item.id, item.title])), [snapshot.threads]);
  useEffect(()=>{const model=models.find(model=>model.id===modelId);if(model&&thinkingLevel&&!model.thinkingLevels?.includes(thinkingLevel))chooseThinking('');},[models,modelId,thinkingLevel]);
  useEffect(() => { if (shared) return; let current = true; void journalRead<string>(`draft:${key}`).then(value => { if (current) { setDraft(value ?? ''); setReady(true); } }).catch(() => { if (current) { setReady(true); setError('Draft recovery is unavailable. Keep this tab open until your message is sent.'); } }); return () => { current = false; }; }, [key, shared]);
  const emptyConversation = !thread || (!snapshot.messages.some(message => message.threadId === thread.id) && !snapshot.messagesTruncated?.[thread.id]);
  const hasReplies = Boolean(thread) && !emptyConversation;
  const autofocusKey = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (autofocusKey.current === key) return;
    if (!emptyConversation || !ready || busy || working || predictionBlocked) return;
    if (draft || document.querySelector('[role="dialog"],.ui-modal')) { autofocusKey.current = key; return; }
    // A floating/docked surface remounting on restore must not steal focus it did not ask for.
    if (restoredSurface && navigator.userActivation?.isActive === false) return;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) return;
    autofocusKey.current = key;
    input.current?.focus({ preventScroll: true });
  }, [key, emptyConversation, ready, busy, working, predictionBlocked, draft, restoredSurface]);
  useLayoutEffect(() => {
    const restore=composerFocusRestores.get(key);
    if(!restore)return;
    const textarea=input.current,form=textarea?.closest('form');
    if(!textarea||!form||!ready||textarea.disabled)return;
    takeComposerFocusRestore(key);
    if(restore.composing()||predictionBlocked||document.querySelector('[role="dialog"],.ui-modal'))return;
    const active=document.activeElement;
    if(active instanceof HTMLElement&&active!==document.body&&active!==restore.origin&&active!==textarea)return;
    textarea.focus({preventScroll:true});
    textarea.setSelectionRange(restore.caret,restore.caret);
  });
  useEffect(() => shared ? undefined : journalSubscribe(`draft:${key}`, value => { if (draftTarget.current === key) { prediction.dismiss(); setDraft(typeof value === 'string' ? value : ''); } }), [key, shared]);
  const promptHistory = usePromptHistory({ messages: snapshot.messages, threads: snapshot.threads, truncated: snapshot.messagesTruncated?.[thread?.id ?? ''] ?? 0, threadId: thread?.id, draft, write: value => updateDraft(value), input, disabled: !ready || busy });
  const prediction = useComposerPrediction({ thread, snapshot, modelId, enabled: preferences.composerPredictions, ready, blocked: predictionBlocked || busy || unavailable || contextOpen || promptHistory.browsing || enhance.pending, draft, generation: journalGeneration(`draft:${key}`), input });
  useLayoutEffect(() => {
    const textarea = input.current;
    if (!textarea) return;
    const resize = () => {
      textarea.style.height = 'auto';
      const limit = Number.parseFloat(getComputedStyle(textarea).maxHeight) || 220;
      if (ghost.current) ghost.current.hidden = false;
      const previewHeight = ghost.current?.scrollHeight ?? 0;
      const oversizedPreview = previewHeight > limit;
      // A whole-message preview must be fully visible before it can be accepted.
      if (ghost.current) ghost.current.hidden = oversizedPreview;
      if (oversizedPreview) prediction.dismiss();
      textarea.style.height = `${Math.min(limit, Math.max(textarea.scrollHeight, oversizedPreview ? 0 : previewHeight))}px`;
    };
    resize(); const observer = new ResizeObserver(resize); observer.observe(textarea.parentElement!); if (ghost.current) observer.observe(ghost.current);
    return () => observer.disconnect();
  }, [draft, prediction.candidate, preferences.fontSize, preferences.promptFont]);
  const updateDraft = (value: string) => { prediction.dismiss(); justCollapsed.current=undefined; setPasteCaption(''); draftLatest.current = value; setDraft(value); if (sharedComposers && sharedTarget) {void sharedComposers.edit(sharedTarget, value); return;} void journalWrite(`draft:${draftTarget.current}`, value).catch(() => setError('Draft could not be stored locally. Keep this tab open.')); };
  useLayoutEffect(() => {
    if (!starterInput) return;
    starterInput.current = ready ? value => {
      updateDraft(value);
      const element = input.current;
      requestAnimationFrame(() => { if (element?.isConnected && element.value === value) { element.focus(); element.setSelectionRange(value.length, value.length); } });
    } : null;
    return () => { starterInput.current = null; };
  });
  const acceptPrediction = () => {
    // Recheck synchronously if zoom, font loading or resize beats the observer.
    if (ghost.current && input.current && (ghost.current.hidden || ghost.current.scrollHeight > input.current.clientHeight)) { prediction.dismiss(); return false; }
    const value = prediction.take(); if (value === null) return false; updateDraft(value); requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(value.length, value.length); }); return true;
  };
  const migrateDraft = async (id: string, fallback = draft, retireSource = false) => {
    const source = id !== key ? await journalReadRecord<string>(`draft:${key}`) : undefined;
    // New keystrokes follow the copied draft while snapshot/selection is pending.
    draftTarget.current = id;setSkillOwner(id);
    if(id!==key){
      await journalWrite('thinking:'+id,thinkingLatest.current);
      const chosen=await journalReadRecord(modelChoiceKey(key));
      if(chosen){await journalWrite(modelChoiceKey(id),chosen.value);if(retireSource)await journalCompareAndSwap(modelChoiceKey(key),chosen.generation,'');}
      const explicit=await journalReadRecord(thinkingExplicitKey(key));
      if(explicit){await journalWrite(thinkingExplicitKey(id),explicit.value);if(retireSource)await journalCompareAndSwap(thinkingExplicitKey(key),explicit.generation,'');}
      const selected=await journalReadRecord(skillDraftKey(key));
      await journalWrite(skillDraftKey(id),readSkillBindings(selected?.value));
      if(retireSource&&selected)await journalCompareAndSwap(skillDraftKey(key),selected.generation,[]);
      const pasted=await journalReadRecord(pasteDraftKey(key));
      await journalWrite(pasteDraftKey(id),readPastedTexts(pasted?.value));
      if(retireSource&&pasted)await journalCompareAndSwap(pasteDraftKey(key),pasted.generation,[]);
      if(!thread&&draftMode==='plan')await command('thread.mode',{mode:'plan'},id);
    }
    const generation = id !== key ? await journalWrite(`draft:${id}`, source?.value ?? fallback) : journalGeneration(`draft:${key}`);
    if (id !== key && retireSource && source) await journalCompareAndSwap(`draft:${key}`, source.generation, '');
    return { source, generation };
  };
  const fail = (cause: unknown) => { setError(messageOf(cause)); setLocalResumeRequired(cause instanceof ApiError && cause.code === 'RESUME_REQUIRED'); };
  const dismissError = () => { setError(''); setLocalResumeRequired(false); if (sharedComposers && sharedTarget) sharedComposers.clearError(sharedTarget); };
  const [resuming, setResuming] = useState(false);
  const resume = () => {
    if (!thread || !modelId || resuming) return;
    dismissError(); setResuming(true);
    void journalRead<string>('thinking:'+thread.id).then(level=>command('run.resume',{modelId,thinkingLevel:level===undefined?(thread.thinkingLevel??null):(level||null)},thread.id)).then(()=>refresh()).catch(cause=>{fail(cause);toast("Couldn't resume. Try again",{tone:'error',durationMs:5000,action:{label:'Retry',onClick:resume}});}).finally(()=>setResuming(false));
  };
  const effectiveDraft = promptHistory.browsing ? promptHistory.shown : draft;
  const send = async () => {
    enhance.invalidate();
    if (busy || !skillsReady || !shared&&(!excerptsReady||!pastesReady) || !effectiveDraft.trim() && !excerpts.length && !pastes.length && !retry) return;
    if (promptHistory.browsing) promptHistory.onDraftChange();
    const sideCommand=!retry&&/^\/(?:btw|side)(?:\s|$)/i.exec(effectiveDraft.trim());
    if(sideCommand){
      if(!thread){setError('Start a main conversation before asking a side question.');return;}
      if(skills.length){setError('Selected skills apply only to the main conversation. Remove them before sending a side question.');return;}
      if(pastes.length){setError("Side questions can't include pasted text. Insert it as text or remove it.");return;}
      const generation=journalGeneration(`draft:${key}`);setError('');
      try{await onSide(effectiveDraft.trim().slice(sideCommand[0].length).trim());await journalCompareAndSwap(`draft:${key}`,generation,'');}catch(cause){fail(cause);}
      return;
    }
    if (working && workbench?.draft?.sendMode !== 'AFTER_CURRENT' || unavailable) return;
    const composerForm=input.current?.closest('form'),restoreFocus=Boolean(composerForm&&composerForm.contains(document.activeElement)),restoreCaret=input.current?.selectionStart??0,restoreOrigin=document.activeElement;
    const composingAfterSend={composing:false};
    const compositionStarted=()=>{composingAfterSend.composing=true;};
    document.addEventListener('compositionstart',compositionStarted,true);
    try{await runAction(async () => {
      setError('');
      const submittedDraft = effectiveDraft, submittedSkills = skills.slice(), submittedThinking = thinkingLatest.current || null;
      const submittedGeneration = journalGeneration(`draft:${key}`), submittedExcerptGeneration = journalGeneration(excerptDraftKey(key)), submittedPasteGeneration = journalGeneration(pasteDraftKey(key));
      let submittedPrompt = submittedDraft;
      let failedSend: SendErrorPayload | undefined, accepted = false, submittedThreadId: string | undefined;
      const queueFocusRestore=(id:string,success:boolean)=>{if(restoreFocus)trackComposerFocusRestore(id,success?0:restoreCaret,restoreOrigin,()=>composingAfterSend.composing);};
      try {
        const submittedExcerpts=readTerminalExcerpts(excerpts,thread?.projectId?{projectId:thread.projectId,threadId:thread.id}:undefined);
        const submittedPastes=readPastedTexts(pastes);
        submittedPrompt = serializeComposerPrompt(submittedDraft, submittedPastes, submittedExcerpts);
        const requestContextId = retry ? undefined : preparedMemory.requestContextId({prompt: submittedPrompt, modelId, thinkingLevel: submittedThinking});
        let migrated: Awaited<ReturnType<typeof migrateDraft>> | undefined;
        const id = await ensureThread(async id => { migrated = await migrateDraft(id, submittedDraft, true); });
        submittedThreadId=id;

        if (sharedComposers) {
          const target: ConversationComposerTarget = {kind: 'conversation', projectId:thread?.projectId, workspaceId:thread?.workspaceId, threadId: id, modelId, working};
          await sharedComposers.prepare(target); await sharedComposers.submit(target, {sourceContextVisible:Boolean(workbench?.draft&&workbench.owner?.threadId===id),thinkingLevel: submittedThinking, ...(requestContextId ? {requestContextId} : {}),submission:{content:submittedDraft,generation:id===key?submittedGeneration:migrated&&migrated.source?.generation===submittedGeneration?migrated.generation:undefined,skills:submittedSkills,excerpts:submittedExcerpts,excerptGeneration:submittedExcerptGeneration,pastes:submittedPastes,pasteGeneration:submittedPasteGeneration}});
          const completion=sharedComposers.getSnapshot(target);
          queueFocusRestore(id,!completion.error&&!completion.retry);
          await refresh(); return;
        }
        if(workbench?.draft?.sourceRefs.length||workbench?.draft?.sendMode==='AFTER_CURRENT')throw Error('Source-aware sending is unavailable in this composer. The draft was retained.');
        const sendPayload = { content: submittedPrompt, modelId, thinkingLevel:submittedThinking, ...(requestContextId ? {requestContextId} : {}), ...(submittedSkills.length?{skills:submittedSkills.map(binding=>binding.ref)}:{}) };
        failedSend = {content:submittedPrompt,modelId,threadId:id,retry:()=>command('message.send',sendPayload,id,pendingSend.current.issue({type:'message.send',threadId:id,payload:sendPayload})),accepted:async()=>{
          pendingSend.current.settle();
          await clearAcceptedSkills(skillDraftKey(id),submittedSkills);
          await clearAcceptedExcerpts(id,submittedExcerptGeneration);
          await clearAcceptedPastes(id,submittedPastes);
          await journalCompareAndSwap(`draft:${key}`, submittedGeneration, '');
          if (id !== key && migrated && migrated.source?.generation === submittedGeneration) await journalCompareAndSwap(`draft:${id}`, migrated.generation, '');
        }};
        await failedSend.retry(); accepted = true;
        await failedSend.accepted();
        queueFocusRestore(id,true);
        await refresh();
      } catch (error) {
        // A thrown send never leaks its exception text into the transcript:
        // the owning thread renders a fixed-copy .send-error-row with retry.
        console.error(error);
        queueFocusRestore(submittedThreadId??key,accepted);
        if (failedSend && !accepted && onSendError) onSendError(failedSend);
        else if (accepted) fail(Error(acceptedSendUpdateError));
        else fail(onSendError ? Error('The conversation could not finish updating. Review the retained draft before sending again.') : error);
        if (key === 'new') reportError(messageOf(error));
      }
    });}finally{document.removeEventListener('compositionstart',compositionStarted,true);}
  };
  const upload = async (files: FileList | File[]) => {
    const selectedFiles = Array.from(files);
    await runAction(async () => {
      setError('');
      try {
        for (const item of selectedFiles) if (item.size > 20 * 1024 * 1024) throw new Error(`${item.name} is larger than the 20 MB attachment limit.`);
        const id = await ensureThread(id => migrateDraft(id, draft, true));
        for (const item of selectedFiles) {
          const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1] ?? ''); reader.onerror = () => reject(reader.error); reader.readAsDataURL(item); });
          await command('resource.upload', { name: item.name, mimeType: item.type || 'application/octet-stream', base64 }, id);
        }
        await refresh();
      } catch (error) { fail(error); if (key === 'new') reportError(messageOf(error)); }
    });
  };
  const addResource = () => {
    const opener = document.activeElement as HTMLElement | null;
    return runAction(async () => {
      try { const id = await ensureThread(id => migrateDraft(id, draft, true)); openResource(id, opener); }
      catch (error) { reportError(messageOf(error)); }
    });
  };
  const chooseMode=async(mode:'plan'|'build')=>{
    if(working||busy)throw Error('Wait for the active run to finish to change mode.');
    if(!thread){await journalWrite('mode:'+key,mode);setDraftMode(mode);return;}
    await command('thread.mode',{mode},thread.id);await refresh();
  };
  const [publishReview,setPublishReview]=useState<{projectId:string;threadId:string}|null>(null);
  const [publishTick,setPublishTick]=useState(0);
  const handlePublished=useCallback(()=>setPublishTick(value=>value+1),[]);
  const preparePR=async()=>{
    const projectId=thread?.projectId;
    if(projectId&&thread){
      // workspace.publishV1: a writable managed copy opens the review sheet; other states keep the prompt-insertion behaviour.
      try{await loadPublishDraft(projectId,thread.id);setPublishReview({projectId,threadId:thread.id});return;}catch(cause){
        if(cause instanceof ApiError&&cause.code==='GITHUB_AUTH_REQUIRED'){setPublishReview({projectId,threadId:thread.id});return;}
        if(!(cause instanceof ApiError&&(cause.code==='CAPABILITY_DENIED'||cause.code==='PROJECT_READ_ONLY'||cause.code==='NOT_FOUND')))throw cause;
      }
    }
    const intent='Create a pull request for the current changes.';const current=draftLatest.current;updateDraft(current.startsWith(intent)?current:intent+(current.trim()?'\n\n'+current:''));input.current?.focus();
  };

  // R13: surfaces (e.g. the secret check sheet) insert requests into this thread's
  // draft through the registry - insert only, never send.
  useEffect(()=>{if(!thread)return;const target={threadId:thread.id,insert:(text:string)=>{const current=draftLatest.current;updateDraft(current.startsWith(text)?current:text+(current.trim()?'\n\n'+current:''));input.current?.focus();}};return registerComposerInsert(target);},[thread?.id]);

  return <div className="composer-dock" data-composer-thread={thread?.id} ref={dockRef}>
    {publishReview&&<PublishReviewSheet projectId={publishReview.projectId} threadId={publishReview.threadId} onClose={()=>setPublishReview(null)} onPublished={handlePublished}/>}
    {thread?.projectId&&<ThreadPullRequestCard key={publishTick} projectId={thread.projectId} threadId={thread.id} onOpenPanel={openPullRequestPanel}/>}
    {thread && !working && ['stopped', 'interrupted', 'failed'].includes(thread.status) && <div className="resume-strip" role="status"><span>{thread.status === 'interrupted' ? 'This session was interrupted.' : thread.status === 'stopped' ? 'Agent stopped. Your work is saved.' : 'The agent could not finish this run.'}</span><button className="secondary" disabled={!modelId || resuming} title={!modelId ? 'Choose an available model before resuming.' : undefined} onClick={resume} aria-busy={resuming || undefined}>{resuming ? <><Spinner size={12} />Resuming…</> : <>Resume<ChevronRight size={13} /></>}</button></div>}
    {localSkills.error&&!shared&&<p role="alert" className="composer-error">{localSkills.error}</p>}
    {error && <div className="composer-error" role="alert"><span>{error}</span><span className="composer-error-actions">{resumeRequired&&thread&&<button className="quiet" disabled={!modelId} onClick={resume}>Resume thread</button>}<button className="icon-button" aria-label="Dismiss composer error" onClick={dismissError}><X size={14} /></button></span></div>}
    {working && draft.trim() && !(workbench?.enabled && workbench.draft?.sendMode === 'AFTER_CURRENT') && !/^\/(?:btw|side)(?:\s|$)/i.test(draft.trim()) && <p className="composer-hint">The agent is working. Start the message with /btw to send a side question.</p>}
    <ComposerView className={dragging ? 'dragging' : ''} onSubmit={event => { event.preventDefault(); void send(); }} onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={event => { event.preventDefault(); setDragging(false); if (event.dataTransfer.files.length) void upload(event.dataTransfer.files); }}>
      <WorkbenchComposer title={displayThreadTitle(thread)} working={working} disabled={busy||!ready||retry}/>
      <ComposerAttachments resources={resources} excerpts={excerpts} pastes={pastes} disabled={busy||!ready||retry} onEditExcerpt={(id,text)=>updateExcerpt(id,text)} onRemoveExcerpt={id=>updateExcerpt(id)} onEditPaste={(id,text)=>updatePaste(id,text)} onRemovePaste={id=>updatePaste(id)} onInsertPaste={(id,text)=>{insertPasteText(text);void updatePaste(id);}} onRemoveResource={resource=>command('resource.revoke',{resourceId:resource.id},thread?.id??'').then(()=>refresh()).catch(cause=>{setError(`Could not remove ${resource.label}: ${messageOf(cause)}`);throw cause;})} removeBlocked={thread&&delegatedThread(thread)?'read-only':undefined} timeFormat={getPreferences(snapshot.settings).timeFormat}/>
      <ComposerSkillBindings bindings={skills} retry={retry} onRemove={id=>{void (sharedComposers&&sharedTarget?sharedComposers.removeSkill(sharedTarget,id):localSkills.remove(id)).catch(cause=>fail(cause));}}/>
      <ComposerCommands ref={commands} input={input} draft={draft} threadId={thread?.id} projectId={thread?.projectId} disabled={!ready||!skillsReady||busy||predictionBlocked} mode={thread?.mode??draftMode} onDraft={updateDraft} onModel={()=>modelPicker.current?.open()} onMode={chooseMode} skills={skills} onSkill={(_entry,binding)=>sharedComposers&&sharedTarget?sharedComposers.addSkill(sharedTarget,binding):localSkills.add(binding)}/>
      <PromptHistorySearch ref={historySearch} input={input} open={promptHistory.searchOpen} entries={promptHistory.entries} titles={historyTitles} onClose={promptHistory.closeSearch} onChoose={promptHistory.choose}/>

      <div className="composer-entry-row">
      <div className="composer-input">

        <textarea ref={input} aria-label="Message" aria-keyshortcuts={ariaKeyShortcuts(['prompt-history-previous', 'prompt-history-next', 'prompt-history-search'])} spellCheck={preferences.composerSpellcheck} placeholder={prediction.candidate ? '' : dragging ? 'Drop files to attach' : compact ? 'Ask…' : 'Ask anything…'} value={promptHistory.browsing ? promptHistory.shown : draft} disabled={!ready} onBlur={() => { justCollapsed.current = undefined; }} onChange={event => { promptHistory.onDraftChange(); updateDraft(event.target.value); }} onPaste={event => {
          prediction.dismiss();
          const images = pastedImageFiles(event.clipboardData, new Date());
          if (images.length) { event.preventDefault(); if (busy || retry) return; void upload(images); return; }
          if (inlineOverride.current !== undefined && performance.now() - inlineOverride.current < 500) { inlineOverride.current = undefined; enhance.invalidate(); return; }
          const raw = event.clipboardData?.getData('text/plain');
          if (!raw?.trim()) return;
          const text = normalizePaste(raw), bytes = new TextEncoder().encode(text).length;
          if (bytes > PASTED_TEXT_MAX_BYTES) { event.preventDefault(); setError(`This paste is ${Math.ceil(bytes / 1024)} KB. Gen sends at most 64 KB per message. Attach it as a file instead.`); return; }
          if (busy || retry || !shouldCollapse(text, preferences.pasteCollapse) || pastes.length >= PASTED_TEXT_MAX_COUNT) { enhance.invalidate(); return; }
          event.preventDefault();
          const area = event.currentTarget;
          if (area.selectionStart !== area.selectionEnd) document.execCommand('delete');
          const chip: PastedText = {version: 1, id: crypto.randomUUID(), createdAt: new Date().toISOString(), text};
          const caret = area.selectionStart;
          justCollapsed.current = {id: chip.id, caret, draft: draftLatest.current, generation: journalGeneration(`draft:${key}`), text};
          void (sharedComposers && sharedTarget ? sharedComposers.addPaste(sharedTarget, chip) : changePastedTexts(draftTarget.current, current => [...current, chip])).then(() => announcePaste(countLines(text))).catch(cause => {
            if (area.isConnected) {
              area.focus(); area.setSelectionRange(caret, caret);
              if (document.execCommand('insertText', false, text)) updateDraft(area.value);
              else { const result = insertDraftText(area.value, text, caret); updateDraft(result.text); area.setSelectionRange(result.caret, result.caret); }
            }
            setError(cause instanceof Error ? cause.message : 'Pasted text could not be stored. Keep this workspace open.');
          });
        }} onCompositionStart={() => { prediction.dismiss(); setComposing(true); enhance.invalidate(); }} onCompositionEnd={() => setComposing(false)} onKeyDown={event => {

          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === 'v' || event.key === 'V')) { inlineOverride.current = performance.now(); return; }
          const undo = justCollapsed.current;
          if ((event.ctrlKey || event.metaKey) && !event.shiftKey && (event.key === 'z' || event.key === 'Z') && undo && draftLatest.current === undo.draft && journalGeneration(`draft:${key}`) === undo.generation && pastes.some(paste => paste.id === undo.id)) {
            event.preventDefault();
            justCollapsed.current = undefined;
            void updatePaste(undo.id);
            const area = input.current;
            if (area) {
              area.focus(); area.setSelectionRange(undo.caret, undo.caret);
              if (document.execCommand('insertText', false, undo.text)) updateDraft(area.value);
              else { const result = insertDraftText(area.value, undo.text, undo.caret); updateDraft(result.text); area.setSelectionRange(result.caret, result.caret); }
            }
            return;
          }
          if (event.key !== 'Control' && event.key !== 'Meta' && event.key !== 'Shift' && event.key !== 'Alt') justCollapsed.current = undefined;
          const submitKey = event.key === 'Enter' && !event.shiftKey && (preferences.sendShortcut === 'enter' || event.ctrlKey || event.metaKey);
          if (submitKey && /^\/(?:btw|side)$/i.test(draft.trim())) { event.preventDefault(); void send(); return; }
          if(commands.current?.keyDown(event))return;
          if(historySearch.current?.keyDown(event))return;
          if (promptHistory.keyDown(event)) { prediction.dismiss(); return; }
          if (prediction.candidate && event.key === 'Escape' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) { event.preventDefault(); event.stopPropagation(); prediction.dismiss(); return; }

          if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && acceptPrediction()) { event.preventDefault(); return; }
          if (submitKey) { event.preventDefault(); void send(); }
        }} rows={1} />
        {prediction.candidate && <div ref={ghost} className="composer-prediction-text" aria-hidden="true">{prediction.candidate}</div>}
      </div>
      {showTaskActions(thread?.projectId??null)&&<ComposerTaskActions changeSummary={changes} onChanges={inspectChanges} onCreatePR={preparePR} disabled={busy||!ready} working={working}/>}
      </div>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{pasteAnnouncement || (promptHistory.browsing ? `Prompt ${promptHistory.position} of ${promptHistory.total} from history${promptHistory.sourceTitle ? `, from ${promptHistory.sourceTitle}` : ''}` : prediction.candidate ? `Suggested message: ${prediction.candidate} Tab to accept. Escape to dismiss.` : '')}</span>
      <ComposerModelNotice source={modelResolution?.source} reasoningDropped={modelResolution?.reasoningDropped} projectName={modelResolution?.projectName} droppedLevel={modelResolution?.droppedLevel} modelName={models.find(model=>model.id===modelId)?.name??modelId} dismissed={dismissedModelNotice.current.has(key)} onChooseModel={()=>modelPicker.current?.open()} onEditProjectDefaults={onEditProjectDefaults} onDismiss={()=>{dismissedModelNotice.current.add(key);setModelNoticeTick(value=>value+1);}}/>
      {enhance.message && <div className="composer-enhance-status" role="status" aria-live="polite" aria-atomic="true">{enhance.pending && <span className="composer-enhance-ring" aria-hidden="true" />}<span>{enhance.message}</span>{enhance.phase === 'applied' && <button type="button" className="composer-enhance-undo" onClick={enhance.restore}>Undo</button>}</div>}
      <ComposerToolbar modelPickerRef={modelPicker} models={models} modelId={modelId} onModelChange={id=>{chooseThinking('');setModelId(id);}} modelSource={modelResolution?.source} modelProjectColor={modelResolution?.projectColor} modelProjectName={modelResolution?.projectName} modelScopeHint={modelResolution?.source==='project'?'Project default · applies to this thread only when changed.':thread?'New conversations only.':'Applies to new tasks.'} onModelNewTask={onNewTask} onModelSettings={setup} thinkingLevel={thinkingLevel} onThinkingChange={chooseThinking} projectLabel={thread?.projectName??project?.label} changeSummary={changes} threadProjectId={thread?.projectId??null} onProject={async()=>{if(!selectProject){await addResource();return;}const opener=document.activeElement as HTMLElement|null;selectProject(thread?.id,opener,thread?undefined:id=>migrateDraft(id,draftLatest.current,true));}} onChanges={inspectChanges} onCreatePR={preparePR} onTranscript={text=>{const current=draftLatest.current;updateDraft(current+(current&&!/\s$/.test(current)?' ':'')+text);}} disabled={busy||!ready} working={working} separateActions
        enhance={<button ref={enhanceButton} type="button" className={`composer-tool composer-enhance ${enhance.pending ? 'is-pending' : ''}`} aria-label={enhance.pending ? 'Cancel enhancement' : 'Enhance prompt'} title={enhance.pending ? 'Cancel enhancement' : 'Rewrite this draft before sending'} disabled={!enhance.pending && enhanceDisabled} onClick={() => { if (enhance.pending) { enhance.cancel(); return; } prediction.dismiss(); enhance.start(); }}>{enhance.pending ? <Square size={11} fill="currentColor" /> : <Sparkles size={16} />}<span className="composer-enhance-text">{enhance.pending ? 'Cancel' : 'Enhance'}</span></button>}
        leading={<>{savedDraftOwner?<SavedDrafts owner={savedDraftOwner} input={input} disabled={busy||!ready||retry||predictionBlocked}/>:savedDraftSlot==='loading'?<button type="button" className="quiet saved-drafts-trigger" disabled title="Loading saved drafts…">Saved drafts</button>:savedDraftSlot==='retry'?<button type="button" className="quiet saved-drafts-trigger" title="Saved drafts are unavailable. Click to retry." onClick={()=>draftProject.refresh()}>Saved drafts</button>:<><button type="button" className="quiet saved-drafts-trigger" disabled aria-describedby={draftsReasonId} title="Start a conversation to save named drafts.">Saved drafts</button><span id={draftsReasonId} className="sr-only">Start a conversation to save named drafts.</span></>}<button type="button" className="icon-button attach-button" aria-label="Attach files" title="Attach files" disabled={busy} onClick={()=>file.current?.click()}><Plus size={18}/></button><input type="file" multiple ref={file} hidden onChange={event=>{if(event.target.files)void upload(event.target.files);event.target.value='';}}/></>}
        runtime={<>{thread?.accountId!=null&&<span className="composer-account" title="Account for this task">{snapshot.accounts?.find(account=>account.id===thread.accountId)?.label??'Account unavailable'}</span>}<span className="pill runtime-pill" title="Local workspace"><Laptop size={14}/>Local</span>{(()=>{const plan=(thread?.mode??draftMode)==='plan',modeLabel=plan?'Plan':'Build',nextModeLabel=plan?'Build':'Plan',modeName=`Task mode: ${modeLabel}. Switch to ${nextModeLabel}.`;return <button type="button" className="mode-toggle" aria-label={modeName} aria-pressed={plan} title={working||busy?'Wait for the active run to finish to change task mode.':modeName} disabled={working||busy} onClick={()=>{void chooseMode(plan?'build':'plan').catch(cause=>setError(messageOf(cause)));}}>{plan?<PenLine size={15}/>:<Bot size={15}/>}<span>{modeLabel}</span></button>;})()}{preferences.showUsageFooter&&onShowUsage&&<button type="button" className="composer-tool composer-usage-launcher" aria-label={usageOpen?'Hide live usage':'Show live usage'} title={usageOpen?'Hide live usage':'Show live usage'} aria-pressed={usageOpen} onClick={onShowUsage}><Activity size={15}/></button>}</>}
        context={preferences.showComposerContext&&<span className="context-anchor"><button ref={contextAnchor} type="button" className="icon-button context-button" aria-label="Inspect context usage" aria-expanded={contextOpen} onClick={()=>setContextOpen(value=>!value)}><SlidersHorizontal size={15}/></button><ContextInspector open={contextOpen} anchor={contextAnchor} usage={thread?snapshot.usage[thread.id]:undefined} usageThreadId={thread?.id} thread={thread} hasTranscript={Boolean(thread && (snapshot.messages.some(message => message.threadId === thread.id) || snapshot.messagesTruncated?.[thread.id]))} close={()=>setContextOpen(false)} refresh={refresh} memoryRecall={preparedMemory.memoryRecall} compactionOutcome={compactionOutcome} memoryPreparation={memoryOwner ? {pending: preparedMemory.pending, error: preparedMemory.error, refresh: preparedMemory.refresh, disabled: busy || working} : undefined}/></span>}
        trailing={<>{working&&workbench?.enabled&&workbench.draft?.sendMode==='AFTER_CURRENT'&&<button type="button" className="secondary" disabled={busy||!retry&&preparedMemory.blocked||!ready||!effectiveDraft.trim()&&!pastes.length} onClick={()=>void send()}>Queue after current</button>}{working&&/^\/(?:btw|side)(?:\s|$)/i.test(draft.trim())&&<button type="button" className="send-button" aria-label="Send side question" disabled={busy||!ready} onClick={()=>void send()}><ArrowUp size={17}/></button>}<SendStopButton working={working} busy={busy} label={working?'Stop agent':retry?'Retry send':'Send message'} title={working?undefined:unavailable?'Connect an available model in Settings to send.':`Send message (${preferences.sendShortcut==='enter'?'Enter':shortcutKeys('Ctrl+Enter')})`} ariaKeyShortcuts={working?undefined:preferences.sendShortcut==='enter'?'Enter':ariaShortcut('Ctrl+Enter')} ariaDescribedBy={working||!unavailable?undefined:sendReasonId} disabled={working?Boolean(shared&&sharedState.stopping):Boolean(busy||!retry&&preparedMemory.blocked||!skillsReady||unavailable||!effectiveDraft.trim()&&!excerpts.length&&!pastes.length&&!retry||!ready||!shared&&(!excerptsReady||!pastesReady))} onClick={working?()=>{void (sharedComposers && sharedTarget ? sharedComposers.stop(sharedTarget) : command('run.stop',{},thread!.id)).then(()=>refresh()).catch(error=>fail(error));}:()=>void send()}/>{!working&&unavailable?<span id={sendReasonId} className="sr-only">Connect an available model in Settings to send.</span>:null}</>}
      />
    </ComposerView>
    <div className={`composer-caption${preferences.composerPredictions ? ' composer-caption-reserved' : ''}`}>{pasteCaption ? <span className="muted">{pasteCaption}</span> : prediction.candidate ? <span className="composer-prediction-controls"><span className="composer-prediction-keyboard" aria-hidden="true">Tab to accept · Esc to dismiss</span><button type="button" className="composer-prediction-use" onPointerDown={event => event.preventDefault()} onClick={acceptPrediction}>Use suggestion</button></span> : unavailable && !working ? boundCatalogEmpty ? <><span className="composer-caption-copy">The model used by this conversation is unavailable.</span>{' '}<button onClick={setup} aria-label="Connect the original account to reply">Connect the original account to reply.<ChevronRight size={12} /></button></> : selectionMissing ? 'The selected model is unavailable. Choose another model.' : <button onClick={setup} aria-label={hasReplies?'Connect a model to reply':'Connect a model to start'}>{hasReplies?'Connect a model to reply':'Connect a model to start'}<ChevronRight size={12} /></button> : enhanceReason ? <span role="status" className="composer-caption-copy">{enhanceReason}</span> : promptHistory.chip ? <span className={promptHistory.chipExiting ? 'prompt-history-chip prompt-history-chip-out' : 'prompt-history-chip'}><span className="prompt-history-count">History {promptHistory.chip.position} of {promptHistory.chip.total}</span>{promptHistory.chip.sourceTitle ? <span className="prompt-history-source"> · {promptHistory.chip.sourceTitle.length > 28 ? `${promptHistory.chip.sourceTitle.slice(0, 27)}…` : promptHistory.chip.sourceTitle}</span> : null}<span className="prompt-history-hint" aria-hidden="true">↑ older · ↓ newer · Esc restore</span></span> : null}</div>
  </div>;
}

function SideThreadComposer({thread,modelId,refresh,onSendError,spellcheck}:{thread:Thread;modelId:string;refresh:()=>Promise<void>;onSendError?:(payload:SendErrorPayload)=>void;spellcheck?:boolean}){
 const key=`side-draft:${thread.sideParentId??threadParent(thread)}:${thread.id}`,[draft,setDraft]=useState(''),[ready,setReady]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),pendingSend=useRef(commandIdentity());
 useEffect(()=>{let active=true;void journalRead<string>(key).then(value=>{if(active){setDraft(value??'');setReady(true);}}).catch(()=>{if(active)setError('Draft recovery failed. Keep this panel open.');});return()=>{active=false;};},[key]);
 useEffect(()=>journalSubscribe(key,value=>setDraft(typeof value==='string'?value:'')),[key]);
 const working=Boolean(thread.runId)||thread.status==='working';
 return <form className="canvas-side-composer" onSubmit={event=>{event.preventDefault();if(!ready||busy||working||!modelId||!draft.trim())return;const generation=journalGeneration(key),content=draft.trim(),sendPayload={content,modelId},payload:SendErrorPayload={content,modelId,threadId:thread.id,retry:()=>command('message.send',sendPayload,thread.id,pendingSend.current.issue({type:'message.send',threadId:thread.id,payload:sendPayload})),accepted:async()=>{pendingSend.current.settle();await journalCompareAndSwap(key,generation,'');}};let accepted=false;setBusy(true);setError('');void payload.retry().then(()=>{accepted=true;return payload.accepted();}).then(()=>refresh()).catch(cause=>{console.error(cause);if(accepted)setError(acceptedSendUpdateError);else{onSendError?.(payload);if(!onSendError)setError(messageOf(cause));}}).finally(()=>setBusy(false));}}><label className="sr-only" htmlFor={`side-message-${thread.id}`}>Message to {displayThreadTitle(thread)}</label><textarea id={`side-message-${thread.id}`} aria-label={`Message to ${displayThreadTitle(thread)}`} spellCheck={spellcheck === true} placeholder="Ask a side question…" disabled={!ready} value={draft} onChange={event=>{const value=event.target.value;setDraft(value);void journalWrite(key,value).catch(()=>setError('Draft could not be stored. Keep this panel open.'));}}/><div><small>Side conversation · independent draft</small><button className="secondary" disabled={busy||!ready||working||!modelId||!draft.trim()}>Send</button></div>{error&&<p role="alert" className="error-text">{error}</p>}</form>;
}
function CanvasThread({sharedComposers,thread,snapshot,visible,blocked,refresh,setup,openResource,browseProject,inspectChanges,reportError,selectProject,liveMessages,compactionOutcome,onCompactionInspectorOpenChange}:{sharedComposers?:SharedAgentComposers;thread:Thread;snapshot:Snapshot;visible:boolean;blocked:boolean;refresh:()=>Promise<void>;setup:()=>void;openResource:(id:string,opener?:HTMLElement|null)=>void;browseProject:(id:string)=>void;inspectChanges:()=>void;liveMessages:ReadonlySet<string>;selectProject?:(id:string|undefined,opener?:HTMLElement|null,prepare?:PrepareThread)=>void;reportError:(error:string)=>void;compactionOutcome?:CompactionOutcomeV1;onCompactionInspectorOpenChange?:(threadId:string,open:boolean)=>void}){
 const findScope=useRef<HTMLDivElement>(null),findTranscript=useRef<HTMLDivElement>(null);
 const [models,setModels]=useState<ModelInfo[]>([]),[modelId,setModelId]=useState(thread.modelId??''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[history,setHistory]=useState(60),detached=useDetachedSurface({kind:'thread',threadId:thread.id}),pending=usePendingSurface({kind:'thread',threadId:thread.id});const readOnly=delegatedThread(thread),held=Boolean(detached||pending||blocked),request=useRef(0),sideSend=useRef<{submission:string;createId:string;sendId:string;threadId?:string;key?:string;generation?:string}|null>(null);
 const [canvasResolution,setCanvasResolution]=useState<ComposerModelResolution>({});
 const projectContext=useProjectContext(thread.projectId,thread.id,thread.workspaceId);
 const owner=`${thread.id}:${thread.accountId??'legacy'}:${thread.modelId??''}:${thread.projectId??''}`;
 // Stable key for the effect below: useProjectContext returns a fresh object
 // identity after every refetch, so depending on it directly re-ran the catalog
 // load dozens of times per conversation and tripped the server rate limiter.
 const projectContextKey=JSON.stringify([projectContext.context?.project.id??null,projectContext.context?.project.authority??null,projectContext.context?.project.name??null]);
 // The journal lookup is shared across every catalog reload for this thread:
 // re-reading it per load let repeated effect re-runs abort the slow reads
 // before resolution ever landed, leaving the composer without a model.
 const choiceJournal=useRef<{thread:string;promise:Promise<[string|undefined,string|undefined,string|undefined]>}|null>(null);
 // Catalog loads are shared per thread with a short reuse window: effect refires
 // otherwise fired a fresh /api/models request every time (45 in one CI trace),
 // tripping the server rate limiter. The fetch is deliberately not aborted with
 // the effect generation: aborting the shared in-flight read starved every
 // consumer, and staleness is already guarded by the generation checks below.
 const catalog=useRef<{key:string;time:number;promise:Promise<Awaited<ReturnType<typeof getModels>>>}|null>(null);
 // A failed send never renders its exception text: the transcript shows a
 // fixed-copy row whose Try again re-dispatches the retained payload; a
 // host-reported failure (thread.error) retries by resuming the run.
 const [sendError,setSendError]=useState<{payload:SendErrorPayload|null;attempts:number}|null>(null);
 useEffect(()=>{setSendError(null);},[thread.id]);
 const reportSendError=(payload:SendErrorPayload)=>{setSendError(current=>({payload,attempts:current?.payload?.content===payload.content?current.attempts:0}));};
 const retrySend=()=>{const failed=sendError;if(busy||failed===null&&!thread.error)return;const payload=failed?.payload??null;let accepted=false;setBusy(true);setError('');void (payload?payload.retry():command('run.resume',{modelId},thread.id)).then(async()=>{accepted=true;setSendError(null);await payload?.accepted();await refresh();}).catch(cause=>{console.error(cause);if(accepted)setError(payload?acceptedSendUpdateError:'The run was resumed, but the conversation could not finish updating.');else setSendError({payload,attempts:(failed?.attempts??0)+1});}).finally(()=>setBusy(false));};
 const projectDefaultsStamp=thread.projectId?JSON.stringify(getPreferences(snapshot.settings).projectModelDefaults):'';
 useEffect(()=>{
  if(readOnly||!visible)return;let controller:AbortController|undefined;
  const load=async(force=false,target?:AccountAuthTarget,attempt=0)=>{const generation=++request.current;controller?.abort();const control=new AbortController();controller=control;
   try{const key=`${thread.id}|${thread.modelId??''}|${thread.accountId??''}|${force?'1':'0'}|${target?`${target.accountId}/${target.providerId}`:''}`;if(force||catalog.current?.key!==key||Date.now()-catalog.current.time>5000){const promise=getModels(force,thread.id,control.signal,target,`${thread.accountId??''}/${thread.modelId??''}`);catalog.current={key,time:Date.now(),promise};promise.catch(()=>{if(catalog.current?.promise===promise)catalog.current=null;});}const value=await catalog.current.promise;if(generation!==request.current||control.signal.aborted)return;setModels(current=>mergeAccountModels(current,value.models,target));
    const bound=hasPinnedAccount(thread,snapshot);
    if(!target&&!bound){
     const preferences=getPreferences(snapshot.settings),authority=thread.projectId?projectContext.context?.project.authority:undefined;
     const entry=thread.projectId&&authority?projectModelDefaultFor(preferences,authority,thread.projectId):null;
     if(choiceJournal.current?.thread!==thread.id){const promise=Promise.all([journalRead<string>(modelChoiceKey(thread.id)),journalRead<string>('thinking:'+thread.id),journalRead<string>(thinkingExplicitKey(thread.id))]);choiceJournal.current={thread:thread.id,promise};promise.catch(()=>{if(choiceJournal.current?.promise===promise)choiceJournal.current=null;});}
     const [choice,thinking,explicitFlag]=await choiceJournal.current.promise;
     if(generation!==request.current||control.signal.aborted)return;
     const resolved=resolveNewThreadModel({bound:false,explicitModelId:(typeof choice==='string'&&choice)||thread.modelId||null,explicitThinking:explicitFlag!==undefined?thinking??null:null,project:entry,globalModelId:snapshot.settings.modelId,catalog:value.models});
     setCanvasResolution({source:resolved.source,reasoningDropped:resolved.reasoningDropped,thinkingLevel:resolved.thinkingLevel,droppedLevel:entry?.thinkingLevel??'',projectId:thread.projectId??null,projectName:thread.projectName??projectContext.context?.project.name??'',projectDefault:entry,projectColor:thread.projectId&&authority?projectColor(authority,thread.projectId,preferences.projectColors):undefined});
     setModelId(current=>resolved.modelId||(resolved.source==='project-unavailable'?'':value.models.some(model=>model.id===current)?current:value.models[0]?.id??''));
    }else{setCanvasResolution({source:bound?'bound':undefined});setModelId(current=>target?current:value.models.some(model=>model.id===current)?current:thread.modelId??value.models[0]?.id??'');}
    setError(value.error??'');}
   catch(cause){if(generation===request.current&&!control.signal.aborted){if(target&&!(cause instanceof ApiError&&cause.code==='RATE_LIMITED'))setModels(current=>mergeAccountModels(current,[],target));setError(messageOf(cause));
    // Retry transient catalog failures with backoff: the effect dependencies are
    // intentionally stable now, so without a retry a single failed fetch (server
    // restart, rate limit) would leave the composer without a model permanently.
    if(attempt<6)window.setTimeout(()=>{if(generation===request.current&&!control.signal.aborted)void load(force,target,attempt+1);},1000*2**attempt);}}
  };
  void load();const unsubscribe=onAccountCatalogChanged(async target=>{if((thread.accountId??null)===target.accountId&&thread.modelId?.split('/')[0]===target.providerId)await load(true,target);});const unsubscribeChoice=journalSubscribe(modelChoiceKey(thread.id),()=>{choiceJournal.current=null;});
  return()=>{unsubscribe();unsubscribeChoice();request.current++;controller?.abort();};
 },[owner,readOnly,visible,projectContextKey,projectDefaultsStamp]);
 const messages=snapshot.messages.filter(message=>message.threadId===thread.id),working=Boolean(thread.runId)||thread.status==='working';
 const run=async(action:()=>Promise<void>)=>{setBusy(true);try{await action();}finally{setBusy(false);}};
 return <SourceWorkbenchProvider snapshot={snapshot} active={visible&&!held&&!readOnly&&!threadParent(thread)} owner={{threadId:thread.id,projectId:thread.projectId??null,workspaceId:thread.workspaceId??null}} ownerEpoch={`${thread.epoch}:${thread.accountId??''}:${visible}:${held}`}><div ref={findScope} className={`canvas-thread${readOnly?' canvas-thread-delegate':''}`}><div className="canvas-thread-status">{readOnly?'Delegated agent':threadParent(thread)?'Side conversation':'Main conversation'} · {threadStatus(thread)}{detached&&<button className="quiet" onClick={()=>void window.harnessDesktop?.focus(detached.id)}>Focus native window</button>}</div><ConversationFind ownerKey={thread.id} transcript={findTranscript} scope={findScope} active={visible} empty={!messages.length} onLoadEarlier={messages.length>history?()=>setHistory(value=>value+60):undefined}/>{visible&&<div ref={findTranscript} className="canvas-thread-transcript" role="log" aria-label={`${displayThreadTitle(thread)} messages`}>{messages.length>history&&<button className="quiet" onClick={()=>setHistory(value=>value+60)}>Load earlier messages</button>}{messages.slice(-history).map(message=><div key={message.id} data-message-id={message.id} data-arrival={liveMessages.has(message.id)?'true':undefined} data-conversation-text className={`message message-${message.role}`}><span className="sr-only">{message.role}</span><CopyButton text={message.content} label="Copy message"/>{message.role==='assistant'?<SourceMessage id={message.id} threadId={message.threadId} text={message.content}><Markdown text={message.content}/></SourceMessage>:message.role==='user'?<UserPromptDisclosure text={message.content}/>:<Markdown text={message.content}/>}{message.ciFailure&&<CiMessageChip failure={message.ciFailure}/>}</div>)}{!messages.length&&<p className="muted">No messages yet.</p>}{error&&<p role="alert" className="error-text">{error}</p>}{(sendError||thread.error)&&<div className="send-error-row" role="alert"><AlertCircle size={14} aria-hidden="true"/><span>{(sendError?.attempts??0)>0?'Still can’t send this message. ':'This message could not be sent. '}<button type="button" className="send-error-retry" disabled={busy||!modelId&&!(sendError?.payload?.modelId)} onClick={retrySend}>Try again.</button></span></div>}{!readOnly&&working&&<button className="quiet" disabled={busy} onClick={()=>void run(async()=>{await stopConversation(thread, sharedComposers);await refresh();}).catch(cause=>setError(messageOf(cause)))}>Stop</button>}{!readOnly&&['stopped','interrupted','failed'].includes(thread.status)&&<button className="secondary" disabled={busy||!modelId} onClick={()=>void run(async()=>{await command('run.resume',{modelId},thread.id);await refresh();}).catch(cause=>setError(messageOf(cause)))}>Resume</button>}</div>}{visible&&<><VerificationPanel threadId={thread.id}/><ToolProgramPanel threadId={thread.id} ownerKey={JSON.stringify([thread.id,thread.runId,thread.epoch,thread.accountId??null,thread.projectId??null,thread.workspaceId??null])}/></>}{visible&&<ControlConsentPanel threadId={thread.id}/>}{visible&&!readOnly&&thread.projectId&&<DependencyCheckCard key={thread.id} threadId={thread.id} projectId={thread.projectId}/>}{readOnly?<div className="canvas-thread-readonly">Read-only transcript.</div>:<div inert={held} style={{display:'contents'}}>{threadParent(thread)?<SideThreadComposer thread={thread} modelId={modelId} refresh={refresh} onSendError={reportSendError} spellcheck={getPreferences(snapshot.settings).composerSpellcheck}/>:<Composer restoredSurface sharedComposers={sharedComposers} selectProject={selectProject} key={thread.id} thread={thread} snapshot={snapshot} compactionOutcome={compactionOutcome} onCompactionInspectorOpenChange={onCompactionInspectorOpenChange} models={models} modelId={modelId} setModelId={id=>{setModelId(id);choiceJournal.current=null;void journalWrite(modelChoiceKey(thread.id),id).catch(()=>setError('The model choice could not be saved.'));}} modelResolution={canvasResolution} ensureThread={async prepare=>{await prepare(thread.id);return thread.id;}} busy={busy} runAction={run} refresh={refresh} setup={setup} openResource={openResource} browseProject={browseProject} inspectChanges={inspectChanges} reportError={reportError} onSendError={reportSendError} predictionBlocked={held||!visible} onSide={async content=>{if(!content.trim())return;const submission=`${content}${modelId}`;let flow=sideSend.current;if(flow?.submission!==submission)flow=sideSend.current={submission,createId:crypto.randomUUID(),sendId:crypto.randomUUID()};if(!flow.threadId){const receipt=await command('thread.create',{sideParentId:thread.id,title:content.slice(0,65)},undefined,flow.createId);const side=receipt.result as Thread,key=`side-draft:${thread.id}:${side.id}`,generation=await journalWrite(key,content);flow.threadId=side.id;flow.key=key;flow.generation=generation;await refresh();}await command('message.send',{content,modelId},flow.threadId,flow.sendId);await journalCompareAndSwap(flow.key!,flow.generation!,'');sideSend.current=null;await refresh();}}/>}</div>}</div></SourceWorkbenchProvider>;

}
function stopConversation(thread: Thread, composers?: SharedAgentComposers) {
 return composers ? composers.stop({kind: 'conversation', threadId: thread.id, modelId: thread.modelId ?? null, working: Boolean(thread.runId) || thread.status === 'working'}) : command('run.stop', {}, thread.id);
}
export interface AppProps {registerDock?:(el:HTMLElement|null)=>void;onDirtyWidgetChange?:(id:string,threadId:string,dirty:boolean,discard?:()=>Promise<void>)=>void;onComposerChangesAvailability?:ComposerChangesAvailability;sharedComposers?:SharedAgentComposers;embeddedThreadId?:string;embeddedActive?:boolean;onRequestThread?:(id:string)=>void;liveUsage?:{open:boolean;toggle:()=>void};modelPickerRequest?:{id:number;threadId?:string};hostWorkspaceContext?:WorkspaceContextValue;projectOverviewHost?:{planVisible:boolean;openTool:(kind:'plan'|'diff')=>void};onRequestWorkspaceTool?:(kind:WorkspaceContextValue['activeTab'],resourceId?:string,artifactId?:string)=>void;onOpenBackgroundWorkRequest?:()=>Promise<void>}
export function App(props:AppProps={}) {
  const desktop=useDesktop();
  if(props.embeddedThreadId||desktop?.context.surface.kind==='thread'||desktop?.context.surface.kind==='navigation')return <ConversationWorkspace {...props}/>;
  return <WorkspaceHost conversation={host=><SurfaceBoundary resetKey="conversation-workspace" label="conversation workspace"><ConversationWorkspace {...props} host={host}/></SurfaceBoundary>}/>;
}
const LIVE_USAGE_OPEN_KEY = 'harness:task-tool-open:usage:v1';

const compactionOutcomeKey = (outcome: CompactionOutcomeV1) => `compaction:${outcome.threadId}:${outcome.runId}`;

function ConversationWorkspace({registerDock,onComposerChangesAvailability,sharedComposers,embeddedThreadId,embeddedActive=true,onRequestThread,liveUsage,modelPickerRequest:externalModelPicker,hostWorkspaceContext,onRequestWorkspaceTool,projectOverviewHost,onOpenBackgroundWorkRequest,onDirtyWidgetChange,host}:AppProps&{host?:ConversationHost}={}) {
  const ownPluginCatalog=usePluginCatalog(!host&&!embeddedThreadId),pluginCatalog=host?.pluginCatalog??ownPluginCatalog,plugins=pluginCatalog.plugins,[selectedPluginId,setSelectedPluginId]=useState<string|null>(null),[openedPlugins,setOpenedPlugins]=useState<string[]>([]);
  usePluginCatalogNotice(host ? undefined : ownPluginCatalog.error);
  const [selectedPluginWorkspace,setSelectedPluginWorkspace]=useState<string|null>(null),[openedPluginWorkspaces,setOpenedPluginWorkspaces]=useState<{pluginId:string;workspaceId:string}[]>([]);
  const pluginWorkspaces=plugins.flatMap(plugin=>(plugin.workspaces??[]).map(contribution=>({pluginId:plugin.id,contribution})));
  const selectPluginWorkspace=async(pluginId:string,workspaceId:string)=>{await journalFlush();await prepareEditorHandoff();const key=pluginId+':'+workspaceId;setOpenedPluginWorkspaces(items=>items.some(item=>item.pluginId===pluginId&&item.workspaceId===workspaceId)?items:[...items,{pluginId,workspaceId}]);setSelectedPluginWorkspace(key);setSelectedPluginId(pluginId);};
  const selectPlugin=async(id:string)=>{await journalFlush();await prepareEditorHandoff();setSelectedPluginWorkspace(null);setOpenedPlugins(value=>value.includes(id)?value:[...value,id]);setSelectedPluginId(id);};
  const desktop=useDesktop(),hostPlatform=typeof navigator!=='undefined'?navigator.platform:'',projectPathPlaceholder=hostPlatform.startsWith('Win')?'C:\\Projects\\My project':hostPlatform.startsWith('Linux')?'/home/you/projects/my-project':'/Users/you/Projects/my-project',desktopSurface=desktop?.context.surface,pinnedThreadId=embeddedThreadId??(desktopSurface?.kind==='thread'?desktopSurface.threadId:undefined),navigationOnly=desktopSurface?.kind==='navigation';
  useDesktopCloseGuard('composer-journal:'+String(embeddedThreadId??'shell'),()=>prepareSourceJournal());
  const starterInput = useRef<((value:string)=>void)|null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>(emptySnapshot);
  const snapshotRef = useRef(snapshot); snapshotRef.current = snapshot;
  const [loaded, setLoaded] = useState(false);
  const [online, setOnline] = useState(true);
  const parentNotifications = useContext(WorkspaceNotificationContext);
  const chatHeaderTarget=useContext(ChatHeaderTargetContext);
  const [notifications] = useState(() => parentNotifications ?? createWorkspaceNotifications());
  const [compactionFeeds, setCompactionFeeds] = useState<Record<string, CompactionFeed>>({});
  const compactionFeedsRef = useRef<Record<string, CompactionFeed>>({});
  const updateCompactionFeeds = useCallback((update: (current: Record<string, CompactionFeed>) => Record<string, CompactionFeed>) => {
    const next = update(compactionFeedsRef.current);
    if (next === compactionFeedsRef.current) return;
    compactionFeedsRef.current = next; setCompactionFeeds(next);
  }, []);
  const openCompactionInspectors = useRef(new Map<string, number>());
  const reportCompactionInspectorOpen = useCallback((threadId: string, open: boolean) => {
    const count = (openCompactionInspectors.current.get(threadId) ?? 0) + (open ? 1 : -1);
    if (count > 0) openCompactionInspectors.current.set(threadId, count); else openCompactionInspectors.current.delete(threadId);
  }, []);
  const notificationOwner = useId();
  const error = useSyncExternalStore(notifications.subscribe, () => notifications.getSnapshot().find(entry => !entry.leaving && entry.status !== 'success')?.message ?? '');
  const reportError = useCallback((message:string) => { notifications.report(message); }, [notifications]);
  useEffect(() => () => { if (!parentNotifications) notifications.clear(); }, [notifications, parentNotifications]);
  const [sideOpen,setSideOpen]=useState(false),sideChat=useRef<SideChatHandle>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const modelsRef=useRef<ModelInfo[]>(models);modelsRef.current=models;
  const [modelError, setModelError] = useState('');
  const [modelId, setModelId] = useState('');
  const modelIdRef=useRef(modelId);modelIdRef.current=modelId;
  const [selectedId, setSelectedId] = useState<string | null>(() => { try { return pinnedThreadId??host?.initialThreadId??readString(storageKeys.selectedThread); } catch { return null; } });
  const liveMessages=useRef(new Set<string>());
  const liveTurns=useRef(new Set<string>());
  const liveEntries = useRef(new Set<string>()), entryThread = useRef(selectedId);
  if (entryThread.current !== selectedId) { liveEntries.current.clear();liveMessages.current.clear();liveTurns.current.clear(); entryThread.current = selectedId; }
  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const sidebar = useRef<HTMLElement>(null);
  const sidebarScrim = useRef<HTMLButtonElement>(null);
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 700px)').matches);
  useEffect(() => { const query = matchMedia('(max-width: 700px)'); const change = () => setMobile(query.matches); query.addEventListener('change', change); return () => query.removeEventListener('change', change); }, []);
  useModalRegion(sidebar, mobile && sidebarOpen, () => setSidebarOpen(false), 'input', sidebarScrim);
  useLayoutEffect(() => { if (searchFocusRequest) focusSidebarSearch(searchRef.current); }, [searchFocusRequest]);
  const [focusedResource,setFocusedResource]=useState<string|undefined>(undefined);
  // The workspace owns the shared summary. Embedded, detached and navigation
  // renders must not overwrite that owner's stored preference.
  const persistLiveUsage = !pinnedThreadId && !navigationOnly;
  const [liveUsageOpen, setLiveUsageOpen] = useState(() => {
    if (!persistLiveUsage) return false;
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(LIVE_USAGE_OPEN_KEY) ?? 'null');
      return typeof saved === 'object' && saved !== null && 'open' in saved && saved.open === true;
    }
    catch { return false; }
  });
  useEffect(() => {
    if (!persistLiveUsage) return;
    try { localStorage.setItem(LIVE_USAGE_OPEN_KEY, JSON.stringify({ open: liveUsageOpen })); }
    catch { /* The mounted workspace can still toggle Live Usage. */ }
  }, [liveUsageOpen, persistLiveUsage]);
  const [liveUsageViews,setLiveUsageViews]=useState<{workspaceId:string;viewIds:string[]}>({workspaceId:'',viewIds:[]});
  const updateLiveUsageViews=useCallback((workspaceId:string,viewIds:string[])=>setLiveUsageViews(current=>current.workspaceId===workspaceId&&current.viewIds.length===viewIds.length&&current.viewIds.every((id,index)=>id===viewIds[index])?current:{workspaceId,viewIds}),[]);
  const [usageOpen,setUsageOpen]=useState(false),[usageThreadId,setUsageThreadId]=useState<string|null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState('general');
  const [layout, setLayout] = useShellLayout();
  const [workspaceMode,setWorkspaceModeState]=useState<'chat'|'split'|'retained-canvas'>(()=>readWorkspaceMode());
  const retainedWorkspace=workspaceMode==='retained-canvas';
  const setWorkspaceMode=(mode:'chat'|'split'|'retained-canvas')=>{setWorkspaceModeState(mode);writeString(storageKeys.workspaceModeV3,mode);/* The source layouts remain saved on the host. */};
  const [documentWindow,setDocumentWindow]=useState<import('./workspace-context').OpenDocumentWindow|null>(null);
  useEffect(()=>setDocumentWindow(null),[selectedId]);
  const [planOpen,setPlanOpen]=useState(false),[planFocusOnOpen,setPlanFocusOnOpen]=useState(false),[planExpandRequest,setPlanExpandRequest]=useState(0);
  const [planVisibility]=useState(()=>createPlanVisibility());
  const preferences = useMemo(() => getPreferences(snapshot.settings), [snapshot.settings]);
  const isDesktop = Boolean(desktop), keybindingsForPlatform = useMemo(() => resolveKeybindingsForPlatform(preferences.keybindings, isDesktop), [preferences.keybindings, isDesktop]);
  const preferencesForPlatform = useMemo(() => ({...preferences, keybindings: keybindingsForPlatform}), [preferences, keybindingsForPlatform]);
  const prepareSidebarToggle = useSidebarCollapse(sidebar, layout.sidebarCollapsed, preferences.panelAnimations && preferences.motionDuration > 0, mobile);
  useAppearance(preferences);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  useEffect(() => { const resize = () => setViewportWidth(window.innerWidth); window.addEventListener('resize', resize); return () => window.removeEventListener('resize', resize); }, []);
  const [panelOwner, setPanelOwner] = useState<HTMLDivElement|null>(null), [panelOwnerWidth, setPanelOwnerWidth] = useState(0);
  useLayoutEffect(() => {
    if (!panelOwner) return;
    const measure = () => setPanelOwnerWidth(panelOwner.clientWidth);
    measure(); const observer = new ResizeObserver(measure); observer.observe(panelOwner);
    return () => observer.disconnect();
  }, [panelOwner]);
  const panelBounds = workspacePanelBounds(panelOwnerWidth, layout.rightPanelWidth), panelWidth = panelBounds.width;
  const panelRegionRef = useRef<HTMLElement>(null);
  const focusStandardPanel = workspaceMode === 'chat' && !hostWorkspaceContext && !navigationOnly && !embeddedThreadId;
  const panelOpenRef = useRef(layout.rightPanelOpen); panelOpenRef.current = layout.rightPanelOpen;
  const panelFocusOnOpen = useRef(false);
  // Focus rescue target is whichever panel toggle is mounted; navigationOnly renders
  // none, falling back to the body exactly as the plan allows.
  const focusPanelToggle = () => {
    const toggle = document.querySelector<HTMLElement>('.workspace-panel-toggle');
    (toggle ?? document.body).focus({ preventScroll: true });
  };
  const rescuePanelFocus = () => {
    const panel = document.querySelector<HTMLElement>('.workspace-right');
    if (panel?.contains(document.activeElement)) focusPanelToggle();
  };
  const closePanel = () => { rescuePanelFocus(); setLayout(value => ({ ...value, rightPanelOpen: false })); };
  useEffect(() => {
    if (!panelFocusOnOpen.current || !layout.rightPanelOpen) return;
    panelFocusOnOpen.current = false;
    // The panel mounts in the same commit; focus after paint so the landmark is stable,
    // matching the sidebar-recovery focus pattern.
    const frame = requestAnimationFrame(() => document.querySelector<HTMLElement>('.workspace-right')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [layout.rightPanelOpen]);
  // Keep the panel mounted through its exit animation after rightPanelOpen flips false.
  const [panelLeaving, setPanelLeaving] = useState(false), panelWasOpen = useRef(layout.rightPanelOpen);
  useEffect(() => {
    // Exit animations cannot finish when the motion policy or panel animations disable them.
    if (panelWasOpen.current && !layout.rightPanelOpen && preferences.panelAnimations && !reducedMotion()) setPanelLeaving(true);
    else if (panelLeaving && (!preferences.panelAnimations || reducedMotion())) setPanelLeaving(false);
    panelWasOpen.current = layout.rightPanelOpen;
  }, [layout.rightPanelOpen, preferences.panelAnimations, panelLeaving]);
  const workspaceContext = { activeArtifactId: layout.activeArtifactId, requestOpenArtifact: (id: string) => {setDocumentWindow(null);revealWorkspaceTool('artifact',undefined,id);}, closeArtifact: () => setLayout(value => ({ ...value, activeArtifactId: null })), rightPanelOpen: layout.rightPanelOpen, activeTab: layout.activeTab, setActiveTab: (activeTab: typeof layout.activeTab) => { if(activeTab==='usage'){openUsage();return;}setLayout(value => ({ ...value, activeTab, openTabs: value.openTabs.includes(activeTab) ? value.openTabs : [...value.openTabs, activeTab] })); }, openTabs: layout.openTabs, pinnedTabs: layout.pinnedTabs, setTabPinned: (tab: typeof layout.activeTab, pinned: boolean) => setLayout(value => pinWorkspaceTab(value,tab,pinned)), openTab: (tab: typeof layout.activeTab) => { if(tab==='usage'){openUsage();return;}setLayout(value => ({ ...value, rightPanelOpen: true, activeTab: tab, openTabs: value.openTabs.includes(tab) ? value.openTabs : [...value.openTabs, tab] })); }, closeTab: (tab: typeof layout.activeTab) => { if(!layout.pinnedTabs.includes(tab) && layout.openTabs.filter(item => item !== tab).length === 0) rescuePanelFocus(); setLayout(value => { if(value.pinnedTabs.includes(tab))return value; const openTabs = value.openTabs.filter(item => item !== tab); const closingLast = openTabs.length === 0; const activeTab = value.activeTab === tab ? (openTabs[openTabs.length - 1] ?? 'artifact') : value.activeTab; return { ...value, rightPanelOpen: closingLast ? false : value.rightPanelOpen, openTabs: activeTab === 'artifact' && !openTabs.includes('artifact') ? [...openTabs, 'artifact'] : openTabs, activeTab }; }); }, documentWindow, requestOpenDocument:(id:string)=>{closePanel();setDocumentWindow({id,placement:'docked'});},closeDocument:(id:string)=>setDocumentWindow(value=>value?.id===id?null:value),placeDocument:(id:string,placement:'docked'|'floating')=>setDocumentWindow(value=>value?.id===id?{id,placement}:value) };
  const [confirmArchive, setConfirmArchive] = useState<string | null>(null);
  const [resourcePicker, setResourcePicker] = useState<{threadId: string; opener: HTMLElement | null; session: number} | null>(null);
  const resourcePickerSession = useRef(0);
  const openResourcePicker = (threadId: string, opener: HTMLElement | null = document.activeElement as HTMLElement | null) =>
    setResourcePicker({threadId, opener, session: ++resourcePickerSession.current});
  const [composerBusy, setComposerBusy] = useState(false);
  const composerPending = useRef(false);
  const [threadCreating, setThreadCreating] = useState(false);
  const creationPending = useRef<Promise<string> | null>(null);
  const reconcileSplitThreadProject=async(threadId:string)=>{
    const workspaceId=splitWorkspaceId,canonical=await getSnapshot(),current=await getSplitWorkspace(workspaceId),operation=threadReconciliationCommand(current,canonical.threads,threadId);
    if(operation)await sendSplitWorkspaceCommand(operation.type,operation.payload);
    window.dispatchEvent(new Event('harness:workspace-changed'));
  };
  const chooseProject=async(selection:ProjectSelection,project:NonNullable<typeof workspaceEnvelope>['projects'][number]|null)=>{
    if(project&&(project.authority.kind!=='local'||!project.rootPath))throw Error('Choose a connected personal project.');
    const target=selection.threadId?snapshotRef.current.threads.find(value=>value.id===selection.threadId):undefined;
    if(selection.threadId&&!target)throw Error('This conversation is no longer available.');
    setProjectPicking(true);setProjectPickerError('');
    try{
      await prepareEditorHandoff();await journalFlush();
      if(!target)return await createThread(selection.prepare,project?.id);
      if(target.projectId===project?.id){if(project)await reconcileSplitThreadProject(target.id);return target.id;}
      if(!project||target.runId||target.sessionPath||target.workspaceId)return await createThread(undefined,project?.id);
      await workspaceState.send('workspace.project.connect',{name:project.name,path:project.rootPath,threadId:target.id});
      await reconcileSplitThreadProject(target.id);
      await refresh();
      return target.id;
    }finally{setProjectPicking(false);}
  };
  const pickProject=async(project:NonNullable<typeof workspaceEnvelope>['projects'][number]|null)=>{
    if(projectPicking||!projectPicker)return;
    await chooseProject(projectPicker,project);
    closeProjectSelection();
  };
  const saveProjectColor=async(project:NonNullable<typeof workspaceEnvelope>['projects'][number],color:string|null)=>{
    if(project.authority.kind!=='local')throw Error('Choose a connected personal project.');
    const current=getPreferences((await getSnapshot()).settings),colors={...current.projectColors},key=projectColorKey(project.authority,project.id);
    if(color===null)delete colors[key];else colors[key]=color;
    const next=mergePreferences(current,{projectColors:colors});
    await command('settings.update',{preferences:{projectColors:next.projectColors}});await refresh();
  };
  const runComposerAction = async (action: () => Promise<void>) => {
    if (composerPending.current || creationPending.current) return;
    composerPending.current = true; setComposerBusy(true);
    try { await action(); } finally { composerPending.current = false; setComposerBusy(false); }
  };
  const [dirtyWidgets, setDirtyWidgets] = useState<Record<string, string>>({});
  const widgetDiscards = useRef(new Map<string, () => Promise<void>>());
  const [archiveThread, setArchiveThread] = useState<string | null>(null);
  const onDirtyWidget = useCallback((id: string, threadId: string, dirty: boolean, discard?: () => Promise<void>) => {
    onDirtyWidgetChange?.(id,threadId,dirty,discard);
    if (dirty && discard) widgetDiscards.current.set(id, discard); else widgetDiscards.current.delete(id);
    setDirtyWidgets(previous => { if (dirty && previous[id] === threadId || !dirty && !Object.hasOwn(previous, id)) return previous; const next = { ...previous }; if (dirty) next[id] = threadId; else delete next[id]; return next; });
  }, [onDirtyWidgetChange]);
  const [widgetDiscardError, setWidgetDiscardError] = useState('');
  const discardHiddenWidgets = async () => {
    setWidgetDiscardError('');
    let failed = 0;
    for (const artifactId of Object.keys(dirtyWidgets).filter(artifactId => dirtyWidgets[artifactId] !== thread?.id)) {
      const discard = widgetDiscards.current.get(artifactId);
      if (!discard) { failed++; continue; }
      try { await discard(); } catch { failed++; }
    }
    if (failed) setWidgetDiscardError(`The edits for ${failed} widget${failed > 1 ? 's' : ''} could not be discarded. Reopen the conversation and try again.`);
  };
  useEffect(() => {
    if (!Object.keys(dirtyWidgets).length) return;
    const retain = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', retain); return () => window.removeEventListener('beforeunload', retain);
  }, [dirtyWidgets]);
  const [rename, setRename] = useState(false);
  const renameInput = useRef<HTMLInputElement>(null), renameSelected = useRef(false);
  const [title, setTitle] = useState('');
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const apply = useCallback((value: Snapshot) => { if (value.seq >= snapshotRef.current.seq) {
    reconcileRunProgress(value);
    const previous = snapshotRef.current;
    if (previous.seq > 0) {
      const known = new Set(previous.artifacts.map(artifact => artifact.id));
      const messages=new Set(previous.messages.map(message=>message.id));for(const message of value.messages)if(!messages.has(message.id)&&message.threadId===(entryThread.current??value.activeThreadId))liveMessages.current.add(message.id);
      for (const artifact of value.artifacts) if (!known.has(artifact.id) && artifact.threadId === (entryThread.current ?? value.activeThreadId)) liveEntries.current.add(artifact.id);
    }
    value.messages = dedupeReplayedFrames(value.messages);
    snapshotRef.current = value; setSnapshot(value);
  } }, []);
  const snapshotRefresh = useMemo(() => createSnapshotRefresh({ fetchSnapshot: getSnapshot, applySnapshot: apply, currentSeq: () => snapshotRef.current.seq }), [apply]);
  const refresh = useCallback(async (value?: Snapshot): Promise<void> => {
    if (value) { apply(value); return; }
    await snapshotRefresh.refresh();
  }, [apply, snapshotRefresh]);
  const localWorkspaceState=useWorkspaceState(loaded&&!host&&!navigationOnly&&(!pinnedThreadId||Boolean(embeddedThreadId))),workspaceState=host?.workspace??localWorkspaceState,workspaceEnvelope=workspaceState.envelope,activeCanvas=workspaceEnvelope?.state.canvases.find(canvas=>canvas.id===workspaceEnvelope.state.activeCanvasId),customDock=Boolean(activeCanvas?.preset==='custom'&&!retainedWorkspace&&!pinnedThreadId&&!navigationOnly),canvasActive=Boolean(activeCanvas&&!customDock&&(activeCanvas.preset!=='workspace'||retainedWorkspace)&&!pinnedThreadId&&!navigationOnly),canvasPanels=useMemo(()=>activeCanvas?(activeCanvas.preset==='all-agents'?liveThreadPanels(snapshot.threads,activeCanvas):activeCanvas.panels):[],[activeCanvas,snapshot.threads]);
  const splitEnabled=loaded&&!pinnedThreadId&&!navigationOnly&&(!activeCanvas||activeCanvas.preset==='workspace'),splitWorkspaceId='workspace';
  const splitProfiles=useSplitWorkspaceProfiles(splitEnabled,splitWorkspaceId);
  const [layoutChooserOpen,setLayoutChooserOpen]=useState(false);
  const splitState=useSplitWorkspaceState(splitEnabled,'workspace'),placedThread=useRef<string|null>(null),openedPlanRevision=useRef(new Set<string>());
  const convSplitState=splitState,layoutSplitState=splitState;
  const workareaErrorsRef=useRef<HTMLDivElement>(null),workspaceErrorTops=useRef(new WeakMap<Element,number>());
  // One resolved main selection: follow the canonical main pane; a released/archived main never revives activeThreadId (T02/R02).
  const mainPlacement=convSplitState.layout?readConversationPlacement(readPlacementRaw(convSplitState.layout.id),convSplitState.layout,snapshot.threads,{width:window.innerWidth,height:window.innerHeight},selectedId):null;
  const storedChat=storedChatLayout(),resetLayoutDisabled=storedChat.mode==='full'&&!storedChat.detached&&isDefaultPlacement(mainPlacement,convSplitState.layout);
  const resetWorkspaceLayout=()=>{
    resetChatLayout();
    const l=convSplitState.layout;if(l){writePlacementRecord(defaultPlacementRecord(l,mainPlacement));setLayout(value=>({...value}));}
  };
  const resolvedMainId=pinnedThreadId||!mainPlacement?(selectedId??undefined):(mainPlacement.mainSelection.kind==='thread'?mainPlacement.mainSelection.threadId:undefined);
  const modelThread = snapshot.threads.find(item => item.id === resolvedMainId);
  const modelThreadRef = useRef(modelThread); modelThreadRef.current = modelThread;
  const modelBinding = hasPinnedAccount(modelThread, snapshot) ? modelThread?.accountId ?? null : undefined;
  const selectedAccountsKey = JSON.stringify(Object.entries(snapshot.settings.selectedAccounts ?? {}).sort(([left], [right]) => left.localeCompare(right)));
  const modelOwner = `${modelThread?.id ?? 'new'}:${modelThread?.modelId ?? 'unset'}:${modelBinding === undefined ? 'unbound' : modelBinding ?? 'legacy'}`;
  const modelContext = modelBinding === undefined ? `${modelOwner}:${selectedAccountsKey}:${modelThread?.projectId ?? ''}` : modelOwner;
  const modelContextRef = useRef(modelContext); modelContextRef.current = modelContext;
  // The project default can only resolve once the workspace envelope has the
  // project; reloading on this flip keeps a just-loaded composer on it.
  const projectModelReady = modelThread?.projectId ? Boolean(workspaceEnvelope?.projects.some(item => item.id === modelThread.projectId)) : true;
  // Saved project defaults live in preferences: re-resolve when they change so an
  // open, unsent composer follows the latest default (unless an explicit pick).
  const projectDefaultsStamp = modelThread?.projectId ? JSON.stringify(getPreferences(snapshot.settings).projectModelDefaults) : '';
  const loadedModelOwner = useRef('');
  const modelRequest = useRef(0);
  const modelRead = useRef<AbortController|null>(null);
  const modelRateLimitRetries = useRef(0);
  const modelRetryTimer = useRef<ReturnType<typeof setTimeout>|null>(null);
  const [modelResolution,setModelResolution]=useState<ComposerModelResolution>({});
  const modelResolutionRef=useRef<ComposerModelResolution>({});
  const [modelDefaultsRequest,setModelDefaultsRequest]=useState(0);
  const workspaceEnvelopeRef=useRef<typeof workspaceEnvelope>(undefined);workspaceEnvelopeRef.current=workspaceEnvelope;
  const loadModels = useCallback(async (refresh = false,target?:AccountAuthTarget) => {
    const owner = modelThreadRef.current, ownerId = owner?.id, context = modelContextRef.current, request = ++modelRequest.current;
    modelRead.current?.abort();const controller=new AbortController();modelRead.current=controller;
    try {
      const result = await getModels(refresh, ownerId, controller.signal,target,`${owner?.accountId??''}/${owner?.modelId??''}`);
      if (request !== modelRequest.current || modelContextRef.current !== context) return;
      modelRateLimitRetries.current = 0;
      // Resolve against the merged catalog the picker shows, not only the
      // provider subset a sign-in refresh returns. A refresh appends the
      // refreshed provider's models, so the fallback keeps the previously
      // first-listed model instead of drifting providers.
      const catalog=mergeAccountModels(modelsRef.current,result.models,target);
      const first=target?(catalog.find(item=>modelsRef.current.some(old=>old.id===item.id))??catalog[0]):catalog[0];
      setModels(current=>mergeAccountModels(current,result.models,target)); setModelError(result.error ?? '');
      const bound=hasPinnedAccount(owner,snapshotRef.current);
      let resolution:ComposerModelResolution={source:bound?'bound':undefined},resolved:ReturnType<typeof resolveNewThreadModel>|undefined,explicitChoice='',retainedUnavailableExplicit=false;
      // Also resolve on catalog refreshes (target set): a sign-in can make the
      // saved project model available, and the unavailable notice must re-resolve.
      if(!bound){
        const ownerKey=owner?.id??'new',preferences=getPreferences(snapshotRef.current.settings);
        // Detached windows never load the workspace envelope; fetch it once for
        // the project's authority when the live envelope does not carry it.
        let project=owner?.projectId?workspaceEnvelopeRef.current?.projects.find(item=>item.id===owner.projectId):undefined;
        if(owner?.projectId&&!project){try{project=(await getWorkspace()).projects.find(item=>item.id===owner.projectId);}catch{/* Project model defaults are best-effort; explicit and global fallbacks still apply. */}}
        const projectDefault=project?projectModelDefaultFor(preferences,project.authority,project.id):null;
        const [choice,thinking,explicitFlag]=await Promise.all([journalRead<string>(modelChoiceKey(ownerKey)),journalRead<string>('thinking:'+ownerKey),journalRead<string>(thinkingExplicitKey(ownerKey))]);
        if(request!==modelRequest.current||modelContextRef.current!==context)return;
        explicitChoice=(typeof choice==='string'&&choice)||'';
        resolved=resolveNewThreadModel({bound:false,explicitModelId:explicitChoice||owner?.modelId||null,explicitThinking:explicitFlag!==undefined?thinking??null:null,project:projectDefault,globalModelId:snapshotRef.current.settings.modelId,catalog});
        resolution={source:resolved.source,reasoningDropped:resolved.reasoningDropped,thinkingLevel:resolved.thinkingLevel,droppedLevel:projectDefault?.thinkingLevel??'',projectId:project?.id??null,projectName:project?.name??'',projectDefault,projectColor:project?projectColor(project.authority,project.id,preferences.projectColors):undefined};
        retainedUnavailableExplicit=Boolean(target&&explicitChoice&&!catalog.some(item=>item.id===explicitChoice)&&modelIdRef.current===explicitChoice);
        if(retainedUnavailableExplicit)resolution={...resolution,source:'explicit',reasoningDropped:false};
      }
      modelResolutionRef.current=resolution;setModelResolution(resolution);
      setModelId(previous => {
        if(resolved){
          // A catalog refresh never moves an explicit pick, even when that pick just became unavailable.
          if(target&&(resolved.source==='explicit'||retainedUnavailableExplicit))return previous;
          const keep=previous&&catalog.some(item=>item.id===previous)?previous:undefined;
          return resolved.modelId||(resolved.source==='project-unavailable'?'':keep??first?.id??'');
        }
        if(target)return previous;
        if (previous && catalog.some(item => item.id === previous)) return previous;
        // Bound tasks never silently move to another account or model when its
        // pinned connection is unavailable. Setup and model changes are explicit.
        // A binding whose model has not propagated yet keeps the current
        // selection or the first advertised model instead of an empty one.
        if (hasPinnedAccount(owner, snapshotRef.current)) return owner?.modelId ?? (previous || first?.id || '');
        const preferred = owner?.modelId ?? snapshotRef.current.settings.modelId;
        return catalog.some(item => item.id === preferred) ? preferred! : first?.id ?? preferred ?? '';
      });
    } catch (error) {
      if (!controller.signal.aborted && request === modelRequest.current && modelContextRef.current === context) {
        const rateLimited = error instanceof ApiError && error.code === 'RATE_LIMITED';
        // A transient rate limit must not empty a still-valid same-owner catalog
        // (issue #2808); other failures keep the existing reset behavior.
        if (!rateLimited) setModels(current=>mergeAccountModels(current,[],target));
        setModelError(messageOf(error));
        // Nothing otherwise re-reads after the host's rate-limit window resets,
        // so a single 429 could disable Send for the rest of the session. Schedule
        // one bounded recovery re-read at the server's Retry-After; the chain is
        // superseded by any newer owner/context read and capped to avoid polling.
        if (rateLimited && !target && modelRateLimitRetries.current < 5) {
          modelRateLimitRetries.current += 1;
          const delay = (error as ApiError).retryAfterMs ?? 60_000;
          if (modelRetryTimer.current !== null) clearTimeout(modelRetryTimer.current);
          modelRetryTimer.current = setTimeout(() => {
            modelRetryTimer.current = null;
            if (modelRequest.current === request && modelContextRef.current === context) void loadModels(refresh, target);
          }, delay);
        }
      }
    }
    finally { if(modelRead.current===controller)modelRead.current=null; }
  }, []);
  const acceptedModel = useRef<string | null | undefined>(undefined);
  useEffect(()=>onAccountCatalogChanged(async target=>{
    const current=modelThreadRef.current,state=snapshotRef.current;
    // The mounted plane conversation owns this catalog; the outer shell has no composer here.
    if(navigationOnly||!pinnedThreadId&&(canvasActive||splitEnabled&&current))return;
    if(hasPinnedAccount(current,state)){
      const provider=current?.modelId?.split('/')[0]??state.accounts?.find(account=>account.id===current?.accountId)?.providerId;
      if((current?.accountId??null)!==target.accountId||provider!==target.providerId)return;
    }else if((state.settings.selectedAccounts?.[target.providerId]??null)!==target.accountId)return;
    await loadModels(true,target);
  }),[loadModels,navigationOnly,pinnedThreadId,splitEnabled,canvasActive]);
  useEffect(()=>{if(!settingsOpen||!desktop)return;let active=true;void desktop.recoverSignIn().then(flow=>{
    if(!active||flow!==null)return;
    const current=modelThreadRef.current,provider=current?.modelId?.split('/')[0];
    return isConnectionProviderId(provider)?notifyAccountCatalogChanged({providerId:provider,accountId:current?.accountId??null},'reconciled'):loadModels(true);
  }).catch(()=>{});return()=>{active=false;};},[settingsOpen,desktop?.recoverSignIn,loadModels]);
  useEffect(() => {
    const saved = snapshot.settings.modelId;
    if (!loaded || hasPinnedAccount(modelThreadRef.current, snapshotRef.current) || modelSourceLocks(modelResolutionRef.current.source) || acceptedModel.current === saved || saved && !models.some(model => model.id === saved)) return;
    acceptedModel.current = saved;
    if (saved) setModelId(saved);
  }, [loaded, models, snapshot.settings.modelId]);
  useEffect(() => {
    let active = true;
    const key = 'workspace-startup:'+notificationOwner;
    const open = async () => { await bootstrap(); await refresh(); if (active) setLoaded(true); };
    void open().catch(cause => { if (active) notifications.report(messageOf(cause), {key,title:'Couldn’t open workspace',retry:open}); });
    return () => { active = false; for(const entry of notifications.getSnapshot())if(entry.key===key)notifications.remove(entry.id); };
  }, [refresh, notifications, notificationOwner]);
  useLayoutEffect(() => {
    if (!loaded) return;
    const ownerChanged = loadedModelOwner.current !== modelOwner;
    // A same-owner context refresh must not empty a still-valid catalog: when the
    // re-read fails transiently the composer would otherwise lose availability it
    // already had (issue #2808). Owner changes still reset the catalog.
    if (ownerChanged) setModels([]);
    setModelError('');
    if (ownerChanged) setModelId(modelThreadRef.current?.modelId ?? snapshotRef.current.settings.modelId ?? '');
    loadedModelOwner.current = modelOwner;
    void loadModels();
    return () => { modelRequest.current++;modelRead.current?.abort();modelRead.current=null;if(modelRetryTimer.current!==null){clearTimeout(modelRetryTimer.current);modelRetryTimer.current=null;} };
  }, [loaded, modelOwner, modelContext, projectModelReady, projectDefaultsStamp, loadModels]);
  const trackCompactionOutcome = useCallback((event: WorkspaceEvent) => {
    if (!event.threadId || event.type !== 'runtime.compaction.start' && event.type !== 'runtime.compaction.end') return;
    const thread = snapshotRef.current.threads.find(value => value.id === event.threadId);
    const reduction = reduceCompactionFeeds(compactionFeedsRef.current, event, thread);
    if (reduction.feeds !== compactionFeedsRef.current) updateCompactionFeeds(() => reduction.feeds);
    if (!reduction.outcome) return;
    const outcome = reduction.outcome;
    toast(compactionOutcomeText(outcome), {
      tone: outcome.status === 'failed' ? 'error' : 'info',
      key: compactionOutcomeKey(outcome), title: 'Context inspector', durationMs: 5000, silent: openCompactionInspectors.current.has(outcome.threadId),
    });
  }, [updateCompactionFeeds]);

  useEffect(() => {
    if (!loaded) return;
    let active = true;
    const key = 'workspace-sync:'+notificationOwner;
    const stop = subscribe(snapshotRef.current.seq, event => {if(event===null){void refresh().catch(cause => {if(active)notifications.report(messageOf(cause),{key,title:'Couldn’t update workspace',retry:refresh});});return;}if(event.type.startsWith('workspace.')||event.type.startsWith('project.')||event.type.startsWith('split-workspace.'))window.dispatchEvent(new Event('harness:workspace-changed'));trackCompactionOutcome(event);const patched=applyRuntimeEvent(snapshotRef.current,event);if(patched)apply(patched);else void refresh().catch(cause => {if(active)notifications.report(messageOf(cause),{key,title:'Couldn’t update workspace',retry:refresh});}); }, setOnline, refresh);
    return () => { active = false; stop(); for(const entry of notifications.getSnapshot())if(entry.key===key)notifications.remove(entry.id); };
  }, [loaded, refresh, apply, notifications, notificationOwner, trackCompactionOutcome]);

  useEffect(() => { const query = matchMedia('(prefers-color-scheme: dark)'); const change = () => setSystemDark(query.matches); query.addEventListener('change', change); return () => query.removeEventListener('change', change); }, []);
  const theme = snapshot.settings.theme === 'system' ? systemDark ? 'dark' : 'light' : snapshot.settings.theme;
  useLayoutEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useDesktopReady(loaded&&!embeddedThreadId);
  const candidateThread = snapshot.threads.find(item => item.id === resolvedMainId);
  const detachedThread=useDetachedSurface(candidateThread?{kind:'thread',threadId:candidateThread.id}:null);
  // The main workspace releases a detached conversation to its own pinned window
  // and returns to the empty container; pinned and embedded views stay locked to it.
  const mainDetached=Boolean(detachedThread)&&!pinnedThreadId;
  const thread=mainDetached?undefined:candidateThread;
  useLayoutEffect(()=>{
    const root=workareaErrorsRef.current;if(!root)return;
    const animated=!reducedMotion()&&root.closest('.app-shell')?.getAttribute('data-panel-animations')!=='false';
    for(const el of root.querySelectorAll('.workspace-error')){
      const top=el.getBoundingClientRect().top,before=workspaceErrorTops.current.get(el);
      // A second error stacked above: existing banners translate down on the status easing (spec B1).
      if(animated&&before!==undefined&&before!==top&&!el.hasAttribute('data-leaving'))animateTask(el,[{transform:`translateY(${before-top}px)`},{transform:'translateY(0px)'}],160,{duration:'--ui-motion-status',easing:'--ui-ease-move'});
      workspaceErrorTops.current.set(el,top);
    }
  },[widgetDiscardError,dirtyWidgets,thread?.id,convSplitState.error,navigationOnly]);
  const threadRef = useRef(thread); threadRef.current = thread;
  const exportBusy = useRef(false);
  const exportThread = (target: Thread) => {
    if (exportBusy.current) return;
    exportBusy.current = true;
    const current = () => threadRef.current?.id === target.id && snapshotRef.current.threads.some(item => item.id === target.id);
    void downloadThreadMarkdown({id: target.id, title: target.title}, current).then(result => {
      if (!current()) return;
      if (result.status === 'cancelled') toast('Export cancelled.');
      else toast(result.status === 'saved' ? `Exported "${target.title}" to ${result.filename}` : `Downloaded "${target.title}" as Markdown`);
    }).catch(cause => { if (current()) toast(messageOf(cause), {tone: 'error'}); })
      .finally(() => { exportBusy.current = false; });
  };
  useEffect(() => {
    if (!desktop?.bridge.setQuickAskConfig) return;
    void desktop.bridge.setQuickAskConfig({ enabled: preferences.quickAskEnabled, shortcut: preferences.keybindings.quickAsk }).catch(() => {});
  }, [desktop, preferences.quickAskEnabled, preferences.keybindings.quickAsk]);
  useEffect(() => {
    if (!desktop || desktopSurface?.kind === 'plugin') return;
    void desktop.bridge.setSpellcheck?.({ enabled: preferences.composerSpellcheck, language: preferences.spellcheckLanguage }).catch(() => {});
  }, [desktop, desktopSurface?.kind, preferences.composerSpellcheck, preferences.spellcheckLanguage]);
  useEffect(() => {
    if (!desktop?.bridge.setQuickAskContext) return;
    const working = Boolean(thread?.runId) || thread?.status === 'working', unavailable = !models.length || !models.some(model => model.id === modelId);
    void desktop.bridge.setQuickAskContext({
      currentThreadId: thread?.id ?? null, currentThreadTitle: thread?.title ?? null,
      currentThreadSendable: Boolean(thread) && !working && !unavailable,
      currentProjectId: thread?.projectId ?? null, currentProjectName: thread?.projectName ?? null,
    }).catch(() => {});
  }, [desktop, thread?.id, thread?.title, thread?.runId, thread?.status, thread?.projectId, thread?.projectName, modelId, models]);
  const {overview: sessionBranchOverview, reload: reloadSessionBranch} = useSessionBranchOverview(thread?.id);
  useLayoutEffect(() => {if (thread) host?.selectThread(thread.id); else if(!pinnedThreadId) host?.selectThread(undefined);}, [host, thread?.id, pinnedThreadId]);
  const customConversationLayout=useMemo(()=>{
    if(!customDock||!convSplitState.layout)return null;
    const threadView=Object.values(convSplitState.layout.views).find(view=>view.kind==='thread'&&view.binding.authority.kind==='local'&&view.binding.threadId===thread?.id);
    if(!threadView)return null;
    return applySplitWorkspaceCommand(createSplitWorkspaceLayout(convSplitState.layout.id),'view.open',{view:threadView});
  },[customDock,convSplitState.layout,thread?.id]);
  const savedLayoutActions=useSplitLayoutProfileActions({prepare:()=>prepareWorkspace(),save:layoutSplitState.saveProfile,send:layoutSplitState.send,refresh:splitProfiles.refresh},splitWorkspaceId);
  const [projectConnectOpen,setProjectConnectOpen]=useState(false),[projectName,setProjectName]=useState(''),[projectPath,setProjectPath]=useState(''),[projectConnectError,setProjectConnectError]=useState(''),[projectConnectFormError,setProjectConnectFormError]=useState(''),[projectPathTouched,setProjectPathTouched]=useState(false);
  const projectPathInvalid=useMemo(()=>{const value=projectPath.trim();if(!value)return false;return hostPlatform.startsWith('Win')?!/^[A-Za-z]:[\\/]/.test(value)&&!value.startsWith('\\\\'):!value.startsWith('/');},[projectPath,hostPlatform]);
  const projectPathError=projectPathInvalid&&projectPathTouched;
  const [projectPicker,setProjectPicker]=useState<ProjectSelection|null>(null),[projectPicking,setProjectPicking]=useState(false),[projectPickerError,setProjectPickerError]=useState('');
  const openProjectSelection=(threadId?:string,opener:HTMLElement|null=document.activeElement as HTMLElement|null,prepare?:PrepareThread,initialActiveProjectId?:string)=>{
    setProjectPickerError('');
    setProjectPicker({threadId,opener,prepare,initialActiveProjectId});
  };
  const closeProjectSelection=()=>{const opener=projectPicker?.opener;setProjectPicker(null);requestAnimationFrame(()=>{if(opener?.isConnected)opener.focus({preventScroll:true});});};
  const projectConnectPicker=useRef<ProjectSelection|null>(null);
  const projectConnectTarget=useRef<{threadId?:string;projectId?:string;opener:HTMLElement|null;fallbackOpener:HTMLElement|null}|null>(null);
  const [projectConnecting,setProjectConnecting]=useState(false);
  const projectConnectPending=useRef(false),projectConnectName=useRef<HTMLInputElement>(null),projectConnectPath=useRef<HTMLInputElement>(null);
  useLayoutEffect(()=>{
    if(!projectConnectOpen)return;
    const name=projectConnectName.current;
    name?.setSelectionRange(0,name.value.length);
  },[projectConnectOpen]);
  const projectConnectScope=useRef<HTMLDivElement>(null),projectFocusFrame=useRef(0);
  const mainProjectThread=useRef(resolvedMainId);
  mainProjectThread.current=resolvedMainId;
  useEffect(()=>()=>cancelAnimationFrame(projectFocusFrame.current),[]);
  const openProjectConnect=(binding:Pick<PanelBinding,'threadId'|'projectId'>,options?:{fallbackOpener?:HTMLElement|null})=>{
    if(projectConnectPending.current)return;
    cancelAnimationFrame(projectFocusFrame.current);
    projectConnectTarget.current={...binding,opener:document.activeElement as HTMLElement|null,fallbackOpener:options?.fallbackOpener??null};
    setProjectConnectError('');setProjectConnectFormError('');setProjectPathTouched(false);setProjectConnectOpen(true);
  };
  const closeProjectConnect=()=>{
    if(projectConnectPending.current)return;
    const opener=projectConnectTarget.current?.opener,fallbackOpener=projectConnectTarget.current?.fallbackOpener,resume=projectConnectPicker.current;
    projectConnectTarget.current=null;projectConnectPicker.current=null;setProjectConnectOpen(false);
    if(resume){setProjectPicker(resume);return;}
    requestAnimationFrame(()=>{
      const visible=(element:HTMLElement|null|undefined):element is HTMLElement=>{
        if(!element?.isConnected||!element.getClientRects().length||element.closest('[inert],[hidden],[aria-hidden="true"]'))return false;
        return element instanceof HTMLButtonElement||element instanceof HTMLInputElement||element instanceof HTMLTextAreaElement||element instanceof HTMLSelectElement?!element.disabled:true;
      };
      const target=[opener,fallbackOpener,document.querySelector<HTMLElement>('.workspace-layouts-trigger:not(:disabled)'),document.querySelector<HTMLElement>('.workspace-panel-toggle:not(:disabled)'),document.querySelector<HTMLElement>('input[aria-label="Search threads"]')].find(visible);
      target?.focus({preventScroll:true});
    });
  };
  const focusConnectedComposer=(threadId:string)=>{
    const deadline=performance.now()+2000;
    let previous:Element|null=null;
    const focus=()=>{
      const root=projectConnectScope.current;
      if(!root)return;
      const current=document.activeElement;
      if(previous&&current!==document.body&&current!==previous&&current instanceof HTMLElement&&current.getClientRects().length)return;
      previous=current;
      const composers=root.querySelectorAll<HTMLElement>(`[data-composer-thread="${CSS.escape(threadId)}"]`);
      for(const composer of composers){
        const field=composer.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]:enabled');
        if(!field?.getClientRects().length||field.closest('[inert],[hidden],[aria-hidden="true"]'))continue;
        field.focus({preventScroll:true});
        if(document.activeElement!==field)continue;
        field.setSelectionRange(field.value.length,field.value.length);
        return;
      }
      if(!navigationOnly&&performance.now()<deadline){projectFocusFrame.current=requestAnimationFrame(focus);return;}
      const fallback=[...composers].flatMap(composer=>Array.from(composer.querySelectorAll<HTMLElement>('button[aria-label="Select project"]:enabled')))
        .find(button=>button.getClientRects().length&&!button.closest('[inert],[hidden],[aria-hidden="true"]'));
      (fallback??root.querySelector<HTMLElement>('button[aria-label$="Project overview"]'))?.focus({preventScroll:true});
    };
    projectFocusFrame.current=requestAnimationFrame(focus);
  };
  const connectProject=async()=>{
    const target=projectConnectTarget.current;
    if(!target||projectConnectPending.current)return;
    const picker=projectConnectPicker.current;
    if(projectPathInvalid){setProjectPathTouched(true);setProjectConnectError('');setProjectConnectFormError('');projectConnectPath.current?.focus({preventScroll:true});return;}
    const name=projectName,path=projectPath.trim();
    projectConnectPending.current=true;setProjectConnecting(true);
    setProjectConnectError('');setProjectConnectFormError('');
    let connected=false;
    try{
      await prepareWorkspace();
      if(target.threadId&&!snapshotRef.current.threads.some(item=>item.id===target.threadId&&(item.projectId??undefined)===(target.projectId??undefined)))
        throw new ApiError('NOT_FOUND','The owning project changed. Close this dialog and reopen it from that conversation.');
      const result=await workspaceState.send('workspace.project.connect',{name,path,...(target.threadId?{threadId:target.threadId}:{})});
      connected=true;
      const project=result.projects.find(item=>item.id===result.connectedProjectId&&item.authority.kind==='local'&&item.rootPath);
      if(!project)throw Error('The host did not return the connected project. Refresh and retry.');
      await refresh();
      let threadId:string|undefined;
      if(picker)threadId=await chooseProject(picker,project);
      else if(target.threadId){await reconcileSplitThreadProject(target.threadId);await refresh();threadId=target.threadId;}
      else if(!mainProjectThread.current&&!navigationOnly)threadId=await createThread(undefined,project.id);
      projectConnectTarget.current=null;projectConnectPicker.current=null;setProjectConnectOpen(false);
      if(threadId){focusConnectedComposer(threadId);return;}
      const toastId=toast('Project connected',{action:{label:'Select project',onClick:()=>openProjectSelection(undefined,target.opener,undefined,project.id)}});
      requestAnimationFrame(()=>document.querySelector<HTMLElement>(`[data-toast-id="${toastId}"] .ui-toast-action`)?.focus({preventScroll:true}));
    }catch(cause){
      if(projectConnectTarget.current!==target)return;
      const formLevel=connected||cause instanceof ApiError&&['PROJECT_BUSY','WORKSPACE_CHANGED','PROJECT_NOT_CONNECTED','NOT_FOUND'].includes(cause.code);
      if(formLevel)setProjectConnectFormError(messageOf(cause));else setProjectConnectError(messageOf(cause));
      (formLevel?projectConnectName:projectConnectPath).current?.focus({preventScroll:true});
    }finally{
      projectConnectPending.current=false;
      setProjectConnecting(false);
    }
  };
  const selectedPlan=useMemo(()=>selectPlanRecord(snapshot,thread?.id),[snapshot.data,thread?.id]);
  const planOwner=useRef<{id?:string;run:string|null|undefined}>({id:undefined,run:undefined});
  useEffect(()=>{const before=planOwner.current;planOwner.current={id:thread?.id,run:thread?.runId};const appeared=planVisibility.observe(thread,selectedPlan);if(before.id!==thread?.id||thread?.runId&&before.run!==thread.runId)setPlanOpen(planVisibility.isOpen(thread?.id));if(appeared){setPlanFocusOnOpen(false);setPlanExpandRequest(value=>value+1);setPlanOpen(true);}},[thread?.id,thread?.runId,selectedPlan]);
  const dismissPlan=()=>{planVisibility.dismiss(thread);if(planFocusOnOpen)document.querySelector<HTMLButtonElement>('.thread-menu-wrap>button')?.focus({preventScroll:true});setPlanOpen(false);};
  const conversation = useRef<HTMLDivElement>(null),findScope=useRef<HTMLDivElement>(null);
  const localNow = useLocalNow();
  const readingPositions = useRef(new Map<string, { top: number; tail: boolean }>());
  const previousConversation = useRef('');
  const previousUpdate = useRef('');
  const [latestAvailable, setLatestAvailable] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [alert, setAlert] = useState('');
  const [archivedUndoRows, setArchivedUndoRows] = useState<Record<string, { id: string; title: string; threadId: string; messageId: string; focusUndo: boolean }>>({});
  const noteArtifactArchived = useCallback((artifact: ArtifactRecord, focusUndo: boolean) => {
    setArchivedUndoRows(previous => ({ ...previous, [artifact.threadId]: { id: artifact.id, title: artifact.title, threadId: artifact.threadId, messageId: artifact.messageId, focusUndo } }));
  }, []);
  const clearArchivedUndo = useCallback((threadId: string) => {
    setArchivedUndoRows(previous => {
      if (!previous[threadId]) return previous;
      const next = { ...previous }; delete next[threadId]; return next;
    });
  }, []);
  const announceArtifactRestore = useCallback((text: string) => {
    setAnnouncement('');
    window.setTimeout(() => setAnnouncement(value => value === text ? value : text), 0);
  }, []);
  useEffect(() => {
    setArchivedUndoRows(previous => {
      let changed = false; const next = { ...previous };
      for (const [threadId, row] of Object.entries(previous)) {
        const artifact = snapshot.artifacts.find(item => item.id === row.id);
        if (!artifact || artifact.lifecycle === 'active') { delete next[threadId]; changed = true; }
      }
      return changed ? next : previous;
    });
  }, [snapshot.artifacts]);
  const previousRunEvent = useRef<{ threadId: string | null; status: string | null; pending: string[] } | null>(null);
  const [historyCounts, setHistoryCounts] = useState<Record<string, number>>({});
  const historyStarts = useRef(new Map<string, number>());
  const [historyAnchor] = useState(createHistoryAnchor);
  // Pages of older messages fetched on demand once the snapshot's per-thread
  // window is exhausted, keyed by thread id.
  const olderMessages = useRef(new Map<string, Message[]>());
  const lastWindowHeads = useRef(new Map<string, string | undefined>());
  const [olderPageTick, setOlderPageTick] = useState(0);
  const selectNow = (id: string | null) => { setSelectedPluginId(null);setSelectedPluginWorkspace(null); if(pinnedThreadId&&id&&id!==pinnedThreadId){if(embeddedThreadId&&onRequestThread)onRequestThread(id);else toast('Choose another conversation in the main workspace.');return;}if(id&&!pinnedThreadId&&desktop){const owner=desktop.windows.find(info=>info.id!==desktop.context.windowId&&info.surface.kind==='thread'&&info.surface.threadId===id);if(owner){void desktop.bridge.focus(owner.id).catch(cause=>reportError(messageOf(cause)));setSidebarOpen(false);return;}}if(id&&splitEnabled&&convSplitState.layout){const current=convSplitState.layout,target=Object.values(current.panes).find(pane=>pane.viewIds.some(viewId=>current.views[viewId]?.kind==='thread'&&current.views[viewId]?.binding.threadId===id));void placeSplitThread(id,target?.id??current.focusedPaneId).catch(cause=>reportError(messageOf(cause)));setSidebarOpen(false);return;}  setSelectedId(id); setSidebarOpen(false);  if (id) writeString(storageKeys.selectedThread, id); else removeStored(storageKeys.selectedThread); /* Selection still works when storage is unavailable. */ };
  // A thread select never detaches editors: retained views keep their bodies and leases mounted.
  // Flushing the source journal is enough; detach guards must not block or abort the switch.
  const select = (id:string|null) => {selectNow(id);void prepareSourceJournal().catch(cause=>reportError(messageOf(cause)));};
  const selectRef = useRef(select); selectRef.current = select;
  const createThread = (prepare?: PrepareThread, projectId?: string): Promise<string> => {
    if (creationPending.current) return creationPending.current;
    setThreadCreating(true);
    const before = new Set(snapshotRef.current.threads.map(item => item.id));
    creationPending.current = (async () => {
      const receipt = await command('thread.create', projectId?{projectId}:{});
      const result = receipt.result as { id?: string; threadId?: string; thread?: { id?: string } } | null;
      const id = result?.id ?? result?.threadId ?? result?.thread?.id ?? (await getSnapshot()).threads.find(item => !before.has(item.id))?.id;
      if (!id) throw new Error('The new thread was not returned by the host.');
      // Migrate before publishing the thread: its keyed composer must recover the
      // newest draft, and pending actions remain guarded across that remount.
      await prepare?.(id);
      await refresh();
      select(id); return id;
    })().finally(() => { creationPending.current = null; setThreadCreating(false); });
    return creationPending.current;
  };
  const explorerRevealRef = useRef(async (threadId: string) => { select(threadId); });
  explorerRevealRef.current = async threadId => {
    // Explorer requests must arrive at the conversation itself, not merely mutate
    // selection underneath a retained/custom canvas that still owns the workarea.
    if (canvasActive) {
      setWorkspaceMode('chat');
      if (activeCanvas?.preset !== 'workspace' && host?.choosePreset) await host.choosePreset('workspace');
    }
    select(threadId);
  };
  const workspaceStateRef = useRef(workspaceState); workspaceStateRef.current = workspaceState;
  const explorerActionsRef = useRef({ createThread }); explorerActionsRef.current = { createThread };
  const explorerHandlerRef = useRef<((path: string) => void) | null>(null);
  if (!explorerHandlerRef.current) explorerHandlerRef.current = createExplorerOpenHandler(() => ({
    projects: () => workspaceStateRef.current.envelope?.projects ?? null,
    connect: (name, folder) => workspaceStateRef.current.send('workspace.project.connect', { name, path: folder }),
    pendingThread: () => creationPending.current,
    createThread: projectId => explorerActionsRef.current.createThread(undefined, projectId),
    select: threadId => explorerRevealRef.current(threadId),
    toast,
  }));
  // Only the main desktop window consumes Explorer open requests, and only once
  // bootstrap finished and a workspace envelope exists; unsubscribing tells the
  // main process the renderer is not ready again (T03 handshake).
  useEffect(() => {
    const dispatch = explorerHandlerRef.current;
    if (embeddedThreadId || desktopSurface?.kind !== 'main' || !loaded || !workspaceEnvelope || !dispatch || !desktop?.bridge.onOpenProjectRequest) return;
    return desktop.bridge.onOpenProjectRequest(dispatch);
  }, [desktop?.bridge, desktopSurface?.kind, loaded, workspaceEnvelope != null, embeddedThreadId]);
  const ensureThread = async (prepare: PrepareThread) => {
    if (!thread) return createThread(prepare);
    await prepare(thread.id); return thread.id;
  };
  const prepareReplacementThreadModel=(id:string,model:string|undefined)=>model?journalWrite(modelChoiceKey(id),model).then(()=>{}):Promise.resolve();
  const newThreadRef = useRef<(model?:string) => Promise<void>>(async()=>{}); newThreadRef.current = async(model?:string)=>{if(composerPending.current||creationPending.current)return;await prepareWorkspace();openProjectSelection(undefined,document.activeElement as HTMLElement|null,id=>prepareReplacementThreadModel(id,model));};
  const sidebarRows = useRef<string[]>([]);
  const mruThreads = useRef<string[]>([]);
  const [switcher, setSwitcher] = useState<{order: string[]; index: number} | null>(null);
  const switcherRef = useRef<typeof switcher>(null); switcherRef.current = switcher;
  useEffect(() => { if (thread?.id) mruThreads.current = mruPush(mruThreads.current, thread.id); }, [thread?.id]);
  // Hold-to-preview switcher: commit the highlighted row when every primary
  // modifier is released; cancel on window blur so an OS-level switch never
  // selects a thread by surprise.
  useEffect(() => {
    const commit = () => { const sw = switcherRef.current; if (!sw) return; setSwitcher(null); const target = sw.order[sw.index]; if (target) selectRef.current(target); };
    const up = (event: KeyboardEvent) => { if (switcherRef.current && !(event.ctrlKey || event.metaKey || event.altKey)) commit(); };
    const blur = () => { if (switcherRef.current) setSwitcher(null); };
    window.addEventListener('keyup', up); window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keyup', up); window.removeEventListener('blur', blur); };
  }, []);
  useEffect(() => { if(embeddedThreadId)return;const key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const editableTarget = editableShortcutTarget(event.target);
    if (!editableTarget && settingsOpen && matchesShortcut(event, chordFor('show-shortcuts'))) {
      event.preventDefault(); setSettingsOpen(false); return;
    }
    if (document.querySelector('dialog[open]:not(.thread-switcher-dialog)')) return;
    const stopOwner = () => { const focused = snapshotRef.current.threads.find(item => item.id === placedThread.current); const owner = focused?.runId ? focused : modelThreadRef.current; if (!owner || (!owner.runId && owner.status !== 'working')) return false; void stopConversation(owner, host?.composers ?? sharedComposers).then(() => refresh()).catch(error => reportError(messageOf(error))); return true; };
    // Editable targets own every key: no global binding may fire from text
    // entry. The stop chord alone is evaluated, and only consumes the event
    // when a working owner was actually found and stop was initiated.
    if (editableTarget) {
      if (matchesShortcut(event, keybindingsForPlatform.stop) && stopOwner()) event.preventDefault();
      return;
    }
    const sw = switcherRef.current;
    if (sw) {
      if (matchesShortcut(event, keybindingsForPlatform.threadCycleForward) || matchesShortcut(event, keybindingsForPlatform.threadCycleBackward) || event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        if (event.key === 'Escape') { setSwitcher(null); return; }
        if (event.key === 'Enter') { const target = sw.order[sw.index]; setSwitcher(null); if (target) selectRef.current(target); return; }
        const back = matchesShortcut(event, keybindingsForPlatform.threadCycleBackward) || event.key === 'ArrowUp';
        setSwitcher(v => v ? {order: v.order, index: (v.index + (back ? -1 : 1) + v.order.length) % v.order.length} : v);
        return;
      }
    }
    const sidebarDigit =
      matchesShortcut(event, keybindingsForPlatform.threadSidebar1) ? 1 :
      matchesShortcut(event, keybindingsForPlatform.threadSidebar2) ? 2 :
      matchesShortcut(event, keybindingsForPlatform.threadSidebar3) ? 3 :
      matchesShortcut(event, keybindingsForPlatform.threadSidebar4) ? 4 :
      matchesShortcut(event, keybindingsForPlatform.threadSidebar5) ? 5 :
      matchesShortcut(event, keybindingsForPlatform.threadSidebar6) ? 6 :
      matchesShortcut(event, keybindingsForPlatform.threadSidebar7) ? 7 :
      matchesShortcut(event, keybindingsForPlatform.threadSidebar8) ? 8 :
      matchesShortcut(event, keybindingsForPlatform.threadSidebar9) ? 9 : 0;
    if (sidebarDigit) {
      event.preventDefault();
      const target = sidebarRows.current[sidebarDigit - 1];
      if (target) selectRef.current(target);
      return;
    }
    if (matchesShortcut(event, keybindingsForPlatform.threadNextUnread)) {
      event.preventDefault();
      const target = nextUnreadInOrder(sidebarRows.current, snapshotRef.current.threads, thread?.id ?? null);
      if (target) selectRef.current(target); else toast('No other unread threads.');
      return;
    }
    if (matchesShortcut(event, keybindingsForPlatform.threadCycleForward) || matchesShortcut(event, keybindingsForPlatform.threadCycleBackward)) {
      event.preventDefault();
      const rows = sidebarRows.current;
      const order = [...mruVisible(mruThreads.current, rows), ...rows.filter(id => !mruThreads.current.includes(id))];
      const back = matchesShortcut(event, keybindingsForPlatform.threadCycleBackward);
      const current = order.indexOf(thread?.id ?? '');
      if (order.length > 1) setSwitcher({order, index: current >= 0 ? (current + (back ? order.length - 1 : 1)) % order.length : 0});
      return;
    }
    if (matchesShortcut(event, keybindingsForPlatform.search)) { event.preventDefault(); setSidebarOpen(true); setLayout(value => ({ ...value, sidebarCollapsed: false })); setSearchFocusRequest(value => value + 1); }

    else if (matchesShortcut(event, keybindingsForPlatform.newThread)) { event.preventDefault(); if (!composerPending.current) void newThreadRef.current().catch(error => reportError(messageOf(error))); }
    else if (matchesShortcut(event, keybindingsForPlatform.toggleSidebar)) { event.preventDefault(); if (mobile) setSidebarOpen(value => !value); else setLayout(value => ({ ...value, sidebarCollapsed: !value.sidebarCollapsed })); }
    else if (matchesShortcut(event, keybindingsForPlatform.toggleRightPanel)) { event.preventDefault(); if (panelOpenRef.current) { rescuePanelFocus(); setLayout(value => ({ ...value, rightPanelOpen: false })); } else { panelFocusOnOpen.current = true; setLayout(value => ({ ...value, rightPanelOpen: true })); } }
    else if (matchesShortcut(event, keybindingsForPlatform.openSettings)) { event.preventDefault(); setSettingsSection('general'); setSettingsOpen(true); }
    else if (matchesShortcut(event, keybindingsForPlatform.stop)) { if (stopOwner()) event.preventDefault(); }
    else if (!editableTarget && matchesShortcut(event, chordFor('show-shortcuts'))) { event.preventDefault(); setSettingsSection('keybindings'); setSettingsOpen(true); }
    if (matchesShortcut(event, 'Escape') && !event.defaultPrevented) { setSidebarOpen(false);  }
  }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, [keybindingsForPlatform, selectedId, thread?.id, mobile, refresh, host?.composers, settingsOpen, layout.rightPanelOpen, focusStandardPanel]);

  const conversationMotion=useRef<ReturnType<typeof createConversationScroll>|null>(null),conversationElement=useRef<HTMLElement|null>(null);
  const conversationFrame=useRef<HTMLDivElement>(null),visibleWrapper=useRef<HTMLDivElement>(null),promptNavDescription=useId();
  useEffect(()=>()=>conversationMotion.current?.dispose(),[]);
  const messages = snapshot.messages.filter(item => item.threadId === thread?.id);
  const activeHistoryId=thread?.id??'new';
  const activeCachedHistory=olderMessages.current.get(activeHistoryId);
  const activeOlder=activeCachedHistory?.length?(()=>{
    const activeMessageIds=new Set(messages.map(message=>message.id));
    return activeCachedHistory.filter(message=>!activeMessageIds.has(message.id));
  })():[];
  const activeHistoryStart=historyStarts.current.get(activeHistoryId)??Math.max(0,activeOlder.length+messages.length-100);
  const activeHistoryControl=useRef<HTMLButtonElement>(null);
  const canLoadActiveHistory=Boolean(thread&&canLoadConversationHistory(activeHistoryStart,snapshot.messagesTruncated?.[activeHistoryId]??0,activeOlder.length));
  const requests = snapshot.requests.filter(item => item.threadId === thread?.id && item.status === 'pending');
  useEffect(() => {
    const pending = [
      ...requests.map(item => item.title),
      ...snapshot.operations.filter(item => item.threadId === thread?.id && item.status === 'prepared' && !item.approved).map(item => item.description || item.kind),
    ];
    const currentThreadId = thread?.id ?? null;
    const previous = previousRunEvent.current;
    previousRunEvent.current = { threadId: currentThreadId, status: thread?.status ?? null, pending };
    if (!previous || previous.threadId !== currentThreadId) return;
    const events = runEventAnnouncements({ previousStatus: previous.status, status: thread?.status ?? null, error: thread?.error, previousPendingApprovals: previous.pending, pendingApprovals: pending });
    setAlert(value => announcementRegionText(value, events.filter(event => event.assertive).map(event => event.text)));
    setAnnouncement(value => announcementRegionText(value, events.filter(event => !event.assertive).map(event => event.text)));
  }, [thread?.id, thread?.status, thread?.error, snapshot.requests, snapshot.operations]);
  useLayoutEffect(() => {
    const element = conversation.current;
    if (!element || !loaded) return;
    if(conversationElement.current!==element||!conversationMotion.current){conversationMotion.current?.dispose();conversationMotion.current=createConversationScroll(element);conversationElement.current=element;}
    const id = thread?.id ?? 'new';
    const position = readingPositions.current.get(id) ?? { top: 0, tail: true };
    const changedThread = previousConversation.current !== id;
    const update = JSON.stringify([messages.length, messages.at(-1)?.id, messages.at(-1)?.content, requests.map(item => [item.id, item.revision]), thread?.status]);
    const anchor = historyAnchor.consume(id, element);
    conversationMotion.current.update(id,position,anchor);
    if (anchor && !changedThread) readingPositions.current.set(id, { ...position, top: element.scrollTop });
    if (!changedThread && previousUpdate.current !== update) { const live = conversationMotion.current?.position(); if (!(live ?? position).tail) { setAnnouncement('New conversation updates available.'); setLatestAvailable(true); } }
    if (changedThread) { setLatestAvailable(!position.tail); setAnnouncement(''); }
    previousConversation.current = id; previousUpdate.current = update;
  }, [thread?.id, snapshot, loaded, historyCounts, olderPageTick, canvasActive, historyAnchor]);
  const captureHistoryAnchor = (owner: string) => {
    const element = conversation.current;
    if (element?.getClientRects().length) historyAnchor.capture(owner, previousConversation.current, element);
  };
  const rememberPosition = () => {
    const position=conversationMotion.current?.remember();if(!position)return;
    readingPositions.current.set(thread?.id??'new',position);
    setLatestAvailable(!position.tail);
  };
  const onReplyJump = useCallback((top:number)=>{
    const position=conversationMotion.current?.jumpToReadingPosition(top);if(!position)return;
    readingPositions.current.set(thread?.id??'new',position);
    setLatestAvailable(!position.tail);setAnnouncement('');
  },[thread?.id]);
  const archive = async (id: string, discard = false, confirmed = false) => {
    if (!discard && Object.values(dirtyWidgets).includes(id)) { setArchiveThread(id);  return; }
    if (!discard && !confirmed && preferences.archiveConfirmation) { setConfirmArchive(id);  return; }
    const title = snapshotRef.current.threads.find(item => item.id === id)?.title ?? 'thread';
    try { if(discard)for(const artifactId of Object.keys(dirtyWidgets).filter(key=>dirtyWidgets[key]===id)){const release=widgetDiscards.current.get(artifactId);if(!release)throw Error('Reopen the owning conversation before discarding its widget edits.');await release();} await command('thread.archive', {}, id); setDirtyWidgets(previous => Object.fromEntries(Object.entries(previous).filter(([, threadId]) => threadId !== id))); setArchiveThread(null); if (id === thread?.id) select(null); notifyThreadArchived(id,title,refresh); await refresh(); } catch (error) { reportError(messageOf(error)); }
  };
  // Windowed threads' older messages are not in the snapshot; ask the server
  // which of them still match the query.
  const [deepMatches, setDeepMatches] = useState<HistoricalThreadMatches>();
  useEffect(() => {
    const query = search.trim(), ids = Object.keys(snapshot.messagesTruncated ?? {});
    if (!query || !ids.length) { setDeepMatches(undefined); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void searchThreadMessages(query, ids, controller.signal).then(page => {
        if (!controller.signal.aborted) setDeepMatches({query, ids: new Set(page.threadIds)});
      }).catch(() => {});
    }, 250);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [search, snapshot.messagesTruncated]);
  const matching = useMemo(() =>
    matchingThreads(snapshot.threads, snapshot.messages, search, preferences.projectOrder, deepMatches),
  [snapshot.threads, snapshot.messages, search, preferences.projectOrder, deepMatches]);
  const updateModel = async (id: string) => {
    setModelId(id);
    const ownerKey=thread?.id??'new';
    await journalWrite(modelChoiceKey(ownerKey),id).catch(()=>reportError('The model choice could not be saved.'));
    const resolution=modelResolutionRef.current;
    // R05: a composer pick under a project default never rewrites the global default.
    if(!pickWritesGlobalDefault(resolution)){const next={...resolution,source:'explicit' as ModelSource,reasoningDropped:false};modelResolutionRef.current=next;setModelResolution(next);return;}
    if(resolution.source&&resolution.source!=='bound'){const next={...resolution,source:'explicit' as ModelSource};modelResolutionRef.current=next;setModelResolution(next);}
    void command('settings.update', { modelId: id }).then(() => refresh()).catch(error => reportError(messageOf(error)));
  };

  const detachedPlan=useDetachedSurface(thread?{kind:'plan',threadId:thread.id}:null),detachedNavigation=useDetachedSurface({kind:'navigation'});
  const pendingThread=usePendingSurface(candidateThread?{kind:'thread',threadId:candidateThread.id}:null);
  const threadHeld=Boolean((detachedThread&&!mainDetached)||pendingThread||desktop?.closing);
  const [composerChanges,setComposerChanges]=useState(()=>new Set<string>());
  const reportComposerChanges=useCallback((id:string,available:boolean)=>{
    const reachable=available&&embeddedActive&&!threadHeld;
    setComposerChanges(current=>{if(current.has(id)===reachable)return current;const next=new Set(current);if(reachable)next.add(id);else next.delete(id);return next;});
    onComposerChangesAvailability?.(id,reachable);
  },[embeddedActive,threadHeld,onComposerChangesAvailability]);
  const composerChangesAvailable=Boolean(thread&&!threadParent(thread)&&!delegatedThread(thread)&&!pinnedThreadId&&!embeddedThreadId&&!threadHeld&&composerChanges.has(thread.id));
  const prepareSourceJournal=async()=>{
    if(thread)await prepareSourceOwnerHandoff({threadId:thread.id,projectId:thread.projectId??null,workspaceId:thread.workspaceId??null});
    await journalFlush();
  };
  const prepareWorkspace=async()=>{await prepareSourceJournal();await prepareEditorHandoff();};
  const updateCanvasPanel=async(panel:PanelPlacement,patch:Partial<PanelPlacement>)=>{if(!activeCanvas)throw Error('Choose a canvas first.');if(patch.visible===false||patch.placement==='native')await prepareWorkspace();if(!activeCanvas.panels.some(value=>value.id===panel.id))await workspaceState.send('workspace.panel.add',{canvasId:activeCanvas.id,panel:{id:panel.id,kind:panel.kind,binding:panel.binding},bounds:panel.bounds});await workspaceState.send('workspace.panel.update',{panelId:panel.id,patch});};
  const panelTitle=(panel:PanelPlacement)=>panel.kind==='thread'?displayThreadTitle(snapshot.threads.find(item=>item.id===panel.binding.threadId),'Unavailable conversation'):panel.kind==='artifact'?snapshot.artifacts.find(item=>item.id===panel.binding.artifactId)?.title??'Artifact':panelLabels[panel.kind];
  const excerptComposerFor=(binding:PanelBinding):TerminalExcerptComposer|undefined=>{
    const owner=snapshot.threads.find(item=>item.id===binding.threadId),composers=host?.composers??sharedComposers;
    const mounted=canvasActive?canvasPanels.some(panel=>panel.kind==='thread'&&panel.binding.threadId===owner?.id&&panel.visible&&!panel.collapsed):owner?.id===thread?.id;
    if(!composers||!mounted||!owner?.projectId||binding.authority.kind!=='local'||threadParent(owner)||delegatedThread(owner)||threadHeld||desktop&&desktop.ownership({kind:'thread',threadId:owner.id})===undefined)return;
    const target:ConversationComposerTarget={kind:'conversation',threadId:owner.id,projectId:owner.projectId,modelId:owner.modelId??null,working:Boolean(owner.runId)||owner.status==='working'};
    return {projectId:owner.projectId,threadId:owner.id,addExcerpt:async excerpt=>{await composers.prepare(target);await composers.addExcerpt(target,excerpt);}};
  };
  const openUsage=(ownerId=thread?.id)=>{setUsageThreadId(ownerId??null);setUsageOpen(true);};
  const usageOwner=snapshot.threads.find(item=>item.id===usageThreadId);
  const usageReport=runtimeUsageReport(usageOwner,usageThreadId?snapshot.usage[usageThreadId]:undefined);
  useEffect(()=>{
    const legacyUsage=layout.activeTab==='usage'||layout.openTabs.includes('usage');
    if(!loaded||!workspaceEnvelope||pinnedThreadId||navigationOnly||!legacyUsage||splitEnabled&&!convSplitState.layout)return;
    if(layout.activeTab==='usage'&&layout.rightPanelOpen&&!splitEnabled&&!canvasActive&&!customDock&&!selectedPluginId){setUsageThreadId(thread?.id??null);setUsageOpen(true);}
    setLayout(value=>{
      const openTabs=value.openTabs.filter(tab=>tab!=='usage');
      if(value.activeTab!=='usage')return openTabs.length===value.openTabs.length?value:{...value,openTabs};
      return {...value,activeTab:'notes',openTabs:openTabs.includes('notes')?openTabs:[...openTabs,'notes']};
    });
  },[loaded,workspaceEnvelope,pinnedThreadId,navigationOnly,layout.activeTab,layout.openTabs,layout.rightPanelOpen,canvasActive,customDock,splitEnabled,convSplitState.layout,selectedPluginId,thread?.id]);
  const [reviewRequest,setReviewRequest]=useState<ReviewRequest>();
  const pendingReviewId=useRef<number|undefined>(undefined);
  const handleReviewRequest=useCallback((id:number)=>{if(pendingReviewId.current===id)pendingReviewId.current=undefined;setReviewRequest(current=>current?.id===id?undefined:current);},[]);
  const addCanvasPanel=async(kind:WorkspacePanelKind,explicitBinding?:PanelBinding,onOpened?:(id:string)=>void)=>{
    if(customDock){await openSplitTool(kind,undefined,false,explicitBinding?.threadId,false,explicitBinding);return;}

    if(kind==='usage'&&(!explicitBinding||explicitBinding.authority.kind==='local')){openUsage(explicitBinding?.threadId??thread?.id);return;}
    if(!canvasActive&&workspaceMode==='chat'&&!explicitBinding&&['artifact','plan','files','diff','notes','output','usage','terminal','pull-request','linked-pull-requests'].includes(kind)){await prepareWorkspace();setLayout(value=>{const tab=kind as typeof value.activeTab;return {...value,rightPanelOpen:true,activeTab:tab,openTabs:value.openTabs.includes(tab)?value.openTabs:[...value.openTabs,tab]};});return;}
    if(!activeCanvas)throw Error('Choose a canvas first.');
    const binding:PanelBinding=explicitBinding?{...explicitBinding}:{authority:{kind:'local'},...(thread?{threadId:thread.id}:{}),...(thread&&threadProject(thread)!=='unassigned'?{projectId:threadProject(thread)}:{})};
    const owner=snapshot.threads.find(item=>item.id===binding.threadId);
    if(['thread','plan','agent','artifact','notes'].includes(kind)&&!owner)throw Error('Choose a conversation before adding this panel.');
    if(kind==='thread'&&!canvasActive&&owner?.id===thread?.id){toast('This conversation is already open.');return;}
    if(kind==='artifact'){const artifact=snapshot.artifacts.find(item=>item.threadId===owner?.id&&item.lifecycle==='active');if(!artifact)throw Error('This conversation has no active artifact.');binding.artifactId=artifact.id;}
    if(kind==='agent'){const agent=selectPlanRecord(snapshot,owner?.id)?.plan?.agents[0];if(!agent)throw Error('This conversation has no delegated agent yet.');binding.agentId=agent.id;}
    if(kind==='browser')binding.browserId='browser-'+crypto.randomUUID();
    // A new pane must receive its own host-persisted PTY reference, including when opened from an exited pane.
    if(kind==='terminal'&&!binding.terminalAttachOnly)delete binding.terminalId;
    const area=document.querySelector<HTMLElement>(canvasActive?'.workspace-canvas':'.shell-workarea');
    const size={width:area?.clientWidth??Math.max(320,viewportWidth-layout.sidebarWidth),height:Math.max(200,(area?.clientHeight??window.innerHeight)-(canvasActive?0:220))};
    const bounds=findCanvasPanelBounds(canvasPanels,activeCanvas.viewport,size,{width:kind==='thread'?520:480,height:Math.min(600,size.height-48)});
    const id='panel-'+crypto.randomUUID();
    await workspaceState.send('workspace.panel.add',{canvasId:activeCanvas.id,panel:{id,kind,binding},bounds});onOpened?.(id);
  };
  const openTerminalInDirectory=async(projectId:string,threadId:string|undefined,directory:{path:string;proof:string})=>{
    const terminalId=crypto.randomUUID();
    const created=await apiPost<{id:string}>('/api/terminals',{projectId,...(threadId?{threadId}:{}),terminalId,directory});
    if(created.id!==terminalId)throw Error('The terminal acknowledgement did not match the request.');
    try{
      await addCanvasPanel('terminal',{authority:{kind:'local'},projectId,...(threadId?{threadId}:{}),terminalId,terminalAttachOnly:true});
    }catch(error){
      await apiPost(`/api/terminals/${encodeURIComponent(terminalId)}/commands`,{projectId,...(threadId?{threadId}:{}),type:'stop'}).catch(()=>undefined);
      throw error;
    }
  };
  const resolvePanelBinding=(panel:PanelPlacement):PanelBinding=>{const binding=panel.binding;if(binding.authority.kind!=='local')return binding;if(binding.liveProject&&binding.projectId){const current=thread&&threadProject(thread)===binding.projectId?thread:snapshot.threads.filter(item=>threadProject(item)===binding.projectId&&!threadParent(item)).toSorted((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0];return {...binding,threadId:current?.id};}return binding.threadId?binding:{...binding,...(thread?{threadId:thread.id}:{}),...(thread&&threadProject(thread)!=='unassigned'&&!binding.projectId?{projectId:threadProject(thread)}:{})};};
  const canvasBody=(panel:PanelPlacement,visible:boolean)=>{const binding=resolvePanelBinding(panel),owner=snapshot.threads.find(item=>item.id===binding.threadId),native=desktop&&panelNativeWindow({...panel,binding},desktop.windows.filter(value=>value.id!==desktop.context.windowId));if(native)return <div className="panel-note"><p>This view is open in another window.</p><button className="quiet" onClick={()=>void desktop?.bridge.focus(native.id).catch(cause=>reportError(messageOf(cause)))}>Focus window</button></div>;if(binding.authority.kind==='plugin'){const authority=binding.authority,plugin=plugins.find(value=>value.id===authority.pluginId),surface=panelDesktopSurface({...panel,binding});return plugin&&surface.kind==='plugin'?<PluginFrame key={panel.id} plugin={plugin} theme={theme} surface={surface} active={visible}/>:<p className="panel-note" role="alert">The owning plug-in is unavailable. Saved panel data is retained.</p>;}if(panel.kind==='thread')return owner?<CanvasThread sharedComposers={host?.composers??sharedComposers} liveMessages={liveMessages.current} key={owner.id} thread={owner} snapshot={snapshot} compactionOutcome={compactionFeeds[owner.id]?.outcome} onCompactionInspectorOpenChange={reportCompactionInspectorOpen} visible={visible} blocked={Boolean(desktop?.closing)||settingsOpen||usageOpen||Boolean(resourcePicker)||rename} refresh={refresh} setup={()=>{setSettingsSection('providers');setSettingsOpen(true);}} openResource={(_id,opener)=>openResourcePicker(owner.id,opener)} browseProject={id=>{void addCanvasPanel('files',{...binding,resourceId:id,liveProject:false}).catch(cause=>reportError(messageOf(cause)));}} inspectChanges={()=>{void addCanvasPanel('diff',{...binding,liveProject:false}).catch(cause=>reportError(messageOf(cause)));}} reportError={reportError} selectProject={openProjectSelection}/>:<p role="alert" className="panel-note">The owning conversation is unavailable.</p>;if(panel.kind==='agent')return binding.threadId&&binding.agentId?<DelegatedAgentTranscript key={binding.threadId+':'+binding.agentId} threadId={binding.threadId} agentId={binding.agentId} snapshot={snapshot}/>:<p role='alert'>The owning subagent is unavailable.</p>;if(panel.kind==='plan')return <PlanStatus snapshot={snapshot} threadId={binding.threadId}/>;if(panel.kind==='context')return <ProjectContextSurface key={owner?.id??panel.id} thread={owner} snapshot={snapshot} workspaceProjects={workspaceEnvelope?.projects} refresh={refresh} onSelectThread={select} onShowChanges={()=>{void addCanvasPanel('diff',{...binding,liveProject:false}).catch(cause=>reportError(messageOf(cause)));}} onConnect={()=>openProjectConnect(binding)}/>;if(panel.kind==='browser'){const docked=desktop?.state.dockedBrowser;return docked&&docked.browserId===binding.browserId?<div style={{display:'flex',flexDirection:'column',height:'100%'}}><DesktopBrowserToolbar state={docked.state}/><DesktopBrowserSlot/></div>:<div className="panel-note"><p>No browser is currently docked in this workspace.</p></div>;}return <WorkspaceSurfaceBody reviewRequest={reviewRequest} onReviewHandled={handleReviewRequest} excerptComposer={excerptComposerFor(binding)} panelId={panel.id} kind={panel.kind} binding={binding} snapshot={snapshot} refresh={refresh} active={visible} preferences={preferences} onSelectThread={async id=>{await prepareWorkspace();select(id);}} onOpenTool={kind=>addCanvasPanel(kind,{...binding,liveProject:false})} onOpenTerminalInDirectory={openTerminalInDirectory}/>;};
  const canvasBodyGuarded=(panel:PanelPlacement,visible:boolean)=><SurfaceBoundary resetKey={panel.id}>{canvasBody(panel,visible)}</SurfaceBoundary>;
  const renderWorkspaceCanvas=(embedded=false)=>activeCanvas&&workspaceEnvelope?<WorkspaceCanvas embedded={embedded} threads={snapshot.threads} canvas={activeCanvas} panels={embedded?canvasPanels.filter(panel=>!(panel.kind==='thread'&&panel.binding.authority.kind==='local'&&resolvePanelBinding(panel).threadId===thread?.id)):canvasPanels} projects={workspaceEnvelope.projects} disabledKinds={workspaceEnvelope.state.disabledKinds} title={panelTitle} updatePanel={updateCanvasPanel} updateViewport={async viewport=>{await workspaceState.send('workspace.canvas.viewport',{canvasId:activeCanvas.id,...viewport});}} setFilter={async filter=>{await workspaceState.send('workspace.canvas.filter',{canvasId:activeCanvas.id,filter});}} renderBody={canvasBodyGuarded} detach={desktop?async panel=>{await detachPanelToNative(panel,desktop.detachSurface,updateCanvasPanel);}:undefined}/>:null;
  const openSidebarTool=(kind:'usage'|'linked-pull-requests',review?:Omit<ReviewRequest,'panelId'>)=>{pendingReviewId.current=review?.id;setReviewRequest(undefined);if(navigationOnly){toast('Open this tool in the main workspace.');return;}if(kind==='usage'){openUsage();return;}setSelectedPluginId(null);const binding:PanelBinding|undefined=review?{authority:{kind:'local'},threadId:review.threadId,projectId:review.projectId}:undefined;const opened=(panelId:string)=>{if(review&&pendingReviewId.current===review.id)setReviewRequest({...review,panelId});};if(canvasActive)void addCanvasPanel(kind,binding,opened).catch(cause=>reportError(messageOf(cause)));else if(splitEnabled&&splitState.layout)void openSplitTool(kind,undefined,true,review?.threadId??thread?.id,false,binding,opened).catch(cause=>reportError(messageOf(cause)));else {setLayout(value=>({...value,rightPanelOpen:true,activeTab:kind,openTabs:value.openTabs.includes(kind)?value.openTabs:[...value.openTabs,kind]}));opened('sidebar');}};
  const handledDockTarget=useRef<unknown>(null);
  const splitSelectionReady=Boolean(convSplitState.layout);
  useEffect(()=>{
    const target=desktop?.state.focusSurface;if(!target){handledDockTarget.current=null;return;}
    if(!workspaceEnvelope||handledDockTarget.current===target)return;
    const returningSplitThread=target.kind==='thread'&&desktop?.context.surface.kind==='main'&&splitEnabled;
    // Wait for canonical placement before consuming the native return intent.
    if(returningSplitThread&&!splitSelectionReady)return;
    handledDockTarget.current=target;
    if(target.kind==='plugin'){setOpenedPlugins(value=>value.includes(target.pluginId)?value:[...value,target.pluginId]);setSelectedPluginId(target.pluginId);}
    if(returningSplitThread){
      if(resolvedMainId!==target.threadId)select(target.threadId);
    }else if('threadId'in target&&target.threadId&&!pinnedThreadId)setSelectedId(target.threadId);
    if(target.kind==='plan')setPlanOpen(true);
    if(target.kind==='workspace'&&!target.panelId&&(!target.tab||['launcher','artifact','plan','files','diff','notes','output','usage'].includes(target.tab)))setLayout(value=>{const tab=target.tab&&target.tab!=='launcher'?target.tab as typeof value.activeTab:'artifact';return {...value,rightPanelOpen:true,activeTab:tab,openTabs:value.openTabs.includes(tab)?value.openTabs:[...value.openTabs,tab]};});
    void(async()=>{
      let latest=await workspaceState.refresh();
      const panels=panelsForDesktopSurface(latest.state.canvases.flatMap(canvas=>canvas.panels).filter(panel=>panel.placement==='native'),target);
      if(!panels.length)return;
      for(let attempt=0;;attempt++)try{
        for(const panel of panels){
          const current=panelsForDesktopSurface(latest.state.canvases.flatMap(canvas=>canvas.panels),target).find(value=>value.id===panel.id);
          if(!current||current.canvasId!==panel.canvasId||current.kind!==panel.kind||JSON.stringify(current.binding)!==JSON.stringify(panel.binding))throw Error('The owning panel changed during docking. Restore it from the current workspace.');
          latest=await workspaceState.send('workspace.panel.update',{baseRevision:latest.state.revision,panelId:panel.id,patch:{placement:'canvas',visible:true}});
        }
        latest=await workspaceState.send('workspace.canvas.select',{baseRevision:latest.state.revision,canvasId:panels[0].canvasId});return;
      }catch(cause){
        // Native placement saves can advance the revision during this idempotent handoff.
        if(!(cause instanceof ApiError)||cause.code!=='WORKSPACE_CHANGED'||attempt>=2)throw cause;
        latest=await workspaceState.refresh();
      }
    })().catch(cause=>{if(handledDockTarget.current===target)handledDockTarget.current=null;reportError(messageOf(cause));});
  },[desktop?.state.focusSurface,workspaceEnvelope,splitEnabled,splitSelectionReady]);
  const placeSplitThread=async(threadId:string,paneId=convSplitState.layout?.focusedPaneId,edge:SplitDropEdge='center',outer=false)=>{
    const current=convSplitState.layout;if(!current||!paneId)throw Error('Wait for the workspace to load.');
    const next=threadPlacementCommand(current,snapshotRef.current.threads,threadId,paneId,edge,outer);
    await journalFlush();
    const placed=await convSplitState.send(next.type,next.payload);writeString(storageKeys.selectedThread,threadId);/* Current selection remains usable. */placedThread.current=threadId;setSelectedId(threadId);publishMainSelection(placed);
  };
  useEffect(()=>{
    if(!splitEnabled||!convSplitState.layout||!thread||placedThread.current===thread.id)return;
    const current=convSplitState.layout,existing=Object.values(current.panes).find(pane=>pane.viewIds.some(id=>current.views[id]?.kind==='thread'&&current.views[id]?.binding.threadId===thread.id));
    if(existing&&!existing.collapsed&&existing.activeViewId&&current.views[existing.activeViewId]?.kind==='thread'&&current.views[existing.activeViewId]?.binding.threadId===thread.id){placedThread.current=focusedSplitThread(current)??thread.id;return;}
    placedThread.current=thread.id;
    void placeSplitThread(thread.id,existing?.id??current.focusedPaneId).catch(cause=>{placedThread.current=null;reportError(messageOf(cause));});
  },[splitEnabled,convSplitState.layout,thread?.id]);
  const focusedSplitThread=(layout:SplitWorkspaceLayout)=>{
    const viewId=document.activeElement?.closest<HTMLElement>('[data-split-view]')?.dataset.splitView,view=viewId?layout.views[viewId]:undefined;
    return view?.kind==='thread'&&view.binding.authority.kind==='local'?view.binding.threadId:undefined;
  };
  const focusSplitOwner=(view:SurfaceRef)=>{if(view.binding.authority.kind!=='local'||!view.binding.threadId)return;placedThread.current=view.binding.threadId;setSelectedId(view.binding.threadId);};
  const convSendSplitCommand=async(type:string,payload:Record<string,unknown>)=>{
    if(type==='view.activate')await journalFlush();
    const before=convSplitState.layout,next=await convSplitState.send(type,payload),target=typeof payload.viewId==='string'?before?.views[payload.viewId]:next.panes[next.focusedPaneId]?.activeViewId?next.views[next.panes[next.focusedPaneId]!.activeViewId!]:undefined;
    if(target)focusSplitOwner(target);publishMainSelection(next);return next;
  };
  const placementBase=(layout:SplitWorkspaceLayout,mainPaneId:string):ConversationPlacementRecord=>mainPlacement??{version:1,workspaceId:layout.id,mainPaneId,mainSelection:{kind:'new'},floating:{},mainBasis:mainBasisOf(layout,mainPaneId)};
  // Placement commands all follow pending-intent → acknowledged send → commit-or-recover (T02/T03). commit runs only when the expectation holds.
  const runPlacementCommand=async(base:ConversationPlacementRecord,intent:PendingPlacementIntent,type:string,payload:Record<string,unknown>,commit:(next:SplitWorkspaceLayout,floating:ConversationPlacementRecord['floating'])=>void)=>{
    writePlacementRecord({...base,pending:intent});
    try{
      await prepareWorkspace();
      let next:SplitWorkspaceLayout;
      try{next=await convSplitState.send(type,{...payload,baseRevision:intent.baseRevision});}
      catch(cause){
        // A held preflight can lose a revision race to a concurrent command;
        // retry once against the freshest committed revision (the send hook
        // defaults baseRevision to it) rather than failing the placement.
        if(!(cause instanceof ApiError)||cause.code!=='WORKSPACE_CHANGED')throw cause;
        next=await convSplitState.send(type,payload);
      }
      const committedRaw=readPlacementRaw(next.id),committedFloating=committedRaw?readConversationPlacement(committedRaw,next,snapshot.threads,{width:window.innerWidth,height:window.innerHeight},selectedId).floating:base.floating;
      if(expectationHolds(next,intent.expectation))commit(next,committedFloating);
      else writePlacementRecord({...base,floating:committedFloating,pending:undefined,recovery:'layout-changed'});
    }catch(cause){const message=messageOf(cause);convSplitState.dismissError(message);reportError(message);}
  };
  // Detach parks the conversation and floats it on the same plane; main becomes explicitly empty (T02/R02).
  const detachConversation=async(view:SurfaceRef,requestedRect?:ChatRect)=>{
    const current=convSplitState.layout;
    if(!current||view.kind!=='thread'||view.binding.authority.kind!=='local')return;
    const mainPaneId=resolveMainPaneId(current),base=placementBase(current,mainPaneId),viewport={width:window.innerWidth,height:window.innerHeight},cascadeIndex=chooseCascadeIndex(base.floating),rect=clampChatRect(requestedRect??{...DEFAULT_FLOAT_RECT,x:DEFAULT_FLOAT_RECT.x+cascadeIndex*24,y:DEFAULT_FLOAT_RECT.y+cascadeIndex*24},viewport);
    const expectation=capturePlacementExpectation(current,{type:'view.park',payload:{viewId:view.id}},mainPaneId);
    const intent:PendingPlacementIntent={id:crypto.randomUUID(),kind:'detach',baseRevision:current.revision,targetViewId:view.id,desiredMainSelection:{kind:'empty'},desiredMainPaneId:mainPaneId,floatingAdd:{[view.id]:{view,rect}},floatingRemove:[],expectation};
    await runPlacementCommand(base,intent,'view.park',{viewId:view.id},(next,floating)=>{
      const nextFloating=floating[view.id]?floating:{...floating,[view.id]:{view,rect}};
      writePlacementRecord({version:1,workspaceId:next.id,mainPaneId,mainSelection:{kind:'empty'},floating:nextFloating,mainBasis:mainBasisOf(next,mainPaneId)});
      const focusedThreadId=focusedSplitThread(next);
      placedThread.current=focusedThreadId??null;setSelectedId(focusedThreadId??null);removeStored(storageKeys.selectedThread);/* Selection remains usable. */
    });
  };
  // Return replaces the main pane with the floating conversation, parking whatever occupied main (T02/R02).
  const returnConversation=async(view:SurfaceRef)=>{
    const current=convSplitState.layout;
    if(!current||view.kind!=='thread'||view.binding.authority.kind!=='local'||!view.binding.threadId)return;
    const threadId=view.binding.threadId,mainPaneId=resolveMainPaneId(current);
    const base=placementBase(current,mainPaneId);
    const expectation=capturePlacementExpectation(current,{type:'view.open',payload:{paneId:mainPaneId,view,placement:'replace'}},mainPaneId);
    const intent:PendingPlacementIntent={id:crypto.randomUUID(),kind:'return',baseRevision:current.revision,targetViewId:view.id,desiredMainSelection:{kind:'thread',threadId},desiredMainPaneId:mainPaneId,floatingAdd:{},floatingRemove:[view.id],expectation};
    await runPlacementCommand(base,intent,'view.open',{paneId:mainPaneId,view,placement:'replace'},(next,floating)=>{
      const nextFloating={...floating};delete nextFloating[view.id];
      writePlacementRecord({version:1,workspaceId:next.id,mainPaneId,mainSelection:{kind:'thread',threadId},floating:nextFloating,mainBasis:mainBasisOf(next,mainPaneId)});
      const focusedThreadId=focusedSplitThread(next)??threadId;placedThread.current=focusedThreadId;setSelectedId(focusedThreadId);writeString(storageKeys.selectedThread,threadId);/* Selection remains usable. */
    });
  };
  // Docking a float into a real pane split is an acknowledged command, never a local geometry change (T03/R03).
  const dockFloat=async(view:SurfaceRef,paneId:string,edge:SplitDropEdge,outer=false)=>{
    const current=convSplitState.layout;
    if(!current||view.binding.authority.kind!=='local'||!view.binding.threadId)return;
    const threadId=view.binding.threadId,base=mainPlacement;if(!base)return;
    const mainPaneId=resolveMainPaneId(current);
    const payload={paneId,newPaneId:'pane-'+crypto.randomUUID(),splitId:'split-'+crypto.randomUUID(),axis:edge==='left'||edge==='right'?'horizontal':'vertical',before:edge==='left'||edge==='top',view,...(outer?{outer:true}:{})};
    const expectation=capturePlacementExpectation(current,{type:'pane.split',payload},mainPaneId);
    const intent:PendingPlacementIntent={id:crypto.randomUUID(),kind:'dock',baseRevision:current.revision,targetViewId:view.id,desiredMainSelection:base.mainSelection,desiredMainPaneId:mainPaneId,floatingAdd:{},floatingRemove:[view.id],expectation};
    await runPlacementCommand(base,intent,'pane.split',payload,(next,floating)=>{
      const nextFloating={...floating};delete nextFloating[view.id];
      const activeViewId=next.panes[mainPaneId]?.activeViewId,activeView=activeViewId?next.views[activeViewId]:undefined;
      const activeThreadId=activeView?.kind==='thread'&&activeView.binding.authority.kind==='local'?activeView.binding.threadId:undefined;
      writePlacementRecord({version:1,workspaceId:next.id,mainPaneId,mainSelection:activeThreadId?{kind:'thread',threadId:activeThreadId}:{kind:'empty'},floating:nextFloating,mainBasis:mainBasisOf(next,mainPaneId)});
      const focusedThreadId=focusedSplitThread(next)??threadId;placedThread.current=focusedThreadId;setSelectedId(focusedThreadId);writeString(storageKeys.selectedThread,threadId);/* Selection remains usable. */
    });
  };
  // Local float geometry persists without a split command; the plane keeps the live rect (T02/R02).
  const moveFloat=(viewId:string,rect:ChatRect)=>{
    const base=mainPlacement;
    if(!base||!base.floating[viewId])return;
    writePlacementRecord({...base,floating:{...base.floating,[viewId]:{...base.floating[viewId],rect}}});
  };
  const raiseFloat=(viewId:string)=>{
    const current=convSplitState.layout;
    if(!current||!mainPlacement?.floating[viewId])return;
    const next=raiseStoredFloatingPlacement(readPlacementRaw(current.id),current.id,viewId);
    if(!next)return;
    writePlacementRecord(next);
    setLayout(value=>({...value}));
  };
  // Explicit main navigation publishes the main selection, clearing any explicit-empty override (T02/R02).
  const publishMainSelection=(layout:SplitWorkspaceLayout)=>{
    if(!mainPlacement)return;
    const mainPaneId=resolveMainPaneId(layout),activeViewId=layout.panes[mainPaneId]?.activeViewId,activeView=activeViewId?layout.views[activeViewId]:undefined;
    const activeThreadId=activeView?.kind==='thread'&&activeView.binding.authority.kind==='local'?activeView.binding.threadId:undefined;
    if(!activeThreadId)return;
    const sel=mainPlacement.mainSelection;
    if(sel.kind==='thread'&&sel.threadId===activeThreadId)return;
    writePlacementRecord({...mainPlacement,mainSelection:{kind:'thread',threadId:activeThreadId},mainBasis:mainBasisOf(layout,mainPaneId),pending:undefined});
  };
  const openSplitTool=async(kind:WorkspacePanelKind,paneId=layoutSplitState.layout?.focusedPaneId,beside=false,ownerThreadId?:string,preserveFocus=false,explicitBinding?:PanelBinding,onOpened?:(id:string)=>void)=>{
    if(explicitBinding&&explicitBinding.authority.kind!=='local')throw Error('Open this tool in its owning workspace.');
    if(kind==='usage'){const current=layoutSplitState.layout,viewId=paneId?current?.panes[paneId]?.activeViewId:undefined,binding=viewId?current?.views[viewId]?.binding:undefined;if(binding&&binding.authority.kind!=='local')throw Error('Open usage in its owning workspace.');openUsage(ownerThreadId??(binding?.authority.kind==='local'?binding.threadId:undefined)??thread?.id);return;}
    const current=layoutSplitState.layout;if(!current||!paneId)throw Error('Wait for the workspace to load.');
    if(kind==='thread'){toast('Drag an existing thread from the sidebar into this area.');return;}
    const activeId=current.panes[paneId]?.activeViewId,basis=activeId?current.views[activeId]?.binding:undefined,ownerId=explicitBinding?.threadId??ownerThreadId??(basis?.authority.kind==='local'?basis.threadId:thread?.id),owner=snapshotRef.current.threads.find(item=>item.id===ownerId);
    if(['plan','notes','artifact','agent'].includes(kind)&&!owner)throw Error('Choose a conversation for this view.');
    const binding:PanelBinding=explicitBinding?{...explicitBinding}:{authority:{kind:'local'},...(owner?{threadId:owner.id,...(owner.projectId?{projectId:owner.projectId}:{})}:{})};
    if(kind==='browser'){if(!desktop||desktop.context.surface.kind!=='main')throw Error('Open the browser from the desktop workspace.');let docked=desktop.state.dockedBrowser;if(!docked){await desktop.bridge.browser({type:'open'});const context=await desktop.bridge.getContext();if(context.windowId!==desktop.context.windowId||context.surface.kind!=='main')throw Error('The owning workspace changed.');docked=context.dockedBrowser;}if(!docked)throw Error('The browser could not open.');binding.browserId=docked.browserId;delete binding.threadId;delete binding.projectId;}
    if(kind==='terminal'&&!binding.terminalAttachOnly)binding.terminalId=crypto.randomUUID();
    if(kind==='artifact'&&!binding.artifactId){const artifact=snapshotRef.current.artifacts.find(item=>item.threadId===owner?.id&&item.lifecycle==='active');if(!artifact)throw Error('This conversation has no active artifact.');binding.artifactId=artifact.id;}
    const view:SurfaceRef={id:kind==='browser'?'browser:'+binding.browserId:kind+':'+(owner?.id??'workspace')+(kind==='terminal'?':'+binding.terminalId:''),kind,binding};
    await prepareWorkspace();
    const existing=Object.values(current.views).find(value=>sameSplitWorkspaceView(value,view));
    if(existing)view.id=existing.id;else if(binding.artifactId||binding.resourceId)view.id=kind+':'+crypto.randomUUID();
    const bounds=document.querySelector('.split-root-workarea')?.getBoundingClientRect(),next=toolPlacementCommand(current,view,paneId,beside,{width:bounds?.width??window.innerWidth,height:Math.max(0,bounds?.height??window.innerHeight)});
    await layoutSplitState.send(next.type,{...next.payload,...(preserveFocus?{preserveFocus:true}:{})});
    onOpened?.(view.id);
  };
  const revealWorkspaceTool=(kind:typeof layout.activeTab,resourceId?:string,artifactId?:string,ownerBinding?:PanelBinding)=>{
    if(onRequestWorkspaceTool){onRequestWorkspaceTool(kind,resourceId,artifactId);return;}
    if(ownerBinding&&(ownerBinding.authority.kind!=='local'||ownerBinding.threadId!==thread?.id)){const binding=ownerBinding??{authority:{kind:'local'} as const,...(thread?{threadId:thread.id,...(thread.projectId?{projectId:thread.projectId}:{})}:{})};void openSplitTool(kind,undefined,false,binding.threadId,false,{...binding,...(resourceId?{resourceId}:{}),...(artifactId?{artifactId}:{})}).catch(cause=>reportError(messageOf(cause)));return;}
    if(resourceId)setFocusedResource(resourceId);
    setLayout(value=>({...value,rightPanelOpen:true,activeTab:kind,openTabs:value.openTabs.includes(kind)?value.openTabs:[...value.openTabs,kind],...(artifactId!==undefined?{activeArtifactId:artifactId||null}:{})}));
  };
  const openManualBrowser=async(url:string)=>{
    if(!desktop||desktop.context.surface.kind!=='main')throw Error('Open the browser from the desktop workspace.');
    const owner=desktop.context.windowId;
    await prepareWorkspace();
    const checkOwner=async()=>{const current=await desktop.bridge.getContext();if(current.windowId!==owner||current.surface.kind!=='main')throw Error('The owning workspace changed.');};
    await checkOwner();
    if(splitEnabled&&splitState.layout)await openSplitTool('browser');else await desktop.bridge.browser({type:'open'});
    await checkOwner();
    if(url)await desktop.bridge.browser({type:'navigate',url});
  };
  useEffect(()=>{
    if(!splitEnabled||!convSplitState.layout||!thread||!selectedPlan?.plan)return;
    const owningPane=Object.values(convSplitState.layout.panes).find(pane=>pane.activeViewId&&convSplitState.layout!.views[pane.activeViewId]?.kind==='thread'&&convSplitState.layout!.views[pane.activeViewId]?.binding.threadId===thread.id);if(!owningPane)return;
    const token=thread.id+':'+selectedPlan.revision;if(openedPlanRevision.current.has(token))return;
    openedPlanRevision.current.add(token);
    const current=convSplitState.layout,existing=Object.values(current.views).find(view=>view.kind==='plan'&&view.binding.threadId===thread.id);
    const location=existing?Object.values(current.panes).find(pane=>pane.viewIds.includes(existing.id)):undefined;
    const reveal=async()=>{if((document.querySelector('.split-root-workarea')?.getBoundingClientRect().width??window.innerWidth)<700)return;if(existing&&location){if(location.collapsed)await convSplitState.send('pane.collapse',{paneId:location.id,collapsed:false});else if(location.activeViewId!==existing.id)await convSplitState.send('view.activate',{paneId:location.id,viewId:existing.id,preserveFocus:true});}else await openSplitTool('plan',owningPane.id,true,thread.id,true);};
    void reveal().catch(cause=>{openedPlanRevision.current.delete(token);reportError(messageOf(cause));});
  },[splitEnabled,convSplitState.layout,thread?.id,selectedPlan?.revision]);
  const openInbox=async(paneId=convSplitState.layout?.focusedPaneId)=>{if(!paneId)return;await prepareWorkspace();await convSplitState.send('view.open',{paneId,view:{id:'inbox:personal',kind:'workspace',binding:{authority:{kind:'local'},resourceId:'agent-inbox'}}});};
  const openBackgroundWork=async(paneId=convSplitState.layout?.focusedPaneId)=>{if(!paneId)return;await prepareWorkspace();await convSplitState.send('view.open',{paneId,view:{id:'background:personal',kind:'workspace',binding:{authority:{kind:'local'},resourceId:'background-work'}}});};
  useEffect(()=>{if(embeddedThreadId)return;return desktop?.bridge.onAttentionOpen?.(id=>select(id));},[desktop?.bridge,embeddedThreadId]);
  const renderSplitView=(view:SurfaceRef,active:boolean)=>{
    if(view.binding.authority.kind!=='local')return <p className="panel-note">This view belongs to another installed workspace.</p>;
    if(view.kind==='thread')return <div className="split-thread-owner" onFocusCapture={()=>focusSplitOwner(view)}>{view.binding.threadId?<App onDirtyWidgetChange={onDirtyWidget} onComposerChangesAvailability={reportComposerChanges} sharedComposers={host?.composers??sharedComposers} embeddedThreadId={view.binding.threadId} embeddedActive={active} modelPickerRequest={modelPickerRequest} onRequestThread={select} liveUsage={{open:liveUsageOpen,toggle:()=>{focusSplitOwner(view);setLiveUsageOpen(value=>!value);}}}/>:<p>The owning conversation is unavailable.</p>}</div>;
    if(view.kind==='workspace'&&view.binding.resourceId==='agent-inbox')return <AgentInbox active={active} onOpenThread={select} timeFormat={preferences.timeFormat}/>;
    if(view.kind==='workspace'&&view.binding.resourceId==='background-work')return <BackgroundWork active={active} onOpenThread={select} defaultModelId={snapshot.settings.modelId}/>;
    if(view.kind==='plan')return <PlanStatus snapshot={snapshot} threadId={view.binding.threadId}/>;
    const panel:PanelPlacement={...view,canvasId:activeCanvas?.id??'workspace-default',placement:'canvas',visible:true,collapsed:false,bounds:{x:0,y:0,width:480,height:380},order:0,alwaysOnTop:false};return canvasBodyGuarded(panel,active);
  };
  const [dockNode,setDockNode]=useState<HTMLElement|null>(null);
  const registerDockNode=useCallback((el:HTMLElement|null)=>setDockNode(el),[]);
  const splitPlaneLayout=customDock?null:convSplitState.layout;
  const activeThreadViewIds=useMemo(()=>{
    if(!splitPlaneLayout)return [] as string[];
    const activeIds=new Set(Object.values(splitPlaneLayout.panes).map(pane=>pane.activeViewId));
    return Object.values(splitPlaneLayout.views).filter(view=>view.kind==='thread'&&activeIds.has(view.id)).map(view=>view.id);
  },[splitPlaneLayout]);
  const renderConversationView=(view:SurfaceRef,active:boolean)=>view.kind==='thread'
    ?<div className="split-thread-owner" onFocusCapture={()=>focusSplitOwner(view)}>{view.binding.threadId?<App projectOverviewHost={{planVisible:Boolean(view.binding.threadId&&convSplitState.layout&&planVisible(convSplitState.layout,view.binding.threadId)),openTool:kind=>{void openSplitTool(kind,undefined,true,view.binding.threadId,false,view.binding).catch(cause=>reportError(messageOf(cause)));}}} registerDock={activeThreadViewIds.length===1&&activeThreadViewIds[0]===view.id?registerDockNode:undefined} onDirtyWidgetChange={onDirtyWidget} onComposerChangesAvailability={reportComposerChanges} sharedComposers={host?.composers??sharedComposers} embeddedThreadId={view.binding.threadId} embeddedActive={active} modelPickerRequest={modelPickerRequest} hostWorkspaceContext={workspaceContext} onOpenBackgroundWorkRequest={()=>{const current=convSplitState.layout,ownerPane=current?Object.values(current.panes).find(pane=>pane.viewIds.includes(view.id)):undefined;return openBackgroundWork(ownerPane?.id??current?.focusedPaneId);}} onRequestWorkspaceTool={(kind,resourceId,artifactId)=>revealWorkspaceTool(kind,resourceId,artifactId,view.binding)} onRequestThread={select} liveUsage={{open:liveUsageOpen,toggle:()=>{focusSplitOwner(view);setLiveUsageOpen(value=>!value);}}}/>:<p>The owning conversation is unavailable.</p>}</div>
    :<SurfaceBoundary resetKey={view.id}>{renderSplitView(view,active)}</SurfaceBoundary>;
  const splitRoot=splitEnabled&&Boolean(thread||convSplitState.layout&&Object.keys(convSplitState.layout.views).length);
  useEffect(() => {
    const present = new Set([...snapshot.threads.map(thread => thread.id), ...(snapshot.archivedThreads ?? []).map(thread => thread.id)]);
    const visible = new Set<string>();
    if (pinnedThreadId) visible.add(pinnedThreadId);
    else if (!navigationOnly) {
      if (canvasActive) for (const panel of canvasPanels) {
        if (panel.kind === 'thread') { const threadId = resolvePanelBinding(panel).threadId; if (threadId) visible.add(threadId); }
      } else if (splitRoot && convSplitState.layout) for (const view of Object.values(convSplitState.layout.views)) {
        if (view.kind === 'thread' && view.binding.threadId) visible.add(view.binding.threadId);
      } else if (resolvedMainId) visible.add(resolvedMainId);
    }
    updateCompactionFeeds(current => {
      let changed = false;
      const next: Record<string, CompactionFeed> = {};
      for (const [threadId, feed] of Object.entries(current)) {
        if (present.has(threadId) && visible.has(threadId)) next[threadId] = feed; else changed = true;
      }
      return changed ? next : current;
    });
  }, [snapshot.threads, snapshot.archivedThreads, pinnedThreadId, navigationOnly, canvasActive, canvasPanels, splitRoot, convSplitState.layout, resolvedMainId, updateCompactionFeeds]);
  const panelToggle=!embeddedThreadId?<button type="button" className={`icon-button workspace-panel-toggle ${layout.rightPanelOpen ? 'selected' : ''}`} aria-label={layout.rightPanelOpen ? 'Hide workspace panel' : 'Open workspace panel'} aria-pressed={layout.rightPanelOpen} title={`${layout.rightPanelOpen ? 'Close right panel' : 'Open right panel'} (${shortcutKeys(keybindingsForPlatform.toggleRightPanel)})`} aria-keyshortcuts={ariaKeyShortcuts(['toggle-workspace-panel'], keybindingsForPlatform)} onClick={() => { if (panelOpenRef.current) rescuePanelFocus(); setLayout(value => value.rightPanelOpen ? { ...value, rightPanelOpen: false } : { ...value, rightPanelOpen: true }); }}><PanelRight size={17} /></button>:null;
  const rightWindowOpen=layout.rightPanelOpen||sideOpen||Boolean(documentWindow&&documentWindow.placement==='docked')||Boolean(desktop?.state.dockedBrowser);
  // Live Usage follows an eligible visible conversation focus; main placement remains its own navigation owner.
  const usagePlaneLayout=customDock?customConversationLayout:convSplitState.layout;
  const activeUsageViewIds=liveUsageViews.workspaceId===usagePlaneLayout?.id?liveUsageViews.viewIds:[];
  const usageCandidates=!splitEnabled||selectedPluginId||desktop?.closing?[]:Object.values(usagePlaneLayout?.views??{}).flatMap(view=>{
    if(view.kind!=='thread'||view.binding.authority.kind!=='local'||!activeUsageViewIds.includes(view.id))return[];
    const owner=snapshot.threads.find(item=>item.id===view.binding.threadId&&(item.projectId??null)===(view.binding.projectId??null));
    if(!owner||detachedSurface(desktop,{kind:'thread',threadId:owner.id})||pendingSurface(desktop,{kind:'thread',threadId:owner.id}))return[];
    return[owner];
  });
  const sharedUsageOwner=usageCandidates.find(owner=>owner.id===selectedId)??usageCandidates.find(owner=>owner.id===thread?.id);
  const fullPlanVisible=Boolean(thread&&convSplitState.layout&&planVisible(convSplitState.layout,thread.id));
  const [projectOverviewOpen,setProjectOverviewOpen]=useState(false),[overviewFocusOnOpen,setOverviewFocusOnOpen]=useState(false);
  const closeProjectOverview=(userInitiated=false)=>{if(userInitiated&&selectedPlan?.plan&&thread)dismissPlan();setProjectOverviewOpen(false);};
  const projectOverviewAnchor=useRef<HTMLButtonElement>(null),projectOverviewContent=useRef<HTMLDivElement>(null),lastOverviewExpand=useRef(0);
  const overviewExpandRequest=(planExpandRequest||0)+modelDefaultsRequest;
  useEffect(()=>{
    if(overviewExpandRequest>lastOverviewExpand.current&&!detachedPlan&&!rightWindowOpen&&!embeddedThreadId){
      lastOverviewExpand.current=overviewExpandRequest;
      setOverviewFocusOnOpen(false);
      setProjectOverviewOpen(true);
    }
  },[overviewExpandRequest,detachedPlan,rightWindowOpen,embeddedThreadId]);
  useEffect(()=>{
    if(detachedPlan||rightWindowOpen)setProjectOverviewOpen(false);
  },[detachedPlan,rightWindowOpen]);
  const overviewSurface=<SurfaceBoundary resetKey={candidateThread?.id??'new'}><ProjectContextSurface composerChangesAvailable={composerChangesAvailable} modelDefaultsRequest={modelDefaultsRequest} workspaceProjects={workspaceEnvelope?.projects} refresh={refresh} key={candidateThread?.id??'new'} thread={candidateThread} snapshot={snapshot} planOpen={planOpen} fullPlanVisible={fullPlanVisible||Boolean(detachedPlan)} onOpenDetailedPlan={()=>{setProjectOverviewOpen(false);if(splitRoot)void openSplitTool('plan',undefined,true,candidateThread?.id).catch(cause=>reportError(messageOf(cause)));else revealWorkspaceTool('plan');}} onTogglePlan={()=>{if(planOpen)dismissPlan();else{planVisibility.show(candidateThread);setPlanFocusOnOpen(false);setPlanExpandRequest(value=>value+1);setPlanOpen(true);}}} onSelectThread={id=>{setProjectOverviewOpen(false);select(id);}} onShowChanges={()=>{setProjectOverviewOpen(false);if(splitRoot)void openSplitTool('diff',undefined,true,candidateThread?.id).catch(cause=>reportError(messageOf(cause)));else revealWorkspaceTool('diff');}} onConnect={()=>{setProjectOverviewOpen(false);openProjectConnect({threadId:candidateThread?.id,projectId:candidateThread?.projectId},{fallbackOpener:projectOverviewAnchor.current});}}/></SurfaceBoundary>;
  const overviewControl=!embeddedThreadId&&!pinnedThreadId&&!detachedPlan&&!rightWindowOpen?<section className="workspace-control-wrap" aria-label={projectOverviewOpen?undefined:'Project overview window'}><button ref={projectOverviewAnchor} type="button" className={`workspace-overview-trigger${projectOverviewOpen?' selected':''}`} aria-label={projectOverviewOpen?'Collapse Project overview':'Expand Project overview'} aria-expanded={projectOverviewOpen} title="Project overview" onClick={()=>{if(projectOverviewOpen){closeProjectOverview(true);return;}setOverviewFocusOnOpen(true);setProjectOverviewOpen(true);}} onKeyDown={event=>{if(projectOverviewOpen&&event.key==='Escape'&&!event.nativeEvent.isComposing&&!event.shiftKey&&!event.ctrlKey&&!event.altKey&&!event.metaKey){event.preventDefault();event.stopPropagation();closeProjectOverview(true);}}}><FolderKanban size={13} aria-hidden="true"/><span>Overview</span></button>{!projectOverviewOpen&&<div hidden>{overviewSurface}</div>}<Popover anchor={projectOverviewAnchor} contentRef={projectOverviewContent} initialFocus={overviewFocusOnOpen?projectOverviewContent:undefined} focusMode="nonmodal" open={projectOverviewOpen} present={projectOverviewOpen} width={320} height={420} preferredSide="below" align="end" role="region" aria-label="Project overview window" className="project-overview-popover" onDismiss={()=>closeProjectOverview(true)}>{overviewSurface}</Popover></section>:null;
  const overviewThread=snapshot.threads.find(value=>value.id===projectPicker?.threadId);
  const pickerPlanVisible=projectOverviewHost?.planVisible??Boolean(overviewThread&&convSplitState.layout&&planVisible(convSplitState.layout,overviewThread.id));
  const openOverviewTool=(kind:'plan'|'diff')=>{
    if(!overviewThread)return;
    setProjectPicker(null);
    if(projectOverviewHost){projectOverviewHost.openTool(kind);return;}
    const binding:PanelBinding={authority:{kind:'local'},threadId:overviewThread.id,projectId:overviewThread.projectId};
    if(canvasActive)void addCanvasPanel(kind,binding).catch(cause=>reportError(messageOf(cause)));else if(splitEnabled)void openSplitTool(kind,undefined,true,overviewThread.id,false,binding).catch(cause=>reportError(messageOf(cause)));else revealWorkspaceTool(kind,undefined,undefined,binding);
  };
  const projectOverview=overviewThread?.projectId?<SurfaceBoundary resetKey={overviewThread?.id??'new'}><ProjectContextSurface picker composerChangesAvailable={composerChangesAvailable} modelDefaultsRequest={modelDefaultsRequest} workspaceProjects={workspaceEnvelope?.projects} refresh={refresh} key={overviewThread?.id??'new'} thread={overviewThread} snapshot={snapshot} planOpen={planOpen} fullPlanVisible={pickerPlanVisible||Boolean(overviewThread.id===thread?.id&&detachedPlan)} onOpenDetailedPlan={()=>openOverviewTool('plan')} onTogglePlan={()=>{if(planOpen)dismissPlan();else{planVisibility.show(overviewThread);setPlanFocusOnOpen(false);setPlanExpandRequest(value=>value+1);setPlanOpen(true);}}} onSelectThread={id=>{setProjectPicker(null);select(id);}} onShowChanges={()=>openOverviewTool('diff')} onConnect={()=>{projectConnectPicker.current=projectPicker;setProjectPicker(null);openProjectConnect({threadId:overviewThread?.id,projectId:overviewThread?.projectId});}}/></SurfaceBoundary>:undefined;
  const contextSummaries=<SummaryDock><UsageFooter open={liveUsageOpen} threadId={sharedUsageOwner?.id} usage={sharedUsageOwner?snapshot.usage[sharedUsageOwner.id]:undefined} visible={Boolean(sharedUsageOwner)&&preferences.showUsageFooter&&liveUsageOpen&&!rightWindowOpen} onOpenUsage={openUsage}/></SummaryDock>;

  const [retryingMainLayout,setRetryingMainLayout]=useState(false);
  const retryMainLayout=()=>{
    if(retryingMainLayout)return;
    setRetryingMainLayout(true);
    void convSplitState.refresh().catch(()=>{}).finally(()=>setRetryingMainLayout(false));
  };
  const renderSplitRoot=()=>{const planeLayout=customDock?customConversationLayout:convSplitState.layout;return planeLayout?<div className="split-root-workarea"><SummaryLayout active={!rightWindowOpen&&Boolean(sharedUsageOwner)&&preferences.showUsageFooter&&liveUsageOpen} summaries={contextSummaries}><WorkspaceSplitLayout layout={planeLayout} onCommand={convSendSplitCommand} prepare={prepareWorkspace} renderView={renderConversationView} onActiveViewsChange={updateLiveUsageViews} floating={mainPlacement?Object.fromEntries(Object.entries(mainPlacement.floating).map(([id,entry])=>[id,entry.rect])):undefined} onReturnFloat={returnConversation} onDetachView={detachConversation} onMoveFloat={moveFloat} onRaiseFloat={raiseFloat} onDockFloat={dockFloat} emptyMainPaneId={!customDock&&mainPlacement?.mainSelection.kind==='empty'?resolveMainPaneId(planeLayout):undefined} title={view=>view.kind==='thread'?displayThreadTitle(snapshot.threads.find(item=>item.id===view.binding.threadId),'Unavailable conversation'):view.kind==='workspace'&&view.binding.resourceId==='agent-inbox'?'Agent inbox':view.kind==='workspace'&&view.binding.resourceId==='background-work'?'Background work':panelLabels[view.kind]} onDropThread={async(id,paneId,edge,outer)=>{setSelectedPluginId(null);setSelectedPluginWorkspace(null);await placeSplitThread(id,paneId,edge,outer).catch(cause=>reportError(messageOf(cause)));}} editorOptions={['thread','browser','files','diff','notes','plan','terminal','linked-pull-requests','context','usage','inbox','background-work'].map(id=>({id,title:id==='inbox'?'Agent inbox':id==='background-work'?'Background work':panelLabels[id as WorkspacePanelKind]}))} onSelectEditor={(kind,paneId)=>kind==='inbox'?openInbox(paneId):kind==='background-work'?openBackgroundWork(paneId):openSplitTool(kind as WorkspacePanelKind,paneId)}/></SummaryLayout>{convSplitState.error&&!layoutChooserOpen&&<p className="split-layout-error" role="alert">{convSplitState.error}</p>}</div>:<><DeferredUnmount open={Boolean(convSplitState.error)} render={(leaving,onExitEnd)=><div className="workspace-error" {...(leaving?{"data-leaving":true,onAnimationEnd:onExitEnd}:{})}><span role="alert">{convSplitState.error}</span><button type="button" className="quiet" disabled={retryingMainLayout} onClick={retryMainLayout}>Retry workspace layout</button></div>}/>{!convSplitState.error&&<LoadingState pending hasContent={false} label="Opening workspace layout..." skeleton={<WorkspaceSkeleton sidebar={false}/>} className="view-loading-state"/>}</>;};
  const conversationTitle=displayThreadTitle(thread);
  const conversationHeaderLabel=thread?.projectName?thread.projectName+' / '+conversationTitle:conversationTitle;
  const interfaceFont = preferences.interfaceFont === 'system' ? '-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif' : preferences.interfaceFont === 'Inter' ? '"Inter Variable", sans-serif' : preferences.interfaceFont;
  const handledHostIntent=useRef<number|undefined>(undefined),[modelPickerRequest,setModelPickerRequest]=useState<{id:number;threadId?:string}>();
  const pickerRequest=externalModelPicker??modelPickerRequest;
  useEffect(()=>{
    if(!loaded||!host?.intent||handledHostIntent.current===host.intent.id)return;
    handledHostIntent.current=host.intent.id;
    if(host.intent.kind==='settings'){setSettingsSection('general');setSettingsOpen(true);}
    else if(host.intent.kind==='model')setModelPickerRequest({id:host.intent.id,threadId:host.initialThreadId??thread?.id});
    else if(host.intent.kind==='usage'){setUsageThreadId(thread?.id??null);setUsageOpen(true);}
    else if(host.intent.kind==='new-thread')void newThreadRef.current().catch(cause=>reportError(messageOf(cause)));
    else if(host.intent.kind==='connect-project')openProjectConnect({});
    else if(host.intent.kind==='resources')void ensureThread(async()=>{}).then(id=>openResourcePicker(id)).catch(cause=>reportError(messageOf(cause)));
    else if(host.intent.kind==='plugin-workspace'){if(host.intent.pluginId&&host.intent.workspaceId)void selectPluginWorkspace(host.intent.pluginId,host.intent.workspaceId).catch(cause=>reportError(messageOf(cause)));}
    else {const review=host.intent.review?{id:host.intent.id,...host.intent.review}:undefined;openSidebarTool('linked-pull-requests',review);}
    host.consumeIntent(host.intent.id);
  },[loaded,host?.intent?.id]);
  const promptFont = preferences.promptFont === 'system' ? 'inherit' : preferences.promptFont;
  const metadataModel = thread ? models.find(item => item.id === (thread.modelId ?? modelId)) : undefined;
  const hasActiveArtifacts = Boolean(thread && snapshot.artifacts.some(artifact => artifact.threadId === thread.id && artifact.lifecycle === 'active'));
  const metadataSegments = (metadataModel?.name ?? thread?.modelId ?? '').split(' · ').filter(segment => segment && segment !== thread?.projectName);
  const metadataDetail = [...metadataSegments.slice(1), metadataModel?.provider].filter(Boolean).join(' · ') || undefined;
  const metadataInline = thread ? [metadataSegments[0], threadStatus(thread)].filter(Boolean).join(' · ') : '';
  const renderConversationArtifact = (artifact: ArtifactRecord) => {
    if (artifact.lifecycle === 'active') return <SurfaceBoundary key={artifact.id} resetKey={`${artifact.id}:${artifact.revision}`} label="artifact"><Artifact artifact={artifact} snapshot={snapshot} theme={theme} refresh={refresh} onDirtyWidget={onDirtyWidget} suspended={threadHeld} active={thread?.id===resolvedMainId} animateEntry={liveEntries.current.has(artifact.id)} onArchived={noteArtifactArchived} /></SurfaceBoundary>;
    const undo = archivedUndoRows[artifact.threadId];
    return undo?.id === artifact.id ? <ArtifactUndoRow key={artifact.id} artifact={artifact} focusUndo={undo.focusUndo} refresh={refresh} announce={announceArtifactRestore} onRestored={() => clearArchivedUndo(artifact.threadId)} onExpired={() => clearArchivedUndo(artifact.threadId)} /> : null;
  };
  const shellStyle = { '--sidebar-width': layout.sidebarWidth + 'px', '--right-panel-width': panelWidth + 'px', '--panel-motion': (preferences.panelAnimations ? preferences.motionDuration : 0) + 'ms', '--prompt-font': promptFont, '--code-font': preferences.codeFont, '--interface-font': interfaceFont, '--interface-font-size': preferences.fontSize + 'px' } as CSSProperties;
  const promptNav=usePromptNavigation({owner:thread?.id??'new',active:loaded&&embeddedActive&&!threadHeld,frame:conversationFrame,scroller:conversation,wrapper:visibleWrapper,controller:conversationMotion,onNavigated:()=>{const element=conversation.current;if(element)readingPositions.current.set(thread?.id??'new',{top:element.scrollTop,tail:false});setLatestAvailable(true);}});
  const mainFind=useConversationFindControls({ownerKey:thread?.id??'new',transcript:conversation,scope:findScope,frameMounted:true,active:loaded&&embeddedActive&&!threadHeld,empty:!messages.length&&!activeOlder.length&&!hasActiveArtifacts,onNavigate:()=>setLatestAvailable(false),onBeforeNavigate:()=>promptNav.cancel(),onLoadEarlier:canLoadActiveHistory?()=>activeHistoryControl.current?.click():undefined});
  if(loaded&&pinnedThreadId&&!thread)return <main className="desktop-surface"><p role="status">The owning conversation is no longer available. Dock this window to choose another task.</p></main>;
  const projectConnectThread=snapshot.threads.find(item=>item.id===projectConnectTarget.current?.threadId),projectConnectStarted=!canConnectFolder(projectConnectThread);
  return <WorkspaceNotificationContext.Provider value={notifications}><WorkspaceProvider value={hostWorkspaceContext ?? workspaceContext}><div ref={projectConnectScope} className={`app-shell ${embeddedThreadId?'embedded-thread-app':''} ${navigationOnly?'desktop-navigation-only':''} ${pinnedThreadId?'desktop-thread-only':''} ${!hostWorkspaceContext&&layout.rightPanelOpen ? 'has-right-panel' : ''} `} inert={desktop?.closing||Boolean(embeddedThreadId&&!embeddedActive)} style={shellStyle} data-document-docked={documentWindow?.placement==='docked'} data-sidebar-collapsed={layout.sidebarCollapsed} data-chat-width={preferences.chatWidth} data-contrast={preferences.contrast} data-word-wrap={preferences.wordWrap} data-panel-animations={preferences.panelAnimations} data-live-usage={preferences.showUsageFooter}>
    {!embeddedThreadId&&!navigationOnly&&<a href="#app-main-workarea" className="skip-link">Skip to main content</a>}
    {sidebarOpen && <button ref={sidebarScrim} className="sidebar-scrim" aria-label="Close navigation" onClick={() => setSidebarOpen(false)} />}

    {!pinnedThreadId&&!detachedNavigation&&<ShellSidebar onPlaceThread={splitEnabled&&!customDock?item=>{setSelectedPluginId(null);setSelectedPluginWorkspace(null);void placeSplitThread(item.id).catch(cause=>reportError(messageOf(cause)));}:undefined} detachThread={desktop&&desktopSurface?.kind==='main'?async item=>{try{await desktop.detachSurface({kind:'thread',threadId:item.id});return true;}catch(cause){reportError(messageOf(cause));return false;}}:undefined} navigation={plugins.length>0&&<nav className="plugin-navigation" aria-label="Installed plug-ins">{plugins.map(plugin=><button key={plugin.id} aria-current={selectedPluginId===plugin.id?'page':undefined} onClick={()=>{void selectPlugin(plugin.id).then(()=>setSidebarOpen(false)).catch(cause=>reportError(messageOf(cause)));}}>{plugin.name}</button>)}</nav>} elementRef={sidebar} searchRef={searchRef} mobile={mobile} open={sidebarOpen} layout={layout} preferences={preferencesForPlatform} positionalShortcuts matching={matching} onRowOrder={ids => { sidebarRows.current = ids; }} hoverBlocked={Boolean(settingsOpen||usageOpen||projectPicker||projectConnectOpen||resourcePicker||rename)} onOpenThreadPR={host?.openReview?(target,scope)=>{void host.openReview!(target,scope).catch(cause=>reportError(messageOf(cause)));}:undefined} selectedId={thread?.id} loaded={loaded} creating={composerBusy || threadCreating} search={search} setSearch={setSearch} close={() => setSidebarOpen(false)} toggleCollapsed={event => {if (navigationOnly) void desktop?.bridge.reattach(); else {prepareSidebarToggle(event); setLayout(value => ({ ...value, sidebarCollapsed: !value.sidebarCollapsed }));}}} setFolded={(key, folded) => setLayout(value => ({ ...value, folded: { ...value.folded, [key]: folded } }))} select={select} create={() => void newThreadRef.current().catch(error => reportError(messageOf(error)))} settings={() => { setSettingsSection('general'); setSettingsOpen(true); }} onConnectProject={()=>openProjectConnect({})} onOpenPullRequests={()=>openSidebarTool('linked-pull-requests')} onOpenUsage={()=>openSidebarTool('usage')} rename={item => { void prepareSourceJournal().then(()=>{renameSelected.current=false;selectNow(item.id);setTitle(displayThreadTitle(item));setRename(true);}).catch(cause=>reportError(messageOf(cause))); }} archive={id => void archive(id)} presentation={async (item, patch) => { if (patch.pinned === false && preferences.unpinConfirmation && !window.confirm('Unpin this thread?')) return false; try { await command('thread.presentation', patch, item.id); void refresh().catch(error => reportError(messageOf(error))); return true; } catch (error) { reportError(messageOf(error)); return false; } }} ensureManualOrder={async () => { try { await command('settings.update', { preferences: { projectOrder: 'manual' } }); await refresh(); return true; } catch (error) { reportError(messageOf(error)); return false; } }} />}
    {!navigationOnly&&!pinnedThreadId&&!detachedNavigation&&!mobile && !layout.sidebarCollapsed && <ResizeHandle label="Resize sidebar" value={layout.sidebarWidth} minimum={232} maximum={380} side="left" change={sidebarWidth => setLayout(value => ({ ...value, sidebarWidth }))} />}
    {!navigationOnly&&<div className="workspace-layout-workarea" ref={workareaErrorsRef} {...(embeddedThreadId?{}:{role:"main",id:"app-main-workarea",tabIndex:-1,"aria-label":"Conversation workspace"})}>{!pinnedThreadId&&!detachedNavigation&&(layout.sidebarCollapsed||mobile)&&<button type="button" className="icon-button sidebar-recovery" aria-label={mobile?"Open navigation":"Expand sidebar"} title={mobile?"Open navigation":`Expand sidebar (${shortcutKeys(keybindingsForPlatform.toggleSidebar)})`} aria-keyshortcuts={ariaKeyShortcuts(["toggle-sidebar"],keybindingsForPlatform)} aria-expanded={mobile?sidebarOpen:false} aria-controls="threads-nav" onClick={event=>{prepareSidebarToggle(event);setLayout(value=>({...value,sidebarCollapsed:false}));if(mobile)setSidebarOpen(true);requestAnimationFrame(()=>searchRef.current?.focus());}}>{mobile?<Menu size={18}/>:<PanelLeftOpen size={17}/>}</button>}{!pinnedThreadId&&<WorkspaceControls onChoosePreset={host?.choosePreset} pluginWorkspaces={pluginWorkspaces} selectedPluginWorkspace={selectedPluginWorkspace} onSelectPluginWorkspace={(pluginId,id)=>void selectPluginWorkspace(pluginId,id).catch(cause=>reportError(messageOf(cause)))} pluginCatalogError={pluginCatalog.error||(pluginCatalog.failed?'Plug-ins could not be loaded.':'')} onRetryPluginCatalog={pluginCatalog.retry} extensions={pluginCatalog.extensions??[]} onSelectBuiltin={()=>{setSelectedPluginId(null);setSelectedPluginWorkspace(null);setWorkspaceMode('chat');}} overviewControl={overviewControl} panelToggle={panelToggle} workspaceMode={workspaceMode} onWorkspaceMode={setWorkspaceMode} retainedWorkspace={retainedWorkspace} retainedAvailable={activeCanvas?.preset==='workspace'&&activeCanvas.panels.length>0} onLayoutOpenChange={setLayoutChooserOpen} onResetLayout={resetWorkspaceLayout} resetLayoutDisabled={resetLayoutDisabled} splitProfiles={splitProfiles.profiles} splitLayout={layoutSplitState.layout} splitProfilesLoading={splitProfiles.loading} splitProfilesError={splitProfiles.error} refreshSplitProfiles={splitProfiles.refresh} saveSplitProfile={savedLayoutActions.save} applySplitProfile={savedLayoutActions.apply} renameSplitProfile={savedLayoutActions.rename} removeSplitProfile={savedLayoutActions.remove} splitWorkspace={splitEnabled} activeBinding={thread?{authority:{kind:'local'},threadId:thread.id,...(thread.projectId?{projectId:thread.projectId}:{})}:undefined} envelope={workspaceEnvelope} error={workspaceState.error} onActionError={reportError} send={workspaceState.send} prepare={prepareWorkspace} panels={canvasPanels} title={panelTitle} addPanel={customDock?kind=>openSplitTool(kind):addCanvasPanel} updatePanel={updateCanvasPanel}/>} {!parentNotifications&&<WorkspaceNotifications store={notifications}/>} <div className="personal-workarea" hidden={Boolean(selectedPluginId)}> {<DeferredUnmount open={Object.values(dirtyWidgets).some(id => id !== thread?.id)} render={(leaving,onExitEnd)=><div className="workspace-error retained-widget-notice" {...(leaving?{"data-leaving":true,onAnimationEnd:onExitEnd}:{})}><span>Widget edits remain open in another conversation.</span><button className="quiet" onClick={() => void discardHiddenWidgets()}>Discard hidden widget edits</button></div>}/>}{<DeferredUnmount open={Boolean(widgetDiscardError)} render={(leaving,onExitEnd)=><div className="workspace-error" role="status" {...(leaving?{"data-leaving":true,onAnimationEnd:onExitEnd}:{})}>{widgetDiscardError}<button className="icon-button" aria-label="Dismiss error" onClick={() => setWidgetDiscardError('')}><X size={15} /></button></div>}/>}{canvasActive?renderWorkspaceCanvas():<div className="shell-workarea" ref={setPanelOwner} data-tool-layout={panelBounds.stacked?'stacked':'side'}>{splitRoot?renderSplitRoot():    <SummaryLayout active={!embeddedThreadId&&!rightWindowOpen&&preferences.showUsageFooter&&liveUsageOpen} summaries={!embeddedThreadId&&<SummaryDock><UsageFooter open={liveUsageOpen} threadId={thread?.id} usage={thread?snapshot.usage[thread.id]:undefined} visible={preferences.showUsageFooter&&liveUsageOpen&&!rightWindowOpen} onOpenUsage={openUsage}/></SummaryDock>}>
    <SourceWorkbenchProvider snapshot={snapshot} active={!threadHeld&&embeddedActive} owner={thread?{threadId:thread.id,projectId:thread.projectId??null,workspaceId:thread.workspaceId??null}:undefined} ownerEpoch={`${thread?.epoch??0}:${thread?.accountId??''}:${embeddedActive}:${threadHeld}`}><div ref={findScope} style={{display:'contents'}}><ChatView enabled={!embeddedThreadId} active={!embeddedThreadId||embeddedActive} canDetach={!loaded||Boolean(thread?.id)} headerLabel={conversationHeaderLabel} header={<><div className="breadcrumb">{thread?.projectName&&<span className="breadcrumb-project" title={thread.projectName}><Folder size={12} aria-hidden="true"/><span>{thread.projectName}</span>{(!embeddedThreadId || chatHeaderTarget) && <span className="breadcrumb-slash" aria-hidden="true">/</span>}</span>}{(!embeddedThreadId || !thread?.projectName || chatHeaderTarget) && <strong title={conversationTitle}>{conversationTitle}</strong>}</div>{preferences.showThreadDetails && thread && metadataInline && <p className="conversation-metadata" title={metadataDetail} aria-label={[...metadataSegments, metadataModel?.provider, threadStatus(thread)].filter(Boolean).join(' · ')}>{metadataInline}</p>}{thread&&<SessionBranchLineage thread={thread} overview={sessionBranchOverview} onOpenThread={select}/>}</>} actions={<><div className="conversation-find-owner conversation-find-owner-frame">{!mainFind.open&&mainFind.trigger}</div>{thread&&<SessionBranchMenu thread={thread} messages={snapshot.messages.filter(item=>item.threadId===thread.id)} overview={sessionBranchOverview} reloadOverview={reloadSessionBranch} onOpenThread={select} onOpenFileCheckpoints={()=>{if(!thread)return;if(splitRoot)void openSplitTool('diff',undefined,true,thread.id).catch(cause=>reportError(messageOf(cause)));else revealWorkspaceTool('diff');}} onChanged={()=>void refresh()}/>}{thread&&<button type="button" className="icon-button" aria-label="Export as Markdown" title="Export as Markdown…" onClick={()=>exportThread(thread)}><FileDown size={15}/></button>}{!online&&<span className="connection-state" title="Reconnecting"><WifiOff size={13}/>Reconnecting</span>}{pinnedThreadId&&!embeddedThreadId&&<button type="button" className={`icon-button workspace-panel-toggle ${layout.rightPanelOpen ? 'selected' : ''}`} aria-label={layout.rightPanelOpen ? 'Hide workspace panel' : 'Open workspace panel'} aria-pressed={layout.rightPanelOpen} title={`${layout.rightPanelOpen ? 'Close right panel' : 'Open right panel'} (${shortcutKeys(keybindingsForPlatform.toggleRightPanel)})`} aria-keyshortcuts={ariaKeyShortcuts(['toggle-workspace-panel'], keybindingsForPlatform)} onClick={() => { if (panelOpenRef.current) rescuePanelFocus(); setLayout(value => value.rightPanelOpen ? { ...value, rightPanelOpen: false } : { ...value, rightPanelOpen: true }); }}><PanelRight size={17} /></button>}</>}>

      {detachedThread&&<div className="notice">Conversation open in another window.<button className="quiet" onClick={()=>void desktop?.bridge.focus(detachedThread.id)}>Focus chat</button></div>}<div className="conversation-frame" ref={conversationFrame} data-prompt-nav={promptNav.visible?'':undefined}><span className="sr-only" id={promptNavDescription}>Loaded prompts only. Alt+Up for previous prompt, Alt+Down for next prompt.</span><ChatScrollIndicator scrollRef={conversation} controllerRef={conversationMotion} contentKey={thread?.id} prompts={promptNav}/>{mainFind.open&&mainFind.bar}<div inert={threadHeld} ref={conversation} className={`conversation-scroll${latestAvailable?' has-jump-latest':''}${mainFind.open?' has-conversation-find':''}`} onScroll={rememberPosition} aria-label="Conversation" tabIndex={0}>{[thread, ...snapshot.threads.filter(item => item.id !== thread?.id && Object.values(dirtyWidgets).includes(item.id))].toSorted((a, b) => (a?.createdAt ?? '').localeCompare(b?.createdAt ?? '') || (a?.id ?? '').localeCompare(b?.id ?? '')).map(panelThread => {
        const thread = panelThread;
        const messages = snapshot.messages.filter(item => item.threadId === thread?.id);
        const artifacts = snapshot.artifacts.filter(item => item.threadId === thread?.id && item.lifecycle === 'active');
        const conversationArtifacts = snapshot.artifacts.filter(item => item.threadId === thread?.id);
        const requests = snapshot.requests.filter(item => item.threadId === thread?.id && item.status === 'pending');
        const operations = snapshot.operations.filter(item => item.threadId === thread?.id);
        const historyId = thread?.id ?? 'new';
        const present = new Set(messages.map(message => message.id));
        const older = historyId===activeHistoryId?activeOlder:(olderMessages.current.get(historyId) ?? []).filter(message => !present.has(message.id));
        const allMessages = [...older, ...messages];
        const historyStart = historyStarts.current.get(historyId) ?? Math.max(0, allMessages.length - 100);
        historyStarts.current.set(historyId, historyStart);
        const artifactMessageIds = new Set(conversationArtifacts.map(artifact => artifact.messageId));
        const visibleMessageIds = new Set(allMessages.slice(historyStart).map(message => message.id));
        const canLoadHistory = canLoadConversationHistory(historyStart,snapshot.messagesTruncated?.[historyId]??0,older.length);
        // Group before paging to keep each run's full history and stable first-message key.
        const messageRows = groupWorkActivity(allMessages, artifactMessageIds).filter(({ message, updates }) => artifactMessageIds.has(message.id) || (updates ?? [message]).some(update => visibleMessageIds.has(update.id)));
        const promptOrdinals=new Map(messageRows.filter(({message,updates})=>!updates&&message.role==='user').map(({message},index)=>[message.id,index+1] as const));
        const rowBreaks = new Map(dayBreaks(messageRows, row => row.message.createdAt).map(item => [item.beforeIndex, item.dayKey]));
        const turnTimings = snapshot.turnTimings ?? [];
        for (const item of turnTimings) if (item.threadId === thread?.id && !item.endedAt) liveTurns.current.add(item.runId);
        const lastRowByRun = new Map<string, number>();
        messageRows.forEach((row, index) => { for (const update of row.updates ?? [row.message]) if (update.runId) lastRowByRun.set(update.runId, index); });
        const turnLines = new Map<number, TurnTimingV1[]>();
        const orphanTurns: TurnTimingV1[] = [];
        for (const item of turnTimings) { if (item.threadId !== thread?.id || !item.endedAt) continue; const index = lastRowByRun.get(item.runId); if (index === undefined) { orphanTurns.push(item); continue; } (turnLines.get(index) ?? turnLines.set(index, []).get(index)!).push(item); }
        for (const item of orphanTurns) { const anchor = messageRows.reduce((found, row, index) => row.message.createdAt <= item.endedAt! ? index : found, -1); if (anchor >= 0) (turnLines.get(anchor) ?? turnLines.set(anchor, []).get(anchor)!).push(item); }
        return <div key={thread?.id ?? 'new'} hidden={thread?.id !== (mainDetached?undefined:resolvedMainId)} ref={thread?.id!==(mainDetached?undefined:resolvedMainId)?undefined:visibleWrapper}><div className={`conversation ${!allMessages.length && !artifacts.length ? 'conversation-empty' : ''}`}>
        {!loaded && !error && <LoadingState pending hasContent={false} label="Opening workspace…" skeleton={<ConversationSkeleton/>}/>}
        {loaded && !allMessages.length && !artifacts.length && (thread && threadWorking(thread) ? <RunProgressCard thread={thread} snapshot={snapshot} onStop={() => void stopConversation(thread, host?.composers ?? sharedComposers).then(() => refresh()).catch(error => reportError(messageOf(error)))} /> : <EmptyWorkspace key={thread?.id??'empty'} working={thread?.status==='working'} needsSetup={!models.length} onPrompt={prompt=>starterInput.current?.(prompt)} onConnect={()=>{setSettingsSection('providers');setSettingsOpen(true);}} onProject={()=>openProjectSelection(thread?.id)}/>)}
        {canLoadHistory && <button ref={historyId===activeHistoryId?activeHistoryControl:undefined} className="load-history quiet" onClick={() => { if (historyStart > 0) { captureHistoryAnchor(historyId); historyStarts.current.set(historyId, Math.max(0, historyStart - 100)); setHistoryCounts(previous => ({ ...previous, [historyId]: (previous[historyId] ?? 0) + 1 })); } else if (thread?.id) { const topId = allMessages[historyStart]?.id; const stored = olderMessages.current.get(historyId) ?? [], head = messages[0]?.id; const anchor = stored.length && lastWindowHeads.current.get(historyId) === head ? stored[0].id : head; lastWindowHeads.current.set(historyId, head); void getThreadMessages(thread.id, anchor).then(page => { const known = new Set(stored.map(item => item.id)), fresh = page.messages.filter(item => !known.has(item.id)); const merged = [...stored, ...fresh].sort((a, b) => a.createdAt.localeCompare(b.createdAt)); olderMessages.current.set(historyId, merged); while (olderMessages.current.size > 8) { const stale = [...olderMessages.current.keys()].find(key => key !== historyId); if (stale === undefined) break; olderMessages.current.delete(stale); lastWindowHeads.current.delete(stale); historyStarts.current.delete(stale); readingPositions.current.delete(stale); } const topIndex = merged.findIndex(item => item.id === topId); historyStarts.current.set(historyId, Math.max(0, (topIndex === -1 ? merged.length : topIndex) - 100)); captureHistoryAnchor(historyId); setOlderPageTick(value => value + 1); }).catch(cause => reportError(messageOf(cause))); } }}>Load earlier messages</button>}
        {messageRows.map(({ message, updates }, rowIndex) => {
          const roleLabel = messageRoleLabel(message.role), hasTime = Boolean(!updates && formatMessageTime(message.createdAt, preferences.timeFormat));
          return <Fragment key={message.id}>{rowBreaks.has(rowIndex) && <ConversationDayDivider dayKey={rowBreaks.get(rowIndex) ?? ''} now={localNow}/>}<div data-message-id={message.id} {...(promptOrdinals.has(message.id)?{'data-prompt-row':'',tabIndex:-1,role:'group','aria-label':`Your prompt ${promptOrdinals.get(message.id)} of ${promptOrdinals.size}`,'aria-describedby':promptNavDescription}:{})} data-arrival={liveMessages.current.has(message.id)?'true':undefined} className={`message message-${message.role}`}><span className="sr-only">{roleLabel}</span><div className="message-content">{updates ? <WorkActivity updates={updates} /> : message.role==='assistant'?<SourceMessage id={message.id} threadId={message.threadId} text={message.content}><AssistantProse message={message} arrivals={liveMessages.current} active={Boolean(thread?.runId&&thread.runId===message.runId)} onJump={onReplyJump} /></SourceMessage>:message.role==='user'?<UserPromptDisclosure text={message.content}/>:<Markdown text={message.content} />}{!updates&&message.ciFailure&&<CiMessageChip failure={message.ciFailure}/>}{!updates&&<CopyButton text={message.content} label="Copy message"/>}</div>{hasTime && <div className="message-meta"><MessageTime createdAt={message.createdAt} timeFormat={preferences.timeFormat}/></div>}{conversationArtifacts.filter(artifact => artifact.messageId === message.id).map(renderConversationArtifact)}</div>{turnLines.get(rowIndex)?.map(item => <TurnDuration key={item.runId} timing={item} timeFormat={preferences.timeFormat} arrival={liveTurns.current.has(item.runId)} />)}</Fragment>;
        })}
        {conversationArtifacts.filter(artifact => !allMessages.some(message => message.id === artifact.messageId)).map(renderConversationArtifact)}
        {requests.map(request => <InputDecision key={request.presentation?`${request.id}:${JSON.stringify(request.responseSchema)}`:`${request.id}:${request.revision}`} request={request} snapshot={snapshot} refresh={refresh} />)}{operations.map(operation => <OperationDecision key={`${operation.id}:${operation.revision}`} operation={operation} refresh={refresh} owner={thread} onOpenBackgroundWork={onOpenBackgroundWorkRequest??(()=>openBackgroundWork())} />)}
        {thread?.projectId && <DependencyCheckCard threadId={thread.id} projectId={thread.projectId} />}
        {loaded&&thread&&thread.id===(mainDetached?undefined:(snapshot.threads.find(item=>item.id===selectedId)??snapshot.threads.find(item=>item.id===snapshot.activeThreadId))?.id)&&<><VerificationPanel threadId={thread.id}/><ToolProgramPanel threadId={thread.id} ownerKey={JSON.stringify([thread.id,thread.runId,thread.epoch,thread.accountId??null,thread.projectId??null,thread.workspaceId??null])}/></>}
        {thread?.error && <p className="notice" role="status">{thread.error}</p>}
      </div></div>; })}</div>
      {latestAvailable && <button className="jump-latest secondary" onClick={() => { const position=conversationMotion.current?.jump();if(position)readingPositions.current.set(thread?.id??'new',position);setLatestAvailable(false);setAnnouncement(''); }}>Jump to latest<ArrowUp size={13} /></button>}</div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</div>
      <div className="sr-only" aria-live="assertive" aria-atomic="true">{alert}</div>
      {loaded && thread && threadWorking(thread) && (snapshot.messages.some(message => message.threadId === thread.id) || snapshot.artifacts.some(artifact => artifact.threadId === thread.id && artifact.lifecycle === 'active')) && <RunStrip thread={thread} snapshot={snapshot} onStop={() => void stopConversation(thread, host?.composers ?? sharedComposers).then(() => refresh()).catch(error => reportError(messageOf(error)))} />}
      <div style={{display:'contents'}} inert={threadHeld}>{thread&&delegatedThread(thread)?<div className="canvas-thread-readonly">Read-only. Continue in the parent conversation.</div>:loaded&&thread&&threadParent(thread)?<SideThreadComposer key={thread.id} thread={thread} modelId={modelId} refresh={refresh} spellcheck={getPreferences(snapshot.settings).composerSpellcheck}/>:loaded ? <Composer starterInput={starterInput} usageOpen={liveUsage?.open??liveUsageOpen} onShowUsage={liveUsage?.toggle??(()=>setLiveUsageOpen(value=>!value))} onComposerChangesAvailability={reportComposerChanges} modelPickerRequest={pickerRequest?.threadId===thread?.id?pickerRequest?.id:undefined} onModelPickerOpened={id=>setModelPickerRequest(current=>current?.id===id?undefined:current)} sharedComposers={host?.composers??sharedComposers} selectProject={openProjectSelection} predictionBlocked={Boolean(embeddedThreadId&&!embeddedActive) || threadHeld || Boolean(projectPicker) || projectConnectOpen || settingsOpen || usageOpen || Boolean(resourcePicker) || rename || (mobile && sidebarOpen)} key={thread?.id ?? 'new'} thread={thread} models={models} modelId={modelId} setModelId={updateModel} modelResolution={modelResolution} compactionOutcome={thread ? compactionFeeds[thread.id]?.outcome : undefined} onCompactionInspectorOpenChange={reportCompactionInspectorOpen} onEditProjectDefaults={modelResolution?.projectId&&workspaceEnvelope?.projects.some(item=>item.id===modelResolution.projectId)?()=>setModelDefaultsRequest(value=>value+1):undefined} snapshot={snapshot} ensureThread={ensureThread} onNewTask={id=>{void newThreadRef.current(id).catch(error=>reportError(messageOf(error)));}} dockRef={embeddedThreadId?registerDock:(!pinnedThreadId&&!navigationOnly&&!canvasActive&&!customDock&&!splitRoot?registerDockNode:undefined)} busy={composerBusy || threadCreating} runAction={runComposerAction} refresh={refresh} setup={() => { setSettingsSection('providers'); setSettingsOpen(true); }} openResource={openResourcePicker} browseProject={id=>revealWorkspaceTool('files',id)} inspectChanges={()=>revealWorkspaceTool('diff')} openPullRequestPanel={()=>revealWorkspaceTool('pull-request')} reportError={reportError} onSide={async content=>{setSideOpen(true);if(!sideChat.current)throw new Error("The side conversation is still opening.");await sideChat.current.ask(content);}} /> : <div className="composer-dock"><LoadingState pending={!error} hasContent={false} label="Opening conversation…" skeleton={<ComposerSkeleton/>}/></div>}</div>


    </ChatView></div></SourceWorkbenchProvider>
    </SummaryLayout>}

    {!hostWorkspaceContext&&(layout.rightPanelOpen||panelLeaving||!embeddedThreadId&&Boolean(desktop?.state.dockedBrowser))&&<div className="workspace-tools">
    {(layout.rightPanelOpen||panelLeaving) && <WorkspacePanel regionRef={focusStandardPanel?panelRegionRef:undefined} reviewRequest={reviewRequest} onReviewHandled={handleReviewRequest} excerptComposer={excerptComposerFor({authority:{kind:'local'},threadId:thread?.id})} refresh={refresh} snapshot={snapshot} preferredResourceId={focusedResource} threadId={thread?.id} preferences={preferences} layout={layout} leaving={panelLeaving&&!layout.rightPanelOpen} onLeave={()=>setPanelLeaving(false)} setWidth={rightPanelWidth => setLayout(value => ({ ...value, rightPanelWidth }))} resizeBounds={panelBounds} close={closePanel} onConnect={()=>openProjectConnect({threadId:thread?.id,projectId:thread?.projectId})}
      onOpenBrowser={desktop?.context.surface.kind==='main'?()=>{void openManualBrowser('').catch(cause=>reportError(messageOf(cause)));}:undefined}
      onOpenSideChat={thread&&!thread.sideParentId?()=>setSideOpen(true):undefined} />}
    {!embeddedThreadId&&<DesktopBrowserDock/>}
    </div>}
    {thread&&!thread.sideParentId&&<SideChat key={thread.id} ref={sideChat} parent={thread} snapshot={snapshot} modelId={modelId} open={sideOpen} onClose={()=>setSideOpen(false)} refresh={refresh} timeFormat={preferences.timeFormat}/>}
    </div>}</div>{openedPlugins.map(id=>{const plugin=plugins.find(value=>value.id===id);return plugin?<PluginFrame key={id} plugin={plugin} projectColors={preferences.projectColors} theme={theme} active={selectedPluginId===id&&!selectedPluginWorkspace}/>:null;})}{openedPluginWorkspaces.map(item=>{const plugin=plugins.find(value=>value.id===item.pluginId),contribution=plugin?.workspaces?.find(value=>value.id===item.workspaceId);return plugin&&contribution?<PluginFrame key={item.pluginId+':'+item.workspaceId} plugin={plugin} projectColors={preferences.projectColors} workspace={contribution} theme={theme} active={selectedPluginWorkspace===item.pluginId+':'+item.workspaceId}/>:null;})}</div>}
    {!embeddedThreadId&&<><Toaster dock={dockNode}/><TooltipLayer key={layout.sidebarCollapsed?'sidebar-collapsed':'sidebar-open'}/></>}
    {confirmArchive && <Dialog title="Archive thread?" close={() => setConfirmArchive(null)}><p>The saved conversation will move to Archive in Settings. Restore it there whenever you need it.</p><footer className="dialog-actions"><button className="quiet" onClick={() => setConfirmArchive(null)}>Cancel</button><button className="primary" onClick={() => { const id = confirmArchive; setConfirmArchive(null); void archive(id, false, true); }}>Archive thread</button></footer></Dialog>}
    {archiveThread && <Dialog title="Uncheckpointed widget edits" close={() => setArchiveThread(null)}><p>Checkpoint your widget edits before archiving this thread, or explicitly discard them.</p>{error&&<p role="status" className="error-text">{error}</p>}<footer className="dialog-actions"><button className="secondary" onClick={() => { select(archiveThread); setArchiveThread(null); }}>Return to checkpoint</button><button className="quiet" onClick={() => void archive(archiveThread, true)}>Discard edits and archive</button></footer></Dialog>}
    {resourcePicker && <ResourcePicker key={resourcePicker.session} threadId={resourcePicker.threadId} opener={resourcePicker.opener}
      close={() => setResourcePicker(current => current === resourcePicker ? null : current)} refresh={refresh} />}
    {projectPicker&&<ProjectPicker open authority={{kind:'local'}} projects={workspaceEnvelope?.projects??[]} selectedProjectId={snapshot.threads.find(value=>value.id===projectPicker.threadId)?.projectId} initialActiveProjectId={projectPicker.initialActiveProjectId} overview={projectOverview}
      recentProjectIds={[...new Set([...snapshot.threads].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).flatMap(value=>value.projectId?[value.projectId]:[]))]}
      colors={preferences.projectColors} busy={projectPicking} error={projectPickerError} onClose={closeProjectSelection} onSelect={pickProject} onColorChange={saveProjectColor}
      onAddProject={()=>{projectConnectPicker.current=projectPicker;setProjectPicker(null);openProjectConnect({});}}/>}
    {projectConnectOpen&&<Dialog title="Connect project" close={closeProjectConnect} closeDisabled={projectConnecting} initialFocusRef={projectConnectName}>
      {projectConnectStarted&&<p className="panel-note">Connect a project before starting this thread.</p>}
      <form aria-busy={projectConnecting} onSubmit={event=>{event.preventDefault();void connectProject();}}>
        <label className="field">Project name<input ref={projectConnectName} required maxLength={100} placeholder="My project" readOnly={projectConnecting}
          value={projectName} aria-describedby="connect-project-name-hint" onChange={event=>setProjectName(event.target.value)}/></label>
        <small id="connect-project-name-hint" className="field-hint">Shown in the project picker · up to 100 characters</small>
        <label className="field">Local folder<input ref={projectConnectPath} required maxLength={4096} readOnly={projectConnecting}
          value={projectPath} placeholder={projectPathPlaceholder} aria-invalid={Boolean(projectConnectError)||projectPathError}
          aria-describedby={projectConnectError||projectPathError?'connect-project-path-hint connect-project-path-error':'connect-project-path-hint'}
          onBlur={()=>setProjectPathTouched(true)} onChange={event=>{setProjectPath(event.target.value);setProjectConnectError('');}}/></label>
        <p id="connect-project-path-hint" className="field-hint">Absolute path on the host machine</p>
        {projectConnectFormError&&<p role="alert" className="error-text">{projectConnectFormError}</p>}
        {projectPathError? <p role="alert" id="connect-project-path-error" className="error-text">Enter an absolute folder path. It must start with / (or a drive letter on Windows).</p> : projectConnectError&&<p role="alert" id="connect-project-path-error" className="error-text">{`Couldn't connect that folder: ${projectConnectError}`}</p>}
        <footer className="dialog-actions">
          <button type="button" className="quiet" disabled={projectConnecting} onClick={closeProjectConnect}>Cancel</button>
          <button className="primary" disabled={projectConnecting||!projectName.trim()||!projectPath.trim()}>{projectConnecting?'Connecting…':'Connect project'}</button>
        </footer>
      </form>
    </Dialog>}
    <UsageDialog open={usageOpen} onClose={()=>setUsageOpen(false)} reports={usageReport?[usageReport]:[]} requests={usageThreadId?(snapshot.modelRequests?.[usageThreadId]??[]):[]} onRefresh={refresh}/>
    {switcher && <ThreadSwitcher rows={switcher.order.map(id => { const t = snapshot.threads.find(item => item.id === id); return {id, title: t?.title ?? id, statusLabel: t ? threadStatus(t) : '', unread: Boolean(t?.presentation?.unread), active: id === thread?.id}; })} index={switcher.index} onPick={i => { const target = switcher.order[i]; setSwitcher(null); if (target) select(target); }} onCancel={() => setSwitcher(null)}/>}
    {settingsOpen && <SettingsWindow openBrowser={desktop?.context.surface.kind==='main'?openManualBrowser:undefined} environmentSettings={<EnvironmentSettings/>} initialSection={settingsSection} keybindings={keybindingsForPlatform} snapshot={snapshot} modelError={modelError} refresh={refresh} loadModels={loadModels} close={() => setSettingsOpen(false)} addResource={() => { setSettingsOpen(false); void ensureThread(async id => { if (thread) return; const pending = await journalReadRecord<string>('draft:new'); if (pending?.value) { await journalWrite(`draft:${id}`, pending.value); await journalCompareAndSwap('draft:new', pending.generation, ''); } }).then(id=>openResourcePicker(id)).catch(error => reportError(messageOf(error))); }} />}
    {rename && thread && <Dialog title="Rename thread" initialFocusRef={renameInput} close={() => setRename(false)}><form onSubmit={event => { event.preventDefault(); void command('thread.rename', { title: title.trim() }, thread.id).then(async () => { await refresh(); setRename(false); }).catch(error => reportError(messageOf(error))); }}><label className="field">Thread name<input ref={el => { renameInput.current = el; if (el && !renameSelected.current) { renameSelected.current = true; el.select(); } }} autoFocus required value={title} maxLength={180} onChange={event => setTitle(event.target.value)} /></label><footer className="dialog-actions"><button type="button" className="quiet" onClick={() => setRename(false)}>Cancel</button><button className="primary" disabled={!title.trim()}>Save name</button></footer></form></Dialog>}
  </div></WorkspaceProvider></WorkspaceNotificationContext.Provider>;
}
