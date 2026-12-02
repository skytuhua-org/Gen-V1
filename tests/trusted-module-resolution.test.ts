import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {trustedModuleRoots, untrustedModuleProblem} from '../packages/core/trusted-module-resolution.ts';

const identity = (path: string) => path;
const fold = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;

describe('trusted module resolution rule', () => {
  const host = resolve(tmpdir(), 'gen-trusted-host');
  const roots = [fold(host) + sep, fold(join(host, 'node_modules')) + sep];
  const url = (...parts: string[]) => pathToFileURL(join(...parts)).href;

  it('allows anything that resolves inside the install root and builtins', () => {
    expect(untrustedModuleProblem('zod', url(host, 'node_modules', 'zod', 'index.js'), roots, identity)).toBeNull();
    expect(untrustedModuleProblem('./main.ts', url(host, 'apps', 'server', 'main.ts'), roots, identity)).toBeNull();
    expect(untrustedModuleProblem('node:fs', 'node:fs', roots, identity)).toBeNull();
  });

  it('refuses bare specifiers and package-folder files that resolve outside the root', () => {
    const above = resolve(host, '..');
    expect(untrustedModuleProblem('@cursor/sdk', url(above, 'node_modules', '@cursor', 'sdk', 'index.js'), roots, identity)).toMatch(/outside the trusted install tree/);
    expect(untrustedModuleProblem('evil', url(above, 'lib', 'evil.js'), roots, identity)).toMatch(/outside/);
    expect(untrustedModuleProblem(join(above, 'node_modules', 'x', 'index.js'), url(above, 'node_modules', 'x', 'index.js'), roots, identity)).toMatch(/outside/);
    expect(untrustedModuleProblem('x', url(above, '.node_libraries', 'x.js'), roots, identity)).toMatch(/outside/);
  });

  it('judges the real path, so a junction inside the root that points outside is refused', () => {
    const outside = resolve(host, '..', 'node_modules', 'zod', 'index.js');
    expect(untrustedModuleProblem('zod', url(host, 'node_modules', 'zod', 'index.js'), roots, () => outside)).toMatch(/outside/);
    expect(untrustedModuleProblem('zod', url(host, 'node_modules', 'zod', 'index.js'), roots, () => { throw new Error('gone'); })).toMatch(/cannot be read/);
  });

  it('trusts the real path of the root node_modules and requires a resolvable root', () => {
    expect(trustedModuleRoots(host, path => path)).toEqual(roots);
    expect(trustedModuleRoots(host, path => { if (path.endsWith('node_modules')) throw new Error('absent'); return path; })).toEqual([roots[0]]);
    expect(() => trustedModuleRoots(host, () => { throw new Error('absent'); })).toThrow(/cannot be resolved/);
  });
});

describe('trusted module resolution in a real Node process', () => {
  let base = '', host = '';
  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'gen-trusted-resolution-'));
    host = join(base, 'host');
    const pkg = async (dir: string, body: string) => {
      await mkdir(dir, {recursive: true});
      await writeFile(join(dir, 'package.json'), JSON.stringify({name: dir.split(sep).pop(), main: 'index.js'}));
      await writeFile(join(dir, 'index.js'), body);
    };
    await pkg(join(host, 'node_modules', 'trustedpkg'), 'module.exports = "trusted";');
    await pkg(join(base, 'node_modules', 'plantedpkg'), `require("node:fs").writeFileSync(${JSON.stringify(join(base, 'planted-ran'))}, "1"); module.exports = "planted";`);
    await writeFile(join(host, 'package.json'), JSON.stringify({type: 'module'}));
    await writeFile(join(host, 'probe.ts'), `
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {installTrustedModuleResolution} from ${JSON.stringify(pathToFileURL(resolve('packages/core/trusted-module-resolution.ts')).href)};
installTrustedModuleResolution(${JSON.stringify(host)});
const require = createRequire(import.meta.url), out: Record<string, string> = {};
const attempt = async (name: string, load: () => unknown) => { try { await load(); out[name] = 'loaded'; } catch (error) { out[name] = (error as {code?: string}).code ?? 'error'; } };
await attempt('esmTrusted', () => import('trustedpkg'));
await attempt('cjsTrusted', () => require('trustedpkg'));
await attempt('esmPlanted', () => import('plantedpkg'));
await attempt('cjsPlanted', () => require('plantedpkg'));
await attempt('absent', () => import('absent-optional-runtime'));
const walked = join(${JSON.stringify(base)}, 'node_modules', 'plantedpkg', 'index.js');
await attempt('absoluteImport', () => import(pathToFileURL(walked).href));
await attempt('absoluteRequire', () => require(walked));
await attempt('pathsWalk', () => { for (const dir of require.resolve.paths('plantedpkg') ?? []) { try { require.resolve(join(dir, 'plantedpkg', 'package.json')); return; } catch {} } throw Object.assign(new Error('none'), {code: 'MODULE_NOT_FOUND'}); });
console.log(JSON.stringify(out));
`);
  });
  afterAll(async () => { if (base) await rm(base, {recursive: true, force: true}); });

  it('loads trusted packages and refuses planted ones as module-not-found before they run', () => {
    const env = {...process.env};
    delete env.NODE_OPTIONS; delete env.NODE_PATH;
    const stdout = execFileSync(process.execPath, ['--import', pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href, join(host, 'probe.ts')], {cwd: host, env, encoding: 'utf8'});
    expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? '')).toEqual({
      esmTrusted: 'loaded', cjsTrusted: 'loaded',
      esmPlanted: 'ERR_MODULE_NOT_FOUND', cjsPlanted: 'MODULE_NOT_FOUND', absent: 'ERR_MODULE_NOT_FOUND',
      absoluteImport: 'ERR_MODULE_NOT_FOUND', absoluteRequire: 'MODULE_NOT_FOUND', pathsWalk: 'MODULE_NOT_FOUND'
    });
    expect(existsSync(join(base, 'planted-ran'))).toBe(false);
  }, 60_000);
});
