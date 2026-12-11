import {createHash} from 'node:crypto';
import {sha256Hex} from '../core/hash.ts';
import {lstat,open} from 'node:fs/promises';
import {resolve,sep} from 'node:path';
import {HarnessError} from '../contracts/index.ts';
import {withPathGuard} from '../core/file-access.ts';

export const hash=(data:string|Buffer)=>sha256Hex(data);

export type FileReviewIdentity={fingerprint:string}|{unavailable:string};
export interface GitFile{path:string;oldPath?:string;index:string;worktree:string;staged:boolean;untracked:boolean;binary:boolean;added:number|null;removed:number|null;review?:{staged?:FileReviewIdentity;unstaged?:FileReviewIdentity}}
async function untrackedDigestBytes(path:string,signal:AbortSignal,verifyStability=false){
 const stable=(a:{dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint},b:{dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint})=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
 const before=verifyStability?await lstat(path,{bigint:true}):undefined,file=await open(path,'r');
 try{const info=await file.stat({bigint:true});if((before&&!stable(before,info))||!info.isFile()||info.nlink!==1n)throw new HarnessError('CAPABILITY_DENIED','Changed paths must be ordinary files.');
  const digest=createHash('sha256'),size=Number(info.size),buffer=Buffer.alloc(Math.max(1,Math.min(1024*1024,size)));let offset=0,binary=false;
  while(offset<size){if(signal.aborted)throw new HarnessError('CANCELLED','Git review cancelled.');const part=await file.read(buffer,0,Math.min(buffer.length,size-offset),offset);if(!part.bytesRead)throw new HarnessError('CAPABILITY_DENIED','Changed file changed during review.');const bytes=buffer.subarray(0,part.bytesRead);digest.update(bytes);binary ||= bytes.includes(0);offset+=part.bytesRead;}
  if(before){const after=await lstat(path,{bigint:true}),ended=await file.stat({bigint:true});if(!stable(before,after)||!stable(info,ended))throw new HarnessError('CAPABILITY_DENIED','Changed file changed during review.');}
  return{hash:digest.digest('hex'),binary};
 }finally{await file.close();}
}
export type WorktreeDigestOutcome={result:[string,string]}|{error:unknown};
/** Validate and digest working-tree endpoints in shared guard batches. Errors stay per-file so one
 * unsupported or unstable row does not erase review identity for every other changed row. */
export async function worktreeDigests(root:string,names:string[],signal:AbortSignal):Promise<WorktreeDigestOutcome[]>{
 const base=resolve(root),outcomes:(WorktreeDigestOutcome|undefined)[]=new Array(names.length),pending:{index:number;target:string;mode:string}[]=[];
 for(let i=0;i<names.length;i++)try{
  if(signal.aborted)throw new HarnessError('CANCELLED','Git review cancelled.');
  const target=resolve(base,names[i]);
  if(target!==base&&!target.startsWith(base+sep))throw new HarnessError('UNSUPPORTED_PATH','This entry type cannot be marked viewed.');
  const info=await lstat(target);
  if(info.isSymbolicLink())throw new HarnessError('UNSUPPORTED_PATH','Symlinked entries cannot be marked viewed.');
  if(!info.isFile())throw new HarnessError('UNSUPPORTED_PATH','This entry type cannot be marked viewed.');
  pending.push({index:i,target,mode:info.mode&0o111?'100755':'100644'});
 }catch(error){if(error instanceof HarnessError&&error.code==='CANCELLED')throw error;outcomes[i]={error};}
 // Size the exact serialized acquire request. Broker framing is UTF-8 bytes, so
 // string length is not a safe proxy for multibyte or escaped paths.
 const acquireBaseBytes=Buffer.byteLength('{"command":"acquire","id":"00000000-0000-4000-8000-000000000000","paths":[]}\n','utf8'),guardEntryBytes=(target:string)=>Buffer.byteLength(JSON.stringify({path:target,leaf:true,readOnly:true}),'utf8');
 let offset=0;
 while(offset<pending.length){
  let bytes=acquireBaseBytes,end=offset;
  while(end<pending.length&&end-offset<256){
   const next=guardEntryBytes(pending[end].target)+(end>offset?1:0);
   if(end>offset&&bytes+next>48*1024)break;
   bytes+=next;end++;
  }
  const batch=pending.slice(offset,end);
  try{
   await withPathGuard(batch.map(({target})=>({path:target,leaf:true,readOnly:true})),signal,async()=>{
    let next=0;
    await Promise.all(Array.from({length:Math.min(16,batch.length)},async()=>{
     while(next<batch.length){
      const item=batch[next++];
      try{const data=await untrackedDigestBytes(item.target,signal,true);outcomes[item.index]={result:[item.mode,data.hash]};}
      catch(error){if(error instanceof HarnessError&&error.code==='CANCELLED')throw error;outcomes[item.index]={error};}
     }
    }));
   });
  }catch(error){
   if(error instanceof HarnessError&&error.code==='CANCELLED')throw error;
   for(const item of batch)if(!outcomes[item.index])outcomes[item.index]={error};
  }
  offset=end;
 }
 return Array.from({length:names.length},(_,i)=>outcomes[i]??{error:new HarnessError('CAPABILITY_DENIED','Changed file changed during review.')});
}
/** Mode + content digest for one working-tree endpoint. Batched status review uses worktreeDigests;
 * this remains for isolated callers and fallback behavior. */
