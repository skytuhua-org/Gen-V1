import { spawn, type ChildProcess } from "node:child_process";
import { networkProxyChildEnv } from '../core/network-proxy-transport.ts';
import { randomUUID } from "node:crypto";
import { mkdir, open } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from 'zod';
import { HarnessError, type ModelInfo, type RunContext, type RuntimeAdapter, type RuntimeCallbacks, type StartRun } from "../contracts/index.ts";
import { attemptUsageInputV1Schema } from '../contracts/token-efficiency.ts';
import { messageInputIds } from "./input-envelope.ts";
import { parseWorkerHostMessage, routeToolCall, sameContext, type ToolRequest } from "./ipc.ts";
import { safeError } from "./sdk.ts";
import { taskPaths, validateSessionPath } from "./session.ts";
import { terminateProcessTree } from "./process-tree.ts";
import {assertModelOnlyInput,type ModelPurpose} from '../runtime/model-only.ts';
import {MEMORY_CHECKPOINT_TIMEOUT_MS,requiresMemoryCheckpoint,routeMemoryCheckpoint,sameMemoryCheckpointRequirement} from '../runtime/memory-checkpoint.ts';
import { TRUSTED_MODULE_PRELOAD_ARGUMENTS } from "../core/trusted-module-resolution.ts";
import { hostFlagEnabled } from '../core/host-flags.ts';
import { capabilityEnabled } from "../core/capability-flags.ts";

interface Worker {
  process: ChildProcess; ctx?: RunContext; allowed: Set<string>; active: boolean; stopping: boolean; transportFailed?: boolean;
  authority?: RunAuthority;
  pending: Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>;
  exited: Promise<void>;
  termination?: Promise<void>;
  input?:StartRun;sessionPath?:string;checkpointWork?:Promise<void>;
}
interface RunAuthority { ctx: RunContext; revoked: boolean; settled?: boolean; worker?: Worker }
const failedTransport = () => new HarnessError("PI_WORKER_TRANSPORT_FAILED", "Pi worker transport failed before completing the request.");
const piAttemptUsageSchema = attemptUsageInputV1Schema.pick({
  attemptId: true, phase: true, attemptScope: true, dispatch: true, outcome: true, source: true, format: true, raw: true, pricing: true, measurementRef: true, measurementCoverage: true,
}).extend({ providerId: z.string().min(1).max(200), modelId: z.string().min(1).max(300) });

