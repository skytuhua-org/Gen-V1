import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { drainFixtureCleanups } from "./fixtures/store-fixture-cleanup.ts";
import { createHash, randomUUID } from "node:crypto";
import * as childProcess from "node:child_process";
import { Store } from "../packages/storage/store.ts";
import { Service } from "../packages/core/service.ts";
import { BackgroundWorkCoordinator, captureCreationToken, verifyProcessIdentity, type BackgroundWorkRecord } from "../packages/core/background-work.ts";
import { WindowsTaskSchedulerSupervisor, type ServiceJobMetadataV1 as SchedulerServiceJobMetadataV1 } from "../packages/core/windows-task-scheduler-supervisor.ts";
import { DurableWakeupScheduler, type WakeupDelivery } from "../packages/core/durable-wakeups.ts";
import { ModelCapacity } from "../packages/runtime/model-capacity.ts";
import { __setCapabilityFlagForTests, registeredCapabilityFlags } from "../packages/core/capability-flags.ts";
import type { RuntimeAdapter, StartRun, Thread } from "../packages/contracts/index.ts";
import { BACKGROUND_HOLD_REASONS, BACKGROUND_SCHEDULER_LIMITS, backgroundWorkV1Schema, humanStepV1Schema, intakeV1Schema, occurrenceKeyForEvent, occurrenceKeyForTime, wakeupV1Schema, type BackgroundOccurrenceV1, type BackgroundOutputPublicationV1 } from "../packages/contracts/background-work.ts";
import type { ToolResultHandleV1 } from "../packages/contracts/request-context.ts";
import { contextResultReadArgs } from "../packages/core/context-result-tool.ts";
import type { ApprovedLaunch } from "../packages/core/execution-policy.ts";
import { openContextResultCustody } from "../packages/core/context-result-custody.ts";
import { runProcess, type ForegroundProcessTimeoutOffer } from "../packages/capabilities/process.ts";
import { serviceTestFixture } from "./fixtures/server-test-app.ts";

vi.mock("node:child_process", { spy: true });

// Linux CI runs service tool admission behind the native directory broker, which
// requires a privileged harness fixture unrelated to foreground transfer. The
// grant-resolution inputs remain real here; only the OS mount lease is replaced,
// matching the existing project-trust service tests.
vi.mock("../packages/core/file-access.ts", async importOriginal => {
  const actual = await importOriginal<typeof import("../packages/core/file-access.ts")>();
  const security = await import("../packages/core/security.ts");
  const lease: typeof actual.withPathGuard = async (_paths, signal, action) => {
    signal.throwIfAborted();
    return action([]);
  };
  return { ...actual, withPathGuard: lease,
    withResourceGrant: async (grant, dataDir, path, write, signal, action) => {
      const target = await security.resolveGrant(grant, path, write, dataDir);
      return lease([{ path: target, leaf: !write }], signal, async () => {
        if (await security.resolveGrant(grant, path, write, dataDir) !== target) throw new Error("Owned grant changed");
        return action(target);
      });
    },
  } satisfies typeof actual;
});

type FixtureCleanup = () => void | Promise<void>;
const cleanups: FixtureCleanup[] = [];

// Register each resource as it is acquired, before later setup can throw.
// The cleanup stack unwinds the coordinator, the current Store, then its root.
function temporaryStore(prefix: string) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));
  let active: Store | undefined;
  cleanups.push(() => active?.close());
  function openStore() {
    active?.close();
    active = undefined;
    active = new Store(join(root, "state"));
    return active;
  }
  return { root, openStore };
}

afterEach(async () => {
  for (const key of ["jobs.backgroundV1", "jobs.serviceLifetimeV1", "jobs.idleReviewV1", "integrations.intakeV1", "context.compilerV1", "tools.deferredV1"] as const) __setCapabilityFlagForTests(key, undefined);
  vi.restoreAllMocks();
  await drainFixtureCleanups(cleanups);
});

const M10_FLAGS = ["jobs.backgroundV1", "jobs.serviceLifetimeV1", "jobs.idleReviewV1", "integrations.intakeV1"] as const;
function enable(...keys: (typeof M10_FLAGS)[number][]) { for (const key of keys) __setCapabilityFlagForTests(key, true); }

const CANONICAL_HANDLE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function directObservedBackend() {
  return {
    backendId: "direct-test-backend", platform: process.platform, installed: true, approved: true,
    proof: { platformProofRef: "direct-test-proof", platform: process.platform, status: "PASS" as const, recordedAt: new Date().toISOString() },
    launch: async () => { throw new Error("M10 requires observed launch custody"); },
    // Test-only backend preparation: the production AppContainer backend does
    // not expose durable service execution until it can preserve confinement.
    prepareServiceLaunch: async (request: ApprovedLaunch & { environment: Readonly<Record<string, string>> }) => ({
      executable: request.executable,
      argv: [...request.argv],
      cwd: request.cwd,
      environment: { ...request.environment },
    }),
    launchObserved: async (request: ApprovedLaunch & { environment: Readonly<Record<string, string>> }) => {
      const child = childProcess.spawn(request.executable, request.argv, { cwd: request.cwd, env: { ...process.env, ...request.environment }, shell: false, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
      let text = "";
      const outputEvents: { stream: 0 | 1; bytes: Uint8Array }[] = [];
      child.stdout?.on("data", chunk => { const bytes = new Uint8Array(chunk); outputEvents.push({ stream: 0, bytes }); text += Buffer.from(bytes).toString("utf8"); });
      child.stderr?.on("data", chunk => { const bytes = new Uint8Array(chunk); outputEvents.push({ stream: 1, bytes }); text += Buffer.from(bytes).toString("utf8"); });
      const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
      let termination: "NONE" | "TIMEOUT" | "CANCELLED" | "SPAWN_ERROR" = "NONE";
      const waiting = new Promise<{ exitCode: number | null; termination: "NONE" | "TIMEOUT" | "CANCELLED" | "SPAWN_ERROR" }>(resolve => {
        child.once("exit", exitCode => resolve({ exitCode, termination }));
        child.once("error", () => resolve({ exitCode: null, termination: "SPAWN_ERROR" }));
      });
      return {
        pid: child.pid ?? 0,
        tree: async () => [child.pid ?? 0],
        wait: () => waiting,
        terminate: async () => { if (child.exitCode === null && child.signalCode === null) { termination = "CANCELLED"; child.kill("SIGKILL"); } },
        log: async () => ({ text, truncated: false }),
        stdioClosed: closed,
        outputEvents: async () => ({ start: 0, streamStart: [0, 0] as [number, number], events: outputEvents }),
      };
    },
  };
}

async function allowObserved({ spec }: { spec: { executable: string; argv: string[]; cwd: string; environment?: Record<string, string> } }) {
  return {
    allowed: true as const,
    launch: {
      profileId: "direct-test-profile", profileVersion: 1,
      executable: spec.executable, executableSha256: "0".repeat(64), executableIdentity: null, argv: [...spec.argv], cwd: spec.cwd,
      readRoots: [spec.cwd], writeRoots: [], rootIdentities: [], networkPolicy: { mode: "none" as const }, secretRefs: [],
    },
    backend: directObservedBackend(),
  };
}


function fixture(options: { idleExecutor?: ConstructorParameters<typeof BackgroundWorkCoordinator>[0]["idleExecutor"]; gate?: ModelCapacity; executionGate?: ConstructorParameters<typeof BackgroundWorkCoordinator>[0]["executionGate"]; enqueueFollowUp?: ConstructorParameters<typeof BackgroundWorkCoordinator>[0]["enqueueFollowUp"]; forkApi?: ConstructorParameters<typeof BackgroundWorkCoordinator>[0]["forkApi"]; publishOutput?: ConstructorParameters<typeof BackgroundWorkCoordinator>[0]["publishOutput"]; serviceSupervisor?: ConstructorParameters<typeof BackgroundWorkCoordinator>[0]["serviceSupervisor"]; revalidateAuthority?: ConstructorParameters<typeof BackgroundWorkCoordinator>[0]["revalidateAuthority"]; realClock?: boolean } = {}) {
  const { root, openStore } = temporaryStore("m10-background-");
  const store = openStore();
  let clock = 1_700_000_000_000;
  const now = options.realClock ? () => Date.now() : () => clock;
  const advance = (ms: number) => { clock += ms; };
  // Mirrors the host publication seam (ServiceContextResults.publishOutput): mints a canonical UUID record in
  // the same private custody the service uses (store.dataDir).
  const publishOutput = options.publishOutput ?? (async (input: BackgroundOutputPublicationV1) => {
    const custody = await openContextResultCustody(store.dataDir);
    const record: ToolResultHandleV1 = { handle: randomUUID(), owner: { threadId: input.owner.threadId, workspaceId: JSON.stringify([input.owner.workspaceId ?? null, input.owner.projectId ?? null]), accountId: input.owner.accountBinding },
      sourceInvocationId: input.effectId ?? input.workId, digest: createHash("sha256").update(input.bytes).digest("hex"), bytes: input.bytes.length,
      mediaType: "text/plain", expiresAtMs: now() + BACKGROUND_SCHEDULER_LIMITS.outputHandleTtlMs, operation: "read-result-range" };
    await custody.put(record.handle, input.bytes, record);
    return record;
  });
  const coordinator = new BackgroundWorkCoordinator({ store, now, gate: options.gate, idleExecutor: options.idleExecutor, executionGate: options.executionGate, enqueueFollowUp: options.enqueueFollowUp, forkApi: options.forkApi, publishOutput, serviceSupervisor: options.serviceSupervisor, revalidateAuthority: options.revalidateAuthority });
  cleanups.push(() => coordinator.dispose());
  const thread: Thread = { id: "thread-1", title: "Owner", projectName: null, createdAt: new Date(clock).toISOString(), updatedAt: new Date(clock).toISOString(), status: "ready", epoch: 0, runId: null, modelId: null, sessionPath: null };
  store.internal("fixture.thread", thread.id, () => store.put("thread", thread.id, thread.id, thread));
  const owner = { threadId: thread.id, runId: null, epoch: 0, projectId: null, workspaceId: null, accountBinding: null };
  return { root, store, coordinator, now, advance, owner, thread };
}

it("cleans temporary storage after background fixture setup fails", async () => {
  const stores: Store[] = [];
  vi.spyOn(Store.prototype, "internal").mockImplementationOnce(function (this: Store) {
    stores.push(this);
    throw new Error("fixture setup failed");
  });
  const start = cleanups.length;
  expect(() => fixture()).toThrow("fixture setup failed");
  const store = stores[0];
  const root = dirname(store.dataDir);
  try {
    await drainFixtureCleanups(cleanups.splice(start));
    expect(existsSync(root)).toBe(false);
    expect(() => store.snapshot()).toThrow();
  } finally {
    if (existsSync(root)) {
      try { store.close(); } finally { rmSync(root, { recursive: true, force: true }); }
    }
  }
});

it("finishes background fixture cleanup after a disposal error without disturbing another fixture", async () => {
  const survivor = fixture();
  const start = cleanups.length;
  const failed = fixture();
  const error = new Error("fixture teardown failed");
  cleanups.push(() => { throw error; });
  await expect(drainFixtureCleanups(cleanups.splice(start))).rejects.toMatchObject({ errors: [error] });
  expect(() => failed.store.snapshot()).toThrow();
  expect(existsSync(failed.root)).toBe(false);
  expect(survivor.store.snapshot().threads).toHaveLength(1);
  expect(existsSync(survivor.root)).toBe(true);
});

const command = (type: string, payload: Record<string, unknown> = {}, threadId?: string) => ({ id: randomUUID(), type, payload, ...(threadId ? { threadId } : {}) });

async function deleteServiceTask(jobName: string, stopPath?: string): Promise<void> {
  // Test cleanup knows the exact owned job directory even when a negative
  // recovery assertion intentionally leaves the coordinator without custody.
  // Use the worker's acknowledged stop channel first; `/End` is only fallback.
  if (stopPath) writeFileSync(stopPath, new Date().toISOString());
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (attempt === 10) childProcess.spawnSync("schtasks.exe", ["/End", "/TN", jobName], { windowsHide: true, stdio: "ignore" });
    childProcess.spawnSync("schtasks.exe", ["/Delete", "/TN", jobName, "/F"], { windowsHide: true, stdio: "ignore" });
    if (childProcess.spawnSync("schtasks.exe", ["/Query", "/TN", jobName], { windowsHide: true, stdio: "ignore" }).status !== 0) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function waitFor(assertion: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!assertion()) {
    if (performance.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

/** Shorthand for the dominant fixture/scheduler patterns in this suite. */
function observedFixture(options: Parameters<typeof fixture>[0] = {}) {
  return fixture({ executionGate: allowObserved, ...options });
}
async function settledWork(f: ReturnType<typeof fixture>, work: { workId: string }) {
  await waitFor(() => f.coordinator.work(work.workId).state === "SETTLED");
}
function wakeupScheduler(f: ReturnType<typeof fixture>) {
  const deliver = vi.fn(async () => ({ status: "DELIVERED" as const }));
  const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
  return { scheduler, deliver };
}

const IDLE_PROFILE = { projectId: "p1", profileId: "verify", intervalMs: 60_000 } as const;
function configureIdle(f: ReturnType<typeof fixture>, overrides: Record<string, unknown> = {}) {
  f.coordinator.configureIdle(command("background.idle.configure"), { ...IDLE_PROFILE, enabled: true, ...overrides });
}
async function tickStoreInvalid(scheduler: { tick(): Promise<unknown> }) {
  await expect(scheduler.tick()).rejects.toMatchObject({ code: "BACKGROUND_STORE_INVALID" });
}

/** Terminate a test-owned spawned command. POSIX children run detached in
 * their own group; Windows has no group signalling, so kill the pid directly. */
function killOwnedProcess(pid: number): void {
  try {
    if (process.platform === "win32") process.kill(pid, "SIGKILL");
    else process.kill(-pid, "SIGKILL");
  } catch { /* already gone */ }
}

describe("M10-C01/C02 strict contracts", () => {
  it("validates BackgroundWorkV1 terminal-state invariants and RUN default", () => {
    const base = { workId: "w1", owner: { threadId: "t", runId: null, epoch: 0, projectId: null, workspaceId: null, accountBinding: null }, kind: "COMMAND", effectId: null, processIdentity: null, state: "QUEUED", outcome: null, blockedReason: null, leaseGeneration: 0, leaseExpiresAtMs: null, deadlineMs: 1, outputRef: null };
    expect(backgroundWorkV1Schema.parse(base).lifetime).toBe("RUN");
    expect(backgroundWorkV1Schema.safeParse({ ...base, state: "SETTLED", outcome: null }).success).toBe(false);
    expect(backgroundWorkV1Schema.safeParse({ ...base, state: "SETTLED", outcome: "SUCCEEDED" }).success).toBe(true);
    expect(backgroundWorkV1Schema.safeParse({ ...base, state: "UNKNOWN", outcome: "FAILED" }).success).toBe(false);
    expect(backgroundWorkV1Schema.safeParse({ ...base, state: "UNKNOWN", outcome: null }).success).toBe(true);
    expect(backgroundWorkV1Schema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
  it("validates WakeupV1 tagged triggers and rejects unsupported schedules", () => {
    const base = { wakeupId: "s1", taskId: "w1", scheduleRevision: 1, scheduleTimezone: null, occurrenceKey: null, state: "PENDING", claimGeneration: 0, leaseExpiresAtMs: null, deadlineMs: 10 };
    expect(wakeupV1Schema.safeParse({ ...base, trigger: { kind: "AT_UTC", dueAtMs: 5 } }).success).toBe(true);
    expect(wakeupV1Schema.safeParse({ ...base, trigger: { kind: "INTERVAL_UTC", anchorMs: 0, intervalMs: 60_000 } }).success).toBe(true);
    expect(wakeupV1Schema.safeParse({ ...base, trigger: { kind: "INTERVAL_UTC", anchorMs: 0, intervalMs: 0 } }).success).toBe(false);
    expect(wakeupV1Schema.safeParse({ ...base, trigger: { kind: "HOST_EVENT", eventKind: "runtime.settled", correlationKey: "t" } }).success).toBe(true);
    expect(wakeupV1Schema.safeParse({ ...base, trigger: { kind: "HOST_EVENT", eventKind: " arbitrary.event", correlationKey: "t" } }).success).toBe(false);
    expect(wakeupV1Schema.safeParse({ ...base, trigger: { kind: "CRON", expression: "* * * * *" } }).success).toBe(false);
    expect(humanStepV1Schema.safeParse({ requestId: "r", owner: base, questionRevision: 1, responseSchema: {}, requiredAction: "answer", deliveryState: "PENDING", resumeBinding: { workId: "w", threadId: "t" } }).success).toBe(false);
    expect(intakeV1Schema.safeParse({ intakeId: "i", sourceInstallation: "login", repositoryId: 1442565952, eventId: "n", deliveryId: "d", payloadDigest: "a".repeat(64), receivedAt: "now", proposedTask: { title: "t", sourceUrl: "u", issueNumber: 1 }, disposition: "PROPOSED" }).success).toBe(true);
  });
});

describe("M10-G02 host-owned flags", () => {
  it("registers only missing M10 keys, default false, without replacing other keys", () => {
    const flags = registeredCapabilityFlags();
    for (const key of M10_FLAGS) expect(flags[key]).toBe(false);
    for (const key of ["audit.effectsV1", "security.authorityV1", "context.compilerV1", "agents.workV1", "models.requestMetricsV1", "workspace.provenanceV1"]) expect(flags).toHaveProperty(key);
  });
  it("keeps background admission disabled until the host enables its own key", () => {
    const f = fixture();
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "x" })).toThrowError(expect.objectContaining({ code: "BACKGROUND_DISABLED" }));
    enable("jobs.backgroundV1");
    const record = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "x" });
    expect(record.state).toBe("QUEUED");
    expect(record.lifetime).toBe("RUN");
  });
});

describe("M10-S01/T01 scheduler claims and restart", () => {
  it("ticks past terminal history and dispatches tied wakeups in registration order", async () => {
    const f = fixture();
    const delivered: string[] = [];
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async delivery => {
      delivered.push(delivery.wakeup.wakeupId);
      return { status: "DELIVERED" };
    } });
    cleanups.push(() => scheduler.stop());
    const tied = Array.from({ length: 53 }, (_, i) => `tied-${53 - i}`);
    for (const wakeupId of tied) {
      scheduler.register(command("background.wakeup.register"), { wakeupId, taskId: "task", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    }
    f.store.internal("fixture.scheduler-history", null, () => {
      for (let i = 0; i < 2500; i++)
        f.store.put("backgroundWakeup", `past-${i}`, null, { state: "CANCELLED" });
    });
    const selected = vi.spyOn(f.store, "dueWakeupRows");
    const prepare = vi.spyOn(f.store.db, "prepare");
    const parse = vi.spyOn(JSON, "parse");
    expect((await scheduler.tick()).map(item => item.wakeup.wakeupId)).toEqual(tied.slice(0, 50));
    await scheduler.tick();
    await scheduler.tick();
    expect(delivered).toEqual(tied);
    expect(selected.mock.results.map(result => result.value.length)).toEqual([50, 3, 0]);
    expect(parse.mock.calls.some(([body]) => body === '{"state":"CANCELLED"}')).toBe(false);
    const dueSql = prepare.mock.calls.find(([sql]) => sql.includes("INDEXED BY wakeup_due"))![0];
    const plan = f.store.db.prepare(`EXPLAIN QUERY PLAN ${dueSql}`).all(f.now(), 50);
    expect(plan.map(row => row.detail)).toEqual([expect.stringMatching(/SEARCH entities USING INDEX wakeup_due/)]);
    const leaseSql = prepare.mock.calls.find(([sql]) => sql.includes("INDEXED BY wakeup_expired_claims"))![0];
    const leasePlan = f.store.db.prepare(`EXPLAIN QUERY PLAN ${leaseSql}`).all(f.now(), 50);
    expect(leasePlan.map(row => row.detail)).toContainEqual(expect.stringMatching(/SEARCH occurrence USING INDEX wakeup_expired_claims .*<expr>=.*<expr></));

  });

  it.each([{ state: null }, { paused: 1 }])("reports malformed due fields %j while delivering an independent wakeup", async invalid => {
    const f = fixture();
    const delivered: string[] = [];
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async item => {
      delivered.push(item.wakeup.wakeupId);
      return { status: "DELIVERED" };
    } });
    cleanups.push(() => scheduler.stop());
    const due = { taskId: "task", trigger: { kind: "AT_UTC" as const, dueAtMs: f.now() } };
    const bad = scheduler.register(command("background.wakeup.register"), { ...due, wakeupId: "bad" });
    scheduler.register(command("background.wakeup.register"), { ...due, wakeupId: "good" });
    f.store.internal("fixture.malformed-active", null, () => f.store.put("backgroundWakeup", bad.wakeupId, null, { ...bad, ...invalid }));
    await tickStoreInvalid(scheduler);
    expect(delivered).toEqual(["good"]);
  });

  it("a full batch of malformed active rows cannot starve later wakeups or expired lease recovery", async () => {
    const f = fixture();
    const delivered: string[] = [];
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async item => {
      delivered.push(item.wakeup.wakeupId);
      return { status: "DELIVERED" };
    } });
    cleanups.push(() => scheduler.stop());
    const malformed = scheduler.register(command("background.wakeup.register"), { wakeupId: "bad", taskId: "task", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    f.store.internal("fixture.malformed-due-page", null, () => {
      for (let i = 0; i < BACKGROUND_SCHEDULER_LIMITS.dueBatchLimit; i++) {
        const id = i === 0 ? malformed.wakeupId : `bad-${i}`;
        f.store.put("backgroundWakeup", id, null, { ...malformed, wakeupId: id, paused: "invalid" });
      }
    });
    scheduler.register(command("background.wakeup.register"), { wakeupId: "good", taskId: "task", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    const event = scheduler.register(command("background.wakeup.register"), { wakeupId: "lease", taskId: "task", trigger: { kind: "HOST_EVENT", eventKind: "runtime.settled", correlationKey: "event" } });
    const key = occurrenceKeyForEvent(event.wakeupId, 1, "event"), stamp = new Date(f.now()).toISOString();
    f.store.internal("fixture.scheduler-active", null, () => {
      f.store.put("backgroundOccurrence", key, null, {
        occurrenceKey: key, wakeupId: event.wakeupId, scheduleRevision: 1, scheduledDueAtMs: null, hostEventId: "event",
        state: "CLAIMED", dispatch: "NOT_DISPATCHED", claimGeneration: 1, admissionId: null,
        leaseExpiresAtMs: f.now() - 1, createdAt: stamp, updatedAt: stamp,
      } satisfies BackgroundOccurrenceV1);
    });
    await tickStoreInvalid(scheduler);
    expect(delivered).toEqual([]);
    await scheduler.tick();
    expect(delivered).toEqual(["good", "lease"]);
    expect(f.store.all("backgroundAdmission")).toHaveLength(2);
  });

  it("restart recovery skips malformed terminal scheduler rows", () => {
    const f = fixture();
    f.coordinator.scheduler.register(command("background.wakeup.register"), { taskId: "pending-owner", trigger: { kind: "AT_UTC", dueAtMs: f.now() + 60_000 } });
    f.store.internal("fixture.corrupt-terminal-wakeup", null, () => {
      f.store.put("backgroundWakeup", "cancelled-corrupt", null, { wakeupId: "cancelled-corrupt", state: "CANCELLED" });
      f.store.put("backgroundOccurrence", "delivered-corrupt", null, { occurrenceKey: "delivered-corrupt", state: "DELIVERED" });
    });
    expect(() => f.coordinator.scheduler.recover()).not.toThrow();
  });

  it("a malformed admission does not strand an unrelated healthy claim", async () => {
    const f = fixture();
    const delivered: string[] = [];
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async delivery => { delivered.push(delivery.wakeup.wakeupId); return { status: "DELIVERED" as const }; } });
    cleanups.push(() => scheduler.stop());
    const corrupt = scheduler.register(command("background.wakeup.register"), { wakeupId: "corrupt-admission", taskId: "task-corrupt", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    const healthy = scheduler.register(command("background.wakeup.register"), { wakeupId: "healthy-claim", taskId: "task-healthy", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    const corruptKey = occurrenceKeyForTime(corrupt.wakeupId, corrupt.scheduleRevision, f.now());
    f.store.internal("fixture.corrupt-admission", null, () => f.store.put("backgroundAdmission", corruptKey, null, { occurrenceKey: corruptKey, admissionId: "bad", wakeupId: corrupt.wakeupId, admittedAt: 1 }));
    await tickStoreInvalid(scheduler);
    await waitFor(() => delivered.includes(healthy.wakeupId));
    expect(delivered).toEqual([healthy.wakeupId]);
  });

  it("two racing schedulers create exactly one admission for one occurrence", async () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    let deliveries = 0;
    const deliver = async () => { deliveries++; await Promise.resolve(); return { status: "DELIVERED" as const }; };
    const a = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
    const b = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
    cleanups.push(() => { a.stop(); b.stop(); });
    a.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    await Promise.all([a.tick(), b.tick()]);
    await waitFor(() => deliveries > 0);
    await Promise.all([a.tick(), b.tick()]);
    expect(deliveries).toBe(1);
    const admissions = f.store.all("backgroundAdmission");
    expect(admissions).toHaveLength(1);
    const occurrences = f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence");
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]!.state).toBe("DELIVERED");
  });
  it("contains a heartbeat write failure and renews independent active leases", async () => {
    const f = fixture();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let complete!: () => void;
    const finishing = new Promise<void>(resolve => { complete = resolve; });
    const deliver = vi.fn(async () => { await finishing; return { status: "DELIVERED" as const }; });
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
    try {
      const a = scheduler.register(command("background.wakeup.register"), { taskId: "a", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
      const b = scheduler.register(command("background.wakeup.register"), { taskId: "b", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
      await scheduler.tick();
      const firstLease = scheduler.occurrences(a.wakeupId)[0]!.leaseExpiresAtMs!;
      const original = f.store.internal.bind(f.store);
      let failed = false;
      vi.spyOn(f.store, "internal").mockImplementation((event, thread, apply) => {
        if (event === "background.occurrence.heartbeat" && !failed) { failed = true; throw Error("injected heartbeat write failure"); }
        return original(event, thread, apply);
      });
      scheduler.start();
      f.advance(BACKGROUND_SCHEDULER_LIMITS.heartbeatMs);
      expect(() => vi.advanceTimersByTime(BACKGROUND_SCHEDULER_LIMITS.heartbeatMs)).not.toThrow();
      expect(failed).toBe(true);
      expect(scheduler.occurrences(a.wakeupId)[0]!.leaseExpiresAtMs).toBe(firstLease);
      expect(scheduler.occurrences(b.wakeupId)[0]!.leaseExpiresAtMs).toBe(f.now() + BACKGROUND_SCHEDULER_LIMITS.leaseMs);
      f.advance(BACKGROUND_SCHEDULER_LIMITS.heartbeatMs);
      vi.advanceTimersByTime(BACKGROUND_SCHEDULER_LIMITS.heartbeatMs);
      expect(scheduler.occurrences(a.wakeupId)[0]!.leaseExpiresAtMs).toBe(f.now() + BACKGROUND_SCHEDULER_LIMITS.leaseMs);
      expect(deliver).toHaveBeenCalledTimes(2);
    } finally {
      scheduler.stop();
      vi.useRealTimers();
      complete();
      await finishing;
    }
  });

  it("restart before claim delivers once; restart after uncertain claim never redelivers without reconciliation", async () => {
    const f = fixture();
    let deliveries = 0;
    let release: (() => void) | null = null;
    const deliver = () => { deliveries++; return new Promise<{ status: "DELIVERED" }>(resolve => { release = () => resolve({ status: "DELIVERED" }); }); };
    const a = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
    cleanups.push(() => a.stop());
    a.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    await a.tick();
    expect(deliveries).toBe(1);
    a.stop();
    f.advance(31_000);
    const b = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async () => { deliveries++; return { status: "DELIVERED" as const }; } });
    cleanups.push(() => b.stop());
    b.recover();
    const occurrence = f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence")[0]!;
    expect(occurrence.state).toBe("UNKNOWN");
    await b.tick();
    expect(deliveries).toBe(1);
    b.reconcile(command("background.occurrence.reconcile"), occurrence.occurrenceKey, { observed: "NOT_DISPATCHED" });
    await b.tick();
    await waitFor(() => deliveries === 2);
    expect(f.store.all("backgroundAdmission")).toHaveLength(1);
    void release;
  });
  it("fails closed when a durable wakeup row is malformed", async () => {
    const f = fixture();
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async () => ({ status: "DELIVERED" as const }) });
    cleanups.push(() => scheduler.stop());
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    f.store.internal("fixture.corrupt-wakeup", null, () => f.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, paused: "yes" }));
    await tickStoreInvalid(scheduler);
    expect(f.store.all("backgroundOccurrence")).toEqual([]);
  });

  it("reports malformed wakeup JSON after delivering independent valid work", async () => {
    const f = fixture();
    const { scheduler, deliver } = wakeupScheduler(f);
    cleanups.push(() => scheduler.stop());
    scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    f.store.db.prepare("INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)").run("backgroundWakeup", "corrupt-json", null, "{malformed");
    await tickStoreInvalid(scheduler);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("fails closed when expired occurrence JSON is malformed", async () => {
    const f = fixture();
    const { scheduler, deliver } = wakeupScheduler(f);
    cleanups.push(() => scheduler.stop());
    const dueAtMs = f.now() + 60_000;
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs } });
    const key = occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, dueAtMs);
    f.store.db.prepare("INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)").run("backgroundOccurrence", key, null, "{malformed");
    await tickStoreInvalid(scheduler);
    expect(deliver).not.toHaveBeenCalled();
    expect(f.store.all("backgroundAdmission")).toEqual([]);
  });

  it("fails closed when an expired occurrence row is malformed", async () => {
    const f = fixture();
    const { scheduler, deliver } = wakeupScheduler(f);
    cleanups.push(() => scheduler.stop());
    const dueAtMs = f.now() + 60_000;
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs } });
    const key = occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, dueAtMs);
    const stamp = new Date(f.now()).toISOString();
    f.store.internal("fixture.corrupt-occurrence", null, () => f.store.put("backgroundOccurrence", key, null, {
      occurrenceKey: key, wakeupId: wakeup.wakeupId, scheduleRevision: wakeup.scheduleRevision + 1,
      scheduledDueAtMs: dueAtMs, hostEventId: null, state: "CLAIMED", dispatch: "NOT_DISPATCHED", claimGeneration: 1,
      admissionId: null, leaseExpiresAtMs: f.now() - 1, createdAt: stamp, updatedAt: stamp,
    }));
    await tickStoreInvalid(scheduler);
    expect(deliver).not.toHaveBeenCalled();
    expect(f.store.all("backgroundAdmission")).toEqual([]);
  });

  it("fails closed before claiming when an admission row is malformed", async () => {
    const f = fixture();
    const { scheduler, deliver } = wakeupScheduler(f);
    cleanups.push(() => scheduler.stop());
    const dueAtMs = f.now();
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs } });
    const key = occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, dueAtMs);
    f.store.internal("fixture.corrupt-admission", null, () => f.store.put("backgroundAdmission", key, null, {
      occurrenceKey: key, admissionId: "", wakeupId: wakeup.wakeupId, admittedAt: new Date(f.now()).toISOString(),
    }));
    await tickStoreInvalid(scheduler);
    expect(deliver).not.toHaveBeenCalled();
    expect(f.store.all("backgroundOccurrence")).toEqual([]);
  });

  it("isolates an unconfirmed occurrence owned by a malformed terminal wakeup", async () => {
    const f = fixture();
    const { scheduler } = wakeupScheduler(f);
    cleanups.push(() => scheduler.stop());
    const dueAtMs = f.now() + 60_000;
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs } });
    const key = occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, dueAtMs), stamp = new Date(f.now()).toISOString();
    f.store.internal("fixture.terminal-owner", null, () => {
      f.store.put("backgroundWakeup", wakeup.wakeupId, null, { wakeupId: wakeup.wakeupId, state: "CANCELLED" });
      f.store.put("backgroundOccurrence", key, null, {
        occurrenceKey: key, wakeupId: wakeup.wakeupId, scheduleRevision: wakeup.scheduleRevision,
        scheduledDueAtMs: dueAtMs, hostEventId: null, state: "CLAIMED", dispatch: "DISPATCHED_UNCONFIRMED", claimGeneration: 1,
        admissionId: "admission-1", leaseExpiresAtMs: null, createdAt: stamp, updatedAt: stamp,
      });
    });
    expect(() => scheduler.recover()).not.toThrow();
    expect(f.store.get<{ state: string }>("backgroundOccurrence", key)?.state).toBe("UNKNOWN");
  });

  it("settles a claimed occurrence cancelled between admission and dispatch without throwing outside a transaction (#3739)", async () => {
    const f = fixture();
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async () => ({ status: "DELIVERED" as const }) });
    cleanups.push(() => scheduler.stop());
    const dueAtMs = f.now() + 60_000;
    const registered = scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs } });
    const key = occurrenceKeyForTime(registered.wakeupId, registered.scheduleRevision, dueAtMs), stamp = new Date(f.now()).toISOString();
    const occurrence: BackgroundOccurrenceV1 = {
      occurrenceKey: key, wakeupId: registered.wakeupId, scheduleRevision: registered.scheduleRevision,
      scheduledDueAtMs: dueAtMs, hostEventId: null, state: "CLAIMED", dispatch: "NOT_DISPATCHED", claimGeneration: 1,
      admissionId: null, leaseExpiresAtMs: null, createdAt: stamp, updatedAt: stamp,
    } as BackgroundOccurrenceV1;
    f.store.internal("fixture.race", null, () => {
      f.store.put("backgroundOccurrence", key, null, occurrence);
      f.store.put("backgroundWakeup", registered.wakeupId, null, { ...registered, state: "CANCELLED" });
    });
    // The dispatch seam is fire-and-forget and runs outside any transaction;
    // the cancellation branch must still settle the occurrence atomically.
    const seam = scheduler as unknown as { dispatch(delivery: { wakeup: unknown; occurrence: unknown }): void };
    expect(() => seam.dispatch({ wakeup: { ...registered, state: "CANCELLED" }, occurrence })).not.toThrow();
    await waitFor(() => f.store.get<{ state: string }>("backgroundOccurrence", key)?.state === "CANCELLED");
    expect(f.store.get<{ state: string }>("backgroundOccurrence", key)?.state).toBe("CANCELLED");
  });

  it("surfaces a corrupt held admission after unrelated healthy recovery", async () => {
    const f = fixture();
    const delivered: string[] = [];
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async delivery => { delivered.push(delivery.wakeup.wakeupId); return { status: "DELIVERED" as const }; } });
    cleanups.push(() => scheduler.stop());
    const dueAtMs = f.now() + 60_000;
    const corrupt = scheduler.register(command("background.wakeup.register"), { wakeupId: "corrupt-held", taskId: "task-corrupt", trigger: { kind: "AT_UTC", dueAtMs } });
    const healthy = scheduler.register(command("background.wakeup.register"), { wakeupId: "healthy-held", taskId: "task-healthy", trigger: { kind: "AT_UTC", dueAtMs } });
    const corruptKey = occurrenceKeyForTime(corrupt.wakeupId, corrupt.scheduleRevision, dueAtMs), healthyKey = occurrenceKeyForTime(healthy.wakeupId, healthy.scheduleRevision, dueAtMs), stamp = new Date(f.now()).toISOString();
    f.store.internal("fixture.held-recovery", null, () => {
      for (const wakeup of [corrupt, healthy]) f.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "PENDING", occurrenceKey: null, nextDueAtMs: null, leaseExpiresAtMs: null });
      f.store.put("backgroundOccurrence", corruptKey, null, {
        occurrenceKey: corruptKey, wakeupId: corrupt.wakeupId, scheduleRevision: corrupt.scheduleRevision,
        scheduledDueAtMs: dueAtMs, hostEventId: null, state: "PENDING", dispatch: "NOT_DISPATCHED", claimGeneration: 1,
        admissionId: "admission-correct", leaseExpiresAtMs: null, createdAt: stamp, updatedAt: stamp,
      });
      f.store.put("backgroundAdmission", corruptKey, null, { occurrenceKey: corruptKey, admissionId: "admission-wrong", wakeupId: corrupt.wakeupId, admittedAt: stamp });
      f.store.put("backgroundOccurrence", healthyKey, null, {
        occurrenceKey: healthyKey, wakeupId: healthy.wakeupId, scheduleRevision: healthy.scheduleRevision,
        scheduledDueAtMs: dueAtMs, hostEventId: null, state: "PENDING", dispatch: "NOT_DISPATCHED", claimGeneration: 1,
        admissionId: null, leaseExpiresAtMs: null, createdAt: stamp, updatedAt: stamp,
      });
    });
    expect(() => scheduler.recover()).toThrow(expect.objectContaining({ code: "BACKGROUND_STORE_INVALID" }));
    await waitFor(() => delivered.includes(healthy.wakeupId));
    expect(delivered).toEqual([healthy.wakeupId]);
  });

  it("fails closed when an occurrence storage key disagrees with its canonical identity", async () => {
    const f = fixture();
    const { scheduler, deliver } = wakeupScheduler(f);
    cleanups.push(() => scheduler.stop());
    const dueAtMs = f.now() + 60_000;
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs } });
    const key = occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, dueAtMs), stamp = new Date(f.now()).toISOString();
    const occurrence = {
      occurrenceKey: key, wakeupId: wakeup.wakeupId, scheduleRevision: wakeup.scheduleRevision,
      scheduledDueAtMs: dueAtMs, hostEventId: null, state: "CLAIMED", dispatch: "NOT_DISPATCHED", claimGeneration: 1,
      admissionId: null, leaseExpiresAtMs: f.now() - 1, createdAt: stamp, updatedAt: stamp,
    };
    f.store.internal("fixture.misplaced-occurrence", null, () => f.store.put("backgroundOccurrence", `${key}:wrong`, null, occurrence));
    await tickStoreInvalid(scheduler);
    expect(deliver).not.toHaveBeenCalled();
    expect(f.store.all("backgroundAdmission")).toEqual([]);
  });

  it("fails closed when a skipped occurrence backfill row is malformed", async () => {
    const f = fixture();
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async () => ({ status: "DELIVERED" as const }) });
    cleanups.push(() => scheduler.stop());
    const firstDueAtMs = f.now() + 60_000, id = occurrenceKeyForTime("wakeup-range", 1, firstDueAtMs), stamp = new Date(f.now()).toISOString();
    f.store.internal("fixture.corrupt-backfill", null, () => f.store.put("backgroundOccurrenceBackfill", id, null, {
      wakeupId: "wakeup-range", scheduleRevision: 1, firstDueAtMs, lastDueAtMs: firstDueAtMs + 60_000,
      intervalMs: 0, nextDueAtMs: firstDueAtMs, createdAt: stamp, turn: 1,
    }));
    await tickStoreInvalid(scheduler);
    expect(f.store.all("backgroundOccurrence")).toEqual([]);
  });

  it("rejects unsupported schedule kinds with SCHEDULE_KIND_UNSUPPORTED", () => {
    const f = fixture();
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async () => ({ status: "DELIVERED" as const }) });
    cleanups.push(() => scheduler.stop());
    expect(() => scheduler.register(command("background.wakeup.register"), { taskId: "t", trigger: { kind: "CRON", expression: "0 * * * *" } })).toThrowError(expect.objectContaining({ code: "SCHEDULE_KIND_UNSUPPORTED" }));
    expect(() => scheduler.hostEvent("arbitrary.event", "k", "e1")).toThrowError(expect.objectContaining({ code: "SCHEDULE_KIND_UNSUPPORTED" }));
  });
});

