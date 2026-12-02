# M03 Windows AppContainer: trusted module resolution (pre-activation gate)

Status: dormant mechanics. Nothing is activated, no keys exist, and this is not an approval.

## Problem

The host loads optional runtimes lazily with bare specifiers
(`@anthropic-ai/claude-agent-sdk`, `@cursor/sdk`, `@earendil-works/pi-coding-agent`)
and some code walks `require.resolve.paths()` (`packages/runtime-pi/credentials.ts`).
When the install's own `node_modules` lacks a package, Node keeps searching every
parent `node_modules` up to the volume root and the global CommonJS folders
(`~/.node_modules`, `~/.node_libraries`, `<node dir>/lib/node`). Install custody
(#3247) only detects such folders at the next launch or poll; a planted package
could already have run inside the host by then.

## Rule

`packages/core/trusted-module-resolution.ts` registers a synchronous Node resolve
hook (`module.registerHooks`) that runs for `import`, `import()`, `require`,
`require.resolve` and `createRequire` on the host's main thread. After the default
resolution, a `file:` result is refused when its real path is outside both the
install root and the real path of `<install>/node_modules`, and either:

- the specifier is bare, or
- the path contains a `node_modules`, `.node_modules` or `.node_libraries` segment
  (absolute paths built from lookup-path walks).

A path that can't be resolved to a real path is refused. Real paths are judged, so a
junction inside the root that points outside is refused. Refusals throw
`ERR_MODULE_NOT_FOUND` (ESM) or `MODULE_NOT_FOUND` (CommonJS), and the planted
module is never evaluated. Intentionally absent optional runtimes therefore keep
their existing "unavailable" handling. Builtins (`node:`) are unaffected.

## Wiring

`packages/core/trusted-module-resolution-preload.ts` installs the hook with the
install root two levels above itself. It is loaded with a second `--import`, after
the tsx loader and before the entry module, by `nodeSidecarArguments`
(`apps/desktop/backend-policy.ts`, the packaged host) and `desktopSignInArguments`
(`apps/desktop/auth-launcher.ts`, the sign-in helper). Static imports of the entry
graph are therefore also covered. Both files are in `REQUIRED_RUNTIME_FILES`.

## Limits

- The hook covers only the thread it was registered on. Worker threads started with
  `execArgv: []` (PDF, SQLite, tool programs) and separately spawned Node processes
  (for example `packages/runtime-official/history.ts`) are not covered.
- `node --import tsx apps/server/main.ts` development runs and the bench-only
  `dist/host/main.mjs` bundle don't load the preload.
- Same-user `NODE_OPTIONS`/debugging remains outside the threat model (#3211).
- The rule trusts everything inside the install root; that is safe only together with
  #3247's install custody, which keeps every folder inside the root non-user-writable.
