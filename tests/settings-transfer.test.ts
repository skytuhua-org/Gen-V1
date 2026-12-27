import { describe, expect, it } from 'vitest';
import { preferencesSchema, DEFAULT_PREFERENCES, getPreferences, mergePreferences, type UiPreferences } from '../packages/contracts/preferences.ts';
import { SETTINGS_FILE_LIMIT, PORTABLE_PREFERENCE_KEYS, EXCLUDED_PREFERENCE_KEYS, buildSettingsFile, parseSettingsFile, diffSettings, patchFromChanges } from '../packages/contracts/settings-transfer.ts';

const schemaKeys = Object.keys(preferencesSchema.shape);
const file = (preferences: Partial<UiPreferences>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: 'gen.settings', version: 1, exportedAt: '2026-11-22T00:00:00.000Z', theme: 'dark', preferences, ...extra });

describe('key classification', () => {
  it('PORTABLE ∪ EXCLUDED covers every schema key exactly once', () => {
    expect(new Set(PORTABLE_PREFERENCE_KEYS).size).toBe(PORTABLE_PREFERENCE_KEYS.length);
    expect([...PORTABLE_PREFERENCE_KEYS, ...EXCLUDED_PREFERENCE_KEYS].sort()).toEqual([...schemaKeys].sort());
  });
});

describe('buildSettingsFile', () => {
  it('emits only portable keys and the 6 core keybindings, ends with newline, stays small', () => {
    const prefs = { ...DEFAULT_PREFERENCES, browserStartUrl: 'https://x.example', backgroundImage: 'x'.repeat(100), backgroundStyle: 'image' as const, projectColors: { p1: '#4F6EFF' }, learningEnabled: false };
    const text = buildSettingsFile({ theme: 'dark', preferences: prefs, now: new Date('2026-11-22T00:00:00Z'), appVersion: '0.6.5' });
    expect(text.endsWith('\n')).toBe(true);
    expect(text.length).toBeLessThan(8192);
    const parsed = JSON.parse(text);
    expect(parsed.format).toBe('gen.settings');
    expect(parsed.version).toBe(1);
    expect(parsed.theme).toBe('dark');
    expect(Object.keys(parsed.preferences).sort()).toEqual([...PORTABLE_PREFERENCE_KEYS].sort());
    expect(parsed.preferences).not.toHaveProperty('browserStartUrl');
    expect(parsed.preferences).not.toHaveProperty('backgroundStyle');
    expect(Object.keys(parsed.preferences.keybindings).sort()).toEqual(['newThread', 'openSettings', 'search', 'stop', 'toggleRightPanel', 'toggleSidebar']);
  });
  it('drops unknown stored fields', () => {
    const prefs = getPreferences({ preferences: { zzz: 1 } as never });
    const parsed = JSON.parse(buildSettingsFile({ theme: 'dark', preferences: prefs, now: new Date() }));
    expect(parsed.preferences).not.toHaveProperty('zzz');
  });
});

describe('parseSettingsFile errors', () => {
  it('rejects oversize, unreadable, wrong format, bad versions', () => {
    expect(parseSettingsFile(' '.repeat(SETTINGS_FILE_LIMIT + 1))).toEqual({ ok: false, error: 'too-large' });
    expect(parseSettingsFile('{')).toEqual({ ok: false, error: 'unreadable' });
    for (const bad of ['[]', 'null', '{}', file({}, { format: 'other' }), file({}, { version: '1' }), file({}, { version: 0 }), file({}, { version: -1 })]) {
      expect(parseSettingsFile(bad)).toEqual({ ok: false, error: 'not-settings-file' });
    }
    expect(parseSettingsFile(file({}, { version: 2 }))).toEqual({ ok: false, error: 'newer-version' });
  });
});

