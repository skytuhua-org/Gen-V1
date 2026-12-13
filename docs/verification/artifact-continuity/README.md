# ART05 native evidence — Tabs domain (increment 1)

Native Windows verification of artifact tab-strip continuity for [#2262](https://github.com/skytuhua-org/Gen-V1/issues/2262) (CONTINUITY-PARALLEL-R1/ART05), produced by `scripts/verify-tabs-continuity-native.ts` on exact main `6cfe3e09c18733281f1c4f14543c22d1acedc3fa`.

## Method and honesty notes

- **Input is genuine**: the physical cursor moves via `SetCursorPos` and clicks/keys/text are delivered through `SendInput` by a persistent helper process — the Electron window receives real OS input delivery, including nav-cluster keys with the extended-key flag and per-character unicode typing. Nothing is injected through CDP or DOM events.
- **Windows are real**: the actual desktop shell runs the real artifact surface in its own native window. Films are full-desktop captures at 1600x1200/30fps/H.264 including the genuine cursor.
- **1920x1080 deviation**: this machine's display driver enumerates exactly one mode (1600x1200); the plan's 1920x1080 film format is physically unavailable here. Every film is honest full-desktop evidence at the real resolution; the deviation is recorded per row rather than fake-produced.
- **Audible speech NOT_RUN**: this VM has no audio device, so NVDA's audible output cannot be evidenced. Instead, NVDA's exact speech sequences are captured from its DEBUG log during genuine traversal — the AT-received content is verbatim evidence; only the audible rendering is missing.
- **DOM/ARIA assertions are synthetic-exact** (exact attributes, exact timings) — the plan distinguishes these from native usability proof. The native part is real input, real windows, real rendering, real AT.
- Motion-policy rows: the matrix was run identically under `system` (default), `reduced` and `off` motion preferences. All rows pass under every policy; the films are the behavioral record of how indicator travel differs per policy. Keyboard/pointer/AT correctness is policy-independent by design.

## Matrix — Tabs domain, 5 rows x 5 configurations all PASS

| Row | Genuine action | Expectation | Result | Films |
|---|---|---|---|---|
| R-POINTER | Physical clicks selecting Preview → Details → Preview (pointer A-B-A) | Selection settles on the genuinely clicked tab each time; exactly one `tabindex=0` throughout; indicator final alignment measurable | PASS — settles in 159–285ms per genuine click, roving invariant holds, alignment dx=0 | r-pointer.mp4, dark-/narrow-/reduced-/off-r-pointer.mp4 |
| R-KBD | Genuine SendInput ArrowRight/ArrowLeft/End/Home/ArrowLeft(wrap) with the tab strip focused by a real click | Selection and focus rove together to the expected tab on every key; roving `tabindex` invariant | PASS — all five keys correct including wrap-around | r-kbd.mp4 + variants |
| R-DRAFT | Genuine unicode typing into both tab drafts with real pointer tab switches between | Mounted drafts survive genuine tab switches; values exact | PASS — both drafts retained verbatim after switching away and back | r-draft.mp4 + variants |
| R-ARIA | DOM inspection paired with the native rows | Every tab's `aria-controls` resolves to its own panel and the panel's `aria-labelledby` back-references the tab; tab ids unique | PASS — exact pairing both directions | (DOM-only row, no film) |
| R-NVDA | NVDA live during genuine click + arrow traversal | Truthful AT announcement of tab name/role/selection/position | PASS — verbatim below | r-nvda.mp4 + variants |

### NVDA verbatim speech (default configuration)

```
Speaking [LangChangeCommand ('en_US'), 'Preview', 'tab', 'selected', '2 of 2', ...]
```

NVDA announces the tab name, role, selection state, and set position — truthful and complete for the genuine traversal. (Full sequence in the run diagnostics; audible output itself NOT_RUN — no audio device exists on this VM.)

## Fixture

`taskFixture` with a `Tabs` element (labels Details/Preview, `selectedTab` state key, operation status binding) and two child `Input` drafts — the same construction as `tests/e2e/tabs-identity.spec.ts`, rendered by the real artifact surface window. No production routes, models or providers involved; all data synthetic.

## NOT_RUN / remaining lane items (honest)

- **Disclosure and Records domains** — separate harness fixtures in progress under the same claim; this increment covers the Tabs domain only.
- **Resize/wrapped-labels/held-motion sub-rows** — narrow-viewport configuration covers short/narrow geometry; long wrapped label sets and physical window-resize-under-motion rows are pending in the next increment.
- **1920x1080 film fidelity, audible speech, IME composition** — environment-bound here as recorded in TIP05/#2271 (display driver single-mode, no audio device, no language packs on this Server 2022 VM).
- **Original W3 film inventory, 29-film/24 live-provider trials, >=60Hz performance and 200% browser zoom gates** — remain owned by #1811 per the canonical plan; nothing here claims them.
- **VoiceOver comparison** — macOS-only, physically impossible on this Windows VM.

## Reproduction

```sh
pnpm build && pnpm exec tsx scripts/build-desktop.ts
node_modules/.bin/tsx scripts/verify-tabs-continuity-native.ts            # default
ART05_THEME=dark node_modules/.bin/tsx scripts/verify-tabs-continuity-native.ts
ART05_SIZE=narrow node_modules/.bin/tsx scripts/verify-tabs-continuity-native.ts
ART05_MOTION=reduced node_modules/.bin/tsx scripts/verify-tabs-continuity-native.ts
ART05_MOTION=off node_modules/.bin/tsx scripts/verify-tabs-continuity-native.ts
```

Requires: Windows x64 with an interactive desktop, ffmpeg at `C:/ProgramData/chocolatey/bin/ffmpeg`, python with ctypes, NVDA installed with DEBUG logging and mouse tracking for the AT row. Film SHA-256 hashes in `film-hashes.json`.
