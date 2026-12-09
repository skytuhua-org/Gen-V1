import {mkdir,rename,writeFile,lstat,realpath,unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {HarnessError} from '../contracts/index.ts';
import {platformSecretCodec,type SecretCodec} from '../storage/secret-codec.ts';
import {readBoundFile} from './file-access.ts';
export {platformSecretCodec,windowsSecretCodec,type SecretCodec} from '../storage/secret-codec.ts';

// These values are for project tools. Subscription runtimes retain their own
// pinned environments, authentication homes, model selection and billing route.
const reserved=/^(?:PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TMP|TEMP|TMPDIR|COMSPEC|SYSTEMROOT|WINDIR|PATHEXT|LD_.*|DYLD_.*|NODE_.*|ELECTRON_.*|HARNESS_.*|GEN_.*|PI_.*|CODEX_.*|CLAUDE_.*|GEMINI_.*|CURSOR_.*|OPENAI_BASE_URL|ANTHROPIC_BASE_URL|GOOGLE_GEMINI_BASE_URL)$/i;
export const environmentName=z.string().min(1).max(100).regex(/^[A-Z][A-Z0-9_]*$/).refine(value=>!reserved.test(value),'This name is reserved for runtime or host configuration.');
const scope=z.string().regex(/^(?:device|project:[A-Za-z0-9][A-Za-z0-9_.:-]{0,199})$/);
const protectedPrefix='protected:v1:';
const environmentDocumentMaxBytes=2*1024*1024;
const entry=z.strictObject({scope,name:environmentName,secret:z.boolean(),stored:z.string().max(65536+protectedPrefix.length),updatedAt:z.string().datetime()});
const document=z.strictObject({version:z.literal(1),revision:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),entries:z.array(entry).max(200)});
type EnvironmentDocument=z.infer<typeof document>;
export interface EnvironmentMetadata {revision:number;secretStorageAvailable:boolean;appliesTo:'new-project-terminals';entries:{scope:string;name:string;secret:boolean;configured:true;updatedAt:string}[]}
const empty=():EnvironmentDocument=>({version:1,revision:0,entries:[]});

// DPAPI output is always a substantial base64 blob. A value outside that shape
// cannot be protected output, so it is the only shape eligible for plaintext
// migration. Base64-shaped plaintext remains indistinguishable from a corrupted
// protected blob and fails closed instead of becoming a plaintext fallback.
const looksLikeProtectedBlob=(value:string)=>value.length>=88&&value.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(value)&&Buffer.from(value,'base64').length>=64;
const migratablePlaintext=(value:string)=>!looksLikeProtectedBlob(value)&&value.length<=8192&&!value.includes('\0');

const settingsByDirectory=new Map<string,EnvironmentSettings>();
export function environmentSettingsFor(dataDir:string){const key=resolve(dataDir);let settings=settingsByDirectory.get(key);if(!settings){settings=new EnvironmentSettings(key);settingsByDirectory.set(key,settings);}return settings;}

