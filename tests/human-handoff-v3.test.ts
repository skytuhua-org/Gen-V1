import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../packages/storage/store.ts";
import { Service } from "../packages/core/service.ts";
import { BackgroundWorkCoordinator, type BackgroundWorkRecord } from "../packages/core/background-work.ts";
import { AttentionRepository } from "../packages/core/attention.ts";
import { __setCapabilityFlagForTests } from "../packages/core/capability-flags.ts";
import type { RuntimeAdapter, RuntimeCallbacks, StartRun, Thread } from "../packages/contracts/index.ts";
import { createHermesService } from "../apps/server/hermes-service.ts";
import * as hermes from "../packages/runtime-hermes/index.ts";
import type { HermesClient } from "../packages/runtime-hermes/client.ts";
import type { HumanStepV1 } from "../packages/contracts/background-work.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const key of ["jobs.backgroundV1", "jobs.serviceLifetimeV1", "jobs.idleReviewV1", "integrations.intakeV1"] as const) __setCapabilityFlagForTests(key, undefined);
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()!();
});

const command = (type: string, payload: Record<string, unknown> = {}, threadId?: string) => ({ id: randomUUID(), type, payload, ...(threadId ? { threadId } : {}) });
const SCHEMA = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] };

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "m10-handoff-"));
  const store = new Store(join(root, "state"));
  let clock = 1_700_000_000_000;
  const followUps: { id: string; threadId: string; content: string }[] = [];
  const coordinator = new BackgroundWorkCoordinator({
    store, now: () => clock,
    enqueueFollowUp: input => {
      followUps.push(input);
      store.put("outbox", input.id, input.threadId, { id: input.id, threadId: input.threadId, content: input.content, status: "persisted", runId: null });
    },
  });
  const thread: Thread = { id: "thread-1", title: "Owner", projectName: null, createdAt: new Date(clock).toISOString(), updatedAt: new Date(clock).toISOString(), status: "ready", epoch: 0, runId: null, modelId: null, sessionPath: null };
  const other: Thread = { ...thread, id: "thread-2", title: "Other" };
  store.internal("fixture.threads", null, () => { store.put("thread", thread.id, thread.id, thread); store.put("thread", other.id, other.id, other); });
  cleanups.push(() => { coordinator.dispose(); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); });
  __setCapabilityFlagForTests("jobs.backgroundV1", true);
  const owner = { threadId: thread.id, runId: null, epoch: 0, projectId: null, workspaceId: null, accountBinding: null };
  const work = coordinator.admit(command("background.work.admit"), { owner, kind: "MAINTENANCE", title: "blocked step" });
  const request = (revision: number, requiredAction: "answer" | "approval" | "credential" = "answer", responseSchema: Record<string, unknown> = SCHEMA) =>
    coordinator.requestHumanStep(command("background.human.request"), { requestId: "req-1", owner, questionRevision: revision, responseSchema, requiredAction, workId: work.workId });
  return { store, coordinator, followUps, owner, work, request, advance: (ms: number) => { clock += ms; } };
}

