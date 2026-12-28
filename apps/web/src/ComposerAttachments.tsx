import {File,Lock,X} from 'lucide-react';
import {useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import type {ResourceGrant} from '../../../packages/contracts';
import './composer-entry.css';
import {TerminalExcerpt} from './TerminalExcerpt';
import {PastedTextChip} from './PastedText';
import type {PastedText} from './pasted-text';
import type {TimeFormat} from './time-format';
import type {TerminalExcerpt as Excerpt} from './terminal-excerpts';
import {animateTask,reducedMotion} from './task-motion';

const artifactSource=(resource:ResourceGrant)=>resource.provenance?.kind==='artifact'?resource.provenance:null;

// An attached copy lives in an app folder whose path tells the reader nothing.
const resourceNote=(resource:ResourceGrant)=>`${resource.kind==='attachment'?resource.label:resource.path} · ${resource.writable?'Approved writes allowed':'Read only: the agent can view this file but cannot change it'}`;

export type ArtifactAttachNoticeState = {
 resource: ResourceGrant;
 sourceTitle: string;
 error?: string;
 exiting?: boolean;
};

export function useArtifactAttachNotice({
 onRemoveResource,
 removeBlocked,
 dismissMs = 8000,
}: {
 onRemoveResource?: (resource: ResourceGrant) => Promise<void>;
 removeBlocked?: 'read-only' | 'archived';
 dismissMs?: number;
}) {
 const [notice, setNotice] = useState<ArtifactAttachNoticeState | null>(null);
 const [announcement, setAnnouncement] = useState('');
 const [paused, setPaused] = useState(false);
 const [undoing, setUndoing] = useState(false);
 const remainingRef = useRef(dismissMs);
 const startedAtRef = useRef<number | null>(null);
 const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

 const clearExitTimer = useCallback(() => {
  if (exitTimerRef.current !== null) { clearTimeout(exitTimerRef.current); exitTimerRef.current = null; }
 }, []);

 const dismiss = useCallback(() => {
  clearExitTimer();
  setNotice(current => {
   if (!current) return null;
   if (reducedMotion()) return null;
   exitTimerRef.current = setTimeout(() => { exitTimerRef.current = null; setNotice(null); }, 150);
   return { ...current, exiting: true };
  });
 }, [clearExitTimer]);

 useEffect(() => clearExitTimer, [clearExitTimer]);

 useEffect(() => {
  if (!notice || notice.exiting || notice.error || paused || undoing) return;
  startedAtRef.current = Date.now();
  const wait = Math.max(0, remainingRef.current);
  const timer = setTimeout(() => { remainingRef.current = 0; dismiss(); }, wait);
  return () => {
   clearTimeout(timer);
   if (startedAtRef.current !== null) {
    remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAtRef.current));
    startedAtRef.current = null;
   }
  };
 }, [notice, paused, undoing, dismiss]);

 const announce = useCallback((text: string) => {
  setAnnouncement('');
  setTimeout(() => setAnnouncement(text), 0);
 }, []);

 const showAttached = useCallback((resource: ResourceGrant) => {
  const source = artifactSource(resource);
  if (!source) return;
  clearExitTimer();
  remainingRef.current = dismissMs;
  setPaused(false);
  setUndoing(false);
  setNotice({ resource, sourceTitle: source.artifactTitle });
 }, [clearExitTimer, dismissMs]);

 const removeResource = useCallback(async (resource: ResourceGrant) => {
  if (!onRemoveResource || removeBlocked) return;
  const source = artifactSource(resource);
  setUndoing(true);
  try {
   await onRemoveResource(resource);
   clearExitTimer();
   setNotice(current => (current?.resource.id === resource.id ? null : current));
   announce(source ? `${resource.label} removed` : `Removed ${resource.label}`);
  } catch {
   if (source) {
    clearExitTimer();
    setNotice({ resource, sourceTitle: source.artifactTitle, error: `Could not remove ${resource.label}. Try again.` });
   }
  } finally {
   setUndoing(false);
  }
 }, [onRemoveResource, removeBlocked, clearExitTimer, announce]);

 const pause = useCallback(() => setPaused(true), []);
 const resume = useCallback(() => setPaused(false), []);

 return { notice, announcement, undoing, showAttached, removeResource, dismiss, pause, resume };
}

