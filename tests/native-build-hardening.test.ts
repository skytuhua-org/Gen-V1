import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {credentialLeaseCacheCurrent,recordCredentialLeaseBuild} from '../scripts/build-windows-credential-lease.ts';
import {cachePinnedInput,downloadPinnedBytes,replaceValidatedFile,runNativeProcess} from '../scripts/native-build-utils.ts';
import {sha256Hex} from '../scripts/hashing.ts';

const directories:string[]=[];
async function directory(){
 const path=await mkdtemp(join(tmpdir(),'native-build-hardening-'));
 directories.push(path);
 return path;
}
afterEach(async()=>{
 vi.unstubAllGlobals();
 for(const path of directories.splice(0))await rm(path,{recursive:true,force:true});
});

describe('native build pinned input custody',()=>{
 it('admits only an exact digest into the cache and leaves a prior target untouched on checksum failure',async()=>{
  const root=await directory(),target=join(root,'node.lib');
  const good=Buffer.from('validated pinned bytes');
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(good)));
  await expect(cachePinnedInput(target,'https://example.invalid/node.lib',sha256Hex(good))).resolves.toEqual(good);
  expect(await readFile(target)).toEqual(good);

  const prior=await readFile(target);
  await writeFile(target,'corrupt cache bytes');
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(Buffer.from('wrong pinned bytes'))));
  await expect(cachePinnedInput(target,'https://example.invalid/node.lib',sha256Hex(good))).rejects.toThrow(/checksum mismatch/);
  expect(await readFile(target)).toEqual(Buffer.from('corrupt cache bytes'));
  expect(prior).toEqual(good);
 });

 it('rejects an over-cap download before cache admission',async()=>{
  const root=await directory(),target=join(root,'headers.tar.gz');
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(Buffer.alloc(32))));
  await expect(downloadPinnedBytes('https://example.invalid/headers.tar.gz','0'.repeat(64),120_000,16)).rejects.toThrow(/bounded download size/);
  await expect(readFile(target)).rejects.toThrow();
 });

 it('times out a pinned download that never yields bytes',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(new ReadableStream({start(){}}))));
  await expect(downloadPinnedBytes('https://example.invalid/stalled.tar.gz','0'.repeat(64),5,1024)).rejects.toThrow(/timed out/);
 });

 it('times out a native process instead of waiting indefinitely',async()=>{
  const root=await directory(),started=Date.now();
  expect(()=>runNativeProcess(process.execPath,['-e','setTimeout(()=>{},5000)'],root,process.env,'native process failed',20)).toThrow(/native process failed/);
  expect(Date.now()-started).toBeLessThan(2000);
 });

 it('replaces a validated output as complete bytes',async()=>{
  const root=await directory(),target=join(root,'artifact.node');
  await writeFile(target,'old trusted bytes');
  await replaceValidatedFile(target,Buffer.from('new validated bytes'));
  expect(await readFile(target,'utf8')).toBe('new validated bytes');
  expect((await readdir(root)).filter(name=>name.endsWith('.tmp'))).toEqual([]);
 });

 it('writes a credential cache stamp only for unchanged pre-compile inputs',async()=>{
  const root=await directory(),source=join(root,'lease.cc'),builder=join(root,'builder.ts'),artifact=join(root,'lease.node'),cache=join(root,'cache');
  await Promise.all([writeFile(source,'source'),writeFile(builder,'builder'),writeFile(artifact,'artifact')]);
  const inputs={schemaVersion:1,platform:process.platform,arch:process.arch,napi:process.versions.napi??'',sourceDigest:sha256Hex(await readFile(source)),builderDigest:sha256Hex(await readFile(builder))};
  await recordCredentialLeaseBuild(artifact,source,builder,cache,inputs);
  expect(await credentialLeaseCacheCurrent(artifact,source,builder,cache)).toBe(true);
  expect(await readdir(cache)).toHaveLength(1);
 });

 it('does not write a credential cache stamp when source inputs mutate during compilation',async()=>{
  const root=await directory(),source=join(root,'lease.cc'),builder=join(root,'builder.ts'),artifact=join(root,'lease.node'),cache=join(root,'cache');
  await Promise.all([writeFile(source,'source'),writeFile(builder,'builder'),writeFile(artifact,'artifact')]);
  const wrongInputs={schemaVersion:1,platform:process.platform,arch:process.arch,napi:process.versions.napi??'',sourceDigest:'0'.repeat(64),builderDigest:'0'.repeat(64)};
  await expect(recordCredentialLeaseBuild(artifact,source,builder,cache,wrongInputs)).rejects.toThrow(/inputs changed during compilation/);
  expect(await readdir(cache).catch(()=>[])).toEqual([]);
 });
});
