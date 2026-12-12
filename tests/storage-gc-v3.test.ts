import { afterEach, expect, it, vi } from "vitest";
import { chmod, mkdir, mkdtemp, readdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import { Store } from "../packages/storage/store.ts";
import { checkpointScope, EditJournal } from "../packages/workspace/edit-journal.ts";
import { CheckpointService } from "../packages/workspace/checkpoints.ts";
import { collectStorageGarbage, liveBlobRefs, STORAGE_GC_MATURITY_MS } from "../packages/workspace/storage-gc.ts";

// Deterministic custody boundary, matching the established checkpoint test
// convention: the native Windows guard/pin implementation is not the subject
// of these tests (collection logic is custody-independent), so the guard is a
// plain passthrough and replacement a verified rename.
vi.mock("../packages/core/file-access.ts", async (importActual) => {
  const actual = await importActual<typeof import("../packages/core/file-access.ts")>();
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const { createHash } = await import("node:crypto");
  const digestOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  return {
    ...actual,
    withPathGuard: async (_paths: unknown, signal: AbortSignal, action: (manifest: unknown) => Promise<unknown>) => {
      const { HarnessError } = await import("../packages/contracts/index.ts");
      if (signal.aborted) throw new HarnessError("CANCELLED", "Fixture operation cancelled");
      return action([]);
    },
    replaceOwnedFile: async (source: string, destination: string, identity: { dev: bigint; ino: bigint }, sha256: string, signal: AbortSignal) => {
      const { HarnessError } = await import("../packages/contracts/index.ts");
      if (signal.aborted) throw new HarnessError("CANCELLED", "Fixture operation cancelled");
      const info = await fs.lstat(source, { bigint: true });
      if (info.dev !== identity.dev || info.ino !== identity.ino || digestOf(await actual.readBoundFile(source, 8 * 1024 * 1024)) !== sha256)
        throw new HarnessError("CAPABILITY_DENIED", "Fixture replacement source changed");
      await fs.rename(source, destination);
    },
  };
});

// Controllable flush-failure injection for the durability-ordering
// regression tests: only the collector's imported binding is affected;
// CheckpointService internals keep calling their own module-local function.
const syncControl = vi.hoisted(() => ({ failNext: 0 }));
vi.mock("../packages/workspace/checkpoint-blobs.ts", async (importActual) => {
  const actual = await importActual<typeof import("../packages/workspace/checkpoint-blobs.ts")>();
  return {
    ...actual,
    syncDirectoryAndAncestors: async (directory: string, boundary: string) => {
      if (syncControl.failNext > 0) {
        syncControl.failNext -= 1;
        throw new Error("forced directory flush failure");
      }
      return actual.syncDirectoryAndAncestors(directory, boundary);
    },
  };
});

// #3700 (audit H14a,L-WS1): production collection of expired/orphaned blob
// data on disposable storage. Every fixture uses real CheckpointService /
// EditJournal writes against a real Store so liveness is exercised through
// the production reference shape, never a parallel fake.

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const roots: string[] = [];
const stores: Store[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "gen-gc-"));
  roots.push(root);
  const store = new Store(join(root, "state"));
  stores.push(store);
  const owner = checkpointScope({ projectId: "project", threadId: "thread", workingCopyId: "copy", binding: { path: "p" } });
  return { root, store, owner };
}
const blobRoot = (store: Store) => join(store.dataDir, "checkpoint-store", "blobs");
const journalRoot = (store: Store) => join(store.dataDir, "journal-blobs");
const age = async (path: string) => {
  const old = new Date(Date.now() - STORAGE_GC_MATURITY_MS - 60_000);
  await utimes(path, old, old);
};
/** Plant a digest-named orphan with correct content, aged past maturity. */
async function plantOrphan(root: string, bytes: Buffer, young = false) {
  await mkdir(root, { recursive: true });
  const target = join(root, digest(bytes));
  await writeFile(target, bytes);
  if (!young) await age(target);
  return target;
}
const gc = (store: Store, options: Record<string, unknown> = {}) => collectStorageGarbage(store, { settleMs: 0, ...options });

