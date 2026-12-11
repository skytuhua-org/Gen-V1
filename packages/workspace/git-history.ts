import { HarnessError } from "../contracts/index.ts";
import {
  CODE_REVIEW_LIMITS,
  GIT_HISTORY_LIMITS,
  type ComparisonFile,
  type GitHistoryCommit,
  type GitHistoryCommitDetail,
  type GitHistoryPage,
  type GitHistoryPatch,
} from "../contracts/code-review.ts";
import { localPath, reviewHash } from "./code-review.ts";
import {
  GitHistorySnapshots,
  type HistoryContext,
  type HistoryEntry,
} from "./git-history-snapshots.ts";
import {
  assertPinned,
  diffArgs,
  fileCount,
  headState,
  nameStatus,
  numstat,
  parentsOf,
  parseOid,
  run,
  unpushedSet,
  upstreamState,
} from "./git-history-git.ts";
import { filterPatch } from "./git-history-patch.ts";

export { GitHistorySnapshots };
export type { HistoryContext };

const cursorPattern = /^([a-f0-9]{64}):(\d{1,7})$/;
export async function readHistoryPage(
  context: HistoryContext,
  snapshots: GitHistorySnapshots,
  cursor?: string,
): Promise<GitHistoryPage> {
  const page = GIT_HISTORY_LIMITS.page;
  let entry: HistoryEntry;
  let offset = 0;
  if (!cursor) {
    const state = await headState(context);
    if (!state.headOid)
      return {
        snapshotId: null,
        branch: state.branch,
        headOid: null,
        upstreamRef: null,
        commits: [],
        nextCursor: null,
      };
    const { upstreamRef, upstreamOid } = await upstreamState(context, state.branch);
    const unpushed = upstreamOid ? await unpushedSet(context, state.headOid, upstreamOid) : null;
    entry = snapshots.save({
      owner: context.owner,
      id: reviewHash([context.owner, "history", state.headOid, state.branch, upstreamRef, upstreamOid, Date.now()]),
      headOid: state.headOid,
      branch: state.branch,
      upstreamRef,
      upstreamOid,
      unpushed,
      served: new Set(),
      comparisons: new Map(),
    });
  } else {
    const parsed = cursorPattern.exec(cursor);
    if (!parsed) throw new HarnessError("INVALID_INPUT", "The history cursor is unavailable.");
    entry = snapshots.get(context.owner, parsed[1]);
    offset = Number(parsed[2]);
    await assertPinned(context, entry);
  }
  const raw = await run(context, [
    "log",
    "--topo-order",
    `--max-count=${page + 1}`,
    `--skip=${offset}`,
    "-z",
    "--format=tformat:%H%x00%P%x00%an%x00%aI%x00%s",
    "--end-of-options",
    entry.headOid,
    "--",
  ]);
  // -z terminates each tformat record with NUL. Git author and subject
  // fields may contain other control bytes; keep empty fields (e.g. root parents).
  const fields = raw.split("\0");
  if (fields.pop() !== "" || fields.length % 5 !== 0)
    throw new HarnessError("UNSUPPORTED", "History enumeration returned malformed data.");
  const hasMore = fields.length > page * 5;
  const commits: GitHistoryCommit[] = [];
  for (let i = 0; i < Math.min(fields.length, page * 5); i += 5) {
    const [oid, parents, author, authoredAt, subject] = fields.slice(i, i + 5);
    if (!oid || !parseOid(oid)) throw new HarnessError("UNSUPPORTED", "History enumeration returned malformed data.");
    let parentOid = parseOid((parents ?? "").split(" ").filter(Boolean)[0] ?? "");
    // %P hides a shallow graft's parent; only a genuine root counts as root.
    let grafted = false;
    if (!parentOid) {
      const detail = await parentsOf(context, oid);
      parentOid = detail.first;
      grafted = detail.missing;
    }
    commits.push({
      oid,
      subject: (subject ?? "").slice(0, 1024),
      author: (author ?? "").slice(0, 512),
      authoredAt: /^\d{4}-\d{2}-\d{2}T/.test(authoredAt ?? "") ? authoredAt! : "",
      filesChanged: grafted ? null : await fileCount(context, oid, parentOid),
      pushState: entry.unpushed === null ? "unknown" : entry.unpushed.has(oid) ? "unpushed" : "notMarked",
    });
    entry.served.add(oid);
    if (entry.served.size > GIT_HISTORY_LIMITS.rowsPerSnapshot) break;
  }
  const nextCursor =
    hasMore && entry.served.size < GIT_HISTORY_LIMITS.rowsPerSnapshot
      ? `${entry.id}:${offset + commits.length}`
      : null;
  return {
    snapshotId: entry.id,
    branch: entry.branch,
    headOid: entry.headOid,
    upstreamRef: entry.upstreamRef,
    commits,
    nextCursor,
  };
}


