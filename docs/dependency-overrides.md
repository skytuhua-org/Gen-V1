# Dependency overrides

`package.json` `pnpm.overrides` entries, their purpose, and how liveness is
verified. Overrides are a supply-chain control: they exist to keep vulnerable
or broken transitive versions out of the dependency graph. An override whose
selector no longer matches anything in the graph is dead weight — it silently
stops protecting anything while still looking like a mitigation — so dead
selectors are removed as they are discovered, and
`tests/supply-chain-overrides.test.ts` guards the invariant.

## Current overrides

| Selector | Target | Purpose |
| --- | --- | --- |
| `@hono/node-server` | `2.1.9` | Floor for the Hono Node adapter used through transitive deps; keeps the graph on a single patched line. |
| `hono` | `4.13.19` | Floor for Hono itself; pinned above known-vulnerable releases. |
| `glob@13.0.6` | `14.0.6` | Selective floor: dependents requesting exactly glob 13.0.6 are moved onto the patched 14.x line. |
| `minimatch@9.0.9` | `11.0.10` | Selective floor for the minimatch 9.x line (ReDoS class). |
| `minimatch@10.2.6` | `11.0.10` | Selective floor for the minimatch 10.x line. |
| `minimatch@11.0.9` | `11.0.10` | Patch bump within the minimatch 11.x line. |
| `fast-xml-parser` | `5.12.1` | Floor across all fast-xml-parser consumers (entity-expansion / XML-injection class fixes). |
| `cross-spawn@^7.0.0` | `7.1.2` | Floor for cross-spawn 7.x (CVE-2024-21538 ReDoS). Verified load-bearing: stripping it re-introduces 7.0.6 into the resolution. |
| `engine.io-client>ws` | `8.23.1` | Selective floor for the `ws` instance used through engine.io-client. Verified load-bearing: stripping it drops that instance to 8.21.3. |
| `tar@^7.5.7` | `7.5.24` | Floor for tar 7.x (path-traversal class fixes). |

## Removed dead selectors

Selectors below matched nothing in the live dependency graph. Evidence:
removing them and re-resolving (`pnpm install --lockfile-only`) produced zero
version-set change for the affected packages.

| Selector | Target | Removed | Evidence |
| --- | --- | --- | --- |
| `get-uri@8.0.1>basic-ftp` | `6.2.6` | #3786 T01 | Live graph carries only get-uri 8.0.2 (`pnpm why get-uri`); removal changed nothing. |
| `undici@8.10.2` | `8.12.2` | #3786 T01 | No dependent requests undici 8.10.2; resolution identical (6.29.2 / 7.30.5 / 8.12.4 / 8.14.1) with and without the override. |

## Audit posture

`pnpm audit --prod --audit-level=high` exits 0. Residual moderate/low
advisories are accepted where no patched upgrade path exists inside the
semver range of the dependent; re-run the audit after dependency bumps and
document any new residual here.

## Verifying liveness

To test whether an override still does anything:

1. Remove the selector from `pnpm.overrides`.
2. Run `pnpm install --lockfile-only`.
3. Diff the resolution versions of the affected package (`pnpm why <pkg>` or
   the `pnpm-lock.yaml` package entries). If nothing changes, the selector is
   dead: keep it removed. If a vulnerable version reappears, restore the
   override — it is load-bearing.
