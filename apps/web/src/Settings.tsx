import {persistSettingsChange, SettingsRefreshError, settingsOperation, settleSettingsOperations, withSettingsFocusRetention} from './settings-operations';
import {registerEditorHandoff} from './editor-handoff';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {notifyAccountAuthChanged,onAccountCatalogChanged,mergeAccountModels} from './account-api';
import type {AccountAuthTarget} from '../../../packages/contracts/authentication';
import { Bell, Boxes, Check, Database, ExternalLink, Folder, GitBranch, Globe, Info, Keyboard, MessageSquare, MoreHorizontal, Palette, Plug, RotateCcw, Search, Settings2, type LucideIcon } from 'lucide-react';
import type { ModelInfo, Snapshot } from '../../../packages/contracts';
import { getPreferences, DEFAULT_PREFERENCES, type UiPreferences } from '../../../packages/contracts/preferences';
import { Select } from '../../../packages/ui-shell/Select';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import { Modal } from '../../../packages/ui-shell/Modal';
import { toast } from '../../../packages/ui-shell/Toast';
import { command, getModels, getShellSettings } from './api';
import { PersonalInstructionsCard } from './PersonalInstructionsCard';
import type { SettingsInventoryRow } from './settings-inventory';
import { buildSupportedSettings, searchSettings, settingVisible, GROUPS, type SupportedSettingRow } from './settings-registry';
import { EXPLORER_INTEGRATION_TITLE, explorerIntegrationRowModel, explorerIntegrationSurfaceAllowed } from './explorer-integration-settings';
import type { DesktopBridge, ExplorerIntegrationStatus, QuickAskRegistration } from '../../../packages/desktop-contract/index';
import { PREFERENCE_BINDINGS, MODIFIER_REQUIRED_BINDINGS, captureKeyForChord, chordFor, chordNeedsModifier, findChordConflict, isReservedChord, resolveKeybindingsForPlatform, shortcutKeys } from './keyboard-bindings';
import { matchesShortcut } from './shell-layout';
import { KeyboardReference } from './KeyboardReference';
import { SettingsTransfer } from './SettingsTransfer';
import { DEPENDENCY_NOTICES } from './dependency-notices';
import { DraftTransfer } from './DraftTransfer';
import { useDesktop } from './desktop-context';
import { Connections } from './Connections';
import { SUBSCRIPTION_CONNECTIONS } from '../../../packages/contracts/connections';
import { SkillLibrary } from './SkillLibrary';
import { IntegrationSettings } from './IntegrationSettings';
import { UpdateControl } from './UpdateControl';
import { AppearanceSettings, NotificationSettings, APPEARANCE_FIELDS, DiscardAppearanceDialog, type AppearanceLeaveGuard } from './AppearanceSettings';
import { PairedDevicesPanel } from './PairedDevicesPanel';
import { StartupSettings } from './StartupSettings';
import { NetworkProxySettings } from './NetworkProxySettings';
import { AgentFileProtection } from './AgentFileProtection';
import { version } from '../../../package.json';
import {settingsDataFromSnapshot, type SettingsData} from './settings-data';
import {snapshotDraftReferences, type DraftReferenceSource} from './draft-transfer';
import './settings.css';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

