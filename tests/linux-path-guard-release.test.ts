import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  requests: [] as Record<string, unknown>[],
  mountReads: 0,
  failMountReadsAfter: 0,
  sockets: [] as Array<{ destroy(): void }>,
  respond: undefined as undefined | ((request: Record<string, unknown>) => Record<string, unknown> | 'hold' | undefined),
}));

vi.mock('node:net', async () => {
  const { EventEmitter } = await import('node:events');
  class FakeSocket extends EventEmitter {
    closed = false;
    constructor() {
      super();
      state.sockets.push(this);
    }
    unref() { return this; }
    destroy() {
      if (this.closed) return;
      this.closed = true;
      this.emit('close');
    }
    write(text: string, callback?: (error?: Error) => void) {
      const request = JSON.parse(text) as Record<string, unknown>;
      state.requests.push(request);
      const custom = request.command === 'hello' ? undefined : state.respond?.(request);
      const reply: Record<string, unknown> | undefined = custom === 'hold' ? undefined : custom ?? (request.command === 'hello'
        ? { id: request.id, protocol: 'gen-linux-directory-guard.v1', root: '/private/state' }
        : { id: request.id, entries: [] });
      callback?.();
      if (reply) queueMicrotask(() => { if (!this.closed) this.emit('data', Buffer.from(JSON.stringify(reply) + '\n')); });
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
      if (state.failMountReadsAfter && state.mountReads > state.failMountReadsAfter) throw Object.assign(new Error('bounded file input exceeds its limit'), { code: 'RESOURCE_LIMIT' });
      return '1 1 8:1 / /private/state rw,relatime - ext4 /dev/root rw\n2 2 8:1 /project /private/state/project rw,relatime - ext4 /dev/root rw\n';
    }
    throw new Error('unexpected proc path');
  }),
  readLinuxProcTextSync: vi.fn(() => ''),
}));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const uidDescriptor = Object.getOwnPropertyDescriptor(process, 'geteuid');
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function linuxFixture() {
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
  Object.defineProperty(process, 'geteuid', { value: () => 1000, configurable: true });
}
beforeEach(() => {
  vi.resetModules();
  state.requests.length = 0;
  state.sockets.length = 0;
  state.mountReads = 0;
  state.failMountReadsAfter = 0;
  state.respond = undefined;
});
afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  if (uidDescriptor) Object.defineProperty(process, 'geteuid', uidDescriptor); else delete (process as NodeJS.Process & { geteuid?: unknown }).geteuid;
  vi.restoreAllMocks();
});

