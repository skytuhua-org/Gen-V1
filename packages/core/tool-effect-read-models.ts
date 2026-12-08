import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { Sha256Hex } from '../contracts/hashing.ts';
import { HarnessError } from "../contracts/index.ts";
import { approvalSchema, toolEffectSchema, type ApprovalV1, type ToolEffectRecord } from "../contracts/tool-effects.ts";
import { effectReadFreshness } from "./effect-recovery.ts";
import { TOOL_COVERAGE_NOTES } from "./tool-authority.ts";
import type { Store } from "../storage/store.ts";
import { checkedAuthorityState, invalidToolAuthorityState, parseAuthorityJson, storedAuthorityThread, storedAuthorityValue } from "./authority-entity-state.ts";

/** Bounded read-only invocation/observation pages through the existing
 * read-model boundary. A scope retains a bounded, immutable observation cut;
 * current owner checks still apply before any captured data is released. */

const target = z.strictObject({ threadId: z.string().min(1).max(200) });
const hash = Sha256Hex;
const scope = target.extend({ scopeKey: hash });
const invocationPageSchema = scope.extend({
  limit: z.number().int().min(1).max(50).default(25),
  cursor: z.string().max(2048).optional(),
  invocationId: z.string().max(400).optional(),
});
const observationQuerySchema = scope.extend({ invocationId: z.string().min(1).max(400) });

/** Public ledger metadata is an explicit allowlist. Private commitments and
 * future host authentication fields stay outside every captured read DTO. */
type PublicOwner = Pick<ToolEffectRecord["owner"], "threadId" | "runId" | "epoch" | "projectId" | "workspaceId" | "accountBinding">;
type PublicTransition = Pick<ToolEffectRecord["transitions"][number], "from" | "to" | "at" | "note">;
export type PublicToolEffect = Pick<ToolEffectRecord, "effectId" | "invocationId" | "attemptId" | "parentInvocationId" | "threadId"
  | "toolId" | "publicRedactedSummary" | "targetPreconditions" | "approvalId" | "state" | "providerReceiptRef"
  | "createdAt" | "updatedAt" | "outcome"> & { owner: PublicOwner; transitions: PublicTransition[] };
export type PublicApproval = Pick<ApprovalV1, "approvalId" | "operationId" | "targetPreconditions"
  | "issuedAt" | "expiresAt" | "remainingUses" | "issuer"> & { owner: PublicOwner };

function publicOwner(owner: ToolEffectRecord["owner"]): PublicOwner {
  return { threadId: owner.threadId, runId: owner.runId, epoch: owner.epoch,
    projectId: owner.projectId, workspaceId: owner.workspaceId, accountBinding: owner.accountBinding };
}
function publicEffect(effect: ToolEffectRecord): PublicToolEffect {
  return {
    effectId: effect.effectId, invocationId: effect.invocationId, attemptId: effect.attemptId,
    parentInvocationId: effect.parentInvocationId, threadId: effect.threadId, toolId: effect.toolId,
    owner: publicOwner(effect.owner), publicRedactedSummary: effect.publicRedactedSummary,
    targetPreconditions: effect.targetPreconditions, approvalId: effect.approvalId, state: effect.state,
    providerReceiptRef: effect.providerReceiptRef, createdAt: effect.createdAt, updatedAt: effect.updatedAt,
    transitions: effect.transitions.map(item => ({ from: item.from, to: item.to, at: item.at,
      ...(item.note === undefined ? {} : { note: item.note }) })),
    ...(effect.outcome === undefined ? {} : { outcome: { ...(effect.outcome.value === undefined ? {} : { value: effect.outcome.value }), ...(effect.outcome.error === undefined ? {} : { error: effect.outcome.error }) } }),
  };
}
function publicApproval(approval: ApprovalV1): PublicApproval {
  return { approvalId: approval.approvalId, operationId: approval.operationId, owner: publicOwner(approval.owner),
    targetPreconditions: approval.targetPreconditions, issuedAt: approval.issuedAt, expiresAt: approval.expiresAt,
    remainingUses: approval.remainingUses, issuer: approval.issuer };
}

interface SnapshotRow { invocationId: string; lastSeq: number; body: string; approval: string | null }
interface Scope { threadId: string; accountId: string | null; projectId: string | null; workspaceId: string | null; revoked: boolean;
  sequence: number; rows: SnapshotRow[]; byId: Map<string, SnapshotRow>; bytes: number }
