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
 return <section className="settings-box" aria-label="Integrations"><div className="settings-row"><div className="settings-row-copy"><h2>Integrations</h2></div><div className={`settings-inline-controls${inventoryError?' integration-error':''}`} role="status">{loading?<span className="settings-state">Loading…</span>:inventoryError?<><span className="error-text">{inventoryPlainError(inventoryError)}</span>{retry}</>:!items.length&&<span className="settings-state">None yet</span>}</div></div>
  {error&&<p role="status" className="error-text">{error}</p>}
  {items.map(item=><section className="settings-row" key={item.id}><div className="settings-row-copy"><h3>{item.name}</h3>{item.error&&<p className="error-text">{integrationPlainError(item.error,item.name)}</p>}</div><div className="settings-row-control settings-inline-controls">{item.error&&retry}<button type="button" className="settings-switch" role="switch" aria-label={item.name} aria-checked={item.enabled} disabled={busy===item.id||!item.installed} onClick={()=>toggle(item)}><span/></button></div></section>)}
 </section>;
}
