import { lstat, readdir, readFile, rm, writeFile } from "node:fs/promises";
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
const WORKTREE_GC_MATURITY_MS = 24 * 60 * 60 * 1000;
export const WORKTREE_GC_BATCH_LIMIT = 64;
/** Receipts persist one bounded record per run so operators can see what was
 * collected, deferred or preserved without user content or private paths. */
const WORKTREE_GC_RECEIPT_LIMIT = 200;

type WorktreeGcOutcome =
  | "removed"
  | "would-remove"
  | "active-thread"
  | "resumable-thread"
  | "immature"
  | "dirty"
  | "missing"
  | "replaced"
  | "unmanaged-path"
  | "unverified"
  | "failed";

interface WorktreeGcEntry {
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
  /** Skip persisting the bounded receipt record (tests only). */
  skipReceipt?: boolean;
}

const TERMINAL_THREAD_STATUSES = new Set(["completed", "failed"]);
/** The host pin marker is written into every guarded managed worktree root by
 * the path-guard mechanism; it is host metadata, never user content, so its
 * presence alone does not make a worktree dirty. The exclusion matches the
 * exact leaf semantics the rest of the host already uses. */
const GUARD_MARKER_STATUS = "?? .harness-directory-guard";

function inside(root: string, candidate: string): boolean {
  const base = root.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
  const normalized = candidate.replaceAll("\\", "/");
  return normalized.startsWith(base) && !normalized.slice(base.length).includes("/");
}

/** Cleanliness evidence must come from the linked worktree's own metadata:
 * probing through the common directory uses the main checkout's HEAD and
 * index, which misreports every divergent branch. Ignored files count as
 * dirty because plain `git worktree remove` deletes them without requiring
 * force, and ignored content commonly includes credentials or operator state
 * that must never be collected. The exact host pin marker is the sole
 * exclusion; everything else — modified, staged, untracked or ignored —
 * preserves the worktree. Returns null when git cannot answer. */
async function worktreeClean(executable: string, gitDirectory: string, worktree: string): Promise<boolean | null> {
  try {
    const out = await nativeGit(executable, gitDirectory, worktree, ["status", "--porcelain", "--no-renames", "--ignored"], new AbortController().signal);
    const lines = out.split("\n").map((line) => line.replace(/\r$/, "")).filter((line) => line.length > 0);
    return lines.every((line) => line === GUARD_MARKER_STATUS);
  } catch {
    return null;
  }
}

async function removeWorktree(executable: string, binding: WorkspaceBinding): Promise<void> {
  // The host pin marker is host metadata, not user content; plain
  // worktree removal refuses untracked files, so the marker is retired
  // first. Everything else untracked or ignored already failed the probe.
  // The marker bytes are captured first so any removal failure restores
  // the exact production guard state: a preserved worktree must never
  // lose its path-guard protection because collection was attempted.
  const markerPath = join(binding.path, ".harness-directory-guard");
  const markerBytes = await readFile(markerPath).catch(() => null);
  let markerRetired = false;
  try {
    await rm(markerPath, { force: true });
    markerRetired = markerBytes !== null;
    // Plain removal — never forced: Git re-checks cleanliness itself, so a
    // worktree that gained changes after the status probe is still refused.
    // The branch is deliberately never deleted; refs are recovery paths.
    await nativeGit(executable, binding.commonDirectory, undefined, ["worktree", "remove", binding.path], new AbortController().signal);
    const gone = await lstat(binding.path).catch(() => null);
    if (gone) throw new HarnessError("WORKTREE_GC_INCOMPLETE", "Managed worktree directory survived removal.");
  } catch (removalFailure) {
    if (markerRetired && markerBytes !== null) await writeFile(markerPath, markerBytes).catch(() => null);
    throw removalFailure;
  }
}

/** The managed working copies of these conversations. */
export function workingCopiesOf(store: Store, threadIds: ReadonlySet<string>): WorkspaceBinding[] {
  const root = join(store.dataDir, "worktrees");
  return scanWorkspaceBindings(store).map(item => item.binding as WorkspaceBinding).filter(binding => threadIds.has(binding.threadId) && inside(root, binding.path));
}

