import type {Snapshot, Thread} from '../../../packages/contracts/index.ts';

export const threadParent = (thread: Thread) => thread.sideParentId ?? thread.parentThreadId;
export const delegatedThread = (thread: Thread) => thread.kind === 'delegate';
export const threadProject = (thread: Thread) => thread.projectId ?? 'unassigned';
export const hasPinnedAccount = (thread: Thread | undefined, snapshot: Snapshot) =>
  Boolean(
    thread &&
      (thread.accountId !== undefined ||
        thread.modelId ||
        thread.sessionPath ||
        thread.runId ||
        thread.epoch > 0 ||
        snapshot.messages.some(message => message.threadId === thread.id)),
  );