async function worktreeDigest(root:string,name:string,signal:AbortSignal):Promise<[string,string]>{
 const[outcome]=await worktreeDigests(root,[name],signal);
 if('error'in outcome)throw outcome.error;
 return outcome.result;
}
const reviewFingerprint=(kind:'staged'|'unstaged',path:string,oldPath:string|undefined,base:[string,string]|undefined,result:[string,string]|undefined)=>'v1:'+hash(JSON.stringify(['gen-file-review:v1',kind,path,oldPath??'',base??'absent',result??'absent']));
export const lsEntries=(raw:string,shaIndex:number,stageIndex=-1)=>{const map=new Map<string,{mode:string;sha:string;stage:number}>();for(const row of raw.split('\0')){if(!row)continue;const cut=row.indexOf('\t');if(cut<0)continue;const meta=row.slice(0,cut).split(' ');map.set(row.slice(cut+1),{mode:meta[0]!,sha:meta[shaIndex]!,stage:stageIndex<0?0:Number(meta[stageIndex]??0)});}return map;};
export interface ReviewSnapshotParts{trackedStatus:string;diff:string;stagedDiff:string;index:string}
/** Porcelain for tracked rows only. Review fingerprints for tracked endpoints do not depend
 * on untracked files, so untracked-only churn must not invalidate every tracked identity. */
export function trackedStatusPorcelain(raw:string):string{
 const entries=raw.split('\0'),out=[entries[0]??''];
 for(let i=1;i<entries.length;i++){
  const entry=entries[i];if(!entry)continue;
  const index=entry[0]??'',worktree=entry[1]??'';
  if(index==='?')continue;
  out.push(entry);
  if(/[RC]/.test(index+worktree))out.push(entries[++i]??'');
 }
 return out.join('\0');
}
export const reviewSnapshotDrift=(before:ReviewSnapshotParts,after:ReviewSnapshotParts)=>before.trackedStatus!==after.trackedStatus||before.diff!==after.diff||before.stagedDiff!==after.stagedDiff||before.index!==after.index;
export const unmerged=(file:GitFile)=>file.index==='U'||file.worktree==='U'||(file.index==='A'&&file.worktree==='A')||(file.index==='D'&&file.worktree==='D');
const reviewReason=(error:unknown)=>error instanceof HarnessError?error.message:'Review identity is unavailable.';
// Digest each untracked path under as few guard acquisitions as the broker
// allows: at most 256 paths and ~48 KiB of JSON per acquire — a request over
// the broker's 64 KiB line limit makes it exit mid-session. Order and error
// propagation match the previous per-file loop.
export async function untrackedDigests(paths:string[],signal:AbortSignal,verifyStability=false){
 const results:{hash:string,binary:boolean}[]=[];
 let i=0;
 while(i<paths.length){
  let bytes=0,j=i;
  while(j<paths.length&&j-i<256){
   const next=paths[j].length+64;
   if(j>i&&bytes+next>48*1024)break;
   bytes+=next;j++;
  }
  const batch=paths.slice(i,j);
  await withPathGuard(batch.map(path=>({path,leaf:true,readOnly:true})),signal,async()=>{
   for(const path of batch)results.push(await untrackedDigestBytes(path,signal,verifyStability));
  });
  i=j;
 }
 return results;
}
export async function fileReview(file:GitFile,index:Map<string,{mode:string;sha:string;stage:number}>,headIndex:Map<string,{mode:string;sha:string;stage:number}>,root:string,signal:AbortSignal,worktreeOutcome?:WorktreeDigestOutcome):Promise<{staged?:FileReviewIdentity;unstaged?:FileReviewIdentity}>{
 if(signal.aborted)throw new HarnessError('CANCELLED','Git review cancelled.');
 const review:{staged?:FileReviewIdentity;unstaged?:FileReviewIdentity}={};
 const conflict=unmerged(file);
 const blob=(entry:{mode:string;sha:string;stage:number}|undefined):[string,string]|undefined=>entry&&entry.stage===0&&entry.mode!=='160000'?[entry.mode,entry.sha]:undefined;
 if(file.index!==' '&&file.index!=='?'){
  if(conflict)review.staged={unavailable:'Unmerged changes cannot be marked viewed.'};
  else{
   const head=headIndex.get(file.oldPath??file.path),indexed=index.get(file.path);
   if(head?.mode==='160000'||indexed?.mode==='160000')review.staged={unavailable:'Submodule entries cannot be marked viewed.'};
   else review.staged={fingerprint:reviewFingerprint('staged',file.path,file.oldPath,blob(head),indexed&&indexed.stage===0?blob(indexed):undefined)};
  }
 }
 if(file.worktree!==' '&&file.worktree!=='?'){
  if(conflict)review.unstaged={unavailable:'Unmerged changes cannot be marked viewed.'};
  else{
   const indexed=index.get(file.path);
   if(!indexed||indexed.stage!==0)review.unstaged={unavailable:'Index entry is unavailable.'};
   else if(indexed.mode==='160000')review.unstaged={unavailable:'Submodule entries cannot be marked viewed.'};
   else{
    let result:[string,string]|undefined;
    if(file.worktree!=='D'){try{
     if(worktreeOutcome){
      if('error'in worktreeOutcome)throw worktreeOutcome.error;
      result=worktreeOutcome.result;
     }else result=await worktreeDigest(root,file.path,signal);
    }catch(error){if(error instanceof HarnessError&&error.code==='CANCELLED')throw error;review.unstaged={unavailable:reviewReason(error)};}}
    if(!review.unstaged)review.unstaged={fingerprint:reviewFingerprint('unstaged',file.path,undefined,blob(indexed),result)};
   }
  }
 }
 return review;
}
