import {settingsOperation} from './settings-operations';
import {useEffect,useId,useRef,useState} from 'react';
import type {CommandReceipt,Snapshot} from '../../../packages/contracts';
import type {SkillDetail,SkillOperation,SkillProposal,SkillProposalSummary,SkillSummary} from '../../../packages/contracts/skills';
import type {UiPreferences} from '../../../packages/contracts/preferences';
import {ApiError,command,getSkill,getSkillProposal} from './api';
import {journalCompareAndSwap,journalGeneration,journalRead,journalWrite} from './journal';
import {toast} from '../../../packages/ui-shell/Toast';
import './skill-library.css';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

type Act=(type:string,payload:Record<string,unknown>)=>Promise<CommandReceipt>;
type Draft={content:string;description:string;baseRevision:number};
const message=(cause:unknown)=>errorMessage(cause, 'The skill could not be updated. Your draft is retained.');

function SkillEditor({skill,act,locked}:{skill:SkillSummary;act:Act;locked:boolean}){
 const [detail,setDetail]=useState<SkillDetail>(),[draft,setDraft]=useState<Draft>(),[latest,setLatest]=useState<SkillDetail>(),[history,setHistory]=useState<SkillDetail>(),[file,setFile]=useState<{path:string;content:string}>(),[error,setError]=useState(''),[busy,setBusy]=useState(false),[dirty,setDirty]=useState(false);
 const generation=useRef<string|undefined>(undefined),key=`skill-draft:${skill.name}`;
 useEffect(()=>{let alive=true;void Promise.all([getSkill(skill.name,{includeInactive:true}),journalRead<Draft|null>(key)]).then(([saved,recovered])=>{if(!alive)return;setDetail(saved);setDraft(recovered??{content:saved.content,description:saved.skill.description,baseRevision:saved.skill.revision});setDirty(Boolean(recovered));generation.current=journalGeneration(key);}).catch(cause=>{if(alive)setError(message(cause));});return()=>{alive=false;};},[skill.name,key]);
 const edit=(value:Draft)=>{setDraft(value);setDirty(true);void journalWrite(key,value).catch(()=>setError('Draft recovery could not be saved. Keep this editor open until you save.'));generation.current=journalGeneration(key);};
 const action=async(work:()=>Promise<void>)=>{if(busy||locked)return;setBusy(true);setError('');try{await work();}catch(cause){setError(message(cause));}finally{setBusy(false);}};
 const historyAction=(revision:number,work:()=>Promise<void>)=>action(async()=>{try{await work();}catch(cause){if(cause instanceof ApiError&&cause.code==='SKILL_SOURCE_UNAVAILABLE'){setDetail(current=>current?{...current,versions:current.versions.map(version=>version.revision===revision?{...version,sourceAvailability:'unavailable'}:version)}:current);throw Error('The original source for this revision is no longer available.');}throw cause;}});
 const useSaved=async(saved:SkillDetail)=>{const submitted=generation.current;if(submitted&&!await journalCompareAndSwap(key,submitted,null))throw Error('A newer local draft arrived. It was retained.');setDetail(saved);setDraft({content:saved.content,description:saved.skill.description,baseRevision:saved.skill.revision});setLatest(undefined);setHistory(undefined);setDirty(false);generation.current=journalGeneration(key);};
 const save=()=>action(async()=>{if(!draft)return;const submitted=generation.current;await act('skill.manage',{operations:[{action:'patch',name:skill.name,baseRevision:draft.baseRevision,description:draft.description,content:draft.content}]});if(submitted&&!await journalCompareAndSwap(key,submitted,null))throw Error('The skill was saved, and a newer local draft was retained. Reopen this editor to review it.');const saved=await getSkill(skill.name,{includeInactive:true});if(generation.current===submitted){setDetail(saved);setDraft({content:saved.content,description:saved.skill.description,baseRevision:saved.skill.revision});setDirty(false);setLatest(undefined);generation.current=journalGeneration(key);toast('Skill saved.');}});
 if(!detail||!draft)return <div className="skill-editor">{error?<p role="status" className="error-text">{error}</p>:<p role="status">Opening skill…</p>}</div>;
 const disabled=locked||busy,writeDisabled=disabled||Boolean(skill.migrationError),archived=skill.state==='archived';
 return <div className="skill-editor" data-setting-id={`skill-editor-${skill.name}`}>
  {skill.migrationError&&<p className="skill-notice" role="status">{skill.migrationError} Saved instructions, supporting files, history and drafts remain available to read.</p>}
  {archived&&!skill.migrationError&&<p className="skill-notice" role="status">This skill is archived. Restore it from the skill list before editing.</p>}
  {archived&&!skill.migrationError&&dirty&&<p className="skill-notice" role="status">A recovered draft is shown read-only. Copy or discard it before restoring this skill.</p>}
  <form onSubmit={event=>{event.preventDefault();void save();}}>
   <label>Description<input aria-label={`Description for ${skill.name}`} value={draft.description} disabled={writeDisabled} readOnly={archived} maxLength={skill.migrationError?1024:60} onChange={event=>edit({...draft,description:event.target.value})}/></label>
   <label>Instructions<textarea aria-label={`Instructions for ${skill.name}`} value={draft.content} disabled={writeDisabled} readOnly={archived} rows={7} onChange={event=>edit({...draft,content:event.target.value})}/></label>
   <div className="skill-actions"><button className="secondary" disabled={writeDisabled||!dirty||!draft.description.trim()||!draft.content.trim()||archived}>{busy?'Saving…':'Save skill'}</button><button type="button" className="quiet" disabled={disabled} onClick={()=>void action(async()=>{setLatest(await getSkill(skill.name,{includeInactive:true}));})}>Review saved version</button>{dirty&&<button type="button" className="quiet" disabled={disabled} onClick={()=>void action(async()=>useSaved(await getSkill(skill.name,{includeInactive:true})))}>Discard draft</button>}</div>
  </form>
  {error&&<p role="status" className="error-text">{error}</p>}
  {draft.baseRevision!==skill.revision&&<p className="skill-notice">A newer saved revision is available. Your draft keeps its original revision.</p>}
  {latest&&<section className="skill-version" aria-label="Saved skill version"><h4>Saved revision {latest.skill.revision}</h4><p>{latest.skill.description}</p><pre>{latest.content}</pre><button className="secondary" disabled={disabled} onClick={()=>void action(()=>useSaved(latest))}>Use saved version</button></section>}
  {detail.files.length>0&&<section className="skill-support"><h4>Supporting files</h4><div className="skill-actions">{detail.files.map(path=><button className="quiet" key={path} disabled={disabled} aria-label={`View ${path}`} onClick={()=>void action(async()=>{const saved=await getSkill(skill.name,{path,includeInactive:true});setFile({path,content:saved.content});})}>{path}</button>)}</div>{file&&<div className="skill-version"><h4>{file.path}</h4><pre>{file.content}</pre></div>}</section>}
  <details className="skill-history"><summary>Revision history</summary><div className="skill-actions">{detail.versions.map(version=><div key={version.revision}><button className="quiet" disabled={disabled||version.sourceAvailability==='unavailable'} onClick={()=>void historyAction(version.revision,async()=>{setHistory(await getSkill(skill.name,{revision:version.revision,includeInactive:true}));})}>View revision {version.revision}</button><small>{version.at} · {version.actor.kind} · {version.action}</small>{version.sourceAvailability&&<p>{version.sourceAvailability==='retained'?'Source retained':'Source unavailable'}</p>}</div>)}{detail.nextVersionOffset!==undefined&&detail.nextVersionOffset!==null&&<button className="quiet" disabled={disabled} onClick={()=>void action(async()=>{const page=await getSkill(skill.name,{includeInactive:true,versionOffset:detail.nextVersionOffset!});setDetail({...detail,versions:[...new Map([...detail.versions,...page.versions].map(version=>[version.revision,version])).values()],nextVersionOffset:page.nextVersionOffset});})}>Older revisions</button>}</div></details>
  {history&&<section className="skill-version" aria-label="Historical skill version"><h4>Revision {history.skill.revision}</h4><pre>{history.content}</pre><button className="secondary" disabled={writeDisabled||dirty||detail.versions.some(version=>version.revision===history.skill.revision&&version.sourceAvailability==='unavailable')} title={dirty?'Save or discard your current draft before restoring a revision.':undefined} onClick={()=>void historyAction(history.skill.revision,async()=>{await act('skill.manage',{operations:[{action:'rollback',name:skill.name,baseRevision:skill.revision,revision:history.skill.revision}]});await useSaved(await getSkill(skill.name,{includeInactive:true}));toast(`${skill.name} restored.`);})}>Restore this revision</button></section>}
 </div>;
}

