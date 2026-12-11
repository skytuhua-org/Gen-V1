import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunContext, RuntimeEvent, StartRun } from "../packages/contracts/index.ts";
import { encodeInput, extractInputIds } from "../packages/runtime-pi/input-envelope.ts";
import { openTaskSession, taskPaths, validateSessionPath } from "../packages/runtime-pi/session.ts";
import { EventNormalizer } from "../packages/runtime-pi/events.ts";
import { ToolBridge, parseWorkerHostMessage, routeToolCall } from "../packages/runtime-pi/ipc.ts";
import { createHostTools, createHostResourceLoader } from "../packages/runtime-pi/tool-definitions.ts";
import { dispatchInput } from "../packages/runtime-pi/delivery.ts";
import { createPiRuntime } from "../packages/runtime-pi/index.ts";
import { MEMORY_CHECKPOINT_TIMEOUT_MS } from "../packages/runtime/memory-checkpoint.ts";
import { getOrCreateDeviceId } from "../packages/runtime-pi/login.ts";
import { UI_TOOLS, loadDomainTools } from "../packages/runtime-pi/tool-definitions.ts";
import { safeError } from "../packages/runtime-pi/sdk.ts";
import { enforceResponsesMaxOutputTokenCap } from "../packages/runtime-pi/models.ts";
import { spawn } from "node:child_process";
import * as childProcess from "node:child_process";
import * as fileSystem from "node:fs/promises";
import { EventEmitter } from "node:events";
import * as processTree from "../packages/runtime-pi/process-tree.ts";
import { terminateProcessTree } from "../packages/runtime-pi/process-tree.ts";

vi.mock("node:child_process", async importOriginal => ({ ...await importOriginal<typeof import("node:child_process")>() }));
vi.mock("node:fs/promises", async importOriginal => ({ ...await importOriginal<typeof import("node:fs/promises")>() }));

it("clears the Windows cancellation grace timer when the worker exits", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  vi.useFakeTimers();
  Object.defineProperty(process, "platform", { ...descriptor, value: "win32" });
  try {
    const child = Object.assign(new EventEmitter(), { pid: 101, exitCode: null as number | null, signalCode: null, kill: vi.fn() });
    vi.spyOn(childProcess, "execFile").mockImplementation(((...args: unknown[]) => {
      (args.at(-1) as (error: Error) => void)(new Error("The worker just exited"));
    }) as typeof childProcess.execFile);
    const cancelled = terminateProcessTree(child as unknown as childProcess.ChildProcess);
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(1);
    child.exitCode = 0;
    child.emit("exit", 0, null);
    await cancelled;
    expect(String(vi.mocked(childProcess.execFile).mock.calls[0]?.[0]).toLowerCase().endsWith(String.raw`\system32\taskkill.exe`)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(child.kill).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(process, "platform", descriptor);
    vi.useRealTimers();
  }
});

it("removes the exit listener when worker cancellation cannot be confirmed", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  vi.useFakeTimers();
  Object.defineProperty(process, "platform", { ...descriptor, value: "win32" });
  try {
    const child = Object.assign(new EventEmitter(), { pid: 101, exitCode: null, signalCode: null, kill: vi.fn() });
    vi.spyOn(childProcess, "execFile").mockImplementation(((...args: unknown[]) => {
      (args.at(-1) as (error: Error | null) => void)(null);
    }) as typeof childProcess.execFile);
    const cancelled = terminateProcessTree(child as unknown as childProcess.ChildProcess);
    const rejected = expect(cancelled).rejects.toMatchObject({ code: "PI_CANCEL_UNCONFIRMED" });
    await vi.advanceTimersByTimeAsync(5_000);
    await rejected;
    expect(child.listenerCount("exit")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    Object.defineProperty(process, "platform", descriptor);
    vi.useRealTimers();
  }
});

const ctx: RunContext = { threadId: "task-a", runId: "run-a", epoch: 3 };
const input: StartRun = { ...ctx, prompt: "Please inspect the granted file.", modelId: "openai/gpt-5.4", sessionPath: null, inputId: "input-001", resources: [] };

describe("worker host IPC narrowing", () => {
  const event: RuntimeEvent = { ...ctx, type: "session", sessionPath: "session.jsonl" };
  const checkpoint = { apiVersion: 2 as const, requestId: "checkpoint-1", adapterId: "pi" as const, ctx, sessionPath: "session.jsonl", modelId: "openai/model", accountId: null, reason: "manual" as const };
  it("accepts the six valid worker message kinds", () => {
    expect(parseWorkerHostMessage({ type: "response", requestId: "response-1", value: null })).toEqual({ type: "response", requestId: "response-1", value: null });
    expect(parseWorkerHostMessage({ type: "ready", ctx, tools: ["resource_read"] })).toEqual({ type: "ready", ctx, tools: ["resource_read"] });
    expect(parseWorkerHostMessage({ type: "event", ctx, event })).toEqual({ type: "event", ctx, event });
    expect(parseWorkerHostMessage({ type: "usage.attempt", ctx, attemptUsage: { inputTokens: 1 } })).toEqual({ type: "usage.attempt", ctx, attemptUsage: { inputTokens: 1 } });
    expect(parseWorkerHostMessage({ type: "memory.checkpoint", request: checkpoint })).toEqual({ type: "memory.checkpoint", request: checkpoint });
    expect(parseWorkerHostMessage({ type: "tool.call", requestId: "tool-1", ctx, toolCallId: "call-1", name: "resource_read", args: {} })).toMatchObject({ type: "tool.call", requestId: "tool-1" });
  });
  it("rejects malformed process-boundary shapes", () => {
    expect(parseWorkerHostMessage(null)).toBeNull();
    expect(parseWorkerHostMessage({ type: "response", requestId: 1 })).toBeNull();
    expect(parseWorkerHostMessage({ type: "ready", ctx, tools: ["resource_read", 1] })).toBeNull();
    expect(parseWorkerHostMessage({ type: "event", ctx, event: { ...event, epoch: 1.5 } })).toBeNull();
    expect(parseWorkerHostMessage({ type: "memory.checkpoint", request: { ...checkpoint, reason: "forged" } })).toBeNull();
    expect(parseWorkerHostMessage({ type: "tool.call", requestId: "tool-1", ctx, toolCallId: "call-1", name: "resource_read", args: [] })).toBeNull();
  });
});

const temporary: string[] = [];
async function temp() { const dir = await mkdtemp(join(tmpdir(), "harness-pi-test-")); temporary.push(dir); return dir; }
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(temporary.splice(0).map(dir => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))); });

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function isExecuting(pid: number): Promise<boolean> {
  try { process.kill(pid, 0); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
  if (process.platform !== "linux") return true;
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    // A container's init may retain dead descendants as zombies until reaping.
    const state = stat.slice(stat.lastIndexOf(")") + 1).match(/^ ([A-Za-z]) /)?.[1];
    if (!state) throw new Error(`Could not read the execution state of fixture process ${pid}.`);
    return state !== "Z" && state !== "X";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function mockWorkers() {
  const children: (EventEmitter & {send:ReturnType<typeof vi.fn>})[] = [];
  const commands: {requestId?:string;command?:string;providerId?:string;input?:{runId?:string}}[] = [];
  const spawnWorker = vi.spyOn(childProcess, "spawn").mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), {
      connected: true, exitCode: null, signalCode: null,
      send: vi.fn((message: {requestId?:string;command?:string;providerId?:string}, callback: (error: Error | null) => void) => {
        commands.push(message);
        queueMicrotask(() => {
          child.emit("message", { type: "response", requestId: message.requestId, value: null });
          callback(null);
        });
        return true;
      }),
    });
    children.push(child);
    return child as never;
  });
  const terminate = vi.spyOn(processTree, "terminateProcessTree").mockImplementation(async child => {
    Object.assign(child, { connected: false, exitCode: 0 });
    child.emit("exit", 0, null);
  });
  return { children, commands, spawnWorker, terminate };
}

