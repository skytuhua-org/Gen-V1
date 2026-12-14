# ANC06 native verification — transcript reading and history focus on Windows

Lane: [ANC06 #2267](https://github.com/skytuhua-org/Gen-V1/issues/2267), plan revision `CONTINUITY-PARALLEL-R1/ANC06`.
Candidate: exact post-INB06 main `ae4bf6d9232ac18ddfba0f9c04a2c92096b70056` (ANC04 merged at `77313df0b31e`, ANC05 merged at `2be31ddedcb2de8a`, both prerequisite-discharged and independently exact-main verified).
Harness: `scripts/verify-anc06-transcript-native.ts` (committed, reproducible). Input helper: `scripts/native-input-helper.py` (genuine OS-level SendInput).

## Relationship to the existing Electron-shell evidence

This directory already carries `anc06-native-matrix.md` and `evidence/` — the real-Electron-shell matrix (genuine native window-resize geometry 0.22px, physical-input priority, motion-policy rows Full/System/Reduced/Off, zoom 125%/150% rows) recorded at candidate `2be31ddedcb2` and published with #4545. That matrix also filed the lane-critical NVDA-correlated finding (browse-mode virtual-cursor activation never armed focus recovery, 3/3 vs 3/3 control), which #4545 then fixed in product code. The matrix below is the complementary second half on the same machine: the real-App-shell focus/AT/input-priority rows with NVDA speech-text capture, recorded at the exact post-fix candidate. C10, the intended end-to-end verification of the #4545 fix through genuine NVDA browse-mode activation, is honestly NOT_RUN — the genuine browse-mode navigation walk demonstrably reaches dangerous chrome before the transcript (hazard documented with film evidence), and the correct mechanism (browse-mode find-dialog automation) is future harness work; adjacent evidence on record is noted in the row. Together the two sets cover the ANC06 matrix: Electron-shell geometry/zoom/motion (existing) + App-shell focus/AT/intent rows (this matrix).

## Method and evidence split

- **Genuine input.** Every verified user action is real OS-level input through the persistent python SendInput helper: physical key presses, modifier combos, mouse moves, clicks, wheel deltas, and rail press/drag/release sequences. Nothing the matrix marks as verified behavior was injected through CDP or DOM events.
- **Coordinate mapping empirically validated.** Page-content screen coordinates are derived from `window.screenX/screenY` plus outer/inner chrome metrics and were verified against ground truth: a genuine move to the computed scrollport center produces in-page `:hover` truth at zero adjustment, a genuine click inside the composer focuses the textarea, and genuine wheel deltas scroll the transcript in the correct direction. Screen captures in the films corroborate.
- **AT observation.** NVDA (installed release, default configuration) runs throughout. This VM has no audio device: audible output is NOT_RUN and speech evidence is the speech-text stream captured from `nvda.log` — the exact text NVDA sent to the speech synthesizer. Capture is asynchronous-aware (the delta is polled until speech arrives, not until the log merely grows).
- **Documented synthetic-exact setup** (never part of verified behavior): fixture boot and snapshot injection through the repo's own shell-fixture host, initial focus placement before keyboard sequences, viewport resizes that trigger reflow (the reflow is the stimulus; the compensation is the verified automatic behavior), and the window-raise click on the harness window's title bar.
- **Films.** Desktop gdigrab captures, 1600x1200/30fps/H.264 (this VM's single display mode is 1600x1200; the plan's 1920x1080 is unavailable here — deviation recorded). No embedded titles or overlays; this file and the hash manifest are the external captions. `anc06-film-hashes.json` carries SHA-256 per film.
- **App under test.** The real production `<App/>` shell mounted by the repo's own `tests/e2e/conversation-find` vite fixture with a synthetic host snapshot — not a duplicate or invented app. The conversation deliberately hides its native scrollbar (`scrollbar-width:none`) and provides the `.chat-scroll-indicator` custom rail (`role="scrollbar"`); the rail rows target that control, which is the plan's custom-rail case.

## Matrix

Per-row transcripts (focus, speech, geometry, drift measurements) are in `anc06-matrix.json`. Summary:

| row | gate | result | evidence |
| --- | --- | --- | --- |
| C1-FINAL-KEYBOARD | A06/V04 final-page keyboard activation | **PASS** | 0.39px drift; focus recovered exactly once to scrollport; NVDA genuinely speaks the handoff (“Load earlier messages, button” → “Your prompt 1 of 63, grouping…”). Film `anc06-c1-final-keyboard.mp4` |
| C2-NONFINAL-KEYBOARD | nonfinal paging keeps button focus | **PASS** | genuine Enter; button connected and focused; no recovery fires while owner persists. Film `anc06-c2-nonfinal-keyboard.mp4` |
| C3-POINTER-FINAL | pointer activation never recovers focus | **PASS** | genuine wheel-to-top then genuine OS click; no focus recovery on pointer path. Film `anc06-c3-pointer-final.mp4` |
| C4-DEPART-ASYNC | departure before commit never steals | **PASS** | genuine Enter + genuine composer click mid-flight; composer keeps focus; NVDA announces “Message, edit…”. Film `anc06-c4-depart-async.mp4` |
| C5-FAIL-ASYNC | error never recovers focus | **PASS** | 503 path: button survives, no recovery; NVDA genuinely speaks “alert, synthetic outage”. Film `anc06-c5-fail-async.mp4` |
| C6-WHEEL-DETACH-REFLOW | A01 geometry under genuine wheel intent | **PASS** | 0.0px anchor drift across 1440→1040→1440 genuine-detach reflows. Film `anc06-c6-wheel-detach.mp4` |
| C7-KEYS-RAIL | A02 physical key + custom rail intent | **PASS** | browse-mode key-swallow measured 8513→8513 (finding 1); focus-mode End returns to tail; rail thumb genuine drag 8513→2769. Film `anc06-c7-keys-rail.mp4` |
| C8-ZOOM | app zoom reflow | **PASS** | 0.14px anchor drift at browser zoom 125/150% via genuine ctrl+equal/ctrl+zero. Film `anc06-c8-zoom.mp4` |
| C9-NARROW | narrow/short window | **PASS** | width-only narrowing with reader detached mid-transcript: anchor held within 1px in the clamp-free direction; no horizontal clip. Film `anc06-c9-narrow.mp4` |
| C10-NVDA-VIRTUAL | #4545 AT virtual-cursor activation end-to-end | **NOT_RUN** | genuine browse-mode quick-nav walk demonstrably reaches dangerous chrome before the transcript (hazard documented with film `anc06-c10-nvda-virtual.mp4`); browse-mode find-dialog automation is future harness work. Adjacent evidence on record: #4545 merged deterministic AT-activation arming coverage at exact main; C1 native keyboard-path pass with NVDA speech; the prior Electron-shell matrix (already on main in `evidence/`) filed the original NVDA-correlated failure that #4545 fixed. |

## Genuine findings filed for product adjudication

Verification lanes file findings; product owners adjudicate. Nothing in this lane edits product code.

1. **NVDA browse mode owns PageUp/End/Home as virtual-buffer keys.** With NVDA running in its default browse mode, genuine PageUp inside the focused scrollport never reaches the app; the documented real-user flow is the insert+space focus-mode toggle, after which the keys reach the app and behave exactly per contract. Same finding class as INB06's j/k and Escape rows (filed on #2276): keyboard-driven app contracts are focus-mode contracts for NVDA users. Recorded in the C7 row with before/after measurements.
2. Positive finding: the history-paging error path is genuinely announced — NVDA speaks `alert, synthetic outage` and `Dismiss synthetic outage, button` without any focus theft (C5), and composer focus is genuinely announced mid-flight (`Message, edit, multi line…`) in the departure race (C4).

## Honest NOT_RUN rows

- **VoiceOver** — requires macOS; this lane runs on Windows x64 and child sessions are not available to this worker. NOT_RUN, owner: a macOS-capable verifier.
- **IME composition** — no CJK IME is installed on this VM. NOT_RUN with the exact platform gap; the composition-guard logic is covered deterministically in the repo's unit/browser suites.
- **Touch input** — no touch digitizer on this VM. NOT_RUN.
- **Physical display DPI** — the VM presents a single 96-DPI display mode; OS-level display-DPI variation is not reproducible here. Browser zoom (C8) is distinct evidence and is never substituted for it in the matrix.
- **Audible speech output** — no audio device; speech-text capture stands in, recorded per row.

## Independent reruns of the deterministic baselines

Reported vs independently rerun, per the plan's matrix-column contract. At exact candidate on this machine:

- `node node_modules/vitest/vitest.mjs run tests/conversation-scroll.test.ts --maxWorkers=1`
- `node node_modules/vitest/vitest.mjs run tests/conversation-find.test.ts --maxWorkers=1`
- `node_modules/.bin/playwright test --config tests/e2e/conversation-find.playwright.config.ts`

Results recorded in `anc06-matrix.json` under `checks` (rerun at the exact candidate, not reported secondhand).
