import {createHash,randomUUID} from 'node:crypto';
import {sha256Hex as hash} from '../core/hash.ts';
import {lstat,mkdir,open,readdir,rename,rm,unlink,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import {dirname,isAbsolute,join,parse,relative,resolve,sep} from 'node:path';
import {z} from 'zod';
import { Sha256Hex } from '../contracts/hashing.ts';
import {pluginIdSchema,pluginManifestSchema,pluginPathSchema,pluginVersionSchema,type PluginManifest,type PluginCompatibility} from './contracts.ts';
import {hostFlagEnabled} from '../core/host-flags.ts';
import {screenPackage,screeningGate,type AdvisoryDatabase,type OperatorException,type ScreeningRecordCache} from '../core/package-screening.ts';
import type {PackageScreeningV1} from '../contracts/execution-profile.ts';

// The Electron shell has no private copy of runtime dependencies in ASAR.
// Resolve the same locked production dependency staged in its public host.
const resources=(process as NodeJS.Process&{resourcesPath?:string}).resourcesPath;
const packagedManifest=resources?join(resources,'host','package.json'):undefined;
const dependencyManifest=process.versions.electron?(process.env.HARNESS_DESKTOP_HOST_ROOT?join(process.env.HARNESS_DESKTOP_HOST_ROOT,'package.json'):packagedManifest&&existsSync(packagedManifest)?packagedManifest:resolve('package.json')):import.meta.url;
const semver=createRequire(dependencyManifest)('semver') as {valid:(version:string)=>string|null;parse:(version:string)=>{raw:string;version:string;build:string[]}|null;validRange:(range:string)=>string|null;satisfies:(version:string,range:string)=>boolean};
const MAX_FILE_BYTES=16*1024*1024,VERIFY_CHUNK_BYTES=64*1024;
const digestSchema=Sha256Hex;
const inventorySchema=z.strictObject({version:z.literal(1),files:z.array(z.strictObject({path:pluginPathSchema,bytes:z.number().int().min(0).max(MAX_FILE_BYTES),sha256:digestSchema})).min(3).max(4096)});
const indexSchema=z.strictObject({version:z.literal(1),plugins:z.array(z.strictObject({id:pluginIdSchema,version:pluginVersionSchema,digest:digestSchema})).max(100)});
/** One row of `active.json`: plug-in id, installed version and the trusted
 * SHA-256 digest of its raw `plugin-files.json` inventory. */
export type ActivePlugin=z.infer<typeof indexSchema>['plugins'][number];
/** A package whose inventory digest, per-file hashes and manifest all
 * verified: the parsed manifest, its digest, directory and every declared
 * file's bytes, plus `plugin-files.json` itself. */
export interface VerifiedPackage {manifest:PluginManifest;digest:string;directory:string;files:Map<string,Buffer>}
const missing=(error:unknown)=>(error as NodeJS.ErrnoException).code==='ENOENT';
const inside=(root:string,path:string)=>{const part=relative(root,path);return part!==''&&!isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep);};
const denied=()=>Error('Plug-in integrity verification failed.');

/** True only when the Gen version is a valid semver, the manifest's version
 * and `compatibleGenVersions` range are valid, and the version satisfies that
 * range. Anything malformed is incompatible. */
export function versionCompatible(manifest:PluginManifest,genVersion:string){return Boolean(semver.valid(genVersion)&&semver.valid(manifest.version)&&semver.validRange(manifest.compatibleGenVersions)&&semver.satisfies(genVersion,manifest.compatibleGenVersions));}
/** True when the string is a valid semantic version. */
export function canonicalGenVersion(version:string):string|null{
 const parsed=semver.parse(version);
 if(!parsed||parsed.raw!==version)return null;
 const canonical=parsed.version+(parsed.build.length?'+'+parsed.build.join('.'):'');
 return canonical===version?version:null;
}
export function validGenVersion(version:string){return Boolean(semver.valid(version));}

