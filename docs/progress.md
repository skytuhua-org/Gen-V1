# Implementation ledger

## Current 0.6.5

The root `package.json` is version `0.6.5`; [CHANGELOG.md](../CHANGELOG.md#065--2026-12-05) identifies it as a published unsigned prerelease (published 2026-12-05), not a stable installer. The current host reads saved conversations, thread notes and workspace checkpoints. Retired feature records remain in existing profiles.

The active `SETTINGS_SECTIONS` registry in `apps/web/src/Settings.tsx` contains **12 sections**, not the historical 21-section inventory. Chat width defaults to Wide (760px), with Comfortable (680px) and Full available width also selectable. Inline signing pairs stack below 620px available width.

`GENERATED_APPS_ENABLED = true` in `packages/core/widgets.ts`. It controls generated-app discovery, the `ui_create_widget` creation gate and the artifact mount endpoint. Generated apps are **preview**: this label is the PM default pending owner confirmation. The 0.6.0 changelog records the earlier actual-host acceptance; it does not establish acceptance of every later revision or the broader quality pilot.

The sections below preserve historical checkpoint results, not current-main verification counts or availability. Current usage and limits are in [the visual workspace guide](visual-workspace.md) and [public release notes](public/release-notes.md).

## Implementation, acceptance and activation

The table lists remaining implementations and their activation defaults. The linked historical receipts cover the versions and scenarios named in each row. Full milestone acceptance is still open.

Flag sources: [capability-flags.ts](../packages/core/capability-flags.ts) constructs every registered key as false; [host-flags.ts](../packages/core/host-flags.ts) declares the separate M03 keys false and enables them only for explicit host environment values. M01 has no product activation flag.

| Milestone | Built | Verified | Turned on |
| --- | --- | --- | --- |
| M01 — Evidence baseline and evaluation laboratory | Owner code present: `packages/contracts/implementation-evidence.ts`, `scripts/research-baseline.ts`, `scripts/select-regression-tests.ts` | **Not verified** — [v3 receipt](implementation/v3/M01-verification.json): credential-lease platform phase BLOCKED; live eval MANIFEST_ONLY, full baselines have failures | N/A — no product capability flag |
| M02 — One authority and recoverable execution ledger | Owner code present: `packages/core/tool-authority.ts`, `packages/core/tool-effects.ts`, `packages/core/effect-recovery.ts` | **Partial, supported installed scenarios verified** — [v3 receipt](implementation/v3/M02-verification.json): core authority/ledger/recovery, static validation, full Windows merge-queue shards/browser, installed packaging and combined default-off retention, enabled project-memory opt-in and flag-free identity PASS at `6235e656195849b065967f820ec9391720e779ed` ([installed job](https://github.com/skytuhua-org/Gen-V1/actions/runs/46394104305/job/141763602915)); this historical receipt does not establish native M02 authority coverage or current-main acceptance; not universal all-tool coverage — Hermes/plugin internals stay COVERAGE_GAP and direct network/delegated calls without approval vehicles remain denied/unclaimed | Off — `audit.effectsV1`, `security.authorityV1` |
| M03 — Project trust, secrets and tested confinement | Owner code present: `packages/core/project-trust.ts`, `packages/core/secret-references.ts`, `packages/core/execution-policy.ts` | **Not verified** — [v3 receipt](implementation/v3/M03-verification.json): PARTIAL; installed approved backend, Windows platform proof and independent security review open | Off — `security.projectTrustV1`, `security.secretRefsV1`, `security.executionProfilesV1` (host-flags) |
| M04 — Context compiler, progressive tools and compaction | Owner code present: `packages/core/context-compiler.ts`, `packages/core/context-progressive-tools.ts`, `packages/core/context-compaction.ts` | **Not verified** — [v3 receipt](implementation/v3/M04-verification.json): inspector phase BLOCKED, platform gates FAIL; native/auxiliary phase passes do not complete the milestone | Off — `context.compilerV1`, `tools.deferredV1`, `context.lossAwareCompactionV1`, `context.precomputeExperimentV1` |
| M08 — Managed workspaces and checkpoints | Owner code present: `packages/workspace/edit-journal.ts`, `packages/workspace/checkpoints.ts` | **Not verified** — [v3 receipt](implementation/v3/M08-verification.json): regression/dependency gates BLOCKED; native build and browser parity incomplete | Off — `workspace.provenanceV1`, `workspace.checkpointsV1`, `workspace.restoreV1`, `workspace.manualEditV1` |
| M11 — Model transport, foreground latency and budgets | Owner code present: `packages/runtime/request-metrics.ts`, `packages/runtime/request-scheduler.ts` | **Not verified** — [v3 receipt](implementation/v3/M11-verification.json): live paired benchmark, public streaming, pooling and full platform gates BLOCKED; approved profile mapping absent | Off — `models.requestMetricsV1`, `models.publicStreamingV1` |
| M16 — Consented browser and desktop actions | Foundation/UI present: `packages/core/browser-consent.ts`, `packages/core/desktop-control.ts`, `apps/web/src/ControlConsentPanel.tsx`; no approved live driver | **Not verified** — [v6 handoff](implementation/v6/M16/handoff.md), [v3 receipt](implementation/v3/M16-verification.json): `HOLD_DRIVER_SPECIFICATION`, `HOLD_PLATFORM_PROOF`; live stages NOT_RUN | Off — `control.consentedBrowserV1`, `control.selectedDesktopV1`; no live control available |

These milestones do not establish shipped L-series controlled learning: automatic skill drafting/updates, work orders, model qualification and demonstration capture are not claimed as shipped. Provider acceptance is separate: only the owned OpenAI route has historical **Verified** live evidence; all other connection providers are **Preview-unverified**, as scoped in [the provider table](public/release-notes.md#provider-acceptance).

## Historical checkpoints

Dated v0.5.x previews, frontend rebuild, signing milestone and verification warm-ups moved to [docs/archive/progress-history.md](archive/progress-history.md).

## Generated-app boundary

`GENERATED_APPS_ENABLED` is true in current source; the earlier disabled checkpoint descriptions above are historical. Generated apps are preview (PM default pending owner confirmation). The controller fetches the fixed IIFE without credentials or redirects, then the receiver creates an opaque data worker inheriting its CSP. The fetched asset's HTTP CSP is defense in depth. Host-owned packages/widgets/theme.ts base classes and tokens are discoverable. No generated host JavaScript or hard memory quota is claimed; trusted PDF workers are a separate path.

ChatGPT subscription login succeeded and the user selected GPT-6.1 Sol. Credentials remain in application-owned Pi storage and are never printed. No API billing fallback is enabled.

Development uses Vite 5173, host 4317 and widget origin localhost:4318. Restart the owned host after core changes; the frontend is watched. Transient development session IDs are not part of this contract.
