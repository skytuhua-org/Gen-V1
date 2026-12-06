import { z } from "zod";
import {
  HarnessError,
  type InputRequest,
  type Operation,
  type RunContext,
  type Snapshot,
  type Thread,
  type ToolCall,
} from "../contracts/index.ts";
import type { CompletedWriteReceipt, WriteHookDiagnostic } from "../contracts/index.ts";
import type { SendModeV1 } from "../contracts/source-selection.ts";
import type { UiPreferences } from "../contracts/preferences.ts";
import type { SkillActor, SkillChangeResult } from "../contracts/skills.ts";
import type { HermesSourceLibrary } from "../runtime-hermes/library.ts";
import type { Store } from "../storage/store.ts";
import type { LearningCoordinator, LearningJob, LearningOutcome, LearningToolResult } from "./learning.ts";
import type { ToolEffectLedger } from "./tool-effects.ts";
import { searchSessions } from "./learning-context.ts";
import { applySkillOperations, listSkills, viewSkill, viewSkillProposal } from "./skills.ts";
import type { WorkbenchQueuedInput } from "./source-workbench.ts";

type Outbox = WorkbenchQueuedInput & {
  messageId?: string;
  completedWrite?: CompletedWriteReceipt;
  hookClaimed?: boolean;
  hookDiagnostic?: WriteHookDiagnostic;
  sendMode?: SendModeV1;
};

const text = (p: Record<string, unknown>, key: string, max = 128 * 1024): string => {
  if (typeof p[key] !== "string" || !(p[key] as string).trim() || Buffer.byteLength(p[key] as string) > max)
    throw new HarnessError("INVALID_INPUT", key + " must be a nonempty string within its size limit");
  return p[key] as string;
};
const now = () => new Date().toISOString();

function invalidLearningState(): never {
  throw new HarnessError("LEARNING_STORE_INVALID", "Durable learning authority state is invalid.");
}
function learningJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidLearningState(); }
}
function checkedLearningState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidLearningState();
  return parsed.data;
}
function learningRow(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare("SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?").get(kind, id) as { threadId: string | null; body: string } | undefined;
  return row === undefined ? null : { threadId: row.threadId, value: learningJson(row.body) };
}
const learningThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative(), runId: z.string().nullable().optional(),
  status: z.enum(["ready", "working", "awaiting_input", "stopped", "interrupted", "completed", "failed"]),
  modelId: z.string().nullable().optional(), thinkingLevel: z.string().nullable().optional(), accountId: z.string().nullable().optional(),
  kind: z.enum(["main", "side", "delegate"]).optional(), sideParentId: z.string().nullable().optional(), mode: z.enum(["plan", "build"]).optional(),
});
function storedLearningThread(store: Store, threadId: string): Thread | null {
  const row = learningRow(store, "thread", threadId);
  if (!row) return null;
  const thread = checkedLearningState(learningThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidLearningState();
  return thread;
}
function learningArchived(store: Store, threadId: string): boolean {
  const row = store.db.prepare("SELECT body FROM entities WHERE kind=? AND id=?").get("archivedThread", threadId) as { body: string } | undefined;
  if (!row) return false;
  return Boolean(learningJson(row.body));
}
const learningActiveThreadSchema = z.looseObject({ id: z.string().min(1), runId: z.string().nullable().optional() });
function storedLearningActiveThreads(store: Store): { id: string; runId?: string | null }[] {
  const rows = store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid").all("thread") as { id: string; threadId: string | null; body: string }[];
  return rows.map((row) => {
    const thread = checkedLearningState(learningActiveThreadSchema, learningJson(row.body));
    if (thread.id !== row.id || row.threadId !== row.id) invalidLearningState();
    return thread;
  });
}
const learningOperationSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1),
  status: z.enum(["prepared", "running", "succeeded", "failed", "cancelled", "unknown"]),
});
function storedLearningOperations(store: Store, threadId: string): Operation[] {
  const rows = store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid").all("operation", threadId) as { id: string; threadId: string | null; body: string }[];
  return rows.map((row) => {
    const operation = checkedLearningState(learningOperationSchema, learningJson(row.body)) as unknown as Operation;
    if (operation.id !== row.id || operation.threadId !== threadId || row.threadId !== threadId) invalidLearningState();
    return operation;
  });
}
const learningReviewSchema = z.looseObject({
  sourceThreadId: z.string().min(1), sourceRunId: z.string().min(1), modelId: z.string(), accountId: z.string().nullable(),
  status: z.enum(["reviewing", "completed", "settled", "cancelled", "failed", "limit", "timeout"]), startedAt: z.string(), finishedAt: z.string().optional(),
  toolCalls: z.number().int().nonnegative(), inputBytes: z.number().nonnegative(), appliedChanges: z.number().int().nonnegative(),
  usage: z.looseObject({}).optional(), error: z.string().optional(), cleanupConfirmed: z.boolean().optional(), engine: z.literal("hermes-source").optional(), summary: z.string().optional(),
});
const learningStatusSchema = z.looseObject({
  supported: z.boolean(), status: z.enum(["idle", "reviewing", "blocked"]), lastReview: learningReviewSchema.nullable(), lastCuratedAt: z.string().optional(),
});
function storedLearningStatus(store: Store): Snapshot["learning"] | null {
  const row = learningRow(store, "learningStatus", "global");
  if (!row) return null;
  if (row.threadId !== null) invalidLearningState();
  return checkedLearningState(learningStatusSchema, row.value) as Snapshot["learning"];
}
const learningRequestSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), status: z.string(),
  detailRequests: z.array(z.looseObject({ id: z.string().min(1), status: z.enum(["pending", "resolved", "failed"]) })).optional(),
});
const learningOutboxSchema = z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), runId: z.string().nullable().optional(), status: z.string() });
function storedLearningPendingRequests(store: Store, threadId: string): InputRequest[] {
  const rows = store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid").all("request", threadId) as { id: string; threadId: string | null; body: string }[];
  return rows.flatMap((row) => {
    const value = learningJson(row.body);
    if (!value || typeof value !== "object" || Array.isArray(value)) invalidLearningState();
    if ((value as { status?: unknown }).status !== "pending") return [];
    const request = checkedLearningState(learningRequestSchema, value) as unknown as InputRequest;
    if (request.id !== row.id || request.threadId !== threadId || row.threadId !== threadId) invalidLearningState();
    return [request];
  });
}
function storedLearningRunOutbox(store: Store, id: string, threadId: string, runId: string): Outbox | null {
  const row = learningRow(store, "outbox", id);
  if (!row) return null;
  if (!row.value || typeof row.value !== "object" || Array.isArray(row.value) || (row.value as { runId?: unknown }).runId !== runId) return null;
  const input = checkedLearningState(learningOutboxSchema, row.value) as unknown as Outbox;
  if (input.id !== id || input.threadId !== threadId || row.threadId !== threadId) invalidLearningState();
  return input;
}

