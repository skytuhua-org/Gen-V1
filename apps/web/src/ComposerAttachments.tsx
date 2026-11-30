import {File,Lock,X} from 'lucide-react';
import {useLayoutEffect, useRef, useState} from 'react';
import type {ResourceGrant} from '../../../packages/contracts';
import './composer-entry.css';
import {TerminalExcerpt} from './TerminalExcerpt';
import type {TimeFormat} from './time-format';
import type {TerminalExcerpt as Excerpt} from './terminal-excerpts';
import {reducedMotion} from './task-motion';

const announceAdded=(arrived:readonly ResourceGrant[]):string=>{
 if(arrived.length===1)return `Attached ${arrived[0]!.label}`;
 const prefix=`Attached ${arrived.length} resources: `;
 let names='',count=0;
 for(const resource of arrived){const piece=(count?', ':'')+resource.label;const suffix=count+1<arrived.length?`, and ${arrived.length-count-1} more`:'';if((prefix+names+piece).length+(count+1<arrived.length?suffix.length:0)>200)break;names+=piece;count++;}
 const rest=arrived.length-count;
 return prefix+names+(rest>0?`, and ${rest} more`:'');
};
export function ComposerAttachments({resources,excerpts=[],disabled=false,onEditExcerpt,onRemoveExcerpt,onRemoveResource,removeBlocked,timeFormat}:{resources:readonly ResourceGrant[];excerpts?:readonly Excerpt[];disabled?:boolean;onEditExcerpt?:(id:string,text:string)=>Promise<void>;onRemoveExcerpt?:(id:string)=>Promise<void>;onRemoveResource?:(resource:ResourceGrant)=>Promise<void>;removeBlocked?:'read-only'|'archived';timeFormat?:TimeFormat}) {
 const attachments=resources.filter(resource=>resource.kind!=='project');
 // Keep recently removed chips mounted long enough for their exit animation.
 const cache=useRef(new Map<string,ResourceGrant>()),firstRun=useRef(true),[leaving,setLeaving]=useState<ReadonlySet<string>>(new Set());
 useLayoutEffect(()=>{
  const previous=new Set(cache.current.keys());
  const now=new Set(attachments.map(resource=>resource.id));
  for(const resource of attachments)cache.current.set(resource.id,resource);
  if(!firstRun.current){const arrived=attachments.filter(resource=>!previous.has(resource.id));if(arrived.length){const text=announceAdded(arrived);setAdded('');setRemoved('');setTimeout(()=>setAdded(text),0);}}
  firstRun.current=false;
  // Exit animations cannot finish when the motion policy or panel animations disable them.
  const animated=!reducedMotion()&&document.querySelector('.app-shell')?.getAttribute('data-panel-animations')!=='false';
  const fresh=animated?[...cache.current.keys()].filter(id=>!now.has(id)&&!leaving.has(id)):[];
  const back=[...leaving].filter(id=>now.has(id));
  if(!animated)for(const id of cache.current.keys())if(!now.has(id))cache.current.delete(id);
  if(fresh.length||back.length||(!animated&&leaving.size))setLeaving(previous=>{const next=new Set(previous);for(const id of fresh)next.add(id);for(const id of back)next.delete(id);if(!animated)next.clear();return next;});
 },[attachments]);
 const [removed,setRemoved]=useState(''),[added,setAdded]=useState('');
 const remove=(resource:ResourceGrant)=>{
  if(!onRemoveResource||removeBlocked)return;
  void onRemoveResource(resource).then(()=>{const text=`Removed ${resource.label}`;setAdded('');setRemoved('');setTimeout(()=>setRemoved(text),0);}).catch(()=>{});
 };
 const empty=!attachments.length&&!excerpts.length&&!leaving.size;
 const removeTitle=removeBlocked==='read-only'?'Removal unavailable — thread is read-only':removeBlocked==='archived'?'Removal unavailable — thread is archived':'Remove resource';
 return <><span role="status" className="sr-only">{[removed,added].filter(Boolean).join(' ')}</span>{empty?null:<div className="composer-attachment-band" data-state="open" role="group" aria-label="Attachments"><div className="composer-attachment-clip"><div className="resource-strip">
  {attachments.map(resource=><span key={resource.id} className="resource-chip" title={`${resource.path} · ${resource.writable?'Approved writes allowed':'Read only — the agent can view this file but cannot change it'}`}><File size={12}/>{resource.label}<span className="sr-only">{`${resource.path} · ${resource.writable?'Approved writes allowed':'Read only — the agent can view this file but cannot change it'}`}</span>{!resource.writable&&<Lock size={10} aria-label="Read only" className="resource-chip-readonly"/>}{onRemoveResource&&<button type="button" className="resource-chip-remove" aria-label={`Remove resource ${resource.label}`} title={removeTitle} disabled={Boolean(removeBlocked)} aria-disabled={Boolean(removeBlocked)||undefined} onClick={()=>remove(resource)}><X size={10}/></button>}</span>)}
  {[...leaving].map(id=>{const resource=cache.current.get(id);return resource?<span key={id} className="resource-chip" data-leaving aria-hidden="true" onAnimationEnd={()=>{cache.current.delete(id);setLeaving(previous=>{const next=new Set(previous);next.delete(id);return next;});}}><File size={12}/>{resource.label}</span>:null;})}
  {excerpts.map(excerpt=><TerminalExcerpt key={excerpt.id} excerpt={excerpt} disabled={disabled||!onEditExcerpt||!onRemoveExcerpt} onEdit={text=>onEditExcerpt!(excerpt.id,text)} onRemove={()=>onRemoveExcerpt!(excerpt.id)} timeFormat={timeFormat}/>)}
 </div></div></div>}</>;
}
