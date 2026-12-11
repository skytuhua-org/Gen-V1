# M13 isolated container worker evidence lane

Decision record for audit finding M27b (#3734): the standalone proof script
`scripts/prove-isolated-container-worker.ts` is now linked to a repeatable,
least-privilege qualification lane.

## Lane

`.github/workflows/m13-evidence.yml` — manual `workflow_dispatch` only.

Manual rather than scheduled or required because the proof is expensive
(pinned servercore image pull plus two container matrices) and its evidence
is qualification-grade rather than per-change regression coverage. The lane
is least-privilege (`permissions: contents: read`, `persist-credentials:
false`, exact-SHA custody verification, no secrets).

## Backend preparation (in-lane, self-preparing)

The lane is self-preparing on stock `windows-2022` GitHub-hosted runners,
which ship Docker with a running Windows-container daemon on the default
pipe: it discovers the Docker CLI, binds `M03_DOCKER_HOST` to
`npipe:////./pipe/docker_engine` unless the operator overrides it, pulls the
pinned servercore image, and runs the M03 platform backend proof in-lane to
produce `docs/implementation/v3/m03-windows-container-proof.json` for the
exact daemon it found. The worker proof then inherits that approved backend
configuration, so the evidence chain binds platform and worker proofs to the
same observed backend within one run. The M03 artifact is uploaded alongside
the worker proof artifact; neither is committed by the lane.

The lane reads `M03_DOCKER_PATH` and `M03_DOCKER_HOST` from the process
environment when present, so a self-hosted prepared runner whose machine
environment provides them can bind its own daemon instead of the discovered
default. A hosted `workflow_dispatch` run cannot set process environment
variables and always uses the self-preparing discovery path; operators who
need a custom backend must run the lane on a prepared self-hosted runner.
`M13_M03_PROOF` is not a lane input: the in-lane platform proof always runs
so the worker evidence binds to the same observed backend within one run.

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
