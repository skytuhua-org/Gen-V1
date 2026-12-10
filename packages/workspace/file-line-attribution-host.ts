import {lstat,realpath} from 'node:fs/promises';
import {join,relative,resolve,sep} from 'node:path';
import {HarnessError} from '../contracts/index.ts';
import {LINE_ATTRIBUTION_LIMITS,lineAttributionIsoUtc,lineAttributionLines,sanitizeCommitText,type LineAttributionPreview,type LineAttributionRequest,type LineAttributionResult} from '../contracts/file-line-attribution.ts';
import {inside} from '../core/security.ts';
import {readBoundFile,withPathGuard} from '../core/file-access.ts';
import type {Store} from '../storage/store.ts';
import {nativeGit,nativeGitBytes} from './git-storage.ts';
import {mintLineAttributionProof,mintLineAttributionSecret,parseLinePorcelain,parseLsTreeEntry,verifyLineAttributionProof,type LineAttributionProofInput} from './file-line-attribution.ts';
import {hash} from './review-evidence.ts';
import {storedWorkspaceBinding,storedWorkspaceCustodyThread,storedWorkspaceProjectRoot} from './workspace-custody-state.ts';
import type {WorkspaceBinding} from './tools.ts';

export interface LineAttributionDependencies {
 binding:(projectId:string,threadId:string|undefined)=>Promise<{path:string;workspace?:WorkspaceBinding}>;
 exclusive:<T>(key:string,action:()=>Promise<T>)=>Promise<T>;
 withGitOperation:<T>(projectId:string,threadId:string|undefined,write:boolean,action:(metadata:string,path:string,signal:AbortSignal,managed:boolean,owner?:string)=>Promise<T>,requestSignal?:AbortSignal)=>Promise<T>;
 gitExecutable:()=>string;
 gitSegment:(value:string)=>boolean;
 parsePath:(value:string)=>string;
}

/** Line-attribution proof, guarded-read, cancellation and read-only Git blame
 * custody. ProjectTools retains admission and private Git-family authority; this
 * host owns the proof lifecycle and exact stale-content fences. */
