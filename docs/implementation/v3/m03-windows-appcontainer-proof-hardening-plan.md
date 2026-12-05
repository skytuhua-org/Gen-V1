# M03 windows-appcontainer-v1 native proof hardening: plan (not implemented)

Status: **plan only.** Nothing has been executed and nothing approves
anything. Apply this plan after #3207 (the regenerated standard-user proof)
lands. It is deliberately kept out of #3207 so that PR's candidate artifact
does not change.

- Plan revision: r1, 2026-12-02.
- Baseline: `main` at `c25b541fd`. The proof script is
  `scripts/prove-windows-appcontainer-backend.ts`, identical in #3207.
- Coordination: #774, scope `M03-NATIVE-APPCONTAINER-PROOF-HARDENING-PLAN`.

## Problem

The 31-case matrix records network denials and second-principal denials. Two
of these can pass for the wrong reason.

1. **There are no positive network controls.** The rows `dns-lookup`,
   `dns-resolve`, `dns-udp-direct`, `tcp-public` and `tcp-loopback` pass when
   the *confined* attempt fails. If the host itself had no DNS, no outbound
   route or a blocking firewall, the same rows would still pass, so a denial
   could be vacuous. The proof records firewall profile state and
   loopback-exemption state, but it never shows that the same probe succeeds
   unconfined on the same host at the same time.
2. **Second-user evidence is sequential and pre-staged.**
   - `true-second-user` reads a file that an administrator ACL-restricted to
     another local account before the run. No second user is logged on and
     no second user is running confined workloads concurrently.
   - `second-principal-access` uses a protected DACL granting only the
     launching account. It is a distinct principal, but not a distinct
     interactive user.
   - Neither row shows that two users' concurrent AppContainer profiles,
     staging roots and ACEs stay isolated from each other, or that one user's
     cleanup leaves the other's grants intact.

## Requirements

- R1. Each network-denial row gets a paired **unconfined control** with the
  same probe, target and timeout, run by the same proof process outside the
  AppContainer immediately before the confined attempt.
- R2. The confined row passes only if its control succeeded and the confined
  attempt failed. If the control failed, the row is `BLOCKED` with
  `CONTROL_UNREACHABLE`, never `PASS`. The proof's overall status is not
  `PASS` while any required row is `BLOCKED`.
- R3. The loopback control uses the proof's own listener. The control must
  increment the host connection counter, and the confined attempt must not.
- R4. Controls never weaken the backend. `networkPolicy` stays `none`, no
  loopback exemption or capability is added, and the allowlist row still
  expects `UNSUPPORTED_BACKEND`.
- R5. **Concurrent two-user evidence**: two separate standard (non-admin,
  Medium, non-elevated) local accounts, A and B, each run the packaged
  launcher at the same time. Each workload must be denied the other's
  workspace, staging root and AppContainer profile. Killing A's run must
  restore A's ACEs and leave B's grants and run intact, and the same with A
  and B swapped.
- R6. Every new row is added to the canonical required case list consumed by
  host evidence validation (`packages/core/windows-appcontainer-host-config.ts`).
  That change makes earlier artifacts fail validation and requires
  regeneration. The proof schema version is incremented.
- R7. The evidence stays candidate-only: `reviewerApproval=false`,
  `independentSecurityReview=ABSENT`, `operatorSourceLockApproval=ABSENT`.
  Temporary accounts and profiles are deleted, and their deletion is recorded.

## Execution DAG

| ID | Goal | Depends on | Files | Done when |
| --- | --- | --- | --- | --- |
| H01 | Add an unconfined control runner that calls the same `probe.js` with the same arguments directly through `spawnSync(process.execPath, ...)`, outside the backend | #3207 merged | `scripts/prove-windows-appcontainer-backend.ts` | Each network row records `control: {outcome, code}` next to `probe` |
| H02 | Pair controls with `dns-lookup`, `dns-resolve`, `dns-udp-direct`, `tcp-public`, `tcp-loopback`; implement the R2 `CONTROL_UNREACHABLE` rule and the R3 counter check | H01 | same | Unit-level fake-run test: control failing gives `BLOCKED`; control succeeding and confined failing gives `PASS` |
| H03 | Two-user concurrent driver: create accounts A and B (Users group only), start both proofs through `seclogon` `Start-Process -Credential -LoadUserProfile`, exchange each run's root paths through an administrator-owned handoff directory, probe across users, kill one run mid-flight, then record ACE and profile state for both | H01 | new `scripts/prove-windows-appcontainer-two-user.ps1` (driver) and new proof rows `concurrent-second-user-workspace`, `concurrent-second-user-staging`, `concurrent-second-user-profile`, `concurrent-kill-isolation` | Rows PASS only with both runs overlapping in time (recorded start/end timestamps) and with Medium/non-admin token context for both users |
| H04 | Add the new rows to the required case list and increment the proof `schemaVersion`; update host-wiring tests | H02, H03 | `packages/core/windows-appcontainer-host-config.ts`, `tests/windows-appcontainer-host-wiring.test.ts` | The old 31-case artifact is rejected with a clear message, and synthetic complete evidence is accepted |
| H05 | Regenerate the proof as standard users from a clean worktree at the merged head; delete the accounts | H04 merged | `docs/implementation/v3/m03-windows-appcontainer-native-proof.json` | All rows PASS with controls succeeded, and the artifact is still candidate-only |

H01–H04 can ship as one implementation PR. H05 is a separate proof PR against
the merged source, as with #3207.

## Validation

- **Planned unit tests:** fake probe results for every control and confined
  outcome combination. These cover R2 and R3: a failing control blocks the
  row, and a loopback row needs the counter to increment unconfined only.
- **Planned native run:** on this Windows Server 2022 host with network access,
  using the same seclogon method as #3207. Expected result: every control
  succeeds and every confined attempt fails.
- **Planned negative run:** disable the host's outbound access (for example a
  temporary outbound-block firewall rule) and confirm the network rows become
  `BLOCKED: CONTROL_UNREACHABLE`, with no `PASS`. Remove the rule afterwards.
- **Executed so far:** none.

## Risks and open questions

- The DNS control depends on the host resolving `example.com`. Offline
  runners will record `BLOCKED`, which is the intended truthful outcome.
- Two concurrent interactive-profile users through seclogon need administrator
  setup. The proof stays a standard-user run, but the driver is
  administrator-launched, as before.
- Concurrent DACL serialization is already covered for one user
  (`concurrent-launches`). Cross-user serialization across separate
  processes is the new evidence.
