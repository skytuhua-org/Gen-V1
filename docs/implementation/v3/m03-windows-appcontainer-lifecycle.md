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
| Revocation while running | owned generations revoked; no revival without full recomposition | Live revocation was added in host composition by #3224 (trust-anchor poll) and is tested synthetically in `windows-appcontainer-host-wiring.test.ts`; #3247 adds custody and digest drift. Not exercised by the native or packaged proof. |

## Native proof regeneration

#3207 regenerated the earlier schema v2 proof (31/31 PASS at `main`
`2ca58bd67`, launcher `a750d673…`). Schema v3 (proof-hardening plan H01-H04)
supersedes it: host composition now requires the 39 cases of
`REQUIRED_NATIVE_PROOF_CASE_IDS` and rejects schema v2 artifacts.

Repeat this procedure whenever the launcher, backend, host-config or
proof-script source changes:

1. Check out the head under test in a clean worktree, with `node_modules`
   installed.
2. As an Administrator, run
   `pnpm exec tsx scripts/prove-windows-appcontainer-backend.ts --two-user`.
   The driver itself proves nothing. It does the following:
   - creates two temporary accounts in `Users` only;
   - runs both `--pair` halves concurrently through `seclogon`
     (`Start-Process -Credential -LoadUserProfile`), once for each kill order;
   - runs the full matrix as account A, with that pair evidence and a file
     restricted to account B (`M03_SECOND_USER_FILE`);
   - copies the artifact to `docs/implementation/v3/m03-windows-appcontainer-native-proof.json`;
   - deletes both accounts and their profiles, and restores `seclogon`.
3. Require all of the following:
   - `schemaVersion: 3`, and every required row `PASS`
   - network rows with an unconfined control that reached its target
   - `hostTokenContext` is `Medium`, `elevated:false` and
     `administratorsGroupMember:false`
   - `worktreeCleanBeforeProof:true`
   - the driver summary reports `accountsLeft:0` and `profilesLeft:0`
4. Commit only the artifact in a focused PR. It remains candidate evidence:
   `candidateOnly:true`, `reviewerApproval:false`.

The proof is evidence for independent review only. It does not compose a
backend without a verified approval record.
