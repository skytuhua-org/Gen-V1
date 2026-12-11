import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { validManagedChildRelativePath } from '../packages/workspace/managed-child.ts';

const source = readFileSync(join(import.meta.dirname, '..', 'packages', 'workspace', 'managed-child.ts'), 'utf8');
const worker = /const WORKER_SOURCE = String.raw`([\s\S]*?)`;/.exec(source)?.[1];
const root = 'C:\\m03', writeRoot = join(root, 'write0'), readRoot = join(root, 'read0');

function runWorker(job: Record<string, unknown>) {
  if (typeof worker !== 'string' || !worker.includes('readBoundedFile')) throw new Error('embedded worker source unavailable');
  mkdirSync(writeRoot, { recursive: true }); mkdirSync(readRoot, { recursive: true });
  const id = randomUUID(), workerPath = join(readRoot, `worker-${id}.cjs`), jobPath = join(readRoot, `job-${id}.json`);
  writeFileSync(workerPath, worker); writeFileSync(jobPath, JSON.stringify(job));
  try { return spawnSync(process.execPath, [workerPath, jobPath], { encoding: 'utf8', timeout: 15_000 }); }
  finally { rmSync(workerPath, { force: true }); rmSync(jobPath, { force: true }); }
}

describe('managed child host path validation', () => {
  it.each([
    '', '.', '..', '../x', 'x/../y', 'x//y', 'x/', '/absolute/path', 'C:/outside', 'C:relative', '\\\\server\\share',
    '.git', '.git ', '.git.', 'nested/.git/config', 'nested/.GIT/config', '.harness-directory-guard', 'nested/.harness-directory-guard/file', '.. ', 'x/.. /y', 'bad\0path',
    'file.txt:evil', 'dir/file.txt:evil', 'file.txt::$DATA', 'CON', 'con', 'NUL', 'nul.txt', 'PRN.md', 'AUX', 'COM1', 'com9.txt', 'LPT1', 'lpt9.md', 'CONIN$', 'conin$', 'CONOUT$', 'conout$.txt', 'dir/CONIN$', 'dir/CONOUT$.txt', 'COM¹', 'com².txt', 'LPT³', 'dir/COM¹.txt',
  ])('rejects unsafe relative path %j', (value) => {
    expect(validManagedChildRelativePath(value)).toBe(false);
  });

  it.each(['file.txt', 'dir/file.txt', 'dir\\file.txt', '.gitx/file.txt', 'nested/normal.txt', ' leading-space.txt', 'nbspace-end\u00a0', 'concat.txt', 'com0.txt', 'lpt10.txt', 'nullify.txt'])('accepts ordinary relative path %j', (value) => {
    expect(validManagedChildRelativePath(value)).toBe(true);
  });

  it('is wired into the host effect handler before launch', () => {
    expect(source).toContain('!validManagedChildRelativePath(pathValue)');
  });
});