it("marks retry-disabled worker commands only when the eval parity option is configured", async () => {
  const workers = mockWorkers(), runtime = createPiRuntime({ dataDir: await temp(), retryDisabled: true });
  runtime.configure({ onEvent: () => {}, onTool: async () => ({}) });
  await runtime.start(input);
  expect(workers.commands).toContainEqual(expect.objectContaining({ command: "start", retryDisabled: true }));
  await runtime.dispose();

  const standardWorkers = mockWorkers(), standard = createPiRuntime({ dataDir: await temp() });
  standard.configure({ onEvent: () => {}, onTool: async () => ({}) });
  await standard.start({ ...input, threadId: "task-standard", runId: "run-standard" });
  expect(standardWorkers.commands.filter(command => command.command === "start")[0]).not.toHaveProperty("retryDisabled");
  await standard.dispose();
});

it("treats context-auxiliary as a tool-free one-shot Pi purpose", async () => {
  const workers = mockWorkers(), runtime = createPiRuntime({ dataDir: await temp(), purpose: "context-auxiliary" });
  runtime.configure({ onEvent: () => {}, onTool: async () => ({}) });
  await runtime.start(input);
  expect(workers.commands).toContainEqual(expect.objectContaining({ command: "start", modelOnly: true, purpose: "context-auxiliary" }));
  await expect(runtime.followUp({ ...input, inputId: "denied-context-follow-up", inputIds: ["denied-context-follow-up"] })).rejects.toMatchObject({ code: "CONTEXT_AUXILIARY_SESSION_UNSUPPORTED" });
  await expect(runtime.compact(input, "session.jsonl", input.modelId)).rejects.toMatchObject({ code: "CONTEXT_AUXILIARY_SESSION_UNSUPPORTED" });
  await expect(runtime.history("session.jsonl")).rejects.toMatchObject({ code: "CONTEXT_AUXILIARY_SESSION_UNSUPPORTED" });
  await runtime.dispose();
});

