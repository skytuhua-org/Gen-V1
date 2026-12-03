<div align="center">

<img src="docs/public/brand/gen-v1-logo.svg" width="280" alt="Gen V1">

# A local workspace for working with coding agents

Review a diff, trace a failed build, or work through a migration checklist in the same thread where you asked for help. Gen V1 runs a local host on Windows and saves the conversation, task views, and action receipts so you can pick up the work later.

**[Download the Windows x64 preview](https://github.com/skytuhua-org/Gen-V1/releases/tag/v0.6.1)** · **[See the demos](#see-gen-in-action)** · **[Run from source](#run-from-source)**

</div>

[![Gen V1 workspace showing a sample pull request’s branch graph and simulated merge result](docs/public/media/readme-workspace.webp)](docs/public/media/readme-overview.mp4)

*Gen V1 0.6.5 source preview, captured in the browser with scripted sample data. [Download the 22-second workspace tour (MP4)](docs/public/media/readme-overview.mp4).*

## Why Gen V1

- **Work with the answer in the thread.** Sort a comparison, open a diagnostic, or check off a plan in an interactive view rendered from structured agent output.
- **See where work left off.** The local host saves conversations and task state. Receipts record which requests the host accepted, and task state shows what completed or needs review after an interruption.
- **Keep the account you chose for the task.** The pinned Hermes Agent runtime runs locally and sends model requests to the thread’s selected provider account. The host checks permissions and required approvals before carrying out actions.

## See Gen in action

![A sample Windows CI log in Gen V1 is filtered to the failed typecheck and expanded to show the compiler error](docs/public/media/readme-demo.gif)

| Workflow | What to look for | Media |
| --- | --- | --- |
| Review a pull request | Hover over a commit to inspect both sides of a conflict, then follow the simulated checks and merge. | [Screenshot](docs/public/media/readme-pr-review.webp) · [MP4](docs/public/media/readme-pr-review.mp4) |
| Find a failed CI check | Filter the Windows build log to the failed typecheck step and open the compiler diagnostic in the thread. | [Screenshot](docs/public/media/readme-ci-diagnostic.webp) · [MP4](docs/public/media/readme-ci-diagnostic.mp4) |
| Work through a migration plan | Turn a session-store migration into a checklist and mark off steps directly in the task view. | [Screenshot](docs/public/media/readme-migration-checklist.webp) · [MP4](docs/public/media/readme-migration-checklist.mp4) |

These silent recordings show real interactions in the Gen browser interface using scripted responses and sample data. The pull request, checks, and merge are simulated. [Workflow transcripts, capture notes, and more demos](docs/public/media/launch-demos.md).

## Get started

### Try the Windows preview

The [v0.6.1 preview release](https://github.com/skytuhua-org/Gen-V1/releases/tag/v0.6.1) includes an **unsigned Windows x64 installer** and `SHA256SUMS.txt`. Compare the installer’s SHA-256 before running it. The 0.6.5 source preview shown above includes changes made after this installer. [Installation and sign-in](docs/public/getting-started.md) · [Release status and known limits](docs/public/release-notes.md).

### Run from source

Use **Windows x64**, **Node.js 24.10.0 or newer**, **pnpm 10.30.3**, **CPython 3.14 with pip**, and **Visual Studio C++ Build Tools (x64)** for the credential helper.

```powershell
git clone https://github.com/skytuhua-org/Gen-V1.git
cd Gen-V1
pnpm install --frozen-lockfile
pnpm build:credential-lease
py -3.14 -m pip install --no-cache-dir --no-compile --target .harness-hermes-python-deps -r third-party/hermes-agent/runtime-requirements.txt
$env:HARNESS_DATA_DIR = Join-Path $env:LOCALAPPDATA 'GenV1-Development'
pnpm desktop:dev
```

For the browser interface, run `pnpm dev` in place of `pnpm desktop:dev` and open `http://127.0.0.1:5173`. In **Settings → Models & Accounts**, add an account, choose **Connect**, complete sign-in, then refresh models and select one. Keep the same development data directory for sign-in and startup. [Full source setup](docs/public/getting-started.md#develop-from-a-fresh-checkout).

### Preview scope

The repository records live task verification for OpenAI. Other provider routes require separate sign-in, entitlement, and inference checks. Installed upgrade and mixed-DPI desktop acceptance remain open. [Verification records](docs/verification/README.md) · [Security and local data](SECURITY.md).

## Documentation

| I want to… | Start here |
| --- | --- |
| Explore the workspace | [Feature tour](docs/public/features.md) |
| Understand action receipts and recovery | [Architecture](docs/architecture.md) |
| Check which model connections are available | [Subscription connections](docs/subscription-connections.md) |
| Build a workspace extension | [Plug-in API](docs/plugin-api.md) |
| Use the Gen V1 logo | [Brand assets](docs/public/brand/README.md) |
| Contribute a fix or documentation update | [Contributor guide](CONTRIBUTING.md) |

## Contribute to Gen

Coordinate source changes with the maintainer. For bug reports, include the Gen version, steps to reproduce, and the result you expected. Remove credentials, personal conversations, and private paths from shared logs and screenshots. [Contributor guide](CONTRIBUTING.md).

### Report an issue

[Search open issues](https://github.com/skytuhua-org/Gen-V1/issues) · [Report a bug](https://github.com/skytuhua-org/Gen-V1/issues/new?template=bug_report.yml) · [Suggest a feature](https://github.com/skytuhua-org/Gen-V1/issues/new?template=feature_request.yml) · [Improve the docs](https://github.com/skytuhua-org/Gen-V1/issues/new?template=documentation.yml) · [Report a security issue privately](SECURITY.md)

## License and acknowledgments

Gen V1 is created and maintained by [Skytuhua](https://github.com/Skytuhua). Its first-party source is proprietary and currently unlicensed for redistribution. See [LICENSE](LICENSE) for terms.

Gen uses [Nous Research Hermes Agent](third-party/hermes-agent/README.md) and identified [T3 Code](third-party/t3code/README.md) components with their MIT notices retained. Other dependencies keep their applicable terms. See [third-party notices](THIRD_PARTY_NOTICES.md).