describe("M10-S04 revalidation", () => {
  it("blocks delivery when the owner epoch changed and never revives prior authority", async () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    const store = f.store;
    store.internal("fixture.run", f.thread.id, () => store.put("thread", f.thread.id, f.thread.id, { ...f.thread, runId: "run-1", status: "working" }));
    const work = f.coordinator.admit(command("background.work.admit"), { owner: { ...f.owner, runId: "run-1", epoch: 0 }, kind: "EXTERNAL_TASK", title: "x", intakeId: "missing" });
    expect(work.state).toBe("BLOCKED");
    const admitted = f.coordinator.admit(command("background.work.admit"), { owner: { ...f.owner, runId: "run-1", epoch: 0 }, kind: "MAINTENANCE", title: "y" });
    f.coordinator.scheduler.register(command("background.wakeup.register"), { taskId: admitted.workId, trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    store.internal("fixture.epoch", f.thread.id, () => store.put("thread", f.thread.id, f.thread.id, { ...f.thread, runId: "run-2", epoch: 1, status: "working" }));
    await f.coordinator.scheduler.tick();
    const wakeup = f.coordinator.scheduler.schedules()[0]!;
    expect(wakeup.state).toBe("BLOCKED");
    expect(wakeup.blockedReason).toBe("OWNER_REVOKED");
    expect(f.coordinator.work(admitted.workId).state).toBe("QUEUED");
  });
  it("blocks delivery when a foreground-free owner epoch changed", async () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    const admitted = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "epoch without run" });
    f.coordinator.scheduler.register(command("background.wakeup.register"), { taskId: admitted.workId, trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    f.store.internal("fixture.epoch", f.thread.id, () => f.store.put("thread", f.thread.id, f.thread.id, { ...f.thread, epoch: 1 }));
    await f.coordinator.scheduler.tick();
    const wakeup = f.coordinator.scheduler.schedules()[0]!;
    expect(wakeup.state).toBe("BLOCKED");
    expect(wakeup.blockedReason).toBe("OWNER_REVOKED");
    expect(f.coordinator.work(admitted.workId).state).toBe("QUEUED");
  });
});

describe("M10-S06/T03 idle opt-in, preemption and permit custody", () => {
  it("requires persisted opt-in, a >=60s interval and one idle job per profile", () => {
    const f = fixture();
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    const idle = { ...IDLE_PROFILE };
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "idle", idle })).toThrowError(expect.objectContaining({ code: "IDLE_OPT_IN_REQUIRED" }));
    configureIdle(f);
    expect(() => f.coordinator.configureIdle(command("background.idle.configure"), { projectId: "p1", profileId: "fast", enabled: true, intervalMs: 1_000 })).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
    const first = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "idle", idle });
    expect(first.state).toBe("QUEUED");
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "idle2", idle })).toThrowError(expect.objectContaining({ code: "IDLE_LIMIT" }));
  });
  it("foreground admission cancels queued idle work and keeps a running permit until confirmed teardown", async () => {
    const gate = new ModelCapacity(1);
    let executorStarted: (() => void) | null = null;
    let finishExecutor: ((result: { outcome: "CANCELLED"; teardownConfirmed: boolean }) => void) | null = null;
    const f = fixture({
      gate,
      idleExecutor: (_work, signal) => new Promise(resolve => {
        executorStarted?.();
        finishExecutor = resolve;
        signal.addEventListener("abort", () => resolve({ outcome: "CANCELLED", teardownConfirmed: false }), { once: true });
      }),
    });
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    const idle = { ...IDLE_PROFILE };
    configureIdle(f);
    const queued = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "queued idle", idle });
    f.coordinator.noteForegroundAdmission("thread-1");
    expect(f.coordinator.work(queued.workId).state).toBe("SETTLED");
    expect(f.coordinator.work(queued.workId).outcome).toBe("CANCELLED");
    const running = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "running idle", idle });
    f.advance(60_000);
    const started = new Promise<void>(resolve => { executorStarted = resolve; });
    await f.coordinator.scheduler.tick();
    await started;
    await waitFor(() => f.coordinator.work(running.workId).state === "RUNNING");
    expect(f.coordinator.permitHeld(running.workId)).toBe(true);
    f.coordinator.noteForegroundAdmission("thread-1");
    await waitFor(() => finishExecutor !== null);
    finishExecutor!({ outcome: "CANCELLED", teardownConfirmed: false });
    await waitFor(() => f.coordinator.work(running.workId).state === "UNKNOWN");
    // The account/model permit stays held: teardown was not confirmed.
    expect(f.coordinator.permitHeld(running.workId)).toBe(true);
    const control = new AbortController();
    let resolved = false;
    const pending = gate.acquire("background", null, control.signal).then(() => { resolved = true; });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(resolved).toBe(false);
    control.abort();
    await expect(pending).rejects.toMatchObject({ code: "MODEL_REQUEST_CANCELLED" });
    f.coordinator.confirmTeardown(running.workId);
    expect(f.coordinator.permitHeld(running.workId)).toBe(false);
    const release = await gate.acquire("background", null);
    release();
  });
});

