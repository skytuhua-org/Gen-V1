import {useState} from 'react';
import {Terminal,X} from 'lucide-react';
import {Modal} from '../../../packages/ui-shell/Modal';
import {TERMINAL_EXCERPT_MAX_BYTES,editTerminalExcerpt,type TerminalExcerpt as Excerpt} from './terminal-excerpts';
import {formatLocalDateTime,type TimeFormat} from './time-format';
import './terminal-excerpts.css';
import {errorMessage} from '../../../packages/ui-shell/format-utils';
export function TerminalExcerpt({excerpt,disabled=false,onEdit,onRemove,timeFormat='system'}:{excerpt:Excerpt;disabled?:boolean;onEdit:(text:string)=>Promise<void>;onRemove:()=>Promise<void>;timeFormat?:TimeFormat}){
 const [open,setOpen]=useState(false),[text,setText]=useState(excerpt.text),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 async function save(){try{editTerminalExcerpt(excerpt,text);setBusy(true);await onEdit(text);setOpen(false);}catch(cause){setError(errorMessage(cause, 'The text could not be saved. Try again.'));}finally{setBusy(false);}}
 return <span className="terminal-excerpt-chip"><button type="button" disabled={disabled} className="quiet" onClick={()=>{setText(excerpt.text);setError('');setOpen(true);}}><Terminal size={12}/><span>Terminal selection{excerpt.terminalName?` · ${excerpt.terminalName}`:''}{excerpt.truncated?' · Truncated':''}</span></button><button type="button" className="quiet" aria-label="Remove terminal selection" disabled={disabled} onClick={()=>{void onRemove().catch(cause=>setError(errorMessage(cause, 'The selection could not be removed.')));}}><X size={12}/></button>
  {error&&!open&&<span role="status">{error}</span>}
  <Modal open={open} title="Terminal selection" onClose={()=>{if(!busy)setOpen(false);}} className="terminal-excerpt-dialog">
   <p className="muted terminal-excerpt-provenance">{excerpt.terminalName??'Terminal'} · {formatLocalDateTime(excerpt.capturedAt,timeFormat,undefined,{dateStyle:'medium',timeStyle:'short'})}</p>
   {excerpt.truncated&&<p role="status">Too long: only the first {Math.round(TERMINAL_EXCERPT_MAX_BYTES/1024)} KB of {Math.ceil(excerpt.originalBytes/1024)} KB is included.</p>}
   <label>Text<textarea aria-label="Text" value={text} disabled={busy||disabled} onChange={event=>setText(event.target.value)} rows={10}/></label>
   <details><summary>Original output</summary><pre>{excerpt.originalText}</pre></details>
   <p className="muted">Remove passwords and other secrets. It is sent with your message.</p>
   {error&&<p role="status">{error}</p>}<div className="terminal-excerpt-actions"><button type="button" className="secondary" disabled={busy} onClick={()=>setOpen(false)}>Cancel</button><button type="button" className="primary" disabled={busy||disabled||!text} onClick={()=>void save()}>Save</button></div>
  </Modal>
 </span>;
}
