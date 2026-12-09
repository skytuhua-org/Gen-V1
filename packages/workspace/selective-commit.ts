import {scanDiff} from './secret-scan.ts';
import {SecretScanHost} from './secret-scan-host.ts';
import {capabilityEnabled} from '../core/capability-flags.ts';
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, open, rename, rm, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { HarnessError } from "../contracts/index.ts";
import { readBoundFile } from "../core/file-access.ts";
import { gitExecutable } from "../capabilities/process.ts";
import {
  selectiveCommitV1Schema,
  type CheckpointScope,
  type SelectiveCommitHunk,
  type SelectiveCommitV1,
} from "../contracts/workspace-checkpoints.ts";
import { sha256hex, type EditJournal } from "./edit-journal.ts";
import type { ProjectTools, WorkspaceBinding } from "./tools.ts";

// M08 hunk-exact selective commit. A preview builds candidate hunks from the
// proven pre/post images (git diff HEAD in the attested managed worktree) and
// labels each hunk with the journal's attribution. A commit reads HEAD into
// a private temporary index,
// applies only the approved hunk bodies, writes the tree and the commit
// object, verifies the commit, and only then advances the branch with a
// compare-and-swap update-ref while holding the caller index lock, then
// publishes the staged delta. If the commit object exists but the ref/index
// outcome is uncertain, the record carries observedCommit — never a blind
// retry, never `git add -A`/`commit -a`/`reset --hard`.

export type HunkAttribution = "proven" | "process-window" | "unattributed";

interface SelectiveCandidate {
  path: string;
  index: number;
  digest: string;
  patch: string;
  attribution: HunkAttribution;
  requiresExplicitSelection: boolean;
}

export type SelectiveOmissionReason = "preview-cap" | "binary-or-oversized" | "unreadable" | "encoding";

export interface SelectiveOmission {
  path: string;
  reason: SelectiveOmissionReason;
}

export interface SelectivePreview {
  repositoryIdentity: string;
  managedWorktreeId: string;
  branch: string;
  expectedHead: string;
  candidates: SelectiveCandidate[];
  omissions: SelectiveOmission[];
  omittedCount: number;
  omissionReasons: Record<SelectiveOmissionReason, number>;
}

export interface SelectiveCommitResult {
  record: SelectiveCommitV1;
  applied: boolean;
  head: string;
}

const SELECTIVE_COMMIT_KIND = "workspaceSelectiveCommit" as const;
const SELECTIVE_PREVIEW_KIND = "workspaceSelectivePreview" as const;
const SELECTIVE_APPROVAL_KIND = "workspaceSelectiveApproval" as const;

// The preview a commit is approved against. Stored at preview time so a
// commit refuses to run when the reviewed branch has since been abandoned —
// an identical HEAD on a different branch is not the approval the user took.
interface SelectivePreviewBinding {
  version: 1;
  managedWorktreeId: string;
  branch: string;
  expectedHead: string;
  indexDigest: string;
  createdAt: string;
}

interface SelectiveApprovalBinding {
  version: 1;
  approvalId: string;
  threadId: string;
  managedWorktreeId: string;
  branch: string;
  expectedHead: string;
  indexDigest: string;
  selectedHunks: SelectiveCommitHunk[];
  message: string;
  createdAt: string;
}

const sortedHunks = (hunks: readonly SelectiveCommitHunk[]) =>
  [...hunks].sort((a, b) => (a.path === b.path ? a.index - b.index || a.digest.localeCompare(b.digest) : a.path.localeCompare(b.path)));

const sameHunks = (left: readonly SelectiveCommitHunk[], right: readonly SelectiveCommitHunk[]) => {
  const a = sortedHunks(left), b = sortedHunks(right);
  return a.length === b.length && a.every((hunk, index) => hunk.path === b[index]!.path && hunk.index === b[index]!.index && hunk.digest === b[index]!.digest);
};

interface FileSection {
  path: string;
  header: string;
  hunks: string[];
  // Live worktree bytes, for journal attribution. Null when the file is
  // unreadable, binary, or exceeds the capture bound — never proven then.
  postBytes?: Buffer | null;
  headBytes?: Buffer | null;
}

// Split a single-file unified diff into its header (diff/index/---/+++ lines)
// and hunk bodies. Hunks are independent on the preimage, so any subset of a
// file's hunks applies cleanly to the same preimage.
const splitFileDiff = (patch: string, path: string): FileSection => {
  const hunks: string[] = [];
  let headerEnd = 0, cursor = -1;
  for (let at = patch.indexOf("@@"); at !== -1; at = patch.indexOf("@@", at + 1)) {
    if (at > 0 && patch[at - 1] !== "\n") continue;
    if (cursor === -1) {
      headerEnd = at;
    } else {
      hunks.push(patch.slice(cursor, at));
    }
    cursor = at;
  }
  if (cursor === -1) return { path, header: patch, hunks: [] };
  hunks.push(patch.slice(cursor));
  return { path, header: patch.slice(0, headerEnd), hunks };
};

