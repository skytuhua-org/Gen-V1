import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CASES, CASESET_SHA256 } from "./cases.ts";
import { runEvals } from "./runner.ts";

const output = "test-results/offline-eval-smoke.json";
const scratch = await mkdtemp(join(tmpdir(), "gen-eval-smoke-"));
const summary = { version: 1, mode: "offline-fixture", casesetSha256: CASESET_SHA256, expected: CASES.length, executed: 0, passed: false };
const origin = "http://localhost";
const model = "fixture-only";
let thread = "";
let sent = false;
let grants: string[] = [];

// This process serves every host request in memory. The runner still creates
// its real disposable Git, SQLite, PDF and document fixtures for each case.
globalThis.fetch = async (input, options) => {
  const url = new URL(String(input));
  assert.equal(url.origin, origin);
  switch (url.pathname) {
    case "/api/bootstrap": return Response.json({ csrfToken: "fixture-only" });
    case "/api/models": return Response.json({ models: [{ id: model }] });
    case "/api/commands": {
      const command = JSON.parse(String(options?.body));
      if (command.type === "thread.create") {
        thread = `fixture-${summary.executed + 1}`;
        sent = false;
        grants = [];
        return Response.json({ result: { id: thread } });
      }
      assert.equal(command.threadId, thread);
      if (command.type === "message.send") {
        assert.equal(sent, false);
        assert.deepEqual(grants.sort(), ["database", "export", "file", "project", "project"]);
        assert.equal(command.payload.modelId, model);
        assert.ok(command.payload.content.endsWith(CASES[summary.executed].prompt));
        sent = true;
        summary.executed++;
      } else {
        assert.equal(command.type, "resource.grant");
        const resource = await stat(command.payload.path);
        const directory = command.payload.kind === "project" || command.payload.kind === "export";
        assert.ok(directory ? resource.isDirectory() : resource.isFile(), "Unexpected disposable fixture type");
        grants.push(command.payload.kind);
      }
      return Response.json({ result: {} });
    }
    case "/api/snapshot":
      return Response.json({ threads: [{ id: thread, status: "ready" }] });
    case `/api/threads/${thread}/snapshot`:
      assert.ok(sent);
      return Response.json({ threads: [{ id: thread, status: "completed" }], messages: [], operations: [], data: [], artifacts: [] });
    default:
      throw new Error("Unexpected offline fixture request");
  }
};

try {
  const report = await runEvals({ destination: join(scratch, "run"), host: origin, modelId: model, repetitions: 1 });
  assert.ok(summary.executed > 0, "The offline eval dispatched zero cases");
  assert.equal(summary.executed, summary.expected);
  assert.deepEqual(report.results.map(row => [row.caseId, row.repetition, row.executionOutcome]), CASES.map(c => [c.id, 1, "completed"]));
  assert.equal(report.score.status, "pending", "Synthetic executions cannot qualify a model");
  summary.passed = true;
} finally {
  await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(summary, null, 2) + "\n");
}
