import { randomUUID } from "node:crypto";
import { HarnessError, type RunContext, type RuntimeCallbacks, type RuntimeEvent } from "../contracts/index.ts";

export interface ToolRequest { type: "tool.call"; requestId: string; ctx: RunContext; toolCallId: string; name: string; args: Record<string, unknown> }
export interface ToolReply { type: "tool.result"; requestId: string; ctx: RunContext; toolCallId: string; value?: unknown; error?: string }

interface WorkerResponseMessage { type: "response"; requestId: string; value?: unknown; error?: string; code?: string }
interface WorkerReadyMessage { type: "ready"; ctx: RunContext; tools: string[] }
interface WorkerEventMessage { type: "event"; ctx: RunContext; event: RuntimeEvent }
interface WorkerAttemptUsageMessage { type: "usage.attempt"; ctx: RunContext; attemptUsage: unknown }
export type WorkerHostMessage = WorkerResponseMessage | WorkerReadyMessage | WorkerEventMessage | WorkerAttemptUsageMessage | ToolRequest;

type UnknownRecord = Record<string, unknown>;
const asRecord = (value: unknown): UnknownRecord | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : null;
const hasContextFields = (record: UnknownRecord): boolean => {
  const epoch = record.epoch;
  return typeof record.threadId === "string" && record.threadId.length > 0 &&
    typeof record.runId === "string" && record.runId.length > 0 &&
    typeof epoch === "number" && Number.isSafeInteger(epoch) && epoch >= 0;
};
const isRunContext = (value: unknown): value is RunContext => {
  const record = asRecord(value);
  return !!record && hasContextFields(record);
};
const isRuntimeEvent = (value: unknown): value is RuntimeEvent => {
  const record = asRecord(value);
  return !!record && typeof record.type === "string" && record.type.length > 0 && hasContextFields(record);
};
const isToolRequest = (value: unknown): value is ToolRequest => {
  const record = asRecord(value);
  return !!record && record.type === "tool.call" && typeof record.requestId === "string" && record.requestId.length > 0 &&
    isRunContext(record.ctx) && typeof record.toolCallId === "string" && record.toolCallId.length > 0 &&
    typeof record.name === "string" && record.name.length > 0 && asRecord(record.args) !== null;
};

/** Narrows host-received worker IPC without trusting object identity across the process boundary. */
export function parseWorkerHostMessage(value: unknown): WorkerHostMessage | null {
  const record = asRecord(value);
  if (!record) return null;
  switch (record.type) {
    case "response":
      if (typeof record.requestId !== "string" || record.requestId.length === 0) return null;
      if (record.error !== undefined && typeof record.error !== "string") return null;
      if (record.code !== undefined && typeof record.code !== "string") return null;
      return {
        type: "response", requestId: record.requestId,
        ...("value" in record ? { value: record.value } : {}),
        ...(record.error !== undefined ? { error: record.error } : {}),
        ...(record.code !== undefined ? { code: record.code } : {}),
      };
    case "ready":
      if (!isRunContext(record.ctx) || !Array.isArray(record.tools) || record.tools.some(tool => typeof tool !== "string")) return null;
      return { type: "ready", ctx: record.ctx, tools: record.tools };
    case "event":
      if (!isRunContext(record.ctx) || !isRuntimeEvent(record.event)) return null;
      return { type: "event", ctx: record.ctx, event: record.event };
    case "usage.attempt":
      if (!isRunContext(record.ctx)) return null;
      return { type: "usage.attempt", ctx: record.ctx, attemptUsage: record.attemptUsage };
    case "tool.call":
      return isToolRequest(record) ? record : null;
    default:
      return null;
  }
}

export function sameContext(a: RunContext | undefined, b: RunContext): boolean {
  return !!a && a.threadId === b.threadId && a.runId === b.runId && a.epoch === b.epoch;
}

export async function routeToolCall(request: ToolRequest, expected: RunContext, allowed: ReadonlySet<string>, onTool: RuntimeCallbacks["onTool"]): Promise<ToolReply> {
  if (!sameContext(request.ctx, expected)) throw new HarnessError("PI_STALE_RUN", "Stale tool IPC context.");
  if (!allowed.has(request.name)) throw new HarnessError("PI_TOOL_DENIED", "Tool is not in the host allowlist.");
  if (!request.requestId || !request.toolCallId || typeof request.args !== "object" || !request.args || Array.isArray(request.args)) throw new HarnessError("PI_IPC_INVALID", "Invalid tool IPC request.");
  const call = { name: request.name, args: request.args, toolCallId: request.toolCallId };
  const value = await onTool(call, expected);
  return { type: "tool.result", requestId: request.requestId, toolCallId: request.toolCallId, ctx: expected, value };
}

export class ToolBridge {
  private pending = new Map<string, { toolCallId: string; resolve: (value: unknown) => void; reject: (error: Error) => void; cleanup: () => void }>();
  private closed = false;
  constructor(private readonly ctx: RunContext, private readonly send: (message: ToolRequest) => void) {}
  call(toolCallId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (this.closed || signal?.aborted) return Promise.reject(new Error("Pi tool callback aborted."));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const abort = () => { this.pending.delete(requestId); cleanup(); reject(new Error("Pi tool callback aborted.")); };
      const cleanup = () => signal?.removeEventListener("abort", abort);
      this.pending.set(requestId, { toolCallId, resolve, reject, cleanup });
      signal?.addEventListener("abort", abort, { once: true });
      try { this.send({ type: "tool.call", requestId, toolCallId, ctx: this.ctx, name, args }); }
      catch { abort(); }
    });
  }
  receive(reply: ToolReply) {
    if (reply.type !== "tool.result" || !sameContext(reply.ctx, this.ctx)) return;
    const pending = this.pending.get(reply.requestId);
    if (!pending || pending.toolCallId !== reply.toolCallId) return;
    this.pending.delete(reply.requestId); pending.cleanup();
    if (typeof reply.error === "string") pending.reject(new Error(reply.error || "Pi host tool failed.")); else pending.resolve(reply.value);
  }
  close() {
    this.closed = true;
    for (const pending of this.pending.values()) { pending.cleanup(); pending.reject(new Error("Pi worker disconnected; tool outcome is unavailable.")); }
    this.pending.clear();
  }
}