export function ComposerAttachNotice({
 notice,
 undoing = false,
 removeBlocked,
 onUndo,
 onPause,
 onResume,
}: {
 notice: ArtifactAttachNoticeState | null;
 undoing?: boolean;
 removeBlocked?: 'read-only' | 'archived';
 onUndo: (resource: ResourceGrant) => void;
 onPause: () => void;
 onResume: () => void;
}) {
 if (!notice) return null;
 const isError = Boolean(notice.error);
 return <div
  className="composer-attach-notice"
  data-state={notice.exiting ? 'exiting' : 'open'}
  data-error={isError || undefined}
  role={isError ? 'alert' : undefined}
  onMouseEnter={onPause}
  onMouseLeave={onResume}
  onFocus={onPause}
  onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onResume(); }}
 >
  <span className="composer-attach-notice-text">
   {isError ? notice.error : `Attached ${notice.resource.label} from ${notice.sourceTitle}`}
  </span>
  {!removeBlocked && <button
   type="button"
   className="composer-attach-notice-undo"
   disabled={undoing}
   onClick={() => onUndo(notice.resource)}
  >Undo</button>}
 </div>;
}

type Attachment = {id:string;resource:ResourceGrant;excerpt?:never;paste?:never}|{id:string;excerpt:Excerpt;resource?:never;paste?:never}|{id:string;paste:PastedText;resource?:never;excerpt?:never};
function AttachmentItem({leaving,children,onExit}:{leaving:boolean;children:ReactNode;onExit:()=>void}) {
 const element=useRef<HTMLDivElement>(null),finish=useRef(onExit),interrupted=useRef<Keyframe|undefined>(undefined);
 finish.current=onExit;
 useLayoutEffect(()=>{
  const node=element.current!,style=getComputedStyle(node);
  const geometry={width:style.width,paddingLeft:style.paddingLeft,paddingRight:style.paddingRight,marginRight:style.marginRight};
  const from=interrupted.current??(leaving?{opacity:1,transform:'scale(1)',...geometry}:{opacity:0,transform:'scale(.96)'});
  const to=leaving?{opacity:0,transform:'scale(1)',width:'0px',paddingLeft:'0px',paddingRight:'0px',marginRight:'0px'}:{opacity:1,transform:'scale(1)',...geometry};
  interrupted.current=undefined;
  const animation=node.closest('.app-shell')?.getAttribute('data-panel-animations')==='false'?undefined:animateTask(node,[from,to],0,{duration:leaving?'--ui-motion-remove':'--ui-motion-insert',easing:leaving?'--ui-ease-move':'--ui-ease-enter'});
  let active=true;
  const done=()=>{if(active&&leaving)finish.current();};
  if(animation)void animation.finished.then(done).catch(()=>{});else done();
  return()=>{
   active=false;
   if(animation?.playState==='running'||animation?.playState==='paused'){
    const current=getComputedStyle(node);
    interrupted.current={opacity:current.opacity,transform:current.transform,width:current.width,paddingLeft:current.paddingLeft,paddingRight:current.paddingRight,marginRight:current.marginRight};
   }
   animation?.cancel();
  };
 },[leaving]);
 return <div ref={element} className="composer-attachment-item" data-leaving={leaving||undefined} aria-hidden={leaving||undefined} inert={leaving}>{children}</div>;
}

