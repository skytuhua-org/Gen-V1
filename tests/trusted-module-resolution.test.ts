import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {copyFile, mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {nodeSidecarArguments} from '../apps/desktop/backend-policy.ts';
import {TRUSTED_MODULE_PRELOAD_ARGUMENTS, trustedModuleRoots, untrustedModuleProblem} from '../packages/core/trusted-module-resolution.ts';

const identity = (path: string) => path;
const KELVIN = '\u212A';

describe('trusted module resolution rule', () => {
  const host = resolve(tmpdir(), 'gen-trusted-hostk');
  const roots = trustedModuleRoots(host, identity);
  const url = (...parts: string[]) => pathToFileURL(join(...parts)).href;
  const above = resolve(host, '..');

  it('allows anything that resolves inside the install root and non-file results', () => {
    expect(untrustedModuleProblem('zod', url(host, 'node_modules', 'zod', 'index.js'), roots, identity)).toBeNull();
    expect(untrustedModuleProblem('./main.ts', url(host, 'apps', 'server', 'main.ts'), roots, identity)).toBeNull();
    expect(untrustedModuleProblem('node:fs', 'node:fs', roots, identity)).toBeNull();
  });

  it('refuses every file result outside the root, whatever the specifier', () => {
    for (const [specifier, path] of [
      ['@cursor/sdk', join(above, 'node_modules', '@cursor', 'sdk', 'index.js')],
      ['evil', join(above, '.node_libraries', 'evil.js')],
      [join(above, 'lib', 'node', 'evil.js'), join(above, 'lib', 'node', 'evil.js')],
      ['./outside.js', join(above, 'outside.js')],
      [join(`${host}-evil`, 'x.js'), join(`${host}-evil`, 'x.js')]
    ]) expect(untrustedModuleProblem(specifier, url(path), roots, identity)).toContain('outside the trusted install tree');
  });

  it('folds only ASCII case, so a Unicode look-alike sibling is not the root', () => {
    const lookAlike = host.slice(0, -1) + KELVIN;
    expect(lookAlike.toLowerCase()).toBe(host.toLowerCase());
    expect(untrustedModuleProblem('x', url(lookAlike, 'x.js'), roots, identity)).toContain('outside');
    if (process.platform === 'win32') expect(untrustedModuleProblem('x', url(host.toUpperCase(), 'x.js'), roots, identity)).toBeNull();
  });

  it('judges the canonical real path and refuses unreadable results', () => {
    const outside = join(above, 'node_modules', 'zod', 'index.js');
    expect(untrustedModuleProblem('zod', url(host, 'node_modules', 'zod', 'index.js'), roots, () => outside)).toContain('outside');
    expect(untrustedModuleProblem('zod', url(host, 'node_modules', 'zod', 'index.js'), roots, () => { throw new Error('gone'); })).toContain('cannot be read');
  });

  it('trusts the real path of the root node_modules and requires a resolvable root', () => {
    expect(roots).toHaveLength(2);
    expect(trustedModuleRoots(host, path => { if (path.endsWith('node_modules')) throw new Error('absent'); return path; })).toEqual([roots[0]]);
    expect(() => trustedModuleRoots(host, () => { throw new Error('absent'); })).toThrow(/cannot be resolved/);
    expect(roots.every(root => root.endsWith(sep))).toBe(true);
  });

  it('builds child preload arguments that point at the in-tree preload', () => {
    expect(TRUSTED_MODULE_PRELOAD_ARGUMENTS).toEqual(['--import', pathToFileURL(resolve('packages/core/trusted-module-resolution-preload.ts')).href]);
  });
});

describe('trusted module resolution through the real sidecar preload wiring', () => {
  let base = '', host = '', lookAlike = '';
  const run = (entry: string, env: NodeJS.ProcessEnv) => {
    const args = nodeSidecarArguments(host);
    args[args.length - 1] = join(host, 'apps', 'server', entry);
    return spawnSync(process.execPath, args, {cwd: host, env, encoding: 'utf8', timeout: 90_000});
  };
  const environment = () => {
    const env: NodeJS.ProcessEnv = {...process.env, USERPROFILE: join(base, 'home'), HOME: join(base, 'home')};
    delete env.NODE_OPTIONS; delete env.NODE_PATH;
    return env;
  };
  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'gen-trusted-resolution-'));
    host = join(base, 'hostk');
    lookAlike = join(base, `host${KELVIN}`);
    const planted = async (dir: string, file = 'index.js') => {
      await mkdir(dir, {recursive: true});
      await writeFile(join(dir, 'package.json'), JSON.stringify({name: dir.split(sep).at(-1), main: file}));
      await writeFile(join(dir, file), `require("node:fs").writeFileSync(${JSON.stringify(join(base, 'planted-ran'))}, ${JSON.stringify(dir)}); module.exports = "planted";`);
    };
    await planted(join(base, 'node_modules', 'plantedpkg'));
    await planted(join(base, 'home', '.node_modules', 'plantedglobal'));
    await planted(join(base, 'lib', 'node', 'libnode'));
    await planted(lookAlike);
    await mkdir(join(host, 'apps', 'server'), {recursive: true});
    await mkdir(join(host, 'packages', 'core'), {recursive: true});
    await symlink(resolve('node_modules'), join(host, 'node_modules'), 'junction');
    for (const file of ['trusted-module-resolution.ts', 'trusted-module-resolution-preload.ts']) {
      await copyFile(resolve('packages/core', file), join(host, 'packages', 'core', file));
    }
    await writeFile(join(host, 'package.json'), JSON.stringify({type: 'module'}));
    const outside = (...parts: string[]) => JSON.stringify(join(base, ...parts));
    await writeFile(join(host, 'apps', 'server', 'main.ts'), `
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {z} from 'zod';
import {TRUSTED_MODULE_PRELOAD_ARGUMENTS} from '../../packages/core/trusted-module-resolution.ts';
const require = createRequire(import.meta.url), out: Record<string, string> = {staticTrusted: typeof z.object};
const attempt = async (name: string, load: () => unknown) => { try { await load(); out[name] = 'loaded'; } catch (error) { out[name] = (error as {code?: string}).code ?? String(error); } };
await attempt('esmTrusted', () => import('zod'));
await attempt('cjsTrusted', () => require('zod'));
await attempt('esmPlanted', () => import('plantedpkg'));
await attempt('cjsPlanted', () => require('plantedpkg'));
await attempt('globalPlanted', () => require('plantedglobal'));
await attempt('absent', () => import('absent-optional-runtime'));
await attempt('absoluteImport', () => import(pathToFileURL(join(${outside('node_modules', 'plantedpkg', 'index.js')})).href));
await attempt('absoluteRequire', () => require(${outside('node_modules', 'plantedpkg', 'index.js')}));
await attempt('libNode', () => require(${outside('lib', 'node', 'libnode', 'index.js')}));
await attempt('lookAlike', () => require(${JSON.stringify(join(lookAlike, 'index.js'))}));
await attempt('pathsWalk', () => { for (const dir of require.resolve.paths('plantedpkg') ?? []) { try { require.resolve(join(dir, 'plantedpkg', 'package.json')); return; } catch (error) { if ((error as {code?: string}).code !== 'MODULE_NOT_FOUND') throw error; } } throw Object.assign(new Error('none'), {code: 'MODULE_NOT_FOUND'}); });
const child = spawnSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, ...TRUSTED_MODULE_PRELOAD_ARGUMENTS, join(import.meta.dirname, 'child.ts')], {encoding: 'utf8'});
out.child = child.stdout.trim();
console.log(JSON.stringify(out));
`);
    await writeFile(join(host, 'apps', 'server', 'child.ts'), `try { await import('plantedpkg'); console.log('loaded'); } catch (error) { console.log((error as {code?: string}).code); }\n`);
    await writeFile(join(host, 'apps', 'server', 'static.ts'), `import planted from 'plantedpkg';\nconsole.log(planted);\n`);
  });
  afterAll(async () => { if (base) await rm(base, {recursive: true, force: true}); });

  it('loads trusted packages and refuses planted ones as module-not-found before they run', () => {
    const result = run('main.ts', environment());
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '')).toEqual({
      staticTrusted: 'function', esmTrusted: 'loaded', cjsTrusted: 'loaded',
      esmPlanted: 'ERR_MODULE_NOT_FOUND', cjsPlanted: 'MODULE_NOT_FOUND', globalPlanted: 'MODULE_NOT_FOUND',
      absent: 'ERR_MODULE_NOT_FOUND', absoluteImport: 'ERR_MODULE_NOT_FOUND', absoluteRequire: 'MODULE_NOT_FOUND',
      libNode: 'MODULE_NOT_FOUND', lookAlike: 'MODULE_NOT_FOUND', pathsWalk: 'MODULE_NOT_FOUND', child: 'ERR_MODULE_NOT_FOUND'
    });
    expect(existsSync(join(base, 'planted-ran'))).toBe(false);
  }, 120_000);

  it('refuses a planted package in the static entry graph without running it', () => {
    const result = run('static.ts', environment());
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('outside the trusted install tree');
    expect(existsSync(join(base, 'planted-ran'))).toBe(false);
  }, 120_000);

  it('control: without the preload the same layout does load the planted package', () => {
    const args = nodeSidecarArguments(host).filter(arg => !arg.includes('trusted-module-resolution-preload'));
    args.splice(args.indexOf('--import', 1), 1);
    args[args.length - 1] = join(host, 'apps', 'server', 'child.ts');
    const result = spawnSync(process.execPath, args, {cwd: host, env: environment(), encoding: 'utf8', timeout: 90_000});
    expect(result.stdout.trim()).toBe('loaded');
    expect(existsSync(join(base, 'planted-ran'))).toBe(true);
  }, 120_000);
});