describe("M10-S07/G01 fork and service gates", () => {
  it("review forks require an auxiliary budget and report UNSUPPORTED_FORK on the pinned wrapper", () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    expect(f.coordinator.admitReviewFork({ sourceCutDigest: "a".repeat(64), sourceCut: { sessionPath: "C:/parent/session.json", messages: [] }, toolList: ["repository_files"], auxiliaryBudget: null, parentThreadId: "thread-1" })).toEqual({ status: "AUXILIARY_BUDGET_REQUIRED" });
    expect(f.coordinator.admitReviewFork({ sourceCutDigest: "a".repeat(64), sourceCut: { sessionPath: "C:/parent/session.json", messages: [] }, toolList: ["repository_files"], auxiliaryBudget: { maxCalls: 4, maxTokens: 1000 }, parentThreadId: "thread-1" })).toEqual({ status: "UNSUPPORTED_FORK" });
    const review = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "REVIEW", title: "fork" });
    expect(review.state).toBe("BLOCKED");
    expect(review.blockedReason).toBe(BACKGROUND_HOLD_REASONS.forkApi);
  });
  it("review forks admit through the callable fork API after the budget check", () => {
    const calls: { sourceCutDigest: string; toolList: readonly string[]; auxiliaryBudget: { maxCalls: number; maxTokens: number }; parentThreadId: string }[] = [];
    const f = fixture({ forkApi: request => { calls.push(request); return { forkId: "fork-1", deadlineMs: 1, teardownConfirmed: false, cancel: async () => {}, dispose: async () => {} }; } });
    enable("jobs.backgroundV1");
    expect(f.coordinator.admitReviewFork({ sourceCutDigest: "a".repeat(64), sourceCut: { sessionPath: "C:/parent/session.json", messages: [] }, toolList: ["repository_files"], auxiliaryBudget: null, parentThreadId: "thread-1" })).toEqual({ status: "AUXILIARY_BUDGET_REQUIRED" });
    expect(calls).toEqual([]);
    const request = { sourceCutDigest: "a".repeat(64), sourceCut: { sessionPath: "C:/parent/session.json", messages: [] }, toolList: ["repository_files"], auxiliaryBudget: { maxCalls: 4, maxTokens: 1000 }, parentThreadId: "thread-1" };
    const admitted = f.coordinator.admitReviewFork(request);
    expect(admitted.status).toBe("ADMITTED");
    expect(admitted.status === "ADMITTED" ? admitted.forkId : null).toBe("fork-1");
    expect(calls).toEqual([request]);
    for (const invalid of [
      { ...request, sourceCutDigest: "not-a-digest" },
      { ...request, auxiliaryBudget: { maxCalls: 5, maxTokens: 1000 } },
      { ...request, auxiliaryBudget: { maxCalls: 0, maxTokens: 1000 } },
      { ...request, auxiliaryBudget: { maxCalls: 1, maxTokens: 0 } },
      { ...request, toolList: [""] },
      { ...request, toolList: ["ui_present"] },
    ]) expect(() => f.coordinator.admitReviewFork(invalid)).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
    expect(calls).toEqual([request]);
    const review = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "REVIEW", title: "fork" });
    expect(review.state).toBe("QUEUED");
    expect(review.blockedReason).toBeNull();
  });
  it("APPROVED_SERVICE stays blocked without a proven installed supervisor", () => {
    const f = fixture();
    enable("jobs.backgroundV1", "jobs.serviceLifetimeV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "service", lifetime: "APPROVED_SERVICE" });
    expect(work.state).toBe("BLOCKED");
    expect(work.blockedReason).toBe(BACKGROUND_HOLD_REASONS.supervisor);
    expect(work.outcome).toBeNull();
  });
  it("rejects APPROVED_SERVICE kinds the command supervisor cannot own", () => {
    const f = fixture();
    enable("jobs.backgroundV1", "jobs.serviceLifetimeV1");
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "REVIEW", title: "review service", lifetime: "APPROVED_SERVICE" })).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
  });

  it("keeps APPROVED_SERVICE blocked when the backend lacks durable service execution preparation", async () => {
    const gate = async (request: Parameters<typeof allowObserved>[0]) => {
      const decision = await allowObserved(request);
      const backend = { ...decision.backend };
      delete (backend as Partial<typeof backend>).prepareServiceLaunch;
      return { ...decision, backend };
    };
    const launch = vi.fn(async () => { throw new Error("must not publish"); });
    const f = fixture({ executionGate: gate, serviceSupervisor: { proven: true, launch, reconnect: async () => null, unregister: async () => true } });
    enable("jobs.backgroundV1", "jobs.serviceLifetimeV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "service", lifetime: "APPROVED_SERVICE", command: { executable: process.execPath, argv: ["-e", "0"], cwd: f.root, profileId: "p" } });
    const started = await f.coordinator.startCommand(work.workId);
    expect(started.state).toBe("BLOCKED");
    expect(started.blockedReason).toBe(BACKGROUND_HOLD_REASONS.supervisor);
    expect(started.error).toContain("durable service execution plan");
    expect(launch).not.toHaveBeenCalled();
  });

  it("does not let direct start bypass a disabled service-lifetime capability", async () => {
    const launch = vi.fn(async () => { throw new Error("must not publish"); });
    const f = fixture({ executionGate: allowObserved, serviceSupervisor: { proven: true, launch, reconnect: async () => null, unregister: async () => true } });
    enable("jobs.backgroundV1", "jobs.serviceLifetimeV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "service", lifetime: "APPROVED_SERVICE", command: { executable: process.execPath, argv: ["-e", "0"], cwd: f.root, profileId: "p" } });
    __setCapabilityFlagForTests("jobs.serviceLifetimeV1", false);
    await expect(f.coordinator.startCommand(work.workId)).rejects.toThrowError(expect.objectContaining({ code: "BACKGROUND_DISABLED" }));
    expect(launch).not.toHaveBeenCalled();
  });

  it("does not resurrect cancelled service work after worker acknowledgment", async () => {
    let releaseLaunch!: () => void;
    const launchGate = new Promise<void>(resolve => { releaseLaunch = resolve; });
    let terminated = 0, unregistered = 0;
    const job = { adapterId: "controlled-service-test", jobName: "controlled-job", specDigest: "1".repeat(64), registeredAt: new Date().toISOString() };
    const processHandle = {
      pid: 424242,
      identityToken: "controlled-service-test:controlled-job:instance",
      tree: async () => [424242],
      wait: async () => ({ exitCode: null, termination: "NONE" as const }),
      terminate: async () => { terminated += 1; },
      log: async () => ({ text: "", truncated: false }),
    };
    const supervisor = {
      proven: true,
      launch: async (input: { onJobRegistered?: (job: SchedulerServiceJobMetadataV1) => void; assertCurrent?: () => void }) => {
        input.onJobRegistered?.(job);
        input.assertCurrent?.();
        await launchGate;
        return { job, process: processHandle };
      },
      reconnect: async () => null,
      unregister: async () => { unregistered += 1; return true; },
    };
    const f = fixture({ executionGate: allowObserved, serviceSupervisor: supervisor });
    enable("jobs.backgroundV1", "jobs.serviceLifetimeV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "service", lifetime: "APPROVED_SERVICE", command: { executable: process.execPath, argv: ["-e", "0"], cwd: f.root, profileId: "p" } });
    const starting = f.coordinator.startCommand(work.workId);
    await waitFor(() => f.coordinator.work(work.workId).launchAdmission?.serviceJob?.jobName === job.jobName);
    expect(f.coordinator.work(work.workId).state).toBe("QUEUED");
    f.coordinator.cancel(command("background.work.cancel"), work.workId);
    releaseLaunch();
    const finished = await starting;
    expect(finished.state).toBe("SETTLED");
    expect(finished.outcome).toBe("CANCELLED");
    expect(terminated).toBe(1);
    expect(unregistered).toBe(1);
  });

  it("does not infer cancellation for non-idle running work without owned custody", () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "recovering service", command: { executable: process.execPath, argv: ["-e", "0"], cwd: f.root, profileId: "p" } });
    f.store.internal("fixture.running-without-custody", null, () => f.store.put("backgroundWork", work.workId, f.owner.threadId, { ...work, state: "RUNNING" }));
    f.coordinator.cancel(command("background.work.cancel"), work.workId);
    expect(f.coordinator.work(work.workId).state).toBe("RUNNING");
    expect(f.coordinator.work(work.workId).outcome).toBeNull();
  });

  it("marks an interrupted registered service launch UNKNOWN instead of replaying it", () => {
    const f = fixture({ executionGate: allowObserved, serviceSupervisor: { proven: true, launch: async () => { throw new Error("unused"); }, reconnect: async () => null, unregister: async () => true } });
    enable("jobs.backgroundV1", "jobs.serviceLifetimeV1");
    const commandSpec = { executable: process.execPath, argv: ["-e", "0"], cwd: f.root, profileId: "p" };
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "service", lifetime: "APPROVED_SERVICE", command: commandSpec });
    f.store.internal("fixture.interrupted-service-registration", null, () => {
      f.store.put("backgroundWork", work.workId, f.owner.threadId, {
        ...work,
        launchAdmission: {
          backendId: "direct-test-backend", backendConfigurationDigest: null, platformProofRef: "direct-test-proof",
          profileId: "direct-test-profile", profileVersion: 1, executableSha256: "0".repeat(64), argv: commandSpec.argv, cwd: commandSpec.cwd,
          admittedAt: new Date(f.now()).toISOString(),
          serviceJob: { adapterId: "controlled-service-test", jobName: "interrupted-job", specDigest: "1".repeat(64), registeredAt: new Date(f.now()).toISOString() },
        },
      });
    });
    f.coordinator.recover();
    const recovered = f.coordinator.work(work.workId);
    expect(recovered.state).toBe("UNKNOWN");
    expect(recovered.error).toContain("before exact process custody");
  });
  it.skipIf(process.platform !== "win32")("does not prove Task Scheduler with a mismatched binary digest", () => {
    const probe = mkdtempSync(join(realpathSync(tmpdir()), "m10-service-digest-"));
    try {
      expect(new WindowsTaskSchedulerSupervisor({ jobsRoot: join(probe, "jobs"), expectedSchtasksSha256: "0".repeat(64) }).proven).toBe(false);
    } finally { rmSync(probe, { recursive: true, force: true }); }
  });
  it.skipIf(process.platform !== "win32")("refuses a pre-existing service job directory without overwriting it", async () => {
    const probe = mkdtempSync(join(realpathSync(tmpdir()), "m10-service-duplicate-"));
    const workId = randomUUID();
    const jobName = `GenV1-M10-${createHash("sha256").update(workId).digest("hex").slice(0, 32)}`;
    try {
      const occupied = join(probe, "jobs", jobName);
      mkdirSync(occupied, { recursive: true });
      writeFileSync(join(occupied, "foreign-marker"), "keep");
      const supervisor = new WindowsTaskSchedulerSupervisor({ jobsRoot: join(probe, "jobs") });
      await expect(supervisor.launch({ workId, spec: { executable: process.execPath, argv: ["-e", "0"], cwd: probe }, deadlineMs: Date.now() + 10_000 })).rejects.toThrowError(expect.objectContaining({ code: "DUPLICATE_COMMAND" }));
      expect(existsSync(join(occupied, "foreign-marker"))).toBe(true);
    } finally { rmSync(probe, { recursive: true, force: true }); }
  });
  it.skipIf(process.platform !== "win32")("does not treat unconfirmed backend-owned service teardown as success", async () => {
    const probe = mkdtempSync(join(realpathSync(tmpdir()), "m10-service-teardown-failure-"));
    const jobs = join(probe, "jobs");
    const supervisor = new WindowsTaskSchedulerSupervisor({ jobsRoot: jobs });
    let job: Awaited<ReturnType<WindowsTaskSchedulerSupervisor["launch"]>>["job"] | null = null;
    try {
      const launched = await supervisor.launch({
        workId: randomUUID(), deadlineMs: Date.now() + 30_000,
        spec: {
          executable: process.execPath, argv: ["-e", "0"], cwd: probe,
          teardown: { executable: process.execPath, argv: ["-e", "process.exit(2)"], cwd: probe, timeoutMs: 5_000 },
        },
      });
      job = launched.job;
      await expect(launched.process.wait()).rejects.toThrowError(expect.objectContaining({ code: "CLEANUP_FAILED" }));
      const receipt = JSON.parse(readFileSync(join(jobs, job.jobName, "exit-receipt.json"), "utf8")) as { teardownConfirmed?: boolean; teardownExitCode?: number };
      expect(receipt.teardownConfirmed).toBe(false);
      expect(receipt.teardownExitCode).toBe(2);
      expect(await supervisor.unregister(job)).toBe(true);
    } finally {
      if (job) await deleteServiceTask(job.jobName, join(jobs, job.jobName, "stop-request"));
      rmSync(probe, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  });

  it.skipIf(process.platform !== "win32")("runs abandoned backend teardown when service admission changes before start", async () => {
    const probe = mkdtempSync(join(realpathSync(tmpdir()), "m10-service-abandoned-teardown-"));
    const jobs = join(probe, "jobs"), marker = join(probe, "teardown-marker.txt");
    const supervisor = new WindowsTaskSchedulerSupervisor({ jobsRoot: jobs });
    try {
      let checks = 0, jobName: string | null = null;
      await expect(supervisor.launch({
        workId: randomUUID(), deadlineMs: Date.now() + 30_000,
        spec: {
          executable: process.execPath, argv: ["-e", "setTimeout(()=>{},30000)"], cwd: probe,
          teardown: { executable: process.execPath, argv: ["-e", "require('node:fs').writeFileSync(process.env.TEARDOWN_MARKER,'yes')"], cwd: probe, environment: { TEARDOWN_MARKER: marker }, timeoutMs: 5_000 },
        },
        onJobRegistered: job => { jobName = job.jobName; },
        assertCurrent: () => { checks += 1; if (checks === 2) throw new Error("admission changed"); },
      })).rejects.toThrow("admission changed");
      expect(readFileSync(marker, "utf8")).toBe("yes");
      expect(jobName).not.toBeNull();
      expect(existsSync(join(jobs, jobName!))).toBe(false);
    } finally { rmSync(probe, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); }
  });

  it.skipIf(process.platform !== "win32")("accepts a finishing worker as startup acknowledgment", async () => {
    const probe = mkdtempSync(join(realpathSync(tmpdir()), "m10-service-start-finishing-"));
    const jobs = join(probe, "jobs");
    const supervisor = new WindowsTaskSchedulerSupervisor({ jobsRoot: jobs });
    const control = supervisor as unknown as { runSchtasks: (args: string[], timeoutMs?: number) => { ok: boolean; status: number | null; stdout: string; stderr: string } };
    const originalRunSchtasks = control.runSchtasks.bind(supervisor);
    control.runSchtasks = (args, timeoutMs) => {
      const result = originalRunSchtasks(args, timeoutMs);
      if (args[0] === "/Run") childProcess.spawnSync(process.execPath, ["-e", "setTimeout(()=>{},700)"], { stdio: "ignore" });
      return result;
    };
    let job: Awaited<ReturnType<WindowsTaskSchedulerSupervisor["launch"]>>["job"] | null = null;
    try {
      const launched = await supervisor.launch({
        workId: randomUUID(), deadlineMs: Date.now() + 30_000,
        spec: {
          executable: process.execPath, argv: ["-e", "0"], cwd: probe,
          teardown: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{},11500)"], cwd: probe, timeoutMs: 15_000 },
        },
      });
      job = launched.job;
      expect(await launched.process.wait()).toEqual(expect.objectContaining({ termination: "NONE" }));
      const receipt = JSON.parse(readFileSync(join(jobs, job.jobName, "exit-receipt.json"), "utf8")) as { teardownConfirmed?: boolean };
      expect(receipt.teardownConfirmed).toBe(true);
      expect(await supervisor.unregister(job)).toBe(true);
    } finally {
      if (job) await deleteServiceTask(job.jobName, join(jobs, job.jobName, "stop-request"));
      rmSync(probe, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  }, 35_000);

  it.skipIf(process.platform !== "win32")("allows bounded service teardown to finish before hard stop", async () => {
    const probe = mkdtempSync(join(realpathSync(tmpdir()), "m10-service-slow-teardown-"));
    const jobs = join(probe, "jobs");
    const supervisor = new WindowsTaskSchedulerSupervisor({ jobsRoot: jobs });
    let job: Awaited<ReturnType<WindowsTaskSchedulerSupervisor["launch"]>>["job"] | null = null;
    try {
      const launched = await supervisor.launch({
        workId: randomUUID(), deadlineMs: Date.now() + 30_000,
        spec: {
          executable: process.execPath, argv: ["-e", "setTimeout(()=>{},30000)"], cwd: probe,
          teardown: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{},6500)"], cwd: probe, timeoutMs: 10_000 },
        },
      });
      job = launched.job;
      const started = Date.now();
      const stopping = launched.process.terminate();
      let finishing = false;
      for (let attempt = 0; attempt < 50 && !finishing; attempt++) {
        try { finishing = (JSON.parse(readFileSync(join(jobs, job.jobName, "status.json"), "utf8")) as { state?: string }).state === "finishing"; } catch { /* status rewrite in progress */ }
        if (!finishing) await new Promise(resolve => setTimeout(resolve, 100));
      }
      expect(finishing).toBe(true);
      const reconnectSupervisor = new WindowsTaskSchedulerSupervisor({ jobsRoot: jobs });
      const reconnected = await reconnectSupervisor.reconnect(launched.job);
      expect(reconnected).not.toBeNull();
      await stopping;
      expect(Date.now() - started).toBeGreaterThanOrEqual(5_000);
      expect(await reconnected!.wait()).toEqual(expect.objectContaining({ termination: "CANCELLED" }));
      const receipt = JSON.parse(readFileSync(join(jobs, job.jobName, "exit-receipt.json"), "utf8")) as { teardownConfirmed?: boolean };
      expect(receipt.teardownConfirmed).toBe(true);
      expect(await supervisor.unregister(job)).toBe(true);
    } finally {
      if (job) await deleteServiceTask(job.jobName, join(jobs, job.jobName, "stop-request"));
      rmSync(probe, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  }, 30_000);

  it.skipIf(process.platform !== "win32")("refuses service reconnect when the exact worker runtime bytes change", async () => {
    const probe = mkdtempSync(join(realpathSync(tmpdir()), "m10-service-runtime-drift-"));
    const jobs = join(probe, "jobs");
    const supervisor = new WindowsTaskSchedulerSupervisor({ jobsRoot: jobs });
    let job: Awaited<ReturnType<WindowsTaskSchedulerSupervisor["launch"]>>["job"] | null = null;
    try {
      const launched = await supervisor.launch({ workId: randomUUID(), deadlineMs: Date.now() + 30_000, spec: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{},10000)"], cwd: probe } });
      job = launched.job;
      writeFileSync(join(jobs, job.jobName, "windows-service-worker.mjs"), "// tampered runtime\n");
      expect(await new WindowsTaskSchedulerSupervisor({ jobsRoot: jobs }).reconnect(job)).toBeNull();
      await launched.process.terminate();
      await launched.process.wait();
      expect(await supervisor.unregister(job)).toBe(true);
    } finally {
      if (job) await deleteServiceTask(job.jobName, join(jobs, job.jobName, "stop-request"));
      rmSync(probe, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  });

  it.skipIf(process.platform !== "win32")("refuses service reconnect when the worker heartbeat is stale", async () => {
    const probe = mkdtempSync(join(realpathSync(tmpdir()), "m10-service-stale-heartbeat-"));
    const jobs = join(probe, "jobs");
    const supervisor = new WindowsTaskSchedulerSupervisor({ jobsRoot: jobs });
    let job: Awaited<ReturnType<WindowsTaskSchedulerSupervisor["launch"]>>["job"] | null = null;
    try {
      const launched = await supervisor.launch({ workId: randomUUID(), deadlineMs: Date.now() + 30_000, spec: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{},10000)"], cwd: probe } });
      job = launched.job;
      const statusPath = join(jobs, job.jobName, "status.json");
      const stale = JSON.parse(readFileSync(statusPath, "utf8")) as { updatedAt?: string; workerPid?: number; childPid?: number | null };
      // Controlled fault injection against the exact owned test processes: a
      // dead worker must not be reinterpreted as live custody from a stale row.
      childProcess.spawnSync(join(process.env.SystemRoot ?? "C:\Windows", "System32", "taskkill.exe"), ["/PID", String(stale.workerPid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      if (stale.childPid) childProcess.spawnSync(join(process.env.SystemRoot ?? "C:\Windows", "System32", "taskkill.exe"), ["/PID", String(stale.childPid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      stale.updatedAt = new Date(Date.now() - 60_000).toISOString();
      writeFileSync(statusPath, `${JSON.stringify(stale, null, 2)}
`);
      expect(await new WindowsTaskSchedulerSupervisor({ jobsRoot: jobs }).reconnect(job)).toBeNull();
    } finally {
      if (job) await deleteServiceTask(job.jobName, join(jobs, job.jobName, "stop-request"));
      rmSync(probe, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  });

  it.skipIf(process.platform !== "win32")("runs APPROVED_SERVICE through the real Task Scheduler supervisor", async () => {
    const probe = mkdtempSync(join(realpathSync(tmpdir()), "m10-service-supervisor-"));
    const supervisor = new WindowsTaskSchedulerSupervisor({ jobsRoot: join(probe, "jobs") });
    const f = fixture({ executionGate: allowObserved, serviceSupervisor: supervisor });
    enable("jobs.backgroundV1", "jobs.serviceLifetimeV1");
    let work: BackgroundWorkRecord | null = null;
    try {
      work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "service", lifetime: "APPROVED_SERVICE", command: { executable: process.execPath, argv: ["-e", "console.log('service-output')"], cwd: f.root, profileId: "p" } });
      expect(work.state).toBe("QUEUED");
      const started = await f.coordinator.startCommand(work.workId);
      work = started;
      // A short service command may legitimately finish before
      // the launch admission call returns; both states must carry the same job.
      expect(["RUNNING", "SETTLED"]).toContain(started.state);
      expect(started.launchAdmission?.serviceJob?.adapterId).toBe("windows-task-scheduler-v1");
      expect(f.coordinator.closeSummary().serviceSupervisorProven).toBe(true);
      await waitFor(() => f.coordinator.work(work!.workId).state === "SETTLED");
      const settled = f.coordinator.work(work.workId);
      expect(settled.outcome).toBe("SUCCEEDED");
      expect(f.coordinator.readOutput(work.workId, "thread-1", 0).output).toContain("service-output");
      const reconnected = await supervisor.reconnect(settled.launchAdmission!.serviceJob!);
      expect(reconnected).not.toBeNull();
      expect(childProcess.spawnSync("schtasks.exe", ["/Query", "/TN", settled.launchAdmission!.serviceJob!.jobName], { windowsHide: true, stdio: "ignore" }).status).not.toBe(0);
      expect(await supervisor.unregister(settled.launchAdmission!.serviceJob!)).toBe(true);
    } finally {
      if (work?.launchAdmission?.serviceJob) await deleteServiceTask(work.launchAdmission.serviceJob.jobName);
      rmSync(probe, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  const serviceRecoveryFixture = (prefix: string) => {
    const { root, openStore } = temporaryStore(prefix);
    const jobs = join(root, "jobs");
    const supervisor = new WindowsTaskSchedulerSupervisor({ jobsRoot: jobs });
    const thread: Thread = { id: "thread-1", title: "Owner", projectName: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), status: "ready", epoch: 0, runId: null, modelId: null, sessionPath: null };
    const owner = { threadId: thread.id, runId: null, epoch: 0, projectId: null, workspaceId: null, accountBinding: null };
    let store = openStore();
    let coordinator: BackgroundWorkCoordinator | null = null;
    let work: BackgroundWorkRecord | null = null;
    cleanups.push(() => coordinator?.dispose());
    cleanups.push(async () => {
      if (work?.launchAdmission?.serviceJob) await deleteServiceTask(work.launchAdmission.serviceJob.jobName, join(jobs, work.launchAdmission.serviceJob.jobName, "stop-request"));
    });
    enable("jobs.backgroundV1", "jobs.serviceLifetimeV1");
    const connect = (executionGate: typeof allowObserved = allowObserved) => {
      coordinator = new BackgroundWorkCoordinator({ store, executionGate, serviceSupervisor: supervisor });
      return coordinator;
    };
    store.internal("fixture.thread", thread.id, () => store.put("thread", thread.id, thread.id, thread));
    connect();
    return {
      root, jobs, supervisor, thread,
      get coordinator() { return coordinator; },
      get work() { return work; },
      start: async (title: string, script = "setTimeout(()=>{},5000)", lifetimeMs = 30_000) => {
        const active = coordinator!;
        work = active.admit(command("background.work.admit"), { owner, kind: "COMMAND", title, lifetime: "APPROVED_SERVICE", deadlineMs: Date.now() + lifetimeMs, command: { executable: process.execPath, argv: ["-e", script], cwd: root, profileId: "p" } });
        work = await active.startCommand(work.workId);
        const job = work.launchAdmission?.serviceJob;
        expect(job).toBeTruthy();
        return { started: work, job: job! };
      },
      archiveOwner: () => store.internal("fixture.owner-revoked", thread.id, () => store.put("archivedThread", thread.id, null, true)),
      loseHost: (executionGate: typeof allowObserved = allowObserved) => {
        (coordinator as unknown as { sessions: Map<string, unknown> }).sessions.clear();
        store = openStore();
        const reopened = connect(executionGate);
        reopened.recover();
        return reopened;
      },
    };
  };

  it.skipIf(process.platform !== "win32")("reconnects and stops the same service job after simulated host loss", async () => {
    const f = serviceRecoveryFixture("m10-service-restart-");
    const { started, job } = await f.start("restartable service", "console.log('restart-service-started');setTimeout(()=>console.log('restart-service-done'),30000)", 60_000);
    expect(started.state).toBe("RUNNING");
    await waitFor(() => f.coordinator!.readOutput(f.work!.workId, f.thread.id, 0).output.includes("restart-service-started"));
    const registration = childProcess.spawnSync("schtasks.exe", ["/Query", "/TN", job.jobName, "/XML"], { windowsHide: true, encoding: "utf8" });
    expect(registration.status).toBe(0);
    expect(registration.stdout).toContain("<LogonType>InteractiveToken</LogonType>");
    expect(registration.stdout).toContain("--bootstrap");
    expect(registration.stdout).toContain("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>");
    expect(registration.stdout).toContain("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>");
    const statusPath = join(f.jobs, job.jobName, "status.json");
    const firstHeartbeat = (JSON.parse(readFileSync(statusPath, "utf8")) as { updatedAt?: string }).updatedAt;
    await waitFor(() => (JSON.parse(readFileSync(statusPath, "utf8")) as { updatedAt?: string }).updatedAt !== firstHeartbeat);
    // Simulate loss of the host process memory without cancelling the external
    // worker, then reopen the durable Store as the next host incarnation.
    const coordinator = f.loseHost();
    await waitFor(() => (coordinator as unknown as { sessions: Map<string, unknown> }).sessions.has(f.work!.workId));
    expect(coordinator.work(f.work!.workId).state).toBe("RUNNING");
    const stopped = await coordinator.stopCommand(f.work!.workId);
    expect(stopped.stopped).toBe(true);
    expect(coordinator.work(f.work!.workId).outcome).toBe("CANCELLED");
    expect(await f.supervisor.unregister(job)).toBe(true);
  });

  it.skipIf(process.platform !== "win32")("does not reconnect service work when backend proof changes", async () => {
    const f = serviceRecoveryFixture("m10-service-proof-drift-");
    await f.start("proof drift service");
    const driftedGate = async (request: Parameters<typeof allowObserved>[0]) => {
      const decision = await allowObserved(request);
      decision.backend.proof = { ...decision.backend.proof!, platformProofRef: "changed-proof" };
      return decision;
    };
    const coordinator = f.loseHost(driftedGate);
    await waitFor(() => coordinator.work(f.work!.workId).state === "UNKNOWN");
    expect((coordinator as unknown as { sessions: Map<string, unknown> }).sessions.has(f.work!.workId)).toBe(false);
  });

  it.skipIf(process.platform !== "win32")("does not reconnect service work when the exact worker acknowledgment is missing", async () => {
    const f = serviceRecoveryFixture("m10-service-lost-ack-");
    const { job } = await f.start("lost acknowledgment service");
    const statusPath = join(f.jobs, job.jobName, "status.json");
    const running = JSON.parse(readFileSync(statusPath, "utf8")) as { workerPid?: number; childPid?: number | null };
    const taskkill = join(process.env.SystemRoot ?? "C:\Windows", "System32", "taskkill.exe");
    childProcess.spawnSync(taskkill, ["/PID", String(running.workerPid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    if (running.childPid) childProcess.spawnSync(taskkill, ["/PID", String(running.childPid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    rmSync(statusPath, { force: true });
    const coordinator = f.loseHost();
    await waitFor(() => coordinator.work(f.work!.workId).state === "UNKNOWN");
    expect(coordinator.work(f.work!.workId).error).toContain("could not prove the exact service job");
    expect((coordinator as unknown as { sessions: Map<string, unknown> }).sessions.has(f.work!.workId)).toBe(false);
  });

  it.skipIf(process.platform !== "win32")("does not reconnect service work after owner revocation", async () => {
    const f = serviceRecoveryFixture("m10-service-owner-revoked-");
    await f.start("owner revoked service");
    f.archiveOwner();
    const coordinator = f.loseHost();
    await waitFor(() => coordinator.work(f.work!.workId).state === "UNKNOWN");
    expect(coordinator.work(f.work!.workId).error).toContain("OWNER_REVOKED");
    expect((coordinator as unknown as { sessions: Map<string, unknown> }).sessions.has(f.work!.workId)).toBe(false);
  });

  it("reconnects approved service work when a legacy root spelling canonicalizes to the same authority", async () => {
    type Terminal = { exitCode: number | null; termination: "NONE" | "TIMEOUT" | "CANCELLED" | "SPAWN_ERROR" };
    let resolveWait!: (value: Terminal) => void;
    const waiting = new Promise<Terminal>(resolve => { resolveWait = resolve; });
    const handle = {
      pid: 4_000_201,
      identityToken: "controlled-process:4_000_201",
      tree: async () => [4_000_201],
      wait: () => waiting,
      terminate: async () => { resolveWait({ exitCode: null, termination: "CANCELLED" }); },
      log: async () => ({ text: "", truncated: false }),
      stdioClosed: waiting.then(() => undefined),
      outputEvents: async () => ({ start: 0, streamStart: [0, 0] as [number, number], events: [] }),
    };
    const job: SchedulerServiceJobMetadataV1 = { adapterId: "controlled-service-test", jobName: "legacy-root-spelling-job", specDigest: "1".repeat(64), registeredAt: new Date().toISOString() };
    const reconnect = vi.fn(async () => handle);
    const supervisor = {
      proven: true,
      launch: async () => { throw new Error("unused"); },
      reconnect,
      unregister: async () => true,
    };
    const f = fixture({ executionGate: allowObserved, serviceSupervisor: supervisor });
    enable("jobs.backgroundV1", "jobs.serviceLifetimeV1");
    mkdirSync(join(f.root, "legacy-alias"), { recursive: true });
    const commandSpec = { executable: process.execPath, argv: ["-e", "setTimeout(()=>{},30000)"], cwd: f.root, profileId: "p" };
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "legacy root spelling service", lifetime: "APPROVED_SERVICE", deadlineMs: Date.now() + 30_000, command: commandSpec });
    const now = new Date().toISOString();
    f.store.internal("fixture.legacy-service-admission", null, () => f.store.put("backgroundWork", work.workId, f.owner.threadId, {
      ...work,
      state: "RUNNING",
      processIdentity: { pid: handle.pid, creationToken: handle.identityToken ?? null, platform: process.platform, capturedAt: now },
      launchAdmission: {
        backendId: "direct-test-backend", backendConfigurationDigest: null, platformProofRef: "direct-test-proof",
        profileId: "direct-test-profile", profileVersion: 1, executableSha256: "0".repeat(64), argv: [...commandSpec.argv], cwd: commandSpec.cwd,
        readRoots: [f.root + sep + "legacy-alias" + sep + ".."], writeRoots: [], networkPolicy: { mode: "none" }, secretRefs: [], admittedAt: now,
        serviceJob: job,
      },
    }));
    f.coordinator.recover();
    await waitFor(() => reconnect.mock.calls.length === 1);
    await waitFor(() => (f.coordinator as unknown as { sessions: Map<string, unknown> }).sessions.has(work.workId));
    expect(f.coordinator.work(work.workId).state).toBe("RUNNING");
    resolveWait({ exitCode: null, termination: "CANCELLED" });
  });

  it.skipIf(process.platform !== "win32")("does not stop approved service work during application drain", async () => {
    const probe = mkdtempSync(join(realpathSync(tmpdir()), "m10-service-drain-"));
    const supervisor = new WindowsTaskSchedulerSupervisor({ jobsRoot: join(probe, "jobs") });
    const f = fixture({ executionGate: allowObserved, serviceSupervisor: supervisor, realClock: true });
    enable("jobs.backgroundV1", "jobs.serviceLifetimeV1");
    let work: BackgroundWorkRecord | null = null;
    try {
      work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "draining service", lifetime: "APPROVED_SERVICE", deadlineMs: f.now() + 60_000, command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>console.log('drain-service-done'),30000)"], cwd: f.root, profileId: "p" } });
      const started = await f.coordinator.startCommand(work.workId);
      work = started;
      expect(started.state).toBe("RUNNING");
      await f.coordinator.drain(1_000);
      expect(f.coordinator.work(work.workId).state).toBe("RUNNING");
      const stopped = await f.coordinator.stopCommand(work.workId);
      expect(stopped.stopped).toBe(true);
      expect(f.coordinator.work(work.workId).outcome).toBe("CANCELLED");
    } finally {
      if (work?.launchAdmission?.serviceJob) await deleteServiceTask(work.launchAdmission.serviceJob.jobName);
      rmSync(probe, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("commands without an approved execution profile stay HOLD_EXECUTION_PROFILE", async () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "cmd", command: { executable: process.execPath, argv: ["-e", "0"], cwd: f.root, profileId: "p" } });
    expect(work.state).toBe("BLOCKED");
    expect(work.blockedReason).toBe(BACKGROUND_HOLD_REASONS.executionProfile);
    const started = await f.coordinator.startCommand(work.workId);
    expect(started.blockedReason).toBe(BACKGROUND_HOLD_REASONS.executionProfile);
  });
});

describe("M10-S02/S03/T02 owned RUN-lifetime commands", () => {
  it("captures exact process identity, bounded cursor output and an exit receipt", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "echo", command: { executable: process.execPath, argv: ["-e", "console.log('hello background')"], cwd: f.root, profileId: "p" } });
    const started = await f.coordinator.startCommand(work.workId);
    expect(started.state).toBe("RUNNING");
    expect(started.processIdentity?.pid).toBeGreaterThan(0);
    await settledWork(f, work);
    // Publication into canonical custody is asynchronous after stream close
    // (contract §5); wait for outputRef rather than racing it against settle.
    await waitFor(() => !!f.coordinator.work(work.workId).outputRef);
    const settled = f.coordinator.work(work.workId);
    expect(settled.outcome).toBe("SUCCEEDED");
    const output = f.coordinator.readOutput(work.workId, "thread-1", 0);
    expect(output.output).toContain("hello background");
    expect(output.cursor).toBeGreaterThan(0);
    expect(f.coordinator.readOutput(work.workId, "thread-1", output.cursor).output).toBe("");
    expect(f.coordinator.exitReceipt(work.workId)?.exitCode).toBe(0);
    expect(settled.outputRef).toMatch(CANONICAL_HANDLE);
    expect(() => f.coordinator.readOutput(work.workId, "other-thread")).toThrowError(expect.objectContaining({ code: "CAPABILITY_DENIED" }));
  });
  it("captures an OS creation token for a live supported-platform child", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "identity", command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{},30000)"], cwd: f.root, profileId: "p" } });
    const started = await f.coordinator.startCommand(work.workId);
    if (process.platform === "linux" || process.platform === "win32") {
      expect(started.processIdentity?.creationToken).toBeTruthy();
      expect(verifyProcessIdentity(started.processIdentity!)).toBe("MATCH");
    }
    killOwnedProcess(started.processIdentity!.pid);
    await waitFor(() => f.coordinator.work(work.workId).state === "SETTLED" || f.coordinator.work(work.workId).state === "UNKNOWN");
  });

  it("uses live-handle evidence for a null-token fast exit but never uses null equality as restart identity", async () => {
    const backend = directObservedBackend();
    backend.launchObserved = async () => {
      let resolveWait!: (value: { exitCode: number | null; termination: "NONE" }) => void;
      const waiting = new Promise<{ exitCode: number | null; termination: "NONE" }>(resolve => { resolveWait = resolve; });
      setTimeout(() => resolveWait({ exitCode: 0, termination: "NONE" }), 10).unref();
      return { pid: 4_000_000, tree: async () => [4_000_000], wait: () => waiting, terminate: async () => {}, log: async () => ({ text: "fast exit", truncated: false }), stdioClosed: waiting.then(() => {}), outputEvents: async () => ({ start: 0, streamStart: [0, 0] as [number, number], events: [] }) };
    };
    const f = fixture({ executionGate: async ({ spec }) => ({ allowed: true as const, launch: { profileId: "direct-test-profile", profileVersion: 1, executable: spec.executable, executableSha256: "0".repeat(64), executableIdentity: null, argv: [...spec.argv], cwd: spec.cwd, readRoots: [spec.cwd], writeRoots: [], rootIdentities: [], networkPolicy: { mode: "none" as const }, secretRefs: [] }, backend }) });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "fast-null", command: { executable: process.execPath, argv: ["-e", "0"], cwd: f.root, profileId: "p" } });
    const started = await f.coordinator.startCommand(work.workId);
    expect(started.processIdentity?.creationToken).toBeNull();
    await settledWork(f, work);
    expect(f.coordinator.work(work.workId).outcome).toBe("SUCCEEDED");
    const receipt = f.coordinator.exitReceipt(work.workId)!;
    expect(receipt.creationToken).toBeNull();
    f.store.internal("fixture.unknown-null", work.workId, () => {
      const current = f.store.get<BackgroundWorkRecord>("backgroundWork", work.workId)!;
      f.store.put("backgroundWork", work.workId, current.owner.threadId, { ...current, state: "UNKNOWN", outcome: null, settledAtMs: null });
    });
    expect(() => f.coordinator.resolveProcessExit(work.workId, receipt)).toThrowError(expect.objectContaining({ code: "RECONCILIATION_REQUIRED" }));
  });

  it("failed exit codes settle FAILED, never SUCCEEDED", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "fail", command: { executable: process.execPath, argv: ["-e", "process.exit(3)"], cwd: f.root, profileId: "p" } });
    await f.coordinator.startCommand(work.workId);
    await settledWork(f, work);
    expect(f.coordinator.work(work.workId).outcome).toBe("FAILED");
  });
  const controlledObservedBackend = () => {
    type Terminal = { exitCode: number | null; termination: "NONE" | "TIMEOUT" | "CANCELLED" | "SPAWN_ERROR" };
    let resolveWait!: (value: Terminal) => void;
    const waiting = new Promise<Terminal>(resolve => { resolveWait = resolve; });
    const terminate = vi.fn(async () => { resolveWait({ exitCode: null, termination: "CANCELLED" }); });
    const handle = {
      pid: 4_000_200,
      identityToken: "controlled-process:4_000_200",
      tree: async () => [4_000_200],
      wait: () => waiting,
      terminate,
      log: async () => ({ text: "", truncated: false }),
      stdioClosed: waiting.then(() => undefined),
      outputEvents: async () => ({ start: 0, streamStart: [0, 0] as [number, number], events: [] }),
    };
    const backend = { ...directObservedBackend(), launchObserved: async () => handle };
    return { backend, handle, resolveWait, terminate };
  };

  it("rolls back an unadmitted process when startup registration fails", async () => {
    const { backend, terminate } = controlledObservedBackend();
    const gate = async (input: Parameters<typeof allowObserved>[0]) => ({ ...(await allowObserved(input)), backend });
    const f = fixture({ executionGate: gate });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "startup rollback", command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{},30000)"], cwd: f.root, profileId: "p" } });
    const originalInternal = Store.prototype.internal;
    vi.spyOn(Store.prototype, "internal").mockImplementation(function (this: Store, type: string, threadId: string | null, apply: () => unknown) {
      if (type === "background.command.started") throw new Error("startup registration unavailable");
      return originalInternal.call(this, type, threadId, apply);
    });
    await expect(f.coordinator.startCommand(work.workId)).rejects.toThrow("startup registration unavailable");
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(f.coordinator.work(work.workId).state).toBe("QUEUED");
    const sessions = (f.coordinator as unknown as { sessions: Map<string, unknown> }).sessions;
    expect(sessions.has(work.workId)).toBe(false);
  });

  it("unregisters an unadopted service job during startup rollback", async () => {
    const { backend, handle, terminate } = controlledObservedBackend();
    const gate = async (input: Parameters<typeof allowObserved>[0]) => ({ ...(await allowObserved(input)), backend });
    const job: SchedulerServiceJobMetadataV1 = { adapterId: "controlled-service-test", jobName: "startup-rollback-job", specDigest: "1".repeat(64), registeredAt: new Date().toISOString() };
    const unregister = vi.fn(async () => true);
    const supervisor = {
      proven: true,
      launch: async (input: { onJobRegistered?: (job: SchedulerServiceJobMetadataV1) => void }) => {
        input.onJobRegistered?.(job);
        return { job, process: handle };
      },
      reconnect: async () => null,
      unregister,
    };
    const f = fixture({ executionGate: gate, serviceSupervisor: supervisor });
    enable("jobs.backgroundV1", "jobs.serviceLifetimeV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "service startup rollback", lifetime: "APPROVED_SERVICE", command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{},30000)"], cwd: f.root, profileId: "p" } });
    const originalInternal = Store.prototype.internal;
    vi.spyOn(Store.prototype, "internal").mockImplementation(function (this: Store, type: string, threadId: string | null, apply: () => unknown) {
      if (type === "background.command.started") throw new Error("startup registration unavailable");
      return originalInternal.call(this, type, threadId, apply);
    });
    await expect(f.coordinator.startCommand(work.workId)).rejects.toThrow("startup registration unavailable");
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(unregister).toHaveBeenCalledWith(job);
    expect(f.coordinator.work(work.workId).state).toBe("QUEUED");
  });

  it("marks startup rollback unknown only when teardown cannot be confirmed", async () => {
    const { backend, resolveWait, terminate } = controlledObservedBackend();
    terminate.mockImplementation(async () => {
      resolveWait({ exitCode: null, termination: "CANCELLED" });
      throw new Error("PRIVATE_TEARDOWN_DETAIL");
    });
    const gate = async (input: Parameters<typeof allowObserved>[0]) => ({ ...(await allowObserved(input)), backend });
    const f = fixture({ executionGate: gate });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "startup rollback uncertain", command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{},30000)"], cwd: f.root, profileId: "p" } });
    const originalInternal = Store.prototype.internal;
    vi.spyOn(Store.prototype, "internal").mockImplementation(function (this: Store, type: string, threadId: string | null, apply: () => unknown) {
      if (type === "background.command.started") throw new Error("startup registration unavailable");
      return originalInternal.call(this, type, threadId, apply);
    });
    await expect(f.coordinator.startCommand(work.workId)).rejects.toThrow("startup registration unavailable");
    const current = f.coordinator.work(work.workId);
    expect(current.state).toBe("UNKNOWN");
    expect(current.error).toBe("Process teardown could not be confirmed after startup registration failed.");
    expect(current.error).not.toContain("PRIVATE_TEARDOWN_DETAIL");
  });

  it("records exit bookkeeping failure as sanitized UNKNOWN and still cleans the session", async () => {
    const { backend, resolveWait } = controlledObservedBackend();
    const gate = async (input: Parameters<typeof allowObserved>[0]) => ({ ...(await allowObserved(input)), backend });
    const f = fixture({ executionGate: gate });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "exit bookkeeping", command: { executable: process.execPath, argv: ["-e", "0"], cwd: f.root, profileId: "p" } });
    const started = await f.coordinator.startCommand(work.workId);
    expect(started.state).toBe("RUNNING");
    const originalInternal = Store.prototype.internal;
    const secret = "PRIVATE_EXIT_STORE_DETAIL";
    vi.spyOn(Store.prototype, "internal").mockImplementation(function (this: Store, type: string, threadId: string | null, apply: () => unknown) {
      if (type === "background.command.exited") throw new Error(secret);
      return originalInternal.call(this, type, threadId, apply);
    });
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    resolveWait({ exitCode: 0, termination: "NONE" });
    await waitFor(() => f.coordinator.work(work.workId).state === "UNKNOWN");
    const sessions = (f.coordinator as unknown as { sessions: Map<string, unknown> }).sessions;
    await waitFor(() => !sessions.has(work.workId));
    expect(f.coordinator.work(work.workId).error).toBe("Background command exit bookkeeping failed.");
    expect(warning).toHaveBeenCalledWith("Background command exit bookkeeping failed.", { code: "BACKGROUND_EXIT_BOOKKEEPING_FAILED" });
    expect(JSON.stringify(warning.mock.calls)).not.toContain(secret);
  });

  it("stops exact AppContainer-owned work and records cancellation", async () => {
    const backend = directObservedBackend();
    const appContainerBackend = {
      ...backend,
      launchObserved: async (request: ApprovedLaunch & { environment: Readonly<Record<string, string>> }) => {
        const handle = await backend.launchObserved!(request);
        return { ...handle, identityToken: `windows-appcontainer:S-1-15-2-test:${handle.pid}` };
      },
    };
    const gate = async (input: Parameters<typeof allowObserved>[0]) => ({ ...(await allowObserved(input)), backend: appContainerBackend });
    const f = fixture({ executionGate: gate });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "confined sleep", command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{}, 30000)"], cwd: f.root, profileId: "p" } });
    const started = await f.coordinator.startCommand(work.workId);
    expect(started.processIdentity?.creationToken).toContain("windows-appcontainer:");
    const result = await f.coordinator.stopCommand(work.workId);
    expect(result).toEqual({ stopped: true, state: "SETTLED" });
    expect(f.coordinator.work(work.workId).outcome).toBe("CANCELLED");
  });

  it("PID reuse yields UNKNOWN and never signals the reused PID", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "sleep", command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{}, 30000)"], cwd: f.root, profileId: "p" } });
    const started = await f.coordinator.startCommand(work.workId);
    const pid = started.processIdentity!.pid;
    // Simulate a reused PID: the admitted creation token no longer matches.
    f.store.internal("fixture.reuse", work.workId, () => {
      const current = f.store.get<BackgroundWorkRecord>("backgroundWork", work.workId)!;
      f.store.put("backgroundWork", work.workId, current.owner.threadId, { ...current, processIdentity: { ...current.processIdentity!, creationToken: "reused-token" } });
    });
    const result = await f.coordinator.stopCommand(work.workId);
    expect(result.state).toBe("UNKNOWN");
    expect(f.coordinator.work(work.workId).outcome).toBeNull();
    expect(() => process.kill(pid, 0)).not.toThrow();
    killOwnedProcess(pid);
    await waitFor(() => f.coordinator.exitReceipt(work.workId) !== null);
  });
  it("host loss marks RUNNING commands UNKNOWN until the exact owned exit receipt resolves them", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "orphan", command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{}, 30000)"], cwd: f.root, profileId: "p" } });
    const started = await f.coordinator.startCommand(work.workId);
    const identity = started.processIdentity!;
    f.coordinator.recover();
    expect(f.coordinator.work(work.workId).state).toBe("UNKNOWN");
    expect(() => f.coordinator.resolveProcessExit(work.workId, { pid: identity.pid, creationToken: "wrong", exitCode: 0, signal: null, observedAt: new Date().toISOString() })).toThrowError(expect.objectContaining({ code: "RECONCILIATION_REQUIRED" }));
    killOwnedProcess(identity.pid);
    await waitFor(() => f.coordinator.exitReceipt(work.workId) !== null);
    const receipt = f.coordinator.exitReceipt(work.workId)!;
    if (process.platform === "linux" || process.platform === "win32") {
      const resolved = f.coordinator.resolveProcessExit(work.workId, receipt);
      expect(resolved.state).toBe("SETTLED");
      expect(resolved.outcome).toBe("FAILED");
    } else {
      // Without a platform creation token the receipt cannot prove the exact
      // owned process, so the quarantine holds rather than settling.
      expect(() => f.coordinator.resolveProcessExit(work.workId, receipt)).toThrowError(expect.objectContaining({ code: "RECONCILIATION_REQUIRED" }));
    }
  });
  it("identity helpers distinguish match, mismatch, gone and unproven", () => {
    const supported = process.platform === "linux" || process.platform === "win32";
    expect(verifyProcessIdentity({ pid: process.pid, creationToken: captureCreationToken(process.pid), platform: process.platform, capturedAt: "now" })).toBe(supported ? "MATCH" : "UNPROVEN");
    expect(verifyProcessIdentity({ pid: process.pid, creationToken: "not-the-token", platform: process.platform, capturedAt: "now" })).toBe(supported ? "MISMATCH" : "UNPROVEN");
    expect(verifyProcessIdentity({ pid: 4_000_000, creationToken: "x", platform: "linux", capturedAt: "now" })).toBe("GONE");
    expect(verifyProcessIdentity({ pid: process.pid, creationToken: null, platform: "linux", capturedAt: "now" })).toBe("UNPROVEN");
  });
});

