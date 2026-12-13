# ANC04 reading-anchor evidence

Width-reflow scenario in the actual App fixture at fixed SHAs, captured with
`scripts/capture-anc04-reading-film.ts` (1920x1080, 30fps, H.264, no titles or
overlays; captions and sha256 in the adjacent `.captions.txt` files).

- `anc04-reading-before.mp4` — exact main `ff44b74ba3c6df679807e00d46812e8f812680bb`.
  A genuine wheel-detached reading position, then the transcript column narrows so
  every row rewraps. The scroll position stays fixed while the reading content jumps
  with the reflow (first visible row moves m8 -> m6; numeric probe in the capture log).
- `anc04-reading-after.mp4` — branch head `6e28306bea39d2df1d7bff444e3a51cb01b97033`.
  Same scenario: the scroll position compensates (scrollTop 892 -> 1139) and the same
  reading row m8 holds its viewport offset within 0.4px.

Numeric capture log (printed by the harness during filming):

```
BEFORE PRE  {"id":"m8","offset":-56.875,"scrollTop":892}
BEFORE POST {"id":"m6","offset":-82.375,"scrollTop":892}
AFTER  PRE  {"id":"m8","offset":-56.875,"scrollTop":892}
AFTER  POST {"id":"m8","offset":-56.46875,"scrollTop":1139}
```

Browser evidence only: this is not Windows native scrollbar/AT/DPI evidence.
