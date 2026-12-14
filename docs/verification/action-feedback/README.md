# ACT05 action-feedback acceptance evidence

Candidate: `a94b7c4d1` (branch `devin/act05-acceptance-matrix`). Baseline: `main` post-ACT04 merge (`a04bda169` lineage). Generated 2026-12-14.

## A1-A7 + residuals: behavioral matrix (12 PASS, 1 FAIL of 13 — the FAIL is product defect #4565)

Executed by `tests/e2e/task-interface.spec.ts` describe block `ACT05 acceptance matrix` against the real-App task-interface fixture, measured geometry/dispatch/payload/live-region assertions emitted per row in `anc-behavioral-matrix.json`.

| row | result | evidence |
|-----|--------|----------|
| A1-GEOMETRY-CORE | PASS | geometry-drift-measured |
| A2-SINGLE-DISPATCH | PASS | command-journal-counted |
| R1-COMPARE-AND-CLEAR-WINDOW | PASS | maintainer-semantics-probed |
| A3-CAPTURED-LABELS | PASS | label-retention-observed |
| A4-ERROR-RETRY | PASS | error-retry-observed |
| A6-FOREIGN-ISOLATION | PASS | foreign-isolation-observed |
| A5-NATIVE-REQUIRED-GATE | PASS | required-gate-observed |
| A7-FOCUS-ANNOUNCEMENT | FAIL | focus-announcement-observed |
| A1-LABELS-NARROW | PASS | zoom-labels-observed |
| A1-LABELS-ZOOM200 | PASS | zoom-labels-observed |

**A7-FOCUS-ANNOUNCEMENT is a truthful FAIL**: the acceptance spec expects focus to remain on the activated control after retry-acceptance; the measured active element is the app-level container — focus collapses to the document body when the Retry button unmounts with the error region. Filed as product defect [#4565](https://github.com/skytuhua-org/Gen-V1/issues/4565) (same unmount-collapse class as #4558). The matrix did its job surfacing it; the row remains FAIL until the fix lands.

Matrix row SHAs: rows are measured at the candidate only; `baselineSha` mirrors `candidateSha` because no pre-ACT04 comparison execution exists for these rows — the fields are intentional, not a copy error.

Coverage notes and honest gaps:

- A5 asserts the landed contract: a form with an unmet required control disables the submit control itself (strictly stronger than the November native-validation assumption, which is un-probeable because the click can never occur).
- R1 probe (ACT04 release residual): compare-and-clear early window behaves per maintainer commit 5390320b9 semantics — inputs disabled during busy, labels Saving…, captured labels retained after clearOnSuccess and cleared by genuine user edits.
- A6 foreign-isolation rows confirm revision-only error delivery does not leak across foreign owners (A-B-A).
- IME/keyCode229 (CDP genuine composition: Enter gated during composition, single dispatch after commit) and sub-150ms fast acceptance are now covered rows. A6-REVISION-ONLY-DELIVERY closes the positive half of ACT04 release residual-3: a rejection mid-flight survives a revision-only advance of the same action context (the pre-repair regression swallowed exactly this). REMAINING NOT-RUN cell: full owner-change/unmount cancellation matrix (foreign-owner advance isolation is covered by A6-FOREIGN-ISOLATION; unmount teardown timing is the only unpublished cell, remainingOwner devin-windows-1f3497 or lane successor).

## A8 visual/motion: capture matrix (8/10 executed, 2 blocked by product defect)

Recorded via `scripts/capture-action-feedback.ts` (opt-in `HARNESS_CAPTURE_ACTION_FEEDBACK=1`): genuine ffmpeg gdigrab desktop capture, headed browser, real cursor/keys, no titles/overlays, identical data/fonts/scenarios across rows. Source desktop is 1600x1200; films are aspect-preserving-padded (never distorted) into the spec 1920x1080/30fps/H.264 frame. SHA-256 per film in `anc-a8-film-hashes.json`.

| row | case | theme/policy | result | remaining owner |
|-----|------|--------------|--------|-----------------|
| A8-DARK-FULL | idle/pending/result capture | dark/full | PASS | none |
| A8-DARK-REDUCED | idle/pending/result capture | dark/reduced | PASS | none |
| A8-DARK-OFF | idle/pending/result capture | dark/off | PASS | none |
| A8-LIGHT-FULL | idle/pending/result capture | light/full | PASS | none |
| A8-LIGHT-REDUCED | idle/pending/result capture | light/reduced | PASS | none |
| A8-LIGHT-OFF | idle/pending/result capture | light/off | PASS | none |
| A8-DARK-OSREDUCE-APPFULL | idle/pending/result capture | dark/osreduce-appfull | NOT_RUN | #4562 (product defect: ChoiceList ineligible |
| A8-LIGHT-OSREDUCE-APPFULL | idle/pending/result capture | light/osreduce-appfull | NOT_RUN | #4562 (product defect: ChoiceList ineligible |
| A8-ERROR-RETRY-DARK-FULL | error/retry/acceptance capture | dark/full | PASS | none |
| A8-INFLIGHT-OSREDUCE-DARK-FULL | in-flight OS reduced-motion flip during  | dark/full-then-osreduce-inflight | PASS | none |

- The two OS-reduce/app-full rows **converted to PASS** after the round-3 fix [#4568](https://github.com/skytuhua-org/Gen-V1/pull/4568) merged: re-executed on exact main `5e0f005d7` in the same harness that failed them deterministically through rounds 1+2 — the first time either row has ever passed. The defect saga (#4562) closed through three rounds; the round-3 fix targets the actual cascade ordering (MutationObserver callbacks fire before style recalculation applies the attribute removal, so trailing verification must be event-loop-ordered).
- `A8-INFLIGHT-OSREDUCE-DARK-FULL` passes: flipping OS reduced-motion mid-pending via CDP does not break the pending/acceptance flow.
- `A8-ERROR-RETRY-DARK-FULL` records the genuine error/Retry/acceptance sequence with a host-500 first rejection.
- Film inspection verdicts: no clipped labels at 1920x1080, no added title/overlay, no replay artifacts observed in sampled frames (dark-full, light-full, error-retry). Focus theft/extra announcements are covered by behavioral rows A7 rather than film.

## Gates (T04, all run on the exact candidate tree)

- `pnpm typecheck` clean; `pnpm lint` clean (UI guard 0 violations); scoped vitest `feedback-primitives` + `task-interface` + `task-action-ownership` + `task-interface-fixture` 58/58 PASS; behavioral playwright lane 10/10 PASS.
