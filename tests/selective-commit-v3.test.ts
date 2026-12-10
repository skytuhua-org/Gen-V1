import { expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../packages/storage/store.ts";
import { registerStoreCleanup } from "./fixtures/store-cleanup.ts";
import type { Thread } from "../packages/contracts/index.ts";
import { ProjectTools } from "../packages/workspace/tools.ts";
import { SelectiveCommitService } from "../packages/workspace/selective-commit.ts";
import { SELECTIVE_APPROVAL_KIND, SELECTIVE_COMMIT_KIND, SELECTIVE_PREVIEW_KIND } from "../packages/workspace/selective-commit-state.ts";
import { checkpointScope, EditJournal, sha256hex } from "../packages/workspace/edit-journal.ts";

const { roots, stores } = registerStoreCleanup();

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "core.hooksPath=NUL", "-c", "core.fsmonitor=false", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], {
    cwd,
    windowsHide: true,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_OPTIONAL_LOCKS: "0" },
  });

async function identity(path: string) {
  const info = await lstat(path, { bigint: true });
  return { dev: String(info.dev), ino: String(info.ino) };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "harness-selective-v3-"));
  roots.push(root);
  const dataDir = join(root, "state");
  const base = join(root, "base");
  await mkdir(base);
  git(base, "init", "-q", "-b", "main");
  await writeFile(join(base, "one.txt"), "one-0\n");
  await writeFile(join(base, "two.txt"), "two-0\n");
  await writeFile(
    join(base, "many.txt"),
    Array.from({ length: 40 }, (_, index) => `line-${index}`).join("\n") + "\n",
  );
  git(base, "add", ".");
  git(base, "commit", "-qm", "base");
  const store = new Store(dataDir);
  stores.push(store);
  const stamp = new Date().toISOString();
  const projectId = "project";
  const threadId = "thread";
  const rootIdentity = await identity(base);
  store.internal("fixture.project", null, () => {
    store.put("workspaceProject", projectId, null, { id: projectId, name: "project", rootPath: base, authority: { kind: "local" }, createdAt: stamp });
    store.put("workspaceProjectRoot", projectId, null, { path: base, identity: rootIdentity });
    store.put("thread", threadId, threadId, {
      id: threadId,
      title: "thread",
      projectName: "project",
      projectId,
      status: "working",
      epoch: 1,
      runId: "run",
      kind: "main",
      modelId: null,
      sessionPath: null,
      createdAt: stamp,
      updatedAt: stamp,
    });
  });
  const projects = new ProjectTools(store, { git: "git" });
  await projects.prepareWorkspace(store.get<Thread>("thread", threadId)!);
  const { workspace } = await projects.binding(projectId, threadId);
  if (!workspace) throw new Error("fixture did not create a managed working copy");
  const scope = checkpointScope({ projectId, threadId, workingCopyId: workspace.id, binding: { path: workspace.path, gitDirectory: workspace.gitDirectory, identity: workspace.identity } });
  const journal = new EditJournal(store);
  const service = new SelectiveCommitService(projects, journal);
  return { root, base, store, projects, projectId, threadId, workspace, scope, journal, service };
}

const select = (preview: { candidates: { path: string; index: number; digest: string }[] }, paths: string[]) =>
  preview.candidates.filter((candidate) => paths.includes(candidate.path)).map(({ path, index, digest }) => ({ path, index, digest }));

type Fixture = Awaited<ReturnType<typeof fixture>>;
type CommitInput = Parameters<SelectiveCommitService["commit"]>[2];
const approveAndCommit = async (f: Fixture, input: Omit<CommitInput, "approvalId">) => {
  const approval = await f.service.approve(f.projectId, f.threadId, { ...input, branch: git(f.workspace.path, "branch", "--show-current").trim() });
  return f.service.commit(f.projectId, f.threadId, { ...input, approvalId: approval.approvalId });
};