export class EnvironmentSettings {
 private queue:Promise<unknown>=Promise.resolve();
 private readonly directory:string;
 private readonly file:string;
 private readonly codec:SecretCodec;
 private readonly secretStorageAvailable:boolean;
 constructor(dataDir:string,codec?:SecretCodec){this.directory=resolve(dataDir,'environment');this.file=join(this.directory,'values.json');this.codec=codec??platformSecretCodec();this.secretStorageAvailable=Boolean(codec)||process.platform==='win32';}
 private async load():Promise<EnvironmentDocument>{try{const info=await lstat(this.file);if(!info.isFile()||info.isSymbolicLink()||info.size>environmentDocumentMaxBytes)throw Error('Invalid environment storage');return document.parse(JSON.parse((await readBoundFile(this.file,environmentDocumentMaxBytes)).toString('utf8')));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return empty();throw new HarnessError('ENVIRONMENT_UNAVAILABLE','Environment settings could not be read. Existing values are retained.');}}
 private async writeDocument(value:EnvironmentDocument){
  await mkdir(this.directory,{recursive:true,mode:0o700});const info=await lstat(this.directory);if(!info.isDirectory()||info.isSymbolicLink()||resolve(await realpath(this.directory)).toLowerCase()!==this.directory.toLowerCase())throw new HarnessError('ENVIRONMENT_UNAVAILABLE','Environment storage is unavailable.');
  const serialized=JSON.stringify(value),temporary=join(this.directory,randomUUID()+'.tmp');
  if(Buffer.byteLength(serialized,'utf8')>environmentDocumentMaxBytes)throw new HarnessError('ENVIRONMENT_LIMIT','Environment settings reached the storage limit. Remove an unused value before adding another.');
  try{await writeFile(temporary,serialized,{encoding:'utf8',mode:0o600,flag:'wx'});await rename(temporary,this.file);}finally{await unlink(temporary).catch(()=>{});}
 }
 private metadata(value:EnvironmentDocument):EnvironmentMetadata{return{revision:value.revision,secretStorageAvailable:this.secretStorageAvailable,appliesTo:'new-project-terminals',entries:value.entries.map(({stored:_stored,...item})=>({...item,configured:true}))};}
 private async protectStored(value:string){return protectedPrefix+await this.codec.protect(value);}
 private async unprotectStored(stored:string){
  if(stored.startsWith(protectedPrefix))return this.codec.unprotect(stored.slice(protectedPrefix.length));
  if(looksLikeProtectedBlob(stored))return this.codec.unprotect(stored);
  throw new HarnessError('SECRET_STORAGE_UNAVAILABLE','Protected secret storage is unavailable for this value.');
 }
 private async migrateDocument(current:EnvironmentDocument):Promise<{document:EnvironmentDocument;changed:boolean}>{
  let changed=false;const entries=current.entries.slice();
  for(const [index,item] of current.entries.entries()){
   if(!item.secret||item.stored.startsWith(protectedPrefix))continue;
   let plaintext:string;
   try{plaintext=await this.codec.unprotect(item.stored);}
   catch{
    if(looksLikeProtectedBlob(item.stored)||!migratablePlaintext(item.stored))continue;
    plaintext=item.stored;
   }
   let migrated:EnvironmentDocument['entries'][number];
   try{migrated={...item,stored:await this.protectStored(plaintext)};}
   catch{throw new HarnessError('SECRET_STORAGE_UNAVAILABLE','Protected secret storage is unavailable; legacy plaintext cannot be migrated safely.');}
   // Protection expands values. Near the storage ceiling, eager migration of
   // every entry can otherwise make a previously readable profile impossible
   // to write — even before a removal has a chance to free space. Migrate the
   // entries that fit now and leave the remaining legacy bytes unchanged; the
   // next read or mutation retries them, so removals can progressively make
   // room without weakening the plaintext fallback or the storage bound.
   const candidateEntries=entries.slice();candidateEntries[index]=migrated;
   const candidate={...current,revision:current.revision+1,entries:candidateEntries};
   if(Buffer.byteLength(JSON.stringify(candidate),'utf8')<=environmentDocumentMaxBytes){entries[index]=migrated;changed=true;}
  }
  return{document:changed?{...current,revision:current.revision+1,entries}:current,changed};
 }
 private async loadMigrated():Promise<EnvironmentDocument>{
  const migration=await this.migrateDocument(await this.load());
  if(migration.changed)await this.writeDocument(migration.document);
  return migration.document;
 }
 async read():Promise<EnvironmentMetadata>{const next=this.queue.catch(()=>{}).then(async()=>this.metadata(await this.loadMigrated()));this.queue=next;return next;}
 private mutate(action:(value:EnvironmentDocument)=>Promise<EnvironmentDocument>){const next=this.queue.catch(()=>{}).then(async()=>{
  const value=document.parse(await action(await this.loadMigrated()));
  await this.writeDocument(value);
  return this.metadata(value);
 });this.queue=next;return next;}
 async save(raw:unknown){const input=z.strictObject({scope,name:environmentName,value:z.string().min(1).max(8192).refine(value=>!value.includes('\0')),secret:z.boolean(),baseRevision:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)}).parse(raw);return this.mutate(async current=>{
  if(current.revision!==input.baseRevision)throw new HarnessError('ENVIRONMENT_CHANGED','Environment settings changed. Refresh before saving.');
  const stored=input.secret?await this.protectStored(input.value):input.value;
  const entries=current.entries.filter(item=>item.scope!==input.scope||item.name!==input.name);entries.push({scope:input.scope,name:input.name,secret:input.secret,stored,updatedAt:new Date().toISOString()});return{version:1 as const,revision:current.revision+1,entries};
 });}
 async remove(raw:unknown){const input=z.strictObject({scope,name:environmentName,baseRevision:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)}).parse(raw);return this.mutate(async current=>{if(current.revision!==input.baseRevision)throw new HarnessError('ENVIRONMENT_CHANGED','Environment settings changed. Refresh before removing.');return{...current,revision:current.revision+1,entries:current.entries.filter(item=>item.scope!==input.scope||item.name!==input.name)};});}
 /** Host use only; never exposed by the Settings HTTP endpoint or plug-in RPC. */
 async resolve(projectId:string):Promise<Record<string,string>>{scope.parse('project:'+projectId);const next=this.queue.catch(()=>{}).then(async()=>{const current=await this.loadMigrated(),selected=new Map<string,EnvironmentDocument['entries'][number]>(),values:Record<string,string>={};for(const layer of ['device','project:'+projectId])for(const item of current.entries)if(item.scope===layer)selected.set(item.name,item);for(const item of selected.values())values[item.name]=item.secret?await this.unprotectStored(item.stored):item.stored;return values;});this.queue=next;return next;}
}
