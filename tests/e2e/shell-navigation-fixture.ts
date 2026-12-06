import type {Thread} from '../../packages/contracts';
import type {NavigationPage, ThreadNavigationRow} from '../../packages/contracts/shell-read-models';

/** Browser navigation rows expose shell metadata only, never the full Thread record. */
export function shellNavigationRow(thread: Thread | ThreadNavigationRow): ThreadNavigationRow {
  const presentation = thread.presentation;
  return {
    id: thread.id, title: thread.title, projectName: thread.projectName, createdAt: thread.createdAt, updatedAt: thread.updatedAt,
    status: thread.status, runId: thread.runId,
    ...(thread.projectId ? {projectId: thread.projectId} : {}),
    ...(thread.kind ? {kind: thread.kind} : {}),
    ...(thread.parentThreadId ? {parentThreadId: thread.parentThreadId} : {}),
    ...('workspaceId' in thread && thread.workspaceId ? {workspaceId: thread.workspaceId} : {}),
    ...(thread.modelId !== undefined ? {modelId: thread.modelId} : {}),
    ...(thread.thinkingLevel !== undefined ? {thinkingLevel: thread.thinkingLevel} : {}),
    ...('threadRevision' in thread && thread.threadRevision ? {threadRevision: thread.threadRevision} : {}),
    ...(presentation ? {presentation: {
      ...(presentation.pinned !== undefined ? {pinned: presentation.pinned} : {}),
      ...(presentation.unread !== undefined ? {unread: presentation.unread} : {}),
      ...(presentation.settled !== undefined ? {settled: presentation.settled} : {}),
      ...(presentation.order !== undefined ? {order: presentation.order} : {}),
    }} : {}),
  };
}

export function shellNavigationPage(threads: (Thread | ThreadNavigationRow)[], sequence = 1): NavigationPage {
  const items = threads.map(shellNavigationRow);
  return {
    sequence, total: items.length, items, nextCursor: null, order: 'created-desc',
    stats: {
      pinned: items.filter(row => row.presentation?.pinned).length,
      working: items.filter(row => row.runId || row.status === 'working').length,
      waiting: items.filter(row => row.status === 'awaiting_input').length,
      settled: items.filter(row => row.presentation?.settled).length,
      minOrder: Math.min(0, ...items.map(row => row.presentation?.order ?? 0)),
      maxOrder: Math.max(0, ...items.map(row => row.presentation?.order ?? 0)),
    },
  };
}
