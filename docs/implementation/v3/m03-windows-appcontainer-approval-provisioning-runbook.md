# M03 windows-appcontainer-v1 approval provisioning and signing runbook

Status: **tooling only. No keys exist, no trust anchor is provisioned, nothing is
activated.** Nothing in this document, the tool or its tests approves anything.

- Every key, statement and signature produced by
  `tests/windows-appcontainer-approval-tooling.test.ts` is synthetic. It is
  generated in a temporary directory and deleted after the run. It is not an
  organisational approval, a real signer or a real trust anchor.
- A signature only proves that a key holder signed. A real approval needs:
  - separate custody of the two role keys by different people;
  - an independent security review of the exact evidence, sources and config;
  - an operator source-lock authorisation;
  - a security owner who authorises provisioning the trust anchor.
  This tool does not supply or check any of those decisions.
- The verifier is still not wired: `defaultWindowsAppContainerHostIo.verifyApproval`
  returns `false`, so a signed record cannot activate the backend. Host wiring,
  live revocation and the ledger are separate work (see the
  [verifier design](m03-windows-appcontainer-approval-verifier-design.md)).

Tool: `scripts/windows-appcontainer-approval-tooling.ts`. Run it with
`pnpm exec tsx scripts/windows-appcontainer-approval-tooling.ts <command>`.
`help` lists every command. Outputs are created exclusively; the tool never
overwrites a file.

## Roles and defaults

| Role | Default key id | Domain prefix signed before the statement |
| --- | --- | --- |
| `securityReview` | `security-review-v1` | `M03_APPCONTAINER_APPROVAL/securityReview\n` |
| `operatorSourceLock` | `operator-source-lock-v1` | `M03_APPCONTAINER_APPROVAL/operatorSourceLock\n` |

Keys are Ed25519. The trust anchor stores the raw 32-byte public key as 64
lowercase hex characters. The fingerprint is the SHA-256 of those 32 bytes and
may also be revoked as a key id.

## 1. Generate one role key per custodian

Each custodian runs this on their own machine, once, for their role only:

```powershell
# Set GEN_KEY_PASSPHRASE in this session only (for example from a password manager);
# never pass the passphrase on the command line.
pnpm exec tsx scripts/windows-appcontainer-approval-tooling.ts generate-key `
  --role securityReview --private-key D:\custody\security-review-v1.pem `
  --public-key D:\custody\security-review-v1.pub.json --passphrase-env GEN_KEY_PASSPHRASE
```

The tool:
- requires absolute paths and refuses any path inside a git work tree, so a key
  cannot be committed by accident;
- creates the private key file exclusively, removes inheritance and grants only
  the current user (`icacls /inheritance:r /grant:r *<sid>:F`; mode `0600`
  elsewhere), re-reads the DACL and refuses any other allowed principal, and only
  then writes the PKCS#8 PEM (AES-256-CBC encrypted when a passphrase is given);
- deletes the file on any failure;
- writes a public JSON record `{kind, keyId, role, publicKeyHex, fingerprint}`.

Hand over only the public JSON. Never share, copy into the repository, or
upload the private key. The two roles must have different custodians and
different keys; the tool refuses one key for both roles. The private key file
owner may still be `BUILTIN\Administrators` when an administrator creates it;
keep custody on a machine and volume the custodian controls. Hardware-backed
keys are a valid alternative if they produce raw Ed25519 signatures over the
same bytes; this tool does not integrate with them.

## 2. Provision the trust anchor (security owner, elevated)

```powershell
pnpm exec tsx scripts/windows-appcontainer-approval-tooling.ts anchor-script `
  --public-key security-review-v1.pub.json --public-key operator-source-lock-v1.pub.json `
  --out provision-anchor.ps1 [--minimum-epoch 1]
```

The tool only writes a PowerShell script. Review it, then run it in an elevated
administrator PowerShell on the target host. It:
- refuses to run without the Administrators role;
- creates `HKLM:\SOFTWARE\Policies\Gen`, `...\M03`, `...\M03\AppContainerApprovalKeys`;
- creates one subkey per key id with `Role` and `PublicKey` as `REG_SZ`;
- creates `...\M03\AppContainerApprovalRevocations` with empty `StatementIds`
  and `KeyIds` (`REG_MULTI_SZ`) and `MinimumEpoch` (`REG_DWORD`);
- sets each created key's owner to `BUILTIN\Administrators` with a protected DACL:
  SYSTEM and Administrators full control, Authenticated Users `ReadKey` only;
- never overwrites: an existing key id with a different role or public key
  aborts the script (rotate with a new key id), and an existing revocation key
  keeps its values.

