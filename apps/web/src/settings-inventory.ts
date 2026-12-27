import { SUBSCRIPTION_CONNECTIONS, isConnectionProviderId } from '../../../packages/contracts/connections';
import { PREFERENCE_BINDINGS } from './keyboard-bindings';

export type SettingsSectionId =
  | 'general'
  | 'appearance'
  | 'chat'
  | 'keyboard-shortcuts'
  | 'providers'
  | 'tools'
  | 'instructions'
  | 'projects'
  | 'protected-files'
  | 'environment'
  | 'archived'
  | 'about';

export interface SettingsInventoryRow {
  id: string;
  title: string;
  section: SettingsSectionId;
  terms: string;
}

export interface SettingsNavGroup {
  id: string;
  heading: string;
  headingHidden?: boolean;
  sections: readonly SettingsSectionId[];
}

const CORE_SHORTCUTS: readonly string[] = [
  'search',
  'newThread',
  'toggleSidebar',
  'toggleRightPanel',
  'openSettings',
  'stop',
];

/** The shortcuts people can change. The rest keep their defaults and are only listed. */
export const EDITABLE_BINDINGS = PREFERENCE_BINDINGS.filter(({ preference }) =>
  CORE_SHORTCUTS.includes(preference),
);

/** Connections that can be used today; ones without a working sign-in are not listed. */
export const AVAILABLE_CONNECTIONS = SUBSCRIPTION_CONNECTIONS.filter(connection =>
  isConnectionProviderId(connection.id),
);

// Section structure adapted from T3 Code (MIT); see third-party/t3code/README.md.
export const SETTINGS_SECTIONS = [
  ['general', 'General'],
  ['appearance', 'Appearance'],
  ['chat', 'Chat'],
  ['keyboard-shortcuts', 'Keyboard shortcuts'],
  ['providers', 'Providers'],
  ['tools', 'Tools'],
  ['instructions', 'Instructions and hooks'],
  ['projects', 'Projects and files'],
  ['protected-files', 'Protected files'],
  ['environment', 'Environment variables'],
  ['archived', 'Archived threads'],
  ['about', 'About'],
] as const satisfies readonly (readonly [SettingsSectionId, string])[];

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  { id: 'main', heading: 'Settings', headingHidden: true, sections: ['general', 'appearance', 'chat', 'keyboard-shortcuts'] },
  { id: 'agents', heading: 'Agents', sections: ['providers', 'tools', 'instructions'] },
  { id: 'code', heading: 'Code', sections: ['projects', 'protected-files', 'environment'] },
  { id: 'more', heading: 'More', headingHidden: true, sections: ['archived', 'about'] },
];

/** Old section ids still arrive from links and commands elsewhere in the app. */
const LEGACY_SECTIONS: Record<string, SettingsSectionId> = {
  notifications: 'general',
  threads: 'general',
  browser: 'general',
  diffs: 'appearance',
  'source-control': 'appearance',
  keybindings: 'keyboard-shortcuts',
  accounts: 'providers',
  connections: 'providers',
  agent: 'tools',
  skills: 'tools',
  integrations: 'tools',
  hooks: 'instructions',
  worktrees: 'projects',
  maintenance: 'about',
  diagnostics: 'about',
  licenses: 'about',
};

export function resolveSettingsSection(initialSection = 'general'): SettingsSectionId {
  return LEGACY_SECTIONS[initialSection]
    ?? SETTINGS_SECTIONS.find(([id]) => id === initialSection)?.[0]
    ?? 'general';
}

const row = (id: string, title: string, section: SettingsSectionId, terms = ''): SettingsInventoryRow => ({
  id,
  title,
  section,
  terms,
});