/** Reject junctions/symlinks in every existing ancestor before creating children. */
export async function safeDirectory(path:string,create=false):Promise<string>{
 const absolute=resolve(path),root=parse(absolute).root;let cursor=root;
 for(const segment of absolute.slice(root.length).split(sep).filter(Boolean)){
  cursor=join(cursor,segment);
  try{const info=await lstat(cursor);if(info.isSymbolicLink()||!info.isDirectory())throw Error('Plug-in directory links and non-directory ancestors are forbidden.');}
  catch(error){if(!missing(error))throw error;if(!create)throw error;await mkdir(cursor,{mode:0o700});}
 }
 return absolute;
}
async function boundedFileSize(path:string,limit:number):Promise<number>{
 const info=await lstat(path);if(info.isSymbolicLink())throw Error('Plug-in package links are forbidden.');if(!info.isFile()||info.size>limit)throw denied();return info.size;
}
async function boundedFile(path:string,limit:number):Promise<Buffer>{
 const size=await boundedFileSize(path,limit),handle=await open(path,'r');
 try{
  const info=await handle.stat();if(!info.isFile()||info.size!==size||info.size>limit)throw denied();
  const bytes=Buffer.alloc(Math.min(info.size+1,limit+1));let length=0;
  while(length<bytes.length){const part=await handle.read(bytes,length,bytes.length-length,length);if(!part.bytesRead)break;length+=part.bytesRead;}
  if(length!==info.size||(await handle.stat()).size!==info.size)throw denied();
  return bytes.subarray(0,length);
 }finally{await handle.close();}
}

/** Verify one declared payload file's type, exact size, hash and EOF stability. */
async function verifyPayloadFile(path:string,file:{bytes:number;sha256:string},buffer:Buffer):Promise<void>{
 if(await boundedFileSize(path,MAX_FILE_BYTES)!==file.bytes)throw denied();
 const handle=await open(path,'r');
 try{
  const info=await handle.stat();if(!info.isFile()||info.size!==file.bytes)throw denied();
  const digest=createHash('sha256');let remaining=file.bytes;
  while(remaining>0){
   const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,remaining),null);
   if(bytesRead===0)throw denied();
   digest.update(buffer.subarray(0,bytesRead));remaining-=bytesRead;
  }
  // Confirm EOF on the same handle in case the file grew during the read.
  if((await handle.read(buffer,0,1,null)).bytesRead!==0||(await handle.stat()).size!==info.size||digest.digest('hex')!==file.sha256)throw denied();
 }finally{await handle.close();}
}

/** Verify one payload file byte-for-byte against trusted verified bytes. This is
 * stronger evidence than comparing hashes and removes repeated digest work after
 * activation without trusting mutable file metadata. */
async function verifyPayloadFileBytes(path:string,expected:Buffer,buffer:Buffer):Promise<void>{
 if(await boundedFileSize(path,MAX_FILE_BYTES)!==expected.length)throw denied();
 const handle=await open(path,'r');
 try{
  const info=await handle.stat();if(!info.isFile()||info.size!==expected.length)throw denied();
  let remaining=expected.length,offset=0;
  while(remaining>0){
   const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,remaining),null);
   if(bytesRead===0||!buffer.subarray(0,bytesRead).equals(expected.subarray(offset,offset+bytesRead)))throw denied();
   remaining-=bytesRead;offset+=bytesRead;
  }
  // Confirm EOF on the same handle in case the file grew during the read.
  if((await handle.read(buffer,0,1,null)).bytesRead!==0||(await handle.stat()).size!==info.size)throw denied();
 }finally{await handle.close();}
}

