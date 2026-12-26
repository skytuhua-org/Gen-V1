import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FileDiff,
  Files,
  GitPullRequest,
  Globe,
  ListTodo,
  Plus,
  SquareTerminal,
  X,
} from 'lucide-react';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import type { ArtifactRecord, Snapshot } from '../../../packages/contracts';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import { useWorkspace, type WorkspaceTab } from './workspace-context';
import type { ShellLayout } from './shell-layout';
import type { TerminalExcerptComposer } from './TerminalBody';
import { WorkspaceSurfaceBody } from './WorkspaceSurfaceBody';
import type { FileRevealRequest } from './files/file-reveal';
import { ApiError, command } from './api';
import type { workspacePanelBounds } from './panel-geometry';
import { clamp } from '../../../packages/ui-shell/format-utils';

export function ResizeHandle({
  label,
  value,
  minimum,
  maximum,
  change,
  side,
}: {
  label: string;
  value: number;
  minimum: number;
  maximum: number;
  change: (width: number) => void;
  side: 'left' | 'right';
}) {
  const cleanup = useRef<() => void>(() => {});
  const activePointer = useRef<number | null>(null);
  useEffect(() => () => cleanup.current(), []);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={Math.round(value)}
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      className={`panel-resizer panel-resizer-${side}`}
      onDoubleClick={() => change(clamp(side === 'left' ? 248 : 520, minimum, maximum))}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          change(clamp(value + (event.key === 'ArrowRight' ? 20 : -20) * (side === 'left' ? 1 : -1), minimum, maximum));
        }
      }}
      onPointerDown={event => {
        if (event.button !== 0 || activePointer.current !== null) return;
        event.preventDefault();
        const start = event.clientX;
        const pointerId = event.pointerId;
        const element = event.currentTarget;
        activePointer.current = pointerId;
        const move = (next: PointerEvent) => {
          if (next.pointerId !== pointerId) return;
          change(clamp(value + (next.clientX - start) * (side === 'left' ? 1 : -1), minimum, maximum));
        };
        let stopped = false;
        const stop = (ending?: Event) => {
          if (stopped || (ending instanceof PointerEvent && ending.pointerId !== pointerId)) return;
          stopped = true;
          activePointer.current = null;
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', stop);
          window.removeEventListener('pointercancel', stop);
          window.removeEventListener('blur', stop);
          element.removeEventListener('lostpointercapture', stop);
          if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId);
          document.documentElement.classList.remove('resizing-panel');
        };
        cleanup.current = stop;
        document.documentElement.classList.add('resizing-panel');
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', stop);
        window.addEventListener('pointercancel', stop);
        window.addEventListener('blur', stop);
        element.addEventListener('lostpointercapture', stop);
        element.setPointerCapture?.(pointerId);
      }}
    />
  );
}

function ArchivedArtifactRow({
  artifact,
  pending,
  failure,
  restore,
}: {
  artifact: ArtifactRecord;
  pending: boolean;
  failure: 'retry' | 'missing' | undefined;
  restore: (artifact: ArtifactRecord) => Promise<void>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (failure) button.current?.focus(); }, [failure]);
  return (
    <div className="workspace-archived-row" data-error={failure || undefined} data-archived-artifact={artifact.id}>
      <span className="workspace-archived-title" title={artifact.title}>{artifact.title}</span>
      {failure && (
        <span className="workspace-archived-error" role="alert">
          {failure === 'missing' ? 'The artifact is no longer available.' : 'The artifact could not be restored. Try again.'}
        </span>
      )}
      {failure !== 'missing' && (
        <button
          ref={button}
          className="workspace-archived-restore"
          disabled={pending}
          aria-label={failure ? 'Retry' : `Restore ${artifact.title}`}
          onClick={() => void restore(artifact)}
        >
          {pending ? 'Restoring…' : failure ? 'Retry' : 'Restore'}
        </button>
      )}
    </div>
  );
}

