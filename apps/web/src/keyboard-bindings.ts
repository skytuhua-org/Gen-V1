import {DEFAULT_PREFERENCES, type UiPreferences} from '../../../packages/contracts/preferences';

/** Where a chord is registered. The reference lists scopes in this order. */
export type KeyboardScope = 'System' | 'Global' | 'Conversation' | 'Terminal' | 'Sidebar' | 'Settings' | 'Workspace';
export const KEYBOARD_SCOPES: readonly KeyboardScope[] = ['System', 'Global', 'Conversation', 'Terminal', 'Sidebar', 'Settings', 'Workspace'];
export type ShortcutPlatform = 'mac' | 'other';

export interface KeyboardBinding {
  id: string;
  label: string;
  scope: KeyboardScope;
  /** Canonical chords in the form matchesShortcut reads and Settings stores; absent when `preference` owns the chord. */
  chords?: readonly string[];
  /** What a held modifier does to the chord, when the handler applies it instead of matching it. */
  hint?: string;
  /** Settings key that rebinds the chord. The live value always comes from preferences, never a copy here. */
  preference?: keyof UiPreferences['keybindings'];
  /** Repository-relative modules that compare the chord against a key event; tests/keyboard-bindings.test.ts reads them. */
  handlers: readonly string[];
}

const module = (name: string) => `apps/web/src/${name}`;