async function verifyPackage(directory:string,expectedDigest:string,files?:Map<string,Buffer>,verified?:VerifiedPackage):Promise<PluginManifest>{
 digestSchema.parse(expectedDigest);await safeDirectory(directory);
 const raw=await boundedFile(join(directory,'plugin-files.json'),1024*1024);
 if(verified){
  const trustedRaw=verified.files.get('plugin-files.json');
  if(verified.digest!==expectedDigest||resolve(verified.directory)!==resolve(directory)||!trustedRaw||!raw.equals(trustedRaw))throw Error('The trusted plug-in inventory digest does not match.');
 }else if(hash(raw)!==expectedDigest)throw Error('The trusted plug-in inventory digest does not match.');
 const inventory=inventorySchema.parse(JSON.parse(raw.toString('utf8'))),names=new Set<string>(),folded=new Set<string>();let total=0,largestPayload=1;
 for(const file of inventory.files){
  if(file.path==='plugin-files.json'||names.has(file.path)||folded.has(file.path.toLowerCase()))throw denied();
  names.add(file.path);folded.add(file.path.toLowerCase());total+=file.bytes;
  if(file.path!=='plugin.json')largestPayload=Math.max(largestPayload,file.bytes);
 }
 if(total>128*1024*1024||!names.has('plugin.json'))throw denied();
 const found=new Set<string>();
 async function walk(folder:string,prefix=''):Promise<void>{for(const entry of await readdir(folder,{withFileTypes:true})){
  const path=prefix+entry.name,absolute=join(folder,entry.name),info=await lstat(absolute);if(info.isSymbolicLink())throw Error('Plug-in package links are forbidden.');
  if(info.isDirectory()){pluginPathSchema.parse(path);if(![...names].some(name=>name.startsWith(path+'/')))throw Error('The plug-in package contains an undeclared directory.');await walk(absolute,path+'/');}
  else if(info.isFile()){if(path!=='plugin-files.json'&&!names.has(path))throw Error('The plug-in package contains an undeclared file.');found.add(path);}
  else throw denied();
 }}
 await walk(directory);if(found.size!==names.size+1)throw denied();
 const scratch=files?undefined:Buffer.allocUnsafe(Math.min(largestPayload,VERIFY_CHUNK_BYTES));
 let manifestBytes:Buffer|undefined;
 for(const file of inventory.files){
  const path=join(directory,file.path),trustedBytes=verified?.files.get(file.path);
  if(trustedBytes){
   if(!scratch)throw denied();
   await verifyPayloadFileBytes(path,trustedBytes,scratch);
   if(file.path==='plugin.json')manifestBytes=trustedBytes;
   continue;
  }
  if(scratch&&file.path!=='plugin.json'){await verifyPayloadFile(path,file,scratch);continue;}
  const bytes=await boundedFile(path,MAX_FILE_BYTES);if(bytes.length!==file.bytes||hash(bytes)!==file.sha256)throw denied();
  if(file.path==='plugin.json')manifestBytes=bytes;
  files?.set(file.path,bytes);
 }
 const manifest=pluginManifestSchema.parse(JSON.parse(manifestBytes!.toString('utf8')));
 if(!semver.valid(manifest.version)||!semver.validRange(manifest.compatibleGenVersions)||!names.has(manifest.hostEntry)||!names.has(manifest.frontendEntry))throw denied();
 files?.set('plugin-files.json',raw);return manifest;
}

/** Verify an installed package against its trusted inventory digest: the raw
 * `plugin-files.json` must hash to `expectedDigest`; every package file except
 * it must be declared, hashed and size-bounded; links, undeclared files,
 * duplicate/case-folding paths and oversized payloads are rejected; and the
 * manifest must parse with entry files present. Throws on any mismatch.
 * Returns the verified manifest, digest, directory and file bytes. */
export async function verifyPluginPackage(directory:string,expectedDigest:string):Promise<VerifiedPackage>{
 const files=new Map<string,Buffer>(),manifest=await verifyPackage(directory,expectedDigest,files);
 return {manifest,digest:expectedDigest,directory:resolve(directory),files};
}

/** Verify the package without retaining its payload bytes. */
export function validatePluginPackage(directory:string,expectedDigest:string):Promise<PluginManifest>{
 return verifyPackage(directory,expectedDigest);
}