it("commits only the selected hunks and leaves the rest uncommitted", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  await writeFile(join(f.workspace.path, "two.txt"), "two-1\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  expect(preview.candidates.map((candidate) => candidate.path).sort()).toEqual(["one.txt", "two.txt"]);
  const result = await approveAndCommit(f, {
    expectedHead: preview.expectedHead,
    selectedHunks: select(preview, ["one.txt"]),
    message: "commit one only",
    scope: f.scope,
  });
  expect(result.applied).toBe(true);
  expect(git(f.workspace.path, "log", "-1", "--format=%s").trim()).toBe("commit one only");
  expect(git(f.workspace.path, "show", "--name-only", "--format=", "HEAD").trim()).toBe("one.txt");
  // The unselected change survives as an unstaged diff against the new head.
  expect(git(f.workspace.path, "status", "--porcelain")).toContain("two.txt");
  expect(git(f.workspace.path, "diff", "HEAD", "--", "two.txt")).toContain("+two-1");
  // The real index was reconciled: selected file is clean vs HEAD.
  expect(git(f.workspace.path, "diff", "--cached", "--name-only")).toBe("");
});

it("commits one hunk of a file and leaves the sibling hunk behind", async () => {
  const f = await fixture();
  const lines = Array.from({ length: 40 }, (_, index) => `line-${index}`);
  lines[0] = "top-changed";
  lines[39] = "bottom-changed";
  await writeFile(join(f.workspace.path, "many.txt"), lines.join("\n") + "\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  const hunks = preview.candidates.filter((candidate) => candidate.path === "many.txt");
  expect(hunks.length).toBe(2);
  await approveAndCommit(f, {
    expectedHead: preview.expectedHead,
    selectedHunks: [{ path: "many.txt", index: hunks[0]!.index, digest: hunks[0]!.digest }],
    message: "top only",
    scope: f.scope,
  });
  const show = git(f.workspace.path, "show", "HEAD", "--", "many.txt");
  expect(show).toContain("+top-changed");
  expect(show).not.toContain("+bottom-changed");
  expect(git(f.workspace.path, "diff", "HEAD", "--", "many.txt")).toContain("+bottom-changed");
});

it("treats glob metacharacters, spaces, quotes, and Unicode in paths literally", async () => {
  const f = await fixture();
  const paths = ["[id].tsx", "space name.txt", "quote'file.ts", "café-.ts"].concat(process.platform === "win32" ? [] : ["star*.ts", "double\u0022quote.ts"]);
  const similar = "i.tsx";
  const newPaths = ["[new].tsx", "new space.txt", "café-new.ts"];
  const literal = (path: string) => `:(literal)${path}`;
  for (const path of [...paths, similar]) await writeFile(join(f.workspace.path, path), "base\n");
  git(f.workspace.path, "add", "--", ...[...paths, similar].map(literal));
  git(f.workspace.path, "commit", "-qm", "track literal path fixtures");
  for (const path of paths) await writeFile(join(f.workspace.path, path), `changed ${path}\n`);
  await writeFile(join(f.workspace.path, similar), "similar expansion changed\n");
  for (const path of newPaths) await writeFile(join(f.workspace.path, path), `new ${path}\n`);

  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  for (const path of [...paths, ...newPaths, similar]) expect(preview.candidates.some((candidate) => candidate.path === path)).toBe(true);
  const literalCandidate = preview.candidates.find((candidate) => candidate.path === "[id].tsx");
  expect(literalCandidate?.patch).toContain("+changed [id].tsx");
  expect(literalCandidate?.patch).not.toContain("similar expansion changed");

  await approveAndCommit(f, {
    expectedHead: preview.expectedHead,
    selectedHunks: select(preview, [...paths, ...newPaths]),
    message: "commit literal paths",
    scope: f.scope,
  });
  const touched = git(f.workspace.path, "diff-tree", "-r", "--name-only", "-z", "--no-commit-id", "HEAD").split("\0").filter(Boolean).sort();
  expect(touched).toEqual([...paths, ...newPaths].sort());
  expect(git(f.workspace.path, "diff", "HEAD", "--", literal(similar))).toContain("+similar expansion changed");
  expect(git(f.workspace.path, "diff", "HEAD", "--", literal("[id].tsx"))).toBe("");
});

it("refuses a stale expected head and records nothing", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  expect(preview.candidates.length).toBeGreaterThan(0);
  const selected = select(preview, ["one.txt"]);
  git(f.workspace.path, "checkout", "--", "one.txt");
  await writeFile(join(f.workspace.path, "other.txt"), "moved\n");
  git(f.workspace.path, "add", "other.txt");
  git(f.workspace.path, "commit", "-qm", "external");
  await expect(
    f.service.commit(f.projectId, f.threadId, {
      expectedHead: preview.expectedHead,
      selectedHunks: selected,
      message: "stale",
      approvalId: "approval-3",
      scope: f.scope,
    }),
  ).rejects.toMatchObject({ code: "REVISION_CHANGED" });
  expect(f.service.records(f.workspace.id)).toHaveLength(0);
});

