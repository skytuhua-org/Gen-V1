# Gen and Maritime: E01 Recovery and Central Control Implementation Plan

> **For agentic workers:** Use `superpowers:executing-plans` to implement this plan task by task. Do not start implementation from this planning request. Use checkbox steps to track actual evidence, and obtain the required code/security reviews for implementation changes.

**Goal:** Make the existing subscription-backed E01 manager work, and add an explicit central-control path through which a subscription-backed manager in Gen operates existing Maritime machines.

**Architecture:** Keep the private Company plug-in and the existing Company control Store authoritative. Preserve remote E01 execution and add central Gen execution as separate, explicitly selected modes. Both use the existing owner task/progress/result flow; neither silently retries a task through the other mode.

**Tech stack:** Existing TypeScript/Node Gen runtime and Company plug-in, Python Company control, SQLite Store, Maritime command/file REST interfaces. No new dependencies are planned.

**Spec:** [Agreed direction and design](#agreed-direction-and-design) in this document. This is a proposed implementation plan for review, not approval to deploy, start a model, or mutate account state.

## Agreed direction and design

The user selected the first two previously described options and excluded model API access because of its price.

- **Remote E01:** The subscription-backed manager runs on the existing E01 machine. Finish the already merged recovery/preload deployment and prove one real report.
- **Central Gen:** The manager runs locally through Gen's supported subscription runtime. Maritime machines execute approved commands and provide files; they do not each need a model account for this path.
- **Cost distinction:** The Maritime management API controls machines. Calling it does not mean using a paid model API. Existing Maritime infrastructure charges and subscription limits still apply.
- **Order:** Give E01 one bounded recovery/deployment/sign-in cycle. Then implement central control. If E01 encounters a new blocker, preserve its state and continue the independent central work; do not let E01 debugging postpone both paths indefinitely.
- **First central release:** One manager run and one remote command at a time; status, bounded project-file reads, and an owner-approved command on one existing, reconciled machine. Expand to another existing machine only after that works.
- **Coexistence:** Execution mode is selected before admission, displayed in the current Company task view, and persisted with the existing task record. Switching affects new tasks only. An unresolved task remains in its original mode.
- **Scope:** Preserve existing UI and communication design. No new fleet orchestrator, secondary operational ledger, automatic failover, model proxy, machine provisioning, broad shell access, publication, or mass employee activation.

## Baseline checked on 2026-11-10

- The latest coordinator stopping point is November 7: recovery and launcher changes merged; replacement deployment prepared but uninstalled; no subsequent account recovery, login, or report completed.
- Inspected private checkout: `D:/GenCompanyWorktrees/e01-native-admission`, clean at `de541ec65584626a047e7951b857f52ef56207df`. Reconcile with the actual integration branch and current private remote before execution; do not treat this checkout as perpetually current.
- Merged changes include SDK preload (#106), recovered-sign-in proof (#107), one continuation authorization (#108), exact failed-login retirement (#109), and matching launcher pin (#110).
- The existing Company manager runtime admits only `status_scoped`, `read_assignment`, and `read_artifact`. Its three-tool allowlist and read-only guarantees must remain intact.
- `launchCompanyManagerHost` already requires trusted host authority, an explicit account resolver, a native runtime factory, and an exact Company runtime data directory. The default entry provides no producer and remains unavailable.
- The owner task service already persists requests/progress in the Company Store and accepts injected dispatch/cancel/availability functions. Reuse this seam.
- E01's current live process, installed bytes, account rows, machine inventory and provider limits were not probed in this planning turn.

## Global constraints

- Use existing subscription authentication only. Reject paid model API, Maritime LLM proxy, or other metered-model fallback, including ambient credentials.
- Keep both repositories private. Keep provider keys and subscription credentials out of the renderer, model context, logs, packages and source control.
- Central mode must qualify an actual local Company-owned subscription session through supported Gen interfaces. Do not copy E01 auth files, borrow personal conversation state, or label a central command as E01 native execution.
- Keep Company Store, Policy, Budget, WorkPlan/WorkOrder and task identity authoritative. Account/profile isolation and unknown financial holds survive mode changes.
- Use existing machines and existing authorized spending/awake/concurrency limits. No new machines, resources, paid model budget or wider network policy are implied by this plan.
- Lost command-submission responses become uncertain. Reconcile by retained execution identity; if none was returned, hold for inspection. Do not resubmit automatically.
- Provider cancellation acknowledgement, timeout, an absent client, or a closed Gen window is not proof that a remote command exited.
- Preserve concurrent edits. Operational steps do not need new PRs unless source changes; implementation changes get focused PRs, review, checks and merge through real gates.

## Review focus

1. A lost submit response must not run the command twice after reconnect or restart.
2. Switching mode, project or machine must not retarget an in-flight operation or accept a stale result.
3. Cancellation or local app exit must not release a reservation while remote execution is unsettled.
4. File paths, symlinks, command arguments and outputs must not escape approved project scope or reveal secrets.
5. An unavailable subscription or unsupported local Company runtime must fail visibly without paid fallback or relaxed native admission.

## Task 1: Finish the existing E01 recovery and first report

**Files to reuse, not redesign:** `control/src/company/e01_account_recovery.py`, `e01_deployment.py`, `e01_deployment_operator.py`, `native_signin_session.py`; `control/tools/e01-root-supervisor.py`; `plugin/apps/server/company-e01-main.ts`.

**Checks:** `control/tests/test_e01_account_recovery.py`, `test_e01_root_launcher.py`, `test_e01_deployment_operator.py`, `test_native_signin_session.py`; `plugin/tests/plugin-e01-native-guard.test.ts`.

**Consumes:** Existing sealed deployment, exact recovery authorization/history and merged fixes. **Produces:** One observed real E01 report or one precise retained blocker.

- [ ] Reconcile the current process identity, installed launcher/runtime/bundle hashes and account/Store state. Verify the prepared artifact against committed source, not a historical filename. Do not assume a historical PID is still valid.
- [ ] Recheck the existing focused tests using the locked project environments. Report local checks separately from hosted CI and live acceptance.
- [ ] Verify a protected backup and the exact recovery scope. Reuse the approved retirement transaction; preserve original attempt/login history, profile and unresolved spending. Never clear blockers with ad hoc SQL.
- [ ] Deploy the matching sealed bytes to the existing E01 machine using the current guarded operator and verify installed hashes. Preserve the original runtime and state for recovery.
- [ ] Apply the exact recovery once, reconcile its durable receipt, and open one subscription sign-in through Gen's existing browser handoff. Do not replay sign-in after an uncertain response.
- [ ] Submit the existing read-only assignment/company-status report. Show actual progress and evidence in the current conversation.
- [ ] Verify normal SDK/account/process shutdown. Close/reopen Gen and confirm the same report is recovered without another dispatch. Confirm the temporary connector/network policy is restored.
- [ ] If a new failure occurs, retain its exact stage, execution identity, account/financial state and receipt. Stop repeated attempts; proceed to Task 2 independently.

**Acceptance:** Genuine subscription authentication, a model-produced read-only report from E01, visible progress/result, restart without duplicate execution, and observed normal shutdown. A ready banner or merged PR does not pass this task.

## Task 2: Qualify a local subscription-backed Company manager

**Existing files:** `plugin/apps/server/company-manager-host.ts`; `plugin/packages/company-manager/gen-host.ts`, `runtime.ts`, `contracts.ts`; public Gen account/runtime interfaces consumed by those modules. **Proposed private composition:** `plugin/apps/server/company-central-host.ts` and `plugin/tests/company-central-host.test.ts`.

**Consumes:** Actual supported Gen subscription runtime, Company host authority and an admitted owner task. **Produces:** A private central-host composition with one Company account/runtime owner and explicit cleanup. Return actual progress/report data through the existing owner-task result contract; do not turn a proposal-only `propose()` result into a claimed completed report.

- [ ] Confirm the installed Gen version, supported exported interfaces, local account ownership and current subscription availability. Sign in normally to an isolated Company profile if needed; never copy credential files or assume browser login authenticates the runtime.
- [ ] Write failing cases for missing host authority, wrong profile/project/account, unsupported Gen version, inherited paid-provider configuration, and unconfirmed shutdown. Assert no model/tool dispatch in each denied case.
- [ ] Compose the existing supported model-only subscription runtime in the private Company host. Reuse existing account leases and journal ownership. The current read-only manager runtime stays restricted; do not make its allowlist configurable to smuggle in machine tools.
- [ ] Prove one bounded local Company report with existing read-only tools, then normal cancel/dispose. Confirm the same profile cannot have competing owners.
- [ ] If the installed public interface cannot support this composition, identify the smallest public runtime change and its exact tests before coding it. Do not fork the auth engine or substitute synthetic admission.

**Acceptance:** A real Company-scoped local subscription report with no model API key/proxy, no personal-state access, and demonstrated account/runtime cleanup. Existing subscription caps still govern availability.

## Task 3: Add bounded machine tools behind Company control

**Existing files:** `control/src/company/owner_task_service.py`, `policy.py`, `budget.py`, `store.py`, `bootstrap_staging.py`, `command_identity.py`; existing WorkPlan/WorkOrder and artifact interfaces. **Proposed files:** `control/src/company/central_machine_tools.py`, `control/tests/test_central_machine_tools.py`.

**Interface decisions:** Trusted host injects the existing bounded provider transport and Company authorization context. Expose `machine_status`, `read_project_file`, and `run_approved_command` to central mode only. The command tool takes an approved command reference, not model-supplied shell text; the server resolves exact machine, argv, working directory, timeout and output bound from the approved task.

- [ ] Revalidate current Maritime exec/file/status/reconciliation routes and actual machine types. Agent Boxes and desktop Computers have different interfaces. Start with one existing reconciled Agent Box outside an unsettled E01 runtime/profile.
- [ ] Write failing tests for foreign project/machine, expired approval, modified command/arguments, traversal/symlink escape, oversized output, redirects, missing credential and missing infrastructure budget. Assert zero provider calls after denial.
- [ ] Add status and bounded project-file reads using server-owned machine/path selection. Return provenance and timestamps; treat file/output text as untrusted data, not instructions.
- [ ] Add one approved command through the existing task/approval/reservation flow. Retain submission intent before the provider call and execution identity afterward, using the existing Store/task record. Keep the provider credential host-side.
- [ ] Add tests for response loss both with and without an execution ID; reconnect must reconcile or hold and never submit twice.
- [ ] Add tests for cancel acknowledgement without proven exit and Gen shutdown during a command. Keep the task uncertain and reservations held until genuine reconciliation.
- [ ] Prove the tool's denied and success cases locally, then one authorized non-destructive remote command. Do not call Maritime chat/model endpoints or provision a resource.

**Acceptance:** Scoped real machine evidence and one approved command; no credential leakage, duplicate execution, arbitrary-shell exposure, or account/native-authority bypass.

## Task 4: Connect both modes to the existing Company task flow

**Files:** `control/src/company/owner_task_service.py`, `control/tests/test_owner_task_service.py`; `plugin/packages/company-contracts/owner-task.ts`; `plugin/apps/server/company-central-host.ts`; proposed `plugin/packages/company-manager/central-runtime.ts` and `plugin/tests/company-central-runtime.test.ts`; existing private host/client task integration; `plugin/src/workspaces/company/CompanyWorkspace.tsx` and its existing task presentation/controller where necessary. Verify current owning files before edits.

**Consumes:** Existing E01 dispatch, qualified local host and central tools. **Produces:** One task/progress/result interface with explicit, retained execution mode.

- [ ] Write failing cases for changing mode during an active/uncertain task, changing machine/project after approval, late results from the former selection, and replay after app restart.
- [ ] Bind `remote-e01` or `central-gen` in trusted task admission and persist it in the existing task record. Legacy records retain remote-E01 meaning; never rewrite historical evidence or upgrade old permissions.
- [ ] Supply the appropriate dispatch/cancel/availability composition through the existing owner task seam. Central mode uses its separate central tool contract; preserve the original three-tool read-only manager tests.
- [ ] Bind the qualified local subscription engine to a fixed central-mode tool set: the existing three Company read tools plus the three bounded machine tools. Route tool results back into that actual run and emit its genuine report through the owner-task contract. Reuse supported Gen runtime/account primitives; add no generic arbitrary-tool setting or second auth implementation.
- [ ] Add the smallest mode control/status to existing Company UI primitives. Display where the manager runs and the targeted machine. A mode change is explicit and only available when no conflicting unsettled work owns the task/account/machine.
- [ ] Stream actual local-manager and remote-command events into the existing conversation/history. Label central results accurately; do not attribute them to an independently running remote employee.
- [ ] Run contract, host/client and UI regression checks, including keyboard/focus behavior and restart recovery. Use code/security review before merging the focused changes.

**Acceptance:** Both paths remain usable; mode is visible, survives restart and cannot cause automatic cross-mode retries or stale-result replacement.

## Task 5: Prove the useful workflow and stop expanding scope

- [ ] Run the E01 first-report acceptance if Task 1 is unblocked; otherwise state its remaining blocker separately.
- [ ] In central mode, ask Gen for status/evidence from one allowed existing machine, read a project file, and execute one owner-approved non-destructive command. Confirm captured exit state and output.
- [ ] Close/reopen Gen during an accepted command and recover that same operation without replay. Prove cancellation/reconciliation separately.
- [ ] Add a second existing reconciled machine under the same policy, still with one command at a time. Refuse unselected/foreign machines.
- [ ] Keep remote E01 and central mode independently disableable in trusted host configuration. Disabling prevents new dispatch; it does not abandon active remote work or erase holds. Drain/reconcile before replacing installed bytes or restoring backups.
- [ ] After central acceptance, return to any retained E01 blocker with a specific diagnosis and fix. Reconcile current process/account state before another attempt; do not repeat the failed sequence unchanged.

**Central release acceptance:** Central Gen has completed the real two-machine workflow within existing subscription/infrastructure limits, independently of E01's recovery status.

**Overall done:** E01 has genuinely completed its first report and shutdown/reopen acceptance, and central mode passes its own acceptance. A remaining E01 blocker means the combined objective is incomplete, even if central control is usable. Do not claim that all employees are independently activated. Additional employee rollout is a later decision.

## Verification and delivery

- Python, from the private `control/` checkout: `uv run pytest tests/test_e01_account_recovery.py tests/test_e01_root_launcher.py tests/test_e01_deployment_operator.py tests/test_native_signin_session.py`; add the central/owner-task tests when created. Run Ruff on changed owned files.
- TypeScript, from the private `plugin/` checkout: `pnpm test` and `pnpm build` with its installed locked toolchain and required explicit Gen root. Confirm any focused invocations against `scripts/test.mjs`; do not assume a script forwards CLI filters.
- Require local regression evidence and independent code/security review for new runtime/tool code. If hosted CI cannot start because of billing, report that gate accurately rather than calling CI green or raising the spend limit.
- Keep fixture, source, installed, live model, actual remote execution and user UI acceptance evidence separate. Attach exact source/artifact identifiers to live results.
- Planning created this document only. No code changes, deployments, account recovery, sign-in, provider calls, model runs, new machines, PRs or commits were performed for this plan.

## Primary references

- [Maritime command execution and reconciliation](https://maritime.sh/docs/api)
- [Maritime Agent Boxes, command and file interfaces](https://maritime.sh/docs/persistent-sandboxes)
- [Latest recorded coordinator stopping point](t3-thread://v2/17662262-856e-45f7-98fb-56c92cacfa8f/6625208a-5265-4cbd-9f33-38b2b1428807)
