import { useEffect, useState } from 'react';
import { Folder, GitPullRequest } from 'lucide-react';
import { toast } from '../../../packages/ui-shell/Toast';
import { isRunActive, type Snapshot } from '../../../packages/contracts/index.ts';
import { getPreferences, type UiPreferences } from '../../../packages/contracts/preferences.ts';
import type { PanelBinding, WorkspacePanelKind } from '../../../packages/contracts/workspace.ts';
import { Artifact } from './Artifact.tsx';
import { canConnectFolder, ConnectFolderNotice } from './ConnectFolderNotice';
import { ChangesBody } from './DiffPanel';
import type { FileRevealRequest } from './files/file-reveal';
import { ProjectFiles } from './files/ProjectFiles';
import { GitHubSignIn } from './GitHubSignIn.tsx';
import { PanelEmptyState, plainErrorText } from './PanelEmptyState';
import { PlanStatus } from './PlanStatus.tsx';
import { PullRequestsBody } from './PullRequestsPanel';
import { SurfaceBoundary } from './SurfaceBoundary';
import { TaskMemory } from './TaskMemory.tsx';
import { TerminalBody, type TerminalExcerptComposer } from './TerminalBody.tsx';
import { displayThreadTitle } from './thread-title';
import { panelLabels } from './workspace-context';
import { GrantedFiles, OutputPanel, RecordedDiffPanel, UsageSummary, WorkspaceLauncher } from './WorkspacePanelBodies.tsx';
import './workspace-tools.css';

function FilesBody({
  base,
  query,
  active,
  fallback,
  preferences,
  reveal,
  onRevealHandled,
  onOpenTerminalIn,
}: {
  base: string;
  query: URLSearchParams;
  active: boolean;
  fallback: React.ReactNode;
  preferences: UiPreferences;
  reveal?: FileRevealRequest | null;
  onRevealHandled?: (id: number) => void;
  onOpenTerminalIn?: (dir: { path: string; proof: string }) => Promise<void>;
}) {
  const owner = base + '?' + query.toString();
  return (
    <ProjectFiles
      key={owner}
      base={base}
      query={query.toString()}
      active={active}
      fallback={fallback}
      preferences={preferences}
      reveal={reveal}
      onRevealHandled={onRevealHandled}
      onOpenTerminalIn={onOpenTerminalIn}
    />
  );
}

export type ReviewRequest = {
  id: number;
  repo: string;
  number: number;
  threadId: string;
  projectId: string;
  panelId: string;
};

