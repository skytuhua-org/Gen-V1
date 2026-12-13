import {useContext, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useMemo, useSyncExternalStore} from 'react';
import {registerComposerInsert} from './composer-insert';
import {Activity, ArrowUp, Ban, Bot, ChevronRight, CircleStop, Laptop, LoaderCircle, PenLine, Plus, SlidersHorizontal, Sparkles, Square, X} from 'lucide-react';
import {ApiError, command, commandIdentity} from './api';
import {isSubscriptionProviderId} from '../../../packages/contracts/connections';
import {ENHANCE_MAX_DRAFT_BYTES, ENHANCE_UNAVAILABLE_TEXT, useComposerEnhance} from './useComposerEnhance';
import {journalCompareAndSwap, journalGeneration, journalRead, journalReadRecord, journalSubscribe, journalWrite} from './journal';
import {SavedDrafts} from './SavedDrafts';
import {insertDraftText,savedDraftSlotState} from './saved-drafts';
import {WorkbenchComposer, useSourceWorkbench} from './SourceWorkbench';
import {useProjectContext} from './project-api';
import {displayThreadTitle} from './thread-title';
import {getPreferences} from '../../../packages/contracts/preferences';
import {usePromptHistory} from './usePromptHistory';
import {PromptHistorySearch, type PromptHistorySearchHandle} from './PromptHistorySearch';
import {modelChoiceKey, thinkingExplicitKey, type ModelSource} from './project-model-defaults';
import {ariaKeyShortcuts, ariaShortcut, shortcutKeys} from './keyboard-bindings';
import {ContextInspector} from './ContextInspector';
import {useProjectMemoryPreparation} from './useProjectMemoryPreparation';
import {ComposerToolbar, ComposerTaskActions, ComposerModelNotice, showTaskActions} from './ComposerToolbar';
import {ComposerView} from './ComposerView';
import {ComposerAttachments, ComposerAttachNotice, useArtifactAttachNotice} from './ComposerAttachments';
import {pastedImageFiles} from './pasted-images';
import {toast} from '../../../packages/ui-shell/Toast';
import {Spinner} from '../../../packages/ui-shell/Feedback';
import {reducedMotion} from './task-motion';
import {recordedChangeSummary} from './composer-evidence';
import {useComposerPrediction} from './useComposerPrediction';
import type {CompactionOutcomeV1, ModelInfo, Snapshot, Thread} from '../../../packages/contracts';
import type {SharedAgentComposers, ComposerState, ConversationComposerTarget} from './agents-workspace/composer';
import {ComposerCommands, ComposerSkillBindings, type ComposerCommandsHandle} from './ComposerCommands';
import {usePromptSnippets,PromptSnippetsTrigger,PromptSnippetsOverlay,PromptSnippetsReceipt} from './PromptSnippets';
import type {ModelPickerHandle} from './ModelPicker';
import {useComposerSkills, skillDraftKey, readSkillBindings, clearAcceptedSkills} from './composer-skill-drafts';
import {delegatedThread, threadParent} from './workspace-canvas-layout';
import {PaneCompactContext} from './WorkspaceSplitLayout';
import {PublishReviewSheet} from './PublishReview';
import {ThreadPullRequestCard} from './ThreadPullRequestCard';
import {loadPublishDraft} from './publish-api';
import {changeTerminalExcerpts, clearAcceptedExcerpts, editTerminalExcerpt, excerptDraftKey, readTerminalExcerpts, type TerminalExcerpt} from './terminal-excerpts';
import {changePastedTexts, clearAcceptedPastes, pasteDraftKey, readPastedTexts, serializeComposerPrompt, shouldCollapse, normalizePaste, countLines, lineLabel, PASTED_TEXT_MAX_COUNT, PASTED_TEXT_MAX_BYTES, type PastedText} from './pasted-text';
import {messageOf} from './app-panels';

