import { randomUUID } from 'node:crypto';
import { HarnessError, type CommandReceipt } from '../contracts/index.ts';
import {
  REMOTE_INPUT_DISABLED,
  syncPageV1Schema,
  type RemoteInputSubmitV1,
  type RemoteOperationApprovalV1,
  type RemoteViewStatus,
  type SyncEvidenceDeltaV1,
  type SyncPageV1,
  type SyncTaskDeltaV1,
} from '../contracts/paired-device.ts';


/** C4/U02/U03/S07/S10: the bounded remote client. It applies a page only
 * after the whole bounded page validates against the request generation that
 * produced it — older request responses are discarded client-side (S05).
 * Canonical task facts and unsent drafts stay strictly separate: drafts are
 * editable offline, never execute offline, and are never mistaken for
 * delivered instructions. S09: cached artifacts are device-scoped and cleared
 * explicitly; already downloaded bytes cannot be remotely undisclosed. */
export interface ReadSyncTransport {
  snapshot(): Promise<SyncPageV1>;
  page(cursor: string): Promise<SyncPageV1>;
  advance(cursor: string): Promise<SyncPageV1>;
  submitInput?(input: RemoteInputSubmitV1): Promise<CommandReceipt>;
  approveOperation?(input: RemoteOperationApprovalV1): Promise<CommandReceipt>;
}

export type RemoteSubmissionResult =
  | { submitted: true; receipt: CommandReceipt }
  | { submitted: false; reason: string };

const REMOTE_STALE_AFTER_MS = 30_000;

export class ReadSyncClient {
  readonly tasks = new Map<string, SyncTaskDeltaV1>();
  readonly evidence = new Map<string, SyncEvidenceDeltaV1>();
  readonly drafts = new Map<string, string>();
  status: RemoteViewStatus = 'OFFLINE';
  sourceTimestamp: string | null = null;
  lastError: string | null = null;
  private cursor: string | null = null;
  private appliedSeq = 0;
  private requestGeneration = 0;
  private readonly draftInputIds = new Map<string, { text: string; inputId: string }>();

  /** The generation a new page request is issued under; a response carrying
   * an older generation is stale and ignored by the client (S05). */
  nextGeneration(): number { return this.requestGeneration; }

  /** Validate then apply a whole bounded page. Returns the disposition —
   * 'stale' when the response belongs to an older request generation or a
   * lower source position, 'invalid' when it fails the wire contract. */
  acceptPage(generation: number, page: unknown): 'applied' | 'stale' | 'invalid' {
    if (generation < this.requestGeneration) return 'stale';
    const parsed = syncPageV1Schema.safeParse(page);
    if (!parsed.success) return 'invalid';
    const value = parsed.data;
    if (value.afterSeq < this.appliedSeq) return 'stale';
    for (const delta of value.deltas) {
      if (delta.task) this.tasks.set(delta.threadId, delta.task);
      if (delta.evidence) for (const item of delta.evidence) this.evidence.set(item.artifactId, item);
    }
    this.appliedSeq = value.afterSeq;
    this.cursor = value.nextCursor;
    this.sourceTimestamp = value.sourceTimestamp;
    return 'applied';
  }

  private async pump(transport: ReadSyncTransport, first: SyncPageV1, generation: number): Promise<void> {
    let page: SyncPageV1 | null = first;
    while (page) {
      const accepted = this.acceptPage(generation, page);
      if (accepted === 'invalid') throw new HarnessError('INVALID_CURSOR', 'The remote page failed validation.');
      if (accepted === 'stale') return;
      if (!page.nextCursor || page.complete) return;
      page = await transport.page(page.nextCursor);
    }
  }

