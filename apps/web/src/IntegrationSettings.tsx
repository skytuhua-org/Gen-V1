import {settingsOperation} from './settings-operations';
import {useEffect,useState} from 'react';
import {integrationInventoryResponseSchema,integrationStatusSchema,type IntegrationStatus} from '../../../packages/contracts/integrations.ts';
import {getJson,postJson} from './api';
import {checkedResponse} from './response-validation';
import {errorMessage} from '../../../packages/ui-shell/format-utils';
import {integrationPlainError,inventoryPlainError} from './integration-errors';

export function IntegrationSettings(){
 const [items,setItems]=useState<IntegrationStatus[]>([]),[error,setError]=useState(''),[inventoryError,setInventoryError]=useState(''),[busy,setBusy]=useState<string|null>(null),[loading,setLoading]=useState(true);
 const load=()=>getJson<unknown>('/api/integrations').then(value=>checkedResponse(integrationInventoryResponseSchema,value,'The integration inventory response is invalid.')).then(value=>setItems(value.integrations));
 const reload=()=>{setInventoryError('');setLoading(true);void load().catch(cause=>setInventoryError(errorMessage(cause, 'Integration inventory could not load.'))).finally(()=>setLoading(false));};
 useEffect(reload,[]);
 const toggle=(item:IntegrationStatus)=>{setBusy(item.id);setError('');void settingsOperation(()=>postJson<unknown>(`/api/integrations/${encodeURIComponent(item.id)}/commands`,{id:crypto.randomUUID(),type:item.enabled?'disable':'enable',payload:{}}).then(value=>checkedResponse(integrationStatusSchema,value,'The integration command response is invalid.')).then(load)).catch(cause=>setError(errorMessage(cause, 'Integration could not be updated.'))).finally(()=>setBusy(null));};
 const retry=<button type="button" className="secondary" disabled={loading} onClick={reload}>Retry</button>;
 return <section className="integration-settings" aria-label="Integrations"><h2 className="settings-subheading">Integrations</h2>
  {loading&&<p role="status" className="muted">Loading integrations…</p>}{error&&<p role="status" className="error-text">{error}</p>}
  {inventoryError&&<div className="settings-row integration-error" role="status"><p className="error-text">{inventoryPlainError(inventoryError)}</p>{retry}</div>}
  {items.map(item=><section className="settings-row" key={item.id}><div className="settings-row-copy"><h3>{item.name}</h3>{item.error&&<p className="error-text">{integrationPlainError(item.error,item.name)}</p>}</div><div className="settings-row-control settings-inline-controls">{item.error&&retry}<button type="button" className="settings-switch" role="switch" aria-label={item.name} aria-checked={item.enabled} disabled={busy===item.id||!item.installed} onClick={()=>toggle(item)}><span/></button></div></section>)}
 </section>;
}