const announceAdded=(arrived:readonly ResourceGrant[]):string=>{
 if(arrived.length===1){const first=arrived[0]!;return artifactSource(first)?`${first.label} added to attachments`:`Attached ${first.label}`;}
 const prefix=`Attached ${arrived.length} resources: `;
 let names='',count=0;
 for(const resource of arrived){const piece=(count?', ':'')+resource.label;const suffix=count+1<arrived.length?`, and ${arrived.length-count-1} more`:'';if((prefix+names+piece).length+(count+1<arrived.length?suffix.length:0)>200)break;names+=piece;count++;}
 const rest=arrived.length-count;
 return prefix+names+(rest>0?`, and ${rest} more`:'');
};
export function ComposerAttachments({resources,excerpts=[],pastes=[],disabled=false,onEditExcerpt,onRemoveExcerpt,onEditPaste,onRemovePaste,onInsertPaste,onRemoveResource,onArtifactAttached,externalAnnouncement,announceRemovalExternally=false,removeBlocked,timeFormat}:{resources:readonly ResourceGrant[];excerpts?:readonly Excerpt[];pastes?:readonly PastedText[];disabled?:boolean;onEditExcerpt?:(id:string,text:string)=>Promise<void>;onRemoveExcerpt?:(id:string)=>Promise<void>;onEditPaste?:(id:string,text:string)=>Promise<void>;onRemovePaste?:(id:string)=>Promise<void>;onInsertPaste?:(id:string,text:string)=>void;onRemoveResource?:(resource:ResourceGrant)=>Promise<void>;onArtifactAttached?:(resource:ResourceGrant)=>void;externalAnnouncement?:string;announceRemovalExternally?:boolean;removeBlocked?:'read-only'|'archived';timeFormat?:TimeFormat}) {
 const baseId=useId();
 const granted=resources.filter(resource=>resource.kind!=='project'&&!resource.consumedByInputId);
 const attachments:Attachment[]=[...granted.map(resource=>({id:'resource:'+resource.id,resource})),...excerpts.map(excerpt=>({id:'excerpt:'+excerpt.id,excerpt})),...pastes.map(paste=>({id:'paste:'+paste.id,paste}))];
 // Keep recently removed chips mounted long enough for their exit animation.
 const cache=useRef(new Map<string,Attachment>()),firstRun=useRef(true),onArtifactAttachedRef=useRef(onArtifactAttached),[leaving,setLeaving]=useState<ReadonlySet<string>>(new Set());
 onArtifactAttachedRef.current=onArtifactAttached;
 useLayoutEffect(()=>{
  const previous=new Set(cache.current.keys());
  const now=new Set(attachments.map(attachment=>attachment.id));
  for(const attachment of attachments)cache.current.set(attachment.id,attachment);
  if(!firstRun.current){
   const arrived=granted.filter(resource=>!previous.has('resource:'+resource.id));
   if(arrived.length){
    const text=announceAdded(arrived);setAdded('');setRemoved('');setTimeout(()=>setAdded(text),0);
    const artifactArrived=arrived.filter(resource=>artifactSource(resource)!==null);
    if(artifactArrived.length)onArtifactAttachedRef.current?.(artifactArrived[artifactArrived.length-1]!);
   }
  }
  firstRun.current=false;
  const fresh=[...cache.current.keys()].filter(id=>!now.has(id)&&!leaving.has(id));
  const back=[...leaving].filter(id=>now.has(id));
  if(fresh.length||back.length)setLeaving(previous=>{const next=new Set(previous);for(const id of fresh)next.add(id);for(const id of back)next.delete(id);return next;});
 },[attachments]);
 const [removed,setRemoved]=useState(''),[added,setAdded]=useState('');
 useEffect(()=>{if(externalAnnouncement){setAdded('');setRemoved('');}},[externalAnnouncement]);
 const remove=(resource:ResourceGrant)=>{
  if(!onRemoveResource||removeBlocked)return;
  if(announceRemovalExternally){void onRemoveResource(resource);return;}
  void onRemoveResource(resource).then(()=>{const text=artifactSource(resource)?`${resource.label} removed`:`Removed ${resource.label}`;setAdded('');setRemoved('');setTimeout(()=>setRemoved(text),0);}).catch(()=>{});
 };
 const current=new Set(attachments.map(item=>item.id));
 const retained=[...attachments,...[...cache.current.values()].filter(item=>!current.has(item.id))];
 // The row itself exits on its own 180ms tween, slightly longer than a leaving chip.
 // Arming during render keeps the same node mounted: a remounted band starts
 // already-closed, so no transition runs and the row could never unmount.
 const empty=!retained.length,[seenEmpty,setSeenEmpty]=useState(empty),[rowClosing,setRowClosing]=useState(false);
 if(seenEmpty!==empty){
  setSeenEmpty(empty);
  const animated=!reducedMotion()&&document.querySelector('.app-shell')?.getAttribute('data-panel-animations')!=='false';
  if(empty&&animated)setRowClosing(true);else if(rowClosing)setRowClosing(false);
 }
 const removeTitle=removeBlocked==='read-only'?'Removal unavailable: thread is read-only':removeBlocked==='archived'?'Removal unavailable: thread is archived':'Remove resource';
 const statusText=[externalAnnouncement,removed,added].filter(Boolean).join(' ');
 return <><span role="status" className="sr-only">{statusText}</span>{empty&&!rowClosing?null:<div className="composer-attachment-band" data-state={empty?'closed':'open'} role="group" aria-label="Attachments" onTransitionEnd={event=>{if(event.propertyName==='grid-template-rows'&&empty)setRowClosing(false);}}><div className="composer-attachment-clip"><div className="resource-strip">
  {retained.map(item=>{const outgoing=!current.has(item.id);const source=item.resource?artifactSource(item.resource):null;const provenanceId=source?`${baseId}-provenance-${item.resource!.id}`:undefined;return <AttachmentItem key={item.id} leaving={outgoing} onExit={()=>{cache.current.delete(item.id);setLeaving(previous=>{const next=new Set(previous);next.delete(item.id);return next;});}}>{item.resource?<span className="resource-chip" data-leaving={outgoing||undefined} data-source={source?'artifact':undefined} aria-hidden={outgoing||undefined} aria-describedby={provenanceId} title={source?`${item.resource.label} · Added by "${source.artifactTitle}"`:resourceNote(item.resource)}><File size={12}/><span className="resource-chip-label">{item.resource.label}</span>{source&&<span id={provenanceId} className="sr-only">{`Added by "${source.artifactTitle}"`}</span>}<span className="sr-only">{resourceNote(item.resource)}</span>{!item.resource.writable&&<Lock size={10} aria-label="Read only" className="resource-chip-readonly"/>}{onRemoveResource&&!outgoing&&<button type="button" className="resource-chip-remove" aria-label={`Remove resource ${item.resource.label}`} aria-describedby={provenanceId} title={removeTitle} disabled={Boolean(removeBlocked)} aria-disabled={Boolean(removeBlocked)||undefined} onClick={()=>remove(item.resource!)}><X size={10}/></button>}</span>:item.excerpt?<TerminalExcerpt excerpt={item.excerpt} disabled={disabled||!onEditExcerpt||!onRemoveExcerpt} onEdit={text=>onEditExcerpt!(item.excerpt!.id,text)} onRemove={()=>onRemoveExcerpt!(item.excerpt!.id)} timeFormat={timeFormat}/>:<PastedTextChip paste={item.paste!} disabled={disabled||!onEditPaste||!onRemovePaste||!onInsertPaste} onEdit={text=>onEditPaste!(item.paste!.id,text)} onRemove={()=>onRemovePaste!(item.paste!.id)} onInsert={text=>onInsertPaste!(item.paste!.id,text)}/>}</AttachmentItem>;})}
 </div></div></div>}</>;
}
