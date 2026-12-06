import { describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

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
});
