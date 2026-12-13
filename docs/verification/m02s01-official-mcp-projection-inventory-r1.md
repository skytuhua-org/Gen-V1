# M02S01 Family 4 — Official-Loop Host-Tool Projection Inventory (r1)

Worker: devin-win-155683 | Claim: 3503-FAMILY4-OFFICIAL-MCP-PROJECTION-ENUMERATION | Baseline: origin/main at branch creation (post-#4523, #4525 in queue)
Scope: enumerate every static host-tool entry that can flow into the official-loop MCP projection (`createHostMcp`) via the Pi catalog composition, plus the projection's own validation/authority layers. Dynamic program tools and the 16 capabilities domain entries are cross-referenced, not re-inventoried.

## 1. Composition pipeline (verified exact lines)

1. `packages/runtime-pi/worker.ts:73` — `createHostTools(await loadDomainTools(), executeHostTool, input.programTools, { verificationWorkflow, profile: toolProfile })` builds the catalog; `modelOnly` yields an empty catalog.
2. `packages/runtime-pi/tool-definitions.ts:56-63` — `loadDomainTools()` dynamically imports `packages/capabilities/index.ts` and returns `enabledDomainTools()` (flag-filtered) or raw `DOMAIN_TOOLS`.
3. `packages/runtime-pi/tool-definitions.ts:81` — full-profile metadata order: `[...UI_TOOLS, ...planningTools, TASK_FINISH, ...verificationTools, OPERATION_EXECUTE, TASK_MEMORY, ...SKILL_TOOLS, REPOSITORY_MAP, ...domain, ...selectProgramTools(programTools)]`.
4. `packages/runtime-pi/tool-definitions.ts:84-85` — Pi-side validation: snake-case regex `^[a-z][a-z0-9_]*$`, forbidden names `["bash","powershell","read","write","edit","find","grep","ls","codemode","tool_search"]`, duplicate rejection, object-type JSON schemas only (Zod instances rejected with `PI_TOOL_POLICY`).
5. `packages/runtime-official/index.ts:122` — `createHostMcp({ ... tools: tools.map(({name,description,parameters})) })` — strict name/description/parameters projection; the `modelOnly` guard throws `MODEL_ONLY_TOOL_DENIED` inside `onTool`.
6. `packages/runtime-official/mcp.ts:17` — projection-side validation: size equality (duplicate detection), same snake-case regex, `parameters.type==='object'`, forbidden names `['bash','read','write','edit','shell','tool_search']` (a **different, smaller** list than the Pi layer — notable but consistent since both run in series).
7. `packages/runtime-official/mcp.ts:15` — random per-run secret `Bearer ${randomBytes(32).toString('hex')}`; `mcp.ts:24` rejects wrong bearer via length-check + `timingSafeEqual` (401); `mcp.ts:21,25` — `assertAuthority`/`current()` revocation (403 after close or authority loss). Ledgered per `packages/core/tool-authority.ts:165` comment.
8. `packages/runtime-official/gemini.ts:260` — history-replay lane calls `createHostMcp` with `tools: []` and an always-throwing `onTool` (`'History replay cannot execute host tools.'`) — replay never executes.

## 2. Static catalog entries by source family

### UI_TOOLS — 7 entries (`tool-definitions.ts:32-40`)
| Entry | Line | Function |
|---|---|---|
| ui_discover | 33 | capability index query, details paging |
| ui_inspect | 34 | bounded thread metadata reads (artifact/request/operation/data) |
| ui_present | 35 | compose/evolve interactive task object (spec or patches) |
| ui_create_widget | 36 | versioned Worker-DOM widget with declared contracts |
| ui_arrange | 37 | artifact inline/expanded placement |
| ui_request_input | 38 | durable decision request with optional presentation |
| ui_close | 39 | archive artifact |

### PLANNING_TOOLS — 3 entries (`packages/core/planning-tools.ts:14-18`)
| Entry | Line | Function |
|---|---|---|
| plan_update | 15 | multi-step plan publish/maintain, host-owned lifecycle |
| task_delegate | 16 | 1–3 parallel read-only Pi readers, bounded investigations |
| agent_progress | 17 | auxiliary-reader progress report (excluded from full profile per `tool-definitions.ts:76`) |

### Singleton entries (`tool-definitions.ts`)
| Entry | Line | Function |
|---|---|---|
| task_finish | 41 | host completion request with outcome/evidence |
| verification_declare | 43 | completion requirements declaration; **flag-gated** `verification.workflowV1` (line 72-73) |
| security_finding_record | 44 | immutable structured security finding; same flag gate |
| operation_execute | 45 | execute preapproved prepared operation only |
| task_memory | 46 | bounded thread notes (12×768B, 4 KiB total) |

### SKILL_TOOLS — 4 entries (`tool-definitions.ts:49-54`)
| Entry | Line | Function |
|---|---|---|
| skills_list | 50 | skill library metadata search |
| skill_view | 51 | skill body/supporting-file read |
| skill_manage | 52 | atomic skill create/patch/file operations batch |
| session_search | 53 | bounded excerpts of past app conversations |

### REPOSITORY_MAP — 1 entry (`packages/core/repository-map-tool.ts:10-12`)
| Entry | Line | Function |
|---|---|---|
| repository_map | 11 | map ≤8 named granted files to import edges/export lines |

### Domain entries — 16 (family 1)
Cross-reference: `docs/verification/m02s01-host-tool-inventory-r1.md` (merged #4523) and lane matrix `m02s01-host-tool-lane-matrix-r1.md` (#4525). These flow in via `loadDomainTools()` → `enabledDomainTools()` — the same flag filter (`workspace.dependencyCheckV1` for `dependency_check_read`) applies here.

### Program tools — dynamic
`selectProgramTools` (`packages/core/tool-program-tools.ts:32`) filters per-workspace program tool definitions supplied in `input.programTools`. Unbounded count, workspace-defined; enumeration belongs to the program-tool family claim, not this slice.

## 3. Profile projections (`tool-definitions.ts:68-81`)

| Profile | Catalog |
|---|---|
| `full` (or omitted) | complete composition of line 81; `agent_progress` filtered out (line 76) |
| `planning_child` | only `PLANNING_CHILD_TOOL_NAMES` (line 65): agent_progress, task_finish, skills_list, skill_view, repository_files, repository_search, repository_read, repository_status, repository_diff, repository_log, text_import, knowledge_publish — 12 entries |
| `side` | `SIDE_TASK_FINISH` only (line 42 — task_finish variant that never finishes the parent) |

## 4. Static count

Full-profile static entries: 7 + 3 + 5 + 4 + 1 = **20 static non-domain entries** + 16 domain + dynamic program tools. Flag-gated within static: verification_declare, security_finding_record (both `verification.workflowV1`).

## 5. Trust-boundary observations (evidence, not audit verdicts)

1. **Two-layer validation**: Pi layer (line 84) and projection layer (`mcp.ts:17`) independently reject dangerous/duplicate/malformed names; forbidden-name lists differ slightly but overlap on the critical entries.
2. **No Zod leakage**: line 85 rejects Zod instances (`_def`/`parse` detection) — PLANNING_TOOLS use `z.toJSONSchema` conversion (`planning-tools.ts:15-17`), keeping the boundary clean.
3. **Replay isolation**: gemini.ts:260 replay lane can never execute (empty tools + throwing onTool).
4. **modelOnly**: `worker.ts:73` zeroes the catalog entirely; `index.ts:122` additionally throws inside onTool as defense-in-depth.
5. **Bearer/authority**: per-run random secret + timing-safe compare + revocation check on every call (mcp.ts:21-25).

## 6. Honest residuals

- Program-tool dynamic surface NOT enumerated here (separate family claim needed).
- The cursor-mcp gate family (`createCursorMcpGate`, upstream 403 filtering) is a distinct surface not covered here.
- Behavioral lane evidence (positive/deny/cancel per entry) for these 20 entries belongs to the family-4 lane-matrix follow-up, not this enumeration slice.