/** Reverify current disk bytes byte-for-byte against an already trusted package
 * snapshot. This removes repeated whole-package SHA-256 work after activation
 * without relying on mutable metadata or weakening tamper evidence: every payload
 * is still opened, size/EOF checked, compared exactly, and the directory/index
 * scan remains fail closed. The remaining I/O is deliberate revocation evidence. */
export function validateVerifiedPluginPackage(verified:VerifiedPackage):Promise<PluginManifest>{
 return verifyPackage(verified.directory,verified.digest,undefined,verified);
}

/** Read the `active.json` index: up to 100 unique plug-in rows, an empty list
 * when the file is absent, and an integrity error on any malformed or
 * duplicate content. */
export async function readPluginIndex(root:string):Promise<ActivePlugin[]>{
 try{await safeDirectory(root);const bytes=await boundedFile(join(root,'active.json'),128*1024),value=indexSchema.parse(JSON.parse(bytes.toString('utf8')));if(new Set(value.plugins.map(row=>row.id)).size!==value.plugins.length)throw denied();return value.plugins;}
 catch(error){if(missing(error))return [];throw error;}
}
const RETIRED_COMPANY_PLUGIN_IDS=new Set(['company','company-manager','gen-v1-company','gen-v1-company-manager']);
/** True only for legacy retired Gen-V1 Company manager plug-in entries so stale
 * installations never surface startup errors or block updates, while leaving
 * generic third-party plug-ins (such as `example-company`) unaffected. */
export function isRetiredCompanyPlugin(id:string,name?:string):boolean{
 if(RETIRED_COMPANY_PLUGIN_IDS.has(id.trim().toLowerCase()))return true;
 if(typeof name==='string'&&/^(?:gen[- ]?v1\s+)?company\s+manager$/i.test(name.trim()))return true;
 return false;
}
/** Reverify the live inventory without activating another host or runtime. */
export async function checkInstalledCompatibility(root:string,version:string):Promise<PluginCompatibility>{
 const blockers:PluginCompatibility['blockers']=[];
 if(!validGenVersion(version))return {compatible:false,blockers:[{pluginId:'gen',reason:'The offered Gen version is invalid.'}]};
 const before=await readPluginIndex(root);
 for(const record of before){
  if(isRetiredCompanyPlugin(record.id))continue;
  const manifest=await validatePluginPackage(join(root,record.id,record.version),record.digest);
  if(manifest.id!==record.id||manifest.version!==record.version)throw denied();
  if(isRetiredCompanyPlugin(manifest.id,manifest.name))continue;
  if(!versionCompatible(manifest,version))blockers.push({pluginId:record.id,reason:'Update this plug-in before installing that Gen version.'});
 }
 if(JSON.stringify(before)!==JSON.stringify(await readPluginIndex(root)))throw Error('The installed plug-in inventory changed. Retry the compatibility check.');
 return {compatible:blockers.length===0,blockers};
}
const LOCK_STALE_MS=10*60*1000,LOCK_UNVERIFIED_MS=60*1000;
const pidAlive=(pid:number)=>{try{process.kill(pid,0);return true;}catch(error){return (error as NodeJS.ErrnoException).code==='EPERM';}};
/** A crashed installer leaves .registry-lock behind forever; reclaim it when the claim is unverifiable and old, its owner is gone, or it is ancient. */
async function reclaimableLock(path:string):Promise<boolean>{
 try{
  const info=await lstat(path),age=Date.now()-info.mtimeMs;if(age>LOCK_STALE_MS)return true;
  let claim:{pid?:unknown}|undefined;try{claim=JSON.parse((await boundedFile(path,4096)).toString('utf8')) as {pid?:unknown};}catch{claim=undefined;}
  if(typeof claim?.pid!=='number'||!Number.isInteger(claim.pid)||claim.pid<=0)return age>LOCK_UNVERIFIED_MS;
  return !pidAlive(claim.pid);
 }catch(error){return missing(error);}
}
async function withIndexLock<T>(root:string,action:()=>Promise<T>):Promise<T>{
 await safeDirectory(root,true);const path=join(root,'.registry-lock');let lock;
 for(let attempt=0;attempt<2;attempt++){
  try{lock=await open(path,'wx',0o600);break;}
  catch{
   if(attempt===0&&await reclaimableLock(path)){await unlink(path).catch(()=>{});continue;}
   throw Error('The plug-in registry is busy. Retry after the current installation finishes.');
  }
 }
 try{await lock!.writeFile(JSON.stringify({pid:process.pid,at:Date.now()}));return await action();}finally{await lock!.close().catch(()=>{});await unlink(path).catch(()=>{});}
}
async function saveIndex(root:string,plugins:ActivePlugin[]){const temporary=join(root,'.active-'+randomUUID()+'.json');await writeFile(temporary,JSON.stringify({version:1,plugins}),{flag:'wx',mode:0o600});await rename(temporary,join(root,'active.json'));}

