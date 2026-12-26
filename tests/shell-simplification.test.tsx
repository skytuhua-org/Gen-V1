import { createElement, createRef } from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '../packages/contracts/preferences';
import type { Snapshot, Thread } from '../packages/contracts';
import type { ThreadNavigationRow } from '../packages/contracts/shell-read-models';
import { EmptyWorkspace } from '../apps/web/src/EmptyWorkspace';
import { groupSidebarThreads, ShellSidebar } from '../apps/web/src/ShellSidebar';
import { readShellLayout } from '../apps/web/src/shell-layout';
import { Transcript } from '../apps/web/src/Transcript';
import { WorkspacePanel } from '../apps/web/src/WorkspacePanel';
import { WorkspaceProvider } from '../apps/web/src/workspace-context';

const makeThread = (id: string, overrides: Partial<Thread> = {}): Thread => ({
  id,
  title: `Thread ${id}`,
  projectId: 'proj-a',
  projectName: 'Alpha',
  kind: 'main',
  mode: 'build',
  status: 'ready',
  runId: null,
  epoch: 0,
  modelId: null,
  sessionPath: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  ...overrides,
});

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

  it('Stop shortcut targets the open thread directly without split-pane placedThread', () => {
    const shortcutsSource = readFileSync('apps/web/src/useConversationKeyboardShortcuts.ts', 'utf8');
    expect(shortcutsSource).not.toContain('placedThread');
    expect(shortcutsSource).toContain('const owner = threadRef.current;');
    expect(shortcutsSource).toContain('stopConversation(owner, composers)');
    expect(shortcutsSource).toContain('if (matchesShortcut(event, keybindingsForPlatform.stop) && stopOwner()) event.preventDefault();');
  });

  it('keeps a background thread with a dirty widget mounted hidden when switching away', () => {
    const threadA = makeThread('a', { createdAt: '2026-11-01T00:00:00Z' });
    const threadB = makeThread('b', { createdAt: '2026-11-02T00:00:00Z' });
    const snapshot: Snapshot = {
      seq: 2,
      threads: [threadA, threadB],
      messages: [
        { id: 'm1', threadId: 'a', role: 'assistant', content: 'dirty thread message', createdAt: '2026-11-01T00:01:00Z' },
        { id: 'm2', threadId: 'b', role: 'assistant', content: 'active thread message', createdAt: '2026-11-02T00:01:00Z' },
      ],
      artifacts: [],
      userStates: [],
      data: [],
      requests: [],
      operations: [],
      resources: [],
      usage: {},
      settings: { theme: 'dark', modelId: null },
      activeThreadId: 'b',
    };
    const html = renderToStaticMarkup(
      createElement(Transcript, {
        snapshot,
        loaded: true,
        error: '',
        thread: threadB,
        activeThreadId: 'b',
        dirtyWidgets: { 'widget-1': 'a' },
        theme: 'dark',
        preferences: DEFAULT_PREFERENCES,
        models: [],
        fileRefContext: null,
        findScopeRef: createRef<HTMLDivElement>(),
        liveMessages: { current: new Set() },
        liveTurns: { current: new Set() },
        liveEntries: { current: new Set() },
        announcement: '',
        alert: '',
        onAnnouncement: () => {},
        refresh: async () => {},
        reportError: () => {},
        onDirtyWidget: () => {},
        onConnectModel: () => {},
        onSelectProject: () => {},
        onAddProject: () => {},
      }),
    );
    expect(html).toContain('dirty thread message');
    expect(html).toContain('hidden=""');
    expect(html).toContain('active thread message');
    expect(html).toContain('data-conversation-owner="b"');
  });

  it('new thread starts an empty draft in the current project without a dialog', () => {
    const appSource = readFileSync('apps/web/src/App.tsx', 'utf8');
    expect(appSource).toContain('const targetProject = projectId ?? threadRef.current?.projectId ?? draftProjectId;');
    expect(appSource).toContain('setDraftProjectId(targetProject);');
    expect(appSource).toContain('selectNow(null);');
    expect(appSource).toContain('if (!thread) return createThread(prepare, draftProjectId);');
    // startNewThread must not call openProjectSelection.
    const startBlock = appSource.slice(appSource.indexOf('const startNewThread'), appSource.indexOf('const newThreadRef'));
    expect(startBlock).not.toContain('openProjectSelection');
    expect(appSource).not.toContain('FloatingWindow');
    expect(appSource).toContain('create={projectId => void newThreadRef.current(projectId)');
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