export type PrepareThread = (id: string) => Promise<unknown>;
export type SendErrorPayload = { content: string; modelId: string; threadId: string; retry: () => Promise<unknown>; accepted: () => Promise<unknown> };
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
export const acceptedSendUpdateError = "The message was sent, but the conversation could not finish updating.";
export type ProjectSelection = {threadId?:string;opener:HTMLElement|null;prepare?:PrepareThread;initialActiveProjectId?:string};
export type ComposerChangesAvailability=(threadId:string,available:boolean)=>void;
/** Model resolution context handed to composers for provenance and notices (issue #1481). */
export interface ComposerModelResolution {
 source?: ModelSource; reasoningDropped?: boolean; thinkingLevel?: string; droppedLevel?: string;
 projectId?: string | null; projectName?: string; projectColor?: string;
 projectDefault?: { modelId: string; thinkingLevel: string | null } | null;
}
const emptyComposerState: ComposerState = {draft: '', ready: false, busy: false, stopping: false, error: '', retry: false};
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
export interface ComposerProps {
 starterInput?: {current: ((value: string) => void) | null};
 usageOpen?: boolean;
 onShowUsage?: () => void;
 modelResolution?: ComposerModelResolution;
 onEditProjectDefaults?: () => void;
 modelPickerRequest?: number;
 onModelPickerOpened?: (request: number) => void;
 sharedComposers?: SharedAgentComposers;
 onComposerChangesAvailability?: ComposerChangesAvailability;
 selectProject?: (id: string | undefined, opener?: HTMLElement | null, prepare?: PrepareThread) => void;
 predictionBlocked: boolean;
 thread: Thread | undefined;
 models: ModelInfo[];
 modelId: string;
 setModelId: (id: string) => void;
 snapshot: Snapshot;
 ensureThread: (prepare: PrepareThread) => Promise<string>;
 busy: boolean;
 runAction: (action: () => Promise<void>) => Promise<void>;
 refresh: () => Promise<void>;
 setup: () => void;
 openResource: (id: string, opener?: HTMLElement | null) => void;
 inspectChanges: () => void;
 reportError: (error: string) => void;
 onSide: (content: string) => Promise<void>;
 onNewTask?: (modelId: string) => void;
 restoredSurface?: boolean;
 dockRef?: (el: HTMLElement | null) => void;
 onSendError?: (payload: SendErrorPayload) => void;
 openPullRequestPanel?: () => void;
 compactionOutcome?: CompactionOutcomeV1;
 onCompactionInspectorOpenChange?: (threadId: string, open: boolean) => void;
}