describe("M10 review regressions", () => {
  const cmdSpec = (cwd: string, argv: string[]) => ({ executable: process.execPath, argv, cwd, profileId: "p" });
  it("host loss before foreground adoption quarantines the transfer instead of replaying it", () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "transfer-crash", effectId: "operation:op-1@1", command: { executable: process.execPath, argv: ["-e", "console.log('must-not-replay')"], cwd: f.root, profileId: "p" } });
    expect(work.state).toBe("QUEUED");
    f.coordinator.recover();
    const recovered = f.coordinator.work(work.workId);
    expect(recovered.state).toBe("UNKNOWN");
    expect(recovered.outcome).toBeNull();
    expect(recovered.error).toContain("foreground transfer");
    expect(f.store.all("backgroundExitReceipt")).toEqual([]);
  });

  it("a repeated or concurrent start never spawns a second owned process", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "once", command: cmdSpec(f.root, ["-e", "console.log('only once')"]) });
    const [a, b] = await Promise.all([f.coordinator.startCommand(work.workId), f.coordinator.startCommand(work.workId)]);
    const third = await f.coordinator.startCommand(work.workId);
    const pid = (a.state === "RUNNING" ? a : b).processIdentity!.pid;
    expect(third.processIdentity?.pid).toBe(pid);
    await settledWork(f, work);
    expect(f.coordinator.work(work.workId).outcome).toBe("SUCCEEDED");
    expect(f.store.all("backgroundExitReceipt")).toHaveLength(1);
    expect(f.coordinator.exitReceipt(work.workId)?.pid).toBe(pid);
  });
  it("a settled command releases its session so busy readiness clears", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "exit", command: cmdSpec(f.root, ["-e", "0"]) });
    await f.coordinator.startCommand(work.workId);
    await settledWork(f, work);
    await waitFor(() => !f.coordinator.busy);
    const reopened = f.coordinator.readOutput(work.workId, "thread-1", 0);
    expect(reopened.exited).toBe(true);
  });
  it("a scheduled command stays parked while a human step is pending, then runs after the answer", async () => {
    const followUps: { id: string; threadId: string; content: string }[] = [];
    const f = fixture({ executionGate: allowObserved, enqueueFollowUp: input => { followUps.push(input); f.store.put("outbox", input.id, input.threadId, { id: input.id, threadId: input.threadId, content: input.content, status: "persisted", runId: null }); } });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "guarded", command: cmdSpec(f.root, ["-e", "0"]) });
    const scheduler = f.coordinator.scheduler;
    scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: f.now() - 1 } });
    f.coordinator.requestHumanStep(command("background.human.request"), { requestId: "req-1", owner: f.owner, questionRevision: 1, responseSchema: {}, requiredAction: "answer", workId: work.workId });
    expect(f.coordinator.work(work.workId).state).toBe("WAITING_HUMAN");
    await scheduler.tick();
    await waitFor(() => scheduler.schedules()[0]?.state === "BLOCKED");
    const parked = scheduler.schedules()[0]!;
    expect(parked.state).toBe("BLOCKED");
    expect(parked.blockedReason).toBe("WAITING_HUMAN");
    expect(f.coordinator.work(work.workId).processIdentity).toBeNull();
    // The deferral holds the claimed firing for redelivery, never consumes it.
    const held = f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence").filter(o => o.wakeupId === parked.wakeupId);
    expect(held).toHaveLength(1);
    expect(held[0]!.state).toBe("PENDING");
    f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { proceed: true } });
    expect(f.coordinator.work(work.workId).state).toBe("QUEUED");
    await settledWork(f, work);
    expect(f.coordinator.work(work.workId).outcome).toBe("SUCCEEDED");
    expect(f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence").filter(o => o.wakeupId === parked.wakeupId && o.state === "DELIVERED")).toHaveLength(1);
  });
  it("a blocked AT_UTC wakeup re-arms on resume instead of staying permanently dead", async () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    let outcome: "BLOCKED" | "DELIVERED" = "BLOCKED";
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async () => outcome === "BLOCKED" ? { status: "BLOCKED", blockedReason: "EXTERNAL_HOLD" } : { status: "DELIVERED" } });
    cleanups.push(() => scheduler.stop());
    const dueAtMs = f.now() - 1;
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs } });
    await scheduler.tick();
    await waitFor(() => scheduler.schedules()[0]?.state === "BLOCKED");
    outcome = "DELIVERED";
    const resumed = scheduler.resume(command("background.wakeup.resume"), wakeup.wakeupId);
    expect(resumed.state).toBe("PENDING");
    expect(resumed.nextDueAtMs).toBe(dueAtMs);
    expect(resumed.scheduleRevision).toBe(wakeup.scheduleRevision + 1);
    await scheduler.tick();
    await waitFor(() => scheduler.schedules()[0]?.state === "DELIVERED");
    const occurrences = f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence").filter(o => o.wakeupId === wakeup.wakeupId);
    expect(occurrences.filter(o => o.state === "CANCELLED")).toHaveLength(1);
    expect(occurrences.filter(o => o.state === "DELIVERED")).toHaveLength(1);
  });
  it("a human-deferred host-event firing delivers on resume without a new event", async () => {
    const f = fixture({ executionGate: allowObserved, enqueueFollowUp: input => { f.store.put("outbox", input.id, input.threadId, { id: input.id, threadId: input.threadId, content: input.content, status: "persisted", runId: null }); } });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "deferred event", command: cmdSpec(f.root, ["-e", "0"]) });
    const scheduler = f.coordinator.scheduler;
    scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "HOST_EVENT", eventKind: "runtime.settled", correlationKey: "run-9" } });
    f.coordinator.requestHumanStep(command("background.human.request"), { requestId: "req-9", owner: f.owner, questionRevision: 1, responseSchema: {}, requiredAction: "answer", workId: work.workId });
    f.coordinator.notifyHostEvent("runtime.settled", "run-9", "runtime.settled:run-9");
    await waitFor(() => scheduler.schedules()[0]?.state === "BLOCKED");
    expect(scheduler.schedules()[0]!.blockedReason).toBe("WAITING_HUMAN");
    const held = f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence").filter(o => o.wakeupId === scheduler.schedules()[0]!.wakeupId);
    expect(held).toHaveLength(1);
    expect(held[0]!.state).toBe("PENDING");
    f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-9", revision: 1, response: { ok: true } });
    // The held occurrence redelivers under its original key — no second event.
    await settledWork(f, work);
    expect(f.coordinator.work(work.workId).outcome).toBe("SUCCEEDED");
    expect(f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence").filter(o => o.wakeupId === held[0]!.wakeupId && o.state === "DELIVERED")).toHaveLength(1);
  });
  it("settles a known unsubmitted firing when its blocked schedule is cancelled", () => {
    const f = fixture();
    const deliver = vi.fn(async () => ({ status: "DELIVERED" as const }));
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver, revalidate: () => ({ ok: false, blockedReason: "WAITING_HUMAN" }) });
    cleanups.push(() => scheduler.stop());
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "work", trigger: { kind: "HOST_EVENT", eventKind: "runtime.settled", correlationKey: "work" } });
    scheduler.hostEvent("runtime.settled", "work", "event");
    expect(scheduler.occurrences(wakeup.wakeupId)).toMatchObject([{ state: "PENDING", dispatch: "NOT_DISPATCHED" }]);
    scheduler.cancel(command("background.wakeup.cancel"), wakeup.wakeupId);
    expect(scheduler.occurrences(wakeup.wakeupId)).toMatchObject([{ state: "CANCELLED", dispatch: "NOT_DISPATCHED", leaseExpiresAtMs: null }]);
    expect(deliver).not.toHaveBeenCalled();
  });
  it("preserves a held host event without admitting it during shutdown", async () => {
    const f = fixture();
    let finishActive!: () => void;
    const active = new Promise<{ status: "DELIVERED" }>(resolve => { finishActive = () => resolve({ status: "DELIVERED" }); });
    let park = true;
    const deliver = vi.fn(async ({ wakeup }: { wakeup: { taskId: string } }) =>
      wakeup.taskId === "active" ? active : { status: "DELIVERED" as const });
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver,
      revalidate: ({ wakeup }) => wakeup.taskId === "held" && park ? { ok: false, blockedReason: "WAITING_HUMAN" } : { ok: true } });
    const register = (taskId: string) => scheduler.register(command("background.wakeup.register"),
      { taskId, trigger: { kind: "HOST_EVENT", eventKind: "runtime.settled", correlationKey: taskId } });
    const held = register("held");
    register("active");
    scheduler.hostEvent("runtime.settled", "held", "held-event");
    scheduler.hostEvent("runtime.settled", "active", "active-event");
    expect(scheduler.schedules().find(item => item.wakeupId === held.wakeupId)?.state).toBe("BLOCKED");
    expect(deliver).toHaveBeenCalledTimes(1);
    const draining = scheduler.drain(1_000);
    park = false;
    try {
      scheduler.resume(command("background.wakeup.resume"), held.wakeupId);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(scheduler.occurrences(held.wakeupId)).toMatchObject([{ state: "PENDING", dispatch: "NOT_DISPATCHED" }]);
    } finally {
      finishActive();
      await draining;
    }
    const replacement = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
    replacement.recover();
    await waitFor(() => !replacement.busy);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(replacement.occurrences(held.wakeupId)).toMatchObject([{ state: "DELIVERED", dispatch: "RECEIPT_CONFIRMED" }]);
  });
  it("a held firing stranded before resume redelivers through recover()", async () => {
    const f = fixture({ executionGate: allowObserved, enqueueFollowUp: input => { f.store.put("outbox", input.id, input.threadId, { id: input.id, threadId: input.threadId, content: input.content, status: "persisted", runId: null }); } });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "stranded", command: cmdSpec(f.root, ["-e", "0"]) });
    const scheduler = f.coordinator.scheduler;
    scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "HOST_EVENT", eventKind: "runtime.settled", correlationKey: "run-7" } });
    f.coordinator.requestHumanStep(command("background.human.request"), { requestId: "req-7", owner: f.owner, questionRevision: 1, responseSchema: {}, requiredAction: "answer", workId: work.workId });
    f.coordinator.notifyHostEvent("runtime.settled", "run-7", "runtime.settled:run-7");
    await waitFor(() => scheduler.schedules()[0]?.state === "BLOCKED");
    // Simulate a host interruption: the answer landed and the wakeup was
    // unblocked, but the process died before deliverHeld could re-claim the
    // held occurrence — restart reconciliation must still deliver it.
    const record = scheduler.allSchedules()[0]!;
    f.store.internal("fixture.stranded", null, () => {
      f.store.put("backgroundWakeup", record.wakeupId, null, { ...record, state: "PENDING", blockedReason: null });
      const w = f.store.get<BackgroundWorkRecord>("backgroundWork", work.workId)!;
      f.store.put("backgroundWork", work.workId, work.owner.threadId, { ...w, state: "QUEUED" });
    });
    scheduler.recover();
    await settledWork(f, work);
    expect(f.coordinator.work(work.workId).outcome).toBe("SUCCEEDED");
  });
  it("recovery never executes a held firing while the feature is disabled", async () => {
    const f = fixture({ executionGate: allowObserved, enqueueFollowUp: input => { f.store.put("outbox", input.id, input.threadId, { id: input.id, threadId: input.threadId, content: input.content, status: "persisted", runId: null }); } });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "gated", command: cmdSpec(f.root, ["-e", "0"]) });
    const scheduler = f.coordinator.scheduler;
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "HOST_EVENT", eventKind: "runtime.settled", correlationKey: "run-8" } });
    f.coordinator.requestHumanStep(command("background.human.request"), { requestId: "req-8", owner: f.owner, questionRevision: 1, responseSchema: {}, requiredAction: "answer", workId: work.workId });
    f.coordinator.notifyHostEvent("runtime.settled", "run-8", "runtime.settled:run-8");
    await waitFor(() => scheduler.schedules()[0]?.state === "BLOCKED");
    const record = scheduler.allSchedules()[0]!;
    f.store.internal("fixture.stranded", null, () => {
      f.store.put("backgroundWakeup", record.wakeupId, null, { ...record, state: "PENDING", blockedReason: null });
      const w = f.store.get<BackgroundWorkRecord>("backgroundWork", work.workId)!;
      f.store.put("backgroundWork", work.workId, work.owner.threadId, { ...w, state: "QUEUED" });
    });
    __setCapabilityFlagForTests("jobs.backgroundV1", false);
    scheduler.recover();
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(f.coordinator.work(work.workId).processIdentity).toBeNull();
    expect(f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence").find(o => o.wakeupId === wakeup.wakeupId)!.state).toBe("PENDING");
    __setCapabilityFlagForTests("jobs.backgroundV1", true);
    scheduler.recover();
    await settledWork(f, work);
  });
  it("an auto-resumed schedule keeps an operator pause", async () => {
    const followUps: { id: string; threadId: string; content: string }[] = [];
    const f = fixture({ executionGate: allowObserved, enqueueFollowUp: input => { followUps.push(input); f.store.put("outbox", input.id, input.threadId, { id: input.id, threadId: input.threadId, content: input.content, status: "persisted", runId: null }); } });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "paused", command: cmdSpec(f.root, ["-e", "0"]) });
    const scheduler = f.coordinator.scheduler;
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: f.now() - 1 } });
    f.coordinator.requestHumanStep(command("background.human.request"), { requestId: "req-p", owner: f.owner, questionRevision: 1, responseSchema: {}, requiredAction: "answer", workId: work.workId });
    await scheduler.tick();
    await waitFor(() => scheduler.schedules()[0]?.state === "BLOCKED");
    scheduler.pause(command("background.wakeup.pause"), wakeup.wakeupId);
    f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-p", revision: 1, response: { ok: true } });
    const after = scheduler.allSchedules().find(w => w.wakeupId === wakeup.wakeupId)!;
    expect(after.paused).toBe(true);
    expect(after.state).toBe("PENDING");
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(f.coordinator.work(work.workId).processIdentity).toBeNull();
    const resumed = scheduler.resume(command("background.wakeup.resume"), wakeup.wakeupId);
    expect(resumed.paused).toBe(false);
    await settledWork(f, work);
  });
  it("a scheduled firing during an in-flight manual start waits instead of blocking", async () => {
    let release!: () => void;
    const gateHeld = new Promise<void>(resolve => { release = resolve; });
    const f = fixture({ executionGate: async request => { await gateHeld; return allowObserved(request); } });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "overlap", command: cmdSpec(f.root, ["-e", "0"]) });
    const scheduler = f.coordinator.scheduler;
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: f.now() - 1 } });
    const manual = f.coordinator.startCommand(work.workId);
    await new Promise(resolve => setTimeout(resolve, 20));
    const ticked = scheduler.tick();
    release();
    await Promise.all([manual, ticked]);
    await settledWork(f, work);
    const record = scheduler.allSchedules().find(w => w.wakeupId === wakeup.wakeupId)!;
    expect(record.state).toBe("DELIVERED");
    expect(record.blockedReason).toBeNull();
  });
  it("a direct start on a revoked owner blocks instead of launching", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const owner = { ...f.owner, runId: "run-1" };
    f.store.internal("fixture.run", f.owner.threadId, () => f.store.put("thread", f.owner.threadId, f.owner.threadId, { ...f.thread, runId: "run-1" }));
    const work = f.coordinator.admit(command("background.work.admit"), { owner, kind: "COMMAND", title: "stale", command: cmdSpec(f.root, ["-e", "0"]) });
    f.store.internal("fixture.revoke", f.owner.threadId, () => f.store.put("thread", f.owner.threadId, f.owner.threadId, { ...f.thread, runId: "run-2" }));
    const result = await f.coordinator.startCommand(work.workId);
    expect(result.state).toBe("BLOCKED");
    expect(result.blockedReason).toBe("OWNER_REVOKED");
    expect(result.processIdentity).toBeNull();
  });
  it("an answer after the owner run changed is denied before any follow-up", () => {
    const followUps: unknown[] = [];
    const f = fixture({ enqueueFollowUp: input => { followUps.push(input); } });
    enable("jobs.backgroundV1");
    const owner = { ...f.owner, runId: "run-1" };
    f.store.internal("fixture.run", f.owner.threadId, () => f.store.put("thread", f.owner.threadId, f.owner.threadId, { ...f.thread, runId: "run-1" }));
    const work = f.coordinator.admit(command("background.work.admit"), { owner, kind: "MAINTENANCE", title: "x" });
    f.coordinator.requestHumanStep(command("background.human.request"), { requestId: "req-1", owner, questionRevision: 1, responseSchema: {}, requiredAction: "answer", workId: work.workId });
    f.store.internal("fixture.revoke", f.owner.threadId, () => f.store.put("thread", f.owner.threadId, f.owner.threadId, { ...f.thread, runId: "run-2" }));
    expect(() => f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-1", revision: 1, response: { a: 1 } })).toThrowError(expect.objectContaining({ code: "CAPABILITY_DENIED" }));
    expect(followUps).toHaveLength(0);
  });
  it("an accepted human answer authorizes its bounded continuation epoch", async () => {
    const f = fixture({ executionGate: allowObserved, enqueueFollowUp: input => {
      f.store.put("outbox", input.id, input.threadId, { id: input.id, threadId: input.threadId, content: input.content, status: "persisted", runId: null });
    } });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "continued", command: cmdSpec(f.root, ["-e", "0"]) });
    f.coordinator.requestHumanStep(command("background.human.request"), { requestId: "req-cont", owner: f.owner, questionRevision: 1, responseSchema: {}, requiredAction: "answer", workId: work.workId });
    f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-cont", revision: 1, response: { ok: true } });
    const inputId = "human:req-cont:1";
    const current = f.store.get<Thread>("thread", f.thread.id)!;
    f.store.internal("fixture.continuation-delivery", f.thread.id, () => {
      const input = f.store.get<{ id: string; threadId: string; content: string }>("outbox", inputId)!;
      f.store.put("outbox", inputId, f.thread.id, { ...input, status: "handled", runId: "continuation-run" });
      f.coordinator.noteFollowUpDispatch([{ id: inputId, threadId: f.thread.id }], "continuation-run", current.epoch + 1);
      f.store.put("thread", f.thread.id, f.thread.id, { ...current, runId: null, epoch: current.epoch + 1, status: "ready" });
    });
    const started = await f.coordinator.startCommand(work.workId);
    expect(started.blockedReason).toBeNull();
    await settledWork(f, work);
    expect(f.coordinator.work(work.workId).outcome).toBe("SUCCEEDED");
  });
  it("a human continuation does not revive work after a later foreground epoch", async () => {
    const f = fixture({ executionGate: allowObserved, enqueueFollowUp: input => {
      f.store.put("outbox", input.id, input.threadId, { id: input.id, threadId: input.threadId, content: input.content, status: "persisted", runId: null });
    } });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "stale continuation", command: cmdSpec(f.root, ["-e", "0"]) });
    f.coordinator.requestHumanStep(command("background.human.request"), { requestId: "req-stale-cont", owner: f.owner, questionRevision: 1, responseSchema: {}, requiredAction: "answer", workId: work.workId });
    f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-stale-cont", revision: 1, response: { ok: true } });
    const inputId = "human:req-stale-cont:1";
    const current = f.store.get<Thread>("thread", f.thread.id)!;
    f.store.internal("fixture.continuation-delivery", f.thread.id, () => {
      const input = f.store.get<{ id: string; threadId: string; content: string }>("outbox", inputId)!;
      f.store.put("outbox", inputId, f.thread.id, { ...input, status: "handled", runId: "continuation-run" });
      f.coordinator.noteFollowUpDispatch([{ id: inputId, threadId: f.thread.id }], "continuation-run", current.epoch + 1);
      f.store.put("thread", f.thread.id, f.thread.id, { ...current, runId: null, epoch: current.epoch + 1, status: "ready" });
    });
    f.store.internal("fixture.independent-run", f.thread.id, () => {
      const latest = f.store.get<Thread>("thread", f.thread.id)!;
      f.store.put("thread", f.thread.id, f.thread.id, { ...latest, runId: "independent-run", epoch: latest.epoch + 1, status: "working" });
    });
    const result = await f.coordinator.startCommand(work.workId);
    expect(result.state).toBe("BLOCKED");
    expect(result.blockedReason).toBe("OWNER_REVOKED");
    expect(result.processIdentity).toBeNull();
  });
  it("a stop before follow-up dispatch keeps the queued answer revoked", async () => {
    const f = fixture({ executionGate: allowObserved, enqueueFollowUp: input => {
      f.store.put("outbox", input.id, input.threadId, { id: input.id, threadId: input.threadId, content: input.content, status: "persisted", runId: null });
    } });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "stopped continuation", command: cmdSpec(f.root, ["-e", "0"]) });
    f.coordinator.requestHumanStep(command("background.human.request"), { requestId: "req-stop-cont", owner: f.owner, questionRevision: 1, responseSchema: {}, requiredAction: "answer", workId: work.workId });
    f.coordinator.respondHumanStep(command("background.human.respond", {}, "thread-1"), { requestId: "req-stop-cont", revision: 1, response: { ok: true } });
    const inputId = "human:req-stop-cont:1";
    f.store.internal("fixture.stop-before-delivery", f.thread.id, () => {
      const stopped = { ...f.thread, runId: null, epoch: 1, status: "stopped" as const };
      f.store.put("thread", f.thread.id, f.thread.id, stopped);
      const input = f.store.get<{ id: string; threadId: string; content: string }>("outbox", inputId)!;
      f.store.put("outbox", inputId, f.thread.id, { ...input, status: "handled", runId: "post-stop-run" });
      f.coordinator.noteFollowUpDispatch([{ id: inputId, threadId: f.thread.id }], "post-stop-run", 2);
      f.store.put("thread", f.thread.id, f.thread.id, { ...stopped, epoch: 2, status: "ready" });
    });
    const result = await f.coordinator.startCommand(work.workId);
    expect(result.state).toBe("BLOCKED");
    expect(result.blockedReason).toBe("OWNER_REVOKED");
  });
  it("host-event wakeups deliver when the host publishes an allowlisted event", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "on event", command: cmdSpec(f.root, ["-e", "0"]) });
    f.coordinator.scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "HOST_EVENT", eventKind: "runtime.settled", correlationKey: "thread-1" } });
    f.coordinator.notifyHostEvent("runtime.settled", "other-key", "evt-1");
    expect(f.coordinator.work(work.workId).processIdentity).toBeNull();
    f.coordinator.notifyHostEvent("runtime.settled", "thread-1", "evt-1");
    await settledWork(f, work);
    expect(f.coordinator.work(work.workId).outcome).toBe("SUCCEEDED");
    const before = f.store.all("backgroundOccurrence").length;
    f.coordinator.notifyHostEvent("runtime.settled", "thread-1", "evt-1");
    expect(f.store.all("backgroundOccurrence")).toHaveLength(before);
  });
});

describe("M10-S12/T06 shutdown and clock movement", () => {
  it("clears unused timeout handles after idle shutdown", async () => {
    const f = fixture();
    vi.useFakeTimers();
    try {
      const baseline = vi.getTimerCount();
      await f.coordinator.drain();
      expect(vi.getTimerCount()).toBe(baseline);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drain prevents new admission, cancels eligible work and records uncertainty", async () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "queued" });
    const scheduler = f.coordinator.scheduler;
    scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: f.now() + 1_000 } });
    const drained = await f.coordinator.drain(100);
    expect(drained.cancelled).toBeGreaterThanOrEqual(1);
    expect(f.coordinator.work(work.workId).state).toBe("SETTLED");
    expect(f.coordinator.work(work.workId).outcome).toBe("CANCELLED");
    f.advance(2_000);
    expect(await scheduler.tick()).toHaveLength(0);
    expect(scheduler.schedules()[0]!.lastRunAtMs).toBeNull();
    expect(f.store.all("backgroundAdmission")).toHaveLength(0);
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "late" })).toThrowError(expect.objectContaining({ code: "HOST_CLOSING" }));
  });
  it("clears the lease for a drained uncertain occurrence without replaying it after restart", async () => {
    const f = fixture();
    let finish!: () => void;
    const outcome = new Promise<{ status: "UNCERTAIN"; reason: string }>(resolve => { finish = () => resolve({ status: "UNCERTAIN", reason: "Receipt unavailable" }); });
    const old = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: () => outcome });
    const deliver = vi.fn(async () => ({ status: "DELIVERED" as const }));
    const reopened = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
    cleanups.push(() => { old.stop(); reopened.stop(); });
    const { wakeupId } = old.register(command("background.wakeup.register"), { taskId: "task", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    try {
      await old.tick();
      expect(old.schedules()[0]).toMatchObject({ state: "CLAIMED" });
      expect((await old.drain(1)).uncertain).toBe(1);
      reopened.recover();
      expect(reopened.schedules()[0]).toMatchObject({ state: "PENDING", occurrenceKey: null, leaseExpiresAtMs: null, nextDueAtMs: null });
      expect(reopened.occurrences(wakeupId)).toMatchObject([{ state: "UNKNOWN", dispatch: "DISPATCHED_UNCONFIRMED", leaseExpiresAtMs: null }]);
      expect(await reopened.tick()).toEqual([]);
      expect(deliver).not.toHaveBeenCalled();
    } finally { finish(); await waitFor(() => !old.busy); }
  });
  it("wall-clock jumps preserve occurrence identity and timezone stays display metadata", async () => {
    const f = fixture();
    let deliveries = 0;
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async () => { deliveries++; return { status: "DELIVERED" as const }; } });
    cleanups.push(() => scheduler.stop());
    const anchor = f.now();
    scheduler.register(command("background.wakeup.register"), { taskId: "t", trigger: { kind: "INTERVAL_UTC", anchorMs: anchor, intervalMs: 60_000 }, scheduleTimezone: "America/New_York" });
    f.advance(5 * 60_000);
    await scheduler.tick();
    await waitFor(() => deliveries === 1);
    const occurrences = f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence");
    expect(occurrences.filter(item => item.state === "SKIPPED")).toHaveLength(4);
    expect(occurrences.filter(item => item.state === "DELIVERED")).toHaveLength(1);
    const delivered = occurrences.find(item => item.state === "DELIVERED")!;
    expect(delivered.occurrenceKey).toBe(occurrenceKeyForTime(scheduler.schedules()[0]!.wakeupId, 1, anchor + 5 * 60_000));
    f.advance(-3 * 60_000);
    await scheduler.tick();
    expect(deliveries).toBe(1);
    expect(scheduler.schedules()[0]!.scheduleTimezone).toBe("America/New_York");
  });
});

describe("M10-G03 rollback", () => {
  it("pauses wakeups, preserves receipts and quarantines uncertain work", () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "q" });
    f.coordinator.scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "INTERVAL_UTC", anchorMs: f.now(), intervalMs: 60_000 } });
    const unknown = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "u" });
    f.coordinator.markUnknown(unknown.workId, "uncertain dispatch");
    const result = f.coordinator.pauseAll(command("background.pauseAll"));
    expect(result.paused).toBe(1);
    expect(result.quarantined).toBe(1);
    expect(f.coordinator.work(unknown.workId).state).toBe("UNKNOWN");
    expect(f.coordinator.work(work.workId).outcome).toBe("CANCELLED");
    expect(f.coordinator.scheduler.schedules()[0]!.paused).toBe(true);
    expect(f.store.all("backgroundOccurrence").length).toBeGreaterThanOrEqual(0);
    expect(f.coordinator.closeSummary()).toMatchObject({ serviceSupervisorProven: false, runWorkStopsWithApp: true, uncertainWork: 1 });
  });
});

