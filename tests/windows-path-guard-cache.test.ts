import {createHash} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {afterEach,describe,expect,it,vi} from 'vitest';

const windows = process.platform === 'win32' && process.arch === 'x64';
const originalLocalAppData = process.env.LOCALAPPDATA;
const originalSystemRoot = process.env.SystemRoot;
const ownedPaths: string[] = [];

function temporaryLocalAppData(): string {
  const parent = originalLocalAppData && existsSync(originalLocalAppData) ? originalLocalAppData : 'C:/Users/Administrator/AppData/Local';
  const directory = mkdtempSync(join(parent, 'path-guard-cache-test-'));
  ownedPaths.push(directory);
  return directory;
}

async function selectCommand() {
  vi.resetModules();
  const module = await import('../packages/core/file-access.ts');
  return module.windowsPathGuardCommand();
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

afterEach(() => {
  if (originalLocalAppData === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = originalLocalAppData;
  if (originalSystemRoot === undefined) delete process.env.SystemRoot;
  else process.env.SystemRoot = originalSystemRoot;
  while (ownedPaths.length) rmSync(ownedPaths.pop()!, {recursive: true, force: true});
});

describe('Windows path-guard executable cache', () => {
  const test = windows ? it : it.skip;

  test('missing LOCALAPPDATA selects the fixed PowerShell helper rather than tmpdir', async () => {
    delete process.env.LOCALAPPDATA;
    const command = await selectCommand();
    expect(command.executable.toLowerCase()).toContain('powershell.exe');
    expect(command.args.join(' ')).toContain('windows-path-guard.ps1');
    expect(command.executable.toLowerCase()).not.toContain('path-guard-cache-test');
  });

  test('an unavailable compiler selects the fixed PowerShell helper', async () => {
    process.env.LOCALAPPDATA = temporaryLocalAppData();
    process.env.SystemRoot = join(process.env.LOCALAPPDATA, 'missing-windows');
    const command = await selectCommand();
    expect(command.executable.toLowerCase()).toContain('powershell.exe');
    expect(command.args.join(' ')).toContain('windows-path-guard.ps1');
  });

  test('compiles deterministic verified bytes and reselects the valid cache without rewriting it', async () => {
    process.env.LOCALAPPDATA = temporaryLocalAppData();
    const first = await selectCommand();
    expect(first.executable).toMatch(/windows-path-guard-[a-f0-9]{64}-[a-f0-9]{64}\.exe$/i);
    expect(existsSync(first.executable)).toBe(true);
    const firstDigest = sha256(first.executable);
    const firstStat = lstatSync(first.executable);

    const second = await selectCommand();
    expect(second).toEqual(first);
    expect(lstatSync(first.executable).mtimeMs).toBe(firstStat.mtimeMs);
    expect(sha256(first.executable)).toBe(firstDigest);

    process.env.LOCALAPPDATA = temporaryLocalAppData();
    const reference = await selectCommand();
    expect(reference.executable).toMatch(/windows-path-guard-[a-f0-9]{64}-[a-f0-9]{64}\.exe$/i);
    expect(sha256(reference.executable)).toBe(firstDigest);
  }, 30_000);

  test('same-length wrong pre-existing cache bytes are never selected', async () => {
    process.env.LOCALAPPDATA = temporaryLocalAppData();
    const first = await selectCommand();
    expect(first.args).toEqual([]);
    const correct = sha256(first.executable);
    writeFileSync(first.executable, Buffer.alloc(lstatSync(first.executable).size, 1));

    const repaired = await selectCommand();
    expect(repaired.args).toEqual([]);
    expect(sha256(repaired.executable)).toBe(correct);
    expect(sha256(repaired.executable)).not.toBe(createHash('sha256').update(Buffer.alloc(lstatSync(repaired.executable).size, 1)).digest('hex'));
  }, 30_000);

  test('a reparse cache directory is refused rather than compiled into or executed', async () => {
    process.env.LOCALAPPDATA = temporaryLocalAppData();
    const outside = temporaryLocalAppData();
    mkdirSync(join(process.env.LOCALAPPDATA, 'Gen'), {recursive: true});
    symlinkSync(outside, join(process.env.LOCALAPPDATA, 'Gen', 'path-guard'), 'junction');
    const command = await selectCommand();
    expect(command.executable.toLowerCase()).toContain('powershell.exe');
    expect(command.args.join(' ')).toContain('windows-path-guard.ps1');
  });

  test('broadly writable cache custody falls back safely', async () => {
    process.env.LOCALAPPDATA = temporaryLocalAppData();
    const cache = join(process.env.LOCALAPPDATA, 'Gen', 'path-guard');
    mkdirSync(cache, {recursive: true});
    const granted = spawnSync('icacls', [cache, '/grant', '*S-1-1-0:F'], {encoding: 'utf8', windowsHide: true});
    expect(granted.status).toBe(0);
    const command = await selectCommand();
    expect(command.executable.toLowerCase()).toContain('powershell.exe');
    expect(command.args.join(' ')).toContain('windows-path-guard.ps1');
  });
});
