# M13 isolated container worker evidence lane

Decision record for audit finding M27b (#3734): the standalone proof script
`scripts/prove-isolated-container-worker.ts` is now linked to a repeatable,
least-privilege qualification lane.

## Lane

`.github/workflows/m13-evidence.yml` — manual `workflow_dispatch` only.

Manual rather than scheduled or required, because the proof requires a
prepared Windows Docker daemon (see below) that stock GitHub-hosted runners
do not provide; a required/scheduled lane would fail on environment rather
than on evidence. The lane is least-privilege (`permissions: contents: read`,
`persist-credentials: false`, exact-SHA custody verification, no secrets).

## Runner preparation (one time per runner)

1. Windows Server 2022 (or the current `windows-2022` image generation).
2. Install the approved Docker distribution so the CLI is at
   `C:/Program Files/Docker/Docker/resources/bin/docker.exe` (or set
   `M03_DOCKER_PATH`).
3. Configure the hardened daemon instance listening on
   `npipe:////./pipe/docker_m03` (or set `M03_DOCKER_HOST`), per the M03
   platform-proof hardening notes. The pipe must be reachable before dispatch;
   the lane fails fast with an actionable message when it is not.
4. Produce or copy a PASS M03 platform proof artifact to
   `docs/implementation/v3/m03-windows-container-proof.json` (or set
   `M13_M03_PROOF`); the worker proof refuses to run against anything but a
   PASS artifact because it inherits the approved backend configuration.
5. The Windows container image referenced by the proof must be pullable by
   the daemon.

## Running

Dispatch the "M13 evidence" workflow from the exact ref under test. The lane
verifies source custody, installs the toolchain, builds the worker entry,
runs the proof and uploads `m13-isolated-container-worker-proof.json` plus
custody receipts as artifacts. The proof writes its artifact in place; it is
never committed by the lane.

## Retirement condition

If equivalent isolated-worker coverage is ever wired into a supported
per-change lane, this manual lane and script may be retired after maintainer
confirmation, per the audit plan.
