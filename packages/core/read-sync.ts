import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { HarnessError, type CommandReceipt, type HostCommand } from '../contracts/index.ts';
import {
  CURSOR_KEY_UNAVAILABLE,
  DEVICE_GRANT_REVOKED,
  PERSONAL_PROJECT_SCOPE,
  REMOTE_INPUT_DISABLED,
  SYNC_CURSOR_SCHEMA_VERSION,
  SYNC_PAGE_MAX_BYTES,
  SYNC_PAGE_MAX_EVENTS,
  remoteInputSubmitV1Schema,
  remoteOperationApprovalV1Schema,
  syncCursorV1Schema,
  type DeviceGrantV1,
  type SyncCursorV1,
  type SyncDeltaV1,
  type SyncEvidenceDeltaV1,
  type SyncPageV1,
  type SyncTaskDeltaV1,
} from '../contracts/paired-device.ts';
import { capabilityEnabled } from './capability-flags.ts';
import { digest, writeStoreEvent, type Store } from '../storage/store.ts';
import {
  CURSOR_KEY_ENTITY,
  cursorKeyRecordState,
  storedCursorKeyRecord,
  storedDeviceGrant,
  storedSyncArtifacts,
  storedSyncOperation,
  storedSyncThread,
  unapprovedSyncThreadScope,
  type CursorKey,
  type CursorKeyRecord,
} from './read-sync-state.ts';

export { ReadSyncClient } from './read-sync-client.ts';
export type { ReadSyncTransport, RemoteSubmissionResult } from './read-sync-client.ts';

/** M17 bounded read synchronization (S04/S05/S06/D04/D05/D06). The host is
 * the only Store writer; this module only reads the public task/evidence
 * projections and emits ordered deltas signed by a host-custodied cursor key.
 * No native Hermes/Pi session data, credential stores or raw private logs are
 * ever projected (S04/S09). */

const EVIDENCE_EVENT = /artifact|verification|checkpoint|evidence/i;

const denied = (code: string, message: string) => new HarnessError(code, message);
const invalidCursor = () => denied('INVALID_CURSOR', 'The sync cursor is invalid for this device grant.');
const resync = () => denied('RESYNC_REQUIRED', 'The retained source history or schema changed; fetch a new authorized snapshot.');

/** Host-composed admission seam for remote input. It is not a device-facing
 * authority object: the remote surface can only ask the host to admit one
 * exact immutable command, and the host reports whether its durable input and
 * M02 exact-approval bindings are actually active. */
export interface RemoteCommandExecutor {
  command(command: HostCommand): Promise<CommandReceipt>;
  durableInputAvailable(): boolean;
  exactOperationApprovalAvailable(): boolean;
}

const parseWire = <T>(schema: { safeParse(value: unknown): { success: boolean; data?: T } }, value: unknown, message: string): T => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw denied('INVALID_INPUT', message);
  return parsed.data as T;
};

export class ReadSyncHost {
  constructor(private readonly store: Store, private readonly deps: { now?: () => number } = {}, private readonly remoteCommands: RemoteCommandExecutor | null = null) {}
  private now(): number { return (this.deps.now ?? Date.now)(); }
  private enabled() {
    if (!capabilityEnabled('remote.readSyncV1')) throw denied('CAPABILITY_DENIED', 'Remote read synchronization is disabled on this host.');
  }

