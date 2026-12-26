import {describe,expect,it} from 'vitest';
import {readdirSync, readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DEFAULT_PREFERENCES, getPreferences} from '../packages/contracts/preferences';
import {KEYBOARD_BINDINGS, KEYBOARD_SCOPES, PREFERENCE_BINDINGS, MODIFIER_REQUIRED_BINDINGS, RESERVED_CHORDS, ariaKeyShortcuts, ariaShortcut, bindingChords, captureKeyForChord, chordFor, chordNeedsModifier, findChordConflict, isReservedChord, readChord, resolveKeybindingsForPlatform, shortcutKeys, shortcutPlatform, type KeyboardBinding} from '../apps/web/src/keyboard-bindings';
import {KeyboardReference} from '../apps/web/src/KeyboardReference';
import {SettingsView} from '../apps/web/src/Settings';
import type {SettingsData} from '../apps/web/src/settings-data';
import {matchesShortcut} from '../apps/web/src/shell-layout';

const source = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const chords = (binding: KeyboardBinding) => bindingChords(binding, DEFAULT_PREFERENCES.keybindings);
const MODIFIERS = [['ctrlKey', 'ctrl'], ['metaKey', 'meta'], ['altKey', 'alt'], ['shiftKey', 'shift']] as const;
/** A comparison and the modifiers guarding it share one statement in these handlers, so `;` bounds the evidence. */
const statements = (text: string) => text.split(';');
const KEY_COMPARISON = /\.key(?:\.toLowerCase\(\))?\s*[!=]==?\s*'([^']*)'/g, KEY_LIST = /\[([^\]]*)\]\.includes\(\s*event\.key\s*\)/g, PREFERENCE_READ = /keybindings\.([A-Za-z0-9]+)/g;

/** The modifiers a statement requires and negates around a key comparison. */
function guards(segment: string) {
  const positive = new Set<string>(), negated = new Set<string>();
  for (const [flag, modifier] of MODIFIERS) for (const match of segment.matchAll(new RegExp(`(!?)\\s*(?:[A-Za-z_$][\\w$]*\\.)?${flag}\\b`, 'g'))) (match[1] === '!' ? negated : positive).add(modifier);
  return {positive, negated};
}

/** True when a key comparison for the chord's key is guarded by exactly that chord's modifiers, not merely present in the file. */
function predicate(text: string, chord: string): boolean {
  const {modifiers, key} = readChord(chord), required = new Set(modifiers), escaped = key.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const comparison = new RegExp(`\\.key(?:\\.toLowerCase\\(\\))?\\s*[!=]==?\\s*'${escaped}'|\\[[^\\]]*'${escaped}'[^\\]]*\\]\\.includes\\(\\s*event\\.key\\s*\\)`, 'i');
  return statements(text).some(segment => {
    if (!comparison.test(segment)) return false;
    const {positive, negated} = guards(segment);
    return [...required].every(modifier => positive.has(modifier) || (modifier === 'ctrl' && positive.has('meta')))
      && [...positive].every(modifier => required.has(modifier) || (modifier === 'meta' && required.has('ctrl')))
      && ![...negated].some(modifier => required.has(modifier));
  });
}

/** Why a handler does not register this binding, or null when it does: it reads the registry chord, or its own predicate matches the chord's modifiers. */
function unregistered(binding: KeyboardBinding, text: string): string | null {
  if (binding.scope === 'System') return text.includes('toElectronAccelerator') ? null : 'a call to toElectronAccelerator';
  if (binding.preference) return text.includes(`keybindings.${binding.preference}`) || text.includes(`keybindingsForPlatform.${binding.preference}`) ? null : `keybindings.${binding.preference}`;
  if (text.includes(`chordFor('${binding.id}')`)) return null;
  const missing = chords(binding).filter(chord => !predicate(text, chord));
  return missing.length ? `a predicate for ${missing.join(', ')}` : null;
}

/** Native control behavior rather than an app chord: these keys move focus or are recorded, never dispatched as a shortcut. */
const NATIVE_KEYS: Record<string, readonly string[]> = {
  'apps/web/src/useConversationKeyboardShortcuts.ts': ['enter', 'arrowup', 'arrowdown', 'escape'],
  'apps/web/src/ShellSidebar.tsx': ['escape', 'arrowdown', 'arrowup', 'home', 'end'],
  'apps/web/src/TerminalBody.tsx': ['tab', 'enter', 'escape'],
  'apps/web/src/Settings.tsx': ['tab', ',', 'control', 'meta', 'alt', 'shift', 'backspace', 'delete', 'enter', ' '],
  'packages/ui-shell/Toast.tsx': ['escape'],
};

