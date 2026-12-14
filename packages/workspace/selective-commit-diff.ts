import type { SelectiveCommitHunk } from "../contracts/workspace-checkpoints.ts";

// Hunk ordering, exact patch construction and single-file unified-diff splitting.
// These pure helpers deliberately know nothing about worktree custody or commit publication.
export const sortedHunks = (hunks: readonly SelectiveCommitHunk[]) =>
  [...hunks].sort((a, b) => (a.path === b.path ? a.index - b.index || a.digest.localeCompare(b.digest) : a.path.localeCompare(b.path)));

export const sameHunks = (left: readonly SelectiveCommitHunk[], right: readonly SelectiveCommitHunk[]) => {
  const a = sortedHunks(left), b = sortedHunks(right);
  return a.length === b.length && a.every((hunk, index) => hunk.path === b[index]!.path && hunk.index === b[index]!.index && hunk.digest === b[index]!.digest);
};

export interface FileSection {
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
export const splitFileDiff = (patch: string, path: string): FileSection => {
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

export const newFilePatch = (path: string, text: string): FileSection => {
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
