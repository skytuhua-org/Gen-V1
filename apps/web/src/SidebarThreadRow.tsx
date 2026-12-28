import type { CSSProperties, DragEvent, ReactNode } from 'react';
import { Bot, Check, CircleAlert, CircleCheck, CircleDashed, CircleX, CornerDownRight, MessageCircle, MessagesSquare, Undo2 } from 'lucide-react';
import type { ThreadNavigationRow as Thread } from '../../../packages/contracts/shell-read-models';
import { fillInk, type UiPreferences } from '../../../packages/contracts/preferences';
import { displayThreadTitle } from './thread-title';
import { searchTokens, threadSearchTitleParts } from './thread-search';
import { projectColor } from './project-colors';
import { ProviderIcon } from './provider-icons';
import { isWorking, runFailed, sidebarStatus, type SidebarDetail, type SidebarStatus } from './sidebar-rows';

export const threadAge = (value: string, now: number) => {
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
      : runFailed(thread) ? 'Failed' : thread.status.charAt(0).toUpperCase() + thread.status.slice(1);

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
  return <span className="thread-project-icon" style={{ '--project-color': color, '--project-ink': color && fillInk(color) } as CSSProperties} aria-hidden="true">
    {project.projectName?.trim() ? projectInitials(project.projectName) : <MessagesSquare size={11} />}
  </span>;
}

/** Single letters are only marked when nothing longer was typed. */
const marked = (text: string, search: string) => {
  const words = searchTokens(search), long = words.filter(word => word.length > 1);
  return threadSearchTitleParts(text, (long.length ? long : words).join(' ')).map((part, index) =>
    part.marked ? <mark key={index} className="thread-search-hit">{part.text}</mark> : part.text);
};

export function SidebarThreadRow({ item, detail, helpers = 0, child, settled, busy, selected, search, now, preferences, shortcut, tabIndex, focused, onFocus, onBlur, onKeyDown, onOpen, onMenu, onPoint, settle, menu, drag }: {
  item: Thread;
  detail?: SidebarDetail;
  /** Side chats and helpers that belong to this chat. */
  helpers?: number;
  child?: boolean;
  settled?: boolean;
  /** It works, or one of its helpers does. */
  busy?: boolean;
  selected: boolean;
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
  /** The pointer rests on the row, or leaves it or moves to its buttons. */
  onPoint?: (row: HTMLElement | null) => void;
  settle?: () => void;
  menu?: ReactNode;
  drag?: { start: (event: DragEvent) => void; end: (event: DragEvent) => void };
}) {
  const status = sidebarStatus(item), title = displayThreadTitle(item), oneLine = child || settled;
  const provider = item.modelId?.split('/')[0];
  return (
    <div
      data-thread-id={item.id}
      className={`sidebar-thread-row ${selected ? 'active' : ''}`}
      data-child={child || undefined}
      data-settled={settled || undefined}
      data-status={status}
      draggable={Boolean(drag)}
      onDragStart={event => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', title);
        drag?.start(event);
      }}
      onDragEnd={drag?.end}
      onPointerOver={event => onPoint?.((event.target as Element).closest('.sidebar-thread-actions') ? null : event.currentTarget)}
      onPointerLeave={() => onPoint?.(null)}
      onFocus={onFocus}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onBlur(); }}
      onContextMenu={event => { event.preventDefault(); onMenu(); }}
    >
      <button
        type="button"
        className="thread-item"
        data-escape-scope="true"
        aria-keyshortcuts={shortcut || undefined}
        aria-label={threadRowLabel(item)}
        aria-description={[item.projectName || 'No project', detail?.note].filter(Boolean).join('. ')}
        aria-current={selected ? 'page' : undefined}
        tabIndex={tabIndex}
        onKeyDown={onKeyDown}
        onClick={onOpen}
      >
        {child ? <span className="thread-child-icon" aria-hidden="true">{item.sideParentId ? <MessageCircle size={12} /> : <Bot size={12} />}</span> : <ProjectIcon project={item} preferences={preferences} />}
        <span className="thread-item-title">{marked(title, search)}</span>
        {status ? <StatusIcon status={status} /> : <time className="thread-item-status" dateTime={item.updatedAt}>{threadAge(item.updatedAt, now)}</time>}
        {!oneLine && <span className="thread-item-more">
          <span className="thread-item-note" data-tone={detail?.tone}>{detail?.note ? marked(detail.note, search) : 'No messages yet'}</span>
          {helpers > 0 && <span className="thread-item-helpers" aria-hidden="true"><CornerDownRight size={11} />{helpers}</span>}
          {provider && <ProviderIcon provider={provider} size={13} />}
        </span>}
        <span className="sr-only thread-item-state">{threadStatus(item)}</span>
      </button>
      <span className="sidebar-thread-actions">
        {menu}
        {settle && <button
          type="button"
          className="sidebar-row-action"
          aria-label={`${settled ? 'Un-settle' : 'Settle'} ${title}`}
          title={settled ? 'Un-settle thread' : busy ? 'Stop the agent before you settle this thread' : 'Settle thread'}
          disabled={!settled && busy}
          tabIndex={focused ? 0 : -1}
          onClick={settle}
        >
          {settled ? <Undo2 size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
        </button>}
      </span>
    </div>
  );
}
