import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {sha256Hex} from './hashing.ts';
import {replaceValidatedFile} from './native-build-utils.ts';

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

function truncated(message = 'Truncated or malformed PE image.'): Error {
  return Error(message);
}

/** Zeroes the COFF timestamp and optional-header checksum and replaces the
 * single #GUID heap entry (the MVID). Refuses images that carry a debug
 * directory or more than one GUID, since those would hold other build noise. */
export function normalizeDotNetImage(image: Buffer, mvid: Buffer): Buffer {
  if (mvid.length !== 16) throw Error('MVID must be 16 bytes.');
  const out = Buffer.from(image);
  const u16 = (offset: number) => {
    if (!Number.isInteger(offset) || offset < 0 || offset + 2 > out.length) throw truncated();
    return out.readUInt16LE(offset);
  };
  const u32 = (offset: number) => {
    if (!Number.isInteger(offset) || offset < 0 || offset + 4 > out.length) throw truncated();
    return out.readUInt32LE(offset);
  };
  const requireRange = (offset: number, size: number, label: string) => {
    if (!Number.isInteger(offset) || !Number.isInteger(size) || offset < 0 || size < 0 || offset + size > out.length) throw truncated(label + ' is outside the image.');
  };
  if (out.length < 0x40) throw truncated();
  const pe = u32(0x3c);
  requireRange(pe, 24, 'PE header');
  if (u32(pe) !== 0x4550) throw Error('Not a PE image.');
  const sections = u16(pe + 6), optionalSize = u16(pe + 20), optional = pe + 24;
  requireRange(optional, optionalSize, 'PE optional header');
  if (optionalSize < 120 || u16(optional) !== 0x20b) throw Error('Expected a PE32+ image.');
  const table = optional + optionalSize;
  if (sections === 0 || sections > Math.floor((out.length - table) / 40)) throw truncated('PE section table is outside the image.');
  out.writeUInt32LE(0, pe + 8);
  out.writeUInt32LE(0, optional + 64);
  const directory = (index: number) => {
    const offset = optional + 112 + index * 8;
    if (offset + 8 > optional + optionalSize) throw truncated('PE data directory is truncated.');
    return {rva: u32(offset), size: u32(offset + 4)};
  };
  if (directory(6).size !== 0) throw Error('Launcher image must not contain a debug directory.');
  const offsetOf = (rva: number) => {
    for (let index = 0; index < sections; index++) {
      const header = table + index * 40;
      const address = u32(header + 12), rawSize = u32(header + 16), raw = u32(header + 20);
      if (rva >= address && rva < address + rawSize) {
        const offset = raw + rva - address;
        requireRange(offset, 1, 'PE section data');
        return offset;
      }
    }
    throw Error('RVA is outside raw section bytes.');
  };
  const cliDirectory = directory(14);
  if (cliDirectory.rva === 0 || cliDirectory.size < 16) throw Error('Missing CLI metadata header.');
  const cli = offsetOf(cliDirectory.rva);
  requireRange(cli, 16, 'CLI header');
  const metadataRva = u32(cli + 8), metadataSize = u32(cli + 12);
  if (metadataRva === 0 || metadataSize < 20) throw Error('Missing CLI metadata root.');
  const metadata = offsetOf(metadataRva);
  requireRange(metadata, metadataSize, 'CLI metadata root');
  if (u32(metadata) !== 0x424a5342) throw Error('Missing CLI metadata root.');
  const versionLength = u32(metadata + 12);
  if (versionLength > metadataSize - 20) throw truncated('CLI metadata version is outside the metadata root.');
  let cursor = metadata + 16 + versionLength + 2;
  requireRange(cursor, 2, 'CLI metadata stream count');
  const streams = u16(cursor); cursor += 2;
  if (streams > Math.floor((metadata + metadataSize - cursor) / 12)) throw truncated('CLI metadata stream table is outside the metadata root.');
  let replaced = false;
  for (let index = 0; index < streams; index++) {
    requireRange(cursor, 8, 'CLI metadata stream header');
    const offset = u32(cursor), size = u32(cursor + 4);
    let end = cursor + 8;
    while (end < out.length && out[end] !== 0) end++;
    if (end >= out.length) throw truncated('CLI metadata stream name is unterminated.');
    const name = out.toString('ascii', cursor + 8, end);
    cursor += 8 + ((end - cursor - 8 + 4) & ~3);
    requireRange(cursor, 0, 'CLI metadata stream header');
    if (name !== '#GUID') continue;
    if (size !== 16) throw Error('Expected exactly one GUID (the MVID) in the launcher image.');
    if (offset > metadataSize || size > metadataSize - offset) throw truncated('CLI #GUID heap is outside the metadata root.');
    const guid = metadata + offset;
    requireRange(guid, 16, 'CLI #GUID heap');
    mvid.copy(out, guid); replaced = true;
  }
  if (!replaced) throw Error('Launcher image has no #GUID heap.');
  return out;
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
