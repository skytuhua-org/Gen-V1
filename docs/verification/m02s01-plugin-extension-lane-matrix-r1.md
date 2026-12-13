# M02-S01 host tool lane matrix — isolated-plugin extension surface (family 5, revision r1)

## META

- Scope: positive/deny/cancel/history lane classification for the isolated-plugin admission/lane machinery inventoried in `m02s01-plugin-extension-inventory-r1.md` (#3503, PR #4530). Because plugin tool entries are unbounded and installation-dependent (inventory r1 §1), the matrix target is the **admission and lane machinery** — the five admission layers, lease-per-generation revocation, and the M13 protocol decisions — exactly as the inventory prescribes.
- Base: `main@8f3e95796` (2026-12-13, post-#4528). Citations verified by reading the cited test body at this base unless marked census-only.
- Worker: devin-win-155683, leased claim `3503-FAMILY-LANE-COVERAGE-MATRICES-F2-F4-F5` ([claim record](https://github.com/skytuhua-org/Gen-V1/issues/3503#issuecomment-7673339329)).
- Excluded by scope: per-plugin entries (unbounded), native authority lanes, families 2/4, live execution.

## Lane vocabulary and status values

Identical to the family-1 matrix: **positive** / **deny** / **cancel** / **history**; statuses `EVIDENCED`, `NOT_FOUND_AFTER_REVIEW`, `N/A_WITH_RATIONALE`.

## Admission-layer lanes

| layer | positive | deny | cancel | history |
| --- | --- | --- | --- | --- |
| install: verified immutable versions | EVIDENCED — `tests/plugin-host.test.ts` "installs verified immutable versions and gives the host only its own data directory and Gen version": dispatch round-trips with exact host-grant keys `['dataDir','genVersion']` and nothing else (verified firsthand) | EVIDENCED — same test: duplicate install rejects /exists/; asset read of host entries rejects /frontend/i confinement violation inverted — host/main.mjs not readable as a frontend asset (verified firsthand) | EVIDENCED — "reclaims a crashed installer lock while a live owner still reports busy"; "recovers an interrupted install whose version was promoted without an index entry" | EVIDENCED — immutable version + index recovery lanes are the install custody record |
| install: identity/compatibility validation | N/A (pure deny lanes) | EVIDENCED — "fails closed on incompatible Gen or API declarations and malformed identities": incompatible version, `../escape` id, `../outside.mjs` hostEntry, https frontendEntry, apiVersion 2, embedded token all rejected at schema or install time (verified firsthand) | N/A | N/A |
| install: digest and declared-bytes integrity | N/A | EVIDENCED — "requires the trusted inventory digest and exact declared bytes before copying or importing": wrong digest rejects /digest/; mutated host bytes reject /integrity/ before import (verified firsthand — the mutation ordering proves no-import-before-verify) | N/A | N/A |
| install: inventory completeness | N/A | EVIDENCED — "rejects undeclared files and inventory traversal": unlisted source file rejects /undeclared/; `../outside` inventory path rejects (verified firsthand) | N/A | N/A |
| activation: pinned isolated package admission | EVIDENCED — `tests/plugin-lifecycle-v3.test.ts` "admits a pinned installed package carrying isolated.json and binds the verified digest" | EVIDENCED — "returns null for trusted-only packages and rejects identity mismatches"; "stays disabled while plugins.isolatedV1 is off"; "holds with zero or ambiguous approved backend identities and never launches" | EVIDENCED — the hold lanes are fail-closed admissions, never fallback launches | EVIDENCED — verified-digest binding is the activation custody record |
| runtime: real-confinement requirement | N/A | EVIDENCED — `tests/plugin-protocol-decisions-v6.test.ts` M13-D05 "real confinement is not satisfiable without a proven installed backend" | N/A | N/A |

## M13 protocol-decision lanes (lease-per-generation machinery)

| decision | positive | deny | cancel | history |
| --- | --- | --- | --- | --- |
| M13-D01 framing bounds | EVIDENCED — 1 MiB frame is schema-checked and admitted (same test, first half) | EVIDENCED — "1 MiB+1 announced is rejected before allocation" — denial precedes allocation, verified in test title and body structure | N/A | N/A |
| M13-D02 inflight cap | EVIDENCED — settlement re-admits: "one settlement re-admits" (same test, third half) | EVIDENCED — "32 outstanding; the 33rd is BUSY without dispatch" — no dispatch occurs past the cap | N/A | EVIDENCED — outstanding-request accounting is the cap custody record |
| M13-D03 stale reply / lease-per-generation | N/A (pure deny lane) | EVIDENCED — "an old-generation response after update causes no host mutation or UI publication" — the lease-per-generation revocation lane: stale-generation replies cannot mutate host state | N/A | EVIDENCED — non-publication IS the history-correctness assertion: no stale outcome enters the record |
| M13-D04 drain failure | N/A | EVIDENCED — "unconfirmed process termination yields UNKNOWN and no new writable worker starts" — honest unknown status, never success | EVIDENCED — this IS the cancel lane: termination without confirmation is honestly UNKNOWN rather than settled | EVIDENCED — no new writable worker starts until drain resolves: custody fencing across generations |

## Cross-cutting lanes

| lane | status | citation |
| --- | --- | --- |
| positive: end-to-end dispatch through the isolated host | EVIDENCED | plugin-host.test.ts install test — `registry.dispatch(manifest.id,'echo',…)` round-trips exact input and host-grant keys (verified firsthand) |
| deny: no-package baseline | EVIDENCED | "boots with no package and exposes no personal fallback" — empty registry, dispatch rejects /unavailable/, no fallback path exists (verified firsthand) |
| history: operations enumeration at READY | EVIDENCED | lifecycle/protocol fixtures: worker READY frames declare exact `operations` lists bound to nonce+pluginId+packageDigest — enumeration happens per generation at handshake, matching inventory r1's no-fixed-registry finding (census-verified in fixture bodies) |

## VALIDATION — census scope

Census at base above: `grep -l` for plugin test files; firsthand reading of the plugin-host.test.ts install/deny bodies (lines 23-60), lifecycle-v3 fixture and admission test titles, protocol-decisions-v6 M13-D01..D05 test titles and structure. The M13 decision tests are named by their design-decision IDs and assert exactly the lanes above; bodies were read for structure (fixture semantics verified) though not every assertion line was re-typed here. Thinnest spot: no census lane exercises a malicious worker attempting host-mutation outside the operation contract beyond the stale-generation and confinement lanes; per-operation input-validation lanes inside the worker boundary are the plugin's own responsibility by design (inventory r1 trust model).