it("fails closed before an unenforceable context-auxiliary provider cap reaches the network", async () => {
  const sdk = await import("@earendil-works/pi-coding-agent");
  const dir = await mkdtemp(join(tmpdir(), "pi-output-cap-"));
  try {
    const nativeRuntime = await sdk.ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
    const model = nativeRuntime.getModels("openai")[0]!;
    const stream: Parameters<typeof enforceResponsesMaxOutputTokenCap>[0] = (streamModel, streamContext, options) => nativeRuntime.streamSimple(streamModel, streamContext, options);
    const capped = enforceResponsesMaxOutputTokenCap(stream, 4096);
    const streamContext = { messages: [{ role: "user" as const, content: "hello", timestamp: Date.now() }] } as Parameters<typeof capped>[1];

    const blockedFetch = vi.fn(async () => { throw new Error("network must not be called"); });
    const blocked = await (await capped(model, streamContext, { apiKey: "oauth-token", fetch: blockedFetch, maxRetries: 0 })).result();
    expect(blocked.stopReason).toBe("error");
    expect(blocked.errorMessage).toContain("cannot enforce the bounded output cap of 4096 tokens");
    expect(blockedFetch).not.toHaveBeenCalled();

    const bodies: { max_output_tokens?: unknown }[] = [];
    const successfulFetch: typeof fetch = async (request, init) => {
      bodies.push(JSON.parse(await new Request(request, init).text()));
      const response = { id: "resp_cap", model: model.id, status: "completed", output: [], usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
      return new Response("data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n", { headers: { "content-type": "text/event-stream" } });
    };
    const accepted = await (await capped(model, streamContext, { apiKey: "sk-test", fetch: successfulFetch, maxRetries: 0 })).result();
    expect(accepted.stopReason).toBe("stop");
    expect(bodies).toEqual([expect.objectContaining({ max_output_tokens: 4096 })]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("marks worker commands with the verification workflow capability only when the host flag is enabled", async () => {
  const saved = process.env.HARNESS_FLAG_VERIFICATION_WORKFLOW_V1;
  try {
    process.env.HARNESS_FLAG_VERIFICATION_WORKFLOW_V1 = '1';
    const enabledWorkers = mockWorkers(), enabled = createPiRuntime({ dataDir: await temp() });
    enabled.configure({ onEvent: () => {}, onTool: async () => ({}) });
    await enabled.start(input);
    expect(enabledWorkers.commands.filter(command => command.command === "start")[0]).toMatchObject({ verificationWorkflow: true });
    await enabled.dispose();

    delete process.env.HARNESS_FLAG_VERIFICATION_WORKFLOW_V1;
    const disabledWorkers = mockWorkers(), disabled = createPiRuntime({ dataDir: await temp() });
    disabled.configure({ onEvent: () => {}, onTool: async () => ({}) });
    await disabled.start({ ...input, threadId: "task-verification-disabled", runId: "run-verification-disabled" });
    expect(disabledWorkers.commands.filter(command => command.command === "start")[0]).not.toHaveProperty("verificationWorkflow");
    await disabled.dispose();
  } finally {
    if (saved === undefined) delete process.env.HARNESS_FLAG_VERIFICATION_WORKFLOW_V1;
    else process.env.HARNESS_FLAG_VERIFICATION_WORKFLOW_V1 = saved;
  }
});

it("rediscovers only the invalidated Pi provider when requested by scope", async () => {
  const workers = mockWorkers(), runtime = createPiRuntime({dataDir: await temp()});
  const spawnWorker = workers.spawnWorker.getMockImplementation()!;
  let id = "openai/before";
  workers.spawnWorker.mockImplementation((...args) => {
    const child: any = spawnWorker(...args), send = child.send.getMockImplementation();
    child.send.mockImplementation((message: any, callback: any) => {
      if (message.command !== "models") return send(message, callback);
      workers.commands.push(message);
      const value = [{id, provider: "openai", name: id}, {id: "kimi-coding/kept", provider: "kimi-coding", name: "kept"}]
        .filter(model => !message.providerId || model.provider === message.providerId);
      queueMicrotask(() => { child.emit("message", {type: "response", requestId: message.requestId, value}); callback(null); });
      return true;
    });
    return child;
  });
  try {
    expect((await runtime.models()).map(model => model.id)).toEqual(["openai/before", "kimi-coding/kept"]);
    id = "openai/after";
    await runtime.invalidateModels!({providerId: "openai"});
    expect((await runtime.models({providerId: "kimi-coding"})).map(model => model.id)).toEqual(["kimi-coding/kept"]);
    expect((await runtime.models({providerId: "openai"})).map(model => model.id)).toEqual(["openai/after"]);
    expect(workers.commands.filter(c => c.command === "models").map(c => c.providerId)).toEqual([undefined, "openai"]);
    expect((await runtime.models()).map(model => model.id).sort()).toEqual(["kimi-coding/kept", "openai/after"]);
  } finally { await runtime.dispose(); }
});

describe("durable delivery", () => {
  it("extracts only complete, leading application envelopes from persisted user entries", () => {
    const encoded = encodeInput(input);
    const line = (role: string, content: unknown) => JSON.stringify({ type: "message", message: { role, content } });
    const jsonl = [
      line("user", [{ type: "text", text: encoded }]),
      line("assistant", [{ type: "text", text: encodeInput({ ...input, inputId: "forged-assistant" }) }]),
      line("toolResult", [{ type: "text", text: encodeInput({ ...input, inputId: "forged-tool" }) }]),
      line("user", "Quoted marker: " + encodeInput({ ...input, inputId: "quoted" })),
      JSON.stringify({ type: "custom", customType: "delivery", data: { inputId: "queued-only" } }),
      line("user", encoded),
      line("user", encodeInput({ ...input, inputId: "input-002", prompt: encoded })),
      '{"type":"message","message":',
    ].join("\n");
    expect(extractInputIds(jsonl)).toEqual(["input-001", "input-002"]);
    const marked = (marker: unknown) => JSON.stringify({ type: "message", message: { role: "user", content: "[harness-input:v1] " + JSON.stringify(marker) + String.fromCharCode(10) + "{}" } });
    expect(extractInputIds(marked({ inputId: "shape", inputIds: [], threadId: input.threadId, runId: input.runId, epoch: input.epoch }))).toEqual([]);
    expect(extractInputIds(marked({ inputId: "shape", inputIds: ["other"], threadId: input.threadId, runId: input.runId, epoch: input.epoch }))).toEqual([]);
    expect(extractInputIds(marked({ inputId: "shape", inputIds: ["shape"], threadId: "", runId: input.runId, epoch: input.epoch }))).toEqual([]);
  });

  it("does not mistake IDs embedded in user text for delivered envelope IDs", () => {
    const text = encodeInput({ ...input, prompt: 'inputId="never-delivered"\n' + encodeInput({ ...input, inputId: "nested" }) });
    expect(extractInputIds(JSON.stringify({ type: "message", message: { role: "user", content: text } }))).toEqual(["input-001"]);
  });

  it.each(["planning_child", "side"] as const)("keeps the host-owned %s tool profile out of the model-visible input envelope", toolProfile => {
    const wire = encodeInput({ ...input, toolProfile });
    expect(wire).not.toContain("toolProfile");
    expect(wire).not.toContain(toolProfile);
  });

  it("persists explicit batch IDs independently of quoted markers in opaque prompt text", () => {
    const encoded = encodeInput({ ...input, inputIds: ["input-001", "input-002"], prompt: "[harness-input:input-001]\nQuoted: [harness-input:forged]\n\n[harness-input:input-002]\nNext" });
    expect(extractInputIds(JSON.stringify({ type: "message", message: { role: "user", content: encoded } }))).toEqual(["input-001", "input-002"]);
  });

  it("keeps encoder and recovery validation aligned at the admitted input batch bound", () => {
    const ids = Array.from({ length: 4096 }, (_, index) => index === 0 ? "input-001" : "batch-" + index);
    const encoded = encodeInput({ ...input, inputIds: ids });
    expect(extractInputIds(JSON.stringify({ type: "message", message: { role: "user", content: encoded } }))).toEqual(ids);
    expect(() => encodeInput({ ...input, inputId: "overflow", inputIds: ["overflow", ...ids] })).toThrow("Invalid application input envelope IDs.");
  });
});

describe("task sessions (real SDK persistence)", () => {
  it("creates independent task sessions and opens the exact supplied persisted file", async () => {
    const dir = await temp();
    const first = await openTaskSession(dir, input);
    first.appendMessage({ role: "user", content: encodeInput(input), timestamp: Date.now() });
    const path = first.getSessionFile()!;
    const second = await openTaskSession(dir, { ...input, threadId: "task-b" });
    expect(second.getSessionFile()).not.toBe(path);
    const restored = await openTaskSession(dir, { ...input, sessionPath: path });
    expect(restored.getSessionFile()).toBe(path);
    expect(extractInputIds(await readFile(path, "utf8"))).toEqual(["input-001"]);
    await expect(openTaskSession(dir, { ...input, threadId: "task-b", sessionPath: path })).rejects.toThrow(/task|thread/i);
  });

  it("refuses missing or corrupt explicit sessions instead of silently creating replacements", async () => {
    const dir = await temp();
    const paths = taskPaths(dir, "../../escape");
    expect(paths.sessionsDir.startsWith(join(dir, "pi", "tasks"))).toBe(true);
    await mkdir(paths.sessionsDir, { recursive: true });
    const missing = join(paths.sessionsDir, "missing.jsonl");
    await expect(openTaskSession(dir, { ...input, threadId: "../../escape", sessionPath: missing })).rejects.toThrow();
    const broken = join(paths.sessionsDir, "broken.jsonl");
    await writeFile(broken, "not a Pi session\n");
    await expect(openTaskSession(dir, { ...input, threadId: "../../escape", sessionPath: broken })).rejects.toThrow(/session/i);
  });
});

describe("SDK lifecycle normalization", () => {
  it("binds consecutive leading application batches to the response, never quoted or foreign input IDs", () => {
    const events: Record<string, unknown>[] = [];
    const normalizer = new EventNormalizer(ctx, event => events.push(event));
    const state = { isIdle: false };
    const user = (content: unknown) => normalizer.accept({ type: "message_start", message: { role: "user", content } }, state);
    user([{ type: "text", text: encodeInput({ ...input, inputIds: ["input-001", "input-002"], prompt: encodeInput({ ...input, inputId: "quoted" }) }) }]);
    user(encodeInput({ ...input, inputId: "input-003" }));
    user("Quoted: " + encodeInput({ ...input, inputId: "quoted-prefix" }));
    user([{ type: "text", text: "ordinary text" }, { type: "text", text: encodeInput({ ...input, inputId: "nonleading" }) }]);
    user(encodeInput({ ...input, runId: "foreign", inputId: "foreign" }));
    normalizer.accept({ type: "message_start", message: { role: "assistant" } }, state);
    // Even an input event arriving mid-response belongs to the next response.
    user(encodeInput({ ...input, inputId: "later" }));
    normalizer.accept({ type: "message_end", message: { role: "assistant", content: "First" } }, state);
    normalizer.accept({ type: "message_start", message: { role: "assistant" } }, state);
    normalizer.accept({ type: "message_end", message: { role: "assistant", content: "Second" } }, state);
    expect(events.filter(event => event.type === "input.processing").map(event => event.inputIds)).toEqual([["input-001", "input-002"], ["input-003"], ["later"]]);
    expect(events.filter(event => event.type === "assistant.message").map(event => event.inputIds)).toEqual([["input-001", "input-002", "input-003"], ["later"]]);
  });

  it("retains the input batch through tool continuations and retries without treating settled as processing", () => {
    const events: Record<string, unknown>[] = [];
    const normalizer = new EventNormalizer(ctx, event => events.push(event));
    normalizer.accept({ type: "message_start", message: { role: "user", content: encodeInput(input) } }, { isIdle: false });
    for (const stopReason of ["toolUse", "error", "stop"]) {
      normalizer.accept({ type: "message_start", message: { role: "assistant" } }, { isIdle: false });
      normalizer.accept({ type: "message_end", message: { role: "assistant", content: "Response", stopReason } }, { isIdle: false });
    }
    normalizer.accept({ type: "agent_settled", aborted: false }, { isIdle: true });
    expect(events.filter(event => event.type === "assistant.message").map(event => event.inputIds)).toEqual([["input-001"], ["input-001"], ["input-001"]]);
    expect(events.filter(event => event.type === "input.processing")).toHaveLength(1);
    expect(events.find(event => event.type === "settled")).not.toHaveProperty("inputIds");
  });

  it("streams deltas once and keeps the finalized authoritative message under the same ID", () => {
    const events: Record<string, unknown>[] = [];
    const normalizer = new EventNormalizer(ctx, e => events.push(e));
    const state = { isIdle: false, isCompacting: false, isRetrying: false };
    normalizer.accept({ type: "message_start", message: { role: "assistant", content: [] } }, state);
    normalizer.accept({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Hel", partial: { content: [{ type: "text", text: "Hel" }] } } }, state);
    normalizer.accept({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "lo", partial: { content: [{ type: "text", text: "Hello" }] } } }, state);
    normalizer.accept({ type: "message_update", assistantMessageEvent: { type: "text_end", content: "Hello" } }, state);
    normalizer.accept({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Hello" }] } }, state);
    expect(events.filter(e => e.type === "assistant.delta").map(e => e.delta)).toEqual(["Hel", "lo"]);
    const final = events.find(e => e.type === "assistant.message")!;
    expect(final.content).toBe("Hello");
    expect(events.filter(e => e.type === "assistant.delta").every(e => e.messageId === final.messageId)).toBe(true);
    expect(events.every(e => e.threadId === "task-a" && e.runId === "run-a" && e.epoch === 3)).toBe(true);
  });

  it("forwards bounded compaction failure evidence without treating overflow retry as failure evidence", () => {
    const events: Record<string, unknown>[] = [];
    const normalizer = new EventNormalizer(ctx, e => events.push(e));
    normalizer.accept({ type: "compaction_end", reason: "manual", aborted: false, willRetry: true }, { isIdle: false });
    expect(events.at(-1)).toMatchObject({ ...ctx, type: "compaction.end", reason: "manual", aborted: false, willRetry: true });
    expect(events.at(-1)).not.toHaveProperty("errorMessage");

    normalizer.accept({ type: "compaction_end", reason: "manual", aborted: false, willRetry: false, errorMessage: "compaction failed" }, { isIdle: false });
    const end = events.filter(event => event.type === "compaction.end").at(-1)!;
    expect(end).toMatchObject({ ...ctx, type: "compaction.end", errorMessage: "compaction failed" });
    expect(events.filter(event => event.type === "error").map(event => event.message)).toEqual(["compaction failed"]);
  });

  it("suppresses a transient provider error only while Pi will retry it", () => {
    const events: Record<string, unknown>[] = [];
    const normalizer = new EventNormalizer(ctx, e => events.push(e));
    const failed = { role: "assistant", content: [], stopReason: "error", errorMessage: "temporary provider failure" };
    normalizer.accept({ type: "message_end", message: failed }, { isIdle: false });
    normalizer.accept({ type: "agent_end", willRetry: true }, { isIdle: false });
    expect(events.some(event => event.type === "error")).toBe(false);
    normalizer.accept({ type: "auto_retry_start", attempt: 1, maxAttempts: 2 }, { isIdle: false, isRetrying: true });

    normalizer.accept({ type: "message_end", message: failed }, { isIdle: false, isRetrying: false });
    normalizer.accept({ type: "agent_end", willRetry: false }, { isIdle: false });
    expect(events.some(event => event.type === "error")).toBe(false);
    normalizer.accept({ type: "auto_retry_end", success: false, finalError: "final provider failure" }, { isIdle: false });
    expect(events.filter(event => event.type === "error").map(event => event.message)).toEqual(["final provider failure"]);
  });

  it("emits a provider error at agent end when Pi will not retry it", () => {
    const events: Record<string, unknown>[] = [];
    const normalizer = new EventNormalizer(ctx, e => events.push(e));
    normalizer.accept({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "provider failure" } }, { isIdle: false });
    expect(events.some(event => event.type === "error")).toBe(false);
    normalizer.accept({ type: "agent_end", willRetry: false }, { isIdle: false });
    expect(events.filter(event => event.type === "error").map(event => event.message)).toEqual(["provider failure"]);
  });

  it("never settles on agent_end, during retries, or before the SDK is idle", () => {
    const events: Record<string, unknown>[] = [];
    const normalizer = new EventNormalizer(ctx, e => events.push(e));
    normalizer.accept({ type: "agent_end", willRetry: true }, { isIdle: false });
    normalizer.accept({ type: "agent_settled", aborted: false }, { isIdle: false });
    normalizer.accept({ type: "agent_settled", aborted: false }, { isIdle: true, isRetrying: true });
    expect(events.some(e => e.type === "settled")).toBe(false);
    normalizer.accept({ type: "agent_settled", aborted: false }, { isIdle: true });
    expect(events.filter(e => e.type === "settled")).toEqual([{ ...ctx, type: "settled", aborted: false }]);
  });

  it("correlates activity by SDK toolCallId and reports unavailable subscription quotas as null", () => {
    const events: Record<string, unknown>[] = [];
    const normalizer = new EventNormalizer(ctx, e => events.push(e));
    normalizer.accept({ type: "tool_execution_start", toolCallId: "tc-7", toolName: "ui_compose" }, { isIdle: false });
    normalizer.usage({ tokens: 87, contextWindow: 1000, percent: 8.7 }, { tokens: { input: 50, output: 12, cacheRead: 31, cacheWrite: 4 }, cost: 0 }, "running");
    expect(events[0]).toMatchObject({ ...ctx, type: "activity", toolCallId: "tc-7" });
    expect(events[1]).toMatchObject({ type: "usage", usage: { contextTokens: 87, contextWindow: 1000, inputTokens: 50, outputTokens: 12, cacheReadTokens: 31, cacheWriteTokens: 4, cost: null, sessionPercent: null, weeklyPercent: null } });
  });
});

describe("authoritative parent tool IPC", () => {
  it("rejects a present tool error even when its diagnostic is empty", async () => {
    const sent: {requestId: string}[] = [];
    const bridge = new ToolBridge(ctx, message => sent.push(message));
    const outcome = bridge.call("tc-failure", "read_fixture", {});
    const error = expect(outcome).rejects.toThrow("Pi host tool failed.");
    bridge.receive({ type: "tool.result", requestId: sent[0].requestId, ctx, toolCallId: "tc-failure", error: "" });
    await error;
  });

  it("ignores mismatched epochs and tool IDs even when the request ID matches", async () => {
    const sent: {requestId?:string}[] = [];
    const bridge = new ToolBridge(ctx, m => { sent.push(m); });
    let completed = false;
    const result = bridge.call("tc-9", "ui_compose", { title: "Receipt" }).then(value => { completed = true; return value; });
    const request = sent[0];
    bridge.receive({ type: "tool.result", requestId: request.requestId!, ctx: { ...ctx, epoch: 2 }, toolCallId: "tc-9", value: "stale" });
    bridge.receive({ type: "tool.result", requestId: request.requestId!, ctx, toolCallId: "other", value: "wrong-call" });
    await Promise.resolve();
    expect(completed).toBe(false);
    bridge.receive({ type: "tool.result", requestId: request.requestId!, ctx, toolCallId: "tc-9", value: { artifactId: "accepted-by-host" } });
    expect(await result).toEqual({ artifactId: "accepted-by-host" });
  });

  it("rejects unallowed and stale calls before parent callbacks run", async () => {
    const onTool = vi.fn(async () => ({ accepted: true }));
    const request = { type: "tool.call" as const, requestId: "req-1", ctx, toolCallId: "tc-1", name: "bash", args: { command: "whoami" } };
    await expect(routeToolCall(request, ctx, new Set(["ui_compose"]), onTool)).rejects.toThrow(/allow/i);
    await expect(routeToolCall({ ...request, name: "ui_compose", ctx: { ...ctx, epoch: 1 } }, ctx, new Set(["ui_compose"]), onTool)).rejects.toThrow(/stale|context/i);
    expect(onTool).not.toHaveBeenCalled();
    const reply = await routeToolCall({ ...request, name: "ui_compose" }, ctx, new Set(["ui_compose"]), onTool);
    expect(reply).toMatchObject({ requestId: "req-1", toolCallId: "tc-1", ctx, value: { accepted: true } });
    expect(onTool).toHaveBeenCalledWith({ name: "ui_compose", args: { command: "whoami" }, toolCallId: "tc-1" }, ctx);
  });

  it("cancels a pending callback without pretending the host completed it", async () => {
    const bridge = new ToolBridge(ctx, () => {});
    const control = new AbortController();
    const result = bridge.call("tc", "ui_compose", {}, control.signal);
    control.abort();
    await expect(result).rejects.toThrow(/abort/i);
    bridge.close();
  });
});

describe("real SDK tool policy", () => {
  it("advertises the seven implemented host handlers and real JSON domain schemas", async () => {
    expect(UI_TOOLS.map(tool => tool.name).sort()).toEqual(["ui_arrange", "ui_close", "ui_create_widget", "ui_discover", "ui_inspect", "ui_present", "ui_request_input"]);
    const domain = await loadDomainTools();
    expect(domain.some(tool => tool.name === "repository_read")).toBe(true);
    expect(domain.every(tool => tool.parameters.type === "object" && !("_def" in tool.parameters))).toBe(true);
  });
  it("activates only application tools and delegates all execution to the host", async () => {
    const sdk = await import("@earendil-works/pi-coding-agent");
    const dir = await temp();
    const calls: unknown[] = [];
    const tools = createHostTools([{ name: "files_inspect", description: "Inspect a granted resource", parameters: { type: "object", properties: { resourceId: { type: "string" } }, required: ["resourceId"], additionalProperties: false } }], async (...args) => { calls.push(args); return { source: "host" }; });
    const runtime = await sdk.ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
    const model = runtime.getModels("openai")[0]!;
    const { session } = await sdk.createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime, model, tools: tools.map(t => t.name), customTools: tools, resourceLoader: createHostResourceLoader(sdk), sessionManager: sdk.SessionManager.inMemory(dir), settingsManager: sdk.SettingsManager.inMemory({ cacheWarming: "off" }) });
    try {
      expect(session.getActiveToolNames()).toContain("files_inspect");
      expect(session.getActiveToolNames()).toContain("task_finish");
      expect(session.getActiveToolNames()).toContain("operation_execute");
      expect(session.getActiveToolNames().filter(n => n.startsWith("ui_"))).toHaveLength(7);
      expect(session.getActiveToolNames().some(n => ["read", "bash", "powershell", "write", "edit", "codemode", "tool_search"].includes(n))).toBe(false);
      expect(session.getCallableToolNames().some(n => ["read", "bash", "powershell", "write", "edit", "codemode", "tool_search"].includes(n))).toBe(false);
      expect(session.resourceLoader.getExtensions().extensions).toEqual([]);
      expect(session.resourceLoader.getAgentsFiles().agentsFiles).toEqual([]);
      const result = await tools.find(t => t.name === "files_inspect")!.execute("tc-real", { resourceId: "r-1" }, undefined, undefined, {} as never);
      expect(calls).toEqual([["tc-real", "files_inspect", { resourceId: "r-1" }, undefined]]);
      expect(result).toMatchObject({ details: { source: "host" }, content: [{ type: "text", text: '{"source":"host"}' }] });
    } finally { session.dispose(); }
  });

  it("rejects built-in tool metadata and Zod objects at the registration boundary", () => {
    expect(() => createHostTools([{ name: "bash", description: "bypass", parameters: { type: "object" } }], async () => null)).toThrow(/metadata/i);
    expect(() => createHostTools([{ name: "unsafe_tool", description: "bad schema", parameters: { _def: {}, parse() {} } }], async () => null)).toThrow(/JSON Schema|Zod/i);
  });
});

describe("follow-up dispatch", () => {
  it.each([false, true])("tracks actual SDK initial and batched follow-up user events without network (abort queued: %s)", async abortQueued => {
    const sdk = await import("@earendil-works/pi-coding-agent");
    const dir = await temp();
    const runtime = await sdk.ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
    // Only bypass local preflight: every provider response is supplied below.
    vi.spyOn(runtime, "hasConfiguredAuth").mockReturnValue(true);
    const network = vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("Unexpected network request in scripted SDK test"); });
    const model = runtime.getModels("openai")[0]!;
    const { session } = await sdk.createAgentSession({
      cwd: dir, agentDir: dir, modelRuntime: runtime, model,
      tools: [], customTools: [], resourceLoader: createHostResourceLoader(sdk),
      sessionManager: sdk.SessionManager.inMemory(dir),
      settingsManager: sdk.SettingsManager.inMemory({ cacheWarming: "off", retry: { enabled: false }, compaction: { enabled: false }, followUpMode: "all" }),
    });
    const entered = [barrier(), barrier()];
    const responses = [barrier(), barrier()];
    const events: {type?:string;inputIds?:string[];aborted?:boolean}[] = [];
    const raw: {type?:string;message?:{role?:string}}[] = [];
    const normalizer = new EventNormalizer(ctx, event => events.push(event));
    session.subscribe(event => { raw.push(event); normalizer.accept(event, session); });
    let responseIndex = 0;
    session.agent.streamFunction = async (_model, _context, options) => {
      const index = responseIndex++;
      if (!entered[index]) throw new Error("Unexpected extra SDK request");
      entered[index].release();
      await responses[index].promise;
      const aborted = options?.signal?.aborted;
      const message = {
        role: "assistant", content: [{ type: "text", text: `Response ${index + 1}` }],
        api: model.api, provider: model.provider, model: model.id, stopReason: aborted ? "aborted" : "stop", timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      };
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: "start", partial: message };
          yield aborted ? { type: "error", reason: "aborted", error: message } : { type: "done", reason: "stop", message };
        },
        result: async () => message,
      } as never;
    };
    const failure = vi.fn();
    const sdkInput = { ...input, modelId: `${model.provider}/${model.id}`, inputIds: ["input-001", "input-002"] };
    try {
      await dispatchInput(session, sdkInput, failure);
      await entered[0].promise;
      // Initial prompt events exist even though state is reduced before public listeners.
      expect(raw.filter(event => event.type === "message_start" && event.message!.role === "user")).toHaveLength(1);
      expect(events.filter(event => event.type === "input.processing").map(event => event.inputIds)).toEqual([["input-001", "input-002"]]);
      await dispatchInput(session, { ...sdkInput, inputId: "follow-1", inputIds: ["follow-1", "follow-2"], prompt: "Quoted: [harness-input:forged]" }, failure);
      await dispatchInput(session, { ...sdkInput, inputId: "follow-3", inputIds: ["follow-3"] }, failure);
      // SDK queue acceptance has not entered either application envelope into a turn.
      expect(events.filter(event => event.type === "input.processing")).toHaveLength(1);
      if (abortQueued) {
        const aborted = session.abort();
        responses[0].release();
        await aborted;
        await session.waitForIdle();
        expect(events.filter(event => event.type === "input.processing").map(event => event.inputIds)).toEqual([["input-001", "input-002"]]);
        expect(events.filter(event => event.type === "assistant.message").map(event => event.inputIds)).toEqual([["input-001", "input-002"]]);
        expect(events.filter(event => event.type === "settled")).toEqual([{ ...ctx, type: "settled", aborted: true }]);
        expect(responseIndex).toBe(1);
        expect(failure).not.toHaveBeenCalled();
        expect(network).not.toHaveBeenCalled();
        return;
      }
      responses[0].release();
      await entered[1].promise;
      expect(events.filter(event => event.type === "assistant.message").map(event => event.inputIds)).toEqual([["input-001", "input-002"]]);
      expect(events.filter(event => event.type === "input.processing").map(event => event.inputIds)).toEqual([["input-001", "input-002"], ["follow-1", "follow-2"], ["follow-3"]]);
      responses[1].release();
      await session.waitForIdle();
      expect(events.filter(event => event.type === "assistant.message").map(event => event.inputIds)).toEqual([["input-001", "input-002"], ["follow-1", "follow-2", "follow-3"]]);
      expect(events.filter(event => event.type === "settled")).toEqual([{ ...ctx, type: "settled", aborted: false }]);
      expect(responseIndex).toBe(2);
      expect(failure).not.toHaveBeenCalled();
      expect(network).not.toHaveBeenCalled();
    } finally { responses.forEach(response => response.release()); await session.abort(); session.dispose(); }
  });

  it("uses SDK followUp behavior and treats preflight as acceptance, never durable delivery", async () => {
    let finish!: () => void;
    let captured = "";
    const session = { prompt: vi.fn((text: string, options?: {streamingBehavior?:string;expandPromptTemplates?:boolean;preflightResult?(value:string):unknown}) => {
      captured = text;
      expect(options!.streamingBehavior).toBe("followUp");
      expect(options!.expandPromptTemplates).toBe(false);
      options!.preflightResult!("queued");
      return new Promise<void>(resolve => { finish = resolve; });
    }) };
    const fail = vi.fn();
    await expect(dispatchInput(session, { ...input, inputId: "followup-id" }, fail)).resolves.toBeUndefined();
    expect(extractInputIds("")).toEqual([]);
    expect(extractInputIds(JSON.stringify({ type: "message", message: { role: "user", content: captured } }))).toEqual(["followup-id"]);
    finish();
    expect(fail).not.toHaveBeenCalled();
  });

  it("rejects failed preflight and reports a failure after acceptance without an unhandled rejection", async () => {
    await expect(dispatchInput({ prompt: async () => { throw new Error("authentication failed"); } }, input, () => {})).rejects.toThrow(/authentication/);
    const failure = vi.fn();
    let reject!: (error: Error) => void;
    await dispatchInput({ prompt: (_text, options) => { options!.preflightResult!("started"); return new Promise<void>((_resolve, fail) => { reject = fail; }); } }, input, failure);
    reject(new Error("provider disconnected"));
    await vi.waitFor(() => expect(failure).toHaveBeenCalledWith(expect.objectContaining({ message: "provider disconnected" })));
  });
});

