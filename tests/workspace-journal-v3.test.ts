import { expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../packages/storage/store.ts";
import { registerStoreCleanup } from "./fixtures/store-cleanup.ts";
import { editReceiptV1Schema } from "../packages/contracts/workspace-checkpoints.ts";
import { checkpointScope, EditJournal, sha256hex } from "../packages/workspace/edit-journal.ts";

const { roots, stores } = registerStoreCleanup();

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "harness-journal-v3-"));
  roots.push(root);
  const store = new Store(join(root, "state"));
  stores.push(store);
  const journal = new EditJournal(store);
  const owner = checkpointScope({ projectId: "project", threadId: "thread", workingCopyId: "wc-1", binding: { path: "/w", family: "f" } });
  return { store, journal, owner };
}

it("records a proven structured edit only after the confirmed write", async () => {
  const { journal, owner } = await fixture();
  journal.prepareStructuredEdit({ invocationId: "inv-1", owner, repositoryId: "repo", path: "src/a.ts", beforeDigest: sha256hex("before") });
  expect(journal.pendingPrepared(owner)).toHaveLength(1);
  expect(journal.receipts(owner)).toHaveLength(0);
  const receipt = journal.recordProvenEdit({
    invocationId: "inv-1",
    owner,
    workspaceIdentity: sha256hex("workspace"),
    repositoryId: "repo",
    path: "src/a.ts",
    beforeIdentity: { dev: "1", ino: "2" },
    beforeDigest: sha256hex("before"),
    afterDigest: sha256hex("after"),
    boundedBlobRefs: [{ ref: sha256hex("blob"), bytes: 5, retention: "AVAILABLE" }],
  });
  expect(editReceiptV1Schema.parse(receipt).attribution).toBe("STRUCTURED_EDIT_PROVED");
  expect(journal.pendingPrepared(owner)).toHaveLength(0);
  expect(journal.attribution(owner, "src/a.ts")).toBe("proven");
});

it("keeps conflicting edits to the same path as independent receipts", async () => {
  const { journal, owner } = await fixture();
  journal.recordProvenEdit({ invocationId: "inv-a", owner, workspaceIdentity: sha256hex("w"), repositoryId: "repo", path: "src/shared.ts", beforeIdentity: null, beforeDigest: sha256hex("v0"), afterDigest: sha256hex("v1") });
  journal.recordProvenEdit({ invocationId: "inv-b", owner, workspaceIdentity: sha256hex("w"), repositoryId: "repo", path: "src/shared.ts", beforeIdentity: null, beforeDigest: sha256hex("v1"), afterDigest: sha256hex("v2") });
  const receipts = journal.receipts(owner, { path: "src/shared.ts" });
  expect(receipts.map((entry) => entry.invocationId)).toEqual(["inv-a", "inv-b"]);
  expect(receipts[1]!.beforeDigest).toBe(sha256hex("v1"));
});

it("reads persisted process-window and unattributed receipts", async () => {
  const { store, journal, owner } = await fixture();
  const receipt = { version: 1, owner, workspaceIdentity: sha256hex("w"), repositoryId: "repo", beforeIdentity: null, beforeDigest: null, afterDigest: null, boundedBlobRefs: [], createdAt: "2026-01-01T00:00:00.000Z" };
  store.internal("fixture.receipts", owner.threadId, () => {
    store.put("workspaceEditReceipt", "receipt-1", owner.threadId, { ...receipt, journalId: "receipt-1", invocationId: "shell-1", path: "gen/out.txt", attribution: "PROCESS_WINDOW_ONLY" });
    store.put("workspaceEditReceipt", "receipt-2", owner.threadId, { ...receipt, journalId: "receipt-2", invocationId: "process:fixture", path: "mystery.bin", attribution: "UNATTRIBUTED" });
  });
  expect(journal.attribution(owner, "gen/out.txt")).toBe("process-window");
  expect(journal.attribution(owner, "mystery.bin")).toBe("unattributed");
  expect(journal.attribution(owner, "never.seen")).toBe("unattributed");
});

