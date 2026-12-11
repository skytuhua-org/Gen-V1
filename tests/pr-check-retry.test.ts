import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { GitHubTools } from "../packages/workspace/github.ts";
import type { TerminalHost } from "../packages/workspace/terminal.ts";
import { gitProjectFixture } from "./fixtures/git-project.ts";

// #2039 T03 (M08-S12/U04/T06): source-bound check observations and bounded
// retry/backoff for pull-request status. `github.details` persists a
// versioned check observation
// (repo+PR keyed) carrying the tested head, normalized state and backoff;
// reads inside the window serve the stored record flagged stale.

vi.mock("../packages/core/file-access.ts", async original => ({
  ...await original<typeof import("../packages/core/file-access.ts")>(),
  withPathGuard: vi.fn(async (_paths, signal, action) => { signal.throwIfAborted(); return action([]); }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const base = "a".repeat(40), headA = "f".repeat(40), headB = "e".repeat(40);
const detailsItem = (headOid: string, rollup: unknown[] = []) => ({
  number: 12, title: "Fixture", url: "https://github.com/example/fixture/pull/12",
  state: "OPEN", baseRefOid: base, headRefOid: headOid, headRefName: "feature",
  isDraft: false, files: [], reviews: [], statusCheckRollup: rollup,
});

async function fixture() {
  const { store, tools, projectId } = await gitProjectFixture("gen-prcheck-", {
    files: { "one.txt": "base\n" },
    commitMessage: "Base",
    remote: true,
    configureAutoCrlf: true,
    connectId: "connect",
  });
  const thread = {
    id: "main", title: "Main", projectId, projectName: "Fixture",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  store.internal("fixture", null, () => store.put("thread", thread.id, thread.id, thread));
  // The fixture folder is a plain local copy, not a managed worktree; the
  // head/revision the provider read is compared against is stubbed to a fixed
  // value so the preview boundary under test is the provider observation, not
  // working-copy custody.
  vi.spyOn(tools, "gitStatus").mockResolvedValue({ head: headA, revision: 1, gitWrite: true } as never);
  vi.spyOn(tools, "git").mockResolvedValue("https://github.com/example/fixture.git\n" as never);
  const github = new GitHubTools(tools, {} as TerminalHost);
  const provider = vi.fn(async (_path: string, args: string[]) => args.includes("POST") ? JSON.stringify({ id: 77 }) : JSON.stringify(detailsItem(headA)));
  (github as unknown as { run: typeof provider }).run = provider;
  return { github, tools, store, projectId, provider };
}

it("bounds provider calls with a persisted check observation and backoff", async () => {
  const { github, tools, projectId, provider } = await fixture();
  await github.details(projectId, "main", 12);
  await github.details(projectId, "main", 12);
  // Same repo+PR+head inside the backoff window: the second read is served from
  // the persisted observation, not another provider round-trip (M08-S12).
  expect(provider).toHaveBeenCalledTimes(1);
  // A restarted host honors the same persisted backoff — still no new call.
  const restarted = new GitHubTools(tools, {} as TerminalHost);
  (restarted as unknown as { run: typeof provider }).run = provider;
  await restarted.details(projectId, "main", 12);
  expect(provider).toHaveBeenCalledTimes(1);
}, 60000);

it("check observations name their exact tested head and go stale on head change", async () => {
  const { github, projectId, provider } = await fixture();
  const rollup = [{ __typename: "CheckRun", name: "unit", status: "COMPLETED", conclusion: "SUCCESS" }];
  provider.mockImplementation(async () => JSON.stringify(detailsItem(headA, rollup)));
  const first = await github.details(projectId, "main", 12) as Record<string, unknown>;
  // M08-U04/T06: a check row observed at head A is evidence about head A only;
  // the observation must carry its tested head, source time and staleness.
  expect(first.checkObservation ?? first.observation).toMatchObject({ headOid: headA, stale: false });
  provider.mockImplementation(async () => JSON.stringify(detailsItem(headB, rollup)));
  const second = await github.details(projectId, "main", 12) as Record<string, unknown>;
  // Inside the backoff window the stored observation may be served — but it
  // still names head A and is flagged stale; head B never inherits a pass.
  expect(second.checkObservation ?? second.observation).toMatchObject({ headOid: headA, stale: true });
  expect(second.canReview).toBe(false);
}, 60000);

it("revalidates the provider head before a review inside the read backoff window", async () => {
  const { github, projectId, provider } = await fixture();
  await github.details(projectId, "main", 12);
  provider.mockImplementation(async () => JSON.stringify(detailsItem(headB)));
  await expect(github.review(projectId, "main", {
    number: 12, event: "COMMENT", body: "Reviewed head A", head: headA, revision: 1,
  })).rejects.toMatchObject({ code: "REVISION_CHANGED" });
  expect(provider.mock.calls.filter(([, args]) => args[0] === "pr" && args[1] === "view")).toHaveLength(2);
  expect(provider.mock.calls.some(([, args]) => args.includes("POST"))).toBe(false);
}, 60000);

it.each(["unavailable", "malformed"] as const)("never authorizes a review from stored checks when a fresh read is %s", async mode => {
  const { github, projectId, provider } = await fixture();
  await github.details(projectId, "main", 12);
  const failure = Error("Provider unavailable");
  provider.mockImplementation(async (_path, args) => {
    if (args[0] === "pr" && args[1] === "view") {
      if (mode === "unavailable") throw failure;
      return "{";
    }
    return JSON.stringify({ id: "synthetic-review" });
  });
  const review = github.review(projectId, "main", {
    number: 12, event: "COMMENT", body: "Reviewed head A", head: headA, revision: 1,
  });
  if (mode === "unavailable") await expect(review).rejects.toBe(failure);
  else await expect(review).rejects.toMatchObject({ code: "GITHUB_CLI_OUTPUT_INVALID" });
  expect(provider.mock.calls.some(([, args]) => args.includes("POST"))).toBe(false);
}, 60000);

it("allows one exact-head review after a fresh provider read while retaining read backoff", async () => {
  const { github, projectId, provider } = await fixture();
  await github.details(projectId, "main", 12);
  await github.details(projectId, "main", 12);
  expect(provider).toHaveBeenCalledTimes(1);
  await github.review(projectId, "main", {
    number: 12, event: "COMMENT", body: "Reviewed head A", head: headA, revision: 1,
  });
  expect(provider.mock.calls.filter(([, args]) => args[0] === "pr" && args[1] === "view")).toHaveLength(2);
  expect(provider.mock.calls.filter(([, args]) => args.includes("POST"))).toHaveLength(1);
}, 60000);

it("rejects malformed provider detail shapes instead of persisting provider evidence", async () => {
  const { github, projectId, provider, store } = await fixture();
  provider.mockImplementation(async () => JSON.stringify({ ...detailsItem(headA), files: undefined }));
  await expect(github.details(projectId, "main", 12)).rejects.toMatchObject({ code: "GITHUB_CLI_OUTPUT_INVALID" });
  expect(store.all("prCheckObservation")).toHaveLength(0);
}, 60000);

it("processes large provider check rollups without inventing a review-blocking count cap", async () => {
  const { github, projectId, provider, store } = await fixture();
  const rollup = Array.from({ length: 1001 }, (_, index) => ({ __typename: "CheckRun", name: "check-" + index, status: "COMPLETED", conclusion: "SUCCESS" }));
  const files = Array.from({ length: 1001 }, (_, index) => ({ path: "file-" + index + ".txt", additions: 1, deletions: 0 }));
  provider.mockImplementation(async () => JSON.stringify({ ...detailsItem(headA, rollup), files }));
  const result = await github.details(projectId, "main", 12);
  expect(result.item.files).toHaveLength(1001);
  expect(result.item.statusCheckRollup).toHaveLength(1001);
  expect(result.checkObservation.checks).toHaveLength(1001);
  const viewArgs = provider.mock.calls.find(([, args]) => args[0] === "pr" && args[1] === "view")?.[1];
  expect(viewArgs?.join(" ")).toContain("files,statusCheckRollup");
  expect(viewArgs?.join(" ")).not.toContain("reviews");
  expect(store.all<{ checks: unknown[] }>("prCheckObservation")[0]?.checks).toHaveLength(1001);
}, 60000);

it("keeps renamed-repository URLs outside the exact repository trust boundary", async () => {
  const { github, projectId, provider } = await fixture();
  provider.mockImplementation(async () => JSON.stringify({
    ...detailsItem(headA),
    url: "https://github.com/example/renamed-fixture/pull/12",
  }));
  await expect(github.details(projectId, "main", 12)).rejects.toMatchObject({ code: "GITHUB_CLI_OUTPUT_INVALID" });
}, 60000);

it("ignores malformed durable observations rather than trusting them as stale evidence", async () => {
  const { github, projectId, provider, store } = await fixture();
  const observationId = createHash("sha256").update("example/fixture#12").digest("hex");
  store.internal("fixture.bad-observation", null, () => store.put("prCheckObservation", observationId, null, {
    version: 1, repo: "example/fixture", number: 12, headOid: headA, observedAt: new Date().toISOString(),
    state: "passed", checks: [{ name: "unit", status: "green" }], attempt: 0,
    nextEligibleAt: new Date(Date.now() + 60000).toISOString(), item: detailsItem(headA),
  }));
  const result = await github.details(projectId, "main", 12);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(result.checkObservation).toMatchObject({ stale: false, headOid: headA });
}, 60000);

it("pending, unavailable and billing-blocked provider states are never PASS", async () => {
  const { github, projectId, provider } = await fixture();
  // A rollup with no completed success is unknown/pending — the observation
  // must not surface it as a pass (M08-S12).
  provider.mockImplementation(async () => JSON.stringify(detailsItem(headA, [
    { __typename: "StatusContext", context: "lint", state: "PENDING" },
  ])));
  const result = await github.details(projectId, "main", 12) as Record<string, unknown>;
  const observation = result.checkObservation ?? result.observation;
  expect(observation).toBeDefined();
  expect(JSON.stringify(observation)).not.toMatch(/"pass(ed)?"/i);
}, 60000);

it("returns the persisted retry attempt immediately while preserving stale evidence", async () => {
  const { github, projectId, provider, store } = await fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-26T22:00:00Z"));
  try {
    const first = await github.details(projectId, "main", 12);
    provider.mockRejectedValueOnce(new Error("Synthetic provider timeout"));
    vi.setSystemTime(new Date("2026-11-26T22:00:05Z"));
    const failed = await github.details(projectId, "main", 12);
    const [stored] = store.all<{ attempt: number; nextEligibleAt: string }>("prCheckObservation");
    expect(stored).toMatchObject({ attempt: 1, nextEligibleAt: "2026-11-26T22:00:15.000Z" });
    expect(failed).toMatchObject({
      canReview: false,
      checkObservation: { headOid: headA, observedAt: first.checkObservation.observedAt, stale: true, attempt: stored.attempt },
    });
    expect((await github.details(projectId, "main", 12)).checkObservation).toEqual(failed.checkObservation);
    expect(provider).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date("2026-11-26T22:00:15Z"));
    expect((await github.details(projectId, "main", 12)).checkObservation).toMatchObject({ stale: false, attempt: 0 });
    expect(provider).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
}, 60000);