it("collects expired orphans and leaves live checkpoint blobs untouched", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const live = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: Buffer.from("live-bytes") }] });
  const orphanBytes = Buffer.from("orphan-from-crashed-writer");
  await plantOrphan(blobRoot(store), orphanBytes);
  const report = await gc(store);
  expect(report.checkpointBlobs.collected).toBe(1);
  expect(report.checkpointBlobs.live).toBe(1);
  expect(report.checkpointBlobs.bytesCollected).toBe(orphanBytes.length);
  expect((await readdir(blobRoot(store))).filter((name) => !name.startsWith(".harness"))).toEqual([live.files[0]!.blobRef]);
});

it("collects blobs referenced only by EXPIRED checkpoints but never while AVAILABLE", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: Buffer.from("expiring") }] });
  const ref = created.files[0]!.blobRef;
  const blobPath = join(blobRoot(store), ref);
  await age(blobPath);
  expect((await gc(store)).checkpointBlobs.collected).toBe(0);
  // Demote the record the way the retention lifecycle does, then re-run.
  const row = store.get<Record<string, unknown>>("workspaceCheckpoint", created.id)!;
  store.internal("test.demote", owner.threadId, () => {
    store.put("workspaceCheckpoint", created.id, owner.threadId, { ...row, retention: "EXPIRED" });
  });
  const report = await gc(store);
  expect(report.checkpointBlobs.collected).toBe(1);
  expect((await readdir(blobRoot(store))).filter((name) => !name.startsWith(".harness"))).toEqual([]);
});

it("a shared digest survives while any AVAILABLE checkpoint references it", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("shared-content");
  const first = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
  await checkpoints.createFromBytes({ owner, files: [{ path: "b.txt", data: bytes }] });
  const ref = first.files[0]!.blobRef;
  await age(join(blobRoot(store), ref));
  const row = store.get<Record<string, unknown>>("workspaceCheckpoint", first.id)!;
  store.internal("test.demote", owner.threadId, () => {
    store.put("workspaceCheckpoint", first.id, owner.threadId, { ...row, retention: "EXPIRED" });
  });
  expect((await gc(store)).checkpointBlobs.collected).toBe(0);
  expect((await readdir(blobRoot(store))).filter((name) => !name.startsWith(".harness"))).toEqual([ref]);
});

it("never collects a young unreferenced blob: the writer-in-flight window is maturity-gated", async () => {
  const { store } = await fixture();
  const youngPath = await plantOrphan(blobRoot(store), Buffer.from("writer-in-flight"), true);
  const report = await gc(store);
  expect(report.checkpointBlobs.collected).toBe(0);
  expect(report.checkpointBlobs.candidates).toBe(0);
  // Once the object is older than any possible write window, the same scan collects it.
  await age(youngPath);
  expect((await gc(store)).checkpointBlobs.collected).toBe(1);
});

it("journal blobs live through bounded refs and bare digest refs; orphans collect", async () => {
  const { store, owner } = await fixture();
  const journal = new EditJournal(store);
  const before = Buffer.from("before-image");
  const after = Buffer.from("after-image");
  const beforeRef = journal.writeBlob(before);
  const afterRef = journal.writeBlob(after);
  journal.recordProvenEdit({
    invocationId: "op:1",
    owner,
    workspaceIdentity: digest(Buffer.from("workspace-identity")),
    repositoryId: "repo",
    path: "a.txt",
    beforeIdentity: null,
    beforeDigest: beforeRef,
    afterDigest: afterRef,
    boundedBlobRefs: [{ ref: beforeRef, bytes: before.length, retention: "AVAILABLE" }],
  });
  // afterRef is live only through the bare digest fallback; beforeRef through both.
  const orphanPath = await plantOrphan(journalRoot(store), Buffer.from("journal-orphan"));
  await age(join(journalRoot(store), beforeRef));
  await age(join(journalRoot(store), afterRef));
  const report = await gc(store);
  expect(report.journalBlobs.collected).toBe(1);
  expect(report.journalBlobs.live).toBe(2);
  const remaining = (await readdir(journalRoot(store))).filter((name) => !name.startsWith(".harness"));
  expect(remaining.sort()).toEqual([afterRef, beforeRef].sort());
  expect(remaining).not.toContain(digest(Buffer.from("journal-orphan")));
  void orphanPath;
});

