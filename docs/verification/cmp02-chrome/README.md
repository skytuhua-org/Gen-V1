# CMP02 composer-chrome evidence: banner stacking and scroll-indicator interruption

Row matrix evidence for [#2250](https://github.com/skytuhua-org/Gen-V1/issues/2250)
T05, captured in **msedge (159.0.4402.55)** on Windows Server 2022 at 1920x1080,
30fps, H.264, no burned titles/captions/overlays. Captions and per-file sha256 are in
the adjacent `.captions.txt` files; table hashes below were recomputed on the
committed bytes.

## Harness and provenance

- Capture scripts: `scripts/capture-cmp02-banner.ts` (banner rows) and
  `scripts/capture-cmp02-evidence.ts` (indicator rows), both committed with this package.
- The banner scenario drives the genuine widget discard-release failure channel in the
  synthetic fixture host (`failRelease` on `edit.end`): a hidden-widget edit is made in
  the first conversation, the operator switches away and discards — producing the real
  retained-widget notice plus the real source-error banner simultaneously. No invented
  product actions; the exact source-generated error semantics of the fixture.
- The indicator scenario drives a 40-row scrollable transcript: presence, then a
  held-thumb drag down and back up with real pointer input.
- Baseline pin: pre-repair main `b2b9cf85f` (first parent of the #4583 merge), installed
  with `pnpm install --frozen-lockfile` in a detached worktree and filmed through the
  identical harness.
- Zoom rows: real zoom-equivalent reflow — the CSS viewport is reduced by the zoom
  factor with device-scale compensation, then normalized to 1920x1080 (lanczos). Layout
  reflow is faithful to browser zoom; raster sharpness on zoom rows is interpolated.
  100% rows are native 1920x1080 captures.

## Row matrix

| Row | Zoom | Theme | File | sha256 (first 16) |
|-----|------|-------|------|-------------------|
| B1-stack baseline | 100% | dark | cmp02-banner-stack-z100-dark-baseline.mp4 | 7d6009f1f3b26a7e |
| B1-stack candidate | 100% | dark | cmp02-banner-stack-z100-dark.mp4 | f5961c34b79e61eb |
| B1-stack candidate | 100% | light | cmp02-banner-stack-z100-light.mp4 | 9468582f11176f58 |
| B1-stack candidate | 125% | dark | cmp02-banner-stack-z125-dark.mp4 | 20a4e35a58af537d |
| B1-stack candidate | 125% | light | cmp02-banner-stack-z125-light.mp4 | e67043ec7b136e91 |
| B1-stack candidate | 150% | dark | cmp02-banner-stack-z150-dark.mp4 | dac2e698feb85491 |
| B1-stack candidate | 150% | light | cmp02-banner-stack-z150-light.mp4 | bfbffe32f4e41d6d |
| D10-held candidate | 100% | dark | cmp02-indicator-z100-dark.mp4 | c0b6141f3fadec7d |
| D10-held candidate | 100% | light | cmp02-indicator-z100-light.mp4 | 89aef910bd237fa1 |
| D10-held candidate | 125% | dark | cmp02-indicator-z125-dark.mp4 | 8c36fae6ea78304f |
| D10-held candidate | 125% | light | cmp02-indicator-z125-light.mp4 | 83afc0d55c6ef8e8 |
| D10-held candidate | 150% | dark | cmp02-indicator-z150-dark.mp4 | f4ffc2164e616842 |
| D10-held candidate | 150% | light | cmp02-indicator-z150-light.mp4 | 1dddeebc9f3b8583 |

## Supplementary final-evidence rows (post-merge main)

Captured at exact post-merge main after #4583+#4586+#4587 landed, closing out the
narrow/short matrix gap. Narrow rows use an 820px CSS viewport and short rows a
560px-tall viewport, padded (not scaled) into the 1920x1080 frame.

| Row | File | sha256 (first 16) |
|-----|------|-------------------|
| B1-stack narrow dark | cmp02-banner-stack-z100-dark-narrow.mp4 | 6fc531a8feeb84cf |
| B1-stack short dark | cmp02-banner-stack-z100-dark-short.mp4 | a83909e907fb8218 |
| D10-held narrow dark | cmp02-indicator-z100-dark-narrow.mp4 | d6442cf9cc618371 |
| D10-held short dark | cmp02-indicator-z100-dark-short.mp4 | 69f2b5b314fc07ac |

Keyboard interaction paths (Ctrl+f-driven find, keyboard focus traversal) and the
live System/Reduced/Off policy matrix are pinned by the merged automated suites
(#4583, #4586); the film rows carry the spatial evidence for those paths.

## Verdicts

- **B1-insert/stack (candidate)**: notice and error banners appear simultaneously and
  stack without overlap at every zoom/theme row — frame-verified at 100% dark/light and
  150% dark (banner pair cleanly separated, no intersection of rectangles).
- **B1-remove**: dismissing the error produces the inert exit; the re-add during the
  exit survives every exit timer (stale-exit survival is in the same film).
- **Baseline pairing**: the pre-repair baseline film at the identical harness shows the
  same fixture channels; the candidate's accessible-exit behavior is additionally pinned
  by the automated tests merged in [#4583](https://github.com/skytuhua-org/Gen-V1/pull/4583)
  (`aria-hidden`/`inert` exit shells, cancellation backstop) since those semantics are
  not visually distinguishable in film.
- **D10 rows**: indicator presence and held-thumb dragging at every zoom/theme row; the
  thumb follows the pointer immediately with no tweened geometry. The numeric/timing
  contracts (160ms enter / 120ms exit tokens, hidden hit-testing, rapid-reversal
  continuity, policy matrix) are pinned by the automated tests in
  [#4586](https://github.com/skytuhua-org/Gen-V1/pull/4586) — film cannot expose
  millisecond timings faithfully, so the films carry the spatial evidence and the test
  suite carries the timing evidence.

## Limits

- Browser evidence only: this is not Windows native scrollbar/AT/DPI evidence.
- Keyboard matrix rows are pinned by the automated suites rather than film; the
  narrow/short film rows are now provided above.
- Zoom rows are reflow-faithful but raster-interpolated (see harness note).
