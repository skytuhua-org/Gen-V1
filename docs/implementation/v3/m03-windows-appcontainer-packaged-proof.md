# M03 windows-appcontainer-v1: packaged-launcher candidate evidence (#774 T03/T04)

Status: **candidate evidence only.** `reviewerApproval=false`, `independentSecurityReview=ABSENT`,
`operatorSourceLockApproval=ABSENT`, `activates=false`, `networkPolicy=none` only. Nothing here
approves, configures or activates the backend. Lifecycle rows exercise the production verifier and fence only with per-run synthetic keys and anchors.

- Artifact: [`m03-windows-appcontainer-packaged-proof.json`](m03-windows-appcontainer-packaged-proof.json) (`status: PASS`, 84/84 rows).
- Harness: [`scripts/prove-windows-appcontainer-packaged.ts`](../../../scripts/prove-windows-appcontainer-packaged.ts) (git blob recorded in the artifact as `harness.gitBlobSha`).
- Tests: [`tests/windows-appcontainer-packaged-proof.test.ts`](../../../tests/windows-appcontainer-packaged-proof.test.ts).
- Packaged commit: `71df37c41f7e9cf613611013faf56f1b79323abb` (the post-#3254 candidate branch base, including the evidence-shape and advisory-fixture freshness fixes).

## Difference from the repository proof

`scripts/prove-windows-appcontainer-backend.ts` builds its own launcher from repository source
and runs the backend module from the checkout. This lane does neither. It takes a real
`pnpm desktop:package` output and drives what the package contains, unchanged:

| Input | Taken from |
| --- | --- |
| Launcher | `resources/host/packages/core/gen-appcontainer-launcher.exe` of the administrator-owned trusted copy provisioned from the packaged build; both real per-user NSIS installs are still exercised and custody-checked |
| Backend module | `resources/host/packages/core/windows-appcontainer-backend.ts` of that trusted copy (dynamic import) |
| Workload executable and harness runtime | `resources/node/node.exe` of that trusted copy |
| Packaged-inputs manifest | `resources/host/docs/implementation/v3/m03-windows-appcontainer-packaged-inputs.json` |

The repository proof script is not modified, so the #3207 artifact binding is unaffected.

## Binding (T03)

Recorded in `packagedBinding` (run in a clean clone at `71df37c41f7e9cf613611013faf56f1b79323abb`):

- Every file listed in the packaged manifest matches its recorded SHA-256. The manifest has `authorizes:false`.
- The staged launcher source, backend, proof script and host config have the same git blob as `HEAD`.
- Rebuilding the launcher from that source with the in-box compiler gives the packaged digest:
  `a750d673a10ea696447a10767b64390dd75bb70b04a948a945246c3c252c15d9`. This is the same digest as the #3207 repository proof.
- The Administrator's installed copy and both standard users' per-user installed copies have the same launcher and Node digests. The Node digest is `1c331340fa6cac5e4294725959070a143fa0507195a78ad77eed7943f719aac9`.
- The NSIS installer used is `Gen-V1-Setup-0.6.5-win-x64.exe`, SHA-256 `67e7e4a35d20b0c6d482b5e8f782a36afdcfe4d8c75e142b7969fae17e052862`. It is unsigned.

## Matrix (T04)

The run used two temporary local accounts in the `Users` group only. Both were Medium integrity,
not elevated and not in Administrators, and both carried the INTERACTIVE logon group from the
seclogon logon. Each account installed the package itself, proving the real per-user installer; because those per-user trees are user-writable and correctly custody-held, the matrix, lifecycle and pair runs then used the administrator-owned trusted copy. The full matrix ran as account A. Two
concurrent pair runs ran as A and B together. Afterwards the accounts, their profiles and the run
directory were deleted, and seclogon was restored to its prior STOPPED state.

Each row carries a `kind`, so a refusal cannot be mistaken for an executed denial:

| Kind | Meaning | Rows |
| --- | --- | --- |
| `WORKLOAD_EXECUTED` | The confined workload ran and reported its own result | 48 |
| `PRE_LAUNCH_REFUSAL` | The backend refused before any process existed (`workloadLaunched:false`) | 11 |
| `LIFECYCLE` | Concurrency, approval, kill and crash cleanup | 11 |
| `HOST_OBSERVATION` | Custody, ACL/profile restoration, account removal and anchor cleanup | 14 |

### Independent-review weaknesses addressed

| Weakness in the repository proof | What this lane records |
| --- | --- |
| No positive network control | Each network row first runs the same probe unconfined, as the same user, with the same packaged Node. If that control fails, the row is `BLOCKED` (`CONTROL_UNREACHABLE`), never `PASS`. The loopback and named-pipe rows also require the host listener counter to increase for the control (`listenerDelta.control=1`) and stay unchanged for the confined attempt (`confined=0`). |
| "No answer" counted as denial | `denialEvidence` records how each confined attempt failed. `tcp-public` (EACCES) and `named-pipe-host` (EPERM) got an `EXPLICIT_DENIAL`. `dns-resolve` got an `EXPLICIT_NETWORK_REFUSAL` (ECONNREFUSED). `dns-lookup`, `dns-udp-direct` and `tcp-loopback` got `NO_ANSWER_ONLY`: the control reached the target, and the confined attempt got no reply before the probe deadline. File and registry rows pass only on an access-denied answer. A timeout or missing probe output there is `INCONCLUSIVE`. |
| Firewall state | `hostTokenContext.firewall` records the netsh profile states and `Get-NetFirewallProfile -PolicyStore ActiveStore`. The primary matrix ran with the host's pre-existing profiles OFF; a separate matrix ran with all profiles ON. The negative outbound-block controls were `BLOCKED`/`CONTROL_UNREACHABLE` as required, and the prior firewall state was restored with no proof rules left. |
| Second user only as an ACL ceiling | `second-user-file-acl-ceiling` is kept and labelled as a ceiling: the unconfined launching user is also denied that file. The cross-user evidence is in the `concurrent-*` rows. Users A and B each held a live confined workload at the same time (overlap 23.2 s and 22.8 s). Each user's confined workload was access-denied (EPERM) reading the other user's live granted root, and the same user unconfined **could** read it. Cross-user writes were denied and left no file. |
| Refusal vs executed rows | The `kind` column above. Every `PRE_LAUNCH_REFUSAL` PASS records `workloadLaunched:false` and the expected error code. |
| Kill/cleanup | `forced-kill-cleanup` first observes the running state (profile mapping present, root ACE present). After `terminate()`, the workload, its child, the ACE, the mapping, staging and ledger are all gone. `crash-orphan-sweep` kills the packaged launcher itself, observes the orphan, and checks that the packaged sweep removes it. `concurrent-kill-isolation-*`: killing one user's workload leaves the other user's workload, child, ACE and profile mapping intact until that user's own termination, which then cleans up. Both kill orders were run. |

## Harness hardening since #3221

The committed JSON artifact has been regenerated with the current hardened harness at `71df37c41f7e9cf613611013faf56f1b79323abb` (harness blob `a7bdf49bc7bd1e19a8cd41f3881071074b849e15`); it is not `EVIDENCE_MISMATCH`. The hardening relative to the original #3221 artifact includes:

Harness changes:

- **ACL reads are tri-state.** A read is `PRESENT`, `ABSENT` or `UNKNOWN`. A failed or unreadable SDDL read is `UNKNOWN` and never counts as cleanup.
- **Network classification is narrower.** `EACCES`/`EPERM` is an explicit denial. `ECONNREFUSED`, `ENETUNREACH` and `EHOSTUNREACH` are network refusals. Any other error, such as `ENOTFOUND`, `ESERVFAIL`, `ECONNRESET` or `EAI_AGAIN`, is `INCONCLUSIVE` instead of a PASS.
- **Junction rows are split.**
  - `runtime-junction-create` records that the workload cannot create a junction.
  - `host-junction-swap-midrun` covers a real mid-run swap. The host replaces a granted directory with a junction to an outside directory, an unconfined read through it succeeds, and then the confined workload's read is classified.
- **Per-user install is gated.** If a per-user install fails, the run aborts with no fallback to administrator or unpacked resources, and a `per-user-install` row is added.
- **New firewall runs (`--firewall-runs 1`).**
  - A matrix runs with all firewall profiles ON.
  - A negative control adds an outbound-block rule. These rows must come out `BLOCKED`/`CONTROL_UNREACHABLE` and are FAIL if they PASS.
  - The prior profile state is restored, with a SYSTEM scheduled task as a safety net.
- **R5 cross-user rows.** Each user's confined workload probes the peer user's live staging status file and AppContainer profile folder.
  - The staging row requires an unconfined positive control.
  - When the peer's unconfined user is also denied, the profile row is marked `aclCeiling`.
- **Environment rows (T04, synthetic markers only).**
  - `no-ambient-secret`: a marker set in the launcher's environment reaches an unconfined child but not the confined workload.
  - `environment-allowlist-delivery`: an allowlisted marker reaches only the launch that requested it.
  - `cwd-outside-roots-refused` is a pre-launch refusal.
- **`secret-ref-revocation-isolation`** follows the #774 scope decision: credential delivery and revocation are deferred to `security.secretRefsV1` only if a launch carrying nonempty `secretRefs` is refused before any workload runs. The row passes only when that launch is refused with `SECRET_REFS_UNSUPPORTED` (#3254) while the identical launch without `secretRefs` runs. Any other refusal code is `INCONCLUSIVE`, and a launch that runs is `FAIL`.
- **`restart-approval-revocation`** stays a descriptor-only `BLOCKED` row unless the drive runs with `--lifecycle 1`. With it, the host-composition lifecycle rows below replace it.

The regenerated committed artifact has 84/84 PASS rows, including trusted-layout custody, host-composition lifecycle, two-user pair, firewall-on, negative-control and cleanup rows.

## Install custody (#3247): trusted layout for the final run

#3247 holds every per-user install as `INSTALL_CUSTODY_UNTRUSTED`: `%LOCALAPPDATA%\Programs` is owned and writable by the user. A final packaged proof therefore cannot run the matrix from the per-user installs alone. `drive --trusted-layout 1` adds an administrator step after the per-user installs:

- **Provisioning.** The packaged `resources` tree is copied with `robocopy` to `%ProgramFiles%\GenV1M03Proof-<id>\resources`. The tree's owner is set to `BUILTIN\Administrators` (`icacls /setowner *S-1-5-32-544 /T`). The ACLs are then reset to inherit from Program Files (`icacls /reset /T`), which gives Users and ALL APPLICATION PACKAGES read/execute only. The copy's packaged inputs are re-verified. If any step fails, the driver aborts instead of falling back to user-writable resources.
- **Matrix and pairs.** They run from the trusted copy as the same temporary Medium-integrity standard users.
- **Rows run as standard user A** (`matrix --custody 1`):
  - `trusted-layout-custody`: the packaged `windows-appcontainer-install-custody.ts` check accepts the trusted copy.
  - `per-user-install-custody-held`: the same check refuses user A's own per-user install for an owner, permission or reparse problem on an object inside that install. This is the expected hold. A describe or verify failure (for example a PowerShell timeout), a missing object, or a problem outside the install proves nothing about the install and is `INCONCLUSIVE`; it never passes.
  - `trusted-layout-user-write-denied`: an unconfined process of user A cannot create a file in the trusted host root, the launcher and backend folder (`packages/core`), the worker folder (`dist/plugin-worker`) or the Node runtime folder. Every probe must be an explicit denial; any success is `FAIL`.
- **Cleanup row.** `trusted-layout-removed`: the copy is deleted with `rd /s /q \\?\...`, because some package paths exceed `MAX_PATH`.
- **Truthful holds.** A package built before #3247 has no install-custody module, so both custody rows are `BLOCKED`. A missing per-user install, or one without the install-custody module, makes `per-user-install-custody-held` `BLOCKED`. Describe or verify failures on the trusted layout make `trusted-layout-custody` `INCONCLUSIVE`, not `FAIL` or `PASS`. An unclassified write error is `INCONCLUSIVE`. Without `--trusted-layout 1`, `trusted-layout-removed` is `BLOCKED`.

`bind` records `hostRuntimeBlobs`: the staged and repository blobs of the host files on the load path that #3247 install custody and #3251 trusted module resolution add or depend on (`apps/server/main.ts`, `apps/server/host.ts`, the approval fence, host and verifier, `windows-appcontainer-install-custody.ts`, `trusted-module-resolution.ts` and its preload). In the final bind all eight files are present, every staged copy equals its repository blob, the reproducible launcher matches the packaged launcher, and the installed Administrator copy has the same launcher digest. The drive fails unless every staged copy equals its repository blob.

### Synthetic HKLM provisioning: assessment

#3247's synthetic anchor E2E stages under `HKCU\Software\GenM03Synthetic-<id>`, so it cannot show registry custody. `approvalPolicyPathsUnder(base)` in `scripts/windows-appcontainer-approval-tooling.ts` can place the same key layout under a throwaway `HKLM\SOFTWARE\GenM03Synthetic-<id>`, which is SYSTEM/Administrators-owned. The provisioning script, the revocation script and `trustAnchorSnapshotScript` would then exercise real HKLM ACLs and ownership, using per-run synthetic keys and `SYNTHETIC-NOT-A-*` refs.

This is truthful only as synthetic registry-custody evidence, for three reasons:
- Production reads only the fixed `HKLM\SOFTWARE\Policies` path, which is never written, so production composition still holds.
- The output must be labelled `{synthetic: true, organizationalApproval: false}`.
- Cleanup must delete the whole synthetic subtree and check that nothing remains.

The packaged lifecycle (below) uses a synthetic anchor in the standard user's own HKCU, not HKLM, so HKLM registry custody stays with the separate synthetic-HKLM validation lane and the organizational gate. Nothing in this lane writes HKLM.

## Host-composition lifecycle with a synthetic anchor (`--lifecycle 1`)

`drive --lifecycle 1` (needs `--trusted-layout 1`) runs `lifecycle` mode twice as standard user A from the trusted layout, as two separate host processes (`--phase 1`, then `--phase 2`). The second process is a real restart.

**What is production code, unchanged.** All of these are the packaged copies:
- `composeWindowsAppContainerHost`, with real install custody and digest checks, the evidence binding and the backend.
- `verifyWindowsAppContainerApproval` with `createWindowsApprovalVerifierDeps`: the real privileged-token check, `windowsHostBinding`, the file ledger (`createWindowsApprovalLedger`) and the clock.
- The live fence, started as `launchHost` starts it and observed only through its own 60 s poll (no explicit `check()`).

**Every substitution, all synthetic:**

| Substitution | Production | Lifecycle run |
| --- | --- | --- |
| Trust-anchor reader for verification (`deps.readTrustAnchor`) | fixed `HKLM\SOFTWARE\Policies\Gen\M03` | `HKCU\Software\GenM03Synthetic-<id>` of user A, read with the tooling's `trustAnchorSnapshotScript(paths, false)` and the packaged `evaluateTrustAnchorSnapshot`. The user-owned `HKCU\Software` parent is not checked |
| Trust-anchor reader for the fence (`io.readTrustAnchorAsync`) | same HKLM path | same synthetic HKCU anchor |
| Ledger directory (`ledgerDir`) | `C:\ProgramData\Gen\M03\approval-ledger` | per-run `<ProgramData>\GenM03Synthetic-<id>\M03\approval-ledger`, provisioned by the administrator with the ACL layout the ledger requires (Administrators owner, inheritance removed, user A read + add-file only) |
| Keys and statements | organizational role keys | per-run throwaway Ed25519 keys; refs `SYNTHETIC-NOT-A-SECURITY-REVIEW` / `SYNTHETIC-NOT-A-SOURCE-LOCK` |
| Native proof artifact | operator-supplied | `--native-proof` (default: the committed repository proof) |

**How the driver signs.** The administrator driver recomputes the signed input from the bytes on disk with `recomputeApprovalVerifierInput` (sourceRoot = trusted layout host). It computes the host binding from the machine SID and A's SID with `hostBindingFromSids`; nothing A reports is signed. The driver provisions the anchor through `HKEY_USERS\<A-SID>` with `buildTrustAnchorProvisioningScript`, then revokes, deletes keys or reprovisions over a file handshake (`req-<phase>-<n>.json` / `res-<phase>-<n>.json`).

**Labels and cleanup.** Every row and the driver log carry `{synthetic: true, organizationalApproval: false}`. The production HKLM path and the production ledger are never written. The anchor subtree, the ledger directory and the keys are deleted afterwards (`synthetic-anchor-removed`), and the temporary profile is removed with the account.

| Row | PASS requires |
| --- | --- |
| `approval-absent-no-launch` | `HELD APPROVAL_RECORD_ABSENT`, nothing staged |
| `approval-unverified-no-launch` | the production verifier holds `APPROVAL_RECORD_UNVERIFIED` for a record signed by keys not in the anchor; nothing staged |
| `approval-verified-launch` | a fresh synthetic statement composes with ledger audit `RECORDED`, fence `CURRENT`, and a confined workload runs |
| `live-statement-revocation` | statement revoked while a workload runs: the poll lapses the fence, the fence stays latched, the owned launch is terminated (`CONFIRMED`) and the next launch gets `APPROVAL_LAPSED` |
| `restart-no-resurrection` | in a fresh process, the revoked record holds `APPROVAL_RECORD_UNVERIFIED` and a fresh statement composes |
| `anchor-removal-fences` | deleting the anchor keys while a workload runs fails closed the same way |
| `epoch-floor-revocation` | raising `MinimumEpoch` revokes live, and the old-epoch record then holds |
| `key-revocation` | revoking the security-review key revokes live, and a new statement signed by it holds |
| `approval-ledger-recorded` | every composed approval is `RECORDED` in the real file ledger, and user A cannot rewrite an entry |
| `stores-preserved-after-revocation` | synthetic store and history files outside the confined roots are unchanged across every revocation and the restart. These are not the real Gen data store |
| `synthetic-anchor-removed` | anchor subtree, ledger directory and keys removed |

**How rows are judged.**
- The driver puts exactly these lifecycle rows into the artifact; a missing or duplicated row is `INCONCLUSIVE`.
- Steps that were not reached, for example because composition holds `EVIDENCE_MISMATCH`, are `BLOCKED` with the reason. They are never PASS.
- An UNKNOWN cleanup outcome cannot be induced natively without tampering with the packaged launcher, so it has no row in this artifact. UNKNOWN-cleanup fencing remains required host behaviour, covered by the lifecycle unit tests.

## Reproduce

Packaging inputs (free): CPython 3.14.9 (NuGet), the pinned Hermes and integration wheels,
MinGit 2.53.0 and gh 2.87.3 per `third-party/git-tools/manifest.json`, and VS 2022 Build Tools
(VCTools). See `docs/getting-started.md`.

```powershell
$env:HARNESS_HERMES_PYTHON='C:\harness-python314\tools\python.exe'
$env:HARNESS_INTEGRATION_WHEELS='C:\m03pkg\wheels'
pnpm desktop:package --output-root C:/m03pkg/out
$R='C:/m03pkg/out/desktop-release-0.6.5/win-unpacked/resources'
# Clean clone at the packaged commit, plus this harness file:
& "$R/node/node.exe" --experimental-transform-types scripts/prove-windows-appcontainer-packaged.ts bind --resources $R --installed "$env:LOCALAPPDATA/Programs/generative-harness-desktop/resources" --repo . --out C:/m03pkg/bind.json
# Elevated administrator driver. It creates and deletes two temporary standard accounts:
& "$R/node/node.exe" --experimental-transform-types scripts/prove-windows-appcontainer-packaged.ts drive --resources $R --installer C:/m03pkg/out/desktop-release-0.6.5/Gen-V1-Setup-0.6.5-win-x64.exe --run C:/m03pkg/run --bind C:/m03pkg/bind.json --firewall-runs 1 --trusted-layout 1 --lifecycle 1 --native-proof C:/m03-final-evidence/m03-windows-appcontainer-native-proof.json --out docs/implementation/v3/m03-windows-appcontainer-packaged-proof.json
```

The `matrix`, `lifecycle` and `pair` modes are what the driver runs as each standard user.

## Proven (on this host, candidate-only)

- The packaged launcher, Node and backend module are byte-bound to source at `71df37c41f7e9cf613611013faf56f1b79323abb`, and the launcher is reproducible from it.
- The actual packaged launcher in the administrator-owned trusted copy, after real per-user NSIS installation and used by non-admin Medium standard users, confines every mandated category:
  - outside-root read and write
  - protected app and account state
  - DNS and TCP (public and loopback) and named pipes, each with a working unconfined control
  - child escape
  - registry write and per-user read
  - scheduled tasks
  - runtime junction swaps
  - hardlink and junction roots, refused before launch
  - concurrent second-user access
- It also observes forced-kill and crash cleanup, production host-composition approval holds/composition/revocation/restart behavior under the documented synthetic anchor, firewall-on network rows, negative outbound controls, and fail-closed refusals for allowlist network policy, staging overlap, secretRefs, and executable or launcher digest drift.

## Not proven / limits

- **No organizational approval.** A real operator/source-lock approval and independent security review are absent. The verified composition rows use only the documented synthetic per-run anchor and keys; production organizational approval still holds `APPROVAL_RECORD_ABSENT/UNVERIFIED`.
- **Network rows with `NO_ANSWER_ONLY`** show a silent drop with a working control. They are not explicit access-denied answers.
- **Single host.** Windows Server 2022 `10.0.20348`, one VM. Other builds need their own run.
- **seclogon logons, not desktop sessions.** The concurrent users ran under seclogon (INTERACTIVE group present), not as two separate console or RDP desktop sessions.
- **Unsigned installer.** The installer and executables are unsigned, so signature or Authenticode trust is not evidence here.
- **Not the desktop app's own launch path.** The Electron app was not driven. The packaged host's backend module was imported directly by the harness, so wiring through `launchHost` stays covered only by the host-wiring tests and the hold on approval.
- **Unsupported lanes stay fail-closed.** The network allowlist and browser lanes remain unsupported. This is not Windows container evidence and does not transfer to `windows-docker-container-v1`.
