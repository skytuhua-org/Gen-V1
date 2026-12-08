import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it} from 'vitest';
import {electronBuildInputPin,ElectronVersionError,readPackageElectronVersion} from '../scripts/electron-version.ts';

const roots: string[] = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, {recursive: true, force: true});
});

function packageFixture(content: string): string {
  const root = mkdtempSync(join(tmpdir(), 'electron-version-test-'));
  roots.push(root);
  const path = join(root, 'package.json');
  writeFileSync(path, content);
  return path;
}

function packageJson(value: unknown): string {
  return JSON.stringify({name: 'fixture', devDependencies: {electron: value}});
}

describe('readPackageElectronVersion', () => {
  it('returns an exact full Electron version from a valid package fixture', () => {
    expect(readPackageElectronVersion(packageFixture(packageJson('45.5.0')))).toBe('45.5.0');
  });

  it('reads the repository package.json by default', () => {
    expect(readPackageElectronVersion()).toBe('45.5.0');
  });

  it.each([
    ['missing file', null, 'PACKAGE_JSON_INVALID'],
    ['malformed JSON', '{not json', 'PACKAGE_JSON_INVALID'],
    ['missing devDependencies', JSON.stringify({name: 'fixture'}), 'ELECTRON_VERSION_INVALID'],
    ['missing electron', JSON.stringify({devDependencies: {typescript: '5.0.0'}}), 'ELECTRON_VERSION_INVALID'],
    ['non-string electron', packageJson(45), 'ELECTRON_VERSION_INVALID'],
    ['ranged electron', packageJson('^45.5.0'), 'ELECTRON_VERSION_INVALID'],
    ['leading whitespace', packageJson(' 45.5.0'), 'ELECTRON_VERSION_INVALID'],
    ['trailing whitespace', packageJson('45.5.0 '), 'ELECTRON_VERSION_INVALID'],
    ['partial version', packageJson('45.5'), 'ELECTRON_VERSION_INVALID'],
    ['leading-zero major', packageJson('045.5.0'), 'ELECTRON_VERSION_INVALID'],
    ['leading-zero minor', packageJson('45.05.0'), 'ELECTRON_VERSION_INVALID'],
    ['leading-zero patch', packageJson('45.5.00'), 'ELECTRON_VERSION_INVALID'],
    ['prerelease version', packageJson('45.5.0-beta.1'), 'ELECTRON_VERSION_INVALID'],
  ])('rejects %s with a typed deterministic error', (_name, content, code) => {
    const path = content === null ? join(tmpdir(), 'electron-version-missing-package.json') : packageFixture(content);
    let error: unknown;
    try {
      readPackageElectronVersion(path);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ElectronVersionError);
    expect(error).toMatchObject({code});
  });
});

describe('electronBuildInputPin', () => {
  it('returns the reviewed pin for the keyed Electron version', () => {
    expect(electronBuildInputPin('45.5.0')).toEqual({
      version: '45.5.0',
      headers: {
        name: 'node-v45.5.0-headers.tar.gz',
        sha256: '6b1293280e4edd9a106ca34e22ffeb1c5cadeee5b474c5ac8b180fbf20eac81d',
        url: 'https://artifacts.electronjs.org/headers/dist/v45.5.0/node-v45.5.0-headers.tar.gz',
      },
      nodeLib: {
        name: 'win-x64/node.lib',
        sha256: 'c4ba898a42b8e5e37eeecae6e89c9831d59e0e2d9a279b4189fc2b349ac63156',
        url: 'https://artifacts.electronjs.org/headers/dist/v45.5.0/win-x64/node.lib',
      },
    });
  });

  it('returns an independent object rather than mutable shared metadata', () => {
    const first = electronBuildInputPin('45.5.0');
    first.headers.sha256 = 'mutated';
    expect(electronBuildInputPin('45.5.0').headers.sha256).toBe('6b1293280e4edd9a106ca34e22ffeb1c5cadeee5b474c5ac8b180fbf20eac81d');
  });

  it.each(['45.5.1', '45.4.0'])('rejects unreviewed pin version %s', version => {
    expect(() => electronBuildInputPin(version)).toThrowError(expect.objectContaining({code: 'ELECTRON_PIN_UNKNOWN'}));
  });

  it.each(['^45.5.0', '45.5', ' 45.5.0', '45.5.0 ', '045.5.0', '45.05.0'])('rejects malformed pin lookup %s', version => {
    expect(() => electronBuildInputPin(version)).toThrowError(expect.objectContaining({code: 'ELECTRON_VERSION_INVALID'}));
  });
});