/** Every key literal and preference id the scanned modules register, so a chord no binding declares is reported. */
function undeclared(files: Record<string, string>, bindings: readonly KeyboardBinding[] = KEYBOARD_BINDINGS): string[] {
  const preferences = new Set<string>(PREFERENCE_BINDINGS.map(binding => binding.preference)), found: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    const known = new Set(bindings.filter(binding => binding.handlers.includes(file)).flatMap(binding => chords(binding).map(chord => readChord(chord).key.toLowerCase()))), native = NATIVE_KEYS[file] ?? [];
    const keys = [...text.matchAll(KEY_COMPARISON)].map(match => match[1]!.toLowerCase());
    for (const list of [...text.matchAll(KEY_LIST)]) for (const quoted of list[1]!.matchAll(/'([^']+)'/g)) keys.push(quoted[1]!.toLowerCase());
    for (const key of new Set(keys)) if (!known.has(key) && !native.includes(key)) found.push(`${file}: ${key}`);
    for (const match of text.matchAll(PREFERENCE_READ)) if (!preferences.has(match[1]!)) found.push(`${file}: keybindings.${match[1]}`);
  }
  return found;
}

const MATCHER_ARGUMENT = /matchesShortcut\(\s*[A-Za-z_$][\w$]*\s*,\s*((?:[^()]|\([^()]*\))+)\)/g;

/** Matcher call sites must name a registered preference, a registry chord, or a chord the handler reads from the registry. */
function unregisteredMatchers(files: Record<string, string>): string[] {
  const preferences = new Set<string>(PREFERENCE_BINDINGS.map(binding => binding.preference)), literals = new Set(KEYBOARD_BINDINGS.flatMap(chords)), found: string[] = [];
  for (const [file, text] of Object.entries(files)) for (const match of text.matchAll(MATCHER_ARGUMENT)) {
    const argument = match[1]!.trim(), preference = /^(?:preferences\.keybindings|keybindingsForPlatform)\.([A-Za-z0-9]+)$/.exec(argument), literal = /^'([^']+)'$/.exec(argument), registered = /^chordFor\('([^']+)'\)$/.exec(argument);
    if (registered ? !KEYBOARD_BINDINGS.some(binding => binding.id === registered[1]) : preference ? !preferences.has(preference[1]!) : literal ? !literals.has(literal[1]!) : true) found.push(`${file}: matchesShortcut(…, ${argument})`);
  }
  return found;
}