const patchPathNeedsQuote = (path: string) => {
  for (const byte of Buffer.from(path, "utf8")) {
    if (byte < 0x20 || byte === 0x7f || byte >= 0x80 || byte === 0x22 || byte === 0x5c) return true;
  }
  return false;
};

// Match Git patch path quoting semantics: non-ASCII and control bytes are
// C-quoted as escaped UTF-8 bytes, while an unquoted path containing spaces
// is terminated with a TAB on ---/+++ lines. The synthetic new-file patch
// must use the same spelling or `git apply` parses spaces and non-ASCII
// bytes as a different file name.
const quotePatchPath = (path: string) => {
  let escaped = "";
  for (const byte of Buffer.from(path, "utf8")) {
    if (byte === 0x22) escaped += '\\"';
    else if (byte === 0x5c) escaped += '\\\\';
    else if (byte < 0x20 || byte === 0x7f || byte >= 0x80) escaped += `\\${byte.toString(8).padStart(3, "0")}`;
    else escaped += String.fromCharCode(byte);
  }
  return `"${escaped}"`;
};

const diffGitPatchPath = (path: string, prefix: "a/" | "b/") => {
  const candidate = `${prefix}${path}`;
  return patchPathNeedsQuote(candidate) ? quotePatchPath(candidate) : candidate;
};

const filePatchPath = (path: string, prefix: "a/" | "b/") => {
  const formatted = diffGitPatchPath(path, prefix);
  return formatted.startsWith('"') || !path.includes(" ") ? formatted : formatted + String.fromCharCode(9);
};

const newFilePatch = (path: string, text: string): FileSection => {
  const lines = text.split("\n");
  const count = text === "" ? 0 : text.endsWith("\n") ? lines.length - 1 : lines.length;
  const body = lines.slice(0, count).map((line) => "+" + line);
  if (text && !text.endsWith("\n")) body.push("\\ No newline at end of file");
  // An empty file has no hunk; the patch is its header only.
  const hunks = count === 0 ? "" : `@@ -0,0 +1,${count} @@\n${body.join("\n")}\n`;
  return {
    path,
    header: `diff --git ${diffGitPatchPath(path, "a/")} ${diffGitPatchPath(path, "b/")}\nnew file mode 100644\nindex 0000000..0000000\n--- /dev/null\n+++ ${filePatchPath(path, "b/")}\n`,
    hunks: [hunks],
  };
};

const execFileAsync = promisify(execFile);

// Git otherwise treats `*`/`?`/`[...]` in a pathspec as a glob. Candidate
// paths come from `-z` status output and are already exact, so every pathspec
// lookup must opt out of that expansion. (`check-attr` takes literal pathnames,
// not pathspecs, and intentionally does not use this prefix.)
const literalPathspec = (path: string) => `:(literal)${path}`;

const directGitNullFile = process.platform === "win32" ? "NUL" : "/dev/null";
const directGitEnvironment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith("GIT_"))),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: directGitNullFile,
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_LAZY_FETCH: "1",
});
const selectiveCancelled = () => new HarnessError("CANCELLED", "Selective commit was cancelled.");
const directGit = async (
  worktree: string,
  args: string[],
  options: { maxBuffer?: number; timeout?: number; signal?: AbortSignal } = {},
): Promise<Buffer> => {
  if (options.signal?.aborted) throw selectiveCancelled();
  try {
    const result = await execFileAsync(gitExecutable(), [
      "--no-pager", "--no-replace-objects",
      "-c", "core.hooksPath=" + directGitNullFile, "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "core.autocrlf=false",
      "-c", "submodule.recurse=false", "-c", "diff.external=", "-c", "core.attributesFile=", "-c", "core.excludesFile=", "-c", "credential.helper=",
      ...args,
    ], {
      cwd: worktree,
      encoding: "buffer",
      maxBuffer: options.maxBuffer ?? 9 * 1024 * 1024,
      timeout: options.timeout ?? 30_000,
      ...(options.signal ? { signal: options.signal } : {}),
      env: directGitEnvironment(),
      windowsHide: true,
    });
    return result.stdout as Buffer;
  } catch (error) {
    if (options.signal?.aborted) throw selectiveCancelled();
    throw error;
  }
};

// Resolve the exact HEAD blob through ls-tree rather than concatenating the
// path into a revision expression. `-z` output carries raw path bytes; object
// ids are ASCII and cannot be influenced by path syntax.
const readHeadBlob = async (worktree: string, path: string, signal: AbortSignal): Promise<Buffer | null> => {
  const treeOutput = await directGit(worktree, ["ls-tree", "-z", "HEAD", "--", literalPathspec(path)], { signal });
  if (!treeOutput) return null;
  const tab = treeOutput.indexOf(0x09), nul = treeOutput.indexOf(0);
  if (tab < 0 || nul <= tab) return null;
  const oid = /^[0-7]{6} blob ([0-9a-f]{40})$/.exec(treeOutput.subarray(0, tab).toString("ascii"))?.[1];
  if (!oid || !treeOutput.subarray(tab + 1, nul).equals(Buffer.from(path, "utf8"))) return null;
  return directGit(worktree, ["cat-file", "blob", oid], { signal });
};

