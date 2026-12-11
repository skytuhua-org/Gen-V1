import {randomUUID} from 'node:crypto';
import {mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {sha256Hex as digest} from './hashing.ts';

export const NATIVE_DOWNLOAD_TIMEOUT_MS=120_000;
export const NATIVE_DOWNLOAD_MAX_BYTES=128*1024*1024;
export const NATIVE_PROCESS_TIMEOUT_MS=120_000;

export async function downloadPinnedBytes(url:string,sha256:string,timeoutMs=NATIVE_DOWNLOAD_TIMEOUT_MS,maxBytes=NATIVE_DOWNLOAD_MAX_BYTES):Promise<Buffer>{
 const controller=new AbortController();
 let timer:NodeJS.Timeout|undefined;
 const timeout=new Promise<never>((_resolve,reject)=>{
  timer=setTimeout(()=>{
   controller.abort();
   reject(Error('Pinned native build input download timed out.'));
  },timeoutMs);
 });
 const download=(async()=>{
  const response=await fetch(url,{signal:controller.signal});
  if(!response.ok)throw Error('Pinned native build input is unavailable.');
  const declared=Number(response.headers.get('content-length'));
  if(Number.isFinite(declared)&&declared>maxBytes)throw Error('Pinned native build input exceeds the bounded download size.');
  if(!response.body)throw Error('Pinned native build input has no response body.');
  const chunks:Buffer[]=[];let total=0;
  for await(const chunk of response.body as unknown as AsyncIterable<Uint8Array>){
   total+=chunk.byteLength;
   if(total>maxBytes)throw Error('Pinned native build input exceeds the bounded download size.');
   chunks.push(Buffer.from(chunk));
  }
  const bytes=Buffer.concat(chunks,total);
  if(digest(bytes)!==sha256)throw Error('Pinned native build input checksum mismatch.');
  return bytes;
 })();
 try{return await Promise.race([download,timeout]);}
 finally{if(timer)clearTimeout(timer);}
}

/** Replaces a cache/build target only after the caller has validated the exact
 * replacement bytes. The target is never partially written; a crash can leave
 * the target absent (which fails closed) but never a truncated trusted file. */
export async function replaceValidatedFile(target:string,bytes:Uint8Array):Promise<void>{
 await mkdir(dirname(target),{recursive:true});
 const temporary=join(dirname(target),basename(target)+'.'+randomUUID()+'.tmp');
 try{
  await writeFile(temporary,bytes,{flag:'wx'});
  await rm(target,{force:true});
  await rename(temporary,target);
 }finally{await rm(temporary,{force:true});}
}

export async function cachePinnedInput(target:string,url:string,sha256:string):Promise<Buffer>{
 let bytes:Buffer|undefined;
 try{bytes=await readFile(target);}catch{/* Download only pinned public build inputs. */}
 if(bytes&&digest(bytes)===sha256)return bytes;
 bytes=await downloadPinnedBytes(url,sha256);
 await replaceValidatedFile(target,bytes);
 return bytes;
}

export function runNativeProcess(file:string,args:string[],cwd:string,env:NodeJS.ProcessEnv,failureMessage:string,timeoutMs=NATIVE_PROCESS_TIMEOUT_MS):void{
 const result=spawnSync(file,args,{cwd,env,windowsHide:true,windowsVerbatimArguments:/[\\/]cmd\.exe$/i.test(file),stdio:'inherit',timeout:timeoutMs});
 if(result.error||result.status!==0||result.signal)throw Error(failureMessage+(result.error?': '+result.error.message:''));
}
