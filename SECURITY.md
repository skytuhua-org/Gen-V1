# Security policy

Last updated: 2026-12-06.

Gen V1 is a beta local application. Security reports should identify the affected version and a minimal, redacted reproduction. The current release line is the focus of review; there is no published response-time or patch-support guarantee for older builds.

## Report privately

Use **Security → Report a vulnerability** on GitHub when available. If it is unavailable, ask the maintainer for a private reporting channel without posting sensitive details. Do not include tokens, provider credential files, private conversations or full application profiles in issues or pull requests.

A useful report includes:

- The affected release or commit and operating system.
- The boundary involved and expected behavior.
- Minimal steps using synthetic data.
- The observed effect and relevant redacted logs.

Ordinary UI bugs and feature requests can use the normal issue templates.

## Application boundaries

- The backend binds to loopback. Remote or multi-user exposure is not an accepted deployment mode.
- Credentials stay in app-owned provider profiles. A local label, configured credential or advertised model list is not verified account identity or entitlement.
- File and operation access is scoped by host grants, validation and explicit approval. Approved project tests and native runtimes execute with local-user privileges; they are not an operating-system sandbox.
- Installed plug-ins are trusted Node extensions: their host entry runs inside the backend process with its privileges, and installing one is equivalent to installing local software. The plug-in index and inventory digests detect damaged or partially written packages; they are not a boundary against other code running as the same Windows user (the supported desktop platform), which can already modify the per-user application install and unprotect current-user DPAPI data. Install plug-ins only from sources you trust, and treat any approved project test or native runtime as able to install one.
- Generated JavaScript runs in opaque workers with bounded messages, schema checks and a watchdog. There is no hard per-worker operating-system memory quota.
- Native work retains ownership until teardown is confirmed. Do not remove guard files or clear blocked metadata to bypass an unfinished sign-in or process.
- Model output and learned skill text do not grant permissions. Review consequential actions and proposed skill changes before approval.

## Interpreting tool receipts

Authorization determines whether the host permits a tool call. Its receipt records the decision and the effects the host observed. For example, the host records admission and settlement of a plug-in tool call. Actions inside that plug-in and native Hermes skill calls can fall outside host observation. An absent receipt alone cannot establish whether an action occurred.

Use the [tool authority matrix](docs/review-evidence/issue-3503/tool-authority-matrix.md) to check the evidence available for a specific tool and its listed coverage gaps. When a tool or runtime changes what the host can observe, regenerate the matrix and review this guidance alongside it.

## Handling local data

The backend data directory defaults to `%LOCALAPPDATA%\GenerativeHarness`. It can contain credentials, attachments, conversations, skill files and operation receipts. The native window/session profile defaults to `%APPDATA%\GenerativeHarnessDesktop`.

On Windows, the host can authenticate tool effects with a signing key bound to the application profile and protected by Windows Data Protection (DPAPI) for the current user. This capability is unavailable on Linux and macOS. When effect auditing or bound tool approvals are enabled and the host cannot create or reopen that key, existing history remains readable. The host refuses new actions that need an authenticated approval. Attempts to sign an effect report `EFFECT_KEY_UNAVAILABLE`.

Keep these directories out of source control. Raw test evidence is governed by the [evidence retention policy](docs/evidence-retention.md): unredacted local/raw evidence is forbidden in git, while minimized curated receipts tied to verification claims are permitted within the documented inventory ceilings. Close the application before copying a profile for backup. Removing a local account registration or signing out locally does not imply that a provider revoked remote sessions or grants.

For verification scope and known acceptance limits, see [the completion report](docs/archive/2026-11-01-product-completion.md).
