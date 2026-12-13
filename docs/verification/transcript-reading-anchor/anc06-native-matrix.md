# ANC06 — Native Windows verification matrix: transcript reading anchor and history focus

Issue: #2267 (ANC06). Verifier: `devin-wincloud-acdab1`. Harness: `scripts/verify-transcript-anchor-native.ts` (unmodified product code — verification lane only).

## Candidate under test

- Integrated candidate: ANC04 (`77313df0b31e`) + ANC05 (merge commit `2be31ddedcb2de8a5091fc72a57c0d6e557e2e0a`, implementation `46cbb641b`) — verified byte-exact against main HEAD at test time. `dist/` was rebuilt from the exact merge commit before recording; an earlier stale-`dist` artifact produced a false divergence and was discarded (evidence-discipline note below).
- Platform: Windows Server 2022 x64, real Electron shell (`dist/desktop-app/main.mjs`), genuine OS-level input via SendInput/SetCursorPos (`mousehelper.py`), ffmpeg gdigrab desktop films.
- Fixture: Store-seeded thread, 125 messages (window 100 + 25 truncated; one activation reveals all).

## Evidence discipline notes

1. **Stale-build trap**: a `dist/web` build predating the ANC05 merge produces a convincing but false "native divergence" in focus recovery. All rows below were re-recorded after rebuilding `dist` at the exact candidate SHA and grep-verifying the bundle contains the ANC05 logic.
2. **Display deviation**: this machine's display enumerates exactly one mode, 1600x1200; 1920x1080 native films are physically impossible. Per ART05 precedent this is recorded as an honest deviation row; the 1920x1080/30fps browser films from ANC04/ANC05 remain valid inputs for the resolution-dependent rows.
3. **Focus positioning**: the pre-activation focus position is set synthetically-exact (deterministic); the activation keypress itself is genuine OS input. Wheel, resize and click interactions are fully genuine OS-level input.

## Results matrix

| Row | Scenario | Input class | Result | Evidence |
|---|---|---|---|---|
| A-RESIZE | Geometry: reading anchor through genuine window-resize reflow | real OS wheel + native resize | **PASS** — same row `m107`, offset delta 0.21875px (≤1px gate) | `anc06-evidence-final/` film + diagnostics |
| A-INTENT | Intent subordination: physical wheel input wins over correction | real OS wheel (SendInput) | **PASS** — scrollTop 13259→14459 follows physical input | same |
| A-FOCUS-FINAL | Final-history activation focus recovery | real Enter keypress | **PASS (no AT)** — rows 100→125, history buttons gone, scrollport focused, stable | same |
| A-RESIZE@motion=full | geometry under full motion | as above | **PASS** — delta 0.21875px | `anc06-evidence-motion-full/` |
| A-INTENT@motion=full | intent under full motion | as above | **PASS** | same |
| A-FOCUS-FINAL@motion=full | focus recovery under full motion | as above | **PASS** | same |
| A-RESIZE@motion=reduced | geometry under reduced motion | as above | **PASS** — delta 0.21875px | `anc06-evidence-motion-reduced/` |
| A-INTENT@motion=reduced | intent under reduced motion | as above | **PASS** | same |
| A-FOCUS-FINAL@motion=reduced/off/nvda-active | focus recovery **with NVDA running** | real Enter keypress | **FAIL — NVDA-correlated** | see AT finding below |
| A-NVDA speech | NVDA speech capture | — | **NOT_RUN** — no audio device on this VM; speech log produced zero lines. Audible-output verification impossible here | `anc06-evidence-nvda/` |
| A-RESIZE@zoom125 | geometry at 125% app zoom | real OS wheel + native resize | **PASS** — delta 0.40px | `anc06-evidence-zoom125/` |
| A-RESIZE@zoom150 | geometry at 150% app zoom | real OS wheel + native resize | **PASS** — delta 0.083px | `anc06-evidence-zoom150/` |

## AT finding (routed back to implementer lanes per ANC06 mandate — not fixed here)

**Focus recovery does not land on the scrollport when NVDA is active.**

Reproducibility: 3/3 runs with `nvda.exe` running fail A-FOCUS-FINAL (motion reduced, off, and NVDA rows); 3/3 runs without NVDA pass (system motion, full motion, and a post-hoc control run with NVDA terminated). Failure shape: activation completes (rows 100→125, history button removed from DOM), but `document.activeElement` is `BODY` rather than the scrollport; the postcommit recovery effect never re-focuses the scrollport. `document.hidden` is false and `hasFocus` is true, so the documented guard inputs are satisfied — the failure is inside the activation/arming path. Hypothesis (unverified): NVDA browse-mode/virtual-cursor activation of the history control does not produce the keyboard-`click` (`detail === 0` with the control as active element) the arming logic keys on, so recovery is never armed. This needs implementer-lane investigation against ANC03/ANC05; the verifier lane records the divergence and does not patch product code.

## Films

Per-run mp4s in each evidence directory (`anc06-evidence-final`, `-motion-full`, `-motion-reduced`, `-motion-off`, `-nvda`, `-zoom125`, `-zoom150`), ffmpeg gdigrab full-desktop capture, no overlays; external captions in `diagnostics.json` identify fixture, input class, motion, zoom and outcome.
