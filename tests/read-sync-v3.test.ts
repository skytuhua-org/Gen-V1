import { deferred } from './fixtures/deferred.ts';
import { codeOf } from './fixtures/harness-error.ts';
import { createM17RemoteFixture, registerM17RemoteCleanup } from './fixtures/m17-remote.ts';
import { expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { Store } from '../packages/storage/store.ts';
import { ReadSyncHost, ReadSyncClient, type ReadSyncTransport } from '../packages/core/read-sync.ts';
import { remoteTransportDecision, buildRemoteReadSyncServer } from '../apps/server/device-pairing.ts';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';
import {
  syncPageV1Schema,
  SYNC_CURSOR_MAX_CHARS,
  deviceGrantV1Schema,
  pairingRequestV1Schema,
  remoteOperationApprovalV1Schema,
  type DeviceGrantV1,
  type SyncCursorV1,
} from '../packages/contracts/paired-device.ts';
import { HarnessError, type HostCommand } from '../packages/contracts/index.ts';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const ISO = new Date(1_700_000_000_000).toISOString();
const cleanup: (() => Promise<void> | void)[] = [];
registerM17RemoteCleanup(cleanup);

const fixture = () => createM17RemoteFixture({ cleanup, prefix: 'm17-sync-' });

let grantSeq = 0;
function seedGrant(store: Store, overrides: Partial<DeviceGrantV1> = {}): DeviceGrantV1 {
  const n = ++grantSeq;
  const grant = deviceGrantV1Schema.parse({
    grantId: `devgrant-${n}`,
    deviceId: `device-${n}`,
    deviceIdentity: { deviceId: `device-${n}`, label: `Device ${n}`, fingerprint: `fp:${n}` },
    userBinding: 'local-host',
    approverSessionDigest: sha256(`session-${n}`),
    scopes: ['VIEW_TASKS'],
    approvedProjects: ['p1'],
    issuedAt: ISO,
    expiresAt: null,
    revokedAt: null,
    grantGeneration: 1,
    deviceTokenDigest: sha256(`token-${n}`),
    lastSeenAt: null,
    ...overrides,
  });
  store.internal('fixture.grant', null, () => store.put('deviceGrant', grant.grantId, null, grant));
  return grant;
}

function seedThread(store: Store, id: string, projectId: string | null, epoch = 1) {
  store.internal('fixture.thread', id, () => store.put('thread', id, id, {
    id, title: `Task ${id}`, status: 'open', epoch,
    projectId, projectName: projectId === 'p1' ? 'Project One' : projectId === 'p2' ? 'Project Two' : null,
    kind: 'main', updatedAt: ISO,
  }));
}

const signAs = (sync: ReadSyncHost, cursor: SyncCursorV1) => (sync as unknown as { sign(c: SyncCursorV1): string }).sign(cursor);

it('M17-C02/S04 snapshot emits an ordered public task projection over the authorized scope only', () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  seedThread(store, 't1', 'p1');
  seedThread(store, 't2', 'p1');
  seedThread(store, 't3', 'p2');       // foreign project — a normal filtered gap
  seedThread(store, 't4', null);       // personal — not in approvedProjects
  const page = sync.snapshot(grant);
  expect(syncPageV1Schema.safeParse(page).success).toBe(true);
  expect(page.deltas.map(d => d.threadId)).toEqual(['t1', 't2']);
  expect(page.deltas.every(d => d.kind === 'task' && d.task)).toBe(true);
  expect(page.deltas.map(d => d.seq)).toEqual([...page.deltas.map(d => d.seq)].sort((a, b) => a - b));
  const projection = page.deltas[0]!.task!;
  expect(Object.keys(projection).sort()).toEqual(['epoch', 'kind', 'projectId', 'projectName', 'status', 'threadId', 'title', 'updatedAt']);
  expect(JSON.stringify(page)).not.toContain('sessionPath');
  expect(page.complete).toBe(true);
  expect(page.snapshotUpperSeq).toBe(store.sequence);
  expect(page.nextCursor).toBeTruthy();
});