/** Optional preflight inputs for `installPluginPackage`: an advisory database
 * to screen the exact name/version/digest against, an operator exception, a
 * screening-record cache and its maximum age. An exception alone can never
 * authorize activation. */
export interface PluginScreeningOptions {
 advisory?:AdvisoryDatabase;
 /** Proposed unauthenticated exception input. It may produce a screening
  * record, but never activates a package by itself. */
 exception?:OperatorException;
 /** Existing host-authenticated single-use exception authority. Verification
  * supplies operator provenance to the pure screening computation; durable
  * consumption is committed only after the deterministic record is UNAVAILABLE
  * with OPERATOR_EXCEPTION, then rechecked before every index publication. */
 authenticatedException?:{
  grantId:string;
  authority:{
   verifyException(grantId:string,pkg:{name:string;version:string;digest:string}):OperatorException;
   consumeException(grantId:string,pkg:{name:string;version:string;digest:string},screening:PackageScreeningV1):void;
   assertConsumedExceptionCurrent(grantId:string,pkg:{name:string;version:string;digest:string}):void;
  };
 };
 cache?:ScreeningRecordCache;
 maxCacheAgeMs?:number;
}
/** expectedDigest is SHA-256 of raw plugin-files.json, supplied by a trusted
 * local installer. Inventory: {version:1, files:[{path,bytes,sha256}]}; every
 * package file except plugin-files.json is declared, including plugin.json.
 * When security.executionProfilesV1 is enabled, activation additionally
 * requires an advisory preflight: exact package/version/digest against the
 * composed advisory database. UNAVAILABLE blocks unless the operator recorded
 * a documented exception; KNOWN_BAD always denies; NO_KNOWN_MATCH never
 * grants trust by itself. The pure screening helper can record a proposed
 * exception, but this installer cannot verify an authenticated operator or
 * durably audit that exception, so it must not use one to activate a package.
 * With the flag off and no advisory composed, the legacy path is unchanged. */
