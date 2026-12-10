import { afterEach, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import type { PathLike } from "node:fs";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../packages/storage/store.ts";
import { registerStoreCleanup } from "./fixtures/store-cleanup.ts";
import { EditJournal, sha256hex } from "../packages/workspace/edit-journal.ts";

const state = vi.hoisted(() => ({ raceWinner: undefined as undefined | ((target: string) => void), linkFailure: undefined as unknown, shortWriteOnce: false }));

vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    linkSync: vi.fn((existingPath: PathLike, targetPath: PathLike) => {
      if (state.raceWinner) {
        const raceWinner = state.raceWinner;
        state.raceWinner = undefined;
        raceWinner(String(targetPath));
      }
      if (state.linkFailure) throw state.linkFailure;
      return actual.linkSync(existingPath, targetPath);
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
  state.linkFailure = undefined;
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

it("accepts a digest-equal concurrent winner without replacing provenance", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic raced journal bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs");
  state.raceWinner = target => writeFileSync(target, data);
  expect(journal.writeBlob(data)).toBe(ref);
  expect(await readFile(join(root, ref))).toEqual(data);
  expect(await readdir(root)).toEqual([ref]);
});

it("rejects a corrupt concurrent winner without exposing replacement bytes", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic raced journal bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs"), target = join(root, ref), torn = Buffer.from("short");
  state.raceWinner = winner => writeFileSync(winner, torn);
  expect(() => journal.writeBlob(data)).toThrow(expect.objectContaining({ code: "EDIT_JOURNAL_BLOB_CORRUPT" }));
  expect(await readFile(target)).toEqual(torn);
  expect(await readdir(root)).toEqual([ref]);
});

it("completes and verifies a blob after a short staged write", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic short-write journal bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs");
  state.shortWriteOnce = true;
  expect(journal.writeBlob(data)).toBe(ref);
  expect(await readFile(join(root, ref))).toEqual(data);
  expect(await readdir(root)).toEqual([ref]);
});

it("cleans staged bytes and leaves the digest absent when publication fails", async () => {
  const { store, journal } = await fixture();
  const data = Buffer.from("synthetic failed-publication journal bytes"), ref = sha256hex(data), root = join(store.dataDir, "journal-blobs");
  state.linkFailure = Object.assign(new Error("simulated journal publication failure"), { code: "EPERM" });
  expect(() => journal.writeBlob(data)).toThrow("simulated journal publication failure");
  expect(journal.readBlob(ref)).toBeNull();
  expect(await readdir(root)).toEqual([]);
});