const repositoryIdentity = (binding: WorkspaceBinding) =>
  sha256hex(JSON.stringify(["repository", binding.commonDirectory, binding.commonDirectoryIdentity.dev, binding.commonDirectoryIdentity.ino]));

const indexLimit = 32 * 1024 * 1024;
const callerIndex = async (path: string) => {
  const info = await lstat(path, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n) throw new HarnessError("CAPABILITY_DENIED", "The caller index is not an owned regular file.");
  const bytes = await readBoundFile(path, indexLimit, { dev: String(info.dev), ino: String(info.ino), size: Number(info.size) });
  return { bytes, mtimeNs: info.mtimeNs };
};

const copyIndex = async (file: FileHandle, snapshot: Awaited<ReturnType<typeof callerIndex>>) => {
  await file.writeFile(snapshot.bytes);
  // Git uses the index file's mtime to detect racily clean entries. Copying
  // only the bytes can make those entries look clean against a newer index.
  const nsPerSecond = 1_000_000_000n;
  const seconds = snapshot.mtimeNs / nsPerSecond - (snapshot.mtimeNs % nsPerSecond < 0n ? 1n : 0n);
  const timestamp = new Date(Number(seconds) * 1000);
  await file.utimes(timestamp, timestamp);
};

const indexDelta = (diff: string, selectedPaths: Set<string>) => {
  const fields = diff.split("\0");
  const entries: string[] = [];
  for (let offset = 0; offset < fields.length - 1; offset += 2) {
    const entry = /^:[0-7]{6} ([0-7]{6}) [0-9a-f]{40} ([0-9a-f]{40}) [ADMT]$/.exec(fields[offset]);
    const path = fields[offset + 1];
    if (!entry || !path || path.includes("\uFFFD"))
      throw new HarnessError("CAPABILITY_DENIED", "Git returned an unsupported index change.");
    if (!selectedPaths.has(path))
      throw new HarnessError("REVISION_CHANGED", "The approved selection overlaps another staged path. Refresh the preview.");
    entries.push(`${entry[1]} ${entry[2]}\t${path}\0`);
  }
  return entries.join("");
};

type Publication = {
  branch: "not-updated" | "updated" | "unknown";
  index: "not-published" | "published" | "unknown";
};
type SelectiveRecord = SelectiveCommitV1 & { uncertain?: boolean; observedHead?: string; publication?: Publication };

export class SelectiveCommitService {
  constructor(private readonly projects: ProjectTools, private readonly journal?: EditJournal) {}