describe('editable-target global shortcut policy', () => {
  const globalHandlers = ['apps/web/src/useConversationKeyboardShortcuts.ts', 'apps/web/src/WorkspaceHost.tsx'] as const;
  it('rejects every global binding inside editable targets before the registry chain runs', () => {
    for (const file of globalHandlers) {
      const text = source(file);
      expect(text, file).toContain('if (editableTarget) {');
      const guard = text.indexOf('if (editableTarget) {');
      // The guard is an early return: the editable branch ends the handler before any binding is evaluated.
      expect(text.slice(guard, guard + 320), file).toContain('return;');
      // The defective modifier-conditioned suppression is gone: bindings may never fire from text entry.
      expect(text, file).not.toContain('!event.ctrlKey && !event.metaKey && !event.altKey && editableTarget');
    }
  });
  it('makes stop consumption conditional on an actually working owner in both handlers', () => {
    expect(source('apps/web/src/useConversationKeyboardShortcuts.ts')).toContain('if (stopOwner()) event.preventDefault()');
    const host = source('apps/web/src/WorkspaceHost.tsx');
    expect(host).toContain('if (shortcuts.current.stopFocused()) event.preventDefault()');
    // stopFocused returns false unless a working agent was found and stop was initiated.
    expect(host).toContain("if(!agent||agent.status!=='working')return false");
  });
  it('never matches modifier-less or foreign-modifier chords for editor keys', () => {
    // AltGr is ctrl+alt on Windows keyboards: a ctrl-only chord must not fire for it.
    expect(matchesShortcut({key: 'x', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false}, 'Ctrl+X')).toBe(false);
    // Option/Alt chords produce characters on macOS; alt-less chords must not match them either.
    expect(matchesShortcut({key: 'n', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false}, 'Ctrl+N')).toBe(false);
    expect(matchesShortcut({key: 'n', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false}, 'N')).toBe(false);
    // Plain editor keys never match plain-letter global chords when a modifier is held.
    expect(matchesShortcut({key: 't', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false}, 'T')).toBe(false);
  });
  it('matches digit chords by physical key when Shift exposes a symbol', () => {
    expect(matchesShortcut({key: '@', code: 'Digit2', ctrlKey: false, altKey: true, shiftKey: true, metaKey: false}, 'Alt+Shift+2')).toBe(true);
    expect(matchesShortcut({key: '@', code: 'Digit2', ctrlKey: false, altKey: true, shiftKey: true, metaKey: false}, 'Alt+Shift+3')).toBe(false);
    expect(matchesShortcut({key: '2', code: 'Numpad2', ctrlKey: false, altKey: true, shiftKey: true, metaKey: false}, 'Alt+Shift+2')).toBe(true);
  });
  it('captures shifted number-row symbols as their physical digit spelling', () => {
    expect(captureKeyForChord({key: '@', code: 'Digit2', shiftKey: true})).toBe('2');
    expect(captureKeyForChord({key: '!', code: 'Digit1', shiftKey: true})).toBe('1');
    expect(captureKeyForChord({key: '2', code: 'Numpad2', shiftKey: true})).toBe('2');
    expect(captureKeyForChord({key: '@', code: '', shiftKey: true})).toBe('@');
  });
});

