import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Store } from "../storage/store.ts";
import type { Thread } from "../contracts/index.ts";
import { HarnessError } from "../contracts/index.ts";
import { directoryIdentity, nativeGit, sameIdentity } from "./git-storage.ts";
import { scanWorkspaceBindings, storedWorkspaceCustodyThread } from "./workspace-custody-state.ts";
import type { WorkspaceBinding } from "./tools.ts";

/** Finished managed worktrees become eligible only after the owning thread has
 * been inactive for this long. The maturity window is the uncertainty budget:
 * a thread whose state is being recovered or resumed stays protected because
 * any terminal write to it is newer than the cutoff (#3701). */
export const WORKTREE_GC_MATURITY_MS = 24 * 60 * 60 * 1000;
export const WORKTREE_GC_BATCH_LIMIT = 64;

export type WorktreeGcOutcome =
  | "removed"
  | "would-remove"
  | "active-thread"
  | "immature"
  | "dirty"
  | "missing"
  | "replaced"
  | "unmanaged-path"
  | "unverified"
  | "failed";

export interface WorktreeGcEntry {
  workspaceId: string;
  threadId: string;
  outcome: WorktreeGcOutcome;
  reason?: string;
}

export interface WorktreeGcReport {
  dryRun: boolean;
  scannedBindings: number;
  removed: number;
  deferred: number;
  entries: WorktreeGcEntry[];
}

export interface WorktreeGcOptions {
  dryRun?: boolean;
  now?: number;
  maturityMs?: number;
  batchLimit?: number;
  git?: string;
}

const TERMINAL_THREAD_STATUSES = new Set(["completed", "failed"]);

function inside(root: string, candidate: string): boolean {
  const base = root.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
  const normalized = candidate.replaceAll("\\", "/");
  return normalized.startsWith(base) && !normalized.slice(base.length).includes("/");
}

async function worktreeClean(executable: string, metadata: string, worktree: string): Promise<boolean | null> {
  try {
    const out = await nativeGit(executable, metadata, worktree, ["status", "--porcelain", "--no-renames"], new AbortController().signal);
    return out.trim().length === 0;
  } catch {
    return null;
  }
}

/** Collect finished managed working copies whose owning thread is terminal and
 * inactive. Never deletes refs: branches always survive, so committed work
 * stays recoverable; dirty, replaced, missing, active or unverifiable
 * worktrees are preserved with an explicit receipt (#3701). */
export async function collectWorktreeGarbage(store: Store, options: WorktreeGcOptions = {}): Promise<WorktreeGcReport> {
  const dryRun = options.dryRun === true;
  const now = options.now ?? Date.now();
  const maturityMs = options.maturityMs ?? WORKTREE_GC_MATURITY_MS;
  const batchLimit = options.batchLimit ?? WORKTREE_GC_BATCH_LIMIT;
  const executable = options.git ?? "git";
  const report: WorktreeGcReport = { dryRun, scannedBindings: 0, removed: 0, deferred: 0, entries: [] };
  const root = join(store.dataDir, "worktrees");

  for (const item of scanWorkspaceBindings(store)) {
    const binding = item.binding as WorkspaceBinding;
    report.scannedBindings++;
    const entry: WorktreeGcEntry = { workspaceId: binding.id, threadId: binding.threadId, outcome: "unverified" };
    report.entries.push(entry);
    try {
      if (!inside(root, binding.path)) { entry.outcome = "unmanaged-path"; continue; }

      const thread = storedWorkspaceCustodyThread(store, binding.threadId) as Thread | null;
      if (!thread || thread.runId || !TERMINAL_THREAD_STATUSES.has(String(thread.status))) { entry.outcome = "active-thread"; continue; }
      const updatedAt = Date.parse(String(thread.updatedAt ?? ""));
      if (!Number.isFinite(updatedAt) || now - updatedAt < maturityMs) { entry.outcome = "immature"; continue; }

      const info = await lstat(binding.path).catch(() => null);
      if (!info) { entry.outcome = "missing"; continue; }
      if (!info.isDirectory() || info.isSymbolicLink()) { entry.outcome = "replaced"; entry.reason = "path is not an ordinary directory"; continue; }
      if (!sameIdentity(await directoryIdentity(binding.path), binding.identity)) { entry.outcome = "replaced"; entry.reason = "directory identity changed"; continue; }

      const clean = await worktreeClean(executable, binding.commonDirectory, binding.path);
      if (clean === null) { entry.outcome = "unverified"; entry.reason = "git status could not be read"; continue; }
      if (!clean) { entry.outcome = "dirty"; continue; }

      if (report.removed + report.deferred >= batchLimit) { report.deferred++; entry.outcome = "unverified"; entry.reason = "batch limit reached"; continue; }
      if (dryRun) { entry.outcome = "would-remove"; report.removed++; continue; }

      // Plain removal — never forced: Git re-checks cleanliness itself, so a
      // worktree that gained changes after the status probe is still refused.
      // The branch is deliberately never deleted; refs are recovery paths.
      await nativeGit(executable, binding.commonDirectory, undefined, ["worktree", "remove", binding.path], new AbortController().signal);
      const gone = await lstat(binding.path).catch(() => null);
      if (gone) throw new HarnessError("WORKTREE_GC_INCOMPLETE", "Managed worktree directory survived removal.");
      entry.outcome = "removed";
      report.removed++;
    } catch (error) {
      entry.outcome = entry.outcome === "removed" ? "removed" : "failed";
      entry.reason = String(error instanceof Error ? error.message : error).slice(0, 200);
      report.deferred++;
    }
  }
  return report;
}

/** Directories in the managed worktree root that no binding rows reference.
 * Reported for operator visibility only — unbound paths are never removed by
 * the collector because ownership cannot be proven (#3701). */
export async function unboundWorktreeDirectories(store: Store): Promise<string[]> {
  const root = join(store.dataDir, "worktrees");
  const bound = new Set(scanWorkspaceBindings(store).map(item => (item.binding as WorkspaceBinding).path.replaceAll("\\", "/")));
  let names: string[] = [];
  try {
    names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
  } catch {
    return [];
  }
  return names.filter(name => !bound.has(join(root, name).replaceAll("\\", "/")));
}