  private async candidates(
    git: (args: string[], environment?: NodeJS.ProcessEnv) => Promise<string>,
    worktree: string,
    scope: CheckpointScope | undefined,
    signal: AbortSignal,
  ): Promise<{ sections: FileSection[]; omissions: SelectiveOmission[]; omittedCount: number; omissionReasons: Record<SelectiveOmissionReason, number> }> {
    // Git status may refresh the caller index by default, even for review.
    const readOnlyGit = { GIT_OPTIONAL_LOCKS: "0" };
    const entries = (await git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], readOnlyGit)).split("\0");
    const allNames: string[] = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry) continue;
      // In -z mode a rename/copy emits the new path then the old path as a
      // separate operand; consume it. Paths are never quoted or " -> "-joined.
      const name = entry.slice(3);
      if (/[RC]/.test(entry.slice(0, 2))) i++;
      if (name.split("/").at(-1) !== ".harness-directory-guard") allNames.push(name);
    }
    const names = allNames.slice(0, 200);
    const omissions: SelectiveOmission[] = [];
    let omittedCount = 0;
    const omissionReasons: Record<SelectiveOmissionReason, number> = { "preview-cap": 0, "binary-or-oversized": 0, unreadable: 0, encoding: 0 };
    const omit = (path: string, reason: SelectiveOmissionReason) => {
      omittedCount++;
      omissionReasons[reason]++;
      // Keep the exact count bounded: thousands of omitted binaries must not
      // make the review response itself unbounded.
      if (omissions.length < 50) omissions.push({ path, reason });
    };
    for (const path of allNames.slice(200)) omit(path, "preview-cap");
    const sections: FileSection[] = [];
    for (const path of names) {
      const status = (await git(["status", "--porcelain=v1", "--", literalPathspec(path)], readOnlyGit)).slice(0, 2);
      if (status === "??") {
        const bytes = await readBoundFile(join(worktree, path), 8 * 1024 * 1024 + 1).catch(() => null);
        if (bytes === null) { omit(path, "unreadable"); continue; }
        if (bytes.includes(0) || bytes.length > 8 * 1024 * 1024) { omit(path, "binary-or-oversized"); continue; }
        let text: string;
        try {
          // A synthesized patch must carry the file's exact bytes; lossy
          // decoding would commit replacement characters instead. ignoreBOM
          // keeps a leading BOM as U+FEFF so it survives the re-encode.
          text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch {
          omit(path, "encoding");
          continue;
        }
        sections.push({ ...newFilePatch(path, text), postBytes: bytes });
        continue;
      }
      const patchOutput = await directGit(worktree, [
        "diff", "--full-index", "--no-ext-diff", "--no-textconv", "HEAD", "--", literalPathspec(path),
      ], { signal }).catch((error: unknown) => {
        if ((error as {code?: unknown})?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return null;
        throw error;
      });
      if (patchOutput === null) { omit(path, "binary-or-oversized"); continue; }
      if (!patchOutput.length) continue;
      let patch: string;
      try {
        patch = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(patchOutput);
      } catch {
        omit(path, "encoding");
        continue;
      }
      const post = await readBoundFile(join(worktree, path), 8 * 1024 * 1024 + 1).catch(() => null);
      // The hunk preimage is HEAD's image of the file; per-hunk coverage maps
      // each removed line back through the foreign delta into each receipt's
      // own preimage space. The blob is fetched straight from the worktree's
      // repository: the review-bound `git` callback caps stdout below the
      // 8 MiB image bound, which would silently drop large-file coverage.
      const head = await readHeadBlob(worktree, path, signal);
      const exactUtf8 = (bytes: Buffer | null) => {
        if (!bytes) return true;
        try {
          new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
          return true;
        } catch {
          return false;
        }
      };
      const attribute = (await git(["check-attr", "-z", "working-tree-encoding", "--", path], readOnlyGit)).split(" ");
      const transcoded = !!attribute[2] && attribute[2] !== "unspecified" && attribute[2] !== "unset";
      // Git emits tracked text patches as raw bytes. If either image is not
      // exact UTF-8, the decoded patch has already replaced bytes and cannot
      // be approved or applied safely. A declared working-tree-encoding is
      // different: Git transcodes that file before diffing, so the patch is
      // exact UTF-8 even though the working-copy bytes are not.
      if (!exactUtf8(head) || (!transcoded && !exactUtf8(post))) {
        const bytes = !exactUtf8(head) ? head : post;
        omit(path, bytes && (bytes.includes(0) || bytes.length > 8 * 1024 * 1024) ? "binary-or-oversized" : "encoding");
        continue;
      }
      sections.push({ ...splitFileDiff(patch, path), postBytes: post && post.length <= 8 * 1024 * 1024 ? post : null, headBytes: head && head.length <= 8 * 1024 * 1024 ? head : null });
    }
    void scope;
    return { sections, omissions, omittedCount, omissionReasons };
  }

  // The HEAD preimage and postimage line numbers a hunk changes — the
  // coverage the journal must prove. Both sides are positional; removed
  // lines also carry content so the journal can match an identical line the
  // diff anchored to a different copy.
  private hunkChange(patch: string): { removed: Map<number, string>; added: Set<number> } | null {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/m.exec(patch);
    if (!match) return null;
    let before = parseInt(match[1], 10), after = parseInt(match[2], 10);
    const removed = new Map<number, string>(), added = new Set<number>();
    for (const line of patch.slice(patch.indexOf("\n") + 1).split("\n")) {
      if (line.startsWith("-")) { removed.set(before, line.slice(1).replace(/\r$/, "")); before++; }
      else if (line.startsWith("+")) added.add(after++);
      else if (line.startsWith(" ")) { before++; after++; }
      else if (line.startsWith("\\")) continue;
      else if (line.startsWith("@@")) break;
    }
    return { removed, added };
  }

  private attributionFor(scope: CheckpointScope | undefined, path: string, postBytes: Buffer | null, headBytes: Buffer | null, patch: string, claims: Map<string, Set<number>>, reservedRemoved: Set<number>): { attribution: HunkAttribution; requiresExplicitSelection: boolean } {
    const attribution = this.journal && scope ? this.journal.hunkAttribution(scope, path, postBytes, headBytes, this.hunkChange(patch), claims, reservedRemoved) : "unattributed";
    return { attribution, requiresExplicitSelection: attribution !== "proven" };
  }

  async preview(projectId: string, threadId: string, scope?: CheckpointScope): Promise<SelectivePreview> {
    return this.projects.managedWorktree(projectId, threadId, async ({ git, binding, signal }) => {
      const head = (await git(["rev-parse", "HEAD"])).trim();
      const branch = (await git(["branch", "--show-current"])).trim();
      if (!/^[0-9a-f]{40}$/.test(head) || !branch) throw new HarnessError("CAPABILITY_DENIED", "A managed working copy needs a branch and a commit head.");
      const indexPath = join(binding.gitDirectory, "index");
      const indexDigest = sha256hex((await callerIndex(indexPath)).bytes);
      const { sections, omissions, omittedCount, omissionReasons } = await this.candidates(git, binding.path, scope, signal);
      if (sha256hex((await callerIndex(indexPath)).bytes) !== indexDigest)
        throw new HarnessError("REVISION_CHANGED", "The caller index changed while preparing the preview.");
      const candidates: SelectiveCandidate[] = [];
      for (const section of sections) {
        // Coverage positions are claimed per file across its hunks, so two
        // hunks can never jointly over-claim one receipt's region.
        const claims = new Map<string, Set<number>>();
        // Every HEAD line some hunk of this file removes is reserved for the
        // hunk removing it: a same-content fallback can only borrow coverage
        // no hunk removes, so a foreign hunk can never consume the position a
        // proven hunk matches exactly.
        const reservedRemoved = new Set<number>();
        for (const patch of section.hunks) for (const position of this.hunkChange(patch)?.removed.keys() ?? []) reservedRemoved.add(position);
        section.hunks.forEach((patch, index) => {
          candidates.push({ path: section.path, index, digest: sha256hex(section.header + patch), patch: section.header + patch, ...this.attributionFor(scope, section.path, section.postBytes ?? null, section.headBytes ?? null, patch, claims, reservedRemoved) });
        });
      }
      // Bind any later approval to this exact branch, head and semantic
      // caller index: a checkout or index edit elsewhere is not the approval
      // the user took.
      this.storePreview(binding, {
        version: 1,
        managedWorktreeId: binding.id,
        branch,
        expectedHead: head,
        indexDigest,
        createdAt: new Date().toISOString(),
      });
      return { repositoryIdentity: repositoryIdentity(binding), managedWorktreeId: binding.id, branch, expectedHead: head, candidates, omissions, omittedCount, omissionReasons };
    });
  }

  /** Record the exact user-approved selection after re-validating the live
   * branch, head, caller index and hunk bodies. The approval itself is a
   * durable host record; a random client-supplied identifier is never proof. */
  async approve(
    projectId: string,
    threadId: string,
    input: { expectedHead: string; branch: string; selectedHunks: SelectiveCommitHunk[]; message: string; scope?: CheckpointScope },
  ): Promise<{ approvalId: string }> {
    const selected = selectiveCommitV1Schema.shape.selectedHunks.parse(input.selectedHunks);
    if (!selected.length) throw new HarnessError("INVALID_INPUT", "Select at least one hunk.");
    const message = input.message?.trim();
    if (!message || message.length > 4000) throw new HarnessError("INVALID_INPUT", "A commit message is required.");
    return this.projects.managedWorktree(projectId, threadId, async ({ git, binding, signal }) => {
      const head = (await git(["rev-parse", "HEAD"])).trim();
      const branch = (await git(["branch", "--show-current"])).trim();
      if (head !== input.expectedHead || !branch || branch !== input.branch) throw new HarnessError("REVISION_CHANGED", "The reviewed head or branch changed. Refresh the selection before approving it.");
      const previewed = this.projects.store.get<SelectivePreviewBinding>(SELECTIVE_PREVIEW_KIND, binding.id);
      if (!previewed || previewed.expectedHead !== input.expectedHead || previewed.branch !== branch)
        throw new HarnessError("REVISION_CHANGED", "The selection is not bound to the current branch. Refresh the preview before approving it.");
      const indexDigest = sha256hex((await callerIndex(join(binding.gitDirectory, "index"))).bytes);
      if (previewed.indexDigest !== indexDigest)
        throw new HarnessError("REVISION_CHANGED", "The selection is not bound to the current index. Refresh the preview before approving it.");

      // Validate against freshly rebuilt candidates before recording approval.
      const { sections } = await this.candidates(git, binding.path, input.scope, signal);
      const sectionsByPath = new Map(sections.map((section) => [section.path, section]));
      for (const hunk of sortedHunks(selected)) {
        const section = sectionsByPath.get(hunk.path);
        if (!section || section.hunks[hunk.index] === undefined) throw new HarnessError("REVISION_CHANGED", `The change at ${hunk.path} is no longer available. Refresh before approving it.`);
        if (sha256hex(section.header + section.hunks[hunk.index]) !== hunk.digest) throw new HarnessError("REVISION_CHANGED", `The hunk at ${hunk.path} changed. Refresh before approving it.`);
      }

      const approval: SelectiveApprovalBinding = {
        version: 1,
        approvalId: randomUUID(),
        threadId,
        managedWorktreeId: binding.id,
        branch,
        expectedHead: input.expectedHead,
        indexDigest,
        selectedHunks: sortedHunks(selected),
        message,
        createdAt: new Date().toISOString(),
      };
      this.projects.store.internal("workspace.selective.approved", threadId, () => {
        this.projects.store.put(SELECTIVE_APPROVAL_KIND, approval.approvalId, threadId, approval);
      });
      return { approvalId: approval.approvalId };
    });
  }

  async commit(
    projectId: string,
    threadId: string,
    input: { expectedHead: string; selectedHunks: SelectiveCommitHunk[]; message: string; approvalId: string; secretApprovalId?: string; author?: { name: string; email: string }; scope?: CheckpointScope },
  ): Promise<SelectiveCommitResult> {
    const selected = selectiveCommitV1Schema.shape.selectedHunks.parse(input.selectedHunks);
    if (!selected.length) throw new HarnessError("INVALID_INPUT", "Select at least one hunk.");
    const selectedPaths = new Set(selected.map(hunk => hunk.path));
    const message = input.message?.trim();
    if (!message || message.length > 4000) throw new HarnessError("INVALID_INPUT", "A commit message is required.");
    return this.projects.managedWorktree(projectId, threadId, async ({ git, binding, signal }) => {
      const head = (await git(["rev-parse", "HEAD"])).trim();
      const branch = (await git(["branch", "--show-current"])).trim();
      if (head !== input.expectedHead || !branch) throw new HarnessError("REVISION_CHANGED", "The reviewed head changed. Refresh the selection before committing.");
      const previewed = this.projects.store.get<SelectivePreviewBinding>(SELECTIVE_PREVIEW_KIND, binding.id);
      if (!previewed || previewed.expectedHead !== input.expectedHead || previewed.branch !== branch)
        throw new HarnessError("REVISION_CHANGED", "The approved selection is not bound to the current branch. Refresh the preview before committing.");
      if (this.records(binding.id).some(receipt => receipt.approvalId === input.approvalId && receipt.uncertain))
        throw new HarnessError("REVISION_CHANGED", "The previous selective commit may have been published. Inspect the branch and index before retrying.");
      const indexPath = join(binding.gitDirectory, "index");
      const snapshot = await callerIndex(indexPath);
      const indexDigest = sha256hex(snapshot.bytes);
      if (previewed.indexDigest !== indexDigest)
        throw new HarnessError("REVISION_CHANGED", "The approved selection is not bound to the current index. Refresh the preview before committing.");
      const approval = this.projects.store.get<SelectiveApprovalBinding>(SELECTIVE_APPROVAL_KIND, input.approvalId);
      if (!approval || approval.threadId !== threadId || approval.managedWorktreeId !== binding.id || approval.branch !== branch || approval.expectedHead !== input.expectedHead || approval.indexDigest !== indexDigest || approval.message !== message || !sameHunks(approval.selectedHunks, selected))
        throw new HarnessError("APPROVAL_REQUIRED", "Approve the exact current hunk selection, branch, head, index and commit message before committing.");

      // Rebuild the candidate set from live proven images and match the approved selection exactly.
      const { sections } = await this.candidates(git, binding.path, input.scope, signal);
      const sectionsByPath = new Map(sections.map((section) => [section.path, section]));
      const selectedByPath = new Map<string, { section: FileSection; indexes: number[] }>();
      for (const hunk of [...selected].sort((a, b) => (a.path === b.path ? a.index - b.index : a.path.localeCompare(b.path)))) {
        const section = sectionsByPath.get(hunk.path);
        if (!section || section.hunks[hunk.index] === undefined) throw new HarnessError("REVISION_CHANGED", `The change at ${hunk.path} is no longer available. Refresh before committing.`);
        const patch = section.header + section.hunks[hunk.index];
        if (sha256hex(patch) !== hunk.digest) throw new HarnessError("REVISION_CHANGED", `The hunk at ${hunk.path} changed. Refresh before committing.`);
        const group = selectedByPath.get(hunk.path);
        if (group) group.indexes.push(hunk.index);
        else selectedByPath.set(hunk.path, { section, indexes: [hunk.index] });
      }
      const patchParts = [...selectedByPath.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([, group]) => group.section.header + [...group.indexes].sort((left, right) => left - right).map((index) => group.section.hunks[index]).join(""));


      // T04: scan the exact verified patch bytes after digest verification,
      // before the patch file is written. Binding = expectedHead + sorted
      // selected hunk digests.
      // The host is a pure store wrapper: build it from the store directly so structural test doubles without the tools facade still work.
      const scanHost=new SecretScanHost(this.projects.store);
      if(input.secretApprovalId!==undefined&&!capabilityEnabled('workspace.secretScanV1'))throw new HarnessError('CAPABILITY_DENIED','Secret scanning is not available on this host.');
      if(scanHost.active()){
       let scanResult;
       try{scanResult=scanDiff(patchParts.join(''),{scope:'commit',fingerprintKey:scanHost.key()});}
       catch(error){throw new HarnessError('SECRET_SCAN_FAILED','The secret check failed before anything was written.',{cause:String(error)});}
       const hunkDigests=selected.map(hunk=>`${hunk.path}:${hunk.index}:${hunk.digest}`).sort().join('\n');
       scanHost.enforce({projectId,threadId,scope:'commit',binding:{head:input.expectedHead,hunks:hunkDigests},result:scanResult,...(input.secretApprovalId!==undefined?{secretApprovalId:input.secretApprovalId}:{})});
      }

      const privateIndex = join(binding.gitDirectory, `gen-selective-${randomUUID()}.index`);
      const reconciledIndex = join(binding.gitDirectory, `gen-selective-${randomUUID()}.index`);
      const patchFile = join(binding.gitDirectory, `gen-selective-${randomUUID()}.patch`);
      const lockPath = indexPath + ".lock";
      const environment = { GIT_INDEX_FILE: privateIndex };
      const reconcileEnvironment = { GIT_INDEX_FILE: reconciledIndex };
      const publication: Publication = { branch: "not-updated", index: "not-published" };
      let record: SelectiveCommitV1 | undefined;
      let lockIdentity: { dev: bigint; ino: bigint } | undefined;
      const ownsLock = async () => {
        const current = await lstat(lockPath, { bigint: true }).catch(() => undefined);
        return !!current && current.isFile() && current.nlink === 1n && current.dev === lockIdentity?.dev && current.ino === lockIdentity.ino;
      };
      const active = () => {
        if (signal.aborted) throw new HarnessError("CANCELLED", "Selective commit was cancelled.");
      };
      try {
        const file = await open(patchFile, "wx", 0o600);
        try {
          await file.writeFile(patchParts.join(""));
        } finally {
          await file.close();
        }
        // Materialize the approved snapshot without refreshing the caller index.
        const snapshotFile = await open(reconciledIndex, "wx", 0o600);
        try { await copyIndex(snapshotFile, snapshot); }
        finally { await snapshotFile.close(); }
        const callerTree = (await git(["write-tree"], reconcileEnvironment)).trim();
        await git(["read-tree", input.expectedHead], environment);
        // Recheck selected preimage blobs: the private index must contain the
        // exact expectedHead blob for every selected path.
        for (const path of selectedPaths) {
          const staged = await git(["ls-files", "-s", "--", literalPathspec(path)], environment);
          const expected = await git(["ls-tree", input.expectedHead, "--", literalPathspec(path)]);
          const stagedOid = /^[0-9]+ ([0-9a-f]{40}) /.exec(staged)?.[1] ?? null;
          const expectedOid = /^[0-9]+ [a-z]+ ([0-9a-f]{40})/.exec(expected)?.[1] ?? null;
          if (stagedOid !== expectedOid) throw new HarnessError("REVISION_CHANGED", `The preimage for ${path} changed. Refresh before committing.`);
        }
        await git(["apply", "--cached", "--whitespace=nowarn", "--verbose", patchFile], environment);
        const tree = (await git(["write-tree"], environment)).trim();
        // Merge the caller's staged tree with the approved commit tree before
        // publication. Git reports overlapping staged/selected edits as a
        // conflict here, before the branch or caller index is mutated.
        let mergedIndexTree: string;
        try {
          mergedIndexTree = (await git(["merge-tree", "--write-tree", "--merge-base", input.expectedHead, callerTree, tree])).split(/\r?\n/, 1)[0].trim();
        } catch (error) {
          const details = error instanceof HarnessError ? error.details as {exitCode?: number} | undefined : undefined;
          if (error instanceof HarnessError && error.code === "GIT_ERROR" && details?.exitCode === 1)
            throw new HarnessError("REVISION_CHANGED", "The approved hunks conflict with staged content. Refresh the selection before committing.");
          throw error;
        }
        if (!/^[0-9a-f]{40}$/.test(mergedIndexTree)) throw new HarnessError("CAPABILITY_DENIED", "Git could not reconcile the approved caller index.");
        const delta = indexDelta(await git(["diff-tree", "-r", "--raw", "--no-renames", "--no-abbrev", "-z", callerTree, mergedIndexTree]), selectedPaths);
        if (delta) await git(["update-index", "-z", "--index-info"], reconcileEnvironment, delta);
        if ((await git(["write-tree"], reconcileEnvironment)).trim() !== mergedIndexTree)
          throw new HarnessError("CAPABILITY_DENIED", "The reconciled index does not match the verified staged tree.");
        const reconciled = await callerIndex(reconciledIndex);
        const privateIndexDigest = sha256hex(await readBoundFile(privateIndex, 64 * 1024 * 1024));
        const author = input.author ?? { name: "Gen V1", email: "gen-v1@localhost" };
        const commitOid = (
          await git(
            ["-c", `user.name=${author.name}`, "-c", `user.email=${author.email}`, "commit-tree", tree, "-p", input.expectedHead, "-m", message],
            environment,
          )
        ).trim();
        record = selectiveCommitV1Schema.parse({
          version: 1,
          repositoryIdentity: repositoryIdentity(binding),
          managedWorktreeId: binding.id,
          expectedHead: input.expectedHead,
          privateIndexDigest,
          selectedHunks: selected,
          messageDigest: sha256hex(message),
          approvalId: input.approvalId,
          observedCommit: commitOid,
        });
        // Verify the commit before touching the branch: its tree must be the
        // tree the private index produced and its changed-path set must equal
        // the approved selection.
        const verifyTree = (await git(["rev-parse", `${commitOid}^{tree}`])).trim();
        if (verifyTree !== tree) throw new HarnessError("CAPABILITY_DENIED", "The selective commit does not match its verified tree.");
        const touched = (await git(["diff-tree", "-r", "--name-only", "-z", "--no-commit-id", commitOid])).split("\0").filter(Boolean).sort();
        const approved = [...selectedPaths].sort();
        if (JSON.stringify(touched) !== JSON.stringify(approved))
          throw new HarnessError("CAPABILITY_DENIED", "The selective commit touched files outside the approved selection.");
        active();
        const lock = await open(lockPath, "wx", 0o600).catch(error => {
          if ((error as NodeJS.ErrnoException).code === "EEXIST")
            throw new HarnessError("REVISION_CHANGED", "The caller index is locked by another Git operation. Refresh the preview.");
          throw error;
        });
        try {
          lockIdentity = await lock.stat({ bigint: true });
          const lockedSnapshot = await callerIndex(indexPath);
          if (lockedSnapshot.mtimeNs !== snapshot.mtimeNs || sha256hex(lockedSnapshot.bytes) !== indexDigest)
            throw new HarnessError("REVISION_CHANGED", "The caller index changed before publication. Refresh the preview.");
          await copyIndex(lock, reconciled);
          await lock.sync();
        } finally { await lock.close(); }

        const ref = `refs/heads/${branch}`;
        const currentRef = await git(["symbolic-ref", "-q", "HEAD"]).catch(error => {
          const details = error instanceof HarnessError ? error.details as {exitCode?: number} | undefined : undefined;
          if (error instanceof HarnessError && error.code === "GIT_ERROR" && details?.exitCode === 1) return "";
          throw error;
        });
        if (currentRef.trim() !== ref)
          throw new HarnessError("REVISION_CHANGED", "The branch changed before publication. Refresh the preview.");
        if (!(await ownsLock()))
          throw new HarnessError("REVISION_CHANGED", "Git no longer holds the caller index lock.");
        active();

        // The durable pending receipt precedes the first shared mutation.
        // Holding Git's index lock also prevents ordinary checkout and staging.
        this.storeRecord(binding, commitOid, { ...record, uncertain: true, publication: { ...publication, branch: "unknown" } });
        publication.branch = "unknown";
        await git(["update-ref", ref, commitOid, input.expectedHead]);
        publication.branch = "updated";
        if (!(await ownsLock())) throw new HarnessError("REVISION_CHANGED", "Git no longer holds the caller index lock.");
        active();
        this.storeRecord(binding, commitOid, { ...record, uncertain: true, observedHead: commitOid, publication: { ...publication, index: "unknown" } });
        publication.index = "unknown";
        // This callback holds the verified managed directory guard. Git
        // writers cannot publish a concurrent index while our lock exists.
        await rename(lockPath, indexPath);
        lockIdentity = undefined;
        publication.index = "published";
        this.storeRecord(binding, commitOid, { ...record, publication });
        return { record, applied: true, head: commitOid };
      } catch (error) {
        if (record?.observedCommit) {
          const commitOid = record.observedCommit;
          const observedHead = publication.branch === "updated" ? commitOid :
            signal.aborted ? "" : (await git(["rev-parse", `refs/heads/${branch}`]).catch(() => "")).trim();
          this.storeRecord(binding, commitOid, { ...record, uncertain: true, observedHead, publication });
          throw new HarnessError("REVISION_CHANGED", `The selective commit ${commitOid} was created, but publication may be incomplete. Inspect the branch and index before retrying.`, { observedCommit: commitOid, publication });
        }
        throw error;
      } finally {
        if (lockIdentity && await ownsLock()) await rm(lockPath, { force: true }).catch(() => {});
        await rm(privateIndex, { force: true }).catch(() => {});
        await rm(reconciledIndex, { force: true }).catch(() => {});
        await rm(patchFile, { force: true }).catch(() => {});
      }
    });
  }

  records(bindingId: string): SelectiveRecord[] {
    return this.projects.store.all<SelectiveRecord>(SELECTIVE_COMMIT_KIND).filter((entry) => entry.managedWorktreeId === bindingId);
  }

  private storePreview(binding: WorkspaceBinding, record: SelectivePreviewBinding): void {
    this.projects.store.internal("workspace.selective-commit.previewed", binding.threadId, () => {
      this.projects.store.put(SELECTIVE_PREVIEW_KIND, binding.id, binding.threadId, record);
    });
  }

  private storeRecord(binding: WorkspaceBinding, commitOid: string, record: SelectiveRecord): void {
    this.projects.store.internal("workspace.selective-commit.recorded", binding.threadId, () => {
      this.projects.store.put(SELECTIVE_COMMIT_KIND, commitOid, binding.threadId, record);
    });
  }
}
