import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../packages/core/service.ts";
import { Store } from "../packages/storage/store.ts";
import type { RuntimeAdapter } from "../packages/contracts/index.ts";

// #3700 — production collection outcomes must be visible to operators: the
// recovery-time pass records a bounded durable receipt with counters only,
// never paths or content, so successful collection, skips, deferrals and
// failures are distinguishable after the fact.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async()=>{for(const cleanup of cleanups.splice(0))await cleanup()});

it("records a bounded durable receipt for the recovery-time collection pass", async () => {
 const base = mkdtempSync(join(tmpdir(), "harness-gc-visibility-"));
 const store = new Store(join(base, "state"));
 const runtime: RuntimeAdapter = { configure: () => {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };
 const service = new Service(store, runtime);
 cleanups.push(async () => { await service.dispose().catch(() => {}); store.close(); rmSync(base, { recursive: true, force: true }); });
 await service.recover();
 const receipts = store.eventsAfter(0).filter(event => event.type === "storage.gc.completed");
 expect(receipts).toHaveLength(1);
 const detail = JSON.stringify(receipts[0]);
 expect(detail).toContain("checkpointBlobs");
 expect(detail).toContain("journalBlobs");
 // Bounded shape: counters only, no absolute paths or blob content.
 expect(detail).not.toContain(base);
});
