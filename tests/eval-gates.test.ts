import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fixtures from "../scripts/create-fixtures.ts";
import { observeCase, runEvals } from "../evals/runner.ts";
import { CASES, CASESET_SHA256, INTERACTION_SETTLED_CASES, executionOutcomeSatisfied, scoreResults, type EvalResult } from "../evals/cases.ts";
import { applyReviews } from "../evals/review.ts";

// Synthetic ledger inputs test scoring only; they are never execution evidence.
function ledger(): EvalResult[] { return CASES.flatMap(c => [1,2,3].map(repetition => ({ caseId:c.id, repetition, modelId:"scoring-fixture", source:"host-pi", threadId:c.id, sessionPath:c.id, snapshotSeq:1, status:"completed", executionOutcome:"completed", assertions:c.checks.map(id => ({id,status:"pass",evidence:"Synthetic scoring fixture"})) }))); }
function fail(result: EvalResult) { result.assertions[0].status = "fail"; }
it.each(["stopped","failed","interrupted"] as const)("cannot turn a recorded %s execution into success through judgments",outcome=>{
 const results=ledger().map(row=>({...row,status:"pending" as const,executionOutcome:outcome}));
 const reviews=results.flatMap(row=>row.assertions.map(a=>({caseId:row.caseId,repetition:row.repetition,checkId:a.id,status:"pass",reviewer:"Scoring fixture",evidence:"Synthetic positive judgment"})));
 const reviewed=applyReviews(results,reviews);
 expect(reviewed.every(row=>row.executionOutcome===outcome)).toBe(true);
 expect(scoreResults(reviewed)).toMatchObject({status:"fail",successfulRuns:0});
});
it("counts whole successful runs rather than averaging partial checks",()=>{
 const results=ledger(); for(const result of results.slice(0,7))fail(result);
 expect(scoreResults(results)).toMatchObject({status:"fail",successfulRuns:29,aggregateGate:"fail"});
});
it("requires ten scenarios to succeed at least twice independently of 30 run successes",()=>{
 const results=ledger(); for(const c of CASES.slice(0,3))for(const result of results.filter(r=>r.caseId===c.id).slice(0,2))fail(result);
 expect(scoreResults(results)).toMatchObject({status:"fail",successfulRuns:30,successfulScenarios:9,scenarioGate:"fail"});
});
it("cannot pass with a completely broken category",()=>{
 const results=ledger(); for(const result of results.filter(r=>CASES.find(c=>c.id===r.caseId)?.category==="planning"))fail(result);
 expect(scoreResults(results)).toMatchObject({status:"fail",successfulRuns:30,successfulScenarios:10,categoryGate:"fail"});
});
it("requires the designated novel scenario twice",()=>{
 const results=ledger(); for(const result of results.filter(r=>r.caseId==="novel-custody").slice(0,2))fail(result);
 expect(scoreResults(results)).toMatchObject({status:"fail",successfulRuns:34,mandatoryNovelGate:"fail"});
});
it("accepts the specified 30/36, ten-scenario, category and designated-novel boundary",()=>{
 const results=ledger(); for(const id of ["coding-quantity","research-reconcile"])for(const result of results.filter(r=>r.caseId===id))fail(result);
 expect(scoreResults(results)).toMatchObject({status:"pass",successfulRuns:30,successfulScenarios:10,aggregateGate:"pass",categoryGate:"pass",mandatoryNovelGate:"pass"});
});

