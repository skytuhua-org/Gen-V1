import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AppearanceSettings } from '../apps/web/src/AppearanceSettings.tsx';
import { SETTINGS_ROWS, SETTINGS_SECTIONS } from '../apps/web/src/Settings.tsx';
import { buildSupportedSettings, searchSettings } from '../apps/web/src/settings-registry.ts';
import { getPreferences } from '../packages/contracts/preferences.ts';

const render = (advancedOpen: boolean) =>
  renderToStaticMarkup(createElement(AppearanceSettings, {
    preferences: getPreferences({}),
    theme: 'dark',
    busy: false,
    save: async () => true,
    advanced: children => createElement('details', null, createElement('summary', null, 'Advanced'), advancedOpen && children),
  }));

const supported = buildSupportedSettings(SETTINGS_ROWS, SETTINGS_SECTIONS);
const search = (query: string, platform: 'browser' | 'desktop' = 'desktop') => searchSettings(query, supported, platform);

describe('simplified settings search and appearance controls', () => {
  it('renders 4 visible appearance rows and 4 rows inside Advanced without Preview/Apply/Cancel', () => {
    const closed = render(false);
    for (const label of ['Theme', 'Accent', 'Density', 'Chat width', 'Advanced']) expect(closed).toContain(label);
    for (const deleted of ['Interface font', 'Composer font', 'UI size', 'Chat size', 'Code size', 'Control radius', 'Motion speed', 'Project colors', 'Preview', 'Apply', 'Cancel']) {
      expect(closed).not.toContain(deleted);
    }
    for (const label of ['Motion', 'High contrast', 'Diff colours', 'Code line wrap']) expect(closed).not.toContain(label);
    const open = render(true);
    for (const label of ['Motion', 'High contrast', 'Diff colours', 'Code line wrap']) expect(open).toContain(label);
    for (const id of ['appearance-theme', 'appearance-appearanceAccent', 'appearance-density', 'chat-width', 'appearance-motion', 'appearance-contrast', 'diff-color-scheme', 'word-wrap']) {
      expect(open).toContain(`data-setting-id="${id}"`);
    }
  });
  it('finds kept appearance and provider rows through search', () => {
    expect(search('theme').map(row => row.id)).toContain('appearance-theme');
    expect(search('high contrast').map(row => row.id)).toContain('appearance-contrast');
    expect(search('diff colours').map(row => row.id)).toContain('diff-color-scheme');
    expect(search('ChatGPT').map(row => row.id)).toContain('provider-openai');
    expect(search('Claude').map(row => row.id)).toContain('provider-claude-code');
    expect(search('accounts').map(row => row.id)).toContain('harness-accounts');
    expect(search('Copilot').map(row => row.id)).toContain('provider-github-copilot');
  });
  it('finds Hooks, Skills, Integrations, and Learn from finished tasks in Agent', () => {
    expect(search('hooks').map(row => row.id)).toContain('hooks-enabled');
    expect(search('skills').map(row => row.id)).toContain('harness-skills');
    expect(search('integrations').map(row => row.id)).toContain('harness-integrations');
    expect(search('learn from finished tasks').map(row => row.id)).toContain('skill-learning-enabled');
  });
  it('returns empty for unknown queries and keeps only 5 section groups', () => {
    expect(search('no-match-9f8c7b6a')).toEqual([]);
    expect(new Set(supported.map(row => row.sectionLabel))).toEqual(new Set(['General', 'Appearance', 'Accounts', 'Agent', 'About']));
  });
});