it("admits receipts with no digest when file access lacked read authority", async () => {
  const { journal, owner } = await fixture();
  const receipt = journal.recordProvenEdit({ invocationId: "inv-9", owner, workspaceIdentity: sha256hex("w"), repositoryId: "repo", path: "readonly/none.txt", beforeIdentity: null, beforeDigest: null, afterDigest: sha256hex("y") });
  expect(editReceiptV1Schema.parse(receipt).beforeDigest).toBeNull();
});

it("isolates receipts to the admitted owner scope", async () => {
  const { journal, owner } = await fixture();
  const other = checkpointScope({ projectId: "project", threadId: "other", workingCopyId: "wc-2", binding: { path: "/w2", family: "f2" } });
  journal.recordProvenEdit({ invocationId: "inv-1", owner, workspaceIdentity: sha256hex("w"), repositoryId: "repo", path: "a.ts", beforeIdentity: null, beforeDigest: null, afterDigest: sha256hex("z") });
  expect(journal.receipts(other)).toHaveLength(0);
  expect(() => journal.requireOwned(owner, other)).toThrow(expect.objectContaining({ code: "CAPABILITY_DENIED" }));
});

it("leaves a prepared marker as recovery evidence when no write completed", async () => {
  const { journal, owner } = await fixture();
  journal.prepareStructuredEdit({ invocationId: "inv-crash", owner, repositoryId: "repo", path: "src/crashed.ts", beforeDigest: null });
  const pending = journal.pendingPrepared(owner);
  expect(pending).toHaveLength(1);
  expect(pending[0]).toMatchObject({ invocationId: "inv-crash", path: "src/crashed.ts" });
});

it("bounds stored journal blob reads by their evidence byte cap", async () => {
  const { store, journal } = await fixture();
  const oversizedRef = sha256hex("oversized-journal-blob");
  await mkdir(join(store.dataDir, "journal-blobs"), { recursive: true });
  await writeFile(join(store.dataDir, "journal-blobs", oversizedRef), Buffer.alloc(8 * 1024 * 1024 + 1, 1));
  expect(journal.readBlob(oversizedRef)).toBeNull();
});

it("publishes journal blobs atomically and reuses digest-equal objects idempotently", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic journal image bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs");
  expect(journal.writeBlob(data)).toBe(ref);
  expect(await readFile(join(root, ref))).toEqual(data);
  expect(journal.writeBlob(data)).toBe(ref);
  expect(await readdir(root)).toEqual([ref]);
  expect(journal.readBlob(ref)).toEqual(data);
  const reopened = new Store(store.dataDir);
  try { expect(new EditJournal(reopened).readBlob(ref)).toEqual(data); } finally { reopened.close(); }
});

it("fails closed on corrupt digest custody without replacing torn bytes", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic journal image bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs"), target = join(root, ref), torn = Buffer.from("short");
  await mkdir(root, { recursive: true });
  await writeFile(target, torn);
  expect(() => journal.writeBlob(data)).toThrow(expect.objectContaining({ code: "EDIT_JOURNAL_BLOB_CORRUPT" }));
  expect(await readFile(target)).toEqual(torn);
  expect(journal.readBlob(ref)).toBeNull();
  expect(await readdir(root)).toEqual([ref]);
});

it("rejects an oversized journal blob before publication", async () => {
  const { journal } = await fixture();
  expect(() => journal.writeBlob(Buffer.alloc(8 * 1024 * 1024 + 1, 1))).toThrow(expect.objectContaining({ code: "RESOURCE_LIMIT" }));
});

it("rejects receipts that miss their scope or write journal state outside a transaction", async () => {
  const { store, journal, owner } = await fixture();
  expect(() => store.put("workspaceEditReceipt", "x", null, {})).toThrow();
  expect(() =>
    journal.recordProvenEdit({ invocationId: "bad", owner: { ...owner, binding: "nope" }, workspaceIdentity: sha256hex("w"), repositoryId: "repo", path: "a.ts", beforeIdentity: null, beforeDigest: null, afterDigest: sha256hex("z") }),
  ).toThrow();
});