describe("isolated process adapter", () => {
  it.each(["cancel", "dispose", "exit"] as const)("bounds checkpoint cleanup after %s and fences a late receipt", async action => {
    const workers = mockWorkers(), runtime = createPiRuntime({ dataDir: await temp() });
    const entered = barrier(), persisted = barrier(), onEvent = vi.fn();
    const sessionPath = "synthetic-session.jsonl";
    const request = { apiVersion: 2, requestId: "checkpoint", adapterId: "pi", ctx, sessionPath, modelId: input.modelId, accountId: null, reason: "manual" };
    runtime.configure({ onTool: async () => null, onEvent, onMemoryCheckpoint: async () => {
      entered.release();
      await persisted.promise;
      return { apiVersion: 2, requestId: request.requestId, checkpointId: "persisted", digest: "a".repeat(64), persisted: true };
    } });
    vi.useFakeTimers();
    try {
      await runtime.start({ ...input, sessionPath, memoryCheckpoint: { apiVersion: 2, required: true } });
      const child = workers.children[0];
      child.emit("message", { type: "memory.checkpoint", request });
      await entered.promise;
      if (action === "exit") {
        Object.assign(child, { connected: false, exitCode: 1 });
        child.emit("exit", 1, null);
      }
      let finished = false;
      const closing = (action === "cancel" ? runtime.cancel(ctx) : runtime.dispose()).then(() => { finished = true; });
      await vi.advanceTimersByTimeAsync(MEMORY_CHECKPOINT_TIMEOUT_MS);
      expect(finished).toBe(true);
      await closing;
      if (action !== "dispose") expect(onEvent).toHaveBeenCalledWith({ ...ctx, type: "settled", aborted: true });
      persisted.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(workers.commands).not.toContainEqual(expect.objectContaining({ type: "memory.checkpoint.result", value: expect.anything() }));
    } finally {
      persisted.release();
      vi.useRealTimers();
      await runtime.dispose();
    }
  });

  it("reports a timed-out checkpoint as unconfirmed without accepting another attempt while persistence is pending", async () => {
    const workers = mockWorkers(), runtime = createPiRuntime({ dataDir: await temp() });
    const entered = barrier(), persisted = barrier();
    const sessionPath = "synthetic-session.jsonl";
    const request = { apiVersion: 2, requestId: "checkpoint", adapterId: "pi", ctx, sessionPath, modelId: input.modelId, accountId: null, reason: "manual" };
    const onMemoryCheckpoint = vi.fn(async () => {
      entered.release();
      await persisted.promise;
      return { apiVersion: 2 as const, requestId: request.requestId, checkpointId: "persisted", digest: "a".repeat(64), persisted: true as const };
    });
    runtime.configure({ onTool: async () => null, onEvent: () => {}, onMemoryCheckpoint });
    vi.useFakeTimers();
    try {
      await runtime.start({ ...input, sessionPath, memoryCheckpoint: { apiVersion: 2, required: true } });
      const child = workers.children[0];
      child.emit("message", { type: "memory.checkpoint", request });
      await entered.promise;
      await vi.advanceTimersByTimeAsync(MEMORY_CHECKPOINT_TIMEOUT_MS);
      const failedReply = (requestId: string) => expect.objectContaining({ type: "memory.checkpoint.result", requestId, error: expect.any(String) });
      expect(workers.commands).toContainEqual(failedReply(request.requestId));
      child.emit("message", { type: "memory.checkpoint", request: { ...request, requestId: "second-attempt" } });
      expect(workers.commands).toContainEqual(failedReply("second-attempt"));
      persisted.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(onMemoryCheckpoint).toHaveBeenCalledTimes(1);
      expect(workers.commands).not.toContainEqual(expect.objectContaining({ type: "memory.checkpoint.result", value: expect.anything() }));
    } finally {
      persisted.release();
      vi.useRealTimers();
      await runtime.dispose();
    }
  });

  it("rejects a late START reply after the Pi transport fails", async () => {
    const workers = mockWorkers(), runtime = createPiRuntime({ dataDir: await temp() });
    const spawnWorker = workers.spawnWorker.getMockImplementation()!;
    workers.spawnWorker.mockImplementation((...args) => {
      const child = spawnWorker(...args) as unknown as typeof workers.children[number];
      const send = child.send.getMockImplementation() as (message: {command?:string;requestId?:string}, callback: (error: Error | null) => void) => boolean;
      child.send.mockImplementation((message, callback) => {
        if (message.command !== "start") return send(message, callback);
        Object.assign(child, { pid: 101 });
        queueMicrotask(() => {
          child.emit("error", Error("Synthetic transport interruption"));
          child.emit("message", { type: "response", requestId: message.requestId, value: null });
          callback(null);
        });
        return true;
      });
      return child as never;
    });
    runtime.configure({ onTool: async () => null, onEvent: () => {} });
    try {
      await expect(runtime.start(input)).rejects.toMatchObject({ code: "PI_WORKER_TRANSPORT_FAILED" });
      expect(workers.terminate).toHaveBeenCalledOnce();
    } finally { await runtime.dispose(); }
  });

  it("retries native Pi cancellation without releasing unconfirmed custody", async () => {
    const workers = mockWorkers(), runtime = createPiRuntime({ dataDir: await temp() });
    const onEvent = vi.fn();
    runtime.configure({ onTool: async () => null, onEvent });
    await runtime.start(input);
    workers.terminate.mockRejectedValueOnce(Error("Synthetic native cancellation failure"));
    try {
      await expect(runtime.cancel(ctx)).rejects.toThrow("Synthetic native cancellation failure");
      expect(onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: "settled" }));
      await expect(runtime.cancel(ctx)).resolves.toBeUndefined();
      expect(workers.terminate).toHaveBeenCalledTimes(2);
      expect(onEvent).toHaveBeenCalledWith({ ...ctx, type: "settled", aborted: true });
    } finally {
      const child = workers.children[0];
      if (Reflect.get(child, "exitCode") === null) {
        Object.assign(child, { connected: false, exitCode: 1 });
        child.emit("exit", 1, null);
      }
      await runtime.dispose();
    }
  });

  it("reports Pi settlement after confirmed cancel even when usage observation throws", async () => {
    const workers = mockWorkers(), runtime = createPiRuntime({ dataDir: await temp() });
    const events: RuntimeEvent[] = [];
    runtime.configure({ onTool: async () => null, onEvent: event => {
      events.push(event);
      if (event.type === "usage") throw new Error("synthetic usage observer failure");
    } });
    try {
      await runtime.start(input);
      await expect(runtime.cancel(ctx)).resolves.toBeUndefined();
      expect(workers.terminate).toHaveBeenCalledOnce();
      expect(events).toContainEqual({ ...ctx, type: "settled", aborted: true });
      await expect(runtime.start({ ...input, runId: "successor" })).resolves.toBeUndefined();
    } finally { await runtime.dispose(); }
  });

  it("retains worker custody after a transport error without confirmed native exit", async () => {
    const workers = mockWorkers(), runtime = createPiRuntime({ dataDir: await temp() });
    const onEvent = vi.fn();
    runtime.configure({ onTool: async () => null, onEvent });
    await runtime.start(input);
    const child = workers.children[0];
    Object.assign(child, { pid: 101 });
    const unconfirmed = new Error("synthetic native termination failure");
    workers.terminate.mockRejectedValue(unconfirmed);
    try {
      child.emit("error", new Error("synthetic transport failure"));
      await expect(runtime.followUp(input)).rejects.toMatchObject({ code: "PI_STALE_RUN" });
      await expect(runtime.cancel(ctx)).rejects.toBe(unconfirmed);
      expect(onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: "settled" }));
      await expect(runtime.dispose()).rejects.toBe(unconfirmed);
    } finally {
      Object.assign(child, { connected: false, exitCode: 1 });
      child.emit("exit", 1, null);
      await runtime.dispose();
    }
  });

  it.each(["exit", "error"] as const)("settles and releases an exited worker when an observer throws (%s)", async eventType => {
    const workers = mockWorkers(), runtime = createPiRuntime({ dataDir: await temp() });
    const events: string[] = [];
    runtime.configure({ onTool: async () => null, onEvent: event => { events.push(event.type); throw new Error("synthetic observer failure"); } });
    await runtime.start(input);
    const child = workers.children[0];
    Object.assign(child, { connected: false, exitCode: 1 });
    const notify = () => eventType === "exit" ? child.emit("exit", 1, null) : child.emit("error", new Error("worker transport failed"));
    expect(notify).not.toThrow();
    expect(events).toContain("settled");
    await expect(runtime.followUp(input)).rejects.toMatchObject({ code: "PI_STALE_RUN" });
    await runtime.start({ ...input, runId: "successor" });
    await runtime.dispose();
    expect(workers.terminate).toHaveBeenCalledTimes(1);
  });

  it("rejects a follow-up queued behind startup when that run already settled", async () => {
    const workers = mockWorkers(), runtime = createPiRuntime({dataDir:await temp()}), acknowledgement=barrier(), entered=barrier();
    const events:unknown[]=[];runtime.configure({onTool:async()=>null,onEvent:event=>events.push(event)});
    const spawnWorker=workers.spawnWorker.getMockImplementation()!;
    workers.spawnWorker.mockImplementationOnce((...args)=>{
      const child=spawnWorker(...args) as ReturnType<typeof spawn> & {send:ReturnType<typeof vi.fn>}, send=child.send.getMockImplementation() as (message:{command?:string},callback:(error:Error|null)=>void)=>boolean;
      child.send.mockImplementation((message:{command?:string},callback:(error:Error|null)=>void)=>{if(message.command==='start'){entered.release();void acknowledgement.promise.then(()=>send(message,callback));return true;}return send(message,callback);});
      return child;
    });
    try{
      const starting=runtime.start(input);await entered.promise;
      const follow=runtime.followUp({...input,inputId:'queued-follow-up'});
      const rejection=expect(follow).rejects.toThrow(/active|stale|revok/i);
      workers.children[0].emit('message',{type:'event',ctx,event:{...ctx,type:'settled',aborted:false}});
      acknowledgement.release();await starting;await rejection;
      expect(workers.commands.filter(c=>c.command==='followUp')).toHaveLength(0);
      expect(events).toContainEqual({...ctx,type:'settled',aborted:false});
    }finally{acknowledgement.release();await runtime.dispose();}
  });
  it("revokes a start before its serial queue callback runs", async () => {
    const workers = mockWorkers();
    const runtime = createPiRuntime({ dataDir: await temp() });
    runtime.configure({ onTool: async () => null, onEvent: () => {} });
    try {
      const starting = runtime.start(input);
      const outcome = expect(starting).rejects.toThrow(/abort|cancel|revok/i);
      await runtime.cancel(ctx);
      await outcome;
      expect(workers.spawnWorker).not.toHaveBeenCalled();
      expect(workers.commands.some(command => command.command === "start")).toBe(false);
    } finally { await runtime.dispose(); }
  });

  it("revokes a replacement queued behind another run's asynchronous startup acknowledgement", async () => {
    const workers = mockWorkers();
    const runtime = createPiRuntime({ dataDir: await temp() });
    runtime.configure({ onTool: async () => null, onEvent: () => {} });
    const entered = barrier();
    const acknowledgement = barrier();
    const spawnWorker = workers.spawnWorker.getMockImplementation()!;
    workers.spawnWorker.mockImplementationOnce((...args) => {
      const child = spawnWorker(...args) as ReturnType<typeof spawn> & {send:ReturnType<typeof vi.fn>};
      const send = child.send.getMockImplementation() as (message:{command?:string},callback:(error:Error|null)=>void)=>boolean;
      child.send.mockImplementation((message: {command?:string}, callback: (error: Error | null) => void) => {
        if (message.command === "start") {
          entered.release();
          void acknowledgement.promise.then(() => send(message, callback));
          return true;
        }
        return send(message, callback);
      });
      return child;
    });
    try {
      const first = runtime.start(input);
      await entered.promise;
      const nextInput = { ...input, runId: "run-b", epoch: ctx.epoch + 1 };
      const next = runtime.start(nextInput);
      const outcome = expect(next).rejects.toThrow(/abort|cancel|revok/i);
      await runtime.cancel(nextInput);
      acknowledgement.release();
      await first;
      await outcome;
      expect(workers.spawnWorker).toHaveBeenCalledTimes(1);
      expect(workers.commands.filter(command => command.command === "abort")).toEqual([]);
    } finally { acknowledgement.release(); await runtime.dispose(); }
  });

  it("revokes asynchronous mkdir setup without cancelling a newer run on the same thread", async () => {
    const workers = mockWorkers();
    const runtime = createPiRuntime({ dataDir: await temp() });
    runtime.configure({ onTool: async () => null, onEvent: () => {} });
    const entered = barrier();
    const setup = barrier();
    vi.spyOn(fileSystem, "mkdir").mockImplementationOnce(async () => { entered.release(); await setup.promise; return undefined; });
    const starting = runtime.start(input);
    const outcome = expect(starting).rejects.toThrow(/abort|cancel|revok/i);
    try {
      await entered.promise;
      await runtime.cancel(ctx);
      const nextInput = { ...input, runId: "run-b", epoch: ctx.epoch + 1 };
      const next = runtime.start(nextInput);
      setup.release();
      await outcome;
      await next;
      await runtime.cancel(ctx);
      expect(workers.commands.filter(command => command.command === "start").map(command => command.input!.runId)).toEqual(["run-b"]);
      expect(workers.commands.filter(command => command.command === "abort")).toEqual([]);
    } finally { setup.release(); await runtime.dispose(); }
  });

  it.each(["cancel", "dispose"] as const)("rechecks %s after asynchronous worker creation before sending start", async action => {
    const workers = mockWorkers();
    const runtime = createPiRuntime({ dataDir: await temp() });
    runtime.configure({ onTool: async () => null, onEvent: () => {} });
    const spawnWorker = workers.spawnWorker.getMockImplementation()!;
    let cancellation: Promise<void> | undefined;
    workers.spawnWorker.mockImplementationOnce((...args) => {
      const child = spawnWorker(...args);
      queueMicrotask(() => { cancellation = action === "cancel" ? runtime.cancel(ctx) : runtime.dispose(); });
      return child;
    });
    try {
      await expect(runtime.start(input)).rejects.toThrow(/abort|cancel|revok|disposed/i);
      await cancellation;
      expect(workers.commands.some(command => command.command === "start")).toBe(false);
      expect(workers.terminate).toHaveBeenCalledTimes(1);
    } finally { await runtime.dispose(); }
  });

  it("rechecks revocation while terminating the previous run before replacement setup", async () => {
    const workers = mockWorkers();
    const runtime = createPiRuntime({ dataDir: await temp() });
    runtime.configure({ onTool: async () => null, onEvent: () => {} });
    const terminating = barrier();
    const termination = barrier();
    try {
      await runtime.start(input);
      const terminate = workers.terminate.getMockImplementation()!;
      workers.terminate.mockImplementationOnce(async child => { terminating.release(); await termination.promise; await terminate(child); });
      const nextInput = { ...input, runId: "run-b", epoch: ctx.epoch + 1 };
      const starting = runtime.start(nextInput);
      const outcome = expect(starting).rejects.toThrow(/abort|cancel|revok/i);
      await terminating.promise;
      await runtime.cancel(nextInput);
      termination.release();
      await outcome;
      expect(workers.spawnWorker).toHaveBeenCalledTimes(1);
      expect(workers.commands.filter(command => command.command === "start")).toHaveLength(1);
    } finally { termination.release(); await runtime.dispose(); }
  });

  it("terminates the real worker process tree, including a descendant", async () => {
    const child = spawn(process.execPath, ["-e", "const {spawn}=require('node:child_process'); const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); process.send({pid:c.pid}); setInterval(()=>{},1000);"], { stdio: ["ignore", "ignore", "ignore", "ipc"], detached: process.platform !== "win32", windowsHide: true });
    const descendant = await new Promise<number>((resolve, reject) => { child.once("message", (message: {pid:number}) => resolve(message.pid)); child.once("error", reject); });
    try {
      expect(await isExecuting(descendant)).toBe(true);
      await terminateProcessTree(child);
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
      await vi.waitFor(async () => { expect(await isExecuting(descendant)).toBe(false); });
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      try { process.kill(descendant, "SIGKILL"); } catch {}
    }
  });
  it("keeps actionable auth prose while redacting credentials and OAuth redirect URLs", () => {
    expect(safeError(new Error("API-key billing fallback is disabled."))).toBe("API-key billing fallback is disabled.");
    const output = safeError(new Error('access_token=secret-access refresh_token:secret-refresh api_key="secret-key" Authorization: Bearer secret-bearer https://localhost/auth?code=private-code'));
    expect(output).not.toMatch(/secret-access|secret-refresh|secret-key|secret-bearer|private-code/);
  });
  it("does not start a new worker after disposal races with asynchronous setup", async () => {
    const dir = await temp();
    const runtime = createPiRuntime({ dataDir: dir });
    const result = runtime.models();
    const failure = expect(result).rejects.toThrow(/disposed/);
    await runtime.dispose();
    await failure;
  });
  it("returns useful subscription auth errors with the original run context, never API-key fallback", async () => {
    const dir = await temp();
    await mkdir(join(dir, "pi"), { recursive: true });
    await writeFile(join(dir, "pi", "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "dummy-not-an-oauth-credential" } }));
    const runtime = createPiRuntime({ dataDir: dir });
    const events: RuntimeEvent[] = [];
    runtime.configure({ onTool: async () => { throw new Error("must never run"); }, onEvent: event => events.push(event) });
    try {
      const models = runtime.models();
      await expect(models).rejects.toThrow(/pnpm agent:login/);
      await expect(models).rejects.toMatchObject({ code: "PI_AUTH_REQUIRED" });
      await expect(runtime.start(input)).rejects.toThrow(/pnpm agent:login/);
      expect(events.find(e => e.type === "error")).toMatchObject({ ...ctx, message: expect.stringMatching(/subscription|ChatGPT/i) });
      expect(events.some(e => e.type === "assistant.delta")).toBe(false);
    } finally { await runtime.dispose(); }
  }, 30_000);
});

