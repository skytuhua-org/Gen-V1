import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Archive, ChevronLeft, ChevronRight, Globe, Plus, X } from 'lucide-react';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import type { Snapshot } from '../../../packages/contracts';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import { useWorkspace, type WorkspaceTab } from './workspace-context';
import type { ShellLayout } from './shell-layout';
import type { TerminalExcerptComposer } from './TerminalBody';
import { WorkspaceSurfaceBody } from './WorkspaceSurfaceBody';
import type { FileRevealRequest } from './files/file-reveal';
import type { workspacePanelBounds } from './panel-geometry';
import {
  ArchivedArtifacts,
  ResizeHandle,
  SURFACE_OPTIONS,
  SurfaceLauncher,
  TAB_LABELS,
  surfaceListEntries,
  tabIcon,
} from './WorkspacePanelParts';

export { ResizeHandle };

export function WorkspacePanel({
  snapshot,
  threadId,
  preferences,
  layout,
  setWidth,
  resizeBounds,
  preferredResourceId,
  refresh = async () => {},
  excerptComposer,
  leaving = false,
  onLeave,
  fileReveal,
  onFileRevealHandled,
  onConnect,
  regionRef,
  onOpenBrowser,
}: {
  regionRef?: RefObject<HTMLElement | null>;
  fileReveal?: FileRevealRequest | null;
  onFileRevealHandled?: (id: number) => void;
  onConnect?: () => void;
  onOpenBrowser?: () => void;
  excerptComposer?: TerminalExcerptComposer;
  leaving?: boolean;
  onLeave?: () => void;
  refresh?: () => Promise<void>;
  preferredResourceId?: string;
  snapshot: Snapshot;
  threadId?: string;
  preferences: UiPreferences;
  layout: ShellLayout;
  setWidth: (width: number) => void;
  resizeBounds?: ReturnType<typeof workspacePanelBounds>;
}) {
  const workspace = useWorkspace();
  const content = useRef<HTMLDivElement>(null);
  const tabStrip = useRef<HTMLDivElement>(null);
  const userScrolled = useRef(false);
  const programmaticScroll = useRef(false);
  const programmaticTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const panelWidth = useRef(-1);
  const revealKey = useRef('');
  const [overflowStart, setOverflowStart] = useState(false);
  const [overflowEnd, setOverflowEnd] = useState(false);
  const [stripMetrics, setStripMetrics] = useState({ clientWidth: 0, scrollWidth: 0 });
  const [addOpen, setAddOpen] = useState(false);

  useEffect(() => () => {
    if (programmaticTimer.current) clearTimeout(programmaticTimer.current);
  }, []);

  const artifacts = snapshot.artifacts.filter(item => item.threadId === threadId);
  const activeArtifact = artifacts.find(item => item.lifecycle === 'active' && item.id === workspace.activeArtifactId);
  const hasArchived = artifacts.some(item => item.lifecycle === 'archived');
  // The artifact tab belongs to one chat; without an artifact it lists what this chat has archived.
  const artifactTab = workspace.activeArtifactId ? artifacts.some(item => item.id === workspace.activeArtifactId) : hasArchived;
  const openTabs = (workspace.openTabs ?? layout.openTabs).filter(tab => tab !== 'artifact' || artifactTab);
  const activeTab = workspace.activeTab === 'artifact' && !artifactTab ? openTabs.at(-1) ?? 'artifact' : workspace.activeTab;
  const showsArtifact = activeTab === 'artifact' && Boolean(activeArtifact);

  useLayoutEffect(() => {
    const body = content.current;
    const owner = body?.closest<HTMLElement>('.shell-workarea[data-tool-layout]');
    // An artifact of another chat on screen must not cover this chat's tabs.
    if (!body || !owner || !showsArtifact) return;
    const keys = ['left', 'top', 'width', 'height'] as const;
    let frame = 0;
    let last = '';
    const measure = () => {
      const rect = body.getBoundingClientRect();
      const bounds = owner.getBoundingClientRect();
      const left = Math.max(0, rect.left, bounds.left);
      const top = Math.max(0, rect.top, bounds.top);
      const right = Math.min(innerWidth, rect.right, bounds.right);
      const bottom = Math.min(innerHeight, rect.bottom, bounds.bottom);
      const values = [left, top, Math.max(0, right - left), Math.max(0, bottom - top)];
      const key = JSON.stringify(values);
      if (key !== last) {
        last = key;
        keys.forEach((name, index) => owner.style.setProperty(`--artifact-dock-${name}`, `${values[index]}px`));
        owner.dataset.artifactDockReady = String(values[2] > 0 && values[3] > 0);
      }
      if (body.parentElement?.getAnimations().some(animation => animation.playState === 'running')) schedule();
    };
    const schedule = () => {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          measure();
        });
      }
    };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(body);
    observer.observe(owner);
    if (body.parentElement) observer.observe(body.parentElement);
    const motionEvents = ['animationstart', 'animationend', 'animationcancel', 'transitionrun', 'transitionend', 'transitioncancel'];
    motionEvents.forEach(name => body.parentElement?.addEventListener(name, schedule));
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    document.fonts?.addEventListener('loadingdone', schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      motionEvents.forEach(name => body.parentElement?.removeEventListener(name, schedule));
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      document.fonts?.removeEventListener('loadingdone', schedule);
      delete owner.dataset.artifactDockReady;
      keys.forEach(name => owner.style.removeProperty(`--artifact-dock-${name}`));
    };
  }, [showsArtifact, workspace.activeArtifactId]);

  const labelFor = (tab: WorkspaceTab) =>
    tab !== 'artifact' ? TAB_LABELS[tab] ?? tab : activeArtifact ? activeArtifact.title : hasArchived ? 'Archived' : TAB_LABELS.artifact!;

  const enterTerminal = (tab: HTMLElement) => {
    const until = Date.now() + 5000;
    const attempt = () => {
      // Whoever moved on in the meantime keeps their place.
      if (document.activeElement !== tab) return;
      const input = content.current?.querySelector<HTMLElement>('textarea[aria-label="Terminal input"]');
      if (input) input.focus({ preventScroll: true });
      else if (Date.now() < until) setTimeout(attempt, 50);
    };
    attempt();
  };

  const focusTabWhenReady = (id: WorkspaceTab, enter = false) => {
    let attempts = 0;
    const attempt = () => {
      const element = document.getElementById(`workspace-tab-${id}`);
      if (element) {
        element.focus({ preventScroll: true });
        if (document.activeElement === element) {
          if (enter && id === 'terminal') enterTerminal(element);
          return;
        }
      }
      if (++attempts < 8) requestAnimationFrame(attempt);
    };
    requestAnimationFrame(attempt);
  };

  const openSurface = (tab: WorkspaceTab) => {
    workspace.openTab?.(tab);
    focusTabWhenReady(tab, true);
  };

  const closeSurfaceTab = (id: WorkspaceTab) => {
    workspace.closeTab?.(id);
    const remaining = openTabs.filter(tab => tab !== id);
    if (remaining.length) {
      focusTabWhenReady(activeTab === id ? remaining[remaining.length - 1]! : activeTab);
    } else {
      regionRef?.current?.focus({ preventScroll: true });
    }
  };

  useLayoutEffect(() => {
    const strip = tabStrip.current;
    if (!strip) return;
    const mark = () => {
      const width = strip.parentElement?.clientWidth ?? 0;
      if (panelWidth.current !== width) {
        panelWidth.current = width;
        userScrolled.current = false;
      }
      const end = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
      const start = strip.scrollLeft > 1;
      strip.dataset.overflowEnd = String(end);
      strip.dataset.overflowStart = String(start);
      setOverflowEnd(value => (value === end ? value : end));
      setOverflowStart(value => (value === start ? value : start));
      setStripMetrics(value =>
        value.clientWidth === strip.clientWidth && value.scrollWidth === strip.scrollWidth
          ? value
          : { clientWidth: strip.clientWidth, scrollWidth: strip.scrollWidth },
      );
    };
    const scrolled = () => {
      if (!programmaticScroll.current) userScrolled.current = true;
      mark();
    };
    const wheel = (event: WheelEvent) => {
      if (strip.scrollWidth > strip.clientWidth && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        userScrolled.current = true;
        strip.scrollLeft += event.deltaY;
      }
    };
    mark();
    strip.addEventListener('scroll', scrolled);
    strip.addEventListener('wheel', wheel);
    const observer = new ResizeObserver(mark);
    observer.observe(strip);
    return () => {
      strip.removeEventListener('scroll', scrolled);
      strip.removeEventListener('wheel', wheel);
      observer.disconnect();
    };
  }, [openTabs.length]);

  const scrollStrip = (direction: number) => {
    const strip = tabStrip.current;
    if (!strip) return;
    userScrolled.current = true;
    strip.scrollBy({
      left: direction * 160,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  };

  useLayoutEffect(() => {
    const strip = tabStrip.current;
    if (!strip) return;
    const key = `${activeTab}:${openTabs.length}`;
    if (revealKey.current !== key) {
      revealKey.current = key;
      userScrolled.current = false;
    }
    if (userScrolled.current) return;
    const tab = strip.querySelector<HTMLElement>(`#workspace-tab-${activeTab}`);
    if (!tab) return;
    const item = tab.closest<HTMLElement>('.workspace-tab-item') ?? tab;
    const tr = item.getBoundingClientRect();
    const sr = strip.getBoundingClientRect();
    if (tr.left >= sr.left && tr.right <= sr.right) return;
    programmaticScroll.current = true;
    if (programmaticTimer.current) clearTimeout(programmaticTimer.current);
    programmaticTimer.current = setTimeout(() => {
      programmaticScroll.current = false;
      programmaticTimer.current = null;
    }, 700);
    item.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }, [activeTab, openTabs.length, stripMetrics.clientWidth, stripMetrics.scrollWidth]);

  const onStripKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const tabElement = (event.target as HTMLElement).closest<HTMLElement>('[role="tab"]');
    const tabId = tabElement?.id.startsWith('workspace-tab-') ? (tabElement.id.slice(14) as WorkspaceTab) : undefined;
    if (tabId && event.key === 'Delete') {
      event.preventDefault();
      closeSurfaceTab(tabId);
      return;
    }
    const index = openTabs.indexOf(activeTab);
    if (index < 0) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % openTabs.length;
    else if (event.key === 'ArrowLeft') next = (index + openTabs.length - 1) % openTabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = openTabs.length - 1;
    else return;
    event.preventDefault();
    const id = openTabs[next]!;
    workspace.setActiveTab(id);
    tabStrip.current?.querySelector<HTMLElement>(`#workspace-tab-${id}`)?.focus();
  };

  const addItems = [
    ...SURFACE_OPTIONS.map(({ tab, label, icon }) => ({
      id: `add-${tab}`,
      label,
      icon,
      checked: openTabs.includes(tab) && activeTab === tab,
      onSelect: () => openSurface(tab),
    })),
    ...(hasArchived ? [{
      id: 'add-archived',
      label: 'Archived',
      icon: <Archive size={15} aria-hidden="true" />,
      checked: activeTab === 'artifact' && !activeArtifact,
      // No artifact picked: the tab lists the archived ones.
      onSelect: () => { workspace.requestOpenArtifact(''); focusTabWhenReady('artifact'); },
    }] : []),
    ...(onOpenBrowser ? [{ id: 'add-browser', label: 'Browser', icon: <Globe size={15} aria-hidden="true" />, onSelect: onOpenBrowser }] : []),
  ];

  const showEmptyList = openTabs.length === 0 || (activeTab === 'artifact' && !activeArtifact);

  const surfaces = surfaceListEntries(openSurface, onOpenBrowser);
  const surfaceList = <SurfaceLauncher surfaces={surfaces} />;

  // Single keys work only while the panel has focus and shows the list.
  const openByKey = (event: React.KeyboardEvent<HTMLElement>) => {
    if (
      openTabs.length > 0 ||
      event.defaultPrevented ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    ) {
      return;
    }
    if ((event.target as HTMLElement).closest('input,textarea,select,[contenteditable="true"],[role="menu"]')) return;
    const surface = surfaces.find(item => item.shortcut.toLowerCase() === event.key.toLowerCase());
    if (surface) {
      event.preventDefault();
      surface.open();
    }
  };

  return (
    <aside
      ref={regionRef}
      className="workspace-right"
      role={regionRef ? 'region' : undefined}
      tabIndex={-1}
      inert={regionRef ? leaving || undefined : undefined}
      aria-label="Workspace panel"
      data-state={leaving ? 'closed' : undefined}
      onKeyDown={openByKey}
      onAnimationEnd={event => {
        if (leaving && event.target === event.currentTarget && event.animationName === 'panel-exit') onLeave?.();
      }}
    >
      {!resizeBounds?.stacked && (
        <ResizeHandle
          label="Resize workspace panel"
          value={resizeBounds?.width ?? layout.rightPanelWidth}
          minimum={resizeBounds?.minimum ?? 280}
          maximum={resizeBounds?.maximum ?? 720}
          side="right"
          change={setWidth}
        />
      )}
      <header className="workspace-right-header">
        {overflowStart && (
          <button
            type="button"
            className="workspace-tab-scroll"
            tabIndex={-1}
            aria-label="Scroll workspace views backward"
            onMouseDown={event => event.preventDefault()}
            onClick={() => scrollStrip(-1)}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
        )}
        <div ref={tabStrip} role="tablist" aria-label="Workspace views" onKeyDown={onStripKeyDown}>
          {openTabs.map(id => (
            <div
              role="presentation"
              className="workspace-tab-item"
              data-active={activeTab === id || undefined}
              key={id}
            >
              <button
                role="tab"
                id={`workspace-tab-${id}`}
                tabIndex={activeTab === id ? 0 : -1}
                aria-selected={activeTab === id}
                aria-controls={activeTab === id ? `workspace-view-${id}` : undefined}
                onClick={event => {
                  workspace.setActiveTab(id);
                  if (event.detail && id === 'terminal') focusTabWhenReady(id, true);
                }}
                onMouseDown={event => {
                  if (event.button === 1) {
                    event.preventDefault();
                    closeSurfaceTab(id);
                  }
                }}
                title={labelFor(id)}
              >
                <span className="workspace-tab-icon">{tabIcon(id)}</span>
                <span className="workspace-tab-label">{labelFor(id)}</span>
              </button>
              <button
                type="button"
                className="workspace-tab-close"
                tabIndex={activeTab === id ? 0 : -1}
                title={`Close ${labelFor(id)} tab`}
                aria-label={`Close ${labelFor(id)} tab`}
                onClick={event => {
                  event.stopPropagation();
                  closeSurfaceTab(id);
                }}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
        {overflowEnd && (
          <button
            type="button"
            className="workspace-tab-scroll"
            tabIndex={-1}
            aria-label="Scroll workspace views forward"
            onMouseDown={event => event.preventDefault()}
            onClick={() => scrollStrip(1)}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        )}
        <ActionMenu
          label="Add surface"
          title="Add surface"
          icon={<Plus size={14} aria-hidden="true" />}
          iconOnly
          menuClassName="workspace-add-menu"
          open={addOpen}
          onOpenChange={setAddOpen}
          items={addItems}
        />
      </header>
      <div
        ref={content}
        className="workspace-panel-content"
        role={openTabs.length > 0 ? 'tabpanel' : undefined}
        id={openTabs.length > 0 ? `workspace-view-${activeTab}` : undefined}
        aria-labelledby={openTabs.length > 0 ? `workspace-tab-${activeTab}` : undefined}
      >
        {showEmptyList ? (
          <div className="workspace-panel-empty-wrap">
            {activeTab === 'artifact' && (
              <ArchivedArtifacts snapshot={snapshot} threadId={threadId} refresh={refresh} />
            )}
            {openTabs.length === 0 && surfaceList}
          </div>
        ) : activeTab === 'artifact' ? (
          <ArchivedArtifacts snapshot={snapshot} threadId={threadId} refresh={refresh} />
        ) : (
          <WorkspaceSurfaceBody
            fileReveal={fileReveal}
            onFileRevealHandled={onFileRevealHandled}
            excerptComposer={excerptComposer}
            kind={activeTab}
            binding={{
              authority: { kind: 'local' },
              ...(threadId ? { threadId } : {}),
              ...(preferredResourceId ? { resourceId: preferredResourceId } : {}),
            }}
            snapshot={snapshot}
            refresh={refresh}
            preferences={preferences}
            onConnect={onConnect}
            onOpenTool={activeTab === 'diff' ? kind => openSurface(kind as WorkspaceTab) : undefined}
          />
        )}
      </div>
    </aside>
  );
}
