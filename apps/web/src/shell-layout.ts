import { useEffect, useMemo, useState } from 'react';
import { storageKeys, readJson, writeJson } from './local-store';
import { throttleLatest } from './coalesced-updates';
import type { WorkspaceTab } from './workspace-context';

export interface ShellLayout { sidebarCollapsed: boolean; sidebarWidth: number; rightPanelOpen: boolean; rightPanelWidth: number; activeTab: WorkspaceTab; openTabs: WorkspaceTab[]; pinnedTabs: WorkspaceTab[]; activeArtifactId: string | null; folded: Record<string, boolean> }
const defaults: ShellLayout = { sidebarCollapsed: false, sidebarWidth: 232, rightPanelOpen: false, rightPanelWidth: 500, activeTab: 'artifact', openTabs: ['artifact'], pinnedTabs: ['artifact'], activeArtifactId: null, folded: {} };
const WORKSPACE_TABS: WorkspaceTab[] = ['artifact', 'plan', 'files', 'diff', 'notes', 'output', 'usage', 'terminal', 'pull-request', 'linked-pull-requests'];
function orderWorkspaceTabs(openTabs: WorkspaceTab[], pinnedTabs: WorkspaceTab[]): WorkspaceTab[] {
  const open = [...new Set(openTabs.filter(tab => WORKSPACE_TABS.includes(tab)))];
  const pinned = [...new Set(pinnedTabs.filter(tab => open.includes(tab)))];
  return [...pinned, ...open.filter(tab => !pinned.includes(tab))];
}
export function pinWorkspaceTab(layout: ShellLayout, tab: WorkspaceTab, pinned: boolean): ShellLayout {
  if(!layout.openTabs.includes(tab))return layout;
  const pinnedTabs=pinned?[...layout.pinnedTabs.filter(item=>item!==tab),tab]:layout.pinnedTabs.filter(item=>item!==tab);
  const without=layout.openTabs.filter(item=>item!==tab),pinnedOpen=without.filter(item=>pinnedTabs.includes(item)),unpinned=without.filter(item=>!pinnedTabs.includes(item));
  const openTabs=pinned?orderWorkspaceTabs(layout.openTabs,pinnedTabs):[...pinnedOpen,tab,...unpinned];
  return {...layout,pinnedTabs,openTabs};
}
export function readShellLayout(): ShellLayout {
  try {
    const saved = readJson<unknown>(storageKeys.shellLayoutV1, null);
    if (!saved || typeof saved !== 'object') return defaults;
    const value = saved as Partial<ShellLayout>;
    const activeTab = WORKSPACE_TABS.includes(value.activeTab ?? ('' as WorkspaceTab)) ? value.activeTab! : 'artifact';
    const storedOpen = Array.isArray(value.openTabs) ? value.openTabs.filter((tab): tab is WorkspaceTab => WORKSPACE_TABS.includes(tab)) : [];
    const openTabs = storedOpen.includes(activeTab) ? storedOpen : [...storedOpen, activeTab];
    const storedPinned = Array.isArray(value.pinnedTabs) ? value.pinnedTabs.filter((tab): tab is WorkspaceTab => WORKSPACE_TABS.includes(tab)) : defaults.pinnedTabs;
    const pinnedTabs = [...new Set(storedPinned.filter(tab => openTabs.includes(tab)))];
    return { ...defaults, sidebarCollapsed: value.sidebarCollapsed === true, sidebarWidth: typeof value.sidebarWidth === 'number' && Number.isFinite(value.sidebarWidth) ? Math.max(232, Math.min(380, value.sidebarWidth)) : defaults.sidebarWidth,
      rightPanelOpen: value.rightPanelOpen === true, rightPanelWidth: typeof value.rightPanelWidth === 'number' && Number.isFinite(value.rightPanelWidth) ? Math.max(280, Math.min(720, value.rightPanelWidth)) : defaults.rightPanelWidth,
      activeTab, openTabs: orderWorkspaceTabs(openTabs, pinnedTabs), pinnedTabs, activeArtifactId: typeof value.activeArtifactId === 'string' ? value.activeArtifactId : null,
      folded: value.folded && typeof value.folded === 'object' ? Object.fromEntries(Object.entries(value.folded).filter(([key, state]) => key.length < 220 && typeof state === 'boolean')) : {} };
  } catch { return defaults; }
}
export function createShellLayoutWriter(write:(layout:ShellLayout)=>void) {
 let latest=defaults;
 const throttled=throttleLatest(150,()=>write(latest));
 return {queue(layout:ShellLayout){latest=layout;throttled.queue();},flush(){throttled.flush();}};
}
export function useShellLayout() {
  const [layout, setLayout] = useState(readShellLayout);
  const writer=useMemo(()=>createShellLayoutWriter(value=>writeJson(storageKeys.shellLayoutV1,value)),[]);
  useEffect(() => { writer.queue(layout); /* Panel layout remains usable without local storage. */ }, [layout,writer]);
  useEffect(() => () => writer.flush(), [writer]);
  return [layout, setLayout] as const;
}
export function editableShortcutTarget(target: EventTarget | null) {
  return target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .xterm-host') !== null;
}
export function matchesShortcut(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'> & {code?: string}, shortcut: string) {
  const binding = shortcut.toLowerCase().trim();
  // Settings records the literal plus key as '+' or a chord ending in '++'.
  const plus = binding === '+' || binding.endsWith('++');
  const parts = (plus ? binding.slice(0, -1) : binding).split('+').map(part => part.trim());
  const rawKey = plus ? '+' : parts.at(-1);
  const key = rawKey === 'comma' ? ',' : rawKey === 'esc' ? 'escape' : rawKey;
  const modifiers = parts.slice(0, -1), ctrl = modifiers.includes('ctrl'), meta = modifiers.includes('meta');
  const either = ctrl || modifiers.includes('mod');
  const matchesPlatform = either && meta ? event.ctrlKey && event.metaKey
    : either ? event.ctrlKey !== event.metaKey : meta ? event.metaKey && !event.ctrlKey : !event.ctrlKey && !event.metaKey;
  const digitKey = typeof key === 'string' && /^[1-9]$/.test(key) && (event.code === `Digit${key}` || event.code === `Numpad${key}`);
  return (event.key.toLowerCase() === key || digitKey) && matchesPlatform
    && event.shiftKey === modifiers.includes('shift') && event.altKey === modifiers.includes('alt');
}

const sidebarSearchSelector = '.search-field input, input.search-field, input[placeholder="Search"]';

function visibleSidebarSearch(input: HTMLInputElement) {
  if (!input.isConnected || input.disabled || input.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  const box = input.getBoundingClientRect(), style = getComputedStyle(input);
  return box.width > 0 && box.height > 0 && style.visibility === 'visible' && style.display !== 'none';
}

/** Focus the rendered sidebar search field, ignoring inert collapse snapshots. */
export function focusSidebarSearch(fallback: HTMLInputElement | null = null) {
  const target = (fallback && visibleSidebarSearch(fallback) ? fallback : null)
    ?? Array.from(document.querySelectorAll<HTMLInputElement>(sidebarSearchSelector)).find(visibleSidebarSearch);
  target?.focus({ preventScroll: true });
  target?.select();
  return target;
}
