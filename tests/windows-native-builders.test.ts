import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {controlBridgeCacheCurrent,recordControlBridgeBuild} from '../scripts/build-windows-control-bridge.ts';
import {cachePinnedInput,replaceValidatedFile} from '../scripts/native-build-utils.ts';
import {sha256Hex} from '../scripts/hashing.ts';
import {normalizeDotNetImage} from '../packages/core/dotnet-normalize.ts';

const directories:string[]=[];
async function directory(){
 const path=await mkdtemp(join(tmpdir(),'windows-native-builders-'));
 directories.push(path);
 return path;
}
afterEach(async()=>{
 vi.unstubAllGlobals();
 for(const path of directories.splice(0))await rm(path,{recursive:true,force:true});
});

function peFixture(){
 const image=Buffer.alloc(0x400);
 const pe=0x80,optionalSize=0xf0,optional=pe+24,table=optional+optionalSize;
 image.writeUInt32LE(pe,0x3c);
 image.writeUInt32LE(0x4550,pe);
 image.writeUInt16LE(1,pe+6);
 image.writeUInt16LE(optionalSize,pe+20);
 image.writeUInt16LE(0x20b,optional);
 const directoryOffset=(index:number)=>optional+112+index*8;
 image.writeUInt32LE(0x1000,directoryOffset(14));
 image.writeUInt32LE(0x48,directoryOffset(14)+4);
 image.writeUInt32LE(0x200,table+8);
 image.writeUInt32LE(0x1000,table+12);
 image.writeUInt32LE(0x200,table+16);
 image.writeUInt32LE(0x200,table+20);
 const cli=0x200,metadata=0x210,metadataSize=0x100;
 image.writeUInt32LE(0x1010,cli+8);
 image.writeUInt32LE(metadataSize,cli+12);
 image.writeUInt32LE(0x424a5342,metadata);
 image.writeUInt32LE(4,metadata+12);
 const streamCount=metadata+16+4+2;
 image.writeUInt16LE(1,streamCount);
 const streamHeader=streamCount+2,streamName=streamHeader+8,guid=metadata+0x40;
 image.writeUInt32LE(0x40,streamHeader);
 image.writeUInt32LE(16,streamHeader+4);
 image.write('#GUID\0',streamName,'ascii');
 for(let index=0;index<16;index++)image[guid+index]=index+1;
 return{image,streamHeader,guid};
}

describe('.NET image GUID heap bounds',()=>{
 it('rejects an oversized #GUID heap instead of copying past the MVID width',()=>{
  const {image,streamHeader}=peFixture();
  image.writeUInt32LE(32,streamHeader+4);
  expect(()=>normalizeDotNetImage(image,Buffer.alloc(16))).toThrow(/exactly one GUID/);
 });

 it('rejects an undersized #GUID heap',()=>{
  const {image,streamHeader}=peFixture();
  image.writeUInt32LE(8,streamHeader+4);
  expect(()=>normalizeDotNetImage(image,Buffer.alloc(16))).toThrow(/exactly one GUID/);
 });

 it('rejects a #GUID heap whose extent escapes the metadata root',()=>{
  const {image,streamHeader}=peFixture();
  image.writeUInt32LE(0xf8,streamHeader);
  expect(()=>normalizeDotNetImage(image,Buffer.alloc(16))).toThrow(/outside|Truncated/);
 });
});

describe('concurrent native build cache access',()=>{
 it('admits complete pinned bytes under concurrent writers and leaves no temporary residue',async()=>{
  const root=await directory(),target=join(root,'node.lib');
  const good=Buffer.from('validated pinned bytes under race');
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(Buffer.from(good))));
  const digest=sha256Hex(good);
  const results=await Promise.all(Array.from({length:8},()=>cachePinnedInput(target,'https://example.invalid/node.lib',digest)));
  for(const bytes of results)expect(bytes).toEqual(good);
  expect(await readFile(target)).toEqual(good);
  expect((await readdir(root)).filter(name=>name.endsWith('.tmp'))).toEqual([]);
 });

 it('racing replacements never yield torn bytes: every observed read is one complete generation',async()=>{
  const root=await directory(),target=join(root,'artifact.node');
  const generations=[Buffer.from('generation-one-complete-bytes'),Buffer.from('generation-two-complete-bytes!')];
  const writers=Array.from({length:12},(_unused,index)=>replaceValidatedFile(target,generations[index%2]));
  const readers=Array.from({length:12},async()=>{
   try{
    const observed=await readFile(target);
    const matches=generations.some(generation=>observed.equals(generation));
    expect(matches,'observed torn artifact bytes').toBe(true);
   }catch(error){
    expect((error as NodeJS.ErrnoException).code,'read failure other than absence').toBe('ENOENT');
   }
  });
  await Promise.all([...writers,...readers]);
  const final=await readFile(target);
  expect(generations.some(generation=>final.equals(generation))).toBe(true);
  expect((await readdir(root)).filter(name=>name.endsWith('.tmp'))).toEqual([]);
 });
});

describe('control bridge cache custody',()=>{
 it('writes a stamp only for unchanged pre-compile inputs',async()=>{
  const root=await directory(),source=join(root,'bridge.cc'),script=join(root,'builder.ts'),artifact=join(root,'bridge.node'),cache=join(root,'cache');
  await Promise.all([writeFile(source,'source'),writeFile(script,'script'),writeFile(artifact,'artifact')]);
  await recordControlBridgeBuild(artifact,source,script,cache);
  expect(await controlBridgeCacheCurrent(artifact,source,script,cache)).toBe(true);
  expect(await readdir(cache)).toHaveLength(1);
 });

 it('does not write a stamp when inputs mutate during compilation',async()=>{
  const root=await directory(),source=join(root,'bridge.cc'),script=join(root,'builder.ts'),artifact=join(root,'bridge.node'),cache=join(root,'cache');
  await Promise.all([writeFile(source,'source'),writeFile(script,'script'),writeFile(artifact,'artifact')]);
  const wrongInputs={version:1,electron:'test-electron',platform:process.platform,arch:process.arch,sourceDigest:'0'.repeat(64),scriptDigest:'0'.repeat(64)};
  await expect(recordControlBridgeBuild(artifact,source,script,cache,wrongInputs)).rejects.toThrow(/inputs changed during compilation/);
  expect(await readdir(cache).catch(()=>[])).toEqual([]);
 });
});