it("commits multiple hunks from one file through one patch section", async () => {
  const f = await fixture();
  const lines = Array.from({ length: 40 }, (_, index) => `line-${index}`);
  lines[0] = "top-changed";
  lines[39] = "bottom-changed";
  await writeFile(join(f.workspace.path, "many.txt"), lines.join("\n") + "\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  const hunks = preview.candidates.filter((candidate) => candidate.path === "many.txt");
  expect(hunks.length).toBe(2);
  let appliedPatch = "";
  const original = f.projects.managedWorktree.bind(f.projects);
  f.projects.managedWorktree = <T>(projectId: string, threadId: string, action: Parameters<ProjectTools["managedWorktree"]>[2]): Promise<T> =>
    original(projectId, threadId, (context) =>
      action({
        ...context,
        git: async (args: string[], environment?: NodeJS.ProcessEnv, stdin?: string) => {
          if (args[0] === "apply") appliedPatch = await readFile(args.at(-1)!, "utf8");
          return context.git(args, environment, stdin);
        },
      }) as Promise<T>,
    );
  await approveAndCommit(f, {
    expectedHead: preview.expectedHead,
    selectedHunks: [...hunks].reverse().map(({ path, index, digest }) => ({ path, index, digest })),
    message: "commit both hunks",
    scope: f.scope,
  });
  expect(appliedPatch.match(/^diff --git /gm)).toHaveLength(1);
  expect(appliedPatch.match(/^@@ /gm)).toHaveLength(2);
  expect(git(f.workspace.path, "show", "HEAD:many.txt")).toContain("top-changed");
  expect(git(f.workspace.path, "show", "HEAD:many.txt")).toContain("bottom-changed");
  expect(git(f.workspace.path, "status", "--porcelain", "--", "many.txt")).toBe("");
});

it("commits a brand-new untracked file as a single proven hunk", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "added.txt"), "brand new\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  const candidate = preview.candidates.find((entry) => entry.path === "added.txt");
  expect(candidate).toBeTruthy();
  await approveAndCommit(f, {
    expectedHead: preview.expectedHead,
    selectedHunks: [candidate!].map(({ path, index, digest }) => ({ path, index, digest })),
    message: "add file",
    scope: f.scope,
  });
  expect(git(f.workspace.path, "show", "HEAD:added.txt").trim()).toBe("brand new");
  // The path guard's sentinel file is never a commit candidate.
  expect(git(f.workspace.path, "status", "--porcelain")).not.toContain("added.txt");
});

it("labels hunk attribution from the provenance journal and requires explicit selection for unproven edits", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  await writeFile(join(f.workspace.path, "two.txt"), "two-1\n");
  f.journal.recordProvenEdit({
    invocationId: "inv-1",
    owner: f.scope,
    workspaceIdentity: "0".repeat(64),
    repositoryId: "repo",
    path: "one.txt",
    beforeIdentity: null,
    beforeDigest: null,
    afterDigest: sha256hex("one-1\n"),
  });
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  const proven = preview.candidates.find((candidate) => candidate.path === "one.txt")!;
  const unproven = preview.candidates.find((candidate) => candidate.path === "two.txt")!;
  expect(proven.attribution).toBe("proven");
  expect(proven.requiresExplicitSelection).toBe(false);
  expect(unproven.attribution).toBe("unattributed");
  expect(unproven.requiresExplicitSelection).toBe(true);
});