// Selective T3 Code presentation adaptation; see third-party/t3code/README.md.
export const SETTINGS_SECTIONS = [
  ['general', 'General'], ['appearance', 'Appearance'], ['chat', 'Chat & Composer'],
  ['providers', 'Models & Accounts'], ['projects', 'Projects & Working Copies'],
  ['diffs', 'Source Control & Reviews'], ['skills', 'Skills & Integrations'],
  ['notifications', 'Notifications & Usage'], ['browser', 'Browser'],
  ['keybindings', 'Keyboard Shortcuts'], ['maintenance', 'Data & Recovery'], ['about', 'About & Licenses'],
] as const;
const SECTION_ICONS: Record<string, LucideIcon> = {general: Settings2, appearance: Palette, chat: MessageSquare, providers: Plug, projects: Folder, diffs: GitBranch, skills: Boxes, notifications: Bell, browser: Globe, keybindings: Keyboard, maintenance: Database, about: Info};
const legacySections: Record<string, string> = { threads: 'chat', integrations: 'skills', connections: 'providers', 'source-control': 'diffs', worktrees: 'projects', archived: 'maintenance', diagnostics: 'maintenance', licenses: 'about' };
const preferenceRows: Record<string, { key: keyof UiPreferences; options?: readonly string[]; labels?: readonly string[]; description: string }> = {
  'time-format': { key: 'timeFormat', options: ['system', '12h', '24h'], labels: ['System', '12 hour', '24 hour'], description: 'Clock format for thread and activity timestamps.' },
  'archive-confirmation': { key: 'archiveConfirmation', description: 'Ask before archiving.' },
  'unpin-confirmation': { key: 'unpinConfirmation', description: 'Ask before removing a pinned thread.' },
  'composer-context': { key: 'showComposerContext', description: 'Show conversation capacity beside the composer.' },
  'harness-composer-predictions': { key: 'composerPredictions', description: 'Uses the selected model and subscription quota.' },
  'composer-spellcheck': { key: 'composerSpellcheck', description: 'Underline misspelled words in messages you write.' },
  'image-generation': { key: 'imageGeneration', description: 'Generate and edit images in a thread with the signed-in subscription. Generation consumes subscription usage faster than text turns.' },
  'thread-details-items': { key: 'showThreadDetails', description: 'Show task status in the conversation header.' },
  'project-grouping': { key: 'projectGrouping', description: 'Group sidebar threads by project.' },
  'project-order': { key: 'projectOrder', options: ['recent', 'created', 'manual'], labels: ['Recent activity', 'Creation time', 'Manual'], description: 'Order project groups in the sidebar.' },
  'working-shelf': { key: 'showWorkingSection', description: 'Group active tasks in the Working section.' },
  'thread-notifications': { key: 'threadNotifications', options: ['off', 'notifications', 'sound', 'both'], labels: ['Off', 'Popups', 'Sound', 'Popups and sound'], description: 'Task completion, failure, and input requests.' },
  'in-app-notifications': { key: 'inAppNotifications', description: 'Show notices for other tasks in the app.' },
  'live-usage': { key: 'showUsageFooter', description: 'Show the compact Live usage summary.' },
  'send-shortcut': { key: 'sendShortcut', options: ['enter', 'mod-enter-multiline', 'mod-enter'], labels: ['Enter to send', 'Ctrl / ⌘ Enter; expandable input', 'Ctrl / ⌘ Enter to send'], description: 'Shift Enter inserts a new line.' },
  'paste-collapse': { key: 'pasteCollapse', options: ['off', '20', '40', '100'], labels: ['Off', 'Over 20 lines', 'Over 40 lines', 'Over 100 lines'], description: 'Long pastes become an attachment chip. Pastes over 4,000 characters also collapse. Ctrl+Shift+V pastes inline.' },
  'diff-layout': { key: 'diffLayout', options: ['stacked', 'split'], labels: ['Stacked', 'Side by side'], description: 'Layout for recorded before/after comparisons. Unified source patches stay verbatim.' },
  'hide-whitespace-changes': { key: 'hideWhitespace', description: 'In recorded comparisons, hide unchanged and whitespace-only lines. In unified patches, hide whitespace emphasis without changing the patch text.' },
  'default-diff-file-state': { key: 'diffDefaultExpanded', description: 'Expand executor diff records when opening review.' },
  'diff-color-scheme': { key: 'diffColors', options: ['red-green', 'blue-orange'], labels: ['Red and green', 'Blue and orange'], description: 'Colors for additions and removals in recorded, checkpoint, and selected change diffs.' },
  'secret-scan': { key: 'secretScan', description: 'Scan commits and pushes for secrets before they leave this machine.' },
};
const row = (id: string, title: string, section: string, terms = ''): SettingsInventoryRow => ({ id, title, section, terms });
const nestedRow = (id: string, title: string, section: string, terms: string, targetId: string, focusLabel = title): SettingsInventoryRow => ({ id, title, section, terms, targetId, searchOnly: true, focusLabel });
export const SETTINGS_ROWS: SettingsInventoryRow[] = [
  row('start-at-sign-in', 'Start at sign-in', 'general', 'windows startup tray login boot launch automatic hidden signin'),
  row('time-format', 'Time format', 'general'), row('archive-confirmation', 'Archive confirmation', 'general'), row('unpin-confirmation', 'Unpin confirmation', 'general'), row('explorer-integration', EXPLORER_INTEGRATION_TITLE, 'general', 'windows file explorer right click context menu folder open project shell verb registry'),
  row('harness-personalization', 'Appearance', 'appearance', 'theme dark light system accent custom contrast density compact comfortable touch fonts interface prompt code size radius motion speed reduced preview reset'),
  row('chat-width', 'Chat width', 'appearance', '680 760 full comfortable wide message composer'), row('word-wrap', 'Code line wrap', 'appearance'), row('harness-project-colors', 'Project colors', 'appearance', 'palette custom hex'),

  row('harness-personal-instructions', 'Personal instructions', 'chat', 'personal instructions global AGENTS.md custom rules always every project'), row('send-shortcut', 'Send shortcut', 'chat'), row('paste-collapse', 'Collapse long pastes', 'chat'), row('composer-context', 'Composer context', 'chat'), row('harness-composer-predictions', 'Suggest my next message', 'chat'), row('composer-spellcheck', 'Check spelling', 'chat', 'spelling spellcheck typo dictionary language'), row('spellcheck-language', 'Spelling language', 'chat', 'spelling language dictionary'), row('image-generation', 'Image generation', 'chat', 'pictures media create'), row('thread-details-items', 'Thread details', 'chat'), row('project-grouping', 'Group threads by project', 'chat'), row('project-order', 'Project order', 'chat'), row('working-shelf', 'Working section', 'chat'),

  row('harness-local-models', 'Available models', 'providers', 'refresh runtime'), row('default-model', 'Default model', 'providers'), row('harness-accounts', 'Accounts', 'providers', 'subscriptions sign in credentials'), row('harness-runtime', 'Local runtime & environments', 'providers', 'environment variables secret local host'), row('network-proxy', 'Network proxy', 'providers', 'proxy corporate networking HTTPS_PROXY NO_PROXY bypass endpoint credentials'),
  ...SUBSCRIPTION_CONNECTIONS.map(connection => row(`provider-${connection.id}`, connection.label, 'providers', `${connection.id} ${connection.description}`)),
  ...APPEARANCE_FIELDS.filter(field => field.id !== 'chat-width' && field.id !== 'word-wrap').map(field => row(field.id, field.label, 'appearance', field.terms)),
  row('agent-file-protection', 'Agent file protection', 'projects', 'secret deny agent file .env rules blocked pattern privacy'),
  row('project-overview', 'Granted resources', 'projects', 'project folder working copies permissions access'), row('project-model-defaults', 'Project model defaults', 'projects', 'model reasoning effort default per project new thread'),
  row('diff-layout', 'Diff layout', 'diffs'), row('hide-whitespace-changes', 'Hide whitespace changes', 'diffs'), row('default-diff-file-state', 'Expand diffs', 'diffs'), row('diff-color-scheme', 'Diff colors', 'diffs'), row('secret-scan', 'Check for secrets before commit and push', 'diffs', 'secret scan api key token leak credentials commit push block'),
  row('harness-skills', 'Skills & learning', 'skills', 'library proposals automatic learning review archive restore rollback'), row('harness-integrations', 'Bundled integrations', 'skills', 'humanizer impeccable graphify superpowers ponytail tools hooks mcp'),
  row('thread-notifications', 'Task notifications', 'notifications', 'sound popup'), row('in-app-notifications', 'In-app notifications', 'notifications'), row('live-usage', 'Live usage', 'notifications'), row('harness-notification-controls', 'Notification preferences', 'notifications', 'volume sound preview privacy quiet hours'),
  row('browser-start-page', 'Start page', 'browser', 'manual browser address website blank page'),
  row('quick-ask-enabled', 'Quick ask', 'general', 'hotkey global shortcut quick ask popup any app'), row('quick-ask-shortcut', 'Quick ask shortcut', 'general', 'hotkey global shortcut chord keybinding alt space'),
  ...PREFERENCE_BINDINGS.filter(({ preference }) => preference !== 'quickAsk').map(({ preference, label }) => row(`harness-keybinding-${preference}`, label, 'keybindings', `keyboard shortcut ${preference}`)),
  row('harness-keyboard-reference', 'Shortcut reference', 'keybindings', 'all shortcuts cheat sheet kbd keys chords bindings list'),
  row('settings-transfer', 'Settings file', 'maintenance', 'export import backup restore preferences profile transfer move another pc reinstall json'),
  row('harness-draft-transfer', 'Move browser drafts', 'maintenance', 'import export recovery transfer'), row('archive', 'Archived threads', 'maintenance', 'restore recovery'), row('harness-export-diagnostics', 'Workspace diagnostics', 'maintenance', 'snapshot counts uncertain operations refresh'), row('harness-paired-devices', 'Paired devices', 'maintenance', 'remote sync phone tablet pairing revoke read only'),
  row('app-version', 'Version & updates', 'about', 'update'), row('harness-licenses', 'T3 Code', 'about', 'copyright MIT license attribution settings account picker'), row('harness-hermes-license', 'Hermes Agent learning', 'about', 'Nous Research MIT license'), row('harness-dependency-notices', 'Dependency notices', 'about', 'licenses'),
  ...DEPENDENCY_NOTICES.map(([name, installed, license]) => row(`license-${name}`, name, 'about', `dependency ${installed} ${license}`)),
  // Search-only leaf rows keep the primary row ordering stable while making nested labels reachable.
  nestedRow('appearance-preview', 'Preview', 'appearance', 'theme appearance draft preview', 'harness-personalization'),
  nestedRow('appearance-apply', 'Apply', 'appearance', 'apply appearance changes theme draft', 'harness-personalization'),
  nestedRow('appearance-cancel', 'Cancel', 'appearance', 'cancel appearance changes theme draft', 'harness-personalization'),
  nestedRow('appearance-reset', 'Reset appearance', 'appearance', 'reset appearance defaults theme', 'harness-personalization'),
  nestedRow('appearance-save-color', 'Save color', 'appearance', 'save project color custom palette custom accent #4f6eff', 'harness-personalization'),
  ...(['blue','violet','cyan','orange','rose','green'] as const).map(color => nestedRow(`appearance-${color}-accent`, `${color} accent`, 'appearance', `${color} accent color theme`, 'appearance-appearanceAccent')),
  nestedRow('notification-volume', 'Notification volume', 'notifications', 'volume sound notification', 'harness-notification-controls'),
  nestedRow('notification-preview-sound', 'Preview sound', 'notifications', 'play preview notification sound volume', 'harness-notification-controls'),
  nestedRow('notification-preview-privacy', 'Notification preview privacy', 'notifications', 'privacy hide notification content preview', 'harness-notification-controls'),
  nestedRow('notification-quiet-hours', 'Quiet hours', 'notifications', 'quiet hours start end notification sound', 'harness-notification-controls'),
  nestedRow('provider-refresh-models', 'Refresh models', 'providers', 'refresh available models runtime', 'harness-local-models'),
  nestedRow('provider-connect-account', 'Connect account', 'providers', 'connect sign in login subscription account provider', 'harness-accounts'),
  nestedRow('provider-check-connection', 'Check connection', 'providers', 'check connection status retry account provider', 'harness-accounts'),
  nestedRow('provider-cancel-sign-in', 'Cancel sign-in', 'providers', 'cancel stop sign in login account', 'harness-accounts'),
  nestedRow('provider-sign-out', 'Sign out locally', 'providers', 'sign out logout local account', 'harness-accounts'),
  nestedRow('connect-from-terminal', 'Connect from a terminal', 'providers', 'terminal command cli agent login provider connection', 'connect-from-terminal'),
  nestedRow('provider-use-account', 'Use account', 'providers', 'use account default new tasks', 'harness-accounts'),
  nestedRow('provider-add-account', 'Add account', 'providers', 'add new account label provider', 'harness-accounts'),
  nestedRow('provider-account-label', 'Account label', 'providers', 'account label personal work rename e.g. personal or work', 'harness-accounts'),
  nestedRow('provider-save-account', 'Save account', 'providers', 'save account label provider', 'harness-accounts'),
  nestedRow('runtime-setup-details', 'Runtime and setup details', 'providers', 'runtime setup details connection source description', 'runtime-setup-details'),
  nestedRow('provider-connection-details', 'Connection details', 'providers', 'connection details source link runtime setup', 'runtime-setup-details'),
  nestedRow('environment-variables', 'Environment variables and advanced runtime settings', 'providers', 'environment variables advanced runtime settings', 'harness-runtime'),
  nestedRow('environment-applies-to', 'Applies to', 'providers', 'environment variable applies scope device project', 'harness-runtime'),
  nestedRow('environment-variable-name', 'Variable name', 'providers', 'environment variable name example api key example_api_key', 'harness-runtime'),
  nestedRow('environment-variable-value', 'Value', 'providers', 'environment variable value secret', 'harness-runtime'),
  nestedRow('environment-protected-secret', 'Store as a protected secret', 'providers', 'store protected secret environment variable', 'harness-runtime'),
  nestedRow('environment-save-variable', 'Save variable', 'providers', 'save environment variable', 'environment-save-variable'),
  nestedRow('network-proxy-url', 'Proxy URL', 'providers', 'proxy url https://proxy.example:8443 endpoint', 'network-proxy'),
  nestedRow('network-proxy-bypass-list', 'Bypass list', 'providers', 'bypass list .example.org build.example.net:443 proxy', 'network-proxy'),
  nestedRow('network-proxy-credentials', 'Proxy credentials', 'providers', 'proxy credentials user password optional user:password (optional)', 'network-proxy'),
  nestedRow('network-proxy-save', 'Save proxy', 'providers', 'save proxy endpoint credentials bypass', 'network-proxy'),
  nestedRow('network-proxy-configure', 'Configure proxy', 'providers', 'configure change proxy url endpoint', 'network-proxy'),
  nestedRow('network-proxy-remove', 'Remove proxy', 'providers', 'remove confirm keep proxy', 'network-proxy'),
  nestedRow('agent-file-rules-scope', 'Rules scope', 'projects', 'rules scope all local projects agent file protection', 'agent-file-protection'),
  nestedRow('agent-file-deny-rules', 'Deny rules (one pattern per line)', 'projects', 'deny rules one pattern per line env secrets pem .env .env.* secrets/** *.pem agent file protection', 'agent-file-protection'),
  nestedRow('agent-file-save-rules', 'Save rules', 'projects', 'save deny rules agent file protection', 'agent-file-save-rules'),
  nestedRow('agent-file-discard-changes', 'Discard changes', 'projects', 'discard unsaved deny rules agent file protection', 'agent-file-protection'),
  nestedRow('agent-file-reset-defaults', 'Reset defaults', 'projects', 'reset default deny rules agent file protection', 'agent-file-protection'),
  nestedRow('project-add-resource', 'Add resource', 'projects', 'add resource file folder database granted resources', 'project-overview'),
  nestedRow('project-remove-grant', 'Remove grant', 'projects', 'remove grant granted resource permission', 'project-overview'),
  nestedRow('project-read-only', 'Read only', 'projects', 'read only grant permission resource', 'project-overview'),
  nestedRow('project-approved-changes', 'Approved changes allowed', 'projects', 'approved changes allowed writable grant permission resource', 'project-overview'),
  nestedRow('project-remove-default', 'Remove project default', 'projects', 'remove project model default reasoning effort', 'project-model-defaults'),
  nestedRow('skill-automatic-learning-reviews', 'Automatic learning reviews', 'skills', 'automatic learning reviews skill', 'harness-skills'),
  nestedRow('skill-review-after-model-iterations', 'Review after model iterations', 'skills', 'review after model iterations skill learning', 'harness-skills'),
  nestedRow('skill-require-approval-for-agent-writes', 'Require approval for agent writes', 'skills', 'require approval agent writes skill learning', 'harness-skills'),
  nestedRow('skill-idle-curation', 'Idle curation', 'skills', 'idle curation skill learning', 'harness-skills'),
  nestedRow('skill-save', 'Save skill', 'skills', 'save skill draft learning library', 'harness-skills'),
  nestedRow('skill-review-saved', 'Review saved version', 'skills', 'review saved skill version draft', 'harness-skills'),
  nestedRow('skill-discard-draft', 'Discard draft', 'skills', 'discard skill draft learning', 'harness-skills'),
  nestedRow('skill-use-saved', 'Use saved version', 'skills', 'use saved skill version', 'harness-skills'),
  nestedRow('skill-revision-history', 'Revision history', 'skills', 'skill revision history older revisions restore', 'harness-skills'),
  nestedRow('skill-restore-revision', 'Restore this revision', 'skills', 'restore this skill revision history', 'harness-skills'),
  nestedRow('skill-review-changes', 'Review changes', 'skills', 'review skill changes approve reject learning', 'harness-skills'),
  nestedRow('skill-approve-changes', 'Approve changes', 'skills', 'approve skill changes learning review', 'harness-skills'),
  nestedRow('skill-reject-changes', 'Reject changes', 'skills', 'reject skill changes learning review', 'harness-skills'),
  nestedRow('skill-stop-review', 'Stop learning review', 'skills', 'stop learning review skill', 'harness-skills'),
  nestedRow('skill-inspect', 'Inspect', 'skills', 'inspect open close skill library', 'harness-skills'),
  nestedRow('skill-restore', 'Restore', 'skills', 'restore archived skill', 'harness-skills'),
  nestedRow('skill-enable', 'Enable', 'skills', 'enable disable skill', 'harness-skills'),
  nestedRow('skill-protect', 'Protect', 'skills', 'protect unprotect skill archive', 'harness-skills'),
  nestedRow('skill-archive', 'Archive', 'skills', 'archive skill library', 'harness-skills'),
  nestedRow('integration-ponytail-mode', 'Ponytail mode', 'skills', 'ponytail mode integration', 'harness-integrations'),
  nestedRow('browser-save-start-page', 'Save start page', 'browser', 'save manual browser start page url', 'browser-save-start-page'),
  nestedRow('browser-open-browser', 'Open browser', 'browser', 'open manual browser start page', 'browser-open-browser'),
  nestedRow('draft-export-local', 'Export local drafts', 'maintenance', 'export local browser drafts backup', 'harness-draft-transfer'),
  nestedRow('draft-import-browser', 'Import browser drafts', 'maintenance', 'import browser drafts backup file', 'harness-draft-transfer'),
  nestedRow('draft-backup-file', 'Draft backup file', 'maintenance', 'draft backup file import export', 'harness-draft-transfer'),
  nestedRow('maintenance-refresh-settings', 'Refresh settings', 'maintenance', 'refresh settings workspace diagnostics', 'harness-export-diagnostics'),
  nestedRow('maintenance-restore-thread', 'Restore thread', 'maintenance', 'restore archived thread conversation', 'archive'),
  nestedRow('device-pair', 'Pair a device', 'maintenance', 'pair device remote sync phone tablet', 'harness-paired-devices'),
  nestedRow('device-approve-read-only', 'Approve read-only access', 'maintenance', 'approve read only access paired device', 'harness-paired-devices'),
  nestedRow('device-deny', 'Deny', 'maintenance', 'deny paired device access', 'harness-paired-devices'),
  nestedRow('device-revoke', 'Revoke', 'maintenance', 'revoke paired device access', 'harness-paired-devices'),
  nestedRow('about-check-updates', 'Check for updates', 'about', 'check for updates gen version', 'app-version'),
  nestedRow('about-restart-update', 'Restart to update', 'about', 'restart to update gen version', 'app-version'),
  nestedRow('about-package-notice', 'Package notice', 'about', 'package notice dependency license link', 'harness-dependency-notices'),
];
// Registration support only — functional effect evidence lives in the T07 effect inventory, never inferred here.
export function settingAvailability(item: SettingsInventoryRow): 'Registered' | 'Unavailable' { return SETTINGS_ROWS.some(value => value.id === item.id) ? 'Registered' : 'Unavailable'; }
const SUPPORTED_SETTINGS = buildSupportedSettings(SETTINGS_ROWS, SETTINGS_SECTIONS);
function PreferenceControl({ item, preferences, update, busy, disabled }: { item: SettingsInventoryRow; preferences: UiPreferences; update: (value: Partial<UiPreferences>) => Promise<void>; busy: boolean; disabled?: boolean }) {
  const definition = preferenceRows[item.id]!, value = preferences[definition.key], off = busy || disabled;
  if (definition.options) return <Select aria-label={item.title} disabled={off} value={String(value)} onValueChange={next => void update({ [definition.key]: next })} options={definition.options.map((option, index) => ({ value: option, label: definition.labels?.[index] ?? option }))}/>;
  // Keep keyboard focus on the switch during a write so a repeat press can't activate the dialog's Close button.
  return <button type="button" role="switch" aria-label={item.title} aria-checked={Boolean(value)} aria-disabled={busy || undefined} disabled={disabled} className="settings-switch" onClick={() => { if (!off) void update({ [definition.key]: !value }); }}><span/></button>;
}
function SecretScanControl({ enabled, busy, onChange }: { enabled: boolean; busy: boolean; onChange: (value: boolean) => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  return <>
    <button type="button" role="switch" aria-label="Check for secrets before commit and push" aria-checked={enabled} disabled={busy} className="settings-switch" onClick={() => { if (enabled) setConfirming(true); else void onChange(true); }}><span/></button>
    <Modal open={confirming} title="Turn off secret checks?" onClose={() => setConfirming(false)} className="dialog">
      <p>Commits and pushes from Gen will no longer be checked.</p>
      <footer className="dialog-actions"><button type="button" className="quiet" onClick={() => setConfirming(false)}>Cancel</button><button type="button" className="primary" disabled={busy} onClick={() => { setConfirming(false); void onChange(false); }}>Turn off</button></footer>
    </Modal>
  </>;
}

function ExplorerIntegrationRow({ api }: { api: NonNullable<DesktopBridge['explorerIntegration']> }) {
  const [status, setStatus] = useState<ExplorerIntegrationStatus | null>(null), [applying, setApplying] = useState(false), [failure, setFailure] = useState<'read' | 'write' | null>(null);
  const read = useCallback(async () => { try { setStatus(await api.get()); setFailure(null); } catch { setFailure('read'); } }, [api]);
  useEffect(() => { void read(); }, [read]);
  const toggle = async () => {
    if (applying) return;
    setApplying(true); setFailure(null);
    try { setStatus(await api.set(status?.enabled !== true)); }
    catch {
      try { setStatus(await api.get()); setFailure('write'); }
      catch { setFailure('read'); }
    } finally { setApplying(false); }
  };
  const model = explorerIntegrationRowModel({ status, applying, failure });
  return <section className="settings-row" data-setting-id="explorer-integration">
    <div className="settings-row-copy"><h2>{EXPLORER_INTEGRATION_TITLE}</h2><p id="explorer-integration-helper" role={applying || failure ? 'status' : undefined} className={model.danger ? 'error-text' : undefined}>{model.helper}{model.retry && <> <button type="button" onClick={() => void (model.retry === 'read' ? read() : toggle())}>Retry</button></>}</p></div>
    <div className="settings-row-control"><button type="button" role="switch" aria-label={EXPLORER_INTEGRATION_TITLE} aria-checked={model.checked} aria-describedby="explorer-integration-helper" disabled={model.disabled} className="settings-switch" style={applying ? { opacity: .55 } : undefined} onClick={() => void toggle()}><span/></button></div>
  </section>;
}
function ShortcutInput({ action, label, value, bindings, save, busy }: { action: keyof UiPreferences['keybindings']; label: string; value: string; bindings: UiPreferences['keybindings']; save: (key: string, value: string) => void; busy: boolean }) {
  const desktop = useDesktop();
  const [error, setError] = useState(''), [conflict, setConflict] = useState<{chord: string; label: string} | null>(null);
  useEffect(() => { if (!error) return; const timer = setTimeout(() => setError(''), 4000); return () => clearTimeout(timer); }, [error]);
  const defaultValue = resolveKeybindingsForPlatform(DEFAULT_PREFERENCES.keybindings, Boolean(desktop))[action];
  const commit = (chord: string) => {
    const clash = PREFERENCE_BINDINGS.find(binding => binding.preference !== action && bindings[binding.preference] === chord);
    if (clash) { setConflict({ chord, label: clash.label }); setError(''); return; }
    if (MODIFIER_REQUIRED_BINDINGS.has(action) && chordNeedsModifier(chord)) { setConflict(null); setError('Thread switching shortcuts need a Ctrl, Alt or Meta modifier.'); return; }
    const overlap = findChordConflict(chord, action, bindings);
    if (overlap) { setConflict(null); setError(`Conflicts with “${overlap}”.`); return; }
    setConflict(null); setError(''); save(action, chord);
  };
  const capture = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || (event.key === 'Tab' && !(event.ctrlKey || event.metaKey || event.altKey))) return;
    event.preventDefault(); event.stopPropagation();
    if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) return;
    const key = captureKeyForChord(event);
    const modified = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
    const reserved = ['Backspace', 'Delete', 'Enter', 'Escape', ' '].includes(event.key);
    const reject = (message: string) => { setConflict(null); setError(message); };
    if (!modified) {
      if (event.key === 'Escape' && action === 'stop') { commit('Escape'); return; }
      if (/^F(?:[1-9]|1[0-2])$/.test(key)) { if (!desktop && isReservedChord(key)) return reject('Chrome keeps that shortcut. Pick another.'); commit(key); return; }
      return reject(reserved ? "That key can't be a shortcut." : 'Add a modifier: shortcuts must use Ctrl, Alt or Shift.');
    }
    if (reserved && !(event.key === ' ' && action === 'quickAsk')) return reject("That key can't be a shortcut.");
    const chord = [event.ctrlKey ? 'Ctrl' : '', event.metaKey ? 'Meta' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : '', key].filter(Boolean).join('+');
    // Browser-reserved only: the desktop app registers real accelerators and may honor chords Chrome keeps.
    if (!desktop && isReservedChord(chord)) return reject('Chrome keeps that shortcut. Pick another.');
    commit(chord);
  };
  return <span className="settings-shortcut-field">
    <span className="settings-shortcut-input-row">
      <input aria-label={`${label} shortcut`} title={desktop ? 'Focus and press a shortcut' : "Focus and press a shortcut. Browser-reserved keys can't be used."} readOnly value={value} disabled={busy} onKeyDown={capture}/>
      {value !== defaultValue && <button type="button" className="settings-shortcut-reset" aria-label={`Reset ${label} to ${defaultValue}`} disabled={busy} onClick={() => { setConflict(null); setError(''); save(action, defaultValue); }}>Reset</button>}
    </span>
    {error && <span className="settings-shortcut-error" role="alert">{error}</span>}
    {conflict && <span className="settings-shortcut-confirm" role="alert">Already used by {conflict.label}. <button type="button" disabled={busy} onClick={() => { save(action, conflict.chord); setConflict(null); }}>Use anyway</button><button type="button" disabled={busy} onClick={() => setConflict(null)}>Cancel</button></span>}
  </span>;

}
export interface LeaveGuardChannel { current: {dirty: () => boolean; pending: () => boolean; confirm: (proceed: () => void) => void} | null; }
function SpellcheckLanguageControl({ item, preferences, update, busy, desktop }: { item: SettingsInventoryRow; preferences: UiPreferences; update: (value: Partial<UiPreferences>) => Promise<void>; busy: boolean; desktop: ReturnType<typeof useDesktop> }) {
  const [languages, setLanguages] = useState<{ platformManaged: boolean; available: string[] } | null>(null);
  useEffect(() => { let active = true; void desktop?.bridge.spellcheckLanguages?.().then(value => { if (active) setLanguages(value); }).catch(() => { if (active) setLanguages({ platformManaged: false, available: [] }); }); return () => { active = false; }; }, [desktop?.bridge]);
  const displayNames = new Intl.DisplayNames([navigator.language], { type: 'language' });
  if (!desktop) return <span className="settings-note muted">Your browser chooses the spelling language.</span>;
  if (languages?.platformManaged) return <span className="settings-note muted">macOS uses the languages set in System Settings &gt; Keyboard &gt; Text Input.</span>;
  const labels = (languages?.available ?? []).map(tag => ({ tag, label: displayNames.of(tag) ?? tag }));
  const collisions = new Set(labels.map((a, i) => labels.some((b, j) => i !== j && a.label === b.label)).map((hit, i) => hit ? labels[i]!.tag : '').filter(Boolean));
  const options = [{ value: '', label: 'Match system' }, ...[...labels].sort((a, b) => a.label.localeCompare(b.label)).map(({ tag, label }) => ({ value: tag, label: collisions.has(tag) ? `${label} (${tag})` : label }))];
  return <Select aria-label={item.title} disabled={busy} value={preferences.spellcheckLanguage ?? ''} onValueChange={next => void update({ spellcheckLanguage: next === '' ? null : next })} options={options}/>;
}
export interface SettingsActions {
  environmentSettings?: ReactNode; openBrowser?: (url: string) => Promise<void>;
  modelError: string; refresh: () => Promise<void>; loadModels: (refresh?: boolean, target?: AccountAuthTarget) => Promise<void>;
  close: () => void; addResource: () => void; initialSection?: string; leaveGuard?: LeaveGuardChannel; keybindings?: UiPreferences['keybindings'];
}
export function Settings({snapshot, ...actions}: SettingsActions & {snapshot: Snapshot}) {
  return <SettingsView {...actions} data={settingsDataFromSnapshot(snapshot)} draftReferences={() => Promise.resolve(snapshotDraftReferences(snapshot))}/>;
}
type GrantResourceRow = SettingsData['resources'][number];
function GrantResources({resources, busy, setBusy, setError, refresh}: {resources: readonly GrantResourceRow[]; busy: boolean; setBusy: (value: boolean) => void; setError: (message: string) => void; refresh: () => Promise<void>}) {
  const groups: {key: string; label: string; kind: string; path: string; writable: boolean; grants: GrantResourceRow[]}[] = [];
  for (const resource of resources) {
    const key = `${resource.path}${resource.writable ? '|w' : '|r'}`;
    const existing = groups.find(group => group.key === key);
    if (existing) existing.grants.push(resource);
    else groups.push({key, label: resource.label, kind: resource.kind, path: resource.path, writable: resource.writable, grants: [resource]});
  }
  const [menu, setMenu] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const collapseConfirm = (key: string) => {
    setConfirming(null);
    requestAnimationFrame(() => rows.current.get(key)?.querySelector<HTMLButtonElement>('.ui-action-trigger')?.focus());
  };
  const run = (action: () => Promise<unknown>) => {
    setBusy(true); setError('');
    void settingsOperation(action)
      .catch(cause => setError(cause instanceof Error ? cause.message : 'The grant change could not be saved. Retry your change.'))
      .finally(() => setBusy(false));
  };
  const changePermission = (group: typeof groups[number], writable: boolean) => {
    if (writable === group.writable) return;
    run(async () => { for (const grant of group.grants) await command('resource.update', {resourceId: grant.id, writable}, grant.threadId); await refresh(); });
  };
  const revoke = (group: typeof groups[number]) => {
    setConfirming(null);
    setRemoving(group.key);
    const reduced = typeof document !== 'undefined' && document.documentElement.matches(':is([data-motion=reduced],[data-motion=off])');
    const delay = reduced ? 0 : 150;
    run(async () => {
      try {
        await new Promise(resolve => setTimeout(resolve, delay));
        for (const grant of group.grants) await command('resource.revoke', {resourceId: grant.id}, grant.threadId);
        await refresh();
        toast(`${group.label} removed from granted resources.`);
      } finally { setRemoving(null); }
    });
  };
  if (groups.length === 0) return <p className="settings-empty">No granted resources.</p>;
  return <>{groups.map(group => {
    const count = group.grants.length;
    const ownerCount = new Set(group.grants.map(grant => grant.threadId)).size;
    const ownerLabel = ownerCount === 1 ? group.grants[0].threadTitle || '1 thread' : `${ownerCount} threads`;
    const items = [
      {id: 'read-only', label: 'Read only', checked: !group.writable, onSelect: () => changePermission(group, false)},
      {id: 'approved-changes', label: 'Approved changes allowed', checked: group.writable, onSelect: () => changePermission(group, true)},
      {id: 'remove-grant', label: 'Remove grant', onSelect: () => setConfirming(group.key)},
    ];
    return <div key={group.key} ref={element => { if (element) rows.current.set(group.key, element); else rows.current.delete(group.key); }} className={`grant-row${removing === group.key ? ' removing' : ''}`}>
      <div className="grant-main">
        <strong>{group.label}{count > 1 && <span className="grant-count">×{count}</span>}</strong>
        <span className="grant-owners" title={ownerLabel}>Granted to {ownerLabel}</span>
        <span>{group.kind} · {group.writable ? 'Approved changes allowed' : 'Read only'}</span>
        <code>{group.path}</code>
      </div>
      <ActionMenu label={`${group.label} options`} icon={<MoreHorizontal size={14} aria-hidden="true"/>} iconOnly open={menu === group.key} onOpenChange={open => setMenu(open ? group.key : null)} disabled={busy} items={items}/>
      {confirming === group.key && <div className="grant-confirm" role="group" aria-label={`Remove ${group.label}?`} onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); collapseConfirm(group.key); return; }
        if (event.key === 'Tab') {
          const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
          if (buttons.length === 0) return;
          // The strip owns Tab while it is open: keep focus cycling on Remove/Keep
          // and do not let the enclosing modal edge-wrap pull focus out.
          event.preventDefault();
          event.stopPropagation();
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index === buttons.length - 1 ? 0 : index + 1);
          buttons[next]?.focus();
        }
      }}>
        <span>{count > 1 ? `Remove all ${count} grants for ${group.label}?` : `Remove ${group.label} from granted resources?`}</span>
        <button type="button" className="danger ghost" autoFocus disabled={busy} onClick={() => revoke(group)}>Remove</button>
        <button type="button" className="ghost" disabled={busy} onClick={() => collapseConfirm(group.key)}>Keep</button>
      </div>}
    </div>;
  })}</>;
}