it("collects abandoned staging debris but never young staging", async () => {
  const { store } = await fixture();
  const root = blobRoot(store);
  await mkdir(root, { recursive: true });
  const dead = join(root, "." + "ab".repeat(32) + ".deadbeef-dead-beef.tmp");
  const young = join(root, "." + "cd".repeat(32) + ".deadbeef-dead-beef.tmp");
  await writeFile(dead, "partial");
  await writeFile(young, "partial");
  await age(dead);
  const report = await gc(store);
  expect(report.checkpointBlobs.stagingCollected).toBe(1);
  expect((await readdir(root)).filter((name) => !name.startsWith(".harness"))).toEqual([young.slice(root.length + 1)]);
});

it("dry-run reports exactly what would be collected and deletes nothing", async () => {
  const { store } = await fixture();
  await plantOrphan(blobRoot(store), Buffer.from("dry-run-orphan"));
  const report = await gc(store, { dryRun: true });
  expect(report.dryRun).toBe(true);
  expect(report.checkpointBlobs.collected).toBe(1);
  expect((await readdir(blobRoot(store))).filter((name) => !name.startsWith(".harness")).length).toBe(1);
});

it("a candidate re-referenced between passes is spared by the recheck", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("recheck-bytes");
  // Baseline: an orphan nothing re-references is collected.
  await plantOrphan(blobRoot(store), bytes);
  const report = await collectStorageGarbage(store, {
    settleMs: 30,
    now: Date.now(),
  });
  expect(report.checkpointBlobs.collected).toBe(1);
  // Build a schema-exact durable record referencing the digest, then remove both
  // the record and the published inode. The race this test pins is the durable
  // record arriving mid-scan WITHOUT any blob rewrite: publishing through
  // createFromBytes inside the settle window would republish the blob as a
  // fresh inode (the writer protocol never reuses in place), and the
  // inode-identity custody check — not the reference recheck — would do the
  // sparing, making the test pass even with the recheck neutered.
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "late.txt", data: bytes }] });
  const row = store.get<Record<string, unknown>>("workspaceCheckpoint", created.id)!;
  store.internal("test.recheck-unpublish", owner.threadId, () => {
    store.remove("workspaceCheckpoint", created.id);
  });
  await rm(join(blobRoot(store), digest(bytes)), { force: true });
  // Plant the orphan afresh: this inode is the scan candidate.
  await plantOrphan(blobRoot(store), bytes);
  const publisher = (async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    store.internal("test.recheck-republish", owner.threadId, () => {
      store.put("workspaceCheckpoint", created.id, owner.threadId, row);
    });
  })();
  const second = await collectStorageGarbage(store, { settleMs: 60 });
  await publisher;
  expect(second.checkpointBlobs.candidates).toBe(1);
  expect(second.checkpointBlobs.collected).toBe(0);
  expect(liveBlobRefs(store).checkpointRefs.has(digest(bytes))).toBe(true);
});

it("tolerates deletion failure and reports it instead of throwing", async () => {
  const { store } = await fixture();
  const orphanPath = await plantOrphan(blobRoot(store), Buffer.from("undeletable"));
  await chmod(orphanPath, 0o444);
  const report = await gc(store);
  // On platforms where read-only deletion still succeeds the byte is simply
  // collected; where it fails the failure is counted, never thrown.
  expect(report.checkpointBlobs.collected + report.checkpointBlobs.failed).toBe(1);
});