describe("subscription login storage", () => {
  it("removes its temporary device ID after a synthetic partial write", async () => {
    const root = await temp(), agent = join(root, "pi");
    const native = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const failure = Object.assign(new Error("synthetic full disk"), { code: "ENOSPC" });
    const scratch = (path: unknown) => typeof path === "string" && path.includes(".device-id-") && path.endsWith(".tmp");
    const write = vi.spyOn(fileSystem, "writeFile").mockImplementation(async (path, data, options) => {
      if (!scratch(path)) return native.writeFile(path, data, options);
      await native.writeFile(path, "partial", options); throw failure;
    });
    const open = vi.spyOn(fileSystem, "open").mockImplementation(async (path, flags, mode) => {
      const handle = await native.open(path, flags, mode);
      if (scratch(path)) {
        const real = handle.writeFile.bind(handle);
        handle.writeFile = async () => { await real("partial"); throw failure; };
      }
      return handle;
    });
    try {
      await expect(getOrCreateDeviceId(root)).rejects.toBe(failure);
      expect(await native.readdir(agent)).toEqual([]);
    } finally { open.mockRestore(); write.mockRestore(); }
    const id = await getOrCreateDeviceId(root);
    expect(await native.readFile(join(agent, "device-id"), "utf8")).toBe(id);
    expect(await native.readdir(agent)).toEqual(["device-id"]);
  });

  it("rejects an oversized installation ID before accepting it", async () => {
    const dir = await temp();
    await mkdir(join(dir, "pi"), { recursive: true });
    await writeFile(join(dir, "pi", "device-id"), "0".repeat(1024 * 1024));
    await expect(getOrCreateDeviceId(dir)).rejects.toThrow(/device ID is invalid/);
  });

  it("uses one stable app installation ID across logins, including concurrent first use", async () => {
    const dir = await temp();
    const ids = await Promise.all([getOrCreateDeviceId(dir), getOrCreateDeviceId(dir), getOrCreateDeviceId(dir)]);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await getOrCreateDeviceId(dir)).toBe(ids[0]);
    expect(await readFile(join(dir, "pi", "device-id"), "utf8")).toBe(ids[0]);
  });
});

