import { afterEach, expect, it, vi } from "vitest";
import { link, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../packages/storage/store.ts";
import { checkpointScope } from "../packages/workspace/edit-journal.ts";
import { CheckpointService, unifiedDiff } from "../packages/workspace/checkpoints.ts";
import { withPathGuard } from "../packages/core/file-access.ts";
import { readCheckpointDetail, readCheckpointList, readCheckpointReview } from "../apps/web/src/file-checkpoint-api.ts";
import type { CheckpointOwner } from "../apps/web/src/file-checkpoint-api.ts";

// Deterministic fault injection at the single file-replacement seam: a test can
// tamper with or abort the destination write the moment a restore lands.
const fault = vi.hoisted(() => ({ onReplace: undefined as undefined | ((destination: string) => Promise<void> | void) }));
vi.mock("../packages/core/file-access.ts", async (importActual) => {
  const actual = await importActual<typeof import("../packages/core/file-access.ts")>();
  return {
    ...actual,
    replaceOwnedFile: async (source: string, destination: string, identity: { dev: bigint; ino: bigint }, sha256: string, signal: AbortSignal, expectedDestinationHash?: string) => {
      await actual.replaceOwnedFile(source, destination, identity, sha256, signal, expectedDestinationHash);
      if (fault.onReplace) await fault.onReplace(destination);
    },
  };
});

const roots: string[] = [];
const stores: Store[] = [];
afterEach(async () => {
  fault.onReplace = undefined;
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "harness-checkpoint-v3-"));
  roots.push(root);
  const store = new Store(join(root, "state"));
  stores.push(store);
  const project = join(root, "project");
  await mkdir(project);
  const service = new CheckpointService(store);
  const owner = checkpointScope({ projectId: "project", threadId: "thread", workingCopyId: "wc-1", binding: { path: project } });
  return { root, store, project, service, owner };
}

const adapter = (owner: CheckpointOwner) => owner;

it("captures approved files and keeps excluded files visible as outside coverage", async () => {
  const { project, service, owner } = await fixture();
  await writeFile(join(project, "code.ts"), "export const a = 1;\n");
  await writeFile(join(project, ".env"), "TOKEN=secret\n");
  await writeFile(join(project, "blob.bin"), Buffer.from([0, 1, 2, 0, 3]));
  const checkpoint = await service.create({ owner, root: project, paths: ["code.ts", ".env", "blob.bin"], label: "cut-1" });
  expect(checkpoint.files.map((file) => file.path)).toEqual(["code.ts"]);
  expect(checkpoint.exclusions).toEqual([
    { path: ".env", reason: "secret" },
    { path: "blob.bin", reason: "binary" },
  ]);
  // The provider payloads satisfy the frozen adapter contract.
  const list = readCheckpointList(await service.list(owner), adapter(owner));
  expect(list.items).toHaveLength(1);
  const detail = readCheckpointDetail(await service.detail(owner, checkpoint.id), adapter(owner), list.items[0]!);
  const env = detail.files.find((file) => file.path === ".env")!;
  expect(env.restorable).toBe(false);
  expect(env.reason).toBe("unsupported");
  expect(detail.files.find((file) => file.path === "code.ts")!.restorable).toBe(true);
});