it("spares an aged digest-named file whose bytes do not hash to its name", async () => {
  const { store } = await fixture();
  // Torn or tampered content at a digest name is uncertain ownership: it must
  // be skipped and reported, never deleted.
  const name = "0".repeat(63) + "1";
  await mkdir(blobRoot(store), { recursive: true });
  const target = join(blobRoot(store), name);
  await writeFile(target, Buffer.from("tampered-content"));
  const old = new Date(Date.now() - 48 * 3600 * 1000);
  await utimes(target, old, old);
  const report = await gc(store);
  expect(report.checkpointBlobs.collected).toBe(0);
  expect(report.checkpointBlobs.skipped).toBe(1);
  await readdir(blobRoot(store)).then((names) => expect(names).toContain(name));
});

it("spares an oversized digest-named file without buffering it whole", async () => {
  const { store } = await fixture();
  // A file beyond the journal blob bound is uncertain ownership. The
  // ownership proof must stream with a byte cap rather than read the entire
  // object into memory before the limit applies.
  const name = "1".repeat(64);
  await mkdir(blobRoot(store), { recursive: true });
  const target = join(blobRoot(store), name);
  await writeFile(target, Buffer.alloc(8 * 1024 * 1024 + 1, 7));
  const old = new Date(Date.now() - 48 * 3600 * 1000);
  await utimes(target, old, old);
  const report = await gc(store);
  expect(report.checkpointBlobs.collected).toBe(0);
  expect(report.checkpointBlobs.skipped).toBe(1);
  await readdir(blobRoot(store)).then((names) => expect(names).toContain(name));
});

it("spares a same-size replacement swapped in during the settle window", async () => {
  const { store } = await fixture();
  const orphanPath = await plantOrphan(blobRoot(store), Buffer.from("race-replacement"));
  const name = basename(orphanPath);
  const stat = async () => (await import("node:fs/promises")).stat(orphanPath);
  const before = await stat();
  const swapped = (async () => {
    await new Promise((resolve) => setTimeout(resolve, 15));
    // A replacement with identical bytes length and preserved timestamps is
    // still a different file: dev/ino identity must fail the recheck. The
    // replacement is staged under another name and renamed over the target so
    // its inode provably differs — deleting first could reuse the same inode.
    const staging = orphanPath + ".swap";
    await writeFile(staging, Buffer.from("race-replacement"));
    await utimes(staging, before.atime, before.mtime);
    await rename(staging, orphanPath);
  })();
  const report = await collectStorageGarbage(store, { settleMs: 200, maturityMs: 0 });
  await swapped;
  expect(report.checkpointBlobs.collected).toBe(0);
  const names = await readdir(blobRoot(store));
  expect(names).toContain(name);
});

it("batch limit defers the remainder for the next run", async () => {
  const { store } = await fixture();
  for (let index = 0; index < 5; index += 1) await plantOrphan(blobRoot(store), Buffer.from("batch-" + index));
  const first = await gc(store, { batchLimit: 2 });
  expect(first.checkpointBlobs.collected).toBe(2);
  expect(first.checkpointBlobs.deferred).toBe(3);
  const second = await gc(store);
  expect(second.checkpointBlobs.collected).toBe(3);
});

it("a restart rerun is idempotent: the second pass finds nothing", async () => {
  const { root, store } = await fixture();
  await plantOrphan(blobRoot(store), Buffer.from("restart-orphan"));
  expect((await gc(store)).checkpointBlobs.collected).toBe(1);
  stores.splice(stores.indexOf(store), 1);
  store.close();
  const reopened = new Store(join(root, "state"));
  stores.push(reopened);
  const report = await gc(reopened);
  expect(report.checkpointBlobs.scanned).toBe(0);
  expect(report.checkpointBlobs.collected).toBe(0);
});

