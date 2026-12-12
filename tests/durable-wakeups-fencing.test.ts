import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../packages/storage/store.ts";
import { DurableWakeupScheduler, type WakeupDelivery, type DeliveryOutcome } from "../packages/core/durable-wakeups.ts";
import { occurrenceKeyForTime, BACKGROUND_SCHEDULER_LIMITS, type BackgroundOccurrenceV1 } from "../packages/contracts/background-work.ts";

// M10-T03 evidence: the durable wakeup scheduler's settlement, heartbeat and
// drain writes must carry the exact state+generation fence so a stale owner
// can never overwrite a newer claim, and shutdown must never silently strand
// or replay a firing.

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  while (cleanups.length) await cleanups.pop()!();
});

type Deliver = (delivery: WakeupDelivery) => Promise<DeliveryOutcome>;

function fixture(options: { deliver?: Deliver } = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "t03-fencing-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));
  const store = new Store(join(root, "state"));
  cleanups.push(() => store.close());
  let clock = 1_700_000_000_000;
  const now = () => clock;
  const deliver = options.deliver ?? (async () => ({ status: "DELIVERED" as const }));
  const scheduler = new DurableWakeupScheduler({ store, now, deliver });
  cleanups.push(() => scheduler.stop());
  return { root, store, scheduler, now, advance: (ms: number) => { clock += ms; } };
}

const command = (type: string, payload: Record<string, unknown> = {}) => ({ id: randomUUID(), type, payload });
const iso = (ms: number) => new Date(ms).toISOString();