it("keeps a path unattributed when its live bytes no longer match the proven receipt", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  f.journal.recordProvenEdit({
    invocationId: "inv-1",
    owner: f.scope,
    workspaceIdentity: "0".repeat(64),
    repositoryId: "repo",
    path: "one.txt",
    beforeIdentity: null,
    beforeDigest: null,
    afterDigest: sha256hex("one-1\n"),
  });
  // A manual edit after the proven write is not covered by the receipt.
  await writeFile(join(f.workspace.path, "one.txt"), "one-2\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  const candidate = preview.candidates.find((entry) => entry.path === "one.txt")!;
  expect(candidate.attribution).toBe("unattributed");
  expect(candidate.requiresExplicitSelection).toBe(true);
});

it("never offers an untracked non-UTF-8 file as a commit candidate", async () => {
  const f = await fixture();
  // Latin-1 bytes that are invalid UTF-8 but contain no NUL.
  await writeFile(join(f.workspace.path, "latin.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  expect(preview.candidates.some((candidate) => candidate.path === "latin.txt")).toBe(false);
});

it("commits an untracked UTF-8 file without dropping its BOM", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "bom.txt"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("café\n", "utf8")]));
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  const candidate = preview.candidates.find((entry) => entry.path === "bom.txt");
  expect(candidate).toBeTruthy();
  await approveAndCommit(f, {
    expectedHead: preview.expectedHead,
    selectedHunks: [candidate!].map(({ path, index, digest }) => ({ path, index, digest })),
    message: "add bom file",
    scope: f.scope,
  });
  expect(git(f.workspace.path, "show", "HEAD:bom.txt")).toBe("\uFEFFcaf\u00e9\n");
});

it("does not offer an untranscoded tracked non-UTF-8 file for selective commit", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "latin.txt"), Buffer.from([0x61, 0xff, 0x62, 0x0a]));
  git(f.workspace.path, "add", "latin.txt");
  git(f.workspace.path, "commit", "-qm", "track latin");
  await writeFile(join(f.workspace.path, "latin.txt"), Buffer.from([0x61, 0xfe, 0x62, 0x0a]));
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  expect(preview.candidates.some((file) => file.path === "latin.txt")).toBe(false);
});

it("offers a declared working-tree-encoding file because Git emits an exact UTF-8 patch", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, ".gitattributes"), "latin.txt working-tree-encoding=cp1251\n");
  await writeFile(join(f.workspace.path, "latin.txt"), Buffer.from([0x61, 0xff, 0x62, 0x0a]));
  git(f.workspace.path, "add", ".gitattributes", "latin.txt");
  git(f.workspace.path, "commit", "-qm", "track transcoded latin");
  await writeFile(join(f.workspace.path, "latin.txt"), Buffer.from([0x61, 0xfe, 0x62, 0x0a]));
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  expect(preview.candidates.some((file) => file.path === "latin.txt")).toBe(true);
});
it("hides a transcoded file when Git cannot exactly encode its working copy", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, ".gitattributes"), "latin.txt working-tree-encoding=cp1251\n");
  await writeFile(join(f.workspace.path, "latin.txt"), Buffer.from([0x61, 0xff, 0x62, 0x0a]));
  git(f.workspace.path, "add", ".gitattributes", "latin.txt");
  git(f.workspace.path, "commit", "-qm", "track transcoded latin");
  await writeFile(join(f.workspace.path, "latin.txt"), Buffer.from([0x61, 0x98, 0x63, 0x0a]));
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  expect(preview.candidates.some((file) => file.path === "latin.txt")).toBe(false);
});
it("ignores inherited foreign Git environment while previewing tracked edits", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  const names = ["GIT_INDEX_FILE", "GIT_DIR", "GIT_CONFIG", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "git_dir"];
  const prior = new Map(names.map((name) => [name, process.env[name]]));
  process.env.GIT_INDEX_FILE = join(f.root, "foreign-index");
  process.env.GIT_DIR = join(f.root, "missing-git-dir");
  process.env.GIT_CONFIG = join(f.root, "hostile-config");
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = "user.name";
  process.env.GIT_CONFIG_VALUE_0 = "Hostile";
  process.env.git_dir = join(f.root, "lowercase-hostile-git-dir");
  try {
    const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
    expect(preview.candidates.find((file) => file.path === "one.txt")?.patch).toContain("+one-1");
  } finally {
    for (const [name, value] of prior) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
it("rejects approval when the reviewed branch no longer owns the worktree", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  const branch = git(f.workspace.path, "branch", "--show-current").trim();
  await expect(
    f.service.approve(f.projectId, f.threadId, { expectedHead: preview.expectedHead, branch: "reviewed-elsewhere", selectedHunks: select(preview, ["one.txt"]), message: "wrong branch", scope: f.scope }),
  ).rejects.toMatchObject({ code: "REVISION_CHANGED" });
  const approved = await f.service.approve(f.projectId, f.threadId, { expectedHead: preview.expectedHead, branch, selectedHunks: select(preview, ["one.txt"]), message: "right branch", scope: f.scope });
  expect(approved.approvalId).toBeTruthy();
});

it("passes operation cancellation into direct Git child execution", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  const original = f.projects.managedWorktree.bind(f.projects);
  f.projects.managedWorktree = <T>(projectId: string, threadId: string, action: Parameters<ProjectTools["managedWorktree"]>[2]): Promise<T> =>
    original(projectId, threadId, (context) => {
      const controller = new AbortController();
      controller.abort();
      return action({ ...context, signal: controller.signal });
    }) as Promise<T>;
  await expect(f.service.preview(f.projectId, f.threadId, f.scope)).rejects.toMatchObject({ code: "CANCELLED" });
});