it("reviews a checkpoint with bounded side-by-side diffs", async () => {
  const { project, service, owner } = await fixture();
  await writeFile(join(project, "code.ts"), "old\nshared\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["code.ts"] });
  await writeFile(join(project, "code.ts"), "new\nshared\n");
  const detail = readCheckpointDetail(await service.detail(owner, checkpoint.id), adapter(owner), (await service.list(owner)).items[0]!);
  const review = readCheckpointReview(await service.review(owner, checkpoint.id, { paths: ["code.ts"], root: project }), adapter(owner), detail.checkpoint, ["code.ts"]);
  const file = review.files[0]!;
  expect(file.status).toBe("ready");
  // The diff shows what restoring changes: current (-) becomes target (+).
  expect(file.diff).toContain("-new");
  expect(file.diff).toContain("+old");
});

it("does not let malformed foreign checkpoints block another owner's history", async () => {
  const { project, service, owner, store } = await fixture();
  await writeFile(join(project, "code.ts"), "old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["code.ts"] });
  const foreignOwner = checkpointScope({ projectId: "project", threadId: "foreign-thread", workingCopyId: "wc-foreign", binding: { path: project } });
  store.internal("fixture.foreign-checkpoints", "foreign-thread", () => {
    store.put("workspaceCheckpoint", "chk-foreign-corrupt", "foreign-thread", { ...checkpoint, id: "chk-foreign-corrupt", scope: foreignOwner, files: null });
    store.put("workspaceCheckpoint", "chk-foreign-legacy", null, { ...checkpoint, id: "chk-foreign-legacy", scope: foreignOwner });
  });
  const list = await service.list(owner);
  expect(list.items.map(item => item.id)).toEqual([checkpoint.id]);
});

it("fails closed on malformed durable checkpoint evidence before restore decisions", async () => {
  const { project, service, owner, store } = await fixture();
  await writeFile(join(project, "code.ts"), "old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["code.ts"] });
  store.internal("fixture.corrupt-checkpoint", owner.threadId, () => store.put("workspaceCheckpoint", checkpoint.id, owner.threadId, { ...checkpoint, files: null }));
  await expect(service.detail(owner, checkpoint.id)).rejects.toMatchObject({ code: "WORKSPACE_CHECKPOINT_STORE_INVALID" });
});

it("fails closed on malformed durable restore-plan evidence before any write", async () => {
  const { project, service, owner, store } = await fixture();
  await writeFile(join(project, "code.ts"), "old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["code.ts"] });
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["code.ts"], approvalId: "approval-corrupt" });
  store.internal("fixture.corrupt-plan", owner.threadId, () => store.put("workspaceRestorePlan", plan.id, owner.threadId, { ...plan, selectedPaths: null }));
  await expect(service.applyRestore(owner, { planId: plan.id, approvalId: "approval-corrupt", root: project })).rejects.toMatchObject({ code: "WORKSPACE_CHECKPOINT_STORE_INVALID" });
  expect((await readFile(join(project, "code.ts"), "utf8"))).toBe("old\n");
});

it("restores selected paths exactly with a recorded pre-restore checkpoint", async () => {
  const { project, service, owner, store } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  await writeFile(join(project, "b.txt"), "b-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt", "b.txt"] });
  await writeFile(join(project, "a.txt"), "a-new\n");
  await writeFile(join(project, "b.txt"), "b-new\n");
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt"], approvalId: "approval-1" });
  expect(plan.state).toBe("PREVIEW");
  const applied = await service.applyRestore(owner, { planId: plan.id, approvalId: "approval-1", root: project });
  expect(applied.state).toBe("APPLIED");
  expect(applied.preRestoreCheckpointId).toBeTruthy();
  expect((await readFile(join(project, "a.txt"), "utf8"))).toBe("a-new\n".replace("a-new", "a-old"));
  expect((await readFile(join(project, "b.txt"), "utf8"))).toBe("b-new\n");
  const backup = store.get<{ id: string }>("workspaceCheckpoint", applied.preRestoreCheckpointId!);
  expect(backup).toBeTruthy();
});

it("rolls written files back on a conflict and reports CONFLICT", async () => {
  const { project, service, owner } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  await writeFile(join(project, "b.txt"), "b-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt", "b.txt"] });
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt", "b.txt"], approvalId: "approval-2" });
  // External change lands between preview and apply on the second file only.
  await writeFile(join(project, "b.txt"), "b-external\n");
  const applied = await service.applyRestore(owner, { planId: plan.id, approvalId: "approval-2", root: project });
  expect(applied.state).toBe("CONFLICT");
  expect(applied.conflicts).toEqual(["b.txt"]);
  // The applied file was rolled back to its preview bytes.
  expect((await readFile(join(project, "a.txt"), "utf8"))).toBe("a-old\n");
  expect((await readFile(join(project, "b.txt"), "utf8"))).toBe("b-external\n");
});