type PendingSettingsTarget = {targetId: string; focusLabel?: string; focusId?: string};
const SETTINGS_FOCUSABLE = 'button, input, textarea, select, a[href], summary, [tabindex]';
const normalizeFocusText = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
const hyphenatedFocusText = (value: string) => normalizeFocusText(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const focusControlElements = (root: HTMLElement) => [root, ...root.querySelectorAll<HTMLElement>(SETTINGS_FOCUSABLE)].filter((element, index, all) => element instanceof HTMLElement && element.matches(SETTINGS_FOCUSABLE) && all.indexOf(element) === index);
const isVisibleEnabledControl = (element: HTMLElement) => !element.matches(':disabled') && element.getAttribute('aria-disabled') !== 'true' && element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.closest('[inert], [hidden]') && getComputedStyle(element).visibility !== 'hidden';
const exactSettingControl = (root: HTMLElement, focusLabel: string, focusId?: string) => {
  const controls = focusControlElements(root), wanted = normalizeFocusText(focusLabel), hyphenated = hyphenatedFocusText(wanted);
  const exactText = (value: string | null | undefined) => normalizeFocusText(value) === wanted;
  return controls.find(element => exactText(element.getAttribute('aria-label')))
    ?? controls.find(element => exactText(element.closest('label')?.textContent))
    ?? controls.find(element => exactText(element.textContent))
    ?? controls.find(element => { const id = element.dataset.settingId; return id === focusId || id === hyphenated; }) ?? null;
};
/** Resolve the exact nested control by accessible name/text/explicit id; primary rows retain first-focusable behavior. */
export function resolveSettingsFocusTarget(root: HTMLElement, target: Pick<PendingSettingsTarget, 'focusLabel' | 'focusId'>): HTMLElement | null {
  if (!target.focusLabel) return focusControlElements(root).find(isVisibleEnabledControl) ?? null;
  const exact = exactSettingControl(root, target.focusLabel, target.focusId);
  if (!exact) return null;
  exact.closest('details')?.setAttribute('open', '');
  if (isVisibleEnabledControl(exact)) return exact;
  const owner = exact.parentElement?.closest<HTMLElement>('[data-setting-id]') ?? root;
  owner.tabIndex = -1;
  return owner;
}

export function SettingsView({data, draftReferences, modelError, refresh, loadModels, close, addResource, initialSection = 'general', environmentSettings, openBrowser, leaveGuard, keybindings}: SettingsActions & {data: SettingsData; draftReferences: DraftReferenceSource}) {
  const desktop = useDesktop();
  useLayoutEffect(() => registerEditorHandoff('settings-writes', settleSettingsOperations), []);
  const navigation = useRef<HTMLElement>(null), content = useRef<HTMLDivElement>(null);
  const settingsLayout = useRef<HTMLDivElement>(null);
  const visibleSections = SETTINGS_SECTIONS.filter(([id]) => desktop || id !== 'browser');
  const target = legacySections[initialSection] ?? initialSection;
  const [section, setSection] = useState(visibleSections.some(([id]) => id === target) ? target : 'general');
  const [query, setQuery] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState(false);
  const appearanceGuard = useRef<AppearanceLeaveGuard | null>(null);
  const [leaveRequest, setLeaveRequest] = useState<null | {proceed: () => void}>(null), [applying, setApplying] = useState(false);
  const leaveRequestRef = useRef(leaveRequest); leaveRequestRef.current = leaveRequest;
  const requestLeave = (proceed: () => void) => { if (appearanceGuard.current?.dirty()) setLeaveRequest({ proceed }); else proceed(); };
  const keepEditing = () => { setLeaveRequest(null); if (section === 'appearance') { setQuery(''); setPendingTarget({targetId: 'harness-personalization'}); } };
  // The "Saved" chip only describes the save just performed (issue #1929):
  // it clears on section/search change, on any refresh that did not come
  // from the save itself, and after 4000ms so it never lingers.
  const fromSave = useRef(false);
  const guardedRefresh = useCallback(async () => { if (!fromSave.current) setSaved(false); return refresh(); }, [refresh]);
  useEffect(() => { setSaved(false); }, [section, query]);
  useEffect(() => { if (!saved) return; const timer = setTimeout(() => setSaved(false), 4000); return () => clearTimeout(timer); }, [saved]);
  const [pendingTarget, setPendingTarget] = useState<PendingSettingsTarget | null>(null);
  const [connectionProvider,setConnectionProvider]=useState('openai');
  const [connectionsOpened,setConnectionsOpened]=useState(target==='providers');
  const [newTaskModels, setNewTaskModels] = useState<ModelInfo[]>([]), [newTaskModelError, setNewTaskModelError] = useState(modelError);
  const catalogRequest = useRef(0), catalogRead = useRef<AbortController|null>(null);
  const selectedAccountsKey = JSON.stringify(Object.entries(data.settings.selectedAccounts ?? {}).sort(([left], [right]) => left.localeCompare(right)));
  const catalogSelection = useRef(selectedAccountsKey); catalogSelection.current = selectedAccountsKey;
  const selectedAccounts=useRef(data.settings.selectedAccounts);selectedAccounts.current=data.settings.selectedAccounts;
  const loadNewTaskModels = useCallback(async (force = false,target?:AccountAuthTarget) => {
    const request = ++catalogRequest.current, selection = catalogSelection.current;
    catalogRead.current?.abort(); const controller = new AbortController(); catalogRead.current = controller;
    try { const result = await getModels(force, undefined, controller.signal, target, selection); if (request === catalogRequest.current && selection === catalogSelection.current) { setNewTaskModels(current=>mergeAccountModels(current,result.models,target)); setNewTaskModelError(result.error ?? ''); } }
    catch (cause) { if (!controller.signal.aborted && request === catalogRequest.current && selection === catalogSelection.current) { setNewTaskModels(current=>mergeAccountModels(current,[],target)); setNewTaskModelError(errorMessage(cause, 'Models could not be loaded.')); } }
    finally { if (catalogRead.current === controller) catalogRead.current = null; }
  }, []);
  useLayoutEffect(() => { setNewTaskModels([]); setNewTaskModelError(''); void loadNewTaskModels(true); return () => { catalogRequest.current++; catalogRead.current?.abort(); catalogRead.current = null; }; }, [loadNewTaskModels, selectedAccountsKey]);
  useEffect(()=>onAccountCatalogChanged(async (target,reason)=>{if(reason!=='reconciled'&&(selectedAccounts.current?.[target.providerId]??null)===target.accountId)await loadNewTaskModels(true,target);}),[loadNewTaskModels]);
  const refreshModels = async (force = false, target?: AccountAuthTarget) => { await Promise.all([loadModels(force, target), loadNewTaskModels(force, target)]); };
  const preferences = getPreferences(data.settings);
  const keybindingsForPlatform = keybindings ?? resolveKeybindingsForPlatform(preferences.keybindings, Boolean(desktop));
  const [browserUrl, setBrowserUrl] = useState(preferences.browserStartUrl);
  const [quickAskStatus, setQuickAskStatus] = useState<QuickAskRegistration>('off');
  // setQuickAskConfig resolves with the live registration; re-applying the same config seeds the status on every open since onQuickAskRegistration only emits transitions.
  useEffect(() => { const off = desktop?.bridge.onQuickAskRegistration?.(setQuickAskStatus); if (desktop?.bridge.setQuickAskConfig) void desktop.bridge.setQuickAskConfig({enabled: preferences.quickAskEnabled, shortcut: preferences.keybindings.quickAsk}).then(setQuickAskStatus).catch(() => {}); return off; }, [desktop?.bridge, preferences.quickAskEnabled, preferences.keybindings.quickAsk]);
  useEffect(() => { if (!desktop && section === 'browser') setSection('general'); }, [desktop, section]);
  useLayoutEffect(() => { navigation.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' }); content.current?.scrollTo(0, 0); }, [section]);
  useLayoutEffect(() => { if (leaveGuard) leaveGuard.current = { dirty: () => appearanceGuard.current?.dirty() ?? false, pending: () => leaveRequestRef.current !== null, confirm: (proceed) => setLeaveRequest({ proceed }) }; return () => { if (leaveGuard) leaveGuard.current = null; }; }, [leaveGuard]);
  // A selected search result opens its section, resolves the exact nested control,
  // then measures after one frame so lazy children have laid out.
  useLayoutEffect(() => {
    if (!pendingTarget) return;
    const viewport = content.current;
    if (!viewport) { setPendingTarget(null); return; }
    let cancelled = false;
    let frame = 0, attempts = 0;
    const measure = () => {
      if (cancelled) return;
      const node = viewport.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(pendingTarget.targetId)}"]`);
      if (!node) { viewport.tabIndex = -1; viewport.focus(); setPendingTarget(null); return; }
      if (node instanceof HTMLDetailsElement) node.open = true;
      node.closest('details')?.setAttribute('open', '');
      const resolved = resolveSettingsFocusTarget(node, pendingTarget);
      attempts++;
      // Nested controls can be mounted by a lazy child after the section itself.
      // Give those children a bounded chance before using the row fallback.
      if (!resolved && pendingTarget.focusLabel && attempts < 60) { frame = requestAnimationFrame(measure); return; }
      const focusTarget = resolved ?? (() => { node.tabIndex = -1; return node; })();
      focusTarget.closest('details')?.setAttribute('open', '');
      const targetRect = focusTarget.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
      const scale = bounds.height / viewport.offsetHeight || 1;
      const height = targetRect.height / scale, centered = Math.max(0, (viewport.clientHeight - height) / 2);
      viewport.scrollTop += (targetRect.top - bounds.top) / scale - (height > viewport.clientHeight ? 12 : centered);
      focusTarget.focus({preventScroll: true});
      setPendingTarget(null);
    };
    frame = requestAnimationFrame(measure);
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [pendingTarget, section, query]);
  const persist = useCallback(async (payload: Record<string, unknown>, onAccepted?: () => void) => {
    if (busy) return false;
    setBusy(true); setSaved(false); setError('');
    try { fromSave.current = true; await persistSettingsChange(async () => { const result = await command('settings.update', payload); onAccepted?.(); return result; }, guardedRefresh); setSaved(true); return true; }
    catch (cause) {
      if (cause instanceof SettingsRefreshError) { setSaved(true); setError('Saved, but the view could not refresh. Reopen Settings to resync.'); return true; }
      setError(errorMessage(cause, 'Settings could not be saved. Retry your change.')); return false;
    }
    finally { fromSave.current = false; setBusy(false); }
  }, [busy, guardedRefresh]);
  const cancelShortcutCapture = useCallback((target: EventTarget|null) => {
    if (!(target instanceof HTMLInputElement) || !target.readOnly) return false;
    const row = target.closest<HTMLElement>('[data-setting-id^="harness-keybinding-"]');
    if (!row || !settingsLayout.current?.contains(row)) return false;
    row.focus({preventScroll:true});
    if (row.dataset.settingId === 'harness-keybinding-stop') void persist({preferences:{keybindings:{stop:'Escape'}}});
    return true;
  }, [persist]);
  useLayoutEffect(() => {
    const dialog = settingsLayout.current?.closest('dialog');
    if (!dialog) return;
    const cancel = (event: Event) => {
      if (!cancelShortcutCapture(dialog.ownerDocument.activeElement)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    // The dialog receives native cancel even when keydown does not bubble.
    dialog.addEventListener('cancel', cancel, true);
    return () => dialog.removeEventListener('cancel', cancel, true);
  }, [cancelShortcutCapture]);
  const update = async (value: Partial<UiPreferences>) => {
    // System popup/sound delivery exists only in the Windows app (host attentionRead);
    // the browser keeps in-app notices, so no browser permission is requested (T07).
    await persist({ preferences: value });
  };
  const searching = query.trim().length > 0;
  const platform = desktop ? 'desktop' : 'browser';
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  useEffect(() => { let live = true; void getShellSettings().then(value => { if (live) setFlags(value.flags ?? {}); }).catch(() => {}); return () => { live = false; }; }, []);
  const explorerSurface = explorerIntegrationSurfaceAllowed(desktop?.context.surface.kind);
  const rows = (searching ? searchSettings(query, SUPPORTED_SETTINGS, platform) : SUPPORTED_SETTINGS.filter(item => !item.searchOnly && item.section === section && (item.platform === 'all' || item.platform === platform))).filter(item => settingVisible(item, flags) && (item.id !== 'explorer-integration' || explorerSurface) && (!searching || item.id !== 'spellcheck-language' || preferences.composerSpellcheck));
  const matches = (id: string) => rows.some(item => item.id === id);
  const heading = searching ? `Search results (${rows.length})` : visibleSections.find(([id]) => id === section)?.[1];
  const HeadingIcon = searching ? Search : SECTION_ICONS[section] ?? Settings2;
  const quickAskStatusText = quickAskStatus === 'ready' ? `Ready. Press ${shortcutKeys(preferences.keybindings.quickAsk)} in any app.` : quickAskStatus === 'in-use' ? `${shortcutKeys(preferences.keybindings.quickAsk)} is used by another app. Choose another shortcut, for example Ctrl+Alt+Space.` : quickAskStatus === 'invalid' ? 'Use a shortcut with Ctrl, Alt or Win, for example Alt+Space.' : '';
  const customRows = new Set(['quick-ask-enabled', 'quick-ask-shortcut', 'harness-personalization', 'chat-width', 'word-wrap', 'harness-project-colors', 'harness-notification-controls', 'harness-accounts', 'harness-skills', 'harness-integrations', 'harness-keyboard-reference', 'harness-paired-devices', 'browser-start-page', 'app-version', 'settings-transfer', 'start-at-sign-in', 'explorer-integration', 'agent-file-protection', 'network-proxy', ...APPEARANCE_FIELDS.map(field => field.id), ...SUBSCRIPTION_CONNECTIONS.map(connection => `provider-${connection.id}`)]);
  const chooseSection = (id: string, after?: () => void) => { if (id === section) { if(id==='providers')setConnectionsOpened(true);setQuery(''); after?.(); return; } requestLeave(() => { if(id==='providers')setConnectionsOpened(true);setQuery(''); setSection(id); after?.(); }); };
  const revealTarget = (item: SupportedSettingRow) => { chooseSection(item.section, () => { if(item.targetId.startsWith('provider-'))setConnectionProvider(item.targetId.slice('provider-'.length)); setPendingTarget({targetId: item.targetId, focusLabel: item.focusLabel, focusId: item.id}); }); };
  customRows.add('harness-personal-instructions');
  const details = (item: SettingsInventoryRow): { description: string; control: ReactNode } => {
    if (item.id === 'spellcheck-language') return { description: 'Language used to check spelling.', control: <SpellcheckLanguageControl item={item} preferences={preferences} update={update} busy={busy} desktop={desktop}/> };
    if (item.id === 'thread-notifications') return { description: desktop ? preferenceRows[item.id]!.description : `${preferenceRows[item.id]!.description} Desktop notifications and sounds only work in the Windows app.`, control: <PreferenceControl item={item} preferences={preferences} update={update} busy={busy} disabled={!desktop}/> };
    if (item.id === 'in-app-notifications') return { description: preferenceRows[item.id]!.description, control: <PreferenceControl item={item} preferences={preferences} update={update} busy={busy} disabled={!desktop}/> };
    if (item.id === 'secret-scan') return { description: preferenceRows[item.id]!.description, control: <SecretScanControl enabled={preferences.secretScan} busy={busy} onChange={value => update({ secretScan: value })}/> };
    if (preferenceRows[item.id]) return { description: preferenceRows[item.id]!.description, control: <PreferenceControl item={item} preferences={preferences} update={update} busy={busy}/> };
    if (item.id.startsWith('harness-keybinding-')) { const action = item.id.slice('harness-keybinding-'.length) as keyof UiPreferences['keybindings']; return { description: desktop ? 'Focus and press a shortcut.' : "Focus and press a shortcut. Browser-reserved keys can't be used.", control: <ShortcutInput action={action} label={item.title} value={keybindingsForPlatform[action]} bindings={keybindingsForPlatform} busy={busy} save={(key, value) => void persist({ preferences: { keybindings: { [key]: value } } })}/> }; }
    if (item.id.startsWith('license-')) { const notice = DEPENDENCY_NOTICES.find(([name]) => name === item.title)!; return { description: `Version ${notice[1]} · ${notice[2]}. Complete LICENSE and NOTICE files remain in the installed package.`, control: <a href={`https://www.npmjs.com/package/${encodeURIComponent(notice[0])}/v/${notice[1]}`} target="_blank" rel="noreferrer" aria-label={`Package notice for ${notice[0]}`}>Package notice<ExternalLink size={12} aria-hidden="true" focusable="false"/></a> }; }

    switch (item.id) {
      case 'harness-local-models': return { description: `${newTaskModels.length} ${newTaskModels.length === 1 ? 'model' : 'models'} reported by connected runtimes.`, control: <button type="button" className="secondary" disabled={busy} onClick={() => void refreshModels(true)}>Refresh models</button> };
      case 'default-model': return { description: 'New conversations only. Projects can set their own default in the project panel.', control: <Select aria-label="Default model" disabled={busy || newTaskModels.length === 0} value={data.settings.modelId ?? ''} options={[{ value: '', label: 'Select model', disabled: true }, ...newTaskModels.map(model => ({ value: model.id, label: model.name }))]} onValueChange={modelId => void persist({ modelId })}/> };
      case 'harness-runtime': return { description: desktop ? 'Runs locally in the Windows app.' : '', control: <span className="settings-value">Local host</span> };
      case 'project-overview': return { description: 'Files, folders and databases.', control: <button type="button" className="secondary" onClick={addResource}>Add resource</button> };
      case 'project-model-defaults': return { description: "Set these from each project's panel.", control: null };
      case 'archive': return { description: 'Restore reopens a saved conversation without resuming its run.', control: data.counts.archivedThreads > 0 ? <span className="settings-value">{data.counts.archivedThreads} archived</span> : null };
      case 'harness-draft-transfer': return { description: '', control: <DraftTransfer references={draftReferences}/> };
      case 'harness-export-diagnostics': return { description: `Accepted event ${data.sequence} · ${data.counts.threads} threads · ${data.counts.artifacts} artifacts · ${data.counts.resources} grants · ${data.counts.uncertainOperations} uncertain operations. Credentials and file contents are excluded.`, control: <button type="button" className="secondary" disabled={busy} onClick={() => { setBusy(true); void withSettingsFocusRetention(() => guardedRefresh()).catch(cause => setError(String(cause))).finally(() => setBusy(false)); }}>Refresh settings</button> };
      case 'harness-licenses': return { description: 'Settings presentation and account selection adapted from T3 Code, pinned 8760d063. Copyright (c) 2026 T3 Tools Inc. Full MIT notice and selective source ranges/hashes: third-party/t3code.', control: <a href="https://github.com/pingdotgg/t3code/blob/8760d063e903406c8e8f695b0852c0a15fc1e00f/LICENSE" target="_blank" rel="noreferrer" aria-label="T3 Code MIT notice">MIT notice<ExternalLink size={12} aria-hidden="true" focusable="false"/></a> };
      case 'harness-hermes-license': return { description: 'Skill learning adapted from Hermes Agent. Copyright (c) 2025 Nous Research. Complete MIT notice retained in third-party/hermes-agent.', control: <a href="https://github.com/NousResearch/hermes-agent/blob/c627ec84664d43e0b18b95d9d86d8963747d56c7/LICENSE" target="_blank" rel="noreferrer" aria-label="Hermes Agent MIT notice">MIT notice<ExternalLink size={12} aria-hidden="true" focusable="false"/></a> };
      case 'harness-dependency-notices': return { description: 'Direct package notices are listed below. Full transitive distribution notices are not assembled in this interface.', control: <span className="settings-value">{DEPENDENCY_NOTICES.length} packages</span> };
      default: return { description: '', control: null };
    }
  };
  const projectDefaultRecords = <div className="settings-records">{Object.keys(preferences.projectModelDefaults).length ? Object.entries(preferences.projectModelDefaults).map(([key, entry]) => { const projectId = (() => { try { const parsed: unknown = JSON.parse(key); return Array.isArray(parsed) && typeof parsed[parsed.length - 1] === 'string' ? parsed[parsed.length - 1] as string : key; } catch { return key; } })(); const name = data.projects.find(project => project.id === projectId)?.name; return <div key={key}><strong title={name ? undefined : key}>{name ?? <span className="muted" title={key}>{key}</span>}</strong><span>{entry.modelId} · {entry.thinkingLevel ?? 'Model default'}</span><button type="button" className="quiet" aria-label={`Remove project default for ${name ?? projectId}`} disabled={busy} onClick={() => { const next = { ...preferences.projectModelDefaults }; delete next[key]; void persist({ preferences: { projectModelDefaults: next } }); }}><RotateCcw size={13} aria-hidden="true"/></button></div>; }) : <p className="settings-empty">No project defaults yet.</p>}</div>;
  const grantRecords = <div className="settings-records"><GrantResources resources={data.resources} busy={busy} setBusy={setBusy} setError={setError} refresh={guardedRefresh}/></div>;
  const archiveRecords = <div className="settings-records">{data.counts.archivedThreads !== data.archivedThreads.length && <p className="settings-empty">Showing {data.archivedThreads.length} archived conversations available in navigation. The total also includes conversations outside this list.</p>}{data.archivedThreads?.length ? data.archivedThreads.map(thread => <section className="settings-row" key={thread.id}><div className="settings-row-copy"><h2>{thread.title}</h2><p>{thread.projectName ?? 'Conversation'} · {thread.status}</p></div><button type="button" className="secondary" disabled={busy} onClick={() => { setBusy(true); void settingsOperation(() => command('thread.restore', {}, thread.id).then(guardedRefresh)).catch(cause => setError(String(cause))).finally(() => setBusy(false)); }}>Restore thread</button></section>) : <div className="settings-empty-card"><p>{data.counts.archivedThreads ? 'No archived conversations are available in navigation.' : 'No archived threads.'}</p></div>}</div>;
  return <div ref={settingsLayout} className={matches('harness-skills') ? 'settings-layout settings-skills' : 'settings-layout'} onKeyDownCapture={event => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (cancelShortcutCapture(event.target)) { event.preventDefault(); event.stopPropagation(); }
  }} onKeyDown={event => { if (searching && !event.nativeEvent.isComposing && matchesShortcut(event, chordFor('settings-clear-search'))) { event.preventDefault(); event.stopPropagation(); setQuery(''); } }}>
    <aside className="settings-navigation"><label className="settings-search"><Search size={14}/><input type="search" aria-label="Search all settings" placeholder="Search settings" value={query} onChange={event => setQuery(event.target.value)}/></label>
      <div className="settings-section-select"><Select aria-label="Settings section" value={section} options={visibleSections.map(([value, label]) => ({value, label}))} onValueChange={chooseSection}/></div>
      <nav ref={navigation} role="tablist" aria-orientation="vertical" aria-label="Settings sections" onKeyDown={event => { if (event.nativeEvent.isComposing) return; const intent = matchesShortcut(event, chordFor('settings-next-section')) ? 'next' : matchesShortcut(event, chordFor('settings-previous-section')) ? 'previous' : matchesShortcut(event, chordFor('settings-first-section')) ? 'first' : matchesShortcut(event, chordFor('settings-last-section')) ? 'last' : null; if (!intent) return; const buttons = [...event.currentTarget.querySelectorAll('button')], index = buttons.indexOf(document.activeElement as HTMLButtonElement); event.preventDefault(); const target = buttons[intent === 'first' ? 0 : intent === 'last' ? buttons.length - 1 : (index + (intent === 'next' ? 1 : -1) + buttons.length) % buttons.length]; if (!target) return; target.click(); target.focus(); }}>
        {[...new Set(visibleSections.map(([id]) => GROUPS[id] ?? id))].map(group => {
          const sections = visibleSections.filter(([id]) => (GROUPS[id] ?? id) === group);
          return <div className="settings-nav-group" key={group}>{sections.length > 1 && <h2>{group}</h2>}{sections.map(([id, label]) => {const Icon = SECTION_ICONS[id] ?? Settings2;const selectedTab = !searching && section === id, tabStop = searching ? visibleSections[0]?.[0] === id : selectedTab;return <button type="button" role="tab" id={'settings-tab-' + id} aria-controls="settings-panel" aria-selected={selectedTab} tabIndex={tabStop ? 0 : -1} key={id} className={selectedTab ? 'selected' : ''} onClick={() => chooseSection(id)} aria-current={selectedTab ? 'page' : undefined}><Icon size={17} aria-hidden="true"/><span>{label}</span></button>;})}</div>;
        })}
      </nav>
    </aside>
    <div ref={content} className="settings-content" aria-label="Settings content" role="tabpanel" id="settings-panel" aria-labelledby={'settings-tab-' + section}><div className="settings-page-heading"><span className="settings-heading-icon"><HeadingIcon size={21} aria-hidden="true"/></span><div><h1>{heading}</h1></div><span className="settings-save-state" data-state={busy ? 'saving' : saved ? 'saved' : 'idle'} role="status">{busy ? 'Saving…' : saved ? <><Check size={12}/>Saved</> : null}</span></div>
      {error && <p role="status" className="notice error-text">{error}</p>}
      {connectionsOpened && <div data-setting-id="harness-accounts" hidden={searching||section!=='providers'}><Connections snapshot={data} refresh={guardedRefresh} loadModels={refreshModels} onAuthChanged={notifyAccountAuthChanged} providerId={connectionProvider} onProviderChange={setConnectionProvider}/></div>}
      {section === 'appearance' && <div data-setting-id="harness-personalization" hidden={searching}><AppearanceSettings preferences={preferences} theme={data.settings.theme} projects={data.projects} busy={busy} save={(patch, theme, onAccepted) => persist({ preferences: patch, ...(theme ? { theme } : {}) }, onAccepted)} registerLeaveGuard={guard => { appearanceGuard.current = guard; }}/></div>}
      <DiscardAppearanceDialog open={!!leaveRequest} applying={applying} onKeep={keepEditing} onDiscard={() => { appearanceGuard.current?.discard(); const proceed = leaveRequest?.proceed; setLeaveRequest(null); proceed?.(); }} onApply={() => { const proceed = leaveRequest?.proceed; setApplying(true); void appearanceGuard.current?.apply().then(ok => { setApplying(false); if (ok) { setLeaveRequest(null); proceed?.(); } else keepEditing(); }).catch(() => { setApplying(false); keepEditing(); }); }}/>
      {searching && <>
        <div className="settings-results">
          {rows.map(item => <button type="button" key={item.id} className="settings-result" onClick={() => revealTarget(item)}><strong>{item.title}</strong><span className="settings-result-section">{item.group} · {item.sectionLabel}</span></button>)}
        </div>
        {rows.length === 0 && <p className="settings-empty">No matching settings.</p>}
      </>}
      <div style={{display: searching ? 'none' : 'contents'}}>
      {matches('harness-personal-instructions') && <PersonalInstructionsCard enabled={preferences.personalInstructionsEnabled} update={patch => void update(patch)} desktop={desktop?.bridge}/>}
      {matches('start-at-sign-in') && <StartupSettings/>}
      {matches('settings-transfer') && <section className="settings-row" data-setting-id="settings-transfer"><SettingsTransfer theme={data.settings.theme} preferences={preferences} persist={persist}/></section>}
      {desktop && matches('quick-ask-enabled') && <section className="settings-row" data-setting-id="quick-ask-enabled"><div className="settings-row-copy"><h2>Quick ask</h2><p>Press the shortcut in any app to ask Gen V1 without switching windows.</p></div><div className="settings-row-control"><button type="button" role="switch" aria-label="Quick ask" aria-checked={preferences.quickAskEnabled} disabled={busy} className="settings-switch" onClick={() => void update({ quickAskEnabled: !preferences.quickAskEnabled })}><span/></button></div></section>}
      {desktop && matches('quick-ask-shortcut') && <section className="settings-row" data-setting-id="quick-ask-shortcut"><div className="settings-row-copy"><h2>Quick ask shortcut</h2>{quickAskStatusText && <p>{quickAskStatusText}</p>}</div><div className="settings-row-control"><ShortcutInput action="quickAsk" label="Quick ask" value={keybindingsForPlatform.quickAsk} bindings={keybindingsForPlatform} busy={busy || !preferences.quickAskEnabled} save={(key, value) => void persist({ preferences: { keybindings: { [key]: value } } })}/></div></section>}
      {rows.filter(item => !customRows.has(item.id)).map(item => { const { description, control } = details(item); const row = <section key={item.id} className="settings-row" data-setting-id={item.id==='harness-runtime'?'harness-runtime-summary':item.id} tabIndex={item.id.startsWith('harness-keybinding-')?-1:undefined}><div className="settings-row-copy"><h2>{item.title}</h2>{description&&<p>{description}</p>}</div><div className="settings-row-control">{control}</div></section>; if (item.id === 'spellcheck-language') return <div key={item.id} className="settings-row-reveal" data-open={preferences.composerSpellcheck} inert={!preferences.composerSpellcheck}>{row}</div>; return item.id === 'archive' || item.id === 'project-overview' || item.id === 'project-model-defaults' ? <div key={item.id} className="settings-row-group">{row}{item.id === 'archive' ? archiveRecords : item.id === 'project-overview' ? grantRecords : projectDefaultRecords}</div> : row; })}
      {matches('explorer-integration') && explorerIntegrationSurfaceAllowed(desktop?.context.surface.kind) && desktop?.bridge.explorerIntegration && <ExplorerIntegrationRow api={desktop.bridge.explorerIntegration}/>}
      {matches('harness-keyboard-reference') && <div data-setting-id="harness-keyboard-reference"><KeyboardReference keybindings={keybindingsForPlatform} desktop={Boolean(desktop)} quickAskEnabled={preferences.quickAskEnabled}/></div>}
      {matches('harness-notification-controls') && <div data-setting-id="harness-notification-controls"><NotificationSettings preferences={preferences} busy={busy} update={update} desktop={Boolean(desktop)}/></div>}
      {matches('harness-runtime') && <details className="settings-runtime-details" data-setting-id="harness-runtime"><summary>Environment variables and advanced runtime settings</summary>{environmentSettings ?? <p className="settings-card-intro">Environment controls are unavailable in this view.</p>}</details>}
      {matches('network-proxy') && <div data-setting-id="network-proxy"><NetworkProxySettings/></div>}
      {matches('harness-skills') && <div data-setting-id="harness-skills"><SkillLibrary snapshot={data} preferences={preferences} update={update} refresh={guardedRefresh} busy={busy}/></div>}
      {matches('harness-integrations') && <div data-setting-id="harness-integrations"><IntegrationSettings/></div>}
      {matches('harness-paired-devices') && <div data-setting-id="harness-paired-devices"><PairedDevicesPanel/></div>}
      {newTaskModelError && rows.some(item => item.section === 'providers') && <p role="status" className="error-text">{newTaskModelError}</p>}
      {matches('agent-file-protection') && <AgentFileProtection projects={data.projects.map(project => ({id: `project:${project.id}`, label: project.name}))} busy={busy}/>}

      {matches('app-version') && <div data-setting-id="app-version"><p className="settings-version">Gen V1 {version} · {desktop ? 'Windows desktop' : 'Browser build'}</p><UpdateControl/></div>}
      {matches('browser-start-page') && <section className="settings-card" data-setting-id="browser-start-page"><h2>Manual browser</h2>{openBrowser ? <form onSubmit={event => { event.preventDefault(); void persist({ preferences: { browserStartUrl: browserUrl } }); }}><label className="field">Start page<input aria-label="Browser start page" type="url" placeholder="Blank page" maxLength={2048} value={browserUrl} disabled={busy} onChange={event => setBrowserUrl(event.target.value)}/></label><div className="settings-inline-controls"><button className="secondary" data-setting-id="browser-save-start-page" disabled={busy || browserUrl === preferences.browserStartUrl}>Save start page</button><button type="button" className="secondary" data-setting-id="browser-open-browser" disabled={busy} onClick={() => { setBusy(true); void openBrowser(preferences.browserStartUrl).then(close).catch(cause => setError(String(cause))).finally(() => setBusy(false)); }}>Open browser</button></div></form> : <p className="settings-card-intro">Open the manual browser from the Windows desktop workspace. Navigation, reload and stop stay in its toolbar.</p>}</section>}
      </div>
    </div>
  </div>;
}
