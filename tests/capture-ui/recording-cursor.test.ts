import { spawn } from 'node:child_process';
import type { BrowserServer } from '@playwright/test';
import { beforeEach, expect, it, vi } from 'vitest';
import { recordWindow } from '../../scripts/review-capture.ts';
import { mockCaptureProcesses, recordingPageDouble } from './test-utils.ts';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

it.each<[string, 'none' | undefined, boolean]>([
  ['preserves synthetic cursor installation for callers that omit options', undefined, true],
  ['installs no cursor init script or cursor evaluation in none mode', 'none', false],
])('%s', async (_title, cursor, installsCursor) => {
  mockCaptureProcesses();
  const { page, calls } = recordingPageDouble({ tracePage: true });
  const stop = cursor
    ? await recordWindow({} as BrowserServer, page, 'fixture.mp4', { cursor })
    : await recordWindow({} as BrowserServer, page, 'fixture.mp4');
  await stop();
  expect(calls.includes('install-init-script')).toBe(installsCursor);
  expect(calls.filter(call => call === 'evaluate')).toHaveLength(1);
});

it.each([
  ['rejects a none-mode recording when the page already has the review cursor', true, false, 0],
  ['rejects none mode on a page already used for synthetic recording', false, true, 1],
] as const)('%s', async (_title, existingCursor, recordFirst, sessionCount) => {
  mockCaptureProcesses();
  const { page, calls } = recordingPageDouble({ existingCursor, tracePage: true });
  if (recordFirst) {
    const stop = await recordWindow({} as BrowserServer, page, 'first.mp4');
    await stop();
  }
  await expect(recordWindow({} as BrowserServer, page, recordFirst ? 'second.mp4' : 'fixture.mp4', { cursor: 'none' })).rejects.toThrow('already instrumented');
  expect(calls.filter(call => call === 'newCDPSession')).toHaveLength(sessionCount);
  if (!recordFirst) expect(spawn).not.toHaveBeenCalled();
});
