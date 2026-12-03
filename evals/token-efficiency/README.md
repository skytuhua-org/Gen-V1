# Token-efficiency evaluation suite

This suite freezes a 30-case development set and a separate 150-case screening set. There are five development and 25 screening cases in each of everyday work, multi-turn constraints, repository investigation, coding, UI, and long-running tools or agents. These are synthetic disposable fixtures. The original M01 `heldout-v1`, M01 offline workloads and project-memory study retain their own runners, fixtures, gates, and outcomes.

## Offline manifest

```sh
pnpm exec tsx evals/token-efficiency/runner.ts --out NEW_DIR --mode manifest
```

The command makes no model or network request and refuses an existing output directory. `--split development` and `--split screening` isolate the two sets. `--seed` overrides 2865 and `--repetitions` overrides three. Each task and repetition has a pair of adjacent slots, both with the same cold/warm condition and fixture hash. The hash-seeded task ordering and alternation of baseline/candidate order are documented in `runner.ts`. The resulting manifest is reproducible from the same committed source and toolchain. A dirty suite is identified as such. Commit the suite before publishing a source-bound evaluation.

The manifest hashes every selected prompt, evaluator check, model fixture, independent coding vector, source file, original M01 reference, and dependency lock. It records built-in package-manager expectations, the running Node/platform, declared SDK pins, and full Git commit/tree. `fixtures.json` contains model-visible data files only. `cases.json` contains both public task instructions and evaluator-only assertions. Drivers pass only the exact case turns, explicit grant setup, and stated fixtures to the model. They never send the evaluator's expected outcomes, review metadata, or receipt schema in the prompt.

The default manifest has null configuration and every slot `NOT_RUN`. `--config FILE` may preregister paired arms and an approved scope in sanitized JSON. Use the strict `configSchema` in `runner.ts` for the versioned shape. Each arm identifies harness/version/commit and exact boolean flags. Shared fields cover provider/model/effort, an opaque digest for account scope, operator authorization receipt/expiry, hardware, pricing/currency version, cold/warm protocol, input/output/attempt budget, cost or allowance, timeout and retries. A supplied configuration records declarations only. It cannot approve, activate, spend, warm a cache, or make a measurement. The operator must verify the approved account/budget/expiry and actual flags before any live driver runs.

## Capture and grading

Independent validators inspect the resulting artifacts and actual commands, snapshots, test outputs, browser interactions or human review, as specified in the case's ordered checks. A completion message, assistant-declared pass, or file existence alone never proves success. Reject conflicting duplicate captures and preserve null, false and zero values. Success requires the expected value for every check. Critical checks are marked in the frozen catalog for release gating.

- Everyday and multi-turn cases score exact typed answers extracted from the output artifact as JSON and require proof of absent effects; multi-turn also verifies host-settled user turns.
- Repository cases compare exact source text, paths, symbols, line numbers, and revisions and independently inspect host grant/use records.
- Coding cases check the exact edited path, actual hidden-vector results, input mutation, and outside-scope effects. An evaluator can use `codingVerifierSource(caseId)` in `verifiers.ts` to materialize the frozen Node test in a directory the model cannot edit. Its approved sandbox maps the disposable source through `TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE` and runs `node --test` with the exact script. The evaluator captures its vector values, input mutation result, and changed filesystem paths independently. The offline replay never runs proposed code.
- UI cases require an actual rendered state, source-bound data, keyboard and remount behavior, an independent visual/interaction verdict, and a protected host-effect check. Browser scripts and human reviewers derive assertions from the resulting interface and persist redacted artifacts. A textual completion is insufficient.
- Long-running cases require the operator transition to be observed, the exact result, and independent ownership, approval, and effect receipts. The fixture catalog identifies the intended transition and workload size. The original M01 offline fixtures provide the source-bound controls for the long session, 100/500 tools, oversized UTF-8 result, memory conflict, cancellation and concurrent edits. Unsupported capability or missing fixture setup stays visible.

## External driver boundary

The external driver protocol is version 1. A qualified out-of-process harness receives the frozen manifest digest, its slot ID, arm commit, fixture digest, cache condition, timeout/retry budget, task instructions and a fresh disposable copy. Declare the harness/version/commit, approved command ID and exact argv digest for each arm. Keep executable paths and the actual approved invocation in the evaluator's custody. All arms receive equal external constraints and get independent fixtures. No credentials or arbitrary command lines are read or executed by this runner. The driver only uses supported routes, cancels its own active run on timeout or interruption, and keeps protected authorization and full execution evidence with the authorized evaluator. For public evidence use versioned redacted receipts and content digests, with no actual account or thread IDs, paths, credentials, prompts from private users, or raw traces.

The currently executable modes are manifest and synthetic replay only. A separate authorized adapter, actual scoped provider credentials and explicit live authorization are required to generate live evidence. For a route or capability unavailable in the authorized environment, report the specific setup gate, keeping the expected slot. The evaluation interface never manufactures a live result from synthetic data or implies successful integration.

## Synthetic replay

```sh
pnpm exec tsx evals/token-efficiency/runner.ts --out NEW_REPORT --mode replay --manifest NEW_DIR/manifest.json --receipts RECEIPTS.json
```

Replay checks the schedule and both sidecars against exact SHA256 digests and refuses fixture or source drift. Use `evidenceClass: "SYNTHETIC_OFFLINE"`, the manifest digest, and one row per observed slot. A started row records its exact slot ID, fixture digest, harness commit, and outcome. `SETUP_FAILED` never contains dispatched usage. Other recorded outcomes are `FAILED`, `CANCELLED`, `TIMEOUT`, or `COMPLETED`. The last becomes `SUCCESS_VERIFIED` only on independent captures of every required check. It otherwise remains `UNVERIFIED`. Omitted slots remain `NOT_RUN`. A mixed or missing ledger is preserved as `PARTIAL` and a wholly failed setup as `SETUP_FAILED`. Replay writes the report atomically into a new directory and never reaches a host.

Physical attempt receipts use the inspected T02 format with private binding/IDs/raw values removed and a pseudonymous attempt digest. A missing attempt, unproved identity, aggregate SDK counters, non-provider source, incomplete coverage, or null input/output stays unknown. Failed, cancelled and timed-out attempts contribute any actual available counts. No report claims Gen-V1 quality, efficiency, platform acceptance, or live cost. Matched live observations, ablations, and paired uncertainty are separate tasks.

## Untouched final holdout

After the screening protocol produces pilot variance, an independent evaluator estimates sample size per workload stratum at the maintainer-approved noninferiority margin and meaningful benefit. Freeze the exact candidate stack and matched external route, then have the independent evaluator define and hash the untouched suite and other preregistration fields (prompts/fixtures, validators, source versions, seeds, blinding, strata, power, repetitions, cache and setup allocation, time/cost limits and stopping rules). Record a commit or digest and case count before any final run. Keep fixtures and answers in approved restricted custody until execution. Do not sample public screening cases, select successful runs, tune on the holdout, or reveal answer metadata to the model. If the approval, matched route or adequate size is unavailable, leave the final holdout held and preserve the preregistration disposition. The default manifest reports no holdout size or digest.
