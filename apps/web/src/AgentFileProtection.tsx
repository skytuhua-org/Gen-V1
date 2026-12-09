import {useEffect,useRef,useState} from 'react';
import {Lock} from 'lucide-react';
import {Modal} from '../../../packages/ui-shell/Modal';
import {Select} from '../../../packages/ui-shell/Select';
import {authenticated,csrfToken,read} from './api';
import {checkedResponse} from './response-validation';
import {settingsOperation} from './settings-operations';
import {parseAgentFilePolicyRules,AGENT_FILE_POLICY_DEFAULTS,agentFilePolicyResponseSchema,agentFilePolicySaveResponseSchema,type AgentFilePolicyResponse} from '../../../packages/contracts/agent-file-policy.ts';
import './agent-file-protection.css';

type PolicyState = AgentFilePolicyResponse;
interface ScopeOption {id:string;label:string}

const messageOf=(error:unknown)=>error instanceof Error?error.message:'The request could not be completed.';
const loadPolicy=(scope:string,signal?:AbortSignal)=>authenticated(()=>fetch(`/api/agent-file-policy?scope=${encodeURIComponent(scope)}`,{credentials:'same-origin',cache:'no-store',...(signal?{signal}:{})})).then(read<unknown>).then(value=>checkedResponse(agentFilePolicyResponseSchema,value,'The agent file policy response is invalid.'));
const putPolicy=(scope:string,baseRevision:number,rulesText:string,signal?:AbortSignal)=>authenticated(()=>fetch('/api/agent-file-policy',{method:'PUT',credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify({scope,baseRevision,rulesText}),...(signal?{signal}:{})}));

type RequestSequence={current:number};
type RequestAbort={current:AbortController|null};
const nextRequest=(sequence:RequestSequence,abort:RequestAbort)=>{
  sequence.current+=1;
  abort.current?.abort();
  const controller=new AbortController();
  abort.current=controller;
  return {request:sequence.current,signal:controller.signal};
};

