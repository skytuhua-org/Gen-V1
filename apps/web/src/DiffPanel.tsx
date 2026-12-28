import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  Archive,
  Check,
  ChevronLeft,
  Copy,
  Download,
  FileDiff,
  GitBranch,
  History,
  Loader2,
  Minus,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Trash2,
  Undo2,
} from 'lucide-react';
import { ActionMenu, type ActionMenuItem } from '../../../packages/ui-shell/ActionMenu';
import { toast } from '../../../packages/ui-shell/Toast';
import type { UiPreferences } from '../../../packages/contracts/preferences.ts';
import type { ProjectContext, WorkspacePanelKind } from '../../../packages/contracts/workspace.ts';
import type { GitFile, GitStatus } from '../../../packages/workspace/tools.ts';
import { ApiError } from './api.ts';
import { useComposerInsert } from './composer-insert.ts';
import { ConnectFolderNotice } from './ConnectFolderNotice';
import { DiffFileList } from './DiffFileList';
import { DiffDiscardModal, DiffSyncBar, DiffUndoModal } from './DiffModals';
import { isUnmerged, isUnstaged, projectGet, projectMessage, projectPost, useProjectRequest } from './diff-panel-utils';
import { checkpointOwnerKey, createHttpCheckpointAdapter, disabledCheckpointAdapter, type CheckpointOwner } from './file-checkpoint-api';
import { CheckpointHistory, CheckpointHistoryUnavailable } from './FileCheckpoints';
import { GitHistory } from './GitHistory';
import { PanelEmptyState, useDelayedLoading } from './PanelEmptyState';
import { decodePatch, patchFilename, requestPatch, savePatchBytes, skippedSummary } from './patch-export.ts';
import { useGitSync } from './RemoteSync.tsx';
import type { SecretScanResult } from './secret-scan-api.ts';
import { SecretCheckSheet, type SecretCheckScan } from './SecretCheckSheet.tsx';
import { StashPanel } from './StashPanel.tsx';

interface DiffBodyProps {
  base: string;
  projectId: string;
  query: URLSearchParams;
  active: boolean;
  fallback: ReactNode;
  preferences: UiPreferences;
  runActive?: boolean;
  checkpointsAvailable?: boolean;
  onOpenHistory: () => void;
  onOpenCheckpoints: () => void;
  onOpenTool?: (kind: WorkspacePanelKind) => void | Promise<void>;
  /** The chat a request goes to, when it is not the chat on screen. */
  chatTitle?: string;
}

