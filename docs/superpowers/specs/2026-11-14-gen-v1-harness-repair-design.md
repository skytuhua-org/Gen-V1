# Gen V1 Full Harness Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. If parallel work is explicitly assigned, use `superpowers:subagent-driven-development` with the ownership boundaries below. Steps use checkbox syntax for tracking.

**Goal:** Repair the 18 reported issues and all confirmed related defects found by the mandatory retained-surface and shared-consumer audit.

**Architecture:** Reuse canonical split views, the existing single mounting plane, shared composer ownership, durable commands, shared controls, and existing provider runtimes. Add only local placement metadata and the small missing contracts named by the tasks. Preserve stored user data and legacy readers while retiring exclusive feature execution and UI.

**Tech Stack:** React 19, TypeScript, Vite, Node >=24.10.0, pnpm 10.30.3, SQLite, Electron on Windows, Vitest and Playwright. The repository manifest is the version authority at execution time.

**Spec:** The design-reference sections in this same file, beginning at [Goal and authority](#goal-and-authority), the original 18-item ledger, and the screenshot manifest. This file is deliberately the single handoff entry point.

Date: 2026-11-14. Status: expanded execution handoff; **planning only, no application changes made**. Passing previous baseline tests is not evidence that any repair task below is complete.

## Global Constraints

- Fix all 18 reported requirements and every confirmed same-class defect recorded by T15/T16. The task is larger than matching the original screenshots.
- Keep Workspace, All Agents, Company, and shared conversation/task/tool capabilities. Retire the four named dedicated workspaces, not every function whose name contains `review` or `research`.
- Use in-app floating chats and directional splits. No new native desktop-window feature, floating synchronization service, dependency, or second transcript/draft store.
- Preserve user records, canonical IDs, account/project bindings, pending/uncertain sends, widget inputs, journal state, working-copy authority, and unknown stored preference fields.
- Keep 14px as the default/minimum agent transcript size and honor larger user text preferences and zoom. Compactness comes from layout and controls. Resize by changing real bounds; preserve intentional canvas zoom and signature/DPI calibration.
- One canonical view body stays mounted through float/dock/rejoin. One shared composer owner controls a thread's draft, Send, retry and Stop.
- Source-backed statuses keep labels/icons. Fixed semantic colors must remain independent of custom project/interface accents.
- First obtain a RED reproduction of a behavioral defect, then change its shared owner, then prove GREEN and check its callers. Presence/absence assertions are sufficient for requested removals.
- Run synthetic fixture checks with no production API proxy or paid inference. Native/live/visual gates are separate and remain open when unexecuted.
- Keep supplied screenshots, private profile facts and raw execution evidence local. Stage only reviewed owned files for a product PR; public source publication does not implicitly include this private handoff bundle.
- Every implemented task receives independent code review; auth/IPC/account-use changes also receive security review. Fix findings before integration. Keep each delivery a coherent PR.

## Review Focus

These five risks must have explicit tests in the named tasks; they are not optional reviewer suggestions.

1. Main/floating focus versus selected owner, including a pending Send and Stop: T01/T02/T08/T16.
2. Reload or failure between local placement persistence and durable split acknowledgment: T01/T02/T03.
3. Late auth/catalog/settings outcomes after provider, account, dialog or workspace changes: T06/T07/T08/T09.
4. Nested collapse/virtualization while preserving draft, DOM, journal and reading state: T10/T11/T12/T13.
5. Legacy retired presets/profiles and installed plugin contributions during startup, restore and packaging: T05/T17.

## Start Here: Execution Rules

1. Read Global Constraints, Review Focus, T00, and the active task. Consult the design-reference sections and screenshots when that task names them. Do not repeatedly reload the whole document.
2. The current user request authorizes expanding this plan only. A subsequent instruction to execute this handoff authorizes ordinary code/test/branch work within its scope; do not invent a new permission checkpoint for each reversible task.
3. Complete T00 before product edits. Work through the dependency order below. Research/fixtures can run in parallel with explicit file ownership; only the integration owner edits the listed hotspots.
4. At a task boundary record the exact HEAD, changed files, RED/GREEN commands and results, issue IDs, review state and next task in the evidence ledger. If context is compacted, resume from that record rather than restarting.
5. When a newly found defect is related to this scope, assign it an `AUD-xx` ID and a concrete repair task. Reproduce and fix it; do not discard it because it was absent from the original 18.
6. When a candidate is disproved or intentional, record the caller, test and reason. A search hit is not automatically a bug. An unexplained candidate is not closed.
7. On unexpected setup failures, distinguish missing build artifacts/dependencies/browser binaries from product RED. Read the repository script and repair setup before drawing product conclusions. Preserve safety guards; never weaken them to make a check run.
8. If an actual blocking input is missing, continue independent tasks and keep the affected requirement open. T12 explains the exact saved-artifact gate. T04 explains the currently unreproduced native sidebar failure.

### Task dependency and ownership map

| Task | Deliverable / issue IDs | Depends on | Owner |
| --- | --- | --- | --- |
| T00 | Baseline, control/consumer inventories, evidence ledger | none | integration owner |
| T01 | Main-pane identity and safe local placement record | T00 | integration owner |
| T02 | Independent full chat, empty main, shared Stop | T01 | integration owner |
| T03 | Real docking, resize, interruption cleanup | T02 | integration owner; FloatingWindow leaf may be separate |
| T04 | Minimal shell/surface controls, scrollbar, sidebar | T03 | integration owner |
| T05 | Retire exclusive workspaces with compatibility | T00; integrate after T04 | integration owner |
| T06 | One settings/search registry and actionable results | T00 | settings owner; hotspot edits coordinated |
| T07 | Every-setting effect proof, appearance concurrency | T06 | settings owner |
| T08 | Host-lived sign-in ownership/recovery and IPC | T00 | auth owner; hotspot edits coordinated |
| T09 | Provider detail, scoped readiness/catalog effects | T06/T08 | auth owner |
| T10 | Four-column agents and matching virtualization | T02 | agents owner |
| T11 | Real disclosure shrinkage and one artifact entrance | T00 | generated-content owner |
| T12 | Remove automatic footer generation; safe legacy rule | T11; saved artifact captured | generated-content owner |
| T13 | Compact plan, explicit disclosure choices | T11 | plan owner |
| T14 | Consistent semantic status treatment | token contract fixed at T00; integrate after T04/T10/T13 | semantic-style owner |
| T15 | Every retained surface and visible control audited | inventories at T00; repair tasks integrated | integration owner |
| T16 | Every shared consumer and async/gesture failure audited | T15 and relevant repair tasks | integration owner |
| T17 | Full integration/native checks, review and handoff | T01–T16 | integration owner |

Hotspots: `App.tsx`, `WorkspaceHost.tsx`, `WorkspaceControls.tsx`, `packages/contracts/workspace.ts`, `packages/core/workspace-layout.ts`, `scripts/browser-suites.ts`, `scripts/public-source.ts`. One owner integrates these. A leaf submits a concrete patch/request to that owner instead of editing concurrently. Workers must be told they share the codebase and may not revert other work.

### Original requirement to task crosswalk

| Requirement | Required owning tasks (plus T15/T16/T17 acceptance) |
| --- | --- |
| R01 scrollbar | T04 |
| R02 independent detached chat | T01, T02 |
| R03 grip and real directional splits | T03 |
| R04 resize reflow | T03 |
| R05 remove Layouts/Panels menus | T04, T05 |
| R06 compact surface bar/launcher | T04 |
| R07 remove drawer X | T04 |
| R08 remove switch-layout control | T03, T04 |
| R09 restrained real docking preview | T03 |
| R10 organized functional settings | T06, T07 |
| R11 compact four-card agents grid | T10 |
| R12 retire four workspaces | T05 |
| R13 shrink collapsed containers | T11 |
| R14 remove automatic topic footers | T12 |
| R15 sidebar expand | T04 |
| R16 compact usable plan | T13 |
| R17 semantic colors | T14 |
| R18 subscription connection UX | T08, T09 |

### Mandatory additional-defect ledger

The following are source-supported candidates discovered during the expanded planning audit. **None was runtime-reproduced in this second planning pass.** They must get RED tests or a documented disproof before closure.

| ID | Source and failure condition | Required assertion / owner |
| --- | --- | --- |
| AUD-01 | `WorkspacePanel.tsx:18-22`: shared ResizeHandle lacks pointer/button ownership and interruption cleanup. Start resizing, blur or send another pointer. | No later resize/command; no stuck root class; secondary/right-button pointers ignored. T03. |
| AUD-02 | `WorkspaceSplitLayout.tsx:54-56,85-96`: split gesture cancel omits blur and capture release. | Blur/Escape/capture loss clear preview/capture and prevent commit. T03. |
| AUD-03 | `FloatingWindow.tsx:151-155`: generic floating move/resize has no lostpointercapture teardown. | Releasing actual capture ends interaction; later moves do nothing. T03. |
| AUD-04 | `WorkspaceSplitLayout.tsx:72`: edge hint appears before minimum-size fit validation. | An impossible edge split has no eligible preview and emits no command; center remains usable. T03. |
| AUD-05 | `App.tsx:675,946`: embedded transcript/global Stop bypasses supplied sharedComposers. | All Stop entry points use the same owner and fence pending submission. T02. |
| AUD-06 | `WorkspaceHost.tsx:207-213`, `App.tsx:668`: hosted embedded chat skips handlers; host omits panel/Stop bindings. | Configured shortcut affects the focused intended owner exactly once; other chats stay unchanged. T04/T07. |
| AUD-07 | `Connections.tsx:36-40`, `runtime-pi/index.ts:180-184`: sign-out does not invalidate cached models. | Signed-out target's stale catalog disappears; unrelated/pinned owners remain intact. T09. |
| AUD-08 | `AppearanceSettings.tsx:27,66`: full stale draft overwrites untouched externally updated fields. | External density update survives a later Chat-size-only Apply; edited fields survive refresh. T07. |
| AUD-09 | `AppearanceSettings.tsx:62-70`: project-color validation error is inside a different filtered-out fieldset. | Project-color error is visible/announced beside its control during search; invalid input sends no command. T07. |
| AUD-10 | `Artifact.tsx:75-76`: duplicate useArtifactEntrance calls can animate before readiness and again afterward. | Held restoration has no entrance; release causes one intended body entrance with consistent phase. T11. |
| AUD-11 | `plan-timeline/TimelineRows.tsx:171-177`: descendant lanes render outside the parent's detail region. | Collapsing an agent hides its nested detail subtree and shrinks the outer lane; reopening preserves children. T13. |
| AUD-12 | `agents-workspace/AgentsWorkspace.tsx:35-37`: lifetime project Map retains removed options. | Authoritative removal of unreferenced project X removes its filter option; still-referenced projects remain. T10. |
| AUD-13 | `AgentsWorkspace.tsx:33,39-48`: local filter text may diverge from external controller scope. | First establish a real controller-replacement/setScope caller. If reachable, UI and applied scope agree without resetting edits; otherwise record why unreachable. T10/T16. |
| AUD-14 | `task-interface.tsx:96`: cancelled operation is mapped to error/red. | Cancelled/stopped is neutral with its real label; actual failures remain red. T14. |

Additional verification trap: `scripts/capture-ui/helpers.ts` intentionally requires Linux directory descriptors. `pnpm capture:ui` cannot provide Windows-native evidence on this machine. Use existing Playwright `testInfo.attach`/owned outputs and native capture facilities for Windows; preserve the secure capture helper rather than removing its platform guard.

## Task T00: Baseline and exhaustive inventories

**Files:** read repository instructions, package scripts, `scripts/browser-suites.ts`, `scripts/public-source.ts`, `scripts/capture-ui/screen-map.ts`; create execution evidence under ignored `.harness-repair-evidence/`. Do not create product scaffolding.

- [ ] Run `git rev-parse HEAD`, `git status --short`, `git branch --show-current`, `node --version`, and `pnpm --version`. Record output. If HEAD differs from the reference baseline, revalidate named seams and line numbers before edits; preserve concurrent changes and the two older untracked plans.
- [ ] Use an owned isolated branch/checkout for implementation, following host worktree facilities when isolation is needed. Parallel workers do not change the shared checkout's branch. Do not create top-level threads as a substitute for subagents.
- [ ] Create `requirements.md` with rows `R01`–`R18`, `AUD-01`–`AUD-14`, and later discoveries. Columns: current status, reproducer/test, expected/actual, owner task, exact HEAD, RED receipt, GREEN receipt, browser/native/live/visual evidence, review and open gate. Initial statuses come from this file and are not reset to “fixed”.
- [ ] Create `surfaces.md` by enumerating retained reachable surfaces and their navigation/registration sources, including hidden contextual launchers and browser/desktop differences. T15 supplies the required minimum inventory. Every source entry must have a disposition.
- [ ] Create `controls.md` for every visible Settings control/action, every retained top-level command, and each surface's primary controls. Fields: accessible locator, platform, actual handler/command, consumer, success effect, failure/retry, test and status. Derive Settings entries from the actual registry plus child forms; upstream inventory membership is insufficient.
- [ ] Create `consumers.md` for the shared primitives listed in T16. Use `rg` for imports/callers and CSS triggers. Record every caller and meaningful variant, not only the first few matches.
- [ ] Keep fixture/API interception isolated. Prefer the existing named browser runner, which sets `GEN_E2E=1`. A missed intercept must not reach the real host on 4317. Record any required fixture additions as test changes, not production fixes.
- [ ] Re-run only relevant baseline checks needed to reproduce the active task. Preserve the previous 57-test result as historical baseline evidence; do not present it as this execution's GREEN.

**Exit:** all original IDs and audit candidates are registered, every retained surface has an owner, and setup is sufficient for the first failing test. No “all working” statement yet.

## Task T01: Define main selection and local placement precisely

**Create:** `apps/web/src/conversation-placement.ts`, `tests/conversation-placement.test.ts`. **Modify:** `scripts/public-source.ts` only to admit this reviewed UI source if required by its exact allowlist. Keep this helper pure; no new server contract.

**Existing interfaces to reuse:** `SplitWorkspaceLayout` from `packages/contracts/split-workspace.ts`, `SurfaceRef` from `packages/contracts/workspace.ts`, `sameSplitWorkspaceView` and `splitPaneIds` from `packages/core/split-workspace-layout.ts`, `ChatRect`/`ChatViewport` and clamping from `packages/ui-shell/chat-layout.ts`.

**New local-record contract:** version `1`, `workspaceId`, independent `mainPaneId`, explicit `mainSelection` (`{kind:'empty'}`, `{kind:'new'}`, or `{kind:'thread',threadId}`), and `floating` entries keyed by canonical view ID containing the captured full `SurfaceRef` and real rectangle. Empty means released main with no composer; new means the existing fresh-conversation composer before a thread exists. Store no messages, drafts, credentials or inferred account metadata. Use local key `harness:conversation-placement:v1:<workspaceId>`.

**Proposed exported reader:** `readConversationPlacement(raw: string | null, layout: SplitWorkspaceLayout, threads: Thread[], viewport: ChatViewport, legacyThreadId?: string | null): ConversationPlacementRecord`. The type above is the authoritative result. Existing symbols are not claimed to already have this name.

**Acknowledgment fields in that same record:** `mainBasis` records the last acknowledged main pane ID, active view ID (or null), view IDs and layout revision. One optional `pending` placement intent contains a unique ID, kind (`detach|return|dock|select|join`), baseRevision, captured canonical target view/affected pane IDs, desired main role/selection, floating add/remove delta, and expected postconditions for the affected active/parked/removed-from-pane view IDs. This is bounded placement metadata, not another draft/transcript journal. Compute expected placement through the existing pure split reducer and captured command; keep only the affected membership/identity facts, not a duplicate full layout.

Terminology: a canonical view is the existing durable SurfaceRef with its exact binding; a pane is layout space containing view IDs; parked means the durable view is retained but not pane-assigned; main is the stable navigation destination role; focused is the current input target. A local floating placement may display a valid parked view. These identities are deliberately different; do not collapse them into one selectedId.

- [ ] Write RED cases for explicit empty versus missing record, wrong version/workspace, malformed data, missing/changed thread/project binding, stale pane-assigned floating entry, invalid rectangle, removed main pane, and reload of valid parked A plus main B.
- [ ] Resolve main pane in order: valid saved ID, existing `pane-main`, first `splitPaneIds(layout.root)` result. Never use focusedPaneId to choose the main role. If a join removes main, resolve/persist the surviving fallback on the acknowledged layout.
- [ ] Accept a float only when its exact view exists, is a local thread with an authorized live owner, matches `sameSplitWorkspaceView`, and remains parked. Pane assignment wins. Remove stale local geometry only; preserve durable views and records.
- [ ] Validate stored data before mounting or writing recovery results. Ignore unknown entries; bound accepted entries by the canonical layout's existing views. Clamp finite geometry with existing utilities and native inset. A missing valid record may use legacy selected/active thread once; if none exists, preserve the original fresh-conversation composer as new. An explicit empty record never falls back or renders a new composer.
- [ ] If stored main selection names the same view now parked and validly floating, resolve main to empty. This covers a crash after durable park but before the final local empty-selection write.
- [ ] Serialize ownership-changing placement transactions. Before sending detach/return/dock/main replacement/join, persist pending intent beside the unchanged last acknowledged record; if this write fails, send no command. Use the current captured workspace/revision through the existing queued send. Publish the desired selection/floating delta only after acknowledgment, then persist the new mainBasis and clear pending.
- [ ] If the final local write fails after durable acknowledgment, keep the acknowledged live layout/selection, retain the pending recovery metadata and show a save/recovery error. Do not roll back durable placement, duplicate the view or repeat the command. On reload obtain the durable layout before reconciling pending.
- [ ] Pending recovery: if durable revision still equals baseRevision, retain the prior acknowledged state and clear the unapplied intent. If revision advanced and the captured postconditions hold, finalize its desired local selection/floating delta and refresh mainBasis without sending again. If revision advanced but postconditions disagree, keep latest durable assignments, reconcile only still-valid parked floats, clear stale selection/intent with a visible layout-changed explanation, and require a fresh explicit placement action. Never automatically reopen a stale parked thread.
- [ ] Main authority after recovery: stored thread selection is valid only when it agrees with the acknowledged main pane's active canonical view. Otherwise use that pane's actual active thread (or empty if none). Explicit empty/new is retained only while current main pane membership/active view agrees with mainBasis, or a matched pending intent establishes it. A changed durable main assignment wins over stale local empty/new. Ratio-only or unrelated-pane updates do not erase intentional empty/new when its main membership still agrees.
- [ ] Write checkpoint tests for every row in the transition table below: before send, rejected send, unknown acknowledgment, durable ACK before local publish, failed final local write, and reload after completion. Verify one canonical body/owner and unchanged parked drafts at every checkpoint.
- [ ] GREEN: `pnpm exec vitest run tests/conversation-placement.test.ts tests/split-workspace-layout.test.ts tests/split-thread-placement.test.ts --maxWorkers=1`. Assert durable input is not mutated and a changed binding is never reconstructed from storage.

**Exit:** one deterministic reader, one versioned local record and passing recovery tests. No duplicate placement or draft store.

| Placement intent | Captured expected durable result | Local state after matched ACK/recovery |
| --- | --- | --- |
| Detach main A | A parked and absent from pane membership; remaining old main tabs may exist | Add floating A; main is explicit empty; basis records actual remaining main membership so old tabs do not reappear. |
| Return floating A to occupied main B | A is active in captured main pane and no longer parked; B remains recoverable/parked | Remove floating A; main selects A; refresh basis. A stale saved B cannot reopen. |
| Return A to empty/new main | A becomes active in main | Remove floating A; main selects A; stale empty/new is superseded by matched intent. |
| Dock A at edge | A active in the captured/generated target pane; source is no longer floating/parked | Remove floating A; keep existing main selection if main membership still agrees; update any changed main role/basis. |
| Select B into main | B active in captured main; displaced main remains recoverable | Main selects B; unrelated floats stay pinned; no stale old-main fallback. |
| Join affecting main | Captured surviving pane/active view matches the projected join | Reassign mainPaneId to that survivor; resolve its actual active thread or empty; preserve unaffected floats and parked records. |

## Task T02: Independent full conversations and one Send/Stop owner

**Modify:** `App.tsx`, `WorkspaceHost.tsx`, `WorkspaceSplitLayout.tsx`; `tests/split-app-browser.test.ts`, `tests/split-workspace-renderer.test.ts`, and `tests/e2e/chat-view-modes-fixture.ts`/`chat-view-modes.spec.ts`.

**Consumes:** T01 record. **Existing commands:** `useSplitWorkspaceState(...).send(type,payload)` returns acknowledged `SplitWorkspaceLayout`; use captured `workspaceId`/`baseRevision`. `view.park {viewId}` floats; `view.open {paneId:mainPaneId,view,placement:'replace'}` returns/replaces. `view.move` does not park the occupied main view and is not equivalent.

- [ ] Extend the real-App fixture with A and B, different messages/resources/drafts and a held pending submission. RED: detach A -> main empty -> select B -> floating A stays A -> focus/reselect A leaves B main -> Return to main brings A back and parks B with its draft.
- [ ] Make ordinary unpinned Workspace use the canonical split plane internally by default, including missing saved mode and legacy `harness:workspace-mode:v2/v3` values `chat` or `split`. It may visually contain one full-width chat; no chooser is required. Normalize legacy `retained-canvas` to the supported Workspace renderer while preserving its saved canvas/profile records unchanged and loadable by legacy readers. Existing All Agents/Company/plugin hosts remain separate; embedded pinned Apps never recursively create another workspace host/plane.
- [ ] Remove the old `workspaceMode==='split'` requirement and old chat-only placement/tool shortcuts from ordinary Workspace's enable/render path, rather than merely setting a flag in tests. Handle initial split read/loading/error before mounting the shared plane; selecting Workspace from a plugin cannot set the application back to the old chat renderer. Add actual-App fresh-profile, v2/v3 saved-chat, saved-split and retained-canvas regressions that do **not** pre-seed split mode.
- [ ] Replace App's repeated selectedId/activeThreadId fallback with one resolved main selection. Trace model selection, Stop shortcut, transcript visibility, active artifacts and automatic split placement at current `App.tsx:557,606,675,820-827,938-943`. Embedded pinned Apps continue resolving their own fixed thread.
- [ ] A released empty main shows only a quiet empty state with Select/New conversation access. Preserve the existing New conversation/project-picker flow (`newThreadRef`); its acknowledged result selects the new thread. Fresh-profile new composer, first-send draft transfer, archive-current behavior and model/account selection need dedicated regressions so empty does not disable thread creation.
- [ ] Sidebar navigation targets `mainPaneId`, while focusing a float/docked view activates that exact canonical view without overwriting main selection. Separate `placeSplitThread` callers for placement and main selection. Record explicit host emptiness through `ConversationHost.selectThread(undefined)`; switching away/back must not revive A.
- [ ] Account for `view.park` activating a previous source tab: after detach the explicit empty main overrides any old durable active tab. Later main navigation uses replace placement. Preserve old tabs as recoverable references rather than deleting them.
- [ ] Keep **all** view bodies in the existing `.split-surface-plane` map, keyed by `view.id`. Extend the same plane with local floating geometry. Reuse `renderSplitView` and full `<App embeddedThreadId ... sharedComposers ...>`; do not switch JSX parents, create a second split renderer, or substitute abbreviated CanvasThread/ConversationPane for rich chat.
- [ ] Reuse `host?.composers ?? sharedComposers` for composer toolbar, transcript Stop and keyboard Stop. Fix AUD-05. Retain uncertain-send command ID/content/generation and owner cancellation epoch; raw `run.stop` must not bypass an available shared owner.
- [ ] Assert exact A/B send and Stop target IDs, preserved account/project binding, attachment identity, textarea DOM identity/caret/IME, widget input identity and history reading position through in-document move/dock/return. Reload checks persisted owner/draft/widget/reading/placement recovery and no duplicate sends; DOM/caret identity is not claimed across page reload. A rejected send retains its original owner and text.
- [ ] GREEN: enable/run the two browser-Vitest commands in the command reference and run named `chat-view-modes`. Merely running the Vitest files without their environment flags is a skipped test, not proof.

**Exit:** original #2 passes in the full App, A/B actions are independently owned, explicit empty survives host navigation/reload, and AUD-05 has a runtime regression.

## Task T03: Real splits, real resizing and complete gesture cleanup

**Modify:** `WorkspaceSplitLayout.tsx`, `WorkspacePanel.tsx` ResizeHandle, `FloatingWindow.tsx`, relevant split/floating CSS, `packages/ui-shell/ChatView.tsx` as its old geometry path is retired; associated renderer and browser tests.

**Consumes:** T02 view ownership. **Existing helpers:** `threadPlacementCommand(layout,threads,threadId,paneId,edge,outer?,ids?)`, minimum size/fit helpers, `splitDropEdge`, `pane.split`, `pane.resize`, revision validation. Use the helpers rather than hand-building a second split tree.

- [ ] RED #3/#4: drag a float to each eligible main edge; assert a real pane/divider, disjoint sibling bounds and changed neighbor size. During pointer resize assert client/layout width changes, transform scale remains 1 and text metrics remain stable.
- [ ] Drop target is the intended pane content, excluding sidebar, protected chrome and invalid outside space. Hint eligibility uses the **same** minimum-size validation as commit. Test a 600px insufficient-fit fixture before drop (AUD-04), not only its rejected command.
- [ ] Keep one six-dot grip in main and placed conversations. Click/Enter/Space opens the shared placement menu; dragging floats/moves. Add at most one typed optional trigger-pointer callback to ActionMenu if needed: it currently has no `asChild`, `triggerRef` or pointer props. Suppress click only after a real pointer drag threshold; keyboard/menu activation still works.
- [ ] Return to main is a grip-menu action, not another toolbar button. Local float position changes do not send split commands; docking/return use captured acknowledged commands. A failed prepare/flush or revision conflict retains the current view and shows recovery; never retry into another pane/owner silently.
- [ ] Gesture contract for every resize/move caller: primary left pointer only, one pointer ID, capture, ignore additional touches, 3px drag threshold, one owned animation frame, final clamped bounds, and one cleanup path for pointerup/cancel/lostcapture/Escape/blur/unmount. Release actual capture, cancel frames, remove listeners/classes/hints. Cancellation restores the gesture's starting state without emitting a command; completion commits once.
- [ ] Reproduce/fix AUD-01–AUD-04 and the old ChatView blur path through that contract. Preserve the existing different minimum-size rules of each surface. Resize real width/height each frame; pointer dragging may translate but must not scale content.
- [ ] Replace old resize/FLIP assertions in `chat-view-modes.spec.ts:58-62,117-127`. Preserve focus, DOM identity and reduced-motion tests. Keep intentional `WorkspaceCanvas` viewport zoom and signature/DPI scaling unchanged.
- [ ] GREEN: placement unit/browser-Vitest suites, named `frontend-refinement`, `shared-panels`, `short-tool-overflow`, and `chat-view-modes`. Include actual lost capture, unrelated pointer, right button, blur and too-small docking cases.

**Exit:** #3/#4/#8/#9 pass; every audited gesture caller cleans up; no overlay is counted as a split and no invalid hint advertises an impossible drop.

## Task T04: Minimal shell, surfaces, scrollbar and reliable sidebar

**Modify:** `WorkspaceControls.tsx`, `WorkspacePanel.tsx`, `WorkspacePanelBodies.tsx`, `App.tsx`, `WorkspaceHost.tsx`, `ShellSidebar.tsx`, `ChatScrollIndicator.tsx`, `chat-scroll-indicator.css`, shell/panel CSS; existing panel/sidebar/scroll browser fixtures.

- [ ] RED presence checks: old Layouts/Panels dropdowns, drawer-level X and Switch layout controls are present. Replace them with one labelled panel toggle and the T03 grip. Preserve the toggle's pressed/expanded state and keyboard access.
- [ ] Replace unopened ten-tab strip with active/open surface tabs and one add menu. The empty secondary pane shows Browser, Terminal, Files, Diff, Pull request, Linked pull requests, Device and Side chat per references; availability follows real host capabilities. Unsupported choices explain why and cannot dispatch fake commands. Plan/artifact/notes/output/usage remain reachable through their existing contextual entry points, not ten permanent tabs.
- [ ] Browser reuses App's `openSplitTool('browser')`/owned `desktop.bridge.browser({type:'open'})` path and captures the acknowledged browser ID before placement. Side chat reuses the existing SideChat owner through a typed open callback; it is not a WorkspacePanelKind and must not be forced through a cast. Opening its empty surface does not submit a message; with no eligible parent, explain/disable that entry.
- [ ] Define the active surface tabs from existing canonical panel/view IDs; hiding the pane keeps live tool/widget state mounted. Opening another surface does not switch the main thread. Reopen restores the selected tab and focus. Preserve native browser bounds/occlusion when pane visibility changes.
- [ ] Match #1 with a 1px rail, subtle tick pattern, 3px thumb and 20px interactive hit area; retain original image as final authority. Pointer/track/keyboard semantics remain accessible. Remove the extra native conversation rail only in hosts that render this custom rail; keep ordinary tool scrollbars usable.
- [ ] RED scrollbar checks cover tick background and actual rail/thumb widths in addition to existing Home/End/Page/drag behavior. Test main/floating/split/agent history at long content, stream updates, 100/125/150% zoom, keyboard and light/dark.
- [ ] Reproduce #15 in native Electron with the original collapsed/sidebar/float conditions. Use center-point hit testing and inspect native drag regions, overlays, saved width and stacking. Browser fixture success is already recorded; do not add an arbitrary z-index as a presumed fix. Keep this requirement open if its failing native path cannot be captured.
- [ ] Fix AUD-06 by making hosted panel/Stop bindings operate on the focused allowed owner exactly once. Modal/IME/editor shortcuts keep priority; Stop uses the T02 shared owner. The ordinary and hosted shells must use the same effective binding behavior.
- [ ] GREEN: named sidebar-collapse, sidebar-shared-menu, shared-panels, conversation-scroll, frontend-refinement, workspace-host, native-browser-bounds and short-tool-overflow suites. Complete native #15 separately.

**Exit:** #1/#5/#6/#7/#8/#9 have explicit absence/presence/behavior proof and #15 has its real-environment verdict. Main/secondary tool identity remains independent.

## Task T05: Retire the four workspaces without losing saved data

**Modify/delete only after caller audit:** `WorkspaceControls.tsx`, `WorkspaceHost.tsx`, App custom docking branches, exclusive CodeReviewHost/ResearchHost directories/CSS, exclusive research route/service execution, Visuals contribution; update shared skeleton imports, browser/capture/public-source manifests and relevant exports/tests.

**Read compatibility owners:** `packages/contracts/workspace.ts`, `packages/core/workspace-layout.ts`. **Installed plugin operation:** `removePlugin(root,id)` from `packages/plugins/installation.ts` deactivates its index entry while retaining version/config/data.

- [ ] Write RED saved-state fixtures with each retired preset active, nested in a saved profile, and applied/restored after startup. Include resources, bindings, unknown stored fields, draft state and legacy native layout. Record hashes/record counts for protected data.
- [ ] Keep legacy read schema values. Add a separate current-creatable/supported-preset predicate and reject new creation of retired presets. Resolve unavailable active state to an existing supported Workspace, or create one through the canonical guarded transaction, then acknowledge selection before mounting. Never rewrite/delete the old canvas/profile's preset or data.
- [ ] Apply the fallback at startup, navigation and profile apply/restore. Stop retired host effects while fallback resolves. Remove visible creation/routes/execution instead of only hiding tabs with CSS.
- [ ] Trace ordinary Changes/Diff/PR, comparison contracts and workspace tools before deleting code named review/research. Preserve those shared functions. Retain storage/read compatibility for old records even if exclusive execution is removed.
- [ ] Remove exclusive source, unused dependencies/exports/assets and retired tests only when their feature is actually gone; replace relevant compatibility/protected-data coverage. Update `scripts/browser-suites.ts`, `scripts/capture-ui/screen-map.ts`, capture browser/plugin mappings and `scripts/public-source.ts`. New specs must be assigned exactly once; removed specs must have no stale registration.
- [ ] Inspect installed plugin root from actual configuration. Default plugin root differs from host data (`%LOCALAPPDATA%/GenV1/plugins` versus `%LOCALAPPDATA%/GenerativeHarness`). On an isolated fixture installation, verify `pnpm plugin remove personal-visuals` retains all saved package/private data and another plugin still mounts. Coordinate live plugin deactivation with host shutdown/restart; never delete a running plugin or private data directories.
- [ ] GREEN: workspace-layout, plugin-workspaces, plugin-workspace-navigation, browser-runner, public-source and applicable host/navigation suites. Compare protected record/byte receipts after fallback/deactivation.

**Exit:** #12 and layout-feature deletion pass in shipped navigation and installed contribution state, while legacy reads, shared Git/tools and saved records still work.

## Task T06: One settings registry and useful search results

**Create:** `apps/web/src/settings-registry.ts`. **Modify:** `Settings.tsx`, `AppearanceSettings.tsx`, `Connections.tsx`, `settings.css`, compact settings consumers and existing settings search/browser tests. Preserve `Settings.tsx` exports through re-exports where callers/tests use them.

**Existing types:** `SettingsInventoryRow {id,title,section,terms}` in `settings-inventory.ts`; `SettingsData` in `settings-data.ts`; `SETTINGS_SECTIONS`/`SETTINGS_ROWS` currently in Settings. The old T3 inventory remains historical reference, not a list of supported controls.

- [ ] RED search cases: `accounts`, `ChatGPT`, `Claude`, `prompt font`, `preview`, `project colors`, an unknown phrase and keyboard navigation. A positive match must lead to an existing visible enabled-or-explained target, not an empty child component.
- [ ] Move the supported row metadata to one registry. Extend its type with `group`, `targetId`, and `platform: 'all' | 'desktop' | 'browser'`. Give nested appearance fields stable IDs derived from their existing preference keys. Provider terms come from registered provider metadata; search must not trigger readiness/inference.
- [ ] Add `searchSettings(query: string, rows: readonly SupportedSettingRow[], platform: 'browser' | 'desktop'): SupportedSettingRow[]`. Use the same token rules for index, result count and rendered targets. Remove independent contradictory child query filters; pass matched IDs or navigate to the matching group instead.
- [ ] Selecting a result changes category, reveals/scrolls to its target, applies a temporary visible highlight and leaves keyboard focus predictably on the target. Escape clears search before closing the modal. Unknown search shows one truthful empty state.
- [ ] Retain the twelve supported categories and group them by purpose; use existing label/help/control rows, consistent gaps, fixed header and independent content scroll. Preserve Modal focus management, shared Select/ActionMenu and pending-write close guard.
- [ ] Stop using `settingAvailability()` registration membership as functional proof. Keep any compatibility export truthful; functional status belongs to the T07 effect inventory, not an inferred “Working” badge.
- [ ] GREEN: settings search/support/operations tests plus named settings-leaf-selects and compact-settings. Verify narrow height/width, clipped popovers, keyboard result navigation and content focus, not only static markup.

**Exit:** every search result identifies an actual target, categories render coherent groups, and provider/settings search cannot start background native checks for unrelated accounts.

## Task T07: Prove every visible setting has its promised effect

**Modify:** `AppearanceSettings.tsx`, `Settings.tsx`, actual preference consumers, notification platform presentation, Settings tests and the effect inventory. Add a small shared absolute-time formatter only if needed across the named consumers; preserve their date/timezone semantics.

**Consumes:** T06 registry. **Existing interfaces:** `UiPreferences`, strict `PreferencePatch`, `mergePreferences(current,patch)`, `getPreferences(settings)`; `settingsOperation(operation)` and `settleSettingsOperations()`; `SettingsActions.loadModels(refresh?)`. Account default changes use `account.select`, not settings.update.

- [ ] Expand `controls.md` to include **every rendered control/action**, including child Appearance, project color, notification, skill, integration, environment, draft-transfer, archive, diagnostics and update forms. Each has a locator, stored key or command, real consumer, platform, successful effect, failure/reopen case and linked test. No row closes with payload-only evidence.
- [ ] RED AUD-08: Appearance open -> external density changes -> edit Chat size -> Apply. Send changed keys only and rebase untouched fields from latest acknowledged preferences; preserve an edited field during external refresh. Preview overlays latest preferences with edited fields; Cancel/close restores latest acknowledged state. Keep the fontSize/uiFontSize compatibility pair and motion/panelAnimations coupling when those specific fields change.
- [ ] RED AUD-09: project-color branch rejects invalid hex while search hides appearance rows. Place accessible project validation next to that project control. Native HTML validation remains; exercise the app's own invalid-submit branch and prove no write occurred.
- [ ] Wire `showThreadDetails` to an optional compact metadata line using existing bound model/provider/project/status facts in full main/floating/split conversation headers. The toggle changes that line visibly and survives reopen; title and essential status/accessibility remain. Do not add a second large metadata panel.
- [ ] Apply the chosen 12h/24h/system clock format consistently to displayed absolute local clock times in checkpoint/output, connection check time, Inbox, GitHub device expiry, project script time and terminal excerpt. Preserve explicitly labelled UTC logs, source timestamps, schedules/timezones and relative “ago” values. Test consumer text using fixed locale/timezone and a 13:05 fixture.
- [ ] Make diff scope explicit: current side-by-side/whitespace/color preferences govern recorded before/after comparisons. Label them accordingly and test their real renderer effects. Preserve faithful unified Git/checkpoint text and do not imply those settings transform a unified source patch. Do not add an unrequested diff parser merely to mask scope.
- [ ] Keep desktop system notification delivery tied to existing attention/privacy/quiet-hour policy. In browser builds, present system notifications as unavailable on this platform and keep real in-app notifications working; remove requests for browser permission when no delivery adapter exists. Test actual delivery/suppression and retained Inbox items, not only saved switches.
- [ ] For appearance, assert computed style on actual text/composer/code and geometry, not only CSS variables. For archive/unpin, exercise actual mutation confirmation. For grouping/order, inspect displayed grouping and manual ordering. For predictions, prove disabled state sends no prediction requests. For send shortcut/IME, prove exactly one correct send.
- [ ] Exercise all six configured keyboard actions in ordinary and hosted conversations. Complete AUD-06 with T04. Test duplicate shortcuts, modal ownership and focused-pane Stop.
- [ ] For environment, resources, skills/integrations, draft transfer, diagnostics and update actions, use owned synthetic fixtures and inspect the accepted effect/readout. A platform limitation is labelled and inert; an implemented control that silently does nothing remains a defect.
- [ ] GREEN: settings/preference/attention unit suites, named settings-leaf-selects, compact-settings, workspace-host and relevant feature suites. Reopen/reload retains acknowledged values; rejected writes retain usable previous state and an actionable error. Unknown saved preference fields survive.

**Exit:** all controls have real-effect evidence or a truthful platform-unavailable presentation; no unexplained inert setting, stale overwrite or invisible validation error remains.

## Task T08: Keep sign-in ownership outside Settings lifetime

**Modify:** `apps/desktop/account-login.ts`, `packages/desktop-contract/index.ts`, `apps/desktop/preload.ts`, `apps/desktop/main.ts`, `apps/web/src/desktop-context.tsx`, `Connections.tsx`, Settings/CompactSettings integration and account/preload/flow browser tests.

**Existing:** `AccountAuthTarget {providerId,accountId:string|null}`, `AccountLoginFlow`, flow states `opening|waiting|cancelling|completed|cancelled|failed|blocked`; `createAccountLoginFlows(launch)` owns native lifetime and exposes `status/start/cancel/close`. Current bridge has signIn, optional signInStatus/cancelSignIn.

**New contracts:** `createAccountLoginFlows(...).current(): AccountLoginFlow | null` returns a defensive clone of the active owner, including blocked; `DesktopBridge.activeSignIn?(): Promise<AccountLoginFlow | null>`; `DESKTOP_CHANNELS.activeSignIn = 'harness-desktop:active-sign-in'`. Getter is metadata-only and starts no login. Add it through the same validated IPC handler/forwarding policy as existing auth channels.

**Scoped completion callback:** `onAuthChanged(target: AccountAuthTarget, reason: 'completed' | 'signed-out', flowId?: string): Promise<void>`. T09 owns its catalog/readiness effect. Supply it at every call site; no success-shaped no-op default.

- [ ] RED manager/preload tests: current() returns the exact active target/ID, cloned; cancelled/completed owners cease being active; blocked owners stay active and cannot be cleared by ordinary retry/cancel. Reject untrusted IPC callers just as existing handlers do.
- [ ] Move flow monitoring into the desktop-context/application-lifetime owner. It bootstraps via activeSignIn, retains flow IDs across Settings/search/provider navigation, and serializes status polling. Keep at most one request per owned flow in flight. Ignore responses for replaced IDs or unmounted application generations.
- [ ] RED browser fixture: start waiting flow, close Settings, reopen/change provider/search, then cancel. The same ID remains controllable and only one start occurred. Completing while Settings is hidden produces one target-scoped completion transition, not one refresh per poll.
- [ ] An active getter cannot recover an already completed flow after renderer absence. On Settings reopen, recover any active owner first; if no active owner exists, force one catalog refresh and fresh selected-provider readiness. Label this reconciliation honestly; absence of a flow does not prove authentication.
- [ ] A completed console triggers fresh auth metadata and then the scoped callback once per flow ID; configured/authenticated/unknown remain distinct. Cancelled/failed flows do not invoke success refresh. Blocked cleanup is visible and retains native ownership.
- [ ] Preserve explicit sign-in initiation and profile/account pinning. UI closure does not create/cancel another account's flow. Application shutdown uses existing awaited native cleanup; failure holds the account rather than treating lease expiry as success.
- [ ] GREEN: account-login, desktop-account-login, desktop-preload-accounts, account-auth and subscription-accounts tests, including late flow 1 result after retry flow 2 and terminal completion while hidden.

**Exit:** #18 flow status/recovery is independent of Settings mounting, native ownership survives cancellation failure, and IPC changes have independent security review.

## Task T09: Provider details, honest readiness and scoped model refresh

**Modify:** `Connections.tsx`, `connections.css`, `account-api.ts`, `apps/server/account-auth.ts`, `packages/runtime/account-auth.ts`, affected official readiness adapters and model cache consumers; account/auth/model/picker tests. Integration owner supplies Settings/CompactSettings/App/WorkspaceHost callbacks.

**Consumes:** T08 callback and flow monitor; T06 actionable search. **Existing refresh:** caller `loadModels(refresh?)` and Settings private refreshModels(force), including default-task catalog. There is no existing `postCompletionModelRefresh` function to call.

- [ ] Use provider list plus selected-provider detail. Status/identity and one primary Connect action lead; named accounts are selected explicitly; runtime/setup/advanced information follows. Show configured, checking, authenticated, unavailable, blocked and error from actual data. Replace hardcoded “Ready to connect”.
- [ ] Only selected provider/account detail mounts readiness work. Switching selection aborts its owned check and fences outcomes. A held A check resolving after B cannot update B's identity, errors or catalog. Avoid probing every account merely by opening Settings.
- [ ] Propagate compatible optional cancellation: `getAccountAuth(target, signal?)`; `readAccountAuth(store,target,inspect=probe,signal?)`; injected `Probe(root,target,signal?)`. Preserve the injected third inspect argument in existing tests. Use an owned response-disconnect controller server-side without aborting normally completed responses.
- [ ] If official probe cancellation is needed, extend existing adapter signatures compatibly and reuse confirmed child teardown. Abort of a fetch alone does not release account-use ownership. Await native shutdown; `RUNTIME_TEARDOWN_FAILED` keeps `holdAccountUse`/blocked state and prevents competing sign-in. RED with synthetic held startup and failed cleanup.
- [ ] Implement onAuthChanged with captured exact target and flow ID. On confirmed completion or local sign-out invalidate/refresh that target's catalog and readiness, including cached Pi model results (AUD-07). Refresh default-task models only when its selected target matches; refresh pinned conversation models only for their own bound target. Fence late refresh generations.
- [ ] Keep explicit composer choice while still valid. If it becomes unavailable, require an explicit new selection; never silently switch account or API billing. Existing running/task history remains bound to its original account. Sign-out preserves account metadata and task binding records.
- [ ] Reconcile completion that occurred while Settings/renderer was absent via T08 reopen refresh. Test that unrelated provider/account choices and catalogs survive each completion/sign-out.
- [ ] Explain Claude's current identity-bound reconnect/signout limit before initiating a doomed action; offer a new named connection using the existing official runtime. ChatGPT configured credentials are not verified identity/entitlement. Provider supported-flow facts are rechecked against the linked official docs before shipping.
- [ ] Browser mode exposes only its real supported setup path and status; do not fabricate a native console flow. Live user sign-in and inference remain separate final gates, never run automatically on Settings mount.
- [ ] GREEN: auth HTTP/readiness, model-discovery, connection/account/picker tests and named compact-model-picker/context-connections. Add terminal completion, sign-out invalidation, hidden dialog, late A/B catalog and failed teardown cases.

**Exit:** provider setup is concise and truthful, scoped refresh resolves the real account's models, cancellation never admits overlapping native ownership, and no stale account result replaces another.

## Task T10: Four-column agents with correct virtualization

**Modify:** `agents-workspace/AgentsWorkspace.tsx`, `agents-workspace.css`, view/controller glue only where required, agent browser fixture/tests, and named suite integration configuration.

**Protect:** host-owned `AgentsWorkspaceController` and `SharedAgentComposers`; `view/setView/setVisible/loadEarlier/retryHistory/pause/dispose`; draft keys `draft:<threadId or agentId>`; transcript lease bound 24 and existing rotation; accepted inventory sequence, history cursor/gaps and child follow-up ownership.

- [ ] RED fixture has eight same-project parents plus working/completed child threads, long history and distinct saved drafts. At 1440 and 1920, with sidebar visible and available content width >=1080 CSSpx, first four cards share a row and the strip has no horizontal overflow. Cards five–eight are reachable vertically.
- [ ] Use four equal minmax(0,1fr) columns at content width >=1080, two from 768 to 1079, one below 768. Use container width, not merely viewport width; app zoom/narrow tools can reduce available space. Keep a 14px default/minimum transcript size while honoring larger user text settings. Vertical continuation is expected for more cards than fit physically.
- [ ] Set primary card height to 420px in normal desktop space and 360px in short windows, bounded by actual usable space; transcript receives at least two thirds of usable body height. Composer starts at one 32px line and grows only to three lines/72px before internal scroll. Keep essential Send/Stop/retry; move skill/advanced controls to existing contextual access without losing capability or IME handling.
- [ ] Replace the horizontal parent strip and **also** its fixed project-height reservation, scrollLeft restoration and hardcoded 476px arrow movement. Project height must cover all grid rows. Reuse keyed card VirtualSlot/focus retention and per-card reservation; offscreen unmount must not dispose the host controller or composer.
- [ ] Arrow keys navigate existing cards in grid order (left/right adjacent column, up/down same column); only explicit focus navigation scrolls a card into view. Transcript keys continue scrolling history. Saved reading anchors, unread counts and drafts survive actual virtual unmount/remount and streaming.
- [ ] Preserve project grouping and parent/child association. Working child histories stay readable in their existing keyed parent context; filtering does not silently hide a child or require opening main chat. Do not infer a new working-only filter. All matching inventory entries remain represented/reachable.
- [ ] RED AUD-12: replace authoritative projects/inventory; remove unreferenced stale options while retaining projects still referenced by visible agents. For AUD-13 prove a reachable scope-replacement path; if reachable synchronize displayed filter text and controller scope without feedback loops or clobbering active edits.
- [ ] Replace horizontal-scroll tests with vertical reachability/grid/keyboard tests while retaining bounded subscription, paged history, uncertain send, retry, child target and draft recovery assertions.
- [ ] Final integrated tests must use actual App: current named agents-workspace suite forces `AGENTSUI_APP_CANDIDATE=1`. Change its final manifest/config path to use `0`/actual App and adjust tests accordingly. A transformed candidate App or standalone card fixture alone is not acceptance.
- [ ] GREEN: agents-workspace, composer and follow-up unit suites; actual-App agents-workspace browser suite at four/two/one columns, short window, live updates, more than 24 visible/history leases and keyboard focus.

**Exit:** #11 works through actual controller/composer and actual App, all eight cards remain usable without horizontal strip scroll, and both project-filter candidates have an evidence-backed disposition.

## Task T11: Collapse actual containers and run one ready-gated entrance

**Modify:** `TaskDisclosure.tsx`, `Artifact.tsx`, only inappropriate inline-body sizing in styles; artifact-settle/task-interface/frontend-refinement fixtures/tests. Existing `MotionRegion` and journal/action gates remain owners.

- [ ] RED long expanded answer -> deliberate collapse: artifact/wrapper height decreases by at least the hidden answer height (allow 2px rounding), following content moves upward, no blank retained slot; reopen restores saved Input DOM/value. Add nested parent/child, sibling evidence and Steps-containing-disclosure variants.
- [ ] Remove DisclosureRegion's inline expanded-height reservation and use the existing MotionRegion's measured reversible outer height. Keep children mounted, hidden regions inert/aria-hidden, bound disclosure state, pending action deduplication and restore gating.
- [ ] Remove only an inline artifact minimum height that creates actual empty reserve. Review restoration geometry separately: holding/restoring data may reserve appropriately, but intentional user collapse must shrink normal flow. Keep loading/error/retry content visible and truthful.
- [ ] Split artifact-settle's old <=1px invariant into restoration/entrance stability and deliberate-collapse shrinkage. Do not delete restoration, state-loading or no-premature-action tests merely because the old combined assertion is wrong.
- [ ] RED AUD-10: instrument animation calls/targets while artifact journal restoration is held, then released. Remove the duplicate ungated useArtifactEntrance call only after the test shows the double/premature path. Keep one ready-gated body entrance, one consistent entry phase and safe cleanup on interrupted publication.
- [ ] Test reduced/off motion, rapid reversal, deep nesting, streaming answer growth, focus inside a region then collapse, pending action failure and journal reload. Collapse must not leave focus in an inert region or lose its bound state.
- [ ] GREEN: artifact-settle, task-interface, frontend-refinement, relevant task-motion/journal and document suites; assert outer bounds and following content, not only the inner region's zero height.

**Exit:** #13 shrinks the real layout without unmount/data loss, and artifact publication has one verified readiness-controlled entrance.

## Task T12: Remove automatic topic footers safely

**Modify:** generation guidance in `packages/ui-catalog/index.ts` and `packages/runtime-pi/presentation-policy.ts`; reviewed topic examples in `scripts/review-fixtures.ts`, `scripts/task-design-scenes.ts` and recording/test consumers. Existing artifact compatibility renderer changes are conditional on the evidence gate below.

- [ ] RED new generated/reviewed topic shape contains automatic sibling question Form+Input. Remove the instruction to append it and remove matching example nodes/action/state assumptions. New ordinary topics use the main conversation composer for continuation.
- [ ] Preserve Form/Input catalog components and legitimate notes, signing, task and planning fields. Add protected examples proving those still render, save and submit correctly.
- [ ] Read the actual affected local artifact read-only through the application's supported path: capture ID/revision/spec graph/form action/stateKey/payload bindings/current user state/pending journal values. Redact private content into a structurally equivalent regression fixture. Do not edit a live database, copy credentials, or start a second host against a leased profile.
- [ ] If the exact redundant footer is established, implement presentation-only suppression through reviewed structural/action identity. Keep immutable stored spec and text/userStates/journal. Include a visually similar legitimate form as a negative case. English labels/placeholders alone do not establish identity.
- [ ] If the original artifact cannot be identified safely, keep its existing nodes visible and functional, complete new-generation/example work, and leave R14's legacy requirement open with the exact missing evidence. This is not permission to mark R14 complete or erase every textbox.
- [ ] GREEN: task-composition/catalog, artifact-style/task-interface, protected signing/planning fields, and the captured existing-artifact compatibility case when available. Generated examples and recorded scenes agree with the updated policy.

**Exit:** new topic footers are gone; existing suppression is accepted only with the captured identity fixture and preserved-state proof.

## Task T13: Compact plan details and persist explicit choices

**Modify:** `PlanStatus.tsx`, `plan-timeline/TimelineRows.tsx`, `plan-timeline/timeline.css`, plan-timeline-ui and actual plan-presentation fixtures/tests.

**Protect:** canonical `PlanSnapshot`, `projectPlanTimeline`, `isNewerPlanSnapshot`, graph/epoch/source fences and exact childThreadId history paging. Plan styling is in timeline.css; plan-status.css only imports it.

- [ ] RED: completed details start closed; active/waiting work remains visible; expand completed step and child, reload/update/switch away/back, and retain that exact manual choice. Run tests against actual main summary and 280–320px tool/split panes.
- [ ] Store explicit boolean collapsed overrides keyed by `[threadId,kind,id]`; absent means derive default from canonical status. Migrate old `harness:plan-collapse:v1` true values as explicit closed choices into `harness:plan-collapse:v2` and retain both true and false in v2. Preserve the old record, ignore malformed entries and toggle from resolved current visibility, not `!old[key]`.
- [ ] Keep the summary compact: completion count/current action first; closed completed detail rows; open active/waiting details only when there is no user override. Preserve meaningful checks, results, dependencies, source/acceptance distinctions and reported-versus-verified labels inside detail.
- [ ] RED AUD-11: collapsing a parent agent hides its descendant **detail subtree** and shrinks outer height; reopening restores nested values/choices. The parent summary remains and still signals relevant activity. Use the existing mounted MotionRegion/inert behavior, not recursive remounting.
- [ ] Allow toolbar labels and metadata to wrap, keep controls reachable with at least 32px desktop targets, reduce unnecessary nested padding and use container width. Long unbroken IDs/prose/tables must not push actions outside the actual pane. Retain lazy child transcript loading and manual reading anchors.
- [ ] Replace old eight-open-disclosure expectations with the status/override contract. Preserve stale/malformed snapshot retention, missing-authoritative-owner unavailable state, keyboard, focus and reading-position tests.
- [ ] GREEN: plan-timeline/plan-timeline-ui units, root plan-timeline and named plan-presentation/short-tool-overflow suites, actual 280px summary/split cases and 125/150% app zoom.

**Exit:** #16 is compact at its real embedding widths, nested collapse is complete, and explicit open/closed choices survive revisions/reload.

## Task T14: One semantic status vocabulary across the harness

**Modify:** existing fixed semantic tokens/consumers in styles, agents/timeline/sidebar/project-context/inbox/generated task/operation presentation and status tests. Use a small shared presentation mapping only if it removes duplicated semantics; do not change canonical business statuses.

- [ ] RED mapping/contrast tests cover working/running blue, review/blocked/needs-input amber, completed green, failed red, ready/stopped/cancelled neutral, and unknown neutral with its original label. Reported percent alone never produces completed/accepted.
- [ ] Use existing fixed pairs `--accent-fg/bg`, `--warning-fg/bg`, `--success-fg/bg`, `--danger-fg/bg` plus neutral text/surface. `--accent` is user-customizable and must not define running semantics. Keep project identity, selection and keyboard focus separate.
- [ ] Audit every status consumer listed in T16, including operation receipts. Reproduce/fix AUD-14's cancelled -> error mapping. Add icon/text/accessible status alongside color and preserve actual server/source wording.
- [ ] Confirm normal text contrast >=4.5:1 and non-text UI indicators >=3:1 for actual used pairs in both themes; test custom accent changes do not recolor semantic status. Forced-colors and reduced-motion variants remain legible; no blinking or full-surface decorative color washes.
- [ ] GREEN: `tests/wo8-color-pairing.test.ts`, relevant task/agent/plan/sidebar/inbox presentation tests and actual light/dark captures. Revise only tests whose neutral-style assumption conflicts with the requested semantic state; preserve meaningful neutral selection behavior.

**Exit:** #17 uses consistent meaning across all retained consumers, including cancellation, with independent readability evidence.

## Task T15: Audit every retained surface and visible primary control

This task is required work beyond the original 18. The table is a minimum, not permission to omit another reachable surface discovered from registrations/callers. Add such surfaces to `surfaces.md` and give them the same checks.

| Retained surface | Entry/source to trace | Required functional and layout checks |
| --- | --- | --- |
| Main, floating and split conversations | App, ConversationPane/full renderer, shared composer | New/select/Send/Stop/retry/resources/model identity; empty/loading/stream/error; A/B ownership; long text/table/code; resize/dock/reload. |
| Navigation and project context | ShellSidebar, thread-search, ProjectContextCard, Inbox | Search/filter/group/order; collapse/expand; archive/unpin/recover; real project/branch facts; pending state; row menu access and focus. |
| All Agents and child follow-ups | AgentsWorkspace, controller, shared composer | Four-across/grid paging; child ownership; history gaps/retry; offscreen draft; filtering and live updates without scroll reset. |
| Company | Existing local adapter/host boundary | Retained navigation and available surface; loading/error/unavailable/permission presentation; shared controls/colors/overflow. Test synthetic adapter behavior. Private/remote backend acceptance remains explicit when inaccessible; do not export private source or invent success. |
| Secondary surface launcher/tabs | WorkspacePanel, WorkspaceLauncher, WorkspaceSurfaceBody | Open/switch/hide/reopen; preserved widget/tool identity; capability availability; keyboard and short-window recovery controls. |
| Files/search/preview | ProjectFiles, GrantedFiles, useFilesRead | Real scoped selection/preview; retained content on refresh; abort A on B; denied/disconnected/empty/error retry; long paths; no write by a read action. |
| Browser | DesktopBrowser, native bounds/occlusion owner | Open/navigate/back/forward/reload/stop/close via real adapter contract; target identity; failed action recovery; hide/split bounds; toolbar remains clickable. Browser build explains unsupported native operations. |
| Terminal | TerminalBody/TerminalExcerpt and host | Open/read/resume/write/resize/retry on exact acknowledged session; no blind new terminal after uncertain create; excerpts retain owner; error controls reachable in short pane. |
| Changes/Diff/checkpoints | WorkspaceSurfaceBody, FileCheckpoints, RecordedDiffs | Bound working copy/revision, staged/current/history distinction; no false write availability; actual whitespace/layout scope; long patches and readable overflow; history read failure recovery. |
| PR/linked PR and GitHub sign-in | WorkspaceSurfaceBody, GitHubSignIn | Owned synthetic link/create/review command inputs; dirty/stale revision rejection; sign-in cancel/replace/expiry; draft journal restore; no real GitHub mutation during tests. |
| Notes/thread memory | TaskMemory and journal | Save/reload, failed writes, CAS/generation conflict, owner switching, hidden/reopened surface, dirty-close behavior and bounded content limits. |
| Output/usage/context | OutputPanel, UsageSummary, context inspector | Real reported values/unknowns, correct currency/percent/time; no invented quotas/completion; long structured receipts; scroll and accessible data. |
| Plans and task applications | PlanStatus, registry/task-interface and all catalog families | Collapse including outer containers, nested branches, inputs/actions, stale update retention, journal recovery, tables/forms/Steps/graphs/documents/images; preserve task-specific behavior. |
| Settings and providers | T06–T09 complete control inventory | Every actual effect, current target, search/reopen, invalid data, unavailable platform, pending write and cancellation; no invisible error/no-op switch. |
| Shared dialogs, menus, pickers and toasts | packages/ui-shell; model/project/context pickers | Keyboard/IME/Escape/focus return; portal/clipping; viewport collision; busy/error states; clipboard failure feedback; modal nesting and reduced motion. |
| Notifications/attention | Core attention, Inbox, desktop popups | Completed/failed/needs-input source states; privacy/sound/quiet hour settings; click opens exact thread; dismissal/focus safety; no unreported destructive action. |
| Generic plugins | Installation/host/contributions and one unrelated fixture plugin | Valid contribution still mounts after Visuals retirement; resize/theme/scroll state; error isolation; data/config retained; unsupported capability is explicit. |
| Launch/update/recovery | Desktop loading, backend supervision, UpdateControl | First-visible/short geometry, startup failure retry/diagnostics, safe restart/handoff guard, actual update state; no modal overlay hiding required recovery. |

- [ ] Enumerate each surface's visible primary controls and actual handlers into controls.md. Include contextual add/grip/row menus, selected tabs, disabled controls and both platform variants. Do not close a row because its onClick exists or its snapshot rendered.
- [ ] Exercise normal, empty, loading, refresh, recoverable failure and unavailable states where meaningful. For writes use owned synthetic data and inspect accepted effect/identity; for external/destructive operations intercept commands instead of posting live effects.
- [ ] For each surface test long names/unbroken text, short height, narrow container, keyboard focus/reduced motion and dark/light at its real embedding point. A standalone fixture is supporting proof; every altered integration boundary also has an actual-App test.
- [ ] Enumerate catalog/registry component types as well as shell surfaces. Map every interactive task-component family to its existing or new meaningful action/state/error test; classify passive rendering families with their source and layout coverage. Exercise shared forms, tables, Steps, disclosures, graphs, images and document/signing controls through their actual task binding/journal path. Do not globally delete primitives to repair one generated example.
- [ ] Inject an owned error or delayed response into each retry/pending path. Confirm recovery retains acknowledged content and user edits, retry targets the original operation correctly, and the next successful action clears the right error.
- [ ] Register every reproducible related defect as AUD-15 onward and fix it in the nearest owning task/PR. Keep unrelated new feature requests out of this repair; do not use that boundary to exclude an actual retained control that is broken.
- [ ] Every inventory row ends with passing evidence, a source/test-backed intentional behavior, a removed-feature compatibility proof, or a named unavailable external/native gate. An implemented broken control cannot be relabelled unavailable merely to pass.

**Exit:** all retained registered surfaces and visible primary controls have an evidence-backed disposition, all confirmed related defects are repaired, and any unavailable external/native gates are explicit. This is a defined coverage claim, not a universal guarantee that unknown bugs cannot exist.

## Task T16: Audit every shared consumer and interruption path

Run the following three passes over the **whole retained frontend/shared shell and its host adapters**. Retired modules receive removal/compatibility disposition, not new visual work. Record the complete hit/caller list in consumers.md so a later agent cannot stop after a convenient sample.

### Pass A: Geometry, containment and lifecycle

- [ ] Search source/CSS for content `scale`, pointer capture/listeners, fixed/minimum width/height, horizontal strips, fixed expanded-height reservation, hidden overflow and transform/stacking ancestors around controls. Use `rg -l` first so minified CSS does not flood the log.
- [ ] For every resize/move/disclosure/split/modal/custom-scroll consumer, record pointer capture ownership, keyboard path, cancellation/blur/unmount cleanup, actual size constraints and focus behavior. Reproduce AUD-01–AUD-04 and sibling findings, fixing the shared owner rather than duplicating patches in callers.
- [ ] For each candidate verify visible geometry in its actual host. `.task-motion-region` zero height alone is insufficient; measure outer artifact and following content. A pane with `position:fixed` is not a split; measure neighbors. A control in DOM is not usable; hit-test its center and use its keyboard path.
- [ ] Classify benign matches explicitly: WorkspaceCanvas viewport zoom and signature calibration scale stay; hidden mounted inactive editors are intentional only with correct inert/focus behavior; bounded code/table scrolling is not global overflow. Include a protecting test or verified caller reason.

### Pass B: State, identity and async ownership

- [ ] Trace every main/embedded/agent/shared Send and Stop entry point, each selected/focused fallback, settings write, auth/catalog check, project/file/history read, terminal resume, journal save and user-visible Retry. Capture exact target before await and verify its generation/operation/revision fence after await.
- [ ] For each meaningful owner boundary run A -> B -> late A success and A -> B -> late A error. B's content, identity, error, pending state and draft must remain B. Use explicit promise gates in tests, not arbitrary sleeps.
- [ ] For write/retry boundaries test unknown acknowledgment: preserve command ID and acknowledged data; do not blindly create another terminal/send/PR action. For refresh retain current readable content and separate refresh error from an unrelated newer action's outcome.
- [ ] Test unmount/reopen, rapid cancel/retry, pending write on close, and changed parent/child revisions. Native account-use cleanup is settled before release; blocked teardown remains blocked. Stored view/profile/plugin data is preserved across fallback.
- [ ] Use correct incumbents as patterns: useFilesRead's key/generation/abort + retained content; CopyButton's latest-result fence; shared composer's uncertain-send identity; journal CAS; existing native browser ownership. Preserve these mechanisms and add regression cases at new callers.

### Pass C: Control truth, errors, status and accessibility

- [ ] Search exposed preference keys against actual consumers and registered controls against actual command/effect handlers. Check every setting including child forms; update controls.md for newly discovered rows. Search-to-target reachability and platform scope must agree.
- [ ] Audit all status mappings, validation/error locations, loading/disabled states, copy/link actions and empty states. Errors remain visible in filtered/narrow contexts and name a usable next action. Do not expose raw secrets in diagnostics or screenshots.
- [ ] Exercise keyboard/IME/focus/Escape and screen-reader labels/expanded/disabled states for each shared control family across modal and nonmodal hosts. Color has text/icon meaning; focus is visible; hidden content is inert. Repeat at largest supported text size/zoom without shrinking text to fit.
- [ ] Every source hit/consumer has a recorded disposition and test. Every AUD candidate has RED/GREEN or a meaningful disproof. Inaccessible but potentially affected integrations remain explicitly unverified, not silently omitted.

**Exit:** consumers.md has no unexplained retained caller/hit and requirements.md has no unfixed confirmed related defect. If this pass finds a defect after a task passed, reopen that task and its focused checks; rerun broad checks only when new changes justify it.

## Task T17: Integrate, verify the shipped application and hand over honestly

**Modify:** only remaining integration gaps, reviewed source/test/capture/package manifests and current product/design/support documentation after behavior is verified.

- [ ] For each coherent PR record exact base/head, file ownership and issue IDs; run focused GREEN, independent code review and required security review. Fix material findings and preserve other workers' files. Integrate in dependency order. Link every created/pushed PR through the host's PR-link tool; follow real check/review gates before merge.
- [ ] Run repository unit/browser registration checks and actual-App suites through their registered owner configurations. New specs are assigned once; retired specs have no stale registration; new product sources are in the reviewed public/runtime manifests where needed. Build staged public entries, not only a development checkout with extra files available.
- [ ] After focused checks pass run `pnpm typecheck`, `pnpm lint`, `pnpm test:ui-guard`, `pnpm test`, `pnpm build`, `pnpm desktop:build`, and `pnpm test:browser`. Verify no ambient live-test flags/providers make these runs unsafe. Record infrastructure/setup failure separately; do not edit test meaning/timeouts merely to hide it.
- [ ] Use the viewport/platform matrix below with actual App and native Electron. Verify the native build is the tested HEAD/version; first-visible geometry is checked before corrective resizing. Use an isolated test profile and real profile lease rules; user-profile acceptance is separate and never modifies saved data through ad hoc scripts.
- [ ] Run the installed Impeccable detector once over the finished changed UI targets. Batch visual inspection across affected retained surfaces/themes/sizes, fix the recorded material findings together, then perform at most one confirmation round. Functional regressions are repaired and retested; this visual budget does not excuse known failures.
- [ ] Update DESIGN.md/PRODUCT.md/subscription docs only for resulting verified behavior and removed entries. Keep source attribution and factual runtime/platform limits. Do not advertise every setting/provider as functional from registration or synthetic fixtures alone.
- [ ] Complete R14's real-artifact and R15's original native reproductions. For R18 guide the user through official provider-owned sign-in; use the secret-input mechanism if secret input is actually needed, never chat/argv/logs. A live inference check requires its exact authorized account/usage scope. Synthetic login fixtures do not prove entitlement/inference.
- [ ] Final independent whole-branch review checks all original and AUD rows, preserved records, complete control/consumer inventories, package manifests and shipped entry points. Author tests and this document's planning review do not count as independent implementation approval.
- [ ] Deliver a table of all R01–R18 and AUD IDs with exact proof class, test references and remaining gates. Include reviewed HEAD/PR/check states. Keep blocked native/live/visual gates open rather than claiming 100% success. A new confirmed related defect discovered during acceptance is fixed and receives its regression before completion.

**Exit:** all in-scope code and confirmed related defects pass their required checks, source/runtime/user-state custody is intact, and remaining external/native/live gates (if any) are explicit. Only call the entire repair complete after every required gate is satisfied or the user explicitly accepts a named deferral.

## Verification Command Reference

Commands below are execution instructions, not claims they ran during this documentation revision. Run from repository root. Inspect current scripts if execution HEAD changed. Do not run several browser servers on the same owned port.

### Unit groups

```powershell
pnpm exec vitest run tests/chat-layout.test.ts tests/split-workspace-layout.test.ts tests/split-thread-placement.test.ts tests/split-tool-placement.test.ts tests/panel-geometry.test.ts --maxWorkers=1
pnpm exec vitest run tests/settings-supported.test.ts tests/settings-search-filter.test.ts tests/settings-operations.test.ts tests/preferences.test.ts tests/preferences-appearance.test.ts tests/preferences-presentation.test.ts tests/project-color-preferences.test.ts tests/shell-settings.test.ts tests/sidebar-project-order.test.ts --maxWorkers=1
pnpm exec vitest run tests/account-auth.test.ts tests/account-auth-http.test.ts tests/account-login.test.ts tests/desktop-account-login.test.ts tests/desktop-preload-accounts.test.ts tests/model-discovery.test.ts tests/attention.test.ts tests/attention-popups.test.ts --maxWorkers=1
pnpm exec vitest run tests/agents-workspace.test.ts tests/agents-workspace-composer.test.ts tests/agents-workspace-follow-up.test.ts tests/plan-timeline-ui.test.ts tests/plan-timeline.test.ts tests/task-composition.test.ts tests/workspace-layout.test.ts tests/plugin-workspaces.test.ts tests/plugin-workspace-navigation.test.ts --maxWorkers=1
pnpm exec vitest run tests/browser-runner.test.ts tests/public-source.test.ts tests/wo8-color-pairing.test.ts --maxWorkers=1
```

Add the newly created T01 test and any new meaningful regressions to their task's command. A new `.test.ts` is discovered by Vitest; a new browser `.spec.ts` must also enter the browser manifest.

### Real renderer/full-App split tests (otherwise skipped)

```powershell
$repairSplitKeys=@('GEN_SPLIT_RENDERER_BROWSER','GEN_SPLIT_APP_BROWSER','GEN_TEST_BROWSER_CHANNEL','GEN_E2E')
$repairSplitBefore=@{}
foreach($repairSplitKey in $repairSplitKeys) {
  $repairSplitBefore[$repairSplitKey]=[Environment]::GetEnvironmentVariable($repairSplitKey,'Process')
}
try {
  $env:GEN_E2E='1'
  $env:GEN_SPLIT_RENDERER_BROWSER='1'
  $env:GEN_TEST_BROWSER_CHANNEL='msedge'
  pnpm exec vitest run tests/split-workspace-renderer.test.ts --maxWorkers=1
  if($LASTEXITCODE -ne 0) { throw 'Split renderer checks failed; retain the failure receipt.' }
  Remove-Item -LiteralPath Env:GEN_SPLIT_RENDERER_BROWSER
  $env:GEN_SPLIT_APP_BROWSER='1'
  pnpm exec vitest run tests/split-app-browser.test.ts --maxWorkers=1
  if($LASTEXITCODE -ne 0) { throw 'Split App checks failed; retain the failure receipt.' }
} finally {
  foreach($repairSplitKey in $repairSplitKeys) {
    [Environment]::SetEnvironmentVariable($repairSplitKey,$repairSplitBefore[$repairSplitKey],'Process')
  }
}
```

The finally block restores prior environment values even on failure. Renderer/full-App split suites own their isolated fixtures; do not point them at the user's server. Full-App split suite currently owns port 5598; chat-view-modes owns 5491.

### Named browser suites and final App guard

Use `pnpm test:browser -- --suite <name>`. Relevant names: chat-view-modes, sidebar-collapse, sidebar-shared-menu, frontend-refinement, shared-panels, short-tool-overflow, conversation-scroll, workspace-host, native-browser-bounds, settings-leaf-selects, compact-settings, compact-model-picker, context-connections, agents-workspace, artifact-settle, task-interface, plan-presentation, root, files-reading, project-search, browser-action, terminal-read, file-checkpoints, memory-recovery, side-chat, usage-context and wo8. Use additional registered owners for retained controls found in T15; the list is not the audit boundary.

`subscription-accounts.spec.ts` belongs to compact-model-picker; do not count it twice through overlapping configurations. settings-leaf-selects owns its three controls/select/loading specs. agents-workspace must use actual App after T10; a candidate transform alone is insufficient. `pnpm test:browser -- --suite <name> --list` checks discovery, **not execution**.

### Viewport, state and evidence matrix

| Dimension | Required cases |
| --- | --- |
| Desktop space | 1920x1080, 1440x900, 1024x768; sidebar open/closed; four-card target measured by actual content width. |
| Constrained space | 1280x600 short window; 390x844 fallback; real 280px and 320px tools/summary/split containers. No claim that four cards fit these narrow sizes. |
| Scale/theme | Native app zoom 100/125/150%; actual Windows display scaling recorded separately; dark/light/system, reduced/off motion, supported text sizes, forced colors where available. Browser viewport resize is not physical DPI proof. |
| Data | Empty, typical, very long/unbroken labels/prose/code/tables, deep branches, 8 and many agents, history gaps, several parked/floating views. |
| Transitions | First mount, refresh, stream, user collapse/expand, virtual unmount, hide/reopen, reload, workspace/profile switch, pending Send/Stop, cancel/retry, blur/lostcapture. |
| Failure | API/read/write rejection, delayed/late A success/error after B, invalid saved metadata, stale revision, corrupt/unavailable sibling entry, denied capability, failed native cleanup. |
| Evidence | Unit/pure helper, standalone component browser, actual-App synthetic browser, native Electron, physical display scale, live auth, live inference, independent review and user visual acceptance recorded independently. |

Use representative pairwise cases across dimensions, plus each task's explicit regressions; do not substitute one desktop screenshot for all rows or create an uncontrolled Cartesian screenshot loop.

## Completion and continuation contract

- A requirement is accepted only with its real consumer effect and required proof class. A click handler, successful settings command, changed CSS variable, static string check, skipped suite or author's screenshot description is insufficient.
- Every confirmed related bug must be fixed; every static candidate has a meaningful reproduced/disproved/intentional/external-gate disposition. Undiscovered bugs cannot be ruled out with mathematical certainty, so report the audited inventory and exact coverage rather than “no bugs exist”.
- If interrupted, report last verified HEAD, completed/open task IDs, exact dirty/owned files, next RED/GREEN command, outstanding review and blockers. Preserve the code and evidence; do not reset/revert concurrent work or turn an incomplete task into completed.
- Handoff package contains this Markdown, the 33 reference PNGs and their SHA-256 manifest. Keep relative references together. A source checkout is still required; the bundle contains no app credentials/profile data.

---

The remaining sections preserve the design authority and original reproduction evidence. The explicit task decisions above resolve the older outline's alternatives.

## Goal and authority

Make all 18 reported areas behave predictably, reduce controls, and give conversations most of the available space. A successful result lets the user follow several agents, move independent chats into real splits, find working settings, and connect subscriptions through supported provider flows.

The user's screenshots and numbered requirements are the visual and behavioral authority. The user confirmed **in-app floating panes and splits**, without adding separate Windows desktop windows. Keep Workspace, All Agents, and Company; retire Code Review, Research, Custom, and Visuals. Existing user records must survive feature removal.

This is an Operate interface. Preserve Gen V1's neutral dark identity, readable Inter text, existing shared controls, and light/system choices. The supplied T3 examples determine information hierarchy and control density. The design-md Linear reference supplies compatible restraint, not its marketing page composition or a replacement palette. UI/UX Pro Max's generated newsletter layout is inapplicable and is rejected. Emil's guidance applies to direct manipulation, focus, reduced motion, and concise feedback; repeated keyboard navigation is immediate.

## Baseline and evidence limits

- Repository: `C:/Users/user/Documents/Generative Harness`, branch `main`, HEAD `055007ff9ab43fc24cfbc0af76b0b4cea3db473d`, package version `0.6.5`.
- Two pre-existing untracked plans are preserved: `2026-11-10-frontend-fixes.md` and `2026-11-10-gen-maritime-dual-path.md`. Their proposed fixes are not completion evidence.
- The initial development URL had no listening server. A temporary frontend-only Vite server on port 5389 ran with `GEN_E2E=1`; its API proxy was disabled. Browser reproductions used synthetic intercepted API data, the current real App renderer, and Edge via Playwright. No authentication, credentials, production data, or model calls were used.
- Shared-preview setup hit a missing optimized-module import and then `createRoot is not a function`; subsequent full-App reproductions used the existing Playwright fixture. The scrollbar measurement used the existing frontend-refinement fixture.
- Root personally ran six focused unit suites: **57 tests passed**. The chat-shell investigator separately reported **47 passing tests** across four suites. These overlap and must not be added together.
- None of those passing tests establish that these 18 issues are fixed. Several current assertions require the unwanted behavior.
- No native Electron reproduction, physical-DPI validation, live subscription sign-in, hosted checks, or final user visual acceptance has occurred.

### Failures personally reproduced

| Before | Proposed after | Evidence / why |
| --- | --- | --- |
| Detach A, then select B: popup title changes from `Chat view modes` to `Second independent thread`. | Detached A remains pinned; B opens in main. | Full-App synthetic A/B reproduction. `ChatView.tsx:19` owns geometry rather than thread identity. |
| During resize, displayed width grows 350 to 418px while content client width remains 348px; transform X scale becomes 1.19429. | Actual bounds reflow while text scale stays 1. | Full-App pointer reproduction. `ChatView.tsx:105` scales all descendants. |
| Dock action leaves `position: fixed` and zero `.split-pane` elements. | Dock inserts a pane and reduces neighboring content bounds. | Full-App dock reproduction; current popup is an overlay. |
| Collapse long evidence: artifact remains 2432.97px high; hidden region wrapper retains 2320.38px. | Artifact shrinks to its visible contents. | Full-App disclosure reproduction. `TaskDisclosure.tsx:41-53` reserves expanded extent. |
| Scrollbar has a continuous 4px track, 12px thumb, and no tick background. | Thin ticked rail and small indicator matching the supplied reference. | Existing rendered scrollbar fixture and computed styles. |

The sidebar collapsed and reopened successfully in the same 1440x1000 browser fixture, including center-point hit testing. **#15 remains unreproduced** in that environment; inspect desktop titlebar stacking, split/floating overlays, saved layout, pointer and keyboard paths before changing it.

### Current T3 comparison

The settings investigator inspected installed **T3 Code 0.1.9** at `C:/Users/user/AppData/Local/Programs/t3code/resources/app.asar` and `server.asar`, including compiled settings search, layout, provider detail, and add-provider modules. No current TypeScript checkout or source maps were located. This is installed-version evidence, not latest-upstream parity.

Retained TypeScript under `C:/Users/user/Documents/Gen UI Implementation/UX Rebuild v5/SETTINGS-source` matches the three hashes in `third-party/t3code/README.md` at upstream pin `8760d063e903406c8e8f695b0852c0a15fc1e00f`. Gen already selectively adapted that older presentation.

| Before | Proposed after | Why |
| --- | --- | --- |
| Twelve categories exist, but separate parent/child filters can disagree. | One searchable settings registry; selecting a result opens and highlights its row. | T3 search locates an actionable target. |
| Long provider/account controls and unrelated readiness probes appear together. | Provider list plus selected-provider detail; status and Connect come first. | T3 separates selection, identity, setup, runtime and advanced information. |
| Index membership labels a setting working even when no consumer exists. | Each exposed control has a persisted effect test or truthful platform scope. | Saving a preference is not proof it affects the application. |
| Active sign-in controls depend on renderer-local flow IDs. | Reopen recovers the active flow, its status, and Cancel action. | Settings visibility must not determine login ownership. |

## Architecture decision

Use existing canonical split view ownership with a renderer-local floating placement keyed by view ID. Reuse `WorkspaceSplitLayout`, the split reducer, shared composer state, and the full embedded App conversation renderer. Keep one mounted body per view under the same rendering plane so geometry changes preserve draft, caret, IME, scroll, artifact and native-browser identity.

Alternatives considered:

1. Extend the current ChatView popup with its own thread capture and docking callbacks. Smaller first patch, but duplicates the existing placement owner and leaves two behavior systems to reconcile.
2. **Recommended: existing split ownership plus local floating placement.** Fits the confirmed in-app scope and reuses four-edge split operations and shared composers.
3. Add floating geometry to the server split contract. Unnecessary for the requested behavior and would broaden contracts, repositories, profiles, migrations, and API changes. Reconsider only if floating arrangements must synchronize between devices.

Local floating geometry and view IDs must restore together from one versioned record. On reload, reconcile it with durable split state before mounting: valid matching parked views restore; views already docked win over stale floating records; missing bindings fall back safely. Existing view records remain durable. Do not duplicate message ownership or create a second transcript store.

### Chat invariants

- Capture A's canonical thread/account owner before detaching. Release its main placement and show the simple main empty state.
- Main selection has an explicit empty state. `selectedId = null` must not revive `snapshot.activeThreadId` through App's fallback selection.
- Selecting B changes only main. A retains its title, history, resources, pending operations and draft. Focusing A does not change the main navigation target.
- Selecting a thread already floating or docked focuses its existing canonical view and leaves the main conversation unchanged; it never duplicates or silently relocates that view. Keep the main destination independent from whichever pane currently has focus.
- The move-grip menu includes **Return to main**. It returns a floating/docked view to the main pane; an occupied main view is parked with its draft intact. Returning the last floating view removes its floating entry while retaining the versioned main-pane/selection record. Dropping away from an eligible target keeps the view floating.
- Each thread has one shared composer owner. Send, Stop, retry and uncertain-send reconciliation target that owner, including when views are parked or moving.
- Dock at left/right/top/bottom relative to the target pane. Left/right changes columns; top/bottom changes rows. Siblings occupy disjoint bounds with a resizable divider.
- Drag translation follows the pointer; resize updates real width/height. Never scale readable content to implement resize or placement animation.
- The six-dot move grip is the sole placement control. Its pointer path detaches/moves/docks; its keyboard activation opens placement choices through the existing ActionMenu. Escape cancels and returns focus. Edge handles remain for resizing.
- Detached chrome contains the title and move grip, transcript, and compact composer. Essential Send/Stop and model/account identity remain available; project selection, draft management, Changes, PR creation and advanced composer controls belong in main or contextual menus.
- A dock hint appears only near an eligible target, previews the resulting pane footprint, uses a restrained boundary/tint, and disappears on drop/cancel/blur. No permanent tall blue rail.

## Eighteen-item acceptance ledger

Every bug gets a failing reproduction before its fix. Requested deletions get an explicit presence baseline and a failing absence check. Status below describes today's evidence, not completion.

| # | Requested outcome | Initial evidence | Acceptance check |
| --- | --- | --- | --- |
| 1 | Reference-style scrollbar. | Rendered fixture confirmed thick continuous rail. | Thin ticked rail; small indicator; accessible hit area; keyboard/track/drag work; no duplicate native rail; reading position survives stream updates. Check main, floating, split and agent histories. |
| 2 | Independent detached chat; empty main until another selection. | A/B failure reproduced. | Detach A, select B, retain separate history/drafts; synthetic Send/Stop envelopes target exact A/B IDs; no automatic fallback reopens A. |
| 3 | One move control and real directional splits. | Overlay dock reproduced; four-edge split engine exists. | Drag/keyboard placement left/right/top/bottom; sibling rectangles do not overlap; divider resizes both; movement and cancellation retain editor and artifact identity. |
| 4 | Resize reflows content normally. | Scale distortion reproduced. | Continuous resize changes layout bounds, keeps transform scale 1 and font metrics stable, wraps controls, clamps to usable bounds, and retains selection/IME. |
| 5 | Remove Layouts/Panels menus; one panel toggle. | Source-confirmed visible triggers. | No layout chooser or Panels dropdown in supported navigation; one labelled icon toggles the secondary surface without destroying its contents. |
| 6 | Replace large right-panel tab bar with compact surface UI. | Source-confirmed ten-tab strip. | Empty pane has surface launcher; opened tabs plus a single add menu; no horizontal overflow strip of unopened tools; keyboard works. |
| 7 | Remove right-sidebar X. | Source-confirmed control. | No drawer-level X. Shared panel toggle hides/reopens it and preserves active tool state/focus. |
| 8 | Remove chat switch-layout button; retain move grip. | Source-confirmed menu. | No Switch layout control/shortcut cycling layouts; one discoverable move grip with pointer and keyboard alternatives. |
| 9 | Replace oversized blue docking area. | Source-confirmed fixed 92px hint. | Hint corresponds to the real prospective split, appears only during eligible placement, and clears after drop/cancel/blur. |
| 10 | Organized, working settings modeled on T3. | Installed T3 and Gen source compared; concrete behavioral gaps found. | Search reaches actual rows; groups and aligned label/help/control rows; each exposed control passes effect + persistence + reopen tests, with platform differences explicit. |
| 11 | Four compact agent conversations per desktop row. | CSS fixes columns at 460px, minimum 420px, horizontal strip. | Four cards fit available desktop content width at 1440 and 1920 with sidebar visible, no horizontal strip scroll. Transcript gets at least two thirds of usable card height. Composer starts at one line and caps growth; only essential send/stop controls. Two/one-column continuation at narrower widths; 14px default/minimum text honors larger user preferences. |
| 12 | Delete Code Review, Research, Custom, Visuals. | Entry points, backend ownership, installed plugin and persisted schemas mapped. | Removed from navigation, creation, routes and exclusive shipped modules; installed Visuals contribution deactivated. Shared Diff/Changes/PR, generic plugins, and saved records still work. Legacy active presets load into an available Workspace. |
| 13 | Collapse shrinks the entire container. | Blank-space failure reproduced. | Long answer, nested children, sibling evidence and artifact outer bounds shrink to visible content. Following content moves normally for deliberate collapse; state and editing identity survive reopen. |
| 14 | Remove automatic topic footer textboxes. | Generation guidance/examples append Form+Input; actual saved artifact still needs identification. | New topic generation and reviewed examples omit the automatic question footer. Existing matching redundant footer nodes are suppressed conservatively without discarding stored text. Genuine task, note, signing and planning fields remain. |
| 15 | Sidebar expand works. | Browser fixture passed; reported desktop failure open. | Reproduce original failed path first; verify pointer hit testing, keyboard, rapid toggles, split/floating overlays, native drag regions, saved widths and 100/125/150% zoom. |
| 16 | Readable compact plan interface. | Source defaults every step/agent detail open and forces nowrap toolbar spans. | Summary leads; active/waiting work visible; completed details start collapsed; user disclosure choices survive updates. Long titles/results/requirements fit actual narrow tools and summary panes with no inaccessible controls. |
| 17 | Purposeful colors throughout. | Existing semantic tokens have inconsistent consumers. | Running blue, waiting/needs-input amber, completed green, failed red, ready/stopped neutral; text/icon always accompanies color. Project accents and focus/selection do not redefine statuses. Verify light/dark and contrast. |
| 18 | Clear ChatGPT/Claude subscription connection UX. | Existing adapters and local flow-recovery/model-refresh gaps traced. | Select provider, see truthful state, Connect using its supported flow, recover cancel/retry/reopen, refresh models after completion, and retain existing thread/account pins. Local authentication, entitlement and successful inference are distinct states. |

## Settings and provider behavior

Keep the existing modal, shared Select/ActionMenu, independent content scrolling and native keyboard behavior. Use a single registry for row ID, category, group, search terms, target and platform scope. Remove `settingAvailability()` membership as an assertion of functional support.

The registry audit must cover every currently visible setting, not just these known examples:

- `showThreadDetails` is stored but has no display consumer. T07 wires a compact optional metadata line from existing bound facts; the control will have an actual visible effect.
- Time format affects checkpoint/output times but not all advertised timestamps. Share a formatter across displayed absolute times or narrow the wording to its verified scope.
- Browser notifications currently request permission without a delivery consumer. T07 makes system notifications explicitly desktop-only and keeps real in-app notifications available in the browser; it does not add a new browser delivery feature or ask for unused permission.
- Diff preferences currently affect before/after comparisons, while unified Git/checkpoint diffs use plain preformatted text. T07 labels/tests their recorded-comparison scope and preserves faithful unified source patches without adding an unrequested parser.
- Search `accounts`, `prompt font`, and `preview` must reveal actual matching controls rather than a positive count with an empty child panel.
- Verify shortcut behavior in Workspace and All Agents separately. Writes must preserve unknown stored preferences and wait for acknowledged persistence before handoff.

Providers use a compact list and selected detail. Show identity/status and one primary Connect/Reconnect action before runtime/advanced data. Probe only the selected provider/account, with explicit refresh for the rest. Recover active login flow IDs/status from the host after closing/reopening Settings. Refresh available models automatically after confirmed successful completion.

Reuse existing profile isolation, fixed provider launchers, account CRUD, task binding and teardown holds. ChatGPT's current Pi route reports configured credentials, not verified identity or entitlement; label that fact accurately. Claude identity-bound profiles currently cannot sign out/reconnect in place; offer a new named connection until a supported signout exists.

Official documentation checked on 2026-11-14 distinguishes ChatGPT subscription sign-in from API-key billing ([OpenAI authentication](https://developers.openai.com/codex/auth)). For Claude, retain the unmodified published runtime and provider-owned sign-in; do not implement a Gen-owned Claude.ai credential/token flow ([Claude Code authentication conditions](https://code.claude.com/docs/en/legal-and-compliance), [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)). Verify the actual adapter against these supported paths before promising live success. No silent API billing fallback.

## Feature removal and saved-data compatibility

Delete exclusive product UI and execution paths for the four retired workspaces after tracing callers. This includes creation/navigation entries, exclusive imports, route registrations, unused packages/assets/exports, associated fixture entry points, capture manifests and browser-suite registrations. General Git code review operations and task research capabilities used inside ordinary conversations are not the retired dedicated workspaces.

Do not simply delete retired values from `workspacePresetSchema`: it parses saved canvases and profiles and would reject otherwise valid workspaces. Separate accepted legacy reads from current allowed creation. Preserve old records and route unavailable active presets safely into Workspace. Removing the Layouts feature removes its visible chooser and exclusive operations; retain only compatibility/placement code still needed by current layouts.

Visuals also exists as an installed contribution outside the repository. Use the existing deactivation mechanism, retaining installation/configuration/data. Deleting `plugins/personal-visuals` source alone is insufficient. Another installed plugin must continue working.

For existing topic footer removal, inspect the actual artifact spec and binding/action identity before choosing a compatibility rule. Never delete Input/Form components globally, match merely on English placeholder text, or discard userStates/journal values. If safe node identity is unavailable, identify the original artifact before applying a migration.

**Required pre-fix evidence for #14:** the generated-content owner must open the affected topic in the user's actual local application and capture its artifact ID, revision, spec, node ID, bindings and action references read-only into a synthetic regression fixture with private content removed. That saved artifact has not yet been identified. Changing generation guidance can proceed after its own reproduction, but existing-artifact suppression and final acceptance of #14 remain blocked until this identity evidence exists. This is an execution evidence gate, not permission to guess a migration rule or ask the user to find internal IDs.

## Delivery sequence and ownership

Each delivery is a small coherent PR with its own reproduction, fix, relevant checks and independent review. One integration owner owns `App.tsx`, `WorkspaceHost.tsx`, `WorkspaceControls.tsx`, persisted preset compatibility and shared test manifests. Parallel leaves receive explicit file ownership and do not edit these hotspots.

1. **Chat ownership and placement — #2, #3, #4, #8, #9.** Establish explicit empty-main state, capture a canonical floating owner, preserve shared composer/draft ownership and move through existing split commands. Replace resize scaling and old layout controls. Cover renderer-local geometry restoration and cancellation before further shell work.
2. **Navigation and secondary surfaces — #1, #5, #6, #7, #12, #15.** Remove retired workspaces and layout UI with compatibility reads; replace the panel strip with active tabs/add menu and a single toggle; apply the scrollbar reference across chat hosts; resolve sidebar failure only after its actual reproduction. Check installed Visuals removal and shared Git/plugin behavior.
3. **Settings behavior and organization — #10.** Build the row/effect inventory, unify search targeting, fix persistence/effect/platform gaps, retain existing modal and primitives, and adopt T3 grouping and row composition. Test every visible option through its real consumer.
4. **Subscription connections — #18.** Add provider master/detail, truthful readiness, host-owned flow recovery, explicit cancel/retry and post-login model refresh. Independently review auth boundaries; no unrelated adapter rewrite.
5. **All Agents density — #11.** Four-column desktop grid with vertical continuation; update virtualization, focus navigation and scroll restoration assumptions. Reduce composer chrome and preserve send/Stop/follow-up ownership and bounded transcript subscriptions.
6. **Generated conversations and plans — #13, #14, #16.** Remove permanent collapsed-height reservation, remove automatic question footers safely, and compact plan summary/detail behavior. Keep rich task controls, journal restoration, focus, reading anchors and stale-update fences.
7. **Semantic consistency and integrated acceptance — #17 plus all 18.** Apply existing fixed semantic token pairs across sidebar, plans, agents, context, inbox and task status. Complete the bounded cross-surface regression matrix and user-reference visual review. Token meanings are fixed before visual work in earlier deliveries; this final pass reconciles their consumers.

Deliveries 3–6 can be researched/tested in independent files after shell interfaces are settled. Integrate in dependency order, and never merge a leaf solely because its standalone fixture passes.

### Primary source and test map

| Responsibility | Existing implementation | Tests to extend or replace |
| --- | --- | --- |
| Chat ownership and geometry | `App.tsx`, `WorkspaceSplitLayout.tsx`, `split-thread-placement.ts`, `FloatingWindow.tsx`, `packages/ui-shell/ChatView.tsx`, core split reducer | `chat-layout`, `split-workspace-layout`, `split-thread-placement`, `split-tool-placement`, `split-app-browser`, `split-workspace-renderer`, `chat-view-modes.spec.ts` |
| Shell, panels, sidebar | `WorkspaceControls.tsx`, `WorkspacePanel.tsx`, `WorkspaceHost.tsx`, `ShellSidebar.tsx`, `shell.css`, `workspace-split.css`, `ChatScrollIndicator.tsx`, `chat-scroll-indicator.css` | sidebar-collapse, frontend-refinement, shared-panels, right-tools, workspace/preset and installed-plugin regressions |
| Settings and connections | `Settings.tsx`, `settings.css`, `AppearanceSettings.tsx`, `Connections.tsx`, settings registry/data/operations, account-auth/account-login and runtime-login | settings-supported/search-filter/operations, preferences, account/auth/login suites; settings-controls/leaf-selects/loading and subscription-accounts browser suites |
| Agent grid | `agents-workspace/AgentsWorkspace.tsx`, `agents-workspace.css`, controller/composer hooks | agent controller/composer/follow-up integration tests and `agents-workspace.spec.ts` |
| Disclosure and generated footer | `TaskDisclosure.tsx`, `Artifact.tsx`, `styles.css`, `packages/ui-catalog/index.ts`, `scripts/review-fixtures.ts` | artifact-settle, artifact-style, task-interface, generated task fixtures and journal recovery |
| Plan and status | `PlanStatus.tsx`, `plan-timeline/TimelineRows.tsx`, `timeline.css`, semantic tokens and status consumers | plan-timeline-ui, plan-presentation, narrow integrated panes, `wo8-color-pairing.test.ts` |

Known tests to change deliberately: chat resize tests require unchanged layout width during drag; artifact-settle requires following content movement at most 1px even after intentional collapse; agent tests require horizontal strips; plan UI expects eight details initially open. Replace those assertions with the requested behavior while preserving their draft, restoration, access and stale-response protections.

## Verification and completion rules

For each item record: exact HEAD/runtime, reproduction steps, expected/actual result, failing assertion or presence baseline, changed owner, focused GREEN evidence, and remaining native/live/visual limits. An issue that cannot be reproduced stays open with the tested environments listed.

Use the existing unit and Playwright infrastructure. Root baseline command already run:

```powershell
pnpm exec vitest run tests/chat-layout.test.ts tests/split-workspace-layout.test.ts tests/split-thread-placement.test.ts tests/settings-supported.test.ts tests/settings-operations.test.ts tests/compact-settings.test.ts --maxWorkers=1
```

After relevant fixes: focused tests, `pnpm typecheck`, `pnpm lint`, `pnpm test:ui-guard`, `pnpm build`, and applicable browser suites. Run the Impeccable mechanical detector once over finished UI targets, then one batched visual inspection and at most one confirmation round. Do not install dependencies, update the skill, or run paid providers as a side effect of planning.

Cross-surface coverage: main/floating/docked/split chat; empty and busy right surfaces; sidebar collapsed/expanded; 4 and many agent cards; long text/tables; nested disclosures; long/deep plans; settings search/select/failure/reopen; provider pending/cancel/expiry/failure/success; old saved presets/profiles; unrelated installed plugin.

Geometry matrix: 1920x1080, 1440x900, 1024x768, short 1280x600, narrow fallback at 390x844, and actual 280–320px secondary panes. Native acceptance includes 100/125/150% app zoom and Windows display scaling. Check dark/light, reduced motion, keyboard-only operation, forced colors where supported, IME composition, streaming, stale outcomes, pending sends and draft restoration. Four-across is a desktop target; narrower windows reflow rather than shrink text.

The expanded similar-problem sweep is mandatory across every retained registered surface, visible primary control, catalog family and shared consumer in T15/T16. All confirmed related defects enter the same repair ledger and are fixed; intentional matches and unavailable integrations need explicit evidence/disposition. This defines auditable coverage without claiming that no undiscovered bug can exist.

Completion means all 18 ledger entries and every confirmed related defect have their required passing evidence, T15/T16 inventories are complete, the integrated application passes, native-only reports have been verified in Electron, and the supplied visual references have been checked. Live sign-in and an inference probe are separate explicit acceptance steps with the user's own credentials and any required usage authorization. If an external provider or native condition remains unavailable, name that open gate; do not call the harness 100% verified.

## Execution authorization and evidence gates

The confirmed platform choice is in-app panes. T00–T17 now define the explicit implementation handoff: split ownership, independent main-pane identity, local floating metadata, compact T3-style controls/settings and legacy record preservation. This revision does not authorize application changes by itself; the receiving agent starts when instructed to execute it. R14's saved-artifact identity, R15's original native failure and required native/live acceptance remain evidence gates, not guesses left to the implementer.

The user requested updating Impeccable in a later turn. This pass used installed v4.5.2 and did not update it.

## Design check and investigation cleanup

A fresh architect checked the design and confirmed that all 18 numbers are covered, with no intrinsically contradictory acceptance rule. The check raised three questions: reselect/return behavior for placed threads, retrievable screenshot authority, and exact saved-artifact identity for #14. This revision resolves placement and screenshot access and records the artifact capture as a required pre-fix gate. The checker did not approve implementation or verify runtime behavior.

During this expanded handoff pass, three read-only source investigators supplied the exact APIs/callers and 14 additional candidates recorded above. A separate documentation reviewer found two HIGH handoff gaps: fresh/legacy Workspace mode did not explicitly enter the canonical renderer, and post-ack recovery was specified only for detach. T02 now fixes the default/migration entry with unseeded actual-App tests; T01 now defines pending intent/mainBasis authority, a six-row transition table and before/after-ack/final-write-failure tests. Mounted DOM/caret preservation is also explicitly separated from persisted reload recovery. These are corrections to the plan; no application code or future implementation has been certified by that review.

In the first design pass, four native subagent results were delivered and acknowledged. T3 `task_status` returned `task_not_found` for their native canonical task IDs, so no returned childThreadId or archive eligibility could be confirmed. This expanded pass also delivered and acknowledged its four native research/review results; native tools returned no T3 childThreadId mapping. No thread identities were guessed and no work was cancelled/deleted/archived for cleanup; the delivered results remain retained. The first pass's temporary frontend server and agent-opened browser tabs were closed; this documentation pass started none.

## Screenshot authority manifest

All 33 supplied PNG files below were confirmed present and copied unchanged to the sibling `gen-v1-harness-repair-reference/` directory, with a SHA-256 manifest. Keep this Markdown and that directory together when handing them off. References describe visual intent; they do not prove current application behavior. The numbered acceptance ledger above carries the original request into this document.

| Requirement | User-supplied references |
| --- | --- |
| 1 | [Current rail](gen-v1-harness-repair-reference/86390395-0dfe-4204-96c2-011ff1efaab1.png); [Desired rail](gen-v1-harness-repair-reference/67e3e833-e01a-47da-be2e-6c19365ccf9f.png) |
| 2 | [Current popup](gen-v1-harness-repair-reference/12e43bb4-bed6-45af-af07-700f294f7f4d.png); [Main before detach](gen-v1-harness-repair-reference/bd385f25-7c20-40f1-a398-267e943a4d93.png); [Main after detach](gen-v1-harness-repair-reference/530ff9cd-3116-4eec-bd90-4e580c2181a5.png) |
| 3 | [Move grip](gen-v1-harness-repair-reference/049246bb-2079-4bb8-987b-f5a4256cdceb.png); [Vertical split](gen-v1-harness-repair-reference/72ee3f0f-bf48-48a0-bb3c-6f691163336b.png); [Horizontal split](gen-v1-harness-repair-reference/2935cef0-b4cc-429a-bcbb-b58f6bfb1657.png) |
| 4 | [Distorted resize](gen-v1-harness-repair-reference/f0a7b6e7-3488-4b99-84ae-5956bb9cd50f.png) |
| 5 | [Remove menus](gen-v1-harness-repair-reference/f1f97b09-c227-4b41-933c-c4c140d1f9c0.png); [Single panel toggle](gen-v1-harness-repair-reference/786eaa1e-1539-4757-8cf3-4742ee2367d8.png) |
| 6 | [Current tab strip](gen-v1-harness-repair-reference/805a0526-dfcc-4573-b58c-0f5792090c50.png); [Surface launcher](gen-v1-harness-repair-reference/8824ccc7-e447-47c8-8895-010eca7e07f2.png); [Active tabs and add menu](gen-v1-harness-repair-reference/e30fea8a-1635-4863-9124-0cebb37362f7.png) |
| 7 | [Remove drawer X](gen-v1-harness-repair-reference/ef7acb8b-16f5-42b4-9047-22c3d951df5c.png) |
| 8 | [Remove layout switch](gen-v1-harness-repair-reference/13d5693a-222b-49ad-8070-e6fe5ba8dc51.png); [Retain move grip](gen-v1-harness-repair-reference/cd07161c-2254-4910-ace8-94ea64883ffb.png) |
| 9 | [Current docking hint](gen-v1-harness-repair-reference/f69b0134-c310-43c3-b926-a90455262944.png) |
| 10 | [T3 general settings](gen-v1-harness-repair-reference/cd93383a-2dc4-4471-b592-1f76adde3677.png); [T3 providers](gen-v1-harness-repair-reference/fdebd0cd-abb4-402f-9b83-154276cfebe7.png); [T3 projects](gen-v1-harness-repair-reference/6322b37f-c838-4bd8-92e1-953228c547dd.png) |
| 11 | [Current agents grid](gen-v1-harness-repair-reference/2f2dfc60-61e6-4e2e-92f6-c5e0ee983b00.png); [Conversation emphasis reference](gen-v1-harness-repair-reference/bdc3938b-2195-4148-9438-6cb0b1204f3d.png) |
| 12 | [Retired workspaces](gen-v1-harness-repair-reference/1ccf2cbb-4e3f-4e09-b449-5f5222d7aa26.png) |
| 13 | [Expanded evidence](gen-v1-harness-repair-reference/c622d690-4379-49ff-8bf3-d8ad7c66a8bd.png); [Compact disclosure](gen-v1-harness-repair-reference/6ba35eb6-ddcf-496a-b38e-02d5841af5a1.png); [Retained blank height](gen-v1-harness-repair-reference/24163d74-1f6e-4baf-9fad-92346ad7ca5b.png); [Nested blank height](gen-v1-harness-repair-reference/3162730f-ba76-4515-8e20-a2f6a7cf1c7a.png) |
| 14 | [Topic footer](gen-v1-harness-repair-reference/bb9833cc-4217-4a65-a5a6-29651a5dd554.png) |
| 15 | [Sidebar expand control](gen-v1-harness-repair-reference/a3c710c4-d0d1-46eb-8e7c-4499852841a6.png) |
| 16 | [Plan detail overflow](gen-v1-harness-repair-reference/673e7e81-4bb1-48c3-adef-14300520d947.png); [Plan density](gen-v1-harness-repair-reference/b094769c-a86c-4d32-821c-b00f127f012d.png) |
| 17 | No separate attachment; apply semantic states across the supplied screens. |
| 18 | [Additional current sign-in surface](gen-v1-harness-repair-reference/32dd85c2-b12a-4bb4-9475-97af13890b7d.png) |