export function AgentFileProtection({projects,busy}:{projects:readonly ScopeOption[];busy:boolean}) {
  const scopes:ScopeOption[]=[{id:'global',label:'All local projects'},...projects];
  const [scope,setScope]=useState('global');
  const [policy,setPolicy]=useState<PolicyState>({revision:0,rules:[],explicit:false});
  const [globalRules,setGlobalRules]=useState<string[]>([]);
  const [draft,setDraft]=useState('');
  const [baseline,setBaseline]=useState('');
  const [errors,setErrors]=useState<{line:number;message:string}[]>([]);
  const [conflict,setConflict]=useState(false);
  const [status,setStatus]=useState('');
  const [pendingScope,setPendingScope]=useState<string|null>(null);
  const [working,setWorking]=useState(false);
  const field=useRef<HTMLTextAreaElement>(null);
  const requestSeq=useRef(0);
  const requestAbort=useRef<AbortController|null>(null);
  const mounted=useRef(true);
  const dirty=draft!==baseline;

  const apply=(target:string,next:PolicyState)=>{setScope(target);setPolicy(next);const text=next.rules.join('\n');setDraft(text);setBaseline(text);setErrors([]);setConflict(false);};
  const active=(request:number)=>mounted.current&&request===requestSeq.current;
  const open=async(target:string)=>{
    const {request,signal}=nextRequest(requestSeq,requestAbort);
    let next:PolicyState;
    try{next=await loadPolicy(target,signal);}catch(cause){if(active(request))throw cause;return false;}
    if(!active(request))return false;
    if(target==='global')setGlobalRules(next.rules);
    apply(target,next);
    return true;
  };
  const choose=(target:string)=>{if(dirty)setPendingScope(target);else void open(target).catch(cause=>setStatus(messageOf(cause)));};

  useEffect(()=>{
    mounted.current=true;
    return()=>{mounted.current=false;requestSeq.current+=1;requestAbort.current?.abort();};
  },[]);

  useEffect(()=>{
    void open('global').catch(cause=>setStatus(messageOf(cause)));
  },[]);

  const save=async(rulesText:string)=>{
    const {request,signal}=nextRequest(requestSeq,requestAbort),target=scope,baseRevision=policy.revision;
    setWorking(true);setStatus('');setConflict(false);
    try{
      const response=await settingsOperation(()=>putPolicy(target,baseRevision,rulesText,signal));
      if(!response.ok){
        const failure=await response.json().catch(()=>({})) as {error?:{code?:string;message?:string}};
        if(!active(request))return false;
        if(failure.error?.code==='AGENT_FILE_POLICY_CHANGED'){setConflict(true);setStatus('These rules were changed in another window. Review the latest version before saving.');return false;}
        throw new Error(failure.error?.message??'The rules could not be saved.');
      }
      const saved=checkedResponse(agentFilePolicySaveResponseSchema,await read<unknown>(response),'The agent file policy save response is invalid.');
      if(!active(request))return false;
      const rules=parseAgentFilePolicyRules(rulesText).rules;
      setPolicy({revision:saved.revision,rules,explicit:true});
      setBaseline(rulesText);setErrors([]);
      if(target==='global')setGlobalRules(rules);
      setStatus('Rules saved.');
      return true;
    }catch(cause){if(active(request))setStatus(messageOf(cause));return false;}
    finally{if(active(request))setWorking(false);}
  };
  const validDraft=()=>{
    const parsed=parseAgentFilePolicyRules(draft);
    if(parsed.errors.length){setErrors(parsed.errors);field.current?.focus();setStatus('Some rules need attention before saving.');return false;}
    return true;
  };
  const submit=()=>{if(validDraft())void save(draft);};
  const discard=()=>{setDraft(baseline);setErrors([]);setConflict(false);setStatus('');};
  const reload=()=>{setWorking(true);void open(scope).then(opened=>{if(opened)setStatus('Latest rules loaded.');}).catch(cause=>{if(mounted.current)setStatus(messageOf(cause));}).finally(()=>{if(mounted.current)setWorking(false);});};

  return <section className="settings-card afp" data-setting-id="agent-file-protection">
    <div className="afp-panel" key={scope}>
      <h2 className="afp-title"><Lock size={15} aria-hidden="true"/>Agent file protection</h2>
      <p>Deny rules keep matching files out of agent reads, listings, search and mentions.</p>
      <label className="field">Scope<Select aria-label="Rules scope" disabled={busy||working} value={scope} onValueChange={choose} options={scopes.map(({id,label})=>({value:id,label}))}/></label>
      {scope!=='global'&&<div className="afp-inherited"><h3>Inherited from all local projects</h3>{globalRules.length?<ul>{globalRules.map(rule=><li key={rule}><code>{rule}</code></li>)}</ul>:<p className="settings-empty">No default rules.</p>}</div>}
      <label className="field afp-editor">Deny rules (one pattern per line)<textarea ref={field} data-setting-id="agent-file-deny-rules" aria-describedby="afp-errors afp-hint" aria-invalid={errors.length>0} spellCheck={false} disabled={busy||working} value={draft} onChange={event=>setDraft(event.target.value)} placeholder={'.env\n.env.*\nsecrets/**\n*.pem'}/>
      </label>
      {errors.length>0&&<ul id="afp-errors" className="afp-errors" role="alert">{errors.map(error=><li key={error.line}>Line {error.line}: {error.message}</li>)}</ul>}
      <p id="afp-hint" className="afp-footer">Blocks supported file tools, project search, and file references. It doesn't sandbox terminals or remove content already shared.</p>
      {conflict&&<p role="alert" className="afp-conflict">Save blocked by a newer revision.</p>}
      <div className="settings-inline-controls">
        {conflict?<button type="button" className="secondary" disabled={working} onClick={reload}>Reload</button>:<>
          <button type="button" className="primary" data-setting-id="agent-file-save-rules" disabled={busy||working||!dirty} onClick={submit}>Save rules</button>
          <button type="button" className="secondary" disabled={busy||working||!dirty} onClick={discard}>Discard changes</button>
          {scope==='global'&&<button type="button" className="quiet" disabled={busy||working} onClick={()=>{const text=AGENT_FILE_POLICY_DEFAULTS.join('\n');setDraft(text);void save(text);}}>Reset defaults</button>}
        </>}
      </div>
      <p role="status" aria-live="polite" className="afp-status">{status}</p>
    </div>
    {pendingScope&&<Modal open title="Unsaved rule changes" onClose={()=>setPendingScope(null)} className="dialog">
      <p>Save or discard the current rules before switching scope.</p>
      <footer className="dialog-actions">
        <button type="button" className="quiet" onClick={()=>setPendingScope(null)}>Cancel</button>
        <button type="button" className="secondary" onClick={()=>{const target=pendingScope;setPendingScope(null);discard();void open(target).catch(cause=>setStatus(messageOf(cause)));}}>Discard changes</button>
        <button type="button" className="primary" onClick={()=>{if(!validDraft())return;const target=pendingScope;setPendingScope(null);void save(draft).then(saved=>{if(saved)return open(target);}).catch(()=>undefined);}}>Save rules</button>
      </footer>
    </Modal>}
  </section>;
}
