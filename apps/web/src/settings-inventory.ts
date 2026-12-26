import { SUBSCRIPTION_CONNECTIONS } from '../../../packages/contracts/connections';
import { PREFERENCE_BINDINGS } from './keyboard-bindings';

export type SettingsSectionId = 'general' | 'appearance' | 'accounts' | 'agent' | 'about';

export interface SettingsInventoryRow {
  id: string;
  title: string;
  section: SettingsSectionId;
  terms: string;
  targetId?: string;
  searchOnly?: boolean;
  focusLabel?: string;
  advanced?: boolean;
}

export const CORE_SHORTCUT_ACTIONS = [
  'search',
  'newThread',
  'toggleSidebar',
  'toggleRightPanel',
  'openSettings',
  'stop',
] as const;

export const CORE_PREFERENCE_BINDINGS = PREFERENCE_BINDINGS.filter(binding =>
  (CORE_SHORTCUT_ACTIONS as readonly string[]).includes(binding.preference),
);

export const SETTINGS_SECTIONS = [
  ['general', 'General'],
  ['appearance', 'Appearance'],
  ['accounts', 'Accounts'],
  ['agent', 'Agent'],
  ['about', 'About'],
] as const;

const row = (
  id: string,
  title: string,
  section: SettingsSectionId,
  terms = '',
  advanced = false,
): SettingsInventoryRow => ({ id, title, section, terms, ...(advanced ? { advanced: true } : {}) });

const nestedRow = (
  id: string,
  title: string,
  section: SettingsSectionId,
  terms: string,
  targetId: string,
  advanced = false,
  focusLabel = title,
): SettingsInventoryRow => ({ id, title, section, terms, targetId, searchOnly: true, focusLabel, ...(advanced ? { advanced: true } : {}) });

export const SETTINGS_ROWS: SettingsInventoryRow[] = [
  // General (4 visible + Advanced)
  row('default-model', 'Default model', 'general', 'model refresh catalog'),
  row('send-shortcut', 'Send shortcut', 'general', 'enter ctrl shift message composer'),
  row('composer-spellcheck', 'Check spelling', 'general', 'spelling spellcheck typo dictionary'),
  row('thread-notifications', 'Task notifications', 'general', 'alerts sound popup desktop'),
  row('start-at-sign-in', 'Start at sign-in', 'general', 'startup login boot launch tray hidden windows', true),
  row('keep-awake-tasks', 'Keep the PC awake', 'general', 'power sleep awake battery tasks windows', true),
  row('time-format', 'Time format', 'general', 'clock 12 hour 24 hour timestamp system', true),
  row('archive-confirmation', 'Archive confirmation', 'general', 'confirm ask before archiving', true),
  row('in-app-notifications', 'In-app notifications', 'general', 'notices alerts other tasks', true),
  row('notification-volume', 'Sound', 'general', 'sound volume notification preview chime', true),
  row('notification-preview', 'Preview privacy', 'general', 'notification preview privacy title message private', true),
  row('notification-quiet-hours', 'Quiet hours', 'general', 'quiet hours start end mute suppress sound popup', true),
  row('spellcheck-language', 'Spelling language', 'general', 'spelling language dictionary', true),
  ...CORE_PREFERENCE_BINDINGS.map(({ preference, label }) =>
    row(`harness-keybinding-${preference}`, label, 'general', `keyboard shortcut keybinding ${preference}`, true),
  ),
  row('harness-keyboard-reference', 'Other shortcuts', 'general', 'keyboard shortcuts list reference bindings chords', true),

  // Appearance (4 visible + 4 Advanced)
  row('appearance-theme', 'Theme', 'appearance', 'color scheme dark light system'),
  row('appearance-appearanceAccent', 'Accent', 'appearance', 'color palette blue violet cyan orange rose green'),
  row('appearance-density', 'Density', 'appearance', 'compact comfortable touch spacing'),
  row('chat-width', 'Chat width', 'appearance', '680 760 narrow wide full width'),
  row('appearance-motion', 'Motion', 'appearance', 'animation reduced off system', true),
  row('appearance-contrast', 'High contrast', 'appearance', 'contrast accessibility borders standard high', true),
  row('diff-color-scheme', 'Diff colours', 'appearance', 'diff colors red green blue orange colorblind', true),
  row('word-wrap', 'Code line wrap', 'appearance', 'wrap long lines code editor', true),

  // Accounts (connections + 1 Advanced)
  row('harness-accounts', 'Accounts', 'accounts', 'subscriptions sign in login providers'),
  ...SUBSCRIPTION_CONNECTIONS.map(connection =>
    nestedRow(`provider-${connection.id}`, connection.label, 'accounts', `${connection.id} ${connection.description} account sign in`, `provider-${connection.id}`),
  ),
  row('network-proxy', 'Network proxy', 'accounts', 'proxy https bypass credentials corporate', true),

  // Agent (4 visible + 5 Advanced)
  row('harness-personal-instructions', 'Personal instructions', 'agent', 'custom instructions rules preferences every project'),
  row('project-overview', 'Granted folders and files', 'agent', 'granted resources folders files permissions access add resource'),
  row('harness-skills', 'Skills', 'agent', 'skill list enable disable delete proposal approve decline'),
  row('harness-integrations', 'Integrations', 'agent', 'bundled integrations tools enable disable'),
  row('agent-file-protection', 'Protected files', 'agent', 'deny rules secret .env blocked files privacy', true),
  row('harness-runtime', 'Environment variables', 'agent', 'environment variables secret terminal local runtime', true),
  row('hooks-enabled', 'Hooks', 'agent', 'hooks command scripts events automation matcher timeout test', true),
  row('skill-learning-enabled', 'Learn from finished tasks', 'agent', 'learning skills automatic finished tasks', true),
  row('project-model-defaults', 'Project model defaults', 'agent', 'per project model default override', true),

  // About (3 visible + 1 Advanced)
  row('app-version', 'Version and updates', 'about', 'version update check restart'),
  row('archive', 'Archived threads', 'about', 'archived restore recovery threads'),
  row('open-source-notices', 'Open-source notices', 'about', 'licenses third party notices attribution mit'),
  row('settings-transfer', 'Export and import settings', 'about', 'export import backup restore json file transfer', true),
];

export function settingAvailability(item: SettingsInventoryRow): 'Registered' | 'Unavailable' {
  return SETTINGS_ROWS.some(value => value.id === item.id) ? 'Registered' : 'Unavailable';
}