export function WorkspaceSurfaceBody({
  kind,
  binding,
  snapshot,
  refresh,
  active = true,
  preferences,
  onSelectThread,
  onOpenTool,
  onConnect,
  panelId,
  excerptComposer,
  reviewRequest,
  onReviewHandled,
  fileReveal,
  onFileRevealHandled,
  onOpenTerminalInDirectory,
}: {
  fileReveal?: FileRevealRequest | null;
  onFileRevealHandled?: (id: number) => void;
  reviewRequest?: ReviewRequest;
  onReviewHandled?: (id: number) => void;
  excerptComposer?: TerminalExcerptComposer;
  kind: WorkspacePanelKind;
  binding: PanelBinding;
  snapshot: Snapshot;
  refresh: () => Promise<void>;
  active?: boolean;
  preferences?: UiPreferences;
  panelId?: string;
  onSelectThread?: (id: string) => void | Promise<void>;
  onOpenTool?: (kind: WorkspacePanelKind) => void | Promise<void>;
  onConnect?: () => void;
  onOpenTerminalInDirectory?: (
    projectId: string,
    threadId: string | undefined,
    dir: { path: string; proof: string },
  ) => Promise<void>;
}) {
  const threadId = binding.threadId ?? snapshot.activeThreadId ?? undefined;
  const thread = snapshot.threads.find(item => item.id === threadId);
  const projectId = binding.projectId ?? thread?.projectId;
  const connectable = canConnectFolder(thread);
  if (binding.authority.kind !== 'local') {
    return <PanelEmptyState message="This panel is no longer available." />;
  }
  const prefs = preferences ?? getPreferences(snapshot.settings);
  if (kind === 'plan') {
    return (
      <PlanStatus
        snapshot={snapshot}
        threadId={threadId}
        onRetry={() => void refresh().catch(cause => toast(plainErrorText(cause, 'Could not refresh the plan.'), { tone: 'error' }))}
      />
    );
  }
  if (kind === 'notes') {
    return binding.threadId && snapshot.threads.some(item => item.id === binding.threadId) ? (
      <TaskMemory key={binding.threadId} snapshot={snapshot} threadId={binding.threadId} />
    ) : (
      <PanelEmptyState message="Open a thread to use notes." />
    );
  }
  if (kind === 'usage') return <UsageSummary usage={threadId ? snapshot.usage[threadId] : undefined} />;
  if (kind === 'artifact') return <ArtifactSurface binding={binding} snapshot={snapshot} refresh={refresh} active={active} />;
  if (kind === 'output') return <OutputPanel snapshot={snapshot} threadId={threadId} preferences={prefs} />;
  if (kind === 'workspace') return <WorkspaceLauncher onOpenTool={onOpenTool} />;
  if (kind === 'navigation') return <NavigationSurface snapshot={snapshot} selectedId={threadId} select={onSelectThread} />;

  const files = <GrantedFiles snapshot={snapshot} threadId={threadId} preferredResourceId={binding.resourceId} />;
  const recordedDiff = <RecordedDiffPanel snapshot={snapshot} threadId={threadId} preferences={prefs} active={active} />;
  const filesFallback = (
    <>
      <ConnectFolderNotice onConnect={onConnect} connectable={connectable} />
      {files}
    </>
  );
  if (!projectId && kind === 'files') return files;
  if (!projectId && kind === 'diff') return recordedDiff;
  if (!projectId && (kind === 'pull-request' || kind === 'linked-pull-requests')) {
    return (
      <PanelEmptyState
        icon={<GitPullRequest size={22} />}
        message="Sign in to GitHub to see this project’s pull requests."
      >
        <GitHubSignIn active={active} timeFormat={prefs.timeFormat} />
        <ConnectFolderNotice onConnect={onConnect} connectable={connectable} />
      </PanelEmptyState>
    );
  }
  if (!projectId) {
    return (
      <PanelEmptyState
        icon={<Folder size={22} />}
        message={`${panelLabels[kind]} needs a project folder to work in.`}
        action={<ConnectFolderNotice onConnect={onConnect} connectable={connectable} />}
      />
    );
  }

  const base = '/api/projects/' + encodeURIComponent(projectId);
  // A side chat has no working copy of its own; every project view shows the one of its parent and says so.
  const ownerId = thread?.sideParentId ?? threadId;
  const owner = snapshot.threads.find(item => item.id === ownerId);
  const ownerTitle = thread?.sideParentId ? displayThreadTitle(owner) : undefined;
  const sharedWith = ownerTitle && <p className="panel-note">Shared with “{ownerTitle}”</p>;
  const query = new URLSearchParams(ownerId ? { threadId: ownerId } : {});
  if (kind === 'files') {
    return (
      <>
        {sharedWith}
        <FilesBody
          base={base}
          query={query}
          active={active}
          fallback={filesFallback}
          preferences={prefs}
          reveal={fileReveal && fileReveal.panelId === (panelId ?? 'sidebar') ? fileReveal : null}
          onRevealHandled={onFileRevealHandled}
          onOpenTerminalIn={
            onOpenTerminalInDirectory
              ? dir => onOpenTerminalInDirectory(projectId, ownerId, dir)
              : undefined
          }
        />
      </>
    );
  }
  if (kind === 'diff') {
    return (
      <>
        {sharedWith}
        <ChangesBody
          key={base + '?' + query}
          base={base}
          projectId={projectId}
          query={query}
          active={active}
          preferences={prefs}
          onConnect={onConnect}
          connectable={connectable}
          runActive={isRunActive(owner)}
          chatTitle={ownerTitle}
          onOpenTool={onOpenTool}
        />
      </>
    );
  }
  if (kind === 'terminal') {
    return (
      <>
        {sharedWith}
        <TerminalBody
          key={projectId + ':' + ownerId + ':' + binding.terminalId}
          projectId={projectId}
          threadId={ownerId}
          composerThreadId={threadId}
          terminalId={binding.terminalId}
          active={active}
          excerptComposer={excerptComposer}
          openAnother={onOpenTool ? () => onOpenTool('terminal') : undefined}
          onConnect={onConnect}
          connectable={connectable}
          attachOnly={binding.terminalAttachOnly === true}
        />
      </>
    );
  }
  if (kind === 'pull-request' || kind === 'linked-pull-requests') {
    const journalKey = 'pr-panel:' + JSON.stringify(['local', projectId, ownerId ?? null, kind, panelId ?? 'sidebar']);
    return (
      <>
        {sharedWith}
        <PullRequestsBody
          key={journalKey}
          journalKey={journalKey}
          base={base}
          projectId={projectId}
          query={query}
          active={active}
          threadId={ownerId}
          chatTitle={ownerTitle}
          reviewRequest={
            kind === 'linked-pull-requests' &&
            reviewRequest &&
            reviewRequest.threadId === ownerId &&
            reviewRequest.projectId === projectId &&
            reviewRequest.panelId === (panelId ?? 'sidebar')
              ? reviewRequest
              : undefined
          }
          onReviewHandled={onReviewHandled}
          onConnect={onConnect}
          connectable={connectable}
          timeFormat={prefs.timeFormat}
        />
      </>
    );
  }
  return <PanelEmptyState message="Open this from the side panel." />;
}

