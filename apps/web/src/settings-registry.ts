import type {SettingsInventoryRow} from './settings-inventory';

type SettingPlatform = 'all' | 'desktop' | 'browser';
/** A supported setting with the metadata needed to search it and navigate to a real target. */
export interface SupportedSettingRow extends SettingsInventoryRow {
 platform: SettingPlatform;
 sectionLabel: string;
}

// Rows whose effect only exists on one platform; everything else is cross-platform.
const PLATFORM_OVERRIDES: Record<string, SettingPlatform> = Object.fromEntries(['start-at-sign-in', 'keep-awake-tasks', 'thread-notifications', 'in-app-notifications', 'notification-volume', 'notification-preview', 'notification-quiet-hours'].map(id => [id, 'desktop']));

export function buildSupportedSettings(rows: readonly SettingsInventoryRow[], sections: readonly (readonly [string, string])[]): SupportedSettingRow[] {
 const labels = Object.fromEntries(sections);
 return rows.map(row => ({
  ...row,
  platform: PLATFORM_OVERRIDES[row.id] ?? 'all',
  sectionLabel: labels[row.section] ?? row.section,
 }));
}

/** One token rule for the index, the result count and the rendered targets: every token must
 * match the title, terms or section label, and the row must be available on the platform. */
export function searchSettings(query: string, rows: readonly SupportedSettingRow[], platform: 'browser' | 'desktop'): SupportedSettingRow[] {
 const tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
 if (!tokens.length) return [];
 return rows.filter(row => (row.platform === 'all' || row.platform === platform)
  && tokens.every(token => `${row.title} ${row.terms} ${row.sectionLabel}`.toLowerCase().includes(token)));
}
