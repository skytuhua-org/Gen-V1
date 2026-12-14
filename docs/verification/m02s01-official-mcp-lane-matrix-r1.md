# M02-S01 host tool lane matrix — official-loop MCP projection (family 4, revision r1)

## META

- Scope: per-entry positive/deny/cancel/history lane classification for the official-loop MCP projection inventoried in [m02s01-official-mcp-projection-inventory-r1.md](m02s01-official-mcp-projection-inventory-r1.md) (#3503, merged in PR #4528). The 16 capabilities domain entries flowing through the same projection are classified in the family-1 matrix; this document covers the **static non-domain entries** (UI/planning/singleton/skill/repository-map) and the **projection/authority layers themselves**.
- Base: `main@8f3e95796` (2026-12-13, post-#4528). Citations verified by reading the cited test body at this base unless explicitly noted as census-only.
- Worker: devin-win-155683, leased claim `3503-FAMILY-LANE-COVERAGE-MATRICES-F2-F4-F5` ([claim record](https://github.com/skytuhua-org/Gen-V1/issues/3503#issuecomment-7673339329)).
- Excluded by scope: native authority lanes, families 2/5, live execution.

## Lane vocabulary and status values

Identical to the family-1 matrix: **positive** / **deny** / **cancel** / **history**; statuses `EVIDENCED`, `NOT_FOUND_AFTER_REVIEW`, `N/A_WITH_RATIONALE`.

## Projection-layer lanes (apply to every projected entry)

| lane | status | citation |
| --- | --- | --- |
| positive: exact schema round-trip + host ctx custody | EVIDENCED | `tests/official-runtime-mcp.test.ts` "round trips raw nested JSON Schema and preserves exact host run context" — real MCP client over HTTP: inputSchema returned byte-exact, onTool invoked with exact args AND exact `{threadId,runId,epoch}` ctx (verified firsthand) |
| deny: missing/wrong bearer | EVIDENCED | same test — unauthenticated POST returns 401 before any tool handling (verified firsthand); bearer is per-run random 32 bytes with timingSafeEqual comparison (mcp.ts:15,24 — inventory r1) |
| deny: unknown/forbidden tool name | EVIDENCED | same test — `callTool({name:'Bash'})` rejects and onTool is never invoked a second time (verified firsthand); forbidden-name lists enforced at both layers (tool-definitions.ts:84-85, mcp.ts:17) |
| deny: duplicate/malformed registration | EVIDENCED | `tests/context-discovery-v3.test.ts` "rejects malformed object schemas and duplicate catalog identities at registration" |
| cancel: authority revocation mid-flight | EVIDENCED | `tests/official-runtime-mcp.test.ts` "revokes tool authority before teardown and suppresses an in-flight result" — in-flight call rejects with authority error, subsequent calls reject, handler ran exactly once (verified firsthand) |
| history: replay never executes | EVIDENCED | gemini.ts:260 replay lane constructs the projection with `tools: []` and an always-throwing onTool ("History replay cannot execute host tools.") — structural, verified in inventory r1; `tests/official-runtime-headless.test.ts` receipt-reconciliation family asserts settlement derives from native transcripts, not re-execution |
| history: same-epoch ownership fencing | EVIDENCED | `tests/official-authority-release.test.ts` — "keeps same-epoch ownership fenced after a non-settled startup failure"; "a late-finishing close never evicts the newer owner of the same thread"; "releases a fully settled authority so a later same-epoch start is admitted" |
| deny: model-only execution | EVIDENCED | `tests/composer-enhance-runtime.test.ts:16` — tool call in model-only configuration rejects `MODEL_ONLY_TOOL_DENIED` and onTool is never invoked (census-verified) |
| deny: deferred-discovery admission drift | EVIDENCED | `tests/context-discovery-v3.test.ts` "permits a described tool only after a fresh request snapshot and rechecks admission at call time"; "refuses additional deferred descriptions at the hard bound"; byte-cap lane in the same file |

## Per-entry lane matrix — static catalog entries

### UI_TOOLS (7 entries)

| entry | positive | deny | cancel | history |
| --- | --- | --- | --- | --- |
| `ui_discover` | EVIDENCED — `tests/context-discovery-v3.test.ts` admission/snapshot lanes exercise discovery through the real registry | EVIDENCED — projection-layer lanes; hard-bound refusal lanes in the same file | NOT_FOUND_AFTER_REVIEW — bounded synchronous reads | EVIDENCED — snapshot/recheck lanes are the custody record |
| `ui_inspect` | EVIDENCED — the projection round-trip test itself drives `ui_inspect` end-to-end with exact args/result (verified firsthand) | EVIDENCED — projection-layer deny lanes exercised on this very entry | EVIDENCED — revocation test uses `ui_inspect` (verified firsthand) | EVIDENCED — exact-ctx custody in round-trip |
| `ui_present` | EVIDENCED — census: `tests/agent-projection.test.ts`, `tests/artifact-restore.test.ts` exercise presentation composition | EVIDENCED — projection-layer lanes | NOT_FOUND_AFTER_REVIEW in this census (composition is revisioned, not cancellable) | EVIDENCED — artifact-restore family asserts restoration equivalence after reload |
| `ui_create_widget` | EVIDENCED — census: widget contract lanes in agent-projection/artifact tests | EVIDENCED — declared-contract admission is structural (inventory r1 §2) | NOT_FOUND_AFTER_REVIEW | NOT_FOUND_AFTER_REVIEW as a distinct lane beyond artifact custody |
| `ui_arrange` | EVIDENCED — census: arrangement lanes in artifact-restore family | EVIDENCED — projection-layer lanes | N/A_WITH_RATIONALE — placement mutation is synchronous | EVIDENCED — same restore family |
| `ui_request_input` | EVIDENCED — census: durable-request lanes across agent-projection tests | EVIDENCED — projection-layer lanes | NOT_FOUND_AFTER_REVIEW as a tool-level lane; request cancellation is a host lifecycle matter | EVIDENCED — durable by construction (inventory r1) |
| `ui_close` | EVIDENCED — census: archive lanes in artifact tests | EVIDENCED — projection-layer lanes | N/A | EVIDENCED — archive custody asserted in restore family |

### PLANNING_TOOLS (3 entries)

| entry | positive | deny | cancel | history |
| --- | --- | --- | --- | --- |
| `plan_update` | EVIDENCED — `tests/plan-service-lifecycle-integration.test.ts` (census) | EVIDENCED — host-owned lifecycle: malformed child evidence fails closed (`tests/planning.test.ts` "fails closed when stored child usage evidence is malformed") | EVIDENCED — "revokes delegated byte reads again after asynchronous delivery" (planning.test.ts) | EVIDENCED — "persists real delegate threads and deduplicated transcripts without settling the parent" |
| `task_delegate` | EVIDENCED — "marks auxiliary reader inputs with the planning-child tool profile"; "pins auxiliary readers to the parent account before asynchronous runtime creation" | EVIDENCED — "lets auxiliary readers load shared skills while denying library mutations" | EVIDENCED — byte-read revocation lane above | EVIDENCED — deduplicated transcript persistence above |
| `agent_progress` (planning) | EVIDENCED — progress reporting exercised in the delegate lanes | EVIDENCED — excluded from full profile (tool-definitions.ts:76, inventory r1) | N/A | N/A_WITH_RATIONALE — progress reports are advisory annotations |

### Singleton entries

| entry | positive | deny | cancel | history |
| --- | --- | --- | --- | --- |
| `task_finish` | EVIDENCED — census: `tests/agent-follow-up.test.ts`, `tests/agent-projection.test.ts` exercise completion requests | EVIDENCED — host-owned completion validation is structural | N/A_WITH_RATIONALE — completion is terminal | EVIDENCED — outcome/evidence custody asserted in agent-projection family |
| `verification_declare` | EVIDENCED — `tests/hermes-settings.test.ts` "tracks the verification workflow capability in Hermes host metadata" (census); `tests/current-pi-verification.test.ts` family | EVIDENCED — flag-gated admission (`verification.workflowV1`, tool-definitions.ts:72-73); flag-off hiding lane in family-1 matrix registry-wide rows | N/A | EVIDENCED — declaration records are completion requirements custody |
| `security_finding_record` | EVIDENCED — same flag-gated family | EVIDENCED — immutability structural; same flag gate | N/A | EVIDENCED — immutable-by-construction record |
| `operation_execute` | EVIDENCED — census: `tests/effect-recovery-v3.test.ts` family exercises operation execution | EVIDENCED — "execute preapproved prepared operation only" is structural (inventory r1); approval-binding lanes in family-1 registry rows | EVIDENCED — effect-recovery family covers interruption reconciliation | EVIDENCED — operation lifecycle custody in edit-preview/integration families (see M07-T04 evidence doc) |
| `task_memory` | EVIDENCED — census: `tests/context-relevance-host.test.ts` | EVIDENCED — bounded 12×768B/4KiB structural caps (inventory r1) | N/A | EVIDENCED — thread-bound notes custody |

### SKILL_TOOLS (4 entries)

| entry | positive | deny | cancel | history |
| --- | --- | --- | --- | --- |
| `skills_list` / `skill_view` | EVIDENCED — census: `tests/learning-service.test.ts`, context-discovery family | EVIDENCED — library mutation denial for auxiliary readers (planning.test.ts above) | N/A | N/A_WITH_RATIONALE — read-only metadata lanes |
| `skill_manage` | EVIDENCED — atomic batch lanes in learning-service family (census) | EVIDENCED — mutation denial lane above; protected-name enforcement in hermes-settings construction | NOT_FOUND_AFTER_REVIEW in this census | EVIDENCED — atomic batch semantics are the custody record |
| `session_search` | EVIDENCED — census: context-discovery-v3 | EVIDENCED — bounded-excerpt structural caps; renamed in Hermes projection (family-2 matrix) | N/A | N/A |

### REPOSITORY_MAP (1 entry)

| entry | positive | deny | cancel | history |
| --- | --- | --- | --- | --- |
| `repository_map` | EVIDENCED — `tests/context-discovery-v3.test.ts` "maps only granted source, reporting import edges and verified symbol lines"; "ranks the repository map by requested path, referenced symbols, then normalized path and symbol" | EVIDENCED — granted-source-only construction asserted inside the positive lane | N/A_WITH_RATIONALE — bounded synchronous computation | N/A_WITH_RATIONALE — derived read-only index |

## VALIDATION — census scope

Census at base above: per-entry `grep -l` across `tests/*.test.ts` for all 20 static entry names; firsthand reading of both `tests/official-runtime-mcp.test.ts` bodies, the deferred-discovery/planning test titles and key bodies in context-discovery-v3 and planning.test.ts; `MODEL_ONLY_TOOL_DENIED` verified by grep at composer-enhance-runtime.test.ts:16. Rows marked census have test-file-level evidence without line-verified body reading in this pass; rows marked verified firsthand were read in full. Thinnest spots: `ui_create_widget`/`ui_arrange`/`ui_close` carry group-level artifact-family citations rather than per-entry dedicated tests; `skill_manage` cancel lane not found; per-entry deny lanes beyond the projection-layer rows are largely structural rather than test-exercised.
