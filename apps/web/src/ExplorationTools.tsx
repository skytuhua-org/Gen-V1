import {useContext,useEffect,useId,useLayoutEffect,useMemo,useRef,useState,type KeyboardEvent} from 'react';
import {ToolContentPortal} from '../../../packages/ui-shell/ToolDock';
import {useStateStore,type ComponentRegistry,type ComponentRenderProps} from '@json-render/react';
import {mapData} from '../../../packages/ui-catalog/workflow';
import {ArrowDown,CalendarDays,Check,ChevronRight,Filter,MapPin,Plus,Search,Trash2} from 'lucide-react';
import {EXPLORATION_SCHEMAS,EXPLORATION_DATA_SCHEMAS,boundedExplorationData,readAnnotationState,type AnnotationState,type LogData,type ScheduleData} from '../../../packages/ui-catalog/exploration';
import {artifactSourceContent,openArtifactSourceLink} from './artifact-source';
import {ArtifactInline,ArtifactTitle,LinkedVisit,inputPath,statePath,useTaskAction} from './task-context';
import {useDocumentEvidence} from './document-evidence';
import {ImageFeedbackTarget} from './ImageCompare';
import {animateTask,MotionRegion} from './task-motion';
import {useSecureArtifact} from './secure-artifact-context';
import {isComposing} from '../../../packages/ui-shell/list-navigation';
import {Select} from '../../../packages/ui-shell/Select';
import './exploration-tools.css';

import {object,accent,useEntryOrnament} from './artifact-shared';
const clamp=(value:number)=>Math.max(0,Math.min(1,value));
function Source({text}:{text?:string}){const source=artifactSourceContent(text);return source?<details className="exploration-source"><summary>Source</summary>{source.kind==='link'?<a href={source.text} target="_blank" rel="noopener" onClick={event=>openArtifactSourceLink(event,source.text)}>{source.text}</a>:<p>{source.text}</p>}</details>:null;}
function Heading({title,detail}:{title?:string;detail?:string}){const outer=useContext(ArtifactTitle);return title&&title!==outer||detail?<header className="exploration-heading">{title&&title!==outer?<h3>{title}</h3>:<span/>}{detail&&<span>{detail}</span>}</header>:null;}
function useSelectionMotion(identity:string|null|undefined){const ref=useRef<HTMLDivElement>(null),previous=useRef(identity);useEffect(()=>{const changed=previous.current!==identity;previous.current=identity;if(!changed)return;const motion=animateTask(ref.current,[{opacity:.65,transform:'translateY(4px)'},{opacity:1,transform:'translateY(0)'}],190);return()=>motion?.cancel();},[identity]);return ref;}

