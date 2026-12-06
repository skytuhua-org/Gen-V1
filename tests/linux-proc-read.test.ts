import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readLinuxProcText, readLinuxProcTextSync } from '../packages/core/linux-proc-file.ts';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })));
});
async function fixture(size = 0) {
  const directory = await mkdtemp(join(tmpdir(), 'linux-proc-read-'));
  directories.push(directory);
  const path = join(directory, 'proc-entry');
  await writeFile(path, 'small kernel evidence');
  if (size) await truncate(path, size);
  return path;
}

it('reads small process evidence with async and sync readers', async () => {
  const path = await fixture();
  await expect(readLinuxProcText(path, 1024)).resolves.toBe('small kernel evidence');
  expect(readLinuxProcTextSync(path, 1024)).toBe('small kernel evidence');
});

it('rejects process evidence over its explicit cap before returning partial data', async () => {
  const path = await fixture(64 * 1024 + 1);
  await expect(readLinuxProcText(path, 64 * 1024)).rejects.toMatchObject({ code: 'RESOURCE_LIMIT' });
  expect(() => readLinuxProcTextSync(path, 64 * 1024)).toThrowError(expect.objectContaining({ code: 'RESOURCE_LIMIT' }));
});
