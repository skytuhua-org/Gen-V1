# M03 windows-appcontainer-v1: install custody and synthetic anchor validation

Status: dormant mechanics. Nothing here activates the backend, provisions a real
trust anchor, creates real keys or counts as organizational approval. M03 stays
incomplete until the final-head native proof, independent security review,
operator source-lock approval and a real HKLM trust anchor all exist.

## Why current installs hold `INSTALL_CUSTODY_UNTRUSTED`

The desktop installer is per-user NSIS (`perMachine: false`,
`allowElevation: false` in `scripts/desktop-assets.ts`). It installs under
`%LOCALAPPDATA%\Programs`, which the user owns and can write. A signed approval
binds byte digests, but a same-user process can replace user-writable files
between the digest check and the spawn. Host composition therefore refuses
every per-user install with `INSTALL_CUSTODY_UNTRUSTED`. This is the expected
state of every current package; it is not a bug to work around.

Installer Authenticode/code-signing is a separate, unproven supply-chain lane.
A valid signature on the installer does not make the installed files
non-user-writable and is not a substitute for install custody.

## Trusted layout (administrator-provisioned)

An administrator copies the launcher, confined worker entry, Node runtime and
the host tree into an administrator-owned location (for example a directory
under `C:\Program Files`) and points the operator config at those paths.
`packages/core/windows-appcontainer-install-custody.ts` checks:

