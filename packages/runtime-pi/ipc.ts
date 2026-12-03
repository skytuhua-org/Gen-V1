import { randomUUID } from "node:crypto";
import { HarnessError, type RunContext, type RuntimeCallbacks, type RuntimeEvent } from "../contracts/index.ts";
import type {MemoryCheckpointAckV1,MemoryCheckpointRequestV1} from '../contracts/memory-checkpoint.ts';
import {MEMORY_CHECKPOINT_TIMEOUT_MS,validateMemoryCheckpointAck} from '../runtime/memory-checkpoint.ts';

export interface ToolRequest { type: "tool.call"; requestId: string; ctx: RunContext; toolCallId: string; name: string; args: Record<string, unknown> }
export interface ToolReply { type: "tool.result"; requestId: string; ctx: RunContext; toolCallId: string; value?: unknown; error?: string }

export interface WorkerResponseMessage { type: "response"; requestId: string; value?: unknown; error?: string; code?: string }
export interface WorkerReadyMessage { type: "ready"; ctx: RunContext; tools: string[] }
export interface WorkerEventMessage { type: "event"; ctx: RunContext; event: RuntimeEvent }
export interface WorkerAttemptUsageMessage { type: "usage.attempt"; ctx: RunContext; attemptUsage: unknown }
export type WorkerHostMessage = WorkerResponseMessage | WorkerReadyMessage | WorkerEventMessage | WorkerAttemptUsageMessage | CheckpointRequest | ToolRequest;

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
const isCheckpointRequestPayload = (value: unknown): value is MemoryCheckpointRequestV1 => {
  const record = asRecord(value);
  return !!record && record.apiVersion === 2 && typeof record.requestId === "string" && record.requestId.length > 0 &&
    (record.adapterId === "pi" || record.adapterId === "hermes") && isRunContext(record.ctx) &&
    typeof record.sessionPath === "string" && typeof record.modelId === "string" && record.modelId.length > 0 &&
    (record.accountId === null || typeof record.accountId === "string") &&
    (record.reason === "manual" || record.reason === "threshold" || record.reason === "overflow" || record.reason === "automatic");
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
    case "memory.checkpoint":
      if (!isCheckpointRequestPayload(record.request)) return null;
      return { type: "memory.checkpoint", request: record.request };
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

export interface CheckpointRequest {type:'memory.checkpoint';request:MemoryCheckpointRequestV1}
export interface CheckpointReply {type:'memory.checkpoint.result';requestId:string;ctx:RunContext;value?:unknown;error?:string}

/** One bounded native attempt, with replies isolated from the model tool channel. */
export class CheckpointBridge {
 private pending?:{request:MemoryCheckpointRequestV1;resolve:(value:MemoryCheckpointAckV1)=>void;reject:(error:Error)=>void;cleanup:()=>void};
 private closed=false;
 constructor(private readonly ctx:RunContext,private readonly send:(value:CheckpointRequest)=>void,private readonly timeoutMs=MEMORY_CHECKPOINT_TIMEOUT_MS){}
 call(request:MemoryCheckpointRequestV1,signal?:AbortSignal):Promise<MemoryCheckpointAckV1>{
  if(this.closed||signal?.aborted||this.pending||!sameContext(request.ctx,this.ctx))return Promise.reject(new HarnessError('MEMORY_CHECKPOINT_BLOCKED','The native checkpoint has no current attempt authority.'));
  return new Promise((resolve,reject)=>{
   const abort=()=>{if(this.pending?.request.requestId!==request.requestId)return;this.pending=undefined;cleanup();reject(new HarnessError('MEMORY_CHECKPOINT_BLOCKED','The native checkpoint was cancelled or timed out.'));};
   const timer=setTimeout(abort,this.timeoutMs);timer.unref?.();
   const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
   this.pending={request,resolve,reject,cleanup};signal?.addEventListener('abort',abort,{once:true});
   try{this.send({type:'memory.checkpoint',request});}catch{abort();}
  });
 }
 receive(reply:CheckpointReply):void{
  const pending=this.pending;if(!pending||reply.type!=='memory.checkpoint.result'||!sameContext(reply.ctx,this.ctx)||reply.requestId!==pending.request.requestId)return;
  this.pending=undefined;pending.cleanup();
  try{if(reply.error)throw new HarnessError('MEMORY_CHECKPOINT_BLOCKED','Required checkpoint persistence failed.');pending.resolve(validateMemoryCheckpointAck(reply.value,pending.request));}catch(error){pending.reject(error instanceof Error?error:new Error('Invalid checkpoint receipt.'));}
 }
 close():void{this.closed=true;const pending=this.pending;this.pending=undefined;if(pending){pending.cleanup();pending.reject(new HarnessError('MEMORY_CHECKPOINT_BLOCKED','The native checkpoint owner disconnected.'));}}
}
