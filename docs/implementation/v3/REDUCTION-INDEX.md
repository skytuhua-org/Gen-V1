# docs/implementation/v3 generated-bulk reduction index

Pilot reduction under issue #3760 (T02): the machine-generated log bulk that
accumulated under this provenance tree during the v3 milestone era was reduced
to the files that remain load-bearing.

## What was removed (third slice: residual uncited v3 platform evidence)

410 residual uncited machine-generated files (~14 MB) across `m05-platform-*/`,
`m05-review-inputs/`, `m03-final/` and `m14/`: CI-run screenshots, admission
logs and review fixture inputs. Every file verified unreferenced both outside
the provenance tree AND unbound by any in-tree verification receipt
(`boundedLogRef`/`artifactRef` cross-check); `m12-artifacts/` excluded because
benchmark tests pin its digests, and `m01-current-*` excluded because receipts
bind them.

## What was removed (second slice, same PR series)

499 machine-generated browser-run artifacts (~118 MB) under `m15-artifacts/` —
87 Playwright `trace.zip` recordings (~102 MB) plus their run-scoped JSON,
markdown and PNG companions. These files are referenced by the historical M15
receipts (`M15-verification.json`, `M15-artifacts.json`, `M15-evidence-plan.json`)
as evidence-of-record; those receipts describe what existed at milestone time
and remain valid history — the referenced bytes live in git history at the
recorded SHAs. The milestone-scoped evidence workflows (`m15-evidence.yml` and
siblings) trigger only on pushes to their milestone branches, never on main,
so no live control reads this tree. Issue #1336 cross-references this pass.

## What was removed

3,525 uncited machine-generated log and artifact files (~56 MB, ~582k lines)
under `m05-logs/`, `m15-logs/`, `logs/`, `m05-review-inputs/` and the uncited
portion of `m15-artifacts/`. These were session transcripts, command logs and
run artifacts generated during milestone execution. Git history preserves every
byte; nothing is unrecoverable.

## What was preserved and why

Every file cited from outside the provenance tree — by tests, verification
scripts, GitHub workflows, `docs/progress.md` and other documentation — remains
in place, including:

- Top-level milestone receipts (`M01`–`M15` verification and source-lock JSON,
  plans and completion records) cited by `docs/progress.md` acceptance checks.
- `m01-current-*` snapshot directories referenced by compatibility verification.
- `m12-artifacts/` and `m14/` referenced by exact name in tests and scripts.
- `m15-artifacts/` entries cited by evidence-verification scripts and tests.
- `audits/` heads referenced by the m01-m03 audit workflows.

## Controls

The machine verification controls (`tests/m05-evidence-inventory.test.ts`,
`tests/m15-source-inventory.test.ts`, `scripts/verify-m05-evidence.ts`,
`scripts/m15-evidence.mts` and related suites) operate on self-contained
temporary fixtures and do not depend on the bulk contents of this tree; they
continue to verify the evidence pipeline itself. The reviewed public-source
allowlist in `scripts/public-source-files.json` was pruned in the same change:
entries naming removed files were dropped (1,219 entries), because the
import-closure verification in `tests/public-source.test.ts` reads every listed
TypeScript input. The allowlist otherwise continues to gate publication exactly
as before.

## Rule going forward

New milestone evidence belongs in the minimal canonical receipt form (the
top-level verification JSON plus cited artifacts). Bulk session logs are not
tracked in the repository; attach them to the relevant issue or evidence
bundle instead of committing them.