it("recreates a file the working copy deleted", async () => {
  const { project, service, owner } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt"] });
  await rm(join(project, "a.txt"));
  const review = await service.review(owner, checkpoint.id, { paths: ["a.txt"], root: project });
  expect(review.files[0]!.status).toBe("missing");
  expect(review.files[0]!.targetHash).toBeTruthy();
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt"], approvalId: "approval-del" });
  const applied = await service.applyRestore(owner, { planId: plan.id, approvalId: "approval-del", root: project });
  expect(applied.state).toBe("APPLIED");
  expect((await readFile(join(project, "a.txt"), "utf8"))).toBe("a-old\n");
});

it("conflicts rather than overwrite content the recovery checkpoint cannot hold", async () => {
  const { project, service, owner } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  await writeFile(join(project, "b.txt"), "b-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt", "b.txt"] });
  // a.txt is now binary: the pre-restore checkpoint cannot back it up.
  await writeFile(join(project, "a.txt"), Buffer.from([0, 1, 2, 0, 3]));
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt", "b.txt"], approvalId: "approval-bin" });
  const applied = await service.applyRestore(owner, { planId: plan.id, approvalId: "approval-bin", root: project });
  expect(applied.state).toBe("CONFLICT");
  expect(applied.conflicts).toEqual(["a.txt"]);
  expect(Buffer.from(await readFile(join(project, "a.txt")))).toEqual(Buffer.from([0, 1, 2, 0, 3]));
  expect((await readFile(join(project, "b.txt"), "utf8"))).toBe("b-old\n");
});

it("requires the exact approval for a restore plan", async () => {
  const { project, service, owner } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt"] });
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt"], approvalId: "approval-3" });
  await expect(service.applyRestore(owner, { planId: plan.id, approvalId: "wrong", root: project })).rejects.toMatchObject({ code: "CAPABILITY_DENIED" });
});

