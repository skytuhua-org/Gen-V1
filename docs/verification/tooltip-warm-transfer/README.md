# TIP05 native evidence — artifact tooltip warm transfer on Windows

**Date:** 2026-12-12 UTC · **Evidence captured on exact tree content of main `0a12d046c` (plus harness-only additions)** · **Machine:** Windows Server 2022 x64, real keyboard/pointer desktop session, display driver single-mode 1600x1200 · **Harness:** `scripts/verify-tooltip-native.ts` (this PR) · **Worker:** devin-wincloud-acdab1 · **Scope:** TIP05 verification-only; no product source edited.

## Method and honesty notes

- **Input is genuine OS-level input.** The physical cursor is positioned with SetCursorPos, clicks and keys are sent with SendInput through a helper process. The Electron windows receive real WM_MOUSEMOVE/keyboard delivery exactly as a user's devices would produce. Nothing is injected through CDP for the interactions under test.
- **Films are full-desktop ffmpeg gdigrab captures at 1600x1200/30fps/H.264** including the genuine moving cursor. **Deviation:** the plan's primary film format is 1920x1080 — physically impossible on this machine (the display driver enumerates exactly one mode, 1600x1200; even off-screen PrintWindow capture cannot render beyond the physical width). Every row carries this deviation rather than fabricating fidelity. Rows whose meaning depends on exact 1920x1080 DPI behavior are marked NOT_RUN below.
- **DOM/ARIA observation is synthetic-exact** (exact attributes and timestamps via the renderer). Per the plan this is exact timing/state evidence, distinct from — and here combined with — the native usability evidence of real input, real windows, real rendering and real films.
- **NVDA 2026.3.2 ran live** during the AT rows with mouse tracking enabled. Speech sequences below are captured verbatim from NVDA's DEBUG/IO log — the genuine pre-synth pipeline output. **Audio output is NOT_RUN**: this VM has no audio device at all (nvwave open fails), so audible speech cannot be evidenced here.
- Reported millisecond figures are detection-loop observations, not dwell-precision claims. Exact 349/350/99/100/299/300 millisecond policy evidence belongs to the fake-timer suites (`tests/tooltip-transfer.test.ts`, `tests/tooltip-escape.test.ts` — both green on this tree, 19/19) per the plan's own division; the native rows evidence usable real behavior, not fabricated precision.
- One environmental incident occurred during development (desktop accidentally left in Task View, failing a run) — it is recorded here because the matrix distinguishes environment failure from product behavior; no failed run is hidden.

## Evidence matrix

SHA-256 of every film is in [film-hashes.json](film-hashes.json). Films carry no embedded titles or overlays; this document plus the hash manifest are the external caption record. Fixture: `taskFixture` Text artifact, dev-mode real Electron, two windows (main + artifact surface), NVDA running.

| Row | Scene | Expectation | Observed | Films |
| --- | --- | --- | --- | --- |
| R-COLD | First genuine pointer hover on 'View artifact source' after parking away | Cold tooltip opens, correct label, cold classification | PASS — `data-opening=pointer-cold`, text 'View artifact source' | r-cold.mp4, dark-r-cold.mp4 |
| R-WARM | Immediate peer transfer source→pin | Warm immediate transfer, no animation | PASS — `pointer-warm`, `getAnimations().length=0` | r-warm.mp4, dark-r-warm.mp4 |
| R-LEAVE | Genuine exit away from the artifact window | Help hides, nothing stale | PASS — tooltip absent after exit | r-leave.mp4, dark-r-leave.mp4 |
| R-KBD | Real Tab traversal into the toolbar | Keyboard focus reaches source control; keyboard-kind tooltip | PASS — focus in 3 Tab presses, `data-opening=keyboard`, correct text | r-kbd.mp4, dark-r-kbd.mp4 |
| R-PIN | Hover pin, then genuine click | Hover dispatches no command; click pins truthfully | PASS — hover left state untouched; click produced 'Unpin artifact' with `aria-pressed=true` | r-pin.mp4, dark-r-pin.mp4 |
| R-ESC | Genuine Escape with open tooltip | Dismissal without stealing outer ownership | PASS — tooltip open before, absent after first Escape, stays absent; window focus truthful | r-esc.mp4, dark-r-esc.mp4 |
| R-TWO | Two artifact surface windows, warmth established in A then genuine move to B | Groups independent: cross-artifact opens cold, within-B transfer warm | PASS — group keys distinct (`["task-thread","task-surface",1]` vs `["task-thread","second-surface",1]`); B's first tooltip `pointer-cold`, B-internal transfer `pointer-warm` | r-two.mp4, dark-r-two.mp4, narrow-r-two.mp4 |
| R-NVDA | NVDA live during genuine hover + Tab traversal | AT receives truthful names/roles/states | PASS — speech sequences below | r-nvda.mp4, dark-r-nvda.mp4 |

