import type { RefObject } from 'react';
import {
  Archive,
  Bot,
  FileText,
  FolderOpen,
  Info,
  Keyboard,
  MessageSquareText,
  Palette,
  Plug,
  Search,
  Settings2,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { Select } from '../../../packages/ui-shell/Select';
import { chordFor } from './keyboard-bindings';
import { SETTINGS_NAV_GROUPS, SETTINGS_SECTIONS, type SettingsSectionId } from './settings-inventory';
import { matchesShortcut } from './shell-layout';

export const SECTION_LABELS = Object.fromEntries(SETTINGS_SECTIONS) as Record<SettingsSectionId, string>;

export const SECTION_ICONS: Record<SettingsSectionId, typeof Settings2> = {
  general: Settings2,
  appearance: Palette,
  chat: MessageSquareText,
  'keyboard-shortcuts': Keyboard,
  providers: Bot,
  tools: Plug,
  instructions: FileText,
  projects: FolderOpen,
  'protected-files': ShieldCheck,
  environment: Terminal,
  archived: Archive,
  about: Info,
};

export function SettingsNav({
  navigationRef,
  searchInputRef,
  section,
  query,
  searching,
  onQueryChange,
  onChooseSection,
}: {
  navigationRef: RefObject<HTMLElement | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  section: SettingsSectionId;
  query: string;
  searching: boolean;
  onQueryChange: (value: string) => void;
  onChooseSection: (id: string) => void;
}) {
  return (
    <aside className="settings-navigation">
      <label className="settings-search">
        <Search size={14} aria-hidden="true" />
        <input
          ref={searchInputRef}
          type="search"
          aria-label="Search all settings"
          placeholder="Search"
          value={query}
          onChange={event => onQueryChange(event.target.value)}
        />
        {searching ? (
          <button
            type="button"
            className="settings-search-clear"
            aria-label="Clear search"
            onClick={() => {
              onQueryChange('');
              searchInputRef.current?.focus();
            }}
          >
            <X size={12} aria-hidden="true" />
          </button>
        ) : (
          <kbd className="settings-search-hint" aria-hidden="true">/</kbd>
        )}
      </label>

      <div className="settings-section-select">
        <Select
          aria-label="Settings section"
          value={section}
          options={SETTINGS_SECTIONS.map(([value, label]) => ({ value, label }))}
          onValueChange={onChooseSection}
        />
      </div>

      <nav
        ref={navigationRef}
        role="tablist"
        aria-orientation="vertical"
        aria-label="Settings sections"
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          const intent = matchesShortcut(event, chordFor('settings-next-section'))
            ? 'next'
            : matchesShortcut(event, chordFor('settings-previous-section'))
              ? 'previous'
              : matchesShortcut(event, chordFor('settings-first-section'))
                ? 'first'
                : matchesShortcut(event, chordFor('settings-last-section'))
                  ? 'last'
                  : null;
          if (!intent) return;
          const buttons = [...event.currentTarget.querySelectorAll('button')];
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          event.preventDefault();
          const target =
            buttons[
              intent === 'first'
                ? 0
                : intent === 'last'
                  ? buttons.length - 1
                  : (index + (intent === 'next' ? 1 : -1) + buttons.length) % buttons.length
            ];
          if (!target) return;
          target.click();
          target.focus();
        }}
      >
        {SETTINGS_NAV_GROUPS.map(group => (
          <div key={group.id} className="settings-nav-group">
            <span
              id={`settings-nav-group-${group.id}`}
              className={group.headingHidden ? 'sr-only' : 'settings-nav-heading'}
            >
              {group.heading}
            </span>
            {group.sections.map(id => {
              const Icon = SECTION_ICONS[id];
              const selectedTab = !searching && section === id;
              const tabStop = searching ? id === 'general' : selectedTab;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  id={`settings-tab-${id}`}
                  aria-controls="settings-panel"
                  aria-selected={selectedTab}
                  tabIndex={tabStop ? 0 : -1}
                  className={selectedTab ? 'selected' : ''}
                  aria-current={selectedTab ? 'page' : undefined}
                  onClick={() => onChooseSection(id)}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{SECTION_LABELS[id]}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
    </aside>
  );
}
