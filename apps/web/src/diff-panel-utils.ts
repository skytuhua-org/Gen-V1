import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import type { GitFile, GitStatus } from '../../../packages/workspace/tools.ts';
import { ApiError, authenticated, csrfToken, getJson, read } from './api.ts';
import { plainErrorText } from './PanelEmptyState';

export const projectGet = <T,>(url: string, signal?: AbortSignal) => getJson<T>(url, signal);

export const projectPost = <T,>(url: string, body: unknown, isCurrent?: () => boolean) =>
  authenticated(() => {
    if (isCurrent && !isCurrent()) throw new ApiError('CAPABILITY_DENIED', 'The owning workspace changed.');
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken },
      body: JSON.stringify(body),
    });
  }).then(read<T>);

export const projectMessage = (error: unknown) =>
  plainErrorText(error, 'The project tool could not complete this request.');

export function useProjectRequest<T>(url: string, active: boolean, schema?: z.ZodType<T>) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const requestedAt = useRef(0);
  const generation = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const activeLoad = useRef<(() => Promise<void>) | null>(null);
  const load = useCallback(async (): Promise<void> => {
    if (activeLoad.current !== load) return;
    const captured = ++generation.current;
    const started = Date.now();
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setError('');
    setErrorCode('');
    try {
      const raw = await projectGet<unknown>(url, controller.signal);
      let next: T;
      if (schema) {
        const parsed = schema.safeParse(raw);
        if (!parsed.success) throw Error('The project response is invalid.');
        next = parsed.data;
      } else {
        next = raw as T;
      }
      if (captured === generation.current) {
        requestedAt.current = started;
        setValue(next);
      }
    } catch (cause) {
      if (captured === generation.current && !controller.signal.aborted) {
        setError(projectMessage(cause));
        setErrorCode(cause instanceof ApiError ? cause.code : '');
      }
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, [url, schema]);
  activeLoad.current = load;
  useEffect(() => {
    activeLoad.current = load;
    setValue(null);
    requestedAt.current = 0;
    if (active) void load();
    return () => {
      activeLoad.current = null;
      generation.current++;
      pending.current?.abort();
      pending.current = null;
      requestedAt.current = 0;
    };
  }, [load, active]);
  return { value, error, errorCode, load, setError, requestedAt };
}

export function porcelainStatus(index: string, worktree: string): string {
  const codes = (index ?? '') + (worktree ?? '');
  if (codes === 'AA' || codes === 'DD') return 'Unmerged';
  for (const [letter, word] of [
    ['U', 'Unmerged'],
    ['R', 'Renamed'],
    ['C', 'Copied'],
    ['D', 'Deleted'],
    ['A', 'Added'],
    ['T', 'Type changed'],
    ['M', 'Modified'],
    ['?', 'Untracked'],
  ] as const) {
    if (codes.includes(letter)) return word;
  }
  return 'Modified';
}

export function extractFileDiff(unified: string, path: string, oldPath?: string): string {
  if (!unified?.trim()) return '';
  const chunks = unified.split(/(?=^diff --(?:git|cc|combined) )/m).filter(chunk => chunk.trim().length > 0);
  if (!chunks.some(chunk => chunk.startsWith('diff --'))) return unified;
  const candidates = [path, oldPath].filter((value): value is string => Boolean(value));
  const matches = (chunk: string) => {
    const lines = chunk.split(/\r?\n/);
    const header = lines[0] ?? '';
    for (const candidate of candidates) {
      if (
        header.endsWith(` b/${candidate}`) ||
        header.endsWith(` "b/${candidate}"`) ||
        header.includes(` a/${candidate} `) ||
        header.includes(`"a/${candidate}" `)
      ) {
        return true;
      }
    }
    for (const line of lines.slice(1, 8)) {
      for (const candidate of candidates) {
        if (
          line === `+++ b/${candidate}` ||
          line === `+++ "b/${candidate}"` ||
          line === `--- a/${candidate}` ||
          line === `--- "a/${candidate}"`
        ) {
          return true;
        }
      }
    }
    return false;
  };
  return chunks.filter(matches).join('');
}

/** Git holds two versions of the file until someone resolves them. */
export const isUnmerged = (file: GitFile) => porcelainStatus(file.index, file.worktree) === 'Unmerged';

export const isUnstaged = (file: GitFile) => Boolean(file.untracked || file.worktree !== ' ');

export function fileDiffText(value: GitStatus, file: GitFile): string {
  if (file.binary || file.untracked) return '';
  const unstaged = isUnstaged(file);
  if (file.staged && !unstaged) return extractFileDiff(value.stagedDiff, file.path, file.oldPath);
  const worktreeDiff = extractFileDiff(value.diff, file.path, file.oldPath);
  return worktreeDiff || extractFileDiff(value.stagedDiff, file.path, file.oldPath);
}
