import type { UiPreferences } from '../../../packages/contracts/preferences.ts';

const LABELS: Record<string, string> = {
  theme: 'Theme',
  appearanceAccent: 'Accent',
  density: 'Density',
  chatWidth: 'Chat width',
  motion: 'Motion',
  contrast: 'High contrast',
  diffColors: 'Diff colours',
  wordWrap: 'Code line wrap',
  sendShortcut: 'Send shortcut',
  composerSpellcheck: 'Check spelling',
  spellcheckLanguage: 'Spelling language',
  timeFormat: 'Time format',
  archiveConfirmation: 'Archive confirmation',
  keepAwakeTasks: 'Keep the PC awake',
  threadNotifications: 'Task notifications',
  inAppNotifications: 'In-app notifications',
  notificationVolume: 'Sound',
  notificationPreview: 'Preview privacy',
  notificationQuietHours: 'Quiet hours',
  personalInstructionsEnabled: 'Personal instructions',
  'keybindings.search': 'Search threads shortcut',
  'keybindings.newThread': 'New thread shortcut',
  'keybindings.toggleSidebar': 'Toggle sidebar shortcut',
  'keybindings.toggleRightPanel': 'Toggle side panel shortcut',
  'keybindings.openSettings': 'Open settings shortcut',
  'keybindings.stop': 'Stop active run shortcut',
};

const OPTION_LABELS: Record<string, Record<string, string>> = {
  theme: { light: 'Light', dark: 'Dark', system: 'System' },
  density: { compact: 'Compact', comfortable: 'Comfortable', touch: 'Touch' },
  chatWidth: { comfortable: 'Narrow (680 px)', wide: 'Wide (760 px)', full: 'Full width' },
  contrast: { normal: 'Standard', high: 'High' },
  motion: { system: 'System', reduced: 'Reduced', off: 'Off' },
  timeFormat: { system: 'System', '12h': '12 hour', '24h': '24 hour' },
  sendShortcut: { enter: 'Enter', 'mod-enter-multiline': 'Ctrl / ⌘ Enter (multiline)', 'mod-enter': 'Ctrl / ⌘ Enter' },
  diffColors: { 'red-green': 'Red and green', 'blue-orange': 'Blue and orange' },
  threadNotifications: { off: 'Off', notifications: 'Popups', sound: 'Sound', both: 'Popups and sound' },
  notificationPreview: { title: 'Title only', full: 'Message preview', private: 'Private' },
  appearanceAccent: { blue: 'Blue', violet: 'Violet', cyan: 'Cyan', orange: 'Orange', rose: 'Rose', green: 'Green' },
};
const TITLE_CASE: Record<string, string> = { on: 'On', off: 'Off', both: 'Both', system: 'System' };

export function settingLabel(key: string): string {
  return LABELS[key] ?? key.split('.').pop()!.replaceAll(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, first => first.toUpperCase());
}

export function isColorValue(key: string, value: unknown): value is string {
  return (key === 'customAccent' || key === 'projectColor') && typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function formatSettingValue(key: string, value: unknown): string {
  if (key === 'customAccent' && value === null) return 'Default';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (typeof value === 'number') {
    if (key === 'notificationVolume') return `${Math.round(value * 100)}%`;
    return String(value);
  }
  if (typeof value === 'string') return OPTION_LABELS[key]?.[value] ?? TITLE_CASE[value] ?? value;
  if (value && typeof value === 'object' && 'enabled' in value && 'start' in value) {
    const hours = value as UiPreferences['notificationQuietHours'];
    return `${hours.start}–${hours.end}, ${hours.enabled ? 'on' : 'off'}`;
  }
  return String(value);
}