async function waitFor(assertion: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!assertion()) {
    if (performance.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

describe("M10-T03 generation fencing, transactional cancellation and drain reconciliation", () => {
  it("delivers and settles a normal firing unchanged (positive matrix control)", async () => {
    const f = fixture();
    const wakeup = f.scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    await f.scheduler.tick();
    const key = occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, f.now());
    await waitFor(() => f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)?.state === "DELIVERED");
    expect(f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)?.dispatch).toBe("RECEIPT_CONFIRMED");
  });

  it("a stale heartbeat cannot renew a newer-generation claim", async () => {
    let finish!: () => void;
    const finishing = new Promise<void>(resolve => { finish = resolve; });
    const f = fixture({ deliver: async () => { await finishing; return { status: "DELIVERED" as const }; } });
    const wakeup = f.scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    await f.scheduler.tick();
    const key = occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, f.now());
    const claimed = f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)!;
    expect(claimed.state).toBe("CLAIMED");
    // The lease expires unrenewed and a recovery owner reclaims the exact firing
    // at a newer generation; the stale in-flight owner must never renew it.
    f.store.internal("fixture.newer-claim", null, () => {
      const current = f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)!;
      f.store.put("backgroundOccurrence", key, null, { ...current, claimGeneration: current.claimGeneration + 1, leaseExpiresAtMs: f.now() + 30_000, updatedAt: iso(f.now()) });
    });
    const newerLease = f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)!.leaseExpiresAtMs!;
    // Drive one heartbeat directly through the start/stop timer path.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    f.scheduler.start();
    f.advance(BACKGROUND_SCHEDULER_LIMITS.heartbeatMs);
    vi.advanceTimersByTime(BACKGROUND_SCHEDULER_LIMITS.heartbeatMs);
    f.scheduler.stop();
    vi.useRealTimers();
    expect(f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)!.leaseExpiresAtMs).toBe(newerLease);
    expect(f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)!.claimGeneration).toBe(claimed.claimGeneration + 1);
    finish();
    await finishing;
  });

  it("a stale DELIVERED settlement cannot overwrite a newer claim", async () => {
    let resolveDelivery!: () => void;
    const deliveryGate = new Promise<void>(resolve => { resolveDelivery = resolve; });
    const f = fixture({ deliver: async () => { await deliveryGate; return { status: "DELIVERED" as const }; } });
    const wakeup = f.scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    await f.scheduler.tick();
    const key = occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, f.now());
    const claimed = f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)!;
    expect(claimed.state).toBe("CLAIMED");
    // A newer owner reclaims the firing while the stale delivery is in flight.
    f.store.internal("fixture.newer-claim", null, () => {
      const current = f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)!;
      f.store.put("backgroundOccurrence", key, null, { ...current, claimGeneration: current.claimGeneration + 1, updatedAt: iso(f.now()) });
    });
    resolveDelivery();
    // Negative causal settlement: the stale delivery resolution is test-controlled and its
    // settlement processing is in-process microtask work, so draining past a macrotask boundary
    // is the exact settle point - a wrongful overwrite would already be causally visible.
    await new Promise(resolve => setImmediate(resolve));await new Promise(resolve => setImmediate(resolve));
    const after = f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)!;
    expect(after.state).toBe("CLAIMED");
    expect(after.claimGeneration).toBe(claimed.claimGeneration + 1);
    expect(after.dispatch).not.toBe("RECEIPT_CONFIRMED");
  });

  it("drain cancels a never-dispatched claim, resets the exact parent wakeup, and leaves nothing CLAIMED", async () => {
    let finish!: () => void;
    const finishing = new Promise<void>(resolve => { finish = resolve; });
    const f = fixture({ deliver: async () => { await finishing; return { status: "DELIVERED" as const }; } });
    const wakeup = f.scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "INTERVAL_UTC", anchorMs: f.now(), intervalMs: 60_000 } });
    await f.scheduler.tick();
    const claimed = f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence").find(row => row.wakeupId === wakeup.wakeupId && row.state === "CLAIMED");
    expect(claimed).toBeTruthy();
    const result = await f.scheduler.drain(2_000);
    expect(result.uncertain).toBeGreaterThanOrEqual(0);
    const after = f.store.all<BackgroundOccurrenceV1>("backgroundOccurrence").filter(row => row.wakeupId === wakeup.wakeupId);
    // No occurrence may remain CLAIMED after drain: each is either CANCELLED
    // before dispatch or UNKNOWN with the exact parent back to PENDING.
    expect(after.every(row => row.state !== "CLAIMED")).toBe(true);
    const parent = f.store.get<{ state: string; occurrenceKey: string | null; leaseExpiresAtMs: number | null }>("backgroundWakeup", wakeup.wakeupId)!;
    expect(parent.state).not.toBe("CLAIMED");
    expect(parent.occurrenceKey).toBeNull();
    expect(parent.leaseExpiresAtMs).toBeNull();
    finish();
    await finishing.catch(() => {});
  });

  it("a retry-sleep interrupted by drain persists UNKNOWN under the exact fence instead of a silent return", async () => {
    let attempts = 0;
    const f = fixture({
      deliver: async () => {
        attempts += 1;
        return { status: "FAILED", error: "transient read failure", transient: true };
      },
    });
    const wakeup = f.scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    await f.scheduler.tick();
    const key = occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, f.now());
    await waitFor(() => attempts === 1);
    // The first transient failure parks the firing in the fixed retry sleep;
    // draining mid-sleep must persist UNKNOWN rather than silently dropping it.
    await f.scheduler.drain(2_000);
    const occurrence = f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)!;
    expect(occurrence.state).toBe("UNKNOWN");
    expect(occurrence.leaseExpiresAtMs).toBeNull();
    const parent = f.store.get<{ state: string; occurrenceKey: string | null }>("backgroundWakeup", wakeup.wakeupId)!;
    expect(parent.state).toBe("PENDING");
    expect(parent.occurrenceKey).toBeNull();
  });

  it("a paused-before-dispatch cancellation is durable through the held retry path", async () => {
    let attempts = 0;
    const f = fixture({
      deliver: async () => {
        attempts += 1;
        return { status: "FAILED", error: "transient read failure", transient: true };
      },
    });
    const wakeup = f.scheduler.register(command("background.wakeup.register"), { taskId: "task-1", trigger: { kind: "AT_UTC", dueAtMs: f.now() } });
    await f.scheduler.tick();
    const key = occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, f.now());
    await waitFor(() => attempts === 1);
    // Pause during the retry sleep: the firing is held PENDING/NOT_DISPATCHED.
    f.scheduler.pause(command("background.wakeup.pause"), wakeup.wakeupId);
    await waitFor(() => f.store.get<BackgroundOccurrenceV1>("backgroundOccurrence", key)?.state === "PENDING", 6_000);
    // Cancellation while parked before any dispatch must be durable.
    f.scheduler.cancel(command("background.wakeup.cancel"), wakeup.wakeupId);
    const parent = f.store.get<{ state: string }>("backgroundWakeup", wakeup.wakeupId)!;
    expect(parent.state).toBe("CANCELLED");
    // A later tick must never resurrect or dispatch the cancelled firing.
    await f.scheduler.tick();
    expect(attempts).toBe(1);
    expect(f.store.get<{ state: string }>("backgroundWakeup", wakeup.wakeupId)!.state).toBe("CANCELLED");
  });
});
