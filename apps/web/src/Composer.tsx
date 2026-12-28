import {useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useMemo, useSyncExternalStore} from 'react';
import {registerComposerInsert} from './composer-insert';
import {ArrowUp, Ban, ChevronRight, CircleStop, Folder, LoaderCircle, X} from 'lucide-react';
import {ApiError, command, commandIdentity} from './api';
import {journalCompareAndSwap, journalGeneration, journalRead, journalReadRecord, journalSubscribe, journalWrite} from './journal';
import {getPreferences} from '../../../packages/contracts/preferences';
import {usePromptHistory} from './usePromptHistory';
import {PromptHistorySearch, type PromptHistorySearchHandle} from './PromptHistorySearch';
import {thinkingExplicitKey, type ModelSource} from './project-model-defaults';
import {splitModelKey} from './model-key';
import {ariaKeyShortcuts, ariaShortcut, shortcutKeys} from './keyboard-bindings';
import {ContextInspector} from './ContextInspector';
import {unavailableCompaction} from './runtime-presentation';
import {contextSegments} from './ContextMeter';
import {ComposerToolbar, ComposerModelNotice} from './ComposerToolbar';
import {ComposerView} from './ComposerView';
import {ComposerAttachments, ComposerAttachNotice, useArtifactAttachNotice} from './ComposerAttachments';
import {pastedFiles} from './pasted-images';
import {toast} from '../../../packages/ui-shell/Toast';
import {Spinner} from '../../../packages/ui-shell/Feedback';
import {reducedMotion} from './task-motion';
import type {CompactionOutcomeV1, ModelInfo, Snapshot, Thread} from '../../../packages/contracts';
import type {SharedAgentComposers, ComposerState, ConversationComposerTarget} from './agents-workspace/composer';
import {ComposerCommands, ComposerSkillBindings, type ComposerCommandsHandle} from './ComposerCommands';
import type {ModelPickerHandle} from './ModelPicker';
import {useComposerSkills, skillDraftKey, clearAcceptedSkills} from './composer-skill-drafts';
import {migrateComposerDraftKeys} from './composer-draft-migration';
import {delegatedThread, threadParent} from './thread-helpers';
import {runFailed} from './sidebar-rows';
import type {ChatCommand} from './composer-commands';
import {changeTerminalExcerpts, clearAcceptedExcerpts, editTerminalExcerpt, excerptDraftKey, readTerminalExcerpts, type TerminalExcerpt} from './terminal-excerpts';
import {changePastedTexts, clearAcceptedPastes, insertDraftText, pasteDraftKey, readPastedTexts, serializeComposerPrompt, shouldCollapse, normalizePaste, countLines, lineLabel, PASTED_TEXT_MAX_COUNT,  type PastedText} from './pasted-text';
import { MESSAGE_MAX_BYTES } from './draft-limits';
import {messageOf} from '../../../packages/ui-shell/format-utils';