it("rejects a hunk whose digest no longer matches the live postimage", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  const stale = select(preview, ["one.txt"]);
  const approved = await f.service.approve(f.projectId, f.threadId, { expectedHead: preview.expectedHead, branch: git(f.workspace.path, "branch", "--show-current").trim(), selectedHunks: stale, message: "changed under us", scope: f.scope });
  await writeFile(join(f.workspace.path, "one.txt"), "one-2\n");
  await expect(
    f.service.commit(f.projectId, f.threadId, { expectedHead: preview.expectedHead, selectedHunks: stale, message: "changed under us", approvalId: approved.approvalId, scope: f.scope }),
  ).rejects.toMatchObject({ code: "REVISION_CHANGED" });
});

it("never uses blanket staging: an unselected file is absent from the commit", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  await writeFile(join(f.workspace.path, "secret-dirty.txt"), "unrelated\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  await approveAndCommit(f, {
    expectedHead: preview.expectedHead,
    selectedHunks: select(preview, ["one.txt"]),
    message: "narrow",
    scope: f.scope,
  });
  expect(git(f.workspace.path, "show", "--name-only", "--format=", "HEAD")).not.toContain("secret-dirty.txt");
  expect(git(f.workspace.path, "status", "--porcelain")).toContain("secret-dirty.txt");
});

it("requires a managed working copy", async () => {
  const f = await fixture();
  const service = f.service;
  await expect(service.preview(f.projectId, "missing-thread")).rejects.toMatchObject({ code: "CAPABILITY_DENIED" });
});

it("records the commit and observed head when the branch update is uncertain", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  // A concurrent commit object exists but is unreferenced until the fault moves
  // the branch to it the instant the service runs its compare-and-swap.
  const headTree = git(f.workspace.path, "rev-parse", "HEAD^{tree}").trim();
  const concurrent = git(f.workspace.path, "commit-tree", headTree, "-p", preview.expectedHead, "-m", "concurrent").trim();
  const branch = git(f.workspace.path, "branch", "--show-current").trim();
  const approved = await f.service.approve(f.projectId, f.threadId, {
    expectedHead: preview.expectedHead,
    branch,
    selectedHunks: select(preview, ["one.txt"]),
    message: "uncertain",
    scope: f.scope,
  });
  const original = f.projects.managedWorktree.bind(f.projects);
  let moved = false;
  f.projects.managedWorktree = <T>(projectId: string, threadId: string, action: Parameters<ProjectTools["managedWorktree"]>[2]): Promise<T> =>
    original(projectId, threadId, (context) =>
      action({
        ...context,
        git: async (args: string[], environment?: NodeJS.ProcessEnv, stdin?: string) => {
          if (args[0] === "update-ref" && !moved) {
            moved = true;
            await context.git(["update-ref", `refs/heads/${branch}`, concurrent]);
          }
          return context.git(args, environment, stdin);
        },
      }) as Promise<T>,
    );
  const error = await f.service
    .commit(f.projectId, f.threadId, {
      expectedHead: preview.expectedHead,
      selectedHunks: select(preview, ["one.txt"]),
      message: "uncertain",
      approvalId: approved.approvalId,
      scope: f.scope,
    })
    .then(() => undefined, (failure: { code: string; message: string }) => failure);
  expect(error).toMatchObject({ code: "REVISION_CHANGED" });
  const observedCommit = /selective commit ([0-9a-f]{40}) was created/.exec(error!.message)?.[1];
  expect(observedCommit).toBeTruthy();
  expect(git(f.workspace.path, "cat-file", "-t", observedCommit!).trim()).toBe("commit");
  const records = f.service.records(f.workspace.id);
  expect(records).toHaveLength(1);
  expect(records[0]!.uncertain).toBe(true);
  expect(records[0]!.observedCommit).toBe(observedCommit);
  expect(records[0]!.observedHead).toBe(concurrent);
  // The observed head is the concurrent commit; the selective commit exists but
  // was never replayed onto the branch.
  expect(git(f.workspace.path, "rev-parse", branch).trim()).toBe(concurrent);
  expect(git(f.workspace.path, "status", "--porcelain")).toContain("one.txt");
});

