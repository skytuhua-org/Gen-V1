import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { Store } from "../packages/storage/store.ts";
import { ProjectTools } from "../packages/workspace/tools.ts";
import { synthesizeUntrackedPatch, quotePath, splitBlocks, parseNumstatZ } from "../packages/workspace/patch-export.ts";
import { WORKSPACE_PATCH_LIMIT_BYTES } from "../packages/contracts/workspace-patch.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "gen-patch-")),
    source = join(root, "source");
  await mkdir(source);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", source, ...args], { encoding: "utf8", windowsHide: true }).trim();
  git("init");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "core.autocrlf", "false");
  await writeFile(join(source, "one.txt"), "base\n");
  await writeFile(join(source, "two.txt"), "second\n");
  git("add", ".");
  git("commit", "-m", "Base");
  const store = new Store(join(root, "data")),
    tools = new ProjectTools(store);
  cleanup.push(async () => {
    await tools.dispose();
    store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const receipt = await tools.connect({
    id: "connect",
    type: "workspace.project.connect",
    payload: { name: "Fixture", path: source },
  });
  const projectId = (receipt.result as { projects: { id: string }[] }).projects[0].id;
  const thread = {
    id: "main",
    title: "Main",
    projectId,
    projectName: "Fixture",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    primaryProjectId: projectId,
    status: "ready" as const,
    epoch: 0,
    runId: null,
    modelId: null,
    sessionPath: null,
    kind: "main" as const,
  };
  store.internal("fixture", null, () => store.put("thread", thread.id, thread.id, thread));
  await tools.prepareWorkspace(thread);
  const wt = (await tools.binding(projectId, "main")).path;
  const wtgit = (...args: string[]) =>
    execFileSync("git", ["-C", wt, ...args], { encoding: "utf8", windowsHide: true }).trim();
  return { root, source, git, tools, projectId, wt, wtgit };
}

function decode(patch: { contentBase64: string; bytes: number; sha256: string }) {
  const bytes = Buffer.from(patch.contentBase64, "base64");
  expect(bytes.length).toBe(patch.bytes);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(patch.sha256);
  return bytes;
}

function applies(clean: string, head: string, patch: Buffer) {
  execFileSync("git", ["-C", clean, "checkout", "-q", head], { windowsHide: true });
  execFileSync("git", ["-C", clean, "apply", "--check"], { input: patch, windowsHide: true });
  execFileSync("git", ["-C", clean, "apply", "--index"], { input: patch, windowsHide: true });
}

describe("gitPatch", () => {
  it("exports a modified file that applies to a fresh clone", async () => {
    const { source, tools, projectId, wt } = await fixture();
    await writeFile(join(wt, "one.txt"), "base\nchanged\n");
    const status = await tools.gitStatus(projectId, "main");
    const patch = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    const bytes = decode(patch);
    expect(bytes.toString("utf8")).toContain("+changed");
    expect(patch.paths).toEqual(["one.txt"]);
    const clean = join(await mkdtemp(join(tmpdir(), "gen-patch-clone-")), "c");
    execFileSync("git", ["clone", "-q", source, clean]);
    applies(clean, patch.head, bytes);
    expect(execFileSync("git", ["-C", clean, "diff", "HEAD"], { encoding: "utf8" })).toContain("+changed");
  });

  it("staged scope exports only staged content", async () => {
    const { tools, projectId, wt, wtgit } = await fixture();
    await writeFile(join(wt, "one.txt"), "base\nstaged\n");
    wtgit("add", "one.txt");
    await writeFile(join(wt, "one.txt"), "base\nstaged\nunstaged\n");
    const status = await tools.gitStatus(projectId, "main");
    const patch = await tools.gitPatch(projectId, { scope: "staged", purpose: "save", revision: status.revision, threadId: "main" });
    const text = decode(patch).toString("utf8");
    expect(text).toContain("+staged");
    expect(text).not.toContain("+unstaged");
    const work = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    expect(decode(work).toString("utf8")).toContain("+unstaged");
  });

  it("includes untracked files with synthesized headers", async () => {
    const { source, tools, projectId, wt } = await fixture();
    await writeFile(join(wt, "new-file.txt"), "hello\nworld\n");
    const status = await tools.gitStatus(projectId, "main");
    const patch = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    const text = decode(patch).toString("utf8");
    expect(text).toContain("diff --git a/new-file.txt b/new-file.txt");
    expect(text).toContain("new file mode 100644");
    expect(text).toContain("+hello\n+world\n");
    const clean = join(await mkdtemp(join(tmpdir(), "gen-patch-clone-")), "c");
    execFileSync("git", ["clone", "-q", source, clean]);
    applies(clean, patch.head, decode(patch));
    expect(execFileSync("git", ["-C", clean, "diff", "--stat", "HEAD"], { encoding: "utf8" })).toContain("new-file.txt");
  });

  it("marks executable and empty untracked files correctly", async () => {
    const { tools, projectId, wt } = await fixture();
    const script = join(wt, "run.sh");
    await writeFile(script, "#!/bin/sh\necho hi\n");
    await chmod(script, 0o755);
    await writeFile(join(wt, "empty.txt"), "");
    const status = await tools.gitStatus(projectId, "main");
    const patch = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    const text = decode(patch).toString("utf8");
    const execMode = process.platform === "win32" ? "100644" : "100755";
    expect(text).toMatch(new RegExp(`diff --git a/run\\.sh b/run\\.sh\\nnew file mode ${execMode}`));
    expect(text).toMatch(/diff --git a\/empty\.txt b\/empty\.txt\nnew file mode 100644\nindex 0+\.\.[0-9a-f]{40}\n(?!-)/);
  });

  it("skips binary files with a reason", async () => {
    const { tools, projectId, wt } = await fixture();
    await writeFile(join(wt, "blob.bin"), Buffer.from([0, 1, 2, 3, 255]));
    const status = await tools.gitStatus(projectId, "main");
    const patch = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    expect(patch.skipped).toEqual([{ path: "blob.bin", reason: "binary" }]);
    expect(patch.paths).not.toContain("blob.bin");
  });

  it("handles rename detection and no trailing newline", async () => {
    const { tools, projectId, wt, wtgit } = await fixture();
    wtgit("mv", "one.txt", "renamed.txt");
    await writeFile(join(wt, "two.txt"), "second\nno-newline"); // no trailing LF
    const status = await tools.gitStatus(projectId, "main");
    const stagedPatch = await tools.gitPatch(projectId, { scope: "staged", purpose: "save", revision: status.revision, threadId: "main" });
    const stagedText = decode(stagedPatch).toString("utf8");
    expect(stagedText).toContain("rename from one.txt");
    expect(stagedText).toContain("rename to renamed.txt");
    const patch = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    const text = decode(patch).toString("utf8");
    expect(text).not.toContain("rename from one.txt");
    expect(text).toContain("\\ No newline at end of file");
  });

  it("returns only the requested file", async () => {
    const { tools, projectId, wt } = await fixture();
    await writeFile(join(wt, "one.txt"), "base\none\n");
    await writeFile(join(wt, "two.txt"), "second\ntwo\n");
    const status = await tools.gitStatus(projectId, "main");
    const patch = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main", path: "one.txt" });
    const text = decode(patch).toString("utf8");
    expect(patch.paths).toEqual(["one.txt"]);
    expect(text).toContain("+one");
    expect(text).not.toContain("two.txt");
  });

  it("rejects stale revision, bad paths and files without changes", async () => {
    const { tools, projectId, wt } = await fixture();
    await writeFile(join(wt, "one.txt"), "base\nchanged\n");
    const status = await tools.gitStatus(projectId, "main");
    await expect(tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: "wrong", threadId: "main" })).rejects.toMatchObject({ code: "STALE_REVISION" });
    await expect(tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main", path: "../escape" })).rejects.toMatchObject({ code: "UNSUPPORTED_PATH" });
    await expect(tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main", path: "/abs" })).rejects.toMatchObject({ code: "UNSUPPORTED_PATH" });
    await expect(tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main", path: "unchanged.txt" })).rejects.toMatchObject({ code: "UNSUPPORTED_PATH" });
    await expect(tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main", path: "one.txt" })).resolves.toMatchObject({ paths: ["one.txt"] });
  });

  it("drops non-UTF-8 blocks for purpose=copy but keeps them for save", async () => {
    const { tools, projectId, wt } = await fixture();
    await writeFile(join(wt, "latin.txt"), Buffer.from([0x61, 0xe9, 0x0a])); // "aé\n" in Latin-1
    const status = await tools.gitStatus(projectId, "main");
    const copy = await tools.gitPatch(projectId, { scope: "worktree", purpose: "copy", revision: status.revision, threadId: "main" });
    expect(copy.skipped).toEqual([{ path: "latin.txt", reason: "not-utf8" }]);
    expect(copy.paths).toEqual([]);
    const save = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    expect(save.paths).toEqual(["latin.txt"]);
  });

  it("returns empty paths for a clean view and leaves the index untouched", async () => {
    const { tools, projectId, wtgit } = await fixture();
    const status = await tools.gitStatus(projectId, "main");
    const before = wtgit("status", "--porcelain");
    const patch = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    expect(patch.paths).toEqual([]);
    expect(patch.bytes).toBe(0);
    expect(wtgit("status", "--porcelain")).toBe(before);
  });

  it("does not split or truncate patches when file content contains 'diff --git '", async () => {
    const { source, tools, projectId, wt } = await fixture();
    await writeFile(join(wt, "one.txt"), "base\ndiff --git a/fake.txt b/fake.txt\nafter-marker\n");
    await writeFile(join(wt, "two.txt"), "second\nreal-second-change\n");
    const status = await tools.gitStatus(projectId, "main");
    const full = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    const fullBytes = decode(full);
    const fullText = fullBytes.toString("utf8");
    expect(full.paths).toEqual(["one.txt", "two.txt"]);
    expect(fullText).toContain("+diff --git a/fake.txt b/fake.txt");
    expect(fullText).toContain("+after-marker");
    expect(fullText).toContain("+real-second-change");
    const single = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main", path: "one.txt" });
    const singleText = decode(single).toString("utf8");
    expect(single.paths).toEqual(["one.txt"]);
    expect(singleText).toContain("+diff --git a/fake.txt b/fake.txt");
    expect(singleText).toContain("+after-marker");
    expect(singleText).not.toContain("two.txt");
    const cloneRoot = await mkdtemp(join(tmpdir(), "gen-patch-clone-"));
    cleanup.push(() => rm(cloneRoot, { recursive: true, force: true, maxRetries: 5 }));
    const clean = join(cloneRoot, "c");
    execFileSync("git", ["clone", "-q", source, clean]);
    applies(clean, full.head, fullBytes);
  });

  it("exports non-ASCII untracked paths in Git-quoted form that applies cleanly", async () => {
    const { source, tools, projectId, wt } = await fixture();
    await writeFile(join(wt, "café.txt"), "bonjour\nmonde\n");
    const status = await tools.gitStatus(projectId, "main");
    const patch = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    const bytes = decode(patch);
    const text = bytes.toString("utf8");
    expect(patch.paths).toEqual(["café.txt"]);
    expect(text).toContain('diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"');
    expect(text).toContain('+++ "b/caf\\303\\251.txt"');
    expect(text).not.toContain('a/"caf');
    expect(text).not.toContain('b/"caf');
    const cloneRoot = await mkdtemp(join(tmpdir(), "gen-patch-clone-"));
    cleanup.push(() => rm(cloneRoot, { recursive: true, force: true, maxRetries: 5 }));
    const clean = join(cloneRoot, "c");
    execFileSync("git", ["clone", "-q", source, clean]);
    applies(clean, patch.head, bytes);
  });

  it("maps staged renames to the new path without misassociating subsequent binary files", async () => {
    const { source, tools, projectId, wt, wtgit } = await fixture();
    wtgit("mv", "one.txt", "renamed.txt");
    await writeFile(join(wt, "two.txt"), "second\nstaged-edit\n");
    await writeFile(join(wt, "z-blob.bin"), Buffer.from([0, 1, 2, 3, 255]));
    wtgit("add", "two.txt", "z-blob.bin");
    const status = await tools.gitStatus(projectId, "main");
    const staged = await tools.gitPatch(projectId, { scope: "staged", purpose: "save", revision: status.revision, threadId: "main" });
    const stagedBytes = decode(staged);
    expect(staged.paths).toEqual(["renamed.txt", "two.txt"]);
    expect(staged.paths).not.toContain("one.txt");
    expect(staged.skipped).toEqual([{ path: "z-blob.bin", reason: "binary" }]);
    const singleRename = await tools.gitPatch(projectId, { scope: "staged", purpose: "save", revision: status.revision, threadId: "main", path: "renamed.txt" });
    const singleText = decode(singleRename).toString("utf8");
    expect(singleRename.paths).toEqual(["renamed.txt"]);
    expect(singleText).toContain("rename from one.txt");
    expect(singleText).toContain("rename to renamed.txt");
    const cloneRoot = await mkdtemp(join(tmpdir(), "gen-patch-clone-"));
    cleanup.push(() => rm(cloneRoot, { recursive: true, force: true, maxRetries: 5 }));
    const clean = join(cloneRoot, "c");
    execFileSync("git", ["clone", "-q", source, clean]);
    applies(clean, staged.head, stagedBytes);
  });

  it("rejects oversized untracked text files with RESOURCE_LIMIT while skipping oversized binary files", async () => {
    const { tools, projectId, wt } = await fixture();
    const bigBinary = Buffer.alloc(WORKSPACE_PATCH_LIMIT_BYTES + 4096, 0x41);
    bigBinary[0] = 0x00;
    await writeFile(join(wt, "big.bin"), bigBinary);
    const binStatus = await tools.gitStatus(projectId, "main");
    const binPatch = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: binStatus.revision, threadId: "main" });
    expect(binPatch.skipped).toEqual([{ path: "big.bin", reason: "binary" }]);
    expect(binPatch.paths).toEqual([]);

    await writeFile(join(wt, "huge.txt"), Buffer.alloc(WORKSPACE_PATCH_LIMIT_BYTES + 1024, 0x61));
    const textStatus = await tools.gitStatus(projectId, "main");
    await expect(tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: textStatus.revision, threadId: "main" })).rejects.toMatchObject({ code: "RESOURCE_LIMIT" });
  });

  it("enforces cumulative 4 MiB limit across multiple untracked text files", async () => {
    const { tools, projectId, wt } = await fixture();
    const chunk = Buffer.alloc(Math.floor(WORKSPACE_PATCH_LIMIT_BYTES / 2) + 64 * 1024, 0x61);
    await writeFile(join(wt, "part-a.txt"), chunk);
    await writeFile(join(wt, "part-b.txt"), chunk);
    const status = await tools.gitStatus(projectId, "main");
    await expect(tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" })).rejects.toMatchObject({ code: "RESOURCE_LIMIT" });
  });
});