  /** D04: the cursor signing key lives in the host-custodied Store as a
   * 'hostSecret' entity. The entity body never enters snapshots, event
   * payloads or receipts — the recorded result is the key id only. If the
   * host secret binding cannot be read or written, cursor issuance is
   * BLOCKED with CURSOR_KEY_UNAVAILABLE (HOLD_CURSOR_KEY_CUSTODY). */
  private keyRecord(): CursorKeyRecord {
    const record = storedCursorKeyRecord(this.store);
    if (!record) throw denied(CURSOR_KEY_UNAVAILABLE, 'The host cursor key cannot be bound; remote sync is blocked.');
    return record;
  }
  private ensureKey(): CursorKey {
    try { return this.keyRecord().current; } catch { /* mint below */ }
    // No key yet — mint one inside a host transaction. The event result
    // carries the key id only; material stays inside the entity body.
    const material = randomBytes(32).toString('hex'), keyId = randomBytes(8).toString('hex');
    writeStoreEvent(this.store,'host.cursorKey.issued', () => {
      const existing = cursorKeyRecordState(this.store);
      if (existing.state === 'valid') return { keyId: existing.record!.current.keyId };
      if (existing.state === 'invalid') throw denied(CURSOR_KEY_UNAVAILABLE, 'The host cursor key cannot be bound; remote sync is blocked.');
      this.store.put('hostSecret', CURSOR_KEY_ENTITY, null, { version: 1, current: { keyId, material }, previous: null });
      return { keyId };
    });
    return this.keyRecord().current;
  }
  /** Key rotation keeps the previous key able to verify already-issued
   * cursors; new cursors sign under the current key. */
  rotateCursorKey(): { keyId: string } {
    const record = this.keyRecord();
    const material = randomBytes(32).toString('hex'), keyId = randomBytes(8).toString('hex');
    return writeStoreEvent(this.store,'host.cursorKey.rotated', () => {
      const next: CursorKeyRecord = { version: record.version + 1, current: { keyId, material }, previous: record.current };
      this.store.put('hostSecret', CURSOR_KEY_ENTITY, null, next);
      return { keyId };
    });
  }
  private sign(cursor: SyncCursorV1): string {
    const payload = Buffer.from(JSON.stringify(cursor)).toString('base64url');
    return payload + '.' + createHmac('sha256', Buffer.from(this.keyMaterial(cursor.keyId), 'hex')).update(payload).digest('base64url');
  }
  private keyMaterial(keyId: string): string {
    const record = this.keyRecord();
    if (record.current.keyId === keyId) return record.current.material;
    if (record.previous?.keyId === keyId) return record.previous.material;
    throw invalidCursor();
  }
  private verify(token: string): SyncCursorV1 {
    const [payload, signature, extra] = token.split('.');
    if (!payload || extra !== undefined || !/^[\w-]+$/.test(payload) || !/^[\w-]{43}$/.test(signature ?? '')) throw invalidCursor();
    let decoded: unknown;
    try { decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { throw invalidCursor(); }
    const parsedCursor = syncCursorV1Schema.safeParse(decoded);
    if (!parsedCursor.success) throw invalidCursor();
    const cursor: SyncCursorV1 = parsedCursor.data;
    const material = this.keyMaterial(cursor.keyId);
    const supplied = Buffer.from(signature, 'base64url'), expected = createHmac('sha256', Buffer.from(material, 'hex')).update(payload).digest();
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw invalidCursor();
    return cursor;
  }

  private filterDigest(grant: DeviceGrantV1): string {
    return digest({ scopes: [...grant.scopes].sort(), approvedProjects: [...grant.approvedProjects].sort() });
  }
  private liveGrant(grantId: string): DeviceGrantV1 {
    const grant = storedDeviceGrant(this.store, grantId);
    if (!grant) throw denied('CAPABILITY_DENIED', 'The device grant no longer exists.');
    if (grant.revokedAt) throw denied(DEVICE_GRANT_REVOKED, 'This device grant was revoked.');
    if (grant.expiresAt && Date.parse(grant.expiresAt) <= this.now()) throw denied('CAPABILITY_DENIED', 'This device grant expired.');
    return grant;
  }
  private bind(grant: DeviceGrantV1, cursor: SyncCursorV1) {
    // S06: a stale schema or an expired retention window resyncs; a changed
    // owner, filter or generation is a hard cursor rejection (D02).
    if (cursor.schemaVersion !== SYNC_CURSOR_SCHEMA_VERSION) throw resync();
    if (cursor.owner !== grant.grantId || cursor.deviceGrantGeneration !== grant.grantGeneration || cursor.filterDigest !== this.filterDigest(grant)) throw invalidCursor();
    if (cursor.afterSeq > cursor.snapshotUpperSeq) throw invalidCursor();
    // Continuations read strictly after the cursor, so its own row may have been pruned.
    if (cursor.afterSeq < this.retentionFloor() - 1) throw resync();
  }

  /** Oldest retained source sequence. Anything below it cannot be verified —
   * a cursor positioned there is a verified retention gap, never a filtered
   * one (D03/S06). */
  retentionFloor(): number {
    const row = this.store.db.prepare('SELECT MIN(seq) AS floor FROM events').get() as { floor: number | null };
    return row.floor ?? 0;
  }

  private threadScope(threadId: string): { scope: string; thread: SyncTaskDeltaV1 } | null {
    const thread = storedSyncThread(this.store, threadId);
    if (!thread) return null;
    return {
      scope: thread.projectId ?? PERSONAL_PROJECT_SCOPE,
      thread: { threadId: thread.id, title: thread.title, status: thread.status, epoch: thread.epoch, projectId: thread.projectId ?? null, projectName: thread.projectName, kind: thread.kind ?? 'main', updatedAt: thread.updatedAt },
    };
  }
  private evidenceFor(threadId: string): SyncEvidenceDeltaV1[] {
    return storedSyncArtifacts(this.store, threadId)
      .map(item => ({ artifactId: item.id, threadId: item.threadId, title: item.title, kind: item.kind, revision: item.revision, lifecycle: item.lifecycle, updatedAt: item.updatedAt }));
  }

  /** Emission rules: a task delta for every authorized event under
   * VIEW_TASKS; an evidence delta only for evidence-class events under a
   * separately granted VIEW_EVIDENCE (D03). Foreign-project and
   * unattributable events are filtered — a normal gap, never filled. */
  private authorizedDelta(seq: number, eventType: string, threadId: string | null, grant: DeviceGrantV1): SyncDeltaV1 | null {
    if (!threadId) return null;
    if (unapprovedSyncThreadScope(this.store, threadId, grant.approvedProjects)) return null;
    const target = this.threadScope(threadId);
    if (!target || !grant.approvedProjects.includes(target.scope)) return null;
    if (grant.scopes.includes('VIEW_EVIDENCE') && EVIDENCE_EVENT.test(eventType))
      return { seq, threadId, kind: 'evidence', task: null, evidence: this.evidenceFor(threadId) };
    if (!grant.scopes.includes('VIEW_TASKS')) return null;
    return { seq, threadId, kind: 'task', task: target.thread, evidence: null };
  }

  /** One bounded page over the fixed range (afterSeq, upperSeq]. Scanning
   * stops at the first bound: 1,000 authorized deltas or 1 MiB of payload.
   * The cursor's afterSeq is the last scanned source sequence, so filtered
   * records still advance it (S05). */
  private scan(grant: DeviceGrantV1, keyId: string, afterSeq: number, upperSeq: number): { page: SyncPageV1 } {
    const deltas = new Map<string, SyncDeltaV1>();
    let bytes = 0, scanned = afterSeq, full = false;
    for (;;) {
      const batch = this.store.eventsAfter(scanned, 500);
      if (!batch.length) break;
      let stop = false;
      for (const event of batch) {
        if (event.seq > upperSeq) { stop = true; break; }
        const delta = this.authorizedDelta(event.seq, event.type, event.threadId, grant);
        if (delta) {
          const size = Buffer.byteLength(JSON.stringify(delta));
          // A bound cut stops before this event is emitted; afterSeq stays at
          // the last fully processed sequence so the next page re-reads it.
          // One delta larger than the byte bound can never page — it is
          // dropped like a filtered record so the cursor still advances.
          if (bytes === 0 && deltas.size === 0 && size > SYNC_PAGE_MAX_BYTES) { scanned = event.seq; continue; }
          if (deltas.size >= SYNC_PAGE_MAX_EVENTS || bytes + size > SYNC_PAGE_MAX_BYTES) { full = true; break; }
          const key = `${delta.kind}:${delta.threadId}`;
          deltas.delete(key);
          deltas.set(key, delta);
          bytes += size;
        }
        scanned = event.seq;
      }
      if (full || stop || batch.length < 500) break;
    }
    // Without a bound cut, the whole range was examined — including empty
    // tail space — so the scanned position is the cut itself.
    if (!full) scanned = upperSeq;
    const ordered = [...deltas.values()].sort((a, b) => a.seq - b.seq);
    const complete = !full;
    const cursor: SyncCursorV1 = {
      owner: grant.grantId,
      deviceGrantGeneration: grant.grantGeneration,
      filterDigest: this.filterDigest(grant),
      schemaVersion: SYNC_CURSOR_SCHEMA_VERSION,
      snapshotUpperSeq: upperSeq,
      afterSeq: scanned,
      keyId,
    };
    return {
      page: {
        authority: 'personal',
        deltas: ordered,
        nextCursor: this.sign(cursor),
        complete,
        snapshotUpperSeq: upperSeq,
        afterSeq: scanned,
        sourceTimestamp: new Date(this.now()).toISOString(),
      },
    };
  }

  /** A fresh authorized snapshot: one fixed upper source sequence over the
   * retained range. Deltas are public projections at the cut — replaying the
   * emitted cursor inside the snapshot returns the same slice (S05/D05). */
  snapshot(grant: DeviceGrantV1): SyncPageV1 {
    this.enabled();
    const live = this.liveGrant(grant.grantId);
    const keyId = this.ensureKey().keyId;
    this.store.db.exec('BEGIN');
    try {
      const upperSeq = this.store.sequence;
      const result = this.scan(live, keyId, 0, upperSeq);
      this.liveGrant(live.grantId);
      this.store.db.exec('COMMIT');
      return result.page;
    } catch (error) { try { this.store.db.exec('ROLLBACK'); } catch { /* closed */ } throw error; }
  }

  /** Continue inside the cursor's fixed snapshot cut. A completed cursor
   * returns the same empty remainder — advancing to new source history is an
   * explicit advance() call, never implicit (S05). */
  page(grant: DeviceGrantV1, token: string): SyncPageV1 {
    this.enabled();
    const live = this.liveGrant(grant.grantId);
    const cursor = this.verify(token);
    this.bind(live, cursor);
    if (cursor.afterSeq >= cursor.snapshotUpperSeq) {
      return { authority: 'personal', deltas: [], nextCursor: this.sign(cursor), complete: true, snapshotUpperSeq: cursor.snapshotUpperSeq, afterSeq: cursor.afterSeq, sourceTimestamp: new Date(this.now()).toISOString() };
    }
    this.store.db.exec('BEGIN');
    try {
      const result = this.scan(live, cursor.keyId, cursor.afterSeq, cursor.snapshotUpperSeq);
      this.liveGrant(live.grantId);
      this.store.db.exec('COMMIT');
      return result.page;
    } catch (error) { try { this.store.db.exec('ROLLBACK'); } catch { /* closed */ } throw error; }
  }

  /** Move a completed cursor forward to a new fixed cut at the current
   * sequence. Replaying the old cursor is still valid and unchanged; the new
   * cursor carries a new immutable upper bound. */
  advance(grant: DeviceGrantV1, token: string): SyncPageV1 {
    this.enabled();
    const live = this.liveGrant(grant.grantId);
    const cursor = this.verify(token);
    this.bind(live, cursor);
    if (cursor.afterSeq < cursor.snapshotUpperSeq) throw denied('INVALID_INPUT', 'Finish the current snapshot before advancing its cut.');
    const keyId = this.ensureKey().keyId;
    this.store.db.exec('BEGIN');
    try {
      const upperSeq = this.store.sequence;
      const result = this.scan(live, keyId, cursor.afterSeq, upperSeq);
      this.liveGrant(live.grantId);
      this.store.db.exec('COMMIT');
      return result.page;
    } catch (error) { try { this.store.db.exec('ROLLBACK'); } catch { /* closed */ } throw error; }
  }

  private inputAdmission(kind: 'submit' | 'approve'): RemoteCommandExecutor {
    if (!capabilityEnabled('remote.submitInputV1') || !this.remoteCommands?.durableInputAvailable())
      throw denied(REMOTE_INPUT_DISABLED, 'Remote input submission is disabled until its M09 durable-input and M02 authority contracts are bound and tested.');
    if (!this.remoteCommands.exactOperationApprovalAvailable())
      throw denied(REMOTE_INPUT_DISABLED, kind === 'approve' ? 'Remote operation approval is disabled until its M02 exact-authority contract is active.' : 'Remote input submission is disabled until its M09 durable-input and M02 authority contracts are bound and tested.');
    return this.remoteCommands;
  }

  private inputGrant(grant: DeviceGrantV1): DeviceGrantV1 {
    const live = this.liveGrant(grant.grantId);
    if (live.deviceId !== grant.deviceId || live.grantGeneration !== grant.grantGeneration)
      throw denied(DEVICE_GRANT_REVOKED, 'This device grant was revoked.');
    if (!live.scopes.includes('SUBMIT_INPUT')) throw denied('CAPABILITY_DENIED', 'This device grant does not include input submission.');
    return live;
  }

  private inputThread(grant: DeviceGrantV1, threadId: string): void {
    const target = this.threadScope(threadId);
    if (!target) throw denied('NOT_FOUND', 'The task is unavailable.');
    if (target.thread.kind !== 'main') throw denied('CAPABILITY_DENIED', 'Remote input is limited to main tasks.');
    if (!grant.approvedProjects.includes(target.scope)) throw denied('CAPABILITY_DENIED', 'This device grant does not include the task project.');
  }

  /** S08/D05/T04: submit one exact immutable durable input. Validation,
   * grant generation, scope and project binding all complete before host
   * admission. Retrying with the same inputId replays the host command
   * receipt; it never creates a second input. */
  submitInput(grant: DeviceGrantV1, input: unknown): Promise<CommandReceipt> {
    const executor = this.inputAdmission('submit');
    const live = this.inputGrant(grant);
    const body = parseWire(remoteInputSubmitV1Schema, input, 'A remote input requires an exact input ID, task, content and model.');
    this.inputThread(live, body.threadId);
    const command: HostCommand = {
      id: body.inputId,
      type: 'message.send',
      threadId: body.threadId,
      payload: {
        content: body.content,
        modelId: body.modelId,
        ...(body.thinkingLevel !== undefined ? { thinkingLevel: body.thinkingLevel } : {}),
        ...(body.sendMode !== undefined ? { sendMode: body.sendMode } : {}),
      },
    };
    // Revalidate the generation immediately before admission. Revocation after
    // this point cannot erase an already accepted durable host command, but it
    // stops every later remote submission and read.
    this.inputGrant(live);
    return executor.command(command);
  }

  /** S08: approve exactly one prepared operation at exactly one revision.
   * The wire command carries no broader authority and cannot approve another
   * operation or action as a side effect. */
  approveOperation(grant: DeviceGrantV1, operation: unknown): Promise<CommandReceipt> {
    const executor = this.inputAdmission('approve');
    const live = this.inputGrant(grant);
    const body = parseWire(remoteOperationApprovalV1Schema, operation, 'A remote operation approval requires an exact input ID, task, operation ID and revision.');
    this.inputThread(live, body.threadId);
    const target = storedSyncOperation(this.store, body.operationId);
    if (!target || target.threadId !== body.threadId) throw denied('NOT_FOUND', 'The prepared operation is unavailable.');
    const command: HostCommand = {
      id: body.inputId,
      type: 'operation.approve',
      threadId: body.threadId,
      payload: { operationId: body.operationId, revision: body.revision },
    };
    this.inputGrant(live);
    return executor.command(command);
  }
}