it("records uncertain evidence when post-commit path verification fails", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  const branch = git(f.workspace.path, "branch", "--show-current").trim();
  const approved = await f.service.approve(f.projectId, f.threadId, {
    expectedHead: preview.expectedHead,
    branch,
    selectedHunks: select(preview, ["one.txt"]),
    message: "verify mismatch",
    scope: f.scope,
  });
  const original = f.projects.managedWorktree.bind(f.projects);
  f.projects.managedWorktree = <T>(projectId: string, threadId: string, action: Parameters<ProjectTools["managedWorktree"]>[2]): Promise<T> =>
    original(projectId, threadId, (context) =>
      action({
        ...context,
        git: async (args: string[], environment?: NodeJS.ProcessEnv, stdin?: string) => {
          if (args[0] === "diff-tree" && args.includes("--name-only")) return "other.txt\0";
          return context.git(args, environment, stdin);
        },
      }) as Promise<T>,
    );
  const input = {
    expectedHead: preview.expectedHead,
    selectedHunks: select(preview, ["one.txt"]),
    message: "verify mismatch",
    approvalId: approved.approvalId,
    scope: f.scope,
  };
  const error = await f.service.commit(f.projectId, f.threadId, input)
    .then(() => undefined, (failure: { code: string; message: string; details?: unknown }) => failure);
  expect(error).toMatchObject({ code: "REVISION_CHANGED" });
  const observedCommit = /selective commit ([0-9a-f]{40}) was created/.exec(error!.message)?.[1];
  expect(observedCommit).toBeTruthy();
  expect(error!.details).toMatchObject({ observedCommit, publication: { branch: "not-updated", index: "not-published" } });
  const records = f.service.records(f.workspace.id);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ uncertain: true, observedCommit, publication: { branch: "not-updated", index: "not-published" } });
  await expect(f.service.commit(f.projectId, f.threadId, input)).rejects.toMatchObject({ code: "REVISION_CHANGED" });
  expect(f.service.records(f.workspace.id)).toHaveLength(1);
});

it("retains a dirty managed worktree when its operation is cancelled", async () => {
  const f = await fixture();
  const dirty = join(f.workspace.path, "one.txt");
  await writeFile(dirty, "dirty-work\n");
  await expect(
    f.projects.managedWorktree(f.projectId, f.threadId, async () => {
      throw Object.assign(new Error("cancelled"), { code: "CANCELLED" });
    }),
  ).rejects.toMatchObject({ code: "CANCELLED" });
  expect((await lstat(f.workspace.path)).isDirectory()).toBe(true);
  expect(await readFile(dirty, "utf8")).toBe("dirty-work\n");
});

