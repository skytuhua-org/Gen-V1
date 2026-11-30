# Gen-V1 token efficiency: implementation and comparative qualification

## META

| Field | Value |
|---|---|
| Repository | skytuhua-org/Gen-V1 |
| Canonical issue | https://github.com/skytuhua-org/Gen-V1/issues/2865 |
| Plan revision/date | token-efficiency-r1 / 2026-11-30 UTC |
| Planning author | chatgpt-cloud-0899c5 |
| Audited main | a8ea26007d4ab5bbf9d94ac0026e24263c064398 |
| Publication base | 55b5e407f0545820a520a82478b3d497ebe043a3 |
| Status | PLAN ONLY; no implementation, live benchmark, activation or superiority claim |
| Source drift | Prior 8b4e267b64b638bc173b496bd81f0c8034f787d1 -> audited main: relevant inspected runtime paths unchanged. Audited main -> publication base: two commits touching SessionBranchMenu, session-branch.css, ActionMenu and history-menu test; no audited runtime change. Refresh before claim. |

Source provenance: the user's initial Gen-V1 token efficiency investigation and subsequent research/verification request on 2026-11-30, source inspection through GitHub, and the original papers/provider documentation in REFERENCES. The objective is substantial improvement over Gen-V1 and a demonstrable advantage over named competitors at equivalent verified task quality. This plan records the full proposed execution design, not proof of gains. The earlier 30–50% proposed gains were targets, not predictions. No runtime edits, live provider trials or paid-account actions were performed by the planning author. Local development tunnel was unavailable; source inspection and publication use GitHub. This is planning/coordination; executing workers need the actual maintainer assignment and approved live budget. No model purchase, account switch, experimental flag activation, security downgrade, or merge bypass is authorized.

