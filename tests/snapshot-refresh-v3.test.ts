import { expect, it } from "vitest";
import type { Snapshot } from "../packages/contracts/index.ts";
import { createSnapshotRefresh } from "../apps/web/src/snapshot-events.ts";

// Fixtures for the structural-refresh audit (H7): a patchable delta that lands
// while a structural refetch is in flight must not silently consume the
// invalidation — the refresh has to re-fetch until the structural change is
// actually applied, with the fetch count bounded.
const snap = (seq: number): Snapshot =>
  ({ seq, messages: [], threads: [], artifacts: [], userStates: [], data: [], requests: [], operations: [], resources: [], usage: {}, settings: { theme: "system", modelId: null }, activeThreadId: null }) as Snapshot;

const harness = (maxStaleRefetches?: number) => {
  // The live sequence mirrors what App.tsx does: apply only accepts a snapshot
  // that is not older than the current state, and patched events push it forward.
  let seq = 0;
  let fetches = 0;
  const deferred: Array<{ seq: number; resolve: (value: Snapshot) => void }> = [];
  const applied: number[] = [];
  const control = createSnapshotRefresh({
    fetchSnapshot: () => {
      fetches += 1;
      return new Promise<Snapshot>((resolve) => deferred.push({ seq: -1, resolve }));
    },
    applySnapshot: (value) => {
      if (value.seq >= seq) { seq = value.seq; applied.push(value.seq); }
    },
    currentSeq: () => seq,
    maxStaleRefetches,
  });
  return {
    control,
    applied,
    fetches: () => fetches,
    seq: () => seq,
    // Resolve the oldest in-flight fetch with a snapshot captured at `captured`,
    // then let a patchable delta advance the live sequence to `patched` first —
    // the exact interleaving that used to drop the structural change.
    async interleave(captured: number, patched: number | null) {
      const pending = deferred.shift();
      if (!pending) throw new Error("no fetch in flight");
      if (patched !== null) seq = Math.max(seq, patched);
      pending.resolve(snap(captured));
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
};

it("re-fetches when a mid-flight delta makes the structural snapshot stale", async () => {
  const h = harness();
  const refresh = h.control.refresh();
  // Fetch captured state at seq 5, but a delta advanced the live sequence to 6
  // before it resolved — the snapshot is dropped as stale. The invalidation must
  // survive: a second fetch at seq 7 carries the structural change and applies.
  await h.interleave(5, 6);
  expect(h.seq()).toBe(6);
  expect(h.fetches()).toBe(2);
  await h.interleave(7, null);
  await refresh;
  expect(h.seq()).toBe(7);
  expect(h.applied).toEqual([7]);
  expect(h.fetches()).toBe(2);
});

it("applies a fresh snapshot in one fetch when nothing interleaves", async () => {
  const h = harness();
  const refresh = h.control.refresh();
  await h.interleave(4, null);
  await refresh;
  expect(h.seq()).toBe(4);
  expect(h.fetches()).toBe(1);
});

it("bounds the fetch count when the stream never leaves a gap", async () => {
  const h = harness();
  const refresh = h.control.refresh();
  // Every fetch resolves behind a newer patched sequence — a continuously
  // streaming thread. Retries must stop at the bound instead of starving.
  for (let round = 0; round < 4; round += 1) {
    await h.interleave(1, 100 + round);
  }
  await refresh;
  expect(h.fetches()).toBe(1 + 3);
});

it("coalesces concurrent structural invalidations into one refresh chain", async () => {
  const h = harness();
  const first = h.control.refresh();
  const second = h.control.refresh();
  // Both callers join the same chain: the mid-flight invalidation forces one
  // re-read, never a parallel fetch storm, and both promises settle together.
  await h.interleave(9, null);
  expect(h.fetches()).toBe(2);
  await h.interleave(10, null);
  await Promise.all([first, second]);
  expect(h.fetches()).toBe(2);
  expect(h.seq()).toBe(10);
});

it("a structural invalidation raised mid-flight still re-reads after an applied fetch", async () => {
  const h = harness();
  const first = h.control.refresh();
  // While the first fetch is in flight another structural event arrives; the
  // coalesced flag forces one more read even when the first result applied.
  const second = h.control.refresh();
  await h.interleave(3, null);
  expect(h.fetches()).toBe(2);
  await h.interleave(8, null);
  await Promise.all([first, second]);
  expect(h.seq()).toBe(8);
  expect(h.fetches()).toBe(2);
});