it("validates only the Pi session header without loading the transcript body", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-header-bound-"));
  const sessions = taskPaths(root, "thread").sessionsDir;
  const path = join(sessions, "saved.jsonl");
  try {
    await mkdir(sessions, {recursive: true});
    const header = JSON.stringify({type: "session", id: "test", version: 3, cwd: "/日本語"});
    await writeFile(path, header + "\r\n" + "historical content\n".repeat(100_000));
    const fullRead = vi.spyOn(fileSystem, "readFile");
    try {
      await expect(validateSessionPath(root, path, "thread")).resolves.toBe(await fileSystem.realpath(path));
      expect(fullRead).not.toHaveBeenCalled();
      await writeFile(path, header);
      await expect(validateSessionPath(root, path, "thread")).resolves.toBe(await fileSystem.realpath(path));
    } finally { fullRead.mockRestore(); }
    await writeFile(path, JSON.stringify({type: "session", id: "test", version: 3, extra: "x".repeat(64 * 1024)}));
    await expect(validateSessionPath(root, path, "thread")).rejects.toMatchObject({code: "PI_SESSION_INVALID"});
    await writeFile(path, JSON.stringify({type: "session", id: "", version: 3}));
    await expect(validateSessionPath(root, path, "thread")).rejects.toMatchObject({code: "PI_SESSION_INVALID"});
    await writeFile(path, JSON.stringify({type: "session", id: "test", version: -1}));
    await expect(validateSessionPath(root, path, "thread")).rejects.toMatchObject({code: "PI_SESSION_INVALID"});
  } finally { await rm(root, {recursive: true, force: true}); }
});

