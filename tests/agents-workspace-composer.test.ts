import {beforeEach, expect, it, vi} from 'vitest';
import {createSharedAgentComposers} from '../apps/web/src/agents-workspace/composer';
import {ApiError} from '../apps/web/src/api';
const agent = (threadId: string) => ({kind: 'conversation' as const, threadId, projectId: 'p', modelId: 'model', working: true});

const records = vi.hoisted(() => new Map<string, {value: unknown; generation: string}>());
const writes = vi.hoisted(() => ({pause: undefined as Promise<void> | undefined}));
const recovery = vi.hoisted(() => ({error: undefined as Error | undefined, pause: undefined as Promise<void> | undefined, reads: [] as string[], subscriptions: new Set<() => void>()}));
vi.mock('../apps/web/src/journal', () => ({
 journalEntries: async () => [...records].map(([key,record])=>({key,record})),
 journalReadRecord: async (key: string) => {recovery.reads.push(key); if (recovery.pause) await recovery.pause; if (recovery.error) throw recovery.error; return records.get(key);},
 journalWrite: async (key: string, value: unknown) => {if (key.startsWith('agents-pending:') && writes.pause) await writes.pause; const generation = crypto.randomUUID(); records.set(key, {value, generation}); return generation;},
 journalGeneration: (key: string) => records.get(key)?.generation,
 journalSubscribe: () => {const remove = () => {recovery.subscriptions.delete(remove);}; recovery.subscriptions.add(remove); return remove;},
 journalCompareAndSwap: async (key: string, generation: string, value: unknown) => {if (records.get(key)?.generation !== generation) return false; records.set(key, {value, generation: crypto.randomUUID()}); return true;},
}));
beforeEach(() => {records.clear(); writes.pause = undefined; recovery.error = undefined; recovery.pause = undefined; recovery.reads = []; recovery.subscriptions.clear();});
const binding = (id = crypto.randomUUID()): import('../apps/web/src/composer-commands').SkillBinding => ({id, name: 'Selected procedure', source: 'Personal', ref: {version: 1, scope: {kind: 'personal'}, sourceId: 'personal:test', skillId: 'procedure', locator: 'a'.repeat(64), revision: 'b'.repeat(64), digest: 'c'.repeat(64), sourceBinding: 'd'.repeat(64)}});
it('preserves the host prepared request token through an ambiguous send and durable retry', async () => {
 const target = {kind: 'conversation' as const, projectId: 'p', threadId: 'owner', modelId: 'model', working: false};
 const send = vi.fn(async (_input: import('../apps/web/src/agents-workspace/composer').ParentSend): Promise<void> => {throw Error('Connection lost');});
 let owner = createSharedAgentComposers({sendParent: send, stopParent: async () => {}});
 await owner.prepare(target); await owner.edit(target, 'Exact prepared draft'); await owner.submit(target, {requestContextId: 'prepared-1'});
 expect(send.mock.calls[0][0]).toMatchObject({content: 'Exact prepared draft', requestContextId: 'prepared-1'});
 expect(records.get('agents-pending:owner')?.value).toMatchObject({requestContextId: 'prepared-1'});
 owner.dispose(); send.mockImplementation(async () => {});
 owner = createSharedAgentComposers({sendParent: send, stopParent: async () => {}}); await owner.prepare(target); await owner.submit(target, {requestContextId: 'different-preview'});
 expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]); owner.dispose();
});
it('sends the picked account, and repeats a send from an older version without adding one', async () => {
 const account = '13b23643-8c4d-42ac-a5f5-d14823bc4442', target = {kind: 'conversation' as const, threadId: 'owner', modelId: 'openai/sol#' + account, working: false};
 const send = vi.fn(async (_input: import('../apps/web/src/agents-workspace/composer').ParentSend) => {});
 const owner = createSharedAgentComposers({sendParent: send, stopParent: async () => {}});
 await owner.prepare(target); await owner.edit(target, 'New send'); await owner.submit(target); owner.dispose();
 expect(send.mock.calls[0][0]).toMatchObject({modelId: 'openai/sol', accountId: account});
 records.set('agents-pending:owner', {value: {commandId: 'older', content: 'Older send', generation: 'g', modelId: 'openai/sol'}, generation: 'pending'});
 const restored = createSharedAgentComposers({sendParent: send, stopParent: async () => {}}); await restored.prepare(target); await restored.submit(target); restored.dispose();
 expect(send.mock.calls[1][0]).toMatchObject({commandId: 'older', modelId: 'openai/sol'}); expect(send.mock.calls[1][0]).not.toHaveProperty('accountId');
});
it('retries failed recovery once for concurrent views and retains the exact pending send', async () => {
 const target = {kind: 'conversation' as const, threadId: 'owner', modelId: 'current-model', working: false};
 const pending = {commandId: 'retained-command', content: 'Original input', generation: 'original-draft', modelId: 'original-model', thinkingLevel: 'high'};
 records.set('draft:owner', {value: 'Later draft', generation: 'later-draft'});
 records.set('agents-pending:owner', {value: pending, generation: 'pending-record'});
 const send = vi.fn(async (_input: import('../apps/web/src/agents-workspace/composer').ParentSend) => {});
 const owner = createSharedAgentComposers({sendParent: send, stopParent: async () => {}});
 let release = () => {};
 try {
  recovery.error = Error('Temporary storage failure');
  await owner.prepare(target);
  expect(owner.getSnapshot(target)).toMatchObject({ready: false, error: 'Draft recovery failed. Reopen this workspace to retry.'});
  expect(recovery.subscriptions.size).toBe(0);
  expect(records.get('agents-pending:owner')?.value).toEqual(pending);
  recovery.error = undefined; recovery.pause = new Promise<void>(resolve => {release = resolve;});
  const first = owner.prepare(target), subscriptionCount = recovery.subscriptions.size;
  const second = owner.prepare(agent('owner'));
  expect(subscriptionCount).toBeGreaterThan(0);
  expect(recovery.subscriptions.size).toBe(subscriptionCount);
  expect(recovery.reads.filter(key => key === 'draft:owner')).toHaveLength(2);
  release(); await Promise.all([first, second]); recovery.pause = undefined;
  expect(owner.getSnapshot(target)).toMatchObject({ready: true, draft: 'Later draft', retry: true, error: ''});
  await owner.prepare(target);
  expect(recovery.reads.filter(key => key === 'draft:owner')).toHaveLength(2);
  expect(recovery.subscriptions.size).toBe(subscriptionCount);
  await owner.submit(target);
  expect(send).toHaveBeenCalledExactlyOnceWith({threadId: 'owner', modelId: 'original-model', thinkingLevel: 'high', content: 'Original input', commandId: 'retained-command'});
  expect(owner.getSnapshot(target)).toMatchObject({draft: 'Later draft', retry: false});
 } finally {release(); owner.dispose();}
 expect(recovery.subscriptions.size).toBe(0);
});
it('marks a RESUME_REQUIRED rejection for the banner action and clears it with the error', async () => {
 const target = {kind: 'conversation' as const, threadId: 'owner', modelId: 'model', working: false};
 const send = vi.fn(async (_input: import('../apps/web/src/agents-workspace/composer').ParentSend): Promise<void> => {throw new ApiError('RESUME_REQUIRED', 'Resume this thread before sending more work');});
 const owner = createSharedAgentComposers({sendParent: send, stopParent: async () => {}});
 await owner.prepare(target); await owner.edit(target, 'Continue the repair'); await owner.submit(target);
 expect(owner.getSnapshot(target)).toMatchObject({error: 'Resume this thread before sending more work', retry: true, resumeRequired: true});
 owner.clearError(target);
 expect(owner.getSnapshot(target)).toMatchObject({error: '', resumeRequired: false, retry: true});
 send.mockImplementation(async () => {throw Error('Connection lost');}); await owner.submit(target);
 expect(owner.getSnapshot(target)).toMatchObject({error: 'Connection lost', resumeRequired: false});
 send.mockImplementation(async () => {throw new TypeError('Failed to fetch');}); await owner.submit(target);
 expect(owner.getSnapshot(target)).toMatchObject({error: 'Gen V1 could not be reached. Your message is kept.', retry: true}); owner.dispose();
});
it('holds a message sent while the agent stops, and sends it once the stop is done', async () => {
 const target = {kind: 'conversation' as const, threadId: 'stopping', modelId: 'model', working: true};
 let stopped!: () => void, failed!: (cause: Error) => void;
 const send = vi.fn(async () => {}), owner = createSharedAgentComposers({sendParent: send, stopParent: () => new Promise<void>((resolve, reject) => {stopped = resolve; failed = reject;})});
 await owner.prepare(target); await owner.edit(target, 'Do this instead');
 const first = owner.stop(target), sending = owner.submit(target); void owner.submit(target);
 expect(owner.getSnapshot(target)).toMatchObject({stopping: true, busy: true}); expect(send).not.toHaveBeenCalled();
 stopped(); await Promise.all([first, sending]);
 expect(send).toHaveBeenCalledOnce(); expect(owner.getSnapshot(target)).toMatchObject({draft: '', busy: false, stopping: false, error: ''});
 await owner.edit(target, 'And this'); const second = owner.stop(target), kept = owner.submit(target); failed(Error('Stop is unavailable')); await Promise.all([second, kept]);
 expect(send).toHaveBeenCalledOnce(); expect(owner.getSnapshot(target)).toMatchObject({draft: 'And this', busy: false, error: 'Stop is unavailable'}); owner.dispose();
});
it('keeps an unrelated Stop failure reported while recovery is retried', async () => {
 const target = {kind: 'conversation' as const, threadId: 'owner', modelId: 'model', working: true};
 records.set('draft:owner', {value: 'Retained draft', generation: 'draft'});
 const owner = createSharedAgentComposers({sendParent: async () => {}, stopParent: async () => {throw Error('Stop is unavailable');}});
 let release = () => {};
 try {
  recovery.error = Error('Temporary storage failure'); await owner.prepare(target);
  recovery.error = undefined; recovery.pause = new Promise<void>(resolve => {release = resolve;});
  const preparing = owner.prepare(target);
  await owner.stop(target);
  release(); await preparing;
  expect(owner.getSnapshot(target)).toMatchObject({ready: true, draft: 'Retained draft', error: 'Stop is unavailable'});
 } finally {release(); owner.dispose();}
 expect(recovery.subscriptions.size).toBe(0);
});
it('shares and recovers bound skills with the real conversation owner, independent of literal text', async () => {
 const selected = binding(), a = agent('a'), conversation = {kind: 'conversation' as const, threadId: 'a', modelId: 'model', working: false};
 const owner = createSharedAgentComposers({sendParent: async () => {}, stopParent: async () => {}});
 await owner.prepare(a); await owner.addSkill(a, selected); await owner.edit(a, '/skill:unbound');
 expect(owner.getSnapshot(conversation).skills).toEqual([selected]); owner.dispose();
 const restored = createSharedAgentComposers({sendParent: async () => {}, stopParent: async () => {}});
 await restored.prepare(conversation); expect(restored.getSnapshot(a).skills).toEqual([selected]);
 await restored.removeSkill(a, selected.id); expect(restored.getSnapshot(conversation).skills).toEqual([]); restored.dispose();
});
it('pins uncertain-send skill references and removes accepted selections while keeping new selections and later text', async () => {
 const first = binding(), second = binding(), a = agent('a');
 const send = vi.fn(async (_input: import('../apps/web/src/agents-workspace/composer').ParentSend): Promise<void> => {throw Error('Uncertain');});
 const owner = createSharedAgentComposers({sendParent: send, stopParent: async () => {}});
 await owner.prepare(a); await owner.edit(a, 'Original'); await owner.addSkill(a, first); await owner.submit(a);
 expect(send.mock.calls[0][0]).toMatchObject({content: 'Original', skills: [first.ref]});
 await owner.edit(a, 'Later'); await owner.addSkill(a, second); send.mockImplementation(async () => {}); await owner.submit(a);
 expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
 expect(owner.getSnapshot(a)).toMatchObject({draft: 'Later', skills: [second], retry: false}); owner.dispose();
});
it('restores the original bound pending send rather than replacing it from current selections', async () => {
 const a = agent('a'), first = binding(), later = binding();
 const firstOwner = createSharedAgentComposers({sendParent: async () => {throw Error('Disconnected');}, stopParent: async () => {}});
 await firstOwner.prepare(a); await firstOwner.edit(a, 'First'); await firstOwner.addSkill(a, first); await firstOwner.submit(a);
 await firstOwner.removeSkill(a, first.id); await firstOwner.addSkill(a, later); firstOwner.dispose();
 const send = vi.fn(async (_input: import('../apps/web/src/agents-workspace/composer').ParentSend) => {});
 const restored = createSharedAgentComposers({sendParent: send, stopParent: async () => {}}); await restored.prepare(a); await restored.submit(a);
 expect(send.mock.calls[0][0].skills).toEqual([first.ref]); expect(restored.getSnapshot(a).skills).toEqual([later]); restored.dispose();
});
it('uses the text and binding snapshot captured before async new-thread preparation', async () => {
 const a = agent('new-thread'), first = binding(), later = binding(), send = vi.fn(async (_input: import('../apps/web/src/agents-workspace/composer').ParentSend) => {});
 const owner = createSharedAgentComposers({sendParent: send, stopParent: async () => {}});
 await owner.prepare(a); await owner.edit(a, 'Later text'); await owner.addSkill(a, first); await owner.addSkill(a, later);
 await owner.submit(a, {submission: {content: 'Captured text', generation: 'old-generation', skills: [first]}});
 expect(send.mock.calls[0][0]).toMatchObject({content: 'Captured text', skills: [first.ref]});
 expect(owner.getSnapshot(a)).toMatchObject({draft: 'Later text', skills: [later]}); owner.dispose();
});
it('allows removing or reselecting a pin after an explicit host rejection before any send was accepted', async () => {
 const a = agent('a'), selected = binding(), send = vi.fn(async (_input: import('../apps/web/src/agents-workspace/composer').ParentSend): Promise<void> => {throw new ApiError('SKILL_ADMISSION_UNAVAILABLE','Select again',{sendAccepted:false});});
 const owner = createSharedAgentComposers({sendParent: send, stopParent: async () => {}}); await owner.prepare(a); await owner.edit(a,'Keep the draft'); await owner.addSkill(a,selected); await owner.submit(a);
 expect(owner.getSnapshot(a)).toMatchObject({draft:'Keep the draft',skills:[selected],retry:false});
 await owner.removeSkill(a,selected.id);send.mockImplementation(async()=>{});await owner.submit(a);
 expect(send.mock.calls[1][0].skills).toBeUndefined();expect(send.mock.calls[1][0].commandId).not.toBe(send.mock.calls[0][0].commandId);owner.dispose();
});
it('shares an ordinary conversation owner across views', async () => {
 const sends = vi.fn(async (_input: unknown): Promise<void> => {throw Error('Connection lost');});
 const owner = createSharedAgentComposers({sendParent: sends, stopParent: async () => {}});
 const conversation = {kind: 'conversation' as const, threadId: 'a', modelId: 'first-model', working: false};
 const column = agent('a');
 await owner.prepare(conversation); await owner.edit(conversation, 'Original');
 expect(owner.getSnapshot(column)).toBe(owner.getSnapshot(conversation));
 await owner.submit(conversation, {thinkingLevel: 'high'});
 const first = sends.mock.calls[0][0];
 expect(first).toMatchObject({threadId: 'a', modelId: 'first-model', thinkingLevel: 'high', content: 'Original'});
 await owner.edit(column, 'Later edit'); sends.mockImplementation(async () => {});
 await owner.submit({...column, modelId: 'changed-model'});
 expect(sends.mock.calls[1][0]).toEqual(first);
 expect(owner.getSnapshot(conversation).draft).toBe('Later edit'); owner.dispose();
});
it('shares one draft and pending send, retains later text and reuses an uncertain command id', async () => {
 let resolve!: () => void; const send = vi.fn(async (_input: import('../apps/web/src/agents-workspace/composer').ParentSend): Promise<void> => {await new Promise<void>(r => {resolve = r;}); throw Error('Connection lost');});
 const owner = createSharedAgentComposers({sendParent: send, stopParent: async () => {}}), a = agent('a');
 await owner.prepare(a); await owner.edit(a, 'First'); const sending = owner.submit(a); await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
 await owner.submit(a); expect(send).toHaveBeenCalledTimes(1); await owner.edit(a, 'Later'); resolve(); await sending;
 expect(owner.getSnapshot(a).draft).toBe('Later'); expect(owner.getSnapshot(a).error).toContain('Connection lost');
 send.mockImplementation(async () => {}); await owner.submit(a);
 expect(send.mock.calls[0][0].commandId).toBe(send.mock.calls[1][0].commandId);
 expect(send.mock.calls[1][0].content).toBe('First'); expect(owner.getSnapshot(a).draft).toBe('Later'); owner.dispose();
});
it('Stop prevents a not-yet-dispatched parent send', async () => {
 let release!: () => void, finishStop!: () => void; const send = vi.fn(async () => {});
 const owner = createSharedAgentComposers({sendParent: send, stopParent: () => new Promise<void>(resolve => {finishStop = resolve;})});
 const parent = agent('parent');
 await owner.prepare(parent); await owner.edit(parent, 'Saved before Stop');
 writes.pause = new Promise<void>(resolve => {release = resolve;}); const sending = owner.submit(parent); const stopping = owner.stop(parent);
 expect(owner.canSend(parent)).toBe(false); finishStop(); await stopping; release(); await sending;
 expect(send).not.toHaveBeenCalled(); expect(owner.getSnapshot(parent).draft).toBe('Saved before Stop'); owner.dispose();
});
it('captures journaled reasoning before a column sends and retains it on retry', async () => {
 records.set('thinking:parent', {value: 'high', generation: 'reasoning-1'});
 const send = vi.fn(async (_input: unknown): Promise<void> => {throw Error('Uncertain delivery');});
 const owner = createSharedAgentComposers({sendParent: send, stopParent: async () => {}}), parent = agent('parent');
 await owner.prepare(parent); await owner.edit(parent, 'Use the chosen reasoning'); await owner.submit(parent);
 expect(send).toHaveBeenCalledWith(expect.objectContaining({thinkingLevel: 'high'}));
 const command = send.mock.calls[0][0]; records.set('thinking:parent', {value: 'low', generation: 'reasoning-2'});
 await owner.submit(parent); expect(send.mock.calls[1][0]).toEqual(command); owner.dispose();
});