describe.skipIf(process.platform !== 'win32')('managed child embedded worker read bounds', () => {
  it('round-trips a small write and read with exact digests', () => {
    const name = `bounded-${randomUUID()}.txt`;
    try {
      const write = runWorker({ operation: 'write', path: name, text: 'abc' });
      expect(write.status, write.stderr).toBe(0);
      expect(write.stdout).toContain('"bytes":3');
      const read = runWorker({ operation: 'read', path: name });
      expect(read.status, read.stderr).toBe(0);
      expect(read.stdout).toContain('"text":"abc"');
      expect(read.stdout).toContain('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    } finally { rmSync(join(writeRoot, name), { force: true }); }
  });

  it('round-trips a filename ending in a nonbreaking space', () => {
    const name = `bounded-${randomUUID()}\u00a0`;
    try {
      const write = runWorker({ operation: 'write', path: name, text: 'abc' });
      expect(write.status, write.stderr).toBe(0);
      const read = runWorker({ operation: 'read', path: name });
      expect(read.status, read.stderr).toBe(0);
      expect(read.stdout).toContain('"text":"abc"');
    } finally { rmSync(join(writeRoot, name), { force: true }); }
  });

  it('overwrites an existing regular file through its verified descriptor', () => {
    const name = `overwrite-${randomUUID()}.txt`;
    try {
      expect(runWorker({ operation: 'write', path: name, text: 'abcdef' }).status).toBe(0);
      const write = runWorker({ operation: 'write', path: name, text: 'xy' });
      expect(write.status, write.stderr).toBe(0);
      expect(write.stdout).toContain('"bytes":2');
      const read = runWorker({ operation: 'read', path: name });
      expect(read.status, read.stderr).toBe(0);
      expect(read.stdout).toContain('"text":"xy"');
    } finally { rmSync(join(writeRoot, name), { force: true }); }
  });

  it('rejects an oversized read before materializing the payload', () => {
    const name = `oversize-${randomUUID()}.bin`, path = join(writeRoot, name);
    mkdirSync(writeRoot, { recursive: true }); writeFileSync(path, Buffer.alloc(1024 * 1024 + 1));
    try {
      const result = runWorker({ operation: 'read', path: name });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('bounded file input exceeds its limit');
    } finally { rmSync(path, { force: true }); }
  });

  it('accepts a maximum write payload whose JSON framing expands', () => {
    const name = `escaped-${randomUUID()}.bin`;
    try {
      const result = runWorker({ operation: 'write', path: name, text: '\u0000'.repeat(1024 * 1024) });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('"bytes":1048576');
    } finally { rmSync(join(writeRoot, name), { force: true }); }
  });

  it.each([
    '.git', '.git/config', '.git ', '.git.', 'nested/.git/config', '.harness-directory-guard', '.', '..', '../x', 'x/../y', '.. ', 'x/.. /y', 'file ', '/absolute/path', 'C:/outside', 'C:relative',
    'file.txt:evil', 'dir/file.txt:evil', 'file.txt::$DATA', 'CON', 'con', 'NUL', 'nul.txt', 'PRN.md', 'AUX', 'COM1', 'com9.txt', 'LPT1', 'lpt9.md', 'CONIN$', 'conin$', 'CONOUT$', 'conout$.txt', 'dir/CONIN$', 'dir/CONOUT$.txt', 'COM¹', 'com².txt', 'LPT³', 'dir/COM¹.txt',
  ])('rejects embedded unsafe path %j before any effect', (value) => {
    const probe = `C:/managed-child-probe-${randomUUID()}`;
    const attempted = value === 'C:/outside' ? probe : value;
    try {
      const result = runWorker({ operation: 'write', path: attempted, text: 'must-not-write' });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('invalid path');
      expect(result.stdout).not.toContain('GEN_RESULT');
    } finally {
      if (attempted === probe) rmSync(probe, { force: true });
    }
  });

  it('rejects an alternate-data-stream spelling without creating or writing its visible base file', () => {
    const name = `adsprobe-${randomUUID()}.txt`;
    const result = runWorker({ operation: 'write', path: `${name}:evil`, text: 'must-not-write' });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('invalid path');
    expect(result.stdout).not.toContain('GEN_RESULT');
    expect(existsSync(join(writeRoot, name))).toBe(false);
  });

  it('rejects nested metadata and dot-segment writes without creating their public targets', () => {
    const id = randomUUID(), prefix = `safe-${id}`, escaped = `x-${id}/../y-${id}.txt`;
    const metadata = runWorker({ operation: 'write', path: `${prefix}/.git/config`, text: 'must-not-write' });
    expect(metadata.status).toBe(2);
    expect(existsSync(join(writeRoot, prefix))).toBe(false);
    const dots = runWorker({ operation: 'write', path: escaped, text: 'must-not-write' });
    expect(dots.status).toBe(2);
    expect(existsSync(join(writeRoot, `y-${id}.txt`))).toBe(false);
    expect(existsSync(join(writeRoot, `x-${id}`))).toBe(false);
  });

  it('rejects a junctioned parent without writing through it', () => {
    const id = randomUUID(), outside = join(root, `outside-${id}`), linkName = `linked-${id}`, link = join(writeRoot, linkName);
    mkdirSync(outside, { recursive: true }); mkdirSync(writeRoot, { recursive: true });
    symlinkSync(outside, link, 'junction');
    try {
      const result = runWorker({ operation: 'write', path: `${linkName}/pwned.txt`, text: 'must-not-write' });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('worktree parent is a link or non-directory');
      expect(existsSync(join(outside, 'pwned.txt'))).toBe(false);
    } finally { rmSync(link, { force: true }); rmSync(outside, { recursive: true, force: true }); }
  });

  it('rejects a final file symlink without modifying its target', () => {
    const id = randomUUID(), outsideFile = join(root, `outside-file-${id}.txt`), linkName = `final-${id}.txt`, link = join(writeRoot, linkName);
    mkdirSync(writeRoot, { recursive: true }); writeFileSync(outsideFile, 'original');
    symlinkSync(outsideFile, link, 'file');
    try {
      const result = runWorker({ operation: 'write', path: linkName, text: 'must-not-write' });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('worktree target is not a regular file');
      expect(readFileSync(outsideFile, 'utf8')).toBe('original');
    } finally { rmSync(link, { force: true }); rmSync(outsideFile, { force: true }); }
  });

  it('uses descriptor-based target I/O rather than unchecked path writes or reads', () => {
    expect(worker).not.toContain('fs.writeFileSync(target');
    expect(worker).not.toContain('readBoundedFile(target');
    expect(worker).toContain('openVerifiedRegular(target,true)');
    expect(worker).toContain('openVerifiedRegular(target,false)');
  });
});
