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
  if (windows) {
    // Runner/profile ACLs are environment-dependent. Make the owned cache root
    // deterministic so positive cache probes exercise compilation rather than
    // accidentally testing the host's inherited broad-write policy.
    const identity = spawnSync('whoami', [], {encoding: 'utf8', windowsHide: true});
    const user = identity.status === 0 ? identity.stdout.trim().split(/\r?\n/).pop() : undefined;
    if (!user) throw new Error('current Windows identity unavailable for cache ACL setup');
    const escapedDirectory = directory.replace(/'/g, "''");
    const escapedUser = user.replace(/'/g, "''");
    const aclScript = `$acl = New-Object System.Security.AccessControl.DirectorySecurity; $acl.SetAccessRuleProtection($true,$false); $rule = New-Object System.Security.AccessControl.FileSystemAccessRule('${escapedUser}','FullControl','ContainerInherit,ObjectInherit','None','Allow'); $acl.SetAccessRule($rule); [System.IO.Directory]::SetAccessControl('${escapedDirectory}', $acl)`;
    const hardened = spawnSync('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', aclScript], {encoding: 'utf8', windowsHide: true});
    if (hardened.status !== 0) throw new Error(`cache ACL setup failed: ${hardened.stderr || hardened.stdout}`);
  }
  ownedPaths.push(directory);
  return directory;
}

async function selectCommand() {
  vi.resetModules();
  const module = await import('../packages/core/file-access.ts');
  return module.windowsPathGuardCommand();
}

let compilerProbe: boolean | undefined;
function guardCompilerAvailable(): boolean {
  if (compilerProbe !== undefined) return compilerProbe;
  const root = process.env.SystemRoot ?? 'C:\\Windows';
  const compiler = join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const source = join(import.meta.dirname, '..', 'packages', 'core', 'windows-path-guard.cs');
  if (!existsSync(compiler) || !existsSync(source)) return compilerProbe = false;
  const directory = temporaryLocalAppData();
  const draft = join(directory, 'windows-path-guard.exe');
  const manifest = join(directory, 'windows-path-guard.exe.manifest');
  writeFileSync(manifest, '<?xml version="1.0" encoding="utf-8"?><assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0"><application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings><longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware></windowsSettings></application></assembly>');
  const result = spawnSync(compiler, ['/nologo', '/target:exe', '/platform:x64', '/reference:System.Web.Extensions.dll', `/win32manifest:${manifest}`, `/out:${draft}`, source], {stdio: 'pipe', windowsHide: true, timeout: 30_000});
  return compilerProbe = !result.error && result.status === 0 && existsSync(draft);
}

function expectCompiledCache(command: {executable: string; args: string[]; fallbackDiagnostic?: string}) {
  if (command.executable.toLowerCase().includes('powershell.exe')) {
    throw new Error(`expected compiled path-guard cache, got fixed PowerShell fallback (${command.fallbackDiagnostic ?? 'no diagnostic'})`);
  }
  expect(command.executable).toMatch(/windows-path-guard-[a-f0-9]{64}-[a-f0-9]{64}\.exe$/i);
}