/** Cross-domain calls a `ServiceSkills` needs back into `Service`. */
export interface ServiceSkillsHost {
  store: Store;
  learning: LearningCoordinator;
  effects: ToolEffectLedger;
  /** Thread → calls-since-last-review counter; shared so curators see one count. */
  learningCalls: Map<string, number>;
  learningSupported(): boolean;
  isClosed(): boolean;
  thread(id: string): Thread;
  hasGate(id: string): boolean;
  preferences(): UiPreferences;
  source(): { library: Pick<HermesSourceLibrary, "view" | "proposal"> } | undefined;
}

/**
 * The skills/learning-tool domain: skill detail + proposal views, the skill tool
 * the agent and the learning review call, and the learning job's
 * tool/result/failure plumbing.
 */
export class ServiceSkills {
  constructor(private readonly host: ServiceSkillsHost) {}

  detail(name: string, options: Parameters<typeof viewSkill>[2] = {}) {
    const { host } = this;
    return host.source() ? host.source()!.library.view(name, options) : viewSkill(host.store, name, options);
  }

  proposal(id: string) {
    const { host } = this;
    return host.source() ? host.source()!.library.proposal(id) : viewSkillProposal(host.store, id);
  }

  actor(kind: SkillActor["kind"], ctx?: RunContext): SkillActor {
    return {
      kind,
      ...(ctx
        ? {
            threadId: ctx.threadId,
            runId: ctx.runId,
            evidence: storedLearningOperations(this.host.store, ctx.threadId)
              .filter((op) => op.status === "succeeded")
              .slice(-8)
              .map((op) => op.id),
          }
        : {}),
    };
  }

