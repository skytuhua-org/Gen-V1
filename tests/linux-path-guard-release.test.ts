import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  requests: [] as Record<string, unknown>[],
  mountReads: 0,
}));

vi.mock('node:net', async () => {
  const { EventEmitter } = await import('node:events');
  class FakeSocket extends EventEmitter {
    unref() { return this; }
    destroy() { this.emit('close'); }
    write(text: string, callback?: (error?: Error) => void) {
      const request = JSON.parse(text) as Record<string, unknown>;
      state.requests.push(request);
      const reply: Record<string, unknown> = request.command === 'hello'
        ? { id: request.id, protocol: 'gen-linux-directory-guard.v1', root: '/private/state' }
        : { id: request.id, entries: [] };
      callback?.();
      queueMicrotask(() => this.emit('data', Buffer.from(JSON.stringify(reply) + '\n')));
      return true;
    }
  }
  return { Socket: FakeSocket };
});

vi.mock('node:fs', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs')>();
  const directory = { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false, dev: 11n, ino: 22n, uid: 1000n, mode: 0o700n, nlink: 1n };
  return { ...original, fstatSync: vi.fn((fd: number) => fd === 3
    ? { isSocket: () => true }
    : { ...directory, uid: 999n, mode: 0n }) };
});

vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  const directory = { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false, dev: 11n, ino: 22n, uid: 1000n, mode: 0o700n, nlink: 1n };
  return { ...original,
    realpath: vi.fn(async () => '/private/state'),
    lstat: vi.fn(async () => directory),
  };
});

vi.mock('../packages/core/linux-proc-file.ts', () => ({
  readLinuxProcText: vi.fn(async (path: string) => {
    if (path === '/proc/self/uid_map') return '0 0 4294967295\n';
    if (path === '/proc/self/status') return 'Name:node\nNoNewPrivs:\t1\nCapEff:\t0000000000000000\nCapPrm:\t0000000000000000\nCapBnd:\t0000000000000000\nCapAmb:\t0000000000000000\n';
    if (path === '/proc/self/mountinfo') {
      state.mountReads += 1;
      if (state.mountReads > 1) throw Object.assign(new Error('bounded file input exceeds its limit'), { code: 'RESOURCE_LIMIT' });
      return '1 1 8:1 / /private/state rw,relatime - ext4 /dev/root rw\n';
    }
    throw new Error('unexpected proc path');
  }),
  readLinuxProcTextSync: vi.fn(() => ''),
}));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const uidDescriptor = Object.getOwnPropertyDescriptor(process, 'geteuid');
afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  if (uidDescriptor) Object.defineProperty(process, 'geteuid', uidDescriptor); else delete (process as NodeJS.Process & { geteuid?: unknown }).geteuid;
  vi.restoreAllMocks();
});

describe('Linux directory guard acquisition cleanup', () => {
  it('releases the exact acquisition when post-acquire evidence validation fails', async () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    Object.defineProperty(process, 'geteuid', { value: () => 1000, configurable: true });
    state.requests.length = 0; state.mountReads = 0;
    const { withLinuxDirectoryGuard } = await import('../packages/core/linux-path-guard.ts');
    let entered = false;
    await expect(withLinuxDirectoryGuard([{ path: '/private/state/project', leaf: false }], new AbortController().signal, async () => { entered = true; }))
      .rejects.toMatchObject({ code: 'RESOURCE_LIMIT' });
    expect(entered).toBe(false);
    expect(state.requests.map(request => request.command)).toEqual(['hello', 'acquire', 'release']);
    expect(state.requests[2]?.id).toBe(state.requests[1]?.id);
  });
});
