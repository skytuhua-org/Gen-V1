# Gen plug-in API v1

Gen keeps its conversation workspace, navigation, settings, composer, generative catalog and native windows. Installed plug-ins can supply host modules and personal skill metadata. The harness builds and opens with no plug-in installed.

The first release of this API requires Gen **0.6.4**. Older installations need an initial application upgrade. A package must declare the actual Gen versions it supports; the host rejects incompatible API and version declarations.

## Package format

```text
plugin.json
plugin-files.json
frontend/index.html
frontend/main.js
host/main.mjs
```

`plugin.json` is a strict `PluginManifest`:

```json
{
  "id": "example-plugin",
  "name": "Example workspace",
  "version": "1.0.0",
  "apiVersion": 1,
  "compatibleGenVersions": ">=0.6.4 <0.7.0",
  "frontendEntry": "frontend/index.html",
  "hostEntry": "host/main.mjs"
}
```

IDs use lowercase letters, numbers and single hyphen separators, with an 80-character limit. Package paths are bounded relative paths. Frontend entrypoints are HTML under `frontend/`; host entrypoints are standalone ESM bundles under `host/`. Do not package credentials, account stores, browser profiles or mutable application state.

Two optional fields extend the strict manifest. `workspaces` declares contributed workspaces and is described below. `skills` declares personal-scope skill metadata: at most 128 entries with unique IDs, each naming an `entry` path ending `/SKILL.md` and the complete unique set of package files under that entry's directory. Private catalogs require their own scoped provider; the field opts in to Personal metadata only.

`plugin-files.json` declares every other package file using its exact byte length and SHA-256:

```json
{
  "version": 1,
  "files": [
    {"path": "plugin.json", "bytes": 228, "sha256": "<64 lowercase hex characters>"},
    {"path": "frontend/index.html", "bytes": 102, "sha256": "<64 lowercase hex characters>"},
    {"path": "frontend/main.js", "bytes": 2048, "sha256": "<64 lowercase hex characters>"},
    {"path": "host/main.mjs", "bytes": 4096, "sha256": "<64 lowercase hex characters>"}
  ]
}
```

The displayed lengths and digests are placeholders: compute them from the finished package. The trusted installation digest is the SHA-256 of **the raw `plugin-files.json` bytes**, not a hash of reserialized JSON. Inventory verification rejects undeclared files, changed bytes, links, traversal and oversized payloads before activation.

## Install, inspect and remove

Close Gen before changing its installed plug-in inventory. From a Gen source checkout:

```powershell
pnpm exec tsx scripts/plugin.ts install C:\Packages\example-plugin <trusted-inventory-sha256>
pnpm exec tsx scripts/plugin.ts list
pnpm exec tsx scripts/plugin.ts remove example-plugin
```

Obtain the expected digest through the trusted package handoff. Calculating a new digest for an unexplained or altered package does not establish trust.

The default Windows registry lives at `%LOCALAPPDATA%/GenV1/plugins`. `HARNESS_PLUGIN_DIR` selects an explicit alternative. Installed versions are immutable at `<root>/<id>/<version>`; activation is recorded separately. Persistent private data belongs at `<root>/data/<id>`, outside the application installation directory. The host supplies that directory to the plug-in.

Removal deactivates the plug-in and retains installed versions and data. Restart Gen to refresh installed plug-ins. Application updates preserve this separate directory and reverify the current active inventory before installation. An incompatible or unverifiable installed package prevents an unsafe update.

## Host implementation

Build contracts from the public `@gen-v1/plugin-api` package. `node scripts/build-plugin-api.mjs` builds that package from a Gen checkout. Its `./host-utilities` export includes `acquireProfileLease` for single-writer persistent state.

The host entry exports a default module:

```ts
import type {PluginHostModule} from '@gen-v1/plugin-api';

export default {
  async activate({dataDir, genVersion}) {
    return {
      operations: {
        'conversation.load': async (input, signal) => {
          // Validate this plug-in's scope and return bounded JSON records.
          return readAuthorizedConversation(dataDir, input, signal);
        }
      },
      validateSurface: async surface => validateCurrentWindowAuthority(surface),
      isBusy: async () => hasPendingWork(),
      close: async () => flushAndCloseOwnedResources()
    };
  }
} satisfies PluginHostModule;
```

The functions in this example are implementation responsibilities. The host context contains only `dataDir` and `genVersion`. It supplies no personal Store, runtime, account resolver, credential manager or personal-command client. A plug-in host is trusted Node code; this context is an integration boundary, not an adversarial JavaScript sandbox.

Each operation must validate authorization, input identity and size before effects. Preserve stable request identities and uncertain outcomes; do not silently replay a timed-out action. Read protected configuration and credentials from the plug-in's external private storage. Return bounded, credential-free JSON. An unavailable operation must reject clearly. Implement `isBusy` and `close` so normal shutdown and update readiness can be assessed honestly.

## Optional workspaces in Gen 0.6.5

SDK package 1.1.0 adds optional `workspaces` metadata while keeping API version 1.
Each contribution declares an ID, title and registered `entryView`; these declarations remain valid package metadata. Use `compatibleGenVersions: ">=0.6.5 <0.7.0"`
when consuming this extension. Gen's built-in workspaces remain available when
the plug-in is absent or removed. No private preset belongs in the public shell.

The desktop still verifies saved surface identities with the installed host. The shell does not serve package frontends or expose a browser RPC bridge.

## Verification boundaries

Test no-plug-in startup, installed-package integrity, denied operations, unavailable capabilities, cross-scope rejection, stale requests, saved-state recovery, removal and compatibility changes. Inspect frontend output, native bundles, packaged host inputs and source maps independently. The public source/runtime allowlists are exact reviewed inputs; unknown files require an explicit review and manifest edit.

Unit tests and successful builds do not establish native window behavior, installed update success, external service access or live execution. Installed update acceptance requires a suitable isolated Windows target and verification that user data and separately installed plug-in files survive a real stable-version upgrade.