it('M17-S05/D02 cursor replay returns the same slice; tampering, another grant and bad bounds reject', () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  const foreign = seedGrant(store, { approvedProjects: ['p2'] });
  seedThread(store, 't1', 'p1');
  seedThread(store, 't2', 'p2');
  const snap = sync.snapshot(grant);
  const replay = sync.page(grant, snap.nextCursor!);
  expect(replay.deltas).toEqual([]);
  expect(replay.complete).toBe(true);
  // Mutating the signed payload invalidates the tag.
  const [payload, signature] = snap.nextCursor!.split('.');
  const decoded = JSON.parse(Buffer.from(payload!, 'base64url').toString()) as SyncCursorV1;
  const mutated = Buffer.from(JSON.stringify({ ...decoded, owner: foreign.grantId })).toString('base64url');
  expect(codeOf(() => sync.page(grant, `${mutated}.${signature}`))).toBe('INVALID_CURSOR');
  expect(codeOf(() => sync.page(grant, `${payload}.${'a'.repeat(43)}`))).toBe('INVALID_CURSOR');
  // A genuinely signed cursor under another owner's binding rejects too.
  expect(codeOf(() => sync.page(grant, signAs(sync, { ...decoded, owner: foreign.grantId })))).toBe('INVALID_CURSOR');
  expect(codeOf(() => sync.page(grant, signAs(sync, { ...decoded, filterDigest: '0'.repeat(64) })))).toBe('INVALID_CURSOR');
  expect(codeOf(() => sync.page(grant, signAs(sync, { ...decoded, deviceGrantGeneration: 7 })))).toBe('INVALID_CURSOR');
  // afterSeq beyond the immutable upper bound is invalid input, not a gap.
  expect(codeOf(() => sync.page(grant, signAs(sync, { ...decoded, afterSeq: decoded.snapshotUpperSeq + 1 })))).toBe('INVALID_CURSOR');
  // Another grant may not reuse this cursor at all.
  expect(codeOf(() => sync.page(foreign, snap.nextCursor!))).toBe('INVALID_CURSOR');
});

it('M17-S06/D03 a stale schema resyncs; a verified retention gap returns RESYNC_REQUIRED, never a silent skip', () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  seedThread(store, 't1', 'p1');
  const snap = sync.snapshot(grant);
  const decoded = JSON.parse(Buffer.from(snap.nextCursor!.split('.')[0]!, 'base64url').toString()) as SyncCursorV1;
  expect(codeOf(() => sync.page(grant, signAs(sync, { ...decoded, schemaVersion: 99 })))).toBe('RESYNC_REQUIRED');
  // Delete retained source history below the cursor position: the gap is real.
  // The newest event stays so the floor sits above the cursor's position.
  store.db.prepare('DELETE FROM events WHERE seq < ?').run(decoded.afterSeq);
  expect(codeOf(() => sync.page(grant, signAs(sync, { ...decoded, afterSeq: 1 })))).toBe('RESYNC_REQUIRED');
});

it('continues after retention removes the last scanned event but resyncs after an unseen event is removed', () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  seedThread(store, 'first', 'p1');
  const snapshot = sync.snapshot(grant);
  expect(snapshot.complete).toBe(true);

  seedThread(store, 'next', 'p1');
  store.retentionSweep({ keepEvents: 1 });
  expect(sync.retentionFloor()).toBe(snapshot.afterSeq + 1);
  expect(sync.advance(grant, snapshot.nextCursor!).deltas.map(delta => delta.threadId)).toEqual(['next']);

  seedThread(store, 'later', 'p1');
  store.retentionSweep({ keepEvents: 1 });
  expect(sync.retentionFloor()).toBeGreaterThan(snapshot.afterSeq + 1);
  expect(codeOf(() => sync.advance(grant, snapshot.nextCursor!))).toBe('RESYNC_REQUIRED');
});

it('M17-S05 page bounds: 1,000 authorized deltas per page over a fixed cut; paging resumes exactly at the cut', () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  const THREADS = 1100;
  store.internal('fixture.threads', null, () => {
    for (let i = 0; i < THREADS; i++) store.put('thread', `t${i}`, `t${i}`, { id: `t${i}`, title: `Task ${i}`, status: 'open', epoch: 1, projectId: 'p1', projectName: 'Project One', kind: 'main', updatedAt: ISO });
  });
  const insert = store.db.prepare('INSERT INTO events(id,type,thread_id,payload,occurred_at) VALUES(?,?,?,?,?)');
  store.db.exec('BEGIN');
  for (let i = 0; i < THREADS; i++) insert.run(`bound-ev-${i}`, 'task.updated', `t${i}`, '{}', ISO);
  store.db.exec('COMMIT');
  const first = sync.snapshot(grant);
  expect(first.deltas.length).toBe(1000);
  expect(first.complete).toBe(false);
  expect(first.afterSeq).toBeLessThan(first.snapshotUpperSeq);
  const second = sync.page(grant, first.nextCursor!);
  expect(second.deltas.length).toBe(100);
  expect(second.complete).toBe(true);
  const seen = new Set([...first.deltas, ...second.deltas].map(d => d.threadId));
  expect(seen.size).toBe(THREADS);
  // A single delta larger than the byte bound is dropped, never a stuck cursor.
  store.internal('fixture.huge', 'th', () => store.put('thread', 'th', 'th', { id: 'th', title: 'x'.repeat(1024 * 1024 + 100), status: 'open', epoch: 1, projectId: 'p1', projectName: 'Project One', kind: 'main', updatedAt: ISO }));
  const next = sync.advance(grant, second.nextCursor!);
  expect(next.deltas.every(d => d.threadId !== 'th')).toBe(true);
  expect(next.complete).toBe(true);
});

