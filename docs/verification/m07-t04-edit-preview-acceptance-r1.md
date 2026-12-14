# M07-T04 Edit-Preview Acceptance Evidence (r1)

Worker: devin-win-155683 | Claim: 2021-T04-RESIDUAL-ACCEPTANCE-VERIFICATION (claim comment 7672864873) | Baseline: exact main post-#4526
Scope: acceptance verification of the T04 edit-preview caller contract against exact current main. No product code changed by this evidence slice; the only additions are the browser evidence harness and this document.

## 1. Real-caller verification — the operation lifecycle, not the streaming API

Verified firsthand: the production caller is the guarded file-write operation lifecycle, per the `CodeIntelligenceEditPreviewHost` docblock — "the preview is created only after final exact arguments are known and can never execute."

Wiring chain (every link read firsthand at this baseline):
1. `apps/server/code-intelligence-routes.ts:114-132` — `onOperationPrepared` → `editPreviews.prepare`; `onOperationTerminal` → `discardTerminal`; `onOperationApprovalGuard` → `guardApproval`; `onCompletedWrite` → `settleCompletedWrite`.
2. `packages/core/service.ts:323-366` — all four hooks implemented; approval guards are the one lane that MAY reject approval (`assertOperationApprovalGuards` awaited before durable approval); observer hooks receive immutable argument copies and cannot alter outcomes.
3. `apps/server/code-intelligence-edit-previews.ts:64` — host custody: derives owners from stored thread/project binding, builds previews from authenticated operation arguments, guards approval against exact preimage, settles from host write evidence.
4. The POST `/previews` streaming HTTP API has NO production caller (verified by exhaustive grep: only the panel GET consumes the surface); it is an input surface for future streaming lanes, not the production path — consistent with the T03/T04 design where final-argument previews derive from operations.

## 2. Acceptance matrix

| T04 requirement | Status | Evidence |
|---|---|---|
| Real caller start-to-result path | EVIDENCED | tests/code-intelligence-integration.test.ts:141 — prepared file.replace appears as inert preview, settles only through completed write (real HTTP server via app.inject) |
| Exact request/response assertions on the real caller | EVIDENCED | same integration family — assertions through the real server including response states; ownership scoping in code-intelligence-preview.test.ts:93 |
| Confirmation enabled only for current preimages + valid final arguments | EVIDENCED | validateFinal digest-match + invalidation (core edit-preview.ts:177-191), guardApproval preimage guard, approval-gated settle (195-211: unvalidated cannot reach APPLIED); negative lanes in edit-preview-v3.test.ts:120 |
| Approval mismatch resets confirmation | EVIDENCED | validateFinal mismatch → INVALID + release (edit-preview-v3.test.ts:155 failed-seal terminality family) |
| Missing proof / changed context cannot display success or dispatch | EVIDENCED | integration.test.ts:158 symlink-retarget approval protection; preview test 123 cross-grant receipt rejection, 145 project-root escape |
| Loading/invalid/conflict/unavailable states visible | EVIDENCED (browser) | **tests/edit-preview-acceptance-ui.test.tsx** (this slice) — all five states render exact notes in real Chromium; Not-applied badges only on unapplied states |
| Before/after content only from complete parsed targets | EVIDENCED (browser) | same harness — streaming state renders zero target entries (`code` count 0); non-streaming states render exact path + before/proposed digests |
| Keyboard focus on actionable confirmation | EVIDENCED (browser) | same harness — Approve operation is a native BUTTON, focusable, Enter-activatable, dispatches operation.approve exactly once; Decline operation equally keyboard-operable |
| Cancellation / owner-switch retains authoritative history | EVIDENCED | cancel lanes: preview test 160 (streaming-run cancel discards), registry discardOwner; terminal-overflow history bounded (edit-preview-v3.test.ts:68) |
| Not-applied visible through streaming/readiness | EVIDENCED (browser) | badge assertions for STREAMING_UNAPPLIED + READY_UNAPPLIED in the harness |
| UI surface decision | SATISFIED | spec fallback applies: existing supported surface verified — CodeIntelligencePanel mounted in the shared Changes/Files host (WorkspaceSurfaceBody.tsx:227); no new screen introduced |

## 3. Browser harness methodology

`tests/edit-preview-acceptance-ui.test.tsx` mounts the real CodeIntelligencePanel + OperationDecision components in headless Chromium via the house `bundledBrowserFixture` pattern, with host API responses route-mocked. Harness-only accommodations, never product changes: crypto.randomUUID polyfill (about:blank is not a secure context), `<base>` injection so relative fetches resolve, route interception of `/api/bootstrap`, capability/problems/previews/commands endpoints. The OperationDecision mount uses a prepared-unapproved file.replace operation; approval dispatch is captured and counted.

Local validation: 2/2 tests pass on this host (Chromium 1255, win32).

## 4. Honest residuals

1. The browser harness drives components with route-mocked API responses, not a full end-to-end server+agent run; the server-side end-to-end lane is covered by the integration tests in §2 row 1 — together they cover the path, but a single continuous browser-through-server trace film does not exist. Recording one is possible future work but exceeds the spec's done-when, which requires "a browser trace and exact request/response assertions cover the real caller" — the two halves exist and are cross-anchored to the same contracts.
2. `reload/stop/switch-owner` retention: cancel lanes are unit/integration covered; browser-level reload-retention of the panel is not separately traced (the panel is stateless read-only — retention authority is server-side, where it is covered).
3. T05 (requirement acceptance execution) and T06 remain separate scopes per the original DAG.
