import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import {
  PROCESS_DEFAULT_OUTPUT_BYTE_LIMIT,
  PROCESS_INPUT_BYTE_LIMIT,
  PROCESS_OUTPUT_EVENTS_BYTE_LIMIT,
  runProcess,
} from '../packages/capabilities/process.ts';

it('preserves UTF-8 characters split across stdout and stderr chunks', async () => {
  const script = `const text=Buffer.from('ok 🔧 漢字 done'); for(const fd of [1,2])require('node:fs').writeSync(fd,text.subarray(0,5)); setTimeout(()=>{for(const fd of [1,2])require('node:fs').writeSync(fd,text.subarray(5));},80);`;
  const result = await runProcess(process.execPath, ['-e', script], process.cwd(), new AbortController().signal, () => {});
  expect(result).toMatchObject({ stdout: 'ok 🔧 漢字 done', stderr: 'ok 🔧 漢字 done', status: 'succeeded', exitCode: 0, truncated: false });
});

it('bounds each captured stream by UTF-8 bytes without splitting a character', async () => {
  const script = `const text='漢'.repeat(100000);process.stdout.write(text);process.stderr.write(text);`;
  const result = await runProcess(process.execPath, ['-e', script], process.cwd(), new AbortController().signal, () => {});
  expect(result).toMatchObject({ status: 'succeeded', truncated: true });
  for (const text of [result.stdout, result.stderr]) {
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(256 * 1024);
    expect(text).toMatch(/^漢+$/u);
    expect(text.length).toBeGreaterThan(80000);
  }
});

it('preserves the child result when an optional progress observer fails', () => {
  // Isolate event callbacks so a regression cannot crash the test runner.
  const script = "import { runProcess } from './packages/capabilities/process.ts';"
    + "const result = await runProcess(process.execPath, ['-e','process.stdout.write(\"child result\")'], process.cwd(), new AbortController().signal, () => { throw Error('progress sink unavailable'); });"
    + "process.stdout.write(JSON.stringify(result));";
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10_000, windowsHide: true });
  expect(child.status, child.stderr).toBe(0);
  expect(JSON.parse(child.stdout)).toMatchObject({ status: 'succeeded', exitCode: 0, stdout: 'child result' });
});

vi.mock('node:child_process', { spy: true });

it.each([0, 1])('uses the owned direct kill only when Windows tree termination fails (exit %s)', async code => {
  const child = Object.assign(new EventEmitter(), {
    pid: 42, stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null,
    kill: vi.fn(() => true),
  });
  const tree = new EventEmitter();
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess).mockReturnValueOnce(tree as ChildProcess);
  const stop = new AbortController();
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const running = runProcess(process.execPath, [], process.cwd(), stop.signal, () => {});
  try {
    Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' });
    stop.abort();
  } finally { Object.defineProperty(process, 'platform', descriptor); }
  try {
    tree.emit('close', code, null);
    expect(child.kill).toHaveBeenCalledTimes(code ? 1 : 0);
  } finally {
    child.emit('close', null, 'SIGTERM');
    await running;
    vi.restoreAllMocks();
  }
  expect(await running).toMatchObject({ status: 'cancelled', cancelled: true, timedOut: false });
});

it('exports named process byte limits and rejects input one byte over the limit before spawning', async () => {
  expect(PROCESS_INPUT_BYTE_LIMIT).toBe(4 * 1024 * 1024);
  expect(PROCESS_DEFAULT_OUTPUT_BYTE_LIMIT).toBe(256 * 1024);
  expect(PROCESS_OUTPUT_EVENTS_BYTE_LIMIT).toBe(512 * 1024);
  const oversized = 'a'.repeat(PROCESS_INPUT_BYTE_LIMIT + 1);
  await expect(
    runProcess(process.execPath, ['-e', 'process.exit(0)'], process.cwd(), new AbortController().signal, () => {}, 5_000, {}, PROCESS_DEFAULT_OUTPUT_BYTE_LIMIT, oversized),
  ).rejects.toMatchObject({ code: 'RESOURCE_LIMIT' });
});

it('keeps UTF-8 decoders active across foreground timeout transfer and allows subsequent handle termination', async () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 999_999_991, stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null as NodeJS.Signals | null,
    kill: vi.fn(() => { child.exitCode = 0; child.emit('exit', 0, null); child.emit('close', 0, null); return true; }),
  });
  const tree = new EventEmitter();
  const spawnMock = vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess);
  if (process.platform === 'win32') spawnMock.mockReturnValueOnce(tree as ChildProcess);
  const emoji = Buffer.from('🔧');
  let capturedHandle: { log(): Promise<{ text: string; truncated: boolean }>; terminate(): Promise<void> } | undefined;
  try {
    const running = runProcess(
      process.execPath,
      [],
      process.cwd(),
      new AbortController().signal,
      () => {},
      20,
      {},
      PROCESS_DEFAULT_OUTPUT_BYTE_LIMIT,
      undefined,
      async offer => {
        capturedHandle = offer.process;
        return { action: 'continue', workId: 'bg-1' };
      },
    );
    // Write only the first 2 bytes of a 4-byte UTF-8 scalar before transfer.
    child.stdout.write(emoji.subarray(0, 2));
    const result = await running;
    expect(result).toMatchObject({ status: 'succeeded', timedOut: true, transferred: true, transferWorkId: 'bg-1', stdout: '' });

    // After transfer, writing the remaining 2 bytes must still decode cleanly (decoder.end() was not called).
    child.stdout.write(Buffer.concat([emoji.subarray(2), Buffer.from(' done')]));
    expect(await capturedHandle!.log()).toEqual({ text: '🔧 done', truncated: false });

    // Terminating the transferred handle must still stop the child.
    const terminating = capturedHandle!.terminate();
    if (process.platform === 'win32') tree.emit('close', 1, null);
    await terminating;
    expect(child.kill).toHaveBeenCalled();
  } finally {
    vi.mocked(spawn).mockReset();
    vi.restoreAllMocks();
  }
});

it('lets cancellation win over foreground timeout transfer', async () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 999_999_992, stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null as NodeJS.Signals | null,
    kill: vi.fn(() => true),
  });
  const tree = new EventEmitter();
  const spawnMock = vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess);
  if (process.platform === 'win32') spawnMock.mockReturnValueOnce(tree as ChildProcess);
  const stop = new AbortController();
  let releaseDecision!: (decision: { action: 'continue'; workId: string }) => void;
  try {
    const running = runProcess(
      process.execPath,
      [],
      process.cwd(),
      stop.signal,
      () => {},
      15,
      {},
      PROCESS_DEFAULT_OUTPUT_BYTE_LIMIT,
      undefined,
      () => new Promise(resolve => { releaseDecision = resolve; }),
    );
    await expect.poll(() => typeof releaseDecision).toBe('function');
    // Abort before the timeout decision returns 'continue'.
    stop.abort();
    releaseDecision({ action: 'continue', workId: 'bg-cancelled' });
    if (process.platform === 'win32') tree.emit('close', 0, null);
    child.emit('close', null, 'SIGTERM');
    const result = await running;
    expect(result).toMatchObject({ status: 'cancelled', cancelled: true, timedOut: false });
    expect(result.transferred).toBeUndefined();
  } finally {
    vi.mocked(spawn).mockReset();
    vi.restoreAllMocks();
  }
});