export const SETTINGS_ROWS: SettingsInventoryRow[] = [
  row('thread-notifications', 'Task notifications', 'general', 'alerts sound popup desktop notifications'),
  row('in-app-notifications', 'In-app notifications', 'general', 'notices alerts other tasks toast'),
  row('notification-volume', 'Sound', 'general', 'sound volume notification preview chime'),
  row('notification-preview', 'Preview privacy', 'general', 'notification preview privacy title message private'),
  row('notification-quiet-hours', 'Quiet hours', 'general', 'quiet hours start end mute suppress sound popup'),
  row('start-at-sign-in', 'Start at sign-in', 'general', 'startup login boot launch tray hidden windows'),
  row('keep-awake-tasks', 'Keep the PC awake', 'general', 'power sleep awake battery tasks windows'),
  row('default-model', 'Default model', 'general', 'model refresh catalog new chat'),
  row('time-format', 'Time format', 'general', 'clock 12 hour 24 hour timestamp system'),

  row('appearance-theme', 'Theme', 'appearance', 'color scheme dark light system'),
  row('appearance-appearanceAccent', 'Accent', 'appearance', 'color palette blue violet cyan orange rose green'),
  row('appearance-density', 'Density', 'appearance', 'compact comfortable touch spacing'),
  row('appearance-motion', 'Motion', 'appearance', 'animation reduced off system'),
  row('appearance-contrast', 'High contrast', 'appearance', 'contrast accessibility borders standard high'),
  row('diff-color-scheme', 'Diff colors', 'appearance', 'diff colors red green blue orange colorblind'),
  row('word-wrap', 'Code line wrap', 'appearance', 'wrap long lines code editor'),

  row('send-shortcut', 'Send shortcut', 'chat', 'enter ctrl shift message composer'),
  row('composer-spellcheck', 'Check spelling', 'chat', 'spelling spellcheck typo dictionary language'),
  row('spellcheck-language', 'Spelling language', 'chat', 'spelling language dictionary'),
  row('chat-width', 'Chat width', 'chat', '680 760 narrow wide full width reading'),
  row('project-model-defaults', 'Project model defaults', 'chat', 'per project model default override'),

  ...EDITABLE_BINDINGS.map(({ preference, label }) =>
    row(`harness-keybinding-${preference}`, label, 'keyboard-shortcuts', `keyboard shortcut keybinding ${preference}`),
  ),
  row('harness-keyboard-reference', 'Other shortcuts', 'keyboard-shortcuts', 'keyboard shortcuts list reference bindings chords'),

  row('harness-accounts', 'Accounts', 'providers', 'subscriptions sign in sign out login logout providers'),
  ...AVAILABLE_CONNECTIONS.map(connection =>
    row(`provider-${connection.id}`, connection.label, 'providers', `${connection.id} ${connection.description} account sign in sign out`),
  ),
  row('network-proxy', 'Network proxy', 'providers', 'proxy https bypass credentials corporate'),

  row('mcp-servers', 'MCP servers', 'tools', 'mcp server tools add connect command url'),
  row('harness-integrations', 'Integrations', 'tools', 'bundled integrations tools enable disable'),
  row('harness-skills', 'Skills', 'tools', 'skill list enable disable delete proposal approve decline'),
  row('skill-learning-enabled', 'Learn from finished tasks', 'tools', 'learning skills automatic finished tasks'),

  row('harness-personal-instructions', 'Personal instructions', 'instructions', 'custom instructions rules preferences every project agents.md'),
  row('hooks-enabled', 'Hooks', 'instructions', 'hooks command scripts events automation matcher timeout test'),

  row('project-overview', 'Folders and files', 'projects', 'granted resources folders files permissions access add resource projects'),
  row('agent-file-protection', 'Protected files', 'protected-files', 'deny rules secret .env blocked files privacy'),
  row('harness-runtime', 'Environment variables', 'environment', 'environment variables secret terminal local runtime'),

  row('archive', 'Archived threads', 'archived', 'archived restore recovery threads'),

  row('app-version', 'Version and updates', 'about', 'version update check restart'),
  row('settings-transfer', 'Export and import settings', 'about', 'export import backup restore json file transfer'),
  row('open-source-notices', 'Open-source notices', 'about', 'licenses third party notices attribution mit'),
];

export function settingAvailability(item: SettingsInventoryRow): 'Registered' | 'Unavailable' {
  return SETTINGS_ROWS.some(value => value.id === item.id) ? 'Registered' : 'Unavailable';
}