describe("M10-S05/T04 human handoff correlation", () => {
  it("pauses the work and blocks automatic retry while a step is pending", async () => {
    const f = fixture();
    f.request(1);
    expect(f.coordinator.work(f.work.workId).state).toBe("WAITING_HUMAN");
    f.coordinator.scheduler.register(command("background.wakeup.register"), { taskId: f.work.workId, trigger: { kind: "AT_UTC", dueAtMs: 1_700_000_000_000 } });
    await f.coordinator.scheduler.tick();
    expect(f.coordinator.scheduler.schedules()[0]!.state).toBe("BLOCKED");
    expect(f.followUps).toHaveLength(0);
  });
  it("rejects a stale answer to a superseded request revision", () => {
    const f = fixture();
    f.request(1);
    f.request(2);
    const steps = f.coordinator.humanSteps();
    expect(steps).toHaveLength(1);
    expect(steps[0]!.questionRevision).toBe(2);
    expect(() => f.coordinator.respondHumanStep(command("background.human.respond", { requestId: "req-1", revision: 1, response: { answer: "old" } }, "thread-1"), { requestId: "req-1", revision: 1, response: { answer: "old" } })).toThrowError(expect.objectContaining({ code: "STALE_REQUEST" }));
    expect(f.followUps).toHaveLength(0);
    expect(f.coordinator.work(f.work.workId).state).toBe("WAITING_HUMAN");
  });
  it("rejects a response for another thread without resuming any work", () => {
    const f = fixture();
    f.request(1);
    expect(() => f.coordinator.respondHumanStep(command("background.human.respond", { requestId: "req-1", revision: 1, response: { answer: "x" } }, "thread-2"), { requestId: "req-1", revision: 1, response: { answer: "x" } })).toThrowError(expect.objectContaining({ code: "CAPABILITY_DENIED" }));
    expect(f.followUps).toHaveLength(0);
    expect(f.coordinator.work(f.work.workId).state).toBe("WAITING_HUMAN");
  });
  it("validates the response against the exact request schema", () => {
    const f = fixture();
    f.request(1);
    expect(() => f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { answer: 42 } })).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
    expect(f.followUps).toHaveLength(0);
  });
  it("accepts one correlated answer and enqueues exactly one durable follow-up", () => {
    const f = fixture();
    f.request(1);
    const result = f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { answer: "proceed" } });
    expect(result.inputId).toBe("human:req-1:1");
    expect(f.followUps).toHaveLength(1);
    expect(f.followUps[0]!.content).toContain("human-step-response");
    expect(f.coordinator.work(f.work.workId).state).toBe("QUEUED");
    expect(f.coordinator.humanSteps()[0]!.deliveryState).toBe("ANSWERED");
    expect(f.store.all("approval")).toHaveLength(0);
  });
  it("decline settles the request as declined, never approved, with no follow-up or grant", () => {
    const f = fixture();
    f.request(1);
    f.store.internal("fixture.request", "thread-1", () => f.store.put("request", "req-1", "thread-1", { id: "req-1", threadId: "thread-1", artifactId: null, revision: 1, title: "Step", prompt: "Approve?", responseSchema: SCHEMA, basis: [], status: "pending" }));
    const result = f.coordinator.declineHumanStep(command("background.human.decline", {}, "thread-1"), { requestId: "req-1", revision: 1 });
    expect(result.declined).toBe(true);
    expect(f.coordinator.humanSteps()[0]!.deliveryState).toBe("DECLINED");
    const work = f.coordinator.work(f.work.workId);
    expect(work.state).toBe("SETTLED");
    expect(work.outcome).toBe("CANCELLED");
    expect(f.store.get<{ status: string }>("request", "req-1")!.status).toBe("withdrawn");
    expect(f.followUps).toHaveLength(0);
    expect(f.store.all("approval")).toHaveLength(0);
    expect(() => f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { answer: "late" } })).toThrowError(expect.objectContaining({ code: "STALE_REQUEST" }));
  });
  it("credential steps never accept plaintext message content", () => {
    const f = fixture();
    expect(() => f.request(1, "credential", SCHEMA)).toThrowError(expect.objectContaining({ code: "CREDENTIAL_SURFACE_REQUIRED" }));
    f.request(1, "credential", {});
    expect(() => f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { secret: "hunter2" } })).toThrowError(expect.objectContaining({ code: "CREDENTIAL_SURFACE_REQUIRED" }));
    expect(f.followUps).toHaveLength(0);
  });
});

describe("M10-D04 answer replay semantics", () => {
  it("replays the original receipt for an identical answer and conflicts on changed content", () => {
    const f = fixture();
    f.request(1);
    const first = f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { answer: "yes" } });
    const replay = f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { answer: "yes" } });
    expect(replay.replayed).toBe(true);
    expect(replay.inputId).toBe(first.inputId);
    expect(f.followUps).toHaveLength(1);
    expect(f.store.all("outbox")).toHaveLength(1);
    expect(() => f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { answer: "no" } })).toThrowError(expect.objectContaining({ code: "CONFLICT" }));
    expect(f.followUps).toHaveLength(1);
    expect(f.store.all("approval")).toHaveLength(0);
  });
});

