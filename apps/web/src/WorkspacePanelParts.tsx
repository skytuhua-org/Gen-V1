import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BookOpen,
  FileDiff,
  FileText,
  Files,
  GitPullRequest,
  Globe,
  ListTodo,
  SquareTerminal,
} from 'lucide-react';
import type { ArtifactRecord, Snapshot } from '../../../packages/contracts';
import { ApiError, command } from './api';
import { useWorkspace, type WorkspaceTab } from './workspace-context';
import { clamp } from '../../../packages/ui-shell/format-utils';

export const SURFACE_OPTIONS: readonly { tab: WorkspaceTab; label: string; icon: ReactNode; shortcut: string }[] = [
  { tab: 'terminal', label: 'Terminal', icon: <SquareTerminal size={15} aria-hidden="true" />, shortcut: 'T' },
  { tab: 'files', label: 'Files', icon: <Files size={15} aria-hidden="true" />, shortcut: 'F' },
  { tab: 'diff', label: 'Diff', icon: <FileDiff size={15} aria-hidden="true" />, shortcut: 'D' },
  { tab: 'pull-request', label: 'Pull request', icon: <GitPullRequest size={15} aria-hidden="true" />, shortcut: 'P' },
  { tab: 'plan', label: 'Plan', icon: <ListTodo size={15} aria-hidden="true" />, shortcut: 'L' },
  { tab: 'notes', label: 'Notes', icon: <BookOpen size={15} aria-hidden="true" />, shortcut: 'N' },
];

export const TAB_LABELS: Partial<Record<WorkspaceTab, string>> = {
  diff: 'Diff',
  files: 'Files',
  terminal: 'Terminal',
  'pull-request': 'Pull request',
  plan: 'Plan',
  notes: 'Notes',
  artifact: 'Artifact',
};

export function tabIcon(tab: WorkspaceTab): ReactNode {
  switch (tab) {
    case 'terminal':
      return <SquareTerminal size={13} aria-hidden="true" />;
    case 'files':
      return <Files size={13} aria-hidden="true" />;
    case 'diff':
      return <FileDiff size={13} aria-hidden="true" />;
    case 'pull-request':
    case 'linked-pull-requests':
      return <GitPullRequest size={13} aria-hidden="true" />;
    case 'plan':
      return <ListTodo size={13} aria-hidden="true" />;
    case 'notes':
      return <BookOpen size={13} aria-hidden="true" />;
    default:
      return <FileText size={13} aria-hidden="true" />;
  }
}

export function surfaceListEntries(openSurface: (tab: WorkspaceTab) => void, onOpenBrowser?: () => void) {
  return [
    ...(onOpenBrowser
      ? [{ label: 'Browser', icon: <Globe size={15} aria-hidden="true" />, shortcut: 'B', open: onOpenBrowser }]
      : []),
    ...SURFACE_OPTIONS.map(({ tab, ...option }) => ({ ...option, open: () => openSurface(tab) })),
  ];
}

export function SurfaceLauncher({ surfaces }: { surfaces: ReturnType<typeof surfaceListEntries> }) {
  return (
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
}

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
          change(
            clamp(
              value + (event.key === 'ArrowRight' ? 20 : -20) * (side === 'left' ? 1 : -1),
              minimum,
              maximum,
            ),
          );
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
  useEffect(() => {
    if (failure) button.current?.focus();
  }, [failure]);
  return (
    <div
      className="workspace-archived-row"
      data-error={failure || undefined}
      data-archived-artifact={artifact.id}
    >
      <span className="workspace-archived-title" title={artifact.title}>
        {artifact.title}
      </span>
      {failure && (
        <span className="workspace-archived-error" role="alert">
          {failure === 'missing'
            ? 'This artifact is no longer available.'
            : 'Could not restore this artifact. Try again.'}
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

export function ArchivedArtifacts({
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
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [workspace.activeArtifactId, snapshot.seq]);

  const restore = async (artifact: ArtifactRecord) => {
    if (pendingId) return;
    setPendingId(artifact.id);
    setFailures(previous => {
      const next = { ...previous };
      delete next[artifact.id];
      return next;
    });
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
    .sort(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) ||
        left.title.localeCompare(right.title, undefined, { numeric: true }),
    );
  const rows = [
    ...archived,
    ...Object.values(missing).filter(item => !archived.some(artifact => artifact.id === item.id)),
  ];
  if (!rows.length && !announcement) return null;
  return (
    <>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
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
