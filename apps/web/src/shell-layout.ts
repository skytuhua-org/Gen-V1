import { useEffect, useMemo, useState } from 'react';
import { storageKeys, readJson, writeJson } from './local-store';
import { throttleLatest } from './coalesced-updates';
import type { WorkspaceTab } from './workspace-context';

export interface ShellLayout {
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  rightPanelOpen: boolean;
  rightPanelWidth: number;
  activeTab: WorkspaceTab;
  openTabs: WorkspaceTab[];
  activeArtifactId: string | null;
  folded: Record<string, boolean>;
  /** The status card beside the conversation. */
  statusOpen: boolean;
  /** Threads shown beside the main chat. */
  beside: string[];
}

export const MAX_BESIDE = 2;

const SIDE_PANEL_TABS: readonly WorkspaceTab[] = ['diff', 'files', 'terminal', 'pull-request', 'plan', 'notes', 'artifact'];

const defaults: ShellLayout = {
  sidebarCollapsed: false,
  sidebarWidth: 256,
  rightPanelOpen: false,
  rightPanelWidth: 500,
  activeTab: 'artifact',
  openTabs: [],
  activeArtifactId: null,
  folded: {},
  statusOpen: true,
  beside: [],
};

export function readShellLayout(): ShellLayout {
  try {
    const saved = readJson<unknown>(storageKeys.shellLayoutV1, null);
    if (!saved || typeof saved !== 'object') return defaults;
    const value = saved as Partial<ShellLayout>;
    const storedOpen = Array.isArray(value.openTabs)
      ? [...new Set(value.openTabs.filter((tab): tab is WorkspaceTab => SIDE_PANEL_TABS.includes(tab)))]
      : [];
    const activeTab = value.activeTab && storedOpen.includes(value.activeTab)
      ? value.activeTab
      : storedOpen[0] ?? 'artifact';
    // The side panel starts closed on every launch; its tabs and width are kept.
    return {
      ...defaults,
      sidebarCollapsed: value.sidebarCollapsed === true,
      sidebarWidth: typeof value.sidebarWidth === 'number' && Number.isFinite(value.sidebarWidth)
        ? Math.max(232, Math.min(380, value.sidebarWidth))
        : defaults.sidebarWidth,
      rightPanelWidth: typeof value.rightPanelWidth === 'number' && Number.isFinite(value.rightPanelWidth)
        ? Math.max(280, Math.min(720, value.rightPanelWidth))
        : defaults.rightPanelWidth,
      activeTab,
      openTabs: storedOpen,
      activeArtifactId: typeof value.activeArtifactId === 'string' ? value.activeArtifactId : null,
      folded: value.folded && typeof value.folded === 'object'
        ? Object.fromEntries(Object.entries(value.folded).filter(([key, state]) => key.length < 220 && typeof state === 'boolean'))
        : {},
      statusOpen: value.statusOpen !== false,
      beside: Array.isArray(value.beside) ? [...new Set(value.beside.filter(id => typeof id === 'string'))].slice(0, MAX_BESIDE) : [],
    };
  } catch {
    return defaults;
  }
}

export function createShellLayoutWriter(write: (layout: ShellLayout) => void) {
  let latest = defaults;
  const throttled = throttleLatest(150, () => write(latest));
  return {
    queue(layout: ShellLayout) { latest = layout; throttled.queue(); },
    flush() { throttled.flush(); },
  };
}

export function useShellLayout(persist = true) {
  const [layout, setLayout] = useState(readShellLayout);
  const writer = useMemo(() => createShellLayoutWriter(value => writeJson(storageKeys.shellLayoutV1, value)), []);
  useEffect(() => { if (persist) writer.queue(layout); }, [layout, writer, persist]);
  useEffect(() => () => { if (persist) writer.flush(); }, [writer, persist]);
  return [layout, setLayout] as const;
}

export function editableShortcutTarget(target: EventTarget | null) {
  return target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .xterm-host') !== null;
}

export function matchesShortcut(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'> & { code?: string },
  shortcut: string,
) {
  const binding = shortcut.toLowerCase().trim();
  const plus = binding === '+' || binding.endsWith('++');
  const parts = (plus ? binding.slice(0, -1) : binding).split('+').map(part => part.trim());
  const rawKey = plus ? '+' : parts.at(-1);
  const key = rawKey === 'comma' ? ',' : rawKey === 'esc' ? 'escape' : rawKey;
  const modifiers = parts.slice(0, -1);
  const ctrl = modifiers.includes('ctrl');
  const meta = modifiers.includes('meta');
  const either = ctrl || modifiers.includes('mod');
  const matchesPlatform = either && meta
    ? event.ctrlKey && event.metaKey
    : either
      ? event.ctrlKey !== event.metaKey
      : meta
        ? event.metaKey && !event.ctrlKey
        : !event.ctrlKey && !event.metaKey;
  const digitKey = typeof key === 'string' && /^[1-9]$/.test(key) && (event.code === `Digit${key}` || event.code === `Numpad${key}`);
  return (event.key.toLowerCase() === key || digitKey) && matchesPlatform
    && event.shiftKey === modifiers.includes('shift') && event.altKey === modifiers.includes('alt');
}

const sidebarSearchSelector = '.search-field input, input.search-field, input[placeholder="Search"]';

function visibleSidebarSearch(input: HTMLInputElement) {
  if (!input.isConnected || input.disabled || input.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  const box = input.getBoundingClientRect();
  const style = getComputedStyle(input);
  return box.width > 0 && box.height > 0 && style.visibility === 'visible' && style.display !== 'none';
}

export function focusSidebarSearch(fallback: HTMLInputElement | null = null) {
  const target = (fallback && visibleSidebarSearch(fallback) ? fallback : null)
    ?? Array.from(document.querySelectorAll<HTMLInputElement>(sidebarSearchSelector)).find(visibleSidebarSearch);
  target?.focus({ preventScroll: true });
  target?.select();
  return target;
}