| Object | Rule |
| --- | --- |
| Custody objects: each bound file, its directory, the host root, every folder inside the host root on the way to a host runtime file, host runtime files (`process.execPath`, `apps/server/main.ts`, `apps/server/host.ts`, the AppContainer core modules, launcher source, proof script) | Owned by SYSTEM, Administrators or TrustedInstaller; not a reparse point; every other allow ACE grants at most read/execute (inherit-only CREATOR OWNER allowed) |
| Every ancestor above the custody objects (above the host root), up to the volume root | Trusted owner; not a reparse point; others may read/list and add entries (as `C:\` grants Users), never delete, delete-child, write-DAC, write-owner or write-attribute rights |

### Module lookup folders

An audit of the host found optional bare imports that may be absent from the
install (`import('@anthropic-ai/claude-agent-sdk')`, `import('@cursor/sdk')`,
`import('@earendil-works/pi-coding-agent')`) and several `createRequire` users
(for example `packages/runtime-pi`, `packages/capabilities/pdf.ts`). A bare
specifier that misses the host's own `node_modules` makes Node keep searching
`node_modules` folders in every parent up to the volume root, and CommonJS
`require` also searches `~\.node_modules`, `~\.node_libraries` and
`<node dir>\lib\node`. The repository can't show that no such lookup
happens, so the check looks for these folders instead. Every `<dir>\node_modules` for each
custody directory and each ancestor (including `<host>\node_modules` and
`C:\node_modules`), plus those three global folders, must either not exist or
meet the full custody rule (trusted owner, no reparse point, others read and
execute only). Absent folders pass,
so an ordinary administrator layout is not blocked; `<host>\node_modules` must
be a real directory, not a junction. Folders under an existing `node_modules`
(for example pnpm's junctions) are not enumerated.

This is detection, not prevention. A lookup folder created after composition
is found only at the next launch recheck or approval poll (up to 60 s later).
The optional imports are lazy: they run when a provider is first used, inside
the host process. A package planted in an upward or global folder can
therefore be loaded and run before the recheck sees it; the fence and
revocation that follow can't undo code that already ran.

Pre-activation gate (successor, not implemented here): constrain resolution of
optional bare specifiers to the trusted install tree, for example a resolve
hook installed before any other host import that refuses any bare-specifier
result whose real path is outside `<host>\node_modules`. A refused lookup must
surface as module-not-found, so the existing "SDK unavailable" handling still
works for runtimes that are intentionally absent.

Provisioning: after copying, set the owner of the whole tree to
`BUILTIN\Administrators` and reset ACLs to inherit from `C:\Program Files`
(`icacls <dir> /setowner *S-1-5-32-544 /T` then `icacls <dir> /reset /T`).
Objects owned by an individual administrator account (Windows' default for
objects an administrator creates) are refused, as in #3211.

`ALL APPLICATION PACKAGES` read/execute (inherited from `C:\Program Files`) is
allowed so the AppContainer can still load the worker and Node. Paths must be
normalized drive-absolute paths; UNC and `\?\` paths are refused. Failure to
describe any object (PowerShell error, missing object) fails closed.

## Composition and launch-time rechecks

- Composition: after digests are hashed, custody is checked; any problem holds
  `INSTALL_CUSTODY_UNTRUSTED`. The bound digests are then re-hashed, and a
  change during the check holds `INSTALL_CUSTODY_CHANGED`.
- Every launch: the backend `beforeSpawn` hook re-describes all custody objects
  and re-hashes the launcher, worker entry and Node runtime immediately before
  the launcher spawns, after the orphan sweep and before the approval check.
- Every trust-anchor poll (60 s): the same recheck runs alongside the HKLM read.
- Any drift calls `fence.revoke({state: 'REVOKED', reason: 'INSTALL_CUSTODY_CHANGED: ...'})`.
  The existing #3224 revoke-all terminates only owned generations, and the
  fence never revives; only full recomposition with a fresh verified statement
  can compose again.

Cost: one fixed-path System32 PowerShell call plus three async hashes per
launch: about 2.0 s for 42 objects (custody objects, ancestors and module lookup folders) on the Windows Server 2022 test host. Launches
are infrequent, so no weaker fence was needed.

## Threat boundary

In scope: file-system changes by any non-administrator account (the host's own
user or another local user): replacement, rewrite, re-ACL, re-own, junction
swap, or adding entries inside the host root (for example a new
`packages\node_modules\<module>` folder), at any time before a spawn (blocked
at the next spawn) or while running (revoked within one poll interval).
"Same-user" means the host's account acting through the file system, not by
debugging or injecting into the running host process (excluded below).

Out of scope (documented, not mitigated here): an administrator or SYSTEM
compromise; a non-administrator write ACE that an administrator adds to a file
inside the host tree that is not in the custody list (files are not
enumerated; new files inherit the directory ACL); same-user debugging of the
host process and `NODE_OPTIONS` injection (#3211 threat model); the window
between the last recheck and `CreateProcess` inside the launcher, which needs
the attacker to already hold administrator rights on a custody object; `NODE_PATH`, which, like `NODE_OPTIONS`,
is the host account's own process environment.

## Tests

| Test | Gate |
| --- | --- |
| `tests/windows-appcontainer-install-custody.test.ts`: owner, DACL, CREATOR OWNER, ancestor rights, reparse, missing, recheck digest/describe failures | always |
| `tests/windows-appcontainer-host-wiring.test.ts`: `INSTALL_CUSTODY_UNTRUSTED`, describe failure, `INSTALL_CUSTODY_CHANGED`, poll drift revokes with no revival | always |
| `tests/windows-appcontainer-install-custody.native.test.ts`: real icacls grant, user owner, byte rewrite, junction swap, per-user and ProgramData layouts, missing path | `GEN_M03_NATIVE_CUSTODY=1`, elevated Windows |
| Host-wiring native: admin-owned layout launches once; Users write ACE on the entry refuses the next spawn, revokes, and removing the ACE does not revive | `GEN_M03_NATIVE_CUSTODY=1`, elevated Windows |
| Host-wiring SYNTHETIC anchor E2E (below) | `GEN_M03_SYNTHETIC_ANCHOR_E2E=1`, Windows Administrators |

## Synthetic HKCU-staged anchor E2E (not approval)

Uses merged #3225 tooling: `generateRoleKey` (per-run synthetic Ed25519 keys in
a temp directory), `buildTrustAnchorProvisioningScript` and
`buildRevocationScript` on a throwaway `HKCU\Software\GenM03Synthetic-<id>`
key, and `trustAnchorSnapshotScript(paths, false)` read through
`evaluateTrustAnchorSnapshot`. The staging parent is in HKCU, which the user
owns, so it is left out of the checked objects. The user can therefore delete
or replace the whole staging subtree regardless of the ACLs #3225 sets on the
anchor keys: this run validates the verifier, composition, fence and #3225
script output, not registry custody. In production the parent is SYSTEM-owned
`HKLM\SOFTWARE\Policies` and is checked. The approval statement uses
`SYNTHETIC-NOT-A-SECURITY-REVIEW` / `SYNTHETIC-NOT-A-SOURCE-LOCK` refs, is
signed with the synthetic keys and checked by the real verifier via
`checkApprovalRecordOffline` (host token not inspected, ledger stubbed). Output
is labelled `{synthetic: true, organizationalApproval: false}`.

Verified on Windows Server 2022 (Administrator):
- a correctly signed statement composes; the live fence is CURRENT;
- statement revocation revokes live; the replayed record holds
  `APPROVAL_RECORD_UNVERIFIED`; only a fresh statement composes;
- a Users `SetValue` ACE on the revocation key latches UNKNOWN, and removing it
  does not revive the fence;
- `MinimumEpoch` 2 holds an epoch-1 statement; key revocation revokes live;
- cleanup re-grants Administrators before `DeleteSubKeyTree`; no key remains.

Limits: evidence is the synthetic proof artifact used by the host-wiring tests,
not the committed native proof. This PR changes `windows-appcontainer-backend.ts`
again, so the committed proof's backend source blob cannot match this head and
the host rejects it; the 31-case standard-user proof must be regenerated at the
final head by the proof lane. Production still reads HKLM only, where no anchor
is provisioned, so production composition holds.
