import { SUBSCRIPTION_CONNECTIONS, isConnectionProviderId } from '../../../packages/contracts/connections';
import { PREFERENCE_BINDINGS } from './keyboard-bindings';

export type SettingsSectionId = 'general' | 'appearance' | 'accounts' | 'agent' | 'about';

export interface SettingsInventoryRow { id: string; title: string; section: SettingsSectionId; terms: string; advanced?: boolean }

const CORE_SHORTCUTS: readonly string[] = ['search', 'newThread', 'toggleSidebar', 'toggleRightPanel', 'openSettings', 'stop'];
/** The shortcuts people can change. The rest keep their defaults and are only listed. */
export const EDITABLE_BINDINGS = PREFERENCE_BINDINGS.filter(({ preference }) => CORE_SHORTCUTS.includes(preference));

/** Connections that can be used today; ones without a working sign-in are not listed. */
export const AVAILABLE_CONNECTIONS = SUBSCRIPTION_CONNECTIONS.filter(connection => isConnectionProviderId(connection.id));

// Selective T3 Code presentation adaptation; see third-party/t3code/README.md.
export const SETTINGS_SECTIONS = [['general', 'General'], ['appearance', 'Appearance'], ['accounts', 'Accounts'], ['agent', 'Agent'], ['about', 'About']] as const;

const row = (id: string, title: string, section: SettingsSectionId, terms = '', advanced = false): SettingsInventoryRow => ({ id, title, section, terms, ...(advanced ? { advanced } : {}) });

export const SETTINGS_ROWS: SettingsInventoryRow[] = [
  row('default-model', 'Default model', 'general', 'model refresh catalog'),
  row('send-shortcut', 'Send shortcut', 'general', 'enter ctrl shift message composer'),
  row('composer-spellcheck', 'Check spelling', 'general', 'spelling spellcheck typo dictionary language'),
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
  ...EDITABLE_BINDINGS.map(({ preference, label }) => row(`harness-keybinding-${preference}`, label, 'general', `keyboard shortcut keybinding ${preference}`, true)),
  row('harness-keyboard-reference', 'Other shortcuts', 'general', 'keyboard shortcuts list reference bindings chords', true),

  row('appearance-theme', 'Theme', 'appearance', 'color scheme dark light system'),
  row('appearance-appearanceAccent', 'Accent', 'appearance', 'color palette blue violet cyan orange rose green'),
  row('appearance-density', 'Density', 'appearance', 'compact comfortable touch spacing'),
  row('chat-width', 'Chat width', 'appearance', '680 760 narrow wide full width'),
  row('appearance-motion', 'Motion', 'appearance', 'animation reduced off system', true),
  row('appearance-contrast', 'High contrast', 'appearance', 'contrast accessibility borders standard high', true),
  row('diff-color-scheme', 'Diff colors', 'appearance', 'diff colors red green blue orange colorblind', true),
  row('word-wrap', 'Code line wrap', 'appearance', 'wrap long lines code editor', true),

  row('harness-accounts', 'Accounts', 'accounts', 'subscriptions sign in login providers'),
  ...AVAILABLE_CONNECTIONS.map(connection => row(`provider-${connection.id}`, connection.label, 'accounts', `${connection.id} ${connection.description} account sign in`)),
  row('network-proxy', 'Network proxy', 'accounts', 'proxy https bypass credentials corporate', true),

  row('harness-personal-instructions', 'Personal instructions', 'agent', 'custom instructions rules preferences every project'),
  row('project-overview', 'Folders and files', 'agent', 'granted resources folders files permissions access add resource'),
  row('harness-skills', 'Skills', 'agent', 'skill list enable disable delete proposal approve decline'),
  row('mcp-servers', 'MCP servers', 'agent', 'mcp server tools add connect command url'),
  row('harness-integrations', 'Integrations', 'agent', 'bundled integrations tools enable disable'),
  row('agent-file-protection', 'Protected files', 'agent', 'deny rules secret .env blocked files privacy', true),
  row('harness-runtime', 'Environment variables', 'agent', 'environment variables secret terminal local runtime', true),
  row('hooks-enabled', 'Hooks', 'agent', 'hooks command scripts events automation matcher timeout test', true),
  row('skill-learning-enabled', 'Learn from finished tasks', 'agent', 'learning skills automatic finished tasks', true),
  row('project-model-defaults', 'Project model defaults', 'agent', 'per project model default override', true),

  row('app-version', 'Version and updates', 'about', 'version update check restart'),
  row('archive', 'Archived threads', 'about', 'archived restore recovery threads'),
  row('open-source-notices', 'Open-source notices', 'about', 'licenses third party notices attribution mit'),
  row('settings-transfer', 'Export and import settings', 'about', 'export import backup restore json file transfer', true),
];

export function settingAvailability(item: SettingsInventoryRow): 'Registered' | 'Unavailable' {
  return SETTINGS_ROWS.some(value => value.id === item.id) ? 'Registered' : 'Unavailable';
}