  tool(call: ToolCall, actor: SkillActor, readVersions?: Map<string, number>): LearningToolResult {
    const { host } = this;
    const a = call.args,
      allowed =
        call.name === "skills_list"
          ? ["query", "category", "offset", "limit"]
          : call.name === "skill_view"
            ? ["name", "path", "revision", "versionOffset"]
            : ["operations", "commandId"];
    if (Object.keys(a).some((key) => !allowed.includes(key))) throw new HarnessError("INVALID_SKILL", "Unsupported skill tool argument.");
    if (call.name === "skills_list") return { value: listSkills(host.store, a) };
    if (call.name === "skill_view") {
      const name = text(a, "name", 64),
        options = {
          ...(a.path === undefined ? {} : { path: text(a, "path", 1024) }),
          ...(a.revision === undefined ? {} : { revision: a.revision as number }),
          ...(a.versionOffset === undefined ? {} : { versionOffset: a.versionOffset as number }),
          useId: actor.runId,
        };
      let value!: ReturnType<typeof viewSkill>;
      host.store.internal("skill.viewed", actor.threadId ?? null, () => {
        value = viewSkill(host.store, name, options);
        return { name, revision: value.skill.revision };
      });
      if (readVersions) readVersions.set(name + (a.path && a.path !== "SKILL.md" ? "/" + String(a.path) : ""), value.skill.revision);
      return {
        value: {
          skill: value.skill,
          content: value.content,
          files: value.files,
          ...(a.versionOffset === undefined ? {} : { versions: value.versions, nextVersionOffset: value.nextVersionOffset }),
        },
      };
    }
    let committed = 0;
    const apply = () => {
      const result = applySkillOperations(host.store, a.operations, actor, {
        requireApproval: host.preferences().learningApproval,
        readVersions,
      });
      if (result.status === "applied") committed = result.appliedOperations ?? result.changes.length;
      return result;
    };
    const result = (
      a.commandId === undefined
        ? host.store.internal("skill.managed", actor.threadId ?? null, apply)
        : host.store.command({ id: text(a, "commandId", 200), type: "skill_manage", threadId: actor.threadId, payload: a }, apply).result
    ) as SkillChangeResult;
    if (actor.threadId && committed) host.learningCalls.set(actor.threadId, 0);
    return { value: result, appliedChanges: committed };
  }

  private assertLearningSource(job: LearningJob): Thread {
    const { host } = this;
    host.learning.assertCurrent(job);
    const source = storedLearningThread(host.store, job.source.threadId);
    if (!source || learningArchived(host.store, job.source.threadId)) throw new HarnessError("NOT_FOUND", "Thread unavailable");
    if (
      host.isClosed() ||
      source.epoch !== job.source.epoch ||
      source.runId ||
      !["ready", "completed"].includes(source.status) ||
      storedLearningActiveThreads(host.store).some((thread) => thread.runId) ||
      host.hasGate(source.id) ||
      storedLearningOperations(host.store, source.id).some((op) => ["prepared", "running", "unknown"].includes(op.status))
    )
      throw new HarnessError("CANCELLED_RUN", "The source task changed during learning.");
    return source;
  }

  learningTool(call: ToolCall, job: LearningJob, reads: Map<string, number>): LearningToolResult {
    const { host } = this;
    host.effects.assertAdmissionsEnabled();
    this.assertLearningSource(job);
    if (!host.preferences().learningEnabled) throw new HarnessError("CANCELLED_RUN", "Automatic learning was disabled.");
    if (call.name === "session_search") return { value: searchSessions(host.store, call.args) };
    try {
      return this.tool(call, this.actor("agent", job.source), reads);
    } catch (error) {
      if (
        error instanceof HarnessError &&
        ["INVALID_SKILL", "STALE_SKILL", "SKILL_READ_REQUIRED", "SKILL_PROTECTED", "SKILL_DISABLED", "NOT_FOUND", "SKILL_FULL"].includes(error.code)
      )
        return { value: { error: { code: error.code, message: error.message } } };
      throw error;
    }
  }

  learningResult(job: LearningJob, outcome: LearningOutcome): void {
    const { host } = this;
    host.store.internal("learning.finished", job.source.threadId, () => {
      const old = storedLearningStatus(host.store);
      host.store.put("learningStatus", "global", null, {
        ...old,
        supported: host.learningSupported(),
        status: outcome.cleanupConfirmed === false ? "blocked" : "idle",
        lastReview: {
          sourceThreadId: job.source.threadId,
          sourceRunId: job.source.runId,
          modelId: job.modelId,
          accountId: job.accountId,
          startedAt: old?.lastReview?.startedAt ?? now(),
          finishedAt: now(),
          ...outcome,
        },
      });
    });
  }

  /** Called inside the same transaction as terminal authority changes. */
  failUnansweredDetails(ctx: RunContext, error: string): void {
    const { host } = this;
    for (const request of storedLearningPendingRequests(host.store, ctx.threadId)) {
      let changed = false;
      const details = request.detailRequests?.map((detail) => {
        if (detail.status !== "pending") return detail;
        const input = storedLearningRunOutbox(host.store, detail.id, ctx.threadId, ctx.runId);
        if (!input) return detail;
        changed = true;
        return { ...detail, status: "failed" as const, error };
      });
      if (changed) host.store.put("request", request.id, ctx.threadId, { ...request, detailRequests: details });
    }
  }
}
