import { useEffect, useState } from 'react';
import { projectContextSchema, projectPullRequestListResponseSchema, type ProjectContext } from '../../../packages/contracts/workspace';
import type { z } from 'zod';
import { getSchema } from './api';

type ChatPlace = { id: string; projectId?: string | null };
export type PullRequest = z.infer<typeof projectPullRequestListResponseSchema>['items'][number];

/** The last answer for a chat shows at once, while a new one loads. */
const known = new Map<string, unknown>();

function useProjectData<T>(schema: z.ZodType<T>, chat: ChatPlace | undefined, path: string, version: string): T | undefined {
  const url = chat?.projectId ? `/api/projects/${encodeURIComponent(chat.projectId)}/${path}${encodeURIComponent(chat.id)}` : '';
  const [, setLoaded] = useState(0);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    getSchema(schema, url, controller.signal)
      .then(value => { known.set(url, value); setLoaded(count => count + 1); })
      // A folder that moved or a missing sign-in leaves the rows out; the panels explain why.
      .catch(() => {});
    return () => controller.abort();
  }, [schema, url, version]);
  return known.get(url) as T | undefined;
}

/** Machine, checkout, branch and changes of a chat with a project. `version` asks again. */
export const useChatContext = (chat: ChatPlace | undefined, version = '') =>
  useProjectData<ProjectContext>(projectContextSchema, chat, 'context?threadId=', version);

/** Pull requests linked to the chat, and those of the branch it works on. */
export const useChatPullRequests = (chat: ChatPlace | undefined, version = '') =>
  useProjectData(projectPullRequestListResponseSchema, chat, 'pull-requests?linked=branch&threadId=', version)?.items;
