import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../packages/storage/store.ts";
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });
function setup() { const dir = mkdtempSync(join(tmpdir(), "harness-store-")); const store = new Store(dir); cleanups.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }); }); return store; }
describe("durable command storage", () => {
  it('closes the newly opened database when schema initialization fails', () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-store-init-"));
    const incomplete = new DatabaseSync(join(dir, "harness.sqlite"));
    incomplete.exec("CREATE TABLE entities (kind TEXT)");
    incomplete.close();
    const close = vi.spyOn(DatabaseSync.prototype, "close"), exec = vi.spyOn(DatabaseSync.prototype, "exec");
    try {
      expect(() => new Store(dir)).toThrow(/thread_id/);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      const connection = exec.mock.contexts[0] as DatabaseSync | undefined;
      if (connection?.isOpen) connection.close();
      exec.mockRestore(); close.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('omits archived thread bodies from global snapshots while retaining them for restore',()=>{
    const store=setup(),large='x'.repeat(1024*1024);
    store.internal('fixture.archived',null,()=>{
      store.put('thread','old',null,{id:'old',title:'Archived task',status:'ready',runId:null});store.put('archivedThread','old',null,true);
      store.put('message','old-message','old',{id:'old-message',threadId:'old',content:large});
      for(const kind of ['artifact','request','userState','data','operation','resource','taskMemory'])store.put(kind,'old-'+kind,'old',{id:'old-'+kind,threadId:'old',bindings:{},basis:[],revision:1,value:'Archived private body',values:{note:'Archived private body'}});
      store.put('usage','old','old',{id:'old',value:{inputTokens:123}});
    });
    const archived=store.snapshot();expect(archived.threads).toEqual([]);expect(archived.archivedThreads?.map(thread=>thread.id)).toEqual(['old']);
    for(const values of [archived.messages,archived.artifacts,archived.requests,archived.userStates,archived.data,archived.operations,archived.resources,archived.memory])expect(values).toEqual([]);
    expect(archived.usage).toEqual({});expect(JSON.stringify(archived).length).toBeLessThan(4096);
    expect(store.get<{content:string}>('message','old-message')?.content).toBe(large);
    store.internal('fixture.restore',null,()=>store.remove('archivedThread','old'));
    const restored=store.snapshot();expect(restored.messages).toMatchObject([{id:'old-message',content:large}]);expect(restored.artifacts).toHaveLength(1);expect(restored.data).toHaveLength(1);expect(restored.usage).toEqual({old:{inputTokens:123}});
  });
  it('retains global entities and a visible child when its parent is archived',()=>{
    const store=setup();store.internal('fixture.child',null,()=>{
      store.put('thread','parent',null,{id:'parent',title:'Parent',status:'ready',runId:null});store.put('archivedThread','parent',null,true);
      store.put('thread','child',null,{id:'child',sideParentId:'parent',title:'Child',status:'ready',runId:null});
      store.put('message','child-message','child',{id:'child-message',threadId:'child',content:'Keep visible child'});
      store.put('data','global',null,{id:'global',revision:1,value:'Global data'});store.put('taskMemory','global-memory',null,{id:'global-memory',note:'Global note'});
      store.put('artifact','child-artifact','child',{id:'child-artifact',bindings:{source:{mode:'snapshot',ref:{id:'parent-source',revision:1}}}});
      store.put('data','parent-source','parent',{id:'parent-source',revision:2,value:'Unreferenced archived current value'});store.put('dataVersion','parent-source@1','parent',{id:'parent-source',revision:1,value:'Explicitly pinned child source'});
    });
    const snapshot=store.snapshot();expect(snapshot.threads.map(thread=>thread.id)).toEqual(['child']);expect(snapshot.messages).toMatchObject([{id:'child-message'}]);expect(snapshot.data).toEqual([{id:'global',revision:1,value:'Global data'},{id:'parent-source',revision:1,value:'Explicitly pinned child source'}]);expect(snapshot.memory).toMatchObject([{id:'global-memory'}]);
  });
  it('keeps snapshot query counts constant as threads grow while preserving archived content and pinned versions', () => {
    const store = setup();
    const thread = (id: string) => ({ id, title: id, status: 'ready', runId: null });
    store.internal('fixture', null, () => {
      store.put('thread', 'visible', null, thread('visible')); store.put('thread', 'archived', null, thread('archived'));
      store.put('archivedThread', 'archived', null, true); store.put('archivedThread', 'visible', null, false);
      store.put('message', 'retained', 'archived', { id: 'retained', content: 'Keep archived history' });
      store.put('artifact', 'artifact', 'visible', { bindings: { source: { mode: 'snapshot', ref: { id: 'source', revision: 1 } } } });
      store.put('data', 'source', 'visible', { id: 'source', revision: 2, value: 'current' });
      store.put('dataVersion', 'source@1', 'visible', { id: 'source', revision: 1, value: 'pinned' });
    });
    const queries = vi.spyOn(store.db, 'prepare');
    const first = store.snapshot(), count = queries.mock.calls.length;
    store.internal('more-threads', null, () => { for (let n = 0; n < 100; n++) store.put('thread', `thread-${n}`, null, thread(`thread-${n}`)); });
    queries.mockClear(); const next = store.snapshot();
    expect(queries.mock.calls.length).toBe(count); expect(count).toBeLessThanOrEqual(20);
    expect(first.threads.map(item => item.id)).toEqual(['visible']); expect(first.archivedThreads?.map(item => item.id)).toEqual(['archived']);
    expect(next.threads).toHaveLength(101); expect(next.messages).toEqual(first.messages);
    expect(next.data).toEqual(first.data); expect(next.data.map(item => item.value)).toEqual(['current', 'pinned']);
    queries.mockRestore();
  });
  it('keeps snapshot query counts constant as usage rows grow', () => {
    const store = setup();
    const seed = (n: number) => {
      store.put('thread', `t-${n}`, `t-${n}`, { id: `t-${n}`, title: `t-${n}`, status: 'ready', runId: null, modelId: 'model-1', accountId: 'acct' });
      store.put('usage', `t-${n}`, `t-${n}`, { id: `t-${n}`, value: { inputTokens: n } });
    };
    store.internal('fixture.usage', null, () => { for (let n = 0; n < 30; n++) seed(n); });
    const queries = vi.spyOn(store.db, 'prepare');
    store.snapshot(); const count = queries.mock.calls.length;
    store.internal('more-usage', null, () => { for (let n = 30; n < 130; n++) seed(n); });
    queries.mockClear(); const snapshot = store.snapshot();
    expect(queries.mock.calls.length).toBe(count);
    expect(Object.keys(snapshot.usage)).toHaveLength(130);
    expect(snapshot.usage['t-3']).toMatchObject({ inputTokens: 3 });
    queries.mockRestore();
  });
  it("commits internal state and events atomically without creating retry receipts", () => {
    const store=setup(),seen:unknown[]=[];
    store.subscribe(event=>seen.push({event,value:store.get("sample","internal")}));
    store.internal("runtime.progress",null,()=>{store.put("sample","internal",null,{value:1});return {progress:1};});
    expect(store.eventsAfter(0)).toHaveLength(1);expect(seen).toMatchObject([{event:{type:"runtime.progress"},value:{value:1}}]);
    expect(store.db.prepare("SELECT count(*) AS n FROM receipts").get()).toEqual({n:0});
    expect(()=>store.internal("runtime.failed",null,()=>{store.put("sample","internal",null,{value:2});throw new Error("rollback");})).toThrow("rollback");
    expect(store.get("sample","internal")).toEqual({value:1});expect(store.eventsAfter(0)).toHaveLength(1);
  });
  it("deduplicates identical commands and rejects changed content under an existing ID", () => {
    const store = setup(); let calls = 0;
    const command = { id: "same", type: "test", payload: { value: 1 } };
    const first = store.command(command, () => { calls++; store.put("sample", "one", null, { value: 1 }); return "accepted"; });
    expect(store.command(command, () => { calls++; return "duplicate"; })).toEqual(first);
    expect(calls).toBe(1); expect(store.eventsAfter(0)).toHaveLength(1);
    expect(() => store.command({ ...command, payload: { value: 2 } }, () => null)).toThrow(/reused/i);
  });
  it("delivers reentrant committed events in sequence order to every subscriber", () => {
    const store = setup(), seenA: { seq: number; type: string }[] = [], seenB: { seq: number; type: string }[] = [];
    const delivery: string[] = [];
    let innerReceipt: ReturnType<Store['command']> | undefined;
    store.subscribe(event => {
      seenA.push({ seq: event.seq, type: event.type }); delivery.push(`A:${event.seq}`);
      if (event.type === 'outer') {
        innerReceipt = store.command({ id: 'inner', type: 'inner', payload: {} }, () => 'inner result');
        delivery.push(`receipt:${innerReceipt.eventSeq}`);
      }
    });
    store.subscribe(event => { seenB.push({ seq: event.seq, type: event.type }); delivery.push(`B:${event.seq}`); });

    const outerReceipt = store.command({ id: 'outer', type: 'outer', payload: {} }, () => 'outer result');
    delivery.push('returned');

    const expected = [{ seq: 1, type: 'outer' }, { seq: 2, type: 'inner' }];
    expect(seenB).toEqual(expected); expect(seenA).toEqual(expected);
    expect(innerReceipt).toEqual({ commandId: 'inner', eventSeq: 2, result: 'inner result' });
    expect(outerReceipt).toEqual({ commandId: 'outer', eventSeq: 1, result: 'outer result' });
    expect(delivery).toEqual(['A:1', 'receipt:2', 'B:1', 'A:2', 'B:2', 'returned']);
  });
  it("continues FIFO delivery after a subscriber commits and throws", () => {
    const store = setup(), seenA: number[] = [], seenB: number[] = [], seenC: number[] = [];
    const innerCommand = { id: 'inner', type: 'inner', payload: {} };
    let failure: unknown, innerReceipt: ReturnType<Store['command']> | undefined, replay: ReturnType<Store['command']> | undefined, replayApplied = false;
    store.subscribe(event => {
      seenA.push(event.seq);
      if (event.type !== 'outer') return;
      try {
        store.internal('failed', null, () => {
          store.put('sample', 'rolled-back', null, { value: 'discarded' });
          store.internal('nested', null, () => 'must not commit');
        });
      } catch (error) { failure = error; }
      innerReceipt = store.command(innerCommand, () => { store.put('sample', 'inner', null, { value: 'inner' }); return 'inner result'; });
      replay = store.command(innerCommand, () => { replayApplied = true; return 'must not apply'; });
      throw new Error('subscriber failure');
    });
    store.subscribe(event => seenB.push(event.seq));
    store.subscribe(event => seenC.push(event.seq));

    const outerReceipt = store.command({ id: 'outer', type: 'outer', payload: {} }, () => {
      store.put('sample', 'outer', null, { value: 'outer' }); return 'outer result';
    });

    expect(seenB).toEqual([1, 2]); expect(seenC).toEqual([1, 2]); expect(seenA).toEqual([1, 2]);
    expect(failure).toBeInstanceOf(Error); expect((failure as Error).message).toBe('Nested command transaction');
    expect(store.get('sample', 'rolled-back')).toBeNull();
    expect(store.get('sample', 'outer')).toEqual({ value: 'outer' }); expect(store.get('sample', 'inner')).toEqual({ value: 'inner' });
    expect(store.eventsAfter(0).map(event => ({ seq: event.seq, type: event.type }))).toEqual([{ seq: 1, type: 'outer' }, { seq: 2, type: 'inner' }]);
    expect(outerReceipt).toEqual({ commandId: 'outer', eventSeq: 1, result: 'outer result' });
    expect(innerReceipt).toEqual({ commandId: 'inner', eventSeq: 2, result: 'inner result' });
    expect(replay).toEqual(innerReceipt); expect(replayApplied).toBe(false);
    expect(store.receipt({ id: 'outer', type: 'outer', payload: {} })).toEqual(outerReceipt);
    expect(store.receipt(innerCommand)).toEqual(innerReceipt);

    expect(store.internal('later', null, () => 'later result')).toBe('later result');
    expect(seenA).toEqual([1, 2, 3]); expect(seenB).toEqual([1, 2, 3]); expect(seenC).toEqual([1, 2, 3]);
    expect(store.eventsAfter(0).map(event => event.type)).toEqual(['outer', 'inner', 'later']);
  });
  it("observes the rejected promise when apply returns one and commit throws", async () => {
    const store = setup(), unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      let rejectApply!: (error: Error) => void;
      const pending = new Promise<never>((_, reject) => { rejectApply = reject; });
      expect(() => store.internal("runtime.async", null, () => pending)).toThrow("Async work cannot run in a SQLite transaction");
      rejectApply(new Error("late rejection"));
      // Negative causal settlement: the rejection is test-controlled and Node surfaces unhandledRejection within the following macrotask turn, so draining past a macrotask boundary is the exact settle point.
      await new Promise(resolve => setImmediate(resolve));await new Promise(resolve => setImmediate(resolve));
      expect(unhandled).toEqual([]); expect(store.eventsAfter(0)).toEqual([]);
    } finally { process.off("unhandledRejection", onUnhandled); }
  });
  it("rolls back projection and event together on failure", () => {
    const store = setup();
    expect(() => store.command({ id: "bad", type: "test", payload: {} }, () => { store.put("sample", "one", null, { value: 1 }); throw new Error("rollback"); })).toThrow("rollback");
    expect(store.get("sample", "one")).toBeNull(); expect(store.eventsAfter(0)).toEqual([]);
  });
  it("persists monotonic committed event sequences across reopening", () => {
    const store = setup();
    for (const id of ["a", "b"]) store.command({ id, type: "test", payload: {} }, () => id);
    expect(store.eventsAfter(0).map(e => e.seq)).toEqual([1, 2]);
    const seen: number[] = []; store.subscribe(e => seen.push(e.seq));
    store.command({ id: "c", type: "test", payload: {} }, () => null);
    expect(seen).toEqual([3]);
  });
});

describe('bounded transcript paging', () => {
  it('decodes only retained snapshot message bodies and keeps their global insertion order', () => {
    const store = setup(), expected: string[] = [];
    store.internal('fixture.snapshot-messages', null, () => {
      store.put('archivedThread', 'archived', null, true);
      for (let i = 0; i < 700; i++) {
        for (const threadId of ['a', 'b', 'archived']) {
          const id = threadId + '-' + i;
          if (threadId === 'b' && i % 10) continue;
          store.put('message', id, threadId, { id, threadId, content: 'sample snapshot text' });
          if ((threadId === 'a' && i >= 400) || threadId === 'b') expected.push(id);
        }
      }
    });
    const decode = vi.spyOn(JSON, 'parse');
    let snapshot!: ReturnType<Store['snapshot']>;
    let decodedMessages = 0;
    try {
      snapshot = store.snapshot();
      decodedMessages = decode.mock.calls.filter(([text]) => String(text).includes('sample snapshot text')).length;
    } finally { decode.mockRestore(); }
    expect(snapshot.messages.map(message => message.id)).toEqual(expected);
    expect(snapshot.messagesTruncated).toEqual({ a: 400 });
    expect(decodedMessages).toBe(expected.length);
    expect(store.messagesFor('a', expected.find(id => id.startsWith('a-')), 1).messages[0]?.id).toBe('a-399');
  });

  it('decodes only the requested page while preserving insertion order and older counts', () => {
    const store = setup();
    store.internal('fixture.messages', null, () => {
      for (let i = 0; i < 600; i++) {
        store.put('message', 'a-' + (600 - i), 'a', { id: 'a-' + (600 - i), threadId: 'a', content: 'sample ' + i });
        if (i % 100 === 0) store.put('message', 'b-' + i, 'b', { id: 'b-' + i, threadId: 'b', content: 'other' });
      }
    });
    const decode = vi.spyOn(JSON, 'parse');
    try {
      const tail = store.messagesFor('a', undefined, 2);
      const older = store.messagesFor('a', 'a-3', 2);
      const first = store.messagesFor('a', 'a-600', 2);
      expect(decode).toHaveBeenCalledTimes(4);
      expect(tail.messages.map(m => m.id)).toEqual(['a-2', 'a-1']);
      expect(tail.truncated).toBe(598);
      expect(older.messages.map(m => m.id)).toEqual(['a-5', 'a-4']);
      expect(older.truncated).toBe(595);
      expect(first).toEqual({ messages: [], truncated: 0 });
      expect(() => store.messagesFor('a', 'b-0')).toThrow('Unknown message cursor');
      expect(store.messagesFor('missing')).toEqual({ messages: [], truncated: 0 });
    } finally { decode.mockRestore(); }
  });

  it('reconciles a failed retention batch without masking the original failure', () => {
    const store = setup();
    for (let i = 0; i < 8; i++) store.internal('fixture.event', null, () => i);
    const connection = store.db, exec = connection.exec.bind(connection);
    const cause = new Error('injected retention batch commit failure');
    let commits = 0, failRollback = true;
    const injection = vi.spyOn(connection, 'exec').mockImplementation(sql => {
      if (sql === 'COMMIT' && ++commits === 2) throw cause;
      if (sql === 'ROLLBACK' && failRollback) throw new Error('injected rollback failure');
      return exec(sql);
    });
    try {
      let failure: unknown;
      try { store.retentionSweep({ keepEvents: 2, batchSize: 2 }); } catch (error) { failure = error; }
      expect(failure).toBe(cause);
      expect(connection.isTransaction).toBe(true);
      expect(() => store.eventsAfter(0)).toThrow(expect.objectContaining({ code: 'STORE_INCONSISTENT' }));
      failRollback = false;
      expect(store.eventsAfter(0).map(event => event.seq)).toEqual([3, 4, 5, 6, 7, 8]);
      expect(connection.isTransaction).toBe(false);
      expect(store.retentionSweep({ keepEvents: 2, batchSize: 2 }).removedEvents).toBe(4);
      expect(store.eventsAfter(0).map(event => event.seq)).toEqual([7, 8, 9]);
    } finally {
      injection.mockRestore();
      if (connection.isTransaction) exec('ROLLBACK');
    }
  });

  it('sweeps event history above durable watermarks, keeps live receipts, and records an audit event', () => {
    const store = setup();
    const commands = Array.from({ length: 20 }, (_, i) => store.command({ id: `sweep-command-${i}`, type: 'fixture.command', payload: { i } }, () => ({ i })));
    // The durable consumer: a plan extension replays only seq > watermark.
    store.internal('fixture.watermark', null, () => {
      store.put('planExtension', 'plan-a', null, { reportWatermark: commands[7].eventSeq });
      store.put('workspaceAction', commands[2].commandId, null, { command: { id: commands[2].commandId, type: 'fixture.command', payload: {} } });
    });
    const result = store.retentionSweep({ keepEvents: 10, batchSize: 7 });
    const floor = commands[7].eventSeq; // min(head-keep, watermark): the watermark retains more.
    expect(result.floor).toBe(floor);
    expect(result.removedEvents).toBe(floor);
    expect(store.retentionFloor()).toBe(floor + 1);
    expect(store.eventsAfter(floor).map(event => event.seq)).toEqual([...Array(store.sequence - floor).keys()].map(n => n + floor + 1));
    // The swept audit event is itself retained history.
    expect(store.eventsAfter(0).at(-1)).toMatchObject({ type: 'store.retention.swept', payload: { result: { floor, removedEvents: result.removedEvents } } });
    // Receipts below the floor expire to tombstones except the one a live
    // workspaceAction still references: 20 rows stay (12 intact incl. the pin),
    // the 7 expired keep id+hash+eventSeq and drop their result.
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM receipts").get()).toMatchObject({ n: 20 });
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM receipts WHERE json_extract(body,'$.expired')=1").get()).toMatchObject({ n: 7 });
    // A pinned receipt still short-circuits its command; so does a retained one.
    expect(store.command({ id: commands[2].commandId, type: 'fixture.command', payload: { i: 2 } }, () => { throw new Error('kept receipt must short-circuit'); })).toEqual(commands[2]);
    expect(store.command({ id: commands[19].commandId, type: 'fixture.command', payload: { i: 19 } }, () => { throw new Error('kept receipt must short-circuit'); })).toEqual(commands[19]);
    // An expired command replay never re-applies: same content dedupes to the
    // tombstone, and a reused ID with different content still fails closed.
    expect(store.command({ id: commands[0].commandId, type: 'fixture.command', payload: { i: 0 } }, () => { throw new Error('expired receipt must short-circuit'); })).toEqual({ commandId: commands[0].commandId, eventSeq: commands[0].eventSeq, result: null, expired: true });
    expect(() => store.command({ id: commands[0].commandId, type: 'fixture.command', payload: { i: 99 } }, () => { throw new Error('unreachable'); })).toThrow(expect.objectContaining({ code: 'DUPLICATE_COMMAND' }));
    // A stale sweep is a no-op below the keep window and inside a transaction it is rejected.
    expect(store.retentionSweep({ keepEvents: store.sequence }).removedEvents).toBe(0);
    expect(() => store.internal('fixture.nested', null, () => store.retentionSweep())).toThrow(expect.objectContaining({ code: 'TRANSACTION_OPEN' }));
    // Resumable: bounded batches leave committed progress the next call resumes from.
    store.internal('fixture.watermark2', null, () => store.put('planExtension', 'plan-a', null, { reportWatermark: store.sequence }));
    const partial = store.retentionSweep({ keepEvents: 1, batchSize: 3, maxBatches: 2 });
    expect(partial.batches).toBe(2); expect(partial.removedEvents).toBe(6);
    store.retentionSweep({ keepEvents: 1, batchSize: 50 });
    const tail = store.eventsAfter(0).map(event => event.seq);
    expect(tail.filter(seq => seq <= 22)).toEqual([]); // everything at or below the watermark is gone
    expect(tail.length).toBe(3); // kept head event + the two sweep audit events
    expect(store.retentionFloor()).toBe(tail[0]);
  });
});

describe('durable JSON corruption boundaries', () => {
  const invalid = expect.objectContaining({ code: 'STORE_INVALID' });

  it('fails controlled rather than leaking JSON parse errors for entities, events, and receipts', () => {
    const store = setup();
    store.internal('fixture.entity', null, () => store.put('sample', 'corrupt', null, { value: 1 }));
    store.db.prepare('UPDATE entities SET body=? WHERE kind=? AND id=?').run('{malformed', 'sample', 'corrupt');
    expect(() => store.get('sample', 'corrupt')).toThrow(invalid);
    expect(() => store.all('sample')).toThrow(invalid);

    const isolated = setup();
    isolated.internal('fixture.event', null, () => 'event');
    isolated.db.prepare('UPDATE events SET payload=? WHERE seq=?').run('{malformed', 1);
    expect(() => isolated.eventsAfter(0)).toThrow(invalid);

    const commanded = setup(), command = { id: 'command', type: 'test', payload: {} };
    commanded.command(command, () => 'result');
    commanded.db.prepare('UPDATE receipts SET body=? WHERE id=?').run('{malformed', 'command');
    expect(() => commanded.receipt(command)).toThrow(invalid);
  });

  it('keeps malformed unrelated compaction rows isolated but fails exact-thread authority rows controlled', () => {
    const store = setup();
    store.internal('fixture.thread', 'thread', () => store.put('thread', 'thread', 'thread', { id: 'thread', status: 'ready', runId: null, modelId: 'model', accountId: null }));
    store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('compactionAttempt', 'unrelated', 'other', '{malformed');
    expect(store.compactionProjection('thread')).toBeUndefined();
    store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('compactionAttempt', 'exact', 'thread', '{malformed');
    expect(() => store.compactionProjection('thread')).toThrow(invalid);
  });

  it('isolates orphaned malformed compaction usage but rejects usage linked to an admission record', () => {
    const store = setup();
    store.internal('fixture.thread', 'thread', () => store.put('thread', 'thread', 'thread', { id: 'thread', status: 'ready', runId: null, modelId: 'model', accountId: null }));
    store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('compactionUsage', 'orphan', 'thread', '{malformed');
    expect(store.compactionProjection('thread')).toBeUndefined();
    store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('compactionAttempt', 'candidate', 'thread', '{}');
    store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('compactionUsage', 'candidate', 'thread', '{malformed');
    expect(() => store.compactionProjection('thread')).toThrow(invalid);
  });

  it.each(['planExtension', 'workspaceAction', 'workspaceActionOutcome', 'intakeApprovalClaim'])('fails retention maintenance controlled for malformed %s JSON', kind => {
    const store = setup();
    store.internal('fixture.events', null, () => 'one');
    store.internal('fixture.events', null, () => 'two');
    store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run(kind, 'corrupt', null, '{malformed');
    expect(() => store.retentionSweep({ keepEvents: 1, maxBatches: 1 })).toThrow(invalid);
  });

  it('fails retention maintenance controlled for malformed receipt JSON', () => {
    const store = setup(), command = { id: 'command', type: 'test', payload: {} };
    store.command(command, () => 'one');
    store.internal('fixture.events', null, () => 'two');
    store.db.prepare('UPDATE receipts SET body=? WHERE id=?').run('{malformed', 'command');
    expect(() => store.retentionSweep({ keepEvents: 1, maxBatches: 1 })).toThrow(invalid);
  });

  it('replaces legacy unguarded wakeup indexes without reindexing guarded ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-store-legacy-index-'));
    const seed = new DatabaseSync(join(dir, 'harness.sqlite'));
    seed.exec(`CREATE TABLE entities (kind TEXT NOT NULL, id TEXT NOT NULL, thread_id TEXT, body TEXT NOT NULL, PRIMARY KEY(kind,id));
      CREATE INDEX wakeup_expired_claims ON entities(json_extract(body,'$.leaseExpiresAtMs')) WHERE kind='backgroundOccurrence' AND json_extract(body,'$.state')='CLAIMED';
      CREATE INDEX wakeup_backfill_turn ON entities(json_extract(body,'$.turn')) WHERE kind='backgroundOccurrenceBackfill'`);
    seed.close();
    const store = new Store(dir);
    cleanups.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
    const indexes = store.db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name IN ('wakeup_expired_claims','wakeup_backfill_turn')").all() as { sql: string }[];
    expect(indexes).toHaveLength(2);
    expect(indexes.every(index => index.sql.includes('json_valid'))).toBe(true);
  });

  it('builds guarded wakeup indexes over pre-existing malformed durable rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-store-corrupt-index-'));
    const seed = new DatabaseSync(join(dir, 'harness.sqlite'));
    seed.exec('CREATE TABLE entities (kind TEXT NOT NULL, id TEXT NOT NULL, thread_id TEXT, body TEXT NOT NULL, PRIMARY KEY(kind,id))');
    seed.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('backgroundOccurrence', 'corrupt', 'thread', '{malformed');
    seed.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('backgroundOccurrenceBackfill', 'corrupt', 'thread', '{malformed');
    seed.prepare('INSERT INTO entities(kind,id,body) VALUES(?,?,?)').run('backgroundWakeup', 'malformed', '{malformed');
    seed.prepare('INSERT INTO entities(kind,id,body) VALUES(?,?,?)').run('backgroundWakeup', 'legacy-due', JSON.stringify({state:'PENDING',paused:false,nextDueAtMs:10,trigger:{kind:'AT_UTC'}}));
    seed.close();
    const store = new Store(dir);
    cleanups.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
    const indexes = store.db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name IN ('wakeup_expired_claims','wakeup_backfill_turn','wakeup_due','wakeup_invalid_json')").all() as { sql: string }[];
    expect(indexes).toHaveLength(4);
    expect(store.db.prepare("SELECT id,body FROM entities WHERE kind='backgroundWakeup' ORDER BY id").all()).toEqual([
      {id:'legacy-due',body:JSON.stringify({state:'PENDING',paused:false,nextDueAtMs:10,trigger:{kind:'AT_UTC'}})},
      {id:'malformed',body:'{malformed'},
    ]);
    expect(store.activeScheduleCount()).toBe(0);
    const version = store.db.prepare('PRAGMA schema_version').get();
    const reopened = new Store(dir);
    try { expect(reopened.db.prepare('PRAGMA schema_version').get()).toEqual(version); }
    finally { reopened.close(); }
    expect(indexes.every(index => index.sql.includes('json_valid'))).toBe(true);
  });

  it('fails snapshot proposal projection controlled and admits malformed rows to guarded wakeup indexes', () => {
    const store = setup();
    store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('skillProposal', 'corrupt', null, '{malformed');
    expect(() => store.snapshot()).toThrow(invalid);

    const indexed = setup();
    expect(() => indexed.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('backgroundOccurrence', 'corrupt', 'thread', '{malformed')).not.toThrow();
    expect(() => indexed.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('backgroundOccurrenceBackfill', 'corrupt', 'thread', '{malformed')).not.toThrow();
  });
});