Verify read-only with `check-anchor`, which uses the host reader
(`readWindowsTrustAnchor`) and its owner/DACL/value-kind checks. Any other
owner, a non-admin writer, a wrong value kind or a missing revocation key makes
the anchor `UNAVAILABLE`. The `SOFTWARE\Policies` parent is not modified; it must
keep its default administrator-owned DACL. The statement ledger under
`%ProgramData%\Gen\M03\approval-ledger` is not provisioned by this tool.

## 3. Revoke, and raise MinimumEpoch

```powershell
pnpm exec tsx scripts/windows-appcontainer-approval-tooling.ts revoke-script `
  --statement-id <uuid> --key-id security-review-v1 --minimum-epoch 3 --out revoke.ps1
```

The generated script is append-only: it adds the given statement ids and key ids
(key id label or 64-hex fingerprint) to the existing `REG_MULTI_SZ` values,
never removes one, and aborts if the values are missing or of the wrong kind.
`--minimum-epoch` must be strictly greater than the current `MinimumEpoch`; the
script aborts instead of lowering the floor. To retire a key, revoke its id and
provision a replacement under a new key id.

Until live revocation is wired (separate scope), a running host only sees a
change on its next approval check. Restart hosts after revoking.

## 4. Build the statement from the actual bytes

Run on a machine with the exact source tree and the operator config:

```powershell
pnpm exec tsx scripts/windows-appcontainer-approval-tooling.ts statement `
  --config C:\gen\m03-appcontainer.json --source-root C:\gen\src `
  --machine-sid S-1-5-21-a-b-c --user-sid S-1-5-21-a-b-c-1001 `
  --security-review-ref <review ticket> --operator-source-lock-ref <source lock ref> `
  --supersession-epoch 1 --valid-days 30 --out statement.json
```

Nothing optional is trusted. The tool:
- parses the config with the host config schema, ignoring any `approvalRecord`;
- hashes the launcher, the evidence artifact named by `proof.evidenceRef`, and
  the worker entry and Node binary, and refuses any digest that differs from the
  config;
- computes the git blob ids of `packages/core/windows-appcontainer-launcher.cs`,
  `packages/core/windows-appcontainer-backend.ts` and
  `scripts/prove-windows-appcontainer-backend.ts` under `--source-root`, and
  refuses any that differ from the config or the proof;
- requires the evidence to be the all-PASS, standard-user native proof with
  every required case exactly once, recorded for the same launcher, sources and
  OS release;
- computes `configurationSha256` with `approvalConfigurationSha256`;
- computes `hostBinding` from the two SIDs exactly as the host does. Get them on
  the target host as the host user with `whoami /user` and the local machine
  SID, or compare against the `host-binding` command run there;
- sets a fresh random UUID `statementId`, `notBefore` now (or `--not-before`),
  and `notAfter` at most 30 days later;
- writes RFC 8785 canonical JSON.

Each signer must review every field of `statement.json` themselves before signing.

## 5. Sign (each custodian, separately)

```powershell
pnpm exec tsx scripts/windows-appcontainer-approval-tooling.ts sign `
  --statement statement.json --role securityReview `
  --private-key D:\custody\security-review-v1.pem --passphrase-env GEN_KEY_PASSPHRASE --out sec.sig.json
```

`sign` refuses non-canonical, over-long or expired statements and signs
`M03_APPCONTAINER_APPROVAL/<role>\n || statement` with Ed25519.

## 6. Assemble and check offline

```powershell
pnpm exec tsx scripts/windows-appcontainer-approval-tooling.ts assemble --statement statement.json `
  --signature sec.sig.json --signature ops.sig.json `
  --public-key security-review-v1.pub.json --public-key operator-source-lock-v1.pub.json --out record.json
pnpm exec tsx scripts/windows-appcontainer-approval-tooling.ts check-record --record record.json `
  --config ... --source-root ... --machine-sid ... --user-sid ... (--public-key A --public-key B | --hklm-anchor)
```

`assemble` requires exactly one signature per role, each over this exact
statement and verifying against the trusted public key file for that role (the
key embedded in a signature file is not trusted), with distinct keys.

`check-record` runs the real `verifyWindowsAppContainerApproval` against
recomputed bindings and either the public key files or, on the target host, the
HKLM anchor. It does not inspect the host token and stubs the replay ledger, so a
PASS is not host verification and not approval.

## Limits

- Tests never write the registry. The generated PowerShell is checked as text,
  and its ACL is checked against `evaluateTrustAnchorSnapshot` with a modelled
  snapshot. It has not been run against a real HKLM on a shared machine.
- The ledger, host wiring, live revocation and packaged proof are separate scopes.
- Who the custodians are and how keys are rotated and backed up is an
  organisational decision outside this tool.
