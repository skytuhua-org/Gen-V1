import type { CSSProperties, ReactNode } from 'react';
import { Archive, ArchiveRestore, Bot, CircleAlert, CircleCheck, CircleDashed, CircleX, CornerDownRight, MessageCircle, MessagesSquare } from 'lucide-react';
import type { ThreadNavigationRow as Thread } from '../../../packages/contracts/shell-read-models';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import { displayThreadTitle } from './thread-title';
import { searchTokens, threadSearchTitleParts } from './thread-search';
import { projectColor } from './project-colors';
import { ProviderIcon } from './provider-icons';
import { isWorking, sidebarStatus, type SidebarDetail, type SidebarStatus } from './sidebar-rows';

const threadAge = (value: string, now: number) => {
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return 'Unknown';
  const minutes = Math.max(0, Math.floor((now - date) / 60000));
  return minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
};

const STATUS: Record<SidebarStatus, { label: string; icon: ReactNode }> = {
  input: { label: 'Needs you', icon: <CircleAlert size={13} aria-hidden="true" /> },
  working: { label: 'Working', icon: <CircleDashed size={13} aria-hidden="true" /> },
  failed: { label: 'Failed', icon: <CircleX size={13} aria-hidden="true" /> },
  done: { label: 'Done', icon: <CircleCheck size={13} aria-hidden="true" /> },
};

const threadStatus = (thread: Thread) =>
  thread.status === 'awaiting_input' ? 'Needs you'
    : isWorking(thread) ? 'Working'
      : thread.status.charAt(0).toUpperCase() + thread.status.slice(1);

export const threadRowLabel = (thread: Thread) =>
  `${displayThreadTitle(thread)} ${threadStatus(thread)}${thread.presentation?.unread ? ' Unread' : ''}${thread.presentation?.pinned ? ' Pinned' : ''}`;

export function StatusIcon({ status, children }: { status: SidebarStatus; children?: ReactNode }) {
  return <span className="thread-item-status" data-status={status}>{STATUS[status].icon}{children ?? <span className="sr-only">{STATUS[status].label}</span>}</span>;
}

const projectInitials = (name: string) => {
  const words = name.split(/[\s_-]+/).filter(Boolean);
  return (words.length > 1 ? words[0]!.charAt(0) + words[1]!.charAt(0) : name.trim().slice(0, 2)).toUpperCase();
};

export function ProjectIcon({ project, preferences }: { project: Pick<Thread, 'projectId' | 'projectName'>; preferences: UiPreferences }) {
  const color = projectColor({ kind: 'local' }, project.projectId ?? project.projectName ?? undefined, preferences.projectColors);
  return <span className="thread-project-icon" style={{ '--project-color': color } as CSSProperties} aria-hidden="true">
    {project.projectName?.trim() ? projectInitials(project.projectName) : <MessagesSquare size={11} />}
  </span>;
}

/** Single letters are only marked when nothing longer was typed. */
const marked = (text: string, search: string) => {
  const words = searchTokens(search), long = words.filter(word => word.length > 1);
  return threadSearchTitleParts(text, (long.length ? long : words).join(' ')).map((part, index) =>
    part.marked ? <mark key={index} className="thread-search-hit">{part.text}</mark> : part.text);
};

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
const day = (value: string) => new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** Everything that helps to recognise a chat, one fact per line. */
function rowHelp(item: Thread, detail: SidebarDetail | undefined, modelName: string | undefined, now: number): string {
  const age = threadAge(item.updatedAt, now), files = detail?.files ?? [], title = displayThreadTitle(item);
  return [
    title,
    [item.projectName || 'No project', item.group && `Group: ${item.group.name}`].filter(Boolean).join(' · '),
    [modelName ?? item.modelId?.split('/').at(-1), detail && plural(detail.messages, 'message')].filter(Boolean).join(' · '),
    `Started ${day(item.createdAt)} · Used ${age === 'now' ? 'just now' : `${age} ago`}`,
    files.length > 0 && `Changed ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`,
    detail?.first && detail.first !== title && `First message: ${detail.first.length > 160 ? detail.first.slice(0, 160) + '…' : detail.first}`,
  ].filter(Boolean).join('\n');
}