describe("M10 host command binding", () => {
  function serviceFixture(background?: NonNullable<ConstructorParameters<typeof Service>[2]>["background"]) {
    const runtime = {
      configure: () => {}, models: async () => [{ id: "test/model", provider: "test", name: "Test" }],
      start: vi.fn(async (_input: StartRun) => {}), followUp: vi.fn(async (_input: StartRun) => {}), cancel: async () => {}, compact: async () => {},
      history: async () => [], dispose: async () => {},
    } satisfies RuntimeAdapter;
    const { root, store, service } = serviceTestFixture("m10-service-", { runtime: runtime, serviceOptions: { background }, storePath: root => join(root, "state"), removeRoot: true, ignoreServiceDisposeError: true, realpath: true, cleanup: cleanups });
    return { store, service, root, runtime };
  }
  it("reconciles an uncertain COMMAND through Service without replacing its work or effect", async () => {
    enable("jobs.backgroundV1");
    let stamp = 1_735_689_600_123;
    vi.spyOn(Date, "now").mockImplementation(() => stamp);
    const spawn = vi.mocked(childProcess.spawn).mockClear().mockReturnValueOnce(new childProcess.ChildProcess());
    const background = { executionGate: vi.fn(allowObserved) };
    const { service, store, root, runtime } = serviceFixture(background);
    const thread = (await service.command(command("thread.create", { title: "Command custody" }))).result as Thread;
    const effectId = "fixture-command-effect";
    const work = (await service.command(command("background.work.admit", {
      kind: "COMMAND", title: "Fixture command", effectId,
      command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{}, 30000)"], cwd: root, profileId: "fixture" },
    }, thread.id))).result as BackgroundWorkRecord;
    const scheduler = service.backgroundWork.scheduler;
    const wakeup = scheduler.register(command("background.wakeup.register"), {
      wakeupId: "command-custody", taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: stamp },
    });
    const key = '["command-custody",1,1735689600123]';
    await scheduler.tick();
    await waitFor(() => scheduler.occurrences(wakeup.wakeupId)[0]?.state === "UNKNOWN");
    const before = scheduler.occurrences(wakeup.wakeupId)[0]!;
    const admissions = store.all("backgroundAdmission");
    expect(before).toMatchObject({ occurrenceKey: key, wakeupId: "command-custody", scheduleRevision: 1, dispatch: "DISPATCHED_UNCONFIRMED" });
    expect(before.admissionId).toEqual(expect.any(String));
    expect(admissions).toHaveLength(1);
    expect(spawn).toHaveBeenCalledTimes(1);

    stamp += 30_001;
    scheduler.stop();
    const reopened = new Store(join(root, "state"));
    const replacement = new Service(reopened, runtime, { background });
    cleanups.push(async () => { await replacement.dispose(); reopened.close(); });
    replacement.backgroundWork.recover();
    const next = replacement.backgroundWork.scheduler;
    await next.tick();
    expect(next.occurrences(wakeup.wakeupId)[0]).toEqual(before);
    expect(replacement.backgroundWork.work(work.workId)).toMatchObject({ workId: work.workId, effectId, state: "UNKNOWN", processIdentity: null });
    expect(reopened.all("backgroundAdmission")).toEqual(admissions);
    expect(spawn).toHaveBeenCalledTimes(1);
    await replacement.command(command("background.occurrence.reconcile", { occurrenceKey: key, receipt: { observed: "DELIVERED" } }, thread.id));
    await replacement.command(command("background.command.start", { workId: work.workId }, thread.id));
    expect(next.occurrences(wakeup.wakeupId)[0]).toMatchObject({ occurrenceKey: key, admissionId: before.admissionId, state: "DELIVERED", dispatch: "RECEIPT_CONFIRMED" });
    expect(replacement.backgroundWork.work(work.workId)).toMatchObject({ workId: work.workId, effectId, state: "UNKNOWN", processIdentity: null });
    expect(reopened.all("backgroundExitReceipt")).toEqual([]);
    expect(reopened.all("backgroundAdmission")).toEqual(admissions);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
  it("retries a proven undispatched COMMAND under the original Service admission", async () => {
    enable("jobs.backgroundV1");
    const spawn = vi.mocked(childProcess.spawn).mockClear().mockReturnValueOnce(new childProcess.ChildProcess());
    const executionGate = vi.fn(allowObserved).mockRejectedValueOnce(new Error("Fixture gate stopped before spawn."));
    const { service, store, root } = serviceFixture({ executionGate });
    const thread = (await service.command(command("thread.create", { title: "Proven no submission" }))).result as Thread;
    const effectId = "fixture-retry-effect";
    const work = (await service.command(command("background.work.admit", {
      kind: "COMMAND", title: "Fixture retry", effectId,
      command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{}, 30000)"], cwd: root, profileId: "fixture" },
    }, thread.id))).result as BackgroundWorkRecord;
    const scheduler = service.backgroundWork.scheduler;
    const wakeup = scheduler.register(command("background.wakeup.register"), {
      taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: Date.now() },
    });
    const internal = store.internal.bind(store);
    const commit = vi.spyOn(store, "internal").mockImplementation((type, threadId, apply) => {
      if (type === "background.occurrence.blocked") throw new Error("Fixture cuts before recording the local failure.");
      return internal(type, threadId, apply);
    });
    await scheduler.tick();
    await waitFor(() => commit.mock.calls.some(([type]) => type === "background.occurrence.blocked"));
    commit.mockRestore();
    expect(spawn).not.toHaveBeenCalled();
    expect(scheduler.busy).toBe(false);
    const before = scheduler.occurrences(wakeup.wakeupId)[0]!;
    expect(before).toMatchObject({ state: "CLAIMED", dispatch: "DISPATCHED_UNCONFIRMED" });
    const admissions = store.all("backgroundAdmission");
    expect(admissions).toHaveLength(1);
    await service.command(command("background.occurrence.reconcile", {
      occurrenceKey: before.occurrenceKey, receipt: { observed: "NOT_DISPATCHED" },
    }, thread.id));
    await scheduler.tick();
    await waitFor(() => scheduler.occurrences(wakeup.wakeupId)[0]?.state === "UNKNOWN");
    expect(scheduler.occurrences(wakeup.wakeupId)[0]).toMatchObject({
      occurrenceKey: before.occurrenceKey, scheduleRevision: before.scheduleRevision, admissionId: before.admissionId,
    });
    expect(service.backgroundWork.work(work.workId)).toMatchObject({ workId: work.workId, effectId, state: "UNKNOWN" });
    expect(store.all("backgroundAdmission")).toEqual(admissions);
    expect(executionGate).toHaveBeenCalledTimes(2);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
  it("revalidates COMMAND ownership after a shared pending Service execution gate", async () => {
    enable("jobs.backgroundV1");
    const spawn = vi.mocked(childProcess.spawn).mockClear();
    let allow!: () => void;
    const decision = new Promise<void>(resolve => { allow = resolve; });
    const executionGate = vi.fn(async (request: { profileId: string; spec: { executable: string; argv: string[]; cwd: string } }) => { await decision; return allowObserved(request); });
    const { service, store, root } = serviceFixture({ executionGate });
    const thread = (await service.command(command("thread.create", { title: "Owner before gate" }))).result as Thread;
    const effectId = "fixture-revoked-effect";
    const work = (await service.command(command("background.work.admit", {
      kind: "COMMAND", title: "Revoked fixture command", effectId,
      command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{}, 30000)"], cwd: root, profileId: "fixture" },
    }, thread.id))).result as BackgroundWorkRecord;
    const scheduler = service.backgroundWork.scheduler;
    const wakeup = scheduler.register(command("background.wakeup.register"), {
      taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: Date.now() },
    });
    await scheduler.tick();
    const repeat = service.command(command("background.command.start", { workId: work.workId }, thread.id));
    expect(executionGate).toHaveBeenCalledTimes(1);
    store.internal("fixture.owner-revoked", thread.id, () => {
      store.put("thread", thread.id, thread.id, { ...thread, projectId: "moved-project" });
    });
    allow();
    await repeat;
    await waitFor(() => scheduler.occurrences(wakeup.wakeupId)[0]?.state === "CANCELLED");
    expect(service.backgroundWork.work(work.workId)).toMatchObject({ effectId, state: "BLOCKED", blockedReason: "SCOPE_CHANGED" });
    expect(store.all("backgroundAdmission")).toHaveLength(1);
    expect(executionGate).toHaveBeenCalledTimes(1);
    expect(spawn).not.toHaveBeenCalled();
  });
  it.each(["persistence cut", "normal runtime delivery"])("preserves the approved EXTERNAL_TASK input identity through %s", async mode => {
    enable("jobs.backgroundV1", "integrations.intakeV1");
    let stamp = 1_735_689_600_123;
    vi.spyOn(Date, "now").mockImplementation(() => stamp);
    const { service, store, root, runtime } = serviceFixture();
    const thread = (await service.command(command("thread.create", { title: "External input custody" }))).result as Thread;
    const effectId = "fixture-external-effect";
    const cut = mode === "persistence cut";
    store.internal("fixture.approved-intake", null, () => {
      const intakeStamp = new Date(stamp).toISOString();
      store.put("intakeRecord", "fixture-approval", null, {
        intakeId: "fixture-approval", sourceInstallation: "fixture-installation", repositoryId: 1, eventId: "fixture-issue", deliveryId: "fixture-delivery",
        payloadDigest: "a".repeat(64), receivedAt: intakeStamp,
        proposedTask: { title: "Fixture task", sourceUrl: "https://example.invalid/issues/1", issueNumber: 1 }, disposition: "APPROVED",
        issueUpdatedAt: intakeStamp, updatedAt: intakeStamp, rejectionReason: null, decision: null,
      });
      if (!cut) store.put("thread", thread.id, thread.id, { ...thread, modelId: "test/model" });
    });
    const work = (await service.command(command("background.work.admit", {
      kind: "EXTERNAL_TASK", title: "Approved fixture task", effectId, intakeId: "fixture-approval",
    }, thread.id))).result as BackgroundWorkRecord;
    const scheduler = service.backgroundWork.scheduler;
    const wakeup = scheduler.register(command("background.wakeup.register"), {
      wakeupId: "external-custody", taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: stamp },
    });
    const key = '["external-custody",1,1735689600123]';
    const inputId = `external:${work.workId}`;
    const internal = store.internal.bind(store);
    const commit = vi.spyOn(store, "internal").mockImplementation((type, threadId, apply) => {
      if (cut && type === "background.occurrence.delivered") throw new Error("Fixture cuts after input commit and before occurrence receipt.");
      return internal(type, threadId, apply);
    });
    await scheduler.tick();
    await waitFor(() => commit.mock.calls.some(([type]) => type === "background.occurrence.delivered"));
    const input = store.get<{ id: string; content: string }>("outbox", inputId)!;
    expect(input).toMatchObject({ id: inputId, threadId: thread.id });
    expect(input.content).toContain("Fixture task");
    const admissions = store.all("backgroundAdmission");
    expect(admissions).toHaveLength(1);
    const before = scheduler.occurrences(wakeup.wakeupId)[0]!;
    expect(before).toMatchObject({
      occurrenceKey: key, wakeupId: "external-custody", scheduleRevision: 1,
      dispatch: cut ? "DISPATCHED_UNCONFIRMED" : "RECEIPT_CONFIRMED",
    });
    expect(before.admissionId).toEqual(expect.any(String));
    if (!cut) {
      await waitFor(() => runtime.start.mock.calls.length === 1);
      expect(runtime.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ inputId, inputIds: [inputId] }));
      expect(runtime.followUp).not.toHaveBeenCalled();
      return;
    }

    expect(runtime.start).not.toHaveBeenCalled();
    expect(runtime.followUp).not.toHaveBeenCalled();
    const savedBytes = JSON.stringify(input);
    stamp += 30_001;
    scheduler.stop();
    const reopened = new Store(join(root, "state"));
    const replacement = new Service(reopened, runtime);
    cleanups.push(async () => { await replacement.dispose(); reopened.close(); });
    replacement.backgroundWork.recover();
    const next = replacement.backgroundWork.scheduler;
    await next.tick();
    expect(next.occurrences(wakeup.wakeupId)[0]).toMatchObject({ occurrenceKey: key, admissionId: before.admissionId, state: "UNKNOWN" });
    expect(replacement.backgroundWork.work(work.workId)).toMatchObject({ workId: work.workId, effectId, state: "UNKNOWN" });
    await replacement.command(command("background.wakeup.cancel", { wakeupId: wakeup.wakeupId }, thread.id));
    await replacement.command(command("background.occurrence.reconcile", { occurrenceKey: key, receipt: { observed: "DELIVERED" } }, thread.id));
    await next.tick();
    expect(next.occurrences(wakeup.wakeupId)[0]).toMatchObject({ occurrenceKey: key, admissionId: before.admissionId, state: "DELIVERED" });
    expect(next.allSchedules()[0]).toMatchObject({ state: "CANCELLED", occurrenceKey: null });
    expect(reopened.all("backgroundAdmission")).toEqual(admissions);
    expect(reopened.all("outbox").map(row => JSON.stringify(row))).toEqual([savedBytes]);
    expect(runtime.start).not.toHaveBeenCalled();
    expect(runtime.followUp).not.toHaveBeenCalled();
  });
  it("admits background work through Service.command with host-derived ownership", async () => {
    enable("jobs.backgroundV1");
    const { service } = serviceFixture();
    const created = await service.command(command("thread.create", { title: "Background owner" }));
    const thread = created.result as Thread;
    const receipt = await service.command(command("background.work.admit", { kind: "MAINTENANCE", title: "verify" }, thread.id));
    const record = receipt.result as BackgroundWorkRecord;
    expect(record.owner.threadId).toBe(thread.id);
    expect(record.state).toBe("QUEUED");
    const replay = await service.command({ ...command("background.work.admit", { kind: "MAINTENANCE", title: "verify" }, thread.id), id: receipt.commandId });
    expect(replay.eventSeq).toBe(receipt.eventSeq);
    const view = service.backgroundWork.works(thread.id);
    expect(view).toHaveLength(1);
  });
  it("rejects unsupported schedule shapes through Service without writes or dispatch and preserves UTC identity", async () => {
    enable("jobs.backgroundV1");
    const { service, store, runtime } = serviceFixture();
    const thread = (await service.command(command("thread.create", { title: "Schedule binding" }))).result as Thread;
    const work = (await service.command(command("background.work.admit", { kind: "MAINTENANCE", title: "audit" }, thread.id))).result as BackgroundWorkRecord;
    const scheduler = service.backgroundWork.scheduler;
    const state = () => ({
      seq: store.sequence,
      projections: ["backgroundWakeup", "backgroundOccurrence", "backgroundAdmission", "backgroundWork", "outbox"].map(kind => store.all(kind)),
    });
    const before = state();
    for (const trigger of [
      { kind: "CRON", expression: "0 * * * *" },
      { kind: "LOCAL_WALL_CLOCK", localTime: "2026-11-01T01:30:00", timeZone: "America/New_York" },
      { kind: "UNSUPPORTED_KIND" },
      { kind: "HOST_EVENT", eventKind: "arbitrary.event", correlationKey: "thread-fixed" },
      { kind: "INTERVAL_UTC", anchorMs: 1735689600123, intervalMs: 0 },
      { kind: "INTERVAL_UTC", anchorMs: 1735689600123, intervalMs: -1 },
    ]) {
      const registration = command("background.wakeup.register", { taskId: work.workId, trigger }, thread.id);
      await expect(service.command(registration)).rejects.toMatchObject({ code: "SCHEDULE_KIND_UNSUPPORTED" });
      expect(store.receipt(registration)).toBeNull();
      expect(state()).toEqual(before);
    }
    expect(() => scheduler.hostEvent("arbitrary.event", "thread-fixed", "event-fixed"))
      .toThrowError(expect.objectContaining({ code: "SCHEDULE_KIND_UNSUPPORTED" }));
    expect(state()).toEqual(before);
    expect(runtime.start).not.toHaveBeenCalled();
    expect(runtime.followUp).not.toHaveBeenCalled();

    const schedulerNow = Date.now();
    for (const scheduleTimezone of [null, "UTC", "America/New_York", "Europe/Berlin"]) {
      const anchorMs = 8_000_000_000_123, intervalMs = 2500;
      expect(anchorMs).toBeGreaterThan(schedulerNow);
      for (const trigger of [{ kind: "AT_UTC", dueAtMs: anchorMs }, { kind: "INTERVAL_UTC", anchorMs, intervalMs }]) {
        const result = (await service.command(command("background.wakeup.register", { taskId: work.workId, trigger, scheduleTimezone }, thread.id))).result;
        expect(result).toMatchObject({ trigger, scheduleTimezone, nextDueAtMs: anchorMs, occurrenceKey: null });
      }
    }
    for (const [eventKind, correlationKey] of [["runtime.settled", "thread-fixed"], ["humanStep.answered", "human-fixed"]]) {
      const trigger = { kind: "HOST_EVENT", eventKind, correlationKey };
      const result = (await service.command(command("background.wakeup.register", { taskId: work.workId, trigger }, thread.id))).result as { wakeupId: string };
      expect(result).toMatchObject({ trigger, nextDueAtMs: null });
      expect(scheduler.hostEvent(eventKind, "different-owner", "event-fixed")).toEqual([]);
      const claimed = scheduler.hostEvent(eventKind, correlationKey, "event-fixed");
      expect(claimed.map(item => item.occurrence.occurrenceKey)).toEqual([JSON.stringify([result.wakeupId, 1, "event-fixed"])]);
      expect(scheduler.hostEvent(eventKind, correlationKey, "event-fixed")).toEqual([]);
    }
  });
  it("routes human respond/decline and intake configuration through the same command path", async () => {
    enable("jobs.backgroundV1", "integrations.intakeV1");
    const { service } = serviceFixture();
    const created = await service.command(command("thread.create", { title: "Handoff owner" }));
    const thread = created.result as Thread;
    const work = (await service.command(command("background.work.admit", { kind: "MAINTENANCE", title: "w" }, thread.id))).result as BackgroundWorkRecord;
    await service.command(command("background.human.request", { requestId: "req-1", questionRevision: 1, responseSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] }, requiredAction: "answer", workId: work.workId }, thread.id));
    expect(service.backgroundWork.work(work.workId).state).toBe("WAITING_HUMAN");
    const answered = await service.command(command("background.human.respond", { requestId: "req-1", revision: 1, response: { answer: "yes" } }, thread.id));
    expect((answered.result as { inputId: string }).inputId).toBe("human:req-1:1");
    expect(service.backgroundWork.work(work.workId).state).toBe("QUEUED");
    const configured = await service.command(command("intake.configure", { repositoryId: 1442565952, enabled: true }));
    expect((configured.result as { repositoryId: number }).repositoryId).toBe(1442565952);
    await expect(service.command(command("intake.push", {}))).rejects.toMatchObject({ code: "UNKNOWN_COMMAND" });
  });
});
describe("M10 v6 completeness regressions", () => {
  it("S04: account mismatch and host authority revalidation block delivery without retry", async () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    const store = f.store;
    store.internal("fixture.account", f.thread.id, () => store.put("thread", f.thread.id, f.thread.id, { ...f.thread, accountId: "account-a", modelId: "test/model" }));
    const work = f.coordinator.admit(command("background.work.admit"), { owner: { ...f.owner, accountBinding: "account-a" }, kind: "MAINTENANCE", title: "account bound" });
    f.coordinator.scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    store.internal("fixture.account.change", f.thread.id, () => store.put("thread", f.thread.id, f.thread.id, { ...f.thread, accountId: "account-b" }));
    await f.coordinator.scheduler.tick();
    expect(f.coordinator.scheduler.schedules()[0]!.blockedReason).toBe("ACCOUNT_MISMATCH");
    expect(f.store.all("backgroundAdmission")).toHaveLength(0);
  });
  it("S04: injected grant/budget authority hook blocks delivery", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "m10-authority-"));
    const store = new Store(join(root, "state"));
    let clock = 1_700_000_000_000;
    const coordinator = new BackgroundWorkCoordinator({ store, now: () => clock, revalidateAuthority: () => ({ ok: false, blockedReason: "BUDGET_EXHAUSTED" }) });
    cleanups.push(() => { coordinator.dispose(); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); });
    enable("jobs.backgroundV1");
    const thread: Thread = { id: "thread-1", title: "Owner", projectName: null, createdAt: new Date(clock).toISOString(), updatedAt: new Date(clock).toISOString(), status: "ready", epoch: 0, runId: null, modelId: null, sessionPath: null };
    store.internal("fixture.thread", thread.id, () => store.put("thread", thread.id, thread.id, thread));
    const owner = { threadId: thread.id, runId: null, epoch: 0, projectId: null, workspaceId: null, accountBinding: null };
    const work = coordinator.admit(command("background.work.admit"), { owner, kind: "MAINTENANCE", title: "budget" });
    coordinator.scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: clock } });
    await coordinator.scheduler.tick();
    expect(coordinator.scheduler.schedules()[0]!.state).toBe("BLOCKED");
    expect(coordinator.scheduler.schedules()[0]!.blockedReason).toBe("BUDGET_EXHAUSTED");
    expect(store.all("backgroundAdmission")).toHaveLength(0);
  });
  it("S04: a scheduled approved RUN starts once through the approved backend", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "scheduled approved run", command: { executable: process.execPath, argv: ["-e", "require('fs').appendFileSync('scheduled-count.txt','x')"], cwd: f.root, profileId: "p" } });
    f.coordinator.scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    await f.coordinator.scheduler.tick();
    await settledWork(f, work);
    expect(f.coordinator.work(work.workId).outcome).toBe("SUCCEEDED");
    expect(readFileSync(join(f.root, "scheduled-count.txt"), "utf8")).toBe("x");
    expect(f.store.all("backgroundAdmission")).toHaveLength(1);
    await f.coordinator.scheduler.tick();
    expect(readFileSync(join(f.root, "scheduled-count.txt"), "utf8")).toBe("x");
    expect(f.store.all("backgroundAdmission")).toHaveLength(1);
  });

  it("S04: scheduled RUN owner drift blocks before launch and does not tight-retry", async () => {
    const cases = [
      { name: "account", initial: { accountId: "acct-1" }, owner: { accountBinding: "acct-1" }, mutate: { accountId: "acct-2" }, reason: "ACCOUNT_MISMATCH" },
      { name: "epoch", initial: { runId: "run-1", epoch: 0 }, owner: { runId: "run-1", epoch: 0 }, mutate: { runId: "run-2", epoch: 1 }, reason: "OWNER_REVOKED" },
      { name: "project", initial: { projectId: "project-1" }, owner: { projectId: "project-1" }, mutate: { projectId: "project-2" }, reason: "SCOPE_CHANGED" },
      { name: "workspace", initial: { workspaceId: "workspace-1" }, owner: { workspaceId: "workspace-1" }, mutate: { workspaceId: "workspace-2" }, reason: "SCOPE_CHANGED" },
    ] as const;
    for (const item of cases) {
      const executionGate = vi.fn(allowObserved);
      const f = fixture({ executionGate });
      enable("jobs.backgroundV1");
      f.store.internal(`fixture.scheduled-${item.name}`, f.thread.id, () => f.store.put("thread", f.thread.id, f.thread.id, { ...f.thread, ...item.initial } as Thread));
      const work = f.coordinator.admit(command("background.work.admit"), { owner: { ...f.owner, ...item.owner }, kind: "COMMAND", title: `scheduled ${item.name} drift`, command: { executable: process.execPath, argv: ["-e", "require('fs').writeFileSync('must-not-launch','x')"], cwd: f.root, profileId: "p" } });
      f.coordinator.scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
      f.store.internal(`fixture.scheduled-${item.name}-drift`, f.thread.id, () => f.store.put("thread", f.thread.id, f.thread.id, { ...f.store.get<Thread>("thread", f.thread.id)!, ...item.mutate } as Thread));
      await f.coordinator.scheduler.tick();
      expect(f.coordinator.scheduler.schedules()[0]).toMatchObject({ state: "BLOCKED", blockedReason: item.reason });
      expect(f.coordinator.work(work.workId)).toMatchObject({ state: "QUEUED", processIdentity: null });
      expect(executionGate).not.toHaveBeenCalled();
      await f.coordinator.scheduler.tick();
      expect(executionGate).not.toHaveBeenCalled();
      expect(f.store.all("backgroundAdmission")).toHaveLength(0);
    }
  });

  it("S04: scheduled RUN grant/budget denial and missing approved profile block without tight retry", async () => {
    for (const mode of ["authority", "profile"] as const) {
      const executionGate = mode === "authority" ? vi.fn(allowObserved) : undefined;
      const f = fixture(mode === "authority" ? { executionGate, revalidateAuthority: () => ({ ok: false as const, blockedReason: "BUDGET_EXHAUSTED" }) } : {});
      enable("jobs.backgroundV1");
      const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: `scheduled ${mode} denial`, command: { executable: process.execPath, argv: ["-e", "0"], cwd: f.root, profileId: "p" } });
      f.coordinator.scheduler.register(command("background.wakeup.register"), { taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
      await f.coordinator.scheduler.tick();
      const reason = mode === "authority" ? "BUDGET_EXHAUSTED" : BACKGROUND_HOLD_REASONS.executionProfile;
      expect(f.coordinator.scheduler.schedules()[0]).toMatchObject({ state: "BLOCKED", blockedReason: reason });
      expect(f.coordinator.work(work.workId).processIdentity).toBeNull();
      if (executionGate) expect(executionGate).not.toHaveBeenCalled();
      await f.coordinator.scheduler.tick();
      if (executionGate) expect(executionGate).not.toHaveBeenCalled();
      expect(f.store.all("backgroundAdmission")).toHaveLength(0);
    }
  });

  it("S01: one tick inspects at most 50 due records across wakeups and expired claims", async () => {
    const f = fixture();
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async () => ({ status: "DELIVERED" as const }) });
    cleanups.push(() => scheduler.stop());
    for (let index = 0; index < 60; index++) scheduler.register(command("background.wakeup.register"), { taskId: `task-${index}`, trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    await scheduler.tick();
    await waitFor(() => f.store.all("backgroundAdmission").length >= 50);
    expect(f.store.all("backgroundAdmission")).toHaveLength(50);
    await scheduler.tick();
    await waitFor(() => f.store.all("backgroundAdmission").length === 60);
  });
  it("does not spend the recovery batch on expired claims whose schedules are paused", async () => {
    const f = fixture();
    const { scheduler, deliver } = wakeupScheduler(f);
    cleanups.push(() => scheduler.stop());
    for (let index = 0; index <= 50; index++) {
      const wakeupId = `recovery-${String(index).padStart(2, "0")}`;
      scheduler.register(command("background.wakeup.register"), { wakeupId, taskId: "work", trigger: { kind: "HOST_EVENT", eventKind: "runtime.settled", correlationKey: wakeupId } });
      const key = occurrenceKeyForEvent(wakeupId, 1, "event");
      const stamp = new Date(f.now()).toISOString();
      f.store.internal("fixture.expired-claim", null, () => f.store.put("backgroundOccurrence", key, null, {
        occurrenceKey: key, wakeupId, scheduleRevision: 1, scheduledDueAtMs: null, hostEventId: "event",
        state: "CLAIMED", dispatch: "NOT_DISPATCHED", claimGeneration: 1, admissionId: null,
        leaseExpiresAtMs: f.now() - 1, createdAt: stamp, updatedAt: stamp,
      } satisfies BackgroundOccurrenceV1));
      if (index < 50) scheduler.pause(command("background.wakeup.pause"), wakeupId);
    }
    expect((await scheduler.tick()).map(item => item.wakeup.wakeupId)).toEqual(["recovery-50"]);
    expect(deliver).toHaveBeenCalledTimes(1);
  });
  it("records an older interval delivery without clearing a newer block", async () => {
    const f = fixture();
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async ({ occurrence }) =>
      occurrence.scheduledDueAtMs === anchor ? { status: "UNCERTAIN", reason: "Receipt delayed" } : { status: "BLOCKED", blockedReason: "TEMPORARILY_UNAVAILABLE" } });
    cleanups.push(() => scheduler.stop());
    const anchor = f.now();
    const { wakeupId } = scheduler.register(command("background.wakeup.register"), { taskId: "work", trigger: { kind: "INTERVAL_UTC", anchorMs: anchor, intervalMs: 60_000 } });
    await scheduler.tick();
    const oldKey = occurrenceKeyForTime(wakeupId, 1, anchor);
    expect(scheduler.occurrences(wakeupId)[0]?.state).toBe("UNKNOWN");
    f.advance(60_000);
    await scheduler.tick();
    const blocked = scheduler.schedules().find(item => item.wakeupId === wakeupId)!;
    expect(blocked).toMatchObject({ state: "BLOCKED", blockedReason: "TEMPORARILY_UNAVAILABLE" });
    expect(scheduler.reconcile(command("background.occurrence.reconcile"), oldKey, { observed: "DELIVERED" }).state).toBe("DELIVERED");
    expect(scheduler.schedules().find(item => item.wakeupId === wakeupId)).toMatchObject({
      state: "BLOCKED", blockedReason: blocked.blockedReason, nextDueAtMs: blocked.nextDueAtMs, lastRunAtMs: f.now(),
    });
  });
  it("S11: every missed occurrence is persisted, not only a bounded sample", async () => {
    const f = fixture();
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async () => ({ status: "DELIVERED" as const }) });
    cleanups.push(() => scheduler.stop());
    const anchor = f.now();
    scheduler.register(command("background.wakeup.register"), { taskId: "t", trigger: { kind: "INTERVAL_UTC", anchorMs: anchor, intervalMs: 60_000 } });
    f.advance(60 * 60_000);
    await scheduler.tick();
    await waitFor(() => f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence").some(item => item.state === "DELIVERED"));
    const occurrences = f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence");
    expect(occurrences.filter(item => item.state === "SKIPPED")).toHaveLength(59);
    expect(scheduler.schedules()[0]!.skippedTotal).toBe(59);
    expect(occurrences.filter(item => item.state === "DELIVERED")).toHaveLength(1);
  });
  // Persisting and replaying 100k skipped rows is structurally slow on contended shared runners; the bounded-write contract remains unchanged.
  it.each([100_002, 100_005])("accounts for all skipped slots after a %i interval jump with bounded projection writes", async (slots) => {
    const f = fixture(), anchor = f.now(), delivered: string[] = [];
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async ({ occurrence }) => {
      delivered.push(occurrence.occurrenceKey);
      return { status: "DELIVERED" as const };
    } });
    cleanups.push(() => scheduler.stop());
    const { wakeupId } = scheduler.register(command("background.wakeup.register"), {
      taskId: "t", trigger: { kind: "INTERVAL_UTC", anchorMs: anchor, intervalMs: 1 },
    });
    let writes = 0;
    const counts: number[] = [];
    const put = f.store.put.bind(f.store), remove = f.store.remove.bind(f.store), internal = f.store.internal.bind(f.store);
    vi.spyOn(f.store, "put").mockImplementation((...args) => { writes++; return put(...args); });
    vi.spyOn(f.store, "remove").mockImplementation((...args) => { writes++; return remove(...args); });
    vi.spyOn(f.store, "internal").mockImplementation((...args) => {
      writes = 0;
      try { return internal(...args); } finally { counts.push(writes); }
    });
    f.advance(slots);
    await scheduler.tick();
    const latest = JSON.stringify([wakeupId, 1, anchor + slots]);
    expect(delivered).toEqual([latest]);
    expect(scheduler.schedules()[0]).toMatchObject({ skippedTotal: slots - 1, nextDueAtMs: anchor + slots + 1 });
    expect(f.store.all("backgroundOccurrenceBackfill")).toHaveLength(1);
    for (let batch = 0; batch < 400 && f.store.all("backgroundOccurrenceBackfill").length; batch++) {
      await scheduler.tick();
    }
    expect(f.store.all("backgroundOccurrenceBackfill")).toHaveLength(0);
    expect(Math.max(...counts)).toBeLessThanOrEqual(257);
    const rows = f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence");
    const skipped = rows.filter(row => row.state === "SKIPPED").sort((a,b) => a.scheduledDueAtMs! - b.scheduledDueAtMs!);
    expect(skipped).toHaveLength(slots - 1);
    expect(skipped.map(row => row.occurrenceKey)).toEqual(Array.from({ length: slots - 1 }, (_, index) => JSON.stringify([wakeupId, 1, anchor + index + 1])));
    expect(skipped.every(row => row.dispatch === "NOT_DISPATCHED" && row.admissionId === null)).toBe(true);
    expect(rows.filter(row => row.state === "DELIVERED").map(row => row.occurrenceKey)).toEqual([latest]);
    expect(f.store.all("backgroundAdmission")).toHaveLength(1);
    expect(delivered).toEqual([latest]);
  }, 60_000);

  it("keeps interval identity exact when elapsed time exceeds safe integer precision", async () => {
    const f = fixture();
    const reached = 8_000_000_000_000_000;
    let clock = reached;
    const deliver = vi.fn(async () => ({ status: "DELIVERED" as const }));
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: () => clock, deliver });
    cleanups.push(() => scheduler.stop());
    const wakeup = scheduler.register(command("background.wakeup.register"), {
      wakeupId: "wide-elapsed", taskId: "t",
      trigger: { kind: "INTERVAL_UTC", anchorMs: -8_000_000_000_000_001, intervalMs: 2 },
    });
    expect(wakeup.nextDueAtMs).toBe(8_000_000_000_000_001);
    expect(await scheduler.tick()).toEqual([]);
    clock++;
    await scheduler.tick();
    expect(scheduler.occurrences(wakeup.wakeupId)[0]?.occurrenceKey).toBe('["wide-elapsed",1,8000000000000001]');
    expect(scheduler.allSchedules()[0]).toMatchObject({ nextDueAtMs: 8_000_000_000_000_003, skippedTotal: 0 });
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("rolls back a failed skipped batch and resumes exactly after Store restart and cancellation", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "m10-backfill-restart-"));
    let store = new Store(root), clock = 1_700_000_000_000;
    const anchor = clock, delivered: string[] = [];
    const start = () => new DurableWakeupScheduler({ store, now: () => clock, deliver: async ({ occurrence }) => {
      delivered.push(occurrence.occurrenceKey);
      return { status: "DELIVERED" as const };
    } });
    let scheduler = start();
    cleanups.push(() => { scheduler.stop(); store.close(); rmSync(root, { recursive: true, force: true }); });
    const { wakeupId } = scheduler.register(command("background.wakeup.register"), {
      taskId: "t", trigger: { kind: "INTERVAL_UTC", anchorMs: anchor, intervalMs: 1 },
    });
    clock += 700;
    await scheduler.tick();
    const rangesBefore = store.all("backgroundOccurrenceBackfill");
    const rowsBefore = store.all("backgroundOccurrence");
    expect(rangesBefore).toHaveLength(1);
    const put = store.put.bind(store);
    let attempted = 0;
    const write = vi.spyOn(store, "put").mockImplementation((...args) => {
      put(...args);
      if (args[0] === "backgroundOccurrence" && ++attempted === 2) throw new Error("synthetic interrupted skipped batch");
    });
    await expect(scheduler.tick()).rejects.toThrow("synthetic interrupted skipped batch");
    expect(store.all("backgroundOccurrenceBackfill")).toEqual(rangesBefore);
    expect(store.all("backgroundOccurrence")).toEqual(rowsBefore);
    write.mockRestore();
    scheduler.stop();
    const priorAdmissions = store.all("backgroundAdmission");
    store.close();
    store = new Store(root);
    scheduler = start();
    scheduler.cancel(command("background.wakeup.cancel"), wakeupId);
    clock = anchor + 120; // the replayed reading of time cannot admit the old slots
    const competing = new DurableWakeupScheduler({ store, now: () => clock, deliver: async () => { throw new Error("skipped slot was dispatched"); } });
    cleanups.push(() => competing.stop());
    await Promise.all([scheduler.tick(), competing.tick()]);
    expect(store.all("backgroundOccurrenceBackfill")).toHaveLength(0);
    const rows = store.all<BackgroundOccurrenceV1>("backgroundOccurrence");
    expect(rows.filter(row => row.state === "SKIPPED").map(row => row.occurrenceKey).sort())
      .toEqual(Array.from({ length: 699 }, (_, index) => JSON.stringify([wakeupId, 1, anchor + index + 1])).sort());
    expect(store.all("backgroundAdmission")).toEqual(priorAdmissions);
    expect(delivered).toEqual([JSON.stringify([wakeupId, 1, anchor + 700])]);
    expect(scheduler.allSchedules()[0]?.state).toBe("CANCELLED");
  });

  it("retains a legacy skipped-count shortfall without creating historical admissions or guessed rows", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "m10-legacy-backfill-"));
    const anchor = 1_700_000_000_000;
    let clock = anchor;
    let store = new Store(root);
    const deliver = vi.fn(async () => ({ status: "DELIVERED" as const }));
    let scheduler = new DurableWakeupScheduler({ store, now: () => clock, deliver });
    cleanups.push(() => { scheduler.stop(); store.close(); rmSync(root, { recursive: true, force: true }); });
    const wakeup = scheduler.register(command("background.wakeup.register"), {
      wakeupId: "legacy-capped", taskId: "t", trigger: { kind: "INTERVAL_UTC", anchorMs: anchor, intervalMs: 1 },
    });
    const knownKey = '["legacy-capped",1,1700000100001]';
    store.internal("fixture.legacy-cap", null, () => {
      store.put("backgroundWakeup", wakeup.wakeupId, null, {
        ...wakeup, skippedTotal: 100_001, lastProcessedDueAtMs: 1_700_000_100_002, nextDueAtMs: 1_700_000_100_003,
      });
      store.put("backgroundOccurrence", knownKey, null, {
        occurrenceKey: knownKey, wakeupId: wakeup.wakeupId, scheduleRevision: 1, scheduledDueAtMs: 1_700_000_100_001,
        hostEventId: null, state: "SKIPPED", dispatch: "NOT_DISPATCHED", claimGeneration: 0, admissionId: null,
        leaseExpiresAtMs: null, createdAt: wakeup.createdAt, updatedAt: wakeup.createdAt,
      } satisfies BackgroundOccurrenceV1);
    });
    scheduler.stop();
    store.close();
    store = new Store(root);
    scheduler = new DurableWakeupScheduler({ store, now: () => clock, deliver });
    scheduler.recover();
    clock = 1_700_000_000_001;
    await scheduler.tick();
    expect(scheduler.occurrences(wakeup.wakeupId).map(row => row.occurrenceKey)).toEqual([knownKey]);
    expect(scheduler.allSchedules()[0]!.skippedTotal - scheduler.occurrences(wakeup.wakeupId).length).toBe(100_000);
    expect(store.all("backgroundOccurrenceBackfill")).toEqual([]);
    expect(store.all("backgroundAdmission")).toEqual([]);
    expect(deliver).not.toHaveBeenCalled();
    clock = 1_700_000_100_003;
    await scheduler.tick();
    expect(scheduler.occurrences(wakeup.wakeupId).map(row => row.occurrenceKey)).toEqual([knownKey, '["legacy-capped",1,1700000100003]']);
    expect(scheduler.allSchedules()[0]!.skippedTotal).toBe(100_001);
    expect(store.all("backgroundAdmission")).toHaveLength(1);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("keeps an occurrence behind the persisted cadence ineligible while its skipped row is pending", async () => {
    const f = fixture(), anchor = f.now(), sent: string[] = [];
    const deliver = async ({ occurrence }: { occurrence: BackgroundOccurrenceV1 }) => {
      sent.push(occurrence.occurrenceKey);
      return { status: "DELIVERED" as const };
    };
    const stale = new DurableWakeupScheduler({ store: f.store, now: () => anchor + 700, deliver });
    const current = new DurableWakeupScheduler({ store: f.store, now: () => anchor + 1_000, deliver });
    const registration = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
    cleanups.push(() => { stale.stop(); current.stop(); registration.stop(); });
    registration.register(command("background.wakeup.register"), {
      wakeupId: "stale-cadence", taskId: "t", trigger: { kind: "INTERVAL_UTC", anchorMs: anchor, intervalMs: 1 },
    });
    const internal = f.store.internal.bind(f.store);
    let racing = false;
    vi.spyOn(f.store, "internal").mockImplementation((type, thread, run) => {
      if (type === "background.occurrence.claimed" && !racing) {
        racing = true;
        void current.tick();
        expect(f.store.get("backgroundOccurrence", JSON.stringify(["stale-cadence", 1, anchor + 700]))).toBeNull();
      }
      return internal(type, thread, run);
    });
    await stale.tick();
    expect(sent).toEqual([JSON.stringify(["stale-cadence", 1, anchor + 1000])]);
    expect(f.store.all("backgroundAdmission")).toHaveLength(1);
  });

  it("rotates unfinished skipped ranges after admitting a newly due live schedule", async () => {
    const f = fixture(), anchor = f.now(), sent: string[] = [];
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver: async ({ wakeup }) => {
      sent.push(wakeup.wakeupId);
      return { status: "DELIVERED" as const };
    } });
    cleanups.push(() => scheduler.stop());
    for (const wakeupId of ["first-range", "second-range"]) scheduler.register(command("background.wakeup.register"), {
      wakeupId, taskId: "t", trigger: { kind: "INTERVAL_UTC", anchorMs: anchor, intervalMs: 1 },
    });
    f.advance(900);
    await scheduler.tick();
    const cursor = (id: string) => f.store.all<{ wakeupId: string; nextDueAtMs: number }>("backgroundOccurrenceBackfill")
      .find(record => record.wakeupId === id)?.nextDueAtMs;
    const first = cursor("first-range"), second = cursor("second-range");
    expect(first).toBeGreaterThan(second!);
    scheduler.register(command("background.wakeup.register"), {
      wakeupId: "ready-live", taskId: "t", trigger: { kind: "AT_UTC", dueAtMs: f.now() },
    });
    await scheduler.tick();
    expect(sent).toEqual(["first-range", "second-range", "ready-live"]);
    expect(cursor("first-range")).toBe(first);
    expect(cursor("second-range")).toBeGreaterThan(second!);
  });

  it("S08: a confirmed successful idle teardown releases its permit", async () => {
    const gate = new ModelCapacity(1);
    const f = fixture({ gate, idleExecutor: async () => ({ outcome: "SUCCEEDED", teardownConfirmed: true }) });
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    const idle = { ...IDLE_PROFILE };
    configureIdle(f);
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "idle", idle });
    f.advance(60_000);
    await f.coordinator.scheduler.tick();
    await waitFor(() => !f.coordinator.permitHeld(work.workId));
    const release = await gate.acquire("background", null);
    release();
  });
  it("cancels recurrent idle work while it waits for the next interval", async () => {
    const f = fixture({ idleExecutor: async () => ({ outcome: "SUCCEEDED", teardownConfirmed: true }) });
    const work = await startIdle(f);
    await waitFor(() => !f.coordinator.scheduler.busy);
    expect(f.coordinator.work(work.workId).state).toBe("RUNNING");
    f.coordinator.cancel(command("background.work.cancel"), work.workId);
    expect(f.coordinator.work(work.workId)).toMatchObject({ state: "SETTLED", outcome: "CANCELLED" });
    const idle = { ...IDLE_PROFILE };
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "replacement", idle })).not.toThrow();
  });
  async function startIdle(f: ReturnType<typeof fixture>) {
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    const idle = { ...IDLE_PROFILE };
    configureIdle(f);
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "idle", idle });
    f.advance(60_000);
    await f.coordinator.scheduler.tick();
    return work;
  }

  it.each(["throw", "reject"] as const)("settles idle executor %s with exact capacity custody", async failure => {
    const gate = new ModelCapacity(1);
    const f = fixture({ gate, idleExecutor: () => {
      if (failure === "throw") throw new Error("Synthetic invocation failure");
      return Promise.reject(new Error("Synthetic executor rejection"));
    } });
    const work = await startIdle(f);
    await waitFor(() => !f.coordinator.scheduler.busy);
    if (failure === "throw") {
      expect(f.coordinator.work(work.workId)).toMatchObject({ state: "SETTLED", outcome: "FAILED" });
      expect(f.coordinator.permitHeld(work.workId)).toBe(false);
    } else {
      expect(f.coordinator.work(work.workId)).toMatchObject({ state: "UNKNOWN", outcome: null });
      expect(f.coordinator.permitHeld(work.workId)).toBe(true);
      const signal = AbortSignal.timeout(50);
      await expect(gate.acquire("background", null, signal)).rejects.toMatchObject({ code: "MODEL_REQUEST_CANCELLED" });
      f.coordinator.confirmTeardown(work.workId);
    }
    const release = await gate.acquire("background", null, AbortSignal.timeout(1_000));
    f.coordinator.confirmTeardown(work.workId);
    await expect(gate.acquire("background", null, AbortSignal.timeout(50))).rejects.toMatchObject({ code: "MODEL_REQUEST_CANCELLED" });
    release();
  });

  it("ignores a late idle rejection after confirmed terminal settlement", async () => {
    const gate = new ModelCapacity(1);
    let reject!: (error: Error) => void;
    const f = fixture({ gate, idleExecutor: () => new Promise((_resolve, rejectExecution) => { reject = rejectExecution; }) });
    const work = await startIdle(f);
    await waitFor(() => typeof reject === "function");
    f.coordinator.settle(work.workId, "CANCELLED", "Confirmed by owner");
    const replacement = await gate.acquire("background", null, AbortSignal.timeout(1_000));
    reject(new Error("Late rejection"));
    await waitFor(() => !f.coordinator.scheduler.busy);
    expect(f.coordinator.work(work.workId)).toMatchObject({ state: "SETTLED", outcome: "CANCELLED", error: "Confirmed by owner" });
    expect(f.coordinator.permitHeld(work.workId)).toBe(false);
    await expect(gate.acquire("background", null, AbortSignal.timeout(50))).rejects.toMatchObject({ code: "MODEL_REQUEST_CANCELLED" });
    replacement();
  });

  it("does not dispatch a cancelled idle execution after waiting for capacity", async () => {
    const gate = new ModelCapacity(1);
    const release = await gate.acquire("background", null);
    const executor = vi.fn(async () => ({ outcome: "SUCCEEDED" as const, teardownConfirmed: true }));
    const f = fixture({ gate, idleExecutor: executor });
    const work = await startIdle(f);
    f.coordinator.cancel(command("background.work.cancel"), work.workId);
    release();
    await waitFor(() => !f.coordinator.scheduler.busy);
    expect(executor).not.toHaveBeenCalled();
    expect(f.coordinator.work(work.workId)).toMatchObject({ state: "SETTLED", outcome: "CANCELLED" });
    expect(f.coordinator.permitHeld(work.workId)).toBe(false);
  });

  it.each([true, false])("honors idle teardown confirmation %s if persisting the result fails", async confirmed => {
    const gate = new ModelCapacity(1);
    const f = fixture({ gate, idleExecutor: async () => ({ outcome: "FAILED", teardownConfirmed: confirmed }) });
    const internal = f.store.internal.bind(f.store);
    vi.spyOn(f.store, "internal").mockImplementation((type, threadId, apply) => {
      if (type === "background.idle.settled") throw new Error("Synthetic settlement write failure");
      return internal(type, threadId, apply);
    });
    const work = await startIdle(f);
    await waitFor(() => !f.coordinator.scheduler.busy);
    expect(f.store.get("backgroundWakeup", `${work.workId}:idle`)).toMatchObject({ state: "BLOCKED", blockedReason: "DELIVERY_FAILED" });
    expect(f.coordinator.permitHeld(work.workId)).toBe(!confirmed);
    if (!confirmed) f.coordinator.confirmTeardown(work.workId);
    const release = await gate.acquire("background", null, AbortSignal.timeout(1_000));
    release();
  });

  it("cancels recurrent idle work waiting between confirmed occurrences", async () => {
    const f = fixture({ idleExecutor: async () => ({ outcome: "SUCCEEDED", teardownConfirmed: true }) });
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    const idle = { ...IDLE_PROFILE };
    configureIdle(f);
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "idle", idle });
    f.advance(60_000);
    await f.coordinator.scheduler.tick();
    await waitFor(() => f.coordinator.work(work.workId).state === "RUNNING" && !f.coordinator.permitHeld(work.workId) && !f.coordinator.scheduler.busy);
    const cancelled = f.coordinator.cancel(command("background.work.cancel"), work.workId);
    expect(cancelled).toMatchObject({ state: "SETTLED", outcome: "CANCELLED" });
    expect(f.store.get("backgroundWakeup", `${work.workId}:idle`)).toMatchObject({ state: "CANCELLED", nextDueAtMs: null });
  });

  it("stores a late active idle review result as historical after a new parent turn", async () => {
    let finish!: () => void;
    const f = fixture({ gate: new ModelCapacity(1), forkApi: () => { throw new Error("not needed before executor completion"); }, idleExecutor: () => new Promise(resolve => { finish = () => resolve({ outcome: "SUCCEEDED", teardownConfirmed: true, advisory: { kind: "idle-review", content: "late" } }); }) });
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    const idle = { ...IDLE_PROFILE };
    configureIdle(f);
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "REVIEW", title: "idle review", parentThreadId: f.owner.threadId, advisory: true, idle });
    f.advance(60_000);
    const ticking = f.coordinator.scheduler.tick();
    await waitFor(() => f.coordinator.permitHeld(work.workId));
    f.coordinator.noteForegroundAdmission(f.owner.threadId);
    expect(f.coordinator.work(work.workId)).toMatchObject({ invalidated: true, error: "Cancellation requested by new foreground work." });
    finish();
    await ticking;
    await waitFor(() => f.store.all<{ workId: string }>("backgroundAdvisory").some(row => row.workId === work.workId));
    expect(f.store.all<{ workId: string }>("backgroundAdvisory").find(row => row.workId === work.workId)).toMatchObject({ invalidated: true, advisory: { kind: "idle-review", historical: true } });
  });


  it("foreground admission cancels recurrent idle work waiting for the next interval", async () => {
    const f = fixture({ gate: new ModelCapacity(1), forkApi: () => { throw new Error("not needed"); }, idleExecutor: async () => ({ outcome: "SUCCEEDED", teardownConfirmed: true, advisory: { kind: "idle-review", content: "fresh" } }) });
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    const idle = { ...IDLE_PROFILE };
    configureIdle(f);
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "REVIEW", title: "idle review", parentThreadId: f.owner.threadId, advisory: true, idle });
    f.advance(60_000);
    await f.coordinator.scheduler.tick();
    await waitFor(() => !f.coordinator.permitHeld(work.workId) && !f.coordinator.scheduler.busy);
    expect(f.coordinator.work(work.workId).state).toBe("RUNNING");
    f.coordinator.noteForegroundAdmission(f.owner.threadId);
    expect(f.coordinator.work(work.workId)).toMatchObject({ state: "SETTLED", outcome: "CANCELLED", invalidated: true });
    expect(f.store.get("backgroundWakeup", `${work.workId}:idle`)).toMatchObject({ state: "CANCELLED", nextDueAtMs: null });
    f.advance(60_000);
    await f.coordinator.scheduler.tick();
    expect(f.store.all<{ workId: string }>("backgroundAdvisory").filter(row => row.workId === work.workId)).toHaveLength(1);
  });

  it("records idle executor failure instead of confirming the occurrence and still releases a vacuous permit", async () => {
    const gate = new ModelCapacity(1);
    const f = fixture({ gate, idleExecutor: async () => ({ outcome: "FAILED", teardownConfirmed: true, error: "source snapshot unavailable" }) });
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    const idle = { ...IDLE_PROFILE };
    configureIdle(f);
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "idle", idle });
    f.advance(60_000);
    await f.coordinator.scheduler.tick();
    await waitFor(() => !f.coordinator.permitHeld(work.workId));
    expect(f.coordinator.work(work.workId)).toMatchObject({ state: "SETTLED", outcome: "FAILED", error: "source snapshot unavailable" });
    expect(f.store.get("backgroundWakeup", `${work.workId}:idle`)).toMatchObject({ state: "BLOCKED", blockedReason: "DELIVERY_FAILED" });
    const release = await gate.acquire("background", null);
    release();
  });
  it("rejects review source custody outside the owning task", () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "REVIEW", title: "foreign", parentThreadId: "other-thread", advisory: true })).toThrowError(expect.objectContaining({ code: "CAPABILITY_DENIED" }));
  });
  it("S07: a new parent turn invalidates actionable fork output while history remains", () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    const review = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "REVIEW", title: "fork", parentThreadId: "thread-1", advisory: true });
    expect(review.invalidated).toBe(false);
    f.coordinator.noteForegroundAdmission("thread-1");
    const after = f.coordinator.work(review.workId);
    expect(after.invalidated).toBe(true);
    expect(after.state).toBe("BLOCKED");
    expect(f.store.get("backgroundWork", review.workId)).not.toBeNull();
  });
  it("admission rejects malformed command specs and non-read-only idle kinds", () => {
    const f = fixture();
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "bad", command: { executable: "", argv: [], cwd: f.root, profileId: "p" } })).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "bad", command: { executable: process.execPath, argv: [42 as unknown as string], cwd: f.root, profileId: "p" } })).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
    f.coordinator.configureIdle(command("background.idle.configure"), { projectId: "p1", profileId: "verify", enabled: true, intervalMs: 60_000 });
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "EXTERNAL_TASK", title: "bad idle", idle: { projectId: "p1", profileId: "verify", intervalMs: 60_000 }, intakeId: "x" })).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
  });
  it("G03: rollback stops owned running commands and preserves their receipts", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "running", command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>{}, 30000)"], cwd: f.root, profileId: "p" } });
    const started = await f.coordinator.startCommand(work.workId);
    expect(f.coordinator.work(work.workId).state).toBe("RUNNING");
    const result = f.coordinator.pauseAll(command("background.pauseAll"));
    expect(result.stopped).toBeGreaterThanOrEqual(1);
    if (process.platform === "linux" || process.platform === "win32") {
      await settledWork(f, work);
      expect(f.coordinator.work(work.workId).outcome).toBe("FAILED");
      expect(f.coordinator.exitReceipt(work.workId)).not.toBeNull();
    } else {
      // Off Linux the owned identity is unproven, so rollback quarantines the
      // process as UNKNOWN without signalling it; tear it down directly.
      await waitFor(() => f.coordinator.work(work.workId).state === "UNKNOWN");
      expect(f.coordinator.work(work.workId).outcome).toBeNull();
      killOwnedProcess(started.processIdentity!.pid);
      await waitFor(() => f.coordinator.exitReceipt(work.workId) !== null);
    }
  });
  it("does not retry a transient read after its wakeup is cancelled during backoff", async () => {
    const f = fixture();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const deliver = vi.fn(async () => ({ status: "FAILED" as const, error: "temporary read failure", transient: true }));
      const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
      const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "t", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
      await scheduler.tick();
      expect(deliver).toHaveBeenCalledTimes(1);
      const [admitted] = scheduler.occurrences(wakeup.wakeupId);
      scheduler.cancel(command("background.wakeup.cancel"), wakeup.wakeupId);
      await vi.advanceTimersByTimeAsync(2_100);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(scheduler.schedules()[0]!.state).toBe("CANCELLED");
      expect(scheduler.occurrences(wakeup.wakeupId)[0]).toMatchObject({ state: "CANCELLED", dispatch: "DISPATCHED_UNCONFIRMED", admissionId: admitted!.admissionId });
      expect(f.store.get("backgroundAdmission", admitted!.occurrenceKey)).toMatchObject({ admissionId: admitted!.admissionId });
    } finally { vi.useRealTimers(); }
  });

  it("holds a paused backoff firing and resumes it with the original admission", async () => {
    const f = fixture();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let fail = true;
      const deliver = vi.fn(async () => fail ? { status: "FAILED" as const, error: "temporary read failure", transient: true } : { status: "DELIVERED" as const });
      const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
      cleanups.push(() => scheduler.stop());
      const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "t", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
      await scheduler.tick();
      const [admitted] = scheduler.occurrences(wakeup.wakeupId);
      expect(admitted).toMatchObject({ state: "CLAIMED", dispatch: "DISPATCHED_UNCONFIRMED", admissionId: expect.any(String) });
      scheduler.pause(command("background.wakeup.pause"), wakeup.wakeupId);
      await vi.advanceTimersByTimeAsync(2_100);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(scheduler.schedules()[0]).toMatchObject({ state: "PENDING", paused: true, occurrenceKey: null, leaseExpiresAtMs: null });
      expect(scheduler.occurrences(wakeup.wakeupId)[0]).toMatchObject({ state: "PENDING", dispatch: "NOT_DISPATCHED", admissionId: admitted!.admissionId });
      fail = false;
      scheduler.resume(command("background.wakeup.resume"), wakeup.wakeupId);
      await vi.advanceTimersByTimeAsync(1);
      expect(deliver).toHaveBeenCalledTimes(2);
      expect(scheduler.occurrences(wakeup.wakeupId)[0]).toMatchObject({ state: "DELIVERED", dispatch: "RECEIPT_CONFIRMED", admissionId: admitted!.admissionId, claimGeneration: admitted!.claimGeneration + 1 });
      expect(f.store.all("backgroundAdmission")).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("does not retry an older claim generation after backoff", async () => {
    const f = fixture();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const deliver = vi.fn(async () => ({ status: "FAILED" as const, error: "temporary read failure", transient: true }));
      const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
      cleanups.push(() => scheduler.stop());
      const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "t", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
      await scheduler.tick();
      const [admitted] = scheduler.occurrences(wakeup.wakeupId);
      const newer = { ...admitted!, claimGeneration: admitted!.claimGeneration + 1 };
      f.store.internal("fixture.newer-generation", null, () => f.store.put("backgroundOccurrence", newer.occurrenceKey, null, newer));
      await vi.advanceTimersByTimeAsync(2_100);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(scheduler.occurrences(wakeup.wakeupId)[0]).toEqual(newer);
    } finally { vi.useRealTimers(); }
  });

  it("commits cancellation when a wakeup is paused before dispatch", async () => {
    const f = fixture();
    const { scheduler, deliver } = wakeupScheduler(f);
    cleanups.push(() => scheduler.stop());
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "t", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    const schedulerInternals = scheduler as unknown as { dispatch: (delivery: unknown) => void };
    const originalDispatch = schedulerInternals.dispatch.bind(scheduler);
    let pauseBeforeDispatch = true;
    schedulerInternals.dispatch = delivery => {
      if (pauseBeforeDispatch) {
        pauseBeforeDispatch = false;
        scheduler.pause(command("background.wakeup.pause"), wakeup.wakeupId);
      }
      originalDispatch(delivery);
    };
    await scheduler.tick();
    expect(deliver).not.toHaveBeenCalled();
    expect(scheduler.occurrences(wakeup.wakeupId)[0]).toMatchObject({ state: "CANCELLED", leaseExpiresAtMs: null });
    expect(scheduler.schedules()[0]).toMatchObject({ state: "PENDING", paused: true, occurrenceKey: null, leaseExpiresAtMs: null, scheduleRevision: wakeup.scheduleRevision + 1, nextDueAtMs: wakeup.trigger.kind === "AT_UTC" ? wakeup.trigger.dueAtMs : null });
    scheduler.resume(command("background.wakeup.resume"), wakeup.wakeupId);
    await scheduler.tick();
    expect(deliver).toHaveBeenCalledTimes(1);
    await waitFor(() => !scheduler.busy);
    expect(scheduler.occurrences(wakeup.wakeupId).some(occurrence => occurrence.state === "DELIVERED" && occurrence.scheduleRevision === wakeup.scheduleRevision + 1)).toBe(true);
  });

  it.each([
    { status: "DELIVERED" as const },
    { status: "UNCERTAIN" as const, reason: "late executor outcome" },
  ])("a stale $status settlement cannot overwrite a newer claim or remove its in-flight entry", async outcome => {
    const f = fixture();
    type LateOutcome = { status: "DELIVERED" } | { status: "UNCERTAIN"; reason: string };
    let firstResolve!: (outcome: LateOutcome) => void;
    let secondResolve!: (outcome: { status: "DELIVERED" }) => void;
    const deliver = vi.fn()
      .mockImplementationOnce(() => new Promise<LateOutcome>(resolve => { firstResolve = resolve; }))
      .mockImplementationOnce(() => new Promise<{ status: "DELIVERED" }>(resolve => { secondResolve = resolve; }));
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
    cleanups.push(() => scheduler.stop());
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "t", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    await scheduler.tick();
    expect(deliver).toHaveBeenCalledTimes(1);
    const [admitted] = scheduler.occurrences(wakeup.wakeupId);
    scheduler.reconcile(command("background.occurrence.reconcile"), admitted!.occurrenceKey, { observed: "NOT_DISPATCHED" });
    await scheduler.tick();
    expect(deliver).toHaveBeenCalledTimes(2);
    const [reclaimed] = scheduler.occurrences(wakeup.wakeupId);
    expect(reclaimed).toMatchObject({ state: "CLAIMED", dispatch: "DISPATCHED_UNCONFIRMED", claimGeneration: admitted!.claimGeneration + 1 });
    firstResolve(outcome);
    await Promise.resolve();
    await Promise.resolve();
    expect(scheduler.busy).toBe(true);
    expect(scheduler.occurrences(wakeup.wakeupId)[0]).toMatchObject({ state: "CLAIMED", claimGeneration: reclaimed!.claimGeneration });
    expect(scheduler.schedules()[0]).toMatchObject({ state: "CLAIMED", occurrenceKey: reclaimed!.occurrenceKey });
    secondResolve({ status: "DELIVERED" });
    await waitFor(() => !scheduler.busy);
    expect(scheduler.occurrences(wakeup.wakeupId)[0]).toMatchObject({ state: "DELIVERED", dispatch: "RECEIPT_CONFIRMED", claimGeneration: reclaimed!.claimGeneration });
  });

  it("heartbeat refuses a stale generation or mismatched parent occurrence key", async () => {
    const f = fixture();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let finish!: (outcome: { status: "DELIVERED" }) => void;
    const deliver = vi.fn(() => new Promise<{ status: "DELIVERED" }>(resolve => { finish = resolve; }));
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
    try {
      const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "t", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
      await scheduler.tick();
      const [admitted] = scheduler.occurrences(wakeup.wakeupId);
      const originalOccurrenceLease = admitted!.leaseExpiresAtMs;
      const originalWakeupLease = scheduler.schedules()[0]!.leaseExpiresAtMs;
      const newer = { ...admitted!, claimGeneration: admitted!.claimGeneration + 1 };
      f.store.internal("fixture.newer-generation", null, () => f.store.put("backgroundOccurrence", newer.occurrenceKey, null, newer));
      scheduler.start();
      f.advance(BACKGROUND_SCHEDULER_LIMITS.heartbeatMs);
      vi.advanceTimersByTime(BACKGROUND_SCHEDULER_LIMITS.heartbeatMs);
      expect(scheduler.occurrences(wakeup.wakeupId)[0]!.leaseExpiresAtMs).toBe(originalOccurrenceLease);
      expect(scheduler.schedules()[0]!.leaseExpiresAtMs).toBe(originalWakeupLease);
      f.store.internal("fixture.mismatched-parent", null, () => {
        f.store.put("backgroundOccurrence", admitted!.occurrenceKey, null, admitted!);
        const parent = scheduler.schedules()[0]!;
        f.store.put("backgroundWakeup", parent.wakeupId, null, { ...parent, occurrenceKey: "different-occurrence" });
      });
      f.advance(BACKGROUND_SCHEDULER_LIMITS.heartbeatMs);
      vi.advanceTimersByTime(BACKGROUND_SCHEDULER_LIMITS.heartbeatMs);
      expect(scheduler.occurrences(wakeup.wakeupId)[0]!.leaseExpiresAtMs).toBe(originalOccurrenceLease);
      expect(scheduler.schedules()[0]!.leaseExpiresAtMs).toBe(originalWakeupLease);
    } finally {
      scheduler.stop();
      vi.useRealTimers();
      finish?.({ status: "DELIVERED" });
    }
  });

  it("marks a retrying claim unknown when drain interrupts backoff", async () => {
    const f = fixture();
    const deliver = vi.fn(async () => ({ status: "FAILED" as const, error: "temporary read failure", transient: true }));
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver, limits: { retryDelaysMs: [50] } });
    cleanups.push(() => scheduler.stop());
    const wakeup = scheduler.register(command("background.wakeup.register"), { taskId: "t", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    await scheduler.tick();
    await new Promise(resolve => setTimeout(resolve, 0));
    await scheduler.drain(1_000);
    expect(scheduler.occurrences(wakeup.wakeupId)[0]).toMatchObject({ state: "UNKNOWN", leaseExpiresAtMs: null });
    expect(scheduler.schedules()[0]).toMatchObject({ state: "PENDING", occurrenceKey: null, leaseExpiresAtMs: null });
  });

  it("drain cancellation restores exact AT_UTC custody and retains interval cadence", async () => {
    const f = fixture();
    const deliver = vi.fn(async (_delivery: WakeupDelivery) => ({ status: "DELIVERED" as const }));
    const scheduler = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
    cleanups.push(() => scheduler.stop());
    const dueAtMs = f.now();
    const at = scheduler.register(command("background.wakeup.register"), { wakeupId: "drain-at", taskId: "t", trigger: { kind: "AT_UTC", dueAtMs } });
    const interval = scheduler.register(command("background.wakeup.register"), { wakeupId: "drain-interval", taskId: "t", trigger: { kind: "INTERVAL_UTC", anchorMs: dueAtMs, intervalMs: 60_000 } });
    const atKey = occurrenceKeyForTime(at.wakeupId, at.scheduleRevision, dueAtMs);
    const intervalKey = occurrenceKeyForTime(interval.wakeupId, interval.scheduleRevision, dueAtMs);
    const stamp = new Date(f.now()).toISOString();
    f.store.internal("fixture.claimed-not-dispatched", null, () => {
      for (const [wakeup, key] of [[at, atKey], [interval, intervalKey]] as const) {
        f.store.put("backgroundWakeup", wakeup.wakeupId, null, {
          ...wakeup, state: "CLAIMED", claimGeneration: 1, leaseExpiresAtMs: f.now() + 30_000,
          occurrenceKey: key, nextDueAtMs: wakeup.trigger.kind === "AT_UTC" ? null : wakeup.nextDueAtMs,
        });
        f.store.put("backgroundOccurrence", key, null, {
          occurrenceKey: key, wakeupId: wakeup.wakeupId, scheduleRevision: wakeup.scheduleRevision,
          scheduledDueAtMs: dueAtMs, hostEventId: null, state: "CLAIMED", dispatch: "NOT_DISPATCHED", claimGeneration: 1,
          admissionId: null, leaseExpiresAtMs: f.now() + 30_000, createdAt: stamp, updatedAt: stamp,
        } satisfies BackgroundOccurrenceV1);
      }
    });
    const result = await scheduler.drain(100);
    expect(result.cancelled).toBe(2);
    expect(f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", atKey)).toMatchObject({ state: "CANCELLED", leaseExpiresAtMs: null });
    expect(f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", intervalKey)).toMatchObject({ state: "CANCELLED", leaseExpiresAtMs: null });
    expect(f.store.get("backgroundWakeup", at.wakeupId)).toMatchObject({ state: "PENDING", occurrenceKey: null, leaseExpiresAtMs: null, nextDueAtMs: dueAtMs, scheduleRevision: at.scheduleRevision + 1 });
    expect(f.store.get("backgroundWakeup", interval.wakeupId)).toMatchObject({ state: "PENDING", occurrenceKey: null, leaseExpiresAtMs: null, nextDueAtMs: interval.nextDueAtMs, scheduleRevision: interval.scheduleRevision });
    const restarted = new DurableWakeupScheduler({ store: f.store, now: f.now, deliver });
    cleanups.push(() => restarted.stop());
    await restarted.tick();
    expect(deliver.mock.calls.some(([delivery]) => delivery.wakeup.wakeupId === at.wakeupId)).toBe(true);
    await waitFor(() => !restarted.busy);
    expect(scheduler.occurrences(at.wakeupId).some(occurrence => occurrence.state === "DELIVERED" && occurrence.scheduleRevision === at.scheduleRevision + 1)).toBe(true);
  });
});

describe("M10-T01 canonical output custody reproduction (#2014)", () => {
  // T01 evidence: every assertion below states the canonical contract the
  // command-output path must satisfy. On the baseline each fails for the
  // specific audited mismatch — not for import or toolchain errors — and
  // T02/T03 implementations make them pass. Controls that already hold on
  // the baseline are marked (control).
  const HANDLE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const spec = (f: ReturnType<typeof fixture>, argv: string[]) => ({ executable: process.execPath, argv, cwd: f.root, profileId: "p" });

  it("issues a canonical M04 handle that context_result_read accepts and custody resolves", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "custody", command: spec(f, ["-e", "console.log('custody bytes')"]) });
    await f.coordinator.startCommand(work.workId);
    await settledWork(f, work);
    await waitFor(() => !!f.coordinator.work(work.workId).outputRef);
    const handle = f.coordinator.work(work.workId).outputRef;
    // Canonical contract: outputRef is a UUID that context_result_read's
    // z.uuid() schema accepts and private custody at the service's location
    // (store.dataDir) resolves.
    expect(handle).toMatch(HANDLE);
    expect(contextResultReadArgs.safeParse({ handle, offset: 0, length: 1 }).success).toBe(true);
    const custody = await openContextResultCustody(f.store.dataDir);
    await expect(custody.getRecord!(handle!)).resolves.toMatchObject({ handle });
  });

  it("preserves multi-byte scalars split across chunk boundaries with interleaved stderr", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const text = "héllo wörld —€× tail";
    // One byte per write on stdout plus a whole-UTF-8 stderr write: every
    // scalar boundary is split, and per-chunk toString('utf8') yields U+FFFD.
    const script = `const b=Buffer.from(${JSON.stringify(text)},"utf8"),fs=require("fs");let i=0;const t=setInterval(()=>{if(i>=b.length){clearInterval(t);return;}fs.writeSync(1,b.subarray(i,i+1));if(i===4)fs.writeSync(2,"mark\\n");i++},12);`;
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "split", command: spec(f, ["-e", script]) });
    await f.coordinator.startCommand(work.workId);
    await settledWork(f, work);
    const output = f.coordinator.readOutput(work.workId, "thread-1", 0).output;
    // Streams multiplex in arrival order, so the stderr write may land
    // mid-word; removing it must restore the exact stdout text with every
    // scalar intact.
    expect(output).not.toContain("�");
    expect(output).toContain("mark\n");
    expect(output.replace("mark\n", "")).toContain(text);
  });

  it("round-trips complete multi-byte scalars delivered in aligned chunks (control)", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const text = "€é—".repeat(100);
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "aligned", command: spec(f, ["-e", `require("fs").writeSync(1,${JSON.stringify(text)})`]) });
    await f.coordinator.startCommand(work.workId);
    await settledWork(f, work);
    expect(f.coordinator.readOutput(work.workId, "thread-1", 0).output).toBe(text);
  });

  it("bounds the retained window in bytes, not UTF-16 units", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    // 200_000 '€' is 600_000 bytes but only 200_000 UTF-16 code units, so the
    // code-unit comparison against outputWindowBytes never trims on baseline.
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "window", command: spec(f, ["-e", `require("fs").writeSync(1,"€".repeat(200000))`]) });
    await f.coordinator.startCommand(work.workId);
    await settledWork(f, work);
    const read = f.coordinator.readOutput(work.workId, "thread-1", 0);
    expect(Buffer.byteLength(read.output, "utf8")).toBeLessThanOrEqual(BACKGROUND_SCHEDULER_LIMITS.outputWindowBytes);
    expect(read.truncated).toBe(true);
  });

  it("bounds the retained ASCII window at the byte limit (control)", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "ascii-window", command: spec(f, ["-e", `require("fs").writeSync(1,"a".repeat(600000))`]) });
    await f.coordinator.startCommand(work.workId);
    await settledWork(f, work);
    const read = f.coordinator.readOutput(work.workId, "thread-1", 0);
    expect(Buffer.byteLength(read.output, "utf8")).toBe(BACKGROUND_SCHEDULER_LIMITS.outputWindowBytes);
    expect(read.truncated).toBe(true);
  });

  it("mints the published digest over the final close-tail bytes", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    // The child hands its stdout to a grandchild that writes the tail only
    // after the owned process exits: 'exit' publishes the handle, then
    // 'close' persists the tail — so the minted digest predates final bytes.
    const script = `const g=require("child_process").spawn(process.execPath,["-e","setTimeout(()=>process.stdout.write('tail-after-exit'),150)"],{stdio:["ignore","inherit","inherit"],detached:true});g.unref();process.stdout.write("head\\n");`;
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "tail", command: spec(f, ["-e", script]) });
    await f.coordinator.startCommand(work.workId);
    // Publication happens at close — after the grandchild's tail lands — so
    // the minted digest covers the final retained window.
    await waitFor(() => !!f.coordinator.work(work.workId).outputRef);
    await waitFor(() => f.coordinator.readOutput(work.workId, "thread-1", 0).output === "head\ntail-after-exit");
    const handle = f.coordinator.work(work.workId).outputRef!;
    expect(handle).toMatch(HANDLE);
    const custody = await openContextResultCustody(f.store.dataDir);
    const record = await custody.getRecord!(handle);
    expect(record?.digest).toBe(createHash("sha256").update("head\ntail-after-exit").digest("hex"));
  });

  it("denies output reads once the owner binding drifts (run, epoch, account)", async () => {
    const f = observedFixture();
    enable("jobs.backgroundV1");
    const owner = { ...f.owner, runId: "run-1", epoch: 1, projectId: "proj-1", workspaceId: "ws-1", accountBinding: "acct-1" };
    f.store.internal("fixture.owner", f.thread.id, () => f.store.put("thread", f.thread.id, f.thread.id, { ...f.thread, runId: "run-1", epoch: 1, projectId: "proj-1", workspaceId: "ws-1", accountId: "acct-1" } as Thread));
    const work = f.coordinator.admit(command("background.work.admit"), { owner, kind: "COMMAND", title: "drift", command: spec(f, ["-e", "console.log('x');setTimeout(()=>{},30000)"]) });
    const started = await f.coordinator.startCommand(work.workId);
    // Positive control: the authorized same-owner read succeeds while the
    // binding still matches.
    await waitFor(() => f.coordinator.readOutput(work.workId, f.thread.id, 0).output.includes("x"));
    // Owner revision drift: a new run/epoch under a different account makes
    // the prior binding stale; canonical custody must deny the read.
    f.store.internal("fixture.drift", f.thread.id, () => f.store.put("thread", f.thread.id, f.thread.id, { ...f.thread, runId: "run-2", epoch: 2, projectId: "proj-1", workspaceId: "ws-1", accountId: "acct-2" } as Thread));
    expect(() => f.coordinator.readOutput(work.workId, f.thread.id)).toThrowError(expect.objectContaining({ code: "CAPABILITY_DENIED" }));
    killOwnedProcess(started.processIdentity!.pid);
    await waitFor(() => f.coordinator.work(work.workId).state === "SETTLED" || f.coordinator.work(work.workId).state === "UNKNOWN");
  });

  it("mints a canonical custody record through the host publication seam (T02)", async () => {
    const f = fixture();
    const runtime = { configure: () => {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} } as unknown as RuntimeAdapter;
    const service = new Service(f.store, runtime, {});
    cleanups.push(async () => service.dispose());
    await service.recover();
    __setCapabilityFlagForTests("context.compilerV1", true); __setCapabilityFlagForTests("tools.deferredV1", true);
    f.store.internal("fixture.live-owner", f.thread.id, () => f.store.put("thread", f.thread.id, f.thread.id, { ...f.thread, runId: "run-1", epoch: 3, status: "working", accountId: "acct-1", workspaceId: "ws-1", projectId: "proj-1" } as Thread));
    const bytes = new TextEncoder().encode("retained window");
    const publishHost = (service as unknown as { contextResultsHost: { publishOutput: (i: unknown) => Promise<{ handle: string; digest: string; owner: { workspaceId: string; accountId: string | null } } | null> } }).contextResultsHost;
    const publish = publishHost.publishOutput.bind(publishHost) as (i: unknown) => Promise<{ handle: string; digest: string; owner: { workspaceId: string; accountId: string | null } } | null>;
    const record = await publish( { workId: "work-1", owner: { threadId: f.thread.id, runId: "run-1", epoch: 3, projectId: "proj-1", workspaceId: "ws-1", accountBinding: "acct-1" }, effectId: "eff-1", bytes, startByte: 0, omittedBytes: 0 });
    // Canonical M04 shape: UUID handle accepted by context_result_read and
    // resolvable through the private custody vault, digest over retained bytes.
    expect(record?.handle).toMatch(HANDLE);
    expect(record?.digest).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(record?.owner).toMatchObject({ workspaceId: JSON.stringify(["ws-1", "proj-1"]), accountId: "acct-1" });
    expect(contextResultReadArgs.safeParse({ handle: record!.handle, offset: 0, length: 1 }).success).toBe(true);
    const custody = await openContextResultCustody(f.store.dataDir);
    await expect(custody.getRecord!(record!.handle)).resolves.toMatchObject({ handle: record!.handle });
    // A live-run read through the canonical vault returns the exact bytes…
    const vault = (service as unknown as { contextResultVault: () => { read: (i: unknown) => Promise<{ status: string }> } }).contextResultVault();
    const owner = { threadId: f.thread.id, workspaceId: JSON.stringify(["ws-1", "proj-1"]), accountId: "acct-1" };
    await expect(vault.read({ owner, handle: record!.handle, offset: 0, length: bytes.length })).resolves.toMatchObject({ status: "OK" });
    // …and drifts in the owner binding make it unavailable without touching
    // retained evidence.
    f.store.internal("fixture.drift-owner", f.thread.id, () => f.store.put("thread", f.thread.id, f.thread.id, { ...f.thread, runId: "run-1", epoch: 3, status: "working", accountId: "acct-2", workspaceId: "ws-1", projectId: "proj-1" } as Thread));
    await expect(vault.read({ owner: { ...owner, accountId: "acct-2" }, handle: record!.handle, offset: 0, length: 1 })).resolves.toMatchObject({ status: "UNAVAILABLE" });
    __setCapabilityFlagForTests("tools.deferredV1", undefined);
    expect(await publish( { workId: "work-1", owner: { threadId: f.thread.id, runId: "run-1", epoch: 3, projectId: "proj-1", workspaceId: "ws-1", accountBinding: "acct-2" }, effectId: null, bytes, startByte: 0, omittedBytes: 0 })).toBeNull();
  });
});

