# Frontend fix pass — 2026-11-10

User-reported issues (9) plus cross-cutting motion/consistency. Delivered as a stacked PR series
(each branch based on the previous; PR base = previous branch, first PR base = main).

## Stack

1. `fix/browser-panel` — issue 1: docked browser gets a Close action (new `close` browser command in
   desktop-contract + main.ts); right panel and browser dock never paint over each other
   (occlusion selectors include the workspace panel; panel toggle keeps both in the shared column).
2. `fix/agents-compact` — issue 2: All Agents cards become flex columns: transcript fills available
   height, composer pinned to the bottom, reduced row height/padding; no dead blank space.
3. `fix/settings` — issue 3: reproduce dropdown failure in browser; fix overlay clipping/portal
   hazards (transformed dialog ancestor, nested non-modal dialogs); polish Settings toward T3
   layout (search + section nav + row controls, sticky header, working selects everywhere).
4. `feat/visuals-clarity` — issue 4: Visuals plugin gets a plain-language purpose banner, labelled
   toolbar actions and a first-run guide so users understand it is a diagram studio.
5. `feat/model-picker` — issue 5: T3-style picker: provider rail + favorites, search, Ctrl+N quick
   select, reasoning side panel with levels, show more/less. DESIGN.md picker contract updated.
6. `feat/context-popover` — issue 6: compact, polished context/usage popover (328px, 34px rows,
   segmented bar, breakdown when reported, Compact now footer).
7. `fix/detach-routing` — issue 7: detach creates a secondary pinned window; main window returns to
   an empty container and sidebar selection opens chats in the main window again.
8. `fix/composer-resume` — issue 8: RESUME_REQUIRED becomes recoverable: persistent resume strip
   above composer for stopped/interrupted threads and a Resume action inside the error banner.
9. `feat/attention-popups` — issue 9: redesigned native notification card (mark, title, body,
   primary Open button, red close, enter/exit motion, hover pause) + in-app notice toast motion
   and auto-expiry.
10. `feat/motion-consistency` — cross-cutting: apply existing motion tokens to remaining actions
    (tab crossfade, list insert/remove, press feedback, panel/toast/dialog entrances), verify
    reduced-motion, run lint:ui / ui-guard / typecheck / build and browser acceptance.

## Verification

- `pnpm typecheck`, `pnpm lint:ui`, `pnpm test:ui-guard`, `pnpm build`.
- Browser pass over dev server: settings dropdowns, model picker, context popover, browser close,
  right panel, All Agents density, resume banner, toasts; desktop + narrow widths; reduced motion.
- impeccable detect once over changed UI targets at the end.
