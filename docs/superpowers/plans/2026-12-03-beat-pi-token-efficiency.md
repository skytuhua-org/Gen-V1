# Beat Pi on token efficiency

> For implementation, use the writing-plans handoff with subagent-driven development or executing-plans. Each task below ends in a reviewable result.

**Goal** Put Generative Harness first on gross model tokens per verified success while matching or improving Pi’s task completion on a frozen, representative benchmark.

**Architecture** Keep the host’s task, account, resource, approval, and recovery machinery. Run two narrow experiments to find the lowest-overhead model path and tighten what rich Hermes workflows send. Select the default from measured whole-product performance.

**Stack** The Generative Harness HTTP/SSE host, Hermes source worker, Pi model transport, Python/TypeScript benchmark runners, and GPT‑6.1 Terra at low reasoning through ChatGPT OAuth.

**Baseline** Generative Harness 0.6.5 from commit 152cb5e1bdd652fd7dadf240b167e9ee5d37a578 with an isolated Pi 1.5.0 compatibility adaptation. The checkout and remote main at inspection pin Pi 1.4.0, whose local model catalogs lack Terra. The existing report describes the adaptations and evidence. [Benchmark report](<C:/Users/user/Documents/Harness Token Benchmark 2026-12-03/REPORT.md>) · [Per-run CSV](<C:/Users/user/Documents/Harness Token Benchmark 2026-12-03/per-run.csv>)

## What the pilot actually says

Both Generative Harness and Pi passed all six of their runs. There were three distinct tasks, each repeated twice.

| Workload | Generative Harness mean | Pi mean | Reduction to tie Pi | Target for a 10% win |
| --- | ---: | ---: | ---: | ---: |
| Rules | 11,959 | 674 | 94.36% | ≤606.6 |
| Routing | 12,044 | 764 | 93.66% | ≤687.6 |
| Prompt-only aggregate | 12,001.5 | 719 | 94.01% | ≤647.1 |
| Ledger | 36,611 | 1,755 | 95.21% | ≤1,579.5 |

The rules outputs were exactly 36 tokens on both harnesses. The four text attempts averaged 11,936.75 input tokens for Generative Harness and 651.5 for Pi. The harness therefore needs to eliminate most of its input overhead while still delivering the same answer. Pi started with zero tools on text and one read tool on the ledger. Generative Harness carried its normal presentation and integration context. This is a useful end-to-end difference. An identical-capability control is needed to attribute it precisely.

### Where the input came from

The first rules run sent a 51,364-byte ACP prompt for a 685-byte task. The provider counted 11,920 input tokens for that call. The large parts below are measured UTF-8 bytes inside the captured ACP text. Provider token usage is available only for the entire request.

| Captured component | Bytes |
| --- | ---: |
| Upstream Hermes policies, environment and skill catalog | 17,626 |
| Generative Harness host, presentation and learning instructions | 12,970 |
| Six serialized lazy-tool schemas | 9,478 |
| Ponytail and Superpowers instructions injected before inference | 8,713 |
| Everything else in that ACP prompt, including the task and framing | 2,577 |