describe("patch-export parsing and synthesis units", () => {
  it("splitBlocks splits only on column-0 diff headers, never hunk lines", () => {
    expect(splitBlocks(Buffer.alloc(0))).toEqual([]);
    const raw = Buffer.from(
      [
        "diff --git a/a.txt b/a.txt",
        "index 111..222 100644",
        "--- a/a.txt",
        "+++ b/a.txt",
        "@@ -1,2 +1,4 @@",
        " diff --git a/ctx b/ctx",
        "-diff --git a/del b/del",
        "+diff --git a/add b/add",
        "+prefix diff --git a/mid b/mid",
        "diff --git a/b.txt b/b.txt",
        "index 333..444 100644",
        "--- a/b.txt",
        "+++ b/b.txt",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "",
      ].join("\n"),
      "utf8",
    );
    const blocks = splitBlocks(raw);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.toString("utf8")).toContain("+diff --git a/add b/add");
    expect(blocks[0]!.toString("utf8")).toContain("+prefix diff --git a/mid b/mid");
    expect(blocks[0]!.toString("utf8")).not.toContain("a/b.txt");
    expect(blocks[1]!.toString("utf8").startsWith("diff --git a/b.txt b/b.txt\n")).toBe(true);
  });

  it("parseNumstatZ consumes both old and new paths for renames without shifting later rows", () => {
    const raw = "0\t0\t\x00old.txt\x00new.txt\x00-\t-\tblob.bin\x00-\t-\t\x00old.bin\x00new.bin\x002\t1\tnormal.txt\x00";
    expect(parseNumstatZ(raw)).toEqual([
      { binary: false, path: "new.txt", oldPath: "old.txt" },
      { binary: true, path: "blob.bin" },
      { binary: true, path: "new.bin", oldPath: "old.bin" },
      { binary: false, path: "normal.txt" },
    ]);
  });

  it("synthesizeUntrackedPatch wraps a/ and b/ prefixes inside Git quotes and enforces maxBytes", () => {
    const nonAscii = synthesizeUntrackedPatch("café.txt", Buffer.from("hi\n"), false).toString("utf8");
    expect(nonAscii).toContain('diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"\n');
    expect(nonAscii).toContain('+++ "b/caf\\303\\251.txt"\n');
    expect(nonAscii).not.toContain('a/"');
    expect(nonAscii).not.toContain('b/"');

    const withQuote = synthesizeUntrackedPatch('a"b.txt', Buffer.from("x\n"), false).toString("utf8");
    expect(withQuote).toContain('diff --git "a/a\\"b.txt" "b/a\\"b.txt"\n');
    expect(withQuote).toContain('+++ "b/a\\"b.txt"\n');

    expect(() => synthesizeUntrackedPatch("bounded.txt", Buffer.from("a\nb\nc\n"), false, 32)).toThrow(/larger than 4 MiB/);
    expect(synthesizeUntrackedPatch("bounded.txt", Buffer.from("a\n"), false, 4096).length).toBeLessThanOrEqual(4096);
  });
});