it("refuses restore of a checkpoint whose blobs expired and reports MISSING blobs", async () => {
  const { project, service, owner, store, root } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt"] });
  const blob = join(root, "state", "checkpoint-store", "blobs", checkpoint.files[0]!.blobRef);
  await rm(blob);
  const detail = await service.detail(owner, checkpoint.id);
  expect(detail.files[0]!.bytes).toBe(0);
  expect(store.get<{ retention: string }>("workspaceCheckpoint", checkpoint.id)!.retention).toBe("MISSING");
  await expect(service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt"], approvalId: "x" })).rejects.toMatchObject({ code: "CAPABILITY_DENIED" });
});

it("collects unreferenced blobs only", async () => {
  const { project, service, owner, store } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt"] });
  const orphan = join(store.dataDir, "checkpoint-store", "blobs", "0".repeat(64));
  await mkdir(join(store.dataDir, "checkpoint-store", "blobs"), { recursive: true });
  await writeFile(orphan, "orphan");
  const result = await service.collectGarbage();
  expect(result.removed).toBe(1);
  await expect(readFile(join(store.dataDir, "checkpoint-store", "blobs", checkpoint.files[0]!.blobRef))).resolves.toBeTruthy();
  await expect(readFile(orphan)).rejects.toThrow();
});

it("provisions only manifest-pinned non-secret files", async () => {
  const { service, root } = await fixture();
  const source = join(root, "source");
  const target = join(root, "target");
  await mkdir(source);
  await mkdir(target);
  await writeFile(join(target, "example.json"), Buffer.alloc(1024 * 1024 + 1, 65));
  await writeFile(join(source, "example.json"), '{ "ok": true }\n');
  const { createHash } = await import("node:crypto");
  const digest = createHash("sha256").update(await readFile(join(source, "example.json"))).digest("hex");
  const manifest = { version: 1 as const, id: "manifest-1", entries: [{ path: "example.json", digest, bytes: Buffer.byteLength('{ "ok": true }\n') }], approvedBy: "reviewer-1" };
  const result = await service.provisionManifest(manifest, source, target);
  expect(result.copied).toEqual(["example.json"]);
  expect((await readFile(join(target, "example.json"), "utf8"))).toBe('{ "ok": true }\n');
  await expect(service.provisionManifest({ ...manifest, entries: [{ path: ".env", digest, bytes: 10 }] }, source, target)).rejects.toMatchObject({ code: "CAPABILITY_DENIED" });
});

it("selects exactly one repository or an approved recipe in a group", async () => {
  const { service, store } = await fixture();
  const identity = { dev: "1", ino: "2" };
  const group = {
    version: 1 as const,
    id: "group-1",
    repositories: [
      { repositoryId: "repo-a", worktreeBinding: "a".repeat(64), commonDirectoryIdentity: identity },
      { repositoryId: "repo-b", worktreeBinding: "b".repeat(64), commonDirectoryIdentity: identity },
    ],
  };
  expect(service.selectRepository(group, { repositoryId: "repo-a" }).map((entry) => entry.repositoryId)).toEqual(["repo-a"]);
  expect(() => service.selectRepository(group, {})).toThrow(expect.objectContaining({ code: "CAPABILITY_DENIED" }));
  expect(() => service.selectRepository(group, { repositoryId: "repo-c" })).toThrow(expect.objectContaining({ code: "CAPABILITY_DENIED" }));
  store.internal("fixture.recipe", null, () => store.put("workspaceRepositoryRecipe", "recipe-1", null, { id: "recipe-1", repositories: ["repo-a", "repo-b"] }));
  expect(service.selectRepository(group, { recipeId: "recipe-1" })).toHaveLength(2);
});

it("stops on cancellation after the first write and reports PARTIAL_RECOVERY_REQUIRED", async () => {
  const { project, service, owner, store } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  await writeFile(join(project, "b.txt"), "b-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt", "b.txt"] });
  await writeFile(join(project, "a.txt"), "a-new\n");
  await writeFile(join(project, "b.txt"), "b-new\n");
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt", "b.txt"], approvalId: "approval-cancel" });
  const controller = new AbortController();
  fault.onReplace = (destination) => {
    if (destination.endsWith("a.txt")) {
      fault.onReplace = undefined;
      controller.abort();
    }
  };
  await expect(service.applyRestore(owner, { planId: plan.id, approvalId: "approval-cancel", root: project, signal: controller.signal })).rejects.toMatchObject({ code: "CANCELLED" });
  // The cancelled run can no longer verify or revert its write: the plan is
  // terminal as PARTIAL and the restored bytes are preserved, never clobbered.
  expect(store.get<{ state: string }>("workspaceRestorePlan", plan.id)!.state).toBe("PARTIAL_RECOVERY_REQUIRED");
  expect((await readFile(join(project, "a.txt"), "utf8"))).toBe("a-old\n");
  expect((await readFile(join(project, "b.txt"), "utf8"))).toBe("b-new\n");
});

it("preserves both versions and reports PARTIAL_RECOVERY_REQUIRED when a write is edited during rollback", async () => {
  const { project, service, owner } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  await writeFile(join(project, "b.txt"), "b-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt", "b.txt"] });
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt", "b.txt"], approvalId: "approval-race" });
  // External change lands between preview and apply on b.txt (conflict), and a
  // second writer edits a.txt the instant this restore's write lands.
  await writeFile(join(project, "b.txt"), "b-external\n");
  fault.onReplace = async (destination) => {
    if (destination.endsWith("a.txt")) {
      fault.onReplace = undefined;
      await writeFile(destination, "a-external-edit\n");
    }
  };
  const applied = await service.applyRestore(owner, { planId: plan.id, approvalId: "approval-race", root: project });
  expect(applied.state).toBe("PARTIAL_RECOVERY_REQUIRED");
  expect(applied.conflicts).toEqual(["b.txt"]);
  // Rollback refuses to clobber bytes this operation did not write.
  expect((await readFile(join(project, "a.txt"), "utf8"))).toBe("a-external-edit\n");
  expect((await readFile(join(project, "b.txt"), "utf8"))).toBe("b-external\n");
});

