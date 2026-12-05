import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readFileSyncBounded } from '../packages/core/file-access.ts';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })));
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'file-sync-read-'));
  directories.push(directory);
  return directory;
}

it('reads a regular file within its explicit byte bound', async () => {
  const directory = await fixture(), path = join(directory, 'state.json');
  await writeFile(path, '{"ok":true}');
  expect(readFileSyncBounded(path, 64).toString('utf8')).toBe('{"ok":true}');
});

it('rejects an oversized regular file before materializing it', async () => {
  const directory = await fixture(), path = join(directory, 'state.json');
  await writeFile(path, 'x');
  await truncate(path, 65 * 1024);
  expect(() => readFileSyncBounded(path, 64 * 1024)).toThrowError(expect.objectContaining({ code: 'RESOURCE_LIMIT' }));
});

it('rejects a non-regular input instead of materializing it', async () => {
  const directory = await fixture();
  expect(() => readFileSyncBounded(directory, 64 * 1024)).toThrowError(expect.objectContaining({ code: 'RESOURCE_LIMIT' }));
});