export async function installPluginPackage(source:string,root:string,expectedDigest:string,genVersion:string,options?:{screening?:PluginScreeningOptions}):Promise<{manifest:PluginManifest;digest:string;directory:string;screening?:PackageScreeningV1}>{
 const sourcePath=resolve(source),rootPath=resolve(root);if(sourcePath===rootPath||inside(sourcePath,rootPath)||inside(rootPath,sourcePath))throw Error('The plug-in source and installed package directories must be separate.');
 const verified=await verifyPluginPackage(sourcePath,expectedDigest);if(!versionCompatible(verified.manifest,genVersion))throw Error('The plug-in is not compatible with this Gen version.');
 let screening:PackageScreeningV1|undefined,consumedException:NonNullable<PluginScreeningOptions['authenticatedException']>|undefined;
 const pkg={name:verified.manifest.id,version:verified.manifest.version,digest:expectedDigest};
 if(options?.screening?.advisory||hostFlagEnabled('security.executionProfilesV1')){
  const advisory=options?.screening?.advisory;
  if(!advisory)throw Error('Package screening is required but no advisory database is configured.');
  const authenticated=options?.screening?.authenticatedException;
  if(authenticated&&options?.screening?.exception)throw Error('Authenticated and unauthenticated screening exceptions cannot be combined.');
  const exception=authenticated?authenticated.authority.verifyException(authenticated.grantId,pkg):options?.screening?.exception;
  const computation=await screenPackage(pkg,advisory,{cache:options?.screening?.cache,maxCacheAgeMs:options?.screening?.maxCacheAgeMs,exception});
  screening=computation.record;
  const gate=screeningGate(computation.record);
  if(gate==='EXCEPTION_RECORDED'){
   if(!authenticated)throw Error('Package screening exception requires authenticated approval and durable audit evidence.');
   authenticated.authority.consumeException(authenticated.grantId,pkg,computation.record);
   consumedException=authenticated;
  }
  if(gate==='BLOCK')throw Error(`Package screening denied activation: ${computation.record.reason}`);
 }
 const assertExceptionCurrent=()=>consumedException?.authority.assertConsumedExceptionCurrent(consumedException.grantId,pkg);
 return withIndexLock(rootPath,async()=>{
  // Advisory lookup is asynchronous. Reverify the source under the index lock
  // before any staged bytes can be promoted or the active index published.
  if(screening){
   const reverifiedManifest=await validatePluginPackage(sourcePath,expectedDigest);
   if(reverifiedManifest.id!==verified.manifest.id||reverifiedManifest.version!==verified.manifest.version)throw Error('The plug-in package changed during advisory screening.');
   assertExceptionCurrent();
  }
  const index=await readPluginIndex(rootPath),parent=join(rootPath,verified.manifest.id),directory=join(parent,verified.manifest.version);await safeDirectory(parent,true);
  // An interrupted install can leave staging behind or promote the version
  // directory without publishing the index. The lock guarantees every
  // `.install-<uuid>` or `.active-<uuid>.json` still present is abandoned;
  const uuid='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',abandoned=new RegExp(`^(\\.install-${uuid}|\\.active-${uuid}\\.json)$`);
  for(const entry of await readdir(rootPath))if(abandoned.test(entry))await rm(join(rootPath,entry),{recursive:true,force:true});
  const existing=await lstat(directory).then(()=>true).catch((error:unknown)=>missing(error)?false:Promise.reject(error));
  if(existing){
    if(index.some(row=>row.id===verified.manifest.id&&row.version===verified.manifest.version))throw Error('This immutable plug-in version already exists.');
    // Promotion completed but activation did not; recover it when the bytes verify.
    try{await validatePluginPackage(directory,expectedDigest);}catch{throw Error('A conflicting plug-in version directory exists without an active entry. Remove it before installing this version.');}
    assertExceptionCurrent();
    await saveIndex(rootPath,[...index.filter(row=>row.id!==verified.manifest.id),{id:verified.manifest.id,version:verified.manifest.version,digest:expectedDigest}]);
    return {manifest:verified.manifest,digest:expectedDigest,directory,...(screening?{screening}:{})};
  }
  const stage=join(rootPath,'.install-'+randomUUID());await mkdir(stage,{mode:0o700});
  for(const [path,bytes]of verified.files){const target=join(stage,path);await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes,{flag:'wx',mode:0o600});}
  await validatePluginPackage(stage,expectedDigest);await rename(stage,directory);
  assertExceptionCurrent();
  await saveIndex(rootPath,[...index.filter(row=>row.id!==verified.manifest.id),{id:verified.manifest.id,version:verified.manifest.version,digest:expectedDigest}]);
  return {manifest:verified.manifest,digest:expectedDigest,directory,...(screening?{screening}:{})};
 });
}

/** Deactivate only. Installed versions, private configuration and data remain. */
export async function removePlugin(root:string,id:string):Promise<void>{pluginIdSchema.parse(id);await withIndexLock(resolve(root),async()=>saveIndex(resolve(root),(await readPluginIndex(root)).filter(row=>row.id!==id)));}
