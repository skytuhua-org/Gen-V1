import { execFile } from "node:child_process";
import { lstat, type FileHandle } from "node:fs/promises";
import { promisify } from "node:util";
import { HarnessError } from "../contracts/index.ts";
import { readBoundFile } from "../core/file-access.ts";
import { gitExecutable } from "../capabilities/process.ts";
import { sha256hex } from "./edit-journal.ts";
import type { WorkspaceBinding } from "./tools.ts";

const execFileAsync = promisify(execFile);

// Git otherwise treats `*`/`?`/`[...]` in a pathspec as a glob. Candidate
// paths come from `-z` status output and are already exact, so every pathspec
// lookup must opt out of that expansion. (`check-attr` takes literal pathnames,
// not pathspecs, and intentionally does not use this prefix.)
export const literalPathspec = (path: string) => `:(literal)${path}`;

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
export const directGit = async (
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
export const readHeadBlob = async (worktree: string, path: string, signal: AbortSignal): Promise<Buffer | null> => {
  const treeOutput = await directGit(worktree, ["ls-tree", "-z", "HEAD", "--", literalPathspec(path)], { signal });
  if (!treeOutput) return null;
  const tab = treeOutput.indexOf(0x09), nul = treeOutput.indexOf(0);
  if (tab < 0 || nul <= tab) return null;
  const oid = /^[0-7]{6} blob ([0-9a-f]{40})$/.exec(treeOutput.subarray(0, tab).toString("ascii"))?.[1];
  if (!oid || !treeOutput.subarray(tab + 1, nul).equals(Buffer.from(path, "utf8"))) return null;
  return directGit(worktree, ["cat-file", "blob", oid], { signal });
};

export const repositoryIdentity = (binding: WorkspaceBinding) =>
  sha256hex(JSON.stringify(["repository", binding.commonDirectory, binding.commonDirectoryIdentity.dev, binding.commonDirectoryIdentity.ino]));

const indexLimit = 32 * 1024 * 1024;
export const callerIndex = async (path: string) => {
  const info = await lstat(path, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n) throw new HarnessError("CAPABILITY_DENIED", "The caller index is not an owned regular file.");
  const bytes = await readBoundFile(path, indexLimit, { dev: String(info.dev), ino: String(info.ino), size: Number(info.size) });
  return { bytes, mtimeNs: info.mtimeNs };
};

export const copyIndex = async (file: FileHandle, snapshot: Awaited<ReturnType<typeof callerIndex>>) => {
  await file.writeFile(snapshot.bytes);
  // Git uses the index file's mtime to detect racily clean entries. Copying
  // only the bytes can make those entries look clean against a newer index.
  const nsPerSecond = 1_000_000_000n;
  const seconds = snapshot.mtimeNs / nsPerSecond - (snapshot.mtimeNs % nsPerSecond < 0n ? 1n : 0n);
  const timestamp = new Date(Number(seconds) * 1000);
  await file.utimes(timestamp, timestamp);
};

export const indexDelta = (diff: string, selectedPaths: Set<string>) => {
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
