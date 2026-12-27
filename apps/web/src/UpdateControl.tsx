import {useState} from 'react';
import {useDesktop} from './desktop-context';

/** Both Settings and sidebar actions use the one main-process updater. */
export function useUpdateControl(){
 const desktop=useDesktop(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const status=desktop?.state.update,message=error||status?.message||'Install Gen to receive automatic updates.';
 const ready=status?.state==='ready',unavailable=!desktop?.bridge.update||status?.state==='unavailable';
 const run=async()=>{if(!desktop?.bridge.update)return;setBusy(true);setError('');try{await desktop.bridge.update(ready?'restart':'check');}catch{setError('Updates are unavailable. Gen will keep the current version.');}finally{setBusy(false);}};
 return {status,message,ready,available:ready||status?.state==='downloading'||status?.state==='deferred',disabled:busy||unavailable||status?.state==='checking'||status?.state==='downloading',run};
}
export function UpdateControl(){
 const {status,message,ready,disabled,run}=useUpdateControl();
 return <section className="settings-row" aria-label="Gen updates"><div className="settings-row-copy"><h3>Updates</h3><p role="status">{message}{status?.state==='downloading'&&status.percent!==undefined?` ${Math.round(status.percent)}%`:''}</p></div><div className="settings-row-control">{status&&<button className="secondary" disabled={disabled} onClick={()=>void run()}>{ready?'Restart to update':'Check for updates'}</button>}</div></section>;
}