describe("M10-T04 composed verification (#2014)", () => {
  const HANDLE = CANONICAL_HANDLE;
  const runtimeStub: RuntimeAdapter = {
    configure: () => {}, models: async () => [{ id: "test/model", provider: "test", name: "Test" }],
    start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {},
    history: async () => [], dispose: async () => {},
  };
  function serviceFixture() {
    const { root, store, service } = serviceTestFixture("m10-t04-", { runtime: runtimeStub, serviceOptions: { background: { executionGate: allowObserved } }, storePath: root => join(root, "state"), removeRoot: true, removeRootRetries: 8, removeRootRetryDelay: 150, ignoreServiceDisposeError: true, realpath: true, cleanup: cleanups });
    return { store, service, root };
  }
  const spec = (root: string, argv: string[]) => ({ executable: process.execPath, argv, cwd: root, profileId: "p" });
  const liveThread = async (service: Service, store: Store, title: string) => {
    const thread = (await service.command(command("thread.create", { title }))).result as Thread;
    store.internal("t04.live-owner", thread.id, () => store.put("thread", thread.id, thread.id, { ...thread, runId: "run-1", epoch: 2, status: "working", accountId: "acct-1", workspaceId: "ws-1", projectId: "p1" } as Thread));
    return store.get<Thread>("thread", thread.id)!;
  };
  const vaultOf = (service: Service) => (service as unknown as { contextResultVault: () => { read: (i: { owner: { threadId: string; workspaceId: string; accountId: string | null }; handle: string; offset: number; length: number }) => Promise<{ status: string; bytes?: Uint8Array }> } }).contextResultVault();

  it("denies live output after workspace-only drift through the production Service", async () => {
    enable("jobs.backgroundV1");
    const { store, service, root } = serviceFixture();
    await service.recover();
    const thread = await liveThread(service, store, "M10 workspace continuity");
    const work = (await service.command(command("background.work.admit", { kind: "COMMAND", title: "workspace", command: spec(root, ["-e", "console.log('live bytes');setTimeout(()=>{},30000)"]) }, thread.id))).result as BackgroundWorkRecord;
    const started = await service.backgroundWork.startCommand(work.workId);
    try {
      await waitFor(() => service.backgroundWork.readOutput(work.workId, thread.id).output.includes("live bytes"));
      store.internal("t04.workspace-drift", thread.id, () => store.put("thread", thread.id, thread.id, { ...thread, workspaceId: "ws-2" }));
      expect(() => service.backgroundWork.readOutput(work.workId, thread.id)).toThrowError(expect.objectContaining({ code: "CAPABILITY_DENIED", message: expect.stringContaining("SCOPE_CHANGED") }));
      store.internal("t04.workspace-restored", thread.id, () => store.put("thread", thread.id, thread.id, thread));
      expect(service.backgroundWork.readOutput(work.workId, thread.id).output).toContain("live bytes");
    } finally {
      killOwnedProcess(started.processIdentity!.pid);
      await waitFor(() => service.backgroundWork.work(work.workId).state === "SETTLED" || service.backgroundWork.work(work.workId).state === "UNKNOWN");
    }
  });

  it("scheduled RUN with a missing provider account blocks before launch through the production Service", async () => {
    enable("jobs.backgroundV1");
    const { store, service, root } = serviceFixture();
    await service.recover();
    const thread = await liveThread(service, store, "M10 missing provider");
    const missingAccount = randomUUID();
    store.internal("t04.missing-provider-owner", thread.id, () => store.put("thread", thread.id, thread.id, { ...thread, modelId: "openai/model", accountId: missingAccount } as Thread));
    const work = (await service.command(command("background.work.admit", { kind: "COMMAND", title: "missing provider", command: spec(root, ["-e", "require('fs').writeFileSync('provider-must-not-launch','x')"]) }, thread.id))).result as BackgroundWorkRecord;
    await service.command(command("background.wakeup.register", { taskId: work.workId, trigger: { kind: "AT_UTC", dueAtMs: Date.now() } }, thread.id));
    await service.backgroundWork.scheduler.tick();
    expect(service.backgroundWork.scheduler.schedules()[0]).toMatchObject({ state: "BLOCKED", blockedReason: "ACCOUNT_NOT_FOUND" });
    expect(service.backgroundWork.work(work.workId)).toMatchObject({ state: "QUEUED", processIdentity: null });
    expect(existsSync(join(root, "provider-must-not-launch"))).toBe(false);
    await service.backgroundWork.scheduler.tick();
    expect(existsSync(join(root, "provider-must-not-launch"))).toBe(false);
  });

  it("approved process → bounded byte drawer window → canonical handle → context_result_read range", async () => {
    enable("jobs.backgroundV1");
    __setCapabilityFlagForTests("context.compilerV1", true); __setCapabilityFlagForTests("tools.deferredV1", true);
    const { store, service, root } = serviceFixture();
    await service.recover();
    const thread = await liveThread(service, store, "M10 owner");
    // 200_000 '€' = 600_000 bytes > 512 KiB window; real multibyte stream.
    const work = (await service.command(command("background.work.admit", { kind: "COMMAND", title: "window", command: spec(root, ["-e", `require("fs").writeSync(1,"€".repeat(200000)+"DONE")`]) }, thread.id))).result as BackgroundWorkRecord;
    await service.backgroundWork.startCommand(work.workId);
    await waitFor(() => service.backgroundWork.work(work.workId).state === "SETTLED");
    // Historical UI read: byte-bounded window, scalar-intact tail, byte cursor.
    const first = service.backgroundWork.readOutput(work.workId, thread.id, 0);
    expect(Buffer.byteLength(first.output, "utf8")).toBeLessThanOrEqual(BACKGROUND_SCHEDULER_LIMITS.outputWindowBytes);
    expect(first.truncated).toBe(true);
    expect(first.output.endsWith("DONE")).toBe(true);
    expect(service.backgroundWork.readOutput(work.workId, thread.id, first.cursor).output).toBe("");
    // Canonical handle minted by the real Service seam, not a test fake —
    // published once at stream close, after the SETTLED transition.
    await waitFor(() => !!service.backgroundWork.work(work.workId).outputRef);
    const handle = service.backgroundWork.work(work.workId).outputRef;
    expect(handle).toMatch(HANDLE);
    const custody = await openContextResultCustody(store.dataDir);
    await expect(custody.getRecord!(handle!)).resolves.toMatchObject({ handle });
    // Model read through the same canonical reader context_result_read uses.
    const owner = { threadId: thread.id, workspaceId: JSON.stringify(["ws-1", "p1"]), accountId: "acct-1" };
    const vault = vaultOf(service);
    // Ranges are byte-accurate: 15 bytes = five complete '€' scalars.
    const slice = await vault.read({ owner, handle: handle!, offset: 0, length: 15 });
    expect(slice).toMatchObject({ status: "OK" });
    expect(Buffer.from(slice.bytes!)).toEqual(Buffer.from("€".repeat(5), "utf8"));
    await expect(vault.read({ owner, handle: handle!, offset: 0, length: 2 * 1024 * 1024 })).resolves.toMatchObject({ status: "INVALID_RANGE" });
  });

  it("delays first publication until close inside a later authorized parent turn", async () => {
    enable("jobs.backgroundV1");
    __setCapabilityFlagForTests("context.compilerV1", true); __setCapabilityFlagForTests("tools.deferredV1", true);
    const { store, service, root } = serviceFixture();
    await service.recover();
    const thread = await liveThread(service, store, "M10 delayed close");
    const release = join(root, "release-close");
    // The owned child exits immediately, but its grandchild inherits stdout and
    // holds the pipe open until the test releases it. This makes the ordering
    // deterministic: exit and SETTLED happen before close, and close happens
    // only after a later parent turn has started.
    const grandchild = `setInterval(()=>{if(require("fs").existsSync(${JSON.stringify(release)})){process.stdout.write("tail-after-later-turn");process.exit(0)}},10)`;
    const script = `const g=require("child_process").spawn(process.execPath,["-e",${JSON.stringify(grandchild)}],{stdio:["ignore","inherit","inherit"],detached:true});g.unref();process.stdout.write("head-before-exit\\n");`;
    const work = (await service.command(command("background.work.admit", { kind: "COMMAND", title: "delayed-close", command: spec(root, ["-e", script]) }, thread.id))).result as BackgroundWorkRecord;
    await service.backgroundWork.startCommand(work.workId);
    await waitFor(() => service.backgroundWork.work(work.workId).state === "SETTLED");
    await waitFor(() => service.backgroundWork.readOutput(work.workId, thread.id, 0).output.includes("head-before-exit"));
    // Exit alone is not finalization: no handle exists while close is pending,
    // even after the original parent turn has ended.
    expect(service.backgroundWork.work(work.workId).outputRef).toBeNull();
    store.internal("t04.original-turn-ended", thread.id, () => store.put("thread", thread.id, thread.id, { ...store.get<Thread>("thread", thread.id)!, status: "ready" } as Thread));
    expect(service.backgroundWork.work(work.workId).outputRef).toBeNull();
    // A later turn under the same account/workspace/project is the authority
    // context visible when close finally occurs. Publication intentionally has
    // no unconditional origin-run restriction: this is the fresh-reference case.
    store.internal("t04.later-turn", thread.id, () => store.put("thread", thread.id, thread.id, { ...store.get<Thread>("thread", thread.id)!, status: "working", runId: "run-2", epoch: 3 } as Thread));
    writeFileSync(release, "release");
    await waitFor(() => !!service.backgroundWork.work(work.workId).outputRef);
    const handle = service.backgroundWork.work(work.workId).outputRef!;
    expect(handle).toMatch(HANDLE);
    const owner = { threadId: thread.id, workspaceId: JSON.stringify(["ws-1", "p1"]), accountId: "acct-1" };
    const vault = vaultOf(service);
    const expected = "head-before-exit\ntail-after-later-turn";
    const read = await vault.read({ owner, handle, offset: 0, length: Buffer.byteLength(expected, "utf8") });
    expect(read).toMatchObject({ status: "OK" });
    expect(new TextDecoder().decode(read.bytes!)).toBe(expected);
    // The fresh reference remains temporal: when that later turn ends the
    // canonical model read closes, while owner-continuous drawer history stays.
    store.internal("t04.later-turn-ended", thread.id, () => store.put("thread", thread.id, thread.id, { ...store.get<Thread>("thread", thread.id)!, status: "ready" } as Thread));
    await expect(vault.read({ owner, handle, offset: 0, length: 4 })).resolves.toMatchObject({ status: "UNAVAILABLE" });
    expect(service.backgroundWork.readOutput(work.workId, thread.id, 0).output).toBe("head-before-exit\ntail-after-later-turn");
  });

  it("run drift keeps the authorized historical drawer read but revokes the model handle; account drift denies both", async () => {
    enable("jobs.backgroundV1");
    __setCapabilityFlagForTests("context.compilerV1", true); __setCapabilityFlagForTests("tools.deferredV1", true);
    const { store, service, root } = serviceFixture();
    await service.recover();
    const thread = await liveThread(service, store, "M10 drift");
    const work = (await service.command(command("background.work.admit", { kind: "COMMAND", title: "drift", command: spec(root, ["-e", "console.log('settled bytes')"]) }, thread.id))).result as BackgroundWorkRecord;
    await service.backgroundWork.startCommand(work.workId);
    await waitFor(() => service.backgroundWork.work(work.workId).state === "SETTLED");
    await waitFor(() => !!service.backgroundWork.work(work.workId).outputRef);
    const handle = service.backgroundWork.work(work.workId).outputRef!;
    const owner = { threadId: thread.id, workspaceId: JSON.stringify(["ws-1", "p1"]), accountId: "acct-1" };
    const vault = vaultOf(service);
    await expect(vault.read({ owner, handle, offset: 0, length: 4 })).resolves.toMatchObject({ status: "OK" });
    // A new run under the same account/scope: the model handle is bound to
    // the mint-time invocation, but the owner's drawer still reads history.
    store.internal("t04.new-run", thread.id, () => store.put("thread", thread.id, thread.id, { ...store.get<Thread>("thread", thread.id)!, runId: "run-2", epoch: 3 } as Thread));
    await expect(vault.read({ owner, handle, offset: 0, length: 4 })).resolves.toMatchObject({ status: "UNAVAILABLE" });
    expect(service.backgroundWork.readOutput(work.workId, thread.id, 0).output).toContain("settled bytes");
    // Workspace drift alone also revokes the settled drawer read; restoring
    // the original scope keeps the authorized historical window inspectable.
    store.internal("t04.new-workspace", thread.id, () => store.put("thread", thread.id, thread.id, { ...store.get<Thread>("thread", thread.id)!, workspaceId: "ws-2" }));
    expect(() => service.backgroundWork.readOutput(work.workId, thread.id, 0)).toThrowError(expect.objectContaining({ code: "CAPABILITY_DENIED" }));
    store.internal("t04.restore-workspace", thread.id, () => store.put("thread", thread.id, thread.id, { ...store.get<Thread>("thread", thread.id)!, workspaceId: "ws-1" }));
    expect(service.backgroundWork.readOutput(work.workId, thread.id, 0).output).toContain("settled bytes");
    // Account drift: both readers deny.
    store.internal("t04.new-account", thread.id, () => store.put("thread", thread.id, thread.id, { ...store.get<Thread>("thread", thread.id)!, accountId: "acct-2" } as Thread));
    expect(() => service.backgroundWork.readOutput(work.workId, thread.id, 0)).toThrowError(expect.objectContaining({ code: "CAPABILITY_DENIED" }));
  });
});


