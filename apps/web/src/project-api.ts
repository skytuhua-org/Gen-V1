import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ApiError,authenticated,csrfToken,read} from './api.ts';
import type {ProjectContext,ProjectScriptSuggestions} from '../../../packages/contracts/workspace.ts';

export async function loadScriptSuggestions(projectId:string,threadId?:string,signal?:AbortSignal):Promise<ProjectScriptSuggestions>{
 return authenticated(()=>fetch(`/api/projects/${encodeURIComponent(projectId)}/script-suggestions${threadId?'?threadId='+encodeURIComponent(threadId):''}`,{credentials:'same-origin',cache:'no-store',signal})).then(read<ProjectScriptSuggestions>);
}


type ProjectContextRead={promise:Promise<ProjectContext>;controller:AbortController;waiting:number};
const projectContextReads=new Map<string,ProjectContextRead>();
function loadProjectContext(projectId:string,threadId:string|undefined,signal:AbortSignal):Promise<ProjectContext>{
 const query=threadId?'?threadId='+encodeURIComponent(threadId):'',key=projectId+'|'+threadId+'';
 let entry=projectContextReads.get(key);
 if(!entry){
  const controller=new AbortController();
  const promise=authenticated(()=>fetch(`/api/projects/${encodeURIComponent(projectId)}/context${query}`,{credentials:'same-origin',cache:'no-store',signal:controller.signal})).then(read<ProjectContext>);
  entry={promise,controller,waiting:0};projectContextReads.set(key,entry);
  const cleanup=()=>{if(projectContextReads.get(key)===entry)projectContextReads.delete(key);};
  promise.then(cleanup,cleanup);
 }
 const current=entry;current.waiting++;let released=false;
 const release=()=>{if(released)return;released=true;current.waiting--;if(current.waiting===0&&projectContextReads.get(key)===current)current.controller.abort();};
 return new Promise<ProjectContext>((resolve,reject)=>{
  const aborted=()=>{release();reject(new DOMException('The read was aborted.','AbortError'));};
  if(signal.aborted){aborted();return;}
  const onAbort=()=>aborted();signal.addEventListener('abort',onAbort,{once:true});
  current.promise.then(value=>{signal.removeEventListener('abort',onAbort);release();if(signal.aborted)reject(new DOMException('The read was aborted.','AbortError'));else resolve(value);},cause=>{signal.removeEventListener('abort',onAbort);release();reject(cause);});
 });
}

function isProjectContext(value:unknown):value is ProjectContext{
 if(!value||typeof value!=='object')return false;
 const next=value as Record<string,unknown>,project=next.project as Record<string,unknown>|undefined,capabilities=next.capabilities as Record<string,unknown>|undefined,changes=next.changes as Record<string,unknown>|undefined,editor=next.editor as Record<string,unknown>|undefined;
 const stringOrNull=(field:unknown)=>typeof field==='string'||field===null,countOrNull=(field:unknown)=>typeof field==='number'||field===null;
 if(!project||typeof project!=='object'||typeof project.id!=='string'||typeof project.name!=='string')return false;
 if(typeof next.machineName!=='string'||!editor||typeof editor!=='object'||typeof editor.available!=='boolean'||typeof editor.label!=='string')return false;
 if(!stringOrNull(next.branch)||!stringOrNull(next.head))return false;
 if(!changes||typeof changes!=='object'||!countOrNull(changes.added)||!countOrNull(changes.removed)||!countOrNull(changes.files))return false;
 if(!capabilities||typeof capabilities!=='object'||typeof capabilities.git!=='boolean'||typeof capabilities.terminal!=='boolean'||typeof capabilities.pullRequests!=='boolean')return false;
 if(!Array.isArray(next.lineage)||!next.lineage.every(item=>item&&typeof item==='object'&&typeof(item as Record<string,unknown>).id==='string'&&typeof(item as Record<string,unknown>).title==='string'&&typeof(item as Record<string,unknown>).status==='string'))return false;
 if(!Array.isArray(next.scripts)||!next.scripts.every(item=>item&&typeof item==='object'&&typeof(item as Record<string,unknown>).id==='string'&&typeof(item as Record<string,unknown>).name==='string'&&typeof(item as Record<string,unknown>).command==='string'))return false;
 return true;
}

export function useProjectContext(projectId?:string,threadId?:string,workspaceId?:string,threadEpoch?:number){
 const owner=projectId?JSON.stringify([projectId,threadId,workspaceId]):'';
 const [state,setState]=useState<{owner:string;context:ProjectContext|null;loading:boolean;error:string}>({owner:'',context:null,loading:false,error:''}),generation=useRef(0);
 const pending=useRef<AbortController|null>(null);
 const activeLoad=useRef<(()=>Promise<void>)|null>(null);
 const load=useCallback(async()=>{
  const captured=++generation.current;pending.current?.abort();pending.current=null;if(!projectId){setState({owner,context:null,loading:false,error:''});return;}
  setState(previous=>({owner,context:previous.owner===owner?previous.context:null,loading:true,error:''}));
  for(let attempt=0;attempt<2;attempt++){
   const controller=new AbortController();pending.current=controller;
   try{const next=await loadProjectContext(projectId,threadId,controller.signal);if(captured!==generation.current)return;const malformed=!isProjectContext(next);setState({owner,context:malformed?null:next,loading:false,error:malformed?'The project context response was malformed.':''});return;}
   catch(reason){
    if(captured!==generation.current||controller.signal.aborted)return;
    if(attempt===0&&reason instanceof ApiError&&reason.code==='REVISION_CHANGED')continue;
    setState({owner,context:null,loading:false,error:reason instanceof ApiError&&reason.code==='PROJECT_NOT_CONNECTED'?'':reason instanceof Error?reason.message:'Project context could not be loaded.'});return;
   }
   finally{if(pending.current===controller)pending.current=null;}
  }
 },[projectId,threadId,owner]);
 useLayoutEffect(()=>{activeLoad.current=load;},[load]);
 useEffect(()=>{void load();return()=>{if(activeLoad.current===load)activeLoad.current=null;generation.current++;pending.current?.abort();pending.current=null;};},[load]);
 const action=useCallback(async(type:string,payload:Record<string,unknown>={})=>{
  if(!projectId)return undefined;
  if(type==='run-script'&&threadId&&!Number.isSafeInteger(threadEpoch)){
   throw new Error('Conversation changed. Reopen Project tools and run the script again.');
  }
  const intent=type==='run-script'?JSON.stringify({id:crypto.randomUUID(),type,payload:{...payload,...(threadId?{expectedThreadEpoch:threadEpoch}:{})},...(threadId?{threadId}:{})}):undefined;
  const response=await authenticated(()=>fetch(`/api/projects/${encodeURIComponent(projectId)}/actions`,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:intent??JSON.stringify({id:crypto.randomUUID(),type,payload,...(threadId?{threadId}:{})})})).then(read<unknown>);
  if(activeLoad.current===load)await load();
  return response;
 },[projectId,threadId,threadEpoch,load]);
 const refresh=useCallback(()=>{void load();},[load]);
 const current=state.owner===owner?state:{context:null,loading:Boolean(projectId),error:''};
 return{context:current.context,loading:current.loading,error:current.error,action,refresh};
}
