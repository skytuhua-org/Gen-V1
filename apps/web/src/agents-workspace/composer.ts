import {ApiError, command} from '../api';
import {journalCompareAndSwap, journalGeneration, journalReadRecord, journalSubscribe, journalWrite} from '../journal';
import type {SkillReference} from '../../../../packages/contracts/skill-catalog';
import {skillBindingSchema, skillBindingsSchema, type SkillBinding} from '../composer-commands';
import {changeTerminalExcerpts,clearAcceptedExcerpts,editTerminalExcerpt,excerptDraftKey,readTerminalExcerpts,type TerminalExcerpt} from '../terminal-excerpts';
import {changePastedTexts,clearAcceptedPastes,pasteDraftKey,pastedTextSchema,readPastedTexts,serializeComposerPrompt,type PastedText} from '../pasted-text';
import {clearAcceptedSkills, readSkillBindings, skillDraftKey} from '../composer-skill-drafts';
import {modelChoiceKey} from '../project-model-defaults';
import {splitModelKey} from '../model-key';
import {errorMessage} from '../../../../packages/ui-shell/format-utils';

export interface ConversationComposerTarget {kind: 'conversation'; projectId?:string; workspaceId?:string; threadId: string; modelId: string | null; working: boolean}
export interface ParentSend {threadId: string; modelId: string | null; accountId?: string | null; thinkingLevel?: string | null; content: string; commandId: string; attachmentIds?: string[]; skills?: SkillReference[]; requestContextId?: string; sourceRefs?: unknown; sendMode?: unknown; signal?: AbortSignal}
export interface ComposerState {draft: string; ready: boolean; busy: boolean; stopping: boolean; error: string; retry: boolean; resumeRequired?: boolean; hookBlock?: boolean; modelId?: string; thinkingLevel?: string | null; skills?: readonly SkillBinding[]; excerpts?:readonly TerminalExcerpt[]; pastes?:readonly PastedText[]}
interface ComposerSubmission {content: string; generation: string | undefined; attachmentIds?: readonly string[]; skills: readonly SkillBinding[]; excerpts?:readonly TerminalExcerpt[]; excerptGeneration?:string; pastes?:readonly PastedText[]; pasteGeneration?:string}
/** Share this exact instance with every conversation view, including the host composer. */
export interface SharedAgentComposers {
 getSnapshot(agent: ConversationComposerTarget): ComposerState;
 subscribe(agent: ConversationComposerTarget, listener: () => void): () => void;
 prepare(agent: ConversationComposerTarget): Promise<void>;
 edit(agent: ConversationComposerTarget, value: string): Promise<void>;
 addSkill(agent: ConversationComposerTarget, binding: SkillBinding): Promise<void>;
 removeSkill(agent: ConversationComposerTarget, id: string): Promise<void>;
 addExcerpt(agent:ConversationComposerTarget,excerpt:TerminalExcerpt):Promise<void>;
 editExcerpt(agent:ConversationComposerTarget,id:string,text:string):Promise<void>;
 removeExcerpt(agent:ConversationComposerTarget,id:string):Promise<void>;
 addPaste(agent:ConversationComposerTarget,paste:PastedText):Promise<void>;
 editPaste(agent:ConversationComposerTarget,id:string,text:string):Promise<void>;
 removePaste(agent:ConversationComposerTarget,id:string):Promise<void>;
 submit(agent: ConversationComposerTarget, options?: {thinkingLevel?: string | null; submission?: ComposerSubmission; requestContextId?: string}): Promise<void>;
 clearError(agent: ConversationComposerTarget): void;
 cancel(agent: ConversationComposerTarget): void;
 stop(agent: ConversationComposerTarget): Promise<void>;
 canSend(agent: ConversationComposerTarget): boolean;
 dispose(): void;
}
interface PendingSend {commandId: string; content: string; generation: string | undefined; attachmentIds?: string[]; modelId?: string | null; accountId?: string | null; thinkingLevel?: string | null; skills?: SkillBinding[]; excerpts?:TerminalExcerpt[]; excerptGeneration?:string; pastes?:PastedText[]; pasteGeneration?:string; requestContextId?: string; /** Only in records stored by older versions; replayed unchanged so a retry matches the original command. */ sourceRefs?: unknown; sendMode?: unknown}
interface Entry {stopEpoch: number; /** Runs until the agent has stopped; false when it could not be stopped. */ stop?: Promise<boolean>; state: ComposerState; pending?: PendingSend; prepared?: Promise<void>; sendAbort?: AbortController; listeners: Set<() => void>; unsubscribe?: () => void}
export function createSharedAgentComposers(actions: {sendParent(input: ParentSend): Promise<void>; stopParent(agent: ConversationComposerTarget): Promise<void>; ownership?: (agent: ConversationComposerTarget) => unknown}): SharedAgentComposers {
 const entries = new Map<string, Entry>();
 const recoveryError = 'Draft recovery failed. Reopen this workspace to retry.';
 const ownership = (agent: ConversationComposerTarget) => actions.ownership ? actions.ownership(agent) : true;
 const key = (agent: ConversationComposerTarget) => `draft:${agent.threadId}`;
 const pendingKey = (agent: ConversationComposerTarget) => `agents-pending:${agent.threadId}`;
 const entry = (agent: ConversationComposerTarget): Entry => {
  const id = key(agent); if (!entries.has(id)) entries.set(id, {stopEpoch: 0, state: {draft: '', ready: false, busy: false, stopping: false, error: '', retry: false}, listeners: new Set()});
  return entries.get(id)!;
 };
 const emit = (value: Entry, patch: Partial<ComposerState>) => {
  const next = {...value.state, ...patch};
  // A replacement error is not a resume request unless the transport explicitly says so.
  if (patch.error !== undefined && patch.error !== value.state.error && patch.resumeRequired === undefined) next.resumeRequired = false;
  if (patch.error !== undefined && patch.error !== value.state.error && patch.hookBlock === undefined) next.hookBlock = false;
  value.state = next; value.listeners.forEach(listener => listener());
 };
 const canSend = (agent: ConversationComposerTarget) => {
  const state = entry(agent).state;
  return ownership(agent) !== undefined && state.ready && !state.busy && !state.stopping && Boolean(agent.modelId);
 };
 const prepare = async (agent: ConversationComposerTarget) => {
  const value = entry(agent);
  await (value.prepared ??= (async () => {
   const draftSubscription = journalSubscribe(key(agent), draft => emit(value, {draft: typeof draft === 'string' ? draft : ''}));
   const modelSubscription = journalSubscribe(modelChoiceKey(agent.threadId), choice => emit(value, {modelId: typeof choice === 'string' && choice ? choice : undefined}));
   const thinkingSubscription = journalSubscribe('thinking:' + agent.threadId, level => emit(value, {thinkingLevel: typeof level === 'string' ? level || null : undefined}));
   const skillSubscription = journalSubscribe(skillDraftKey(agent.threadId), skills => {try {emit(value, {skills: readSkillBindings(skills)});} catch {emit(value, {ready: false, error: 'Selected skills could not be recovered. Keep this workspace open.'});}});
   const excerptSubscription=journalSubscribe(excerptDraftKey(agent.threadId),excerpts=>{try{emit(value,{excerpts:readTerminalExcerpts(excerpts)});}catch{emit(value,{ready:false,error:'Terminal excerpts could not be recovered. Keep this workspace open.'});}});
   const pasteSubscription=journalSubscribe(pasteDraftKey(agent.threadId),pastes=>{try{emit(value,{pastes:readPastedTexts(pastes)});}catch{emit(value,{ready:false,error:'Pasted text drafts could not be read. Keep this workspace open.'});}});
   value.unsubscribe = () => {draftSubscription(); modelSubscription(); thinkingSubscription(); skillSubscription();excerptSubscription();pasteSubscription();};
   try {
    const [draft, pending, modelChoice, thinking, skills, excerpts, pastes] = await Promise.all([journalReadRecord<string>(key(agent)), journalReadRecord<PendingSend | null>(pendingKey(agent)), journalReadRecord<string>(modelChoiceKey(agent.threadId)), journalReadRecord<string>('thinking:' + agent.threadId), journalReadRecord(skillDraftKey(agent.threadId)),journalReadRecord(excerptDraftKey(agent.threadId)),journalReadRecord(pasteDraftKey(agent.threadId))]);
    value.pending = pending?.value ?? undefined;
    if(value.pending?.attachmentIds!==undefined){if(!Array.isArray(value.pending.attachmentIds)||value.pending.attachmentIds.length>100||value.pending.attachmentIds.some(id=>typeof id!=='string'||!id.trim()||id.length>200))throw Error('Invalid pending attachment list.');}
    if(value.pending?.excerpts)value.pending.excerpts=readTerminalExcerpts(value.pending.excerpts);
    if(value.pending?.pastes)value.pending.pastes=readPastedTexts(value.pending.pastes);
    if (value.pending?.skills) value.pending.skills = skillBindingsSchema.parse(value.pending.skills);
    emit(value, {draft: draft?.value ?? '', skills: readSkillBindings(skills?.value), excerpts:readTerminalExcerpts(excerpts?.value), pastes:readPastedTexts(pastes?.value), ready: true, retry: Boolean(value.pending), modelId: typeof modelChoice?.value === 'string' && modelChoice.value ? modelChoice.value : undefined, thinkingLevel: typeof thinking?.value === 'string' ? thinking.value || null : undefined, error: value.state.error === recoveryError ? '' : value.state.error});
   } catch {
    value.unsubscribe?.(); value.unsubscribe = undefined; value.prepared = undefined;
    emit(value, {ready: false, error: recoveryError});
   }
  })());
 };
 return {
  getSnapshot: agent => entry(agent).state,
  subscribe: (agent, listener) => {const value = entry(agent); value.listeners.add(listener); return () => {value.listeners.delete(listener);};},
  prepare, canSend,
  async edit(agent, draft) {
   const value = entry(agent); emit(value, {draft});
   try {await journalWrite(key(agent), draft);} catch {emit(value, {error: 'Draft could not be saved. Keep this workspace open.'});}
  },
  async addSkill(agent, binding) {
   const value = entry(agent), skills = skillBindingsSchema.parse([...(value.state.skills ?? []), skillBindingSchema.parse(binding)]);
   emit(value, {skills});
   try {await journalWrite(skillDraftKey(agent.threadId), skills);} catch {emit(value, {error: 'Selected skills could not be saved. Keep this workspace open.'}); throw Error('Selected skills could not be saved.');}
  },
  async removeSkill(agent, id) {
   const value = entry(agent), skills = (value.state.skills ?? []).filter(binding => binding.id !== id); emit(value, {skills, ...(!value.pending ? {error: ''} : {})});
   try {await journalWrite(skillDraftKey(agent.threadId), skills);} catch {emit(value, {error: 'Selected skills could not be saved. Keep this workspace open.'}); throw Error('Selected skills could not be saved.');}
  },
  async addExcerpt(agent,excerpt){
   if(ownership(agent)===undefined||excerpt.threadId!==agent.threadId||excerpt.projectId!==agent.projectId)throw Error('The owning composer is unavailable.');
   await changeTerminalExcerpts(agent.threadId,current=>[...current,excerpt]);
   emit(entry(agent),{excerpts:readTerminalExcerpts((await journalReadRecord(excerptDraftKey(agent.threadId)))?.value)});
  },
  async editExcerpt(agent,id,text){await changeTerminalExcerpts(agent.threadId,current=>current.map(e=>e.id===id?editTerminalExcerpt(e,text):e));emit(entry(agent),{excerpts:readTerminalExcerpts((await journalReadRecord(excerptDraftKey(agent.threadId)))?.value)});},
  async removeExcerpt(agent,id){await changeTerminalExcerpts(agent.threadId,current=>current.filter(e=>e.id!==id));emit(entry(agent),{excerpts:readTerminalExcerpts((await journalReadRecord(excerptDraftKey(agent.threadId)))?.value)});},
  async addPaste(agent,paste){
   if(ownership(agent)===undefined)throw Error('The owning composer is unavailable.');
   await changePastedTexts(agent.threadId,current=>[...current,pastedTextSchema.parse(paste)]);
   emit(entry(agent),{pastes:readPastedTexts((await journalReadRecord(pasteDraftKey(agent.threadId)))?.value)});
  },
  async editPaste(agent,id,text){await changePastedTexts(agent.threadId,current=>current.map(p=>p.id===id?pastedTextSchema.parse({...p,text}):p));emit(entry(agent),{pastes:readPastedTexts((await journalReadRecord(pasteDraftKey(agent.threadId)))?.value)});},
  async removePaste(agent,id){await changePastedTexts(agent.threadId,current=>current.filter(p=>p.id!==id));emit(entry(agent),{pastes:readPastedTexts((await journalReadRecord(pasteDraftKey(agent.threadId)))?.value)});},
  async submit(agent, options) {
   const value = entry(agent), submission = options?.submission;
   // A message sent while the agent stops goes out as soon as it has.
   if (value.stop && !value.state.busy) {
    emit(value, {busy: true}); const stopped = await value.stop; emit(value, {busy: false});
    if (!stopped) return;
   }
   if (!canSend(agent) || !value.pending && !(submission?.content ?? value.state.draft).trim() && !(submission?.excerpts??value.state.excerpts)?.length && !(submission?.pastes??value.state.pastes)?.length) return;
   const stopEpoch = value.stopEpoch, owner = ownership(agent);
   const thinkingLevel = options?.thinkingLevel === undefined ? value.state.thinkingLevel : options.thinkingLevel;
   const skills = submission?.skills ?? value.state.skills;
   let excerpts:TerminalExcerpt[];
   try{excerpts=readTerminalExcerpts(submission?.excerpts??value.state.excerpts);if(!value.pending&&excerpts.some(e=>e.threadId!==agent.threadId||e.projectId!==agent.projectId))throw Error('Terminal excerpts belong to another composer.');}
   catch(cause){emit(value,{error:errorMessage(cause, 'Terminal excerpts could not load.')});return;}
   let pastes:PastedText[];
   try{pastes=readPastedTexts(submission?.pastes??value.state.pastes);}catch(cause){emit(value,{error:errorMessage(cause, 'Pasted text drafts could not be read.')});return;}
   let content:string;
   try{content=value.pending?.content??serializeComposerPrompt(submission?.content??value.state.draft,pastes,excerpts);}catch(cause){emit(value,{error:errorMessage(cause, 'Prompt exceeds the limit.')});return;}
   const submittedGeneration = submission ? submission.generation : journalGeneration(key(agent));
   const submittedExcerptGeneration = submission?.excerpts===undefined?journalGeneration(excerptDraftKey(agent.threadId)):submission.excerptGeneration;
   const submittedPasteGeneration = submission?.pastes===undefined?journalGeneration(pasteDraftKey(agent.threadId)):submission.pasteGeneration;
   const chosenModelId = agent.modelId;
   const pending = value.pending ?? {commandId: crypto.randomUUID(), content, ...(submission?.attachmentIds !== undefined ? {attachmentIds: [...submission.attachmentIds]} : {}), ...(options?.requestContextId ? {requestContextId: options.requestContextId} : {}), ...(excerpts.length?{excerpts,excerptGeneration:submittedExcerptGeneration}:{}), ...(pastes.length?{pastes,pasteGeneration:submittedPasteGeneration}:{}), generation: submittedGeneration, ...(chosenModelId ? splitModelKey(chosenModelId) : {modelId: chosenModelId}), ...(thinkingLevel !== undefined ? {thinkingLevel} : {}), ...((skills?.length ?? 0) > 0 ? {skills: skillBindingsSchema.parse(skills)} : {})};
   value.pending = pending; emit(value, {busy: true, error: '', retry: false});
   const sendAbort = new AbortController(); value.sendAbort = sendAbort;
   let sendTimedOut = false;
   const sendTimeout = setTimeout(() => {sendTimedOut = true; sendAbort.abort();}, 120000);
   const sendAborted = new Promise<never>((_, reject) => {if (sendAbort.signal.aborted) reject(new DOMException('canceled', 'AbortError')); else sendAbort.signal.addEventListener('abort', () => reject(new DOMException('canceled', 'AbortError')), {once: true});});
   try {
    // Persist before transport; retries after disconnect/reload keep the same command identity.
    await Promise.race([journalWrite(pendingKey(agent), pending), sendAborted]);
    sendAbort.signal.throwIfAborted();
    if (ownership(agent) !== owner) {emit(value, {retry: true, error: 'The conversation owner changed. Message retained for retry.'}); return;}
    if (value.stopEpoch !== stopEpoch) {emit(value, {retry: true, error: 'Message retained after Stop. Retry when ready.'}); return;}
    // The abort signal is ephemeral transport plumbing: attach it non-enumerably so
    // snapshot comparisons and journals of the send input never see it.
    const input: ParentSend = {threadId: agent.threadId, modelId: pending.modelId === undefined ? chosenModelId && splitModelKey(chosenModelId).modelId : pending.modelId, ...(pending.accountId !== undefined ? {accountId: pending.accountId} : {}), ...(pending.thinkingLevel !== undefined ? {thinkingLevel: pending.thinkingLevel} : {}), content: pending.content, commandId: pending.commandId, ...(pending.attachmentIds !== undefined ? {attachmentIds: pending.attachmentIds} : {}), ...(pending.requestContextId ? {requestContextId: pending.requestContextId} : {}), ...(pending.skills?.length ? {skills: pending.skills.map(binding => binding.ref)} : {}), ...(pending.sourceRefs ? {sourceRefs: pending.sourceRefs} : {}), ...(pending.sendMode ? {sendMode: pending.sendMode} : {})};
    Object.defineProperty(input, 'signal', {value: sendAbort.signal});
    await Promise.race([actions.sendParent(input), sendAborted]);
    await journalCompareAndSwap(key(agent), pending.generation, '');
    await clearAcceptedSkills(skillDraftKey(agent.threadId), pending.skills ?? []);
    await clearAcceptedExcerpts(agent.threadId,pending.excerptGeneration);
    if(pending.pastes?.length)await clearAcceptedPastes(agent.threadId,pending.pastes);
    await journalWrite(pendingKey(agent), null); value.pending = undefined;
    // journal notifications own the draft; never clear text authored during transport.
    const [draft, skills, excerpts, pastes] = await Promise.all([journalReadRecord<string>(key(agent)), journalReadRecord(skillDraftKey(agent.threadId)),journalReadRecord(excerptDraftKey(agent.threadId)),journalReadRecord(pasteDraftKey(agent.threadId))]); emit(value, {draft: draft?.value ?? value.state.draft, skills: readSkillBindings(skills?.value),excerpts:readTerminalExcerpts(excerpts?.value),pastes:readPastedTexts(pastes?.value)});
   } catch (cause) {
    if (sendAbort.signal.aborted) emit(value, {error: sendTimedOut ? 'Send timed out after 2 minutes. Retry this message.' : 'Send canceled. Your draft was kept.', retry: true});
    else {
     // Only an authenticated, explicit precommit rejection can retire this input.
     // Network failures and ambiguous/accepted outcomes retain the exact retry.
     const details = cause instanceof ApiError ? cause.details : undefined;
     const rejected = typeof details === 'object' && details !== null && 'sendAccepted' in details && details.sendAccepted === false;
     if (rejected) {
      try {await journalWrite(pendingKey(agent), null); value.pending = undefined;}
      catch {emit(value, {error: 'The rejected message could not be saved locally. Keep this workspace open.', retry: true}); return;}
     }
     // The browser reports a lost connection as a TypeError with words of its own.
     emit(value, {error: cause instanceof TypeError ? 'Gen V1 could not be reached. Your message is kept.' : errorMessage(cause, 'Delivery is uncertain. Retry this message.'), retry: !rejected, resumeRequired: cause instanceof ApiError && cause.code === 'RESUME_REQUIRED', hookBlock: cause instanceof ApiError && cause.code === 'HOOK_BLOCKED'});
    }
   }
   finally {clearTimeout(sendTimeout); value.sendAbort = undefined; emit(value, {busy: false});}
  },
  clearError(agent) {emit(entry(agent), {error: '', resumeRequired: false, hookBlock: false});},
  cancel(agent) {entry(agent).sendAbort?.abort();},
  async stop(agent) {
   const value = entry(agent);
   if (!agent.working || value.state.stopping || ownership(agent) === undefined) return;
   value.stopEpoch++; emit(value, {stopping: true, error: ''});
   value.stop = (async () => {
    try {await actions.stopParent(agent); return true;} catch (cause) {emit(value, {error: errorMessage(cause, 'Stop failed. Retry Stop.')}); return false;}
    finally {value.stop = undefined; emit(value, {stopping: false});}
   })();
   await value.stop;
  },
  dispose() {for (const value of entries.values()) {value.unsubscribe?.(); value.listeners.clear();}},
 };
}
export function createPersonalAgentComposers(ownership?: (agent: ConversationComposerTarget) => unknown): SharedAgentComposers {
 return createSharedAgentComposers({
  sendParent: async ({threadId, modelId, accountId, thinkingLevel, content, commandId, attachmentIds, skills, requestContextId, sourceRefs, sendMode, signal}) => {
   const target: ConversationComposerTarget = {kind: 'conversation', threadId, modelId, working: false}, owner = ownership?.(target);
   await command('message.send', {content, modelId, ...(accountId !== undefined ? {accountId} : {}), ...(attachmentIds !== undefined ? {attachmentIds} : {}), ...(thinkingLevel !== undefined ? {thinkingLevel} : {}), ...(skills?.length ? {skills} : {}), ...(requestContextId ? {requestContextId} : {}), ...(sourceRefs ? {sourceRefs} : {}), ...(sendMode ? {sendMode} : {})}, threadId, commandId, () => !ownership || owner !== undefined && ownership(target) === owner, signal);
  },
  stopParent: async agent => {
   const owner = ownership?.(agent);
   await command('run.stop', {}, agent.threadId, undefined, () => !ownership || owner !== undefined && ownership(agent) === owner);
  },
  ownership,
 });
}
