import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, readFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

/** Builds the native AppContainer launcher candidate with the in-box .NET
 * Framework C# compiler, so no paid toolchain or Visual Studio is required.
 * The resulting bytes are identified only by their SHA-256; an operator binds
 * that digest into the approved backend configuration. */
const root = fileURLToPath(new URL('../', import.meta.url));
export const appContainerLauncherSource = join(root, 'packages', 'core', 'windows-appcontainer-launcher.cs');

export function inBoxCSharpCompiler(): string {
  const windows = process.env.SystemRoot ?? process.env.windir;
  if (!windows) throw Error('SystemRoot is unavailable.');
  const compiler = join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!existsSync(compiler)) throw Error('The in-box .NET Framework x64 C# compiler is unavailable.');
  return compiler;
}

export async function buildWindowsAppContainerLauncher(output = join(root, '.harness-windows-appcontainer-build', 'gen-appcontainer-launcher.exe')): Promise<{artifact: string; sha256: string}> {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('AppContainer launcher build requires Windows x64.');
  const artifact = resolve(output);
  await mkdir(dirname(artifact), {recursive: true});
  const result = spawnSync(inBoxCSharpCompiler(), ['-nologo', '-optimize+', '-platform:x64', '-target:exe', '-out:' + artifact, appContainerLauncherSource], {encoding: 'utf8', windowsHide: true, timeout: 120_000});
  if (result.error || result.status !== 0) throw Error('AppContainer launcher compilation failed: ' + (result.stdout || '') + (result.stderr || ''));
  return {artifact, sha256: createHash('sha256').update(await readFile(artifact)).digest('hex')};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  buildWindowsAppContainerLauncher(process.argv[2]).then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error); process.exitCode = 1; });
}