it("control: an aged unreferenced blob with no reuse is collected", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("reused-old-blob-bytes");
  await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
  const target = join(blobRoot(store), digest(bytes));
  // Expire the first checkpoint so the blob is unreferenced, then age it past
  // maturity: exactly the reused-old-orphan shape the review called out.
  for (const row of store.all<{ retention: string }>("workspaceCheckpoint")) {
    store.internal("test.expire", null, () => { store.put("workspaceCheckpoint", (row as unknown as { id: string }).id ?? "checkpoint", null, { ...row, retention: "EXPIRED" }); return null; });
  }
  await age(target);
  expect((await collectStorageGarbage(store, { settleMs: 0 })).checkpointBlobs.collected).toBe(1);
});

it("reuses an aged unreferenced blob behind custody and leaves no debris", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("reused-under-custody");
  const target = await plantOrphan(blobRoot(store), bytes);
  await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
  const { readdir, readFile } = await import("node:fs/promises");
  // The object is present with exact bytes after commit even though the reuse
  // never rewrote it; custody links are settled, never left behind.
  expect((await readFile(target)).equals(bytes)).toBe(true);
  const names = await readdir(blobRoot(store));
  expect(names.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  // The now-referenced object is live, not collectible.
  const report = await collectStorageGarbage(store, { settleMs: 0 });
  expect(report.checkpointBlobs.collected).toBe(0);
  expect(report.checkpointBlobs.live).toBe(1);
});

it("a writer publishing during an in-flight collection never loses the object", async () => {
  // The collector starts before the writer's publication decision in every
  // iteration: the orphan is scanned as a mature candidate, and the write
  // lands inside the settle window or later. Whatever the interleaving, the
  // digest object must survive with exactly the written bytes.
  for (const delayMs of [0, 10, 40]) {
    const { store, owner } = await fixture();
    const checkpoints = new CheckpointService(store);
    const bytes = Buffer.from(`concurrent-write-${delayMs}`);
    const target = await plantOrphan(blobRoot(store), bytes);
    void target;
    const collection = collectStorageGarbage(store, { settleMs: 60 });
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
    await collection;
    const { lstat, readFile } = await import("node:fs/promises");
    const info = await lstat(join(blobRoot(store), digest(bytes)));
    expect(info.isFile()).toBe(true);
    expect((await readFile(join(blobRoot(store), digest(bytes)))).equals(bytes)).toBe(true);
  }
});

it("journal republish of an aged blob installs a fresh object identity", async () => {
  const { store } = await fixture();
  const journal = new EditJournal(store);
  const bytes = Buffer.from("journal-republished-bytes");
  journal.writeBlob(bytes);
  const target = join(journalRoot(store), digest(bytes));
  await age(target);
  const { lstat } = await import("node:fs/promises");
  const before = await lstat(target, { bigint: true });
  journal.writeBlob(bytes);
  const after = await lstat(target, { bigint: true });
  expect(after.ino === before.ino && after.mtimeMs === before.mtimeMs).toBe(false);
  expect(journal.readBlob(digest(bytes))?.equals(bytes)).toBe(true);
});

it("fails closed on malformed checkpoint retention instead of deleting uncertain ownership", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: Buffer.from("corrupt-retention-live-bytes") }] });
  const ref = created.files[0]!.blobRef;
  const blobPath = join(blobRoot(store), ref);
  await age(blobPath);
  const row = store.get<Record<string, unknown>>("workspaceCheckpoint", created.id)!;
  store.internal("test.corrupt.checkpoint", owner.threadId, () => {
    store.put("workspaceCheckpoint", created.id, owner.threadId, { ...row, retention: "CORRUPTED_STATE" });
  });
  await expect(gc(store)).rejects.toMatchObject({ code: "STORAGE_GC_DURABLE_STATE_INVALID" });
  const { lstat } = await import("node:fs/promises");
  expect((await lstat(blobPath)).isFile()).toBe(true);
});

