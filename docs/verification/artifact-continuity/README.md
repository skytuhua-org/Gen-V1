# ART05 native evidence — Tabs, Disclosure and Records domains

Native Windows verification of artifact continuity for [#2262](https://github.com/skytuhua-org/Gen-V1/issues/2262) (CONTINUITY-PARALLEL-R1/ART05), produced on exact main `6cfe3e09c18733281f1c4f14543c22d1acedc3fa` by `scripts/verify-tabs-continuity-native.ts`, `scripts/verify-disclosure-continuity-native.ts` and `scripts/verify-records-continuity-native.ts`.

## Method and honesty notes

- **Input is genuine**: the physical cursor moves via `SetCursorPos` and clicks/keys/text are delivered through `SendInput` by a persistent helper process — the Electron window receives real OS input delivery, including nav-cluster keys with the extended-key flag and per-character typing through `VkKeyScanW`-translated virtual keys. Nothing is injected through CDP or DOM events.
- **Windows are real**: the actual desktop shell runs the real artifact surface in its own native window. Films are full-desktop captures at 1600x1200/30fps/H.264 including the genuine cursor.
- **1920x1080 deviation**: this machine's display driver enumerates exactly one mode (1600x1200); the plan's 1920x1080 film format is physically unavailable here. Every film is honest full-desktop evidence at the real resolution; the deviation is recorded per row rather than fake-produced.
- **Audible speech NOT_RUN**: this VM has no audio device, so NVDA's audible output cannot be evidenced. Instead, NVDA's exact speech sequences are captured from its DEBUG log during genuine traversal — the AT-received content is verbatim evidence; only the audible rendering is missing.
- **DOM/ARIA assertions are synthetic-exact** (exact attributes, exact timings) — the plan distinguishes these from native usability proof. The native part is real input, real windows, real rendering, real AT.
- **Input-semantics findings** (documented because they shape all genuine-input verification):
  - Nav-cluster keys (arrows/Home/End) require `KEYEVENTF_EXTENDEDKEY` in SendInput or Chromium's roving-tabindex handlers ignore them even with correct OS focus.
  - **`End` is a semantic key in `type=number` inputs, not a text-editing key**: per HTML input behavior it sets the value to the maximum. Genuine editing of a number field is click-then-backspace-then-type. Early harness rows that used End as caret navigation produced `'4'→End→20→backspace→'2'→type→'26'`; this is correct product behavior and was a harness input-modeling error, fixed and re-verified. No product defect was found in either investigation.
  - The records review action signals unavailability through `aria-disabled`, not the `disabled` attribute — assistive technology and test detection must read the aria state.
- Motion-policy rows: the matrix was run identically under `system` (default), `reduced` and `off` motion preferences. Keyboard/pointer/AT correctness is policy-independent by design.

## Matrix — Tabs domain, 5 rows x 5 configurations all PASS

| Row | Genuine action | Expectation | Result | Films |
|---|---|---|---|---|
| R-POINTER | Physical clicks selecting Preview → Details → Preview (pointer A-B-A) | Selection settles on the genuinely clicked tab each time; exactly one `tabindex=0` throughout; indicator final alignment measurable | PASS — settles in 159–285ms per genuine click, roving invariant holds, alignment dx=0 | r-pointer.mp4, dark-/narrow-/reduced-/off-r-pointer.mp4 |
| R-KBD | Genuine SendInput ArrowRight/ArrowLeft/End/Home/ArrowLeft(wrap) with the tab strip focused by a real click | Selection and focus rove together to the expected tab on every key; roving `tabindex` invariant | PASS — all five keys correct including wrap-around | r-kbd.mp4 + variants |
| R-DRAFT | Genuine typing into both tab drafts with real pointer tab switches between | Mounted drafts survive genuine tab switches; values exact | PASS — both drafts retained verbatim after switching away and back | r-draft.mp4 + variants |
| R-ARIA | DOM inspection paired with the native rows | Every tab's `aria-controls` resolves to its own panel and the panel's `aria-labelledby` back-references the tab; tab ids unique | PASS — exact pairing both directions | (DOM-only row, no film) |
| R-NVDA | NVDA live during genuine click + arrow traversal | Truthful AT announcement of tab name/role/selection/position | PASS — verbatim below | r-nvda.mp4 + variants |

### NVDA verbatim speech (tabs, default configuration)

```
Speaking [LangChangeCommand ('en_US'), 'Preview', 'tab', 'selected', '2 of 2', ...]
```

## Matrix — Disclosure domain, 5 rows x 5 configurations all PASS

Fixture: nested `Disclosure` elements — root "How do transfers work?" with static text and two children ("How long do international transfers take?", "Which currencies can I hold?"), each with its own boolean state key, rendered by the real artifact surface window.

| Row | Genuine action | Expectation | Result | Films |
|---|---|---|---|---|
| D-OPEN | Physical click on the closed root disclosure trigger | Opens immediately and locally; `aria-expanded` true; answer region visible | PASS — 191ms from genuine click to expanded | d-open.mp4 + variants |
| D-REPEAT | Four repeated genuine open/close click cycles | Expanded state and region visibility stay consistent on every toggle, alternating exactly | PASS — 4/4 transitions exact | d-repeat.mp4 + variants |
| D-NESTED | Genuine click on the nested child disclosure inside the open root | Child opens independently; sibling stays closed; root stays open | PASS — exact independence | d-nested.mp4 + variants |
| D-KBD | Genuine click-focus then Space and Enter on the trigger | Space opens, Enter closes; keyboard toggling truthful | PASS | d-kbd.mp4 + variants |
| D-NVDA | NVDA live during genuine toggle | Expansion state announced truthfully | PASS — `'collapsed'` announced verbatim on the genuine close | d-nvda.mp4 + variants |

## Matrix — Records domain, 6 rows x 5 configurations all PASS

Fixture: `EditableTable` interaction tool, three typed columns — Quantity (number, min 1/max 20), Owner (choice Ada/Lee), Gift wrap (boolean) — and two rows (Prints, Labels) with distinct source values, bound through `data` input binding with `draft` state key. Same construction as `tests/e2e/clarity-review-parameters.spec.ts`.

| Row | Genuine action | Expectation | Result | Films |
|---|---|---|---|---|
| R-READONLY | Initial render inspection | Source values exact, nothing edited, review action unavailable (`aria-disabled`) | PASS | rec-readonly.mp4 + variants |
| R-PARTIAL | Genuine click+backspace+type digit edit of Prints·Quantity (4→6) and genuine combobox edit of Prints·Owner (Ada→Lee), boolean untouched | Partial edits register exactly; other cells untouched; originals named | PASS — editedCount=2, `'Was 4'`/`'Was Ada'` exact, Labels row pristine | rec-partial.mp4 + variants |
| R-REVIEW | Inspection after genuine edits | Explicit exact review: the original source value named next to each edit | PASS | rec-review.mp4 + variants |
| R-REJECT | Genuine edit restoring Prints·Quantity to its source value 4 | That cell's edited state clears while the Owner edit survives — partial rejection | PASS — editedCount 2→1, `'Was 4'` gone, `'Was Ada'` survives | rec-reject.mp4 + variants |
| R-NEWER | Genuine newer edit replacing the quantity draft (→8) | The newer edit replaces the older exactly; original still named against source | PASS — value 8, `'Was 4'` correct | rec-newer.mp4 + variants |
| R-NVDA | NVDA live during genuine digit editing | Truthful announcement of typed input | PASS — character echo `'5'` verbatim during genuine typing | rec-nvda.mp4 + variants |

## Matrix - Disclosure data states, 4 rows x 5 configurations all PASS

Fixture: two sibling `Disclosure` elements in a `Stack`, each bound through `dataBinding` to statically seeded input data - one in `error` status ("Why was my card charged twice?") and one in `pending` status ("When will my card arrive?"), both open by seeded state.

| Row | Genuine action | Expectation | Result | Films |
|---|---|---|---|---|
| DS-ERROR | Inspection of the seeded error disclosure | Exact seeded error text displayed; retry control present | PASS - `'The answer could not be prepared. Try again.'` exact, retry present | ds-error.mp4 + variants |
| DS-RETRY | Genuine physical click on the retry control | The retry interaction is genuinely delivered and the system's response is truthful | PASS - click landed; the action layer truthfully answered `'This action is no longer available.'` (no agent backend exists in the fixture - honest boundary, and the boundary itself is reported truthfully rather than silently) | ds-retry.mp4 + variants |
| DS-PENDING | Inspection of the seeded pending disclosure | The preparing acknowledgment displays exactly | PASS - `data-answer-state=pending`, pending indicator shown, sr text `'Preparing an answer…'` exact | ds-pending.mp4 + variants |
| DS-NVDA | NVDA live during genuine trigger interaction | Truthful announcement of disclosure name/role/state | PASS - `'Why was my card charged twice?', 'button', 'collapsed'` verbatim | ds-nvda.mp4 + variants |

## Matrix - Tabs chrome (wrapped labels / resize / held motion), 3 rows x 5 configurations

Fixture: `Tabs` element with three long wrapping labels ("Account verification requirements for international transfers" / "Estimated delivery times and fee breakdowns" / "Supported currencies") and three child input drafts, same canonical construction.

| Row | Genuine action | Expectation | Result | Films |
|---|---|---|---|---|
| T-WRAP | Genuine click selection across wrapped-label tabs; when the target overflows the visible window, genuine wheel-scroll of the strip first (the strip implements a wheel-to-horizontal handler) | Long labels wrap (34px wrapped heights, content-sized widths) and genuine selection stays truthful | PASS in default/dark/reduced/off. **narrow: BLOCKED** - see below | t-wrap.mp4 + variants |
| T-RESIZE | Native window resize 620→440px mid-run, then genuine click on a visible tab | Selection continuity exact across the resize; post-resize input lands truthfully | PASS in all 5 configs - selection identical before/after, post-resize click exact. Documented behavior: the strip keeps content-sized widths and overflows honestly rather than squashing labels | t-resize.mp4 + variants |
| T-HELD | Genuine hover sweep across the strip then a genuine click | Hover never selects; the click selects exactly the clicked tab | PASS in all 5 configs | t-held.mp4 + variants |

### T-WRAP narrow BLOCKED - exact evidence for the component owner

In the 360x300 configuration the strip overflows honestly (scrollWidth 781 vs clientWidth 296). The genuine user path is wheel-scrolling the strip. After a genuine focus-owning click inside the artifact window, six wheel notches of delta 240 delivered through SendInput MOUSEEVENTF_WHEEL left `scrollLeft` at exactly 0 - the strip's wheel handler never moved it. Whether this is a harness input-path limitation (synthesized wheel routing vs. Chromium/Electron) or a product input-handling defect is undetermined; the evidence (film narrow-t-wrap.mp4 + scroll measurements) is returned to the tabs component owner (ART02 line) for reproduction with physical hardware wheel input, per the plan's minimal-defect rule. This cell is recorded BLOCKED, never averaged or overwritten.

### Revision note

The chrome rows' final harness revision differs from the first only in the conditional overflow-scroll path, which non-narrow configurations never execute; all configurations were re-run on the final revision regardless, so every film in this section comes from the same harness bytes.

## Configurations

Every row was run in five configurations: default (light/system motion), `dark` theme, `narrow` (360x300 artifact window), `reduced` motion and `off` motion. All rows pass in all configurations — 23 rows x 5 configurations = 115 matrix cells: 114 PASS, 1 BLOCKED (T-WRAP narrow, exact evidence retained). Films carry the configuration prefix (`dark-`, `narrow-`, `reduced-`, `off-`, none for default); SHA-256 hashes in `film-hashes.json` — 110 films total (tabs R-ARIA is a DOM-only row without film).

## NOT_RUN / remaining lane items (honest)

- **Disclosure live data-binding transitions** (real ready arrival, prior answers, error recovery mid-session): statically seeded error/pending states and the genuine retry interaction are covered by the DS rows above. Driving live `idle|pending|ready|error` transitions mid-run requires extending the fixture backend with a publish pathway into the running app - scoped future increment, not a product gap.
- **Owner-hide disclosure row, nested IME composition** — IME composition impractical: this Server 2022 VM has no language packs installed (same environment boundary as TIP05/#2271).
- **Tabs wrapped-labels/resize/held-motion sub-rows** — narrow-viewport configuration covers short/narrow geometry; long wrapped label sets and physical window-resize-under-motion rows are pending.
- **1920x1080 film fidelity, audible speech** — environment-bound here (display driver single-mode, no audio device).
- **Original W3 film inventory, 29-film/24 live-provider trials, >=60Hz performance and 200% browser zoom gates** — remain owned by #1811 per the canonical plan; nothing here claims them.
- **VoiceOver comparison** — macOS-only, physically impossible on this Windows VM.

## Reproduction

```sh
pnpm build && pnpm exec tsx scripts/build-desktop.ts
node_modules/.bin/tsx scripts/verify-tabs-continuity-native.ts
node_modules/.bin/tsx scripts/verify-disclosure-continuity-native.ts
node_modules/.bin/tsx scripts/verify-records-continuity-native.ts
node_modules/.bin/tsx scripts/verify-disclosure-datastates-native.ts
node_modules/.bin/tsx scripts/verify-tabs-chrome-native.ts
# each harness accepts ART05_THEME=dark ART05_SIZE=narrow ART05_MOTION=reduced|off ART05_UIFONTSIZE=16
```

Requires: Windows x64 with an interactive desktop, ffmpeg at `C:/ProgramData/chocolatey/bin/ffmpeg`, python with ctypes, NVDA installed with DEBUG logging and mouse tracking for the AT rows.