function expectPowerShellFallback(command: {executable: string; args: string[]}) {
  expect(command.executable.toLowerCase()).toContain('powershell.exe');
  expect(command.args.join(' ')).toContain('windows-path-guard.ps1');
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

  test('central executable-name predicate accepts supported digest forms only', async () => {
    const module = await import('../packages/core/file-access.ts');
    const digest = 'a'.repeat(64);
    expect(module.isWindowsPathGuardExecutable('windows-path-guard.exe')).toBe(true);
    expect(module.isWindowsPathGuardExecutable(`C:/cache/windows-path-guard-${digest}.exe`)).toBe(true);
    expect(module.isWindowsPathGuardExecutable(String.raw`C:\cache\windows-path-guard-${digest}-${digest}.exe`)).toBe(true);
    expect(module.isWindowsPathGuardExecutable(`windows-path-guard-${digest}-${digest}-${digest}.exe`)).toBe(false);
    expect(module.isWindowsPathGuardExecutable('windows-path-guard.exe.extra')).toBe(false);
    expect(module.isWindowsPathGuardExecutable('powershell.exe')).toBe(false);
  });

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
    if (!guardCompilerAvailable()) {
      expectPowerShellFallback(first);
      return;
    }
    expectCompiledCache(first);
    expect(existsSync(first.executable)).toBe(true);
    const firstDigest = sha256(first.executable);
    const firstStat = lstatSync(first.executable);

    const second = await selectCommand();
    expect(second).toEqual(first);
    expect(lstatSync(first.executable).mtimeMs).toBe(firstStat.mtimeMs);
    expect(sha256(first.executable)).toBe(firstDigest);

    process.env.LOCALAPPDATA = temporaryLocalAppData();
    const reference = await selectCommand();
    expectCompiledCache(reference);
    expect(sha256(reference.executable)).toBe(firstDigest);
  }, 90_000);

  test('same-length wrong pre-existing cache bytes are never selected', async () => {
    process.env.LOCALAPPDATA = temporaryLocalAppData();
    const first = await selectCommand();
    if (!guardCompilerAvailable()) {
      expectPowerShellFallback(first);
      return;
    }
    expectCompiledCache(first);
    expect(first.args).toEqual([]);
    const correct = sha256(first.executable);
    writeFileSync(first.executable, Buffer.alloc(lstatSync(first.executable).size, 1));

    const repaired = await selectCommand();
    expectCompiledCache(repaired);
    expect(repaired.args).toEqual([]);
    expect(sha256(repaired.executable)).toBe(correct);
    expect(sha256(repaired.executable)).not.toBe(createHash('sha256').update(Buffer.alloc(lstatSync(repaired.executable).size, 1)).digest('hex'));
  }, 90_000);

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

  test('trusted owner placeholder cache custody does not force fallback', async () => {
    process.env.LOCALAPPDATA = temporaryLocalAppData();
    const cache = join(process.env.LOCALAPPDATA, 'Gen', 'path-guard');
    mkdirSync(cache, {recursive: true});
    for (const sid of ['*S-1-3-4:(OI)(CI)(F)', '*S-1-3-0:(OI)(CI)(F)']) {
      const granted = spawnSync('icacls', [cache, '/grant', sid], {encoding: 'utf8', windowsHide: true});
      expect(granted.status).toBe(0);
    }
    const command = await selectCommand();
    if (!guardCompilerAvailable()) {
      expectPowerShellFallback(command);
      return;
    }
    expectCompiledCache(command);
    expect(command.args).toEqual([]);
  }, 90_000);

  test('granular write and control cache custody falls back safely', async () => {
    process.env.LOCALAPPDATA = temporaryLocalAppData();
    for (const rights of ['(OI)(CI)(WD)', '(AD)', '(DC)', '(WDAC)', '(WO)', '(DE)']) {
      rmSync(join(process.env.LOCALAPPDATA, 'Gen'), {recursive: true, force: true});
      const cache = join(process.env.LOCALAPPDATA, 'Gen', 'path-guard');
      mkdirSync(cache, {recursive: true});
      const granted = spawnSync('icacls', [cache, '/grant', `*S-1-1-0:${rights}`], {encoding: 'utf8', windowsHide: true});
      expect(granted.status).toBe(0);
      const command = await selectCommand();
      expectPowerShellFallback(command);
    }
  }, 90_000);

  test('delegated local-account write cache custody falls back safely', async () => {
    process.env.LOCALAPPDATA = temporaryLocalAppData();
    const cache = join(process.env.LOCALAPPDATA, 'Gen', 'path-guard');
    mkdirSync(cache, {recursive: true});
    const granted = spawnSync('icacls', [cache, '/grant', '*S-1-5-19:(OI)(CI)(WD)'], {encoding: 'utf8', windowsHide: true});
    expect(granted.status).toBe(0);
    const command = await selectCommand();
    expectPowerShellFallback(command);
  });
});
