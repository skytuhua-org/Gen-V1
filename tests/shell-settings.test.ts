import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { matchesShortcut, pinWorkspaceTab, readShellLayout, type ShellLayout } from '../apps/web/src/shell-layout';
import { SETTINGS_ROWS, SETTINGS_SECTIONS, settingAvailability } from '../apps/web/src/Settings';
import { T3_SETTINGS_ROWS } from '../apps/web/src/settings-inventory';
import { contextSegments } from '../apps/web/src/ContextMeter';
import { EMPTY_USAGE } from '../packages/contracts';

afterEach(() => vi.unstubAllGlobals());

describe('recoverable browser shell layout', () => {
  it('bounds untrusted persisted dimensions and rejects unknown tabs and group states', () => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ sidebarWidth: 90000, rightPanelWidth: -8, activeTab: 'pretend-terminal', folded: { valid: true, invalid: 'yes' } }) });
    const value = readShellLayout();
    expect(value.sidebarWidth).toBe(380); expect(value.rightPanelWidth).toBe(280); expect(value.activeTab).toBe('artifact'); expect(value.folded).toEqual({ valid: true });
  });
  it('always keeps the active tab inside the open tab list', () => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ activeTab: 'diff', openTabs: ['files'] }) });
    const value = readShellLayout();
    expect(value.activeTab).toBe('diff'); expect(value.openTabs).toContain('diff');
  });
  it('clamps a persisted sidebar width below the resizable floor up to 232', () => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ sidebarWidth: 160 }) });
    expect(readShellLayout().sidebarWidth).toBe(232);
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ sidebarWidth: 248 }) });
    expect(readShellLayout().sidebarWidth).toBe(248);
  });
  it('uses a usable layout when browser storage is corrupt or unavailable', () => {
    vi.stubGlobal('localStorage', { getItem: () => '{broken' }); expect(readShellLayout().sidebarWidth).toBe(232);
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('Unavailable'); } }); expect(readShellLayout().rightPanelOpen).toBe(false);
  });
  it('restores pinned workspace tabs before unpinned tabs from persisted layout', () => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ activeTab: 'artifact', openTabs: ['plan', 'artifact', 'files'], pinnedTabs: ['artifact', 'files'] }) });
    expect(readShellLayout().openTabs).toEqual(['artifact', 'files', 'plan']);
  });
  it('moves newly pinned tabs to the pinned group and unpinned tabs to the front of unpinned tabs', () => {
    const layout: ShellLayout = { sidebarCollapsed: false, sidebarWidth: 218, rightPanelOpen: true, rightPanelWidth: 500, activeTab: 'artifact', openTabs: ['artifact', 'plan', 'files', 'diff'], pinnedTabs: ['artifact'], activeArtifactId: null, folded: {} };
    const pinned = pinWorkspaceTab(layout, 'files', true);
    expect(pinned.pinnedTabs).toEqual(['artifact', 'files']); expect(pinned.openTabs).toEqual(['artifact', 'files', 'plan', 'diff']);
    const unpinned = pinWorkspaceTab({ ...pinned, pinnedTabs: ['artifact', 'files', 'plan'], openTabs: ['artifact', 'files', 'plan', 'diff'] }, 'files', false);
    expect(unpinned.pinnedTabs).toEqual(['artifact', 'plan']); expect(unpinned.openTabs).toEqual(['artifact', 'plan', 'files', 'diff']);
  });
  it('matches Escape and platform shortcuts while preserving Shift and Alt distinctions', () => {
    const event = { key: 'Escape', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
    expect(matchesShortcut(event, 'Escape')).toBe(true);
    expect(matchesShortcut({ ...event, key: ',', metaKey: true }, 'Ctrl+Comma')).toBe(true);
    expect(matchesShortcut({ ...event, key: 'K', ctrlKey: true }, 'Ctrl+K')).toBe(true);
    expect(matchesShortcut({ ...event, key: 'K', ctrlKey: true, shiftKey: true }, 'Ctrl+K')).toBe(false);
    expect(matchesShortcut({ ...event, key: 'K', ctrlKey: true, altKey: true }, 'Ctrl+K')).toBe(false);
  });
});

describe('pinned T3 settings inventory', () => {
  it('preserves the exact pinned row content and ordering', () => {
    // Frozen before the representation change: covers every ID, title, section and search term.
    expect(createHash('sha256').update(JSON.stringify(T3_SETTINGS_ROWS)).digest('hex')).toBe('2893f2e3a1de79b9c628ac73fe7670c686088f86c9f18acce61df3936c1d727e');
  });
  it('retains the historical inventory as evidence and exposes supported consolidated navigation', () => {
    expect(T3_SETTINGS_ROWS).toHaveLength(136);
    expect(SETTINGS_SECTIONS).toHaveLength(12);
    expect(SETTINGS_ROWS.find(row=>row.id==='harness-integrations')).toMatchObject({section:'skills',title:'Bundled integrations'});
    expect(SETTINGS_SECTIONS).toContainEqual(['skills', 'Skills & Integrations']);
    expect(SETTINGS_ROWS.find(row => row.id === 'harness-skills')).toMatchObject({section:'skills',title:'Skills & learning'});
    expect(new Set(SETTINGS_ROWS.map(row => row.id)).size).toBe(SETTINGS_ROWS.length);
    for (const [section] of SETTINGS_SECTIONS) expect(SETTINGS_ROWS.some(row => row.section === section), section).toBe(true);
    expect(SETTINGS_ROWS.every(row => settingAvailability(row) === 'Registered')).toBe(true);
  });
  it('removes unsupported desktop and service placeholders from the visible index', () => {
    expect(SETTINGS_ROWS.filter(row => ['devices', 'snap-shot', 'scheduled-tasks', 'secrets', 'worktrees', 'source-control', 'access'].includes(row.section))).toEqual([]);
    expect(settingAvailability(SETTINGS_ROWS.find(row => row.id === 'chat-width')!)).toBe('Registered');
    expect(SETTINGS_ROWS.some(row => row.id === 'delete-confirmation')).toBe(false);
  });
});

describe('reported context measurements', () => {
  it('keeps unknown context unknown', () => {
    expect(contextSegments(EMPTY_USAGE)).toBeNull();
    expect(contextSegments({ ...EMPTY_USAGE, contextTokens: 30 })).toBeNull();
  });
  it('uses reported categories without fabricating an unreported remainder', () => {
    const value = contextSegments({ ...EMPTY_USAGE, contextTokens: 42000, contextWindow: 100000, contextBreakdown: [{ label: 'System', tokens: 14000 }, { label: 'Conversation', tokens: 20000 }] })!;
    expect(value.ratio).toBe(42); expect(value.free).toBeUndefined(); expect(value.categorized).toBe(true);
    expect(value.categories.map(item => [item.label, item.tokens])).toEqual([['System', 14000], ['Messages', 20000]]);
    expect(value.categories[0].width).toBeCloseTo(14);
  });
  it('rejects inconsistent partitions without fabricating categories', () => {
    const value = contextSegments({ ...EMPTY_USAGE, contextTokens: 20, contextWindow: 100, contextBreakdown: [{ label: 'Impossible', tokens: 90 }] })!;
    expect(value.categorized).toBe(false); expect(value.categories).toEqual([]);
  });
});