it("fails closed on malformed receipt evidence instead of deleting uncertain ownership", async () => {
  const { store, owner } = await fixture();
  const journal = new EditJournal(store);
  const bytes = Buffer.from("receipt-owned-bytes");
  const ref = journal.writeBlob(bytes);
  journal.recordProvenEdit({
    invocationId: "op:malformed-receipt",
    owner,
    workspaceIdentity: digest(Buffer.from("workspace-identity")),
    repositoryId: "repo",
    path: "a.txt",
    beforeIdentity: null,
    beforeDigest: ref,
    afterDigest: ref,
    boundedBlobRefs: [{ ref, bytes: bytes.length, retention: "AVAILABLE" }],
  });
  const row = store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind='workspaceEditReceipt'").get() as { id: string; threadId: string | null; body: string };
  const receipt = JSON.parse(row.body) as Record<string, unknown>;
  receipt.boundedBlobRefs = [{ ref: 42 }];
  store.internal("test.corrupt.receipt", owner.threadId, () => {
    store.put("workspaceEditReceipt", row.id, row.threadId, receipt);
  });
  const blobPath = join(journalRoot(store), ref);
  await age(blobPath);
  await expect(gc(store)).rejects.toMatchObject({ code: "STORAGE_GC_DURABLE_STATE_INVALID" });
  const { lstat } = await import("node:fs/promises");
  expect((await lstat(blobPath)).isFile()).toBe(true);
});

it("restores crash-stranded trash when it is the only copy of a live digest", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("live-bytes-stranded-in-collector-trash");
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
  const ref = created.files[0]!.blobRef;
  const blobPath = join(blobRoot(store), ref);
  const trashPath = join(blobRoot(store), ".trash.deadbeefdeadbeef");
  await rename(blobPath, trashPath);
  await age(trashPath);
  const report = await collectStorageGarbage(store, { settleMs: 0 });
  expect(report.checkpointBlobs.stagingCollected).toBe(0);
  const { lstat, readFile } = await import("node:fs/promises");
  expect((await readFile(blobPath)).equals(bytes)).toBe(true);
  await expect(lstat(trashPath)).rejects.toMatchObject({ code: "ENOENT" });
});

it("replaces an interrupted partial digest copy while preserving the trash source", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("live-bytes-after-interrupted-digest-copy");
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
  const ref = created.files[0]!.blobRef;
  const blobPath = join(blobRoot(store), ref);
  const trashPath = join(blobRoot(store), ".trash.feedfacefeedface");
  await rename(blobPath, trashPath);
  await writeFile(blobPath, bytes.subarray(0, 5));
  const report = await collectStorageGarbage(store, { settleMs: 0 });
  expect(report.checkpointBlobs.stagingCollected).toBe(0);
  const { lstat, readFile } = await import("node:fs/promises");
  expect((await readFile(blobPath)).equals(bytes)).toBe(true);
  await expect(lstat(trashPath)).rejects.toMatchObject({ code: "ENOENT" });
});

it("dry-run does not restore or remove live trash custody", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("dry-run-live-trash-bytes");
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
  const ref = created.files[0]!.blobRef;
  const blobPath = join(blobRoot(store), ref);
  const trashPath = join(blobRoot(store), ".trash.0123456789abcdef");
  await rename(blobPath, trashPath);
  const report = await collectStorageGarbage(store, { settleMs: 0, dryRun: true });
  expect(report.checkpointBlobs.stagingCollected).toBe(0);
  const { lstat } = await import("node:fs/promises");
  expect((await lstat(trashPath)).isFile()).toBe(true);
  await expect(lstat(blobPath)).rejects.toMatchObject({ code: "ENOENT" });
});

