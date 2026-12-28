import {settingsOperation} from './settings-operations';
import {useRef,useState} from 'react';
import type {Snapshot} from '../../../packages/contracts';
import type {SkillOperation,SkillSummary} from '../../../packages/contracts/skills';
import {command,getSkillProposal} from './api';
import {Modal} from '../../../packages/ui-shell/Modal';
import {toast} from '../../../packages/ui-shell/Toast';
import './skill-library.css';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

const changeText=(operation:SkillOperation)=>operation.action==='delete'?'Deletes this skill.':operation.action==='remove_file'?`Removes the file ${operation.path}.`
 :[operation.path&&`File ${operation.path}:`,operation.description&&`Description: ${operation.description}`,operation.oldText!==undefined&&`Replaces:\n${operation.oldText}\n\nwith:\n${operation.newText??''}`,operation.content].filter(Boolean).join('\n\n');

/** What a suggestion would change, read when someone asks for it. */
function SkillChange({id}:{id:string}){
 const [text,setText]=useState(''),[error,setError]=useState('');
 const load=()=>{setError('');void getSkillProposal(id).then(proposal=>setText(proposal.operations.map(changeText).join('\n\n'))).catch(cause=>setError(errorMessage(cause,'The change could not be loaded.')));};
 return <details className="skill-change" onToggle={event=>{if(event.currentTarget.open&&!text)load();}}><summary>Show change</summary>{error?<p className="error-text" role="status">{error}</p>:text?<pre tabIndex={0}>{text}</pre>:<p role="status">Loading…</p>}</details>;
}

export function SkillLibrary({snapshot,refresh,busy}:{snapshot:Pick<Snapshot,'skills'|'skillProposals'>;refresh:()=>Promise<void>;busy:boolean}){
 const [pending,setPending]=useState(''),[error,setError]=useState(''),[deleting,setDeleting]=useState<SkillSummary|null>(null);const owner=useRef(false);
 const skills=snapshot.skills??[],proposals=(snapshot.skillProposals??[]).filter(proposal=>proposal.status==='pending'),locked=busy||Boolean(pending);
 const saving=(row:string)=>pending===row?<span className="settings-state" role="status">Saving…</span>:null;
 const run=(row:string,type:string,payload:Record<string,unknown>,confirmation:string)=>{
  if(owner.current)return;
  owner.current=true;setPending(row);setError('');
  void settingsOperation(async()=>{await command(type,payload);await refresh();}).then(()=>toast(confirmation)).catch(cause=>setError(errorMessage(cause, 'The skill could not be updated.'))).finally(()=>{owner.current=false;setPending('');});
 };
 const manage=(skill:SkillSummary,action:'delete'|'restore')=>run(skill.name,'skill.manage',{operations:[{action,name:skill.name,baseRevision:skill.revision}]},`${skill.name} ${action}d.`);
 return <section className="settings-section skill-library" aria-label="Skills"><div className="settings-section-header"><h2 className="settings-section-heading">Skills</h2>{skills.length>0&&<span className="settings-state">{skills.length}</span>}</div><div className="settings-box">
  {error&&<p role="status" className="error-text settings-box-notice">{error}</p>}
  {!skills.length&&!proposals.length&&<div className="settings-row"><div className="settings-row-copy"><p>No skills added yet.</p></div></div>}
  {proposals.map(proposal=><section className="settings-row" key={proposal.id}><div className="settings-row-copy"><h3>Suggested change: {proposal.targets.join(', ')}</h3><SkillChange id={proposal.id}/></div><div className="settings-row-control settings-inline-controls">{saving(proposal.id)}<button type="button" className="secondary" disabled={locked} onClick={()=>run(proposal.id,'skill.decide',{proposalId:proposal.id,approve:true},'Change approved.')}>Approve</button><button type="button" className="quiet" disabled={locked} onClick={()=>run(proposal.id,'skill.decide',{proposalId:proposal.id,approve:false},'Change declined.')}>Decline</button></div></section>)}
  {skills.map(skill=><section className="settings-row skill-row" key={skill.name}><div className="settings-row-copy"><h3>{skill.name}</h3><p className="skill-description">{skill.description}</p></div><div className="settings-row-control settings-inline-controls">{saving(skill.name)}{skill.state==='archived'?<button type="button" className="secondary" disabled={locked} aria-label={`Restore ${skill.name}`} onClick={()=>manage(skill,'restore')}>Restore</button>:<>
   <button type="button" role="switch" className="settings-switch" aria-label={skill.name} aria-checked={skill.enabled} disabled={locked} onClick={()=>run(skill.name,'skill.flags',{name:skill.name,baseRevision:skill.revision,enabled:!skill.enabled},`${skill.name} turned ${skill.enabled?'off':'on'}.`)}><span/></button>
   <button type="button" className="quiet skill-delete" disabled={locked} aria-label={`Delete ${skill.name}`} onClick={()=>setDeleting(skill)}>Delete</button></>}</div></section>)}
  </div>
  <Modal open={deleting!==null} title={`Delete ${deleting?.name}?`} onClose={()=>setDeleting(null)} className="dialog">
   <p>The agent stops using this skill. You can restore it later.</p>
   <footer className="dialog-actions"><button type="button" className="quiet" onClick={()=>setDeleting(null)}>Cancel</button><button type="button" className="primary" disabled={locked} onClick={()=>{if(deleting)manage(deleting,'delete');setDeleting(null);}}>Delete</button></footer>
  </Modal>
 </section>;
}
