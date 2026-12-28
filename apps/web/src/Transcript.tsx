import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react';
import { ArrowDown, MessageCircleMore, Sparkles } from 'lucide-react';
import type {
  ArtifactRecord,
  Message,
  Snapshot,
  Thread,
  TurnTimingV1,
} from '../../../packages/contracts';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import { getThreadMessages } from './api';
import { Artifact, ArtifactUndoRow } from './Artifact';
import { AssistantProse, messageOf } from './app-panels';
import { CiMessageChip } from './CiFailurePanel';
import { ControlConsentPanel } from './ControlConsentPanel';
import { useConversationFindControls } from './ConversationFind';
import { canLoadConversationHistory } from './conversation-find';
import { InputDecision, OperationDecision, visibleInputRequest } from './ConversationPanels';
import { createConversationScroll, createHistoryAnchor } from './conversation-scroll';
import { CopyButton } from './CopyButton';
import { EmptyWorkspace } from './EmptyWorkspace';
import { FileReferenceProvider, type FileReferenceContextValue } from './FileReference';
import { LoadingState } from './LoadingState';
import { Markdown } from './Markdown';
import { ConversationDayDivider, dayBreaks, MessageTime, useLocalNow } from './message-day';
import { MessageAttachments } from './MessageAttachments';
import { formatMessageTime, messageRoleLabel } from './message-meta';
import { RunStrip, threadWorking } from './run-progress';
import { runFailed } from './sidebar-rows';
import { SurfaceBoundary } from './SurfaceBoundary';
import { delegatedThread } from './thread-helpers';
import { TurnDuration } from './TurnDuration';
import { UserPromptDisclosure } from './UserPromptDisclosure';
import { ConversationSkeleton } from './ViewSkeletons';
import { groupWorkActivity, readSteps, WorkActivity } from './WorkActivity';
import './chat-scroll-indicator.css';

export interface TranscriptProps {
  snapshot: Snapshot;
  loaded: boolean;
  error: string;
  thread: Thread | undefined;
  activeThreadId: string | undefined;
  dirtyWidgets: Record<string, string>;
  theme: 'light' | 'dark';
  preferences: UiPreferences;
  draftProjectName?: string;
  draftGroupName?: string;
  /** The models are read and there are none. */
  needsModel: boolean;
  fileRefContext: FileReferenceContextValue | null;
  findScopeRef: RefObject<HTMLDivElement | null>;
  liveMessages: MutableRefObject<Set<string>>;
  liveTurns: MutableRefObject<Set<string>>;
  announcement: string;
  alert: string;
  onAnnouncement: (text: string) => void;
  refresh: () => Promise<void>;
  reportError: (message: string) => void;
  onDirtyWidget: (id: string, threadId: string, dirty: boolean, discard?: () => Promise<void>) => void;
  onConnectModel: () => void;
  onSelectProject: (threadId?: string) => void;
}

