<div align="center">

<br />

<img src="docs/public/brand/gen-v1-logo.svg" width="320" alt="Gen V1" />

<h3>A local workspace for working with coding agents</h3>

<p>
  Review diffs, trace failed builds, and work through migration plans directly inside the conversation.<br />
  Gen V1 runs a local host on Windows and saves threads, interactive views, and action receipts so you can pick up right where you left off.
</p>

<p>
  <a href="https://github.com/skytuhua-org/Gen-V1/releases/tag/v0.6.5">
    <img src="https://img.shields.io/badge/preview-v0.6.5-7C4DFF?style=flat-square" alt="Preview v0.6.5" />
  </a>
  <img src="https://img.shields.io/badge/platform-Windows%20x64-18181B?style=flat-square" alt="Platform Windows x64" />
  <img src="https://img.shields.io/badge/runtime-Hermes%20Agent-18181B?style=flat-square" alt="Runtime Hermes Agent" />
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-Proprietary-18181B?style=flat-square" alt="License Proprietary" />
  </a>
</p>

<p>
  <strong><a href="https://github.com/skytuhua-org/Gen-V1/releases/tag/v0.6.5">Download v0.6.5 Preview</a></strong>
  &nbsp;&middot;&nbsp;
  <strong><a href="#see-gen-v1-in-action">See It in Action</a></strong>
  &nbsp;&middot;&nbsp;
  <strong><a href="#inside-the-workspace">Workspace Tour</a></strong>
  &nbsp;&middot;&nbsp;
  <strong><a href="#run-from-source">Run from Source</a></strong>
  &nbsp;&middot;&nbsp;
  <strong><a href="#documentation">Docs</a></strong>
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/public/media/workspace-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/public/media/workspace-light.png" />
  <img src="docs/public/media/workspace-dark.png" width="100%" alt="Gen V1 workspace showing an inline trace waterfall and option comparison in dark and light themes" />
</picture>

<p><sub><em>Gen V1 workspace preview from current source with sample data. The screenshot follows GitHub's light or dark theme.</em></sub></p>

</div>

---

## Why Gen V1

<table>
  <tr>
    <td width="33%" valign="top">
      <strong>Interactive thread views</strong><br /><br />
      Sort comparisons, inspect PR branch graphs, filter CI logs, or check off migration plans in structured views rendered directly inside the conversation from 48 trusted UI components.
    </td>
    <td width="33%" valign="top">
      <strong>Local host &amp; durable state</strong><br /><br />
      The Windows Electron shell and loopback Fastify host persist conversations, drafts, task state, and SQLite action receipts &mdash; with full-thread Markdown export and interruption recovery.
    </td>
    <td width="33%" valign="top">
      <strong>Account-pinned Hermes runtime</strong><br /><br />
      The pinned Hermes Agent loop runs locally, keeps each thread bound to its selected provider account, exposes inspectable skills, and checks host permissions before carrying out actions.
    </td>
  </tr>
</table>

---

## See Gen V1 in action

Every demo below plays directly inline &mdash; no downloads required. Each clip is a silent capture of the real Gen V1 interface driven by scripted sample data.

### Review a pull request &amp; resolve conflicts

Inspect conflicting commits right inside the branch graph, resolve conflicts, watch checks turn green, and follow the merge &mdash; without leaving the thread.

<p align="center">
  <img src="docs/public/media/readme-pr-review-anim.webp" width="100%" alt="Animated demo of reviewing a pull request, inspecting commit conflicts, resolving them, and merging in Gen V1" />
</p>

### Trace a failed CI build

Filter a Windows build log down to the failing `typecheck` step and expand the compiler diagnostic inline.

<p align="center">
  <img src="docs/public/media/readme-ci-diagnostic-anim.webp" width="100%" alt="Animated demo of filtering a Windows CI log to typecheck and expanding the compiler error in Gen V1" />
</p>

### Work through a migration checklist

Turn a multi-step session-store migration into an interactive checklist and check off completed steps directly in the thread.

<p align="center">
  <img src="docs/public/media/readme-migration-checklist-anim.webp" width="100%" alt="Animated demo of checking off steps in an interactive migration checklist in Gen V1" />
</p>

<p><sub><em>All clips use scripted responses and sample data; simulated PR checks and merges do not touch GitHub. See <a href="docs/public/media/launch-demos.md">workflow transcripts and capture notes</a> for details. The thread publish flow is not depicted in these clips; its real-user verification record (a real draft pull request created from a reviewed managed working copy on Windows x64, with currently open defects) is linked from the capture notes.</em></sub></p>

---

