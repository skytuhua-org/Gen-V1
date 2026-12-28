import {useEffect,useRef} from 'react';
import {Modal} from '../../../packages/ui-shell/Modal';
import type {TerminalOutputSnapshot} from './terminal-output-export';
import {formatLocalDateTime} from './time-format';
import './terminal-output-export.css';

/** In-memory review of a frozen terminal buffer snapshot before the user
 * chooses a native save or browser download. Preview is literal text only. */
export function TerminalOutputReview({snapshot,busy,error,notice,confirmLabel,onCancel,onConfirm}:{snapshot:TerminalOutputSnapshot;busy:boolean;error:string;notice:string;confirmLabel:string;onCancel:()=>void;onConfirm:()=>void}){
 const preview=useRef<HTMLTextAreaElement>(null);
 useEffect(()=>{preview.current?.focus();},[]);
 return <Modal open title="Save terminal output" onClose={busy?()=>{}:onCancel} className="terminal-output-review">
  <p className="terminal-output-meta">{formatLocalDateTime(snapshot.capturedAt,'system',undefined,{dateStyle:'medium',timeStyle:'short'})} · {snapshot.lines} {snapshot.lines===1?'line':'lines'}</p>
  <p className="terminal-output-warning">Very old output may be missing.</p>
  <p className="terminal-output-warning">It may contain passwords or other secrets. Check it before you share it.</p>
  {snapshot.text?<label className="terminal-output-preview-label">Terminal output<textarea ref={preview} readOnly spellCheck={false} className="terminal-output-preview" value={snapshot.text}/></label>:<p className="terminal-output-meta">There is no output to save.</p>}
  <p className="terminal-output-meta">File name: {snapshot.filename}</p>
  {notice&&<p className="terminal-output-meta" role="status">{notice}</p>}
  {error&&<p className="error-text" role="alert">{error}</p>}
  <div className="terminal-output-actions"><button type="button" disabled={busy} onClick={onCancel}>Cancel</button><button type="button" className="secondary" disabled={busy||!snapshot.text} onClick={onConfirm}>{busy?'Saving…':confirmLabel}</button></div>
 </Modal>;
}
