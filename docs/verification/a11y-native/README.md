# #583 native screen-reader verification evidence (NVDA, Windows)

Worker: devin-wincloud-acdab1. Scope: `583-NATIVE-NVDA-FLOWS-1-4` (lease claim
7666577809). Harness: `scripts/verify-a11y-nvda-native.ts` at the committed SHA.
Vehicle: production web app served by the repo's own vite fixture host
(`tests/e2e/vite.config.ts`, the `workbench-app.spec.ts` fixture pattern) for
flows 1/2/4, and the production `BackgroundWorkView` fixture page
(`tests/e2e/fixtures/background-work.tsx` — the repo's own keyboard-contract
vehicle) for flow 3.

## Method and honesty notes

- **Input is genuine**: every keypress is OS-level `SendInput` through a
  persistent python helper; the browser receives real Windows input delivery.
  No `page.keyboard` or synthetic DOM events drive any verified step.
- **NVDA speech is captured as text** from `nvda.log` (this VM has no audio
  device; audible output is NOT_RUN and recorded as such). Capture is
  synchronized on log growth because NVDA speaks focus changes ~0.5-1.5 s after
  the keypress. A byte-vs-character offset mismatch in the first harness
  revision under-captured speech and was fixed before any row was accepted.
- **Focus/ARIA corroboration is synthetic-exact DOM observation**
  (`document.activeElement`, role/aria state) — the same documented split as the
  merged ART05 harness family. The native part is real input, real windows, real
  rendering, real NVDA.
- **Films** are full-desktop 1600x1200/30fps/H.264 (the display driver
  enumerates exactly one mode) with the genuine cursor, one per flow, SHA-256
  hashed in `nvda-film-hashes.json`.
- Setup deviations, exactly as recorded per row: flow 4's source attachment is
  prepared with synthetic-exact DOM selection (the selection gesture is not the
  verification target; the chip traversal itself is genuine keyboard). Everything
  else, including the initial composer focus click, is genuine.
- Findings are filed, not fixed: this scope is verification-only and touches no
  product code.

## Matrix

| Row | Flow (plan reference) | Result | Key evidence |
| --- | --- | --- | --- |
| F1-MODAL | Flow 1: workbench modal open/navigate/act/close | PASS | 53 genuine steps, 52 with NVDA speech; dialog announced as `Sources and evidence dialog` + `Workbench views tab control`; arrows speak `Evidence tab selected 5 of 5`; Esc returns focus to the opener button |
| F2-FILTER | Flow 2: evidence filter tab strip | PASS | strip reached by genuine Tab; NVDA speaks `Requirements tab selected 2 of 5`, `Checks tab selected 3 of 5` across arrow navigation |
| F4-CHIPS | Flow 4: composer source chips | PASS | NVDA speaks exact chip-qualified names `Open source Assistant message, button` / `Remove source Assistant message, button`; reachable in DOM order by genuine Tab |
| F3-BACKGROUND | Flow 3: background pane tab order | PASS | tab order Refresh → work cards (Open child task/Cancel/Output) verified; 18/19 steps carry speech; `Output for … button, collapsed` aria-expanded state announced |

Each flow ran in an isolated harness invocation (`A11Y_FLOW` per-flow selection)
because the multi-flow sequence exposed a harness instability in which the
headed browser process exited mid-sequence; isolation removes cross-flow state
as a variable and every accepted row is byte-consistent within its own run.
Films, rows and hashes are consolidated here; `nvda-matrix.json` merges rows
across the per-flow invocations with generation timestamps per flush.

Row-level authoritative data, full step transcripts with per-step focus and
speech, and diagnostics are in `nvda-matrix.json`. Films are referenced per row.

## Harness revision note

The committed harness differs from the byte-exact run revision only by removal
of two unused helpers (`realClick`, `screenRect`) after the genuine-click focus
bootstrap was replaced with documented synthetic-exact focus placement; the dead
code had no remaining call sites during the accepted runs. All other harness
logic is byte-identical to what produced the accepted rows.

## Environment NOT_RUN rows

- Audible NVDA speech output: no audio device on this VM (speech-text capture used instead).
- Packaged-desktop and manual axe rows: outside this scope (never claimed); they
  remain with the issue's other open rows.