describe('parseSettingsFile issues and old settings file import', () => {
  it('imports an old settings file containing every deleted key and old keybinding while keeping valid settings', () => {
    const oldPrefs = {
      density: 'compact' as const,
      appearanceAccent: 'violet' as const,
      contrast: 'high' as const,
      diffColors: 'blue-orange' as const,
      notificationPreview: 'private' as const,
      sendShortcut: 'mod-enter' as const,
      uiFontSize: 16,
      chatFontSize: 18,
      codeFontSize: 15,
      controlRadius: 10 as const,
      customAccent: '#2468AC',
      backgroundStyle: 'image' as const,
      backgroundOpacity: 0.4,
      interfaceFont: 'Georgia' as const,
      promptFont: 'Arial' as const,
      codeFont: 'Consolas' as const,
      motionSpeed: 1.25 as const,
      motionDuration: 180,
      panelAnimations: false,
      composerPredictions: true,
      pasteCollapse: '20' as const,
      showComposerContext: false,
      showThreadDetails: false,
      imageGeneration: false,
      secretScan: false,
      quickAskEnabled: true,
      keepAwakeSchedules: true,
      projectGrouping: false,
      projectOrder: 'manual' as const,
      showWorkingSection: false,
      deleteConfirmation: false,
      unpinConfirmation: true,
      diffLayout: 'stacked' as const,
      hideWhitespace: true,
      diffDefaultExpanded: false,
      showUsageFooter: false,
      keybindings: {
        search: 'Ctrl+Alt+K',
        filesGoToLine: 'Ctrl+L',
        quickAsk: 'Alt+Space',
      },
    };
    const result = parseSettingsFile(file(oldPrefs as never, { theme: 'light' }));
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error('parse failed');
    expect(result.theme).toBe('light');
    expect(result.patch).toMatchObject({
      density: 'compact',
      appearanceAccent: 'violet',
      contrast: 'high',
      diffColors: 'blue-orange',
      notificationPreview: 'private',
      sendShortcut: 'mod-enter',
      keybindings: { search: 'Ctrl+Alt+K' },
    });
    expect(result.issues).toEqual(expect.arrayContaining([
      { key: 'composerPredictions', reason: 'not-portable' },
      { key: 'uiFontSize', reason: 'not-portable' },
      { key: 'backgroundStyle', reason: 'not-portable' },
      { key: 'showWorkingSection', reason: 'not-portable' },
      { key: 'keybindings.filesGoToLine', reason: 'not-portable' },
      { key: 'keybindings.quickAsk', reason: 'not-portable' },
    ]));
  });
  it('reports not-portable, unknown, invalid, and keybinding member issues', () => {
    const result = parseSettingsFile(file({ projectColors: { p: '#4F6EFF' }, zzz: 1, notificationVolume: 99, keybindings: { foo: 'x', search: 'bad'.repeat(30) } } as never));
    if (!result.ok) throw Error('parse failed');
    expect(result.issues).toContainEqual({ key: 'projectColors', reason: 'not-portable' });
    expect(result.issues).toContainEqual({ key: 'zzz', reason: 'unknown' });
    expect(result.issues).toContainEqual({ key: 'notificationVolume', reason: 'invalid' });
    expect(result.issues).toContainEqual({ key: 'keybindings.foo', reason: 'unknown' });
    expect(result.issues).toContainEqual({ key: 'keybindings.search', reason: 'invalid' });
  });
  it('rejects an invalid theme', () => {
    const result = parseSettingsFile(file({}, { theme: 'blue' }));
    if (!result.ok) throw Error('parse failed');
    expect(result.issues).toContainEqual({ key: 'theme', reason: 'invalid' });
    expect(result.theme).toBeUndefined();
  });
  it('flags colliding imported chords and still keeps clean members', () => {
    const result = parseSettingsFile(file({ keybindings: { search: 'Ctrl+K', newThread: 'ctrl+k', stop: 'Escape' } } as never));
    if (!result.ok) throw Error('parse failed');
    expect(result.issues).toContainEqual({ key: 'keybindings.search', reason: 'conflict', conflictWith: 'newThread' });
    expect(result.issues).toContainEqual({ key: 'keybindings.newThread', reason: 'conflict', conflictWith: 'search' });
    expect(result.patch.keybindings).toEqual({ stop: 'Escape' });
  });
  it('yields an unknown issue for prototype keys without pollution', () => {
    const result = parseSettingsFile('{"format":"gen.settings","version":1,"preferences":{"__proto__":{"x":1}}}');
    if (!result.ok) throw Error('parse failed');
    expect(result.issues).toContainEqual({ key: '__proto__', reason: 'unknown' });
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

describe('round trip and diff', () => {
  it('ignores an imported shortcut that collides with an unchanged current binding', () => {
    const parsed = parseSettingsFile(file({ density: 'touch', keybindings: { newThread: 'ctrl+k' } } as never));
    if (!parsed.ok) throw Error('parse failed');
    const diff = diffSettings({ theme: 'dark', preferences: DEFAULT_PREFERENCES }, parsed);
    expect(diff.changes.map(change => change.key)).toEqual(['density']);
    expect(diff.issues).toContainEqual({ key: 'keybindings.newThread', reason: 'conflict', conflictWith: 'search' });
    expect(mergePreferences(DEFAULT_PREFERENCES, patchFromChanges(diff.changes, 'after').preferences).keybindings).toEqual(DEFAULT_PREFERENCES.keybindings);
  });
  it('allows a complete shortcut swap without treating vacated chords as conflicts', () => {
    const parsed = parseSettingsFile(file({ keybindings: { search: DEFAULT_PREFERENCES.keybindings.newThread, newThread: DEFAULT_PREFERENCES.keybindings.search } } as never));
    if (!parsed.ok) throw Error('parse failed');
    const diff = diffSettings({ theme: 'dark', preferences: DEFAULT_PREFERENCES }, parsed);
    expect(diff.changes.map(change => change.key)).toEqual(['keybindings.search', 'keybindings.newThread']);
    expect(diff.issues).toEqual([]);
  });
  it('rechecks collisions when rejecting one import restores its current chord', () => {
    const parsed = parseSettingsFile(file({ wordWrap: false, keybindings: { search: DEFAULT_PREFERENCES.keybindings.newThread, newThread: DEFAULT_PREFERENCES.keybindings.stop } } as never));
    if (!parsed.ok) throw Error('parse failed');
    const diff = diffSettings({ theme: 'dark', preferences: DEFAULT_PREFERENCES }, parsed);
    expect(diff.changes.map(change => change.key)).toEqual(['wordWrap']);
    expect(diff.issues).toEqual(expect.arrayContaining([
      { key: 'keybindings.newThread', reason: 'conflict', conflictWith: 'stop' },
      { key: 'keybindings.search', reason: 'conflict', conflictWith: 'newThread' },
    ]));
    expect(diff.issues).toHaveLength(2);
  });
  it('build → parse → diff reproduces every changed portable key', () => {
    const source = { ...DEFAULT_PREFERENCES, density: 'touch' as const, wordWrap: false, contrast: 'high' as const, diffColors: 'blue-orange' as const, notificationPreview: 'private' as const, keybindings: { ...DEFAULT_PREFERENCES.keybindings, search: 'Ctrl+Alt+K' } };
    const text = buildSettingsFile({ theme: 'light', preferences: source, now: new Date('2026-11-22T00:00:00Z') });
    const parsed = parseSettingsFile(text);
    if (!parsed.ok) throw Error('parse failed');
    const { changes } = diffSettings({ theme: 'dark', preferences: DEFAULT_PREFERENCES }, parsed);
    expect(changes.map(change => change.key)).toEqual(expect.arrayContaining(['theme', 'density', 'wordWrap', 'contrast', 'diffColors', 'notificationPreview', 'keybindings.search']));
    const patch = patchFromChanges(changes, 'after');
    const merged = mergePreferences(DEFAULT_PREFERENCES, patch.preferences);
    for (const key of PORTABLE_PREFERENCE_KEYS) expect(merged[key]).toEqual(source[key]);
    expect(patch.theme).toBe('light');
  });
  it('counts unchanged entries', () => {
    const parsed = parseSettingsFile(file({ density: 'compact', wordWrap: true }));
    if (!parsed.ok) throw Error('parse failed');
    expect(diffSettings({ theme: 'dark', preferences: DEFAULT_PREFERENCES }, parsed).unchanged).toBe(3);
  });
});
