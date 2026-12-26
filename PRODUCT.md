# Gen V1

<!-- impeccable:product-schema 1 -->

Last updated: 2026-11-16.

## Platform
web

Windows Electron packages the same React frontend and Node/Hermes backend.

## Stack
React, TypeScript, Vite, Node, SQLite, original Hermes Agent, native subscription adapters and json-render; Electron packages the application with pinned Node and isolated Python sidecars.

## Users
A single local Windows user working with an agent across code, documents, data, research, planning and unfamiliar tasks.

## Product Purpose
The conversation is the workspace. The agent creates and evolves interactive task applications, receives meaningful actions through them, and continues real work.

## Capabilities and Constraints
Source identity: 0.6.5 is a published unsigned prerelease visual workspace preview, not evidence of installed-Windows upgrade acceptance. `GENERATED_APPS_ENABLED = true` in `packages/core/widgets.ts` gates generated-app discovery, creation and artifact mounting. Generated apps are **preview**; this label is the PM default pending owner confirmation.

Implementation is not activation or acceptance: all additive v6 features are off by default (see the [M01–M17 matrix](docs/progress.md#m01m17-implementation-acceptance-and-activation)). Paired clients and remote read synchronization are not available. L-series controlled learning (automatic skill drafting/updates, work orders, model qualification and demonstration capture) is not claimed as shipped. Provider acceptance labels are **Verified** only for the historical owned OpenAI route and **Preview-unverified** for the others; see the [provider evidence table](docs/public/release-notes.md#provider-acceptance).

The window shows a thread list, one conversation and one message box. A side panel, closed by default, holds Terminal, Files, Diff, Browser (Windows app), Pull request, Plan and Notes. Drafts, caret and scroll position stay with their thread. One thread owns one durable task and original Hermes session, bound to a specific account. The agent can compose 32 trusted views in the conversation; a saved view that no longer exists still opens with its data. Generated-code applications execute in opaque workers with schema, message and watchdog limits after actual-host acceptance; no hard operating-system memory quota is claimed. Up to three chats can sit side by side, and a chat can open in its own window. Saved layouts, the All Agents workspace, detached tool windows and the plug-in interface were removed in the front-end overhaul; stored records are kept.

Keep routine context small through a concise capability index, paged schema discovery, metadata-first inspection and explicit revision-pinned source reads. Thread memory retains at most 12 brief notes, 768 UTF-8 bytes each and 4 KiB total, visible and editable by the user. Notes support continuity across sessions and compaction; they never replace source evidence, resource grants or approval.

Settings has five sections: General, Appearance, Accounts, Agent and About. Rare options sit under "Advanced". A saved credential is labelled "Saved, not verified"; only authenticated status is labelled "Signed in". Desktop sign-in monitoring survives closing Settings; an active flow keeps its account identity, and model invalidation follows the affected account.

Nine connection IDs are implemented: ChatGPT / Codex, legacy Codex, GitHub Copilot and xAI OAuth; Claude and Gemini official runtimes; Cursor SDK browser login; and Kimi Code/OpenCode Go dedicated plan keys. Earlier live sign-in/task acceptance covers the owned OpenAI route; this repair does not extend account-specific live acceptance. Other account entitlement and inference remain unverified. API-key billing fallback remains disabled. See [the connection inventory](docs/subscription-connections.md) and [verification scope](docs/archive/2026-11-01-product-completion.md).

## Brand Commitments
The six supplied Phil Pitus videos guide conversation proportions, composer, cards, typography, neutral palettes and contextual controls. Keep T3-style thread navigation around the conversation. The user's later motion direction is expressive, responsive and subtly springy. No green-tinted application background.

## Evidence on Hand
Six supplied recordings and an inspected T3 screenshot. Research details live in docs/reference-videos.md. The clips show behavior, not proof of generated code or external execution.

## Product Principles
- Task interfaces belong inside the conversation and retain identity.
- New categories do not require a new fixed application screen.
- User state is preserved independently of model context.
- Displayed facts and execution outcomes have sources.