type AnnotatorProps={resourceId:string;alt:string;stateKey:string;title?:string;actionId?:string;actionLabel?:string};
function AnnotationCanvas({p,value,read,change,workbench}:{p:AnnotatorProps;value:AnnotationState;read:()=>AnnotationState;change:(value:AnnotationState)=>void;workbench?:{element:HTMLDivElement|null}}){
 const [imageReady,setReady]=useState(false),[error,setError]=useState(''),[retry,setRetry]=useState(0),action=useTaskAction(),stage=useRef<HTMLDivElement>(null),detail=useSelectionMotion(value.selectedId);
 const ready=workbench?Boolean(workbench.element):imageReady;
 const selected=value.annotations.find(pin=>pin.id===value.selectedId),count=value.annotations.length;
 useEffect(()=>{if(workbench||ready||error)return;const timeout=setTimeout(()=>setError('The image is taking too long to load. Check access and retry.'),15000);return()=>clearTimeout(timeout);},[workbench,ready,error,retry]);
 const add=(x=.5,y=.5)=>{const current=read();if(!ready||current.annotations.length>=32)return;const id='pin_'+crypto.randomUUID();change({...current,selectedId:id,annotations:[...current.annotations,{id,x:clamp(x),y:clamp(y),text:''}]});requestAnimationFrame(()=>{const pin=stage.current?.querySelector<HTMLButtonElement>(`[data-pin-id="${id}"]`);pin?.scrollIntoView({block:'nearest'});pin?.focus({preventScroll:true});});};
 const patch=(update:Partial<AnnotationState['annotations'][number]>)=>{const current=read();if(current.selectedId)change({...current,annotations:current.annotations.map(pin=>pin.id===current.selectedId?{...pin,...update}:pin)});};
 const move=(event:KeyboardEvent<HTMLButtonElement>)=>{const current=read(),pin=current.annotations.find(item=>item.id===current.selectedId);if(!pin||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();const delta=event.shiftKey ? .05 : .01;patch({x:clamp(pin.x+(event.key==='ArrowRight'?delta:event.key==='ArrowLeft'?-delta:0)),y:clamp(pin.y+(event.key==='ArrowDown'?delta:event.key==='ArrowUp'?-delta:0))});};
 const submit=()=>{const current=read();if(!p.actionId||!current.annotations.length)return;if(current.annotations.some(pin=>!pin.text.trim())){setError('Add feedback to every pin before sending.');return;}setError('');void action.run(p.actionId,{resourceId:p.resourceId,annotations:current.annotations});};
 useEntryOrnament(stage,ready,element=>{const mark=document.createElement('span');mark.className='annotation-entry-mark';mark.setAttribute('aria-hidden','true');mark.innerHTML='<i class="i-top"></i><i class="i-side"></i>';element.append(mark);return [animateTask(mark.querySelector('.i-top'),[{transform:'scaleX(0)'},{transform:'scaleX(1)'}],140),animateTask(mark.querySelector('.i-side'),[{transform:'scaleY(0)'},{transform:'scaleY(1)'}],140)].filter((item):item is Animation=>Boolean(item));});
 const canvas=<div ref={stage} className="annotation-image" data-ready={ready}>
   <button type="button" className="annotation-image-button" aria-label="Add pin to image" disabled={!ready||count>=32} onClick={event=>{if(event.detail===0){add();return;}const bounds=event.currentTarget.getBoundingClientRect();if(bounds.width&&bounds.height)add((event.clientX-bounds.left)/bounds.width,(event.clientY-bounds.top)/bounds.height);}}>
   {!workbench&&<img key={retry} src={`/api/resources/${encodeURIComponent(p.resourceId)}/content`} alt={p.alt} draggable={false} onLoad={event=>{if(!event.currentTarget.naturalWidth||!event.currentTarget.naturalHeight){setError('This resource is not a readable image.');return;}setError('');setReady(true);}} onError={()=>{setReady(false);setError('The image is unavailable. Check its grant and retry.');}}/>}
   </button>
   {ready&&value.annotations.map((pin,index)=><button type="button" key={pin.id} data-pin-id={pin.id} className="annotation-pin" aria-label={`Pin ${index+1}`} aria-pressed={pin.id===value.selectedId} title={pin.text||`Pin ${index+1}`} style={{left:`${pin.x*100}%`,top:`${pin.y*100}%`}} onClick={event=>{event.stopPropagation();change({...value,selectedId:pin.id});}} onKeyDown={move}>{index+1}</button>)}
  </div>;
 return <><div className="annotation-toolbar"><span>{count} {count===1?'pin':'pins'}</span><button type="button" className="secondary" disabled={!ready||count>=32} onClick={()=>add()}><Plus size={14}/>Add pin</button></div>
  {workbench&&<ToolContentPortal target={workbench.element}>{canvas}</ToolContentPortal>}
  <div className="annotation-layout">
   {!workbench&&<div className="annotation-image-wrap">{canvas}{!ready&&!error&&<p className="exploration-empty" role="status">Loading image…</p>}</div>}
  <div className="annotation-detail" ref={detail}>{selected?<><div className="annotation-detail-heading"><strong>Pin {value.annotations.indexOf(selected)+1}</strong><button type="button" className="icon-button" aria-label="Delete selected pin" onClick={()=>{const annotations=value.annotations.filter(pin=>pin.id!==selected.id);change({...value,selectedId:annotations[0]?.id??null,annotations});}}><Trash2 size={14}/></button></div><label className="exploration-field"><span>Feedback</span><textarea aria-label="Pin feedback" value={selected.text} maxLength={800} rows={5} placeholder="What should change here?" onChange={event=>{setError('');patch({text:event.target.value});}}/></label><p className="exploration-hint">Arrow keys move the selected pin.</p></>:<div className="annotation-empty"><MapPin size={22}/><p>Click the image or add a pin.</p></div>}
   {count>0&&<ol className="annotation-list">{value.annotations.map((pin,index)=><li key={pin.id}><button type="button" aria-label={`Select pin ${index+1}`} aria-current={pin.id===value.selectedId?'true':undefined} onClick={()=>change({...value,selectedId:pin.id})}><span>{index+1}</span><span>{pin.text||'Add feedback'}</span><ChevronRight size={12}/></button></li>)}</ol>}
  </div></div>
  {value.previous?.annotations.length? <details className="exploration-source"><summary>Previous image feedback</summary><ol>{value.previous.annotations.map(pin=><li key={pin.id}>{pin.text||'Pin without a note'}</li>)}</ol></details>:null}
  {(error||action.error)&&<p className="error-text" role="status">{error||action.error}{!workbench&&!ready&&<button type="button" className="quiet" onClick={()=>{setError('');setReady(false);setRetry(value=>value+1);}}>Retry image</button>}</p>}
  {p.actionId&&<footer className="exploration-footer"><button type="button" className="primary" disabled={action.busy||!ready||!count} onClick={submit}>{action.busy?'Sending…':p.actionLabel??'Send feedback'}</button></footer>}
 </>;
}
function ImageAnnotator({element:{props}}:ComponentRenderProps){
 const p=EXPLORATION_SCHEMAS.ImageAnnotator.parse(props),store=useStateStore(),evidence=useDocumentEvidence(),workbench=useContext(ImageFeedbackTarget);
 const grant=evidence?.resources.find(item=>item.id===p.resourceId&&item.threadId===evidence.threadId&&['file','attachment'].includes(item.kind));
 const identity=grant?JSON.stringify([grant.id,grant.path,grant.identity?.dev??null,grant.identity?.ino??null]):null;
 const [source,setSource]=useState<{key:string;hash?:string;error?:boolean}|null>(null);
 useEffect(()=>{let active=true;if(!identity){setSource(null);return;}void crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity)).then(bytes=>{if(active)setSource({key:identity,hash:Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('')});}).catch(()=>{if(active)setSource({key:identity,error:true});});return()=>{active=false;};},[identity]);
 if(workbench&&workbench.resourceId!==p.resourceId)return <p role="status" className="error-text">Image feedback requires the comparison’s after image.</p>;
 if(!grant)return <p role="status" className="error-text">This image is not available to this thread. Attach it again to add feedback.</p>;
 if(!source||source.key!==identity)return <p role="status">Opening image feedback…</p>;
 if(!source.hash)return <p role="status" className="error-text">The image source could not be verified. Reload to try again.</p>;
 const value=readAnnotationState(store.get(statePath(p.stateKey)),p.resourceId,source.hash);
 return <section className="exploration-tools image-annotator" aria-label={p.title??'Image feedback'}><Heading title={p.title}/><AnnotationCanvas key={source.hash} p={p} value={value} read={()=>readAnnotationState(store.get(statePath(p.stateKey)),p.resourceId,source.hash)} change={value=>store.set(statePath(p.stateKey),value)} workbench={workbench??undefined}/></section>;
}

