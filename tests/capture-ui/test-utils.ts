import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { Page } from '@playwright/test';
import { afterEach, vi } from 'vitest';
import type { Run } from '../../scripts/capture-ui/scope';

const temporaryDirectories: string[] = [];
afterEach(() => { for (const directory of temporaryDirectories.splice(0).reverse()) rmSync(directory, { recursive: true, force: true }); });

export function captureTempDir(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirectories.push(directory); return directory;
}

export function captureCommandRunner(responses: Record<string, string | Error>) {
  const calls: { cmd: string; args: string[] }[] = [];
  const run: Run = (cmd, args) => {
    calls.push({ cmd, args });
    const response = responses[[cmd, ...args].join(' ')];
    if (response instanceof Error) throw response;
    if (response === undefined) throw Error(`Unexpected command: ${cmd} ${args.join(' ')}`);
    return response;
  };
  return { run, calls };
}

export function recordingPageDouble(options: { existingCursor?: boolean; failStep?: string; failure?: Error; tracePage?: boolean; calls?: string[] } = {}) {
  const calls = options.calls ?? [];
  const session = {
    on() {},
    async send(method: string) { calls.push(method); if (method === options.failStep) throw options.failure; },
    async detach() { calls.push('detach'); if (options.failStep === 'detach') throw options.failure; },
  };
  const page = {
    async bringToFront() {},
    context() { return { async newCDPSession() { if (options.tracePage) calls.push('newCDPSession'); return session; } }; },
    async screenshot() { return Buffer.from('fixture'); },
    async addInitScript() { if (options.tracePage) calls.push('install-init-script'); },
    async evaluate() { if (options.tracePage) calls.push('evaluate'); return options.existingCursor === true; },
  } as unknown as Page;
  return { page, calls };
}

export function mockCaptureProcesses(onEncoderFinish?: () => void) {
  vi.mocked(spawn).mockImplementation((executable) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() }) as EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough };
    if (executable === 'ffprobe') {
      child.stdin.resume();
      queueMicrotask(() => { child.stdout.end(JSON.stringify({ streams: [], format: {} })); child.emit('close', 0); });
    } else {
      child.stdin.resume();
      child.stdin.once('finish', () => { onEncoderFinish?.(); child.emit('close', 0); });
    }
    return child as unknown as ChildProcess;
  });
}