it("reports binary and encoding omissions while committing only the visible selection", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "visible.txt"), "visible\n");
  await writeFile(join(f.workspace.path, "binary.dat"), Buffer.from([0, 1, 2]));
  await writeFile(join(f.workspace.path, "latin.txt"), Buffer.from([0x61, 0xff, 0x62, 0x0a]));
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  expect(preview.candidates.map((candidate) => candidate.path)).toEqual(["visible.txt"]);
  expect(preview.omittedCount).toBe(2);
  expect(preview.omissions).toEqual(expect.arrayContaining([
    { path: "binary.dat", reason: "binary-or-oversized" },
    { path: "latin.txt", reason: "encoding" },
  ]));
  expect(preview.omissionReasons).toMatchObject({ "binary-or-oversized": 1, encoding: 1, unreadable: 0, "preview-cap": 0 });
  const result = await approveAndCommit(f, {
    expectedHead: preview.expectedHead,
    selectedHunks: select(preview, ["visible.txt"]),
    message: "commit visible only",
    scope: f.scope,
  });
  expect(result.applied).toBe(true);
  expect(git(f.workspace.path, "show", "--name-only", "--format=", "HEAD").trim()).toBe("visible.txt");
  const remaining = git(f.workspace.path, "status", "--porcelain");
  expect(remaining).toContain("binary.dat");
  expect(remaining).toContain("latin.txt");
});

it("reports files beyond the selective preview cap without admitting them", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  for (let index = 0; index < 205; index++) await writeFile(join(f.workspace.path, `bulk-${String(index).padStart(3, "0")}.txt`), `bulk ${index}\n`);
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  expect(preview.candidates).toHaveLength(200);
  expect(preview.omittedCount).toBe(6);
  expect(preview.omissions).toHaveLength(6);
  expect(preview.omissions.every((omission) => omission.reason === "preview-cap")).toBe(true);
  expect(preview.omissionReasons["preview-cap"]).toBe(6);
  expect(preview.candidates.some((candidate) => preview.omissions.some((omission) => omission.path === candidate.path))).toBe(false);
});

it("fails closed on malformed durable preview evidence", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  f.store.internal("fixture.corrupt-preview", f.threadId, () => {
    f.store.put(SELECTIVE_PREVIEW_KIND, f.workspace.id, f.threadId, { version: 1 });
  });
  await expect(f.service.approve(f.projectId, f.threadId, {
    expectedHead: preview.expectedHead,
    branch: git(f.workspace.path, "branch", "--show-current").trim(),
    selectedHunks: select(preview, ["one.txt"]),
    message: "corrupt preview",
    scope: f.scope,
  })).rejects.toMatchObject({ code: "SELECTIVE_COMMIT_STORE_INVALID" });
});

it("fails closed on malformed durable approval evidence", async () => {
  const f = await fixture();
  await writeFile(join(f.workspace.path, "one.txt"), "one-1\n");
  const preview = await f.service.preview(f.projectId, f.threadId, f.scope);
  const input = {
    expectedHead: preview.expectedHead,
    selectedHunks: select(preview, ["one.txt"]),
    message: "corrupt approval",
    scope: f.scope,
  };
  const approved = await f.service.approve(f.projectId, f.threadId, {
    ...input,
    branch: git(f.workspace.path, "branch", "--show-current").trim(),
  });
  f.store.internal("fixture.corrupt-approval", f.threadId, () => {
    f.store.put(SELECTIVE_APPROVAL_KIND, approved.approvalId, f.threadId, { version: 1 });
  });
  await expect(f.service.commit(f.projectId, f.threadId, { ...input, approvalId: approved.approvalId }))
    .rejects.toMatchObject({ code: "SELECTIVE_COMMIT_STORE_INVALID" });
});

it("fails closed when durable commit evidence does not match its storage key", async () => {
  const f = await fixture();
  const key = "a".repeat(40);
  const observed = "b".repeat(40);
  const digest = "c".repeat(64);
  f.store.internal("fixture.corrupt-selective-record", f.threadId, () => {
    f.store.put(SELECTIVE_COMMIT_KIND, key, f.threadId, {
      version: 1,
      repositoryIdentity: digest,
      managedWorktreeId: f.workspace.id,
      expectedHead: observed,
      privateIndexDigest: digest,
      selectedHunks: [],
      messageDigest: digest,
      approvalId: "approval",
      observedCommit: observed,
    });
  });
  expect(() => f.service.records(f.workspace.id)).toThrowError(expect.objectContaining({ code: "SELECTIVE_COMMIT_STORE_INVALID" }));
});