it('M17-T02/D04 revocation between pages or before emission stops authorized delivery', () => {
  const { store, sync, pairing } = fixture();
  const grant = seedGrant(store);
  seedThread(store, 't1', 'p1');
  seedThread(store, 't2', 'p1');
  const snap = sync.snapshot(grant);
  // Revocation before emission: the post-scan recheck refuses the payload.
  const live = (sync as unknown as { liveGrant(id: string): DeviceGrantV1 }).liveGrant.bind(sync);
  let calls = 0;
  vi.spyOn(sync as unknown as { liveGrant(id: string): DeviceGrantV1 }, 'liveGrant').mockImplementation((id: string) => {
    if (++calls > 1) throw new HarnessError('DEVICE_GRANT_REVOKED', 'revoked mid-build');
    return live(id);
  });
  expect(codeOf(() => sync.snapshot(grant))).toBe('DEVICE_GRANT_REVOKED');
  vi.restoreAllMocks();
  // Revocation between pages: the old generation is dead.
  pairing.revokeGrant(grant.grantId);
  expect(codeOf(() => sync.page(grant, snap.nextCursor!))).toBe('DEVICE_GRANT_REVOKED');
  expect(codeOf(() => sync.snapshot(grant))).toBe('DEVICE_GRANT_REVOKED');
});

it('M17-D03/S04 VIEW_EVIDENCE emits evidence deltas only for evidence-class events under explicit scope', () => {
  const { store, sync } = fixture();
  const reader = seedGrant(store, { scopes: ['VIEW_TASKS'] });
  const evidenceReader = seedGrant(store, { scopes: ['VIEW_TASKS', 'VIEW_EVIDENCE'] });
  seedThread(store, 't1', 'p1');
  store.internal('artifact.published', 't1', () => store.put('artifact', 'a1', 't1', { id: 'a1', threadId: 't1', title: 'Report', kind: 'file', revision: 1, lifecycle: 'active', updatedAt: ISO }));
  const taskOnly = sync.snapshot(reader);
  expect(taskOnly.deltas.filter(d => d.kind === 'evidence')).toHaveLength(0);
  const withEvidence = sync.snapshot(evidenceReader);
  const evidence = withEvidence.deltas.filter(d => d.kind === 'evidence');
  expect(evidence).toHaveLength(1);
  expect(evidence[0]!.evidence![0]!.artifactId).toBe('a1');
  expect(Object.keys(evidence[0]!.evidence![0]!).sort()).toEqual(['artifactId', 'kind', 'lifecycle', 'revision', 'threadId', 'title', 'updatedAt']);
});

it('M17-S08/D05 submit-input and operation-approve reject before durable input admission', () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  expect(codeOf(() => sync.submitInput(grant, { text: 'do it', inputId: 'in-1' }))).toBe('REMOTE_INPUT_DISABLED');
  expect(codeOf(() => sync.approveOperation(grant, { operationId: 'op-1' }))).toBe('REMOTE_INPUT_DISABLED');
  // The flag stays off even when read sync is proven — gates are separate (G01/G02).
  expect(codeOf(() => { __setCapabilityFlagForTests('remote.submitInputV1', true); sync.submitInput(grant, {}); })).toBe('REMOTE_INPUT_DISABLED');
});

