import type { SettingsInventoryRow } from './settings-inventory';

type SettingPlatform = 'all' | 'desktop' | 'browser';

export interface SupportedSettingRow extends SettingsInventoryRow {
  group: string;
  targetId: string;
  platform: SettingPlatform;
  sectionLabel: string;
}

export const GROUPS: Record<string, string> = {
  general: 'General',
  appearance: 'Appearance',
  accounts: 'Accounts',
  agent: 'Agent',
  about: 'About',
};

const PLATFORM_OVERRIDES: Record<string, SettingPlatform> = {
  'start-at-sign-in': 'desktop',
  'keep-awake-tasks': 'desktop',
};

export function buildSupportedSettings(
  rows: readonly SettingsInventoryRow[],
  sections: readonly (readonly [string, string])[],
): SupportedSettingRow[] {
  const labels = Object.fromEntries(sections);
  return rows.map(row => ({
    ...row,
    group: GROUPS[row.section] ?? labels[row.section] ?? row.section,
    targetId: row.targetId ?? row.id,
    platform: PLATFORM_OVERRIDES[row.id] ?? 'all',
    sectionLabel: labels[row.section] ?? row.section,
  }));
}

/** Matches every whitespace-separated token against title, terms, section label, or group. */
export function searchSettings(
  query: string,
  rows: readonly SupportedSettingRow[],
  platform: 'browser' | 'desktop',
): SupportedSettingRow[] {
  const tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  return rows.filter(
    row =>
      (row.platform === 'all' || row.platform === platform)
      && tokens.every(token => `${row.title} ${row.terms} ${row.sectionLabel} ${row.group}`.toLowerCase().includes(token)),
  );
}