describe("M10 human handoff host binding", () => {
  it("runs respond/decline through Service.command with durable outbox receipts", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "m10-handoff-service-"));
    const store = new Store(join(root, "state"));
    const runtime: RuntimeAdapter = { configure: () => {}, models: async () => [{ id: "test/model", provider: "test", name: "Test" }], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };
    const service = new Service(store, runtime);
    cleanups.push(async () => { await service.dispose().catch(() => {}); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); });
    __setCapabilityFlagForTests("jobs.backgroundV1", true);
    const thread = (await service.command(command("thread.create", { title: "Handoff" }))).result as Thread;
    const work = (await service.command(command("background.work.admit", { kind: "MAINTENANCE", title: "step" }, thread.id))).result as BackgroundWorkRecord;
    await service.command(command("background.human.request", { requestId: "req-http", questionRevision: 1, responseSchema: SCHEMA, requiredAction: "answer", workId: work.workId }, thread.id));
    const answered = await service.command(command("background.human.respond", { requestId: "req-http", revision: 1, response: { answer: "ok" } }, thread.id));
    const inputId = (answered.result as { inputId: string }).inputId;
    expect(store.get("outbox", inputId)).toMatchObject({ id: inputId, threadId: thread.id, status: "persisted" });
    const replay = await service.command(command("background.human.respond", { requestId: "req-http", revision: 1, response: { answer: "ok" } }, thread.id));
    expect((replay.result as { replayed: boolean }).replayed).toBe(true);
    expect(store.all<{ id: string }>("outbox").filter(input => input.id === inputId)).toHaveLength(1);
    const step = service.backgroundWork.humanSteps(thread.id)[0] as HumanStepV1;
    expect(step.deliveryState).toBe("ANSWERED");
    expect(step.resumeBinding.workId).toBe(work.workId);
  });
  it("delivers the follow-up outside the answer transaction on a model-bound thread", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "m10-handoff-delivery-"));
    const store = new Store(join(root, "state"));
    const starts: string[] = [];
    const runtime: RuntimeAdapter = { configure: () => {}, models: async () => [{ id: "test/model", provider: "test", name: "Test" }], start: async input => { starts.push(input.inputId); }, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };
    const service = new Service(store, runtime);
    cleanups.push(async () => { await service.dispose().catch(() => {}); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); });
    __setCapabilityFlagForTests("jobs.backgroundV1", true);
    const thread = (await service.command(command("thread.create", { title: "Bound" }))).result as Thread;
    store.internal("fixture.model", thread.id, () => store.put("thread", thread.id, thread.id, { ...thread, modelId: "test/model", accountId: null }));
    const work = (await service.command(command("background.work.admit", { kind: "MAINTENANCE", title: "step" }, thread.id))).result as BackgroundWorkRecord;
    await service.command(command("background.human.request", { requestId: "req-bound", questionRevision: 1, responseSchema: SCHEMA, requiredAction: "answer", workId: work.workId }, thread.id));
    const answered = await service.command(command("background.human.respond", { requestId: "req-bound", revision: 1, response: { answer: "go" } }, thread.id));
    const inputId = (answered.result as { inputId: string }).inputId;
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(starts).toContain(inputId);
    expect(store.get<{ status: string }>("outbox", inputId)!.status).toBe("processing");
  });
  it("binds one human follow-up to exact runtime acknowledgment and handling without a duplicate", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "m10-human-native-ack-"));
    const store = new Store(join(root, "state"));
    const starts: StartRun[] = [], followUps: StartRun[] = [];
    let callbacks: RuntimeCallbacks | undefined;
    const emit = (input: StartRun, type: string, fields: Record<string, unknown> = {}) =>
      callbacks!.onEvent({ threadId: input.threadId, runId: input.runId, epoch: input.epoch, type, ...fields });
    const runtime: RuntimeAdapter = {
      configure: value => { callbacks = value; },
      models: async () => [{ id: "test/model", provider: "test", name: "Test" }],
      start: async input => {
        starts.push(input);
        emit(input, "session", { sessionPath: join(root, "session.json") });
        emit(input, "input.processing", { inputIds: input.inputIds });
      },
      followUp: async input => { followUps.push(input); },
      cancel: async () => {}, compact: async () => {}, history: async () => starts.flatMap(input => input.inputIds ?? [input.inputId]), dispose: async () => {},
    };
    const service = new Service(store, runtime);
    cleanups.push(async () => { await service.dispose().catch(() => {}); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); });
    __setCapabilityFlagForTests("jobs.backgroundV1", true);
    const thread = (await service.command(command("thread.create", { title: "Native handoff" }))).result as Thread;
    store.internal("fixture.model", thread.id, () => store.put("thread", thread.id, thread.id, { ...thread, modelId: "test/model", accountId: null }));
    const work = (await service.command(command("background.work.admit", { kind: "MAINTENANCE", title: "step" }, thread.id))).result as BackgroundWorkRecord;
    await service.command(command("background.human.request", { requestId: "req-native", questionRevision: 1, responseSchema: SCHEMA, requiredAction: "answer", workId: work.workId }, thread.id));
    const answered = await service.command(command("background.human.respond", { requestId: "req-native", revision: 1, response: { answer: "native go" } }, thread.id));
    const inputId = (answered.result as { inputId: string }).inputId;
    expect(inputId).toBe("human:req-native:1");
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    expect(followUps).toHaveLength(0);
    expect(starts[0]!.inputIds).toEqual([inputId]);
    expect(starts[0]!.prompt).toContain("human-step-response");
    expect(starts[0]!.prompt).toContain("native go");
    await vi.waitFor(() => expect(store.get<{ enteredRuntime?: boolean; status: string }>("outbox", inputId)).toMatchObject({ enteredRuntime: true, status: "processing" }));
    emit(starts[0]!, "assistant.message", { messageId: "human-native-answer", content: "Human follow-up handled", inputIds: [inputId] });
    emit(starts[0]!, "settled", { aborted: false });
    await vi.waitFor(() => expect(store.get<{ status: string }>("outbox", inputId)).toMatchObject({ status: "handled" }));
    const replay = await service.command(command("background.human.respond", { requestId: "req-native", revision: 1, response: { answer: "native go" } }, thread.id));
    expect((replay.result as { replayed: boolean }).replayed).toBe(true);
    expect(starts).toHaveLength(1);
    expect(followUps).toHaveLength(0);
    expect(store.all<{ id: string }>("outbox").filter(input => input.id === inputId)).toHaveLength(1);
    expect(store.all("approval")).toHaveLength(0);
    await service.dispose().catch(() => {});
    const recovered = new Service(store, runtime);
    cleanups.push(async () => { await recovered.dispose().catch(() => {}); });
    await recovered.recover();
    expect(store.get<{ status: string }>("outbox", inputId)).toMatchObject({ status: "handled" });
    expect(starts).toHaveLength(1);
    expect(followUps).toHaveLength(0);
  });


  it("production Hermes composition binds a human follow-up to broker-native acknowledgment and handling", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "m10-human-production-native-"));
    const store = new Store(join(root, "state"));
    const sources: { options: ConstructorParameters<typeof HermesClient>[0]; start?: Record<string, unknown> }[] = [];
    const natives: { callbacks?: RuntimeCallbacks; input?: StartRun; adapter: RuntimeAdapter }[] = [];
    const createRuntime = hermes.createHermesRuntime;
    // Only the external Hermes source process is synthetic. Production Service
    // composition, source admission, the owned broker, native receipt mapping,
    // durable outbox custody, replay protection, and teardown all run.
    vi.spyOn(hermes, "createHermesRuntime").mockImplementationOnce(options => createRuntime(options, {
      createClient(sourceOptions) {
        const source: typeof sources[number] = { options: sourceOptions };
        sources.push(source);
        return {
          async request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
            if (method === "hello") return { protocolVersion: 1, engineClass: "run_agent.AIAgent", sourceCommit: "c627ec84664d43e0b18b95d9d86d8963747d56c7" } as T;
            if (method === "agent.start") {
              source.start = params;
              const ctx = params.ctx as { threadId: string; accountId?: string | null };
              const sessionPath = String(params.sessionPath);
              writeFileSync(sessionPath, JSON.stringify({ format: "hermes-source-session-v1", sourceCommit: "c627ec84664d43e0b18b95d9d86d8963747d56c7", ownership: { threadId: ctx.threadId, accountId: ctx.accountId ?? null, sessionPath, sourceCommit: "c627ec84664d43e0b18b95d9d86d8963747d56c7" }, messages: [] }));
            }
            if (method === "skills.list") return { skills: [], archived: [], usage: {} } as T;
            if (method === "skills.proposals") return [] as T;
            if (method === "skills.snapshot") return { catalog: { skills: [], archived: [], usage: {} }, inspections: {}, proposals: [] } as T;
            return { accepted: true } as T;
          },
          async dispose() {},
        };
      },
      createNativeRuntime() {
        const record = { adapter: undefined as unknown as RuntimeAdapter } as typeof natives[number];
        const adapter: RuntimeAdapter = {
          configure: value => { record.callbacks = value; },
          models: async () => [],
          start: async input => { record.input = input; },
          followUp: async () => { throw new Error("broker-native runtime must not receive a source follow-up"); },
          cancel: async () => {},
          compact: async () => {},
          history: async () => [],
          dispose: async () => {},
        };
        record.adapter = adapter;
        natives.push(record);
        return adapter;
      },
    }));
    const nativeCatalog: RuntimeAdapter = { configure() {}, models: async () => [{ id: "openai/model", provider: "openai", name: "OpenAI model" }], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };
    const service = createHermesService(store, nativeCatalog);
    cleanups.push(async () => { await service.dispose().catch(() => {}); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); });
    __setCapabilityFlagForTests("jobs.backgroundV1", true);
    const thread = (await service.command(command("thread.create", { title: "Production native handoff" }))).result as Thread;
    store.internal("fixture.model", thread.id, () => store.put("thread", thread.id, thread.id, { ...thread, modelId: "openai/model", accountId: null }));
    const work = (await service.command(command("background.work.admit", { kind: "MAINTENANCE", title: "production native step" }, thread.id))).result as BackgroundWorkRecord;
    await service.command(command("background.human.request", { requestId: "req-prod-native", questionRevision: 1, responseSchema: SCHEMA, requiredAction: "answer", workId: work.workId }, thread.id));
    const answered = await service.command(command("background.human.respond", { requestId: "req-prod-native", revision: 1, response: { answer: "production native go" } }, thread.id));
    const inputId = (answered.result as { inputId: string }).inputId;
    expect(inputId).toBe("human:req-prod-native:1");
    await vi.waitFor(() => expect(sources.some(source => source.start)).toBe(true));
    const source = sources.find(item => item.start)!;
    expect(source.start!.inputIds).toEqual([inputId]);
    expect(source.start!.prompt).toContain("human-step-response");
    expect(source.start!.prompt).toContain("production native go");
    const supplied = { ...(source.start!.ctx as Record<string, unknown>), phase: "foreground" };
    source.options.onEvent?.({ event: "model_request", ctx: supplied, data: { sequence: 1, inputIds: [inputId] } });
    const responsePromise = fetch(String(source.start!.brokerURL), {
      method: "POST",
      headers: { authorization: "Bearer " + String(source.start!.jobKey), "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "native-human", modelId: "openai/model", prompt: "Handle the admitted human response." }),
    });
    await vi.waitFor(() => expect(natives).toHaveLength(1));
    const native = natives[0]!;
    await vi.waitFor(() => expect(native.input).toBeDefined());
    expect(native.input!.inputId).not.toBe(inputId);
    native.callbacks!.onEvent({ ...native.input!, type: "input.processing", inputIds: [native.input!.inputId] });
    await vi.waitFor(() => expect(store.get<{ enteredRuntime?: boolean; status: string }>("outbox", inputId)).toMatchObject({ enteredRuntime: true, status: "processing" }));
    native.callbacks!.onEvent({ ...native.input!, type: "assistant.message", content: "Production human follow-up handled" });
    native.callbacks!.onEvent({ ...native.input!, type: "settled" });
    const response = await responsePromise;
    expect(response.status).toBe(200);
    const payload = await response.json() as { content: string };
    expect(payload.content).toBe("Production human follow-up handled");
    source.options.onEvent?.({ event: "foreground_settled", ctx: supplied, data: { text: payload.content } });
    source.options.onEvent?.({ event: "settled", ctx: supplied, data: {} });
    await vi.waitFor(() => expect(store.get<{ status: string }>("outbox", inputId)).toMatchObject({ status: "handled" }));
    const replay = await service.command(command("background.human.respond", { requestId: "req-prod-native", revision: 1, response: { answer: "production native go" } }, thread.id));
    expect((replay.result as { replayed: boolean }).replayed).toBe(true);
    expect(sources.filter(item => item.start)).toHaveLength(1);
    expect(natives).toHaveLength(1);
    expect(store.all<{ id: string }>("outbox").filter(input => input.id === inputId)).toHaveLength(1);
    expect(store.all("approval")).toHaveLength(0);
  });


  it("production Hermes restart custody reconciles a broker-acknowledged human follow-up without blind resubmission", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "m10-human-production-restart-"));
    const store = new Store(join(root, "state"));
    const sources: { options: ConstructorParameters<typeof HermesClient>[0]; start?: Record<string, unknown> }[] = [];
    const natives: { callbacks?: RuntimeCallbacks; input?: StartRun; adapter: RuntimeAdapter }[] = [];
    const createRuntime = hermes.createHermesRuntime;
    vi.spyOn(hermes, "createHermesRuntime").mockImplementation(options => createRuntime(options, {
      createClient(sourceOptions) {
        const source: typeof sources[number] = { options: sourceOptions };
        sources.push(source);
        return {
          async request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
            if (method === "hello") return { protocolVersion: 1, engineClass: "run_agent.AIAgent", sourceCommit: "c627ec84664d43e0b18b95d9d86d8963747d56c7" } as T;
            if (method === "agent.start") {
              source.start = params;
              const ctx = params.ctx as { threadId: string; accountId?: string | null };
              const sessionPath = String(params.sessionPath);
              writeFileSync(sessionPath, JSON.stringify({ format: "hermes-source-session-v1", sourceCommit: "c627ec84664d43e0b18b95d9d86d8963747d56c7", ownership: { threadId: ctx.threadId, accountId: ctx.accountId ?? null, sessionPath, sourceCommit: "c627ec84664d43e0b18b95d9d86d8963747d56c7" }, messages: [] }));
            }
            if (method === "skills.list") return { skills: [], archived: [], usage: {} } as T;
            if (method === "skills.proposals") return [] as T;
            if (method === "skills.snapshot") return { catalog: { skills: [], archived: [], usage: {} }, inspections: {}, proposals: [] } as T;
            return { accepted: true } as T;
          },
          async dispose() {},
        };
      },
      createNativeRuntime() {
        const record = { adapter: undefined as unknown as RuntimeAdapter } as typeof natives[number];
        const adapter: RuntimeAdapter = {
          configure: value => { record.callbacks = value; },
          models: async () => [],
          start: async input => { record.input = input; },
          followUp: async () => { throw new Error("restart custody must begin a new owned broker run"); },
          cancel: async () => {},
          compact: async () => {},
          history: async () => [],
          dispose: async () => {},
        };
        record.adapter = adapter;
        natives.push(record);
        return adapter;
      },
    }));
    const nativeCatalog: RuntimeAdapter = { configure() {}, models: async () => [{ id: "openai/model", provider: "openai", name: "OpenAI model" }], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };
    const service = createHermesService(store, nativeCatalog);
    cleanups.push(async () => { await service.dispose().catch(() => {}); });
    cleanups.push(async () => { store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); });
    __setCapabilityFlagForTests("jobs.backgroundV1", true);
    const thread = (await service.command(command("thread.create", { title: "Production restart handoff" }))).result as Thread;
    store.internal("fixture.model", thread.id, () => store.put("thread", thread.id, thread.id, { ...thread, modelId: "openai/model", accountId: null }));
    const work = (await service.command(command("background.work.admit", { kind: "MAINTENANCE", title: "production restart step" }, thread.id))).result as BackgroundWorkRecord;
    await service.command(command("background.human.request", { requestId: "req-prod-restart", questionRevision: 1, responseSchema: SCHEMA, requiredAction: "answer", workId: work.workId }, thread.id));
    await service.command(command("background.human.respond", { requestId: "req-prod-restart", revision: 1, response: { answer: "restart through native custody" } }, thread.id));
    const inputId = "human:req-prod-restart:1";
    await vi.waitFor(() => expect(sources.filter(item => item.start)).toHaveLength(1));
    const firstSource = sources.find(item => item.start)!;
    const firstCtx = { ...(firstSource.start!.ctx as Record<string, unknown>), phase: "foreground" };
    firstSource.options.onEvent?.({ event: "model_request", ctx: firstCtx, data: { sequence: 1, inputIds: [inputId] } });
    const firstResponse = fetch(String(firstSource.start!.brokerURL), {
      method: "POST",
      headers: { authorization: "Bearer " + String(firstSource.start!.jobKey), "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "native-restart", modelId: "openai/model", prompt: "Acknowledge but do not finish before host restart." }),
    }).catch(() => null);
    await vi.waitFor(() => expect(natives).toHaveLength(1));
    await vi.waitFor(() => expect(natives[0]!.input).toBeDefined());
    natives[0]!.callbacks!.onEvent({ ...natives[0]!.input!, type: "input.processing", inputIds: [natives[0]!.input!.inputId] });
    await vi.waitFor(() => expect(store.get<{ enteredRuntime?: boolean; status: string }>("outbox", inputId)).toMatchObject({ enteredRuntime: true, status: "processing" }));
    await service.dispose().catch(() => {});
    await firstResponse;

    const recovered = createHermesService(store, nativeCatalog);
    cleanups.push(async () => { await recovered.dispose().catch(() => {}); });
    await recovered.recover();
    expect(store.get<{ status: string }>("outbox", inputId)).toMatchObject({ status: "persisted" });
    await recovered.command(command("run.resume", { modelId: "openai/model" }, thread.id));
    await vi.waitFor(() => expect(sources.filter(item => item.start)).toHaveLength(2));
    const secondSource = sources.filter(item => item.start)[1]!;
    expect(secondSource.start!.inputIds).toEqual([inputId]);
    expect(secondSource.start!.prompt).toContain("Continue the unfinished handling of previously delivered input " + inputId);
    expect(secondSource.start!.prompt).not.toContain("human-step-response");
    const secondCtx = { ...(secondSource.start!.ctx as Record<string, unknown>), phase: "foreground" };
    secondSource.options.onEvent?.({ event: "model_request", ctx: secondCtx, data: { sequence: 1, inputIds: [inputId] } });
    const secondResponsePromise = fetch(String(secondSource.start!.brokerURL), {
      method: "POST",
      headers: { authorization: "Bearer " + String(secondSource.start!.jobKey), "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "native-resume", modelId: "openai/model", prompt: "Finish the previously acknowledged human input." }),
    });
    await vi.waitFor(() => expect(natives).toHaveLength(2));
    await vi.waitFor(() => expect(natives[1]!.input).toBeDefined());
    natives[1]!.callbacks!.onEvent({ ...natives[1]!.input!, type: "input.processing", inputIds: [natives[1]!.input!.inputId] });
    natives[1]!.callbacks!.onEvent({ ...natives[1]!.input!, type: "assistant.message", content: "Recovered production human follow-up handled" });
    natives[1]!.callbacks!.onEvent({ ...natives[1]!.input!, type: "settled" });
    const secondResponse = await secondResponsePromise;
    expect(secondResponse.status).toBe(200);
    const payload = await secondResponse.json() as { content: string };
    secondSource.options.onEvent?.({ event: "foreground_settled", ctx: secondCtx, data: { text: payload.content } });
    secondSource.options.onEvent?.({ event: "settled", ctx: secondCtx, data: {} });
    await vi.waitFor(() => expect(store.get<{ status: string }>("outbox", inputId)).toMatchObject({ status: "handled" }));
    expect(store.all<{ id: string }>("outbox").filter(input => input.id === inputId)).toHaveLength(1);
    expect(store.all("approval")).toHaveLength(0);
    expect(sources.filter(item => item.start)).toHaveLength(2);
    expect(natives).toHaveLength(2);
  });

  it("restart custody reconciles an acknowledged unhandled human follow-up without blind resubmission", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "m10-human-native-restart-"));
    const store = new Store(join(root, "state"));
    const starts: StartRun[] = [];
    let callbacks: RuntimeCallbacks | undefined;
    const emit = (input: StartRun, type: string, fields: Record<string, unknown> = {}) =>
      callbacks!.onEvent({ threadId: input.threadId, runId: input.runId, epoch: input.epoch, type, ...fields });
    const runtime: RuntimeAdapter = {
      configure: value => { callbacks = value; },
      models: async () => [{ id: "test/model", provider: "test", name: "Test" }],
      start: async input => {
        starts.push(input);
        emit(input, "session", { sessionPath: join(root, "session.json") });
        if (starts.length === 1) emit(input, "input.processing", { inputIds: input.inputIds });
      },
      followUp: async () => { throw new Error("restart must begin a new owned run"); },
      cancel: async () => {}, compact: async () => {}, history: async () => starts.length ? [starts[0]!.inputId] : [], dispose: async () => {},
    };
    const service = new Service(store, runtime);
    cleanups.push(async () => { await service.dispose().catch(() => {}); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); });
    __setCapabilityFlagForTests("jobs.backgroundV1", true);
    const thread = (await service.command(command("thread.create", { title: "Restart handoff" }))).result as Thread;
    store.internal("fixture.model", thread.id, () => store.put("thread", thread.id, thread.id, { ...thread, modelId: "test/model", accountId: null }));
    const work = (await service.command(command("background.work.admit", { kind: "MAINTENANCE", title: "step" }, thread.id))).result as BackgroundWorkRecord;
    await service.command(command("background.human.request", { requestId: "req-restart", questionRevision: 1, responseSchema: SCHEMA, requiredAction: "answer", workId: work.workId }, thread.id));
    await service.command(command("background.human.respond", { requestId: "req-restart", revision: 1, response: { answer: "restart answer" } }, thread.id));
    const inputId = "human:req-restart:1";
    await vi.waitFor(() => expect(store.get<{ enteredRuntime?: boolean; status: string }>("outbox", inputId)).toMatchObject({ enteredRuntime: true, status: "processing" }));
    await service.dispose().catch(() => {});
    const recovered = new Service(store, runtime);
    cleanups.push(async () => { await recovered.dispose().catch(() => {}); });
    await recovered.recover();
    expect(store.get<{ status: string }>("outbox", inputId)).toMatchObject({ status: "persisted" });
    await recovered.command(command("run.resume", { modelId: "test/model" }, thread.id));
    await vi.waitFor(() => expect(starts).toHaveLength(2));
    expect(starts[1]!.inputIds).toEqual([inputId]);
    expect(starts[1]!.prompt).toContain("Continue the unfinished handling of previously delivered input " + inputId);
    expect(starts[1]!.prompt).not.toContain("human-step-response");
    emit(starts[1]!, "input.processing", { inputIds: [inputId] });
    emit(starts[1]!, "assistant.message", { messageId: "human-restart-answer", content: "Recovered human follow-up handled", inputIds: [inputId] });
    emit(starts[1]!, "settled", { aborted: false });
    await vi.waitFor(() => expect(store.get<{ status: string }>("outbox", inputId)).toMatchObject({ status: "handled" }));
    expect(store.all<{ id: string }>("outbox").filter(input => input.id === inputId)).toHaveLength(1);
    expect(store.all("approval")).toHaveLength(0);
  });
});
describe("M10-U02 dismiss is not completion or approval", () => {
  it("dismissing the notification leaves the human step pending and grants nothing", () => {
    const f = fixture();
    f.request(1);
    f.store.internal("fixture.request", "thread-1", () => f.store.put("request", "req-1", "thread-1", { id: "req-1", threadId: "thread-1", artifactId: null, revision: 1, title: "Blocked step", prompt: "Answer to resume.", responseSchema: SCHEMA, basis: [], status: "pending" }));
    const attention = new AttentionRepository(f.store);
    const envelope = attention.read();
    const item = envelope.items.find(entry => entry.kind === "request" && entry.destination.requestId === "req-1");
    expect(item).toBeTruthy();
    attention.command({ id: randomUUID(), eventId: item!.id, type: "dismiss-popup" });
    expect(f.coordinator.humanSteps()[0]!.deliveryState).toBe("PENDING");
    expect(f.coordinator.work(f.work.workId).state).toBe("WAITING_HUMAN");
    expect(f.followUps).toHaveLength(0);
    expect(f.store.all("approval")).toHaveLength(0);
    expect(f.store.get<{ status: string }>("request", "req-1")!.status).toBe("pending");
  });
});

