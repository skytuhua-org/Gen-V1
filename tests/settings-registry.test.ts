import { describe, expect, it } from 'vitest';
import { searchSettings, buildSupportedSettings, type SupportedSettingRow } from '../apps/web/src/settings-registry';
import { SETTINGS_ROWS, SETTINGS_SECTIONS } from '../apps/web/src/Settings';

const rows = buildSupportedSettings(SETTINGS_ROWS, SETTINGS_SECTIONS);
const ids = (query: string, platform: 'browser' | 'desktop' = 'desktop') => searchSettings(query, rows, platform).map(row => row.id);

describe('settings registry search', () => {
  it('returns no results for an empty or whitespace query', () => {
    expect(searchSettings('', rows, 'desktop')).toEqual([]);
    expect(searchSettings('   ', rows, 'desktop')).toEqual([]);
  });
  it('finds every registered row by its exact label on desktop', () => {
    for (const row of rows) {
      expect(ids(row.title, 'desktop'), `${row.id}: "${row.title}"`).toContain(row.id);
    }
  });
  it('removes archive confirmation from the UI inventory', () => {
    expect(rows.find(row => row.id === 'archive-confirmation')).toBeUndefined();
    expect(ids('Archive confirmation', 'desktop')).toEqual([]);
  });
  it('requires every token to match (AND semantics)', () => {
    expect(ids('diff colors')).toContain('diff-color-scheme');
    expect(ids('diff nonexistenttoken')).toEqual([]);
  });
  it('returns no results for an unknown phrase', () => {
    expect(ids('zzz-not-a-setting')).toEqual([]);
  });
  it('scopes rows by platform', () => {
    const scoped: SupportedSettingRow[] = [
      { id: 'all-row', title: 'Everywhere', section: 'general', terms: '', platform: 'all', sectionLabel: 'General' },
      { id: 'desktop-row', title: 'Native only', section: 'general', terms: '', platform: 'desktop', sectionLabel: 'General' },
      { id: 'browser-row', title: 'Web only', section: 'general', terms: '', platform: 'browser', sectionLabel: 'General' },
    ];
    expect(searchSettings('only', scoped, 'desktop').map(r => r.id)).toEqual(['desktop-row']);
    expect(searchSettings('only', scoped, 'browser').map(r => r.id)).toEqual(['browser-row']);
    expect(searchSettings('everywhere', scoped, 'browser').map(r => r.id)).toEqual(['all-row']);
  });
  it('keeps Start at sign-in and Keep the PC awake desktop-only', () => {
    expect(ids('Keep the PC awake', 'desktop')).toContain('keep-awake-tasks');
    expect(ids('Keep the PC awake', 'browser')).toEqual([]);
    expect(ids('Start at sign-in', 'desktop')).toContain('start-at-sign-in');
    expect(ids('Start at sign-in', 'browser')).toEqual([]);
  });
  it('gives every supported row a section and platform', () => {
    for (const row of rows) {
      expect(row.sectionLabel).toBeTruthy();
      expect(['all', 'desktop', 'browser']).toContain(row.platform);
    }
  });
});