it('fences detached and pending owners, including stale send callbacks released after journal persistence', async () => {
 let ownership: number | undefined = 1, release!: () => void;
 const send = vi.fn(async () => {}), stop = vi.fn(async () => {});
 const owner = createSharedAgentComposers({sendParent: send, stopParent: stop, ownership: () => ownership}), parent = agent('parent');
 await owner.prepare(parent); await owner.edit(parent, 'Retain for the owning window');
 ownership = undefined; await owner.submit(parent); await owner.stop(parent);
 expect(send).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(owner.canSend(parent)).toBe(false);
 ownership = 2; writes.pause = new Promise<void>(resolve => {release = resolve;}); const sending = owner.submit(parent);
 ownership = undefined; release(); await sending; expect(send).not.toHaveBeenCalled();
 expect(owner.getSnapshot(parent)).toMatchObject({draft: 'Retain for the owning window', retry: true});
 ownership = 3; writes.pause = undefined; await owner.submit(parent); expect(send).toHaveBeenCalledTimes(1); owner.dispose();
});

it('fences an ownership roundtrip even when the original window becomes editable again before dispatch', async () => {
 let ownership = 1, release!: () => void;
 const send = vi.fn(async () => {}), owner = createSharedAgentComposers({sendParent: send, stopParent: async () => {}, ownership: () => ownership}), parent = agent('parent');
 await owner.prepare(parent); await owner.edit(parent, 'Do not dispatch a stale action');
 writes.pause = new Promise<void>(resolve => {release = resolve;}); const sending = owner.submit(parent);
 ownership = 3; release(); await sending; expect(send).not.toHaveBeenCalled(); expect(owner.getSnapshot(parent).retry).toBe(true); owner.dispose();
});