describe("synthesized untracked headers", () => {
  it("quotePath matches git C-style quoting", () => {
    expect(quotePath("plain.txt")).toBe("plain.txt");
    expect(quotePath('a"b.txt')).toBe('"a\\"b.txt"');
    expect(quotePath("café.txt")).toBe('"caf\\303\\251.txt"');
    expect(quotePath("with space.txt")).toBe("with space.txt");
  });

  it("produces headers identical to git's own new-file diff", async () => {
    const root = await mkdtemp(join(tmpdir(), "gen-patch-noindex-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true });
    git("init", "-q");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    await writeFile(join(root, "seed.txt"), "seed\n");
    git("add", "seed.txt");
    git("commit", "-qm", "seed");
    const bytes = Buffer.from("alpha\nbeta\n");
    await writeFile(join(root, "new.txt"), bytes);
    // intent-to-add makes git emit its canonical new-file block for the same bytes.
    git("add", "-N", "new.txt");
    const canonical = git("diff", "--full-index", "--no-color", "--no-ext-diff", "--no-textconv");
    const synthesized = synthesizeUntrackedPatch("new.txt", bytes, false).toString("utf8");
    const header = (text: string) => text.split("\n").filter(line => !line.startsWith("@@") && !line.startsWith(" ") && !line.startsWith("-") && !line.startsWith("\\")).join("\n");
    expect(header(synthesized)).toBe(header(canonical));
    expect(synthesized).toBe(canonical);
  });

  it("matches git for empty and exec-mode new files", async () => {
    const root = await mkdtemp(join(tmpdir(), "gen-patch-noindex-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true });
    git("init", "-q");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    await writeFile(join(root, "seed.txt"), "seed\n");
    git("add", "seed.txt");
    git("commit", "-qm", "seed");
    await writeFile(join(root, "empty.txt"), "");
    const run = join(root, "run.sh");
    await writeFile(run, "#!/bin/sh\necho x\n");
    await chmod(run, 0o755);
    git("add", "-N", "empty.txt", "run.sh");
    const canonical = git("diff", "--full-index", "--no-color", "--no-ext-diff", "--no-textconv");
    const empty = synthesizeUntrackedPatch("empty.txt", Buffer.alloc(0), false).toString("utf8");
    const exec = synthesizeUntrackedPatch("run.sh", Buffer.from("#!/bin/sh\necho x\n"), process.platform !== "win32").toString("utf8");
    expect(canonical).toContain(empty.trimEnd());
    expect(canonical).toContain(exec.trimEnd());
  });
  it("does not split file blocks at diff --git text inside file content", async () => {
    // Negative fixture for the Devin Review hypothesis: unified-output content lines
    // always carry their ' ', '+' or '-' prefix, so embedded marker text can never
    // reach column 0 and splitBlocks must yield exactly one block.
    const { tools, projectId, wt } = await fixture();
    await writeFile(join(wt, "one.txt"), "base\ndiff --git a/fake b/fake\nmore\n");
    const status = await tools.gitStatus(projectId, "main");
    const patch = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    const text = decode(patch).toString("utf8");
    expect(text.match(/^diff --git /gm)?.length).toBe(1);
    expect(text).toContain("+diff --git a/fake b/fake\n");
    expect(patch.paths).toEqual(["one.txt"]);
    expect(splitBlocks(decode(patch)).length).toBe(1);
  });

  it("quotes non-ASCII untracked paths so git apply accepts them", async () => {
    const { source, tools, projectId, wt } = await fixture();
    await writeFile(join(wt, "café.txt"), "café content\n");
    const status = await tools.gitStatus(projectId, "main");
    const patch = await tools.gitPatch(projectId, { scope: "worktree", purpose: "save", revision: status.revision, threadId: "main" });
    const bytes = decode(patch);
    expect(patch.paths).toEqual(["café.txt"]);
    const clean = join(await mkdtemp(join(tmpdir(), "gen-patch-clone-")), "c");
    execFileSync("git", ["clone", "-q", "-c", "core.autocrlf=false", source, clean]);
    applies(clean, patch.head, bytes);
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(join(clean, "café.txt"), "utf8")).toBe("café content\n");
  });
});

