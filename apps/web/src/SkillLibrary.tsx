import {settingsOperation} from './settings-operations';
import {useRef,useState} from 'react';
import type {Snapshot} from '../../../packages/contracts';
import type {SkillSummary} from '../../../packages/contracts/skills';
import {command} from './api';
import {Modal} from '../../../packages/ui-shell/Modal';
import {toast} from '../../../packages/ui-shell/Toast';
import './skill-library.css';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

export function SkillLibrary({snapshot,refresh,busy}:{snapshot:Pick<Snapshot,'skills'|'skillProposals'>;refresh:()=>Promise<void>;busy:boolean}){
 const [pending,setPending]=useState(false),[error,setError]=useState(''),[deleting,setDeleting]=useState<SkillSummary|null>(null);const owner=useRef(false);
 const skills=snapshot.skills??[],proposals=(snapshot.skillProposals??[]).filter(proposal=>proposal.status==='pending'),locked=busy||pending;
 const run=(type:string,payload:Record<string,unknown>,confirmation:string)=>{
  if(owner.current)return;
  owner.current=true;setPending(true);setError('');
  void settingsOperation(async()=>{await command(type,payload);await refresh();}).then(()=>toast(confirmation)).catch(cause=>setError(errorMessage(cause, 'The skill could not be updated.'))).finally(()=>{owner.current=false;setPending(false);});
 };
 const manage=(skill:SkillSummary,action:'delete'|'restore')=>run('skill.manage',{operations:[{action,name:skill.name,baseRevision:skill.revision}]},`${skill.name} ${action}d.`);
 return <section className="settings-section skill-library" aria-label="Skills"><div className="settings-section-header"><h2 className="settings-section-heading">Skills</h2>{skills.length>0&&<span className="settings-state">{skills.length}</span>}</div><div className="settings-box">
  {error&&<p role="status" className="error-text settings-box-notice">{error}</p>}
  {!skills.length&&!proposals.length&&<div className="settings-row"><div className="settings-row-copy"><p>No skills added yet.</p></div></div>}
  {proposals.map(proposal=><section className="settings-row" key={proposal.id}><div className="settings-row-copy"><h3>Suggested change: {proposal.targets.join(', ')}</h3></div><div className="settings-row-control settings-inline-controls"><button type="button" className="secondary" disabled={locked} onClick={()=>run('skill.decide',{proposalId:proposal.id,approve:true},'Change approved.')}>Approve</button><button type="button" className="quiet" disabled={locked} onClick={()=>run('skill.decide',{proposalId:proposal.id,approve:false},'Change declined.')}>Decline</button></div></section>)}
  {skills.map(skill=><section className="settings-row skill-row" key={skill.name}><div className="settings-row-copy"><h3>{skill.name}</h3><p className="skill-description">{skill.description}</p></div><div className="settings-row-control settings-inline-controls">{skill.state==='archived'?<button type="button" className="secondary" disabled={locked} aria-label={`Restore ${skill.name}`} onClick={()=>manage(skill,'restore')}>Restore</button>:<>
   <button type="button" role="switch" className="settings-switch" aria-label={skill.name} aria-checked={skill.enabled} disabled={locked} onClick={()=>run('skill.flags',{name:skill.name,baseRevision:skill.revision,enabled:!skill.enabled},`${skill.name} turned ${skill.enabled?'off':'on'}.`)}><span/></button>
   <button type="button" className="quiet skill-delete" disabled={locked} aria-label={`Delete ${skill.name}`} onClick={()=>setDeleting(skill)}>Delete</button></>}</div></section>)}
  </div>
  <Modal open={deleting!==null} title={`Delete ${deleting?.name}?`} onClose={()=>setDeleting(null)} className="dialog">
   <p>The agent stops using this skill. You can restore it later.</p>
   <footer className="dialog-actions"><button type="button" className="quiet" onClick={()=>setDeleting(null)}>Cancel</button><button type="button" className="primary" disabled={locked} onClick={()=>{if(deleting)manage(deleting,'delete');setDeleting(null);}}>Delete</button></footer>
  </Modal>
 </section>;
}
