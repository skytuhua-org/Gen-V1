import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AppearanceSettings } from '../apps/web/src/AppearanceSettings.tsx';
import { SETTINGS_ROWS, SETTINGS_SECTIONS } from '../apps/web/src/Settings.tsx';
import { buildSupportedSettings, searchSettings } from '../apps/web/src/settings-registry.ts';
import { getPreferences } from '../packages/contracts/preferences.ts';

const render = () =>
  renderToStaticMarkup(createElement(AppearanceSettings, {
    preferences: getPreferences({}),
    theme: 'dark',
    busy: false,
    save: async () => true,
  }));

const supported = buildSupportedSettings(SETTINGS_ROWS, SETTINGS_SECTIONS);
const search = (query: string, platform: 'browser' | 'desktop' = 'desktop') => searchSettings(query, supported, platform);

describe('rebuilt settings search and appearance controls', () => {
  it('renders all 7 appearance rows directly without an Advanced fold or Preview/Apply/Cancel', () => {
    const html = render();
    for (const label of ['Theme', 'Accent', 'Density', 'Motion', 'High contrast', 'Diff colors', 'Code line wrap']) {
      expect(html).toContain(label);
    }
    for (const deleted of ['Advanced', 'Interface font', 'Composer font', 'UI size', 'Chat size', 'Code size', 'Control radius', 'Motion speed', 'Project colors', 'Preview', 'Apply', 'Cancel']) {
      expect(html).not.toContain(deleted);
    }
    for (const id of ['appearance-theme', 'appearance-appearanceAccent', 'appearance-density', 'appearance-motion', 'appearance-contrast', 'diff-color-scheme', 'word-wrap']) {
      expect(html).toContain(`data-setting-id="${id}"`);
    }
  });
  it('finds kept appearance and provider rows through search', () => {
    expect(search('theme').map(row => row.id)).toContain('appearance-theme');
    expect(search('high contrast').map(row => row.id)).toContain('appearance-contrast');
    expect(search('diff colors').map(row => row.id)).toContain('diff-color-scheme');
    expect(search('ChatGPT').map(row => row.id)).toContain('provider-openai');
    expect(search('Claude').map(row => row.id)).toContain('provider-claude-code');
    expect(search('accounts').map(row => row.id)).toContain('harness-accounts');
    expect(search('Copilot').map(row => row.id)).toContain('provider-github-copilot');
    expect(search('sign out').map(row => row.id)).toContain('harness-accounts');
  });
  it('finds Hooks, Skills, Integrations, and Learn from finished tasks in their grouped pages', () => {
    expect(search('hooks').map(row => row.id)).toContain('hooks-enabled');
    expect(search('skills').map(row => row.id)).toContain('harness-skills');
    expect(search('integrations').map(row => row.id)).toContain('harness-integrations');
    expect(search('learn from finished tasks').map(row => row.id)).toContain('skill-learning-enabled');
  });
  it('returns empty for unknown queries and exposes all 12 grouped pages', () => {
    expect(search('no-match-9f8c7b6a')).toEqual([]);
    expect(new Set(supported.map(row => row.sectionLabel))).toEqual(new Set(SETTINGS_SECTIONS.map(([, label]) => label)));
  });
});