describe('Linux directory guard acquisition cleanup', () => {
  it('releases the exact acquisition when post-acquire evidence validation fails', async () => {
    linuxFixture();
    state.failMountReadsAfter = 1;
    const { withLinuxDirectoryGuard } = await import('../packages/core/linux-path-guard.ts');
    let entered = false;
    await expect(withLinuxDirectoryGuard([{ path: '/private/state/project', leaf: false }], new AbortController().signal, async () => { entered = true; }))
      .rejects.toMatchObject({ code: 'RESOURCE_LIMIT' });
    expect(entered).toBe(false);
    expect(state.requests.map(request => request.command)).toEqual(['hello', 'acquire', 'release']);
    expect(state.requests[2]?.id).toBe(state.requests[1]?.id);
  });

  it('keeps an ordinary request failure scoped to its owning concurrent guard', async () => {
    linuxFixture();
    state.respond = request => request.command === 'removeOwned' ? { id: request.id, error: 'CAPABILITY_DENIED', message: 'Unsupported Linux guard policy' } : undefined;
    const { withLinuxDirectoryGuard } = await import('../packages/core/linux-path-guard.ts');
    const firstEntered = deferred<void>(), secondEntered = deferred<void>(), secondSettled = deferred<void>();
    const grant = [{ path: '/private/state/project', leaf: false }];
    const first = withLinuxDirectoryGuard(grant, new AbortController().signal, async () => {
      firstEntered.resolve();
      await secondSettled.promise;
      return 'first-ok';
    });
    await firstEntered.promise;
    const second = withLinuxDirectoryGuard(grant, new AbortController().signal, async session => {
      secondEntered.resolve();
      await expect(session.rpc({ command: 'removeOwned', id: 'remove-request', path: '/private/state/project/file' })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
      return 'swallowed-owned-failure';
    });
    void second.then(
      () => secondSettled.resolve(),
      () => secondSettled.resolve(),
    );
    await secondEntered.promise;
    await expect(second).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    await expect(first).resolves.toBe('first-ok');
    await expect(withLinuxDirectoryGuard(grant, new AbortController().signal, async () => 'later-ok')).resolves.toBe('later-ok');
    const acquisitions = state.requests.filter(request => request.command === 'acquire');
    const releases = state.requests.filter(request => request.command === 'release');
    expect(acquisitions).toHaveLength(3);
    expect(releases.length).toBeGreaterThanOrEqual(3);
    expect(new Set(releases.map(request => request.id)).size).toBe(3);
  });

  it('blocks post-fault mutating requests before dispatch while allowing owning release cleanup', async () => {
    linuxFixture();
    state.respond = request => request.command === 'removeOwned' && request.path === '/private/state/project/first'
      ? { id: request.id, error: 'CAPABILITY_DENIED', message: 'Unsupported Linux guard policy' }
      : undefined;
    const { withLinuxDirectoryGuard } = await import('../packages/core/linux-path-guard.ts');
    const grant = [{ path: '/private/state/project', leaf: false }];
    await expect(withLinuxDirectoryGuard(grant, new AbortController().signal, async session => {
      await expect(session.rpc({ command: 'removeOwned', id: 'faulting-request', path: '/private/state/project/first' })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
      await expect(session.rpc({ command: 'removeOwned', id: 'post-fault-request', path: '/private/state/project/second' })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
      await expect(session.rpc({ command: 'replaceOwned', id: 'post-fault-replace', source: '/private/state/project/source', destination: '/private/state/project/destination' })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
      return 'swallowed-owned-failure';
    })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    expect(state.requests.some(request => request.id === 'post-fault-request' || request.path === '/private/state/project/second')).toBe(false);
    expect(state.requests.some(request => request.id === 'post-fault-replace' || request.source === '/private/state/project/source')).toBe(false);
    expect(state.requests.filter(request => request.command === 'removeOwned')).toHaveLength(1);
    expect(state.requests.some(request => request.command === 'release')).toBe(true);
  });

  it('rejects unresolved requests and every active guard when broker transport is lost', async () => {
    linuxFixture();
    state.respond = request => request.command === 'removeOwned' ? 'hold' : undefined;
    const { withLinuxDirectoryGuard } = await import('../packages/core/linux-path-guard.ts');
    const firstEntered = deferred<void>(), secondEntered = deferred<void>(), finishSecond = deferred<void>();
    const grant = [{ path: '/private/state/project', leaf: false }];
    const first = withLinuxDirectoryGuard(grant, new AbortController().signal, async session => {
      firstEntered.resolve();
      await secondEntered.promise;
      const inFlight = session.rpc({ command: 'removeOwned', id: 'transport-loss-request', path: '/private/state/project/file' });
      await vi.waitFor(() => expect(state.requests.some(request => request.id === 'transport-loss-request')).toBe(true));
      state.sockets[0]?.destroy();
      await expect(inFlight).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
      finishSecond.resolve();
    });
    await firstEntered.promise;
    const second = withLinuxDirectoryGuard(grant, new AbortController().signal, async () => { secondEntered.resolve(); await finishSecond.promise; });
    await secondEntered.promise;
    await expect(first).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    await expect(second).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    expect(state.requests.filter(request => request.command === 'release')).toEqual([]);
  });
});