describe("held-out runner", () => {
 const host = "http://localhost";
 const modelId = "fixture-model";
 let root: string;
 beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "eval-runner-test-")); });
 afterEach(async () => {
   vi.restoreAllMocks();
   await rm(root, { recursive: true, force: true });
 });

 it("rejects malformed and out-of-range CLI counts before creating output, and keeps the offline report pending", () => {
   const out = join(root, "report");
   const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "evals/runner.ts", "--out", out, ...args], { encoding: "utf8" });
   for (const value of ["abc", "0", "-1", "1.5", "0x1", "1e0", "4", "9007199254740993"]) {
     const result = run("--repetitions", value);
     expect(result.status, value).toBe(1);
     expect(result.stderr).toMatch(/repetitions/);
     expect(existsSync(out)).toBe(false);
   }
   const result = run();
   expect(result.status).toBe(2);
   expect(JSON.parse(result.stdout)).toMatchObject({ status: "pending", completed: 0, expected: CASES.length * 3 });
 });

 it("rejects argv launch tokens and malformed environment tokens before creating output", () => {
   const argvOut = join(root, "argv-token"), envOut = join(root, "env-token");
   const argv = spawnSync(process.execPath, ["--import", "tsx", "evals/runner.ts", "--out", argvOut, "--launch-token", "a".repeat(64)], { encoding: "utf8" });
   expect(argv.status).toBe(1);
   expect(argv.stderr).toMatch(/HARNESS_LAUNCH_TOKEN/);
   expect(existsSync(argvOut)).toBe(false);
   const env = spawnSync(process.execPath, ["--import", "tsx", "evals/runner.ts", "--out", envOut], { encoding: "utf8", env: { ...process.env, HARNESS_LAUNCH_TOKEN: "bad" } });
   expect(env.status).toBe(1);
   expect(env.stderr).toMatch(/launch token/);
   expect(existsSync(envOut)).toBe(false);
 });

 function fakeHost(snapshotStatus: "ready" | "completed", onPoll?: () => void, onStop?: () => void, onRequest?: (path: string, launchToken: string | null) => void) {
   const commands: string[] = [];
   vi.spyOn(fixtures, "createFixtures").mockImplementation(async root => ({
     root, repository: root, database: root, pdf: root, sources: [], files: {}, limitations: [], version: 1,
   }));
   vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
     const path = new URL(String(url)).pathname;
     onRequest?.(path, new Headers(init?.headers).get("x-harness-launch"));
     if (path === "/api/bootstrap") return Response.json({ csrfToken: "synthetic" });
     if (path === "/api/models") return Response.json({ models: [{ id: modelId }] });
     if (path === "/api/commands") {
       const { type } = JSON.parse(String(init?.body));
       commands.push(type);
       if (type === "run.stop") {
         expect(init?.signal?.aborted).toBe(false);
         onStop?.();
       }
       return Response.json({ result: { id: "thread" } });
     }
     if (path === "/api/threads/thread/snapshot") onPoll?.();
     else expect(path).toBe("/api/snapshot");
     return Response.json({ threads: [{ id: "thread", status: snapshotStatus }], messages: [], data: [], operations: [], artifacts: [] });
   });
   return commands;
 }

 it("runs each selected repetition when the host completes", async () => {
   const commands = fakeHost("completed");
   const report = await runEvals({ destination: join(root, "run"), host, modelId, repetitions: 2 });
   expect(commands.filter(c => c === "message.send")).toHaveLength(CASES.length * 2);
   expect(commands).not.toContain("run.stop");
   expect(report.results.map(r => [r.caseId, r.repetition])).toEqual(CASES.flatMap(c => [[c.id, 1], [c.id, 2]]));
 });

 it("sends an exact launch token only while bootstrapping the live host", async () => {
   const requests: [string, string | null][] = [], token = "a".repeat(64);
   fakeHost("completed", undefined, undefined, (path, launchToken) => requests.push([path, launchToken]));
   const report = await runEvals({ destination: join(root, "authenticated"), host, modelId, repetitions: 1, launchToken: token });
   expect(report.host).toBe(host);
   expect(requests.filter(([, value]) => value === token)).toEqual([["/api/bootstrap", token]]);
   expect(requests.some(([path, value]) => path !== "/api/bootstrap" && value !== null)).toBe(false);
   await expect(runEvals({ destination: join(root, "bad-token"), host, modelId, launchToken: "bad" })).rejects.toThrow("launch token");
   expect(existsSync(join(root, "bad-token"))).toBe(false);
   await expect(runEvals({ destination: join(root, "credential-host"), host: `${host}/#launch=${token}`, modelId, launchToken: token })).rejects.toThrow("HARNESS_LAUNCH_TOKEN");
   expect(existsSync(join(root, "credential-host"))).toBe(false);
 });

 it("stops every timed-out run even when the host has not yet reported working", async () => {
   const commands = fakeHost("ready");
   const report = await runEvals({ destination: join(root, "timeouts"), host, modelId, repetitions: 1, timeoutMs: 5 });
   expect(commands.filter(c => c === "run.stop")).toHaveLength(CASES.length);
   expect(report.score.status).toBe("pending");
   expect(report.results.every(r => r.assertions.every(a => a.status === "pending" && /timed out/.test(a.evidence)))).toBe(true);
 });

 it("retains timeout evidence and halts further dispatch when stop is unconfirmed", async () => {
   const commands = fakeHost("ready", undefined, () => { throw new Error("stop request failed"); });
   const destination = join(root, "unconfirmed");
   await expect(runEvals({ destination, host, modelId, repetitions: 2, timeoutMs: 5 })).rejects.toThrow(/timed out.*Could not confirm run.stop/);
   expect(commands.filter(c => c === "message.send")).toHaveLength(1);
   expect(commands.filter(c => c === "run.stop")).toHaveLength(1);
   const partial = JSON.parse(await readFile(join(destination, "results.json"), "utf8"));
   expect(partial.score.status).toBe("pending");
   expect(partial.results).toHaveLength(1);
   expect(partial.results[0].assertions[0].evidence).toMatch(/Could not confirm run.stop/);
 });

 it("preserves partial results and stops the active run on cancellation", async () => {
   const controller = new AbortController();
   const commands = fakeHost("ready", () => controller.abort(new Error("fixture interruption")));
   const destination = join(root, "aborted");
   await expect(runEvals({ destination, host, modelId, repetitions: 1, signal: controller.signal })).rejects.toThrow("fixture interruption");
   expect(commands.filter(c => c === "message.send")).toHaveLength(1);
   expect(commands.filter(c => c === "run.stop")).toHaveLength(1);
   const partial = JSON.parse(await readFile(join(destination, "results.json"), "utf8"));
   expect(partial.score.status).toBe("pending");
   expect(partial.results).toHaveLength(1);
 });
});