function ArchivedArtifacts({
  snapshot,
  threadId,
  refresh,
}: {
  snapshot: Snapshot;
  threadId?: string;
  refresh: (snapshot?: Snapshot) => Promise<void>;
}) {
  const workspace = useWorkspace();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [failures, setFailures] = useState<Record<string, 'retry' | 'missing'>>({});
  const [missing, setMissing] = useState<Record<string, ArtifactRecord>>({});
  const [announcement, setAnnouncement] = useState('');
  const focusArtifact = useRef<string | null>(null);
  useEffect(() => {
    const id = focusArtifact.current;
    if (!id || workspace.activeArtifactId !== id) return;
    let cancelled = false;
    let timer = 0;
    let attempts = 0;
    const focus = () => {
      if (cancelled || focusArtifact.current !== id) return;
      const button = document.querySelector<HTMLButtonElement>(
        `[data-artifact-id="${CSS.escape(id)}"].artifact-in-workspace [aria-label="Return artifact to conversation"]`,
      );
      if (button && !button.disabled) {
        button.focus({ preventScroll: true });
        focusArtifact.current = null;
        return;
      }
      if (++attempts < 40) timer = window.setTimeout(focus, 50);
      else focusArtifact.current = null;
    };
    focus();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [workspace.activeArtifactId, snapshot.seq]);

  const restore = async (artifact: ArtifactRecord) => {
    if (pendingId) return;
    setPendingId(artifact.id);
    setFailures(previous => { const next = { ...previous }; delete next[artifact.id]; return next; });
    try {
      await command('artifact.restore', { artifactId: artifact.id }, artifact.threadId);
      await refresh();
      const text = `${artifact.title} restored.`;
      setAnnouncement('');
      window.setTimeout(() => setAnnouncement(text), 0);
      focusArtifact.current = artifact.id;
      workspace.requestOpenArtifact(artifact.id);
    } catch (error) {
      await refresh().catch(() => {});
      if (error instanceof ApiError && error.code === 'INVALID_INPUT') return;
      if (error instanceof ApiError && error.code === 'NOT_FOUND') {
        setMissing(previous => ({ ...previous, [artifact.id]: artifact }));
        setFailures(previous => ({ ...previous, [artifact.id]: 'missing' }));
      } else {
        setFailures(previous => ({ ...previous, [artifact.id]: 'retry' }));
      }
    } finally {
      setPendingId(null);
    }
  };

  const archived = snapshot.artifacts
    .filter(item => item.threadId === threadId && item.lifecycle === 'archived')
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.title.localeCompare(right.title, undefined, { numeric: true }));
  const rows = [...archived, ...Object.values(missing).filter(item => !archived.some(artifact => artifact.id === item.id))];
  if (!rows.length && !announcement) return null;
  return (
    <>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
      {rows.length > 0 && (
        <section className="workspace-archived" aria-labelledby="workspace-archived-heading">
          <h2 id="workspace-archived-heading">Archived</h2>
          {rows.map(artifact => (
            <ArchivedArtifactRow
              key={artifact.id}
              artifact={artifact}
              pending={pendingId === artifact.id}
              failure={failures[artifact.id]}
              restore={restore}
            />
          ))}
        </section>
      )}
    </>
  );
}

const SURFACE_OPTIONS: readonly { tab: WorkspaceTab; label: string; icon: ReactNode; shortcut: string }[] = [
  { tab: 'terminal', label: 'Terminal', icon: <SquareTerminal size={16} aria-hidden="true" />, shortcut: 'T' },
  { tab: 'files', label: 'Files', icon: <Files size={16} aria-hidden="true" />, shortcut: 'F' },
  { tab: 'diff', label: 'Diff', icon: <FileDiff size={16} aria-hidden="true" />, shortcut: 'D' },
  { tab: 'pull-request', label: 'Pull request', icon: <GitPullRequest size={16} aria-hidden="true" />, shortcut: 'P' },
  { tab: 'plan', label: 'Plan', icon: <ListTodo size={16} aria-hidden="true" />, shortcut: 'L' },
  { tab: 'notes', label: 'Notes', icon: <BookOpen size={16} aria-hidden="true" />, shortcut: 'N' },
];

