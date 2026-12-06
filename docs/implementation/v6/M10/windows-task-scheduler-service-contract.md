# Windows Task Scheduler service-lifetime contract

Revision 1, 2026-12-05. This contract implements issue #575 for the declared Windows target only. It does not activate production service lifetime by itself.

## Approved supervisor identity

| Field | Contract |
|---|---|
| Product | Microsoft Windows Task Scheduler |
| Service identity | `Schedule` service, running/automatic on the target host; initial evidence host observed `STATE: RUNNING`, `START_TYPE: AUTO_START`, binary path `C:\Windows\system32\svchost.exe -k netsvcs -p` |
| Control binary | exact `schtasks.exe` path selected by host composition; the initial evidence host measured `C:\Windows\System32\schtasks.exe` SHA-256 `1698c6135f494b35c3b5286dec0603e6f90523eccdd91039a7b6eb028e2ee2d2` |
| Binary binding | host activation requires `HARNESS_WINDOWS_TASK_SCHEDULER_SHA256`; a missing/mismatched digest leaves the supervisor unproven or invalid |
| Platform | Windows only (`win32`); the initial evidence target is Windows Server 2022 `10.0.20348` |
| Account boundary | the exact same local OS account that owns the admitting Gen server process, registered as Task Scheduler InteractiveToken least-privilege custody inside the owner's interactive Windows logon session; no SYSTEM, cross-account, password, or elevated identity is inferred |
| Authentication channel | local OS-authenticated Task Scheduler RPC through the approved `schtasks.exe` binary, plus exact per-job files under the host-owned service job root |
| Job identity | deterministic `GenV1-M10-<sha256(workId)[:32]>` task name and SHA-256 digest of the exact immutable worker spec |
| Activation | `jobs.serviceLifetimeV1` remains independently default-off; host composition also requires `HARNESS_SERVICE_SUPERVISOR=windows-task-scheduler-v1` |

## Admission and custody

1. `APPROVED_SERVICE` admission remains `HOLD_SUPERVISOR` unless the capability flag is enabled and the host-composed adapter reports the approved binary identity as proven.
2. Command admission still passes the ordinary M03 execution-policy gate first. The durable launch admission records the backend id, backend configuration digest, platform proof reference, profile id/version, executable digest, argv, cwd and admission time before publication.
3. Only after that approval does the admitted backend prepare the exact durable service execution plan. If the backend does not expose `prepareServiceLaunch`, the work remains `HOLD_SUPERVISOR`; Task Scheduler must never run the raw admitted payload as an unconfined local-user substitute for the backend. The production `windows-appcontainer-v1` backend now exposes such a plan: the worker starts the approved launcher, the launcher creates the confined payload in its kill-on-close job, cross-session file-lock custody prevents desktop orphan sweep from revoking a live service's grants, and the immutable spec includes a bounded backend-owned teardown command that reruns exact profile/ACL cleanup and removes backend staging after process close. While the admitting host's approval fence is live, durable service custody is registered with that fence; approval lapse invokes the launcher's exact revoke mode, stops the ledger-identified launcher so kill-on-close destroys the confined tree, and confirms cleanup or reports UNKNOWN.
4. Only after backend preparation does the supervisor register the task. The registration is explicit Task Scheduler XML with `LogonType=InteractiveToken`, `RunLevel=LeastPrivilege`, `MultipleInstancesPolicy=IgnoreNew`, no time trigger, battery/idle/network/wake execution disabled, and no execution time limit beyond the worker deadline. The task action is exact `node <job-local copied windows-service-worker.mjs> spec.json`; it is not a shell command and no user input is concatenated into a shell. The immutable spec records SHA-256 digests of both the Node executable and the job-local worker copy at admission.
5. The immutable spec binds the backend-prepared executable, argv, cwd, environment, deadline, output paths, status path, stop path and receipt path. Its SHA-256 is persisted in `launchAdmission.serviceJob` before external task registration, and cancellation/owner invalidation is revalidated immediately before registration and explicit `/Run`. If the host disappears after registration but before exact process custody reaches RUNNING, recovery is UNKNOWN rather than replay. Cancellation after worker acknowledgment tears down and unregisters the unadopted service instead of resurrecting a settled row.
6. Reconnect requires the same adapter id, deterministic job name, unchanged spec digest, exact worker instance identity, matching fresh worker heartbeat/status, and byte-identical Node/worker runtime digests. A missing, foreign, mutated, or replaced job instance is UNKNOWN evidence, never permission to create or control a replacement.
7. Output is appended by the owned worker as separate stdout/stderr byte streams. The coordinator reads bounded byte tails and preserves stream positions; a partial UTF-8 scalar at an evicted boundary is dropped as lost bytes rather than replaced by invented content.
8. Stop first writes the exact job's stop-request file. The worker acknowledges by terminating only the child tree with `taskkill /PID <child> /T /F` and writing a terminal receipt. Backend teardown is asynchronous and the worker keeps a fresh `finishing` heartbeat through its immutable bounded budget; `schtasks /End` is only the fallback after that budget. No acknowledgment means UNKNOWN, never SETTLED.
9. Cancellation, timeout, spawn failure and normal exit are distinct receipt outcomes. A cancellation receipt settles `CANCELLED`; a vanished process or missing receipt never settles success.
10. Owner, scope, account and authority are revalidated before start and reconnect. Reconnect also re-evaluates the execution policy and requires the same backend id, backend configuration digest, platform proof reference, profile id/version, executable digest, argv and cwd. Drift prevents new control authority; ambiguity remains UNKNOWN. After an exact terminal receipt is reconciled, the coordinator removes the replay-capable task registration. If removal is not proven, the work becomes UNKNOWN because supervisor teardown is incomplete.
11. Ordinary `RUN` work is unchanged and still stops with the app. `closeSummary().serviceSupervisorProven` is true only when this exact adapter is composed and its binary proof check passes.

