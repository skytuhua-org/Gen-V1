import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Settings, SETTINGS_ROWS, SETTINGS_SECTIONS, settingAvailability } from '../apps/web/src/Settings';
import { getPreferences, mergePreferences } from '../packages/contracts/preferences';
import type { Snapshot } from '../packages/contracts';

const snapshot = {
  seq: 0,
  threads: [],
  archivedThreads: [],
  messages: [],
  artifacts: [],
  data: [],
  resources: [],
  operations: [],
  settings: { theme: 'dark', modelId: null },
} as unknown as Snapshot;

describe('grouped settings contract', () => {
  it('exposes the 12 grouped pages with unique registered rows and no Archive confirmation row', () => {
    expect(SETTINGS_SECTIONS.map(([, label]) => label)).toEqual([
      'General',
      'Appearance',
      'Chat',
      'Keyboard shortcuts',
      'Providers',
      'Tools',
      'Instructions and hooks',
      'Projects and files',
      'Protected files',
      'Environment variables',
      'Archived threads',
      'About',
    ]);
    expect(SETTINGS_ROWS.every(row => settingAvailability(row) !== 'Unavailable')).toBe(true);
    expect(SETTINGS_ROWS.some(row => row.id === 'archive-confirmation')).toBe(false);
    expect(new Set(SETTINGS_ROWS.map(row => row.id)).size).toBe(SETTINGS_ROWS.length);
    for (const [section] of SETTINGS_SECTIONS) expect(SETTINGS_ROWS.some(row => row.section === section)).toBe(true);
  });
  it('leaves modal ownership to the parent and removes icon tiles and jargon', () => {
    const html = renderToStaticMarkup(createElement(Settings, {
      snapshot,
      modelError: '',
      refresh: async () => {},
      loadModels: async () => {},
      close: () => {},
      addResource: () => {},
    }));
    expect(html).not.toContain('<dialog');
    expect(html).not.toContain('settings-heading-icon');
    expect(html).not.toContain('host doc');
    expect(html).not.toContain('Hermes');
    expect(html).not.toContain('curator');
    expect(html).not.toContain('settings-advanced');
    expect(html).toContain('Settings sections');
  });
  it('keeps Learn from finished tasks as one switch that is off limits when unsupported', () => {
    const render = (supported: boolean) => renderToStaticMarkup(createElement(Settings, { snapshot: { ...snapshot, learning: { supported, status: 'idle', lastReview: null } } as unknown as Snapshot, modelError: '', refresh: async () => {}, loadModels: async () => {}, close: () => {}, addResource: () => {}, initialSection: 'skills' })).match(/<button[^>]*aria-label="Learn from finished tasks"[^>]*>/)![0];
    expect(render(true)).not.toContain('disabled=""');
    expect(render(false)).toContain('disabled=""');
  });
  it('maps legacy section ids to the right new pages', () => {
    const html = (initialSection: string) => renderToStaticMarkup(createElement(Settings, { snapshot, initialSection, modelError: '', refresh: async () => {}, loadModels: async () => {}, close: () => {}, addResource: () => {} }));
    expect(html('accounts')).toContain('data-setting-id="harness-accounts"');
    expect(html('connections')).toContain('data-setting-id="network-proxy"');
    expect(html('keybindings')).toContain('data-setting-id="harness-keybinding-search"');
    expect(html('hooks')).toContain('data-setting-id="hooks-enabled"');
    expect(html('diffs')).toContain('data-setting-id="diff-color-scheme"');
    expect(html('archived')).toContain('data-setting-id="archive"');
  });
  it('loads an old profile with every deleted preference key set and leaves saved values untouched', () => {
    const oldProfile = {
      uiFontSize: 16,
      chatFontSize: 18,
      codeFontSize: 15,
      controlRadius: 10 as const,
      customAccent: '#2468AC',
      motionSpeed: 1.25 as const,
      browserStartUrl: 'https://example.com/start',
      fontSize: 17,
      interfaceFont: 'Georgia' as const,
      promptFont: 'Arial' as const,
      codeFont: 'Consolas' as const,
      panelAnimations: false,
      motionDuration: 180,
      composerPredictions: true,
      imageGeneration: false,
      pasteCollapse: '20' as const,
      projectGrouping: false,
      projectOrder: 'manual' as const,
      showWorkingSection: false,
      deleteConfirmation: false,
      unpinConfirmation: true,
      backgroundStyle: 'graphite' as const,
      backgroundImage: null,
      backgroundOpacity: 0.4,
      diffLayout: 'stacked' as const,
      hideWhitespace: true,
      diffDefaultExpanded: false,
      showThreadDetails: false,
      showComposerContext: false,
      showUsageFooter: false,
      learningApproval: true,
      learningInterval: 25,
      skillCurator: false,
      secretScan: false,
      quickAskEnabled: true,
      keepAwakeSchedules: true,
      projectColors: { '["local","project-a"]': '#4F6EFF' },
      futureLane: { keep: true },
      keybindings: { quickAsk: 'Ctrl+Alt+Space', filesGoToLine: 'Ctrl+L', threadCycleForward: 'Ctrl+Alt+Tab', threadCycleBackward: 'Ctrl+Alt+Shift+Tab', threadSidebar1: 'Ctrl+Alt+1', threadNextUnread: 'Alt+U' },
    };
    const loaded = getPreferences({ preferences: oldProfile });
    expect(loaded).toMatchObject(oldProfile);
    const updated = mergePreferences(loaded, { density: 'compact' });
    expect(updated).toMatchObject({ ...oldProfile, density: 'compact' });
  });
  it('keeps rejecting invalid writes', () => {
    for (const patch of [{ composerPredictions: true }, { uiFontSize: 4 }, { customAccent: 'url(https://bad)' }, { controlRadius: 100 }, { inventedNewSetting: true }]) {
      expect(() => mergePreferences(getPreferences({}), patch)).toThrow();
    }
  });
});