const TAB_LABELS: Partial<Record<WorkspaceTab, string>> = {
  diff: 'Diff',
  files: 'Files',
  terminal: 'Terminal',
  'pull-request': 'Pull request',
  plan: 'Plan',
  notes: 'Notes',
  artifact: 'Artifact',
};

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

  useEffect(() => () => { if (programmaticTimer.current) clearTimeout(programmaticTimer.current); }, []);

  useLayoutEffect(() => {
    const body = content.current;
    const owner = body?.closest<HTMLElement>('.shell-workarea[data-tool-layout]');
    if (!body || !owner) return;
    const keys = ['left', 'top', 'width', 'height'] as const;
    let frame = 0;
    let last = '';
    const measure = () => {
      const rect = body.getBoundingClientRect();
      const bounds = owner.getBoundingClientRect();
      const left = Math.max(0, rect.left, bounds.left) + 12;
      const top = Math.max(0, rect.top, bounds.top) + 12;
      const right = Math.min(innerWidth, rect.right, bounds.right) - 12;
      const bottom = Math.min(innerHeight, rect.bottom, bounds.bottom) - 12;
      const values = [left, top, Math.max(0, right - left), Math.max(0, bottom - top)];
      const key = JSON.stringify(values);
      if (key !== last) {
        last = key;
        keys.forEach((name, index) => owner.style.setProperty(`--artifact-dock-${name}`, `${values[index]}px`));
        owner.dataset.artifactDockReady = String(values[2] > 0 && values[3] > 0);
      }
      if (body.parentElement?.getAnimations().some(animation => animation.playState === 'running')) schedule();
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); }); };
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
  }, [workspace.activeTab, workspace.activeArtifactId]);

  const openTabs = workspace.openTabs ?? layout.openTabs;
  const activeArtifact = snapshot.artifacts.find(
    item => item.threadId === threadId && item.lifecycle === 'active' && item.id === workspace.activeArtifactId,
  );
  const labelFor = (tab: WorkspaceTab) =>
    tab === 'artifact' && activeArtifact ? activeArtifact.title : TAB_LABELS[tab] ?? tab;

  const focusTabWhenReady = (id: WorkspaceTab) => {
    let attempts = 0;
    const attempt = () => {
      const element = document.getElementById(`workspace-tab-${id}`);
      if (element) {
        element.focus({ preventScroll: true });
        if (document.activeElement === element) return;
      }
      if (++attempts < 8) requestAnimationFrame(attempt);
    };
    requestAnimationFrame(attempt);
  };

  const openSurface = (tab: WorkspaceTab) => {
    workspace.openTab?.(tab);
    focusTabWhenReady(tab);
  };

  const closeSurfaceTab = (id: WorkspaceTab) => {
    workspace.closeTab?.(id);
    const remaining = openTabs.filter(tab => tab !== id);
    if (remaining.length) focusTabWhenReady(workspace.activeTab === id ? remaining[remaining.length - 1]! : workspace.activeTab);
    else regionRef?.current?.focus({ preventScroll: true });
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
      setOverflowEnd(value => value === end ? value : end);
      setOverflowStart(value => value === start ? value : start);
      setStripMetrics(value =>
        value.clientWidth === strip.clientWidth && value.scrollWidth === strip.scrollWidth
          ? value
          : { clientWidth: strip.clientWidth, scrollWidth: strip.scrollWidth },
      );
    };
    const scrolled = () => { if (!programmaticScroll.current) userScrolled.current = true; mark(); };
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
    strip.scrollBy({ left: direction * 160, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };

  useLayoutEffect(() => {
    const strip = tabStrip.current;
    if (!strip) return;
    const key = `${workspace.activeTab}:${openTabs.length}`;
    if (revealKey.current !== key) {
      revealKey.current = key;
      userScrolled.current = false;
    }
    if (userScrolled.current) return;
    const tab = strip.querySelector<HTMLElement>(`#workspace-tab-${workspace.activeTab}`);
    if (!tab) return;
    const item = tab.closest<HTMLElement>('.workspace-tab-item') ?? tab;
    const tr = item.getBoundingClientRect();
    const sr = strip.getBoundingClientRect();
    if (tr.left >= sr.left && tr.right <= sr.right) return;
    programmaticScroll.current = true;
    if (programmaticTimer.current) clearTimeout(programmaticTimer.current);
    programmaticTimer.current = setTimeout(() => { programmaticScroll.current = false; programmaticTimer.current = null; }, 700);
    item.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [workspace.activeTab, openTabs.length, stripMetrics.clientWidth, stripMetrics.scrollWidth]);

  const onStripKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const tabElement = (event.target as HTMLElement).closest<HTMLElement>('[role="tab"]');
    const tabId = tabElement?.id.startsWith('workspace-tab-') ? tabElement.id.slice(14) as WorkspaceTab : undefined;
    if (tabId && event.key === 'Delete') {
      event.preventDefault();
      closeSurfaceTab(tabId);
      return;
    }
    const index = openTabs.indexOf(workspace.activeTab);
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
    ...SURFACE_OPTIONS.map(({ tab, label }) => ({
      id: `add-${tab}`,
      label,
      checked: openTabs.includes(tab) && workspace.activeTab === tab,
      onSelect: () => openSurface(tab),
    })),
    ...(onOpenBrowser ? [{ id: 'add-browser', label: 'Browser', onSelect: onOpenBrowser }] : []),
  ];

  const showEmptyList = openTabs.length === 0 || (workspace.activeTab === 'artifact' && !activeArtifact);

  const surfaces = [
    ...(onOpenBrowser ? [{ label: 'Browser', icon: <Globe size={16} aria-hidden="true" />, shortcut: 'B', open: onOpenBrowser }] : []),
    ...SURFACE_OPTIONS.map(({ tab, ...option }) => ({ ...option, open: () => openSurface(tab) })),
  ];
  const surfaceList = (
    <section className="workspace-launcher" aria-label="Side panel surfaces">
      <h3>Open a surface</h3>
      {surfaces.map(({ label, icon, shortcut, open }) => (
        <button key={label} type="button" aria-keyshortcuts={shortcut} onClick={open}>
          {icon}
          <span>{label}</span>
          <kbd aria-hidden="true">{shortcut}</kbd>
        </button>
      ))}
    </section>
  );
  // Single keys work only while the panel has focus and shows the list.
  const openByKey = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!showEmptyList || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if ((event.target as HTMLElement).closest('input,textarea,select,[contenteditable="true"],[role="menu"]')) return;
    const surface = surfaces.find(item => item.shortcut.toLowerCase() === event.key.toLowerCase());
    if (surface) { event.preventDefault(); surface.open(); }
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
          <button type="button" className="workspace-tab-scroll" tabIndex={-1} aria-label="Scroll workspace views backward" onMouseDown={event => event.preventDefault()} onClick={() => scrollStrip(-1)}>
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
        )}
        <div ref={tabStrip} role="tablist" aria-label="Workspace views" onKeyDown={onStripKeyDown}>
          {openTabs.map(id => (
            <div role="presentation" className="workspace-tab-item" key={id}>
              <button
                role="tab"
                id={`workspace-tab-${id}`}
                tabIndex={workspace.activeTab === id ? 0 : -1}
                aria-selected={workspace.activeTab === id}
                aria-controls={workspace.activeTab === id ? `workspace-view-${id}` : undefined}
                onClick={() => workspace.setActiveTab(id)}
                onMouseDown={event => { if (event.button === 1) { event.preventDefault(); closeSurfaceTab(id); } }}
                title={labelFor(id)}
              >
                {labelFor(id)}
              </button>
              <button
                type="button"
                className="workspace-tab-close"
                tabIndex={workspace.activeTab === id ? 0 : -1}
                title={`Close ${labelFor(id)} tab`}
                aria-label={`Close ${labelFor(id)} tab`}
                onClick={event => { event.stopPropagation(); closeSurfaceTab(id); }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
        {overflowEnd && (
          <button type="button" className="workspace-tab-scroll" tabIndex={-1} aria-label="Scroll workspace views forward" onMouseDown={event => event.preventDefault()} onClick={() => scrollStrip(1)}>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        )}
        {openTabs.length > 0 && (
          <ActionMenu
            label="Add surface"
            icon={<Plus size={14} aria-hidden="true" />}
            iconOnly
            menuClassName="workspace-add-menu"
            open={addOpen}
            onOpenChange={setAddOpen}
            items={addItems}
          />
        )}
      </header>
      <div
        ref={content}
        className="workspace-panel-content"
        role={openTabs.length > 0 ? 'tabpanel' : undefined}
        id={openTabs.length > 0 ? `workspace-view-${workspace.activeTab}` : undefined}
        aria-labelledby={openTabs.length > 0 ? `workspace-tab-${workspace.activeTab}` : undefined}
      >
        {showEmptyList ? (
          <>
            {workspace.activeTab === 'artifact' && <ArchivedArtifacts snapshot={snapshot} threadId={threadId} refresh={refresh} />}
            {surfaceList}
          </>
        ) : workspace.activeTab === 'artifact' ? (
          <ArchivedArtifacts snapshot={snapshot} threadId={threadId} refresh={refresh} />
        ) : (
          <WorkspaceSurfaceBody
            fileReveal={fileReveal}
            onFileRevealHandled={onFileRevealHandled}
            excerptComposer={excerptComposer}
            kind={workspace.activeTab}
            binding={{
              authority: { kind: 'local' },
              ...(threadId ? { threadId } : {}),
              ...(preferredResourceId ? { resourceId: preferredResourceId } : {}),
            }}
            snapshot={snapshot}
            refresh={refresh}
            preferences={preferences}
            onConnect={onConnect}
          />
        )}
      </div>
    </aside>
  );
}