function ArtifactSurface({
  binding,
  snapshot,
  refresh,
  active,
}: {
  binding: PanelBinding;
  snapshot: Snapshot;
  refresh: () => Promise<void>;
  active: boolean;
}) {
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)');
    const change = () => setSystemDark(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  const artifact = snapshot.artifacts.find(
    item => item.id === binding.artifactId && item.threadId === binding.threadId && item.lifecycle === 'active',
  );
  if (!artifact) return <PanelEmptyState message="This view is no longer in its thread." />;
  const theme = snapshot.settings.theme === 'system' ? (systemDark ? 'dark' : 'light') : snapshot.settings.theme;
  return (
    <SurfaceBoundary resetKey={`${artifact.id}:${artifact.revision}`} label="artifact">
      <Artifact embedded artifact={artifact} snapshot={snapshot} theme={theme} refresh={refresh} active={active} />
    </SurfaceBoundary>
  );
}

function NavigationSurface({
  snapshot,
  selectedId,
  select,
}: {
  snapshot: Snapshot;
  selectedId?: string;
  select?: (id: string) => void | Promise<void>;
}) {
  const [error, setError] = useState('');
  return (
    <nav className="live-navigation" aria-label="Conversation navigation">
      {error && <p role="status" className="error-text">{error}</p>}
      {snapshot.threads
        .filter(thread => thread.kind !== 'delegate')
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(thread => (
          <button
            key={thread.id}
            disabled={!select}
            aria-current={thread.id === selectedId ? 'page' : undefined}
            onClick={() => {
              if (select) {
                void Promise.resolve(select(thread.id)).catch(reason =>
                  setError(plainErrorText(reason, 'Could not open this thread.')),
                );
              }
            }}
          >
            <small>
              {thread.projectName || 'Personal'} · {thread.status}
            </small>
            <strong>{displayThreadTitle(thread)}</strong>
          </button>
        ))}
    </nav>
  );
}