describe('keyboard binding registry', () => {
  it('declares one chord source, a known scope and readable handlers for every binding', () => {
    const ids = new Set<string>(), labels = new Set<string>();
    for (const binding of KEYBOARD_BINDINGS) {
      expect(ids.has(binding.id), binding.id).toBe(false); ids.add(binding.id);
      expect(labels.has(binding.label), binding.label).toBe(false); labels.add(binding.label);
      expect(KEYBOARD_SCOPES).toContain(binding.scope);
      expect(Boolean(binding.preference) !== Boolean(binding.chords?.length), `${binding.id} needs exactly one chord source`).toBe(true);
      expect(binding.handlers.length, binding.id).toBeGreaterThan(0);
      for (const handler of binding.handlers) expect(source(handler).length, `${binding.id} handler ${handler}`).toBeGreaterThan(0);
      for (const chord of chords(binding)) expect(chord.trim(), binding.id).toBe(chord);
    }
  });
  it('registers every rebindable contract key once', () => {
    expect(PREFERENCE_BINDINGS.map(binding => binding.preference).sort()).toEqual(Object.keys(DEFAULT_PREFERENCES.keybindings).sort());
  });
  it('parses every chord with the matcher the handlers call', () => {
    for (const binding of KEYBOARD_BINDINGS) for (const chord of chords(binding)) {
      const {modifiers, key} = readChord(chord), press = {key: key === 'comma' ? ',' : key === 'esc' ? 'Escape' : key, ctrlKey: modifiers.includes('ctrl'), metaKey: false, shiftKey: modifiers.includes('shift'), altKey: modifiers.includes('alt')};
      expect(matchesShortcut(press, chord), `${binding.id} ${chord}`).toBe(true);
      if (modifiers.length) expect(matchesShortcut({...press, ctrlKey: false, altKey: false, shiftKey: false}, chord), `${binding.id} ${chord} without modifiers`).toBe(false);
      expect(matchesShortcut({...press, metaKey: true, ctrlKey: false}, chord), `${binding.id} ${chord} as Cmd`).toBe(modifiers.includes('ctrl'));
    }
  });
  it('matches each chord against a handler predicate with the same modifiers, not a same-key coincidence', () => {
    for (const binding of KEYBOARD_BINDINGS) for (const handler of binding.handlers) expect(unregistered(binding, source(handler)), `${binding.id} in ${handler}`).toBeNull();
    const text = "if(event.shiftKey&&event.key==='ArrowUp')resize();if(event.ctrlKey&&event.key.toLowerCase()==='f')open();";
    expect(predicate(text, 'Ctrl+F')).toBe(true);
    expect(predicate(text, 'Ctrl+Shift+F')).toBe(false);
    expect(predicate(text, 'Ctrl+ArrowUp')).toBe(false);
    expect(predicate(text, 'Shift+ArrowUp')).toBe(true);
    expect(predicate("if(event.ctrlKey&&event.shiftKey&&event.key==='F'){}", 'Ctrl+Shift+F')).toBe(true);
    expect(predicate("if(event.ctrlKey&&event.shiftKey&&event.key==='F'){}", 'Ctrl+F')).toBe(false);
    expect(predicate("if(event.altKey&&!event.shiftKey&&event.key==='Enter'){}", 'Alt+Enter')).toBe(true);
    expect(predicate("if(event.altKey&&!event.shiftKey&&event.key==='Enter'){}", 'Alt+Shift+Enter')).toBe(false);
    const find = KEYBOARD_BINDINGS.find(binding => binding.id === 'find-in-conversation')!, selectAll = KEYBOARD_BINDINGS.find(binding => binding.id === 'terminal-select-all')!;
    expect(unregistered(find, "if(event.ctrlKey&&event.key==='f'){}")).toBeNull();
    expect(unregistered(selectAll, "if(event.ctrlKey&&event.key==='a'){}")).toContain('a predicate for Ctrl+Shift+A');
    expect(unregistered(find, "if(matchesShortcut(event,chordFor('find-in-conversation'))){}")).toBeNull();
  });
  it('reports a handler key the registry does not declare', () => {
    const scanned = new Set(KEYBOARD_BINDINGS.flatMap(binding => binding.handlers)), files = Object.fromEntries([...scanned].map(file => [file, source(file)]));
    expect(undeclared(files)).toEqual([]);
    expect(undeclared({'apps/web/src/TerminalBody.tsx': "if(event.ctrlKey&&event.key==='q'){}", 'apps/web/src/WorkspaceHost.tsx': 'matchesShortcut(event, preferences.keybindings.executeShell)'})).toEqual(['apps/web/src/TerminalBody.tsx: q', 'apps/web/src/WorkspaceHost.tsx: keybindings.executeShell']);
  });
  it('rejects a matcher call site the registry does not know, anywhere in the web app', () => {
    const files = Object.fromEntries((readdirSync(new URL('../apps/web/src', import.meta.url), {recursive: true}) as string[]).filter(file => /\.tsx?$/.test(file)).map(file => {const path = `apps/web/src/${file.replaceAll('\\', '/')}`; return [path, source(path)] as const;}));
    expect(Object.keys(files).length).toBeGreaterThan(50);
    expect(unregisteredMatchers(files)).toEqual([]);
    expect(unregisteredMatchers({'apps/web/src/Terminal.tsx': "matchesShortcut(event, 'Ctrl+Q'); matchesShortcut(event, preferences.keybindings.executeShell); matchesShortcut(event, shortcut); matchesShortcut(event, chordFor('no-such-binding'));"})).toEqual(['apps/web/src/Terminal.tsx: matchesShortcut(…, \'Ctrl+Q\')', 'apps/web/src/Terminal.tsx: matchesShortcut(…, preferences.keybindings.executeShell)', 'apps/web/src/Terminal.tsx: matchesShortcut(…, shortcut)', 'apps/web/src/Terminal.tsx: matchesShortcut(…, chordFor(\'no-such-binding\'))']);
  });
  it('spells keys for the platform and for assistive technology', () => {
    expect(shortcutKeys('Ctrl+K', 'other')).toBe('Ctrl+K');
    expect(shortcutKeys('Ctrl+Shift+O', 'mac')).toBe('⌘⇧O');
    expect(shortcutKeys('Shift+ArrowUp', 'mac')).toBe('⇧↑');
    expect(shortcutKeys('Alt+ArrowDown', 'other')).toBe('Alt+↓');
    expect(shortcutKeys('Alt+Enter', 'other')).toBe('Alt+↩');
    expect(shortcutKeys('Alt+Enter', 'mac')).toBe('⌥↩');
    expect(shortcutKeys('Ctrl+Comma', 'other')).toBe('Ctrl+,');
    expect(shortcutKeys('Alt+Space', 'other')).toBe('Alt+Space');
    expect(shortcutKeys('Escape', 'other')).toBe('Esc');
    expect(shortcutKeys('Home', 'other')).toBe('Home');
    expect(shortcutKeys('Ctrl+ArrowUp', 'other')).toBe('Ctrl+↑');
    expect(shortcutKeys('Ctrl+K', 'mac')).toBe('⌘K');
    expect(shortcutKeys('Ctrl+Meta+K', 'mac')).toBe('⌃⌘K');
    expect(shortcutKeys('Ctrl+Meta+K', 'other')).toBe('Ctrl+Meta+K');
    const combined = {key: 'k', ctrlKey: true, metaKey: true, shiftKey: false, altKey: false};
    expect(matchesShortcut(combined, 'Ctrl+Meta+K')).toBe(true);
    expect(matchesShortcut({...combined, ctrlKey: false}, 'Ctrl+Meta+K')).toBe(false);
    expect(ariaShortcut('Ctrl+Shift+A')).toBe('Control+Shift+A');
    expect(ariaShortcut('Alt+ArrowUp')).toBe('Alt+ArrowUp');
    expect(ariaShortcut('Alt+Space')).toBe('Alt+Space');
    expect(shortcutPlatform({platform: 'MacIntel'})).toBe('mac');
    expect(shortcutPlatform({platform: 'Win32', userAgent: 'Mozilla/5.0'})).toBe('other');
    expect(shortcutPlatform({userAgent: 'Mozilla/5.0 (iPhone)'})).toBe('mac');
  });
  it('keeps the sidebar announcement derived from the registry', () => {
    expect(source('apps/web/src/ShellSidebar.tsx')).not.toContain('Alt Enter');
    expect(ariaKeyShortcuts(['thread-place', 'thread-reorder-up', 'thread-reorder-down'])).toBe('Alt+Enter Alt+ArrowUp Alt+ArrowDown');
    expect(ariaKeyShortcuts(['thread-reorder-up', 'thread-reorder-down'])).toBe('Alt+ArrowUp Alt+ArrowDown');
  });
  it('renders every registered binding from the registry and follows a rebound chord', () => {
    const html = renderToStaticMarkup(createElement(KeyboardReference, {keybindings: {...DEFAULT_PREFERENCES.keybindings, search: 'Alt+K'}}));
    const visible = KEYBOARD_BINDINGS.filter(binding => binding.scope !== 'System');
    expect(html.split('data-binding-id="').length - 1).toBe(visible.length);
    for (const binding of visible) {
      expect(html, binding.id).toContain(`data-binding-id="${binding.id}"`);
      expect(html, binding.id).toContain(binding.label);
      expect(html, binding.scope).toContain(`<h3>${binding.scope}</h3>`);
    }
    const search = html.slice(html.indexOf('data-binding-id="search"')).split('</div>')[0]!;
    expect(search).toContain(shortcutKeys('Alt+K', shortcutPlatform()));
    expect(html).toContain(KEYBOARD_BINDINGS.find(binding => binding.id === 'window-move')!.hint!);
  });
  it('is reachable from the Settings shortcut section', () => {
    const data: SettingsData = {
      sequence: 1, settings: {theme: 'dark', modelId: null, preferences: {keybindings: {search: 'Alt+K'}}},
      accounts: [], skills: [], skillProposals: [], learning: {supported: true, status: 'idle', lastReview: null}, projects: [], resources: [], archivedThreads: [],
      counts: {threads: 0, archivedThreads: 0, artifacts: 0, resources: 0, uncertainOperations: 0},
    };
    const html = renderToStaticMarkup(createElement(SettingsView, {data, initialSection: 'keybindings', modelError: '', refresh: async () => {}, loadModels: async () => {}, close: () => {}, addResource: () => {}}));
    expect(html).toContain('data-setting-id="harness-keyboard-reference"');
    // Each shortcut appears once: editable, or in the read-only list below.
    const editable = ['search', 'newThread', 'toggleSidebar', 'toggleRightPanel', 'openSettings', 'stop'];
    for (const preference of editable) expect(html, preference).toContain(`data-setting-id="harness-keybinding-${preference}"`);
    const listed = KEYBOARD_BINDINGS.filter(binding => binding.scope !== 'System' && !(binding.preference && editable.includes(binding.preference)));
    expect(html.split('data-binding-id="').length - 1).toBe(listed.length);
    for (const binding of listed) expect(html, binding.id).toContain(`data-binding-id="${binding.id}"`);
  });
});

