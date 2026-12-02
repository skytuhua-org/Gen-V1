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
`require.resolve` and `createRequire` on the thread that loads it. After the default
resolution, every `file:` result must canonicalize (`fs.realpathSync.native`) to a
path inside the install root or inside the real path of `<install>/node_modules`.
Anything else is refused, whatever the specifier: upward and global lookup folders,
`<node dir>/lib/node`, absolute paths built from `require.resolve.paths()` walks
(`packages/runtime-pi/credentials.ts`), and look-alike siblings.

- Paths are compared on whole segments, using roots that end in a separator.
- Only ASCII case is folded on Windows. Full Unicode folding would map KELVIN SIGN
  (U+212A) onto `k`, but NTFS treats it as a different name.
- Canonical real paths expand 8.3 short names and resolve junctions, so a junction
  inside the root that points outside is refused.
- A path that can't be canonicalized is refused.

Refusals throw `ERR_MODULE_NOT_FOUND` (ESM) or `MODULE_NOT_FOUND` (CommonJS), and the
refused module is never evaluated. Intentionally absent optional runtimes keep
their existing "unavailable" handling. Non-file results (`node:` builtins) are
unaffected.

## Wiring

`packages/core/trusted-module-resolution-preload.ts` installs the hook with the
install root two levels above itself. It is loaded with a second `--import`, after
the tsx loader and before the entry module, so the static entry graph is covered too.

| Process | Where the arguments are built |
| --- | --- |
| Packaged host sidecar | `nodeSidecarArguments` (`apps/desktop/backend-policy.ts`) |
| Sign-in helper | `desktopSignInArguments` (`apps/desktop/auth-launcher.ts`) |
| Pi worker child (Pi SDK) | `packages/runtime-pi/index.ts` |
| Cursor worker child (Cursor SDK) | `officialRuntimeCommand('cursor-sdk')` (`packages/runtime-official/environment.ts`) |
| Claude history child | `packages/runtime-official/history.ts` |
| Hermes ACP server child | `acpArgs` (`packages/runtime-hermes/index.ts`) |

Children use `TRUSTED_MODULE_PRELOAD_ARGUMENTS`. Both preload files are in
`REQUIRED_RUNTIME_FILES`.

`tests/trusted-module-resolution.test.ts` builds a temporary install with the real
preload files and runs it through `nodeSidecarArguments`. Planted packages in an
ancestor `node_modules`, a global `~/.node_modules`, a `lib/node` folder and a Kelvin
look-alike sibling never run, whether reached by static import, dynamic import,
`require`, absolute path or a `resolve.paths()` walk, or from a child started with
`TRUSTED_MODULE_PRELOAD_ARGUMENTS`. A control run without the preload loads the same
planted package.

## Limits

- Worker threads started with `execArgv: []` don't inherit the hook: PDF, SQLite and
  tool-program workers. Module loads inside those threads are not confined; that is a
  documented residual before activation.
- Child processes that are not Gen's own tsx entries are out of scope:
  - plugin hosts, which load packages from the data directory by design;
  - the Gemini CLI bundle;
  - the Claude native binary;
  - integration payloads.
- `node --import tsx apps/server/main.ts` development runs and the bench-only
  `dist/host/main.mjs` bundle don't load the preload.
- Same-user `NODE_OPTIONS`/debugging remains outside the threat model (#3211).
- The rule trusts everything inside the install root. That is safe only together with
  #3247's install custody, which keeps every folder inside the root non-user-writable.
