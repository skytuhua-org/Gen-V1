# Visual contract

Last updated: 2026-12-27. Reference: the T3 Code front end. This file describes the interface as it is; older directions live in `docs/archive`.

One rule decides most questions: a person sees a thread list, one conversation and one message box. Everything else starts closed and opens from one place. When unsure, leave it out.

## Brand

The Gen V1 mark is a G built from halftone dots, followed by dotted lettering in Electric purple (`#7C4DFF`). Use the frosted logo at 300px wide or more where SVG filters render, the flat logo for small or print use, and the solid G at 32px and below. See the [logo and brand assets](docs/public/brand/README.md).

## Layout

- **Sidebar, 256px.** Brand, search, project filter, new thread, threads, Settings. A thread is two lines. First line: the project as a small icon in its own colour, the title, then a status icon and the time. Second line: what the chat waits for, why it failed, or what you asked last, and the provider's icon. The second line says a status in words, so the icon never stands alone. Everything else (project, machine, branch, model, group, changed files, messages, last use) is in the hover card beside the row, one icon and fact per line. Working rows step back, finished ones are bright with a green check. On hover the row shows `…` and a check that settles it.
- **Groups** follow T3 Code. You name them, a chat is in one at most, and its chats may be in different projects. A group keeps its place and its order while chats run. A closed group shows the status that needs you most instead of its count, and keeps the open chat visible. Pinned comes first, then groups, then the other active chats, then "Settled", which starts closed and shows 25 rows at a time. A chat settles when you say so or after a quiet week, and a new message brings it back; opening one never moves it. A group with chats in two sections has a heading in both. Delete asks once. Side chats and helpers sit under their chat. A search opens everything and shows the words it found.
- **Header, 48px.** `project / title` on the left. Buttons on the right: open a chat beside this one, open in a new window, side panel. On Windows this bar is also the title bar. Where two title bar areas overlap, Windows follows the last one in the page, so a button over a bar comes after it.
- **Conversation, 760px by default.** User messages are bubbles; the agent writes plain text. Finished work folds into one line, "Worked for 2m". A running turn has one status line, the last line of the conversation, and one Stop button. A step is one line: a grey icon for the kind of work, what it did, and to what ("Read **server.ts**"). Only a step that runs (blue) or failed (red) has a colour. The five newest steps stay open while the agent works; the running one has a ring and moving light. "Jump to latest" is centred and only shows when there is something below.
- **More than one chat.** Up to three chats sit side by side, and any chat can move to its own window. A chat moves like a browser tab: drag its row or title out of the window, and drag its window back to the top of the main one. While a chat is dragged, a strip over the chats offers "Open here" and "Open beside"; a drop anywhere else changes nothing. A chat is open in one place at a time; clicking it in the list goes there. Stop acts on the chat that has focus, and the side panel follows the chat used last.
- **Questions and approvals.** One card at the end of the conversation, one row for each decision: an icon, what will happen in plain words, and the answer on the right. A message to another chat shows its full text. A question with up to five fixed answers shows them as buttons and one click answers it. Clicking an approval's title shows the technical details; a row only says more when it has full access. Finished actions are one plain line, and more than three fold into one. The thread list shows "Needs you" until it is answered.
- **Message box.** Text, a `+` menu, the context ring, one model button and one Send button. While the agent works, Stop sits beside it and a new message goes to the running agent; it says "Waiting for the agent to read this" until then. `/` lists the commands of this chat (`/model`, `/plan`, `/side`, `/compact`, `/learn`) and your skills. The model menu follows T3 Code: one icon per signed-in account on the left, its models in the middle, the reasoning levels on the right. The button shows the provider's icon, the model and the level; a letter on an icon tells accounts of one provider apart.
- **Status card.** What the agent does now, the plan with its bar and up to four steps, then machine, folder, branch, pull requests, changes, subagents and side chats, one 27px row each with a grey icon, in the free top right corner of the conversation. When the corner is too narrow the same card opens as a popup from its header button.
- **Centering.** Everything is centered on the pane it belongs to: notifications on the message box, empty states on their panel. The top row has no line under it.
- **Side panel.** Closed until opened. One row of tabs with icon, short name, soft active pill, close on hover and `+` to add. Every surface has at most one 40px toolbar row, 16px side padding and the chat background. Empty states use one centered shared component (icon, one short sentence, at most one button). An empty panel shows "Open a surface": a centred list with one-letter keys that work while the panel has focus.
- **Settings.** Centered window (about 1010×760px) with a darker 190px left column and a `Settings / <page>` header on the right. Left column: Search with a `/` hint, then grouped pages with icons: General, Appearance, Chat, Keyboard shortcuts; **Agents**: Providers, Tools, Instructions and hooks; **Code**: Projects and files, Protected files, Environment variables; then About. Every section is a 15px semibold heading above a bordered box; each row is a bold name, one short sentence, and its right-aligned control, separated by thin dividers, with no Advanced fold. Providers uses a split list (icon, name, status dot with plan or state) and detail pane where Account shows who is signed in with one Sign out button (plus a Signed out toast) or Sign in button, additional accounts with a radio for new chats and Rename/Remove in a `…` menu, and Network proxy below. Below 700px the left column becomes a section select. Changes save at once.
- **Plan panel.** A bar with one segment per step, then the steps on a rail. The mark of a step is its number, a ring while it runs, a green check when done. Words only for a state that needs them (Running, Blocked, Review required, Failed). A step names what it waits for only when that is not the step above it.
- **Architecture.** An `architecture` block in an answer is drawn: one row per place where parts run, a card per part with a grey icon and one sentence, lines with short labels. Lines go around cards. It grows while the answer is written, copies as plain text, and a click shows what a part talks to: that part and its lines turn blue. The ArchitectureCanvas view uses the same drawing.
- **Generated views.** One outer border and one header per view, as wide as the message box. Never nest scroll areas in the conversation. A removed view still opens, with its data.
- Below 706px of work area the panel stacks under the chat. Below 700px of window width the sidebar becomes a drawer. Nothing scrolls sideways at 360px.