export async function readHistoryCommit(
  context: HistoryContext,
  snapshots: GitHistorySnapshots,
  snapshotId: string,
  oid: string,
): Promise<GitHistoryCommitDetail> {
  const entry = snapshots.get(context.owner, snapshotId);
  if (!entry.served.has(oid)) throw new HarnessError("NOT_FOUND", "The selected commit is not in this history.");
  await assertPinned(context, entry);
  const { first, missing } = await parentsOf(context, oid);
  if (missing)
    throw new HarnessError("HISTORY_GRAFTED", "This commit's parent is outside the local clone; its diff is unavailable.");
  const parentOid = first;
  const [names, stats] = await Promise.all([
    run(context, diffArgs(parentOid, oid, "--name-status")),
    run(context, diffArgs(parentOid, oid, "--numstat")),
  ]);
  const listed = nameStatus(names),
    counted = numstat(stats),
    truncated = listed.length > CODE_REVIEW_LIMITS.files;
  const files: ComparisonFile[] = listed.slice(0, CODE_REVIEW_LIMITS.files).map((row) => {
    const stat = counted.get(row.path);
    const file: ComparisonFile = {
      path: row.path,
      ...(row.oldPath ? { oldPath: row.oldPath } : {}),
      status: row.status,
      untracked: false,
      additions: stat?.additions ?? null,
      deletions: stat?.deletions ?? null,
    };
    if (!localPath(row.path) || (row.oldPath && !localPath(row.oldPath))) file.patchUnavailable = "unsupported-path";
    return file;
  });
  const comparisonId = reviewHash([context.owner, snapshotId, oid, parentOid, files]);
  entry.comparisons.set(comparisonId, { oid, parentOid, files });
  return {
    comparisonId,
    oid,
    parentOid,
    basis: parentOid ? "first-parent" : "root",
    files,
    filesTruncated: truncated,
  };
}
const patch = (
  comparisonId: string,
  file: ComparisonFile,
  state: GitHistoryPatch["state"],
  text: string | null = null,
  reason?: GitHistoryPatch["reason"],
): GitHistoryPatch => ({ comparisonId, file, state, text, ...(reason ? { reason } : {}) });

export async function readHistoryFile(
  context: HistoryContext,
  snapshots: GitHistorySnapshots,
  comparisonId: string,
  name: string,
): Promise<GitHistoryPatch> {
  const { entry, comparison } = snapshots.comparison(context.owner, comparisonId);
  await assertPinned(context, entry);
  const file = comparison.files.find((item) => item.path === name);
  if (!file) throw new HarnessError("NOT_FOUND", "The selected file is not in this comparison.");
  if (!localPath(name) || (file.oldPath && !localPath(file.oldPath)))
    return patch(comparisonId, file, "unavailable", null, "unsupported-path");
  if (file.patchUnavailable) return patch(comparisonId, file, "unavailable", null, file.patchUnavailable);
  if (file.status.includes("U")) return patch(comparisonId, file, "unavailable", null, "conflict");
  const paths = [name, ...(file.oldPath ? [file.oldPath] : [])].map((value) => ":(literal)" + value);
  const args = [...diffArgs(comparison.parentOid, comparison.oid, "-p"), ...paths];
  const statArgs = [...diffArgs(comparison.parentOid, comparison.oid, "--numstat"), ...paths];
  try {
    const [raw, stats] = await Promise.all([run(context, args), run(context, statArgs)]);
    const stat = numstat(stats).get(name) ?? (file.oldPath ? numstat(stats).get(file.oldPath) : undefined);
    if (stat && stat.additions === null) return patch(comparisonId, file, "binary");
    const text = filterPatch(raw, new Set([name, ...(file.oldPath ? [file.oldPath] : [])]));
    if (Buffer.byteLength(text) > CODE_REVIEW_LIMITS.patchBytes)
      return patch(comparisonId, file, "truncated", null, "resource-limit");
    return patch(comparisonId, file, text ? "text" : "empty", text);
  } catch (error) {
    if (error instanceof HarnessError && error.code === "RESOURCE_LIMIT")
      return patch(comparisonId, file, "truncated", null, "resource-limit");
    if (error instanceof HarnessError && error.code === "GIT_ERROR")
      return patch(comparisonId, file, "unavailable", null, "patch-omitted");
    throw error;
  }
}