it('retains a newer excerpt generation after A to B to A during an uncertain send and retry',async()=>{
 const target={kind:'conversation' as const,threadId:'owner',projectId:'p',modelId:'model',working:false};
 const {captureTerminalExcerpt,excerptDraftKey}=await import('../apps/web/src/terminal-excerpts');
 const excerpt=captureTerminalExcerpt({threadId:'owner',projectId:'p',terminalId:'terminal',selection:'A'});
 const send=vi.fn(async(_input:import('../apps/web/src/agents-workspace/composer').ParentSend):Promise<void>=>{throw Error('Uncertain');});
 const owner=createSharedAgentComposers({sendParent:send,stopParent:async()=>{}});
 try{
  await owner.prepare(target);await owner.addExcerpt(target,excerpt);const sentGeneration=records.get(excerptDraftKey('owner'))?.generation;
  await owner.submit(target);expect(owner.getSnapshot(target).retry).toBe(true);
  await owner.editExcerpt(target,excerpt.id,'B');await owner.editExcerpt(target,excerpt.id,'A');const newerGeneration=records.get(excerptDraftKey('owner'))?.generation;
  expect(newerGeneration).not.toBe(sentGeneration);send.mockImplementation(async()=>{});await owner.submit(target);
  expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);expect(owner.getSnapshot(target).excerpts).toEqual([excerpt]);expect(records.get(excerptDraftKey('owner'))?.generation).toBe(newerGeneration);
 }finally{owner.dispose();}
});
it('retains legacy pending excerpts when their accepted generation is unknown',async()=>{
 const target={kind:'conversation' as const,threadId:'owner',projectId:'p',modelId:'model',working:false};
 const {captureTerminalExcerpt,excerptDraftKey}=await import('../apps/web/src/terminal-excerpts'),excerpt=captureTerminalExcerpt({threadId:'owner',projectId:'p',terminalId:'terminal',selection:'A'});
 records.set(excerptDraftKey('owner'),{value:[excerpt],generation:'newer'});records.set('agents-pending:owner',{value:{commandId:'legacy-send',content:'Frozen A',excerpts:[excerpt]},generation:'pending'});
 const owner=createSharedAgentComposers({sendParent:async()=>{},stopParent:async()=>{}});
 try{await owner.prepare(target);await owner.submit(target);expect(owner.getSnapshot(target).excerpts).toEqual([excerpt]);expect(records.get(excerptDraftKey('owner'))?.generation).toBe('newer');}finally{owner.dispose();}
});