export function SidebarThreadRow({ item, detail, helpers = 0, child, archived, selected, modelName, search, now, preferences, shortcut, tabIndex, focused, onFocus, onBlur, onKeyDown, onOpen, onMenu, archive, menu, drag }: {
  item: Thread;
  detail?: SidebarDetail;
  /** Side chats and helpers that belong to this chat. */
  helpers?: number;
  child?: boolean;
  archived?: boolean;
  selected: boolean;
  modelName?: string;
  search: string;
  now: number;
  preferences: UiPreferences;
  shortcut?: string;
  tabIndex: number;
  focused: boolean;
  onFocus: () => void;
  onBlur: () => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
  onOpen: () => void;
  onMenu: () => void;
  archive: () => void;
  menu?: ReactNode;
  drag?: { start: () => void; end: () => void };
}) {
  const status = archived ? undefined : sidebarStatus(item), title = displayThreadTitle(item);
  const age = threadAge(status === 'working' ? detail?.startedAt ?? item.updatedAt : item.updatedAt, now);
  const provider = item.modelId?.split('/')[0];
  return (
    <div
      data-thread-id={item.id}
      className={`sidebar-thread-row ${selected ? 'active' : ''}`}
      data-child={child || undefined}
      data-archived={archived || undefined}
      draggable={Boolean(drag)}
      onDragStart={event => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', title);
        drag?.start();
      }}
      onDragEnd={drag?.end}
      onFocus={onFocus}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onBlur(); }}
      onContextMenu={event => { event.preventDefault(); onMenu(); }}
    >
      <button
        type="button"
        className="thread-item"
        data-escape-scope="true"
        data-tooltip={archived ? `Restore and open\n${rowHelp(item, detail, modelName, now)}` : rowHelp(item, detail, modelName, now)}
        data-tooltip-side="right"
        aria-keyshortcuts={shortcut || undefined}
        aria-label={archived ? `Restore and open ${title}` : threadRowLabel(item)}
        aria-description={[item.projectName || 'No project', detail?.note].filter(Boolean).join('. ')}
        aria-current={selected ? 'page' : undefined}
        tabIndex={tabIndex}
        onKeyDown={onKeyDown}
        onClick={onOpen}
      >
        {child ? <span className="thread-child-icon" aria-hidden="true">{item.sideParentId ? <MessageCircle size={12} /> : <Bot size={12} />}</span> : <ProjectIcon project={item} preferences={preferences} />}
        <span className="thread-item-title">{marked(title, search)}</span>
        {status ? <StatusIcon status={status}>{age}</StatusIcon> : <time className="thread-item-status" dateTime={item.updatedAt}>{age}</time>}
        {!child && !archived && <span className="thread-item-more">
          <span className="thread-item-note" data-tone={detail?.tone}>{detail?.note ? marked(detail.note, search) : 'No messages yet'}</span>
          {helpers > 0 && <span className="thread-item-helpers" aria-hidden="true"><CornerDownRight size={11} />{helpers}</span>}
          {provider && <ProviderIcon provider={provider} size={13} />}
        </span>}
        <span className="sr-only thread-item-state">{threadStatus(item)}</span>
      </button>
      <span className="sidebar-thread-actions">
        <button
          type="button"
          className="sidebar-row-action"
          aria-label={`${archived ? 'Restore' : 'Archive'} ${title}`}
          title={archived ? 'Restore' : item.runId ? 'Stop the task before archiving.' : 'Archive'}
          disabled={!archived && Boolean(item.runId)}
          tabIndex={focused ? 0 : -1}
          onClick={archive}
        >
          {archived ? <ArchiveRestore size={13} aria-hidden="true" /> : <Archive size={13} aria-hidden="true" />}
        </button>
        {menu}
      </span>
    </div>
  );
}