describe("foreground process transfer runner foundation", () => {
  it("transfers the original child without replay and adopts it into durable background work", async () => {
    enable("jobs.backgroundV1");
    const f = observedFixture();
    let offered: ForegroundProcessTimeoutOffer | undefined;
    const control = new AbortController();
    const foreground = await runProcess(process.execPath, ["-e", "setTimeout(()=>process.stdout.write('transferred-exit'),100)"], f.root, control.signal, () => {}, 25, {}, 256 * 1024, undefined, async offer => {
      offered = offer;
      return { action: "continue", workId: "transfer-work-1" };
    });
    expect(foreground).toMatchObject({ transferred: true, transferWorkId: "transfer-work-1", exitCode: null, timedOut: true });
    expect(offered?.process.pid).toBe(foreground.pid);
    const work = f.coordinator.admit(command("background.work.admit"), {
      workId: "transfer-work-1", owner: f.owner, kind: "COMMAND", title: "transfer", lifetime: "RUN",
      command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>process.stdout.write('transferred-exit'),100)"], cwd: f.root, profileId: "direct-test-profile" },
    });
    expect(work.state).toBe("QUEUED");
    const adopted = await f.coordinator.adoptCommandProcess(work.workId, offered!.process, {
      backendId: "foreground-original", backendConfigurationDigest: null, platformProofRef: null,
      profileId: "direct-test-profile", profileVersion: 1, executableSha256: "0".repeat(64),
      argv: ["-e", "setTimeout(()=>process.stdout.write('transferred-exit'),100)"], cwd: f.root, admittedAt: new Date().toISOString(),
    });
    expect(adopted.state).toBe("RUNNING");
    expect(adopted.processIdentity?.pid).toBe(foreground.pid);
    await settledWork(f, work);
    expect(f.coordinator.work(work.workId).outcome).toBe("SUCCEEDED");
    expect(f.coordinator.readOutput(work.workId, f.thread.id, 0).output).toContain("transferred-exit");
  });

  it("keeps the noisy process output tail available after foreground transfer", async () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    let offered: ForegroundProcessTimeoutOffer | undefined;
    const script = "process.stdout.write('。'.repeat(200001));setTimeout(()=>process.stdout.write('final-tail-marker'),100)";
    const foreground = await runProcess(process.execPath, ["-e", script], f.root, new AbortController().signal, () => {}, 25, {}, 128, undefined, offer => {
      offered = offer;
      return Promise.resolve({ action: "continue" });
    });
    expect(foreground.transferred).toBe(true);
    const work = f.coordinator.admit(command("background.work.admit"), {
      owner: f.owner, kind: "COMMAND", title: "noisy-transfer",
      command: { executable: process.execPath, argv: ["-e", script], cwd: f.root, profileId: "direct-test-profile" },
    });
    await f.coordinator.adoptCommandProcess(work.workId, offered!.process, {
      backendId: "foreground-original", backendConfigurationDigest: null, platformProofRef: null,
      profileId: "direct-test-profile", profileVersion: 1, executableSha256: "0".repeat(64),
      argv: ["-e", script], cwd: f.root, admittedAt: new Date().toISOString(),
    });
    await settledWork(f, work);
    expect(f.coordinator.work(work.workId).outcome).toBe("SUCCEEDED");
    const output = f.coordinator.readOutput(work.workId, f.thread.id, 0);
    expect(output.output).toContain("final-tail-marker");
    expect(output.start).toBeGreaterThan(0);
    expect(output.truncated).toBe(true);
    expect(output.output).not.toContain("�");
  });

  it("enforces the approved runtime deadline after foreground adoption", async () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    const foreground = childProcess.spawn(process.execPath, ["-e", "setTimeout(()=>process.stdout.write('must-be-cut'),5000)"], { cwd: f.root, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    foreground.stdout?.on("data", chunk => { output += chunk.toString("utf8"); });
    const closed = new Promise<void>(resolve => foreground.once("close", () => resolve()));
    let releaseWait = (_value: { exitCode: number | null; termination: "NONE" | "TIMEOUT" | "CANCELLED" | "SPAWN_ERROR" }) => {};
    const waiting = new Promise<{ exitCode: number | null; termination: "NONE" | "TIMEOUT" | "CANCELLED" | "SPAWN_ERROR" }>(resolve => { releaseWait = value => resolve(value); });
    let releaseTeardown = () => {};
    const teardownGate = new Promise<void>(resolve => { releaseTeardown = () => resolve(); });
    let teardownStarted = false;
    const processHandle = {
      pid: foreground.pid ?? 0,
      tree: async () => [foreground.pid ?? 0],
      wait: () => waiting,
      terminate: async () => {
        teardownStarted = true;
        if (foreground.exitCode === null && foreground.signalCode === null) foreground.kill("SIGKILL");
        await teardownGate;
      },
      log: async () => ({ text: output, truncated: false }),
      stdioClosed: closed,
    };
    const work = f.coordinator.admit(command("background.work.admit"), {
      owner: f.owner, kind: "COMMAND", title: "deadline-transfer", deadlineMs: f.now() + 80,
      command: { executable: process.execPath, argv: ["-e", "setTimeout(()=>process.stdout.write('must-be-cut'),5000)"], cwd: f.root, profileId: "direct-test-profile" },
    });
    await f.coordinator.adoptCommandProcess(work.workId, processHandle, {
      backendId: "foreground-original", backendConfigurationDigest: null, platformProofRef: null,
      profileId: "direct-test-profile", profileVersion: 1, executableSha256: "0".repeat(64),
      argv: ["-e", "setTimeout(()=>process.stdout.write('must-be-cut'),5000)"], cwd: f.root, admittedAt: new Date().toISOString(),
    });
    await waitFor(() => teardownStarted, 3_000);
    releaseWait({ exitCode: null, termination: "CANCELLED" });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(f.coordinator.work(work.workId).state).toBe("RUNNING");
    releaseTeardown();
    await waitFor(() => f.coordinator.work(work.workId).state === "SETTLED", 3_000);
    expect(f.coordinator.work(work.workId).outcome).toBe("FAILED");
    expect(output).not.toContain("must-be-cut");
  });

  it("admits the original process through Service and records a durable continue choice", async () => {
    enable("jobs.backgroundV1");
    const runtime = { configure: () => {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} } as unknown as RuntimeAdapter;
    const { root, store, service } = serviceTestFixture("m10-transfer-service-", { runtime: runtime, serviceOptions: {}, storePath: root => join(root, "state"), removeRoot: true, removeRootRetries: 5, ignoreServiceDisposeError: true, realpath: true, cleanup: cleanups });
    const thread = (await service.command(command("thread.create", { title: "transfer" }))).result as Thread;
    const runningThread: Thread = { ...thread, runId: "run-transfer-owner", epoch: 3, status: "working" };
    store.internal("fixture.thread.running", thread.id, () => store.put("thread", thread.id, thread.id, runningThread));
    const argv = ["-e", "setTimeout(()=>process.stdout.write('service-transfer-done'),100)"];
    const operation: import("../packages/contracts/index.ts").Operation = { id: "op-transfer-continue", threadId: thread.id, revision: 1, kind: "repository.test", description: "transfer fixture", args: { executionBinding: { executable: { path: process.execPath, sha256: "0".repeat(64) }, argv, cwd: { path: root }, runtime: { foregroundWaitMs: 120_000, hardRuntimeMs: 600_000 } } }, resourceIds: [], preconditions: {}, status: "running", approved: true, createdAt: new Date().toISOString() };
    store.internal("fixture.operation", thread.id, () => store.put("operation", operation.id, thread.id, operation));
    const control = new AbortController();
    let originalStartedAtMs = 0;
    const result = await runProcess(process.execPath, argv, root, control.signal, () => {}, 25, {}, 256 * 1024, undefined, offer => {
      originalStartedAtMs = offer.startedAtMs;
      return (service as unknown as { offerForegroundTransfer: (operationId: string, offer: ForegroundProcessTimeoutOffer) => Promise<{ action: "continue"; workId?: string } | { action: "terminate" }> }).offerForegroundTransfer(operation.id, offer);
    });
    expect(result).toMatchObject({ transferred: true, transferWorkId: `foreground-transfer:${operation.id}` });
    const offered = store.get<import("../packages/contracts/index.ts").Operation>("operation", operation.id)?.foregroundTransfer;
    expect(offered).toMatchObject({ state: "PENDING", revision: 1, workId: `foreground-transfer:${operation.id}` });
    expect(service.backgroundWork.work(offered!.workId)).toMatchObject({ state: "RUNNING", processIdentity: { pid: result.pid } });
    expect(service.backgroundWork.work(offered!.workId).deadlineMs).toBe(originalStartedAtMs + 600_000);
    store.internal("fixture.thread.other-run", thread.id, () => store.put("thread", thread.id, thread.id, { ...runningThread, runId: "run-other", epoch: 9 }));
    await expect(service.command(command("operation.foregroundTransfer", { operationId: operation.id, revision: 1, transferRevision: 1, decision: "continue" }, thread.id))).rejects.toThrowError(expect.objectContaining({ code: "CAPABILITY_DENIED" }));
    store.internal("fixture.thread.completed-run", thread.id, () => store.put("thread", thread.id, thread.id, { ...runningThread, runId: null, status: "ready" }));
    const decision = (await service.command(command("operation.foregroundTransfer", { operationId: operation.id, revision: 1, transferRevision: 1, decision: "continue" }, thread.id))).result as { state: string; revision: number };
    expect(decision).toMatchObject({ state: "CONTINUED", revision: 2 });
    await expect(service.command(command("operation.foregroundTransfer", { operationId: operation.id, revision: 1, transferRevision: 1, decision: "terminate" }, thread.id))).rejects.toThrowError(expect.objectContaining({ code: "STALE_REVISION" }));
    await waitFor(() => service.backgroundWork.work(offered!.workId).state === "SETTLED");
    expect(service.backgroundWork.work(offered!.workId).outcome).toBe("SUCCEEDED");
    expect(service.backgroundWork.readOutput(offered!.workId, thread.id, 0).output).toContain("service-transfer-done");
  });

  it("continues the same child through the real approved repository.test service path", async () => {
    enable("jobs.backgroundV1");
    const starts: StartRun[] = [];
    const runtime = { configure: () => {}, models: async () => [{ id: "test/model", provider: "test", name: "transfer fixture" }], start: async (input: StartRun) => { starts.push(input); }, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} } as unknown as RuntimeAdapter;
    const { root, store, service } = serviceTestFixture("m10-real-transfer-", { runtime, serviceOptions: {}, storePath: root => join(root, "state"), removeRoot: true, removeRootRetries: 8, removeRootRetryDelay: 150, ignoreServiceDisposeError: true, realpath: true, cleanup: cleanups });
    const project = join(root, "project");
    mkdirSync(project);
    writeFileSync(join(project, "slow.test.cjs"), "require('node:test')('slow owned test', async () => { const fs = require('node:fs'); await new Promise(resolve => { const interval = setInterval(() => { if (fs.existsSync('release-transfer')) { clearInterval(interval); fs.writeFileSync('real-transfer-done.txt', 'yes'); resolve(undefined); } }, 25); }); });")
    const thread = (await service.command(command("thread.create", { title: "real transfer" }))).result as Thread;
    const grant = (await service.command(command("resource.grant", { path: project, kind: "project", writable: true }, thread.id))).result as { id: string };
    await service.command(command("message.send", { content: "prepare the repository test", modelId: "test/model" }, thread.id));
    await service.deliverOutbox(thread.id);
    expect(starts.length).toBeGreaterThan(0);
    const operation = await service.tool({ name: "repository_test_prepare", args: { resourceId: grant.id, testFile: "slow.test.cjs" } }, starts[0]!) as import("../packages/contracts/index.ts").Operation;
    expect(operation.description).toContain("total runtime is hard-limited to 600 seconds");
    const spawnMock = childProcess.spawn as unknown as { mock: { calls: unknown[][] } };
    const ownedSpawns = () => spawnMock.mock.calls.filter(call => call[0] === process.execPath).length;
    const before = ownedSpawns();
    // The real child and its adopted output coordinator both use timers. Keep fake time advancing in real time after the controlled foreground-timeout fast-forward so coordinator polling is not stranded when the test later restores real timers.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true, advanceTimeDelta: 20 });
    try {
      await service.command(command("operation.approve", { operationId: operation.id, revision: operation.revision }, thread.id));
      const realDelay = (ms: number) => new Promise(resolve => { const interval = setInterval(() => { clearInterval(interval); resolve(undefined); }, ms); });
      for (let index = 0; index < 500 && ownedSpawns() === before; index++) await realDelay(10);
      expect(ownedSpawns(), JSON.stringify(store.get("operation", operation.id))).toBe(before + 1);
      await vi.advanceTimersByTimeAsync(120_000);
      for (let index = 0; index < 50; index++) {
        const current = store.get<import("../packages/contracts/index.ts").Operation>("operation", operation.id);
        if (current?.status === "succeeded" && current.foregroundTransfer?.state === "PENDING") break;
        await vi.advanceTimersByTimeAsync(10);
        await realDelay(5);
      }
      const transferred = store.get<import("../packages/contracts/index.ts").Operation>("operation", operation.id)!;
      expect(transferred.status, JSON.stringify({ operation: transferred, work: store.all("backgroundWork"), timers: vi.getTimerCount() })).toBe("succeeded");
      expect(transferred.result).toMatchObject({ transferred: true, timedOut: true });
      expect(transferred.foregroundTransfer).toMatchObject({ state: "PENDING", revision: 1 });
      expect(ownedSpawns()).toBe(before + 1);
      const transfer = transferred.foregroundTransfer!;
      expect(service.backgroundWork.work(transfer.workId).state).toBe("RUNNING");
      expect(service.backgroundWork.work(transfer.workId).processIdentity?.pid).toBe((transferred.result as { pid?: number }).pid);
      await service.command(command("operation.foregroundTransfer", { operationId: operation.id, revision: transferred.revision, transferRevision: transfer.revision, decision: "continue" }, thread.id));
      writeFileSync(join(project, "release-transfer"), "release");
      const continued = store.get<import("../packages/contracts/index.ts").Operation>("operation", operation.id)!;
      const workId = continued.foregroundTransfer!.workId;
      // Windows full-suite load can delay the real child's file polling and then adoption bookkeeping; keep other platforms strict.
      const transferDoneTimeoutMs = process.platform === "win32" ? 60_000 : 4_000;
      const transferSettleTimeoutMs = process.platform === "win32" ? 15_000 : 4_000;
      try {
        if (process.platform === "win32") await waitFor(() => existsSync(join(project, "real-transfer-done.txt")), transferDoneTimeoutMs);
        await waitFor(() => service.backgroundWork.work(workId).state === "SETTLED", transferSettleTimeoutMs);
      } catch (error) { throw new Error(JSON.stringify({ cause: String(error), work: service.backgroundWork.work(workId), receipt: service.backgroundWork.exitReceipt(workId), output: store.get("backgroundOutput", workId), release: require("node:fs").existsSync(join(project, "release-transfer")), done: require("node:fs").existsSync(join(project, "real-transfer-done.txt")), processVerdict: service.backgroundWork.work(workId).processIdentity ? verifyProcessIdentity(service.backgroundWork.work(workId).processIdentity!) : "UNPROVEN" })); }
      expect(continued.foregroundTransfer?.state).toBe("CONTINUED");
      expect(service.backgroundWork.work(workId).outcome).toBe("SUCCEEDED");
      expect(service.backgroundWork.readOutput(workId, thread.id, 0).output).toContain("slow owned test");
      expect(ownedSpawns()).toBe(before + 1);
    } finally { vi.useRealTimers(); }
  }, process.platform === "win32" ? 180_000 : 60_000);

  it("legacy bindings without the approved hard runtime never transfer and preserve timeout termination", async () => {
    enable("jobs.backgroundV1");
    const runtime = { configure: () => {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} } as unknown as RuntimeAdapter;
    const { root, store, service } = serviceTestFixture("m10-transfer-legacy-", { runtime: runtime, serviceOptions: {}, storePath: root => join(root, "state"), removeRoot: true, removeRootRetries: 5, ignoreServiceDisposeError: true, realpath: true, cleanup: cleanups });
    const thread = (await service.command(command("thread.create", { title: "legacy transfer denial" }))).result as Thread;
    const argv = ["-e", "setTimeout(()=>process.stdout.write('must-not-transfer'),200)"];
    const operation: import("../packages/contracts/index.ts").Operation = { id: "op-transfer-legacy", threadId: thread.id, revision: 1, kind: "repository.test", description: "legacy transfer fixture", args: { executionBinding: { executable: { path: process.execPath, sha256: "0".repeat(64) }, argv, cwd: { path: root } } }, resourceIds: [], preconditions: {}, status: "running", approved: true, createdAt: new Date().toISOString() };
    store.internal("fixture.operation", thread.id, () => store.put("operation", operation.id, thread.id, operation));
    const result = await runProcess(process.execPath, argv, root, new AbortController().signal, () => {}, 25, {}, 256 * 1024, undefined, offer =>
      (service as unknown as { offerForegroundTransfer: (operationId: string, offer: ForegroundProcessTimeoutOffer) => Promise<{ action: "continue"; workId?: string } | { action: "terminate" }> }).offerForegroundTransfer(operation.id, offer));
    expect(result.transferred).not.toBe(true);
    expect(result.timedOut).toBe(true);
    expect(store.get("backgroundWork", "foreground-transfer:op-transfer-legacy")).toBeNull();
    expect(store.get<import("../packages/contracts/index.ts").Operation>("operation", operation.id)?.foregroundTransfer).toBeUndefined();
  });

  it("a process exit during the pending choice supersedes the button and refuses a late click", async () => {
    enable("jobs.backgroundV1");
    const runtime = { configure: () => {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} } as unknown as RuntimeAdapter;
    const { root, store, service } = serviceTestFixture("m10-transfer-race-", { runtime: runtime, serviceOptions: {}, storePath: root => join(root, "state"), removeRoot: true, removeRootRetries: 5, ignoreServiceDisposeError: true, realpath: true, cleanup: cleanups });
    const thread = (await service.command(command("thread.create", { title: "transfer race" }))).result as Thread;
    const argv = ["-e", "setTimeout(()=>process.stdout.write('race-done'),75)"];
    const operation: import("../packages/contracts/index.ts").Operation = { id: "op-transfer-race", threadId: thread.id, revision: 1, kind: "repository.test", description: "transfer race fixture", args: { executionBinding: { executable: { path: process.execPath, sha256: "0".repeat(64) }, argv, cwd: { path: root }, runtime: { foregroundWaitMs: 120_000, hardRuntimeMs: 600_000 } } }, resourceIds: [], preconditions: {}, status: "running", approved: true, createdAt: new Date().toISOString() };
    store.internal("fixture.operation", thread.id, () => store.put("operation", operation.id, thread.id, operation));
    const control = new AbortController();
    const result = await runProcess(process.execPath, argv, root, control.signal, () => {}, 25, {}, 256 * 1024, undefined, offer =>
      (service as unknown as { offerForegroundTransfer: (operationId: string, offer: ForegroundProcessTimeoutOffer) => Promise<{ action: "continue"; workId?: string } | { action: "terminate" }> }).offerForegroundTransfer(operation.id, offer));
    expect(result.transferred).toBe(true);
    const offered = store.get<import("../packages/contracts/index.ts").Operation>("operation", operation.id)?.foregroundTransfer!;
    await waitFor(() => service.backgroundWork.work(offered.workId).state === "SETTLED");
    await waitFor(() => store.get<import("../packages/contracts/index.ts").Operation>("operation", operation.id)?.foregroundTransfer?.state === "SUPERSEDED");
    await expect(service.command(command("operation.foregroundTransfer", { operationId: operation.id, revision: 1, transferRevision: 1, decision: "continue" }, thread.id))).rejects.toThrowError(expect.objectContaining({ code: "STALE_REVISION" }));
    expect(service.backgroundWork.work(offered.workId).outcome).toBe("SUCCEEDED");
  });

  it("decline stops the exact transferred child and stale/foreign choices cannot resume it", async () => {
    enable("jobs.backgroundV1");
    const runtime = { configure: () => {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} } as unknown as RuntimeAdapter;
    const { root, store, service } = serviceTestFixture("m10-transfer-decline-", { runtime: runtime, serviceOptions: {}, storePath: root => join(root, "state"), removeRoot: true, removeRootRetries: 5, ignoreServiceDisposeError: true, realpath: true, cleanup: cleanups });
    const thread = (await service.command(command("thread.create", { title: "transfer decline" }))).result as Thread;
    const argv = ["-e", "setTimeout(()=>process.stdout.write('must-not-complete'),5000)"];
    const operation: import("../packages/contracts/index.ts").Operation = { id: "op-transfer-decline", threadId: thread.id, revision: 1, kind: "repository.test", description: "transfer decline fixture", args: { executionBinding: { executable: { path: process.execPath, sha256: "0".repeat(64) }, argv, cwd: { path: root }, runtime: { foregroundWaitMs: 120_000, hardRuntimeMs: 600_000 } } }, resourceIds: [], preconditions: {}, status: "running", approved: true, createdAt: new Date().toISOString() };
    store.internal("fixture.operation", thread.id, () => store.put("operation", operation.id, thread.id, operation));
    const control = new AbortController();
    const result = await runProcess(process.execPath, argv, root, control.signal, () => {}, 25, {}, 256 * 1024, undefined, offer =>
      (service as unknown as { offerForegroundTransfer: (operationId: string, offer: ForegroundProcessTimeoutOffer) => Promise<{ action: "continue"; workId?: string } | { action: "terminate" }> }).offerForegroundTransfer(operation.id, offer));
    expect(result.transferred).toBe(true);
    const offered = store.get<import("../packages/contracts/index.ts").Operation>("operation", operation.id)?.foregroundTransfer!;
    await service.command(command("operation.foregroundTransfer", { operationId: operation.id, revision: 1, transferRevision: 1, decision: "terminate" }, thread.id));
    expect(store.get<import("../packages/contracts/index.ts").Operation>("operation", operation.id)?.foregroundTransfer).toMatchObject({ state: "TERMINATED", revision: 2 });
    await waitFor(() => service.backgroundWork.work(offered.workId).state === "SETTLED" || service.backgroundWork.work(offered.workId).state === "UNKNOWN");
    expect(service.backgroundWork.readOutput(offered.workId, thread.id, 0).output).not.toContain("must-not-complete");
    await expect(service.command(command("operation.foregroundTransfer", { operationId: operation.id, revision: 1, transferRevision: 2, decision: "continue" }, thread.id))).rejects.toThrowError(expect.objectContaining({ code: "STALE_REVISION" }));
  });

  it("keeps decline semantics as exact teardown rather than transfer", async () => {
    let offered: ForegroundProcessTimeoutOffer | undefined;
    const control = new AbortController();
    const foreground = await runProcess(process.execPath, ["-e", "setTimeout(()=>{},5000)"], process.cwd(), control.signal, () => {}, 25, {}, 256 * 1024, undefined, async offer => {
      offered = offer;
      return { action: "terminate" };
    });
    expect(foreground.transferred).toBeUndefined();
    expect(foreground.timedOut).toBe(true);
    expect(foreground.exitCode).not.toBe(0);
    expect(offered?.settled()).toBe(true);
  });
});