function DiffBody({
  base,
  projectId,
  query,
  active,
  fallback,
  preferences,
  runActive,
  checkpointsAvailable,
  onOpenHistory,
  onOpenCheckpoints,
  onOpenTool,
  chatTitle,
}: DiffBodyProps) {
  const { value, error, errorCode, load, setError } = useProjectRequest<GitStatus>(base + '/git?' + query, active);
  const showLoading = useDelayedLoading(!value && !error);
  const threadId = query.get('threadId') ?? undefined;
  const [pending, setPending] = useState(false);
  const [syncTick, setSyncTick] = useState(0);
  const [pushNote, setPushNote] = useState('');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Record<string, boolean>>({});
  const [commitMessage, setCommitMessage] = useState('');
  const [commitPending, setCommitPending] = useState(false);
  const [commitError, setCommitError] = useState('');
  const [justCommitted, setJustCommitted] = useState(false);
  const [secretScanRefusal, setSecretScanRefusal] = useState<{
    scan: SecretCheckScan;
    payload: Record<string, unknown>;
  } | null>(null);
  const composerInsert = useComposerInsert(threadId);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const [stashOpen, setStashOpen] = useState(false);
  const [stashRefresh, setStashRefresh] = useState(0);
  const [undoOpen, setUndoOpen] = useState(false);
  const [undoState, setUndoState] = useState<{
    loading: boolean;
    info: ProjectContext['undo'] | null;
    error: string;
  }>({ loading: false, info: null, error: '' });
  const [undoPending, setUndoPending] = useState(false);
  const [patchBusy, setPatchBusy] = useState(false);
  const patchRef = useRef<{ controller: AbortController; timer: ReturnType<typeof setTimeout> | null } | null>(null);
  const [discarding, setDiscarding] = useState<GitFile | null>(null);
  const [discardPending, setDiscardPending] = useState(false);
  const [discardError, setDiscardError] = useState('');
  const [leaving, setLeaving] = useState('');
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());

  useEffect(() => () => {
    patchRef.current?.controller.abort();
    if (patchRef.current?.timer) clearTimeout(patchRef.current.timer);
  }, []);
  useEffect(() => {
    patchRef.current?.controller.abort();
    patchRef.current = null;
    setPatchBusy(false);
  }, [value?.revision]);

  const gitSync = useGitSync({
    base,
    query,
    active: active && value?.gitWrite === true,
    tick: syncTick,
    onChanged: load,
  });
  const files = value?.files ?? [];

  useEffect(() => {
    if (!value) return;
    if (selectedPath && files.some(file => file.path === selectedPath)) return;
    setSelectedPath(files[0]?.path ?? null);
  }, [value, files, selectedPath]);

  const isFileExpanded = (path: string, index: number) => {
    if (path in expandedPaths) return expandedPaths[path]!;
    return files.length <= 8 ? true : index === 0;
  };
  const toggleFile = (path: string, index: number) => {
    setSelectedPath(path);
    setExpandedPaths(current => ({ ...current, [path]: !isFileExpanded(path, index) }));
  };

  const selectedFile = files.find(file => file.path === selectedPath) ?? null;
  const hasUnstaged = selectedFile !== null && isUnstaged(selectedFile);
  const canWrite = value?.gitWrite === true;
  const conflicts = files.filter(isUnmerged).length;
  const stagedCount = files.filter(file => file.staged && !isUnmerged(file)).length;
  const unstagedPaths = files.filter(file => isUnstaged(file) && !isUnmerged(file)).map(file => file.path);
  const stagedPaths = files.filter(file => file.staged && !isUnmerged(file)).map(file => file.path);
  const totals = useMemo(() => {
    let added = 0;
    let removed = 0;
    let hasCounts = false;
    for (const file of files) {
      if (file.added != null) { added += file.added; hasCounts = true; }
      if (file.removed != null) { removed += file.removed; hasCounts = true; }
    }
    return hasCounts ? { added, removed } : null;
  }, [files]);
  const canStash = canWrite && runActive !== true && !pending && files.length > 0;
  const revealFile = (path: string) => {
    setSelectedPath(path);
    setExpandedPaths(current => ({ ...current, [path]: true }));
    requestAnimationFrame(() => rowRefs.current.get(path)?.scrollIntoView({ block: 'nearest' }));
  };
  const refreshAll = () => {
    void load();
    setSyncTick(tick => tick + 1);
    setStashRefresh(tick => tick + 1);
  };

  const applyPaths = async (type: string, paths: string[]) => {
    if (!value || !canWrite || pending || !paths.length) return;
    setPending(true);
    setError('');
    try {
      await projectPost(base + '/actions', {
        id: crypto.randomUUID(),
        type,
        payload: { paths, revision: value.revision, expectedHead: value.head },
        ...(threadId ? { threadId } : {}),
      });
      await load();
    } catch (cause) {
      setError(projectMessage(cause));
    } finally {
      setPending(false);
    }
  };

  const submitCommit = async (payload: Record<string, unknown>) => {
    setCommitPending(true);
    setCommitError('');
    setPushNote('');
    try {
      await projectPost(base + '/actions', {
        id: crypto.randomUUID(),
        type: 'commit',
        payload,
        ...(threadId ? { threadId } : {}),
      });
      setCommitMessage('');
      setJustCommitted(true);
      toast('Committed changes.', { tone: 'success' });
      await load();
      setSyncTick(tick => tick + 1);
    } finally {
      setCommitPending(false);
    }
  };

  const commit = async () => {
    if (!value || !canWrite || commitPending || !commitMessage.trim()) return;
    const payload = { message: commitMessage.trim(), expectedHead: value.head, revision: value.revision };
    try {
      await submitCommit(payload);
    } catch (cause) {
      const code = (cause as { code?: string })?.code;
      const details = (cause as { details?: { scanId?: string | null; result?: SecretScanResult } })?.details;
      if ((code === 'SECRET_DETECTED' || code === 'SECRET_SCAN_FAILED') && details?.result) {
        setSecretScanRefusal({ scan: { scanId: details.scanId ?? null, result: details.result }, payload });
      } else {
        setCommitError(projectMessage(cause));
        if (code === 'REVISION_CHANGED') void load();
      }
    }
  };

  const discard = async (file: GitFile) => {
    if (!value || discardPending) return;
    setDiscardPending(true);
    setDiscardError('');
    try {
      await projectPost(base + '/actions', {
        id: crypto.randomUUID(),
        type: 'discard',
        payload: { paths: [file.path], revision: value.revision, expectedHead: value.head },
        ...(threadId ? { threadId } : {}),
      });
      setLeaving(file.path);
      setDiscarding(null);
      toast(
        file.untracked || file.index === 'A' || file.oldPath
          ? `Moved ${file.path} to the Recycle Bin.`
          : `Discarded changes to ${file.path}.`,
      );
      await load();
      setLeaving('');
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'REVISION_CHANGED') {
        setDiscarding(null);
        setError(projectMessage(cause));
        void load();
      } else {
        setDiscardError(projectMessage(cause));
      }
    } finally {
      setDiscardPending(false);
    }
  };

  const openUndo = async () => {
    setUndoOpen(true);
    setUndoState({ loading: true, info: null, error: '' });
    try {
      const ctx = await projectGet<ProjectContext>(base + '/context?' + query);
      setUndoState({
        loading: false,
        info: ctx.undo ?? { eligible: false, reason: 'No commit can be undone.' },
        error: '',
      });
    } catch (cause) {
      setUndoState({ loading: false, info: null, error: projectMessage(cause) });
    }
  };

  const confirmUndo = async () => {
    const info = undoState.info;
    if (!value || !info?.eligible || !info.head || undoPending) return;
    setUndoPending(true);
    setUndoState(current => ({ ...current, error: '' }));
    try {
      const receipt = await projectPost<{ result?: { undo?: { message?: unknown }; message?: unknown } }>(
        base + '/actions',
        {
          id: crypto.randomUUID(),
          type: 'undo',
          payload: { expectedHead: info.head, revision: value.revision },
          ...(threadId ? { threadId } : {}),
        },
      );
      const restored = receipt?.result?.undo?.message ?? receipt?.result?.message;
      setUndoOpen(false);
      setJustCommitted(false);
      setCommitError('');
      if (typeof restored === 'string' && restored) setCommitMessage(restored);
      toast('Commit undone. Changes are staged.');
      await load();
      setSyncTick(tick => tick + 1);
    } catch (cause) {
      setUndoState(current => ({ ...current, error: projectMessage(cause) }));
      void load();
    } finally {
      setUndoPending(false);
    }
  };

  const runPatch = async (purpose: 'copy' | 'save') => {
    if (!value || patchBusy) return;
    const scope = files.some(isUnstaged) ? 'worktree' : 'staged';
    const omitted = scope === 'worktree' && stagedCount ? ' Staged changes are not included.' : '';
    const controller = new AbortController();
    const entry = { controller, timer: null as ReturnType<typeof setTimeout> | null };
    patchRef.current = entry;
    entry.timer = setTimeout(() => setPatchBusy(true), 150);
    try {
      const patch = await requestPatch(base, { scope, purpose, revision: value.revision, threadId }, controller.signal);
      const bytes = await decodePatch(patch);
      const summary = skippedSummary(patch.skipped);
      if (controller.signal.aborted) return;
      if (purpose === 'copy') {
        if (!patch.bytes) {
          toast('No changes in this view.', { tone: 'error' });
          return;
        }
        await navigator.clipboard.writeText(new TextDecoder().decode(bytes));
        toast('Patch copied to the clipboard.' + (summary ? ' ' + summary : '') + omitted);
      } else {
        const name = patchFilename(undefined, value.branch, value.head, patch.scope);
        if ((await savePatchBytes(name, patch, bytes, threadId)) === 'saved') {
          toast('Patch saved as ' + name + (summary ? ' ' + summary : '') + omitted);
        }
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && cause.code === 'STALE_REVISION') {
        toast('The changes list is stale. Refreshed — try again.', { tone: 'error' });
        void load();
        return;
      }
      toast(projectMessage(cause), { tone: 'error' });
    } finally {
      if (patchRef.current === entry) {
        patchRef.current = null;
        setPatchBusy(false);
      }
      if (entry.timer) clearTimeout(entry.timer);
    }
  };

  const menuItems: ActionMenuItem[] = [
    ...(!selectedFile || hasUnstaged
      ? [{
          id: 'stage',
          label: 'Stage selected',
          icon: <Check size={14} aria-hidden="true" />,
          disabled: !selectedFile || !canWrite || pending,
          title: !selectedFile ? 'Select a file first' : !canWrite ? 'Git writes are disabled for this project' : undefined,
          onSelect: () => { if (selectedFile) void applyPaths('stage', [selectedFile.path]); },
        }]
      : []),
    ...(selectedFile?.staged
      ? [{
          id: 'unstage',
          label: 'Unstage selected',
          icon: <Minus size={14} aria-hidden="true" />,
          disabled: !canWrite || pending,
          title: !canWrite ? 'Git writes are disabled for this project' : undefined,
          onSelect: () => void applyPaths('unstage', [selectedFile.path]),
        }]
      : []),
    {
      id: 'discard',
      label: 'Discard',
      icon: <Trash2 size={14} aria-hidden="true" />,
      disabled: !selectedFile || !canWrite || pending || runActive === true,
      title: !selectedFile ? 'Select a file first' : runActive ? 'Stop the run to discard files.' : !canWrite ? 'Git writes are disabled for this project' : undefined,
      onSelect: () => { if (selectedFile) { setDiscarding(selectedFile); setDiscardError(''); } },
    },
    {
      id: 'stash',
      label: 'Stash',
      icon: <Archive size={14} aria-hidden="true" />,
      disabled: !canStash,
      title: runActive === true ? 'Wait for the active run to finish before stashing.' : !canWrite ? 'Stashing needs an application-managed writable working copy.' : files.length === 0 ? 'No changes to stash.' : undefined,
      onSelect: () => setStashOpen(true),
    },
    {
      id: 'undo',
      label: 'Undo last commit',
      icon: <Undo2 size={14} aria-hidden="true" />,
      disabled: !canWrite || pending || runActive === true,
      title: !canWrite ? 'Git writes are disabled for this project' : runActive ? 'Wait for the run to finish.' : undefined,
      onSelect: () => void openUndo(),
    },
    { id: 'history', label: 'History', icon: <History size={14} aria-hidden="true" />, onSelect: onOpenHistory },
    { id: 'checkpoints', label: 'Restore a checkpoint', icon: <RotateCcw size={14} aria-hidden="true" />, onSelect: onOpenCheckpoints },
    { id: 'copy-patch', label: 'Copy patch', icon: <Copy size={14} aria-hidden="true" />, disabled: !value || files.length === 0 || patchBusy, title: files.length === 0 ? 'No changes to export.' : undefined, onSelect: () => void runPatch('copy') },
    { id: 'save-patch', label: 'Save patch', icon: <Download size={14} aria-hidden="true" />, disabled: !value || files.length === 0 || patchBusy, title: files.length === 0 ? 'No changes to export.' : undefined, onSelect: () => void runPatch('save') },
  ];

  if (errorCode === 'PROJECT_NOT_CONNECTED') return fallback;
  const legacy = (value as (GitStatus & { mode?: string }) | null)?.mode === 'legacy';
  const sync = gitSync.sync;
  const showAhead = Boolean(sync && !sync.blockers.includes('READ_ONLY') && (sync.state === 'ahead' || sync.state === 'diverged' || sync.state === 'no-upstream'));
  const showBehind = Boolean(sync && !sync.blockers.includes('READ_ONLY') && (sync.state === 'behind' || sync.state === 'diverged'));
  const showSyncBar = Boolean(canWrite && (justCommitted || showAhead || showBehind || gitSync.error));
  const handlePush = () => {
    if (onOpenTool) void Promise.resolve(onOpenTool('pull-request')).catch(cause => setPushNote(projectMessage(cause)));
    else setPushNote('Push runs through the Pull request panel on this host.');
  };
  const syncSection = showSyncBar ? (
    <DiffSyncBar gitSync={gitSync} justCommitted={justCommitted} active={active} timeFormat={preferences.timeFormat} pushNote={pushNote} onPush={handlePush} />
  ) : null;

  return (
    <div className={`live-review diff-colors-${preferences.diffColors}`}>
      <div className="panel-toolbar">
        <span className="panel-toolbar-main">
          {value?.branch && (
            <>
              <GitBranch size={13} className="panel-toolbar-icon" aria-hidden="true" />
              <span className="review-branch" title={value.branch}>{value.branch}</span>
            </>
          )}
          {totals && (
            <span className="diff-toolbar-stats" aria-label={`${totals.added} additions, ${totals.removed} deletions`}>
              <span className="changes-added">+{totals.added}</span>
              <span className="changes-removed">−{totals.removed}</span>
            </span>
          )}
        </span>
        <span className="panel-toolbar-actions">
          <button type="button" className="icon-button" aria-label="Refresh changes" title="Refresh changes" onClick={refreshAll}>
            <RefreshCw size={14} aria-hidden="true" />
          </button>
          <button type="button" className="icon-button" aria-label="Git history" title="Git history" onClick={onOpenHistory}>
            <History size={14} aria-hidden="true" />
          </button>
          <button type="button" className="icon-button" aria-label="Restore a checkpoint" title="Restore a checkpoint" onClick={onOpenCheckpoints}>
            <RotateCcw size={14} aria-hidden="true" />
          </button>
          <button ref={moreTrigger} type="button" className="icon-button changes-more-trigger" aria-haspopup="menu" aria-expanded={moreOpen} aria-label="More changes actions" title="More actions" onClick={() => setMoreOpen(open => !open)}>
            <MoreHorizontal size={15} aria-hidden="true" />
          </button>
          <ActionMenu hideTrigger anchorRef={moreTrigger} label="More changes actions" open={moreOpen} onOpenChange={setMoreOpen} items={menuItems} />
        </span>
      </div>
      {error && value && (
        <div className="changes-error-banner" role="alert">
          <p className="error-text">{error}</p>
          <button type="button" className="quiet" onClick={refreshAll}>Retry</button>
        </div>
      )}
      {legacy && <p className="panel-note">Showing your project folder. You can commit from an agent’s own copy.</p>}
      {!value && !error && (
        <PanelEmptyState role="status" icon={showLoading ? <Loader2 size={20} className="spinning" /> : undefined} message={showLoading ? 'Loading changes…' : ''} />
      )}
      {!value && error && (
        <PanelEmptyState
          role={errorCode === 'NO_GIT' ? 'status' : 'alert'}
          icon={errorCode === 'NO_GIT' ? <FileDiff size={22} /> : <AlertCircle size={22} />}
          message={errorCode === 'CAPABILITY_DENIED' ? "This folder can't be opened here. Connect a different folder and try again." : error}
          action={errorCode === 'NO_GIT' ? undefined : <button type="button" className="secondary" onClick={refreshAll}>Retry</button>}
        />
      )}
      {value && (
        <>
          <div className="diff-scroll">
            {files.length === 0 ? (
              <PanelEmptyState
                icon={<FileDiff size={22} />}
                message="No changes in this working copy."
                action={<button type="button" className="secondary" onClick={refreshAll}><RefreshCw size={13} aria-hidden="true" />Refresh</button>}
              />
            ) : (
              <DiffFileList
                value={value}
                files={files}
                selectedPath={selectedPath}
                leaving={leaving}
                canWrite={canWrite}
                pending={pending}
                runActive={runActive}
                rowRefs={rowRefs}
                isFileExpanded={isFileExpanded}
                onToggleFile={toggleFile}
                onApplyPaths={(type, paths) => void applyPaths(type, paths)}
                onDiscard={file => { setDiscarding(file); setDiscardError(''); }}
              />
            )}
            <StashPanel base={base} query={query} active={active} status={value} runActive={runActive === true} reload={load} refreshSignal={stashRefresh} trigger={moreTrigger} open={stashOpen} setOpen={setStashOpen} onShowFile={revealFile} />
          </div>
          {canWrite && files.length > 0 && (
            <div className="changes-bottom-bar">
              <form className="changes-commit-form" onSubmit={event => { event.preventDefault(); void commit(); }}>
                <label className="sr-only" htmlFor="changes-commit-message">Commit message</label>
                <textarea id="changes-commit-message" rows={2} maxLength={4000} disabled={commitPending} value={commitMessage} onChange={event => { setCommitMessage(event.target.value); if (commitError) setCommitError(''); }} placeholder="Commit message" />
                <div className="changes-commit-actions">
                  <span className="changes-commit-status" data-conflict={conflicts > 0 || undefined}>{conflicts > 0 ? `Resolve ${conflicts} conflict${conflicts === 1 ? '' : 's'} first` : `${stagedCount} of ${files.length} staged`}</span>
                  {unstagedPaths.length > 0 ? (
                    <button type="button" className="quiet" disabled={pending} onClick={() => void applyPaths('stage', unstagedPaths)}>Stage all</button>
                  ) : stagedPaths.length > 0 ? (
                    <button type="button" className="quiet" disabled={pending} onClick={() => void applyPaths('unstage', stagedPaths)}>Unstage all</button>
                  ) : null}
                  <button type="submit" className="primary" aria-busy={commitPending || undefined} disabled={commitPending || !commitMessage.trim() || stagedCount === 0 || conflicts > 0}>
                    {commitPending ? 'Committing…' : 'Commit'}
                  </button>
                </div>
                {commitError && <p role="alert" className="error-text changes-commit-error">{commitError}</p>}
              </form>
              {syncSection}
            </div>
          )}
          {files.length === 0 && syncSection}
        </>
      )}
      <DiffDiscardModal
        discarding={discarding}
        head={value?.head ?? ''}
        checkpointsAvailable={checkpointsAvailable}
        discardPending={discardPending}
        discardError={discardError}
        cancelRef={cancelRef}
        onClose={() => { if (!discardPending) { setDiscarding(null); setDiscardError(''); } }}
        onConfirm={file => void discard(file)}
      />
      <DiffUndoModal
        open={undoOpen}
        loading={undoState.loading}
        info={undoState.info}
        error={undoState.error}
        hasDraftMessage={Boolean(commitMessage.trim())}
        pending={undoPending}
        onClose={() => { if (!undoPending) setUndoOpen(false); }}
        onConfirm={() => void confirmUndo()}
      />
      {secretScanRefusal && value && (
        <SecretCheckSheet
          open={true}
          onClose={() => setSecretScanRefusal(null)}
          projectId={projectId}
          threadId={threadId ?? ''}
          scope="commit"
          action="commit"
          initialScan={secretScanRefusal.scan}
          preflightInput={{ revision: value.revision }}
          onRetry={(secretApprovalId, checked) => submitCommit({ ...secretScanRefusal.payload, ...(checked ? { revision: checked.revision } : {}), ...(secretApprovalId ? { secretApprovalId } : {}) })}
          onAskAgent={composerInsert && threadId ? text => composerInsert.insert(text) : undefined}
          chatTitle={chatTitle}
          onShowChanges={location => {
            if (location) revealFile(location.path);
            setSecretScanRefusal(null);
          }}
        />
      )}
    </div>
  );
}