Generated applications are enabled as preview.

## Color and spacing

- Dark is the default: black workspace, #0F0F0F surfaces, #1F1F1F selection, fine gray borders. Light uses the neutral equivalents. Respect a saved Light or System choice.
- Color carries meaning only: project icons, status, charts and diffs. Always pair status color with a word.
- Grey is the default. Blue works now or is picked, green is done, amber needs you, red failed. An icon never gets a color for its type; if the reader learns nothing from a color, leave it out.
- Colors are strong. No pale tints: use a `-fill` token with its ink for a solid badge or mark, a `-fg` token for text, and a `-bg` token only behind large areas of text such as a diff. A solid badge asks the reader to look, so only "needs you" and "failed" have one.
- Tokens live in `packages/ui-shell/tokens.css`. Insets: 16px content, 12px panels, 24px dialogs. Controls are 32, 36 or 44px for Compact (the default), Comfortable and Touch; inside a row they are 28px.
- Compact first: one row per thing, with its label, state and button in that row. A card that holds a single decision, a badge that repeats a button and a heading that repeats the selected tab are all too much.
- The selected row uses a neutral fill. Keyboard focus is always visible.
- An empty panel uses `.panel-empty`: a short title, one sentence and at most the actions that fix it.

## Menus and dialogs

- Use the shared Popover, Select, Combobox, ActionMenu and Modal. `scripts/lint-ui.ts` rejects hand-made overlays.
- Menus are small and stay next to their button: 8px gap, flipped before they shrink. The model menu is 550px wide, and 360px when the model has no reasoning levels.
- Escape closes the top layer and returns focus. In a text field the hint closes on any key and the field still receives it.
- Dialogs dim the background and trap focus. Use one only when the person must decide before going on.

## Motion tokens

| Interaction | Enter / exit or duration |
| --- | --- |
| Hover/focus color | 120ms |
| Press/release | 80ms, scale .97 without shifting layout |
| Panel and sidebar | 220/180ms; immediate drag geometry |
| Tab content | 140ms crossfade, preserve focus/scroll |
| List insert/remove | 180/140ms; 30ms stagger, maximum 150ms delay |
| Status/success | 160ms crossfade; one 240ms success pulse |
| Attachment row | 220/180ms height and opacity, present only with attachments |
| Dropdown/popover | 180/140ms, .95 scale from trigger origin |
| Toast | 200/160ms; 6 seconds visible, pause on hover/focus |
| Tooltip | 160/120ms after dwell |
| Context compaction result | 600ms after a real receipt; no fake wait |
| Reduced motion | No spatial transforms/stagger/shimmer; opacity at most 80ms |

Entrance easing: cubic-bezier(.16,1,.3,1). Move easing: cubic-bezier(.4,0,.2,1). Exits return toward their trigger. Transitions are interruptible; never tween held controls. Settings expose System/Reduced/Off motion and speed without delaying input.

Animate only what just changed. Opening a thread never replays its messages.

## Words

- Say what happened, then what to do next. Buttons name the action. Errors name the failure and a way out.
- Use everyday words: "files", not "granted resources".
- Do not repeat a heading, a title or a count that is already on screen. Show a limit only when it is reached.
- Never show a fact without a source. Leave out what is unknown.

## Loading

Show loading only after 150ms and never wait on purpose. A refresh keeps the old content and selection on screen. An edit stays until the server confirms it.
