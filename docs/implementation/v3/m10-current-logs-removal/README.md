# logs/m10-current removal manifest

Issue [#3759](https://github.com/skytuhua-org/Gen-V1/issues/3759) (December audit finding `L-CI1`).

`logs/m10-current/` held 154 machine-run logs (360,025 bytes) committed during the M10 milestone: raw build, browser, vitest and lint output. Under [docs/evidence-retention.md](../../../evidence-retention.md) this class of evidence defaults to CI or release artifacts, not git; the policy recorded the tree as a legacy ceiling without certifying its contents.

## What was preserved

`manifest.json` is the minimized digest receipt for the removal: exact path, byte count and sha256 for every removed file, plus the scan summary and reference inventory. Raw content is deliberately not republished — the scan-only pass found no credentials but did find machine-run residue (machine paths, email-shaped and private-IP-shaped strings in test-output noise) that has no evidence value beyond provenance.

## Evidence continuity

`docs/implementation/v3/M10-verification.json` references 143 of the removed files as run evidence. That bundle is a historical record (`reviewerApproval: false`) and stays byte-identical; this manifest carries provenance continuity for its log references. Any party holding the original bytes — for example via git history at or before the removal base SHA recorded in the manifest — can prove identity against the digests here.

## Regeneration convention

Machine-run logs are transient evidence. They belong to the CI run or release artifact that produced them and must not be committed; the `logs/` tree is gitignored. Small curated excerpts that prove a specific acceptance claim may be committed under the redacted-receipt rules of the retention policy.