export function Composer({ starterInput, modelPickerRequest, onModelPickerOpened, sharedComposers, onComposerChangesAvailability, thread, models, modelId, setModelId, snapshot, ensureThread, busy: externalBusy, runAction, refresh, setup, openResource, inspectChanges, reportError,onSide, predictionBlocked, selectProject, usageOpen=false, onShowUsage, onNewTask, modelResolution, onEditProjectDefaults, restoredSurface=false, dockRef, onSendError, openPullRequestPanel, compactionOutcome, onCompactionInspectorOpenChange }: ComposerProps) {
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
  const [hookBlock, setHookBlock] = useState(false);
  const hookBlocked = hookBlock || (shared && Boolean(sharedState.hookBlock));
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
  const updateDraft = (value: string) => { if (hookBlocked) dismissError(); prediction.dismiss(); justCollapsed.current=undefined; setPasteCaption(''); draftLatest.current = value; setDraft(value); if (sharedComposers && sharedTarget) {void sharedComposers.edit(sharedTarget, value); return;} void journalWrite(`draft:${draftTarget.current}`, value).catch(() => setError('Draft could not be stored locally. Keep this tab open.')); };
  const snippets = usePromptSnippets({input, signature: JSON.stringify([thread?.id ?? 'new', thread?.epoch ?? 0]), editable: () => ready && !busy && !retry && !predictionBlocked, onEdit: updateDraft});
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
  const fail = (cause: unknown) => { setError(messageOf(cause)); setLocalResumeRequired(cause instanceof ApiError && cause.code === 'RESUME_REQUIRED'); setHookBlock(cause instanceof ApiError && cause.code === 'HOOK_BLOCKED'); };
  const dismissError = () => { setError(''); setLocalResumeRequired(false); setHookBlock(false); if (sharedComposers && sharedTarget) sharedComposers.clearError(sharedTarget); };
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
      const submittedAttachmentIds = resources.filter(item => item.kind === 'attachment' && !item.consumedByInputId).map(item => item.id);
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
          await sharedComposers.prepare(target); await sharedComposers.submit(target, {sourceContextVisible:Boolean(workbench?.draft&&workbench.owner?.threadId===id),thinkingLevel: submittedThinking, ...(requestContextId ? {requestContextId} : {}),submission:{content:submittedDraft,generation:id===key?submittedGeneration:migrated&&migrated.source?.generation===submittedGeneration?migrated.generation:undefined,attachmentIds:submittedAttachmentIds,skills:submittedSkills,excerpts:submittedExcerpts,excerptGeneration:submittedExcerptGeneration,pastes:submittedPastes,pasteGeneration:submittedPasteGeneration}});
          const completion=sharedComposers.getSnapshot(target);
          queueFocusRestore(id,!completion.error&&!completion.retry);
          await refresh(); return;
        }
        if(workbench?.draft?.sourceRefs.length||workbench?.draft?.sendMode==='AFTER_CURRENT')throw Error('Source-aware sending is unavailable in this composer. The draft was retained.');
        const sendPayload = { content: submittedPrompt, modelId, attachmentIds: submittedAttachmentIds, thinkingLevel:submittedThinking, ...(requestContextId ? {requestContextId} : {}), ...(submittedSkills.length?{skills:submittedSkills.map(binding=>binding.ref)}:{}) };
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

  const removeBlocked = thread && delegatedThread(thread) ? 'read-only' as const : undefined;
  const attachNotice = useArtifactAttachNotice({
    removeBlocked,
    onRemoveResource: resource => command('resource.revoke', { resourceId: resource.id }, thread?.id ?? '').then(() => refresh()).catch(cause => {
      if (resource.provenance?.kind !== 'artifact') setError(`Could not remove ${resource.label}: ${messageOf(cause)}`);
      throw cause;
    }),
  });

  return <div className="composer-dock" data-composer-thread={thread?.id} ref={dockRef}>
    {publishReview&&<PublishReviewSheet projectId={publishReview.projectId} threadId={publishReview.threadId} onClose={()=>setPublishReview(null)} onPublished={handlePublished}/>}
    {thread?.projectId&&<ThreadPullRequestCard key={publishTick} projectId={thread.projectId} threadId={thread.id} onOpenPanel={openPullRequestPanel}/>}
    {thread && !working && ['stopped', 'interrupted', 'failed'].includes(thread.status) && <div className="resume-strip" role="status"><span>{thread.status === 'interrupted' ? 'This session was interrupted.' : thread.status === 'stopped' ? 'Agent stopped. Your work is saved.' : 'The agent could not finish this run.'}</span><button className="secondary" disabled={!modelId || resuming} title={!modelId ? 'Choose an available model before resuming.' : undefined} onClick={resume} aria-busy={resuming || undefined}>{resuming ? <><Spinner size={12} />Resuming…</> : <>Resume<ChevronRight size={13} /></>}</button></div>}
    {localSkills.error&&!shared&&<p role="alert" className="composer-error">{localSkills.error}</p>}
    {error && <div className={hookBlocked ? 'composer-error composer-error-hook' : 'composer-error'} role="alert">{hookBlocked && <Ban size={13} aria-hidden="true"/>}<span>{error}</span><span className="composer-error-actions">{resumeRequired&&thread&&<button className="quiet" disabled={!modelId} onClick={resume}>Resume thread</button>}<button className="icon-button" aria-label="Dismiss composer error" onClick={dismissError}><X size={14} /></button></span></div>}
    {working && draft.trim() && !(workbench?.enabled && workbench.draft?.sendMode === 'AFTER_CURRENT') && !/^\/(?:btw|side)(?:\s|$)/i.test(draft.trim()) && <p className="composer-hint">The agent is working. Start the message with /btw to send a side question.</p>}
    <ComposerAttachNotice notice={attachNotice.notice} undoing={attachNotice.undoing} removeBlocked={removeBlocked} onUndo={resource => void attachNotice.removeResource(resource)} onPause={attachNotice.pause} onResume={attachNotice.resume}/>
    <ComposerView className={dragging ? 'dragging' : ''} onSubmit={event => { event.preventDefault(); void send(); }} onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={event => { event.preventDefault(); setDragging(false); if (event.dataTransfer.files.length) void upload(event.dataTransfer.files); }}>
      <WorkbenchComposer title={displayThreadTitle(thread)} working={working} disabled={busy||!ready||retry}/>
      <ComposerAttachments resources={resources} excerpts={excerpts} pastes={pastes} disabled={busy||!ready||retry} onEditExcerpt={(id,text)=>updateExcerpt(id,text)} onRemoveExcerpt={id=>updateExcerpt(id)} onEditPaste={(id,text)=>updatePaste(id,text)} onRemovePaste={id=>updatePaste(id)} onInsertPaste={(id,text)=>{insertPasteText(text);void updatePaste(id);}} onRemoveResource={attachNotice.removeResource} onArtifactAttached={attachNotice.showAttached} externalAnnouncement={attachNotice.announcement} announceRemovalExternally removeBlocked={removeBlocked} timeFormat={getPreferences(snapshot.settings).timeFormat}/>
      <ComposerSkillBindings bindings={skills} retry={retry} onRemove={id=>{void (sharedComposers&&sharedTarget?sharedComposers.removeSkill(sharedTarget,id):localSkills.remove(id)).catch(cause=>fail(cause));}}/>
      <ComposerCommands ref={commands} input={input} draft={draft} threadId={thread?.id} projectId={thread?.projectId} disabled={!ready||!skillsReady||busy||predictionBlocked} mode={thread?.mode??draftMode} onDraft={updateDraft} onModel={()=>modelPicker.current?.open()} onMode={chooseMode} skills={skills} onSkill={(_entry,binding)=>sharedComposers&&sharedTarget?sharedComposers.addSkill(sharedTarget,binding):localSkills.add(binding)} onSnippets={token=>snippets.openForToken(token)}/>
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
        leading={<>{savedDraftOwner?<SavedDrafts owner={savedDraftOwner} input={input} disabled={busy||!ready||retry||predictionBlocked}/>:savedDraftSlot==='loading'?<button type="button" className="quiet saved-drafts-trigger" disabled title="Loading saved drafts…">Saved drafts</button>:savedDraftSlot==='retry'?<button type="button" className="quiet saved-drafts-trigger" title="Saved drafts are unavailable. Click to retry." onClick={()=>draftProject.refresh()}>Saved drafts</button>:<><button type="button" className="quiet saved-drafts-trigger" disabled aria-describedby={draftsReasonId} title="Start a conversation to save named drafts.">Saved drafts</button><span id={draftsReasonId} className="sr-only">Start a conversation to save named drafts.</span></>}<PromptSnippetsTrigger snippets={snippets} disabled={busy||!ready||retry||predictionBlocked}/><button type="button" className="icon-button attach-button" aria-label="Attach files" title="Attach files" disabled={busy} onClick={()=>file.current?.click()}><Plus size={18}/></button><input type="file" multiple ref={file} hidden onChange={event=>{if(event.target.files)void upload(event.target.files);event.target.value='';}}/></>}
        runtime={<>{thread?.accountId!=null&&<span className="composer-account" title="Account for this task">{snapshot.accounts?.find(account=>account.id===thread.accountId)?.label??'Account unavailable'}</span>}<span className="pill runtime-pill" title="Local workspace"><Laptop size={14}/>Local</span>{(()=>{const plan=(thread?.mode??draftMode)==='plan',modeLabel=plan?'Plan':'Build',nextModeLabel=plan?'Build':'Plan',modeName=`Task mode: ${modeLabel}. Switch to ${nextModeLabel}.`;return <button type="button" className="mode-toggle" aria-label={modeName} aria-pressed={plan} title={working||busy?'Wait for the active run to finish to change task mode.':modeName} disabled={working||busy} onClick={()=>{void chooseMode(plan?'build':'plan').catch(cause=>setError(messageOf(cause)));}}>{plan?<PenLine size={15}/>:<Bot size={15}/>}<span>{modeLabel}</span></button>;})()}{preferences.showUsageFooter&&onShowUsage&&<button type="button" className="composer-tool composer-usage-launcher" aria-label={usageOpen?'Hide live usage':'Show live usage'} title={usageOpen?'Hide live usage':'Show live usage'} aria-pressed={usageOpen} onClick={onShowUsage}><Activity size={15}/></button>}</>}
        context={preferences.showComposerContext&&<span className="context-anchor"><button ref={contextAnchor} type="button" className="icon-button context-button" aria-label="Inspect context usage" aria-expanded={contextOpen} onClick={()=>setContextOpen(value=>!value)}><SlidersHorizontal size={15}/></button><ContextInspector open={contextOpen} anchor={contextAnchor} usage={thread?snapshot.usage[thread.id]:undefined} usageThreadId={thread?.id} thread={thread} hasTranscript={Boolean(thread && (snapshot.messages.some(message => message.threadId === thread.id) || snapshot.messagesTruncated?.[thread.id]))} close={()=>setContextOpen(false)} refresh={refresh} memoryRecall={preparedMemory.memoryRecall} compactionOutcome={compactionOutcome} memoryPreparation={memoryOwner ? {pending: preparedMemory.pending, error: preparedMemory.error, refresh: preparedMemory.refresh, disabled: busy || working} : undefined}/></span>}
        trailing={<>{working&&workbench?.enabled&&workbench.draft?.sendMode==='AFTER_CURRENT'&&<button type="button" className="secondary" disabled={busy||!retry&&preparedMemory.blocked||!ready||!effectiveDraft.trim()&&!pastes.length} onClick={()=>void send()}>Queue after current</button>}{working&&/^\/(?:btw|side)(?:\s|$)/i.test(draft.trim())&&<button type="button" className="send-button" aria-label="Send side question" disabled={busy||!ready} onClick={()=>void send()}><ArrowUp size={17}/></button>}<SendStopButton working={working} busy={busy} label={working?'Stop agent':retry?'Retry send':'Send message'} title={working?undefined:unavailable?'Connect an available model in Settings to send.':`Send message (${preferences.sendShortcut==='enter'?'Enter':shortcutKeys('Ctrl+Enter')})`} ariaKeyShortcuts={working?undefined:preferences.sendShortcut==='enter'?'Enter':ariaShortcut('Ctrl+Enter')} ariaDescribedBy={working||!unavailable?undefined:sendReasonId} disabled={working?Boolean(shared&&sharedState.stopping):Boolean(busy||!retry&&preparedMemory.blocked||!skillsReady||unavailable||!effectiveDraft.trim()&&!excerpts.length&&!pastes.length&&!retry||!ready||!shared&&(!excerptsReady||!pastesReady))} onClick={working?()=>{void (sharedComposers && sharedTarget ? sharedComposers.stop(sharedTarget) : command('run.stop',{},thread!.id)).then(()=>refresh()).catch(error=>fail(error));}:()=>void send()}/>{!working&&unavailable?<span id={sendReasonId} className="sr-only">Connect an available model in Settings to send.</span>:null}</>}
      />
      <PromptSnippetsReceipt snippets={snippets}/>
      <PromptSnippetsOverlay snippets={snippets}/>
    </ComposerView>
    <div className={`composer-caption${preferences.composerPredictions ? ' composer-caption-reserved' : ''}`}>{pasteCaption ? <span className="muted">{pasteCaption}</span> : prediction.candidate ? <span className="composer-prediction-controls"><span className="composer-prediction-keyboard" aria-hidden="true">Tab to accept · Esc to dismiss</span><button type="button" className="composer-prediction-use" onPointerDown={event => event.preventDefault()} onClick={acceptPrediction}>Use suggestion</button></span> : unavailable && !working ? boundCatalogEmpty ? <><span className="composer-caption-copy">The model used by this conversation is unavailable.</span>{' '}<button onClick={setup} aria-label="Connect the original account to reply">Connect the original account to reply.<ChevronRight size={12} /></button></> : selectionMissing ? 'The selected model is unavailable. Choose another model.' : <button onClick={setup} aria-label={hasReplies?'Connect a model to reply':'Connect a model to start'}>{hasReplies?'Connect a model to reply':'Connect a model to start'}<ChevronRight size={12} /></button> : enhanceReason ? <span role="status" className="composer-caption-copy">{enhanceReason}</span> : promptHistory.chip ? <span className={promptHistory.chipExiting ? 'prompt-history-chip prompt-history-chip-out' : 'prompt-history-chip'}><span className="prompt-history-count">History {promptHistory.chip.position} of {promptHistory.chip.total}</span>{promptHistory.chip.sourceTitle ? <span className="prompt-history-source"> · {promptHistory.chip.sourceTitle.length > 28 ? `${promptHistory.chip.sourceTitle.slice(0, 27)}…` : promptHistory.chip.sourceTitle}</span> : null}<span className="prompt-history-hint" aria-hidden="true">↑ older · ↓ newer · Esc restore</span></span> : null}</div>
  </div>;
}
