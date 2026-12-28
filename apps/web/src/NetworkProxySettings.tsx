import {useEffect,useRef,useState} from 'react';
import {ApiError,getNetworkProxy,removeNetworkProxy,saveNetworkProxy} from './api';
import {settingsOperation} from './settings-operations';
import {useSettingsDraft} from './settings-drafts';
import type {NetworkProxyPublicState} from '../../../packages/contracts/network-proxy';

/** #1531 T05 — profile-wide Network proxy card: load/save/remove via the authenticated routes. */
export function NetworkProxySettings(){
 const [state,setState]=useState<NetworkProxyPublicState|null>(null),[loading,setLoading]=useState(true);
 const [editing,setEditing]=useState(false),[url,setUrl]=useState(''),[bypass,setBypass]=useState(''),[credentials,setCredentials]=useState('');
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[problem,setProblem]=useState(''),[confirming,setConfirming]=useState(false),[clearSavedCredentials,setClearSavedCredentials]=useState(false);
 const urlField=useRef<HTMLInputElement>(null),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const load=async()=>{const result=await getNetworkProxy();if(mounted.current)setState(result);return result;};
 const start=()=>{setLoading(true);setProblem('');load().catch(()=>{if(mounted.current)setProblem('The proxy settings could not be loaded.');}).finally(()=>{if(mounted.current)setLoading(false);});};
 useEffect(start,[]);
 const dirty=editing&&(url!==(state?.url??'')||bypass!==(state?.bypass??[]).join(', ')||!!credentials||clearSavedCredentials);
 useSettingsDraft(dirty);
 const enter=()=>{setEditing(true);setUrl(state?.url??'');setCredentials('');setClearSavedCredentials(false);setBypass((state?.bypass??[]).join(', '));setProblem('');setNotice('');requestAnimationFrame(()=>urlField.current?.focus());};
 const cancel=()=>{setEditing(false);setUrl('');setCredentials('');setClearSavedCredentials(false);setBypass('');setProblem('');setConfirming(false);};
 const validation=()=>{
  if(!url.trim()&&!bypass.trim()&&!credentials)return 'Enter a proxy URL or cancel.';
  try{const target=new URL(url.trim());if(!['http:','https:'].includes(target.protocol))return 'Use an HTTP or HTTPS proxy URL.';if(target.username||target.password)return 'Enter credentials in the credentials field, not the URL.';}catch{return 'Enter a complete proxy URL, such as https://proxy.example:8443.';}
  if(bypass.split(',').some(entry=>entry.trim().length>200)||bypass.split(',').filter(entry=>entry.trim()).length>64)return 'Bypass entries are limited to 64 entries of 200 characters.';
  return '';
 };
 const save=async()=>{
  if(!state||busy)return;const failure=validation();if(failure){setProblem(failure);urlField.current?.focus();return;}
  setBusy(true);setProblem('');setNotice('');
  try{
   const endpoint=credentials?(()=>{const target=new URL(url.trim());const at=credentials.indexOf(':');target.username=at<0?credentials:credentials.slice(0,at);target.password=at<0?'':credentials.slice(at+1);return target.href;})():(url.trim()||null);
   const unchangedEndpoint=(()=>{if(!state.url||!url.trim())return false;try{const draft=new URL(url.trim()),stored=new URL(state.url);return draft.protocol===stored.protocol&&draft.host===stored.host;}catch{return false;}})();
   // A blank credentials field keeps stored credentials only for an unchanged endpoint unless removal was explicit.
   const result=await settingsOperation(()=>saveNetworkProxy({baseRevision:state.revision,url:endpoint,bypass:bypass.split(',').map(entry=>entry.trim()).filter(Boolean),...(clearSavedCredentials||(!credentials&&!unchangedEndpoint)?{clearCredentials:true}:{})}));
   if(!mounted.current)return;setState(result);setEditing(false);setUrl('');setCredentials('');setClearSavedCredentials(false);setBypass('');setNotice(result.url?'Proxy saved.':'Proxy cleared.');
  }catch(cause){
   if(!mounted.current)return;
   if(cause instanceof ApiError&&cause.code==='NETWORK_PROXY_CHANGED'){setCredentials('');await load().catch(()=>{});setProblem('The proxy settings changed elsewhere. Review the latest values, then retry your draft.');}
   else if(cause instanceof ApiError&&cause.code==='NETWORK_PROXY_UNAVAILABLE')setProblem('Protected storage is unavailable on this host, so the proxy could not be saved.');
   else setProblem(cause instanceof Error?cause.message:'The proxy settings could not be saved.');
  }finally{if(mounted.current)setBusy(false);}
 };
 const remove=async()=>{
  if(!state||busy)return;setBusy(true);setProblem('');setNotice('');
  try{const result=await settingsOperation(()=>removeNetworkProxy({baseRevision:state.revision}));if(!mounted.current)return;setState(result);setConfirming(false);cancel();setNotice('Proxy removed.');}
  catch(cause){if(!mounted.current)return;if(cause instanceof ApiError&&cause.code==='NETWORK_PROXY_CHANGED'){await load().catch(()=>{});}setProblem(cause instanceof Error?cause.message:'The proxy could not be removed.');}
  finally{if(mounted.current)setBusy(false);}
 };
 return <section className="network-proxy-card" aria-labelledby="network-proxy-heading">
  <div className="settings-row"><div className="settings-row-copy"><h3 id="network-proxy-heading">HTTP/HTTPS proxy</h3><p>For the browser, sign-in, and model traffic.</p></div><div className="settings-row-control settings-inline-controls"><span className="settings-state" role="status">{notice||(loading?'Loading…':state?(state.url?'On':'Off'):'')}</span>{state&&!loading&&!editing&&<button type="button" className="secondary" disabled={busy} onClick={enter}>{state.url?'Change':'Set up'}</button>}{!state&&!loading&&<button type="button" className="secondary" onClick={start}>Try again</button>}</div></div>
  {problem&&<p className="error-text" role="alert">{problem}</p>}
  {state&&!loading&&<>
   {editing?<form autoComplete="off" onSubmit={event=>{event.preventDefault();void save();}}>
    <label className="field">Proxy URL<input ref={urlField} data-setting-id="network-proxy-url" required type="text" inputMode="url" autoComplete="off" spellCheck={false} maxLength={4096} value={url} disabled={busy} placeholder="https://proxy.example:8443" onChange={event=>setUrl(event.target.value)}/><small>Credentials are stored separately; keep them out of the URL.</small></label>
    <label className="field">Bypass list<input data-setting-id="network-proxy-bypass-list" spellCheck={false} maxLength={4096} value={bypass} disabled={busy} placeholder=".example.org, build.example.net:443" onChange={event=>setBypass(event.target.value)}/><small>These addresses connect directly.</small></label>
    <label className="field">Credentials<input data-setting-id="network-proxy-credentials" aria-label="Proxy credentials" type="password" autoComplete="new-password" spellCheck={false} maxLength={512} value={credentials} disabled={busy||clearSavedCredentials} placeholder="user:password (optional)" onChange={event=>{setCredentials(event.target.value);if(event.target.value)setClearSavedCredentials(false);}}/><small>{state.secretStorageAvailable?'Stored in protected storage; sent only to the proxy hop.':'Protected storage is unavailable. Credentials cannot be saved on this host.'}</small></label>
    {state.hasCredentials&&<label className="check-field"><input data-setting-id="network-proxy-remove-credentials" type="checkbox" checked={clearSavedCredentials} disabled={busy} onChange={event=>{setClearSavedCredentials(event.target.checked);if(event.target.checked)setCredentials('');}}/>Remove saved credentials</label>}
    {dirty&&validation()&&<p className="error-text" role="status">{validation()}</p>}
    <div className="settings-inline-controls"><button className="primary" disabled={busy||!!validation()}>{busy?'Saving…':'Save proxy'}</button><button type="button" className="secondary" disabled={busy} onClick={cancel}>Cancel</button></div>
   </form>:<>
    {state.url&&<div className="settings-card-row"><div><strong>{state.url}</strong><p>{[state.hasCredentials&&'Credentials saved',state.bypass.length>0&&`${state.bypass.length} direct ${state.bypass.length===1?'address':'addresses'}`,'Local connections stay direct'].filter(Boolean).join(' · ')}</p></div>{confirming?<div className="settings-inline-controls"><button className="secondary" disabled={busy} onClick={()=>void remove()}>Confirm removal</button><button type="button" className="secondary" disabled={busy} onClick={()=>setConfirming(false)}>Keep proxy</button></div>:<button type="button" className="secondary" disabled={busy} onClick={()=>setConfirming(true)}>Remove proxy</button>}</div>}
   </>}
  </>}
 </section>;
}
