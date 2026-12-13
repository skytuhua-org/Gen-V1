# ANC05 history-focus evidence (issue #2266)

Synthetic keyboard-activation films of the actual-App earlier-history button at fixed SHAs, 1920x1080/30fps H.264 with external hash/caption sidecars, produced by `scripts/capture-anc05-focus-film.ts` (no titles or overlays in the footage).

Scenario: 125 fixture messages, keyboard-modality focus on the "Load earlier messages" transcript button, then Enter activation of the final cached page — the commit that removes the button.

Numeric log from the capture harness probes:

| probe | before (main `77313df0b31e`) | after (branch `46cbb641b`) |
| --- | --- | --- |
| ARMED active element | `BUTTON.load-history quiet` | `BUTTON.load-history quiet` |
| FINAL active element | `BODY` — focus lost when the button disconnected | `DIV.conversation-scroll has-jump-latest` — recovered once |
| FINAL scrollportFocused | false | true |
| FINAL scrollTop | 2252 | 2252 — no scroll movement |
| FINAL rows / buttons | 125 / 0 | 125 / 0 |

The before/after mp4 sha256 values live in their caption files and differ, confirming genuinely distinct captures. Browser synthetic activation is not actual screen-reader acceptance; the native observation lane is ANC06 (#2267) as planned.