it('M17-S08/T04 admitted remote input forwards exact durable commands only inside grant scope', async () => {
  const { store, now, pairing } = fixture();
  const commands: HostCommand[] = [];
  const executor = {
    command: vi.fn(async (command: HostCommand) => {
      commands.push(command);
      return { commandId: command.id, eventSeq: 100 + commands.length, result: { inputId: command.id } };
    }),
    durableInputAvailable: () => true,
    exactOperationApprovalAvailable: () => true,
  };
  const inputSync = new ReadSyncHost(store, { now: () => now.value }, executor);
  const grant = seedGrant(store, { scopes: ['VIEW_TASKS', 'SUBMIT_INPUT'] });
  seedThread(store, 't1', 'p1');
  seedThread(store, 'foreign', 'p2');
  store.internal('fixture.operation', 't1', () => store.put('operation', 'op-1', 't1', {
    id: 'op-1', threadId: 't1', revision: 3, kind: 'test.noop', description: 'Synthetic operation', args: {}, resourceIds: [], preconditions: {}, status: 'prepared', approved: false, createdAt: ISO,
  }));
  __setCapabilityFlagForTests('remote.submitInputV1', true);

  const inputId = '11111111-2222-4333-8444-555555555555';
  const receipt = await inputSync.submitInput(grant, { inputId, threadId: 't1', content: 'continue the task', modelId: 'test/model', sendMode: 'NOW' });
  expect(receipt.commandId).toBe(inputId);
  expect(commands[0]).toEqual({ id: inputId, type: 'message.send', threadId: 't1', payload: { content: 'continue the task', modelId: 'test/model', sendMode: 'NOW' } });

  const approvalId = '11111111-2222-4333-8444-666666666666';
  await inputSync.approveOperation(grant, { inputId: approvalId, threadId: 't1', operationId: 'op-1', revision: 3 });
  expect(commands[1]).toEqual({ id: approvalId, type: 'operation.approve', threadId: 't1', payload: { operationId: 'op-1', revision: 3 } });

  const withoutAuthority = new ReadSyncHost(store, { now: () => now.value }, { ...executor, exactOperationApprovalAvailable: () => false });
  expect(codeOf(() => withoutAuthority.submitInput(grant, { inputId, threadId: 't1', content: 'x', modelId: 'test/model' }))).toBe('REMOTE_INPUT_DISABLED');
  expect(codeOf(() => withoutAuthority.approveOperation(grant, { inputId, threadId: 't1', operationId: 'op-1', revision: 3 }))).toBe('REMOTE_INPUT_DISABLED');

  const readOnly = seedGrant(store, { scopes: ['VIEW_TASKS'] });
  expect(codeOf(() => inputSync.submitInput(readOnly, { inputId, threadId: 't1', content: 'x', modelId: 'test/model' }))).toBe('CAPABILITY_DENIED');
  expect(codeOf(() => inputSync.submitInput(grant, { inputId, threadId: 'foreign', content: 'x', modelId: 'test/model' }))).toBe('CAPABILITY_DENIED');
  expect(codeOf(() => inputSync.submitInput(grant, { inputId: 'not-a-uuid', threadId: 't1', content: 'x', modelId: 'test/model' }))).toBe('INVALID_INPUT');
  expect(commands).toHaveLength(2);

  const operation = store.get<Record<string, unknown>>('operation', 'op-1')!;
  store.internal('fixture.bad-operation', 't1', () => store.put('operation', 'op-1', 't1', { ...operation, threadId: 'different-thread' }));
  expect(codeOf(() => inputSync.approveOperation(grant, { inputId: '11111111-2222-4333-8444-777777777777', threadId: 't1', operationId: 'op-1', revision: 3 }))).toBe('READ_SYNC_STORE_INVALID');
  expect(commands).toHaveLength(2);

  pairing.revokeGrant(grant.grantId);
  expect(codeOf(() => inputSync.submitInput(grant, { inputId, threadId: 't1', content: 'x', modelId: 'test/model' }))).toBe('DEVICE_GRANT_REVOKED');
  expect(commands).toHaveLength(2);
});

it('M17-S05/D05 advance is explicit: incomplete cursors reject, completed cuts move to new history', () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  seedThread(store, 't1', 'p1');
  const snap = sync.snapshot(grant);
  expect(snap.complete).toBe(true);
  seedThread(store, 't2', 'p1');
  const moved = sync.advance(grant, snap.nextCursor!);
  expect(moved.deltas.map(d => d.threadId)).toEqual(['t2']);
  expect(moved.snapshotUpperSeq).toBeGreaterThan(snap.snapshotUpperSeq);
  // The replayed old cursor is still valid and unchanged (S05).
  const replay = sync.page(grant, snap.nextCursor!);
  expect(replay.afterSeq).toBe(snap.afterSeq);
});

it('M17-S10 multiple devices scope independently; revocation of one leaves the other', () => {
  const { store, sync, pairing } = fixture();
  const first = seedGrant(store, { approvedProjects: ['p1'] });
  const second = seedGrant(store, { approvedProjects: ['p2'] });
  seedThread(store, 't1', 'p1');
  seedThread(store, 't2', 'p2');
  expect(sync.snapshot(first).deltas.map(d => d.threadId)).toEqual(['t1']);
  expect(sync.snapshot(second).deltas.map(d => d.threadId)).toEqual(['t2']);
  pairing.revokeGrant(first.grantId);
  expect(codeOf(() => sync.snapshot(first))).toBe('DEVICE_GRANT_REVOKED');
  expect(sync.snapshot(second).deltas.map(d => d.threadId)).toEqual(['t2']);
});

it('M17-S10 cursor key persists across host restart; unknown or malformed custody blocks', () => {
  const { dir, store, sync } = fixture();
  const grant = seedGrant(store);
  seedThread(store, 't1', 'p1');
  const snap = sync.snapshot(grant);
  store.close();
  const store2 = new Store(dir);
  cleanup.push(() => { try { store2.close(); } catch { /* closed */ } });
  const sync2 = new ReadSyncHost(store2);
  const replay = sync2.page(grant, snap.nextCursor!);
  expect(replay.complete).toBe(true);
  // Malformed custody: the key record exists but cannot be bound.
  store2.internal('fixture.badkey', null, () => store2.put('hostSecret', 'readSyncCursorKey', null, { version: 1, current: { keyId: 'k', material: 'short' }, previous: null }));
  expect(codeOf(() => sync2.snapshot(grant))).toBe('CURSOR_KEY_UNAVAILABLE');
});

