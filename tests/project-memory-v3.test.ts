import { expect, it } from 'vitest';
import { renameSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { registeredCapabilityFlags } from '../packages/core/capability-flags.ts';
import { memoryFixture } from './project-memory-fixture.ts';
import { memoryItemV1Schema } from '../packages/contracts/project-memory.ts';
import { lexicalRecall } from '../packages/core/memory-retrieval.ts';
import { digest } from '../packages/storage/store.ts';
import { MemoryConsolidator } from '../packages/core/memory-consolidation.ts';

const fixture = memoryFixture;

it('registers only the two host-owned M05 capability flags, disabled by default', () => {
  const flags = registeredCapabilityFlags();
  expect(Object.keys(flags).filter(key => key.startsWith('memory.')).sort()).toEqual(['memory.externalRecallExperimentV1', 'memory.projectV1']);
  expect(flags).toMatchObject({ 'memory.projectV1': false, 'memory.externalRecallExperimentV1': false });
});

it('keeps proposals out of accepted memory and records exact user acceptance without source truth inflation', async () => {
  const f = await fixture(), proposal = f.propose();
  expect(proposal.state).toBe('PROPOSED'); expect(proposal.assertedBy.kind).toBe('AGENT');
  expect(f.memory.accepted(f.access)).toEqual([]);
  f.act({ action: 'accept', itemId: proposal.id, baseRevision: 1 });
  const accepted = f.memory.accepted(f.access)[0].item;
  expect(accepted.revision).toBe(2); expect(accepted.reviewDecision?.userId).toBe('local-user');
  expect(accepted.sourceRefs).toEqual(proposal.sourceRefs); expect(accepted.assertedBy.kind).toBe('AGENT');
  expect(memoryItemV1Schema.parse(accepted)).toEqual(accepted);
});

it('binds identity to physical enrollment and survives only a display rename', async () => {
  const f = await fixture(); f.accept();
  f.store.internal('rename', null, () => f.store.put('workspaceProject', 'project', null, { ...f.store.get<Record<string, unknown>>('workspaceProject', 'project')!, name: 'Renamed' }));
  const renamed = await f.memory.access('project', 'thread');
  expect(renamed.projectIdentity).toBe(f.access.projectIdentity); expect(f.memory.read(renamed).projectName).toBe('Renamed');
  renameSync(f.path, f.path + '-old'); mkdirSync(f.path);
  await expect(f.memory.access('project', 'thread')).rejects.toThrow();
  expect(() => f.memory.read(f.access)).toThrow();
});

it('rejects another account, unapproved source thread, fabricated source and oversized or secret payloads', async () => {
  const f = await fixture(), item = f.accept();
  expect(() => f.memory.read({ ...f.access, accountId: 'someone-else' })).toThrow();
  expect(() => f.propose('Claim', [{ ...f.ref, ownerThreadId: 'other' }])).toThrow();
  expect(() => f.propose('Claim', [{ ...f.ref, digest: 'f'.repeat(64) }])).toThrow();
  expect(() => f.propose('界'.repeat(683))).toThrow();
  expect(() => f.propose('api_key=supersecretcredentialvalue1234567890')).toThrow();
  expect(() => f.propose('-----BEGIN PRIVATE KEY----- unsafe')).toThrow();
  expect(f.memory.read(f.access).items).toHaveLength(1);
  expect(f.memory.source(f.access, item.id, item.revision, f.ref.digest).content).toBe('Use SQLite for project persistence.');
});

it('captures exact settled source revisions and refuses an actively changing task', async () => {
  const f = await fixture(), item = f.accept();
  f.store.internal('change-source', 'thread', () => f.store.put('message', 'source', 'thread', { ...f.store.get<Record<string, unknown>>('message', 'source')!, content: 'Changed API' }));
  expect(f.memory.source(f.access, item.id, item.revision, f.ref.digest).content).toBe('Use SQLite for project persistence.');
  f.store.internal('start', 'thread', () => f.store.put('thread', 'thread', 'thread', { ...f.store.get<Record<string, unknown>>('thread', 'thread')!, runId: 'active', status: 'working' }));
  const active = await f.memory.access('project', 'thread');
  expect(() => f.memory.captureMessage(active, 'source')).toThrow(/settled/i);
});

it('supersedes a correction and retains both concurrent edits as an explicit conflict', async () => {
  const f = await fixture(), original = f.accept();
  f.act({ action: 'edit', itemId: original.id, baseRevision: original.revision, text: 'Use PostgreSQL for the changed API.' });
  expect(f.memory.accepted(f.access)[0].item.text).toContain('PostgreSQL');
  expect(f.memory.accepted(f.access)[0].item.assertedBy).toEqual({ kind: 'USER', id: 'local-user' });
  f.act({ action: 'edit', itemId: original.id, baseRevision: original.revision, text: 'Keep SQLite for offline use.' });
  expect(f.memory.accepted(f.access)).toEqual([]);
  const row = f.memory.read(f.access).items[0];
  expect(row.item.state).toBe('CONFLICT');
  expect(row.conflictRevisions.map(i => i.text)).toEqual(expect.arrayContaining(['Use PostgreSQL for the changed API.', 'Keep SQLite for offline use.']));
  f.act({ action: 'resolve', itemId: original.id, baseRevision: row.item.revision, survivingRevisions: [row.conflictRevisions[0].revision], note: 'Operator selects the online storage requirement.' });
  expect(f.memory.accepted(f.access)).toHaveLength(1);
});

it('keeps memory text out of mutation receipts and permits retained record review after disabling injection', async () => {
  const f = await fixture(), item = f.accept('Unique private project decision');
  const command = { id: randomUUID(), type: 'project.memory.review', threadId: 'thread', payload: { operation: { action: 'expire', itemId: item.id, baseRevision: item.revision } } };
  const receipt = f.memory.review(f.access, command, 'local-user');
  expect(f.memory.review(f.access, command, 'local-user')).toEqual(receipt);
  expect(JSON.stringify(f.store.eventsAfter(0))).not.toContain('Unique private project decision');
  expect(JSON.stringify(receipt)).not.toContain('Unique private project decision');
  expect(f.memory.accepted(f.access)).toEqual([]);
});

it('connects host revisions to local recall and a reference index without reviving corrected or forgotten text', async () => {
  const f = await fixture(), item = f.accept();
  const consolidator = new MemoryConsolidator(f.store, { snapshot: access => ({ access, items: f.memory.accepted(access).map(row => row.item), watermark: f.memory.watermark(access), tombstones: f.memory.tombstones(access) }) });
  const initial = await consolidator.consolidate(f.access); expect(initial.status).toBe('UPDATED'); expect(initial.index?.refs).toEqual([{itemId: item.id, revision: item.revision}]);
  expect((await consolidator.consolidate(f.access)).status).toBe('UNCHANGED');
  f.act({ action: 'edit', itemId: item.id, baseRevision: item.revision, text: 'Use Postgres for project persistence.' });
  expect(f.store.get<{valid?:boolean}>('projectMemoryDerived', initial.index!.id)!.valid).toBe(false);
  const recall = () => lexicalRecall({ access: f.access, requestId: 'fixture-request', contextGeneration: 1, query: 'project persistence', candidates: f.memory.accepted(f.access), tombstones: f.memory.tombstones(f.access), sourceAvailable: ref => f.memory.sourceAvailable(f.access, ref) });
  expect(recall().injection).toContain('Postgres'); expect(recall().injection).not.toContain('Use SQLite');
  expect((await consolidator.consolidate(f.access)).index?.refs).toEqual([{itemId: item.id, revision: item.revision + 1}]);
  f.act({ action: 'forget', itemId: item.id, baseRevision: item.revision + 1 });
  expect(recall().items).toEqual([]); expect((await consolidator.consolidate(f.access)).index?.refs).toEqual([]);
});

it('opens the exact reference when identical source bytes came from distinct messages', async () => {
  const f = await fixture();
  f.store.internal('fixture-source', 'thread', () => f.store.put('message', 'second-source', 'thread', { ...f.store.get<Record<string, unknown>>('message', 'source')!, id: 'second-source' }));
  const second = f.memory.captureMessage(f.access, 'second-source'), item = f.propose('Use the recorded decision.', [f.ref, second]);
  expect(second.digest).toBe(f.ref.digest);
  expect(() => f.memory.source(f.access, item.id, 1, second.digest)).toThrow();
  expect(f.memory.source(f.access, item.id, 1, second.digest, second).ref.sourceId).toBe('second-source');
});

it('allows disabling project memory after a selected source conversation becomes ineligible', async () => {
  const f = await fixture();
  f.store.internal('fixture-source-archived', null, () => f.store.put('archivedThread', 'thread', null, { id: 'thread' }));
  const access = await f.memory.access('project', 'other'), view = f.memory.read(access);
  expect(view.sourceThreadIds).toEqual(['thread']);
  expect(view.eligibleThreads.map(thread => thread.id)).not.toContain('thread');
  f.act({ action: 'configure', enabled: false, baseRevision: view.configRevision, sourceThreadIds: view.sourceThreadIds }, access);
  expect(f.memory.read(access).enabled).toBe(false);
  expect(f.memory.accepted(access)).toEqual([]);
});


it('fails closed on malformed project authority evidence before memory access', async () => {
  const f = await fixture(), project = f.store.get<Record<string, unknown>>('workspaceProject', 'project')!;
  f.store.internal('fixture.corrupt-project-authority', null, () => f.store.put('workspaceProject', 'project', null, { ...project, authority: null }));
  expect(() => f.memory.currentAccess('project', 'thread')).toThrowError(expect.objectContaining({ code: 'WORKSPACE_CUSTODY_STORE_INVALID' }));
});

it('fails closed on malformed owning-thread evidence before memory access', async () => {
  const f = await fixture(), thread = f.store.get<Record<string, unknown>>('thread', 'thread')!;
  f.store.internal('fixture.corrupt-memory-thread', 'thread', () => f.store.put('thread', 'thread', 'thread', { ...thread, epoch: null }));
  expect(() => f.memory.currentAccess('project', 'thread')).toThrowError(expect.objectContaining({ code: 'WORKSPACE_CUSTODY_STORE_INVALID' }));
});

it('fails closed on malformed workspace evidence before memory access', async () => {
  const f = await fixture(), thread = f.store.get<Record<string, unknown>>('thread', 'thread')!;
  const physical = f.store.get<{ identity: { dev: string; ino: string } }>('workspaceProjectRoot', 'project')!.identity;
  f.store.internal('fixture.workspace', 'thread', () => {
    f.store.put('workspaceBinding', 'workspace', 'thread', { id: 'workspace', threadId: 'thread', projectId: 'project', path: f.path, identity: physical });
    f.store.put('thread', 'thread', 'thread', { ...thread, workspaceId: 'workspace' });
  });
  await expect(f.memory.access('project', 'thread')).resolves.toMatchObject({ projectId: 'project' });
  const binding = f.store.get<Record<string, unknown>>('workspaceBinding', 'workspace')!;
  f.store.internal('fixture.corrupt-memory-workspace', 'thread', () => f.store.put('workspaceBinding', 'workspace', 'thread', { ...binding, path: null }));
  expect(() => f.memory.currentAccess('project', 'thread')).toThrowError(expect.objectContaining({ code: 'WORKSPACE_CUSTODY_STORE_INVALID' }));
});

it('fails closed instead of trusting malformed stored project-memory rows', async () => {
  const f = await fixture(), item = f.accept();
  const row = f.store.get<Record<string, unknown>>('projectMemoryItem', item.id)!;
  f.store.internal('fixture.corrupt-memory-row', null, () => f.store.put('projectMemoryItem', item.id, null, { ...row, item: { ...(row.item as Record<string, unknown>), sourceRefs: [] } }));
  expect(() => f.memory.read(f.access)).toThrow(/stored project memory is invalid/i);
  expect(() => f.memory.accepted(f.access)).toThrow(/stored project memory is invalid/i);
});

it('fails closed instead of trusting malformed scope and deletion rows', async () => {
  const f = await fixture();
  const config = f.store.all<{ id: string }>('projectMemoryScope')[0];
  f.store.internal('fixture.corrupt-memory-scope', null, () => f.store.put('projectMemoryScope', config.id, null, { ...config, revision: 'not-a-number' }));
  expect(() => f.memory.read(f.access)).toThrow(/stored project memory is invalid/i);
  f.store.internal('fixture.repair-memory-scope', null, () => f.store.put('projectMemoryScope', config.id, null, { ...config, revision: 1 }));
  f.store.internal('fixture.corrupt-memory-tombstone', null, () => f.store.put('projectMemoryTombstone', 'bad-row', null, { profileId: f.access.profileId, projectId: f.access.projectId, accountId: f.access.accountId, tombstone: { projectIdentity: f.access.projectIdentity } }));
  expect(() => f.memory.tombstones(f.access)).toThrow(/stored project memory is invalid/i);
});

it('denies malformed retained source snapshots instead of treating them as authorized evidence', async () => {
  const f = await fixture(), key = digest(f.ref), source = f.store.get<Record<string, unknown>>('projectMemorySource', key)!;
  f.store.internal('fixture.corrupt-memory-source', 'thread', () => f.store.put('projectMemorySource', key, 'thread', { ...source, content: 42 }));
  expect(f.memory.sourceAvailable(f.access, f.ref)).toBe(false);
  expect(() => f.propose('Malformed evidence must not be reusable.')).toThrow();
});

it.each(['{malformed', 'null'])('fails closed with controlled memory errors for invalid item JSON: %s', async body => {
  const f = await fixture();
  f.store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('projectMemoryItem', 'corrupt-item', null, body);
  expect(() => f.memory.read(f.access)).toThrow(/stored project memory is invalid/i);
  expect(() => f.memory.accepted(f.access)).toThrow(/stored project memory is invalid/i);
});

it.each(['{malformed', 'null'])('fails closed with controlled memory errors for invalid tombstone JSON: %s', async body => {
  const f = await fixture();
  f.store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('projectMemoryTombstone', 'corrupt-tombstone', null, body);
  expect(() => f.memory.tombstones(f.access)).toThrow(/stored project memory is invalid/i);
  expect(() => f.memory.accepted(f.access)).toThrow(/stored project memory is invalid/i);
});

it.each(['{malformed', 'null'])('fails closed with controlled memory errors for invalid source JSON: %s', async body => {
  const f = await fixture();
  f.store.internal('fixture.second-source', 'thread', () => f.store.put('message', 'second-source', 'thread', { ...f.store.get<Record<string, unknown>>('message', 'source')!, id: 'second-source', content: 'A distinct source for validation.' }));
  f.store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('projectMemorySource', 'corrupt-source', null, body);
  expect(() => f.memory.captureMessage(f.access, 'second-source')).toThrow(/stored project memory is invalid/i);
});

it.each(['{malformed', 'null'])('fails closed with controlled memory errors for invalid revision JSON: %s', async body => {
  const f = await fixture(), item = f.accept();
  f.store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('projectMemoryRevision', 'corrupt-revision', null, body);
  expect(() => f.act({ action: 'forget', itemId: item.id, baseRevision: item.revision })).toThrow(/stored project memory is invalid/i);
});

it.each(['projectMemoryAuxiliaryUsage', 'projectMemoryRequestUsage'])('fails closed with controlled memory errors for invalid usage JSON: %s', async kind => {
  const f = await fixture();
  f.store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run(kind, 'corrupt-usage', null, '{malformed');
  expect(() => f.memory.usage(f.access)).toThrow(/stored project memory is invalid/i);
});

it('creates guarded memory indexes when malformed rows predate memory initialization', async () => {
  const f = await memoryFixture(store => {
    store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('projectMemoryAuxiliaryUsage', 'preexisting-corruption', null, '{malformed');
  });
  expect(() => f.memory.usage(f.access)).toThrow(/stored project memory is invalid/i);
  expect(() => f.memory.usage(f.access)).not.toThrow(/malformed JSON/i);
});
