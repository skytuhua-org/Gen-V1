import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it} from 'vitest';
import {sha256File,sha256Hex} from '../packages/core/hash.ts';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

function file(content: string | Uint8Array) {
  const dir = mkdtempSync(join(tmpdir(), 'core-hash-'));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  const path = join(dir, 'input.bin');
  writeFileSync(path, content);
  return path;
}

describe('sha256Hex', () => {
  it('hashes strings and bytes exactly', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex(new Uint8Array([0, 1, 2, 255]))).toBe('3d1f57c984978ef98a18378c8166c1cb8ede02c03eeb6aee7e2f121dfeee3e56');
  });
});

describe('sha256File', () => {
  it('hashes empty and small files exactly', async () => {
    await expect(sha256File(file(''))).resolves.toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    await expect(sha256File(file('abc'))).resolves.toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('accepts a file exactly at the byte limit and rejects one byte over it', async () => {
    await expect(sha256File(file('abc'), 3)).resolves.toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    await expect(sha256File(file('abc'), 2)).rejects.toMatchObject({code: 'RESOURCE_LIMIT', message: 'File exceeds the digest size limit'});
  });

  it('uses the caller-provided limit message', async () => {
    await expect(sha256File(file('abcd'), 3, 'Digest input is too large')).rejects.toMatchObject({code: 'RESOURCE_LIMIT', message: 'Digest input is too large'});
  });
});