type ScheduleFormats={day:Intl.DateTimeFormat;date:Intl.DateTimeFormat;time:Intl.DateTimeFormat;range:Intl.DateTimeFormat};
const scheduleFormats=new Map<string,ScheduleFormats>();
function formatsFor(timeZone:string){let formats=scheduleFormats.get(timeZone);if(!formats){formats={day:new Intl.DateTimeFormat('en',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}),date:new Intl.DateTimeFormat(undefined,{timeZone,weekday:'short',month:'short',day:'numeric'}),time:new Intl.DateTimeFormat(undefined,{timeZone,hour:'numeric',minute:'2-digit'}),range:new Intl.DateTimeFormat(undefined,{timeZone,year:'numeric',month:'short',day:'numeric'})};scheduleFormats.set(timeZone,formats);}return formats;}
function isWindowForPlace(slot:ScheduleData['slots'][number],placeId:string | null | undefined) {
 return placeId===undefined||!slot.placeIds||(placeId!==null&&slot.placeIds.includes(placeId));
}
function scheduleLayout(data:ScheduleData|null,placeId?:string | null){
 const slots=data?data.slots.filter(slot=>isWindowForPlace(slot,placeId)).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)):[],groups=new Map<string,ScheduleData['slots']>(),datesById=new Map<string,string>();
 if(data){const format=formatsFor(data.timeZone).day;for(const slot of slots){const parts=format.formatToParts(new Date(slot.start)),part=(name:string)=>parts.find(item=>item.type===name)?.value,date=`${part('year')}-${part('month')}-${part('day')}`;datesById.set(slot.id,date);const group=groups.get(date)??[];group.push(slot);groups.set(date,group);}}
 const hour=60*60*1000;
 const days=Array.from(groups,([date,group])=>{
  const start=Math.floor(Date.parse(group[0].start)/hour)*hour;
  const end=Math.ceil(Math.max(...group.map(slot=>Date.parse(slot.end)))/hour)*hour;
  return {date,group,start,span:end-start};
 });
 // Each date has its own clock origin but shares the same visual time scale.
 const span=Math.max(hour,...days.map(day=>day.span));
 return {slots,days,datesById,span};
}
function slotTime(slot:ScheduleData['slots'][number],format:Intl.DateTimeFormat,date:Intl.DateTimeFormat){
 const start=new Date(slot.start),end=new Date(slot.end);
 return `${format.format(start)} – ${date.format(start)!==date.format(end)?`${date.format(end)}, `:''}${format.format(end)}`;
}
const durationFormat=new Intl.NumberFormat(undefined,{maximumFractionDigits:1});
const logTimeFormat=new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'UTC'});
function slotDuration(slot:ScheduleData['slots'][number]){
 const minutes=(Date.parse(slot.end)-Date.parse(slot.start))/60000;
 if(minutes<60)return `${durationFormat.format(minutes)} min`;
 const hours=Math.floor(minutes/60),remaining=minutes-hours*60;
 return `${hours} hr${remaining?` ${durationFormat.format(remaining)} min`:''}`;
}
function proposedWindow(slot:ScheduleData['slots'][number],timeZone:string,place?:{id:string;label:string}) {
 return JSON.stringify([slot.id,slot.start,slot.end,timeZone,slot.availability,place?.id,place?.label]);
}
function visitPlace(raw:unknown,selectedId:unknown) {
 if(!raw||typeof raw!=='object'||!('points' in raw)||!Array.isArray(raw.points)||raw.points.length>60||
  'routes' in raw&&(!Array.isArray(raw.routes)||raw.routes.length>20||raw.routes.some(route=>route&&Array.isArray(route.pointIds)&&route.pointIds.length>60)))return undefined;
 const parsed=mapData.safeParse(raw);
 return parsed.success?parsed.data.points.find(point=>point.id===selectedId):undefined;
}
function SchedulePicker({element:{props}}:ComponentRenderProps){
 const p=EXPLORATION_SCHEMAS.SchedulePicker.parse(props),store=useStateStore(),id=useId(),raw=store.get(inputPath(p.dataBinding)),[selectionError,setSelectionError]=useState('');
 const artifact=useSecureArtifact();
 const linkedVisit=useContext(LinkedVisit)&&Boolean(p.visit);
 const offeredProposal=!p.visit&&p.actionId!==undefined&&artifact?.agentActionIds?.includes(p.actionId)===true;
 const anchoredProposal=linkedVisit||offeredProposal;
 const offerScope=offeredProposal?(artifact?.active===false||artifact?.editable===false?null:
  JSON.stringify([artifact?.threadId,artifact?.artifactId,artifact?.revision,p.actionId,p.dataBinding,p.stateKey])):undefined;
 const action=useTaskAction(offerScope);
 const parsed=useMemo(()=>boundedExplorationData('SchedulePicker',raw)?EXPLORATION_DATA_SCHEMAS.SchedulePicker.safeParse(raw):null,[raw]);
 const data=parsed?.success?parsed.data:null,saved=object(store.get(statePath(p.stateKey)));
 const places=p.visit?store.get(inputPath(p.visit.placesBinding)):undefined,placeId=p.visit?store.get(statePath(p.visit.placeStateKey)):undefined;
 const place=useMemo(()=>visitPlace(places,placeId),[places,placeId]);
 const visitPlaceId=p.visit?place?.id??null:undefined;
 const {slots,days,datesById,span}=useMemo(()=>scheduleLayout(data,visitPlaceId),[data,visitPlaceId]);
 const selected=slots.find(slot=>slot.id===saved.selectedId);
 const filteredSelection=Boolean(p.visit&&!selected&&data?.slots.some(slot=>slot.id===saved.selectedId));
 const [acceptedWindow,setAcceptedWindow]=useState<string>();
 const [sendingSummary,setSendingSummary]=useState<{placeLabel?:string;details:string;owner?:string | null}>();
 const receipt=useRef<HTMLSpanElement>(null),slotCue=useRef<Animation|undefined>(undefined),animatedWindow=useRef<string|undefined>(undefined);
 const eligible=selected&&selected.availability!=='unavailable'&&(!p.visit||Boolean(place));
 const selectionKey=data&&selected&&eligible?proposedWindow(selected,data.timeZone,place):undefined;
 const offerIdentity=offerScope&&selectionKey?JSON.stringify([offerScope,selectionKey]):undefined;
 const activeOffer=useRef(offerIdentity),offerVersion=useRef(0);
 // An earlier request cannot acknowledge a selection that was withdrawn and restored.
 useLayoutEffect(()=>{
  if(activeOffer.current===offerIdentity)return;
  activeOffer.current=offerIdentity;
  offerVersion.current++;
  if(offeredProposal)setAcceptedWindow(undefined);
 },[offerIdentity,offeredProposal]);
 const proposalIdentity=offeredProposal?offerIdentity:selectionKey;
 const proposed=Boolean(proposalIdentity&&proposalIdentity===acceptedWindow);
 const showReceipt=proposed&&(!anchoredProposal||!action.busy);
 useEffect(()=>{
  if(!showReceipt||linkedVisit&&animatedWindow.current===selectionKey)return;
  if(linkedVisit)animatedWindow.current=selectionKey;
  const motion=animateTask(receipt.current,[{opacity:.45},{opacity:1}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
  return ()=>motion?.cancel();
 },[showReceipt,linkedVisit,selectionKey]);
 const list=useRef<HTMLDivElement>(null);
 useEntryOrnament(list,Boolean(data),element=>{const mark=element.querySelector<HTMLElement>('.schedule-interval:not(.is-unavailable) .schedule-interval-band');return mark?[animateTask(mark,[{opacity:.55},{opacity:1}],120)!].filter(Boolean):[];});
 if(!data)return <p className="exploration-empty" role="status">Time slots are unavailable from the connected source.</p>;
 const save=(patch:Record<string,unknown>)=>{setSelectionError('');store.set(statePath(p.stateKey),{...object(store.get(statePath(p.stateKey))),...patch});};
 const choose=(slot:ScheduleData['slots'][number],target?:HTMLElement|null)=>{
  if(slot.availability==='unavailable'||slot.id===selected?.id)return;
  save({selectedId:slot.id,visibleDate:datesById.get(slot.id)});
  slotCue.current?.cancel();
  const marker=target?.querySelector(p.visit?'.schedule-choice':'.schedule-interval-band');
  slotCue.current=accent(marker??null,[{opacity:.56},{opacity:1}],160);
 };
 const slotKeyboard=(event:KeyboardEvent<HTMLButtonElement>,index:number)=>{if(isComposing(event)||!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const available=slots.filter(slot=>slot.availability!=='unavailable');if(!available.length)return;const current=available.findIndex(slot=>slot.id===slots[index].id),next=event.key==='Home'?0:event.key==='End'?available.length-1:(current+(['ArrowDown','ArrowRight'].includes(event.key)?1:-1)+available.length)%available.length;const target=event.currentTarget.closest('.schedule-slots')?.querySelector<HTMLButtonElement>(`[data-slot-index="${slots.indexOf(available[next])}"]`);choose(available[next],target);target?.focus();};
 const {date:dateFormat,time:timeFormat,range:rangeDateFormat}=formatsFor(data.timeZone);
 const submit=async()=>{
  if(!p.actionId||action.busy||(anchoredProposal&&(!eligible||proposed))||offerScope===null)return;
  const currentData=store.get(inputPath(p.dataBinding));
  const latest=boundedExplorationData('SchedulePicker',currentData)?EXPLORATION_DATA_SCHEMAS.SchedulePicker.safeParse(currentData):null;
  const current=latest?.success?latest.data.slots.find(slot=>slot.id===object(store.get(statePath(p.stateKey))).selectedId):null;
  const currentPlace=p.visit?visitPlace(store.get(inputPath(p.visit.placesBinding)),store.get(statePath(p.visit.placeStateKey))):undefined;
  if(!latest?.success||!current||current.availability==='unavailable'){setSelectionError('This window changed. Choose an available time before submitting.');return;}
  if(p.visit&&!currentPlace){setSelectionError('Choose a place along the route before submitting.');return;}
  if(currentPlace&&!isWindowForPlace(current,currentPlace.id)){setSelectionError('Choose a window for the selected place before submitting.');return;}
  const submitted=proposedWindow(current,latest.data.timeZone,currentPlace);
  if(submitted!==selectionKey){setSelectionError('The proposed time or place changed. Review the updated selection before submitting.');return;}
  const currentFormats=formatsFor(latest.data.timeZone);
  const details=`${currentFormats.date.format(new Date(current.start))} · ${slotTime(current,currentFormats.time,currentFormats.range)} · ${slotDuration(current)}`;
  setSelectionError('');
  const request={placeLabel:currentPlace?.label,details,owner:offerScope},submittedVersion=offerVersion.current;
  setSendingSummary(request);
  const accepted=await action.run(p.actionId,{slotId:current.id,start:current.start,end:current.end,timeZone:latest.data.timeZone,...(currentPlace?{pointId:currentPlace.id}:{})});
  if(accepted&&(!offeredProposal||submittedVersion===offerVersion.current&&offerIdentity===activeOffer.current)){
   setAcceptedWindow(offeredProposal?offerIdentity:submitted);
  }
  setSendingSummary(previous=>previous===request?undefined:previous);
 };
 const selectedLabel=selected&&eligible?`${dateFormat.format(new Date(selected.start))} · ${slotTime(selected,timeFormat,rangeDateFormat)} · ${slotDuration(selected)}`:undefined;
 const pendingSummary=!offeredProposal||action.busy&&sendingSummary?.owner===offerScope?sendingSummary:undefined;
 const placeLabel=pendingSummary?pendingSummary.placeLabel:place?.label;
 const itinerary=pendingSummary?pendingSummary.details:selectedLabel;
 const phase=action.busy?'sending':showReceipt?'sent':'ready';
 const proposalLabels={ready:p.actionLabel??'Propose this time',sending:'Sending…',sent:p.visit?'Visit proposed':'Time proposed'};
 const proposalDisabled=action.busy||!eligible||proposed||offerScope===null;
 return <section className="exploration-tools schedule-picker" data-visit={Boolean(p.visit)} data-visit-proposal={linkedVisit||undefined} data-offer-proposal={offeredProposal||undefined} aria-label={p.visit?'Choose a visit window':data.title??'Choose a time'}><Heading title={p.visit?'Choose a visit window':data.title} detail={data.timeZone}/>
  {!slots.length?<p className="exploration-empty">{place?'No time windows were supplied for this place.':'No time windows were supplied.'}</p>:<div ref={list} className="schedule-slots" role="listbox" aria-label="Time windows">{days.map(({date,group,start},dayIndex)=>{
   const first=group[0],end=start+span;
   return <section key={date} className="schedule-day" role="group" aria-labelledby={`${id}-day-${dayIndex}`}>
    <div className="schedule-day-heading">
     <h4 id={`${id}-day-${dayIndex}`}><CalendarDays size={14} aria-hidden="true"/>{dateFormat.format(new Date(first.start))}</h4>
     <div className="schedule-time-axis" aria-hidden="true"><span>{timeFormat.format(new Date(start))}</span><span>{timeFormat.format(new Date(start+span/2))}</span><span>{timeFormat.format(new Date(end))}</span></div>
    </div>
    {group.map(slot=>{
     const index=slots.indexOf(slot),chosen=selected?.id===slot.id,disabled=slot.availability==='unavailable',firstAvailable=slots.findIndex(item=>item.availability!=='unavailable');
     const regular=slot.availability==='available',selectedTentative=chosen&&slot.availability==='tentative';
     const availability=<span id={`${id}-availability-${index}`} className={`schedule-availability is-${slot.availability}${offeredProposal&&regular?' sr-only':''}`}>
      {selectedTentative&&offeredProposal?<><span className="sr-only">Selected · </span>Tentative</>:
       disabled?'Unavailable':selectedTentative?'Selected · Tentative':regular?chosen&&!offeredProposal?'Selected':'Available':'Tentative'}
     </span>;
     return <div key={slot.id} className="schedule-window" data-selected={chosen}>
     <button type="button" role="option" className={`schedule-interval is-${slot.availability}`} aria-label={slot.label??slotTime(slot,timeFormat,rangeDateFormat)} aria-describedby={`${id}-slot-${index} ${id}-availability-${index}`} aria-selected={chosen} aria-disabled={disabled} disabled={disabled} data-slot-index={index} tabIndex={chosen&&!disabled||(!selected||selected.availability==='unavailable')&&firstAvailable===index?0:-1} onClick={event=>choose(slot,event.currentTarget)} onKeyDown={event=>slotKeyboard(event,index)}>
      <span className="schedule-slot-description">
       <span className="schedule-slot-label"><span className="schedule-choice" aria-hidden="true">{chosen&&<Check size={12}/>}</span>
        {offeredProposal?<span className="schedule-offer-label">{slot.label??'Time window'}{availability}</span>:slot.label??'Time window'}
       </span>
       <span className="schedule-slot-time" id={`${id}-slot-${index}`}><strong>{slotTime(slot,timeFormat,rangeDateFormat)}</strong><small>{slotDuration(slot)}</small></span>
      </span>
      <span className="schedule-interval-ruler" aria-hidden="true"><span className="schedule-interval-band" style={{left:`${(Date.parse(slot.start)-start)/span*100}%`,width:`${(Date.parse(slot.end)-Date.parse(slot.start))/span*100}%`}}>{chosen&&<Check size={15}/>}</span></span>
      {!offeredProposal&&availability}
     </button>
     {chosen&&slot.detail&&<p className="schedule-slot-detail">{slot.detail}</p>}
    </div>;})}
   </section>;
  })}</div>}
  {Boolean(saved.selectedId)&&!selected&&<p role="status" className="schedule-change-notice">{filteredSelection?'Choose a window for the selected place.':'The selected window is no longer supplied. Choose another.'}</p>}
  {selected?.availability==='unavailable'&&<p role="status" className="schedule-change-notice">This window is no longer available. Choose another.</p>}
  {p.actionId&&<footer className="exploration-footer schedule-proposal">
   <span className="schedule-proposal-selection" aria-live={anchoredProposal?undefined:'polite'}>
    {anchoredProposal?<>
     {placeLabel&&<strong>{placeLabel}</strong>}
     {itinerary?<span>{itinerary}</span>:linkedVisit&&!place&&slots.length>0?<span>Select a place on the map</span>:null}
    </>:<>
     {showReceipt&&<span className="schedule-proposal-receipt" ref={receipt}><Check size={13} aria-hidden="true"/>{p.visit?'Visit proposed':'Time proposed'}</span>}
     {sendingSummary?<span>{sendingSummary.placeLabel?`${sendingSummary.placeLabel} · ${sendingSummary.details}`:sendingSummary.details}</span>:<>
      {place&&<strong>{place.label}</strong>}
      <span>{selectedLabel??(p.visit&&!place?'Select a place on the map':'Select a time above')}</span>
     </>}
    </>}
   </span>
   {offeredProposal&&<Source text={data.source}/>}
   {anchoredProposal?<>
    <button type="button" className="primary schedule-proposal-action" aria-disabled={proposalDisabled||undefined}
     aria-busy={action.busy||undefined} aria-label={proposalLabels[phase]} data-phase={phase} onClick={()=>void submit()}>
     {Object.entries(proposalLabels).map(([key,label])=><span key={key} ref={key==='sent'?receipt:undefined}
      data-active={key===phase||undefined} aria-hidden="true">{label}</span>)}
    </button>
    <span className="sr-only" role="status">{showReceipt?proposalLabels.sent:''}</span>
   </>:<button type="button" className="primary" disabled={proposalDisabled} onClick={()=>void submit()}>{action.busy?'Sending…':proposalLabels.ready}</button>}
  </footer>}{(selectionError||action.error)&&<p role="status" className="error-text">{selectionError||action.error}</p>}{!offeredProposal&&<Source text={data.source}/>}
 </section>;
}

const levels=['error','warning','info','debug','unknown'] as const;
const COMPACT_INCIDENT_LIMIT=4;
type LogEvent=LogData['events'][number];
function readLogFilters({query,stream,levels:enabled}:Record<string,unknown>,incident:boolean){
 return {query:typeof query==='string'?query.slice(0,200):'',stream:incident&&typeof stream==='string'?stream.slice(0,160):'',
  activeLevels:Array.isArray(enabled)?levels.filter(level=>enabled.includes(level)):[...levels]};
}
function filterLogEvents(events:LogEvent[],{query,stream,activeLevels}:ReturnType<typeof readLogFilters>){
 const needle=query.toLowerCase();
 return events.filter(event=>activeLevels.includes(event.level)&&(!stream||event.stream===stream)&&
  (!needle||[event.message,event.detail,event.stream,event.correlationId].some(value=>value?.toLowerCase().includes(needle))));
}
function IncidentEvidence({event,outsideFilters,hadSelection,compact,headingId}:{event:LogEvent|undefined;outsideFilters:boolean;hadSelection:boolean;compact:boolean;headingId:string}){
 if(!event)return <p className="log-incident-empty">{hadSelection?'The selected event is no longer supplied.':'Select a supplied event to inspect its evidence.'}</p>;
 const rawDetail=event.detail&&<pre className="log-incident-detail">{event.detail}</pre>;
 return <>
  <header className="log-incident-heading">
   <span className={`log-event-level log-incident-level is-${event.level}`}>{event.level}</span>
   <h4 id={headingId}>{event.message}</h4>
   {outsideFilters&&<p>Selected event is outside the current filters.</p>}
  </header>
  {compact&&rawDetail}
  <dl className="log-incident-facts">
   <div><dt>Event ID</dt><dd><code>{event.id}</code></dd></div>
   <div><dt>Stream</dt><dd>{event.stream||'Unavailable'}</dd></div>
   <div><dt>Time</dt><dd>{event.timestamp?<time dateTime={event.timestamp} title={new Date(event.timestamp).toISOString()}>{logTimeFormat.format(new Date(event.timestamp))} UTC<span className="log-incident-date">{new Date(event.timestamp).toISOString().slice(0,10)}</span></time>:'Unavailable'}</dd></div>
   <div><dt>Correlation</dt><dd>{event.correlationId?<code>{event.correlationId}</code>:'Unavailable'}</dd></div>
  </dl>
  {!compact&&rawDetail}
  </>;
}
function IncidentNeighbors({event,neighbors,showHeading=true}:{event:LogEvent;neighbors:LogEvent[];showHeading?:boolean}){
 return <section className="log-incident-neighbors" aria-label="Correlated events">
   {showHeading&&<h5>Correlated events</h5>}
   {neighbors.length?<ol>{neighbors.map(neighbor=><li key={neighbor.id}>
    <span className={`log-event-level log-incident-level is-${neighbor.level}`}>{neighbor.level}</span>
    <strong>{neighbor.message}</strong>
    <small><code>{neighbor.id}</code>{' · '}{neighbor.timestamp?<time dateTime={neighbor.timestamp}>{logTimeFormat.format(new Date(neighbor.timestamp))} UTC</time>:'Time unavailable'}</small>
   </li>)}</ol>:<p>{event.correlationId?'No other supplied events match this correlation.':'No correlation was supplied for this event.'}</p>}
  </section>;
}

function LogExplorer({element:{props}}:ComponentRenderProps){
 const inline=useContext(ArtifactInline),artifact=useSecureArtifact();
 const p=EXPLORATION_SCHEMAS.LogExplorer.parse(props),store=useStateStore(),raw=store.get(inputPath(p.dataBinding)),scroll=useRef<HTMLDivElement>(null),[selectionError,setSelectionError]=useState('');
 const parsed=useMemo(()=>boundedExplorationData('LogExplorer',raw)?EXPLORATION_DATA_SCHEMAS.LogExplorer.safeParse(raw):null,[raw]),data=parsed?.success?parsed.data:null,saved=object(store.get(statePath(p.stateKey)));
 const incident=p.presentation==='incident',evidence=useRef<HTMLDivElement>(null),evidenceMotion=useRef<Animation|undefined>(undefined);
 const agentIncident=incident&&p.actionId!==undefined&&artifact?.agentActionIds?.includes(p.actionId)===true;
 const incidentScope=agentIncident?JSON.stringify([artifact?.threadId,artifact?.artifactId,artifact?.revision,p.actionId,p.dataBinding,p.stateKey]):undefined;
 const action=useTaskAction(incidentScope);
 const [relatedOpen,setRelatedOpen]=useState(false),relatedId=useId(),relatedCountId=useId(),evidenceHeadingId=useId(),emptyMatchId=useId();
 const [submittedIdentity,setSubmittedIdentity]=useState<string>(),[acceptedIncident,setAcceptedIncident]=useState<string>();
 const incidentReceipt=useRef<HTMLSpanElement>(null);

 const follow=!inline&&saved.followTail===true;
 const {query:savedQuery,stream:savedStream,levels:savedLevels,selectedId}=saved;
 const filters=useMemo(()=>readLogFilters({query:savedQuery,stream:savedStream,levels:savedLevels},incident),[savedQuery,savedStream,savedLevels,incident]);
 const {query,stream,activeLevels}=filters;
 const events=useMemo(()=>data?.events??[],[data]);
 const compactIncident=agentIncident&&events.length>0&&events.length<=COMPACT_INCIDENT_LIMIT;
 const streams=useMemo(()=>[...new Set(events.flatMap(event=>event.stream?[event.stream]:[]))],[events]);
 const filtered=useMemo(()=>filterLogEvents(events,filters),[events,filters]);
 const correlations=useMemo(()=>{const counts=new Map<string,number>();for(const event of events)if(event.correlationId)counts.set(event.correlationId,(counts.get(event.correlationId)??0)+1);return counts;},[events]);
 const candidates=incident?events:filtered;
 const selected=selectedId?candidates.find(event=>event.id===selectedId):(compactIncident?filtered:candidates)[0];
 const compactEmpty=compactIncident&&!selectedId&&!filtered.length;
 const detail=useSelectionMotion(incident?undefined:selected?.id);
 const selectedInList=Boolean(selected&&filtered.includes(selected));
 const neighbors=incident&&selected?.correlationId?events.filter(event=>event.id!==selected.id&&event.correlationId===selected.correlationId):[];
 const actionIdentity=(event:LogEvent)=>JSON.stringify([incidentScope,p.actionId,p.dataBinding,p.stateKey,event]);
 const selectedIdentity=selected?actionIdentity(selected):undefined;
 const activeIncident=useRef(selectedIdentity),incidentGeneration=useRef(0);
 useLayoutEffect(()=>{
  if(activeIncident.current===selectedIdentity)return;
  activeIncident.current=selectedIdentity;
  incidentGeneration.current++;
  if(agentIncident){setAcceptedIncident(undefined);setSubmittedIdentity(undefined);}
 },[agentIncident,selectedIdentity]);
 const investigationSent=Boolean(incident&&selectedIdentity&&acceptedIncident===selectedIdentity);
 useEffect(()=>{
  if(!investigationSent)return;
  const motion=animateTask(incidentReceipt.current,[{opacity:.52},{opacity:1}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
  return ()=>motion?.cancel();
 },[investigationSent]);
 const save=(patch:Record<string,unknown>)=>{setSelectionError('');store.set(statePath(p.stateKey),{...object(store.get(statePath(p.stateKey))),...patch});};
 useLayoutEffect(()=>{if(follow&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[follow,filtered.length,filtered.at(-1)?.id]);
 useEffect(()=>()=>evidenceMotion.current?.cancel(),[]);
 useEntryOrnament(scroll,Boolean(data?.events.length),element=>{const mark=document.createElement('span');mark.className='log-entry-mark';mark.setAttribute('aria-hidden','true');element.querySelector('.log-entry')?.append(mark);return [animateTask(mark,[{transform:'scaleY(0)'},{transform:'scaleY(1)'}],100)!].filter(Boolean);});
 if(!data)return <p className="exploration-empty" role="status">Logs are unavailable from the connected source.</p>;
 const select=(index:number,focus=false)=>{
  const item=filtered[index];if(!item)return;
  save({selectedId:item.id,...(focus?{followTail:false}:{})});
  if(incident&&item.id!==selected?.id){
   evidenceMotion.current?.cancel();
   evidenceMotion.current=animateTask(evidence.current,[{backgroundColor:'var(--selection-bg)'},{backgroundColor:'transparent'}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
  }
  if(focus){
   const button=scroll.current?.querySelector<HTMLButtonElement>(`[data-event-index="${index}"]`);
   if(!button)return;
   button.focus({preventScroll:true});
   const panel=button.closest<HTMLElement>('.latency-log-panel[popover=manual]');
   if(!panel){button.scrollIntoView({block:'nearest'});return;}
   requestAnimationFrame(()=>{
    if(document.activeElement!==button||!panel.matches(':popover-open'))return;
    const row=button.getBoundingClientRect(),viewport=panel.getBoundingClientRect();
    const top=viewport.top+4,bottom=viewport.bottom-4;
    if(row.top<top)panel.scrollTop+=row.top-top;
    else if(row.bottom>bottom)panel.scrollTop+=row.bottom-bottom;
   });
  }
 };
 const submit=()=>{
  if(!p.actionId||action.busy||!selected||investigationSent)return;
  const raw=store.get(inputPath(p.dataBinding)),latest=boundedExplorationData('LogExplorer',raw)?EXPLORATION_DATA_SCHEMAS.LogExplorer.safeParse(raw):null;
  const view=object(store.get(statePath(p.stateKey)));
  const latestEvents=latest?.success?latest.data.events:[];
  const latestCompact=agentIncident&&latestEvents.length>0&&latestEvents.length<=COMPACT_INCIDENT_LIMIT;
  const affirmingDefault=(compactIncident||latestCompact)&&view.selectedId==null;
  const current=affirmingDefault?(latestCompact?filterLogEvents(latestEvents,readLogFilters(view,incident)):latestEvents)[0]:
   latestEvents.find(event=>event.id===(view.selectedId??selected.id));
  if(!current){if(!affirmingDefault)setSelectionError('This event is no longer supplied. Select another event.');return;}
  if(incident&&actionIdentity(current)!==actionIdentity(selected)){setSelectionError('The selected event changed. Review the updated evidence before sending.');return;}
  // An explicit investigation keeps its evidence while filters change during the request.
  if(affirmingDefault)save({selectedId:current.id});
  const identity=actionIdentity(current),generation=incidentGeneration.current;
  if(incident)setSubmittedIdentity(identity);
  void action.run(p.actionId,{eventId:current.id,...(current.correlationId?{correlationId:current.correlationId}:{})})
   .then(accepted=>{
    if(incident&&accepted&&(!agentIncident||generation===incidentGeneration.current&&identity===activeIncident.current))setAcceptedIncident(identity);
   });
 };
 const keyboard=(event:KeyboardEvent<HTMLButtonElement>,index:number)=>{if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;event.preventDefault();select(event.key==='Home'?0:event.key==='End'?filtered.length-1:Math.max(0,Math.min(filtered.length-1,index+(event.key==='ArrowDown'?1:-1))),true);};
 const error=selectionError||(!incident||selectedIdentity&&submittedIdentity===selectedIdentity?action.error:'');
 const investigationLabels={ready:p.actionLabel??'Investigate event',sending:'Sending…',sent:'Investigation requested'};
 const investigationPhase=action.busy?'sending':investigationSent?'sent':'ready';
 const controls=<>{p.actionId&&<footer className={incident?'exploration-footer log-action':'exploration-footer'}>{agentIncident?<>
  <button type="button" className="primary log-incident-action" aria-label={investigationLabels[investigationPhase]} aria-describedby={selected?evidenceHeadingId:compactEmpty?emptyMatchId:undefined}
   aria-disabled={!selected||investigationPhase!=='ready'||undefined} aria-busy={action.busy||undefined} data-phase={investigationPhase} onClick={submit}>
   {Object.entries(investigationLabels).map(([phase,label])=><span key={phase} ref={phase==='sent'?incidentReceipt:undefined} data-active={phase===investigationPhase||undefined} aria-hidden="true">{label}</span>)}
  </button>
  <span className="sr-only" role="status">{investigationSent?'Investigation requested':''}</span>
 </>:<>{incident&&selected&&(investigationSent
  ?<p><span className="log-incident-receipt" ref={incidentReceipt} role="status"><Check size={13} aria-hidden="true"/>Investigation requested</span></p>
  :<p className="log-action-selection"><strong>Selected for investigation</strong><span className="log-action-target">{selected.message}</span></p>)}
  <button type="button" className="primary" disabled={action.busy||!selected||investigationSent} onClick={submit}>{action.busy?'Sending…':p.actionLabel??'Investigate event'}</button></>}</footer>}{error&&<p role="status" className="error-text">{error}</p>}</>;
 const history=<div ref={scroll} className="log-events" role="listbox" aria-label="Log events" onScroll={event=>{const node=event.currentTarget;if(follow&&node.scrollHeight-node.scrollTop-node.clientHeight>12)save({followTail:false});}} onWheel={()=>{if(follow)save({followTail:false});}} onTouchStart={()=>{if(follow)save({followTail:false});}}>{!filtered.length?<p className="exploration-empty" id={compactEmpty?emptyMatchId:undefined}>{events.length?'No events match these filters.':'No log events were supplied.'}</p>:filtered.map((event,index)=>{
   const chosen=selected?.id===event.id,related=Boolean(selected?.correlationId&&event.correlationId===selected.correlationId),relatedCount=event.correlationId?correlations.get(event.correlationId)??0:0;
   return <div className={`log-entry${related?' is-related':''}`} key={event.id} role="presentation">
    <button type="button" role="option" aria-label={`${event.level}: ${event.message}`} aria-selected={chosen} className={`log-event is-${event.level}`} data-event-index={index} tabIndex={chosen||!selectedInList&&index===0?0:-1} onClick={()=>select(index)} onKeyDown={key=>keyboard(key,index)}><span className="log-event-level">{event.level}</span><span className="log-event-message">{event.message}</span>{incident&&!event.timestamp?<span className="log-event-time">Time unavailable</span>:<time dateTime={event.timestamp} title={event.timestamp?`${event.timestamp} (UTC display)`:'Time unavailable'}>{event.timestamp?logTimeFormat.format(new Date(event.timestamp)):'—'}</time>}<ChevronRight className="log-event-indicator" data-expanded={!incident&&chosen} size={13} aria-hidden="true"/></button>
    {!incident&&chosen&&<div className="log-selection" ref={detail}><div className="log-selected-heading">{event.stream&&<strong>{event.stream}</strong>}{relatedCount>1&&<span>{relatedCount} related events</span>}</div><dl><div><dt>Time</dt><dd>{event.timestamp?`${new Date(event.timestamp).toISOString()} (UTC)`:'Unavailable'}</dd></div>{event.correlationId&&<div><dt>Correlation</dt><dd>{event.correlationId}</dd></div>}</dl>{event.detail&&<details className="log-event-details"><summary>Event details</summary><pre>{event.detail}</pre></details>}</div>}
   </div>;
  })}</div>;
 const eventsLabel=compactIncident&&filtered.length===events.length?`${events.length} ${events.length===1?'event':'events'}`:`${filtered.length} / ${events.length} events`;
 const hiddenNeighbors=compactIncident?neighbors.filter(event=>!filtered.includes(event)).length:0;
 return <section className="exploration-tools log-explorer" data-presentation={p.presentation} data-compact-incident={compactIncident||undefined} data-agent-incident={agentIncident||undefined}
  aria-label={data.title??'Log explorer'}><Heading title={data.title} detail={eventsLabel}/>
  <div className="log-toolbar">
   <label className="log-search"><Search size={14}/><input aria-label="Search logs" type="search" maxLength={200} placeholder={compactIncident?'Search logs':'Search messages, streams, details…'} value={query} onChange={event=>save({query:event.target.value})}/></label>
   {incident&&<div className="log-stream-filter"><Select aria-label="Log stream" value={stream} onValueChange={value=>save({stream:value})} options={[{value:'',label:'All streams'},...streams.map(value=>({value,label:value})),...(stream&&!streams.includes(stream)?[{value:stream,label:`${stream} (unavailable)`}]:[])]}/></div>}
   {!inline&&<button type="button" className="quiet" aria-pressed={follow} onClick={()=>save({followTail:!follow})}><ArrowDown size={13}/>{follow?'Following':'Follow latest'}</button>}
  </div>
  <fieldset className="log-levels"><legend><Filter size={12}/>Levels</legend>{levels.map(level=><label key={level} className={`log-level is-${level}`}><input type="checkbox" checked={activeLevels.includes(level)} onChange={()=>save({levels:activeLevels.includes(level)?activeLevels.filter(item=>item!==level):[...activeLevels,level]})}/>{level[0].toUpperCase()+level.slice(1)}</label>)}</fieldset>
  <div className="log-content" data-compact-empty={compactEmpty||undefined}>{incident?<><div className="log-incident-history">
   {history}{compactIncident?<div className="log-incident-related">
    <div className="log-incident-related-bar">
     {selected&&<button type="button" className="log-incident-related-toggle" aria-label="Correlated events" aria-describedby={relatedCountId}
      aria-expanded={relatedOpen} aria-controls={relatedId} onClick={()=>setRelatedOpen(open=>!open)}>
      <ChevronRight size={13} aria-hidden="true"/><span>Correlated events</span>
      <span className="log-incident-related-count" id={relatedCountId}>{neighbors.length}{hiddenNeighbors===neighbors.length&&hiddenNeighbors>0?' outside filters':hiddenNeighbors>0?` · ${hiddenNeighbors} outside filters`:''}</span>
     </button>}
     <Source text={data.source}/>
    </div>
    <MotionRegion open={Boolean(selected&&relatedOpen)} id={relatedId} className="log-incident-related-region">
     {selected&&<IncidentNeighbors event={selected} neighbors={neighbors} showHeading={false}/>}
    </MotionRegion>
   </div>:selected&&<IncidentNeighbors event={selected} neighbors={neighbors}/>}
  </div><div className="log-incident-inspector">
   {!compactEmpty&&<section className="log-incident-evidence" aria-label="Selected event evidence">
    <div ref={evidence}><IncidentEvidence event={selected} outsideFilters={!selectedInList} hadSelection={Boolean(selectedId)} compact={compactIncident} headingId={evidenceHeadingId}/></div>
   </section>}
   {controls}
  </div></>:history}</div>
  {!incident&&controls}{!compactIncident&&<Source text={data.source}/>}
 </section>;
}
export const EXPLORATION_REGISTRY:ComponentRegistry={ImageAnnotator,SchedulePicker,LogExplorer};
