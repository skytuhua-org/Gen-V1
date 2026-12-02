import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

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

/** Zeroes the COFF timestamp and optional-header checksum and replaces the
 * single #GUID heap entry (the MVID). Refuses images that carry a debug
 * directory or more than one GUID, since those would hold other build noise. */
export function normalizeDotNetImage(image: Buffer, mvid: Buffer): Buffer {
  if (mvid.length !== 16) throw Error('MVID must be 16 bytes.');
  const out = Buffer.from(image);
  const pe = out.readUInt32LE(0x3c);
  if (out.readUInt32LE(pe) !== 0x4550) throw Error('Not a PE image.');
  const sections = out.readUInt16LE(pe + 6), optionalSize = out.readUInt16LE(pe + 20), optional = pe + 24;
  if (out.readUInt16LE(optional) !== 0x20b) throw Error('Expected a PE32+ image.');
  out.writeUInt32LE(0, pe + 8);
  out.writeUInt32LE(0, optional + 64);
  const directory = (index: number) => ({rva: out.readUInt32LE(optional + 112 + index * 8), size: out.readUInt32LE(optional + 116 + index * 8)});
  if (directory(6).size !== 0) throw Error('Launcher image must not contain a debug directory.');
  const table = optional + optionalSize;
  const offsetOf = (rva: number) => {
    for (let index = 0; index < sections; index++) {
      const header = table + index * 40, virtualSize = out.readUInt32LE(header + 8), address = out.readUInt32LE(header + 12), rawSize = out.readUInt32LE(header + 16), raw = out.readUInt32LE(header + 20);
      if (rva >= address && rva < address + Math.max(virtualSize, rawSize)) return raw + rva - address;
    }
    throw Error('RVA is outside every section.');
  };
  const cli = offsetOf(directory(14).rva), metadata = offsetOf(out.readUInt32LE(cli + 8));
  if (out.readUInt32LE(metadata) !== 0x424a5342) throw Error('Missing CLI metadata root.');
  let cursor = metadata + 16 + out.readUInt32LE(metadata + 12) + 2;
  const streams = out.readUInt16LE(cursor); cursor += 2;
  let replaced = false;
  for (let index = 0; index < streams; index++) {
    const offset = out.readUInt32LE(cursor), size = out.readUInt32LE(cursor + 4);
    let end = cursor + 8; while (out[end] !== 0) end++;
    const name = out.toString('ascii', cursor + 8, end);
    cursor += 8 + ((end - cursor - 8 + 4) & ~3);
    if (name !== '#GUID') continue;
    if (size !== 16) throw Error('Expected exactly one GUID (the MVID) in the launcher image.');
    mvid.copy(out, metadata + offset); replaced = true;
  }
  if (!replaced) throw Error('Launcher image has no #GUID heap.');
  return out;
}

export async function buildWindowsAppContainerLauncher(output = join(root, '.harness-windows-appcontainer-build', APP_CONTAINER_LAUNCHER_NAME)): Promise<{artifact: string; sha256: string; compilerSha256: string; sourceSha256: string}> {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('AppContainer launcher build requires Windows x64.');
  const artifact = resolve(output), compiler = inBoxCSharpCompiler();
  const source = await readFile(appContainerLauncherSource), compilerBytes = await readFile(compiler);
  const sourceSha256 = createHash('sha256').update(source).digest('hex'), compilerSha256 = createHash('sha256').update(compilerBytes).digest('hex');
  const work = await mkdtemp(join(tmpdir(), 'gen-appc-build-'));
  try {
    const compiled = join(work, APP_CONTAINER_LAUNCHER_NAME);
    const result = spawnSync(compiler, [...COMPILER_OPTIONS, '-out:' + compiled, appContainerLauncherSource], {encoding: 'utf8', windowsHide: true, timeout: 120_000});
    if (result.error || result.status !== 0) throw Error('AppContainer launcher compilation failed: ' + (result.stdout || '') + (result.stderr || ''));
    const mvid = createHash('sha256').update(`gen-appcontainer-launcher-mvid\0${sourceSha256}\0${compilerSha256}\0${COMPILER_OPTIONS.join(' ')}`).digest().subarray(0, 16);
    const normalized = normalizeDotNetImage(await readFile(compiled), mvid);
    await mkdir(dirname(artifact), {recursive: true});
    await writeFile(artifact, normalized);
    return {artifact, sha256: createHash('sha256').update(normalized).digest('hex'), compilerSha256, sourceSha256};
  } finally { await rm(work, {recursive: true, force: true}); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  buildWindowsAppContainerLauncher(process.argv[2]).then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error); process.exitCode = 1; });
}