## Inside the workspace

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/public/media/models.png" width="100%" alt="Searchable model picker with reasoning effort controls" /><br />
      <strong>Searchable model picker &amp; reasoning controls</strong><br />
      <sub>Filter across connected providers, adjust per-model reasoning effort, and keep existing threads pinned to their original account.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/public/media/skills.png" width="100%" alt="Skills and Integrations settings showing inspectable instructions, files, and revision history" /><br />
      <strong>Inspectable skills &amp; Settings</strong><br />
      <sub>Search all settings, preview appearance changes, and inspect or edit saved Hermes skills with supporting files and revision history.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/public/media/workspace-light.png" width="100%" alt="Gen V1 workspace in light theme" /><br />
      <strong>Light &amp; dark themes with split layouts</strong><br />
      <sub>Switch between neutral dark and light themes, save split workspace layouts, dock Browser or Side chat, and zoom the desktop app from 50% to 200%.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/public/media/readme-pr-review.webp" width="100%" alt="Pull request branch graph with inline commit details" /><br />
      <strong>Structured artifacts beside the thread</strong><br />
      <sub>Keep PR graphs, trace waterfalls, log explorers, and checklists interactive inline or open them in split workspace panes.</sub>
    </td>
  </tr>
</table>

---

## Get started

### Try the Windows x64 preview

Download the latest **[v0.6.5 unsigned preview installer](https://github.com/skytuhua-org/Gen-V1/releases/tag/v0.6.5)** (or the earlier [v0.6.1 release](https://github.com/skytuhua-org/Gen-V1/releases/tag/v0.6.1)). Because the preview installer is unsigned, Windows SmartScreen may show a publisher warning &mdash; verify the installer's SHA-256 against the release notes before running it.

- [Installation and sign-in guide](docs/public/getting-started.md)
- [Release status and known limits](docs/public/release-notes.md)

### Run from source

**Prerequisites:** Windows x64 &middot; Node.js 24.10.0+ &middot; pnpm 10.30.3 &middot; CPython 3.14 with `pip` &middot; Visual Studio C++ Build Tools (x64)

```powershell
git clone https://github.com/skytuhua-org/Gen-V1.git
cd Gen-V1
pnpm install --frozen-lockfile
pnpm build:credential-lease
py -3.14 -m pip install --no-cache-dir --no-compile --target .harness-hermes-python-deps -r third-party/hermes-agent/runtime-requirements.txt
$env:HARNESS_DATA_DIR = Join-Path $env:LOCALAPPDATA 'GenV1-Development'
pnpm desktop:dev
```

For the browser interface, run `pnpm dev` instead of `pnpm desktop:dev` and open `http://127.0.0.1:5173`. In **Settings &rarr; Models &amp; Accounts**, add an account, choose **Connect**, complete sign-in, then refresh models and select one. Keep the same `HARNESS_DATA_DIR` for sign-in and startup. See the [full source setup guide](docs/public/getting-started.md#develop-from-a-fresh-checkout).

<details>
<summary><strong>Preview scope &amp; known limits</strong></summary>
<br />

- The repository records live task verification for OpenAI. Other provider routes require separate sign-in, entitlement, and inference checks.
- Mixed-DPI multi-monitor setups, physical display hotplug, and plug-in windows remain unverified on physical hardware.
- Automatic update checks target the stable channel; install prereleases manually.
- See [Verification records](docs/verification/README.md) and [Security and local data](SECURITY.md) for full details.

</details>

---

## Documentation

| I want to&hellip; | Start here |
| --- | --- |
| Explore the workspace &amp; features | [Feature tour](docs/public/features.md) |
| Understand action receipts &amp; recovery | [Architecture](docs/architecture.md) |
| Check available model connections | [Subscription connections](docs/subscription-connections.md) |
| Build a workspace extension | [Plug-in API](docs/plugin-api.md) |
| Use the Gen V1 logo &amp; brand marks | [Brand assets](docs/public/brand/README.md) |
| Contribute a fix or documentation update | [Contributor guide](CONTRIBUTING.md) |

---

## Contribute &amp; report issues

Coordinate source changes with the maintainer. For bug reports, include the Gen V1 version, steps to reproduce, and expected behavior. Remove credentials, personal conversations, and private paths from shared logs and screenshots.

[Search open issues](https://github.com/skytuhua-org/Gen-V1/issues) &middot; [Report a bug](https://github.com/skytuhua-org/Gen-V1/issues/new?template=bug_report.yml) &middot; [Suggest a feature](https://github.com/skytuhua-org/Gen-V1/issues/new?template=feature_request.yml) &middot; [Improve the docs](https://github.com/skytuhua-org/Gen-V1/issues/new?template=documentation.yml) &middot; [Report a security issue](SECURITY.md)

## License &amp; acknowledgments

Gen V1 is created and maintained by [Skytuhua](https://github.com/Skytuhua). Its first-party source is proprietary and currently unlicensed for redistribution. See [LICENSE](LICENSE) for terms.

Gen V1 uses [Nous Research Hermes Agent](third-party/hermes-agent/README.md) and identified [T3 Code](third-party/t3code/README.md) components with their MIT notices retained. Other dependencies keep their applicable terms; see [third-party notices](THIRD_PARTY_NOTICES.md).
