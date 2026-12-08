import type { BrowserServer } from '@playwright/test';
import { beforeEach, expect, it, vi } from 'vitest';
import { recordWindow } from '../../scripts/review-capture.ts';
import { mockCaptureProcesses, recordingPageDouble } from './test-utils.ts';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

it.each(['Page.stopScreencast', 'detach'])('finishes the encoder when compositor %s rejects', async failedStep => {
  const error = new Error('compositor disconnected');
  const calls: string[] = [];
  mockCaptureProcesses(() => calls.push('encoder finished'));
  const { page } = recordingPageDouble({ calls, failStep: failedStep, failure: error });

  const stop = await recordWindow({} as BrowserServer, page, 'fixture.mp4');
  await expect(stop()).rejects.toBe(error);
  expect(calls).toEqual(['Page.startScreencast', 'Page.stopScreencast', 'detach', 'encoder finished']);
});