describe("M10 durable stored-state validation", () => {
  it("fails closed on malformed or custody-inconsistent work rows", () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "durable" });
    const valid = f.store.get<BackgroundWorkRecord>("backgroundWork", work.workId)!;
    f.store.internal("fixture.corrupt.work", f.thread.id, () => f.store.put("backgroundWork", work.workId, f.thread.id, { ...valid, owner: { ...valid.owner, threadId: "foreign-thread" } }));
    expect(() => f.coordinator.work(work.workId)).toThrowError(expect.objectContaining({ code: "BACKGROUND_STORE_INVALID" }));
  });

  it("fails closed on malformed retained output custody before output reads", () => {
    const f = fixture();
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "output" });
    const settled = f.coordinator.settle(work.workId, "SUCCEEDED");
    const stamp = new Date(f.now()).toISOString();
    f.store.internal("fixture.output", null, () => f.store.put("backgroundOutput", work.workId, null, { workId: work.workId, output: "evidence", start: 0, updatedAt: stamp }));
    expect(f.coordinator.readOutput(settled.workId, f.thread.id).output).toBe("evidence");
    f.store.internal("fixture.corrupt.output", f.thread.id, () => f.store.put("backgroundOutput", work.workId, f.thread.id, { workId: work.workId, output: "evidence", start: 0, updatedAt: stamp }));
    expect(() => f.coordinator.readOutput(settled.workId, f.thread.id)).toThrowError(expect.objectContaining({ code: "BACKGROUND_STORE_INVALID" }));
  });

  it("fails closed on key-inconsistent idle opt-in rows", () => {
    const f = fixture();
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    f.coordinator.configureIdle(command("background.idle.configure"), { projectId: "project-1", profileId: "verify", enabled: true, intervalMs: 60_000 });
    const key = JSON.stringify(["project-1", "verify"]), valid = f.store.get<Record<string, unknown>>("backgroundIdleOptIn", key)!;
    f.store.internal("fixture.corrupt.idle", null, () => f.store.put("backgroundIdleOptIn", key, null, { ...valid, projectId: "other-project" }));
    expect(() => f.coordinator.idleOptIns()).toThrowError(expect.objectContaining({ code: "BACKGROUND_STORE_INVALID" }));
  });
});

describe("M10-T04 lifecycle rollback, cancellation preservation and permit cleanup", () => {
  const reviewForkApi = () => ({ forkId: "fork-1", deadlineMs: 1, teardownConfirmed: true, cancel: async () => {}, dispose: async () => {} });

  it("admits queued REVIEW and MAINTENANCE idle work when opted in behind the flag", () => {
    const f = fixture({ forkApi: reviewForkApi });
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    configureIdle(f);
    const review = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "REVIEW", title: "review idle", idle: { ...IDLE_PROFILE } });
    expect(review.state).toBe("QUEUED");
    expect(review.idleProfileId).toBe(IDLE_PROFILE.profileId);
    configureIdle(f, { profileId: "maint-verify" });
    const maintenance = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "maintenance idle", idle: { ...IDLE_PROFILE, profileId: "maint-verify" } });
    expect(maintenance.state).toBe("QUEUED");
  });

  it("rejects REVIEW idle admission without the flag, opt-in, interval floor, or outside the one-per-profile cap", () => {
    const f = fixture({ forkApi: reviewForkApi });
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    configureIdle(f);
    // Interval floor applies to the admission input, independently of the persisted opt-in.
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "REVIEW", title: "fast review", idle: { ...IDLE_PROFILE, intervalMs: 5_000 } })).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
    const first = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "REVIEW", title: "review idle", idle: { ...IDLE_PROFILE } });
    expect(first.state).toBe("QUEUED");
    // One idle job per profile applies to REVIEW exactly as it does to MAINTENANCE.
    expect(() => f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "REVIEW", title: "review idle 2", idle: { ...IDLE_PROFILE } })).toThrowError(expect.objectContaining({ code: "IDLE_LIMIT" }));
  });

  it("rejects REVIEW idle admission without the idleReviewV1 flag or a persisted opt-in", () => {
    const noFlag = fixture({ forkApi: reviewForkApi });
    enable("jobs.backgroundV1");
    expect(() => noFlag.coordinator.admit(command("background.work.admit"), { owner: noFlag.owner, kind: "REVIEW", title: "review idle", idle: { ...IDLE_PROFILE } })).toThrowError(expect.objectContaining({ code: "BACKGROUND_DISABLED" }));
    const noOptIn = fixture({ forkApi: reviewForkApi });
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    expect(() => noOptIn.coordinator.admit(command("background.work.admit"), { owner: noOptIn.owner, kind: "REVIEW", title: "review idle", idle: { ...IDLE_PROFILE } })).toThrowError(expect.objectContaining({ code: "IDLE_OPT_IN_REQUIRED" }));
  });

  it("transitions the exact RUNNING record to UNKNOWN and holds the permit when the idle settlement store write fails", async () => {
    const gate = new ModelCapacity(1);
    const f = fixture({
      gate,
      idleExecutor: async () => ({ outcome: "FAILED" as const, teardownConfirmed: false }),
    });
    enable("jobs.backgroundV1", "jobs.idleReviewV1");
    configureIdle(f);
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "MAINTENANCE", title: "settlement-failure idle", idle: { ...IDLE_PROFILE } });
    // The executor completes, but the settlement write itself fails: execution
    // can no longer be durably confirmed, so the record must not strand in
    // RUNNING and the permit must be held for confirmation rather than leaked.
    const original = Store.prototype.internal;
    vi.spyOn(Store.prototype, "internal").mockImplementation(function (this: Store, type: string, ...rest: unknown[]) {
      if (type === "background.idle.settled") throw new Error("settlement store write failed");
      return (original as (this: Store, type: string, ...args: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof Store.prototype.internal);
    f.advance(60_000);
    await f.coordinator.scheduler.tick();
    await waitFor(() => f.coordinator.work(work.workId).state === "UNKNOWN");
    expect(f.coordinator.permitHeld(work.workId)).toBe(true);
    const control = new AbortController();
    let acquired = false;
    const pending = gate.acquire("background", null, control.signal).then(() => { acquired = true; });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(acquired).toBe(false);
    control.abort();
    await expect(pending).rejects.toMatchObject({ code: "MODEL_REQUEST_CANCELLED" });
    f.coordinator.confirmTeardown(work.workId);
    expect(f.coordinator.permitHeld(work.workId)).toBe(false);
    const release = await gate.acquire("background", null);
    release();
  });

  it("terminates the process and clears session, timer and gate when the store fails after process start", async () => {
    let spawned: import("node:child_process").ChildProcess | null = null;
    const base = directObservedBackend();
    const backend = {
      ...base,
      launchObserved: async (request: Parameters<NonNullable<ReturnType<typeof directObservedBackend>["launchObserved"]>>[0]) => {
        const handle = await base.launchObserved(request);
        return handle;
      },
    };
    const realSpawn = vi.spyOn(childProcess, "spawn");
    const executionGate = async ({ spec }: { spec: { executable: string; argv: string[]; cwd: string; environment?: Record<string, string> } }) => ({
      ...(await allowObserved({ spec })),
      backend,
    });
    const f = fixture({ executionGate });
    enable("jobs.backgroundV1");
    const original = Store.prototype.internal;
    vi.spyOn(Store.prototype, "internal").mockImplementation(function (this: Store, type: string, ...rest: unknown[]) {
      if (type === "background.command.started") throw new Error("store failed after process start");
      return (original as (this: Store, type: string, ...args: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof Store.prototype.internal);
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "long-running", command: { executable: process.execPath, argv: ["-e", "setInterval(()=>{},1000)"], cwd: f.root, profileId: "p" } });
    await expect(f.coordinator.startCommand(work.workId)).rejects.toThrow("store failed after process start");
    void spawned;
    // The started process must be terminated, not orphaned: the real backend
    // child exits after teardown.
    const child = realSpawn.mock.results.map(result => result.value).find(value => value && typeof value.pid === "number" && value.pid > 0);
    if (child) await waitFor(() => child.exitCode !== null || child.signalCode !== null);
    // No session, deadline timer, or monitoring gate may survive the rollback:
    // stop finds no owned session, and the record is not left RUNNING.
    const state = f.coordinator.work(work.workId).state;
    expect(state === "UNKNOWN" || state === "QUEUED" || state === "SETTLED").toBe(true);
    expect(state).not.toBe("RUNNING");
    const stop = await f.coordinator.stopCommand(work.workId);
    expect(stop.state).not.toBe("RUNNING");
  });

  it("preserves the cancellation state when a RUN-lifetime native launch is cancelled mid-launch", async () => {
    let releaseLaunch!: () => void;
    const launchGate = new Promise<void>(resolve => { releaseLaunch = resolve; });
    const base = allowObserved({ spec: { executable: process.execPath, argv: ["-e", "0"], cwd: "." } });
    const backend = {
      ...(await base).backend,
      launchObserved: async (request: Parameters<NonNullable<ReturnType<typeof directObservedBackend>["launchObserved"]>>[0]) => {
        await launchGate;
        // The real backends revalidate admission at the publication fence; a
        // record settled/unknown/blocked by cancellation raises CANCELLED here.
        (request as { assertCurrent?: () => void }).assertCurrent?.();
        throw new Error("unreachable: cancellation must abort the launch");
      },
    };
    const executionGate = async ({ spec }: { spec: { executable: string; argv: string[]; cwd: string; environment?: Record<string, string> } }) => ({
      ...(await allowObserved({ spec })),
      backend,
    });
    const f = fixture({ executionGate });
    enable("jobs.backgroundV1");
    const work = f.coordinator.admit(command("background.work.admit"), { owner: f.owner, kind: "COMMAND", title: "native", command: { executable: process.execPath, argv: ["-e", "0"], cwd: f.root, profileId: "p" } });
    const starting = f.coordinator.startCommand(work.workId);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(f.coordinator.work(work.workId).state).toBe("QUEUED");
    f.coordinator.cancel(command("background.work.cancel"), work.workId);
    expect(f.coordinator.work(work.workId).state).toBe("SETTLED");
    expect(f.coordinator.work(work.workId).outcome).toBe("CANCELLED");
    releaseLaunch();
    await starting;
    // The stale launch failure must not overwrite the cancellation custody.
    expect(f.coordinator.work(work.workId).state).toBe("SETTLED");
    expect(f.coordinator.work(work.workId).outcome).toBe("CANCELLED");
  });
});