it('M17-G02 the read-sync gate stays off without the host flag', () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  __setCapabilityFlagForTests('remote.readSyncV1', false);
  expect(codeOf(() => sync.snapshot(grant))).toBe('CAPABILITY_DENIED');
  __setCapabilityFlagForTests('remote.readSyncV1', true);
  const snap = sync.snapshot(grant);
  __setCapabilityFlagForTests('remote.readSyncV1', false);
  expect(codeOf(() => sync.page(grant, snap.nextCursor!))).toBe('CAPABILITY_DENIED');
});

it('M17-S01/T05 remote transport is disabled without configured TLS+auth; there is no HTTP fallback', async () => {
  const { pairing, sync } = fixture();
  expect(remoteTransportDecision(undefined)).toEqual({ state: 'DISABLED', reason: 'REMOTE_TRANSPORT_DISABLED' });
  expect(remoteTransportDecision({ host: '0.0.0.0', port: 443 })).toEqual({ state: 'DISABLED', reason: 'REMOTE_TRANSPORT_DISABLED' });
  expect(remoteTransportDecision({ host: '0.0.0.0', port: 443, tls: { certPath: '/c', keyPath: '/k' }, clientAuth: true }).state).toBe('ENABLED');
  await expect(buildRemoteReadSyncServer(pairing, sync, {})).rejects.toMatchObject({ code: 'REMOTE_TRANSPORT_DISABLED' });
  // TLS identity configured but unreadable: still disabled, never plain HTTP.
  await expect(buildRemoteReadSyncServer(pairing, sync, { host: '127.0.0.1', port: 9443, tls: { certPath: '/nonexistent/cert.pem', keyPath: '/nonexistent/key.pem' }, clientAuth: true })).rejects.toMatchObject({ code: 'REMOTE_TRANSPORT_DISABLED' });
});

it('M17-C4 client: snapshot paging, Offline/Stale display, resync and explicit refresh', async () => {
  const { store, sync, now } = fixture();
  const grant = seedGrant(store);
  seedThread(store, 't1', 'p1');
  const transport: ReadSyncTransport = {
    snapshot: async () => sync.snapshot(grant),
    page: async cursor => sync.page(grant, cursor),
    advance: async cursor => sync.advance(grant, cursor),
  };
  const client = new ReadSyncClient();
  expect(await client.sync(transport)).toBe('SYNCED');
  expect(client.tasks.has('t1')).toBe(true);
  expect(client.sourceTimestamp).toBe(new Date(now.value).toISOString());
  expect(client.freshness(now.value + 5_000)).toBe('SYNCED');
  expect(client.freshness(now.value + 31_000)).toBe('STALE');
  // Incremental refresh picks up new history at the same fixed-cut discipline.
  seedThread(store, 't2', 'p1');
  expect(await client.refresh(transport)).toBe('SYNCED');
  expect(client.tasks.has('t2')).toBe(true);
  // A dead transport reads OFFLINE, never an apparently current dashboard (U03).
  const dead: ReadSyncTransport = { snapshot: async () => { throw new Error('connection refused'); }, page: async () => { throw new Error('connection refused'); }, advance: async () => { throw new Error('connection refused'); } };
  expect(await client.sync(dead)).toBe('OFFLINE');
});

it('M17-T03/T04 duplicate and out-of-order pages stay consistent; drafts never execute offline', async () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  seedThread(store, 't1', 'p1');
  const transport: ReadSyncTransport = {
    snapshot: async () => sync.snapshot(grant),
    page: async cursor => sync.page(grant, cursor),
    advance: async cursor => sync.advance(grant, cursor),
  };
  const client = new ReadSyncClient();
  const gen = client.nextGeneration();
  const page = sync.snapshot(grant);
  expect(client.acceptPage(gen, page)).toBe('applied');
  expect(client.acceptPage(gen, page)).toBe('applied');          // duplicate is idempotent
  expect(client.acceptPage(gen - 1, page)).toBe('stale');         // an older request's response
  expect(client.acceptPage(gen, { ...page, afterSeq: 0 })).toBe('stale');
  expect(client.acceptPage(gen, { deltas: 'nope' })).toBe('invalid');
  // S07/T04: offline drafts stay editable and are never delivered instructions.
  client.saveDraft('t1', 'remember the milk');
  expect(await client.submitDraft('t1', { modelId: 'test/model' })).toEqual({ submitted: false, reason: 'REMOTE_INPUT_DISABLED' });
  await client.sync(transport);
  expect(client.drafts.get('t1')).toBe('remember the milk');
  expect(client.tasks.has('t1')).toBe(true);
  client.clearCache();
  expect(client.tasks.size).toBe(0);
  expect(client.status).toBe('OFFLINE');
  expect(client.drafts.get('t1')).toBe('remember the milk');       // local drafts retained on cache clear
});


