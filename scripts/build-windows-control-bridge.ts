import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import {sha256Hex as digest} from './hashing.ts';
import {packagedElectronBuildInput} from './electron-release-identity.ts';
import {cachePinnedInput,replaceValidatedFile,runNativeProcess} from './native-build-utils.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
// Packaged Electron — the addon must match its import lib, not Node's.
const electronInput = packagedElectronBuildInput(join(root, 'package.json'));
const inputs = [electronInput.headers, electronInput.nodeLib] as const;

function run(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) {
  runNativeProcess(file, args, cwd, env, 'Windows control bridge compilation failed.');
}

const stampPath = (artifact: string, cache: string) => join(cache, 'bridge-' + digest(resolve(artifact)) + '.json');
async function controlBridgeInputs(source: string, script: string) {
  const [sourceBytes, scriptBytes] = await Promise.all([readFile(source), readFile(script)]);
  return { version: 1, electron: electronInput.version, platform: process.platform, arch: process.arch,
    sourceDigest: digest(sourceBytes), scriptDigest: digest(scriptBytes) };
}

export async function controlBridgeCacheCurrent(artifact: string, source: string, script: string, cache: string): Promise<boolean> {
  try {
    const saved: unknown = JSON.parse(await readFile(stampPath(artifact, cache), 'utf8'));
    const [inputs, bytes] = await Promise.all([controlBridgeInputs(source, script), readFile(artifact)]);
    const expected = { ...inputs, artifactDigest: digest(bytes) };
    return saved !== null && typeof saved === 'object' && !Array.isArray(saved)
      && Object.entries(expected).every(([key, value]) => (saved as Record<string, unknown>)[key] === value);
  } catch { return false; }
}

export async function recordControlBridgeBuild(artifact: string, source: string, script: string, cache: string,
  expectedInputs?: Awaited<ReturnType<typeof controlBridgeInputs>>): Promise<void> {
  const [inputs, bytes] = await Promise.all([controlBridgeInputs(source, script), readFile(artifact)]);
  if (expectedInputs && JSON.stringify(inputs) !== JSON.stringify(expectedInputs)) throw Error('Control bridge inputs changed during compilation; rebuild.');
  const stamp = stampPath(artifact, cache), temporary = stamp + '.' + randomUUID() + '.tmp';
  await mkdir(cache, { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify({ ...inputs, artifactDigest: digest(bytes) }) + '\n', { flag: 'wx' });
    await rename(temporary, stamp);
  } finally { await rm(temporary, { force: true }); }
}

/** Compiles the M16 C4 Windows.Graphics.Capture bridge for the shipped
 * Electron host: Electron's own node headers and node.exe import library are
 * pinned by digest in a dedicated cache (shared caches could silently serve
 * the credential-lease Node inputs). */
export async function buildWindowsControlBridge(outputDirectory = join(root, 'packages/core')) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Control bridge build requires Windows x64.');
  const artifact = join(resolve(outputDirectory), 'windows-control-bridge.node'), source = join(root, 'packages/core/windows-control-bridge.cc');
  // Reuse only a load-checked artifact bound to these exact source inputs.
  const script = fileURLToPath(import.meta.url), cache = join(root, '.harness-windows-control-bridge-build');
  if (await controlBridgeCacheCurrent(artifact, source, script, cache)) return artifact;
  const compileInputs = await controlBridgeInputs(source, script);
  await mkdir(cache, { recursive: true });
  for (const input of inputs) {
    await cachePinnedInput(join(cache, input.name.split('/').at(-1)!), input.url, input.sha256);
  }
  const extract = await mkdtemp(join(cache, 'extract-')), compileDirectory = await mkdtemp(join(cache, 'compile-'));
  try {
    run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/tar.exe'), ['-xzf', join(cache, inputs[0].name), '-C', extract], extract);
    const include = join(extract, 'node_headers/include/node'), library = join(cache, 'node.lib');
    if (!existsSync(join(include, 'node_api.h')) || !existsSync(library)) throw Error('Pinned Electron build inputs did not stage.');
    const vswhere = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio/Installer/vswhere.exe');
    const installation = existsSync(vswhere) ? spawnSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 }).stdout?.trim() : '';
    if (!installation) throw Error('Windows control bridge build requires Visual Studio C++ Build Tools.');
    const setup = join(installation, 'Common7/Tools/VsDevCmd.bat'), response = join(compileDirectory, 'compile-control-bridge.rsp'), output = join(compileDirectory, 'windows-control-bridge.node');
    if ([setup, response, source, output, include, library, cache].some(path => /[\r\n"%&|<>^]/.test(path))) throw Error('Unsupported native build path.');
    await writeFile(response, [
      '/nologo', '/LD', '/EHsc', '/std:c++20', '/O2', '/MT', '/DNAPI_VERSION=8', '/DNODE_GYP_MODULE_NAME=windows_control_bridge',
      `/I"${include}"`, `"${source}"`, `"${library}"`,
      'windowsapp.lib', 'd3d11.lib', 'dxgi.lib', 'ole32.lib', 'dwmapi.lib', 'user32.lib', 'delayimp.lib',
      // The addon loads inside Electron's main process: delay-load node.exe so the
      // delay hook binds its imports to the host executable at load time.
      '/link', '/DELAYLOAD:node.exe', `/OUT:"${output}"`,
    ].join(' '), { flag: 'wx' });
    run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/cmd.exe'), ['/d', '/s', '/c', `call "${setup}" -arch=x64 >nul && cl.exe @"${response}"`], compileDirectory, { ...process.env, PATH: dirname(vswhere) + ';' + process.env.PATH });
    const postCompileInputs = await controlBridgeInputs(source, script);
    if (JSON.stringify(postCompileInputs) !== JSON.stringify(compileInputs)) throw Error('Control bridge inputs changed during compilation; rebuild.');
    // Diagnostic only (Node host): developer PATH must not hide unstaged native
    // DLL dependencies. Validate the temporary artifact before replacing the
    // existing trusted output. The acceptance load is the installed Electron process.
    run(process.execPath, ['-e', 'if(typeof require(process.argv[1]).pickWindow!=="function")process.exit(1)', output], compileDirectory, { ...process.env, PATH: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32') });
    await replaceValidatedFile(artifact, await readFile(output));
    await recordControlBridgeBuild(artifact, source, script, cache, compileInputs);
    return artifact;
  } finally {
    await rm(extract, { recursive: true, force: true });
    await rm(compileDirectory, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.platform === 'win32') { await buildWindowsControlBridge(); console.log('Windows control bridge built.'); }
  else console.log('Windows control bridge build skipped (Windows x64 only).');
}