interface Cursor { scope: string; position: number; filter: string; limit: number }
const MAX_SNAPSHOT_ROWS = 10_000;
const MAX_SCOPE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const effectStateSchema = z.enum(["PREPARED", "DISPATCHED", "SUCCEEDED", "FAILED", "CANCELLED", "DENIED", "UNKNOWN_EXTERNAL_OUTCOME"]);
const transitionSchema = z.strictObject({ from: effectStateSchema.nullable(), to: effectStateSchema, at: z.string(), note: z.string().optional() });
const storedToolEffectSchema = z.looseObject({
  ...toolEffectSchema.shape,
  threadId: z.string(), transitions: z.array(transitionSchema),
  outcome: z.looseObject({ value: z.unknown().optional(), error: z.string().optional() }).optional(),
});
const storedApprovalSchema = z.looseObject(approvalSchema.shape);
const sqlJson = (column: string, path: string): string => `CASE WHEN json_valid(${column})=1 THEN json_extract(${column},'${path}') END`;
const sqlJsonType = (column: string, path: string): string => `CASE WHEN json_valid(${column})=1 THEN json_type(${column},'${path}') END`;

function storedEffect(store: Store, invocationId: string): ToolEffectRecord | null {
  const row = storedAuthorityValue(store, "toolEffect", invocationId);
  if (!row) return null;
  const effect = checkedAuthorityState(storedToolEffectSchema, row.value) as ToolEffectRecord;
  if (effect.invocationId !== invocationId || row.threadId !== effect.threadId) invalidToolAuthorityState();
  return effect;
}
function storedApproval(store: Store, approvalId: string): ApprovalV1 | null {
  const row = storedAuthorityValue(store, "approval", approvalId);
  if (!row) return null;
  const approval = checkedAuthorityState(storedApprovalSchema, row.value) as ApprovalV1;
  if (approval.approvalId !== approvalId || row.threadId !== approval.owner.threadId) invalidToolAuthorityState();
  return approval;
}
function checkedCapturedEffect(body: string, invocationId: string, threadId: string): ToolEffectRecord {
  const effect = checkedAuthorityState(storedToolEffectSchema, parseAuthorityJson(body)) as ToolEffectRecord;
  if (effect.invocationId !== invocationId || effect.threadId !== threadId) invalidToolAuthorityState();
  return effect;
}
function checkedCapturedApproval(body: string, threadId: string, custodyThreadId: string | null): ApprovalV1 {
  const approval = checkedAuthorityState(storedApprovalSchema, parseAuthorityJson(body)) as ApprovalV1;
  if (custodyThreadId !== threadId || approval.owner.threadId !== threadId) invalidToolAuthorityState();
  return approval;
}


export class ToolEffectReadModels {
  readonly authority = "personal" as const;
  private readonly scopes = new Map<string, Scope>();
  private readonly cursorKey = randomBytes(32);
  private snapshotBytes = 0;
  constructor(private readonly store: Store) {}