describe("M10 durable human-handoff state validation", () => {
  it("fails closed on custody-inconsistent human steps", () => {
    const f = fixture();
    f.request(1);
    const valid = f.store.get<HumanStepV1>("humanStep", "req-1")!;
    f.store.internal("fixture.corrupt.step", "thread-1", () => f.store.put("humanStep", "req-1", "thread-1", { ...valid, resumeBinding: { ...valid.resumeBinding, threadId: "thread-2" } }));
    expect(() => f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { answer: "x" } })).toThrowError(expect.objectContaining({ code: "BACKGROUND_STORE_INVALID" }));
    expect(f.followUps).toHaveLength(0);
  });

  it("fails closed on inconsistent answer replay receipts", () => {
    const f = fixture();
    f.request(1);
    f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { answer: "yes" } });
    const key = JSON.stringify(["req-1", 1]), valid = f.store.get<Record<string, unknown>>("humanAnswerReceipt", key)!;
    f.store.internal("fixture.corrupt.receipt", "thread-1", () => f.store.put("humanAnswerReceipt", key, "thread-1", { ...valid, inputId: "human:other:1" }));
    expect(() => f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { answer: "yes" } })).toThrowError(expect.objectContaining({ code: "BACKGROUND_STORE_INVALID" }));
  });
});