## Lifecycle table

| Boundary | Required behavior |
|---|---|
| Gen application close | No new admission. RUN sessions receive bounded stop. APPROVED_SERVICE sessions are not killed merely because Gen closes; their durable rows remain RUNNING and reconnect after reopen. |
| Gen host crash | RUN-lifetime commands become UNKNOWN absent exact receipts. APPROVED_SERVICE rows already RUNNING with exact service-job metadata are reconnected by job/spec identity; rows interrupted while QUEUED after registration but before exact process custody are UNKNOWN. Failure or mutation is UNKNOWN. |
| Worker/task still running when Gen reopens | Reattach the file-backed facade to the same job. Do not spawn a second command. |
| User logoff or no interactive logon session | InteractiveToken custody cannot start or continue without the owner's interactive session. Missing exact terminal evidence is UNKNOWN; logoff survival is never promised. |
| Task Scheduler service restart | The already-running worker/process is observed through its exact files. If the service restart killed or lost the task without a receipt, the row is UNKNOWN. |
| OS restart | No survival or laptop-sleep execution is promised. If the job/process did not continue and no exact terminal receipt exists, the row is UNKNOWN. |
| Supervisor binary upgrade | The old digest no longer matches the approved digest. New admissions hold; existing jobs are not controlled under a different binary identity without a new approved contract. |
| Credential/account revocation | Owner/account revalidation fails. The host does not use stale authority to admit or control work; unresolved process state remains UNKNOWN until exact native evidence reconciles it. |
| Worker heartbeat stale or process lost | The active status is stale evidence. Reconnect refuses custody and the row remains UNKNOWN; no foreign process is signaled. |
| Stop acknowledgment lost | The row remains UNKNOWN. The host does not signal a foreign/reused process and does not retry blindly. |
| Task registration already exists | Admission refuses the duplicate deterministic identity. It never overwrites a pre-existing job silently. |
| Spec digest mismatch | Reconnect refuses custody and the work becomes/ remains UNKNOWN. No replacement job is created. |

## Rollback and migration

Rollback is accomplished by disabling `jobs.serviceLifetimeV1` and/or removing `HARNESS_SERVICE_SUPERVISOR`; new admissions then hold without touching RUN work. Existing settled evidence remains historical. Existing RUNNING/UNKNOWN service rows are never auto-replayed or migrated to a different supervisor. Operators inspect them and reconcile only with exact native receipts. A future supervisor or upgraded Task Scheduler binary requires a new explicit approval/proof record and a new adapter configuration digest.

## Acceptance status on the initial evidence host

Proven with real Task Scheduler on Windows Server 2022: exact registration, same-user session launch, stdout capture, durable spec/status/receipt digests, same-job reconnect after simulated host memory loss, exact stop acknowledgment, cancellation receipt, task-registration teardown, proof-drift rejection, missing-acknowledgment rejection, owner-revocation rejection and no application-drain stop. The production AppContainer preparation path is additionally proven for a service-compatible `cmd.exe` payload: exact confined execution inside declared roots, stdout capture, terminal receipt, profile/ledger removal, ACL cleanup, staging removal, backend-owned teardown confirmation, cross-session live-grant preservation during orphan sweep, slow-teardown reconnect, cancellation cleanup and approval-fence revocation of a live durable service. The redacted direct-supervisor receipt is `windows-task-scheduler-service-evidence.json`; coordinator acceptance is in `tests/background-work-v3.test.ts`; production AppContainer preparation/teardown acceptance is the native `prepares and runs a confined durable service plan with exact teardown` scenario in `tests/windows-appcontainer-backend.test.ts`.

Controlled fault injection did stop and restart the real Schedule service successfully. The running test job did not produce exact surviving/terminal custody evidence after the resulting environment outage, so worker survival across supervisor restart remains unproven and the correct product outcome is UNKNOWN/fail-closed. Also not yet proven: an actual OS restart or cross-account/elevated custody. Those gaps remain BLOCKED/UNKNOWN evidence boundaries rather than survival claims.

## Known boundary

Task Scheduler supervises the worker lifecycle; it is not itself the M03 AppContainer sandbox. The coordinator therefore refuses service publication unless the admitted backend supplies an exact durable service execution plan. The production AppContainer backend now supplies that plan and the `cmd.exe` service lane proves confined execution, exact cleanup, cross-session custody and live approval-fence revocation. Post-revocation restart/history evidence remains exact; changing the launcher source invalidates prior source-bound M03 approval/proof until regenerated and independently approved. This is not blanket payload-compatibility proof: an earlier non-interactive S4U design was rejected for production because unprivileged same-user registration failed with `0x80070005` on the evidence host. InteractiveToken registration is the approved least-privilege mode and depends on the owner remaining logged in. Node.js and other console/runtime-specific payloads still require exact payload evidence; no general production activation or arbitrary-payload compatibility is claimed. The real-Task-Scheduler coordinator tests that do not use the AppContainer backend still exercise a test-only backend preparation seam and are adapter/coordinator evidence only.