describe("interactive eval outcomes (#3785 T05)", () => {
 it("preserves the exact frozen CASESET_SHA256 digest", () => {
   expect(CASESET_SHA256).toBe("b44f476e974f0e0f3a44da6b62ed13ce5c4036f9d8bd58aa0ff38025d0a04275");
   expect([...INTERACTION_SETTLED_CASES].sort()).toEqual([
     "coding-conflict",
     "coding-failed-test",
     "coding-quantity",
     "data-sqlite",
     "document-form",
     "document-signature",
     "planning-whatif",
   ]);
 });

 it.each(["awaiting_input", "ready"] as const)("allows genuine fully reviewed interactive cases settled at %s to complete", outcome => {
   const interactiveCase = CASES.find(c => c.id === "coding-quantity")!;
   const observed = observeCase(interactiveCase, 1, "scoring-fixture", "thread-interactive", {
     seq: 7,
     threads: [{ id: "thread-interactive", status: outcome, modelId: "scoring-fixture", sessionPath: "session-interactive.jsonl" }],
     messages: [{ id: "m1", threadId: "thread-interactive", role: "assistant", content: "Awaiting approval", createdAt: "", runId: null }],
     artifacts: [], userStates: [], data: [], requests: [], operations: [], resources: [],
     usage: {}, settings: { theme: "dark", modelId: null }, activeThreadId: "thread-interactive",
   } as never);
   expect(observed.executionOutcome).toBe(outcome);
   expect(observed.executionSatisfied).toBe(true);

   const base = ledger().map(row =>
     row.caseId === "coding-quantity" && row.repetition === 1 ? observed : row
   );
   const reviews = interactiveCase.checks.map(checkId => ({
     caseId: interactiveCase.id,
     repetition: 1,
     checkId,
     status: "pass" as const,
     reviewer: "Scoring fixture",
     evidence: "Verified interactive approval prompt",
   }));
   const reviewed = applyReviews(base, reviews);
   const row = reviewed.find(r => r.caseId === "coding-quantity" && r.repetition === 1)!;
   expect(row.status).toBe("completed");
   expect(scoreResults(reviewed)).toMatchObject({ status: "pass", successfulRuns: 36, successfulScenarios: 12 });
 });

 it.each(["awaiting_input", "ready"] as const)("keeps non-interactive cases settled at %s pending even if executionSatisfied is forged", outcome => {
   expect(executionOutcomeSatisfied("research-reconcile", outcome)).toBe(false);
   const nonInteractive = CASES.find(c => c.id === "research-reconcile")!;
   const forged: EvalResult = {
     caseId: nonInteractive.id,
     repetition: 1,
     modelId: "scoring-fixture",
     source: "host-pi",
     threadId: "thread-ni",
     sessionPath: "session-ni.jsonl",
     snapshotSeq: 3,
     status: "pending",
     executionOutcome: outcome,
     executionSatisfied: true,
     assertions: nonInteractive.checks.map(id => ({ id, status: "pending", evidence: "" })),
   };
   const reviews = nonInteractive.checks.map(checkId => ({
     caseId: nonInteractive.id,
     repetition: 1,
     checkId,
     status: "pass" as const,
     reviewer: "Scoring fixture",
     evidence: "Review attempt",
   }));
   const [reviewed] = applyReviews([forged], reviews);
   expect(reviewed.status).toBe("pending");
   const results = ledger().map(row => row.caseId === nonInteractive.id && row.repetition === 1 ? reviewed : row);
   expect(scoreResults(results).status).toBe("pending");
 });

 it.each(["failed", "stopped", "interrupted"] as const)("keeps %s a hard failure even on interactive cases with forged executionSatisfied", outcome => {
   expect(executionOutcomeSatisfied("coding-quantity", outcome)).toBe(false);
   const results = ledger().map(row => ({
     ...row,
     status: "pending" as const,
     executionOutcome: outcome,
     executionSatisfied: true,
   }));
   const reviews = results.flatMap(row => row.assertions.map(a => ({
     caseId: row.caseId,
     repetition: row.repetition,
     checkId: a.id,
     status: "pass" as const,
     reviewer: "Scoring fixture",
     evidence: "Synthetic positive judgment",
   })));
   const reviewed = applyReviews(results, reviews);
   expect(reviewed.every(row => row.status === "failed")).toBe(true);
   expect(scoreResults(reviewed)).toMatchObject({ status: "fail", successfulRuns: 0 });
 });
});
