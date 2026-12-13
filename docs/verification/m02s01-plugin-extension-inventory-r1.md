# M02S01 Family 5 — Isolated-Plugin Extension Surface Inventory (r1)

Worker: devin-win-155683 | Claim: 3503-FAMILY5-PLUGIN-EXTENSION-ENUMERATION | Baseline: origin/main post-#4525
Scope: enumerate the isolated-plugin extension host-tool surface. **Key structural finding: this family has no fixed registry of entries** — tools are declared per-plugin by manifest; what admits evidence-matrix lanes is the host's admission/registration/revocation machinery itself.

## 1. No fixed registry — manifest-declared entries

`packages/contracts/plugin-worker.ts:102-139` — `PluginManifestV2.toolSchemas` (line 134) carries each plugin's own tool declarations. `packages/plugins/isolated-host.ts:102` — `declaredOperations` unions manifest tool names with lifecycle operation names; nothing is enumerated at host build time. Consequently the family-1-style per-entry matrix cannot apply here: entries are unbounded and installation-dependent. The matrix target for this family is the admission/lane machinery (below).

## 2. Admission gate layers (`isolated-host.ts`)

`admission()` (isolated-host.ts:128-140 region) — every layer must pass, fail-closed with recorded hold:

| Layer | Hold code | Evidence |
|---|---|---|
| feature flag `plugins.isolatedV1` off | ACTIVATION_DISABLED | host.ts:183 wiring, isolated-host.ts:130 |
| backend approval lapsed (currentness) | APPROVAL_LAPSED — fenced harder when cleanup UNKNOWN | isolated-host.ts:131 |
| zero or ambiguous backend identity | HOLD_BACKEND_SELECTION — never resolves ambiguity, never falls back | isolated-host.ts:132-133 region |
| no current-platform PASS proof | HOLD_PLATFORM_PROOF | isolated-host.ts:134 region |
| no launcher bound to backend's confined launch | HOLD_BACKEND_LAUNCH_BINDING — dev/test transport never a production binding | isolated-host.ts:135-138 |

## 3. Lease-per-generation registration

isolated-host.ts:211 — activation registers `lease.registrations` pairing each advertised manifest tool (`{kind:'tool',id}`) plus the `catalog-frame` UI contribution when `ui.contribute` is declared. **Revoking the lease revokes every tool and UI contribution at once** (class comment, isolated-host.ts:104-109). Generations increment per plugin (`nextGeneration`); a generation whose stop was never confirmed stays UNKNOWN and fences the namespace (class comment). `backendRevocation` tracks CONFIRMED/UNKNOWN (field declaration region).

## 4. Production wiring (`apps/server/host.ts:182-203`)

1. `enabled:()=>capabilityEnabled('plugins.isolatedV1')` — host.ts:183.
2. Launcher construction: `createSpawnWorkerLauncher` exists but the comment at host.ts:187-189 states production activation uses only backend-bound confined transport — windows-appcontainer-v1 approval-bound binding or proven Docker lane; **the direct-spawn launcher is never reached in production** (host.ts:192-193: 'there is no fallback to the generic backend launcher, direct spawn or Docker').
3. `productionLauncher` binding at host.ts:193 — appcontainer backend gets only its approval-bound launcher; other backends get `createBackendWorkerLauncher` confined entry.
4. Live revocation: `appContainerFence.onLapse` → `reportAppContainerRevocation` (host.ts:197, 281) — backend terminates owned launches, isolated lane revokes leases, no fallback backend selected.
5. Startup registration (host.ts:198-202): with the flag on, each indexed plugin package is digest-admitted (`admitIsolatedPackage`) before `isolated.register`; ineligible/invalid declarations stay trusted-only (caught, never registered).

## 5. OSV advisory surface

`packages/plugins/osv-advisory.ts` exists as a plugin-family advisory screening module — its activation lane is owned by issue #2059 scope per backlog claims; enumerated here only as a member of the family surface, not re-inventoried.

## 6. Family 3 (planning children) — cross-reference note

Family 3 requires no separate enumeration document: the planning-child catalog is fully enumerated inside `m02s01-official-mcp-projection-inventory-r1.md` §3 (planning_child profile, exact 12-entry PLANNING_CHILD_TOOL_NAMES membership) and the Hermes-side child exposure inside `m02s01-hermes-host-tool-inventory-r1.md` §4 (PLAN_READ/RESEARCH_READ roles, agent_progress/agent_result wiring). Lane evidence for those entries belongs to each family's matrix follow-up.

## 7. Trust-boundary observations (evidence, not audit verdicts)

1. **Fail-closed at every layer**: five independent admission holds, none self-resolving.
2. **No production fallback**: direct-spawn transport exists in code but is documented unreachable in production wiring.
3. **Revocation atomicity**: one lease revocation removes all of a generation's tools + UI contributions simultaneously.
4. **Digest-gated registration**: startup registration requires digest admission before register; invalid declarations never reach the registry.
5. **Fencing on uncertainty**: UNKNOWN stop/cleanup states fence rather than optimistically re-admit.

## 8. Honest residuals

- Per-plugin entries cannot be enumerated in the abstract; installed-plugin inventories are deployment facts, not source facts.
- Lane evidence (positive/deny/cancel/history) for the admission machinery belongs to the family-5 lane-matrix follow-up.
- `frame-protocol.ts`, `frontend.ts`, `lifecycle.ts`, `installation.ts` carry the UI-contribution and lifecycle mechanics — control-flow surfaces for the matrix slice, not additional tool entries.