it('M17-S08/T04 client draft submission uses one exact immutable input ID across uncertain retries', async () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store, { scopes: ['VIEW_TASKS', 'SUBMIT_INPUT'] });
  seedThread(store, 't1', 'p1');
  const calls: unknown[] = [];
  const transport: ReadSyncTransport = {
    snapshot: async () => sync.snapshot(grant),
    page: async cursor => sync.page(grant, cursor),
    advance: async cursor => sync.advance(grant, cursor),
    submitInput: async body => {
      calls.push(body);
      if (calls.length === 1) throw new Error('network uncertain');
      return { commandId: (body as { inputId: string }).inputId, eventSeq: 42, result: { inputId: (body as { inputId: string }).inputId } };
    },
    approveOperation: async body => ({ commandId: body.inputId, eventSeq: 43, result: { operationId: body.operationId } }),
  };
  const client = new ReadSyncClient();
  client.saveDraft('t1', 'ship it now');
  const unavailable = await client.submitDraft('t1', { modelId: 'test/model' });
  expect(unavailable).toEqual({ submitted: false, reason: 'REMOTE_INPUT_DISABLED' });
  expect(await client.sync(transport)).toBe('SYNCED');

  const uncertain = await client.submitDraft('t1', { modelId: 'test/model' });
  expect(uncertain).toEqual({ submitted: false, reason: 'OFFLINE' });
  expect(client.drafts.get('t1')).toBe('ship it now');
  const replayed = await client.submitDraft('t1', { modelId: 'test/model' });
  expect(replayed.submitted).toBe(true);
  expect(client.drafts.has('t1')).toBe(false);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(calls[1]);
  expect(calls[0]).toMatchObject({ threadId: 't1', content: 'ship it now', modelId: 'test/model' });
  expect((calls[0] as { inputId: string }).inputId).toMatch(/^[0-9a-f-]{36}$/);

  const approval = await client.approveOperation({ inputId: '11111111-2222-4333-8444-bbbbbbbbbbbb', threadId: 't1', operationId: 'op-1', revision: 1 });
  expect(approval).toMatchObject({ submitted: true, receipt: { commandId: '11111111-2222-4333-8444-bbbbbbbbbbbb' } });
});

it('M17-S06/U03 a verified gap on refresh marks RESYNCING then repairs from a fresh snapshot', async () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  seedThread(store, 't1', 'p1');
  const client = new ReadSyncClient();
  const online: ReadSyncTransport = {
    snapshot: async () => sync.snapshot(grant),
    page: async cursor => sync.page(grant, cursor),
    advance: async cursor => sync.advance(grant, cursor),
  };
  expect(await client.sync(online)).toBe('SYNCED');
  let snapshotCalls = 0;
  const gappy: ReadSyncTransport = {
    snapshot: async () => { snapshotCalls++; return sync.snapshot(grant); },
    page: async cursor => sync.page(grant, cursor),
    advance: async () => { throw new HarnessError('RESYNC_REQUIRED', 'retained history is missing'); },
  };
  expect(await client.refresh(gappy)).toBe('SYNCED');
  expect(snapshotCalls).toBe(1);
  expect(client.tasks.has('t1')).toBe(true);
});

it('M17 pairing → sync end-to-end: only an approved device reads, and only its projects', () => {
  const { store, pairing, sync } = fixture();
  seedThread(store, 't1', 'p1');
  seedThread(store, 'tp', null);
  const issued = pairing.issueChallenge('session:host');
  const claimed = pairing.claimChallenge(issued.challenge, { deviceId: 'phone-9', label: 'Phone', fingerprint: 'fp:9' }, { scopes: ['VIEW_TASKS'], projects: ['p1', 'personal'] }, 'remote:phone');
  const { grant } = pairing.confirmChallenge(claimed.pairingId, { scopes: ['VIEW_TASKS'], projects: ['p1', 'personal'] }, 'host-session-1');
  const page = sync.snapshot(grant);
  expect(page.deltas.map(d => d.threadId).sort()).toEqual(['t1', 'tp']);
});

it('keeps a device cache cleared when an earlier snapshot completes later', async () => {
  const {store, sync} = fixture();
  const grant = seedGrant(store);
  seedThread(store, 'before-clear', 'p1');
  const pending = deferred<ReturnType<ReadSyncHost['snapshot']>>();
  const client = new ReadSyncClient();
  const inFlight = client.sync({
    snapshot: () => pending.promise,
    page: async cursor => sync.page(grant, cursor),
    advance: async cursor => sync.advance(grant, cursor),
  });
  client.saveDraft('local', 'unsent note');
  client.clearCache();
  pending.resolve(sync.snapshot(grant));
  await expect(inFlight).resolves.toBe('OFFLINE');
  expect(client.tasks.size).toBe(0);
  expect(client.sourceTimestamp).toBeNull();
  expect(client.drafts.get('local')).toBe('unsent note');
});