export class LineAttributionHost{
 private readonly attributionSecret=mintLineAttributionSecret();
 private readonly attributionBusy=new Set<string>();
 constructor(private readonly store:Store,private readonly dependencies:LineAttributionDependencies){}
 /** Preview metadata: text shape only. The proof binds the guarded read's identity and bytes. */
 attributionPreview(projectId:string,threadId:string|undefined,relativePath:string,entry:{dev:string;ino:string;size:number}|undefined,data:Buffer):LineAttributionPreview{
  const lines=lineAttributionLines(data);if(lines.kind==='ineligible')return{kind:'unavailable',reason:lines.reason};
  if(!entry)return{kind:'unavailable',reason:'unavailable'};
  const canonical=relativePath.split(sep).join('/'),root=storedWorkspaceProjectRoot(this.store,projectId),workspace=threadId?storedWorkspaceCustodyThread(this.store,threadId)?.workspaceId:undefined,binding=workspace?storedWorkspaceBinding(this.store,workspace):undefined;
  const identity=binding?.identity??root?.identity;if(!identity)return{kind:'unavailable',reason:'unavailable'};
  const previewProof=mintLineAttributionProof(this.attributionSecret,{projectId,threadId:threadId??null,workspaceId:binding?.id??null,rootDev:identity.dev,rootIno:identity.ino,fileDev:entry.dev,fileIno:entry.ino,fileSize:entry.size,path:canonical,previewSha256:hash(data)});
  return{kind:'eligible',previewProof,lineCount:lines.lineCount};
 }
 private async guardedSourceRead(target:string,signal:AbortSignal){
  return withPathGuard([{path:target,leaf:true,readOnly:true}],signal,async manifest=>{
   const entry=manifest.find(item=>item.path===target);if(!entry)throw new HarnessError('CAPABILITY_DENIED','The source file is unavailable.');
   return{entry,data:await readBoundFile(target,1024*1024,{dev:entry.dev,ino:entry.ino,size:entry.size})};
  });
 }
 /** Stop waiting at the deadline, but retain admission until queued or running work has cleaned up. */
 async fileLineAttribution(projectId:string,input:LineAttributionRequest,requestSignal?:AbortSignal):Promise<LineAttributionResult>{
  const cancelled=()=>new HarnessError('CANCELLED','Line attribution was cancelled.');
  if(requestSignal?.aborted)throw cancelled();
  if(this.attributionBusy.has(projectId))return{kind:'unavailable',reason:'busy'};
  this.attributionBusy.add(projectId);
  const budget=new AbortController();
  const interrupted=new Promise<never>((_,reject)=>{
   budget.signal.addEventListener('abort',()=>reject(budget.signal.reason),{once:true});
  });
  const deadline=performance.now()+LINE_ATTRIBUTION_LIMITS.requestMs;
  let expired=false;
  const cancel=()=>{
   if(budget.signal.aborted)return;
   const error=cancelled();
   budget.abort(error);
  };
  const expire=()=>{expired=true;cancel();};
  const assertCurrent=()=>{
   if(!budget.signal.aborted&&performance.now()>=deadline)expire();
   budget.signal.throwIfAborted();
  };
  const timer=setTimeout(expire,LINE_ATTRIBUTION_LIMITS.requestMs);
  timer.unref();
  requestSignal?.addEventListener('abort',cancel,{once:true});
  const work=this.readLineAttribution(projectId,input,budget.signal,assertCurrent)
   .finally(()=>this.attributionBusy.delete(projectId));
  try{return await Promise.race([work,interrupted]);}
  catch(error){if(expired)return{kind:'unavailable',reason:'timeout'};throw error;}
  finally{clearTimeout(timer);requestSignal?.removeEventListener('abort',cancel);}
 }
 private async readLineAttribution(projectId:string,input:LineAttributionRequest,signal:AbortSignal,assertCurrent:()=>void):Promise<LineAttributionResult>{
   const runExclusive=<T>(run:()=>Promise<T>)=>{
    assertCurrent();
    return this.dependencies.exclusive(projectId,()=>{assertCurrent();return run();});
   };
   assertCurrent();
   const bound=await this.dependencies.binding(projectId,input.threadId);
   assertCurrent();
   const worktree=resolve(bound.path),target=resolve(worktree,this.dependencies.parsePath(input.path));
   const prefix=worktree.endsWith(sep)?worktree:worktree+sep;
   if(target===worktree||!target.startsWith(prefix)||this.dependencies.gitSegment(input.path))throw new HarnessError('CAPABILITY_DENIED','Choose a source file inside this worktree.');
   const resolved=await realpath(target);
   if(!inside(bound.path,resolved)||this.dependencies.gitSegment(relative(bound.path,resolved)))throw new HarnessError('CAPABILITY_DENIED','Choose a source file inside this worktree.');
   assertCurrent();
   const canonical=relative(bound.path,resolved).split(sep).join('/'),source=await this.guardedSourceRead(target,signal),sourceSha=hash(source.data);
   assertCurrent();
   if(sourceSha!==input.previewSha256)return{kind:'unavailable',reason:'stale'};
   const root=storedWorkspaceProjectRoot(this.store,projectId),rootIdentity=bound.workspace?.identity??root?.identity;
   if(!rootIdentity)throw new HarnessError('CAPABILITY_DENIED','Project identity is unavailable.');
   const tuple:LineAttributionProofInput={projectId,threadId:input.threadId??null,workspaceId:bound.workspace?.id??null,rootDev:rootIdentity.dev,rootIno:rootIdentity.ino,fileDev:source.entry.dev,fileIno:source.entry.ino,fileSize:source.data.length,path:canonical,previewSha256:sourceSha};
   if(!verifyLineAttributionProof(this.attributionSecret,input.previewProof,tuple))return{kind:'unavailable',reason:'stale'};
   // A plain-folder source can still be shallow; the copied view would not carry it.
   if(!bound.workspace){
    const shallow=await withPathGuard([{path:join(bound.path,'.git'),leaf:false}],signal,async()=>{try{await lstat(join(bound.path,'.git','shallow'));return true;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}});
    if(shallow)return{kind:'unavailable',reason:'history_unavailable'};
   }
   let outcome:{value:LineAttributionResult;pin:string;managed:boolean};
   try{
    outcome=await runExclusive(()=>this.dependencies.withGitOperation(projectId,input.threadId,false,(metadata,path,sig,managed)=>this.attributeInGit(metadata,path,sig,managed,input,source.data,canonical),signal));
   }catch(error){
    if(error instanceof HarnessError){
     if(error.code==='CANCELLED')throw error;
     const details=(error.details as {timedOut?:boolean}|undefined);if(error.code==='GIT_ERROR'&&details?.timedOut)return{kind:'unavailable',reason:'timeout'};
     if(error.code==='RESOURCE_LIMIT')return{kind:'unavailable',reason:'preview_limit'};
     if(error.code==='GIT_ERROR')return{kind:'unavailable',reason:'unavailable'};
    }
    throw error;
   }
   assertCurrent();
   if(outcome.value.kind!=='attributed')return outcome.value;
   // Post-read fence: binding, guarded source identity/bytes, proof and pinned HEAD
   // must all still match before the result is accepted.
   const fence=await this.dependencies.binding(projectId,input.threadId);
   assertCurrent();
   if(fence.path!==bound.path||fence.workspace?.id!==bound.workspace?.id)return{kind:'unavailable',reason:'stale'};
   const re=await this.guardedSourceRead(target,signal);
   if(re.entry.dev!==source.entry.dev||re.entry.ino!==source.entry.ino||re.entry.size!==source.entry.size||!re.data.equals(source.data))return{kind:'unavailable',reason:'stale'};
   if(!verifyLineAttributionProof(this.attributionSecret,input.previewProof,tuple))return{kind:'unavailable',reason:'stale'};
   if(!outcome.managed){
    const head=await runExclusive(()=>this.dependencies.withGitOperation(projectId,input.threadId,false,async(metadata,path,sig)=>(await nativeGit(this.dependencies.gitExecutable(),metadata,path,['rev-parse','HEAD'],sig)).trim(),signal));
    if(head!==outcome.pin)return{kind:'unavailable',reason:'stale'};
   }
   assertCurrent();
   return outcome.value;
 }
 private async attributeInGit(metadata:string,path:string,signal:AbortSignal,managed:boolean,input:LineAttributionRequest,sourceBytes:Buffer,canonical:string):Promise<{value:LineAttributionResult;pin:string;managed:boolean}>{
  const git=(args:string[])=>nativeGit(this.dependencies.gitExecutable(),metadata,path,args,signal);
  const pin=(await git(['rev-parse','--verify','HEAD^{commit}'])).trim();
  if(!/^[0-9a-f]{40}$/.test(pin))return{value:{kind:'unavailable',reason:'history_unavailable'},pin,managed};
  if(managed&&(await git(['rev-parse','--is-shallow-repository'])).trim()==='true')return{value:{kind:'unavailable',reason:'history_unavailable'},pin,managed};
  const entry=parseLsTreeEntry(await git(['--literal-pathspecs','ls-tree','-z','--full-tree',pin,'--',canonical]),canonical);
  if(!entry)return{value:{kind:'unavailable',reason:'untracked'},pin,managed};
  const size=Number((await git(['cat-file','-s',entry.oid])).trim());
  if(!Number.isSafeInteger(size))return{value:{kind:'unavailable',reason:'unavailable'},pin,managed};
  if(size===0)return{value:{kind:'unavailable',reason:'empty'},pin,managed};
  if(size>LINE_ATTRIBUTION_LIMITS.previewBytes)return{value:{kind:'unavailable',reason:'preview_limit'},pin,managed};
  let blob:Buffer;try{blob=await nativeGitBytes(this.dependencies.gitExecutable(),metadata,path,['cat-file','blob',entry.oid],signal,{},LINE_ATTRIBUTION_LIMITS.previewBytes+1);}catch(error){if(error instanceof HarnessError&&error.code==='RESOURCE_LIMIT')return{value:{kind:'unavailable',reason:'preview_limit'},pin,managed};throw error;}
  if(!blob.equals(sourceBytes))return{value:{kind:'unavailable',reason:'changed'},pin,managed};
  const lines=lineAttributionLines(blob);
  if(lines.kind==='ineligible')return{value:{kind:'unavailable',reason:lines.reason},pin,managed};
  if(input.line>lines.lineCount)return{value:{kind:'unavailable',reason:'line_unavailable'},pin,managed};
  // Protocols are hard-disabled for this read; blame stays local and read-only.
  const porcelain=await nativeGit(this.dependencies.gitExecutable(),metadata,path,['--literal-pathspecs','blame','--root','--line-porcelain','--encoding=UTF-8','--no-textconv','--ignore-revs-file','','-L',`${input.line},${input.line}`,pin,'--',canonical],signal,{GIT_PROTOCOL_FROM_USER:'0'},undefined,LINE_ATTRIBUTION_LIMITS.porcelainBytes);
  const parsed=parseLinePorcelain(porcelain,input.line);
  if(!parsed)return{value:{kind:'unavailable',reason:'line_unavailable'},pin,managed};
  const authorDateUtc=lineAttributionIsoUtc(parsed.authorTime);
  if(!authorDateUtc)return{value:{kind:'unavailable',reason:'unavailable'},pin,managed};
  if(managed&&(await git(['rev-parse','HEAD'])).trim()!==pin)return{value:{kind:'unavailable',reason:'stale'},pin,managed};
  return{value:{kind:'attributed',sha:parsed.sha,author:sanitizeCommitText(parsed.author,LINE_ATTRIBUTION_LIMITS.authorCodePoints,'Unknown author'),authorDateUtc,subject:sanitizeCommitText(parsed.subject,LINE_ATTRIBUTION_LIMITS.subjectCodePoints,'No commit subject')},pin,managed};
 }
}