Both themes (default system-light and `dark`) produced identical PASS outcomes on every row.

**Narrow/short viewport coverage**: the matrix was additionally run with the artifact window at 360x300 — all rows PASS, and R-COLD carries exact placement geometry proving the open tooltip stays inside the content viewport (no overflow on any side). Films: `narrow-r-*.mp4`.

**Motion-policy investigation**: the matrix was repeated with `preferences.motion` forced to `reduced` and to `off`. Outcomes were behaviorally identical in every row — see the finding recorded in NOT_RUN below. Those investigation films are retained out-of-band rather than in this directory to keep one consistent harness revision here.

**Harness revision note**: all 32 films in this directory come from one consistent revision of `scripts/verify-tooltip-native.ts` (the two-artifact-capable revision in this PR), each of the three configurations (default, dark, narrow) passing 8/8 rows in the same run that produced its films.

## NVDA speech sequences (verbatim capture)

During genuine interaction NVDA spoke, in order:

```
Speaking [LangChangeCommand ('en_US'), 'Saved', 'button', 'Saved state · save now']
Speaking [LangChangeCommand ('en_US'), 'View artifact source', 'button', 'collapsed']
Speaking [LangChangeCommand ('en_US'), 'Unpin artifact', 'toggle button', 'pressed']
Speaking [LangChangeCommand ('en_US'), 'Archive artifact', 'button']
```

Accessible names, roles and states are truthful, including the pin toggle's pressed state after the genuine pin click, and the source button's collapsed/expanded state semantics.

## NOT_RUN / gaps (explicit, not hidden)

- **1920x1080 DPI-fidelity rows** — physically impossible on this machine (see deviation above).
- **NVDA audible speech output** — no audio device exists on this VM.
- **Motion policies (reduced/off)** — investigated and recorded as a finding rather than evidence: the tooltip warmth/dwell/classification pipeline (`packages/ui-shell/tooltip-transfer.ts`) has no motion-policy input at all, so cold/warm/keyboard classification is policy-independent by design. Runs repeated with `preferences.motion` forced to `reduced` and `off` produced byte-identical behavioral outcomes (same classifications, same open-animation counts), confirming the preference does not reach the tooltip subsystem through this surface. Whether the open/close *animation* ought to respond to reduced motion is a product-design question for the frontend reviewer — recorded here, not adjudicated in verification.
- **App zoom 125/150%** — partially converted: the application's only zoom control is the interface font size preference, bounded 13-16px (`packages/contracts/preferences.ts`); the desktop shell exposes no webContents zoom factor at all. The full 8-row matrix passes at the maximum supported scale 16px (~123% of the 13px default) — films `uisize16-r-*.mp4` — so behavior is verified across the entire zoom range the app can actually express. The literal 150% point is unreachable in this product: recorded here as a spec-versus-product-ceiling gap for the lane owner, not as a tooltip defect. (Narrow/short viewport IS covered below.)
- **ARIA-modal context separation, IME229 behavior, owner-revision replacement under native input** — browser-level suites cover these synthetically (green); native-input rows not yet produced. (Two-artifact independence IS covered natively: row R-TWO.)
- **VoiceOver/macOS comparison** — out of this machine's reach entirely.

## Integration baseline re-run on the evidence tree

- `vitest run tests/tooltip-transfer.test.ts tests/tooltip-escape.test.ts` — 19/19 pass
- `playwright --config tests/e2e/app-core-tasks.playwright.config.ts` artifact-tooltip regressions — 3/3 pass
- `playwright --config tests/e2e/ui-shell-core-interaction.playwright.config.ts --project ui-shell-overlays` tooltip/help tests — 8/8 pass

## Reproduce

```
node_modules/.bin/tsx scripts/verify-tooltip-native.ts            # default theme
TIP05_THEME=dark node_modules/.bin/tsx scripts/verify-tooltip-native.ts
```

Requires Windows desktop session, ffmpeg on PATH-qualified location, python with ctypes, and NVDA installed for the AT row. Evidence writes to a fresh temp directory printed as EVIDENCE_DIR.