it('keeps successful read sync status when an older refresh fails later', async () => {
  const {store, sync} = fixture();
  const grant = seedGrant(store);
  seedThread(store, 'initial', 'p1');
  const client = new ReadSyncClient();
  const online = {
    snapshot: async () => sync.snapshot(grant),
    page: async (cursor: string) => sync.page(grant, cursor),
    advance: async (cursor: string) => sync.advance(grant, cursor),
  };
  await client.sync(online);
  const earlier = deferred<ReturnType<ReadSyncHost['advance']>>();
  const inFlight = client.refresh({...online, advance: () => earlier.promise});
  seedThread(store, 'later', 'p1');
  await expect(client.refresh(online)).resolves.toBe('SYNCED');
  earlier.reject(new Error('Earlier request disconnected'));
  await expect(inFlight).resolves.toBe('SYNCED');
  expect(client.tasks.has('later')).toBe(true);
  expect(client.lastError).toBeNull();
});

it('ignores malformed foreign task metadata but fails closed inside approved scope', () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  seedThread(store, 't1', 'p1');
  seedThread(store, 'foreign', 'p2');
  const foreign = store.get<Record<string, unknown>>('thread', 'foreign')!;
  store.internal('fixture.bad-foreign-thread', 'foreign', () => store.put('thread', 'foreign', 'foreign', { ...foreign, epoch: 'bad' }));
  expect(sync.snapshot(grant).deltas.map(delta => delta.threadId)).toEqual(['t1']);

  const approved = store.get<Record<string, unknown>>('thread', 't1')!;
  store.internal('fixture.bad-approved-thread', 't1', () => store.put('thread', 't1', 't1', { ...approved, epoch: 'bad' }));
  expect(codeOf(() => sync.snapshot(grant))).toBe('READ_SYNC_STORE_INVALID');
});

it('fails closed instead of treating an empty stored project as foreign', () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store);
  seedThread(store, 't1', 'p1');
  const approved = store.get<Record<string, unknown>>('thread', 't1')!;
  store.internal('fixture.empty-project-thread', 't1', () => store.put('thread', 't1', 't1', { ...approved, projectId: '' }));
  expect(codeOf(() => sync.snapshot(grant))).toBe('READ_SYNC_STORE_INVALID');
});

it('fails closed on malformed device grants and evidence projections', () => {
  const { store, sync } = fixture();
  const grant = seedGrant(store, { scopes: ['VIEW_TASKS', 'VIEW_EVIDENCE'] });
  seedThread(store, 't1', 'p1');
  const stored = store.get<Record<string, unknown>>('deviceGrant', grant.grantId)!;
  store.internal('fixture.bad-grant', null, () => store.put('deviceGrant', grant.grantId, null, { ...stored, grantId: 'different-grant' }));
  expect(codeOf(() => sync.snapshot(grant))).toBe('READ_SYNC_STORE_INVALID');

  const second = fixture(), reader = seedGrant(second.store, { scopes: ['VIEW_TASKS', 'VIEW_EVIDENCE'] });
  seedThread(second.store, 't1', 'p1');
  second.store.internal('artifact.published', 't1', () => second.store.put('artifact', 'a1', 't1', { id: 'a1', threadId: 't1', title: 'Report', kind: 'file', revision: 'bad', lifecycle: 'active', updatedAt: ISO }));
  expect(codeOf(() => second.sync.snapshot(reader))).toBe('READ_SYNC_STORE_INVALID');
});

it('fails closed when evidence projection custody diverges from its durable key', () => {
  const { store, sync } = fixture();
  const reader = seedGrant(store, { scopes: ['VIEW_TASKS', 'VIEW_EVIDENCE'] });
  seedThread(store, 't1', 'p1');
  const artifact = { id: 'a1', threadId: 't1', title: 'Report', kind: 'file', revision: 1, lifecycle: 'active', updatedAt: ISO };
  store.internal('artifact.published', 't1', () => store.put('artifact', 'a1', 't1', artifact));
  store.internal('artifact.published', 't1', () => store.put('artifact', 'a1', 't1', { ...artifact, id: 'different-artifact' }));
  expect(codeOf(() => sync.snapshot(reader))).toBe('READ_SYNC_STORE_INVALID');
});

