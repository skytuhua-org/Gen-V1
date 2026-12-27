import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '../packages/contracts/preferences';
import type { Snapshot } from '../packages/contracts';
import type { ThreadNavigationRow } from '../packages/contracts/shell-read-models';
import { EmptyWorkspace } from '../apps/web/src/EmptyWorkspace';
import { ShellSidebar } from '../apps/web/src/ShellSidebar';
import { sidebarSections, type SidebarEntry } from '../apps/web/src/sidebar-rows';
import { readShellLayout } from '../apps/web/src/shell-layout';
import { WorkspacePanel } from '../apps/web/src/WorkspacePanel';
import { WorkspaceProvider } from '../apps/web/src/workspace-context';

const makeNavRow = (id: string, overrides: Partial<ThreadNavigationRow> = {}): ThreadNavigationRow => ({
  id,
  title: `Thread ${id}`,
  projectId: 'proj-a',
  projectName: 'Alpha',
  status: 'ready',
  runId: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  presentation: { order: 0 },
  ...overrides,
});

describe('simplified app shell', () => {
  it('side panel starts closed with no open tabs and lists surfaces when empty', () => {
    const layout = readShellLayout();
    expect(layout.rightPanelOpen).toBe(false);
    expect(layout.openTabs).toEqual([]);

    const snapshot = { seq: 1, threads: [], messages: [], artifacts: [], userStates: [], data: [], requests: [], operations: [], resources: [], usage: {}, settings: { theme: 'dark', modelId: null }, activeThreadId: null } as Snapshot;
    const html = renderToStaticMarkup(
      createElement(
        WorkspaceProvider,
        {
          value: { activeArtifactId: null, requestOpenArtifact: () => {}, closeArtifact: () => {}, rightPanelOpen: true, activeTab: 'artifact', setActiveTab: () => {}, openTabs: [] },
          children: createElement(WorkspacePanel, { snapshot, preferences: DEFAULT_PREFERENCES, layout: { ...layout, rightPanelOpen: true }, setWidth: () => {} }),
        },
      ),
    );
    for (const label of ['Diff', 'Files', 'Terminal', 'Pull request', 'Plan', 'Notes']) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('Browser');
    expect(html).not.toContain('Device');

    const desktopHtml = renderToStaticMarkup(
      createElement(
        WorkspaceProvider,
        {
          value: { activeArtifactId: null, requestOpenArtifact: () => {}, closeArtifact: () => {}, rightPanelOpen: true, activeTab: 'artifact', setActiveTab: () => {}, openTabs: [] },
          children: createElement(WorkspacePanel, { snapshot, preferences: DEFAULT_PREFERENCES, layout: { ...layout, rightPanelOpen: true }, setWidth: () => {}, onOpenBrowser: () => {} }),
        },
      ),
    );
    expect(desktopHtml).toContain('Browser');
  });

  it('lists threads newest first and moves week-old ones to a closed Older shelf', () => {
    const day = 86_400_000, now = Date.now();
    const rows = [30, 0, 20, 1].map((age, index) =>
      makeNavRow(`t${age}`, { updatedAt: new Date(now - age * day).toISOString(), presentation: { order: index, settled: age === 0 } }),
    );
    const ids = (entries: SidebarEntry[]) => entries.map(entry => entry.group ? entry.group.id : entry.thread.id);
    const listed = sidebarSections(rows, now);
    expect(listed.pinned).toEqual([]);
    expect(ids(listed.recent)).toEqual(['t0', 't1']);
    expect(ids(listed.older)).toEqual(['t20', 't30']);
    expect(ids(sidebarSections(rows, now, 't30').recent)).toEqual(['t0', 't1', 't30']);

    const html = renderToStaticMarkup(
      createElement(ShellSidebar, {
        elementRef: createRef<HTMLElement>(),
        searchRef: createRef<HTMLInputElement>(),
        mobile: false,
        open: true,
        layout: readShellLayout(),
        preferences: DEFAULT_PREFERENCES,
        matching: rows,
        loaded: true,
        creating: false,
        search: '',
        setSearch: () => {},
        close: () => {},
        toggleCollapsed: () => {},
        setFolded: () => {},
        select: () => {},
        create: () => {},
        settings: () => {},
        presentation: async () => true,
        rename: () => {},
        archive: () => {},
      }),
    );
    expect(html).not.toContain('Pinned');
    expect(html).not.toContain('Settled');
    expect(html).not.toContain('Working');
    expect(html).toMatch(/<button type="button" aria-expanded="false"><span>Older<\/span><small>2<\/small>/);
  });

  it('renders EmptyWorkspace with a project picker trigger and one Connect a model CTA', () => {
    const withProject = renderToStaticMarkup(
      createElement(EmptyWorkspace, { needsSetup: true, projectName: 'Alpha', onConnect: () => {}, onProject: () => {} }),
    );
    expect(withProject).toContain('What should we build in ');
    expect(withProject).toContain('Alpha');
    expect(withProject).toContain('Connect a model');
    expect(withProject).not.toContain('empty-workspace-rings');
    expect(withProject).not.toContain('empty-workspace-starters');

    const noProject = renderToStaticMarkup(
      createElement(EmptyWorkspace, { needsSetup: false, onConnect: () => {}, onProject: () => {} }),
    );
    expect(noProject).toContain('What should we build?');
    expect(noProject).not.toContain('Connect a model');
  });
});
