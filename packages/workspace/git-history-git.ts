import { HarnessError } from "../contracts/index.ts";
import { GIT_HISTORY_LIMITS } from "../contracts/code-review.ts";
import type { HistoryContext, HistoryEntry } from "./git-history-snapshots.ts";

/** Low-level Git invocations and exact output parsing for bounded history.
 * These helpers interpret Git data only; snapshot admission and caller-facing
 * page/comparison custody stay in the coordinator. */

const oidPattern = /^[0-9a-f]{40}$/;

export const run = (context: HistoryContext, args: string[]) => context.git(args);
export const parseOid = (value: string) => (oidPattern.test(value) ? value : null);

export async function headState(context: HistoryContext): Promise<{ headOid: string | null; branch: string | null }> {
  let headOid: string | null = null;
  try {
    headOid = parseOid(
      await run(context, ["rev-parse", "--verify", "--end-of-options", "HEAD"]).then((value) => value.trim()),
    );
  } catch (error) {
    // An unborn branch is an empty history, not an enumeration failure. Any
    // other refusal (corrupt or missing metadata) stays a typed error.
    const ref = await run(context, ["symbolic-ref", "--quiet", "--end-of-options", "HEAD"])
      .then((value) => value.trim())
      .catch(() => null);
    if (!ref) throw error;
    return { headOid: null, branch: ref.replace(/^refs\/heads\//, "") || null };
  }
  if (!headOid) throw new HarnessError("UNSUPPORTED", "History requires a committed HEAD.");
  const branch = (await run(context, ["branch", "--show-current"])).trim() || null;
  return { headOid, branch };
}
export async function upstreamState(
  context: HistoryContext,
  branch: string | null,
): Promise<{ upstreamRef: string | null; upstreamOid: string | null }> {
  let upstreamRef: string | null = null;
  if (branch) {
    try {
      const configured = (
        await run(context, ["rev-parse", "--abbrev-ref", "--verify", "--end-of-options", `${branch}@{upstream}`])
      ).trim();
      upstreamRef = configured || null;
    } catch {
      upstreamRef = null;
    }
    // Tracking configuration is stripped from imported views, so only an
    // existing same-name remote-tracking branch can mark commits honestly.
    if (!upstreamRef) {
      try {
        await run(context, ["rev-parse", "--verify", "--end-of-options", `refs/remotes/origin/${branch}`]);
        upstreamRef = `origin/${branch}`;
      } catch {
        upstreamRef = null;
      }
    }
  }
  let upstreamOid: string | null = null;
  if (upstreamRef) {
    try {
      upstreamOid = parseOid(
        (await run(context, ["rev-parse", "--verify", "--end-of-options", upstreamRef])).trim(),
      );
      if (!upstreamOid) upstreamRef = null;
    } catch {
      upstreamRef = null;
    }
  }
  return { upstreamRef, upstreamOid };
}
export async function unpushedSet(context: HistoryContext, headOid: string, upstreamOid: string): Promise<Set<string> | null> {
  try {
    const raw = await run(context, [
      "rev-list",
      `--max-count=${GIT_HISTORY_LIMITS.unpushedDepth}`,
      "--end-of-options",
      `${headOid}`,
      `^${upstreamOid}`,
      "--",
    ]);
    const oids = raw.split("\n").filter(Boolean);
    if (oids.length >= GIT_HISTORY_LIMITS.unpushedDepth) return null;
    return new Set(oids.filter((value) => oidPattern.test(value)));
  } catch {
    return null;
  }
}
export async function fileCount(context: HistoryContext, oid: string, parentOid: string | null): Promise<number | null> {
  const args = parentOid
    ? ["diff-tree", "-r", "-z", "--numstat", "-M", "--no-commit-id", "--end-of-options", parentOid, oid, "--"]
    : ["diff-tree", "-r", "-z", "--numstat", "-M", "--root", "--no-commit-id", "--end-of-options", oid, "--"];
  try {
    const raw = await run(context, args);
    return numstat(raw).size;
  } catch {
    return null;
  }
}

const statuses = new Set(["A", "C", "D", "M", "R", "T", "U", "X"]);
export function nameStatus(raw: string): { path: string; oldPath?: string; status: string }[] {
  const entries = raw.split("\0"),
    files: { path: string; oldPath?: string; status: string }[] = [];
  for (let i = 0; i < entries.length; i++) {
    const status = entries[i];
    if (!status) continue;
    const letter = status[0];
    if (!statuses.has(letter)) throw new HarnessError("UNSUPPORTED", "History returned an unsupported entry.");
    if (letter === "R" || letter === "C") {
      const oldPath = entries[++i],
        path = entries[++i];
      if (oldPath === undefined || path === undefined || !oldPath || !path)
        throw new HarnessError("UNSUPPORTED", "History returned an unsupported entry.");
      files.push({ path, oldPath, status });
    } else {
      const path = entries[++i];
      if (path === undefined || !path) throw new HarnessError("UNSUPPORTED", "History returned an unsupported entry.");
      files.push({ path, status });
    }
  }
  return files;
}
export function numstat(raw: string): Map<string, { additions: number | null; deletions: number | null }> {
  const entries = raw.split("\0"),
    stats = new Map<string, { additions: number | null; deletions: number | null }>();
  for (let i = 0; i < entries.length; i++) {
    const row = entries[i];
    if (!row) continue;
    const first = row.indexOf("\t"), second = row.indexOf("\t", first + 1);
    if (first === -1) continue;
    const added = row.slice(0, first),
      removed = second === -1 ? row.slice(first + 1) : row.slice(first + 1, second),
      path = second === -1 ? "" : row.slice(second + 1);
    const binary = added === "-" && removed === "-";
    if (path === "") {
      const oldPath = entries[++i],
        renamed = entries[++i];
      if (renamed !== undefined) stats.set(renamed, { additions: binary ? null : Number(added), deletions: binary ? null : Number(removed) });
      if (oldPath === undefined || renamed === undefined) break;
    } else if (path !== undefined) {
      stats.set(path, { additions: binary ? null : Number(added), deletions: binary ? null : Number(removed) });
    }
  }
  return stats;
}
export async function assertPinned(context: HistoryContext, entry: HistoryEntry) {
  const current = await headState(context).catch(() => null);
  if (!current || current.headOid !== entry.headOid || current.branch !== entry.branch)
    throw new HarnessError("HISTORY_CHANGED", "History changed. Refresh history to continue.");
  const { upstreamRef, upstreamOid } = await upstreamState(context, current.branch);
  if (upstreamRef !== entry.upstreamRef || upstreamOid !== entry.upstreamOid)
    throw new HarnessError("HISTORY_CHANGED", "History changed. Refresh history to continue.");
}
// The raw commit object keeps the parent a shallow graft hides from rev-list.
export async function parentsOf(context: HistoryContext, oid: string): Promise<{ first: string | null; missing: boolean }> {
  const raw = await run(context, ["cat-file", "-p", oid]);
  const first = [...raw.split("\n\n", 1)[0].matchAll(/^parent ([0-9a-f]{40})$/gm)][0]?.[1] ?? null;
  if (!first || !oidPattern.test(first)) return { first: null, missing: false };
  const type = await run(context, ["cat-file", "-t", first])
    .then((value) => value.trim())
    .catch(() => null);
  return { first, missing: type !== "commit" };
}
export function diffArgs(parentOid: string | null, oid: string, kind: "--name-status" | "--numstat" | "-p") {
  return parentOid
    ? ["diff", "-r", "-z", "--no-color", "--no-ext-diff", "--no-textconv", "-M", kind, "--end-of-options", parentOid, oid, "--"]
    : [
        "diff-tree", "-r", "-z", "--no-color", "--no-ext-diff", "--no-textconv", "-M", kind, "--root",
        "--no-commit-id", "--end-of-options", oid, "--",
      ];
}