it('validates bounded pairing and synchronization wire evidence exactly', () => {
  const task = { threadId: 't1', title: 'Task', status: 'open', epoch: 1, projectId: 'p1', projectName: 'Project One', kind: 'main', updatedAt: ISO };
  const evidence = { artifactId: 'a1', threadId: 't1', title: 'Report', kind: 'file', revision: 1, lifecycle: 'active', updatedAt: ISO };
  const page = {
    authority: 'personal',
    deltas: [
      { seq: 1, threadId: 't1', kind: 'task', task, evidence: null },
      { seq: 2, threadId: 't1', kind: 'evidence', task: null, evidence: [evidence] },
    ],
    nextCursor: null,
    complete: true,
    snapshotUpperSeq: 2,
    afterSeq: 2,
    sourceTimestamp: ISO,
  };
  expect(syncPageV1Schema.safeParse(page).success).toBe(true);

  const taskDelta = page.deltas[0]!;
  const evidenceDelta = page.deltas[1]!;
  for (const value of [
    { ...page, deltas: Array(1001).fill(taskDelta) },
    { ...page, nextCursor: 'x'.repeat(SYNC_CURSOR_MAX_CHARS + 1) },
    { ...page, snapshotUpperSeq: Number.MAX_SAFE_INTEGER + 1 },
    { ...page, afterSeq: Number.MAX_SAFE_INTEGER + 1 },
    { ...page, deltas: [{ ...taskDelta, seq: Number.MAX_SAFE_INTEGER + 1 }] },
    { ...page, deltas: [{ ...taskDelta, threadId: 'x'.repeat(201) }] },
    { ...page, deltas: [{ ...taskDelta, task: { ...task, epoch: -1 } }] },
    { ...page, deltas: [{ ...taskDelta, task: { ...task, epoch: Number.MAX_SAFE_INTEGER + 1 } }] },
    { ...page, deltas: [{ ...taskDelta, task: { ...task, projectId: '' } }] },
    { ...page, deltas: [{ ...taskDelta, task: { ...task, kind: '' } }] },
    { ...page, deltas: [{ ...taskDelta, task: { ...task, updatedAt: 'not-a-date' } }] },
    { ...page, deltas: [{ ...evidenceDelta, evidence: [{ ...evidence, artifactId: 'x'.repeat(201) }] }] },
    { ...page, deltas: [{ ...evidenceDelta, evidence: [{ ...evidence, revision: 0 }] }] },
    { ...page, deltas: [{ ...evidenceDelta, evidence: [{ ...evidence, revision: Number.MAX_SAFE_INTEGER + 1 }] }] },
    { ...page, deltas: [{ ...evidenceDelta, evidence: [{ ...evidence, lifecycle: '' }] }] },
    { ...page, deltas: [{ ...evidenceDelta, evidence: [{ ...evidence, updatedAt: 'not-a-date' }] }] },
  ]) expect(syncPageV1Schema.safeParse(value).success).toBe(false);

  const grant = {
    grantId: 'devgrant-1', deviceId: 'device-1',
    deviceIdentity: { deviceId: 'device-1', label: 'Device', fingerprint: 'fp' },
    userBinding: 'local-host', approverSessionDigest: sha256('session'),
    scopes: ['VIEW_TASKS'], approvedProjects: ['p1'], issuedAt: ISO, expiresAt: null,
    revokedAt: null, grantGeneration: 1, deviceTokenDigest: sha256('token'), lastSeenAt: null,
  };
  expect(deviceGrantV1Schema.safeParse(grant).success).toBe(true);
  for (const value of [
    { ...grant, grantId: 'x'.repeat(201) },
    { ...grant, deviceId: 'x'.repeat(201) },
    { ...grant, userBinding: 'x'.repeat(201) },
    { ...grant, scopes: ['VIEW_TASKS', 'VIEW_TASKS', 'VIEW_TASKS', 'VIEW_TASKS'] },
    { ...grant, approvedProjects: Array(1001).fill('p') },
    { ...grant, approvedProjects: ['x'.repeat(201)] },
    { ...grant, grantGeneration: Number.MAX_SAFE_INTEGER + 1 },
  ]) expect(deviceGrantV1Schema.safeParse(value).success).toBe(false);

  const request = {
    pairingId: 'pair-1', verifier: sha256('challenge'), deviceIdentity: null,
    requestedScopes: [], requestedProjects: [], state: 'ISSUED', createdAt: ISO,
    expiresAt: ISO, claimedAt: null, consumedAt: null,
  };
  expect(pairingRequestV1Schema.safeParse(request).success).toBe(true);
  for (const value of [
    { ...request, pairingId: 'x'.repeat(201) },
    { ...request, requestedScopes: ['VIEW_TASKS', 'VIEW_TASKS', 'VIEW_TASKS', 'VIEW_TASKS'] },
    { ...request, requestedProjects: Array(1001).fill('p') },
    { ...request, requestedProjects: ['x'.repeat(201)] },
  ]) expect(pairingRequestV1Schema.safeParse(value).success).toBe(false);

  const approval = { inputId: '550e8400-e29b-41d4-a716-446655440000', threadId: 't1', operationId: 'op-1', revision: 1 };
  expect(remoteOperationApprovalV1Schema.safeParse(approval).success).toBe(true);
  expect(remoteOperationApprovalV1Schema.safeParse({ ...approval, revision: 0 }).success).toBe(false);
  expect(remoteOperationApprovalV1Schema.safeParse({ ...approval, revision: Number.MAX_SAFE_INTEGER + 1 }).success).toBe(false);
});