export function ChangesBody({
  base,
  projectId,
  query,
  active,
  preferences,
  onConnect,
  connectable = true,
  runActive,
  onOpenTool,
  chatTitle,
}: {
  base: string;
  projectId: string;
  query: URLSearchParams;
  active: boolean;
  preferences: UiPreferences;
  onConnect?: () => void;
  connectable?: boolean;
  runActive?: boolean;
  onOpenTool?: (kind: WorkspacePanelKind) => void | Promise<void>;
  chatTitle?: string;
}) {
  const threadId = query.get('threadId') ?? undefined;
  const [view, setView] = useState<'changes' | 'history' | 'checkpoints'>('changes');
  const back = () => setView('changes');
  const { value, error, load } = useProjectRequest<{ available: boolean; restore: boolean; owner?: CheckpointOwner }>(
    base + '/checkpoints/capability?' + query,
    active,
  );
  const owner = value?.available ? value.owner : undefined;
  const available = Boolean(owner);
  const restoreEnabled = value?.restore === true;
  const adapter = useMemo(
    () => (available ? createHttpCheckpointAdapter(base, threadId, restoreEnabled) : disabledCheckpointAdapter),
    [available, base, threadId, restoreEnabled],
  );
  const fallback = (
    <PanelEmptyState
      icon={<FileDiff size={22} />}
      message="Connect a project folder to inspect changes."
      action={<ConnectFolderNotice onConnect={onConnect} connectable={connectable} />}
    />
  );
  return (
    <div className="file-checkpoints">
      <div className="file-checkpoints-panel" hidden={view !== 'changes'}>
        <DiffBody
          base={base}
          projectId={projectId}
          query={query}
          active={active && view === 'changes'}
          fallback={fallback}
          preferences={preferences}
          runActive={runActive}
          checkpointsAvailable={available}
          onOpenHistory={() => setView('history')}
          onOpenCheckpoints={() => setView('checkpoints')}
          onOpenTool={onOpenTool}
          chatTitle={chatTitle}
        />
      </div>
      {view === 'history' && (
        <GitHistory base={base} query={query} preferences={preferences} onConnect={onConnect} connectable={connectable} onBack={back} />
      )}
      {view === 'checkpoints' &&
        (owner ? (
          <CheckpointHistory key={checkpointOwnerKey(owner)} owner={owner} adapter={adapter} preferences={preferences} onBack={back} />
        ) : (
          <div className="file-checkpoints-subview">
            <div className="panel-toolbar">
              <span className="panel-toolbar-main">
                <button type="button" className="icon-button" aria-label="Back" title="Back" onClick={back}>
                  <ChevronLeft size={14} aria-hidden="true" />
                </button>
                <span className="panel-toolbar-title">Checkpoints</span>
              </span>
            </div>
            <CheckpointHistoryUnavailable support={value || error ? 'unavailable' : 'loading'} onRetry={error ? () => void load() : undefined} />
          </div>
        ))}
    </div>
  );
}