it.each(["throw", "callback"] as const)("clears the Pi acknowledgment timer when an IPC follow-up fails via %s", async mode => {
  const workers = mockWorkers(), runtime = createPiRuntime({dataDir: await temp()});
  runtime.configure({onTool: async () => null, onEvent: () => {}});
  try {
    await runtime.start(input);
    vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
    const count = vi.getTimerCount(), failure = new Error("Synthetic IPC send failure");
    workers.children[0].send.mockImplementationOnce((_message: unknown, callback: (error: Error) => void) => {
      if (mode === "throw") throw failure;
      queueMicrotask(() => callback(failure));
      return false;
    });
    await expect(runtime.followUp({...input, inputId: "send-failed"})).rejects.toThrow(failure);
    expect(vi.getTimerCount()).toBe(count);
    await expect(runtime.followUp({...input, inputId: "send-retry"})).resolves.toBeUndefined();
  } finally { vi.useRealTimers(); await runtime.dispose(); }
});

it("rejects a malformed UTF-8 Pi header instead of substituting characters", async () => {
  const fileSystem = await import("node:fs/promises");
  const root = await fileSystem.mkdtemp(join(tmpdir(), "pi-invalid-utf8-"));
  try {
    const { sessionsDir } = taskPaths(root, "thread");
    await fileSystem.mkdir(sessionsDir, { recursive: true });
    const path = join(sessionsDir, "session.jsonl");
    await fileSystem.writeFile(path, Buffer.concat([
      Buffer.from('{"type":"session","id":"'), Buffer.from([0xc2]), Buffer.from('","version":3}\n'),
    ]));
    await expect(validateSessionPath(root, path, "thread")).rejects.toMatchObject({ code: "PI_SESSION_INVALID" });
  } finally { await fileSystem.rm(root, { recursive: true, force: true }); }
});

