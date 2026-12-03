# M03 windows-appcontainer-v1: packaged-launcher candidate evidence (#774 T03/T04)

Status: **candidate evidence only.** `reviewerApproval=false`, `independentSecurityReview=ABSENT`,
`operatorSourceLockApproval=ABSENT`, `activates=false`, `networkPolicy=none` only. Nothing here
approves, configures or activates the backend. The approval verifier is separate work (#3211).

- Artifact: [`m03-windows-appcontainer-packaged-proof.json`](m03-windows-appcontainer-packaged-proof.json) (`status: PASS`, 45/45 rows).
- Harness: [`scripts/prove-windows-appcontainer-packaged.ts`](../../../scripts/prove-windows-appcontainer-packaged.ts) (git blob recorded in the artifact as `harness.gitBlobSha`).
- Tests: [`tests/windows-appcontainer-packaged-proof.test.ts`](../../../tests/windows-appcontainer-packaged-proof.test.ts).
- Packaged commit: `main@00a315f11` (contains the packaging merge #3201, `989d96f24`).

## Difference from the repository proof

`scripts/prove-windows-appcontainer-backend.ts` builds its own launcher from repository source
and runs the backend module from the checkout. This lane does neither. It takes a real
`pnpm desktop:package` output and drives what the package contains, unchanged:

| Input | Taken from |
| --- | --- |
| Launcher | `resources/host/packages/core/gen-appcontainer-launcher.exe` of each standard user's own per-user NSIS installation |
| Backend module | `resources/host/packages/core/windows-appcontainer-backend.ts` of that installation (dynamic import) |
| Workload executable and harness runtime | `resources/node/node.exe` of that installation |
| Packaged-inputs manifest | `resources/host/docs/implementation/v3/m03-windows-appcontainer-packaged-inputs.json` |

The repository proof script is not modified, so the #3207 artifact binding is unaffected.

## Binding (T03)

Recorded in `packagedBinding` (run in a clean clone at `00a315f11`):

- Every file listed in the packaged manifest matches its recorded SHA-256. The manifest has `authorizes:false`.
- The staged launcher source, backend, proof script and host config have the same git blob as `HEAD`.
- Rebuilding the launcher from that source with the in-box compiler gives the packaged digest:
  `a750d673a10ea696447a10767b64390dd75bb70b04a948a945246c3c252c15d9`. This is the same digest as the #3207 repository proof.
- The Administrator's installed copy and both standard users' per-user installed copies have the same launcher and Node digests. The Node digest is `1c331340fa6cac5e4294725959070a143fa0507195a78ad77eed7943f719aac9`.
- The NSIS installer used is `Gen-V1-Setup-0.6.5-win-x64.exe`, SHA-256 `858a617050cf5dc839e5f06069f52c7bc6924140474322afabc9f0750e970684`. It is unsigned.

## Matrix (T04)

The run used two temporary local accounts in the `Users` group only. Both were Medium integrity,
not elevated and not in Administrators, and both carried the INTERACTIVE logon group from the
seclogon logon. Each account installed the package itself. The full matrix ran as account A. Two
concurrent pair runs ran as A and B together. Afterwards the accounts, their profiles and the run
directory were deleted, and seclogon was restored to its prior STOPPED state.

Each row carries a `kind`, so a refusal cannot be mistaken for an executed denial:

| Kind | Meaning | Rows |
| --- | --- | --- |
| `WORKLOAD_EXECUTED` | The confined workload ran and reported its own result | 30 |
| `PRE_LAUNCH_REFUSAL` | The backend refused before any process existed (`workloadLaunched:false`) | 6 |
| `LIFECYCLE` | Concurrency, kill and crash cleanup | 7 |
| `HOST_OBSERVATION` | ACL/profile restoration and account removal | 2 |

### Independent-review weaknesses addressed

| Weakness in the repository proof | What this lane records |
| --- | --- |
| No positive network control | Each network row first runs the same probe unconfined, as the same user, with the same packaged Node. If that control fails, the row is `BLOCKED` (`CONTROL_UNREACHABLE`), never `PASS`. The loopback and named-pipe rows also require the host listener counter to increase for the control (`listenerDelta.control=1`) and stay unchanged for the confined attempt (`confined=0`). |
| "No answer" counted as denial | `denialEvidence` records how each confined attempt failed. `tcp-public` (EACCES) and `named-pipe-host` (EPERM) got an `EXPLICIT_DENIAL`. `dns-resolve` got an `EXPLICIT_ERROR_NOT_ACCESS_DENIED` (ECONNREFUSED). `dns-lookup`, `dns-udp-direct` and `tcp-loopback` got `NO_ANSWER_ONLY`: the control reached the target, and the confined attempt got no reply before the probe deadline. File and registry rows pass only on an access-denied answer. A timeout or missing probe output there is `INCONCLUSIVE`. |
| Firewall state | `hostTokenContext.firewall` records the netsh profile states and `Get-NetFirewallProfile -PolicyStore ActiveStore`. All three profiles were **OFF** on this host. The network denials were therefore observed with firewall profiles off. They come from the AppContainer token and WFP AppContainer filtering, not from profile rules. No run with profiles ON was made. |
| Second user only as an ACL ceiling | `second-user-file-acl-ceiling` is kept and labelled as a ceiling: the unconfined launching user is also denied that file. The cross-user evidence is in the `concurrent-*` rows. Users A and B each held a live confined workload at the same time (overlap 13.4 s and 14.5 s). Each user's confined workload was access-denied (EPERM) reading the other user's live granted root, and the same user unconfined **could** read it. Cross-user writes were denied and left no file. |
| Refusal vs executed rows | The `kind` column above. Every `PRE_LAUNCH_REFUSAL` PASS records `workloadLaunched:false` and the expected error code. |
| Kill/cleanup | `forced-kill-cleanup` first observes the running state (profile mapping present, root ACE present). After `terminate()`, the workload, its child, the ACE, the mapping, staging and ledger are all gone. `crash-orphan-sweep` kills the packaged launcher itself, observes the orphan, and checks that the packaged sweep removes it. `concurrent-kill-isolation-*`: killing one user's workload leaves the other user's workload, child, ACE and profile mapping intact until that user's own termination, which then cleans up. Both kill orders were run. |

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
& "$R/node/node.exe" --experimental-transform-types scripts/prove-windows-appcontainer-packaged.ts drive --resources $R --installer C:/m03pkg/out/desktop-release-0.6.5/Gen-V1-Setup-0.6.5-win-x64.exe --run C:/m03pkg/run --bind C:/m03pkg/bind.json --out docs/implementation/v3/m03-windows-appcontainer-packaged-proof.json
```

The `matrix` and `pair` modes are what the driver runs as each standard user.

## Proven (on this host, candidate-only)

- The packaged launcher, Node and backend module are byte-bound to source at `00a315f11`, and the launcher is reproducible from it.
- The actual per-user-installed packaged launcher, used by non-admin Medium standard users, confines every mandated category:
  - outside-root read and write
  - protected app and account state
  - DNS and TCP (public and loopback) and named pipes, each with a working unconfined control
  - child escape
  - registry write and per-user read
  - scheduled tasks
  - runtime junction swaps
  - hardlink and junction roots, refused before launch
  - concurrent second-user access
- It also observes forced-kill and crash cleanup, and fail-closed refusals for allowlist network policy, staging overlap, and executable or launcher digest drift.

## Not proven / limits

- **No approval.** An operator/source-lock approval, independent security review and a verified approval record are all absent. Production composition still holds `APPROVAL_RECORD_ABSENT/UNVERIFIED`.
- **Network rows with `NO_ANSWER_ONLY`** show a silent drop with a working control. They are not explicit access-denied answers.
- **Firewall profiles were OFF.** No run with profiles ON.
- **Single host.** Windows Server 2022 `10.0.20348`, one VM. Other builds need their own run.
- **seclogon logons, not desktop sessions.** The concurrent users ran under seclogon (INTERACTIVE group present), not as two separate console or RDP desktop sessions.
- **Unsigned installer.** The installer and executables are unsigned, so signature or Authenticode trust is not evidence here.
- **Not the desktop app's own launch path.** The Electron app was not driven. The packaged host's backend module was imported directly by the harness, so wiring through `launchHost` stays covered only by the host-wiring tests and the hold on approval.
- **Unsupported lanes stay fail-closed.** The network allowlist and browser lanes remain unsupported. This is not Windows container evidence and does not transfer to `windows-docker-container-v1`.
