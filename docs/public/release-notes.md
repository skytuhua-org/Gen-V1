# Preview release notes

Gen is a Windows x64 preview. Source features, published downloads and acceptance results have different scopes.

[Get started](getting-started.md) · [Feature tour](features.md) · [Changelog](../../CHANGELOG.md)

## Preparing v0.6.6

The next Windows x64 preview focuses on the workspace. You can follow the task plan while working, inspect related places on a map, and keep your draft as you move a document between docked and floating views. PDF controls and image comparisons support keyboard navigation and reduced motion.

The v0.6.5 updater follows the stable channel. To try v0.6.6 after publication, download its installer from the [release list](https://github.com/skytuhua-org/Gen-V1/releases).

## What you can download

The [v0.6.5 prerelease](https://github.com/skytuhua-org/Gen-V1/releases/tag/v0.6.5) is the current published preview, published 2026-12-05. It includes an unsigned Windows x64 installer. It is not a stable release.

The [v0.6.1 prerelease](https://github.com/skytuhua-org/Gen-V1/releases/tag/v0.6.1) is the earlier published preview. Use the source setup instructions to try changes made after the v0.6.5 prerelease. Release availability can change; check the [release list](https://github.com/skytuhua-org/Gen-V1/releases) before choosing an installer.

<a id="065--2026-12-05"></a>

## 0.6.5 — 2026-12-05

This published unsigned prerelease covers all changes since v0.6.1, including the 0.6.4 source
preview. See the [grouped changelog](../../CHANGELOG.md#065--2026-12-05) and
[visual workspace guide](../visual-workspace.md). Highlights include:

Interim scope: see [Pending 0.6.5 freeze gates (not yet merged)](#pending-065-freeze-gates-not-yet-merged)
for unmerged scope, not shipped changes. #584 is deferred.

Providers: OpenAI — **Verified** (recorded live acceptance); Claude, Gemini,
Cursor, Pi, OpenAI-Codex, GitHub Copilot, xAI, Kimi, OpenCode and Meta/Muse —
**Preview-unverified**. These labels describe live acceptance evidence, not
availability or verification of every 0.6.5 build. See the
[verification record](../verification/README.md).

Generated apps are **Preview**. 0.6.5 ships as an **unsigned prerelease (preview)**,
not a stable-channel promotion.

**Upgrading from v0.6.1:** download and run the 0.6.5 installer over the existing
install; the in-app updater is not available in v0.6.1. There is no rollback to
v0.6.1. Close the app fully and back up your profile/data first: the default
backend data is in `%LOCALAPPDATA%\GenerativeHarness` and the desktop window/session
profile is in `%APPDATA%\GenerativeHarnessDesktop`
([documented locations](getting-started.md#keep-your-data-recoverable)).
In-app stable-update checks apply only to later upgrades from 0.6.5.
Expect Windows SmartScreen to show a
"Windows protected your PC" warning when installing it.

- **Workspace and UI:** durable split layouts, retained editors, in-app floating
  conversations, parked-view recovery, undo/redo, named layouts, project colors
  and a unified overview/plan timeline. Legacy canvas records survive retirement
  of the built-in Code Review, Research, Custom and Visuals presets. Ask/Attach/Open
  source selections are creatable from the keyboard without a pointer (#949), and
  control boundaries meet 3:1 non-text contrast in both themes (#972).
- **Conversations and agents:** loaded-message search, saved local prompts,
  command/skill selection, terminal excerpts and paged Personal/agent reads.
  Separately gated work adds typed delegation, budgeted multi-agent tasks,
  background scheduling, human handoffs, proposed GitHub intake, fixed-cut
  inspection, quoted-context new tasks and inert history imports.
- **Context, memory and Hermes:** inspectable request budgets, usage/timing and
  compaction costs; gated source-bound context preparation, repository maps,
  loss-aware compaction and opt-in source-linked project memory with review,
  exclusions and recovery. Shared model scheduling improves runtime accounting;
  warm reuse remains experimental.
- **Integrations and MCP:** public plug-in API v1, independently versioned and
  integrity-checked packages, durable plug-in data and optional Personal Visuals.
  Approved Context7 operations expose reference/advisory provenance. Isolated
  extension workers have separate activation holds.
- **Git and developer tools:** managed worktrees, selective commits, checkpoint
  history and diff review; gated restore, code intelligence, rename recovery,
  restricted debugging, build/browser verification and a source-aware workbench.
- **Settings and attention:** searchable supported settings, reversible appearance
  previews, protected environment values, a shared shortcut reference, durable
  Inbox/custom attention and improved profile-scoped GitHub sign-in.
- **Desktop and updater:** guarded stable-update checks, deferred/retry handling,
  restored conversation detachment/docking, closed-window recovery, stable bounds,
  compact startup feedback and stronger packaging/export checks.
- **Security:** separately gated project trust, secret
  references, single-use approvals and recoverable effect receipts; stronger MCP
  credential redaction at MCP output, document permissions and custody checks.

### Performance and fixes

- Paged reads, lazy panels and reduced rescanning accompany fixes to drafts/focus
  and checkpoints.

### Runtime reliability and safety

- Preserve schedule pauses, cancellations, newer leases and blocked states during recovery and late delivery reconciliation.
- Reject plan progress and report writes based on stale revisions; advance report cursors only through the events actually consumed.
- Bound package advisory cache reuse to 24 hours, require fresh snapshot provenance for clean results, and block inconsistent screening decisions.
- Validate initial terminal commands before spawning; retain complete characters when trimming scrollback and keep transcript cursors in bounds.
- Measure thread-note budgets against the stored text, keeping memory bounded for continuity rather than treating it as source evidence or approval.
- Redact integration error metadata and reject causes, property names or formatter accessors that cannot be safely scrubbed of credentials.
- Avoid host restart hangs when event-stream clients disconnect during shutdown, without waiting for duplicate close events.
- Keep the isolated extension lifecycle off by default and its catalog hidden while disabled; keep migration updates blocked and prevent worker replacement until prior shutdown is confirmed.
- Bound provider history and session-header reads, reject malformed history, and tighten startup deadlines, cancellation cleanup and optional usage waits.
- Keep Inbox notifications beyond a 30-item delivery batch pending for the next
  delivery instead of marking them delivered unseen. (#915)
- Resolve project environment overrides before decrypting, so a shadowed device
  secret is never unprotected. (#917)
- Skip null or malformed entries in external issue intake without dropping the
  valid issues in the same batch. (#920)
- Bound optional composer prediction context by its serialized size, including
  escaped characters, so JSON-heavy chats stay within the limit. (#933)
- Retain a known-bad integration denial when an advisory refresh fails, instead
  of losing the prior denial during a failed refresh. (#936)

### Current source

Answers appear while the model writes. Before an approved agent edit in a project, Gen keeps a copy of the file; open the Diff panel, then More, then Restore a checkpoint to get it back. Files with secret-like names, binary files and very large files are not copied. Every commit and push from the app is checked for secrets first.

Gen keeps saved chats, thread notes and workspace checkpoints. The host leaves retired feature records in existing profiles. Settings has five sections. See the [feature tour](features.md) and the [implementation ledger](../progress.md#implementation-acceptance-and-activation) for current capabilities and verification limits.

Generated apps are **preview**. `GENERATED_APPS_ENABLED` controls discovery, creation and artifact mounting. Earlier host checks cover the revisions they tested.

Browser and desktop control require an approved driver and explicit consent. Both control flags default to off. See the [control evidence](../implementation/v6/M16/handoff.md) for the outstanding verification requirements.

### Provider acceptance

These labels describe repository evidence, not the current user's sign-in or a guarantee for every later revision. `packages/contracts/connections.ts` lists nine implemented connection routes plus two unavailable/pending entries. Only the owned OpenAI subscription has genuine inference evidence in [the 2026-11-01 acceptance report](../archive/2026-11-01-product-completion.md#remaining-acceptance); an implemented adapter or a configured credential is not live-provider verification.

| Provider / connection ID | Acceptance label | Evidence / boundary |
| --- | --- | --- |
| OpenAI — `openai` | **Verified** | Historical owned subscription + Hermes live inference only; [acceptance report](../archive/2026-11-01-product-completion.md#remaining-acceptance). Not current installed-Windows acceptance |
| OpenAI Codex — `openai-codex` | **Preview-unverified** | Report records signed out; independent live sign-in/entitlement/task acceptance open |
| GitHub Copilot — `github-copilot` | **Preview-unverified** | Report records signed out; independent live acceptance open |
| xAI / Grok — `xai` | **Preview-unverified** | Report records signed out; independent live acceptance open |
| Claude Code — `claude-code` | **Preview-unverified** | Report records unavailable runtime; independent live acceptance open |
| Gemini CLI — `gemini-cli` | **Preview-unverified** | Report records unknown state; independent live acceptance open |
| Cursor — `cursor-sdk` | **Preview-unverified** | Report records signed out; independent live acceptance open |
| Kimi Code — `kimi-coding` | **Preview-unverified** | Report records signed out; independent live acceptance open |
| OpenCode Go — `opencode-go` | **Preview-unverified** | Report records signed out; independent live acceptance open |
| Separate OpenCode runtime — `opencode` | **Preview-unverified** | Registry says runtime-pending, not an available runtime |
| Meta / Muse — `meta` | **Preview-unverified** | Registry says unavailable; entitlement/integration unverified |

## 0.6.4 source preview

The 0.6.4 preview kept the original conversation workspace, project/thread navigation, compact composer, neutral dark/light themes and interactive task catalog. Changes include:

- A public plug-in API with independent package versions, compatibility checks, file inventories and durable data outside application updates.
- A main workspace that works without an optional plug-in installed.
- A searchable combined model/reasoning picker, project selection and Build/Plan controls in the composer.
- Compact project context and usage tools with minimize controls; validated plans open automatically.
- Sidebar collapse and narrow-window navigation, with a compact composer.
- Native startup feedback and close/reopen recovery checks for the current candidate.

The [screenshots and videos](media/README.md) show the actual public browser interface from source commit `cb504d0e392fde9e70883b7b7c2e808e13488b7c`, using authored sample data. They do not demonstrate live inference or a packaged installation.

## Verified scope and remaining work

The 0.6.4 source preview passed its Windows CI run. Focused native candidate checks covered workspace cleanup and normal close/reopen recovery. For later revisions, check [GitHub Actions](https://github.com/skytuhua-org/Gen-V1/actions) for the exact commit; source CI does not verify an installed upgrade. Earlier genuine OpenAI/Hermes task verification is documented in [the acceptance report](../archive/2026-11-01-product-completion.md); it does not prove every later build or connection.

### Pending 0.6.5 freeze gates (not yet merged)

These items are in 0.6.5 scope but not merged and ship only if they pass freeze gates.

- Layout-resilience verification at UI zoom and OS text scaling (#589).
- UI acceptance repairs (#896): preserve main selection when detaching a non-main
  conversation, improve dock previews and keyboard float resizing, and refine
  compact composer, plan and workspace-surface behavior.
- Independent installed-Windows memory retention and opt-in qualification (#782):
  draft CI-only work, not completed acceptance or a user-facing feature.

### Known issues

- Acceptance of installing 0.6.5 over an existing v0.6.1 install with profile/data
  preserved is still open/unverified; source or candidate checks do not prove it.
- Independent live sign-in, model entitlement and task acceptance beyond the
  evidenced OpenAI route, and the broader generated-application **Preview** quality pilot,
  remain open.
- Physical multi-monitor/mixed-DPI placement, native popup focus/sound/privacy,
  DPAPI round-trip and browser occlusion still require target acceptance.
  Desktop acceptance across mixed-DPI and multi-monitor setups (#584) is deferred
  from 0.6.5.
- New native canvas-panel detachment/free-floating desktop views are unavailable.
  Gemini/Cursor native compaction, the separate OpenCode agent runtime and
  Meta/Muse access remain unavailable; tested native session forks are unsupported.
- Isolated-extension activation still has a backend-launch-binding hold.
  Browser/desktop control and paired-client remote access are unavailable.
- Advanced capabilities retain default-off and per-platform acceptance gates.
  Historical full-suite failures, skipped/opt-in checks and partial milestone
  evidence are not whole-product 0.6.5 acceptance; existing large-chunk build
  warnings and visual-fidelity/user acceptance remain unresolved.

The [visual-workspace verification report](../visual-workspace-verification.md),
[extension handoff](../implementation/v6/M13/handoff.md) and
[session capability evidence](../implementation/v6/M14/handoff.md) record scoped checks
and holds, not blanket release approval.

A bounded review of 28 captured alerts from the older default branch found none applicable to the evaluated 0.6.4 source. It did not cover newly disclosed advisories outside that set or every opaque bundled binary, and is not a vulnerability-free claim.

In the current source preview, the conversation pane's **Detach conversation** action floats it inside Gen; use **Return to main** or drag it to a split edge. On Windows desktop, the sidebar's **Detach thread** instead opens a pinned native window. See the [visual workspace guide](../visual-workspace.md) for both paths. Neither action enables new native detachment for canvas panels. Native compaction is adapter-dependent: Cursor rejects it; Gemini requires an advertised `/compress` command. The separate OpenCode agent runtime and Meta/Muse access remain unavailable. Historical design and desktop documents retain older proposals and evidence; the current UI and these limits take precedence.

## Data, licensing and attribution

Existing profiles keep the `GenerativeHarness` and `GenerativeHarnessDesktop` namespaces. Close the app before backups and retain saved drafts, receipts and blocked-operation records during troubleshooting. A source build or candidate check does not establish that an installed upgrade preserved a real profile.

First-party source remains proprietary and unlicensed for redistribution under [LICENSE](../../LICENSE). Retained third-party components keep their original terms; see [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md). This presentation does not change those terms.