/** The only declaration of a shortcut. Handlers, Settings rows and the reference all read it. */
export const KEYBOARD_BINDINGS: readonly KeyboardBinding[] = [
  {id: 'quick-ask', label: 'Open quick ask from any app', scope: 'System', preference: 'quickAsk', handlers: ['apps/desktop/quick-ask.ts']},
  {id: 'search', label: 'Search threads', scope: 'Global', preference: 'search', handlers: [module('useConversationKeyboardShortcuts.ts'), module('WorkspaceHost.tsx')]},
  {id: 'new-thread', label: 'New thread', scope: 'Global', preference: 'newThread', handlers: [module('useConversationKeyboardShortcuts.ts'), module('WorkspaceHost.tsx')]},
  {id: 'toggle-sidebar', label: 'Toggle sidebar', scope: 'Global', preference: 'toggleSidebar', handlers: [module('useConversationKeyboardShortcuts.ts'), module('WorkspaceHost.tsx')]},
  {id: 'toggle-workspace-panel', label: 'Toggle workspace panel', scope: 'Workspace', preference: 'toggleRightPanel', handlers: [module('useConversationKeyboardShortcuts.ts')]},
  {id: 'open-settings', label: 'Open settings', scope: 'Global', preference: 'openSettings', handlers: [module('useConversationKeyboardShortcuts.ts'), module('WorkspaceHost.tsx')]},
  {id: 'stop-run', label: 'Stop active run', scope: 'Global', preference: 'stop', handlers: [module('useConversationKeyboardShortcuts.ts'), module('WorkspaceHost.tsx')]},
  {id: 'find-in-conversation', label: 'Find in the conversation', scope: 'Conversation', chords: ['Ctrl+F'], handlers: [module('ConversationFind.tsx')]},
  {id: 'focus-notifications', label: 'Focus the newest notification', scope: 'Global', chords: ['Alt+N'], handlers: ['packages/ui-shell/Toast.tsx']},
  {id: 'find-next-match', label: 'Next match', scope: 'Conversation', chords: ['Enter'], handlers: [module('ConversationFind.tsx')]},
  {id: 'find-previous-match', label: 'Previous match', scope: 'Conversation', chords: ['Shift+Enter'], handlers: [module('ConversationFind.tsx')]},
  {id: 'close-find', label: 'Close find', scope: 'Conversation', chords: ['Escape'], handlers: [module('ConversationFind.tsx')]},
  {id: 'previous-prompt', label: 'Previous prompt', scope: 'Conversation', chords: ['Alt+ArrowUp'], hint: 'Focused conversation; not while editing. Loaded prompts only.', handlers: [module('usePromptNavigation.ts')]},
  {id: 'next-prompt', label: 'Next prompt', scope: 'Conversation', chords: ['Alt+ArrowDown'], hint: 'Focused conversation; not while editing. Loaded prompts only.', handlers: [module('usePromptNavigation.ts')]},
  {id: 'prompt-history-previous', label: 'Previous prompt from history', scope: 'Conversation', chords: ['ArrowUp'], handlers: [module('usePromptHistory.ts')]},
  {id: 'prompt-history-next', label: 'Next prompt from history', scope: 'Conversation', chords: ['ArrowDown'], handlers: [module('usePromptHistory.ts')]},
  {id: 'prompt-history-search', label: 'Search prompt history', scope: 'Conversation', chords: ['Ctrl+R'], handlers: [module('usePromptHistory.ts')]},
  {id: 'terminal-select-all', label: 'Select all terminal text', scope: 'Terminal', chords: ['Ctrl+Shift+A'], handlers: [module('TerminalBody.tsx')]},
  {id: 'terminal-find', label: 'Find in terminal output', scope: 'Terminal', chords: ['Ctrl+F'], handlers: [module('TerminalBody.tsx'), module('TerminalFind.tsx')]},
  {id: 'terminal-find-next', label: 'Next terminal match', scope: 'Terminal', chords: ['Enter'], handlers: [module('TerminalFind.tsx')]},
  {id: 'terminal-find-previous', label: 'Previous terminal match', scope: 'Terminal', chords: ['Shift+Enter'], handlers: [module('TerminalFind.tsx')]},
  {id: 'terminal-find-close', label: 'Close terminal find', scope: 'Terminal', chords: ['Escape'], handlers: [module('TerminalFind.tsx')]},
  {id: 'thread-place', label: 'Place a focused thread in the workspace', scope: 'Sidebar', chords: ['Alt+Enter'], handlers: [module('ShellSidebar.tsx')]},
  {id: 'thread-reorder-up', label: 'Move a focused thread up', scope: 'Sidebar', chords: ['Alt+ArrowUp'], handlers: [module('sidebar-reorder.ts')]},
  {id: 'thread-reorder-down', label: 'Move a focused thread down', scope: 'Sidebar', chords: ['Alt+ArrowDown'], handlers: [module('sidebar-reorder.ts')]},
  {id: 'sidebar-search-clear', label: 'Clear the thread search or leave the empty search field', scope: 'Sidebar', chords: ['Escape'], handlers: [module('ShellSidebar.tsx')]},
  {id: 'thread-drag-cancel', label: 'Cancel a sidebar drag', scope: 'Sidebar', chords: ['Escape'], handlers: [module('sidebar-reorder.ts')]},
  {id: 'thread-cycle-forward', label: 'Next open thread', scope: 'Sidebar', preference: 'threadCycleForward', hint: 'Hold the modifier to preview threads, ↑/↓ or the chord again to move, release to open', handlers: [module('useConversationKeyboardShortcuts.ts')]},
  {id: 'thread-cycle-backward', label: 'Previous open thread', scope: 'Sidebar', preference: 'threadCycleBackward', handlers: [module('useConversationKeyboardShortcuts.ts')]},
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((slot): KeyboardBinding => ({id: `thread-sidebar-${slot}`, label: `Sidebar thread ${slot}`, scope: 'Sidebar', preference: `threadSidebar${slot}` as keyof UiPreferences['keybindings'], handlers: [module('useConversationKeyboardShortcuts.ts')]})),
  {id: 'thread-next-unread', label: 'Next unread thread', scope: 'Sidebar', preference: 'threadNextUnread', handlers: [module('useConversationKeyboardShortcuts.ts')]},
  {id: 'settings-next-section', label: 'Select next section', scope: 'Settings', chords: ['ArrowDown'], handlers: [module('Settings.tsx')]},
  {id: 'settings-previous-section', label: 'Select previous section', scope: 'Settings', chords: ['ArrowUp'], handlers: [module('Settings.tsx')]},
  {id: 'settings-first-section', label: 'Select first section', scope: 'Settings', chords: ['Home'], handlers: [module('Settings.tsx')]},
  {id: 'settings-last-section', label: 'Select last section', scope: 'Settings', chords: ['End'], handlers: [module('Settings.tsx')]},
  {id: 'settings-clear-search', label: 'Clear the settings search', scope: 'Settings', chords: ['Escape'], handlers: [module('Settings.tsx')]},
  {id: 'show-shortcuts', label: 'Show keyboard shortcuts', scope: 'Global', chords: ['Shift+?'], handlers: [module('useConversationKeyboardShortcuts.ts'), module('WorkspaceHost.tsx')]},
  {id: 'window-move', label: 'Move the focused window', scope: 'Workspace', chords: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'], hint: 'Hold Shift to resize it, or Alt for 2 px steps', handlers: [module('FloatingWindow.tsx')]},
  {id: 'window-restore', label: 'Return the focused window to its edge position', scope: 'Workspace', chords: ['Home'], handlers: [module('FloatingWindow.tsx')]},
  {id: 'window-close', label: 'Close or collapse the focused window', scope: 'Workspace', chords: ['Escape'], handlers: [module('FloatingWindow.tsx')]},
  {id: 'app-zoom-in', label: 'Zoom in', scope: 'Global', chords: ['Ctrl+=', 'Ctrl++'], hint: 'Desktop app; in a browser tab your browser\'s zoom applies', handlers: ['apps/desktop/app-zoom.ts']},
  {id: 'app-zoom-out', label: 'Zoom out', scope: 'Global', chords: ['Ctrl+-'], hint: 'Desktop app; in a browser tab your browser\'s zoom applies', handlers: ['apps/desktop/app-zoom.ts']},
  {id: 'app-zoom-reset', label: 'Reset zoom', scope: 'Global', chords: ['Ctrl+0'], hint: 'Desktop app; in a browser tab your browser\'s zoom applies', handlers: ['apps/desktop/app-zoom.ts']},
  {id: 'files.go-to-line', label: 'Go to line', scope: 'Workspace', preference: 'filesGoToLine', handlers: [module('files/ProjectTextPreview.tsx')]},
  {id: 'files.edit', label: 'Edit the selected file', scope: 'Workspace', chords: ['E'], handlers: [module('files/ProjectFiles.tsx')]},
  {id: 'files.save', label: 'Save file edits', scope: 'Workspace', chords: ['Ctrl+S'], handlers: [module('files/ProjectFileEditor.tsx')]},
  {id: 'files.doneEditing', label: 'Finish editing the file', scope: 'Workspace', chords: ['Escape'], handlers: [module('files/ProjectFileEditor.tsx')]},
];

/** The rebindable subset, in registry order; Settings turns these into shortcut rows. */
export const PREFERENCE_BINDINGS: readonly {preference: keyof UiPreferences['keybindings']; label: string}[] = KEYBOARD_BINDINGS.flatMap(binding => binding.preference ? [{preference: binding.preference, label: binding.label}] : []);

/** Thread-switching preferences that must keep a primary modifier so plain typing is never intercepted. */
export const MODIFIER_REQUIRED_BINDINGS: ReadonlySet<keyof UiPreferences['keybindings']> = new Set(['threadCycleForward', 'threadCycleBackward', 'threadNextUnread', 'threadSidebar1', 'threadSidebar2', 'threadSidebar3', 'threadSidebar4', 'threadSidebar5', 'threadSidebar6', 'threadSidebar7', 'threadSidebar8', 'threadSidebar9']);

const LEGACY_THREAD_SWITCHING_DEFAULTS = {
  threadCycleForward: 'Ctrl+Tab',
  threadCycleBackward: 'Ctrl+Shift+Tab',
  threadSidebar1: 'Ctrl+1',
  threadSidebar2: 'Ctrl+2',
  threadSidebar3: 'Ctrl+3',
  threadSidebar4: 'Ctrl+4',
  threadSidebar5: 'Ctrl+5',
  threadSidebar6: 'Ctrl+6',
  threadSidebar7: 'Ctrl+7',
  threadSidebar8: 'Ctrl+8',
  threadSidebar9: 'Ctrl+9',
} as const;
const BROWSER_THREAD_SWITCHING_DEFAULTS = {
  threadCycleForward: 'Alt+Shift+ArrowRight',
  threadCycleBackward: 'Alt+Shift+ArrowLeft',
  threadSidebar1: 'Alt+Shift+1',
  threadSidebar2: 'Alt+Shift+2',
  threadSidebar3: 'Alt+Shift+3',
  threadSidebar4: 'Alt+Shift+4',
  threadSidebar5: 'Alt+Shift+5',
  threadSidebar6: 'Alt+Shift+6',
  threadSidebar7: 'Alt+Shift+7',
  threadSidebar8: 'Alt+Shift+8',
  threadSidebar9: 'Alt+Shift+9',
} as const;

/** Browser builds substitute deliverable defaults only for unmodified legacy thread-switching defaults; desktop values never change. */
export function resolveKeybindingsForPlatform(keybindings: UiPreferences['keybindings'], desktop: boolean): UiPreferences['keybindings'] {
  if (desktop) return keybindings;
  const resolved = {...keybindings};
  for (const key of Object.keys(LEGACY_THREAD_SWITCHING_DEFAULTS) as (keyof typeof LEGACY_THREAD_SWITCHING_DEFAULTS)[]) {
    if (keybindings[key] === LEGACY_THREAD_SWITCHING_DEFAULTS[key]) resolved[key] = BROWSER_THREAD_SWITCHING_DEFAULTS[key];
  }
  return resolved;
}

/** Splits a canonical chord with the same literal-plus rule matchesShortcut applies. */
export function readChord(chord: string) {
  const binding = chord.toLowerCase().trim(), plus = binding === '+' || binding.endsWith('++');
  const parts = (plus ? binding.slice(0, -1) : binding).split('+').map(part => part.trim());
  return {modifiers: parts.slice(0, -1), key: plus ? '+' : parts.at(-1) ?? ''};
}

type ChordShape = {key: string; shift: boolean; alt: boolean; any: boolean; meta: boolean};
const shiftedDigitKeys: Record<string, string> = {'!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9'};
const chordShape = (chord: string): ChordShape => {
  const {modifiers, key: rawKey} = readChord(chord), shift = modifiers.includes('shift');
  const key = rawKey === 'comma' ? ',' : rawKey === 'esc' ? 'escape' : rawKey;
  return {key: shift ? shiftedDigitKeys[key] ?? key : key, shift, alt: modifiers.includes('alt'), any: modifiers.includes('ctrl') || modifiers.includes('mod'), meta: modifiers.includes('meta')};
};

/** Canonical key spelling captured for a chord. Shifted number-row symbols name the physical digit because the matcher uses that physical key. */
export function captureKeyForChord(event: Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey'>): string {
  const digit = event.shiftKey && /^(?:Digit|Numpad)[1-9]$/.test(event.code ?? '') ? event.code.at(-1) : null;
  const key = digit ?? event.key;
  return key === ',' ? 'Comma' : key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key;
}
const chordsOverlap = (a: ChordShape, b: ChordShape) => a.key === b.key && a.shift === b.shift && a.alt === b.alt && (a.any || a.meta) === (b.any || b.meta);

/** True when a thread-switching chord has no primary modifier — those rows reject it so typing is never intercepted. */
export function chordNeedsModifier(chord: string): boolean {
  const shape = chordShape(chord);
  return !(shape.any || shape.meta || shape.alt);
}

/** First registered binding whose chord overlaps under matcher's rules (Ctrl accepts Meta); null when free. */
export function findChordConflict(chord: string, exclude: keyof UiPreferences['keybindings'], keybindings: UiPreferences['keybindings'] = DEFAULT_PREFERENCES.keybindings): string | null {
  const target = chordShape(chord);
  if (!target.key) return null;
  for (const binding of KEYBOARD_BINDINGS) {
    if (binding.preference === exclude) continue;
    for (const candidate of bindingChords(binding, keybindings)) if (chordsOverlap(target, chordShape(candidate))) return binding.label;
  }
  return null;
}

const macModifiers: Record<string, string> = {ctrl: '⌘', meta: '⌘', alt: '⌥', shift: '⇧'};
const displayModifiers: Record<string, string> = {ctrl: 'Ctrl', meta: 'Meta', alt: 'Alt', shift: 'Shift'};
const displayKeys: Record<string, string> = {comma: ',', esc: 'Esc', escape: 'Esc', home: 'Home', end: 'End', tab: 'Tab', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→', enter: '↩', space: 'Space'};
const spellKey = (key: string, named: string | undefined) => named ?? (/^[a-z]$/.test(key) ? key.toUpperCase() : key);
const ariaModifiers: Record<string, string> = {ctrl: 'Control', meta: 'Meta', alt: 'Alt', shift: 'Shift'};
const ariaKeys: Record<string, string> = {comma: ',', esc: 'Escape', escape: 'Escape', enter: 'Enter', home: 'Home', tab: 'Tab', arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', space: 'Space'};

/** Detects the chord spelling a person expects for their platform; the app window reports mac or its own platform. */
export function shortcutPlatform(nav: {platform?: string; userAgent?: string} | undefined = typeof navigator === 'undefined' ? undefined : navigator): ShortcutPlatform {
  return /mac|iphone|ipad/i.test(`${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`) ? 'mac' : 'other';
}

/** Formats a canonical chord for the person's keyboard, e.g. ⌘K on mac and Ctrl+K elsewhere. */
export function shortcutKeys(chord: string, platform: ShortcutPlatform = shortcutPlatform()): string {
  const {modifiers, key} = readChord(chord), named = spellKey(key, displayKeys[key]);
  // A lone Ctrl means either platform modifier, but Ctrl+Meta needs both, so mac must spell the Control key it requires.
  const both = platform === 'mac' && modifiers.includes('ctrl') && modifiers.includes('meta');
  return platform === 'mac' ? `${modifiers.map(modifier => both && modifier === 'ctrl' ? '⌃' : macModifiers[modifier] ?? modifier.toUpperCase()).join('')}${named}` : [...modifiers.map(modifier => displayModifiers[modifier] ?? modifier), named].join('+');
}

/** Canonical aria-keyshortcuts spelling for one chord. */
export function ariaShortcut(chord: string): string {
  const {modifiers, key} = readChord(chord);
  return [...modifiers.map(modifier => ariaModifiers[modifier] ?? modifier), spellKey(key, ariaKeys[key])].join('+');
}

/** The one chord a handler compares. Handlers use this instead of spelling a chord, so a registry edit can never leave them behind. */
export function chordFor(id: string, keybindings: UiPreferences['keybindings'] = DEFAULT_PREFERENCES.keybindings): string {
  const binding = KEYBOARD_BINDINGS.find(value => value.id === id);
  if (!binding) throw Error(`No keyboard binding is registered as ${id}.`);
  return bindingChords(binding, keybindings)[0]!;
}

/** The chords a binding registers, resolved against the live preferences for rebindable ones. */
export function bindingChords(binding: KeyboardBinding, keybindings: UiPreferences['keybindings'] = DEFAULT_PREFERENCES.keybindings): readonly string[] {
  return binding.preference ? [keybindings[binding.preference]] : binding.chords ?? [];
}

/** Chords the browser keeps for itself and never delivers to the page; capturing one would save a dead binding. Browser build only — the desktop app registers real accelerators. */
export const RESERVED_CHORDS: readonly string[] = [
  'Ctrl+W','Ctrl+T','Ctrl+N','Ctrl+Shift+N','Ctrl+Shift+W','Ctrl+R','Ctrl+Shift+R','Ctrl+L','Ctrl+D','Ctrl+Tab','Ctrl+Shift+Tab',
  'F5','F11','F12','Alt+Home','Alt+ArrowLeft','Alt+ArrowRight',
  'Meta+W','Meta+T','Meta+N','Meta+R','Meta+Shift+R','Meta+L','Meta+Q','Meta+Tab','Meta+ArrowLeft','Meta+ArrowRight',
  ...Array.from({length: 9}, (_, index) => [`Ctrl+${index + 1}`, `Meta+${index + 1}`]).flat(),
];

const MODIFIER_ORDER = 'ctrl+alt+shift+meta';
const normalizeChord = (chord: string) => {
  const {modifiers, key} = readChord(chord);
  return [...modifiers].sort((left, right) => MODIFIER_ORDER.indexOf(left) - MODIFIER_ORDER.indexOf(right)).join('+') + '+' + key;
};
const RESERVED_SET = new Set(RESERVED_CHORDS.map(normalizeChord));

/** True when the chord names a browser-reserved shortcut the page can never receive. */
export function isReservedChord(chord: string): boolean { return RESERVED_SET.has(normalizeChord(chord)); }

export interface ResolvedKeyboardBinding { id: string; label: string; scope: KeyboardScope; chords: readonly string[]; keys: readonly string[]; hint?: string; rebindable: boolean }

/** Everything a reference row needs, with keys already spelled for the platform. */
export function resolveKeyboardBindings(keybindings: UiPreferences['keybindings'] = DEFAULT_PREFERENCES.keybindings, platform: ShortcutPlatform = shortcutPlatform()): ResolvedKeyboardBinding[] {
  return KEYBOARD_BINDINGS.map(binding => {
    const chords = bindingChords(binding, keybindings);
    return {id: binding.id, label: binding.label, scope: binding.scope, chords, keys: chords.map(chord => shortcutKeys(chord, platform)), hint: binding.hint, rebindable: Boolean(binding.preference)};
  });
}

/** aria-keyshortcuts list for the given binding ids, in registry order. */
export function ariaKeyShortcuts(ids: readonly string[], keybindings: UiPreferences['keybindings'] = DEFAULT_PREFERENCES.keybindings): string {
  return KEYBOARD_BINDINGS.filter(binding => ids.includes(binding.id)).flatMap(binding => bindingChords(binding, keybindings).map(ariaShortcut)).join(' ');
}