describe('thread switching bindings (#1598 T01)', () => {
  it('ships modifier-guarded defaults for every new preference', () => {
    const keys = DEFAULT_PREFERENCES.keybindings;
    expect(keys.threadCycleForward).toBe('Ctrl+Tab');
    expect(keys.threadCycleBackward).toBe('Ctrl+Shift+Tab');
    for (let slot = 1; slot <= 9; slot += 1) expect(keys[`threadSidebar${slot}` as keyof typeof keys]).toBe(`Ctrl+${slot}`);
    expect(keys.threadNextUnread).toBe('Alt+Shift+U');
  });
  it('fills new defaults into legacy stored preferences without touching overrides', () => {
    const merged = getPreferences({preferences: {keybindings: {search: 'Alt+K'} as never}});
    expect(merged.keybindings.search).toBe('Alt+K');
    expect(merged.keybindings.threadCycleForward).toBe('Ctrl+Tab');
    expect(merged.keybindings.threadNextUnread).toBe('Alt+Shift+U');
    const custom = getPreferences({preferences: {keybindings: {threadCycleForward: 'Ctrl+Alt+Tab'} as never}});
    expect(custom.keybindings.threadCycleForward).toBe('Ctrl+Alt+Tab');
  });
  it('registers each new preference and resolves it through chordFor', () => {
    for (const preference of MODIFIER_REQUIRED_BINDINGS) {
      const binding = KEYBOARD_BINDINGS.find(entry => entry.preference === preference);
      expect(binding, preference).toBeTruthy();
      expect(chordFor(binding!.id)).toBe(bindingChords(binding!, DEFAULT_PREFERENCES.keybindings)[0]);
    }
  });
  it('requires a primary modifier only on the new rows', () => {
    expect(chordNeedsModifier('Ctrl+Tab')).toBe(false);
    expect(chordNeedsModifier('Alt+Shift+U')).toBe(false);
    expect(chordNeedsModifier('Meta+1')).toBe(false);
    expect(chordNeedsModifier('Shift+U')).toBe(true);
    expect(chordNeedsModifier('Tab')).toBe(true);
    expect(MODIFIER_REQUIRED_BINDINGS.has('search' as never)).toBe(false);
  });
  it('detects matcher-equivalent chord conflicts and ignores the rebound action itself', () => {
    expect(findChordConflict('Meta+Tab', 'threadSidebar3')).toBe('Next open thread');
    expect(findChordConflict('Ctrl+Shift+Tab', 'threadSidebar3')).toBe('Previous open thread');
    expect(findChordConflict('Meta+Tab', 'threadCycleForward')).toBeNull();
    expect(findChordConflict('Ctrl+Shift+Tab', 'threadCycleBackward')).toBeNull();
    expect(findChordConflict('Ctrl+Tab', 'threadCycleForward')).toBeNull();
    expect(findChordConflict('Ctrl+7', 'threadSidebar3')).toBe('Sidebar thread 7');
    expect(findChordConflict('Alt+7', 'threadSidebar3')).toBeNull();
    expect(findChordConflict('Ctrl+K', 'threadSidebar3')).toBe('Search threads');
  });
  it('detects shifted digit spellings as the same physical chord', () => {
    const bindings = {...DEFAULT_PREFERENCES.keybindings, threadSidebar1: 'Alt+Shift+2', threadSidebar2: 'Alt+Shift+@'};
    expect(findChordConflict('Alt+Shift+@', 'threadSidebar2', bindings)).toBe('Sidebar thread 1');
    expect(findChordConflict('Alt+Shift+2', 'threadSidebar1', bindings)).toBe('Sidebar thread 2');
    expect(matchesShortcut({key: '@', code: 'Digit2', ctrlKey: false, altKey: true, shiftKey: true, metaKey: false}, bindings.threadSidebar1)).toBe(true);
    expect(matchesShortcut({key: '@', code: 'Digit2', ctrlKey: false, altKey: true, shiftKey: true, metaKey: false}, bindings.threadSidebar2)).toBe(true);
  });
  it('detects alt-only and unmodified chord overlaps (#3502)', () => {
    expect(findChordConflict('Alt+ArrowDown', 'threadSidebar3')).toBe('Next prompt');
    expect(findChordConflict('Alt+ArrowUp', 'threadSidebar3')).toBe('Previous prompt');
    expect(findChordConflict('Alt+ArrowDown', 'search')).toBe('Next prompt');
    expect(findChordConflict('Ctrl+Alt+ArrowDown', 'threadSidebar3')).toBeNull();
    expect(findChordConflict('ArrowDown', 'threadSidebar3')).toBe('Next prompt from history');
    expect(findChordConflict('Shift+Alt+ArrowDown', 'threadSidebar3')).toBeNull();
  });
});