export function Transcript({
  snapshot,
  loaded,
  error,
  thread,
  activeThreadId,
  dirtyWidgets,
  theme,
  preferences,
  draftProjectName,
  draftGroupName,
  needsModel,
  fileRefContext,
  findScopeRef,
  liveMessages,
  liveTurns,
  announcement,
  alert,
  onAnnouncement,
  refresh,
  reportError,
  onDirtyWidget,
  onConnectModel,
  onSelectProject,
}: TranscriptProps) {
  const localNow = useLocalNow();
  const conversation = useRef<HTMLDivElement>(null);
  const conversationMotion = useRef<ReturnType<typeof createConversationScroll> | null>(null);
  const conversationElement = useRef<HTMLElement | null>(null);
  const findNavToken = useRef<number | null>(null);
  const readingPositions = useRef(new Map<string, { top: number; tail: boolean }>());
  const previousConversation = useRef('');
  const previousUpdate = useRef('');
  const activeThreadRef = useRef(activeThreadId);
  activeThreadRef.current = activeThreadId;
  const [latestAvailable, setLatestAvailable] = useState(false);

  const [archivedUndoRows, setArchivedUndoRows] = useState<
    Record<string, { id: string; title: string; threadId: string; messageId: string; focusUndo: boolean }>
  >({});
  const noteArtifactArchived = useCallback((artifact: ArtifactRecord, focusUndo: boolean) => {
    setArchivedUndoRows(previous => ({
      ...previous,
      [artifact.threadId]: { id: artifact.id, title: artifact.title, threadId: artifact.threadId, messageId: artifact.messageId, focusUndo },
    }));
  }, []);
  const clearArchivedUndo = useCallback((threadId: string) => {
    setArchivedUndoRows(previous => {
      if (!previous[threadId]) return previous;
      const next = { ...previous };
      delete next[threadId];
      return next;
    });
  }, []);
  const announceArtifactRestore = useCallback((text: string) => {
    onAnnouncement('');
    window.setTimeout(() => onAnnouncement(text), 0);
  }, [onAnnouncement]);

  useEffect(() => {
    setArchivedUndoRows(previous => {
      let changed = false;
      const next = { ...previous };
      for (const [threadId, row] of Object.entries(previous)) {
        const artifact = snapshot.artifacts.find(item => item.id === row.id);
        if (!artifact || artifact.lifecycle === 'active') {
          delete next[threadId];
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [snapshot.artifacts]);

  const [historyCounts, setHistoryCounts] = useState<Record<string, number>>({});
  const historyStarts = useRef(new Map<string, number>());
  // ANC05: one transient record for the current keyboard history-button action.
  // Arms on detail===0 activation while the button owns focus, or on activation
  // without the press-focus evidence a genuine pointer press always produces:
  // assistive technology synthesizes full pointer/click sequences in which the
  // control never receives focus (#4545). A postcommit effect consumes the record
  // once to recover focus when the final page removes the button.
  const historyFocusAction = useRef<{
    owner: string;
    control: HTMLButtonElement;
    generation: number;
    ownedBeforeCommit: boolean;
  } | null>(null);
  const historyControlFocusTimes = useRef(new WeakMap<HTMLButtonElement, number>());
  const historyFocusGeneration = useRef(0);
  const [historyAnchor] = useState(createHistoryAnchor);
  // Older pages fetched once the snapshot's per-thread window is exhausted, by thread id.
  const olderMessages = useRef(new Map<string, Message[]>());
  const lastWindowHeads = useRef(new Map<string, string | undefined>());
  const [olderPageTick, setOlderPageTick] = useState(0);

  useEffect(() => () => conversationMotion.current?.dispose(), []);

  const messages = snapshot.messages.filter(item => item.threadId === thread?.id);
  const activeHistoryId = thread?.id ?? 'new';
  const activeCachedHistory = olderMessages.current.get(activeHistoryId);
  const activeOlder = activeCachedHistory?.length
    ? (() => {
        const activeMessageIds = new Set(messages.map(message => message.id));
        return activeCachedHistory.filter(message => !activeMessageIds.has(message.id));
      })()
    : [];
  const activeHistoryStart = historyStarts.current.get(activeHistoryId) ?? Math.max(0, activeOlder.length + messages.length - 100);
  const activeHistoryControl = useRef<HTMLButtonElement>(null);
  const canLoadActiveHistory = Boolean(
    thread && canLoadConversationHistory(activeHistoryStart, snapshot.messagesTruncated?.[activeHistoryId] ?? 0, activeOlder.length),
  );
  const requests = snapshot.requests.filter(item => visibleInputRequest(item, thread?.id));
  const hasActiveArtifacts = Boolean(
    thread && snapshot.artifacts.some(artifact => artifact.threadId === thread.id && artifact.lifecycle === 'active'),
  );

  useLayoutEffect(() => {
    const element = conversation.current;
    if (!element || !loaded) return;
    if (conversationElement.current !== element || !conversationMotion.current) {
      conversationMotion.current?.dispose();
      conversationMotion.current = createConversationScroll(element, {
        // ANC04: the visible wrapper is the only reading root; hidden retained owners never resolve one.
        readingRoot: owner => {
          let found: HTMLElement | null = null;
          element.querySelectorAll<HTMLElement>('[data-conversation-owner]').forEach(candidate => {
            if (!found && candidate.dataset.conversationOwner === owner) found = candidate;
          });
          return found;
        },
        onPositionChange: (owner, position) => {
          if (owner === (activeThreadRef.current ?? 'new')) readingPositions.current.set(owner, position);
        },
      });
      conversationElement.current = element;
    }
    const id = thread?.id ?? 'new';
    const position = readingPositions.current.get(id) ?? { top: 0, tail: true };
    const changedThread = previousConversation.current !== id;
    const update = JSON.stringify([
      messages.length,
      messages.at(-1)?.id,
      messages.at(-1)?.content,
      requests.map(item => [item.id, item.revision]),
      thread?.status,
    ]);
    const anchor = historyAnchor.consume(id, element);
    conversationMotion.current.update(id, position, anchor);
    if (anchor && !changedThread) readingPositions.current.set(id, { ...position, top: element.scrollTop });
    if (!changedThread && previousUpdate.current !== update) {
      const live = conversationMotion.current?.position();
      if (!(live ?? position).tail) {
        onAnnouncement('New conversation updates available.');
        setLatestAvailable(true);
      }
    }
    if (changedThread) {
      setLatestAvailable(!position.tail);
      onAnnouncement('');
    }
    previousConversation.current = id;
    previousUpdate.current = update;
  }, [thread?.id, snapshot, loaded, historyCounts, olderPageTick, historyAnchor]);

  // A view that moves to the side panel can leave a chat that fits: then there is nothing to jump to.
  useEffect(() => {
    const element = conversation.current;
    if (!latestAvailable || !element) return;
    const observer = new ResizeObserver(() => { if (element.scrollHeight <= element.clientHeight + 1) setLatestAvailable(false); });
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [latestAvailable, thread?.id]);

  const captureHistoryAnchor = (owner: string) => {
    const element = conversation.current;
    if (element?.getClientRects().length) historyAnchor.capture(owner, previousConversation.current, element);
  };

  // ANC05 invalidation: genuine intent departure, blur, hide or owner replacement
  // drops the pending record. The activation's own Enter/Space must not self-cancel.
  useEffect(() => {
    const dropOnKey = (event: KeyboardEvent) => {
      const record = historyFocusAction.current;
      if (!record) return;
      if (event.target === record.control && (event.key === 'Enter' || event.key === ' ')) return;
      historyFocusAction.current = null;
    };
    const dropOnPointer = () => { historyFocusAction.current = null; };
    const dropOnFocusIn = (event: FocusEvent) => {
      const record = historyFocusAction.current;
      if (!record || event.target === record.control) return;
      historyFocusAction.current = null;
    };
    const dropOnBlur = () => { historyFocusAction.current = null; };
    const dropOnHide = () => { if (document.hidden) historyFocusAction.current = null; };
    window.addEventListener('keydown', dropOnKey, true);
    window.addEventListener('pointerdown', dropOnPointer, true);
    window.addEventListener('focusin', dropOnFocusIn, true);
    window.addEventListener('blur', dropOnBlur);
    document.addEventListener('visibilitychange', dropOnHide);
    return () => {
      window.removeEventListener('keydown', dropOnKey, true);
      window.removeEventListener('pointerdown', dropOnPointer, true);
      window.removeEventListener('focusin', dropOnFocusIn, true);
      window.removeEventListener('blur', dropOnBlur);
      document.removeEventListener('visibilitychange', dropOnHide);
    };
  }, []);
  useEffect(() => { historyFocusAction.current = null; }, [thread?.id]);
  // ANC05 postcommit consumption: a still-connected button keeps focus; a removed
  // one recovers it to the scrollport only when every ownership condition holds.
  useEffect(() => {
    const record = historyFocusAction.current;
    if (!record) return;
    historyFocusAction.current = null;
    if (record.control.isConnected) return;
    if (!record.ownedBeforeCommit) return;
    if (record.generation !== historyFocusGeneration.current) return;
    if (record.owner !== (thread?.id ?? 'new')) return;
    if (document.hidden) return;
    const focusHome = document.activeElement;
    if (focusHome !== document.body && focusHome !== null && focusHome !== record.control) return;
    conversation.current?.focus({ preventScroll: true });
  }, [historyCounts, olderPageTick]);

  const rememberPosition = () => {
    const position = conversationMotion.current?.remember();
    if (!position) return;
    readingPositions.current.set(thread?.id ?? 'new', position);
    setLatestAvailable(!position.tail);
  };
  const onReplyJump = useCallback((top: number) => {
    const position = conversationMotion.current?.jumpToReadingPosition(top);
    if (!position) return;
    readingPositions.current.set(thread?.id ?? 'new', position);
    setLatestAvailable(!position.tail);
    onAnnouncement('');
  }, [thread?.id, onAnnouncement]);

  const renderConversationArtifact = (artifact: ArtifactRecord) => {
    if (artifact.lifecycle === 'active') {
      return (
        <SurfaceBoundary key={artifact.id} resetKey={`${artifact.id}:${artifact.revision}`} label="artifact">
          <Artifact
            artifact={artifact}
            snapshot={snapshot}
            theme={theme}
            refresh={refresh}
            onDirtyWidget={onDirtyWidget}
            active={thread?.id === activeThreadId}
            onArchived={noteArtifactArchived}
          />
        </SurfaceBoundary>
      );
    }
    const undo = archivedUndoRows[artifact.threadId];
    return undo?.id === artifact.id ? (
      <ArtifactUndoRow
        key={artifact.id}
        artifact={artifact}
        focusUndo={undo.focusUndo}
        refresh={refresh}
        announce={announceArtifactRestore}
        onRestored={() => clearArchivedUndo(artifact.threadId)}
        onExpired={() => clearArchivedUndo(artifact.threadId)}
      />
    ) : null;
  };

  const mainFind = useConversationFindControls({
    ownerKey: thread?.id ?? 'new',
    transcript: conversation,
    scope: findScopeRef,
    frameMounted: true,
    active: loaded,
    empty: !messages.length && !activeOlder.length && !hasActiveArtifacts,
    onNavigate: () => {
      setLatestAvailable(false);
      const token = findNavToken.current;
      findNavToken.current = null;
      if (token != null) {
        const landed = conversationMotion.current?.endNavigation(token);
        if (landed) readingPositions.current.set(thread?.id ?? 'new', landed);
      }
    },
    onBeforeNavigate: () => {
      findNavToken.current = conversationMotion.current?.beginNavigation() ?? null;
    },
    onLoadEarlier: canLoadActiveHistory ? () => activeHistoryControl.current?.click() : undefined,
  });

  // Keep background threads with unsaved widget edits mounted while hidden.
  const mountedThreads = [
    thread,
    ...snapshot.threads.filter(item => item.id !== thread?.id && Object.values(dirtyWidgets).includes(item.id)),
  ].toSorted((a, b) => (a?.createdAt ?? '').localeCompare(b?.createdAt ?? '') || (a?.id ?? '').localeCompare(b?.id ?? ''));

  return (
    <>
      <div className="conversation-frame">
        {mainFind.open && mainFind.bar}
        <div
          ref={conversation}
          className={`conversation-scroll${latestAvailable ? ' has-jump-latest' : ''}${mainFind.open ? ' has-conversation-find' : ''}`}
          onScroll={rememberPosition}
          aria-label="Conversation"
          tabIndex={0}
        >
          {mountedThreads.map(panelThread => {
            const panelMessages = snapshot.messages.filter(item => item.threadId === panelThread?.id);
            const panelArtifacts = snapshot.artifacts.filter(item => item.threadId === panelThread?.id && item.lifecycle === 'active');
            const conversationArtifacts = snapshot.artifacts.filter(item => item.threadId === panelThread?.id);
            const panelRequests = snapshot.requests.filter(item => visibleInputRequest(item, panelThread?.id));
            const panelOperations = snapshot.operations.filter(item => item.threadId === panelThread?.id);
            const finishedOperations = panelOperations.filter(item => ['succeeded', 'failed', 'cancelled'].includes(item.status));
            const failedOperations = finishedOperations.filter(item => item.status === 'failed').length;
            const answeredRequests = panelRequests.filter(request => request.status === 'accepted');
            const renderRequest = (request: Snapshot['requests'][number]) => (
              <InputDecision
                key={request.presentation ? `${request.threadId}:${request.id}:planning` : `${request.id}:${request.revision}`}
                request={request}
                snapshot={snapshot}
                refresh={refresh}
              />
            );
            const renderOperation = (operation: Snapshot['operations'][number]) => (
              <OperationDecision key={`${operation.id}:${operation.revision}`} operation={operation} refresh={refresh} owner={panelThread} />
            );
            const historyId = panelThread?.id ?? 'new';
            const present = new Set(panelMessages.map(message => message.id));
            const older = historyId === activeHistoryId
              ? activeOlder
              : (olderMessages.current.get(historyId) ?? []).filter(message => !present.has(message.id));
            const allMessages = [...older, ...panelMessages];
            const historyStart = historyStarts.current.get(historyId) ?? Math.max(0, allMessages.length - 100);
            historyStarts.current.set(historyId, historyStart);
            const artifactMessageIds = new Set(conversationArtifacts.map(artifact => artifact.messageId));
            const visibleMessageIds = new Set(allMessages.slice(historyStart).map(message => message.id));
            const canLoadHistory = canLoadConversationHistory(
              historyStart,
              snapshot.messagesTruncated?.[historyId] ?? 0,
              older.length,
            );
            // Group before paging to keep each run's full history and stable first-message key.
            const messageRows = groupWorkActivity(allMessages, artifactMessageIds).filter(
              // Old rows that say nothing leave no gap.
              ({ message, updates }) => artifactMessageIds.has(message.id) || (!updates || readSteps(updates).length > 0) && (updates ?? [message]).some(update => visibleMessageIds.has(update.id)),
            );
            const rowBreaks = new Map(dayBreaks(messageRows, row => row.message.createdAt).map(item => [item.beforeIndex, item.dayKey]));
            const turnTimings = snapshot.turnTimings ?? [];
            for (const item of turnTimings) if (item.threadId === panelThread?.id && !item.endedAt) liveTurns.current.add(item.runId);
            const lastRowByRun = new Map<string, number>();
            messageRows.forEach((row, index) => {
              for (const update of row.updates ?? [row.message]) if (update.runId) lastRowByRun.set(update.runId, index);
            });
            // A finished turn folds its first stretch of work under "Worked for …".
            const turnFolds = new Map<number, TurnTimingV1>();
            for (const item of turnTimings) {
              if (item.threadId !== panelThread?.id || !item.endedAt) continue;
              const index = messageRows.findIndex(row => row.updates?.some(update => update.runId === item.runId));
              if (index >= 0) turnFolds.set(index, item);
            }
            const folded = new Set([...turnFolds.values()].map(item => item.runId));
            const turnLines = new Map<number, TurnTimingV1[]>();
            const orphanTurns: TurnTimingV1[] = [];
            for (const item of turnTimings) {
              if (item.threadId !== panelThread?.id || !item.endedAt || item.outcome === 'completed' || folded.has(item.runId)) continue;
              const index = lastRowByRun.get(item.runId);
              if (index === undefined) {
                orphanTurns.push(item);
                continue;
              }
              (turnLines.get(index) ?? turnLines.set(index, []).get(index)!).push(item);
            }
            for (const item of orphanTurns) {
              const anchor = messageRows.reduce((found, row, index) => row.message.createdAt <= item.endedAt! ? index : found, -1);
              if (anchor >= 0) (turnLines.get(anchor) ?? turnLines.set(anchor, []).get(anchor)!).push(item);
            }
            const isActivePanel = panelThread?.id === activeThreadId;
            return (
              <div
                key={panelThread?.id ?? 'new'}
                hidden={!isActivePanel}
                {...(isActivePanel ? { 'data-conversation-owner': historyId } : {})}
              >
                <div className={`conversation ${!allMessages.length && !panelArtifacts.length ? 'conversation-empty' : ''}`}>
                  {!loaded && !error && <LoadingState pending hasContent={false} label="Opening workspace…" skeleton={<ConversationSkeleton />} />}
                  {loaded && !allMessages.length && !panelArtifacts.length && (
                    panelThread && threadWorking(panelThread) ? (
                      null
                    ) : (
                      <EmptyWorkspace
                        key={panelThread?.id ?? 'empty'}
                        needsSetup={needsModel}
                        projectName={panelThread?.projectName ?? (isActivePanel ? draftProjectName : undefined)}
                        groupName={panelThread?.group?.name ?? (isActivePanel ? draftGroupName : undefined)}
                        onConnect={onConnectModel}
                        onProject={() => onSelectProject(panelThread?.id)}
                      />
                    )
                  )}
                  {canLoadHistory && (
                    <button
                      ref={historyId === activeHistoryId ? activeHistoryControl : undefined}
                      className="load-history quiet"
                      onFocus={event => { historyControlFocusTimes.current.set(event.currentTarget, performance.now()); }}
                      onClick={event => {
                        const historyControl = event.currentTarget;
                        const focusTime = historyControlFocusTimes.current.get(historyControl);
                        const pointerPress = event.detail !== 0 && focusTime !== undefined && performance.now() - focusTime < 500;
                        if ((event.detail === 0 && document.activeElement === historyControl) || (event.detail !== 0 && !pointerPress)) {
                          historyFocusGeneration.current += 1;
                          historyFocusAction.current = {
                            owner: historyId,
                            control: historyControl,
                            generation: historyFocusGeneration.current,
                            ownedBeforeCommit: false,
                          };
                        }
                        if (historyStart > 0) {
                          captureHistoryAnchor(historyId);
                          if (historyFocusAction.current?.control === historyControl && document.activeElement === historyControl) {
                            historyFocusAction.current.ownedBeforeCommit = true;
                          }
                          historyStarts.current.set(historyId, Math.max(0, historyStart - 100));
                          setHistoryCounts(previous => ({ ...previous, [historyId]: (previous[historyId] ?? 0) + 1 }));
                        } else if (panelThread?.id) {
                          const topId = allMessages[historyStart]?.id;
                          const stored = olderMessages.current.get(historyId) ?? [];
                          const head = panelMessages[0]?.id;
                          const anchor = stored.length && lastWindowHeads.current.get(historyId) === head ? stored[0].id : head;
                          lastWindowHeads.current.set(historyId, head);
                          void getThreadMessages(panelThread.id, anchor)
                            .then(page => {
                              const known = new Set(stored.map(item => item.id));
                              const fresh = page.messages.filter(item => !known.has(item.id));
                              const merged = [...stored, ...fresh].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
                              olderMessages.current.set(historyId, merged);
                              while (olderMessages.current.size > 8) {
                                const stale = [...olderMessages.current.keys()].find(key => key !== historyId);
                                if (stale === undefined) break;
                                olderMessages.current.delete(stale);
                                lastWindowHeads.current.delete(stale);
                                historyStarts.current.delete(stale);
                                readingPositions.current.delete(stale);
                              }
                              const topIndex = merged.findIndex(item => item.id === topId);
                              historyStarts.current.set(historyId, Math.max(0, (topIndex === -1 ? merged.length : topIndex) - 100));
                              captureHistoryAnchor(historyId);
                              if (historyFocusAction.current?.control === historyControl && document.activeElement === historyControl) {
                                historyFocusAction.current.ownedBeforeCommit = true;
                              }
                              setOlderPageTick(value => value + 1);
                            })
                            .catch(cause => {
                              if (historyFocusAction.current?.control === historyControl) historyFocusAction.current = null;
                              reportError(messageOf(cause));
                            });
                        }
                      }}
                    >
                      Load earlier messages
                    </button>
                  )}
                  {messageRows.map(({ message, updates }, rowIndex) => {
                    const roleLabel = message.from ? `Agent in ${message.from.title}` : messageRoleLabel(message.role);
                    const hasTime = Boolean(!updates && formatMessageTime(message.createdAt, preferences.timeFormat));
                    return (
                      <Fragment key={message.id}>
                        {rowBreaks.has(rowIndex) && <ConversationDayDivider dayKey={rowBreaks.get(rowIndex) ?? ''} now={localNow} />}
                        <div
                          data-message-id={message.id}
                          data-arrival={liveMessages.current.has(message.id) ? 'true' : undefined}
                          className={message.from ? 'message message-agent' : `message message-${message.role}`}
                        >
                          <span className="sr-only">{roleLabel}</span>
                          <div className="message-content">
                            {updates ? (
                              <WorkActivity updates={updates} timing={turnFolds.get(rowIndex)} timeFormat={preferences.timeFormat} working={Boolean(panelThread?.runId) && updates.at(-1)!.runId === panelThread!.runId} live={rowIndex === messageRows.length - 1 && Boolean(panelThread?.runId) && updates.at(-1)!.runId === panelThread!.runId} />
                            ) : message.role === 'assistant' ? (
                              <FileReferenceProvider value={fileRefContext}>
                                <AssistantProse
                                  message={message}
                                  arrivals={liveMessages.current}
                                  active={Boolean(panelThread?.runId && panelThread.runId === message.runId)}
                                  onJump={onReplyJump}
                                />
                              </FileReferenceProvider>
                            ) : message.role === 'user' ? (
                              <>
                                {message.from && <p className="message-from"><MessageCircleMore size={14} aria-hidden="true"/><strong>{message.from.title}</strong> {message.from.reply ? 'answered' : 'asks'}</p>}
                                {message.from ? <Markdown text={message.content} /> : <UserPromptDisclosure text={message.content} />}
                                <MessageAttachments attachments={message.attachments} />
                                {message.skills && <ul className="message-attachments" aria-label="Skills">{message.skills.map(skill => <li key={skill} className="message-attachment-item"><span className="message-attachment-chip"><Sparkles size={12} aria-hidden="true" />{skill}</span></li>)}</ul>}
                              </>
                            ) : (
                              <Markdown text={message.content} />
                            )}
                            {!updates && message.ciFailure && <CiMessageChip failure={message.ciFailure} />}
                          </div>
                          {snapshot.waitingMessages?.includes(message.id) ? (
                            <div className="message-meta" role="status">Waiting for the agent to read this</div>
                          ) : (hasTime || !updates && message.content.trim()) && (
                            <div className="message-meta">
                              {hasTime && <MessageTime createdAt={message.createdAt} timeFormat={preferences.timeFormat} />}
                              {!updates && message.content.trim() && <CopyButton text={message.content} label="Copy message" />}
                            </div>
                          )}
                          {conversationArtifacts.filter(artifact => artifact.messageId === message.id).map(renderConversationArtifact)}
                        </div>
                        {turnLines.get(rowIndex)?.map(item => (
                          <TurnDuration
                            key={item.runId}
                            timing={item}
                            timeFormat={preferences.timeFormat}
                            arrival={liveTurns.current.has(item.runId)}
                          />
                        ))}
                      </Fragment>
                    );
                  })}
                  {conversationArtifacts.filter(artifact => !allMessages.some(message => message.id === artifact.messageId)).map(renderConversationArtifact)}
                  {finishedOperations.length > 3 ? (
                    <details className="finished-operations">
                      <summary>{finishedOperations.length} finished actions{failedOperations > 0 && `, ${failedOperations} failed`}</summary>
                      {finishedOperations.map(renderOperation)}
                    </details>
                  ) : finishedOperations.map(renderOperation)}
                  {answeredRequests.length > 3 && (
                    <details className="finished-operations">
                      <summary>{answeredRequests.length} answered questions</summary>
                      {answeredRequests.map(renderRequest)}
                    </details>
                  )}
                  {panelRequests.filter(request => answeredRequests.length <= 3 || request.status !== 'accepted').map(renderRequest)}
                  {panelOperations.filter(operation => !finishedOperations.includes(operation)).map(renderOperation)}
                  {isActivePanel && panelThread && <ControlConsentPanel threadId={panelThread.id} />}
                  {panelThread && threadWorking(panelThread) && <RunStrip thread={panelThread} snapshot={snapshot} />}
                  {panelThread?.error && (delegatedThread(panelThread) || !runFailed(panelThread)) && <p className="notice" role="status">{panelThread.error}</p>}
                </div>
              </div>
            );
          })}
        </div>
        {latestAvailable && (
          <button
            className="jump-latest"
            onClick={() => {
              const position = conversationMotion.current?.jump();
              if (position) readingPositions.current.set(thread?.id ?? 'new', position);
              setLatestAvailable(false);
              onAnnouncement('');
            }}
          >
            Jump to latest
            <ArrowDown size={13} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</div>
      <div className="sr-only" aria-live="assertive" aria-atomic="true">{alert}</div>
    </>
  );
}
