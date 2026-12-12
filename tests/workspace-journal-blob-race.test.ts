import { afterEach, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import type { PathLike } from "node:fs";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../packages/storage/store.ts";
import { registerStoreCleanup } from "./fixtures/store-cleanup.ts";
import { EditJournal, sha256hex } from "../packages/workspace/edit-journal.ts";

const state = vi.hoisted(() => ({ raceWinner: undefined as undefined | ((target: string) => void), renameFailure: undefined as unknown, shortWriteOnce: false }));

vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    renameSync: vi.fn((source: PathLike, targetPath: PathLike) => {
      if (state.raceWinner) {
        const raceWinner = state.raceWinner;
        state.raceWinner = undefined;
        raceWinner(String(targetPath));
      }
      if (state.renameFailure) throw state.renameFailure;
      return actual.renameSync(source, targetPath);
    }),
    writeSync: vi.fn((fd: number, buffer: NodeJS.ArrayBufferView, offset?: number | null, length?: number | null, position?: number | null) => {
      if (state.shortWriteOnce && typeof length === "number" && length > 1) {
        state.shortWriteOnce = false;
        return actual.writeSync(fd, buffer, offset, Math.max(1, Math.floor(length / 2)), position);
      }
      return actual.writeSync(fd, buffer, offset, length, position);
    }),
  };
});

afterEach(() => {
  state.raceWinner = undefined;
  state.renameFailure = undefined;
  state.shortWriteOnce = false;
});

const { roots, stores } = registerStoreCleanup();

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "harness-journal-blob-race-"));
  roots.push(root);
  const store = new Store(join(root, "state"));
  stores.push(store);
  return { root, store, journal: new EditJournal(store) };
}

// The merged publication protocol republishes verified bytes as a fresh inode
// through an atomic replacement, because the storage collector makes in-place
// reuse of a digest object unsafe. A same-content racing writer therefore
// always converges on the same verified bytes whoever wins the replacement.
it("accepts a digest-equal concurrent winner without exposing unverified bytes", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic raced journal bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs");
  state.raceWinner = target => writeFileSync(target, data);
  expect(journal.writeBlob(data)).toBe(ref);
  expect(await readFile(join(root, ref))).toEqual(data);
  expect((await readdir(root)).filter(name => !name.startsWith("."))).toEqual([ref]);
});

it("rejects a corrupt existing digest object as integrity evidence without replacing it", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic raced journal bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs"), target = join(root, ref), torn = Buffer.from("short");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(root, { recursive: true });
  writeFileSync(target, torn);
  expect(() => journal.writeBlob(data)).toThrow(expect.objectContaining({ code: "EDIT_JOURNAL_BLOB_CORRUPT" }));
  expect(await readFile(target)).toEqual(torn);
});

it("republishes a valid existing digest object as a fresh inode rather than reusing it in place", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic republished journal bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs"), target = join(root, ref);
  expect(journal.writeBlob(data)).toBe(ref);
  const first = await readFile(target);
  const { lstat } = await import("node:fs/promises");
  const firstIno = (await lstat(target, { bigint: true })).ino;
  expect(journal.writeBlob(data)).toBe(ref);
  expect(await readFile(target)).toEqual(first);
  expect((await lstat(target, { bigint: true })).ino).not.toBe(firstIno);
});

it("completes and verifies a blob after a short staged write", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic short-write journal bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs");
  state.shortWriteOnce = true;
  expect(journal.writeBlob(data)).toBe(ref);
  expect(await readFile(join(root, ref))).toEqual(data);
  expect((await readdir(root)).filter(name => !name.startsWith("."))).toEqual([ref]);
});

it("cleans staged bytes and leaves the digest absent when publication fails", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic failed-publication journal bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs");
  state.renameFailure = Object.assign(new Error("simulated journal publication failure"), { code: "EPERM" });
  expect(() => journal.writeBlob(data)).toThrow("simulated journal publication failure");
  expect(journal.readBlob(ref)).toBeNull();
  expect((await readdir(root)).filter(name => !name.startsWith("."))).toEqual([]);
});

// #4463 regression: when the replacement fails transiently and no winner installed
// anything, the visible object is the pre-existing scanned inode the writer does
// not own. Accepting it would hand the collector's exact-inode sweep custody of
// this write's bytes - the write must fail honestly instead.
it("rejects a transient replacement failure when the visible object is the pre-existing scanned inode", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic collector-scanned bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs"), target = join(root, ref);
  const { mkdirSync, writeFileSync: write } = await import("node:fs");
  mkdirSync(root, { recursive: true });
  write(target, data); // the planted orphan a collection pass may already have scanned
  state.renameFailure = Object.assign(new Error("simulated transient sharing violation"), { code: "EPERM" });
  expect(() => journal.writeBlob(data)).toThrow("simulated transient sharing violation");
  // The pre-existing object is untouched - the failed write neither destroyed nor claimed it.
  expect(await readFile(target)).toEqual(data);
});

// Positive control for the same hardening: when a winner genuinely installed a
// fresh inode of the same verified bytes, accepting remains correct.
it("accepts a digest-equal winner that installed a fresh inode over a pre-existing object", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic winner-refreshed bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs"), target = join(root, ref);
  const { mkdirSync, writeFileSync: write, unlinkSync } = await import("node:fs");
  mkdirSync(root, { recursive: true });
  write(target, data); // pre-existing object
  const { lstat } = await import("node:fs/promises");
  const plantedIno = (await lstat(target, { bigint: true })).ino;
  // Winners publish exactly like production: stage verified bytes beside the
  // target, then rename over it - the staged inode provably differs on every
  // filesystem (unlink+create can recycle the same inode number on ext4).
  // The winner install must use the real rename: the mock intercepts every
  // renameSync including this one, and the staged rename is the winner's own.
  const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");
  state.raceWinner = winnerTarget => { write(winnerTarget + ".winner-staging", data); realFs.renameSync(winnerTarget + ".winner-staging", winnerTarget); };
  state.renameFailure = Object.assign(new Error("simulated loser rename failure"), { code: "EPERM" });
  expect(journal.writeBlob(data)).toBe(ref);
  const visibleIno = (await lstat(target, { bigint: true })).ino;
  expect(visibleIno).not.toBe(plantedIno);
  expect(await readFile(target)).toEqual(data);
});

// Positive control for the referenced-redundant exception: when the digest is
// already referenced by a journal receipt, a transient replacement failure over
// the pre-existing inode is a legitimate no-op accept - the object's exposure
// predates this write.
it("accepts a transient replacement failure when the digest is already referenced by a receipt", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic referenced redundant bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs"), target = join(root, ref);
  const { mkdirSync, writeFileSync: write } = await import("node:fs");
  mkdirSync(root, { recursive: true });
  write(target, data);
  store.internal("test.plant.receipt", "thread", () => {
    store.put("workspaceEditReceipt", "receipt-planted", "thread", { boundedBlobRefs: [{ ref, bytes: data.length }] });
  });
  state.renameFailure = Object.assign(new Error("simulated pinned-object rename failure"), { code: "EPERM" });
  expect(journal.writeBlob(data)).toBe(ref);
  expect(await readFile(target)).toEqual(data);
});