Read current [AGENTS.md](https://github.com/skytuhua-org/Gen-V1/blob/55b5e407f0545820a520a82478b3d497ebe043a3/AGENTS.md), [CONTRIBUTING.md](https://github.com/skytuhua-org/Gen-V1/blob/55b5e407f0545820a520a82478b3d497ebe043a3/CONTRIBUTING.md), PR template, this entire plan, linked milestone plans, all issue comments, live leases and PRs. Current policy and original milestone acceptance remain binding. Do not infer completion from source presence, mocks or merged PRs. All new paths/contracts below are proposals. Existing paths/tests are source-verified unless marked DISCOVERY. All test commands below are instructions, not executed results.

## OBJECTIVE

Optimize the **whole task**: sum foreground model calls, failed attempts, retries, tool discovery, context compaction, learning, memory extraction, background work and children. Preserve user constraints, permissions, source evidence, approvals, durable recovery, and generative UI usefulness. A model that stops early, drops a requirement, loses history, returns an empty artifact or switches to a weaker model has not become more efficient.

Primary metrics: cumulative logical input plus output tokens per independently verified successful task; uncached input tokens per successful task; cost per verified successful task where available; independent success rate. Report cache reads/writes, reasoning, number of physical provider attempts, latency, subscription allowance and quality separately. Caching changes repeated computation/pricing; cached content still occupies context. Cache improvements alone are not logical token reductions. API-equivalent prices do not establish actual consumer subscription quota or billing.

Three separate evidence levels: static source findings; offline fixture/tokenizer evidence; authorized live measured provider observations and independently graded comparisons. The last is required for savings or competitiveness claims.

## REQUIREMENTS

| ID | Binding requirement | Tasks | Gate |
|---|---|---|---|
| R01 | Preserve owner, role, grant, account/model/epoch, cancellation, delivery, approval, effect, source, memory and recovery contracts. No authority from model text or cached data. | all | A01,A02 |
| R02 | Count actual physical provider attempts; distinguish raw, normalized, estimated and unknown usage. Never count unknown as zero or session totals as individual requests. | T02–T07,T09 | A03 |
| R03 | Keep model-visible reusable prefix stable; host-owned transport metadata remains available to receipt/recovery machinery. | T10–T12 | A04 |
| R04 | Token-aware context budget where proven; byte limits independent; output reserve; preserve protected context and complete call/result pairs. | T21–T23 | A05 |
| R05 | Selective admitted tool schemas; stable ordering; bounded discovery; no grants via tool visibility. | T15 | A06 |
| R06 | Focus model-visible results; preserve full authorized source, errors, IDs, revisions, citations, digests and recovery. | T13,T14,T16 | A07 |
| R07 | Reduce redundant reads, no-progress loops and unnecessary calls, never force premature completion or replay uncertain effects. | T16,T17 | A08 |
| R08 | Preserve essential safety, general UI, provenance and approval instructions; modularize only with quality parity. | T18,T24 | A09 |
| R09 | Structured transport pilot only on a documented supported provider/auth route; exactly one loop executes tools; retain text fallback. | T19,T20 | A10 |
| R10 | Count auxiliary/child actual spend and separate reservations; deterministic novelty and optional routing within approved budget. | T25–T27 | A11 |
| R11 | Preserve UI semantics, appearance, accessibility and interaction; reduce redundant serialized layout/data/state. | T28 | A12 |
| R12 | Frozen task suites, fair repeated paired runs, complete failures, held-out quality and uncertainty, independently verified outputs. | T08,T09,T29,T30 | A13–A15 |
| R13 | Small reviewed PRs; defaults unchanged pending gates; rollback and Windows installed qualification. | T01,T29,T30 | A01,A16 |
| R14 | No private chats, credentials, real account IDs, raw personal traces, local machine paths or hidden reasoning in published evidence. Synthetic/approved redacted fixtures only. | all | A02,A03 |
| R15 | Preserve all original M-series contracts, existing owners and accepted work; avoid duplicate implementations. | T01/all handoffs | A01 |

Out of scope: switching default model/reasoning level to win comparisons; weakening approval/verification; unrestricted code executor; credential extraction/private API reverse engineering; changing subscription access or rate limits; rewriting Hermes/Pi wholesale; replacing M04 result vault or M09 scheduler; deleting original heldout cases; unreviewed dependencies/donor code; unrelated UI redesign; runtime speed-only optimizations; bypassing CI. Existing behavior and flags remain default until scoped proof and authorized activation.

M04 fixed C04/D04 limits are **not editable by this plan**: 8 explicit references; 64 KiB combined preview; canonical raw preview first/last 8 KiB within 16 KiB, UTF-8 safe with exact omitted byte count; 1 MiB authorized range; max 4 concurrent admitted bounded reads. Proposed smaller model-facing views are separate projections, never changes to original limits/bytes/retention. M04 shadow/precompute stays independently gated. If any proposed optimization conflicts with a prior acceptance clause, stop that part as HOLD_CONTRACT_DECISION and document the exact clause; do not silently amend it. Numerical candidate settings below are proposed experimental configurations, not product defaults.

### Agent protocol

1. Read full issue, journal, current AGENTS and relevant linked plans/PRs. Refresh main, verify branch/PR/head/checks/active ownership before any edit. Use isolated worktree on current main; preserve other workers' work. If an implementation exists, verify it instead of rebuilding. Use issue #2865 as canonical ledger; related original issue retains its own scope. No blanket claims.
2. Post exact header "[worker-id] CLAIM | SCOPE=Txx | OWNER=worker-id | LEASE=120M" with role, plan revision and branch. Read it back and resolve overlaps by immutable comment timestamp then lowest comment ID. Never presume silence releases legacy claims; stop if scope is ambiguous or expired. Follow AGENTS for renewed leases, explicit scope and claim ID.
3. Only claim dependency-ready tasks. Own only listed files/seams. If work requires shared-path changes outside allocation, HOLD_OVERLAP and coordinate a serial join; do not reformat adjacent code. New paths must be registered in scripts/public-source-files.json source and runtime only if packaged. Contract additions include readers/writers and versioned compatibility; preserve licenses/source-lock for upstream changes. Use one concern per PR; coordinator may split a listed task into exact nonoverlapping subtasks before claims. No force pushes.
4. Red/green focused test first, then applicable broader checks. Post AGENTS checkpoint at start/resume, every material milestone, before/after long checks and at most 20 minutes uninterrupted. Record full task matrix, exact scope/claim ID, plan rev, immutable base/head SHA, paths, branch, pushed/dirty state, PR/checks, decisions, commands and results, evidence, remaining gates and exact next owner/action. Read back. Final RELEASE OWNER=NONE, exact scope and original claim ID, even on failure/handoff. A PR merge is not acceptance; verify on current main. Preserve known failures.
5. Every live attempt requires an operator-supplied approved actual host/provider/model/account, scope, disposable fixture, max calls/input/output/cost or allowance, expiry, cancellation and authorization receipt. Missing authorization -> HOLD_LIVE_AUTHORIZATION; no live calls. No auto approvals, account borrowing, secret storage, unsupported endpoint, extra model call for measurement or inferred usage. Offline fixture work can continue independently. Unknown toolchain/environment -> HOLD_TOOLCHAIN/HOLD_PLATFORM; report evidence honestly.

## REPO_MAP

Verified at audited SHA. Prefix for exact source links: https://github.com/skytuhua-org/Gen-V1/tree/a8ea26007d4ab5bbf9d94ac0026e24263c064398 . Refresh and inspect actual files before edits.

| Area | Existing paths and findings |
|---|---|
| Production | apps/server/hermes-service.ts, host.ts, integration-host.ts compose Hermes, host flags and integration tool extensions. |
| Hermes | packages/runtime-hermes/index.ts, worker.py, broker.ts, acp-server.ts, context.ts, context_capture.py, context-budget.ts. Broker accepts prompt string, mints fresh runtime/thread/input IDs, starts modelOnly with sessionPath:null, disposes per inference; 16 MiB prompt/32 MiB wire guards. Context ledger BYTE_ONLY and normalized token/output reserve unknown. |
| Retained upstream | third-party/hermes-agent/upstream/agent/acp_client.py (_format_messages_as_prompt, _create_chat_completion), acp_openai_bridge.py, context_compressor.py, prompt_caching.py; flatten roles/tools into transcript and extract textual tool calls. Do not patch retained upstream without provenance procedure. |
| Pi | packages/runtime-pi/input-envelope.ts, delivery.ts, worker.ts, events.ts, session.ts, index.ts, tool-definitions.ts, presentation-policy.ts. encodeInput prepends fresh ownership IDs; messageInputIds/extractInputIds preserve durable receipts; event normalizer emits session stats input/output but not cache fields from that path. Pi SDK pinned 1.4.0. |
| Official | packages/runtime-official/index.ts, claude.ts, gemini.ts, gemini-headless.ts, cursor.ts, cursor-worker.ts, manifest.ts, acp.ts, mcp.ts; shared encodeInput, manifest submitted UUID/observed receipt. Individual driver capability unproven until inspected. |
| M11 | packages/contracts/model-request.ts, index.ts RuntimeUsage; packages/runtime/request-metrics.ts, request-scheduler.ts, request-capabilities.ts, model-only.ts, index.ts. ModelRequestObservationV1 raw nullable counts, provider convention not normalized; RequestBudget.reconcile currently adds missing as zero in arithmetic. This cannot be represented as measured spend. |
| M04 | packages/contracts/request-context.ts; packages/core/context-compiler.ts (pure metadata, not request constructor), host-context-projection.ts, request-custody.ts, context-progressive-tools.ts, context-tool-discovery.ts, context-relevance-host.ts, context-relevance.ts, service.ts. Five deferred names: repository_map/status/log, database_inspect, pdf_inspect. Both context.compilerV1/tools.deferredV1 required; default false but runtime overrides unknown. |
| Results and compaction | packages/core/context-results.ts, context-result-custody.ts, context-result-lineage.ts, context-result-tool.ts, service-context-results.ts, context-compaction.ts, native-compaction-protection.ts, compaction-model-requests.ts; packages/runtime-hermes/compaction_protection.py. Existing canonical result vault and protected native CAS/archive; relevance observer is advisory. |
| Repo / prompts | packages/core/approved-project-context.ts, instruction-manifest.ts, repository-map-host.ts, packages/workspace/repo-map.ts, packages/runtime/project-context.ts, packages/core/planning-tools.ts, service.ts, packages/runtime-pi/presentation-policy.ts (~11,100 chars prior inspection), tool-definitions.ts. PLAN_RUNTIME_GUIDANCE appears in tool description and user guidance; instruction injection max 64 KiB. |
| Memory / auxiliary | packages/core/task-memory.ts (4 KiB), memory-retrieval.ts (4 KiB lexical recall), project-memory-host.ts, project-memory.ts, memory-extraction.ts, memory-consolidation.ts, learning-context.ts, learning.ts, composer-prediction.ts; packages/runtime/model-only.ts, runtime-hermes/settings.ts. Defaults: learning true, interval 10, curator true, predictions false. Possible background cost is not proof of actual spend. |
| Child / batching | packages/core/agent-work.ts, agent-inbox.ts, planning.ts, planning-tools.ts; packages/runtime/request-scheduler.ts. Child settlement ledger adds reservation maximum to spent; do not present reservation as actual. M12 existing bounded program work, no unrestricted executor. |
| UI | packages/runtime-pi/tool-definitions.ts (ui_discover/inspect/present/create_widget), packages/core/discovery.ts, ui-admission.ts, widgets.ts, packages/ui-catalog/index.ts, apps/web/src/UsageDialog.tsx, ContextMeter.tsx, usage-presentation.ts; renderer/state/patch consumers discover from entrypoints. |
| Benchmarks | evals/{cases.ts,runner.ts,review.ts,README.md,project-memory-study.ts}; scripts/{research-baseline.ts,measure-context-efficiency.ts}; tests/baseline-*-v3.test.ts. Existing 12-case heldout-v1 frozen; byte/bundle script not inference cost; memory study explicitly unknown foreground attribution. |
| Toolchain | package.json Node >=24.10.0, pnpm 10.30.3; scripts/public-source-files.json; docs/implementation/v6/M04/requirements.json; docs/implementation/v3/M11-verification.json. |

### Existing work and dependency disposition

These scopes belong to their current owners. Read each complete issue, journal and linked PR before touching a shared seam. T01 refreshes state; do not reopen closed work merely to add new experimental requirements. Original acceptance remains independent.

| Canonical issue | Relation |
|---|---|
| [#2060](https://github.com/skytuhua-org/Gen-V1/issues/2060) / [#1031](https://github.com/skytuhua-org/Gen-V1/issues/1031) | #2060 open: M01 paired workload and complete accounting; reuse original fixtures/protocol; T08/T09 add distinct everyday and competitor suite, not replacement runner. |
| [#2050](https://github.com/skytuhua-org/Gen-V1/issues/2050) | Open M04 approved auxiliary shadow/precompute and live measurements; T21–T23 reuse qualified boundary, do not implement/activate its outstanding work here. |
| [#2055](https://github.com/skytuhua-org/Gen-V1/issues/2055), [#1024](https://github.com/skytuhua-org/Gen-V1/issues/1024), [#1025](https://github.com/skytuhua-org/Gen-V1/issues/1025), [#1027](https://github.com/skytuhua-org/Gen-V1/issues/1027), [#1028](https://github.com/skytuhua-org/Gen-V1/issues/1028), [#2014](https://github.com/skytuhua-org/Gen-V1/issues/2014) | M04 custody, preview and installed/chronology/qualification issues; preserve original 8+8 KiB and source-bound evidence. #2055/#1024/#1027 closed at planning; recheck all. |
| [#2044](https://github.com/skytuhua-org/Gen-V1/issues/2044) | Open M09 atomic child budgets; T26 integrates actual accounting beyond reservation; original repair stays in #2044. |
| [#576](https://github.com/skytuhua-org/Gen-V1/issues/576) | Open M10 review/idle fork budget and ownership; T25 counts admitted calls, no replacement fork/scheduler. |
| [#1020](https://github.com/skytuhua-org/Gen-V1/issues/1020) | M12 bounded tool-program/Python acceptance; T16 consumes approved read batching only, no M12 rewrite. |
| [#1957](https://github.com/skytuhua-org/Gen-V1/issues/1957), [#1061](https://github.com/skytuhua-org/Gen-V1/issues/1061) | History recovery/runtime coverage; historical PRs #1988, #1205/#1447. T03–T12/T19–T20 recheck current ownership and preserve fixes. |
| [#1811](https://github.com/skytuhua-org/Gen-V1/issues/1811), [#2212](https://github.com/skytuhua-org/Gen-V1/issues/2212) | Existing UI acceptance/renderer adoption; T28 model payload only, not a visual redesign. |
| [#1992](https://github.com/skytuhua-org/Gen-V1/issues/1992) | Historical M01–M10 audit register and original acceptance mapping; no blanket reimplementation. |

## DESIGN

### D1. Single owner and actual request boundary
Current production: host admission -> Hermes history/tool orchestration -> text ACP -> broker -> Pi/official modelOnly adapter -> provider -> text result -> Hermes parses proposals -> host authorizes/executes. Flattening and new IDs are confirmed source behavior. There is no proof of two model calls per decision or zero caching. A native schema also costs tokens. New adapter (if approved) executes only one model inference; return native text, tool proposals/IDs, reasoning continuity (where supported), usage to Hermes. No second agent loop or native tool execution. Keep text compatibility per supported provider; choose before dispatch. Never fallback/replay after paid/uncertain dispatch or effect; do not cross provider/model/account. Process reuse is a separate latency study.

### D2. Observation and normalization
Reuse strict ModelRequestObservationV1 and RequestMetrics. Proposed private versioned sidecar, linked to requestId; exact contract must be approved in T02. Required semantics:

```ts
type AttemptUsageEvidenceV1 = {
  version: 1;
  taskKey: string; requestId: string; attemptId: string;
  parentAttemptId: string | null;
  phase: 'foreground' | 'tool_discovery' | 'compaction' | 'memory' |
    'learning' | 'background' | 'child' | 'prediction' | 'retry' | 'unknown';
  dispatch: 'not_dispatched' | 'dispatched' | 'dispatch_uncertain';
  outcome: 'completed' | 'failed' | 'cancelled' | 'timeout' | 'unknown';
  source: 'provider_response' | 'sdk_per_request' | 'sdk_session_aggregate' |
    'tokenizer_estimate' | 'unavailable';
  raw: {input: number|null; output: number|null; cacheRead: number|null;
    cacheWrite: number|null; reasoning: number|null; reportedCost: number|null};
  convention: 'inclusive_cache_subset' | 'exclusive_cache_components' |
    'documented_other' | 'unknown';
  normalized: {logicalInput: number|null; uncachedInput: number|null;
    cacheReadInput: number|null; cacheWriteInput: number|null;
    totalOutput: number|null; reasoningSubset: number|null};
  cost: {reported: number|null; derived: number|null;
    pricingVersion: string|null; currency: string|null};
  measurementRef: string|null; usageComplete: boolean;
};
```

Include existing owner/model/provider/account/config/epoch binding privately. No prompts, raw response bodies, credentials or account IDs in exported evidence. OpenAI-style inclusive logical input=input, cacheRead subset, uncached=input-read if valid; Anthropic-style exclusive logical input=base input+cache read+cache creation if all known, uncached base separately, write separately; confirm exact SDK variant/version before mapping. Reasoning may be subset of output; count once. Preserve null and raw counters; invalid counters mark invalid/unknown, never clamp fabricated truth. Estimation only via labeled tokenizer/version and separate fields, never overwrite provider counts. Session total != physical attempt; delta only with same scope and proven monotonic semantics, exact preceding receipt and no reset; otherwise mark aggregate only. Account for all paid/uncertain failed, aborted and retried attempts. One broker request can contain multiple physical attempts; never double count broker aggregate. Late receipt updates same ID; aggregate known subtotal, unknown count, complete total nullable. Explicit dated pricing/derived cost separate from actual billed. No extra inference to count tokens. Keep private usage ledger bounded/persisted under approved retention, redacted export.

### D3. Stable prefix and durable receipts
Keep canonical envelope and original durable history/legacy markers used by messageInputIds/extractInputIds, input.processing and manifest recovery. Do not just delete markers or scan user text for fake metadata. Remove only authentic host transport metadata from provider-facing projection or map it out of band using documented API. Preserve prompt, necessary resource IDs, user literals and precedence; static instructions/tool ordering first and changing tail last where supported. No unsafe regex or history rewrite. Distinct scopes invalidate caches on owner, model, account, permission, config or instruction change. Measure actual provider-rendered prefix diff, cache hit/read/write and logical tokens, cold/warm, not just string bytes or new session ID. Do not share private cache data.

### D4. Result view, context budget, masking
Retain complete canonical raw result/history under existing owner/grant/expiry/digest custody. Model gets focused fields/ranges, IDs and omission metadata, authorized retrieval handle if actually available; explicit unavailable if not. Canonical M04 caps remain. Experimental per-result targets 512/1024/2048 tokens with real tokenizer; else explicit byte cap and unknown tokens. Do not remove needed error/approval/source/evidence/status/revision. Cache exact immutable read args and verified current revision only; revoke/invalidate on mutation/grant expiry. Use existing calculateNextContextBudget with inclusive observed input + unreported deltas + reserved output + calibrated safety margin; byte guard independent, unknown token path honest; don't compact when no next call. Deterministic recoverable masking of completed old read observations only, preserve protected latest/user intent, pending decisions/operations, source evidence, unresolved work, errors and complete tool-call/result pairs. Compare immutable source before apply, raw archive remains. Paid summary only with separate approval and break-even evaluation, M04 native protection/rollback.

### D5. Tool and instruction policy
Visibility is not authority. Keep mandatory/frequent DIRECT tools; rare admitted schemas DEFERRED; HIDDEN/SCRIPT_ONLY stay denied; per-request deterministic frozen snapshot. Existing next-request describe gate; native incremental references only where supported, measure cache change and lookup cost. Keep core security/approval/provenance/basic visual-assistance guidance always; modularize detailed UI/coding/planning/learning/database/delegation instructions by explicit mode/grant/task signal and allow escalation through admitted tools. No paid classification call per everyday request, no hidden model switch. Test entire clause matrix and full task outcomes.

### D6. Benchmark and release
Reuse M01/M11 evidence contracts, frozen original evals/runner and fixture semantics, but new independently versioned suite. Freeze prompts, fixtures, validators, seed order, model/config/flags, harness SHA, pricing/conventions and cache protocol. Separate development, screening and untouched final holdout. Each arm/repetition gets disposable equivalent fixture; block/randomize AB/BA, record cold/warm cache policy and actual hits, no unintended cross-task memory. External comparisons use same model/effort, external constraints and desired output, not forced identical internal tools. UI separately only where equivalent function. Quality independent of assistant completion claim, full failure denominator and uncertainty. No automatic release on synthetic win or one benchmark.

## EXECUTION_DAG

Each task owns only its named files/seams and scoped tests; shared edits are explicitly serial. O dependencies mean offline contract/fixture accepted and on main or reviewed retrievable handoff. A supported/unsupported disposition is valid for an adapter-specific feasibility dependency, but unsupported path stays blocked; never call unsupported a successful implementation. L = operator-approved live qualification gate. No L authorization does not stop independent offline work but prevents activation/claims. Claim exactly one ready task; small PR per concern. If a task needs >1 PR, coordinator defines distinct subscopes before edits.

| Task | Level | O dependencies | Deliverable/recipient |
|---|---|---|---|
| T01 | medium | none | refreshed inventory and source lock -> all |
| T02 | high | T01 | usage contract/fixtures -> T03–T08 |
| T03 | medium | T02 | Pi usage -> T07 |
| T04 | medium | T02 | Claude usage -> T07 |
| T05 | medium | T02 | Gemini usage -> T07 |
| T06 | medium | T02 | Cursor usage -> T07 |
| T07 | high | T03–T06 | task accounting -> T09,T21,T25,T26 |
| T08 | medium | T01,T02 | frozen suite and replay runner -> T09,T29 |
| T09 | medium | T07,T08 | baseline evidence/holds -> optimizers |
| T10 | high | T03,T07,T09 | Pi receipt/prefix -> T12 |
| T11 | medium | T04–T07,T09 | official receipt/prefix -> T12 |
| T12 | medium | T10,T11 | cache-prefix qualification -> T15,T19 |
| T13 | medium | T02,T09 | pure focused result projection -> T14 |
| T14 | high | T13,T07 | existing vault join -> T16,T22 |
| T15 | medium | T12,T14 | selective schema policy -> T16,T18 |
| T16 | medium | T14,T15 | scoped read batching/reuse -> T17 |
| T17 | medium | T16,T07 | no-progress diagnostics/candidate -> T27 |
| T18 | medium | T15,T17 | modular guidance -> T24,T28 |
| T19 | high | T12,T07 | native feasibility/proof -> T20 |
| T20 | high | T19,T18,T17 | single-provider pilot -> T29 |
| T21 | high | T07,T09,T17 | context budget -> T22 |
| T22 | high | T14,T21,T20 disposition | masking -> T23 |
| T23 | high | T22,T21 | cost-aware protected compaction -> T29 |
| T24 | medium | T18,T16 | scoped instructions/repo/resource views -> T27 |
| T25 | medium | T07,T09 | auxiliary novelty/cost -> T27 |
| T26 | medium | T07,#2044 reconciliation | child actual vs reservation -> T27 |
| T27 | high | T17,T18,T24,T25,T26,T23 | execution profiles -> T29 |
| T28 | medium | T09,T14,T18,T24 | UI semantics/payload candidate -> T29 |
| T29 | high | T12–T28 all dispositions | qualified integrated candidate/holds -> T30 |
| T30 | high | T29,T08 | independent external/installed/heldout report |

Shared-file exclusion: T07 is sole cross-adapter usage join after T03–06. T10/T11 own distinct adapter dirs, except shared input-envelope/model-only contract (T10 first; T11 read-only there). T14 service/tool delivery before T15 runtime snapshot; T17 after T16; T18 service/prompt join after T17; T20 runtime transport after T18/T17; T21 context ledger after T17 (no broker/index edits while T20 active). T22/T23 serial after T20 disposition. T24 after T18; T25/T26 independently use dedicated memory/child modules only, shared service wiring serial via T27 after T23/T24. T28 owns pure UI projection/test only; shared service/tool-definitions join serial after T27 or via coordinator. Manifest additive changes merge serially. If a listed path is under an external live lease, wait or use permitted read-only proof; no parallel writer.

### T01 — Source and ownership refresh (no production edits)
Inputs: exact main SHA, full issue/PR journals, AGENTS, CONTRIBUTING, package.json, source manifest, M04 requirements, M11 verification. Fetch current main; diff named paths vs audited SHA; record path/blob hashes, SDK lock versions, upstream pinned commit and actual fixture config/flags; unknown installed overrides stay UNKNOWN. Search open/recently merged PRs by every task/file; record current owners, leases and dependency receipts; re-route original work to canonical issue. Verify Node/pnpm and required Python/Windows tooling; no unauthorized downloads. Establish original source and fixture hashes; no model spend. Run git rev-parse HEAD, git status --short --branch, node --version, pnpm --version; pnpm exec vitest run tests/model-transport-v3.test.ts tests/usage-accounting-v3.test.ts tests/context-compiler-v3.test.ts tests/context-results-v3.test.ts --maxWorkers=1. Negative: missing auth -> manifest-only; missing toolchain -> HOLD; stale branch/overlap -> HOLD_OVERLAP. Deliver refreshed source lock and exact overlap/proof register to T02/T08; record actual run results separately.

### T02 — Pure usage contract and normalizers
Own proposed packages/contracts/token-efficiency.ts, packages/runtime/token-usage-normalization.ts, tests/token-usage-normalization.test.ts. Use D2 sidecar, strict versioned schema and owner-bound attempt identity, raw and normalized fields, nullability and coverage. Keep existing V1 observation meaning; additive contract with all consumers reviewed if needed. Pure provider-convention table from pinned SDK/docs; unsupported maps unknown. Upsert same owner+attempt id once, late updates amend, mismatched owner/regressive counts reject; sum known subtotal and incomplete count, preserve unknowns. Tests: inclusive input=1000/read=700 -> logical=1000/uncached=300; exclusive base=300/read=700/write=100 -> logical=1100; output=200/reasoning=80 subset -> total=200; null cache, impossible read>input, negative/fractional, resets, duplicate, error/cancel, unknown price/convention, tokenizer separate, cross-owner. Run pnpm exec vitest run tests/token-usage-normalization.test.ts tests/usage-accounting-v3.test.ts tests/model-transport-v3.test.ts --maxWorkers=1. Done: golden schema/fixtures and reducers accepted; T03–T08 receive exact interfaces. No native support from synthetic fixture.

### T03 — Pi per-attempt usage
Own packages/runtime-pi/events.ts, worker.ts (usage only), proposed pi-usage-evidence.ts/test. Inspect installed @earendil-works/pi-coding-agent 1.4.0 types/events and actual safe usage frames; do not invent SDK fields. Preserve old event/context meter; capture physical request/stream/retry/compaction receipts when exposed, attach owner/attempt/source; cumulative session totals only as aggregate unless exact monotonic cut proven. Cache read/write, cost, reasoning only if reported/documented. Preserve modelOnly tool-free, bounded prediction/extraction and teardown. No envelope change. Tests: pnpm exec vitest run tests/runtime-pi.test.ts tests/runtime-worker-settlement.test.ts tests/runtime-model-only.test.ts tests/current-pi-verification.test.ts tests/usage-accounting-v3.test.ts --maxWorkers=1 plus new fixture. Cases: cold/warm, missing fields, multiple chunks/end, retry/error, cancel before/after dispatch, stats reset, wrong owner, redaction. Done: source-bound capability/usage proof or HOLD_PI_USAGE_PER_ATTEMPT with exact absent API; hand off T07/T10.

### T04 — Claude adapter usage
Own packages/runtime-official/claude.ts and proposed tests/claude-usage-evidence.test.ts; other driver/index paths read-only. Inspect pinned @anthropic-ai/claude-agent-sdk 0.3.316 usage frames for base, cache_creation, cache_read, output and cost, per-call vs cumulative, tool/retry events. Bind receipts to true request/owner, preserve missing, no inferred capability. Do not change auth/session/native tool routing. Run pnpm exec vitest run tests/official-runtime-claude.test.ts tests/official-claude-stdio.test.ts tests/official-native-boundaries.test.ts tests/usage-accounting-v3.test.ts --maxWorkers=1 plus new fixture. Test exclusive accounting, actual zero, null, multi-event dedup, abort/error, owner mismatch, missing API. Done: proof or HOLD_CLAUDE_USAGE; T07.

### T05 — Gemini adapter usage
Own packages/runtime-official/gemini.ts, gemini-headless.ts and proposed tests/gemini-usage-evidence.test.ts. Inspect pinned @google/gemini-cli 0.66.0 actual headless/ACP frame semantics, including cached/reasoning and counters. Mark opaque/unsupported null; no use of context estimate as billed input. Bind each observed physical attempt, stale event rejected, preserve cancellation and tools. Run pnpm exec vitest run tests/official-runtime-acp.test.ts tests/official-runtime-headless.test.ts tests/official-history-ownership.test.ts tests/usage-accounting-v3.test.ts --maxWorkers=1 plus new fixture. Test cached/missing, retry, aggregate reset, duplicate, wrong owner, cancellation. Done: proof or HOLD_GEMINI_USAGE; T07.

### T06 — Cursor adapter usage
Own packages/runtime-official/cursor.ts, cursor-worker.ts, proposed tests/cursor-usage-evidence.test.ts. Inspect pinned @cursor/sdk 1.0.38 safe events and per-inference accounting; distinguish one SDK job vs actual provider attempts; unknown if opaque, no guessed call count. Preserve stop/teardown/modelOnly. Run pnpm exec vitest run tests/official-runtime-cursor-integration.test.ts tests/official-native-boundaries.test.ts tests/official-runtime-storage.test.ts tests/usage-accounting-v3.test.ts --maxWorkers=1 plus new fixture. Late event, repeated totals, missing price/cache, error/cancel, wrong account/model. Done: proof or HOLD_CURSOR_USAGE; T07.

### T07 — Join actual attempts into task ledger
Own packages/runtime/{request-metrics,request-capabilities,request-scheduler,index}.ts, packages/runtime-hermes/{broker,index}.ts usage seam, runtime-pi/index.ts and runtime-official/index.ts event join, service.ts usage projection only. T03–06 release first, coordinate #2060/#2044 shared seams. Add proposed tests/token-efficiency-accounting.test.ts. Link physical attempts to existing M11 observation IDs; broker aggregate not counted twice. Preserve start/dispatch/settlement/teardown fences. Private bounded task-phase evidence, redacted export, completeness/unknown counters. Distinguish reservations from actual and unknown: RequestBudget arithmetic missing-as-zero cannot certify spend; retain conservative approved reservation or deny optional work when hard limit cannot be proved. Missing child/aux lineage = incomplete; their producer tasks T25/T26 later. Existing UI usage meaning unchanged, optional reviewed versioned projection only. Test 1 broker -> 2 attempts + compaction, duplicate/late, dispatch uncertain, queued cancel vs paid cancel, background/child unknown, restart, timeout retains permit, cross-owner, budget exhausted. Run pnpm exec vitest run tests/model-transport-v3.test.ts tests/model-scheduling-v3.test.ts tests/hermes-broker.test.ts tests/hermes-runtime.test.ts tests/runtime-router.test.ts tests/usage-accounting-v3.test.ts tests/usage-summary-cost.test.ts tests/context-request-observation.test.ts --maxWorkers=1 plus new fixture. Done: exact accounted fixture and supported/unknown capability table, no false zero; T09/T21/T25/T26 get join API.

### T08 — Freeze new evaluation suite and manifest/replay
Own proposed evals/token-efficiency/{README.md,cases.ts,fixtures,runner.ts,report.ts}, tests/token-efficiency-evals.test.ts. Existing heldout-v1 and M01 runner unchanged; reuse interfaces and fixtures, coordinate #2060. Implement exact new manifest command: pnpm exec tsx evals/token-efficiency/runner.ts --out NEW_DIR --mode manifest. Refuse existing directory and any live call in manifest mode. Freeze SHA256 cases/checks/fixtures, seeds, arms, model/effort, flags, platform, budget authorization, harness commits and cache protocol. Development 5/category; screening 25/category (150): everyday, multi-turn constraints, repository investigation, coding/fix, UI create/update, long running tools/agents. New untouched final set sized using pilot variability; not tuned on screening/final. Include original M01 long sessions, 100/500-tool catalogs, oversized output, memory conflicts/revoke/forget, cancellation, concurrent edits, large UI history; multilingual/code/JSON/image when supported; delayed earlier evidence, tool confusion, exact revision and no-grant negatives. Everyday rubric factual/transformation; repo exact symbols/lines; coding frozen independent tests; UI semantic data/state/keyboard/accessibility/interactions and independent usefulness; long task final constraints. All synthetic or authorized disposable data. State machine MANIFEST_ONLY/SETUP_FAILED/PARTIAL/EXECUTED; per attempt NOT_RUN/SETUP_FAILED/FAILED/CANCELLED/TIMEOUT/SUCCESS_VERIFIED/UNVERIFIED; text completion != success. Live only after explicit authorization through supported host route, no auto approval; record failed attempts and atomic partial report, cancel owned active run. External driver interface version/command, same external fixtures, no auth secrets. Run pnpm exec vitest run tests/token-efficiency-evals.test.ts tests/eval-gates.test.ts tests/baseline-workloads-v3.test.ts tests/baseline-oversized-output-v3.test.ts tests/baseline-memory-conflict-v3.test.ts tests/baseline-cancellation-v3.test.ts tests/baseline-concurrent-edits-v3.test.ts --maxWorkers=1. Tests: manifest no network, output collision, source mismatch, missing pair, seed order, failure/timeouts, fabricated completion, incomplete usage, setup failure not score. Done: hashed suite/CLI docs and reproducible offline manifest; T09/T29 receive exact protocol.

### T09 — Baseline and bottleneck attribution (verification)
Use T07/T08 and scripts/measure-context-efficiency.ts/research-baseline.ts. No optimizer edits. Run manifest, synthetic request capture, supported tokenizer estimates; quantify first prompt overhead, schemas/result/history/memory/instructions, per-request segments, stable/volatile digests, model calls/retries and auxiliary breakdown only where measured. Record actual effective flags/model/account context and exact source/config. Live L: matched baseline pairs for each selected supported model, cold/warm blocks, all auxiliary spend; missing authorization -> HOLD_LIVE_AUTHORIZATION. Run pnpm exec vitest run tests/context-measurement.test.ts tests/context-efficiency.test.ts tests/native-context-projection.test.ts tests/hermes-broker.test.ts --maxWorkers=1. Negative changed fixture/model/flags, missing cost/cache/attempt, unsupported provider -> incomplete, not pass. Done: redacted source-bound baseline attribution, actual fractions only if observed, separate bytes/estimates/provider measurements and precise holds; give optimizers one independent control and target.