export function createPiRuntime({ dataDir,modelOnly:requestedModelOnly,purpose,projectSemanticInput,retryDisabled,progressiveSchemaCandidate }: { dataDir: string;modelOnly?:boolean;purpose?:ModelPurpose;projectSemanticInput?:boolean;retryDisabled?:boolean;progressiveSchemaCandidate?:boolean }): RuntimeAdapter {
  const modelOnly=requestedModelOnly||purpose==='prediction'||purpose==='memory-extraction'||purpose==='context-auxiliary'||purpose==='composer-enhance';
  const storage = resolve(dataDir);
  let callbacks: RuntimeCallbacks | undefined;
  let disposed = false;
  const runs = new Map<string, Worker>();
  const authorities = new Set<RunAuthority>();
  const workers = new Set<Worker>();
  const locks = new Map<string, Promise<unknown>>();
  let modelCache: ModelInfo[] | undefined;
  let modelDiscovery: Promise<ModelInfo[]> | undefined;
  let modelCacheEpoch=0,modelDiscoveryEpoch=0,modelDiscoveryProvider:string|undefined;
  // An empty provider can be a fresh result or an invalidated cache slot.
  const invalidatedProviders=new Set<string>();
  function serial<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(action);
    locks.set(key, next);
    void next.finally(() => { if (locks.get(key) === next) locks.delete(key); }).catch(() => {});
    return next;
  }
  // An observer cannot change confirmed native teardown or veto the next notification.
  const notifyLifecycle = (notify: () => void) => { try { notify(); } catch { /* Lifecycle observers are independent. */ } };
  const ownsRun = (worker: Worker) => !disposed && !worker.stopping && !worker.authority?.revoked && (!worker.ctx || runs.get(worker.ctx.threadId) === worker);
  const current = (worker: Worker) => ownsRun(worker) && !worker.transportFailed;
  function emit(worker: Worker, type: string, message: string) {
    if (worker.ctx && current(worker)) callbacks?.onEvent({ ...worker.ctx, type, message });
  }
  function assertContext(ctx: RunContext) {
    if (disposed) throw new HarnessError("PI_DISPOSED", "Pi runtime is disposed.");
    if (!callbacks) throw new HarnessError("PI_NOT_CONFIGURED", "Configure Pi runtime callbacks before starting work.");
    if (!ctx.threadId || !ctx.runId || !Number.isSafeInteger(ctx.epoch) || ctx.epoch < 0) throw new HarnessError("PI_CONTEXT_INVALID", "Invalid Pi run context.");
  }
  function assertAuthority(authority?: RunAuthority) {
    if (disposed) throw new HarnessError("PI_DISPOSED", "Pi runtime is disposed.");
    if (authority) {
      assertContext(authority.ctx);
      if (authority.revoked) throw new HarnessError("PI_RUN_ABORTED", "Pi run authority was revoked by cancellation.");
    }
  }
  const WORKER_ENV = ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "SystemDrive", "WINDIR", "COMSPEC", "PATHEXT", "HOME", "HOMEDRIVE", "HOMEPATH", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "USERNAME", "USER", "LOGNAME", "SHELL", "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "NODE_EXTRA_CA_CERTS", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy"];
  function workerEnvironment(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: "1", PI_OFFLINE: "1" };
    for (const name of WORKER_ENV) if (process.env[name] !== undefined) env[name] = process.env[name];
    Object.assign(env, networkProxyChildEnv()); // #1531 T03: profile policy wins over inherited env
    return env;
  }
  async function spawnWorker(authority?: RunAuthority): Promise<Worker> {
    const ctx = authority?.ctx;
    assertAuthority(authority);
    await mkdir(taskPaths(storage, ctx?.threadId ?? "models").agentDir, { recursive: true, mode: 0o700 });
    assertAuthority(authority);
    const child = spawn(process.execPath, ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href, ...TRUSTED_MODULE_PRELOAD_ARGUMENTS, fileURLToPath(new URL("./worker.ts", import.meta.url))], {
      cwd: taskPaths(storage, "worker").agentDir,
      stdio: ["ignore", "ignore", "ignore", "ipc"], detached: process.platform !== "win32", windowsHide: true,
      env: workerEnvironment(), serialization: "advanced",
    });
    let didExit!: () => void;
    const worker: Worker = { process: child, ctx, authority, allowed: new Set(), active: !!ctx, stopping: false, pending: new Map(), exited: new Promise(resolve => { didExit = resolve; }) };
    if (authority) authority.worker = worker;
    workers.add(worker);
    child.on("message", (rawMessage: unknown) => {
      const message = parseWorkerHostMessage(rawMessage);
      if (!message) return;
      if (message.type === "response") {
        const pending = worker.pending.get(message.requestId);
        if (!pending) return;
        worker.pending.delete(message.requestId); clearTimeout(pending.timer);
        if (typeof message.error === "string") pending.reject(new HarnessError(typeof message.code === "string" ? message.code : "PI_WORKER_ERROR", message.error)); else pending.resolve(message.value);
      } else if (message.type === "ready" && worker.ctx && sameContext(message.ctx, worker.ctx) && current(worker)) {
        worker.allowed = new Set(modelOnly?[]:message.tools);
      } else if (message.type === "event" && worker.ctx && sameContext(message.ctx, worker.ctx) && sameContext(message.event, worker.ctx) && current(worker)) {
        if(message.event.type==='session'&&typeof message.event.sessionPath==='string')worker.sessionPath=message.event.sessionPath;
        if (message.event.type === "settled") {
          worker.active = false;
          if (worker.authority) { worker.authority.settled = true; worker.authority.revoked = true; }
        }
        callbacks?.onEvent(message.event);
      } else if (message.type === 'usage.attempt' && worker.ctx && worker.input && worker.active && current(worker) && sameContext(message.ctx, worker.ctx)) {
        const observe = callbacks?.onNativeAttemptUsage;
        if (!observe) return;
        const parsed = piAttemptUsageSchema.safeParse(message.attemptUsage);
        if (!parsed.success) return;
        const { providerId, modelId, ...receipt } = parsed.data;
        if (modelId !== worker.input.modelId || providerId !== worker.input.modelId.split('/')[0]) return;
        try { void Promise.resolve(observe({ ...worker.ctx }, receipt)).catch(() => {}); }
        catch { /* A private diagnostic observer cannot affect the owning worker. */ }
      } else if(message.type==='memory.checkpoint'&&worker.ctx&&current(worker)){
        const request=message.request;
        let expired = false;
        const check=()=>{if(expired||!current(worker)||!worker.active||modelOnly||!worker.input||!requiresMemoryCheckpoint(worker.input.memoryCheckpoint))throw new HarnessError('MEMORY_CHECKPOINT_OWNER','Native checkpoint authority is no longer current.');};
        const respond=(value?:unknown)=>{try{if(current(worker)&&child.connected)child.send({type:'memory.checkpoint.result',requestId:request?.requestId,ctx:worker.ctx,...(value?{value}:{error:'Required memory checkpoint was not confirmed.'})},()=>{});}catch{/* A disconnected owner cannot resume native compaction. */}};
        if(worker.checkpointWork){respond();return;}
        const work=Promise.resolve().then(()=>{check();return routeMemoryCheckpoint(request,{adapterId:'pi',ctx:worker.ctx!,sessionPath:worker.sessionPath??worker.input!.sessionPath??'',modelId:worker.input!.modelId,accountId:worker.input!.accountId??null},callbacks?.onMemoryCheckpoint,check);});
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<undefined>(resolve => {
          timer = setTimeout(() => { expired = true; resolve(undefined); }, MEMORY_CHECKPOINT_TIMEOUT_MS);
        });
        const completion = Promise.race([work, deadline]).then(respond, () => respond()).finally(() => clearTimeout(timer));
        worker.checkpointWork = completion;
        // The deadline bounds receipt and teardown waits. A still-pending host
        // callback occupies the slot so repeated IPC cannot pile up persistence work.
        const clear = () => { if (worker.checkpointWork === completion) worker.checkpointWork = undefined; };
        void work.then(clear, clear);
      } else if (message.type === "tool.call" && worker.ctx && current(worker)) {
        const request = message as ToolRequest;
        void routeToolCall(request, worker.ctx, worker.allowed, callbacks!.onTool).then(
          reply => { if (current(worker) && child.connected) child.send(reply, () => {}); },
          error => { if (current(worker) && child.connected) child.send({ type: "tool.result", requestId: request.requestId, toolCallId: request.toolCallId, ctx: worker.ctx, error: safeError(error) }, () => {}); },
        );
      }
    });
    const rejectPending = (error: Error) => {
      for (const pending of worker.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
      worker.pending.clear();
    };
    let didEnd = false;
    const ended = () => {
      if (didEnd) return;
      didEnd = true;
      rejectPending(new HarnessError("PI_WORKER_EXITED", "Pi worker exited before completing the request. Run pnpm install if the SDK cannot load; retry or sign in with pnpm agent:login."));
      if (worker.active && !worker.stopping) {
        notifyLifecycle(() => emit(worker, "error", "Pi worker exited unexpectedly. Persisted history will determine which inputs were delivered."));
        const ctx = worker.ctx;
        if (ctx && ownsRun(worker)) notifyLifecycle(() => callbacks?.onEvent({ ...ctx, type: "settled", aborted: true }));
      }
      worker.active = false;
      if (worker.authority) { worker.authority.settled = true; worker.authority.revoked = true; }
      if (worker.ctx && runs.get(worker.ctx.threadId) === worker) runs.delete(worker.ctx.threadId);
      const release=()=>{workers.delete(worker);if(authority)authorities.delete(authority);};
      // Native exit revokes execution. Only the bounded checkpoint wait remains.
      if(worker.checkpointWork)void worker.checkpointWork.then(release,release);else release();
      didExit();
    };
    child.once("exit", ended);
    child.on("error", error => {
      if (didEnd) return;
      // IPC can fail while a spawned process is still running. Reject pending
      // replies without treating the transport failure as confirmed native exit.
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
        notifyLifecycle(() => emit(worker, "error", safeError(error)));
        ended();
        return;
      }
      const report = current(worker);
      worker.transportFailed = true;
      rejectPending(failedTransport());
      if (report && ctx) notifyLifecycle(() => callbacks?.onEvent({ ...ctx, type: "error", message: safeError(error) }));
    });
    return worker;
  }
  function request(worker: Worker, command: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<unknown> {
    if (worker.transportFailed && command !== "abort") return Promise.reject(failedTransport());
    if (!worker.process.connected) return Promise.reject(new Error("Pi worker is disconnected."));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { worker.pending.delete(requestId); reject(new Error(`Pi ${command} did not acknowledge within ${timeoutMs / 1000} seconds.`)); }, timeoutMs);
      worker.pending.set(requestId, { resolve, reject, timer });
      const fail = (error: unknown) => {
        if (!worker.pending.delete(requestId)) return;
        clearTimeout(timer);
        reject(error);
      };
      try {
        const measureAttemptUsage = (command === 'start' || command === 'compact') && callbacks?.onNativeAttemptUsage;
        const deferredTools = capabilityEnabled('context.compilerV1') && capabilityEnabled('tools.deferredV1');
        worker.process.send({ type: "command", requestId, command, dataDir: storage, ...(modelOnly?{modelOnly:true}:{}), ...(purpose?{purpose}:{}), ...(measureAttemptUsage ? { measureAttemptUsage: true } : {}), ...(retryDisabled===true?{retryDisabled:true}:{}), ...((command === 'start' || command === 'compact') && hostFlagEnabled('verification.workflowV1') ? { verificationWorkflow: true } : {}), ...(deferredTools?{deferredTools:true}:{}), ...(progressiveSchemaCandidate===true?{progressiveSchemaCandidate:true}:{}), ...args }, error => {
          if (error) fail(error);
        });
      } catch (error) { fail(error); }
    });
  }
  async function terminate(worker: Worker) {
    if (worker.termination) return worker.termination;
    worker.stopping = true;
    worker.termination = (async () => {
      if (worker.process.connected) await request(worker, "abort", { ctx: worker.ctx }, 1500).catch(() => {});
      await terminateProcessTree(worker.process);
      await worker.exited;
      await worker.checkpointWork?.catch(()=>{});
    })().catch(error => {
      // Keep the stopped worker in custody while allowing a later teardown attempt.
      worker.termination = undefined;
      throw error;
    });
    return worker.termination;
  }
  async function prepare(authority: RunAuthority) {
    assertAuthority(authority);
    const ctx = authority.ctx;
    const old = runs.get(ctx.threadId);
    if (old) {
      if (old.ctx!.epoch > ctx.epoch || (old.ctx!.epoch === ctx.epoch && old.active)) throw new HarnessError("PI_STALE_RUN", "A Pi run with this epoch is already active; use followUp for the current run.");
      await terminate(old);
      assertAuthority(authority);
    }
    const worker = await spawnWorker(authority);
    assertAuthority(authority);
    runs.set(ctx.threadId, worker);
    return worker;
  }
  async function queueRun(input: StartRun, command: "start" | "compact", timeoutMs?: number): Promise<void> {
    if(modelOnly)assertModelOnlyInput(input,purpose);
    assertContext(input);
    if(requiresMemoryCheckpoint(input.memoryCheckpoint)&&(modelOnly||!callbacks?.onMemoryCheckpoint))throw new HarnessError('MEMORY_CHECKPOINT_UNSUPPORTED','Required memory checkpoint persistence is unavailable to this native runtime.');
    const ctx = { threadId: input.threadId, runId: input.runId, epoch: input.epoch };
    const original = structuredClone({ ...input, ...ctx, inputIds: input.inputIds && [...input.inputIds] });
    // Cancellation owns the original run before any queue or asynchronous setup can yield.
    const authority: RunAuthority = { ctx, revoked: false };
    authorities.add(authority);
    return serial(ctx.threadId, async () => {
      try {
        const worker = await prepare(authority);
        worker.input=original;worker.sessionPath=original.sessionPath??undefined;
        assertAuthority(authority);
        await request(worker, command, { input: original, ...(modelOnly && projectSemanticInput === true && command === "start" ? { projectSemanticInput: true } : {}) }, timeoutMs);
        if (authority.settled) return;
        assertAuthority(authority);
      } catch (error) {
        if (authority.worker) await terminate(authority.worker);
        authorities.delete(authority);
        throw error;
      }
    });
  }
  return {
    configure(value) { callbacks = value; },
    models:async function models(options):Promise<ModelInfo[]> {
      assertAuthority();
      if(modelDiscovery&&(options?.providerId!==modelDiscoveryProvider||modelCacheEpoch!==modelDiscoveryEpoch)){await modelDiscovery.catch(()=>{});return models(options);}
      if (!modelDiscovery) {
        if(modelCache&&!options?.refresh&&(!options?.providerId||!invalidatedProviders.has(options.providerId))) return structuredClone(options?.providerId?modelCache.filter(model=>model.provider===options.providerId):modelCache);
        if(modelCache&&options?.providerId)invalidatedProviders.add(options.providerId);
        modelCache = options?.providerId?modelCache?.filter(model=>model.provider!==options.providerId):undefined;
        const epoch=modelCacheEpoch;modelDiscoveryEpoch=epoch;modelDiscoveryProvider=options?.providerId;
        modelDiscovery = (async () => {
          const worker = await spawnWorker();
          let models: ModelInfo[];
          try { assertAuthority(); models = await request(worker, "models",options?.providerId?{providerId:options.providerId}:{}) as ModelInfo[]; }
          finally { await terminate(worker); }
          assertAuthority();
          if(options?.providerId)models=models.filter(model=>model.provider===options.providerId);
          if(epoch===modelCacheEpoch){
           modelCache = options?.providerId?(modelCache?[...modelCache,...models]:undefined):models;
           if(options?.providerId)invalidatedProviders.delete(options.providerId);else invalidatedProviders.clear();
          }
          return models;
        })().finally(() => { modelDiscovery = undefined; });
      }
      return structuredClone(await modelDiscovery);
    },
    async invalidateModels(options) {
      modelCacheEpoch++;
      if(options?.providerId&&modelCache)invalidatedProviders.add(options.providerId);else invalidatedProviders.clear();
      modelCache = options?.providerId?modelCache?.filter(model=>model.provider!==options.providerId):undefined;
    },
    start(input) { return queueRun(input, "start"); },
    followUp(input) { if(purpose==='memory-extraction')return Promise.reject(new HarnessError('MEMORY_EXTRACTION_SESSION_UNSUPPORTED','Memory extraction cannot continue a conversation.'));if(purpose==='prediction')return Promise.reject(new HarnessError('PREDICTION_SESSION_UNSUPPORTED','Predictions cannot continue a conversation.'));if(purpose==='composer-enhance')return Promise.reject(new HarnessError('ENHANCE_SESSION_UNSUPPORTED','Composer enhancement cannot continue a conversation.'));if(purpose==='context-auxiliary')return Promise.reject(new HarnessError('CONTEXT_AUXILIARY_SESSION_UNSUPPORTED','Context auxiliary work cannot continue a conversation.'));return serial(input.threadId, async () => {
      assertContext(input);
      const worker = runs.get(input.threadId);
      if (!worker || !sameContext(worker.ctx, input) || !current(worker) || !worker.active) throw new HarnessError("PI_STALE_RUN", "No matching active Pi run for this follow-up. Start or resume the task first.");
      assertAuthority(worker.authority);
      if(!sameMemoryCheckpointRequirement(input.memoryCheckpoint,worker.input?.memoryCheckpoint)||(input.accountId??null)!==(worker.input?.accountId??null))throw new HarnessError('MEMORY_CHECKPOINT_OWNER','Follow-up changed the captured checkpoint or account binding.');
      worker.active = true;
      await request(worker, "followUp", { input });
    }); },
    async cancel(ctx) {
      const matching = [...authorities].filter(authority => sameContext(authority.ctx, ctx));
      if (!matching.length) return;
      for (const authority of matching) authority.revoked = true;
      await Promise.all(matching.flatMap(authority => authority.worker ? [terminate(authority.worker)] : []));
      if (!disposed) {
        notifyLifecycle(() => callbacks?.onEvent({ ...matching[0].ctx, type: "usage", usage: { activity: "idle" } }));
        notifyLifecycle(() => callbacks?.onEvent({ ...matching[0].ctx, type: "settled", aborted: true }));
      }
    },
    compact(ctx, sessionPath, modelId,accountId,memoryCheckpoint) {
      if(purpose==='memory-extraction')return Promise.reject(new HarnessError('MEMORY_EXTRACTION_SESSION_UNSUPPORTED','Memory extraction cannot compact conversations.'));
      if(purpose==='prediction')return Promise.reject(new HarnessError('PREDICTION_SESSION_UNSUPPORTED','Predictions cannot compact conversations.'));
      if(purpose==='composer-enhance')return Promise.reject(new HarnessError('ENHANCE_SESSION_UNSUPPORTED','Composer enhancement cannot compact conversations.'));
      if(purpose==='context-auxiliary')return Promise.reject(new HarnessError('CONTEXT_AUXILIARY_SESSION_UNSUPPORTED','Context auxiliary work cannot compact conversations.'));
      const input: StartRun = { ...ctx, sessionPath, modelId,accountId,memoryCheckpoint, prompt: "", inputId: "", resources: [] };
      return queueRun(input, "compact", 180_000);
    },
    async history(sessionPath) {
      if(purpose==='memory-extraction')throw new HarnessError('MEMORY_EXTRACTION_SESSION_UNSUPPORTED','Memory extraction cannot read conversations.');
      if(purpose==='prediction')throw new HarnessError('PREDICTION_SESSION_UNSUPPORTED','Predictions cannot read conversations.');
      if(purpose==='composer-enhance')throw new HarnessError('ENHANCE_SESSION_UNSUPPORTED','Composer enhancement cannot read conversations.');
      if(purpose==='context-auxiliary')throw new HarnessError('CONTEXT_AUXILIARY_SESSION_UNSUPPORTED','Context auxiliary work cannot read conversations.');
      const file = await validateSessionPath(storage, sessionPath);
      const absent = (error: unknown): never => { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new HarnessError("PI_SESSION_MISSING", "Pi session history is missing or moved. Restore the session file or start a new session."); throw error; };
      // Stream line by line: memory stays bounded, a torn final append is
      // still skipped, and total or per-record overruns fail closed instead
      // of blocking resume.
      const handle = await open(file, "r").catch(absent);
      try {
        const ids = new Set<string>(), decoder = new TextDecoder("utf-8"), buffer = Buffer.alloc(1024 * 1024);
        let pending = "", position = 0;
        const record = (line: string) => { try { const entry = JSON.parse(line); if (entry?.type === "message") for (const id of messageInputIds(entry.message)) ids.add(id); } catch { /* A torn append is not a delivered input. */ } };
        for (;;) {
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
          if (!bytesRead) break;
          position += bytesRead;
          if (position > 32 * 1024 * 1024) throw new HarnessError("PI_HISTORY_LIMIT", "Pi session history exceeds the bounded reader limit.");
          pending += decoder.decode(buffer.subarray(0, bytesRead), { stream: true });
          let newline: number;
          while ((newline = pending.indexOf("\n")) >= 0) { const line = pending.slice(0, newline); pending = pending.slice(newline + 1); if (line.length > 32 * 1024 * 1024) throw new HarnessError("PI_HISTORY_LIMIT", "Pi session history entry exceeds the bounded reader limit."); record(line); }
          if (pending.length > 32 * 1024 * 1024) throw new HarnessError("PI_HISTORY_LIMIT", "Pi session history entry exceeds the bounded reader limit.");
        }
        pending += decoder.decode();
        if (pending) record(pending);
        return [...ids];
      } finally { await handle.close(); }
    },
    async dispose() {
      disposed = true;
      modelCache = undefined;
      for (const authority of authorities) authority.revoked = true;
      await Promise.all([...workers].map(terminate));
      await modelDiscovery?.catch(() => {});
      runs.clear();
      authorities.clear();
    },
  };
}
