import type {Thread} from './index.ts';

export type ThreadNavigationRow = Pick<Thread, 'id' | 'title' | 'projectId' | 'projectName' | 'createdAt' | 'updatedAt' | 'status' | 'runId' | 'kind' | 'parentThreadId' | 'presentation'> & Partial<Pick<Thread,'workspaceId'|'modelId'|'thinkingLevel'|'sideParentId'|'group'|'error'>> & {threadRevision?: string};
/** Presentation metadata identity, not command or credential authority. */
export function threadNavigationRevision(thread: Pick<Thread,'id'|'updatedAt'> & Partial<Pick<Thread,'projectId'|'workspaceId'|'epoch'|'modelId'|'thinkingLevel'|'kind'|'parentThreadId'>>): string {
  return JSON.stringify([thread.id,thread.projectId??null,thread.workspaceId??null,thread.epoch??null,thread.updatedAt,thread.modelId??null,thread.thinkingLevel??null,thread.kind??null,thread.parentThreadId??null]);
}