  private encode(value: Cursor): string {
    const body = Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
    return body + "." + createHmac("sha256", this.cursorKey).update(body).digest("hex");
  }
  private decode(cursor: string, scopeKey: string, filter: string, limit: number, size: number): number {
    try {
      const [body, signature, extra] = cursor.split(".");
      if (!body || !signature || extra !== undefined || !/^[a-f0-9]{64}$/.test(signature)) throw new Error("cursor_signature");
      const expected = createHmac("sha256", this.cursorKey).update(body).digest();
      if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) throw new Error("cursor_signature");
      const value = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Cursor;
      if (!value || Object.keys(value).length !== 4 || value.scope !== scopeKey || value.filter !== filter || value.limit !== limit
        || !Number.isSafeInteger(value.position) || value.position < 0 || value.position > size) throw new Error("cursor_mismatch");
      return value.position;
    } catch {
      throw new HarnessError("RESYNC_REQUIRED", "This ledger cursor no longer matches; reopen the page");
    }
  }

  private dropScope(key: string): void {
    const found = this.scopes.get(key);
    if (found) this.snapshotBytes -= found.bytes;
    this.scopes.delete(key);
  }

  /** Events contain transition metadata, not historical entity bodies. Capture
   * current authorized bodies once, synchronously under the sole host writer.
   * SQL bounds each materialized row before it enters JavaScript memory. */
  private capture(found: Scope): void {
    const malformedEvent = this.store.db.prepare("SELECT 1 AS found FROM events WHERE seq <= ? AND thread_id = ? AND type LIKE 'toolEffect.%' AND CASE WHEN json_valid(payload)<>1 THEN 1 WHEN json_type(payload)<>'object' THEN 1 ELSE 0 END = 1 LIMIT 1")
      .get(found.sequence, found.threadId);
    const malformedEffect = this.store.db.prepare(`SELECT 1 AS found FROM entities e
      WHERE e.kind='toolEffect' AND e.thread_id=? AND CASE WHEN json_valid(e.body)<>1 THEN 1 WHEN json_type(e.body)<>'object' THEN 1 ELSE 0 END = 1
      AND EXISTS (
        SELECT 1 FROM events WHERE seq <= ? AND thread_id = ? AND type LIKE 'toolEffect.%'
          AND json_valid(payload) AND ${sqlJsonType('payload','$.result.invocationId')} = 'text'
          AND COALESCE(${sqlJson('payload','$.result.reused')},0) = 0
          AND ${sqlJson('payload','$.result.state')} IN ('DISPATCHED','PREPARED','DENIED')
          AND ${sqlJson('payload','$.result.invocationId')} = e.id
      ) LIMIT 1`).get(found.threadId, found.sequence, found.threadId);
    if (malformedEvent || malformedEffect) invalidToolAuthorityState();
    const rows = this.store.db.prepare(`
      WITH origins AS (
        SELECT ${sqlJson('payload','$.result.invocationId')} AS id, MIN(seq) AS first_seq
        FROM events WHERE seq <= ? AND thread_id = ? AND type LIKE 'toolEffect.%'
          AND json_valid(payload) AND ${sqlJsonType('payload','$.result.invocationId')} = 'text'
          AND COALESCE(${sqlJson('payload','$.result.reused')},0) = 0
          AND ${sqlJson('payload','$.result.state')} IN ('DISPATCHED','PREPARED','DENIED')
        GROUP BY ${sqlJson('payload','$.result.invocationId')}
      ), captured AS (
        SELECT e.id, origins.first_seq, e.body, a.body AS approval, a.thread_id AS approvalThreadId,
          length(CAST(e.body AS BLOB)) + COALESCE(length(CAST(a.body AS BLOB)),0) AS bytes
        FROM origins JOIN entities e ON e.kind='toolEffect' AND e.id=origins.id
        LEFT JOIN entities a ON a.kind='approval' AND a.id=${sqlJson('e.body','$.approvalId')}
        WHERE e.thread_id = ? AND json_valid(e.body) AND ${sqlJson('e.body','$.threadId')} = ?
          AND ${sqlJson('e.body','$.owner.threadId')} = ?
          AND ${sqlJson('e.body','$.owner.accountBinding')} IS ?
          AND ${sqlJson('e.body','$.owner.projectId')} IS ?
          AND ${sqlJson('e.body','$.owner.workspaceId')} IS ?
      )
      SELECT id, first_seq, bytes, approvalThreadId,
        CASE WHEN bytes <= ? THEN body END AS body,
        CASE WHEN bytes <= ? THEN approval END AS approval
      FROM captured ORDER BY first_seq,id LIMIT ?
    `).iterate(found.sequence, found.threadId, found.threadId, found.threadId, found.threadId,
      found.accountId, found.projectId, found.workspaceId, MAX_SCOPE_BYTES, MAX_SCOPE_BYTES, MAX_SNAPSHOT_ROWS + 1);
    for (const value of rows) {
      const row = value as { id: string; first_seq: number; bytes: number; body: string | null; approval: string | null; approvalThreadId: string | null };
      if (found.rows.length >= MAX_SNAPSHOT_ROWS || row.body === null || found.bytes + row.bytes > MAX_SCOPE_BYTES)
        throw new HarnessError("LEDGER_SNAPSHOT_LIMIT", "This ledger view exceeds the bounded snapshot limit; no partial view was opened");
      const body = JSON.stringify(publicEffect(checkedCapturedEffect(row.body, row.id, found.threadId)));
      const approval = row.approval ? JSON.stringify(publicApproval(checkedCapturedApproval(row.approval, found.threadId, row.approvalThreadId))) : null;
      const entry = { invocationId: row.id, lastSeq: row.first_seq, body, approval };
      found.rows.push(entry); found.byId.set(row.id, entry); found.bytes += row.bytes;
    }
  }

  private scoped(scopeKey: string, threadId: string): Scope {
    const found = this.scopes.get(scopeKey);
    if (!found || found.revoked || found.threadId !== threadId)
      throw new HarnessError("RESYNC_REQUIRED", "This ledger view expired; reopen it");
    const current = storedAuthorityThread(this.store, found.threadId);
    if (!current || current.id !== found.threadId || (current.accountId ?? null) !== found.accountId
      || (current.projectId ?? null) !== found.projectId || (current.workspaceId ?? null) !== found.workspaceId) {
      found.revoked = true;
      this.dropScope(scopeKey);
      throw new HarnessError("RESYNC_REQUIRED", "This ledger owner changed; reopen the view");
    }
    return found;
  }

  private owns(effect: ToolEffectRecord, found: Scope): boolean {
    return effect.threadId === found.threadId && effect.owner.threadId === found.threadId
      && effect.owner.accountBinding === found.accountId && effect.owner.projectId === found.projectId
      && effect.owner.workspaceId === found.workspaceId;
  }

  /** Opens an owner-fenced view of a thread's ledger. */
  context(input: unknown): { authority: "personal"; threadId: string; scopeKey: string; sequence: number; coverage: string[]; freshness: "CURRENT" | "STALE" | "INDETERMINATE" } {
    const parsed = target.parse(input);
    const thread = storedAuthorityThread(this.store, parsed.threadId);
    if (!thread || thread.id !== parsed.threadId) throw new HarnessError("NOT_FOUND", "Thread unavailable");
    const scopeKey = randomBytes(32).toString("hex");
    const found: Scope = { threadId: thread.id, accountId: thread.accountId ?? null, projectId: thread.projectId ?? null,
      workspaceId: thread.workspaceId ?? null, revoked: false, sequence: this.store.sequence, rows: [], byId: new Map(), bytes: 0 };
    this.capture(found);
    while (this.scopes.size && (this.scopes.size >= 512 || this.snapshotBytes + found.bytes > MAX_TOTAL_BYTES))
      this.dropScope(this.scopes.keys().next().value!);
    this.scopes.set(scopeKey, found); this.snapshotBytes += found.bytes;
    return { authority: this.authority, threadId: thread.id, scopeKey, sequence: found.sequence, coverage: TOOL_COVERAGE_NOTES, freshness: "CURRENT" };
  }

  /** Pages one captured view. Refresh requires a new context; later settlement
   * is historical data for a newer view, never a mutation of this cursor cut. */
  invocations(input: unknown): { effects: (PublicToolEffect & { lastSeq: number })[]; nextCursor: string | null; freshness: "CURRENT" | "STALE" | "INDETERMINATE"; sequence: number } {
    const parsed = invocationPageSchema.parse(input);
    const found = this.scoped(parsed.scopeKey, parsed.threadId);
    const filter = parsed.invocationId ?? "";
    let position = parsed.cursor ? this.decode(parsed.cursor, parsed.scopeKey, filter, parsed.limit, found.rows.length) : 0;
    const effects: (PublicToolEffect & { lastSeq: number })[] = [];
    while (position < found.rows.length && effects.length < parsed.limit) {
      const row = found.rows[position++]!;
      if (filter && row.invocationId !== filter) continue;
      const current = storedEffect(this.store, row.invocationId);
      if (!current || !this.owns(current, found)) continue;
      const effect = JSON.parse(row.body) as PublicToolEffect;
      effects.push({ ...effect, lastSeq: row.lastSeq });
    }
    const nextCursor = position < found.rows.length ? this.encode({ scope: parsed.scopeKey, position, filter, limit: parsed.limit }) : null;
    return { effects, nextCursor, freshness: effectReadFreshness(this.store, found.sequence), sequence: found.sequence };
  }

  /** Returns one effect with its retained transitions and the approval that
   * consumed it — no cross-owner reads. */
  observations(input: unknown): { effect: PublicToolEffect; approval: PublicApproval | null; freshness: "CURRENT" | "STALE" | "INDETERMINATE" } {
    const parsed = observationQuerySchema.parse(input);
    const found = this.scoped(parsed.scopeKey, parsed.threadId);
    const row = found.byId.get(parsed.invocationId);
    const current = storedEffect(this.store, parsed.invocationId);
    if (!row || !current || !this.owns(current, found)) throw new HarnessError("NOT_FOUND", "Tool effect unavailable");
    const effect = JSON.parse(row.body) as PublicToolEffect;
    const capturedApproval = row.approval ? JSON.parse(row.approval) as PublicApproval : null;
    const currentApproval = capturedApproval ? storedApproval(this.store, capturedApproval.approvalId) : null;
    const ownsApproval = (approval: { owner: PublicOwner } | null): boolean => Boolean(approval
      && approval.owner.threadId === effect.owner.threadId && approval.owner.runId === effect.owner.runId
      && approval.owner.epoch === effect.owner.epoch && approval.owner.accountBinding === effect.owner.accountBinding
      && approval.owner.projectId === effect.owner.projectId && approval.owner.workspaceId === effect.owner.workspaceId);
    const approval = ownsApproval(capturedApproval) && ownsApproval(currentApproval) ? capturedApproval : null;
    return { effect, approval, freshness: effectReadFreshness(this.store, found.sequence) };
  }

  dispose(): void { this.scopes.clear(); this.snapshotBytes = 0; }
}