The model-only Pi worker then wrapped that ACP text in a second delivery envelope. The outer user message was 52,775 bytes. Existing delivery IDs support durable acknowledgements, so they are a later optimization after the much larger prompt blocks are addressed. The host used an approximately 393-byte ledger attachment, yet the provider received three input requests averaging roughly 11.8K, 12.0K, and 12.6K tokens. The model described a tool, read the file, and answered. The large recurring policy and tool blocks were present in each request. Even subtracting the first billed exchange arithmetically leaves about 24.7K tokens per ledger attempt. The savings from a real two-call path must be measured because later payloads will change. [Original request receipts](<C:/Users/user/Documents/Harness Token Benchmark 2026-12-03/runs/harness-live.jsonl>) · [ACP serializer](../../../third-party/hermes-agent/upstream/agent/acp_client.py#L187) · [Hermes broker](../../../packages/runtime-hermes/broker.ts#L59) · [Host system prompt](../../../packages/runtime-pi/tool-definitions.ts#L79) · [Integration hook](../../../packages/integrations/hermes.py#L159)

Neither Generative Harness nor Pi recorded cached input in the pilot. A cache hit can help latency and the uncached component of cost. The gross-token ranking still includes cached tokens. Track the two outcomes independently. [OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)

## What counts as first place

- Use the normal entry point and shipped defaults of each eligible harness on the main comparison. Keep a second matched-capability comparison so the team can attribute wins to useful design choices. A separately selected experimental profile is a result for that profile until the shipped default qualifies.
- Use the same GPT‑6.1 Terra, OAuth workspace, serving route where both clients support it, and low reasoning effort for the primary Pi comparison. Pin all versions and configurations, run the current released Pi as the competitive arm, and keep the same-SDK Pi control for attribution. Record the actual route and model evidence. Cross-route runs can have their own reported results.
- Measure gross tokens per verified success. Sum provider-reported input and output for all admitted attempts, retries, fallbacks, and attributable auxiliary calls, then divide by independently verified passes. Preserve actual partial usage and mark missing counters unknown. Withhold the rank where a contender has incomplete usage. Publish uncached input, cache buckets, reasoning, provider-call count, and latency alongside the primary score.
- Freeze a public development set and a separate held-out test set before tuning. Use the three December 3 fixtures as diagnostic regressions. Use 60 distinct held-out cases, 12 each for plain responses, attachment reads, repo navigation, small fixture edits, and multi-turn recovery. Run two paired, counterbalanced repetitions with identical task instructions and isolated fixtures. Treat task as the statistical unit. Keep repository and task-family variants out of tuning. Record real provider cache hits and report fresh and deliberately warmed sessions separately.
- Target ≤90% of Pi’s gross tokens per verified success on the held-out default comparison. Require the paired task-cluster 95% upper confidence bound for the ratio to be below 1.0. Require the candidate point pass rate to meet Pi’s and a one-sided quality bound excluding a five-percentage-point regression. Freeze the analysis method before reveal and use a method that remains conservative with zero discordant cases. Publish results by task family. Any authority, provenance, or artifact-integrity regression blocks release.
- Claim first place only within the measured qualifying cohort. Rerun Codex, upstream Hermes, and every eligible same-route contender with complete receipts. OpenCode, Cline and Kilo still require their own OAuth approvals. Re-run the existing Generative Harness product eval suite for richer UI, artifact, approval and recovery behavior that Pi does not share.

## Review focus

- A plain request becomes a tool-using task after a follow-up. The new scope is resolved through the host and previous model calls remain in the cost.
- An attachment becomes unavailable or changes between capture and dispatch. Use the guarded immutable bytes or re-admit through the normal host flow.
- A turn stops, retries, or reaches a new epoch or account. One owner settles it and the receipt includes consumed model work.
- A conversation loads older history, earlier artifact decisions, or a checkpoint. The richer path can resume with the original ownership and provenance.
- An explicitly selected skill, tool, or write approval is needed. Prompt slimming keeps the relevant instruction and all execution enforcement.

## 1. Build trustworthy measurement and a reproducible Terra baseline

**Files** Use packages/contracts/model-request.ts, packages/runtime/request-metrics.ts, packages/runtime-hermes/broker.ts, packages/runtime-pi/worker.ts and packages/runtime-pi/events.ts. Reuse the eligibility and immutable fixture patterns in evals/runner.ts. Keep the benchmark adapter and fixtures under evals, with raw run receipts outside project source. Covered tests include tests/model-transport-v3.test.ts, tests/usage-accounting-v3.test.ts, tests/hermes-broker.test.ts, and tests/runtime-model-only.test.ts.

- [ ] Record three existing scorer asymmetries as failing regressions. A successful Codex file read must be scoreable. Valid output and missing usage remain separate results. A failed Hermes turn retains any observed usage. Validate allowed file identity and successful read rather than trusting a model’s claim.
- [ ] Add numeric request-shape observations using the existing request owner and sequence. Capture promptUtf8Bytes from Buffer.byteLength(body.prompt) after broker validation. In the trusted Pi extension loader, use before_provider_request when supported to count serialized payload bytes by role, tool schemas and tool results. Label those as pretransport bytes. Exact HTTP or WebSocket wire size and retries require separate evidence. Keep these as byte diagnostics. Persist provider usage separately and correlate retries to the same task. Emit only counters and approved run metadata, without raw payloads, credentials or file contents.
- [ ] Reproduce the pilot using the normal isolated Generative Harness profile and the same supported Pi version as the control. Review any Pi upgrade as its own compatibility change, including the version-pinned auth storage and checkpoint contracts. Verify normal account resolution, stop/retry, and the unmeasured fallback record. Leave any wider SDK upgrade out of the experimental comparison.
- [ ] Verify Unicode byte counts, missing provider usage, partial cancellation, receipt ownership, and absence of source content. Confirm old observations still load and application behavior is identical when request metrics are disabled. Require an exact baseline/model/route receipt before performance comparisons.

Run this from the isolated source checkout.

    pnpm exec vitest run tests/model-transport-v3.test.ts tests/usage-accounting-v3.test.ts tests/hermes-broker.test.ts tests/runtime-model-only.test.ts --maxWorkers=1

## 2. Stop including irrelevant context on ordinary Hermes turns

**Files** Use apps/server/integration-host.ts, packages/integrations/hermes.py, packages/runtime-hermes/settings.ts, packages/runtime-hermes/index.ts, packages/runtime-hermes/worker.py, and packages/runtime-pi/tool-definitions.ts. Reuse tests/integration-host.test.ts, tests/hermes-settings.test.ts, tests/hermes-runtime.test.ts, tests/hermes-original-integration.test.ts and the source-worker tests.

- [ ] Start with a reversible configuration experiment in hermesSettings. Keep Hermes tool search on and set the existing tools.tool_search.listing option to off. Hermes already defers many host tools and the default discovery description can include a catalog budgeted at up to 4,000 estimated tokens. Leave the registered capability allowlist and tool_search, tool_describe and tool_call intact. Verify search → describe → call still succeeds for a granted fixture before changing any other setting. [Hermes tool assembly](../../../third-party/hermes-agent/upstream/tools/tool_search.py#L344) · [Default catalog budget](../../../third-party/hermes-agent/upstream/hermes_cli/config_defaults.py#L1976)
- [ ] Run provider-backed ablations in this order. Measure unchanged default, tool listing off, scoped integration hooks, scoped host instructions and targeted schemas, then the combined version. Keep native tools and answer requirements identical between matching controls. For attachments, collect separate deltas for the first request and the repeated requests.
- [ ] Derive applicable instructions and available tools from host-owned task context, selected integration and skill state, and live resource permissions. Keep explicit skills and relevant policy in their workflows. A general chat turn requires no development workflow bootstrap or artifact schema catalog. Unknown or richer task intent retains a discoverable path to the full host capabilities.
- [ ] Give an explicitly attached asset a short, scoped read action when appropriate, and avoid the preliminary description call when the existing read operation is already known. Measure provider-native deferred tool loading only if the pinned ChatGPT OAuth route supports it and if the resulting full run saves gross tokens. Maintain authority independently of which schemas the model can see. [OpenAI tool search](https://developers.openai.com/api/docs/guides/tools-tool-search)
- [ ] Verify simple messages omit irrelevant prompts and only appear once, while explicit skills, approved writes, tool discovery, follow-up steering and artifact revisions still work. Preserve discovery for authorized tools, defend against stale admissions, and keep the original turn lifecycle, authority validation and account-route binding. Use the exact benchmark delta to decide whether to ship the scoped context work on its own.

Run the focused suites and the real Hermes host integration with disposable fixtures.

    pnpm exec vitest run tests/hermes-settings.test.ts tests/integration-host.test.ts tests/hermes-runtime.test.ts tests/hermes-original-integration.test.ts tests/tool-authority-v3.test.ts tests/tool-effects-v3.test.ts --maxWorkers=1
    py -3.14 -B tests/hermes_source_worker.py

## 3. Test a compact first-party conversation path through the normal host

**Files** Use the existing model execution profile contract in packages/contracts/model-request.ts, normal turn admission and settlement in packages/core/service.ts, packages/runtime/index.ts, and the explicit model-only purpose selection in packages/runtime/model-only.ts and packages/runtime-pi/worker.ts. Exercise tests/runtime-model-only.test.ts and real-host cases in tests/hermes-host.test.ts. Use packages/core/file-access.ts and packages/capabilities/index.ts for the attachment branch.

- [ ] Use the normal host entry point with an explicit experimental new-task profile for tool-free answers. Reuse Pi’s already-authenticated model transport and the existing durable delivery envelope. Bind account, exact model and low reasoning. Add no model-based routing call. Profile eligibility is based on host-owned context and a pre-dispatch capability decision. Preserve access to full Hermes functions through the normal host.
- [ ] Measure that profile against standalone Pi’s zero-tool configuration and the same-SDK baseline. Prove one provider call and no auxiliary inference for the clean single-turn case. The first threshold is below 719 gross tokens per passing text task, then target ≤647.1 on the same pilot. Use ordinary user prompts and leave the stop, resume, stale-event and retry code in the test loop.
- [ ] Run two attachment comparisons. For attribution, give both sides the same read action and bytes. For an optimized product run, test including a single explicitly selected small immutable attachment as untrusted data in the first request. Reuse the existing guarded grant read, bind source identity and content hash, enforce the small UTF‑8 budget before dispatch, and preserve provenance. Confirm that the exact resource can be read in one provider call and the same response format passes. Keep the normal read workflow for ambiguous, mutable or large sources.
- [ ] Verify that additional work, user intent needing capabilities, or an unsupported attachment is handled through the normal host. Make a pre-dispatch fallback where possible and count any post-dispatch fallback against the same task. A cancelled or stale turn cannot launch a second attempt on another account. Preserve canonical turns and a single settlement path through the host.

## 4. Decide the long-term rich-work transport using measurements

**Files** Use the existing Hermes adapter seam at packages/runtime-hermes/worker.py and the bounded broker in packages/runtime-hermes/acp-server.ts and broker.ts. Reuse the Pi model transport and pinned credential resolver. Behavioral controls are in tests/hermes-acp-server.test.ts, tests/hermes-broker.test.ts, tests/hermes-runtime.test.ts, and tests/hermes-original-integration.test.ts.

- [ ] Compare scoped Hermes against a minimal structured transport prototype. The prototype keeps the Hermes conversation loop and host tool execution, while sending system, user, assistant, and tool-result roles without flattening them into a second large prompt. Carry only the schemas needed for that task and reuse the existing provider access path. Keep native tool calls as proposals validated and executed by the host.
- [ ] Exercise streaming, tool-argument shape, resource provenance, steered turns, cancellation, memory checkpoints and interrupted-session recovery. Measure total gross tokens including any compaction, summary, recovery or escalation calls. Add provider cache or request-reuse experiments only after comparable gross reductions are proven. Verify stable auth/task boundaries before considering any provider session reuse.
- [ ] Pick the smallest design that meets the held-out target. Retain an unchanged rollback path until the candidate has passed the existing product suite and the standard entry point has demonstrably used it. If only the compact profile wins, publish that profile result and leave the whole-product rank open.

## 5. Verify and publish the result

- [ ] Run the frozen held-out comparison once after preregistration, using per-run receipts and quality judgments separate from model usage. Publish cohort, versions, model and route, cache treatment, per-family outcomes, failed spend, and uncertainty. Record future experimental findings under a new benchmark revision rather than tuning on revealed cases.
- [ ] Run the existing heldout-v1 product eval from evals/README.md against the normal host, with a separate human judgment for applicable UI and artifact cases. Verify authorization, provenance, persistence, approval, recovery and rollback receipts on a production-shaped build.
- [ ] Promote the winning design only after the normal default clears both the quality and token gates. Save the exact commit, configuration and comparable raw receipts so the next release can re-run the same bar.