it("refuses to re-apply a plan left APPLYING by a killed process", async () => {
  const { project, service, owner, store } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt"] });
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt"], approvalId: "approval-kill" });
  // A process kill mid-apply leaves the durable plan APPLYING; a second apply
  // must refuse rather than blindly retry.
  store.internal("fixture.killed", "thread", () => {
    const latest = store.get<{ state: string }>("workspaceRestorePlan", plan.id)!;
    store.put("workspaceRestorePlan", plan.id, "thread", { ...latest, state: "APPLYING" });
  });
  await expect(service.applyRestore(owner, { planId: plan.id, approvalId: "approval-kill", root: project })).rejects.toMatchObject({ code: "REVISION_CHANGED" });
  expect(store.get<{ state: string }>("workspaceRestorePlan", plan.id)!.state).toBe("APPLYING");
  expect((await readFile(join(project, "a.txt"), "utf8"))).toBe("a-old\n");
});

it("preserves a destination created between preview and apply instead of clobbering it", async () => {
  const { project, service, owner } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt"] });
  await rm(join(project, "a.txt"));
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt"], approvalId: "approval-appear" });
  // Another writer lands the path between preview and apply; those bytes have
  // no recovery backup, so the link path must conflict rather than rename over.
  await writeFile(join(project, "a.txt"), "a-foreign\n");
  const applied = await service.applyRestore(owner, { planId: plan.id, approvalId: "approval-appear", root: project });
  expect(applied.state).toBe("CONFLICT");
  expect(applied.conflicts).toEqual(["a.txt"]);
  expect((await readFile(join(project, "a.txt"), "utf8"))).toBe("a-foreign\n");
  expect((await readdir(project)).filter((name) => name.startsWith(".gen-restore-"))).toEqual([]);
});

it("reports a conflict when a selected path disappears between preview and apply", async () => {
  const { project, service, owner } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt"] });
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt"], approvalId: "approval-vanish" });
  await rm(join(project, "a.txt"));
  const applied = await service.applyRestore(owner, { planId: plan.id, approvalId: "approval-vanish", root: project });
  expect(applied.state).toBe("CONFLICT");
  expect(applied.conflicts).toEqual(["a.txt"]);
  await expect(readFile(join(project, "a.txt"))).rejects.toThrow();
});

it("lets at most one of two outstanding restores write the same paths", async () => {
  const { project, service, owner } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt"] });
  await writeFile(join(project, "a.txt"), "a-new\n");
  // Both plans were approved against the same recorded preimage.
  const first = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt"], approvalId: "approval-dual-1" });
  const second = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt"], approvalId: "approval-dual-2" });
  const appliedFirst = await service.applyRestore(owner, { planId: first.id, approvalId: "approval-dual-1", root: project });
  expect(appliedFirst.state).toBe("APPLIED");
  // The second plan's recorded preimage no longer matches disk, so it
  // conflicts and leaves the first restore's bytes untouched.
  const appliedSecond = await service.applyRestore(owner, { planId: second.id, approvalId: "approval-dual-2", root: project });
  expect(appliedSecond.state).toBe("CONFLICT");
  expect(appliedSecond.conflicts).toEqual(["a.txt"]);
  expect((await readFile(join(project, "a.txt"), "utf8"))).toBe("a-old\n");
});

