# CMP04 find-presence motion evidence

Row evidence for [#2252](https://github.com/skytuhua-org/Gen-V1/issues/2252) T05,
captured in **msedge (159.0.4402.55)** at 1920x1080, 30fps, H.264, no burned
titles/captions/overlays. Captions and per-file sha256 in the adjacent
`.captions.txt` files.

## Harness and provenance

- Capture script: `scripts/capture-cmp04-find.ts` (committed with this package).
- Scenario: Ctrl+F enter with a typed query (highlights paint across the transcript),
  close, rapid reopen inside the exit window (the reversal row), then a final
  uninterrupted close that settles.
- Candidate rows filmed at the exact PR head `8ac4de7d6` (the M1 implementation in
  [#4585](https://github.com/skytuhua-org/Gen-V1/pull/4585)); the baseline pair at
  pre-change main `b2b9cf85f` through the identical harness — the baseline bar simply
  absent after close with no presence motion, the candidate rows carry the retained
  grid/opacity exit and reversal.

## Rows

| Row | File | sha256 (first 16) |
|-----|------|-------------------|
| baseline dark | cmp04-find-presence-dark-baseline.mp4 | 70179a43165cf930 |
| candidate dark | cmp04-find-presence-dark.mp4 | 97245239e183d5bb |
| candidate light | cmp04-find-presence-light.mp4 | dcd691c2ea8c79c3 |

## Supplementary final-evidence rows (post-merge main)

Captured at exact post-merge main through the identical harness after #4585+#4588
landed. Narrow rows use an 820px CSS viewport and short rows a 560px-tall viewport,
padded (not scaled) into the 1920x1080 frame; zoom rows use the zoom-equivalent
reflow mechanics documented in the CMP02 package.

| Row | File | sha256 (first 16) |
|-----|------|-------------------|
| candidate narrow dark | cmp04-find-presence-dark-narrow.mp4 | 7bdeeb657f6c650d |
| candidate short dark | cmp04-find-presence-dark-short.mp4 | 8f46e42ce452ac25 |
| candidate 125% dark | cmp04-find-presence-dark-z125.mp4 | f50faf3963955e12 |
| candidate 150% dark | cmp04-find-presence-dark-z150.mp4 | 8a8e621a70e804df |

Frame-verified: at 820px the find bar fits the frame-capped width with the query,
count and highlights intact; the short viewport keeps the bar inside the visible
frame; zoom rows show the scaled layout with no clipping.

## Verdicts and limits

- The enter, retained exit, mid-exit reversal and final settle are visible in the
  candidate films; the baseline film at identical timings documents the pre-change
  instant-unmount behavior for pairing.
- Millisecond timing/token contracts (180ms insert / 140ms remove, reduced <= 80ms,
  off immediate) and the semantic-closure guarantees (inert/aria-hidden exit shell,
  same-node reversal, stale-exit immunity) are pinned by the automated browser tests
  in #4585 — film cannot expose those faithfully; the films carry the spatial/motion
  evidence.
- M2 (match-color transition) is platform-blocked — measured `::highlight()` probe
  evidence is published on the issue; no film row exists because there is no
  implementable behavior to record.
- Browser evidence only: not native AT/DPI evidence.
