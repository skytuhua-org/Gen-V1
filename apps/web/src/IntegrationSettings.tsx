import {settingsOperation} from './settings-operations';
import {useEffect,useState} from 'react';
import {integrationInventoryResponseSchema,integrationStatusSchema,type IntegrationStatus} from '../../../packages/contracts/integrations.ts';
import {getJson,getShellSettings,postJson} from './api';
import {checkedResponse} from './response-validation';
import {errorMessage} from '../../../packages/ui-shell/format-utils';
import {integrationPlainError,inventoryPlainError} from './integration-errors';

const PURPOSE:Record<IntegrationStatus['id'],string>={
 humanizer:'Makes written text sound natural.',emil:'Advice for smooth, well-timed interface motion.',impeccable:'Reviews and improves how screens look.',graphify:'Draws a map of your code so the agent finds things faster.',promptfoo:'Tests prompts and compares their answers.',
 biome:'Checks and formats JavaScript and TypeScript.',superpowers:'Step-by-step ways to plan, test and debug.','spec-kit':'Writes a specification before the code.',context7:'Looks up current documentation for libraries.',ponytail:'Keeps code changes small and simple.',
};

export function IntegrationSettings({visible=true}:{visible?:boolean}){
 const [items,setItems]=useState<IntegrationStatus[]>([]),[error,setError]=useState(''),[inventoryError,setInventoryError]=useState(''),[busy,setBusy]=useState<string|null>(null),[loading,setLoading]=useState(true);
 const load=()=>getJson<unknown>('/api/integrations').then(value=>checkedResponse(integrationInventoryResponseSchema,value,'The integration inventory response is invalid.')).then(value=>setItems(value.integrations));
 const reload=()=>{setInventoryError('');setLoading(true);void load().catch(cause=>setInventoryError(errorMessage(cause, 'Integration inventory could not load.'))).finally(()=>setLoading(false));};
 const [problems,setProblems]=useState<string[]>([]);
 // A key added under Environment variables changes this list while the page stays mounted.
 useEffect(()=>{if(visible)reload();},[visible]);
 useEffect(()=>{let alive=true;void getShellSettings().then(value=>{if(alive)setProblems(value.pluginProblems??[]);}).catch(()=>{});return()=>{alive=false;};},[]);
 const toggle=(item:IntegrationStatus)=>{setBusy(item.id);setError('');void settingsOperation(()=>postJson<unknown>(`/api/integrations/${encodeURIComponent(item.id)}/commands`,{id:crypto.randomUUID(),type:item.enabled?'disable':'enable',payload:{}}).then(value=>checkedResponse(integrationStatusSchema,value,'The integration command response is invalid.')).then(load)).catch(cause=>setError(errorMessage(cause, 'Integration could not be updated.'))).finally(()=>setBusy(null));};
 const retry=<button type="button" className="secondary" disabled={loading} onClick={reload}>Try again</button>;
 return <>{problems.length>0&&<section className="settings-section" aria-label="Plug-ins"><div className="settings-section-header"><h2 className="settings-section-heading">Plug-ins</h2></div><div className="settings-box"><div className="settings-row"><div className="settings-row-copy">{problems.map(problem=><p className="error-text" key={problem}>{problem}</p>)}</div></div></div></section>}<section className="settings-section" aria-label="Integrations"><div className="settings-section-header"><div className="settings-section-titles"><h2 className="settings-section-heading">Integrations</h2></div><div className="settings-section-action settings-inline-controls" role="status">{loading?<span className="settings-state">Loading…</span>:null}</div></div>{(!loading||error||items.length>0)&&<div className="settings-box">
  {!loading&&inventoryError&&<div className="settings-row integration-error" role="status"><div className="settings-row-copy"><p className="error-text">{inventoryPlainError(inventoryError)}</p></div><div className="settings-row-control">{retry}</div></div>}
  {error&&<p role="status" className="error-text settings-box-notice">{error}</p>}
  {!loading&&!inventoryError&&!items.length&&<div className="settings-row"><div className="settings-row-copy"><p>No built-in integrations available.</p></div></div>}
  {items.map(item=><section className="settings-row" key={item.id}><div className="settings-row-copy"><h3>{item.name}</h3><p>{PURPOSE[item.id]}</p>{item.state!=='missing'&&item.error&&<p className="error-text">{integrationPlainError(item.error,item.name)}</p>}{item.enabled&&item.configured===false&&<p>Works without a key. For higher limits, add CONTEXT7_API_KEY under Environment variables.</p>}</div><div className="settings-row-control settings-inline-controls">{item.state==='missing'?<span className="settings-state">Not installed</span>:<>{item.error&&retry}<button type="button" className="settings-switch" role="switch" aria-label={item.name} aria-checked={item.enabled} disabled={busy===item.id||!item.installed} onClick={()=>toggle(item)}><span/></button></>}</div></section>)}
 </div>}</section></>;
}
