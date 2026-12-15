# Evidence retention policy

This policy reconciles two facts: the repository carries a large legacy evidence inventory, and new raw evidence must not silently grow it. It records inventory ceilings as legacy constraints, **not** as approval of the inventory's contents.

## Forbidden classes

Never commit these to git, in any directory:

- Credentials, tokens, session cookies, profile data, or unredacted account material.
- Unredacted conversations, prompts, or user data captured from real usage.
- Full network request/response bodies or raw provider payloads.
- Large raw captures (screen recordings, full trace archives, memory dumps) when a minimized digest or receipt carries the same evidence value.

If you suspect committed material contains a secret: do not quote, copy, or commit any part of it. Follow the private rotation and remediation path in [SECURITY.md](../SECURITY.md).

## Permitted curated receipts

Committed evidence must be minimized, redacted, bounded, and tied to a specific verification receipt: integrity manifests, exact digests, counts, focused test output, and small curated excerpts that prove the acceptance claim without carrying raw capture bulk. New raw traces, network captures, console logs, profile copies, and memory artifacts default to CI or release artifacts — transient storage attached to the run that produced them — rather than to git.

## Legacy inventory ceilings

Measured at the `qa`-audit baseline (2026-12-06) and re-measured at implementation time (2026-12-08, `main` after the 0.6.5 prerelease):

| Inventory class | Plan baseline | Implementation-time measurement | Ceiling basis |
| --- | --- | --- | --- |
| `docs/implementation/**` tracked files | 5,579 | 5,587 (remeasured after the reviewed curated `docs/implementation/v3/m13-isolated-worker-lane.md` receipt) | implementation-time |
| Trace ZIPs (tracked `*.zip` with `trace` in the path) | 94 | 94 | plan baseline |
| `logs/m10-current/**` tracked files | 154 | 0 — tree removed under issue [#3759](https://github.com/skytuhua-org/Gen-V1/issues/3759) with the digest-only provenance receipt at `docs/implementation/v3/m10-current-logs-removal/`; ceiling retained at 154 so the class can never regrow | removed, ceiling frozen |
| Total tracked files | 10,250 | 10,514 (remeasured 10,497 in exact merge-group commit `52b1b76740ebda82448bd68125f3caaddfe75360` after unrelated reviewed additions; this restores the 17-file headroom for ordinary reviewed additions — the tripwire guards mass evidence re-dumping, not ordinary repo growth) | implementation-time |
| `docs/` size | ≈301 MB | ≈306 MB | implementation-time |

The drift between the two measurement dates is itself evidence that unguarded growth was continuing. Ceilings are enforced by `tests/evidence-retention-policy.test.ts` using exact `git ls-files` counts: growth fails CI, while cleanup and reduction always pass. These numbers are constraints on future growth only; recording them is not certification that the legacy inventory is redacted, current, or correct — classification and any cleanup of legacy content are separate future work requiring explicit review.

## Ownership and review

Changes to this policy or to the guard ceilings require a reviewed PR that names the exact count change and its justification. Evidence-producing features should prefer digest-only receipts under `docs/implementation/` and must document any exception in the receiving PR.
