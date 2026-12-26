import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '../packages/contracts/preferences';
import type { Snapshot } from '../packages/contracts';
import type { ThreadNavigationRow } from '../packages/contracts/shell-read-models';
import { EmptyWorkspace } from '../apps/web/src/EmptyWorkspace';
import { groupSidebarThreads, ShellSidebar } from '../apps/web/src/ShellSidebar';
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
    for (const label of ['Changes', 'Files', 'Terminal', 'Pull request', 'Plan', 'Notes']) {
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

  it('groups previously settled threads in their project, hides empty Pinned, and caps projects at 6 rows', () => {
    const rows = Array.from({ length: 8 }, (_, index) =>
      makeNavRow(`t${index}`, {
        updatedAt: `2026-11-0${index + 1}T00:00:00Z`,
        presentation: { order: index, settled: index === 0 },
      }),
    );
    const grouped = groupSidebarThreads(rows, 'recent');
    expect(grouped.pinned).toEqual([]);
    expect(grouped.projects).toHaveLength(1);
    expect(grouped.projects[0]!.rows).toHaveLength(8);
    expect(grouped.projects[0]!.rows[0]!.id).toBe('t7');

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
    expect(html).toContain('Show 2 more');
    expect(html).toContain('New thread in Alpha');
  });

  it('renders EmptyWorkspace with project picker trigger or Add project and one Connect a model CTA', () => {
    const withProject = renderToStaticMarkup(
      createElement(EmptyWorkspace, { working: false, needsSetup: true, projectName: 'Alpha', onConnect: () => {}, onProject: () => {}, onAddProject: () => {} }),
    );
    expect(withProject).toContain('What should we build in ');
    expect(withProject).toContain('Alpha');
    expect(withProject).toContain('Connect a model');
    expect(withProject).not.toContain('empty-workspace-rings');
    expect(withProject).not.toContain('empty-workspace-starters');

    const noProject = renderToStaticMarkup(
      createElement(EmptyWorkspace, { working: false, needsSetup: false, onConnect: () => {}, onProject: () => {}, onAddProject: () => {} }),
    );
    expect(noProject).toContain('What should we build?');
    expect(noProject).toContain('Add project');
    expect(noProject).not.toContain('Connect a model');
  });
});
