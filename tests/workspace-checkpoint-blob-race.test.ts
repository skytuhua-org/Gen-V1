import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readdir, rm, lstat, readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Store } from "../packages/storage/store.ts";
import { checkpointScope } from "../packages/workspace/edit-journal.ts";
import { CheckpointService } from "../packages/workspace/checkpoints.ts";

// #4463 regression coverage: the checkpoint blob writer's publisher-race accept
// path must prove the visible object is a winner-installed fresh inode, never
// the pre-existing scanned inode the writer itself observed before its attempt.
// Deterministic fault injection: the custody replacement primitive is mocked
// with a passthrough rename (same convention as storage-gc-v3) plus hoisted
// controls that can fail the replacement and install a winner inside the race
// window, exactly where the real native commit can lose or transiently fail.
const race = vi.hoisted(() => ({
  failure: undefined as unknown,
  winner: undefined as undefined | ((destination: string) => Promise<void>),
}));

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
      if (race.failure) {
        // Inside the race window, immediately before the native commit would
        // run: a winner may install the digest object, then the loser's native
        // replacement fails transiently (EPERM sharing violation on Windows).
        if (race.winner) await race.winner(destination);
        throw race.failure;
      }
      await fs.rename(source, destination);
    },
  };
});

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const roots: string[] = [];
const stores: Store[] = [];
afterEach(async () => {
  race.failure = undefined;
  race.winner = undefined;
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "gen-checkpoint-blob-race-"));
  roots.push(root);
  const store = new Store(join(root, "state"));
  stores.push(store);
  const owner = checkpointScope({ projectId: "project", threadId: "thread", workingCopyId: "copy", binding: { path: "p" } });
  return { root, store, owner };
}
const blobRoot = (store: Store) => join(store.dataDir, "checkpoint-store", "blobs");

// Negative: the replacement fails transiently and no winner installed anything.
// The visible object is the pre-existing scanned inode the writer does not own;
// accepting it would hand the collector's exact-inode sweep custody of this
// write's bytes. The write must fail honestly instead.
it("rejects a transient replacement failure when the visible object is the pre-existing scanned inode", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("collector-scanned checkpoint bytes");
  const root = blobRoot(store);
  await mkdir(root, { recursive: true });
  const target = join(root, digest(bytes));
  await writeFile(target, bytes); // the planted orphan a collection pass may already have scanned
  race.failure = Object.assign(new Error("simulated transient sharing violation"), { code: "EPERM" });
  await expect(checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] })).rejects.toThrow("simulated transient sharing violation");
  // The pre-existing object is untouched - the failed write neither destroyed nor claimed it.
  expect(await readFile(target)).toEqual(bytes);
});

// Positive control: a same-content winner genuinely installs a fresh inode of
// the verified bytes inside the race window. Accepting remains correct - the
// fresh inode was never in the collector's scanned set.
it("accepts a digest-equal winner that installed a fresh inode over a pre-existing object", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("winner-refreshed checkpoint bytes");
  const root = blobRoot(store);
  await mkdir(root, { recursive: true });
  const target = join(root, digest(bytes));
  await writeFile(target, bytes);
  const plantedIno = (await lstat(target, { bigint: true })).ino;
  race.winner = async (destination) => {
    // Winners publish exactly like production: stage verified bytes beside the
    // target, then rename over it. The staged file coexists with the destination
    // until the rename, so its inode is provably distinct on every filesystem
    // (unlink+create can recycle the same inode number on ext4).
    const staging = destination + ".winner-staging";
    await writeFile(staging, bytes);
    await rename(staging, destination);
  };
  race.failure = Object.assign(new Error("simulated loser rename failure"), { code: "EPERM" });
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
  expect(created.files[0]!.blobRef).toBe(digest(bytes));
  const visibleIno = (await lstat(target, { bigint: true })).ino;
  expect(visibleIno).not.toBe(plantedIno);
  expect(await readFile(target)).toEqual(bytes);
});

// Baseline sanity: a write with no pre-existing object and no failure publishes.
it("publishes a fresh object when nothing pre-exists and nothing fails", async () => {
  const { store, owner } = await fixture();
  const checkpoints = new CheckpointService(store);
  const bytes = Buffer.from("plain published checkpoint bytes");
  const created = await checkpoints.createFromBytes({ owner, files: [{ path: "a.txt", data: bytes }] });
  expect(created.files[0]!.blobRef).toBe(digest(bytes));
  expect((await readdir(blobRoot(store)))).toEqual([digest(bytes)]);
});