function ProposedChange({operation,before,after}:{operation:SkillOperation;before?:string;after?:string}){
 return <section className="skill-proposed-operation"><h4>{operation.name}{operation.path?` / ${operation.path}`:''}</h4><p>{operation.action==='patch'?'Update':operation.action.replaceAll('_',' ')} · expected revision {operation.baseRevision}</p>{operation.description&&<p>Proposed description: {operation.description}</p>}{operation.category&&<p>Proposed category: {operation.category}</p>}{before!==undefined&&<div><span className="skill-version-label">{operation.oldText!==undefined?'Exact text to replace':'Saved before this batch'}</span><pre>{before}</pre></div>}{after!==undefined&&<div><span className="skill-version-label">Proposed{operation.newText!==undefined?' replacement':''}</span><pre>{after}</pre></div>}{operation.revision!==undefined&&<p>Restore saved revision {operation.revision}.</p>}</section>;
}
function Proposal({proposal,act,locked}:{proposal:SkillProposalSummary;act:Act;locked:boolean}){
 const [detail,setDetail]=useState<SkillProposal>(),[previews,setPreviews]=useState<{before?:string;after?:string}[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const review=async()=>{setBusy(true);setError('');try{const saved=await getSkillProposal(proposal.id),values:{before?:string;after?:string}[]=[],created=new Set(saved.operations.filter(operation=>operation.action==='create').map(operation=>operation.name));for(const operation of saved.operations){const current=created.has(operation.name)?undefined:await getSkill(operation.name,{includeInactive:true});let before=operation.oldText??current?.content,after=operation.newText??operation.content;if(operation.path)before=current?.files.includes(operation.path)?(await getSkill(operation.name,{path:operation.path,includeInactive:true})).content:undefined;if(operation.action==='rollback'&&operation.revision!==undefined&&!created.has(operation.name))after=(await getSkill(operation.name,{revision:operation.revision,includeInactive:true})).content;values.push({before,after});}setPreviews(values);setDetail(saved);}catch(cause){setError(message(cause));}finally{setBusy(false);}};
 return <section className="skill-proposal"><div className="skill-proposal-heading"><h3>Proposed changes</h3><span>{proposal.targets.join(', ')}</span></div>{!detail&&<button className="secondary" disabled={locked||busy} aria-label={`Review proposed changes to ${proposal.targets.join(', ')}`} onClick={()=>void review()}>{busy?'Opening…':'Review changes'}</button>}{detail&&<><p>Review the requested changes before applying this batch.</p>{detail.operations.map((operation,index)=><ProposedChange key={index} operation={operation} {...previews[index]}/>)}<div className="skill-actions"><button className="secondary" disabled={locked||busy} onClick={()=>void act('skill.decide',{proposalId:proposal.id,approve:true}).catch(cause=>setError(message(cause)))}>Approve changes</button><button className="quiet" disabled={locked||busy} onClick={()=>void act('skill.decide',{proposalId:proposal.id,approve:false}).catch(cause=>setError(message(cause)))}>Reject changes</button></div></>}{error&&<p role="status" className="error-text">{error}</p>}</section>;
}

const intervalError='Enter a whole number from 0 to 100.';
const reviewInterval=(text:string|null)=>{
 if(text===null||!/^\d+$/.test(text))return null;
 const value=Number(text);
 return value<=100?value:null;
};

function ReviewIntervalField({value,locked,update}:{value:number;locked:boolean;update:(patch:Partial<UiPreferences>)=>Promise<void>}){
 const input=useRef<HTMLInputElement>(null),hint=useId(),submitted=useRef<string|null>(null);
 const [draft,setDraft]=useState<string|null>(null);
 const currentUpdate=useRef(update);currentUpdate.current=update;
 const parsed=reviewInterval(draft),invalid=draft!==null&&parsed===null;
 useEffect(()=>{
  const field=input.current;
  if(!field)return;
  if(draft===null)field.value=String(value);
  else if(parsed===value&&field.ownerDocument.activeElement!==field)setDraft(null);
 },[draft,parsed,value]);
 useEffect(()=>{
  if(locked||parsed===null||parsed===value||submitted.current===draft)return;
  // Treat a rapid sequence of digits as one edit so 999 cannot save its prefix.
  const timer=setTimeout(()=>{
   submitted.current=draft;
   void currentUpdate.current({learningInterval:parsed});
  },350);
  return()=>clearTimeout(timer);
 },[draft,locked,parsed,value]);
 return <section className="settings-row">
  <div className="settings-row-copy"><h2>Review after model iterations</h2><p>Each model response counts once; 0 disables automatic reviews.</p></div>
  <div className="skill-review-interval">
   <input ref={input} data-setting-id="skill-review-after-model-iterations" type="number" aria-label="Review after model iterations" min={0} max={100} defaultValue={value} disabled={locked}
    aria-invalid={invalid||undefined} aria-describedby={invalid?hint:undefined} onInput={event=>{
     submitted.current=null;
     setDraft(event.currentTarget.value);
    }} onBlur={event=>{
     const text=event.currentTarget.value,next=reviewInterval(text);
     if(!locked&&next!==null&&next!==value&&submitted.current!==text){
      submitted.current=text;
      void update({learningInterval:next});
     }
     if(next===value)setDraft(null);
    }} onKeyDown={event=>{
     if(event.key!=='Escape'||event.nativeEvent.isComposing)return;
     event.preventDefault();event.stopPropagation();
     event.currentTarget.value=String(value);
     submitted.current=null;
     setDraft(null);
    }}/>
   <div className="skill-review-interval-hint"><p aria-hidden="true">{intervalError}</p>{invalid&&<p id={hint} role="alert">{intervalError}</p>}</div>
  </div>
 </section>;
}

export function SkillLibrary({snapshot,preferences,update,refresh,busy}:{snapshot:Pick<Snapshot,'skills'|'skillProposals'|'learning'>;preferences:UiPreferences;update:(patch:Partial<UiPreferences>)=>Promise<void>;refresh:()=>Promise<void>;busy:boolean}){
 const [open,setOpen]=useState<string>(),[pending,setPending]=useState(false),[error,setError]=useState('');const owner=useRef(false);
 const skills=snapshot.skills??[],proposals=snapshot.skillProposals??[],locked=busy||pending;
 const act:Act=async(type,payload)=>{if(owner.current)throw Error('Wait for the current skill change to finish.');owner.current=true;setPending(true);setError('');try{return await settingsOperation(async()=>{const receipt=await command(type,payload);await refresh();return receipt;});}finally{owner.current=false;setPending(false);}};
 const run=(type:string,payload:Record<string,unknown>)=>void act(type,payload).catch(cause=>setError(message(cause)));
 const runConfirm=(type:string,payload:Record<string,unknown>,confirmation:string)=>void act(type,payload).then(()=>toast(confirmation)).catch(cause=>setError(message(cause)));
 const toggle=(name:string,key:'learningEnabled'|'learningApproval'|'skillCurator',description:string,unavailable=false)=><section className="settings-row"><div className="settings-row-copy"><h2>{name}</h2><p>{description}</p></div><button className="skill-toggle" role="switch" aria-label={name} aria-checked={preferences[key]} disabled={locked||unavailable} onClick={()=>void update({[key]:!preferences[key]})}><span className="settings-switch" aria-hidden="true"><span/></span></button></section>;
 const unsupported=snapshot.learning?.supported===false;
 const review=snapshot.learning?.lastReview;
 return <section className="skill-library" aria-label="Skill library">
  {toggle('Automatic learning reviews','learningEnabled','Uses the task’s selected model and subscription quota.',unsupported)}
  <ReviewIntervalField value={preferences.learningInterval} locked={locked||unsupported} update={update}/>
  {toggle('Require approval for agent writes','learningApproval','Review proposed skill changes before they become available.')}
  {toggle('Idle curation','skillCurator','Archives unused managed skills after 30 days. Protected and user-maintained skills stay unchanged.')}
  <div className="skill-learning-status" role="status">{unsupported?<span>Automatic reviews unavailable.</span>:snapshot.learning?.status==='reviewing'||snapshot.learning?.status==='blocked'?<><span>{snapshot.learning.status==='blocked'?'Learning review is blocked.':'Reviewing the recent task for useful lessons…'}</span><button className="quiet" disabled={locked} onClick={()=>run('learning.cancel',{})}>Stop learning review</button></>:review?<span>Last review: {review.status}. {review.engine==='hermes-source'?(review.summary??'Saved changes appear in the skill library.'):`${review.appliedChanges} ${review.appliedChanges===1?'change':'changes'} applied.`}</span>:<span>No learning review has run yet.</span>}</div>
  {review?.error&&<p role="status" className="error-text">{review.error}</p>}
  {error&&<p role="status" className="error-text">{error}</p>}
  {proposals.filter(proposal=>proposal.status==='pending').map(proposal=><Proposal key={proposal.id} proposal={proposal} act={act} locked={locked}/>)}
  <header className="skill-library-heading"><h2>Saved skills</h2><span>{skills.length} {skills.length===1?'skill':'skills'}</span></header>
  {!skills.length&&<p className="skill-empty">No saved skills yet.</p>}
  {!skills.length&&<p className="muted">Ask the agent to save a workflow as a skill.</p>}
  {skills.map(skill=><article className="skill-row" key={skill.name}><header><div><h3>{skill.name}</h3><p>{skill.description}</p><small>{skill.state==='archived'?'Archived':!skill.enabled?'Disabled':skill.state==='stale'?'Stale':'Available'} · revision {skill.revision} · {skill.useCount} {skill.useCount===1?'use':'uses'}{skill.protected?' · Protected':''}</small></div><button className="secondary" disabled={locked} aria-expanded={open===skill.name} aria-label={`Inspect ${skill.name}`} onClick={()=>setOpen(open===skill.name?undefined:skill.name)}>{open===skill.name?'Close':'Inspect'}</button></header><div className="skill-actions" data-setting-id={`skill-actions-${skill.name}`}>{skill.state!=='archived'&&<><button className="quiet" disabled={locked} aria-label={`${skill.enabled?'Disable':'Enable'} ${skill.name}`} onClick={()=>runConfirm('skill.flags',{name:skill.name,baseRevision:skill.revision,enabled:!skill.enabled},`${skill.name} ${skill.enabled?'disabled':'enabled'}.`)}>{skill.enabled?'Disable':'Enable'}</button><button className="quiet" disabled={locked} aria-label={`${skill.protected?'Unprotect':'Protect'} ${skill.name}`} onClick={()=>runConfirm('skill.flags',{name:skill.name,baseRevision:skill.revision,protected:!skill.protected},`${skill.name} ${skill.protected?'protection removed':'protected'}.`)}>{skill.protected?'Unprotect':'Protect'}</button></>}<button key={`lifecycle-${skill.name}`} className="quiet" disabled={locked} aria-label={`${skill.state==='archived'?'Restore':'Archive'} ${skill.name}`} onClick={()=>runConfirm('skill.manage',{operations:[{action:skill.state==='archived'?'restore':'delete',name:skill.name,baseRevision:skill.revision}]},`${skill.name} ${skill.state==='archived'?'restored':'archived'}.`)}>{skill.state==='archived'?'Restore':'Archive'}</button></div>{open===skill.name&&<SkillEditor skill={skill} act={act} locked={locked}/>}</article>)}
 </section>;
}