/** Removes working copies of deleted conversations. One with unsaved work, or commits that no branch keeps, stays on disk; its path is returned. */
export async function removeWorkingCopies(store: Store, copies: readonly WorkspaceBinding[], executable = "git"): Promise<string[]> {
  const kept: string[] = [], used = new Set(scanWorkspaceBindings(store).map(item => (item.binding as WorkspaceBinding).path));
  for (const binding of copies) {
    if (used.has(binding.path) || !await lstat(binding.path).catch(() => null)) continue;
    try {
      if (!sameIdentity(await directoryIdentity(binding.path), binding.identity) || !await worktreeClean(executable, binding.gitDirectory, binding.path)) throw new HarnessError("WORKTREE_KEPT", "This working copy has unsaved work.");
      await nativeGit(executable, binding.gitDirectory, binding.path, ["symbolic-ref", "HEAD"], new AbortController().signal);
      await removeWorktree(executable, binding);
    } catch { kept.push(binding.path); }
  }
  return kept;
}

/** Collect finished managed working copies whose owning thread is terminal and
 * inactive. Eligibility is restricted to the exact managed-child terminal
 * lifecycle: only delegate child threads, whose transcripts are read-only once
 * finished and can never be resumed, may lose their working copy. Main and
 * side conversation threads stay resumable after completion, so their
 * bindings are always preserved. Never deletes refs: branches always survive,
 * so committed work stays recoverable; dirty, replaced, missing, active or
 * unverifiable worktrees are preserved with an explicit receipt (#3701). */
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
      if (thread.kind !== "delegate") { entry.outcome = "resumable-thread"; continue; }
      const updatedAt = Date.parse(String(thread.updatedAt ?? ""));
      if (!Number.isFinite(updatedAt) || now - updatedAt < maturityMs) { entry.outcome = "immature"; continue; }

      const info = await lstat(binding.path).catch(() => null);
      if (!info) { entry.outcome = "missing"; continue; }
      if (!info.isDirectory() || info.isSymbolicLink()) { entry.outcome = "replaced"; entry.reason = "path is not an ordinary directory"; continue; }
      if (!sameIdentity(await directoryIdentity(binding.path), binding.identity)) { entry.outcome = "replaced"; entry.reason = "directory identity changed"; continue; }

      const clean = await worktreeClean(executable, binding.gitDirectory, binding.path);
      if (clean === null) { entry.outcome = "unverified"; entry.reason = "git status could not be read"; continue; }
      if (!clean) { entry.outcome = "dirty"; continue; }

      if (report.removed + report.deferred >= batchLimit) { report.deferred++; entry.outcome = "unverified"; entry.reason = "batch limit reached"; continue; }
      if (dryRun) { entry.outcome = "would-remove"; report.removed++; continue; }

      await removeWorktree(executable, binding);
      entry.outcome = "removed";
      report.removed++;
    } catch (error) {
      entry.outcome = entry.outcome === "removed" ? "removed" : "failed";
      // Durable receipts persist only bounded allowlisted reason categories:
      // raw exception text commonly embeds absolute paths or user-controlled
      // filenames, which must never reach durable storage.
      entry.reason = error instanceof HarnessError && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "removal-failure";
      report.deferred++;
    }
  }

  if (!options.skipReceipt) {
    // Bounded operator evidence: identifiers, outcomes and short reasons only —
    // no user content, credentials or private paths. One latest record per run
    // keeps the surface small while making silent partial collection visible.
    const entries = report.entries.slice(0, WORKTREE_GC_RECEIPT_LIMIT);
    store.privateDiagnosticTransaction(() => {
      store.put("maintenanceWorktreeGc", "latest", null, {
        recordedAt: new Date(now).toISOString(),
        dryRun: report.dryRun,
        scannedBindings: report.scannedBindings,
        removed: report.removed,
        deferred: report.deferred,
        entries,
        truncated: report.entries.length - entries.length,
      });
    });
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
