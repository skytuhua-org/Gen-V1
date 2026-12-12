# Gen V1 workflow demos

[Back to the README](../../../README.md) · [Download the current workspace tour (MP4)](readme-overview.mp4) · [Earlier workspace tour and transcripts](README.md)

The 22-second workspace tour follows three tasks in the Gen V1 0.6.5 source preview. Each is an actual browser interaction with a scripted response and sample data.

| Time | Chapter |
| --- | --- |
| 0:00 | [Review a pull request](#pull-request-review) |
| 0:12 | [Find a failed CI check](#ci-log-review) |
| 0:17 | [Work through a migration checklist](#migration-checklist) |

## Pull request review

[Download the pull request demo (MP4)](readme-pr-review.mp4) · [Earlier GIF](launch-pr-review-workflow.gif)

![Sample pull request review in Gen V1](readme-pr-review.webp)

1. Ask Gen to review the sample PR and show what needs to pass.
2. Hover over a commit to inspect both sides of a conflict.
3. Select **Resolve conflicts**, watch checks progress to **Ready to merge**, then choose **Merge** and verify **Merged**.

The simulated checks and merge do not touch GitHub.

## CI log review

[Download the CI diagnostic demo (MP4)](readme-ci-diagnostic.mp4) · [Earlier GIF](launch-ci-log-workflow.gif)

![The failed typecheck and its compiler diagnostic in Gen V1](readme-ci-diagnostic.webp)

1. Ask why a sample Windows CI run failed.
2. Search the log for `typecheck` and select the failed event.
3. Expand **Event details** to read the sample compiler error.

## Migration checklist

[Download the migration checklist demo (MP4)](readme-migration-checklist.mp4) · [Earlier GIF](launch-migration-checklist.gif)

![A sample migration checklist with completed steps in Gen V1](readme-migration-checklist.webp)

1. Ask Gen to break down the session-store migration.
2. The steps land as an interactive checklist in the thread.
3. Check off completed steps in the table itself.

## Runtime comparison

[Video](launch-runtime-comparison.mp4) · [GIF](launch-runtime-comparison.gif)

1. Ask Gen to compare candidate base images side by side.
2. Sort by image size and then by open CVEs; the order changes each time.
3. Select the distroless candidate to keep on the shortlist. Names and figures are fictional.

## Staged rollout plan

[Video](launch-rollout-plan.mp4) · [GIF](launch-rollout-plan.gif)

1. Ask for a phased rollout of a cache migration, including the rollback.
2. Expand the rollback phase to read its checks.
3. Ask to gate phase 2 on the rollback checks; the next reply proposes the revised gate in the same conversation.

## Under the hood

**Why Hermes?** Gen needs an agent loop that can ask a model what to do next, call a tool, and feed the result back to the model. The pinned Hermes engine supplies that loop and runs locally in Python. The host connects it to the model account selected for the thread.

**Why a separate host?** The React interface runs in a browser or the Windows Electron shell. Both talk to a loopback Fastify host that checks permissions and enforces user approval when required. SQLite stores task progress and receipts so a repeated command ID can return an existing result instead of submitting the action again.

**Why a component catalog?** For typed views, the model supplies structure and data, while React provides known controls such as sortable tables and expandable sections. A separate worker handles generated JavaScript; it does not grant the app access to host tools.

[Execution and recovery details](../../architecture.md) · [Provider-specific limits](../../subscription-connections.md)

The recordings show the user workflows and do not test backend recovery, native approval dialogs or live model performance.

## How this compares

| Tool | What its documentation shows |
| --- | --- |
| [Claude Artifacts](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them) | Interactive apps and documents that can stand on their own. Apps described in the guide run on Anthropic's infrastructure. |
| [Open WebUI Artifacts](https://docs.openwebui.com/features/chat-conversations/chat-features/code-execution/artifacts/) | HTML, CSS and JavaScript previews in a dedicated Artifacts pane. Open WebUI also supports [multi-model chats](https://docs.openwebui.com/features/chat-conversations/chat-features/multi-model-chats/). |
| [Notion Agent](https://www.notion.com/help/notion-agent) | Builds and edits pages and database views in the Notion workspace. |
| Gen V1 | Typed controls inside the conversation, plus saved task state and receipts on a local Windows host, with the particular provider account retained for the thread. |

This compares documented workflows, not every capability, edition, or integration. Interactive output, local hosting, and model choice are not individually exclusive to Gen.

## Developer demos

- [Pull request review](launch-pull-request.mp4) · [GIF](launch-pull-request.gif) · [Still](launch-pull-request.webp). Conflict resolution, checks, and the merge outcome are scripted; nothing is sent to GitHub.
- [Migration checklist](launch-migration-checklist.mp4) · [GIF](launch-migration-checklist.gif). Check off migration steps in the generated table.
- [Runtime comparison](launch-runtime-comparison.mp4) · [GIF](launch-runtime-comparison.gif). Sort and select sample base images.
- [Staged rollout](launch-rollout-plan.mp4) · [GIF](launch-rollout-plan.gif). Expand the rollback phase and refine the plan.
- [Plan GIF](plan-workflow.gif) · [Document GIF](document-workflow.gif) · [Earlier capture notes](readme-refresh.md).

## Recording notes

The silent recordings show clicks, sorting, selections, and message composition in the Gen browser renderer. The fixture host supplies the replies and sample data, including the PR results. The recordings cover the source browser preview. Live inference, native desktop behavior, and the published installer have separate verification records.

The thread publish flow (behind `workspace.publishV1`, off by default) is not covered by these demos. Its real-user verification record lives on [issue #1235](https://github.com/skytuhua-org/Gen-V1/issues/1235): a Windows x64 desktop run against a throwaway GitHub repository in December 2026 produced a real draft pull request whose head exactly matched the reviewed commit, linked back to the thread without manual entry. That verification also surfaced open defects in the commit identity provisioning and the interrupted-operation recovery path; consult the issue before relying on the flow. Until a real capture exists, no scripted demo in this library represents the publish flow.

The workflow demos were captured from [source commit `cae82217`](https://github.com/skytuhua-org/Gen-V1/commit/cae82217e06e746f28ac1e43a5301ced372d98a8) in headless Chromium at 1440 × 900. The workspace screenshots (1440 × 1200 desktop, 390 × 844 narrow) show the trace and comparison refinements from [source commit `b1bd89f21`](https://github.com/skytuhua-org/Gen-V1/commit/b1bd89f21f2d7f6ec9c8d578d444d9108801bee1). The README embeds animated WebP demos (`readme-pr-review-anim.webp`, `readme-ci-diagnostic-anim.webp`, `readme-migration-checklist-anim.webp`) so every featured workflow plays without downloads. Capture assertions confirmed the simulated merge, the selected typecheck failure and its visible diagnostic, and two checked checklist rows.

The [earlier launch cut](gen-v1-launch.mp4) framed and zoomed the PR workflow. Its recordings are documented in the [everyday workflow capture](https://github.com/skytuhua-org/Gen-V1/actions/runs/43585601617) and [developer workflow capture](https://github.com/skytuhua-org/Gen-V1/actions/runs/43586852755).

The repository recorder is the starting point for these fixtures. From the repo root, with locked dependencies and FFmpeg/FFprobe installed:

```shell
pnpm exec playwright install chromium
node --import tsx scripts/record-readme-launch.ts .harness-readme-launch
```

Use `GEN_README_FLOWS=scenarios` on shells with inline environment assignments to record only the scenario workflows. Set it to `developer` to record only the PR and CI workflows. The script binds a loopback-only fixture host, blocks nonlocal browser requests, and checks the visible end states.
