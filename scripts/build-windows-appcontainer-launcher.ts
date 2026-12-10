import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {sha256Hex} from './hashing.ts';
import {replaceValidatedFile} from './native-build-utils.ts';
import {normalizeDotNetImage} from '../packages/core/dotnet-normalize.ts';

/** Builds the native AppContainer launcher candidate with the in-box .NET
 * Framework C# compiler, so no paid toolchain or Visual Studio is required.
 * That compiler has no -deterministic switch: it stamps the COFF timestamp and
 * a random module version id (MVID). The build therefore compiles under a fixed
 * module name and normalises exactly those fields (timestamp and PE checksum
 * to zero, MVID to a digest of the source, compiler and options), so the same
 * source and compiler always yield the same launcherSha256. */
const root = fileURLToPath(new URL('../', import.meta.url));
export const appContainerLauncherSource = join(root, 'packages', 'core', 'windows-appcontainer-launcher.cs');
export const APP_CONTAINER_LAUNCHER_NAME = 'gen-appcontainer-launcher.exe';
const COMPILER_OPTIONS = ['-nologo', '-optimize+', '-debug-', '-platform:x64', '-target:exe'] as const;

export function inBoxCSharpCompiler(): string {
  const windows = process.env.SystemRoot ?? process.env.windir;
  if (!windows) throw Error('SystemRoot is unavailable.');
  const compiler = join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!existsSync(compiler)) throw Error('The in-box .NET Framework x64 C# compiler is unavailable.');
  return compiler;
}

export async function buildWindowsAppContainerLauncher(output = join(root, '.harness-windows-appcontainer-build', APP_CONTAINER_LAUNCHER_NAME)): Promise<{artifact: string; sha256: string; compilerSha256: string; sourceSha256: string}> {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('AppContainer launcher build requires Windows x64.');
  const artifact = resolve(output), compiler = inBoxCSharpCompiler();
  const source = await readFile(appContainerLauncherSource), compilerBytes = await readFile(compiler);
  const sourceSha256 = sha256Hex(source), compilerSha256 = sha256Hex(compilerBytes);
  const work = await mkdtemp(join(tmpdir(), 'gen-appc-build-'));
  try {
    const compiled = join(work, APP_CONTAINER_LAUNCHER_NAME);
    const result = spawnSync(compiler, [...COMPILER_OPTIONS, '-out:' + compiled, appContainerLauncherSource], {encoding: 'utf8', windowsHide: true, timeout: 120_000});
    if (result.error || result.status !== 0) throw Error('AppContainer launcher compilation failed: ' + (result.stdout || '') + (result.stderr || ''));
    const postCompileSourceSha256 = sha256Hex(await readFile(appContainerLauncherSource));
    if (postCompileSourceSha256 !== sourceSha256) throw Error('AppContainer launcher source changed during compilation; rebuild.');
    const mvid = createHash('sha256').update(`gen-appcontainer-launcher-mvid\0${sourceSha256}\0${compilerSha256}\0${COMPILER_OPTIONS.join(' ')}`).digest().subarray(0, 16);
    const normalized = normalizeDotNetImage(await readFile(compiled), mvid);
    await mkdir(dirname(artifact), {recursive: true});
    await replaceValidatedFile(artifact, normalized);
    return {artifact, sha256: sha256Hex(normalized), compilerSha256, sourceSha256};
  } finally { await rm(work, {recursive: true, force: true}); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  buildWindowsAppContainerLauncher(process.argv[2]).then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error); process.exitCode = 1; });
}
