import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {Check,Eye,EyeOff,LockKeyhole,LoaderCircle,Trash2} from 'lucide-react';
import {EVERYDAY_SCHEMAS,type CredentialEntryProps} from '../../../packages/ui-catalog/everyday';
import {ApiError,getCredentialSlot,saveCredentialSlot,removeCredentialSlot,type CredentialMetadata} from './api';
import {useSecureArtifact} from './secure-artifact-context';
import {animateTask} from './task-motion';
import './credential-entry.css';

const activityLabels = {
  checking: 'Checking private token…',
  saving: 'Saving token…',
  removing: 'Removing token…',
};

export function CredentialEntry(props:CredentialEntryProps){
  const declaration=EVERYDAY_SCHEMAS.CredentialEntry.parse(props),scope=useSecureArtifact(),id=useId(),field=useRef<HTMLInputElement>(null);
  const [metadata,setMetadata]=useState<CredentialMetadata|null>(null),[activity,setActivity]=useState<keyof typeof activityLabels | null>(null),[error,setError]=useState(''),[hasInput,setHasInput]=useState(false),[revealed,setRevealed]=useState(false),[replacing,setReplacing]=useState(false);
  const sequence=useRef(0),current=useRef(scope),status=useRef<HTMLDivElement>(null);
  const present=metadata?.present,previousPresence=useRef<boolean | undefined>(undefined);
  const followReceipt=useRef<HTMLButtonElement>(null),controlGroup=useRef<HTMLDivElement>(null),returnFocus=useRef<'field' | 'receipt' | null>(null);
  const receiptMode=declaration.presentation==='receipt',showReceipt=receiptMode&&present===true&&!replacing;
  const busy=activity!==null, saving=receiptMode&&activity==='saving', removing=receiptMode&&activity==='removing';
  const lifetimeId=`${id}-lifetime`;
  const identity=JSON.stringify([scope?.artifactId,scope?.threadId,declaration.slotKey,declaration.service,declaration.label,declaration.purpose]);
  const active=useRef(identity);
  useLayoutEffect(()=>{
    if(active.current!==identity||current.current?.active!==scope?.active||current.current?.revision!==scope?.revision){
      sequence.current++;
      returnFocus.current=null;
      setError('');
    }
    current.current=scope;
    active.current=identity;
  });
  useLayoutEffect(()=>{const input=field.current;if(input)input.value='';setHasInput(false);setRevealed(false);setReplacing(false);returnFocus.current=null;return()=>{if(input)input.value='';};},[identity,scope?.active,receiptMode]);
  const refresh=async()=>{
    if(!scope||scope.active===false)return;const generation=++sequence.current;setActivity('checking');
    try{const next=await getCredentialSlot(scope,declaration.slotKey);if(sequence.current===generation){setMetadata(next);setError('');}}
    catch{if(sequence.current===generation){setMetadata(null);setError('This private token request is unavailable. Refresh the task and try again.');}}
    finally{if(sequence.current===generation)setActivity(null);}
  };
  useEffect(()=>{setMetadata(null);setActivity(null);void refresh();return()=>{sequence.current++;};},[identity,scope?.revision,scope?.active]);
  useEffect(()=>{const visible=()=>{if(document.visibilityState==='visible')void refresh();};document.addEventListener('visibilitychange',visible);return()=>document.removeEventListener('visibilitychange',visible);},[identity,scope?.revision,scope?.active]);
  useEffect(()=>{if(!metadata?.expiresAt)return;const timer=setTimeout(()=>void refresh(),Math.max(0,Math.min(2147483647,metadata.expiresAt-Date.now()+30)));return()=>clearTimeout(timer);},[metadata?.expiresAt,identity,scope?.revision,scope?.active]);
  useEffect(()=>{
    const previous=previousPresence.current;
    previousPresence.current=present;
    if(previous===undefined||present===undefined||previous===present)return;
    const motion=animateTask(status.current,[{opacity:.45},{opacity:1}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
    return ()=>motion?.cancel();
  },[present]);
  useLayoutEffect(()=>{
    if(replacing)field.current?.focus({preventScroll:true});
    if(showReceipt){
      if(field.current)field.current.value='';
      setHasInput(false);setRevealed(false);
    }
  },[replacing,showReceipt]);
  useLayoutEffect(()=>{
    if(busy)return;
    const destination=returnFocus.current;
    returnFocus.current=null;
    if(destination==='receipt'&&showReceipt)followReceipt.current?.focus({preventScroll:true});
    if(destination==='field'&&present===false)field.current?.focus({preventScroll:true});
  },[busy,present,showReceipt]);
  const cancelReplace=()=>{
    if(controlGroup.current?.contains(document.activeElement))returnFocus.current='receipt';
    if(field.current)field.current.value='';
    setHasInput(false);setRevealed(false);setReplacing(false);
  };
  const mutate=async(remove=false)=>{
    if(!scope||scope.active===false||busy||!metadata)return;
    const token=remove?'':field.current?.value??'';
    if(!remove&&(!token.trim()||new TextEncoder().encode(token).length>8192)){setError('Enter a token no larger than 8 KiB.');return;}
    // Password bytes remain only in this invocation and its single dedicated
    // request. No state store, journal, command or agent action sees the value.
    const focused=document.activeElement;
    const origin=receiptMode&&controlGroup.current?.contains(focused)?focused:null;
    const transferFocus=(next:CredentialMetadata)=>{
      if(origin&&origin===document.activeElement&&next.present===!remove)returnFocus.current=remove?'field':'receipt';
    };
    if(field.current)field.current.value='';setHasInput(false);setRevealed(false);setError('');setActivity(remove?'removing':'saving');
    const generation=++sequence.current,owned=identity;
    const matches=()=>active.current===owned&&current.current?.active!==false&&current.current?.revision===scope.revision&&sequence.current===generation;
    try{
      const next=remove?await removeCredentialSlot(scope,declaration.slotKey,metadata.version):await saveCredentialSlot(scope,declaration.slotKey,token,metadata.version);
      if(matches()){transferFocus(next);setMetadata(next);setReplacing(false);}
    }
    catch(cause){
      if(!matches())return;
      try{const next=await getCredentialSlot(scope,declaration.slotKey);if(matches()){if(!replacing)transferFocus(next);setMetadata(next);setError(cause instanceof ApiError&&['CREDENTIAL_CHANGED','STALE_REVISION'].includes(cause.code)?'This request changed. Its current status has been refreshed; try again.':`The acknowledgment was interrupted. ${next.present?'A token is currently saved for this host session; replace it if needed.':'No token is currently saved. Try again.'}`);}}
      catch{if(matches())setError('The change could not be confirmed. Reconnect and refresh its status before trying again.');}
    }finally{if(matches())setActivity(null);}
  };
  if(!scope)return <section className="credential-entry"><p role="status">Open this private credential request in its owning task.</p></section>;
  const service=declaration.service.trim().toLowerCase(), label=declaration.label.trim().toLowerCase();
  const distinctService=service!==label&&!label.startsWith(service+' ')&&!label.endsWith(' '+service);
  const statusLine=<div className="credential-status" role="status" ref={status}>
    {activity?<><LoaderCircle size={12} className="spinning" aria-hidden="true"/><span>{activityLabels[receiptMode?activity:'checking']}</span></>:
      !metadata?<span>Status unavailable</span>:
      present?<><Check size={13} aria-hidden="true"/><span>Saved for this host session</span></>:
      <><span className="credential-empty-dot" aria-hidden="true"/><span>No token saved</span></>}
  </div>;
  return <section className="credential-entry" data-presentation={declaration.presentation} aria-label={`${declaration.service} credential`}>
    {!receiptMode&&<header className="credential-heading">
      <span className="credential-key" data-saved={present===true}><LockKeyhole size={17} aria-hidden="true"/></span>
      <div><strong>{declaration.service}</strong>{declaration.purpose&&<p>{declaration.purpose}</p>}</div>
      <span className="credential-host">Local host</span>
    </header>}
    <div ref={controlGroup} className="credential-scope" role="group" aria-label="Local host storage" data-saved={present===true} data-receipt={showReceipt} data-activity={activity??undefined}>
      {receiptMode?<>
        <div className="credential-summary">
          <div className="credential-identity">
            <LockKeyhole size={15} aria-hidden="true"/>
            <div><strong>{declaration.label}</strong>{distinctService&&<span>{declaration.service}</span>}
            {declaration.purpose&&<p>{declaration.purpose}</p>}</div>
          </div>
          {statusLine}
        </div>
        <p className="credential-lifetime" id={lifetimeId}>In host memory for up to 1 hour, or until restart.</p>
      </>:<div className="credential-information">{statusLine}
        <p className="credential-lifetime">Stored in memory on this host. Clears after one hour or a host restart.</p>
      </div>}
      <div className="credential-controls">
        <div className="credential-field" hidden={showReceipt}>
          <label className={receiptMode?"sr-only":"credential-label"} htmlFor={id}>{declaration.label}</label>
          <div className="credential-input"><input ref={field} id={id} type={revealed?'text':'password'} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={8192} disabled={scope.active===false||busy&&!saving||!metadata||showReceipt} readOnly={saving} aria-describedby={receiptMode?lifetimeId:undefined} placeholder={present?'Enter a replacement token':'Paste your token'} onInput={event=>setHasInput(Boolean(event.currentTarget.value))} onKeyDown={event=>{if(event.key==='Enter'){if(event.nativeEvent.isComposing||event.nativeEvent.keyCode===229)return;event.preventDefault();event.stopPropagation();void mutate();}}}/><button type="button" className="icon-button" aria-label={revealed?'Hide token':'Show token'} disabled={scope.active===false||busy} onClick={()=>setRevealed(value=>!value)}>{revealed?<EyeOff size={14}/>:<Eye size={14}/>}</button></div>
        </div>
        <div className="credential-actions">
          {showReceipt?<button ref={followReceipt} type="button" className="secondary" disabled={scope.active===false||busy} onClick={()=>setReplacing(true)}>Replace token</button>:<button type="button" className="primary" disabled={scope.active===false||!metadata||!saving&&(busy||!hasInput)} aria-disabled={saving||undefined} onClick={()=>void mutate()}>{present?'Replace token':'Save token'}</button>}
          {replacing?<button type="button" className="quiet" disabled={busy} onClick={cancelReplace}>Cancel</button>:present&&<button type="button" className="quiet" disabled={scope.active===false||busy&&!removing} aria-disabled={removing||undefined} onClick={()=>void mutate(true)}><Trash2 size={12}/>Remove token</button>}
          {!metadata&&!busy&&<button type="button" className="quiet" onClick={()=>void refresh()}>Refresh status</button>}
        </div>
      </div>
      {error&&<p className="credential-error error-text" role="status">{error}</p>}
    </div>
  </section>;
}