it("refuses a restore plan under a different scope", async () => {
  const { project, service, owner } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt"] });
  const plan = await service.planRestore(owner, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt"], approvalId: "approval-scope" });
  const other = checkpointScope({ projectId: "project", threadId: "thread", workingCopyId: "wc-2", binding: { path: project } });
  await expect(service.applyRestore(other, { planId: plan.id, approvalId: "approval-scope", root: project })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service.planRestore(other, { checkpointId: checkpoint.id, root: project, selectedPaths: ["a.txt"], approvalId: "approval-scope" })).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("keeps recorded file identities durable across a store reopen", async () => {
  const { project, service, owner, store } = await fixture();
  await writeFile(join(project, "a.txt"), "a-old\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["a.txt"] });
  expect(checkpoint.files[0]!.identity).toBeTruthy();
  // Take the store out of shared cleanup before the reopen: close() is not idempotent.
  stores.splice(stores.indexOf(store), 1);
  store.close();
  const reopened = new Store(store.dataDir);
  stores.push(reopened);
  const service2 = new CheckpointService(reopened);
  const listed = await service2.list(owner);
  const detail = await service2.detail(owner, checkpoint.id);
  expect(listed.items[0]!.id).toBe(checkpoint.id);
  expect(detail.files[0]!.path).toBe("a.txt");
  const persisted = reopened.get<{ files: { path: string; identity: { dev: string; ino: string } | null }[] }>("workspaceCheckpoint", checkpoint.id)!;
  expect(persisted.files[0]!.identity).toEqual(checkpoint.files[0]!.identity);
});

it("emits unified diffs whose headers, counts and markers apply to the exact bytes", () => {
  // A middle edit keeps context on both sides and reports real start lines.
  expect(unifiedDiff("f.txt", Buffer.from("a\nb\nc\n"), Buffer.from("a\nB\nc\n")).diff)
    .toBe("--- a/f.txt\n+++ b/f.txt\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n");
  // Appending at EOF must not re-emit the phantom line that a trailing newline splits into.
  const before = Array.from({ length: 20 }, (_, index) => `line${index + 1}`).join("\n") + "\n";
  expect(unifiedDiff("f.txt", Buffer.from(before), Buffer.from(before + "E1\nE2\n")).diff)
    .toBe("--- a/f.txt\n+++ b/f.txt\n@@ -18,3 +18,5 @@\n line18\n line19\n line20\n+E1\n+E2\n");
  // Gaining the final newline is a change to that line, never shared context.
  expect(unifiedDiff("f.txt", Buffer.from("a\nb"), Buffer.from("a\nb\n")).diff)
    .toBe("--- a/f.txt\n+++ b/f.txt\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+b\n");
  // Identical bytes report no diff; a new file starts its hunk at 0,0.
  expect(unifiedDiff("f.txt", null, Buffer.from(""))).toEqual({ diff: null, truncated: false });
  expect(unifiedDiff("f.txt", null, Buffer.from("x\n")).diff).toBe("--- a/f.txt\n+++ b/f.txt\n@@ -0,0 +1,1 @@\n+x\n");
});

it("clips checkpoint diff previews at a complete UTF-8 scalar within the byte limit", () => {
  const prefix = "--- a/f.txt\n+++ b/f.txt\n@@ -0,0 +1,1 @@\n+";
  const pad = "x".repeat(128 * 1024 - Buffer.byteLength(prefix) - 1);
  const result = unifiedDiff("f.txt", null, Buffer.from(pad + "😀 tail\n"));
  expect(result.truncated).toBe(true);
  expect(result.diff?.endsWith("x")).toBe(true);
  expect(Buffer.byteLength(result.diff!)).toBeLessThanOrEqual(128 * 1024);
});

it("reports no change for identical files beyond the line comparison limit", () => {
  const text = Array.from({ length: 2_100 }, (_, index) => `line ${index}\n`).join("");
  expect(unifiedDiff("large.txt", Buffer.from(text), Buffer.from(text))).toEqual({ diff: null, truncated: false });
});


// These exercise the real Windows guard and replacement implementation, unlike
// the deterministic sharing/custody model in checkpoint-store-atomic-v3.
it.runIf(process.platform === "win32")("keeps a natively pinned blob intact, republishes a fresh object after release, and repairs corrupt bytes", async () => {
  const { project, service, owner, store } = await fixture();
  const bytes = Buffer.from("native checkpoint bytes\n");
  await writeFile(join(project, "native.txt"), bytes);
  const first = await service.create({ owner, root: project, paths: ["native.txt"] });
  const ref = first.files[0]!.blobRef;
  const blob = join(store.dataDir, "checkpoint-store", "blobs", ref);
  const identity = await lstat(blob, { bigint: true });
  // A same-content write attempted under a native pin fails closed at guard
  // acquisition, but the shared guard child's native failure then poisons the
  // outer pin's own release — correct fail-closed infrastructure behavior that
  // cannot be asserted from inside a nested pin scope. The deterministic
  // sharing/custody suite covers the write-under-contention contract instead;
  // here the pinned object itself must stay byte- and identity-intact.
  await withPathGuard([{ path: blob, leaf: true, readOnly: true }], new AbortController().signal, async () => {
    expect(await readFile(blob)).toEqual(bytes);
    expect((await lstat(blob, { bigint: true })).ino).toBe(identity.ino);
  });
  // Republish-always: the same verified bytes install as a fresh inode, never
  // a reuse of the object a collection pass may already be acting on.
  const republished = await service.createFromBytes({ owner, files: [{ path: "native.txt", data: bytes }] });
  expect(republished.files[0]!.blobRef).toBe(ref);
  expect((await lstat(blob, { bigint: true })).ino).not.toBe(identity.ino);
  await writeFile(blob, "partial");
  await service.detail(owner, first.id);
  expect(store.get<{ retention: string }>("workspaceCheckpoint", first.id)!.retention).toBe("MISSING");
  const repaired = await service.create({ owner, root: project, paths: ["native.txt"] });
  expect(repaired.files[0]!.blobRef).toBe(ref);
  expect(await readFile(blob)).toEqual(bytes);
  expect((await service.detail(owner, repaired.id)).files[0]!.restorable).toBe(true);
  expect(store.get<{ retention: string }>("workspaceCheckpoint", first.id)!.retention).toBe("MISSING");
  expect((await readdir(join(store.dataDir, "checkpoint-store", "blobs"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it.runIf(process.platform === "win32")("demotes a blob rejected by native hardlink custody before its read callback", async () => {
  const { project, service, owner, store } = await fixture();
  await writeFile(join(project, "linked.txt"), "retained bytes\n");
  const checkpoint = await service.create({ owner, root: project, paths: ["linked.txt"] });
  const blob = join(store.dataDir, "checkpoint-store", "blobs", checkpoint.files[0]!.blobRef);
  const twin = join(store.dataDir, "checkpoint-store", "twin");
  await link(blob, twin);
  const detail = await service.detail(owner, checkpoint.id);
  expect(detail.files[0]!.bytes).toBe(0);
  expect(store.get<{ retention: string }>("workspaceCheckpoint", checkpoint.id)!.retention).toBe("MISSING");
  await expect(service.create({ owner, root: project, paths: ["linked.txt"] })).rejects.toMatchObject({ code: "CAPABILITY_DENIED" });
  expect(await readFile(twin, "utf8")).toBe("retained bytes\n");
});

it("uses three exterior lines around each checkpoint diff hunk and joins meeting context windows", () => {
  const lines = Array.from({ length: 26 }, (_, i) => `line ${i + 1}`);
  const bytes = (items: string[]) => Buffer.from(items.join("\n") + "\n");
  const before = bytes(lines);
  const replace = (first: number, last: number) => lines.map((line, i) => i + 1 >= first && i + 1 <= last ? `changed ${i + 1}` : line);
  const separated = replace(15, 18);
  separated[4] = "changed 5";
  const diff = unifiedDiff("note.txt", before, bytes(separated)).diff!;
  expect(diff.match(/^@@[^\n]+/gm)).toEqual(["@@ -2,7 +2,7 @@", "@@ -12,10 +12,10 @@"]);
  expect(diff).toContain("+changed 5\n line 6\n line 7\n line 8\n@@");
  expect(diff).toContain("+changed 18\n line 19\n line 20\n line 21\n");
  expect(diff).not.toContain("\n line 9\n");
  const touching = replace(12, 12);
  touching[4] = "changed 5";
  const joined = unifiedDiff("note.txt", before, bytes(touching)).diff!;
  expect(joined.match(/^@@[^\n]+/gm)).toEqual(["@@ -2,14 +2,14 @@"]);
  expect(joined).toContain("+changed 12\n line 13\n line 14\n line 15\n");
});

it("reports a checkpoint preview as unavailable for changed bytes outside UTF-8", () => {
  const before = Buffer.from("café\n", "latin1"), after = Buffer.from("cafè\n", "latin1");
  expect(before.equals(after)).toBe(false);
  expect(unifiedDiff("legacy.txt", before, after)).toEqual({
    diff: "Text preview unavailable for non-UTF-8 file legacy.txt.", truncated: true,
  });
  expect(unifiedDiff("legacy.txt", before, Buffer.from(before))).toEqual({ diff: null, truncated: false });
  expect(unifiedDiff("utf8.txt", Buffer.from("caf�\n"), Buffer.from("café\n"))).toMatchObject({
    diff: expect.stringContaining("-caf�\n+café"), truncated: false,
  });
});