  /** Full authorized snapshot then bounded pages to the cut. A RESYNC during
   * paging restarts from a fresh snapshot — never a silent gap (S06/U03). */
  async sync(transport: ReadSyncTransport): Promise<RemoteViewStatus> {
    const generation = ++this.requestGeneration;
    this.status = 'RESYNCING';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        // A fresh snapshot cut supersedes the old source position; cached
        // task/evidence rows stay until new pages replace them (U02).
        this.appliedSeq = 0;
        this.cursor = null;
        const first = await transport.snapshot();
        await this.pump(transport, first, generation);
        if (generation !== this.requestGeneration) return this.status;
        this.status = 'SYNCED';
        this.lastError = null;
        this.bindInputTransport(transport);
        return this.status;
      } catch (error) {
        if (generation !== this.requestGeneration) return this.status;
        if (!(error instanceof HarnessError && error.code === 'RESYNC_REQUIRED')) {
          this.lastError = error instanceof Error ? error.message : String(error);
          this.status = 'OFFLINE';
          return this.status;
        }
        this.status = 'RESYNCING';
      }
    }
    this.lastError = 'Repeated resynchronization requests.';
    return this.status;
  }

  /** Incremental refresh after a completed snapshot. RESYNC_REQUIRED marks
   * the view RESYNCING and falls back to a fresh authorized snapshot. */
  async refresh(transport: ReadSyncTransport): Promise<RemoteViewStatus> {
    if (!this.cursor) return this.sync(transport);
    const generation = ++this.requestGeneration;
    try {
      const first = await transport.advance(this.cursor);
      await this.pump(transport, first, generation);
      if (generation !== this.requestGeneration) return this.status;
      this.status = 'SYNCED';
      this.lastError = null;
      this.bindInputTransport(transport);
    } catch (error) {
      if (generation !== this.requestGeneration) return this.status;
      const code = error instanceof HarnessError ? error.code : '';
      if (code === 'RESYNC_REQUIRED') { this.status = 'RESYNCING'; return this.sync(transport); }
      this.lastError = error instanceof Error ? error.message : String(error);
      this.status = 'OFFLINE';
    }
    return this.status;
  }

  /** U02: staleness is a view presentation, not a mutation. The source
   * timestamp shown is the host's snapshot-cut time. */
  freshness(nowMs: number): RemoteViewStatus {
    if (this.status === 'OFFLINE' || this.status === 'RESYNCING') return this.status;
    if (this.sourceTimestamp === null) return this.status;
    return nowMs - Date.parse(this.sourceTimestamp) > REMOTE_STALE_AFTER_MS ? 'STALE' : this.status;
  }

  /** S07/U03/T04: unsent drafts stay editable and separate from canonical
   * facts; they can never confirm a task action. When the transport exposes
   * input admission, submission uses one stable immutable input ID for exact
   * retries of unchanged text. Editing the text requires a new input ID. A
   * network/uncertain failure preserves the draft, so replaying it cannot
   * create a second host input. */
  saveDraft(threadId: string, text: string): void {
    this.drafts.set(threadId, text);
    if (this.draftInputIds.get(threadId)?.text !== text) this.draftInputIds.delete(threadId);
  }
  async submitDraft(threadId: string, options: { modelId: string; thinkingLevel?: string | null; sendMode?: 'NOW' | 'AFTER_CURRENT' }): Promise<RemoteSubmissionResult> {
    const text = this.drafts.get(threadId);
    if (!text) return { submitted: false, reason: 'NOT_FOUND' };
    if (!options.modelId) return { submitted: false, reason: 'INVALID_INPUT' };
    if (!this.submitInputTransport) return { submitted: false, reason: REMOTE_INPUT_DISABLED };
    if (!this.cursor || !this.tasks.has(threadId)) return { submitted: false, reason: 'RESYNC_REQUIRED' };
    let identity = this.draftInputIds.get(threadId);
    if (!identity) { identity = { text, inputId: randomUUID() }; this.draftInputIds.set(threadId, identity); }
    try {
      const receipt = await this.submitInputTransport({ inputId: identity.inputId, threadId, content: text, modelId: options.modelId,
        ...(options.thinkingLevel !== undefined ? { thinkingLevel: options.thinkingLevel } : {}), ...(options.sendMode !== undefined ? { sendMode: options.sendMode } : {}) });
      this.drafts.delete(threadId);
      this.draftInputIds.delete(threadId);
      return { submitted: true, receipt };
    } catch (error) {
      return { submitted: false, reason: error instanceof HarnessError ? error.code : 'OFFLINE' };
    }
  }

  private submitInputTransport: ReadSyncTransport['submitInput'] | undefined;
  private approveOperationTransport: ReadSyncTransport['approveOperation'] | undefined;
  private bindInputTransport(transport: ReadSyncTransport): void {
    this.submitInputTransport = transport.submitInput?.bind(transport);
    this.approveOperationTransport = transport.approveOperation?.bind(transport);
  }

  /** Approve exactly one prepared operation/revision through the same
   * idempotent host-command path. The caller supplies the stable inputId so
   * an uncertain retry is byte-identical and cannot broaden approval. */
  async approveOperation(input: RemoteOperationApprovalV1): Promise<RemoteSubmissionResult> {
    if (!this.approveOperationTransport) return { submitted: false, reason: REMOTE_INPUT_DISABLED };
    try {
      return { submitted: true, receipt: await this.approveOperationTransport(input) };
    } catch (error) {
      return { submitted: false, reason: error instanceof HarnessError ? error.code : 'OFFLINE' };
    }
  }

  /** S09: explicit device-scoped cache clear. Local drafts are retained —
   * they are unsent local state, not host data. */
  clearCache(): void {
    // A response issued before the explicit clear cannot restore host rows.
    this.requestGeneration++;
    this.tasks.clear();
    this.evidence.clear();
    this.cursor = null;
    this.appliedSeq = 0;
    this.sourceTimestamp = null;
    this.status = 'OFFLINE';
  }
}
