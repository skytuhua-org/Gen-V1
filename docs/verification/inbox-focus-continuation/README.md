# INB06 (#2276) native screen-reader verification evidence — Inbox current state and focus continuation (NVDA, Windows)

Worker: devin-wincloud-acdab1. Scope: INB06 T01-T04 (lease claim 7685526808 on
issue #2276). Harness: `scripts/verify-inbox-nvda-native.ts` at the committed SHA.
Candidate: `main@670a14e3880fba0ef9b2c379ee77c4a7df2465da` (contains the merged
INB02/INB03/INB04/INB05 implementation; INB05 merge commit `670a14e38` IS the
candidate head). Vehicle: the production `InboxView` through the repo's own
inbox-controls fixture (`tests/e2e/fixtures/inbox-controls.tsx` — host-free,
with the `window.inboxControls.calls` interaction ledger as ground truth for
the zero-host-call proof). Verification-only scope: no product code touched;
findings are filed, not fixed.

## Method and honesty notes

- **Input is genuine**: every keypress is OS-level `SendInput` through a
  persistent python helper (extended during this lane with combo chords and
  window location). No `page.keyboard` or synthetic DOM events drive any
  verified step.
- **NVDA speech is captured as text** from `nvda.log` (this VM has no audio
  device; audible output is NOT_RUN and recorded as such), the same split as
  the merged #583 lane.
- **Focus/ARIA/host-ledger corroboration is synthetic-exact DOM observation**:
  `document.activeElement`, aria state, and the `inboxControls.calls` ledger
  length are read per step. The native part is real input, real windows, real
  rendering, real NVDA.
- **Membership-removal triggers are synthetic-exact setup** (documented): the
  removal is the fixture host's act, not the verification target. The verified
  behavior is the focus recovery under genuine input/AT observation.
- **NVDA focus mode**: a fresh document load lands NVDA in browse mode, where
  single-letter keys (`j`/`k`) are NVDA's own quick navigation and never reach
  the application. Real NVDA users toggle focus mode (NVDA+space) to use
  keyboard-driven apps, exactly as they do in Gmail. The harness performs that
  toggle as genuine input after each page load. This is not a defect in the
  product; it is the platform reality the matrix records.
- **Measurement hygiene**: choosing a row legitimately schedules the canonical
  delayed markRead. Before each zero-host-call measurement window the harness
  waits for the ledger to settle and then zeros it, so the probe traversal's
  own read can never masquerade as a recovery-induced call.
- **Films** are full-desktop H.264/30fps capture of the genuine screen during
  each sequence, SHA-256 hashed in `inbox-nvda-film-hashes.json`. The display
  driver enumerates exactly one mode (1600x1200), so the plan's 1920x1080
  target is a documented deviation, same as the #583 lane. Films have no
  embedded titles or overlays.

## Matrix

| Row | Sequence | Result | Key evidence |
| --- | --- | --- | --- |
| N1-CURRENT | j/k traversal announcement | PASS | NVDA speaks `Review, Review change, button, current` per step; exactly one row carries `aria-current=true` at a time; the token is never `page` |
| N2-DISMISS | choose + Escape dismissal (wide) | PASS | reader present after choose, removed after genuine Escape; focus rests on the same row (`Question`) |
| N3-JCONT | next explicit j continues from focused row | PASS | after dismissal on Question, genuine j lands on Review (index+1), never restarts |
| N4-SEARCH | search typing + Escape clear ownership | **FAIL — genuine finding** | query typed genuinely filters to one row; the FIRST genuine Escape never reaches the application (zero keydowns at document capture phase) — NVDA consumes it to exit focus mode; the SECOND genuine Escape does reach the input and the query clears. The single-Escape clear contract is degraded to two presses for NVDA users in the default configuration |
| N5-REMOVE-FIRST | removal recovery, first row | PASS | genuine focus lands Review (next); zero recovery-induced host calls; document does not scroll |
| N5-REMOVE-MIDDLE | removal recovery, middle row | PASS | genuine focus lands Completed task (next); zero host calls |
| N5-REMOVE-LAST | removal recovery, last row | PASS | genuine focus lands Completed task (previous); zero host calls |
| N5-REMOVE-ONLY | removal recovery, only row | PASS | genuine focus lands the Search Inbox input; zero host calls |
| N6-READER-MISSING | removal of the open reader item | PASS | genuine focus lands Completed task (next eligible); zero host calls; no open-thread call during recovery |
| N7-INTENT | removal of previously-owned row while user is in search | PASS | focus stays in the Search Inbox input — recovery never steals a real destination; zero host calls |
| N8-UNTOUCHED-ESC | outer Escape with nothing chosen | PASS | state unchanged, zero host calls |
| N9-RAPID | rapid j×3 then removal of the landing row | PASS | recovery resolves against the newest owned source (lands Resolved question after Completed task removed), zero host calls |
| N10-VISUAL | width modes / focus-ring geometry | PASS | container 804 → single-column `list`, 864/944 → `both` (consistent with the 860/892 hysteresis); row and focus ring inside the scroll container at every width |

Row-level authoritative data, per-step focus and NVDA speech transcripts, and
diagnostics are in `inbox-nvda-matrix.json`. Films are referenced per row.

## Findings filed for product adjudication

1. **N4-SEARCH — NVDA consumes the first Escape inside edit fields.** Documented
   NVDA behavior: Escape exits focus mode and is consumed by NVDA rather than
   delivered to the application (verified at the OS-input layer in `nvda.log`:
   the keypress is immediately followed by NVDA's mode-switch sound effect and
   browse-mode termination, and zero keydown events reach the document even at
   capture phase). The inbox search clear-on-Escape contract therefore costs
   NVDA users two presses in the default configuration. The visible
   `Clear search` button is the unaffected alternative path. Whether the product
   should compensate (or accept the platform behavior) is a product decision —
   filed, not fixed, per scope.

## Environment NOT_RUN rows

- Audible NVDA speech output: no audio device on this VM (speech-text capture used instead).
- IME composition input: no CJK IME installed on this Windows Server VM; named gap for a platform owner with an IME.
- VoiceOver comparison: requires macOS; this worker is constrained against child sessions and has no macOS access. HANDOFF_PENDING a macOS-capable owner.
- Genuine browser zoom (100/125/150%): requires ctrl+plus chord support not yet in the input helper; named gap.
- Physical DPI / multi-monitor: the VM display driver enumerates exactly one mode.
- Light theme variant: fixture renders dark by default; not yet exercised.

## Environment interference note

Docker Desktop was running on this VM and provably stole OS foreground focus
repeatedly during early sequences (it is an Electron application sharing the
`Chrome_WidgetWin_1` window class, which initially misdirected genuine input).
It was terminated as a verification-environment interference source; its window
and processes play no part in any accepted row.
