# M03 windows-appcontainer-v1 lifecycle validation and proof regeneration

Status: **candidate, not activated, not approved.**
- `reviewerApproval` stays `false`.
- There is no independent security-owner approval and no operator source-lock
  approval.
- The default approval verifier always returns `false`, so production
  composition holds.

## Pre-activation fixes in this slice

- **Unconfirmed natural-exit cleanup (review 6147547630, M1).** Previously, when
  backend cleanup failed after a natural exit, the transport still reported the
  exit as a normal exit.
  - The exit is now reported with `cleanupConfirmed: false`.
  - `terminate()` keeps resolving `false`, without memoizing the failure, until
    cleanup is confirmed.
  - At the host level, the lease goes `FAILED`, then `disable()` returns
    `UNKNOWN`. A new activation is fenced with `INVALID_STATE`. The lease is
    never `STOPPED`.
- **Read/write root overlap (review comment 7339174468).** The AppContainer
  worker launcher now runs the same canonical `assertWritableNamespaceDisjoint`
  guard as the Docker launcher before any backend launch. The guard rejects:
  - equal roots
  - nesting in either direction, for both the package directory and the worker
    bundle directory against the data directory
  - case-only aliases on Windows

## Lifecycle matrix

All rows use a synthetic confined backend
(`tests/windows-appcontainer-worker-lifecycle.test.ts`). They exercise the real
`IsolatedExtensionHost`, `IsolatedWorkerSession` and AppContainer worker
transport.

| Row | Expected | Status |
| --- | --- | --- |
| Natural exit, cleanup fails | exit has `cleanupConfirmed:false`; `disable()` returns `UNKNOWN`; activation fenced | PASS (synthetic) |
| Graceful `SHUTDOWN`, cleanup fails or succeeds | `unconfirmed` or `stopped` | PASS (synthetic) |
| Disable with an in-flight call | call rejects `WORKER_EXITED`; confined tree terminated; `STOPPED`; data store kept; `retainedData:true` | PASS (synthetic) |
| Restart after proof or approval revoked | `HOLD_PLATFORM_PROOF` or `HOLD_BACKEND_SELECTION`; zero launches; development transport never used | PASS (synthetic) |
| Worker entry or Node runtime mutated between generations | `EXECUTION_BINDING_CHANGED`; zero launches | PASS (synthetic) |
| Root overlap variants | `CAPABILITY_DENIED`; zero backend launches; disjoint roots launch | PASS (synthetic) |
| Non-Windows host | `HOLD_PLATFORM_PROOF`; zero launches | PASS on Linux CI only (skipped on Windows) |
| Native kill, natural exit and stdin transport | no `gen-m03-*` staging left | PASS natively in `windows-appcontainer-host-wiring.test.ts` |
| Native lifecycle under the packaged launcher | — | **BLOCKED**: needs #3201 merged, then a packaged build |
| Revocation while running | — | **HOLD**: config is read once at startup, so revocation takes effect on restart only. Live revocation needs the approval verifier (V1-V3). |

## Native proof regeneration

The proof was regenerated after #3195 merged, in #3207 (not merged):
- **Source:** `main` at `2ca58bd67`.
- **Account:** a temporary account in `Users` only, at Medium integrity, not
  elevated and not an administrator.
- **Result:** 31/31 PASS.
- **Launcher:** `a750d673…`, reproduced by an Administrator rebuild.

That run followed this procedure. Repeat it whenever the launcher, backend or
proof-script source changes.

1. On `main` after the merge, with a clean worktree, run
   `pnpm exec tsx scripts/build-windows-appcontainer-launcher.ts`. Record the
   digest.
2. Create a temporary local account that is in `Users` only and not in
   `Administrators`. Start a Medium-integrity, non-elevated process as that
   account, for example via `seclogon`.
3. As that account, run
   `pnpm exec tsx scripts/prove-windows-appcontainer-backend.ts`. Pass
   `M03_SECOND_USER_FILE` for the `true-second-user` row.
4. Require all of the following:
   - 31/31 canonical rows `PASS`
   - `hostTokenContext` is `Medium`, `elevated:false` and
     `administratorsGroupMember:false`
   - `worktreeCleanBeforeProof:true`
   - the launcher digest equals the step 1 digest
5. Delete the temporary accounts and profiles, and stop `seclogon` if it was
   started.
6. Commit only the artifact in a focused PR. It remains candidate evidence:
   `candidateOnly:true`, `reviewerApproval:false`.

The proof is evidence for independent review only. It does not compose a
backend without a verified approval record.
