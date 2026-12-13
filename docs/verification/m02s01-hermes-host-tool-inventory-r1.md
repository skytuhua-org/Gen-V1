# M02S01 Family 2 — Hermes-Runtime Host-Tool Surface Inventory (r1)

Worker: devin-win-155683 | Claim: 3503-FAMILY2-HERMES-HOST-TOOL-ENUMERATION | Baseline: origin/main post-#4525
Scope: enumerate every host-tool entry the Hermes runtime can expose to its agent, across both surfaces: (A) the direct-lane main-conversation catalog and (B) agent-work child roles. Citations verified exact against current source.

## 1. Two distinct exposure surfaces

Hermes does NOT expose one flat catalog. Settings construction (`packages/runtime-hermes/settings.ts`) decides per-run which subset reaches the model:

- **Surface A — direct lanes**: the main conversation with lane classifiers narrowing the catalog by inferred task shape.
- **Surface B — agent-work children**: bounded child runs with role allowlists (`packages/core/agent-work-authority.ts`).

`packages/runtime-hermes/index.ts:370` — when `captured.hostTools` is absent, the fallback catalog is built metadata-only with an always-throwing executor (`HERMES_TOOL_DENIED` — 'Metadata cannot execute a host tool.').

## 2. Base catalog construction (Surface A)

`settings.ts:847-848` (line numbers at enumeration base):
1. `createHostTools(await loadDomainTools(), <deny-all executor>, [], {profile})` — same composition as the Pi/official catalog (family 4), minus program tools (empty array passed).
2. `.filter(tool => !['skills_list','skill_view','skill_manage'].includes(tool.name))` — the three skill-management entries are EXCLUDED from the Hermes base catalog.
3. `session_search` is **renamed** to `harness_session_search` in the exposed metadata (settings.ts:848).
4. Read-only determination (~settings.ts:846): `thread.mode==='plan'` OR `thread.sideParentId` OR active child `work` OR profile `planning_child`/`side` — read-only runs then receive `skillPolicy.allowWrites:false` and `integrations` emptied (`index.ts:230`).

## 3. Lane classifiers and per-lane subsets (Surface A)

Lane classifiers (all in settings.ts): `scopedCodingLane` (535), `projectCodingLane` (686), `readOnlyRepositoryLane` (712), `plainAnswerEveryday` (751). Exactly one direct lane can hold per run (858-861); lane naming emitted at 889.

| Lane | Tools exposed (after transforms) | Evidence lines |
|---|---|---|
| `plain` | **none** — direct answer, no host tools | 876 (`[]` fallback) |
| `readonly-repository` | `repository_files`, `repository_search`, `repository_read` — reduced to search+read when inventory complete, **zero** when complete snapshot primed | 868 |
| `scoped-coding` | `repository_read` + `file_replace_prepare`; when coding evidence pre-primed: `file_replace_prepare` only | 873 |
| `project-coding` | `repository_files`, `repository_search`, `repository_read`, `file_replace_prepare`, `file_patch_prepare`, `repository_test_prepare` — 6 entries | 875 |
| (no lane) | full filtered base catalog via `hostTools` fallback | 847-848 |

### Transform layers applied to lane tools
- `directLaneTool` (settings.ts:269): strips `$schema`; strengthens required-keys per entry — `path`+`changeSummary` for the two write-prepare tools, `path` for repository_read, `query` for repository_search, `testFile` for repository_test_prepare.
- `implicitSoleProjectTool` (settings.ts:236): drops `resourceId` from properties/required (sole-project implicit binding); under host hash custody (project lane) additionally drops `expectedSha256` from the write-prepare pair; applies compact DIRECT_TOOL_DESCRIPTIONS wording (settings.ts:230-235 area).

## 4. Agent-work child roles (Surface B)

Role allowlists in `packages/core/agent-work-authority.ts`:

| Role | Tool set | Lines |
|---|---|---|
| `PLAN_READ`, `RESEARCH_READ` | READ_TOOLS — 10 entries: repository_files, repository_search, repository_read, repository_status, repository_diff, repository_log, text_import, knowledge_publish, skills_list, skill_view | 19, 25-26 |
| `QA` | QA_TOOLS — verification.run, verification.observe, context.read (dot-name effect entries, not catalog tools) | 20, 27 |
| `CODE_WORKTREE` | WORKTREE_TOOLS — worktree.read/write/git + snake variants worktree_read/write/git | 21, 28 |

`agentWorkToolNames` (35-37) prepends `agent_result` + `agent_progress` to every role's metadata surface. Admission authority: parent grants ∩ role policy ∩ worktree binding (`agent-work.ts:83` comment, 141 `admittedAgentWorkAuthority`); CODE_WORKTREE additionally requires exact parent approval (`agent-work-authority.ts:93`) and a managed-worktree profile proof (94-95); QA requires a verification capability proof (97-99). Unknown roles throw `AGENT_TOOL_DENIED` (31).

### Child exposure wiring (settings.ts:850-856)
- `allowed = new Set(agentWorkToolNames(work.role))` gates child metadata (850).
- CODE_WORKTREE children additionally receive MANAGED_WORKTREE_TOOLS (settings.ts:221-226, consumed 853): `worktree_read` (confined backend-mediated read), `worktree_write` (confined write, ≤1 MiB), `worktree_git` — **explicitly unsupported by design**: 'calling it returns an explicit unsupported error rather than falling back to host Git' (223).
- Every child also gets `agent_progress` (854) and `agent_result` (855) with the output contract schema embedded via `embedSchema`.

## 5. Trust-boundary observations (evidence, not audit verdicts)

1. **Catalog minimization by lane inference**: the model sees only the entries its inferred task shape needs — plain-answer tasks see zero tools; read-only tasks see no write preparation entries.
2. **Confined backend mediation**: CODE_WORKTREE write authority is mediated through the proven confined backend with no sibling/parent path addressable (worktree_write description, 222), and git execution is deliberately unavailable rather than fallible.
3. **Deny-by-default fallback**: the metadata fallback path can never execute (index.ts:370).
4. **Approval-chained write roles**: CODE_WORKTREE admission requires exact parent approval plus worktree proof; absent either, `APPROVAL_REQUIRED`/`ROLE_UNAVAILABLE` before any exposure.
5. **Rename boundary**: session_search → harness_session_search rename means cross-surface name collisions cannot occur for the harness-memory entry.

## 6. Honest residuals

- Lane classifier internals (the regex/heuristic task-shape inference in settings.ts:260-330+) are enumerated only at entry-point level; the decision logic itself is control-flow, not additional tool entries.
- Broker admission lanes (`broker.ts`) and ACP stream custody belong to the lane-matrix evidence follow-up, not this enumeration slice.
- Program tools: excluded by construction in Hermes (empty array at settings.ts:847) — notable contrast with the Pi/official catalog.
- Integration/ponytail surfaces (`integrations` config) are out of this slice's scope.