describe('platform thread-switching defaults (#4063 T01)', () => {
  it('returns the input object unchanged on desktop', () => {
    const keybindings = {...DEFAULT_PREFERENCES.keybindings};
    expect(resolveKeybindingsForPlatform(keybindings, true)).toBe(keybindings);
    expect(resolveKeybindingsForPlatform(keybindings, true).threadCycleForward).toBe('Ctrl+Tab');
    expect(resolveKeybindingsForPlatform(keybindings, true).threadSidebar1).toBe('Ctrl+1');
  });
  it('maps exact legacy browser defaults without rewriting unrelated or unread bindings', () => {
    const stored = {...DEFAULT_PREFERENCES.keybindings, search: 'Alt+K'};
    const resolved = resolveKeybindingsForPlatform(stored, false);
    expect(resolved).not.toBe(stored);
    expect(stored.threadCycleForward).toBe('Ctrl+Tab');
    expect(resolved.threadCycleForward).toBe('Alt+Shift+ArrowRight');
    expect(resolved.threadCycleBackward).toBe('Alt+Shift+ArrowLeft');
    for (let slot = 1; slot <= 9; slot += 1) expect(resolved[`threadSidebar${slot}` as keyof typeof resolved]).toBe(`Alt+Shift+${slot}`);
    expect(resolved.threadNextUnread).toBe('Alt+Shift+U');
    expect(resolved.search).toBe('Alt+K');
  });
  it('preserves custom thread-switching overrides in the browser', () => {
    const stored = {...DEFAULT_PREFERENCES.keybindings, threadCycleForward: 'Ctrl+Alt+Tab', threadSidebar2: 'Alt+2'};
    const resolved = resolveKeybindingsForPlatform(stored, false);
    expect(resolved.threadCycleForward).toBe('Ctrl+Alt+Tab');
    expect(resolved.threadSidebar2).toBe('Alt+2');
    expect(resolved.threadCycleBackward).toBe('Alt+Shift+ArrowLeft');
    expect(resolved.threadSidebar1).toBe('Alt+Shift+1');
  });
  it('capitalizes Tab in visual shortcut labels', () => {
    expect(shortcutKeys('Ctrl+Tab', 'other')).toBe('Ctrl+Tab');
    expect(shortcutKeys('Ctrl+Shift+Tab', 'other')).toBe('Ctrl+Shift+Tab');
    expect(shortcutKeys('Ctrl+Tab', 'other')).not.toContain('tab');
    expect(ariaShortcut('Ctrl+Tab')).toBe('Control+Tab');
  });
});

describe('isReservedChord', () => {
  it('rejects every chord the browser keeps for itself', () => {
    for (const chord of RESERVED_CHORDS) expect(isReservedChord(chord), chord).toBe(true);
    for (const chord of ['F5', 'Ctrl+W', 'Ctrl+3', 'Meta+9', 'Ctrl+Tab', 'Alt+ArrowLeft', 'Ctrl+Shift+R']) expect(isReservedChord(chord), chord).toBe(true);
    expect(RESERVED_CHORDS).toContain('Ctrl+1');
    expect(RESERVED_CHORDS).toContain('Meta+9');
  });
  it('normalizes modifier order and case before comparing', () => {
    expect(isReservedChord('Shift+Ctrl+W')).toBe(true);
    expect(isReservedChord('ctrl+w')).toBe(true);
    expect(isReservedChord('META+r')).toBe(true);
  });
  it('keeps deliverable chords bindable', () => {
    for (const chord of ['Ctrl+K', 'Alt+Enter', 'Shift+F5', 'Ctrl+Shift+P', 'Alt+K', 'Ctrl+,']) expect(isReservedChord(chord), chord).toBe(false);
  });
});
