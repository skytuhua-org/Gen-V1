import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../packages/core/service.ts";
import { Store } from "../packages/storage/store.ts";
import type { ArtifactRecord, RuntimeAdapter, RuntimeCallbacks, RunContext, StartRun, Thread } from "../packages/contracts/index.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function setup() {
 const base = mkdtempSync(join(tmpdir(), "harness-artifact-restore-"));
 const store = new Store(join(base, "state"));
 let callbacks: RuntimeCallbacks; let run: StartRun;
 const runtime: RuntimeAdapter = { configure: c => { callbacks = c; }, models: async () => [{ id: "test/model", provider: "test", name: "Test model" }], start: async r => { run = r; }, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };
 const service = new Service(store, runtime); await service.recover();
 cleanups.push(async () => { await service.dispose(); store.close(); rmSync(base, { recursive: true, force: true }); });
 const send = (type: string, payload: Record<string, unknown> = {}, threadId?: string, id = crypto.randomUUID()) => service.command({ id, type, payload, threadId });
 const first = await send("thread.create", { title: "A" }); const threadId = (first.result as Thread).id;
 return { service, store, send, threadId, events: () => callbacks!, run: () => run!, ctx: () => ({ threadId, runId: run.runId, epoch: run.epoch }) as RunContext };
}

const spec = { root: "main", elements: { main: { type: "Text", props: { text: "Evidence" } } } };
async function presentedArtifact(x: Awaited<ReturnType<typeof setup>>) {
 await x.send("message.send", { content: "Inspect", modelId: "test/model" }, x.threadId);
 const presented = await x.service.tool({ name: "ui_present", args: { commandId: "present", title: "Evidence", spec, presentation: { width: "compact", frame: "card" } } }, x.ctx()) as { artifactId: string };
 return x.store.get<ArtifactRecord>("artifact", presented.artifactId)!;
}

describe("artifact.restore host command (#3142 T01)", () => {
 it("restores an archived artifact without mutating its durable identity or content", async () => {
  const x = await setup();
  const before = await presentedArtifact(x);
  await x.send("artifact.archive", { artifactId: before.id }, x.threadId);
  expect(x.store.get<ArtifactRecord>("artifact", before.id)?.lifecycle).toBe("archived");

  const receipt = await x.send("artifact.restore", { artifactId: before.id }, x.threadId);
  const restored = receipt.result as ArtifactRecord;
  expect(restored).toMatchObject({
   id: before.id, threadId: before.threadId, messageId: before.messageId, title: before.title,
   revision: before.revision, spec: before.spec, widget: before.widget, bindings: before.bindings, actions: before.actions,
   stateId: before.stateId, catalogVersion: before.catalogVersion, lifecycle: "active", placement: before.placement, pinned: before.pinned,
   presentation: before.presentation,
  });
  expect(x.store.get<ArtifactRecord>("artifact", before.id)).toMatchObject({ lifecycle: "active", revision: before.revision, stateId: before.stateId, messageId: before.messageId });
  expect(x.store.snapshot().artifacts.find(artifact => artifact.id === before.id)?.lifecycle).toBe("active");
 });

 it("rejects unknown, active, and cross-thread artifact restores", async () => {
  const x = await setup();
  const artifact = await presentedArtifact(x);
  await expect(x.send("artifact.restore", { artifactId: "missing" }, x.threadId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(x.send("artifact.restore", { artifactId: artifact.id }, x.threadId)).rejects.toMatchObject({ code: "INVALID_INPUT" });

  const other = (await x.send("thread.create", { title: "Other" })).result as Thread;
  await x.send("artifact.archive", { artifactId: artifact.id }, x.threadId);
  await expect(x.send("artifact.restore", { artifactId: artifact.id }, other.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(x.store.get<ArtifactRecord>("artifact", artifact.id)?.lifecycle).toBe("archived");
 });
});
