# UI14 editable-record review

Both silent clips show the synthetic “Adjust the work items” fixture in the full Dashboard. Chromium used a 1920 × 1080 viewport, default motion at normal speed and 100% zoom. Both MP4 files use H.264 at 30 frames per second.

In each clip the Design row begins at 4 hours. The operator changes it to 7, focuses **Review changes**, and presses Enter. The fixture holds the outgoing action for at least 1.1 seconds before delivering its response. The recordings retain the original app chrome and contain no added overlays. The plugin-catalog notice comes from the synthetic host.

| Clip | App source | Observed result | SHA-256 |
| --- | --- | --- | --- |
| [Before](before.mp4) | 647010a3605084b082239ec37c2572a047aa7d53, parent of PR #2636 | The original review control loses keyboard focus while the response is held. | 8eca77d830f0190bf269a0d4ab0b37215db2b522bb57e096a4280beb148d9f17 |
| [After](after.mp4) | 31ffa289a4244cabcfd5ed23e92be3f339947b6c, main after merge | The original review control keeps keyboard focus while the response is held. | 3078829f3dd0d996a0cf05b42e64d426c37e5838406a387d37222f3e9df179a8 |

The capture asserts native DOM focus on the original button during the held action and verifies that the final number input contains 7. The committed regression in tests/e2e/interaction-tools.spec.ts also checks the unchanged action button width, acknowledgement wording, row reorder and source changes. Integrated native app zoom, OS assistive technology and supplemental native recordings belong to ART05 (#2262).