export type PrepareThread = (id: string) => Promise<unknown>;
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
export type ProjectSelection = {threadId?:string;opener:HTMLElement|null;initialActiveProjectId?:string};
/** Model resolution context handed to composers for provenance and notices (issue #1481). */
export interface ComposerModelResolution {
 source?: ModelSource; reasoningDropped?: boolean; thinkingLevel?: string; droppedLevel?: string;
 unavailableModelId?: string;
 projectId?: string | null; projectName?: string; projectColor?: string;
 projectDefault?: { modelId: string; thinkingLevel: string | null } | null;
}
const emptyComposerState: ComposerState = {draft: '', ready: false, busy: false, stopping: false, error: '', retry: false};
const RING_RADIUS = 7.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function ContextRing({ratio}:{ratio:number|null}){
 const clamped = ratio === null ? 0 : Math.max(0, Math.min(100, ratio));
 const level = clamped >= 95 ? 'high' : clamped >= 80 ? 'warn' : undefined;
 const offset = RING_CIRCUMFERENCE * (1 - clamped / 100);
 return <svg className="composer-context-ring" data-level={level} width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
  <circle className="composer-context-ring-track" cx="10" cy="10" r={RING_RADIUS} strokeWidth="2"/>
  {ratio !== null && clamped > 0 && <circle className="composer-context-ring-arc" cx="10" cy="10" r={RING_RADIUS} strokeWidth="2" strokeLinecap="round" strokeDasharray={RING_CIRCUMFERENCE} strokeDashoffset={offset} transform="rotate(-90 10 10)"/>}
 </svg>;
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

export interface ComposerProps {
 starterInput?: {current: ((value: string) => void) | null};
 modelResolution?: ComposerModelResolution;
 onEditProjectDefaults?: () => void;
 modelPickerRequest?: number;
 onModelPickerOpened?: (request: number) => void;
 sharedComposers?: SharedAgentComposers;
 selectProject?: (id: string | undefined, opener?: HTMLElement | null) => void;
 overlayOpen?: boolean;
 thread: Thread | undefined;
 models: ModelInfo[];
 /** False until the models are read once: nothing can be said about a missing model before. */
 modelsKnown?: boolean;
 /** Why the models could not be read. */
 modelError?: string;
 onRetryModels?: () => void;
 /** Project a new chat starts in. */
 draftProjectName?: string;
 modelId: string;
 setModelId: (id: string) => void;
 snapshot: Snapshot;
 ensureThread: (prepare: PrepareThread) => Promise<string>;
 busy: boolean;
 runAction: (action: () => Promise<void>) => Promise<void>;
 refresh: () => Promise<void>;
 setup: () => void;
 openResource: (id: string, opener?: HTMLElement | null) => void;
 reportError: (error: string) => void;
 restoredSurface?: boolean;
 dockRef?: (el: HTMLElement | null) => void;
 onSendError?: (payload: SendErrorPayload) => void;
 compactionOutcome?: CompactionOutcomeV1;
 /** Opens a side chat beside this one. */
 askSide?: (parentId: string) => Promise<void>;
 onCompactionInspectorOpenChange?: (threadId: string, open: boolean) => void;
}

export function Composer({ starterInput, modelPickerRequest, onModelPickerOpened, sharedComposers, thread, models, modelsKnown = true, modelError = '', onRetryModels, draftProjectName, modelId, setModelId, snapshot, ensureThread, busy: externalBusy, runAction, refresh, setup, openResource, reportError, overlayOpen = false, selectProject, modelResolution, onEditProjectDefaults, restoredSurface=false, dockRef, onSendError, compactionOutcome, onCompactionInspectorOpenChange, askSide }: ComposerProps) {
  const key = thread?.id ?? 'new';
  const sendReasonId = useId();
  const draftTarget = useRef(key);
  const pendingSend = useRef(commandIdentity());
  const [localDraft, setDraft] = useState('');
  const working = Boolean(thread?.runId) || thread?.status === 'working';
  const sharedTarget = useMemo<ConversationComposerTarget | undefined>(() => thread ? {kind: 'conversation', projectId:thread.projectId, workspaceId:thread.workspaceId, threadId: thread.id, modelId, working} : undefined, [thread?.id, thread?.projectId, thread?.workspaceId, modelId, working]);
  const sharedState = useSyncExternalStore(useCallback(listener => sharedComposers && sharedTarget ? sharedComposers.subscribe(sharedTarget, listener) : () => {}, [sharedComposers, sharedTarget]), useCallback(() => sharedComposers && sharedTarget ? sharedComposers.getSnapshot(sharedTarget) : emptyComposerState, [sharedComposers, sharedTarget]));
  const shared = Boolean(sharedComposers && sharedTarget), draft = shared ? sharedState.draft : localDraft;
  const sending = externalBusy || shared && sharedState.busy, busy = sending || shared && sharedState.stopping;
  useEffect(() => {if (sharedComposers && sharedTarget) void sharedComposers.prepare(sharedTarget);}, [sharedComposers, sharedTarget]);
  const draftLatest=useRef(draft);draftLatest.current=draft;
  const [thinkingLevel,setThinkingLevel]=useState(thread?.thinkingLevel??'');const thinkingEdited=useRef(false),thinkingLatest=useRef(thinkingLevel);thinkingLatest.current=thinkingLevel;
  useEffect(()=>{let active=true;void Promise.all([journalRead<string>('thinking:'+key),journalRead<string>(thinkingExplicitKey(key))]).then(([value,flag])=>{if(!active||thinkingEdited.current)return;if(flag!==undefined){thinkingEdited.current=true;setThinkingLevel(value??thread?.thinkingLevel??'');}else setThinkingLevel(modelResolution?.source==='project'?modelResolution.thinkingLevel??value??thread?.thinkingLevel??'':value??thread?.thinkingLevel??'');}).catch(()=>{});return()=>{active=false;};},[key,modelResolution?.source,modelResolution?.thinkingLevel]);
  const chooseThinking=(value:string)=>{thinkingEdited.current=true;setThinkingLevel(value);void journalWrite('thinking:'+draftTarget.current,value).catch(()=>{});void journalWrite(thinkingExplicitKey(draftTarget.current),'1').catch(()=>{});};
  const [localReady, setReady] = useState(false);
  const ready = shared ? sharedState.ready : localReady;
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
  const resources = snapshot.resources.filter(item => item.threadId === thread?.id);
  const modelsFailed = Boolean(modelError) && models.length === 0;
  const catalogEmpty = models.length === 0, selectionMissing = !catalogEmpty && Boolean(modelId) && !models.some(model => model.id === modelId);
  const unavailable = !models.some(model => model.id === modelId);
  const project=resources.find(resource=>resource.kind==='project');
  const projectLabel=thread?thread.projectName??project?.label:draftProjectName;
  const historyTitles = useMemo(() => new Map(snapshot.threads.map(item => [item.id, item.title])), [snapshot.threads]);
  useEffect(()=>{const model=models.find(model=>model.id===modelId);if(model&&thinkingLevel&&!model.thinkingLevels?.includes(thinkingLevel))chooseThinking('');},[models,modelId,thinkingLevel]);
  useEffect(() => { if (shared) return; let current = true; void journalRead<string>(`draft:${key}`).then(value => { if (current) { setDraft(value ?? ''); setReady(true); } }).catch(() => { if (current) { setReady(true); setError('Draft recovery is unavailable. Keep this tab open until your message is sent.'); } }); return () => { current = false; }; }, [key, shared]);
  const emptyConversation = !thread || (!snapshot.messages.some(message => message.threadId === thread.id) && !snapshot.messagesTruncated?.[thread.id]);
  const hasReplies = Boolean(thread) && !emptyConversation;
  const autofocusKey = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (autofocusKey.current === key) return;
    if (!emptyConversation || !ready || busy || working || overlayOpen) return;
    if (draft || document.querySelector('[role="dialog"],.ui-modal')) { autofocusKey.current = key; return; }
    // A floating/docked surface remounting on restore must not steal focus it did not ask for.
    if (restoredSurface && navigator.userActivation?.isActive === false) return;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) return;
    autofocusKey.current = key;
    input.current?.focus({ preventScroll: true });
  }, [key, emptyConversation, ready, busy, working, overlayOpen, draft, restoredSurface]);
  useLayoutEffect(() => {
    const restore=composerFocusRestores.get(key);
    if(!restore)return;
    const textarea=input.current,form=textarea?.closest('form');
    if(!textarea||!form||!ready||textarea.disabled)return;
    takeComposerFocusRestore(key);
    if(restore.composing()||overlayOpen||document.querySelector('[role="dialog"],.ui-modal'))return;
    const active=document.activeElement;
    if(active instanceof HTMLElement&&active!==document.body&&active!==restore.origin&&active!==textarea)return;
    textarea.focus({preventScroll:true});
    textarea.setSelectionRange(restore.caret,restore.caret);
  });
  useEffect(() => shared ? undefined : journalSubscribe(`draft:${key}`, value => { if (draftTarget.current === key) setDraft(typeof value === 'string' ? value : ''); }), [key, shared]);
  const promptHistory = usePromptHistory({ messages: snapshot.messages, threads: snapshot.threads, truncated: snapshot.messagesTruncated?.[thread?.id ?? ''] ?? 0, threadId: thread?.id, draft, write: value => updateDraft(value), input, disabled: !ready || busy });
  useLayoutEffect(() => {
    const textarea = input.current;
    if (!textarea) return;
    const resize = () => {
      textarea.style.height = 'auto';
      const limit = Number.parseFloat(getComputedStyle(textarea).maxHeight) || 220;
      textarea.style.height = `${Math.min(limit, textarea.scrollHeight)}px`;
    };
    resize(); const observer = new ResizeObserver(resize); observer.observe(textarea.parentElement!);
    return () => observer.disconnect();
  }, [draft, promptHistory.browsing, promptHistory.shown, preferences.fontSize, preferences.promptFont]);
  const updateDraft = (value: string) => { if (hookBlocked) dismissError(); justCollapsed.current=undefined; setPasteCaption(''); draftLatest.current = value; setDraft(value); if (sharedComposers && sharedTarget) {void sharedComposers.edit(sharedTarget, value); return;} void journalWrite(`draft:${draftTarget.current}`, value).catch(() => setError('Draft could not be stored locally. Keep this tab open.')); };
  useLayoutEffect(() => {
    if (!starterInput) return;
    starterInput.current = ready ? value => {
      updateDraft(value);
      const element = input.current;
      requestAnimationFrame(() => { if (element?.isConnected && element.value === value) { element.focus(); element.setSelectionRange(value.length, value.length); } });
    } : null;
    return () => { starterInput.current = null; };
  });
  const migrateDraft = (id: string, fallback = draft, retireSource = false) =>
    migrateComposerDraftKeys({
      fromKey: key,
      toId: id,
      fallbackDraft: fallback,
      thinkingLevel: thinkingLatest.current,
      retireSource,
      isNewThread: !thread,
      draftMode,
      onTargetChanged: nextId => { draftTarget.current = nextId; setSkillOwner(nextId); },
    });
  const fail = (cause: unknown) => { setError(messageOf(cause)); setLocalResumeRequired(cause instanceof ApiError && cause.code === 'RESUME_REQUIRED'); setHookBlock(cause instanceof ApiError && cause.code === 'HOOK_BLOCKED'); };
  const dismissError = () => { setError(''); setLocalResumeRequired(false); setHookBlock(false); if (sharedComposers && sharedTarget) sharedComposers.clearError(sharedTarget); };
  const [resuming, setResuming] = useState(false);
  const resume = () => {
    if (!thread || !modelId || resuming) return;
    dismissError(); setResuming(true);
    void journalRead<string>('thinking:'+thread.id).then(level=>command('run.resume',{...splitModelKey(modelId),thinkingLevel:level===undefined?(thread.thinkingLevel??null):(level||null)},thread.id)).then(()=>refresh()).catch(cause=>{fail(cause);toast("Couldn't resume. Try again",{tone:'error',durationMs:5000,action:{label:'Retry',onClick:resume}});}).finally(()=>setResuming(false));
  };
  const effectiveDraft = promptHistory.browsing ? promptHistory.shown : draft;
  const hasContent = Boolean(effectiveDraft.trim() || excerpts.length || pastes.length || retry);
  const send = async () => {
    if (sending || !skillsReady || !shared&&(!excerptsReady||!pastesReady) || !hasContent) return;
    if (promptHistory.browsing) promptHistory.onDraftChange();
    if (unavailable) return;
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
        let migrated: Awaited<ReturnType<typeof migrateDraft>> | undefined;
        const id = await ensureThread(async id => { migrated = await migrateDraft(id, submittedDraft, true); });
        submittedThreadId=id;

        if (sharedComposers) {
          const target: ConversationComposerTarget = {kind: 'conversation', projectId:thread?.projectId, workspaceId:thread?.workspaceId, threadId: id, modelId, working};
          await sharedComposers.prepare(target); await sharedComposers.submit(target, {thinkingLevel: submittedThinking, submission:{content:submittedDraft,generation:id===key?submittedGeneration:migrated&&migrated.source?.generation===submittedGeneration?migrated.generation:undefined,attachmentIds:submittedAttachmentIds,skills:submittedSkills,excerpts:submittedExcerpts,excerptGeneration:submittedExcerptGeneration,pastes:submittedPastes,pasteGeneration:submittedPasteGeneration}});
          const completion=sharedComposers.getSnapshot(target);
          queueFocusRestore(id,!completion.error&&!completion.retry);
          await refresh(); return;
        }
        const sendPayload = { content: submittedPrompt, ...splitModelKey(modelId), attachmentIds: submittedAttachmentIds, thinkingLevel:submittedThinking, ...(submittedSkills.length?{skills:submittedSkills.map(binding=>binding.ref)}:{}) };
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
        const refused = selectedFiles.flatMap(item => item.size === 0 ? [`${item.name} is empty.`] : item.size > 20 * 1024 * 1024 ? [`${item.name} is larger than the 20 MB attachment limit.`] : []);
        const accepted = selectedFiles.filter(item => item.size > 0 && item.size <= 20 * 1024 * 1024);
        if (!accepted.length) throw new Error(refused.join(' '));
        const id = await ensureThread(id => migrateDraft(id, draft, true));
        for (const item of accepted) {
          const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1] ?? ''); reader.onerror = () => reject(reader.error); reader.readAsDataURL(item); });
          await command('resource.upload', { name: item.name, mimeType: item.type || 'application/octet-stream', base64 }, id);
        }
        await refresh();
        if (refused.length) throw new Error(refused.join(' '));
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
  const chatCommands: ChatCommand[] = !thread || threadParent(thread) || emptyConversation ? [] : [...(askSide ? ['side' as const] : []), ...(working || !thread.sessionPath || unavailableCompaction(thread) ? [] : ['compact' as const]), 'learn'];
  const runChatCommand=async(id:ChatCommand)=>{
    if(id==='learn'){updateDraft('/learn '+draftLatest.current);return;}
    if(id==='side'){await askSide!(thread!.id);return;}
    await command('run.compact',{},thread!.id);await refresh();
  };
  const openProject=async()=>{
    try{
      if(!selectProject){await addResource();return;}
      const opener=document.activeElement as HTMLElement|null;
      selectProject(thread?.id,opener);
    }catch(cause){fail(cause);}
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
  const usage = thread ? snapshot.usage[thread.id] : undefined;
  const measured = contextSegments(usage);
  const contextLabel = measured ? `Context usage: ${Math.round(measured.ratio)}%` : 'Context usage: not reported';
  const planMode = (thread?.mode ?? draftMode) === 'plan' && !thread?.sideParentId;

  return <div className="composer-dock" data-composer-thread={thread?.id} ref={dockRef}>
    {thread && !working && !resumeRequired && ['stopped', 'interrupted', 'failed'].includes(thread.status) && <div className="resume-strip" role="status"><span className={runFailed(thread) ? 'error-text' : undefined}>{runFailed(thread) && thread.error ? thread.error : thread.status === 'interrupted' ? 'This session was interrupted.' : thread.status === 'stopped' ? 'Agent stopped. Your work is saved.' : 'The agent could not finish this run.'}</span><button className="secondary" disabled={!modelId || resuming} title={!modelId ? 'Choose an available model before resuming.' : undefined} onClick={resume} aria-busy={resuming || undefined}>{resuming ? <><Spinner size={12} />Resuming…</> : <>Resume<ChevronRight size={13} /></>}</button></div>}
    {localSkills.error&&!shared&&<p role="alert" className="composer-error">{localSkills.error}</p>}
    {error && <div className={hookBlocked ? 'composer-error composer-error-hook' : 'composer-error'} role="alert">{hookBlocked && <Ban size={13} aria-hidden="true"/>}<span>{error}</span><span className="composer-error-actions">{resumeRequired&&thread&&<button className="quiet" disabled={!modelId} onClick={resume}>Resume thread</button>}<button className="icon-button" aria-label="Dismiss composer error" onClick={dismissError}><X size={14} /></button></span></div>}
    <ComposerAttachNotice notice={attachNotice.notice} undoing={attachNotice.undoing} removeBlocked={removeBlocked} onUndo={resource => void attachNotice.removeResource(resource)} onPause={attachNotice.pause} onResume={attachNotice.resume}/>
    <ComposerView className={dragging ? 'dragging' : ''} onSubmit={event => { event.preventDefault(); void send(); }} onDragOver={event => { if (!event.dataTransfer.types.includes('Files')) return; event.preventDefault(); setDragging(true); }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={event => { if (!event.dataTransfer.types.includes('Files')) return; event.preventDefault(); setDragging(false); if (event.dataTransfer.files.length) void upload(event.dataTransfer.files); }}>
      <ComposerAttachments resources={resources} excerpts={excerpts} pastes={pastes} disabled={busy||!ready||retry} onEditExcerpt={(id,text)=>updateExcerpt(id,text)} onRemoveExcerpt={id=>updateExcerpt(id)} onEditPaste={(id,text)=>updatePaste(id,text)} onRemovePaste={id=>updatePaste(id)} onInsertPaste={(id,text)=>{insertPasteText(text);void updatePaste(id);}} onRemoveResource={attachNotice.removeResource} onArtifactAttached={attachNotice.showAttached} externalAnnouncement={attachNotice.announcement} announceRemovalExternally removeBlocked={removeBlocked} timeFormat={getPreferences(snapshot.settings).timeFormat}/>
      <ComposerSkillBindings bindings={skills} retry={retry} onRemove={id=>{void (sharedComposers&&sharedTarget?sharedComposers.removeSkill(sharedTarget,id):localSkills.remove(id)).catch(cause=>fail(cause));}}/>
      <ComposerCommands ref={commands} input={input} draft={draft} threadId={thread?.id} projectId={thread?.projectId} disabled={!ready||!skillsReady||busy||overlayOpen} mode={thread?.mode??draftMode} onDraft={updateDraft} onModel={()=>modelPicker.current?.open()} onMode={thread?.sideParentId?undefined:chooseMode} chat={chatCommands} onChat={runChatCommand} skills={skills} onSkill={(_entry,binding)=>sharedComposers&&sharedTarget?sharedComposers.addSkill(sharedTarget,binding):localSkills.add(binding)}/>
      <PromptHistorySearch ref={historySearch} input={input} open={promptHistory.searchOpen} entries={promptHistory.entries} titles={historyTitles} onClose={promptHistory.closeSearch} onChoose={promptHistory.choose}/>

      <div className="composer-entry-row">
        <div className="composer-input">
          <textarea ref={input} aria-label="Message" aria-keyshortcuts={ariaKeyShortcuts(['prompt-history-previous', 'prompt-history-next', 'prompt-history-search'])} spellCheck={preferences.composerSpellcheck} placeholder={dragging ? 'Drop files to attach' : 'Ask anything. / for commands'} value={promptHistory.browsing ? promptHistory.shown : draft} disabled={!ready} onBlur={() => { justCollapsed.current = undefined; }} onChange={event => { promptHistory.onDraftChange(); updateDraft(event.target.value); }} onPaste={event => {
            const files = pastedFiles(event.clipboardData, new Date());
            if (files.length) { event.preventDefault(); if (busy || retry) return; void upload(files); return; }
            if (inlineOverride.current !== undefined && performance.now() - inlineOverride.current < 500) { inlineOverride.current = undefined; return; }
            const raw = event.clipboardData?.getData('text/plain');
            if (!raw?.trim()) return;
            const text = normalizePaste(raw), bytes = new TextEncoder().encode(text).length;
            if (bytes > MESSAGE_MAX_BYTES) { event.preventDefault(); setError(`This paste is ${Math.ceil(bytes / 1024)} KB. Gen sends at most 64 KB per message. Attach it as a file instead.`); return; }
            if (busy || retry || !shouldCollapse(text, preferences.pasteCollapse) || pastes.length >= PASTED_TEXT_MAX_COUNT) { return; }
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
          }} onKeyDown={event => {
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
            if(commands.current?.keyDown(event))return;
            if(historySearch.current?.keyDown(event))return;
            if (promptHistory.keyDown(event)) return;
            if (submitKey) { event.preventDefault(); void send(); }
          }} rows={1} />
        </div>
      </div>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{pasteAnnouncement || (promptHistory.browsing ? `Prompt ${promptHistory.position} of ${promptHistory.total} from history${promptHistory.sourceTitle ? `, from ${promptHistory.sourceTitle}` : ''}` : '')}</span>
      <ComposerModelNotice failed={modelsFailed} onRetry={onRetryModels} source={modelResolution?.source} reasoningDropped={modelResolution?.reasoningDropped} projectName={modelResolution?.projectName} droppedLevel={modelResolution?.droppedLevel} modelName={models.find(model=>model.id===modelId)?.name??modelId} unavailableModelId={modelResolution?.unavailableModelId&&(modelResolution.source!=='bound'||selectionMissing)?modelResolution.unavailableModelId:undefined} selectionUnavailable={selectionMissing||(Boolean(modelResolution?.unavailableModelId)&&unavailable&&!catalogEmpty)} dismissed={dismissedModelNotice.current.has(key)} onChooseModel={()=>modelPicker.current?.open()} onEditProjectDefaults={onEditProjectDefaults} onDismiss={()=>{dismissedModelNotice.current.add(key);setModelNoticeTick(value=>value+1);}}/>
      <input type="file" multiple ref={file} hidden onChange={event=>{if(event.target.files)void upload(event.target.files);event.target.value='';}}/>
      <ComposerToolbar
        modelPickerRef={modelPicker}
        models={models}
        modelId={modelId}
        modelsLoading={!modelsKnown&&!modelsFailed}
        accounts={snapshot.accounts}
        onModelChange={id=>{chooseThinking('');setModelId(id);}}
        modelSource={modelResolution?.source}
        modelProjectColor={modelResolution?.projectColor}
        modelProjectName={modelResolution?.projectName}
        onModelSettings={setup}
        thinkingLevel={thinkingLevel}
        onThinkingChange={chooseThinking}
        planMode={planMode}
        onPlanModeChange={mode=>{void chooseMode(mode?'plan':'build').catch(cause=>setError(messageOf(cause)));}}
        onAttach={()=>file.current?.click()}
        onTranscript={text=>{const current=draftLatest.current;updateDraft(current+(current&&!/\s$/.test(current)?' ':'')+text);}}
        disabled={busy||!ready}
        attachDisabled={busy}
        working={working}
        context={<span className="context-anchor">
          <button ref={contextAnchor} type="button" className="icon-button context-button" aria-label={contextLabel} title={contextLabel} aria-haspopup="dialog" aria-expanded={contextOpen} onClick={()=>setContextOpen(value=>!value)}>
            <ContextRing ratio={measured ? measured.ratio : null}/>
          </button>
          <ContextInspector open={contextOpen} anchor={contextAnchor} usage={usage} thread={thread} hasTranscript={Boolean(thread && (snapshot.messages.some(message => message.threadId === thread.id) || snapshot.messagesTruncated?.[thread.id]))} close={()=>setContextOpen(false)} refresh={refresh} compactionOutcome={compactionOutcome}/>
        </span>}
        trailing={<>
          {working && <SendStopButton working busy={busy} label="Stop agent" disabled={Boolean(shared && sharedState.stopping)} onClick={() => { void (sharedComposers && sharedTarget ? sharedComposers.stop(sharedTarget) : command('run.stop', {}, thread!.id)).then(() => refresh()).catch(error => fail(error)); }}/>}
          {(!working || hasContent) && <SendStopButton working={false} busy={sending} label={retry ? 'Retry send' : 'Send message'} title={modelsFailed ? 'Models could not be loaded' : !modelsKnown ? 'Your models are loading' : unavailable ? 'Connect an available model in Settings to send.' : !hasContent && resources.some(item => item.kind === 'attachment' && !item.consumedByInputId) ? 'Write a message to send with your files' : `Send message (${preferences.sendShortcut === 'enter' ? 'Enter' : shortcutKeys('Ctrl+Enter')})`} ariaKeyShortcuts={preferences.sendShortcut === 'enter' ? 'Enter' : ariaShortcut('Ctrl+Enter')} ariaDescribedBy={unavailable ? sendReasonId : undefined} disabled={Boolean(sending || !skillsReady || unavailable || !hasContent || !ready || !shared && (!excerptsReady || !pastesReady))} onClick={() => void send()}/>}
          {unavailable?<span id={sendReasonId} className="sr-only">{modelsFailed ? 'Models could not be loaded.' : modelsKnown ? 'Connect an available model in Settings to send.' : 'Your models are loading.'}</span>:null}
        </>}
      />
    </ComposerView>
    {emptyConversation && <div className="composer-project-row">
      <button type="button" className="composer-project" aria-label={projectLabel ? `${projectLabel}, Select project` : 'Select project'} title={projectLabel ? `Select project · ${projectLabel}` : 'Select project'} disabled={busy||!ready} onClick={()=>void openProject()}>
        <Folder size={13} aria-hidden="true"/>
        <span>{projectLabel ?? 'Select project'}</span>
      </button>
    </div>}
    <div className="composer-caption">{pasteCaption ? <span className="muted">{pasteCaption}</span> : unavailable && !working && modelsKnown && !modelsFailed ? !catalogEmpty ? modelResolution?.unavailableModelId || modelResolution?.source === 'project-unavailable' ? null : selectionMissing ? 'The selected model is unavailable. Choose another model.' : 'Choose a model to send.' : <button onClick={setup} aria-label={hasReplies?'Connect a model to reply':'Connect a model to start'}>{hasReplies?'Connect a model to reply':'Connect a model to start'}<ChevronRight size={12} /></button> : promptHistory.chip ? <span className={promptHistory.chipExiting ? 'prompt-history-chip prompt-history-chip-out' : 'prompt-history-chip'}><span className="prompt-history-count">History {promptHistory.chip.position} of {promptHistory.chip.total}</span>{promptHistory.chip.sourceTitle ? <span className="prompt-history-source"> · {promptHistory.chip.sourceTitle.length > 28 ? `${promptHistory.chip.sourceTitle.slice(0, 27)}…` : promptHistory.chip.sourceTitle}</span> : null}<span className="prompt-history-hint" aria-hidden="true">↑ older · ↓ newer · Esc restore</span></span> : null}</div>
  </div>;
}
