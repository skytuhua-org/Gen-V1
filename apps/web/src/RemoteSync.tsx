import {useCallback,useEffect,useRef,useState} from 'react';
import {gitSyncResultSchema,type GitSyncResult,type GitSyncBlocker} from '../../../packages/contracts/workspace-sync.ts';
import {workspaceActionSummaryReceiptResponseSchema} from '../../../packages/contracts/workspace-action-outcomes.ts';
import {ApiError,getJson,postJson} from './api.ts';
import {toast} from '../../../packages/ui-shell/Toast';

const getSync=(url:string,signal?:AbortSignal)=>getJson<unknown>(url, signal).then(value=>{const parsed=gitSyncResultSchema.safeParse(value);if(!parsed.success)throw new Error('The Git sync response is invalid.');return parsed.data;});
const postAction=(url:string,body:unknown)=>postJson<unknown>(url,body).then(value=>{const parsed=workspaceActionSummaryReceiptResponseSchema.safeParse(value);if(!parsed.success)throw new Error('The Git sync action response is invalid.');return parsed.data;});

export const pullBlockedReason=(blockers:GitSyncBlocker[],overlapPath?:string)=>{
 if(blockers.includes('RUN_ACTIVE'))return 'Wait for the agent to finish before pulling.';
 if(blockers.includes('NO_UPSTREAM'))return 'This branch is not on origin yet.';
 if(blockers.includes('UP_TO_DATE'))return 'Already up to date.';
 if(blockers.includes('AHEAD_ONLY'))return 'Nothing to pull. Your branch is ahead.';
 if(blockers.includes('DIVERGED'))return 'Diverged. Ask the agent or rebase.';
 if(blockers.includes('DIRTY_OVERLAP'))return `Commit or discard changes to ${overlapPath??'overlapping files'} first; the pull changes them.`;
 if(blockers.includes('DETACHED'))return 'Checkout a branch before pulling.';
 if(blockers.includes('NO_REMOTE'))return 'No GitHub remote.';
 if(blockers.includes('READ_ONLY'))return 'This working copy is read-only.';
 return 'Pull is not available for this working copy.';
};

export function useGitSync({base,query,active,tick=0,onChanged}:{base:string;query:URLSearchParams;active:boolean;tick?:number;onChanged?:()=>void|Promise<void>}){
 const[sync,setSync]=useState<GitSyncResult|null>(null);
 const[busy,setBusy]=useState<'fetch'|'pull'|null>(null);
 const[error,setError]=useState('');
 const[errorCode,setErrorCode]=useState('');
 const mounted=useRef(true),generation=useRef(0);
 const queryKey=query.toString(),threadId=query.get('threadId');
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;generation.current++;};},[]);

 const readSync=useCallback(async()=>{
  const captured=++generation.current;
  try{
   const next=await getSync(base+'/git/sync?'+queryKey);
   if(mounted.current&&captured===generation.current)setSync(next);
  }catch{/* Keep the last good read; the chip is advisory. */}
 },[base,queryKey]);
 const load=useCallback(()=>{setError('');setErrorCode('');return readSync();},[readSync]);
 useEffect(()=>{if(active)void load();},[active,load,tick]);

 const action=useCallback(async(type:'fetch'|'pull')=>{
  if(!sync||busy)return;
  setBusy(type);setError('');setErrorCode('');
  try{
   const id=crypto.randomUUID(),receipt=await postAction(base+'/actions',{id,type,payload:{revision:sync.revision,expectedHead:sync.head},...(threadId?{threadId}:{})});
   if(receipt.commandId!==id||receipt.result.operation!==type||receipt.result.state!=='confirmed')throw new Error('The Git sync action response is invalid.');
   const next=await getSync(base+'/git/sync?'+queryKey).catch(()=>null);
   if(!mounted.current)return;
   if(next)setSync(next);
   const short=next?.upstream?.short??sync.upstream?.short??'origin';
   if(type==='fetch')toast(next?.behind?`Fetched origin. ${next.behind} new commit${next.behind===1?'':'s'} on ${short}.`:'Fetched origin. No new commits.',{tone:'success'});
   else{toast(`Pulled ${sync.behind??''} commits from ${short}.`,{tone:'success'});}
   await onChanged?.();
  }catch(cause){
   if(!mounted.current)return;
   const code=cause instanceof ApiError?cause.code:'';
   setErrorCode(code);
   if(code==='PULL_BLOCKED'){
    const blockers=(cause instanceof ApiError&&Array.isArray((cause.details as {blockers?:string[]})?.blockers)?(cause.details as {blockers:string[]}).blockers:[]) as GitSyncBlocker[];
    setError(pullBlockedReason(blockers));
   }else if(code==='GITHUB_AUTH_REQUIRED')setError('Sign in to GitHub to fetch from this repository.');
   else if(code==='FETCH_TIMEOUT')setError('Fetch timed out. Check your connection and try again.');
   else if(code==='REVISION_CHANGED')setError('Your working copy changed. Refresh, then pull again.');
   else if(code==='ACTION_UNCERTAIN')setError('We could not confirm the pull finished. Check the branch, then Refresh.');
   else setError(cause instanceof Error?cause.message:'The sync action could not complete.');
   void readSync();
  }finally{if(mounted.current)setBusy(null);}
 },[sync,busy,base,queryKey,threadId,onChanged,readSync]);

 return {sync,busy,error,errorCode,load,action};
}