it("removes redundant young trash once the live digest path is already valid", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("recovered-live-digest-bytes");
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
  const ref = created.files[0]!.blobRef;
  const blobPath = join(blobRoot(store), ref);
  const trashPath = join(blobRoot(store), ".trash.0123456789abcdef");
  await writeFile(trashPath, bytes);
  const report = await collectStorageGarbage(store, { settleMs: 0 });
  expect(report.checkpointBlobs.stagingCollected).toBe(0);
  const { lstat, readFile } = await import("node:fs/promises");
  expect((await readFile(blobPath)).equals(bytes)).toBe(true);
  await expect(lstat(trashPath)).rejects.toMatchObject({ code: "ENOENT" });
});

it("preserves intact review-visible blobs after one sibling demotes a checkpoint missing", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const missingBytes = Buffer.from("missing-sibling");
  const intactBytes = Buffer.from("intact-review-visible-sibling");
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "missing.txt", data: missingBytes }, { path: "intact.txt", data: intactBytes }] });
  const missingRef = created.files.find((file) => file.path === "missing.txt")!.blobRef;
  const intactRef = created.files.find((file) => file.path === "intact.txt")!.blobRef;
  const intactPath = join(blobRoot(store), intactRef);
  await rm(join(blobRoot(store), missingRef), { force: true });
  await age(intactPath);
  await checkpoints.detail(owner, created.id);
  expect(store.get<{ retention: string }>("workspaceCheckpoint", created.id)!.retention).toBe("MISSING");
  const report = await collectStorageGarbage(store, { settleMs: 0 });
  expect(report.checkpointBlobs.collected).toBe(0);
  const { readFile } = await import("node:fs/promises");
  expect((await readFile(intactPath)).equals(intactBytes)).toBe(true);
});

it("collects aged trash debris left by a crashed collector", async () => {
  const { store } = await fixture();
  const root = blobRoot(store);
  await mkdir(root, { recursive: true });
  const debris = join(root, ".trash.0123456789abcdef");
  await writeFile(debris, Buffer.from("abandoned-trash"));
  await age(debris);
  const report = await collectStorageGarbage(store, { settleMs: 0 });
  expect(report.checkpointBlobs.stagingCollected).toBe(1);
  const { lstat } = await import("node:fs/promises");
  await expect(lstat(debris)).rejects.toMatchObject({ code: "ENOENT" });
});

it("keeps redundant recovery trash in the same scan when the directory flush fails", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("live-bytes-with-redundant-trash-copy");
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
  const ref = created.files[0]!.blobRef;
  const blobPath = join(blobRoot(store), ref);
  const trashPath = join(blobRoot(store), ".trash.aaaabbbbccccdddd");
  const { copyFile, lstat } = await import("node:fs/promises");
  await copyFile(blobPath, trashPath);
  await age(trashPath);
  syncControl.failNext = 1;
  const report = await collectStorageGarbage(store, { settleMs: 0 });
  expect(report.checkpointBlobs.stagingCollected).toBe(0);
  // The flush failure means the replacement directory entry is not durably
  // ordered; the recovery copy must survive this scan untouched.
  expect((await lstat(trashPath)).isFile()).toBe(true);
  expect((await lstat(blobPath)).isFile()).toBe(true);
});

it("removes redundant recovery trash promptly when the directory flush succeeds", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("live-bytes-with-flushable-trash-copy");
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
  const ref = created.files[0]!.blobRef;
  const blobPath = join(blobRoot(store), ref);
  const trashPath = join(blobRoot(store), ".trash.eeeeffff00001111");
  const { copyFile, lstat } = await import("node:fs/promises");
  await copyFile(blobPath, trashPath);
  await age(trashPath);
  const report = await collectStorageGarbage(store, { settleMs: 0 });
  expect(report.checkpointBlobs.stagingCollected).toBe(0);
  await expect(lstat(trashPath)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await lstat(blobPath)).isFile()).toBe(true);
});