it("distinguishes missing, torn and oversized Pi history on resume reads", async () => {
  const fileSystem = await import("node:fs/promises");
  const root = await fileSystem.mkdtemp(join(tmpdir(), "pi-history-recovery-"));
  const runtime = createPiRuntime({ dataDir: root });
  try {
    const { sessionsDir } = taskPaths(root, "thread");
    await fileSystem.mkdir(sessionsDir, { recursive: true });
    const path = join(sessionsDir, "session.jsonl");
    const header = JSON.stringify({ type: "session", id: "s1", version: 3 });
    const envelope = encodeInput({ ...input, prompt: "delivered work", inputId: "input-1" });
    const delivered = JSON.stringify({ type: "message", message: { role: "user", content: envelope } });
    // A torn final append still yields every durable delivered input.
    await fileSystem.writeFile(path, header + "\n" + delivered + "\n" + delivered.slice(0, 20));
    expect(await runtime.history(path)).toEqual(["input-1"]);
    // A missing transcript is a typed recovery state, not a raw ENOENT.
    await fileSystem.rm(path);
    await expect(runtime.history(path)).rejects.toMatchObject({ code: "PI_SESSION_MISSING" });
    await expect(validateSessionPath(root, path, "thread")).rejects.toMatchObject({ code: "PI_SESSION_MISSING" });
    // Many valid entries inside the byte bound still resume and dedupe.
    await fileSystem.writeFile(path, header + "\n" + Array.from({ length: 2000 }, () => delivered).join("\n"));
    expect(await runtime.history(path)).toEqual(["input-1"]);
    // The total transcript read is bounded too; many individually small entries
    // cannot force resume to scan unbounded history.
    const oneMegabyteEntry = "x".repeat(1024 * 1024);
    await fileSystem.writeFile(path, header + "\n" + Array.from({ length: 33 }, () => oneMegabyteEntry).join("\n"));
    await expect(runtime.history(path)).rejects.toMatchObject({ code: "PI_HISTORY_LIMIT" });
    // A single oversized entry also fails closed.
    await fileSystem.writeFile(path, header + "\n" + "x".repeat(33 * 1024 * 1024));
    await expect(runtime.history(path)).rejects.toMatchObject({ code: "PI_HISTORY_LIMIT" });
  } finally { await runtime.dispose(); await fileSystem.rm(root, { recursive: true, force: true }); }
});
