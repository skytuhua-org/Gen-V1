import {useContext,useId,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type KeyboardEvent,type ReactNode,type RefObject} from 'react';
import {useStateStore,type ComponentRegistry,type ComponentRenderProps} from '@json-render/react';
import type {z} from 'zod';
import {ArrowRight,Check,ChevronDown,ChevronRight,Database,Focus,GripVertical,Layers,Monitor,Search,Server,Workflow} from 'lucide-react';
import {WORK_OBJECT_SCHEMAS,WORK_OBJECT_DATA_SCHEMAS,boundedWorkObjectData,readBoardDraft,boardDraftMatchesSource,boardProposal,type WorkflowData,type ArchitectureData,type TraceData} from '../../../packages/ui-catalog/work-objects';
import {EXPLORATION_DATA_SCHEMAS,boundedExplorationData} from '../../../packages/ui-catalog/exploration';
import {artifactSourceContent,openArtifactSourceLink} from './artifact-source';
import {ArtifactInline,ArtifactTitle,LinkedWorkflowArchitecture,LinkedWorkflowTrace,SharedTraceLogs,inputPath,statePath,useTaskAction} from './task-context';
import {useSecureArtifact} from './secure-artifact-context';
import {animateTask,MotionRegion,reducedMotion} from './task-motion';
import {createSpringValue} from './motion-spring';
import {readMotionPolicy,observeMotionPolicy} from './motion-policy';
import {Select} from '../../../packages/ui-shell/Select';
import './work-objects.css';

import {object,useEntryOrnament} from './artifact-shared';
function Heading({title,caption}:{title?:string;caption?:string}){
 const outer=useContext(ArtifactTitle);
 return <header className="work-object-heading">{title&&title!==outer?<h3>{title}</h3>:<span/>}{caption!==undefined&&<span>{caption}</span>}</header>;
}
function Source({text}:{text?:string}){const source=artifactSourceContent(text);return source?<details className="work-object-source"><summary>Source</summary>{source.kind==='link'?<a href={source.text} target="_blank" rel="noopener" onClick={event=>openArtifactSourceLink(event,source.text)}>{source.text}</a>:<p>{source.text}</p>}</details>:null;}
function ActionError({error}:{error:string}){return error?<p className="error-text" role="status">{error}</p>:null;}

type InspectorSelection={revision:string;id:string};
function useInspectorQuestion({actionId,dataBinding,stateKey}:{actionId?:string;dataBinding:string;stateKey:string},linked:boolean,kind:'node'|'span',selection:InspectorSelection|undefined){
 const artifact=useSecureArtifact();
 const inline=linked&&actionId!==undefined&&artifact?.agentActionIds?.includes(actionId)===true;
 const scope=inline?(artifact?.active===false||artifact?.editable===false?null:
  JSON.stringify([artifact?.threadId,artifact?.artifactId,artifact?.revision,actionId,dataBinding,stateKey])):undefined;
 const action=useTaskAction(scope);
 const key=scope&&selection?JSON.stringify([scope,selection.revision,selection.id]):undefined;
 const currentKey=useRef(key),generation=useRef(0),receipt=useRef<HTMLSpanElement>(null);
 const [attempted,setAttempted]=useState<string>(),[accepted,setAccepted]=useState<string>();
 const sending=Boolean(key&&attempted===key&&action.busy),sent=Boolean(key&&accepted===key);
 const disabled=action.busy||inline&&(!key||sent);
 useLayoutEffect(()=>{
  if(currentKey.current===key)return;
  currentKey.current=key;
  generation.current++;
  setAttempted(undefined);
  setAccepted(undefined);
 },[key]);
 useLayoutEffect(()=>{
  if(!sent)return;
  const motion=animateTask(receipt.current,[{opacity:.45},{opacity:1}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
  return()=>motion?.cancel();
 },[sent]);
 const send=(revision:string,id:string)=>{
  if(!actionId)return;
  const payload={sourceRevision:revision,[kind==='node'?'nodeId':'spanId']:id};
  if(!inline){void action.run(actionId,payload);return;}
  if(disabled||selection?.revision!==revision||selection.id!==id)return;
  const startedAt=generation.current;
  setAttempted(key);
  void action.run(actionId,payload).then(ok=>{
   if(ok&&generation.current===startedAt&&currentKey.current===key)setAccepted(key);
  });
 };
 return {inline,busy:action.busy,disabled,sending,sent,receipt,send,error:!inline||key&&attempted===key?action.error:''};
}

function InspectorQuestion({question,label,stale,error,onSend}:{question:ReturnType<typeof useInspectorQuestion>;label:string;stale?:string;error:string;onSend:()=>void}){
 const phase=question.sent?'sent':question.sending?'sending':'ready';
 return <div className="work-inspector-question">
  <button type="button" className="primary work-inspector-question-action" data-phase={phase} aria-label={phase==='sent'?'Request sent':phase==='sending'?'Sending…':label} aria-disabled={question.disabled||undefined} onClick={onSend}>
   <span aria-hidden="true" data-phase="ready" data-current={phase==='ready'||undefined}>{label}</span>
   <span aria-hidden="true" data-phase="sending" data-current={phase==='sending'||undefined}>Sending…</span>
   <span aria-hidden="true" data-phase="sent" data-current={phase==='sent'||undefined} ref={question.receipt}>Request sent</span>
  </button>
  <span className="sr-only work-inspector-question-status" role="status">{question.sent?'Request sent':''}</span>
  {stale&&<p>{stale}</p>}<ActionError error={error||question.error}/>
 </div>;
}

/** Only a deliberate local move animates; restored artifacts start settled. */
function useBoardMotion(ref:RefObject<HTMLDivElement|null>,layout:string){
 const positions=useRef(new Map<string,DOMRect>()),springs=useRef<ReturnType<typeof createSpringValue>[]>([]);
 useLayoutEffect(()=>{
  const cards=Array.from(ref.current?.querySelectorAll<HTMLElement>('[data-work-card]')??[]),next=new Map<string,DOMRect>();
  const before=positions.current;
  for(const card of cards)next.set(card.dataset.workCard!,card.getBoundingClientRect());
  springs.current.forEach(spring=>spring.dispose());springs.current=[];
  for(const card of cards){
   const previous=before.get(card.dataset.workCard!),current=next.get(card.dataset.workCard!);card.style.transform='';
   if(!previous||!current||reducedMotion()||current.bottom<0||current.top>innerHeight)continue;
   const x=previous.left-current.left,y=previous.top-current.top,distance=Math.hypot(x,y);
   if(distance<1)continue;
   const spring=createSpringValue(distance,value=>{card.style.transform=`translate(${x*value/distance}px,${y*value/distance}px)`;},()=>{card.style.transform='';});
   springs.current.push(spring);spring.to(0);
  }
  positions.current=next;
 },[layout,ref]);
 useLayoutEffect(()=>{
  const settle=()=>{springs.current.forEach(spring=>spring.dispose());springs.current=[];ref.current?.querySelectorAll<HTMLElement>('[data-work-card]').forEach(card=>{card.style.transform='';});};
  const stopObservingMotion=observeMotionPolicy(policy=>{if(policy!=='full')settle();});
  return()=>{stopObservingMotion();settle();};
 },[ref]);
}

type WorkflowEvidence=NonNullable<WorkflowData['cards'][number]['evidence']>;
function linkedArchitecture(raw:unknown,evidence:WorkflowEvidence['architecture']){
 if(!evidence||!boundedWorkObjectData('ArchitectureCanvas',raw))return undefined;
 const data=WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas.safeParse(raw).data;
 return data?.revision===evidence.revision?data.nodes.find(node=>node.id===evidence.nodeId):undefined;
}
function linkedTrace(raw:unknown,evidence:WorkflowEvidence['trace']){
 if(!evidence||!boundedWorkObjectData('TraceWaterfall',raw))return undefined;
 const data=WORK_OBJECT_DATA_SCHEMAS.TraceWaterfall.safeParse(raw).data;
 const span=data?.revision===evidence.revision?data.spans.find(span=>span.id===evidence.spanId):undefined;
 return data&&span?{data,span}:undefined;
}

type BoardMoveRow={cardId:string;title:string;from:string;to:string};
function boardMoveRows(data:WorkflowData,proposal:NonNullable<ReturnType<typeof boardProposal>>):BoardMoveRow[]{
 return proposal.moves.map(({cardId,fromLaneId,toLaneId})=>({
  cardId,title:data.cards.find(card=>card.id===cardId)!.title,
  from:data.lanes.find(lane=>lane.id===fromLaneId)!.label,
  to:data.lanes.find(lane=>lane.id===toLaneId)!.label,
 }));
}

function WorkflowBoard({element:{props}}:ComponentRenderProps){
 const inline=useContext(ArtifactInline),linkedTraceLayout=useContext(LinkedWorkflowTrace),artifact=useSecureArtifact();
 const p=WORK_OBJECT_SCHEMAS.WorkflowBoard.parse(props),store=useStateStore(),raw=store.get(inputPath(p.dataBinding)),stage=useRef<HTMLDivElement>(null),dragged=useRef<string|null>(null),[dropLane,setDropLane]=useState<string|null>(null),[selectionError,setSelectionError]=useState('');
 const inlineProposal=linkedTraceLayout&&p.actionId!==undefined&&artifact?.agentActionIds?.includes(p.actionId)===true;
 const moveScope=inlineProposal?(artifact?.active===false||artifact?.editable===false?null:
  JSON.stringify([artifact?.threadId,artifact?.artifactId,artifact?.revision,p.actionId,p.dataBinding,p.stateKey])):undefined;
 const action=useTaskAction(moveScope);
 const parsed=useMemo(()=>boundedWorkObjectData('WorkflowBoard',raw)?WORK_OBJECT_DATA_SCHEMAS.WorkflowBoard.safeParse(raw):null,[raw]);
 const data=parsed?.success?parsed.data:null,saved=data?readBoardDraft(store.get(statePath(p.stateKey)),data):null;
 const stale=Boolean(data&&saved&&!boardDraftMatchesSource(saved,data)),placements=new Map(stale?data?.cards.map(card=>[card.id,card.laneId]):saved?.placements.map(row=>[row.cardId,row.laneId])),selected=data?.cards.find(card=>card.id===saved?.selectedId),proposal=data?boardProposal(saved,data):null;
 const related=p.related,architectureTarget=related?.architecture,traceTarget=related?.trace;
 const architectureEvidence=stale?undefined:selected?.evidence?.architecture,traceEvidence=stale?undefined:selected?.evidence?.trace;
 const architectureRaw=architectureTarget?store.get(inputPath(architectureTarget.dataBinding)):undefined;
 const traceRaw=traceTarget?store.get(inputPath(traceTarget.dataBinding)):undefined;
 const architecture=useMemo(()=>linkedArchitecture(architectureRaw,architectureEvidence),[architectureRaw,architectureEvidence]);
 const trace=useMemo(()=>linkedTrace(traceRaw,traceEvidence),[traceRaw,traceEvidence]);
 const proposalReady=Boolean(proposal&&!stale);
 const proposalKey=moveScope&&proposalReady?JSON.stringify([moveScope,proposal]):undefined;
 const liveProposal=useRef(proposalKey),proposalGeneration=useRef(0);
 const [acceptedProposal,setAcceptedProposal]=useState<string>();
 const [submittedMove,setSubmittedMove]=useState<{scope:string;rows:BoardMoveRow[]}>();
 const moveInFlight=useRef<typeof submittedMove>(undefined);
 const proposalReceipt=useRef<HTMLSpanElement>(null),proposalDescriptionId=useId();
 const proposed=Boolean(proposalKey&&proposalKey===acceptedProposal);
 useLayoutEffect(()=>{
  if(liveProposal.current===proposalKey)return;
  liveProposal.current=proposalKey;
  proposalGeneration.current++;
  setAcceptedProposal(undefined);
 },[proposalKey]);
 useLayoutEffect(()=>{
  if(!proposed)return;
  const motion=animateTask(proposalReceipt.current,[{opacity:.45},{opacity:1}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
  return ()=>motion?.cancel();
 },[proposed]);
 useBoardMotion(stage,JSON.stringify([data?.revision,saved?.placements]));
 useEntryOrnament(stage,Boolean(data),element=>{const lane=[...element.querySelectorAll<HTMLElement>('.workflow-lane')].find(item=>item.querySelector('.workflow-card'));const count=lane?.querySelector<HTMLElement>('.workflow-lane-count');if(!count)return[];const mark=document.createElement('i');mark.className='workflow-count-underline';mark.setAttribute('aria-hidden','true');count.append(mark);return [animateTask(mark,[{transform:'scaleX(0)'},{transform:'scaleX(1)'}],120)!].filter(Boolean);});
 if(!data||!saved)return <p role="status" className="work-object-empty">Workflow data is unavailable from the connected source.</p>;
 const current=()=>readBoardDraft(store.get(statePath(p.stateKey)),data);
 const save=(value:ReturnType<typeof current>)=>{setSelectionError('');store.set(statePath(p.stateKey),value);};
 const select=(cardId:string)=>save({...current(),selectedId:cardId});
 const move=(cardId:string,laneId:string)=>{
  const latest=current();if(!boardDraftMatchesSource(latest,data)||!data.cards.some(card=>card.id===cardId)||!data.lanes.some(lane=>lane.id===laneId))return;
  save({...latest,selectedId:cardId,placements:latest.placements.map(row=>row.cardId===cardId?{...row,laneId}:row)});
  requestAnimationFrame(()=>stage.current?.querySelector<HTMLButtonElement>(`[data-card-select="${cardId}"]`)?.focus({preventScroll:true}));
 };
 const keyboard=(event:KeyboardEvent<HTMLButtonElement>,card:WorkflowData['cards'][number])=>{
  if(!event.altKey||!['ArrowLeft','ArrowRight'].includes(event.key))return;event.preventDefault();const index=data.lanes.findIndex(lane=>lane.id===placements.get(card.id)),next=index+(event.key==='ArrowRight'?1:-1);if(data.lanes[next])move(card.id,data.lanes[next].id);
 };
 const submit=()=>{
  if(inlineProposal&&(!moveScope||!proposalReady||proposed||moveInFlight.current?.scope===moveScope))return;
  const latest=store.get(inputPath(p.dataBinding)),source=boundedWorkObjectData('WorkflowBoard',latest)?WORK_OBJECT_DATA_SCHEMAS.WorkflowBoard.safeParse(latest):null,payload=source?.success?boardProposal(readBoardDraft(store.get(statePath(p.stateKey)),source.data),source.data):null;
  if(!source?.success||!payload||inlineProposal&&JSON.stringify([moveScope,payload])!==proposalKey){
   setSelectionError('The source or local draft changed. Review the current cards before sending.');
   return;
  }
  if(!p.actionId)return;
  if(!moveScope){void action.run(p.actionId,payload);return;}
  setSelectionError('');
  const request={scope:moveScope,rows:boardMoveRows(source.data,payload)},generation=proposalGeneration.current;
  moveInFlight.current=request;
  setSubmittedMove(request);
  void action.run(p.actionId,payload).then(accepted=>{
   if(accepted&&generation===proposalGeneration.current&&liveProposal.current===proposalKey)setAcceptedProposal(proposalKey);
   if(moveInFlight.current===request)moveInFlight.current=undefined;
   setSubmittedMove(previous=>previous===request?undefined:previous);
  });
 };
 const inspectArchitecture=()=>{
  if(!related||!architectureTarget||!architectureEvidence)return;
  const node=linkedArchitecture(store.get(inputPath(architectureTarget.dataBinding)),architectureEvidence);
  if(!node)return;
  const path=statePath(architectureTarget.stateKey);
  store.set(path,{...object(store.get(path)),sourceRevision:architectureEvidence.revision,selectedId:node.id});
  store.set(statePath(related.inspectorStateKey),architectureTarget.tabLabel);
 };
 const inspectTrace=()=>{
  if(!related||!traceTarget)return;
  const linked=linkedTrace(store.get(inputPath(traceTarget.dataBinding)),traceEvidence);
  if(!linked)return;
  const path=statePath(traceTarget.stateKey),saved=object(store.get(path));
  const byId=new Map(linked.data.spans.map(span=>[span.id,span]));
  const ancestors=new Set<string>();
  for(let parent=linked.span.parentId;parent;parent=byId.get(parent)?.parentId)ancestors.add(parent);
  const collapsedIds=Array.isArray(saved.collapsedIds)?saved.collapsedIds.filter(id=>typeof id==='string'&&!ancestors.has(id)):[];
  store.set(path,{...saved,sourceRevision:linked.data.revision,selectedId:linked.span.id,query:'',status:'all',collapsedIds});
  store.set(statePath(related.inspectorStateKey),traceTarget.tabLabel);
 };
 const relatedLinks=(architecture||trace)&&<div className="workflow-related" aria-label="Related evidence" role="group">
  {architecture&&<button className="secondary" type="button" aria-label={`Inspect architecture: ${architecture.label}`} onClick={inspectArchitecture}><Workflow size={13}/>{architecture.label}<ArrowRight size={12}/></button>}
  {trace&&<button className="secondary" type="button" aria-label={`Inspect trace: ${trace.span.name}`} onClick={inspectTrace}><span>{trace.span.name}</span><ArrowRight size={12}/></button>}
 </div>;
 const details=selected&&<><strong>{selected.title}</strong>{selected.detail&&<p>{selected.detail}</p>}{relatedLinks}</>;
 const moveControl=selected&&<label><span>Move to</span><Select aria-label="Move selected card" value={placements.get(selected.id)??''} disabled={stale} onValueChange={laneId=>move(selected.id,laneId)} options={data.lanes.map(lane=>({value:lane.id,label:lane.label}))}/></label>;
 const activeSubmission=action.busy&&submittedMove?.scope===moveScope?submittedMove:undefined;
 const proofRows=inlineProposal?(activeSubmission?.rows??(proposalReady&&proposal?boardMoveRows(data,proposal):[])):[];
 const selectedMove=proofRows.find(row=>row.cardId===selected?.id&&row.title===selected.title);
 const otherMoves=proofRows.filter(row=>row!==selectedMove);
 const separateProposal=proofRows.length>0&&!selectedMove;
 const phase=action.busy?'sending':proposed?'sent':'ready';
 const phaseLabels={ready:p.actionLabel??'Send move proposal',sending:'Sending…',sent:'Proposal sent'};
 const compactControls=<MotionRegion open={Boolean(selected)||proofRows.length>0}>
  <section className="workflow-selected workflow-inline-proposal" aria-label={proofRows.length?'Proposed lane changes':undefined} data-separate-proposal={separateProposal||undefined}>
   {selected&&<div className="workflow-inline-copy">
    <div className="workflow-inline-title"><strong>{selected.title}</strong>{selectedMove&&<span className="workflow-inline-route">{selectedMove.from} → {selectedMove.to}</span>}</div>
    {selected.detail&&<p>{selected.detail}</p>}{relatedLinks}
   </div>}
   {moveControl&&<div className="workflow-inline-controls">{moveControl}</div>}
   <div className="workflow-inline-send" role={separateProposal?'group':undefined} aria-label={separateProposal?'Staged moves':undefined}>
    {otherMoves.length>0&&<ul className="workflow-inline-moves" aria-label="Lane changes">
     {otherMoves.map(row=><li key={row.cardId}><strong>{row.title}</strong><span>{row.from} → {row.to}</span></li>)}
    </ul>}
    {(proposalReady||activeSubmission)&&<button type="button" className="primary workflow-proposal-action" data-phase={phase}
     aria-label={phaseLabels[phase]} aria-describedby={proposalDescriptionId} aria-busy={action.busy||undefined}
     aria-disabled={action.busy||!proposalReady||!moveScope||proposed||undefined} onClick={submit}>
     {Object.entries(phaseLabels).map(([key,label])=><span key={key} ref={key==='sent'?proposalReceipt:undefined}
      data-active={key===phase||undefined} aria-hidden="true">{label}</span>)}
    </button>}
    <span id={proposalDescriptionId} hidden>{proofRows.map(row=>`${row.title}: ${row.from} to ${row.to}.`).join(' ')}</span>
    <span className="sr-only" role="status">{proposed?'Proposal sent':''}</span>
   </div>
  </section>
 </MotionRegion>;
 const proposalSummary=<MotionRegion open={proposalReady}>
  {proposal&&!stale&&<section className="workflow-move-proposal" aria-label={related?undefined:'Proposed lane changes'}>
   <h4>Proposed lane changes</h4>
   <ul>{proposal.moves.map(({cardId,fromLaneId,toLaneId})=><li key={cardId}>
    <strong>{data.cards.find(card=>card.id===cardId)?.title}</strong>
    <span>{data.lanes.find(lane=>lane.id===fromLaneId)?.label} → {data.lanes.find(lane=>lane.id===toLaneId)?.label}</span>
   </li>)}</ul>
  </section>}
 </MotionRegion>;
 const moveAction=<footer className="work-object-footer">
  {(!related||!proposalReady)&&<span>{proposal?`${proposal.moves.length} local ${proposal.moves.length===1?'move':'moves'}`:related?'Move a card to preview a change.':'Drag cards or use Alt + Left / Right'}</span>}
  {p.actionId&&<>{' '}<button type="button" className="primary" disabled={action.busy||!proposal||stale} onClick={submit}>{action.busy?'Sending\u2026':p.actionLabel??'Send move proposal'}</button></>}
 </footer>;
 return <section className="work-object workflow-board" data-related-evidence={Boolean(related)||undefined} data-inline-proposal={inlineProposal||undefined} aria-label={data.title??'Workflow board'}>
  <Heading title={data.title} caption={related?`${data.cards.length} ${data.cards.length===1?'card':'cards'}`:`${data.cards.length} cards \u00b7 local draft`}/>
  <div className="workflow-lanes-scroll"><div className="workflow-lanes" ref={stage} style={{gridTemplateColumns:inline?'repeat(auto-fit,minmax(min(100%,170px),1fr))':`repeat(${data.lanes.length},minmax(170px,1fr))`}}>
   {data.lanes.map((lane,index)=>{
    const cards=data.cards.filter(card=>placements.get(card.id)===lane.id);
    return <section key={lane.id} role="region" aria-label={lane.label} className="workflow-lane" data-drop-target={dropLane===lane.id} onDragOver={event=>{if(!dragged.current||stale)return;event.preventDefault();event.dataTransfer.dropEffect='move';setDropLane(lane.id);}} onDragLeave={event=>{if(!(event.relatedTarget instanceof Node)||!event.currentTarget.contains(event.relatedTarget))setDropLane(null);}} onDrop={event=>{event.preventDefault();const cardId=dragged.current;dragged.current=null;setDropLane(null);if(cardId)move(cardId,lane.id);}}>
     <header><span className={`workflow-lane-mark mark-${index%3}`} aria-hidden="true"/><h4>{lane.label}</h4>{' '}<span className="workflow-lane-count">{cards.length}</span></header>{lane.detail&&<p className="workflow-lane-description">{lane.detail}</p>}
     <div className="workflow-lane-cards">{cards.map(card=><article key={card.id} className="workflow-card" data-work-card={card.id} data-selected={selected?.id===card.id} draggable={!stale} onDragStart={event=>{if(stale){event.preventDefault();return;}dragged.current=card.id;event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',card.id);select(card.id);}} onDragEnd={()=>{dragged.current=null;setDropLane(null);}}>
      <button type="button" className="workflow-card-select" data-card-select={card.id} aria-label={card.title} aria-pressed={selected?.id===card.id} onClick={()=>select(card.id)} onKeyDown={event=>keyboard(event,card)}><span className="workflow-card-tag">{card.tag??'Work item'}<GripVertical size={12} aria-hidden="true"/></span><strong>{card.title}</strong><span className="workflow-card-owner">{card.owner?<><span className="workflow-avatar" aria-hidden="true">{card.owner.slice(0,1).toUpperCase()}</span>{card.owner}</>:<span>Unassigned</span>}{placements.get(card.id)!==card.laneId&&<span className="workflow-local">Moved locally</span>}</span></button>
     </article>)}{!cards.length&&<p className="workflow-lane-empty">Drop a card here</p>}</div>
    </section>;
   })}
  </div></div>
  {inlineProposal?compactControls:<MotionRegion open={Boolean(selected)}><div className="workflow-selected">{selected&&<>
   <div>{details}</div>{moveControl}
  </>}</div></MotionRegion>}
  {stale&&<div className="workflow-stale"><p>The source changed. Reset the local draft before proposing moves.</p><button type="button" className="secondary" onClick={()=>{const {previous,...checkpoint}=current();save({sourceRevision:data.revision,selectedId:null,placements:data.cards.map(card=>({cardId:card.id,laneId:card.laneId})),previous:checkpoint});}}>Reset to source</button></div>}
  {!inlineProposal&&(related?<section className="workflow-change-control" data-proposed={proposalReady} aria-label={proposalReady?'Proposed lane changes':undefined}>{proposalSummary}{moveAction}</section>:<>{proposalSummary}{moveAction}</>)}
  <ActionError error={selectionError||action.error}/><Source text={data.source}/>
 </section>;
}

// Selection decoration is event-driven: restored state never replays it.
function useSelectionHalo(){
 const cleanup=useRef<(()=>void)|undefined>(undefined);
 useLayoutEffect(()=>()=>cleanup.current?.(),[]);
 return (target:HTMLElement|null)=>{
  cleanup.current?.();cleanup.current=undefined;
  if(!target||readMotionPolicy()!=='full')return;
  const halo=document.createElement('span');halo.className='work-selection-halo';halo.setAttribute('aria-hidden','true');target.append(halo);
  const animation=halo.animate([{opacity:0,borderColor:'var(--ui-focus-ring,#808080)'},{opacity:.8,borderColor:'var(--ui-focus-ring,#808080)',offset:.35},{opacity:0,borderColor:'var(--ui-focus-ring,#808080)'}],{duration:360,easing:'cubic-bezier(.16,1,.3,1)'});
  let disposed=false;
  const settle=()=>{if(disposed)return;disposed=true;observer.disconnect();stopObservingMotion();animation.removeEventListener('finish',settle);animation.removeEventListener('cancel',settle);animation.cancel();halo.remove();};
  const observer=new MutationObserver(settle);observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  const stopObservingMotion=observeMotionPolicy(policy=>{if(policy!=='full')settle();});
  animation.addEventListener('finish',settle);animation.addEventListener('cancel',settle);cleanup.current=settle;
 };
}
const nodeIcons={client:Monitor,service:Server,store:Database,queue:Layers};
function architectureLayout(data:ArchitectureData,availableWidth?:number,compact=false){
 const rowStep=compact?80:100,nodeTop=compact?42:60,layerTop=compact?13:19,framePadding=compact?47:65,minHeight=compact?128:210;
 if(availableWidth!==undefined){
  const width=Math.max(174,availableWidth);
  // Two 144px nodes fit in a 320px compact stage with a connector gutter.
  const columns=Math.max(1,Math.floor(width/(compact&&width<380?160:190)));
  const columnWidth=width/columns,positions=new Map<string,{x:number;y:number}>(),labels=new Map<string,{x:number;y:number}>();let top=0;
  for(let offset=0;offset<data.layers.length;offset+=columns){
   const layers=data.layers.slice(offset,offset+columns),groups=layers.map(layer=>data.nodes.filter(node=>node.layerId===layer.id));
   layers.forEach((layer,index)=>{const x=index*columnWidth+(columnWidth-144)/2;labels.set(layer.id,{x,y:top+layerTop});groups[index].forEach((node,row)=>positions.set(node.id,{x,y:top+nodeTop+row*rowStep}));});
   top+=Math.max(1,...groups.map(group=>group.length))*rowStep+framePadding;
  }
  return {width,height:Math.max(minHeight,top),positions,labels};
 }
 const width=Math.max(360,data.layers.length*190+30),groups=data.layers.map(layer=>data.nodes.filter(node=>node.layerId===layer.id)),height=Math.max(minHeight,...groups.map(group=>group.length*rowStep+framePadding));
 const positions=new Map<string,{x:number;y:number}>();groups.forEach((nodes,index)=>nodes.forEach((node,row)=>positions.set(node.id,{x:30+index*190,y:nodeTop+row*rowStep})));
 return {width,height,positions,labels:new Map(data.layers.map((layer,index)=>[layer.id,{x:30+index*190,y:layerTop}]))};
}
function ArchitectureCanvas({element:{props}}:ComponentRenderProps){
 const selectionHalo=useSelectionHalo();
 const inline=useContext(ArtifactInline),workflowLinked=useContext(LinkedWorkflowArchitecture),viewport=useRef<HTMLDivElement>(null),[availableWidth,setAvailableWidth]=useState(360);
 const p=WORK_OBJECT_SCHEMAS.ArchitectureCanvas.parse(props),store=useStateStore(),raw=store.get(inputPath(p.dataBinding)),markerId=useId().replace(/[^a-zA-Z0-9_-]/g,''),stage=useRef<HTMLDivElement>(null),[selectionError,setSelectionError]=useState('');
 const parsed=useMemo(()=>boundedWorkObjectData('ArchitectureCanvas',raw)?WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas.safeParse(raw):null,[raw]),data=parsed?.success?parsed.data:null,saved=object(store.get(statePath(p.stateKey)));
 const compact=p.presentation==='compact';
 const selected=data?.nodes.find(node=>node.id===saved.selectedId),focus=saved.neighborsOnly===true,neighbors=new Set(selected?[selected.id,...data!.edges.flatMap(edge=>edge.from===selected.id?[edge.to]:edge.to===selected.id?[edge.from]:[])]:[]),layout=useMemo(()=>data?architectureLayout(data,inline?availableWidth:undefined,compact):null,[data,inline,availableWidth,compact]);
 const question=useInspectorQuestion(p,workflowLinked,'node',data&&selected&&saved.sourceRevision===data.revision?{revision:data.revision,id:selected.id}:undefined);
 useLayoutEffect(()=>{const area=viewport.current;if(!inline||!area)return;const measure=()=>{if(area.clientWidth)setAvailableWidth(area.clientWidth);};measure();const observer=new ResizeObserver(measure);observer.observe(area);return()=>observer.disconnect();},[inline,Boolean(data)]);
 useEntryOrnament(stage,Boolean(data&&layout&&data.edges.length),element=>{const edge=data!.edges[0],positions=layout!.positions,from=positions.get(edge.from)!,to=positions.get(edge.to)!,forward=to.x>from.x,vertical=inline&&Math.abs(to.x-from.x)<1,tip=vertical?{x:to.x+72,y:to.y+(to.y>from.y?0:66)}:{x:forward?to.x:to.x+144,y:to.y+33},angle=vertical?(to.y>from.y?90:-90):forward?0:180;const head=document.createElementNS('http://www.w3.org/2000/svg','path');head.setAttribute('d','M0 0 L6 3 L0 6 Z');head.setAttribute('transform',`translate(${tip.x} ${tip.y}) rotate(${angle}) translate(-5 -3)`);head.setAttribute('class','architecture-entry-arrow');element.querySelector('svg')?.append(head);return [animateTask(head,[{opacity:.55},{opacity:1}],140)!].filter(Boolean);});
 if(!data||!layout)return <p role="status" className="work-object-empty">Architecture data is unavailable from the connected source.</p>;
 const save=(patch:Record<string,unknown>)=>{setSelectionError('');const current=object(store.get(statePath(p.stateKey)));store.set(statePath(p.stateKey),{...current,sourceRevision:patch.selectedId!==undefined?data.revision:current.sourceRevision??data.revision,...patch});};
 const keyboard=(event:KeyboardEvent<HTMLButtonElement>,index:number)=>{
  if(!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?data.nodes.length-1:Math.max(0,Math.min(data.nodes.length-1,index+(['ArrowDown','ArrowRight'].includes(event.key)?1:-1)));const node=data.nodes[next];save({selectedId:node.id});const target=stage.current?.querySelector<HTMLButtonElement>(`[data-architecture-node="${node.id}"]`);selectionHalo(target??null);target?.focus({preventScroll:true});
 };
 const submit=()=>{
  if(question.inline&&question.disabled)return;
  const raw=store.get(inputPath(p.dataBinding)),latest=boundedWorkObjectData('ArchitectureCanvas',raw)?WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas.safeParse(raw):null,current=object(store.get(statePath(p.stateKey)));
  const node=latest?.data?.nodes.find(node=>node.id===current.selectedId);
  if(!latest?.success||current.sourceRevision!==latest.data.revision||!node){setSelectionError('This graph changed. Select a current node before sending.');return;}
  question.send(latest.data.revision,node.id);
 };
 const heading=<Heading title={data.title} caption={`${data.nodes.length} nodes \u00b7 ${data.edges.length} connections`}/>;
 const focusButton=<button type="button" className="secondary" aria-pressed={focus} disabled={!selected} onClick={()=>save({neighborsOnly:!focus})}><Focus size={13}/>{compact?'Highlight connected nodes':'Focus neighbors'}</button>;
 const label=p.actionLabel??'Ask about node',stale=selected&&saved.sourceRevision!==data.revision?'Select a node again after the source changed.':undefined;
 return <section className="work-object architecture-canvas" data-presentation={p.presentation} data-inline-question={question.inline||undefined} aria-label={data.title??'Architecture schematic'}>
  {compact
   ? <div className="architecture-toolbar architecture-toolbar-compact">{heading}{focusButton}</div>
   : <>{heading}<div className="architecture-toolbar"><span><Workflow size={14}/>Supplied architecture</span>{focusButton}</div></>}
  <div className="architecture-scroll" ref={viewport}><div className="architecture-stage" ref={stage} style={{width:layout.width,height:layout.height}}>
   {data.layers.map(layer=>{const point=layout.labels.get(layer.id)!;return <span className="architecture-layer-label" key={layer.id} style={{left:point.x,top:point.y}}>{layer.label}</span>;})}
   <svg width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`} aria-label="Supplied directed connections" role="img"><defs><marker id={markerId} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6"/></marker></defs>{data.edges.map(edge=>{
    const from=layout.positions.get(edge.from)!,to=layout.positions.get(edge.to)!,forward=to.x>from.x,start=forward?from.x+144:from.x,end=forward?to.x:to.x+144,curve=Math.max(30,Math.abs(end-start)/2),connected=Boolean(selected&&(edge.from===selected.id||edge.to===selected.id));
    const vertical=inline&&Math.abs(to.x-from.x)<1,down=to.y>from.y,fromY=from.y+(down?66:0),toY=to.y+(down?0:66),middle=(fromY+toY)/2;
    const route=vertical?`M${from.x+72} ${fromY} C${from.x+72} ${middle},${to.x+72} ${middle},${to.x+72} ${toY}`:`M${start} ${from.y+33} C${start+(forward?curve:-curve)} ${from.y+33},${end-(forward?curve:-curve)} ${to.y+33},${end} ${to.y+33}`;
    return <g key={JSON.stringify([edge.from,edge.to])} data-focused={connected} data-dimmed={focus&&selected&&!connected?'true':'false'}><title>{data.nodes.find(node=>node.id===edge.from)!.label} to {data.nodes.find(node=>node.id===edge.to)!.label}{edge.label?`: ${edge.label}`:''}</title><path className="architecture-edge" d={route} markerEnd={`url(#${markerId})`}/></g>;
   })}</svg>
   {data.nodes.map((node,index)=>{const position=layout.positions.get(node.id)!,Icon=nodeIcons[node.kind];return <button type="button" className={`architecture-node is-${node.kind}`} data-architecture-node={node.id} data-dimmed={focus&&selected&&!neighbors.has(node.id)?'true':'false'} key={node.id} style={{left:position.x,top:position.y}} aria-label={node.label} aria-pressed={selected?.id===node.id} onClick={event=>{save({selectedId:node.id});selectionHalo(event.currentTarget);}} onKeyDown={event=>keyboard(event,index)}><Icon size={17} aria-hidden="true"/><span><small>{node.kind}</small><strong>{node.label}</strong></span></button>;})}
  </div></div>
  <MotionRegion open={Boolean(selected)}>{selected&&<div className="architecture-detail"><div className="architecture-detail-copy">{question.inline?<div className="work-inspector-heading"><h4>{selected.label}</h4><InspectorQuestion question={question} label={label} stale={stale} error={selectionError} onSend={submit}/></div>:<h4>{selected.label}</h4>}{selected.detail&&<p>{selected.detail}</p>}{selected.facts&&<dl>{selected.facts.map((fact,index)=><div key={index}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>}</div><div className="architecture-connections"><h5 className="architecture-connections-label">Connected nodes</h5>{data.edges.filter(edge=>edge.from===selected.id||edge.to===selected.id).map(edge=>{const outgoing=edge.from===selected.id,node=data.nodes.find(node=>node.id===(outgoing?edge.to:edge.from))!;return <button type="button" key={JSON.stringify([edge.from,edge.to])} onClick={()=>{save({selectedId:node.id});selectionHalo(stage.current?.querySelector<HTMLElement>(`[data-architecture-node="${node.id}"]`)??null);}}><span>{node.label}<small>{edge.label??(outgoing?'Outgoing connection':'Incoming connection')}</small></span><ArrowRight size={13}/></button>;})}{!data.edges.some(edge=>edge.from===selected.id||edge.to===selected.id)&&<p>No supplied connections.</p>}</div></div>}</MotionRegion>
  {!data.nodes.length&&<p className="work-object-empty">No architecture nodes were supplied.</p>}
  {!question.inline&&p.actionId&&<footer className="work-object-footer"><span>{stale??'Select a node to inspect its connections.'}</span>{' '}<button type="button" className="primary" disabled={question.busy||!selected||Boolean(stale)} onClick={submit}>{question.busy?'Sending\u2026':label}</button></footer>}
  {!question.inline&&<ActionError error={selectionError||question.error}/>}<Source text={data.source}/>
 </section>;
}

type Span=TraceData['spans'][number];
type TraceEvent=z.output<typeof EXPLORATION_DATA_SCHEMAS.LogExplorer>['events'][number];
function TraceEvents({span,events,sharedInventory}:{span:Span;events:TraceEvent[]|undefined;sharedInventory:boolean}){
 const related=events?.filter(event=>span.correlationId&&event.correlationId===span.correlationId)??[];
 const other=sharedInventory?[]:events?.filter(event=>!span.correlationId||event.correlationId!==span.correlationId)??[];
 const row=(event:TraceEvent)=><details key={event.id} className="trace-event">
  <summary><span className={`trace-event-level is-${event.level}`}>{event.level}</span>{' '}<span>{event.message}</span></summary>
  <dl><div><dt>Time</dt><dd>{event.timestamp?<time dateTime={event.timestamp}>{event.timestamp}</time>:'Unavailable'}</dd></div><div><dt>Correlation</dt><dd>{event.correlationId??'Unavailable'}</dd></div></dl>
  {event.detail&&<p>{event.detail}</p>}
 </details>;
 const empty=sharedInventory
  ? !events?'Log source unavailable.':span.correlationId?'No logs match this ID.':'No log link supplied.'
  : !events?'Log events are unavailable from the connected source.':span.correlationId?'No log event has the same correlation ID.':'No log link was supplied for this step.';
 return <div className="trace-events">
  {(!sharedInventory||related.length>0)&&<h5>{sharedInventory?'Linked logs':'Related log events'}</h5>}
  {related.length>0?related.map(row):<p className="trace-evidence-empty">{empty}</p>}
  {other.length>0&&<details className="trace-events-other"><summary>Other supplied events ({other.length})</summary>{other.map(row)}</details>}
 </div>;
}
function SpanDetail({span,question}:{span:Span;question?:ReactNode}){
 const title=<><h4>{span.name}</h4>{span.service&&<span className="trace-detail-service">{span.service}</span>}</>;
 return <div className="trace-detail">
  <div>{question?<div className="work-inspector-heading">{title}{question}</div>:title}{span.detail&&<p>{span.detail}</p>}</div>
  <dl><div><dt>Status</dt><dd className={`trace-detail-status is-${span.status}`}>{span.status}</dd></div><div><dt>Relative start</dt><dd>{span.startMs===undefined?'Timing unavailable':milliseconds(span.startMs)}</dd></div><div><dt>Duration</dt><dd>{span.durationMs===undefined?'Timing unavailable':milliseconds(span.durationMs)}</dd></div></dl>
 </div>;
}
function traceLayout(spans:Span[],query:string,status:string,collapsed:Set<string>){
 const byId=new Map(spans.map(span=>[span.id,span])),children=new Map<string|undefined,Span[]>();
 for(const span of spans){const group=children.get(span.parentId)??[];group.push(span);children.set(span.parentId,group);}
 const matching=new Set<string>(),filtering=Boolean(query||status!=='all');
 for(const span of spans){if((status==='all'||span.status===status)&&(!query||`${span.name} ${span.service??''} ${span.detail??''}`.toLowerCase().includes(query.toLowerCase()))){matching.add(span.id);let parent=span.parentId;while(parent){matching.add(parent);parent=byId.get(parent)?.parentId;}}}
 const rows:{span:Span;depth:number;hasChildren:boolean;expanded:boolean}[]=[];
 const visit=(parent:string|undefined,depth:number)=>{for(const span of children.get(parent)??[]){if(filtering&&!matching.has(span.id))continue;const expanded=Boolean(children.get(span.id)?.some(child=>!filtering||matching.has(child.id)))&&(filtering||!collapsed.has(span.id));rows.push({span,depth,hasChildren:children.has(span.id),expanded});if(expanded)visit(span.id,depth+1);}};visit(undefined,0);
 const timed=spans.filter((span):span is Span&{startMs:number;durationMs:number}=>span.startMs!==undefined&&span.durationMs!==undefined),start=timed.length?Math.min(...timed.map(span=>span.startMs)):0,end=timed.length?Math.max(...timed.map(span=>span.startMs+span.durationMs)):0;
 return {rows,start,end,timed:timed.length>0,filtering};
}
const durationFormat=new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
const milliseconds=(value:number)=>`${durationFormat.format(value)} ms`;
function TraceWaterfall({element:{props}}:ComponentRenderProps){
 const selectionHalo=useSelectionHalo();
 const inline=useContext(ArtifactInline),workflowLinked=useContext(LinkedWorkflowTrace);
 const sharedInventory=useContext(SharedTraceLogs)==='trace';
 const p=WORK_OBJECT_SCHEMAS.TraceWaterfall.parse(props),store=useStateStore(),raw=store.get(inputPath(p.dataBinding)),tree=useRef<HTMLDivElement>(null),scroll=useRef<HTMLDivElement>(null),[selectionError,setSelectionError]=useState(''),[viewportWidth,setViewportWidth]=useState(0);
 const evidence=useRef<HTMLElement>(null),evidenceMotion=useRef<Animation|undefined>(undefined);
 const parsed=useMemo(()=>boundedWorkObjectData('TraceWaterfall',raw)?WORK_OBJECT_DATA_SCHEMAS.TraceWaterfall.safeParse(raw):null,[raw]),data=parsed?.success?parsed.data:null,saved=object(store.get(statePath(p.stateKey))),query=typeof saved.query==='string'?saved.query.slice(0,200):'',status=['ok','error','unknown'].includes(String(saved.status))?String(saved.status):'all',zoom=[1,2,4].includes(Number(saved.zoom))?Number(saved.zoom):1;
 const collapsed=useMemo(()=>new Set(Array.isArray(saved.collapsedIds)&&saved.collapsedIds.length<=200?saved.collapsedIds.filter((value):value is string=>typeof value==='string'&&value.length<=160):[]),[saved.collapsedIds]),layout=useMemo(()=>data?traceLayout(data.spans,query,status,collapsed):null,[data,query,status,collapsed]),selected=data?.spans.find(span=>span.id===saved.selectedId);
 const compactEvidence=inline&&workflowLinked&&!p.eventsBinding;
 const question=useInspectorQuestion(p,workflowLinked&&!sharedInventory,'span',data&&selected&&saved.sourceRevision===data.revision?{revision:data.revision,id:selected.id}:undefined);
 const inspected=selected??(p.eventsBinding&&!saved.selectedId?data?.spans.find(span=>!span.parentId):undefined);
 const rawEvents=p.eventsBinding?store.get(inputPath(p.eventsBinding)):undefined;
 const events=useMemo(()=>boundedExplorationData('LogExplorer',rawEvents)?EXPLORATION_DATA_SCHEMAS.LogExplorer.safeParse(rawEvents).data?.events:undefined,[rawEvents]);
 useLayoutEffect(()=>{const node=scroll.current;if(!node||compactEvidence)return;const measure=()=>setViewportWidth(node.clientWidth);measure();const observer=new ResizeObserver(measure);observer.observe(node);return()=>observer.disconnect();},[Boolean(data),compactEvidence]);
 useLayoutEffect(()=>()=>evidenceMotion.current?.cancel(),[]);
 useEntryOrnament(scroll,Boolean(layout?.timed),element=>{const first=data!.spans.find(span=>span.startMs!==undefined&&span.durationMs!==undefined);if(!first)return[];const range=layout!.end>layout!.start?layout!.end-layout!.start:1,tick=document.createElement('i');tick.className='trace-entry-tick';tick.setAttribute('aria-hidden','true');tick.style.left=`${(first.startMs!-layout!.start)/range*100}%`;element.querySelector('.trace-ruler>div')?.append(tick);return [animateTask(tick,[{transform:'scaleY(0)'},{transform:'scaleY(1)'}],120)!].filter(Boolean);});
 if(!data||!layout)return <p role="status" className="work-object-empty">Trace data is unavailable from the connected source.</p>;
 const save=(patch:Record<string,unknown>)=>{setSelectionError('');const current=object(store.get(statePath(p.stateKey)));store.set(statePath(p.stateKey),{...current,sourceRevision:patch.selectedId!==undefined?data.revision:current.sourceRevision??data.revision,...patch});};
 const toggle=(spanId:string)=>{
  const next=new Set(collapsed);if(next.has(spanId))next.delete(spanId);else next.add(spanId);
  const rows=traceLayout(data.spans,query,status,next).rows,active=tree.current?.querySelector<HTMLButtonElement>('.trace-span:focus'),activeId=active?.dataset.traceSpan??selected?.id;
  // Keep the saved selection and its source authority when pointer collapse hides it.
  if(tree.current?.contains(document.activeElement)&&activeId&&!rows.some(row=>row.span.id===activeId)){
   const entry=rows.find(row=>row.span.id===selected?.id)??rows[0];
   if(entry)tree.current.querySelector<HTMLButtonElement>(`[data-trace-span="${entry.span.id}"]`)?.focus();
  }
  save({collapsedIds:[...next]});
 };
 const select=(span:Span,target:HTMLButtonElement|null)=>{
  save({selectedId:span.id});
  if(!p.eventsBinding){selectionHalo(target?.querySelector('.trace-bar')??null);return;}
  if(inspected?.id===span.id)return;
  evidenceMotion.current?.cancel();
  evidenceMotion.current=animateTask(evidence.current,[{opacity:.62},{opacity:1}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
 };
 const focusSpan=(span:Span)=>{
  const target=tree.current?.querySelector<HTMLButtonElement>(`[data-trace-span="${span.id}"]`)??null;
  select(span,target);
  target?.focus();
 };
 const keyboard=(event:KeyboardEvent<HTMLButtonElement>,index:number)=>{
  if(!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();
  const row=layout.rows[index];
  if(event.key==='ArrowRight'){
   if(row.hasChildren&&!row.expanded&&!layout.filtering){toggle(row.span.id);return;}
   const child=layout.rows[index+1];if(child?.span.parentId===row.span.id)focusSpan(child.span);return;
  }
  if(event.key==='ArrowLeft'){
   if(row.expanded&&!layout.filtering){toggle(row.span.id);return;}
   const parent=layout.rows.find(candidate=>candidate.span.id===row.span.parentId);if(parent)focusSpan(parent.span);return;
  }
  const next=event.key==='Home'?0:event.key==='End'?layout.rows.length-1:Math.max(0,Math.min(layout.rows.length-1,index+(event.key==='ArrowDown'?1:-1)));focusSpan(layout.rows[next].span);
 };
 const submit=()=>{
  if(question.inline&&question.disabled)return;
  const raw=store.get(inputPath(p.dataBinding)),latest=boundedWorkObjectData('TraceWaterfall',raw)?WORK_OBJECT_DATA_SCHEMAS.TraceWaterfall.safeParse(raw):null,current=object(store.get(statePath(p.stateKey)));
  const span=latest?.data?.spans.find(span=>span.id===current.selectedId);
  if(!latest?.success||current.sourceRevision!==latest.data.revision||!span){setSelectionError('This trace changed. Select a current span before sending.');return;}
  question.send(latest.data.revision,span.id);
 };
 const labelWidth=inline?Math.min(220,Math.max(120,viewportWidth*.45)):220;
 const range=layout.end>layout.start?layout.end-layout.start:1,tabEntry=layout.rows.some(row=>row.span.id===inspected?.id)?inspected?.id:layout.rows[0]?.span.id,trackWidth=inline?Math.max(1,viewportWidth-labelWidth):Math.max(360,viewportWidth-220)*zoom;
 const trackStyle=compactEvidence?undefined:{width:trackWidth};
 const waterfall=<div className="trace-scroll" ref={scroll}><div className="trace-timeline" style={compactEvidence?undefined:{minWidth:labelWidth+trackWidth}}>
   <div className="trace-ruler"><span>{p.eventsBinding?'Request step / service':'Span / service'}</span><div style={trackStyle}>{layout.timed?[0,.25,.5,.75,1].map(tick=><span key={tick} style={{left:`${tick*100}%`}}>{milliseconds(layout.start+(layout.end-layout.start)*tick)}</span>):<span className="trace-no-time">Timing unavailable</span>}</div></div>
   <div className="trace-tree" role="tree" aria-label="Supplied spans" ref={tree}>{layout.rows.map(({span,depth,hasChildren,expanded},index)=>{
    const timed=span.startMs!==undefined&&span.durationMs!==undefined;
    const durationRatio=span.durationMs===undefined?0:span.durationMs/range;
    const barWidth=compactEvidence?`max(2px, ${durationRatio*100}%)`:Math.max(2,durationRatio*trackWidth);
    return <div className="trace-row" key={span.id} data-selected={inspected?.id===span.id}><button type="button" className="trace-collapse" tabIndex={-1} style={{left:Math.min(depth,8)*12+3}} disabled={!hasChildren} aria-label={`${expanded?'Collapse':'Expand'} ${span.name}`} onClick={()=>toggle(span.id)}>{hasChildren?(expanded?<ChevronDown size={12}/>:<ChevronRight size={12}/>):<span/>}</button><button type="button" className="trace-span" role="treeitem" data-trace-span={span.id} aria-label={span.name} aria-selected={inspected?.id===span.id} aria-level={depth+1} aria-expanded={hasChildren?expanded:undefined} tabIndex={tabEntry===span.id?0:-1} onClick={event=>select(span,event.currentTarget)} onKeyDown={event=>keyboard(event,index)}><span className="trace-span-label" style={{paddingLeft:Math.min(depth,8)*12+22}}><span className={`trace-status is-${span.status}`} aria-label={span.status}>{span.status==='ok'&&<Check size={8}/>}</span><span><strong>{span.name}</strong>{span.service&&<small>{span.service}</small>}</span></span><span className="trace-track" style={trackStyle}>{timed?<><span className={`trace-bar is-${span.status}`} style={{left:`${(span.startMs!-layout.start)/range*100}%`,width:barWidth}} title={`${milliseconds(span.startMs!)} start 路 ${milliseconds(span.durationMs!)} duration`}/><span className="trace-duration">{milliseconds(span.durationMs!)}</span></>:<span className="trace-unknown">Timing unavailable</span>}</span></button></div>;
   })}</div>
   {!layout.rows.length&&<p className="work-object-empty">{data.spans.length?'No supplied spans match these filters.':'No trace spans were supplied.'}</p>}
  </div></div>
 const title=sharedInventory
  ? data.title?(/\btrace\b/i.test(data.title)?data.title:`${data.title} trace`):'Request trace'
  : data.title;
 const caption=p.eventsBinding?`${data.spans.length} recorded ${data.spans.length===1?'step':'steps'}`:`${data.spans.length} supplied spans`;
 const heading=<Heading title={title} caption={compactEvidence&&!inspected?'Select a span':sharedInventory?undefined:caption}/>;
 const filters=<div className="trace-toolbar"><label className="trace-filter"><Search size={14}/><input type="search" aria-label={p.eventsBinding?'Filter request steps':'Filter spans'} placeholder={p.eventsBinding?'Find a request step…':'Filter spans...'} value={query} maxLength={200} onChange={event=>save({query:event.target.value})}/></label><Select aria-label="Span status" value={status} onValueChange={status=>save({status})} options={[{value:'all',label:'All statuses'},{value:'ok',label:'OK'},{value:'error',label:'Error'},{value:'unknown',label:'Unknown'}]}/>{!inline&&<Select aria-label="Timeline zoom" value={String(zoom)} onValueChange={zoom=>save({zoom:Number(zoom)})} options={[{value:'1',label:'1x zoom'},{value:'2',label:'2x zoom'},{value:'4',label:'4x zoom'}]}/>}</div>;
 const label=p.actionLabel??'Ask about span',stale=selected&&saved.sourceRevision!==data.revision?'Select a span again after the source changed.':undefined;
 const localQuestion=question.inline&&selected?<InspectorQuestion question={question} label={label} stale={stale} error={selectionError} onSend={submit}/>:undefined;
 const inspector=<aside ref={evidence} className="trace-evidence" aria-label="Selected span evidence" role="region">
  {inspected?<><SpanDetail span={inspected} question={localQuestion}/>{p.eventsBinding&&<TraceEvents key={inspected.id} span={inspected} events={events} sharedInventory={sharedInventory}/>}</>:<p className="trace-evidence-empty">{p.eventsBinding?'Choose a step to see its timing and logs.':'Choose a span to see its timing.'}</p>}
 </aside>;
 return <section className="work-object trace-waterfall" data-evidence={Boolean(p.eventsBinding)||undefined} data-workflow-linked={workflowLinked||undefined} data-inline-question={question.inline||undefined} aria-label={title??'Trace waterfall'} style={compactEvidence?undefined:{'--trace-label-width':`${labelWidth}px`} as CSSProperties}>
  {workflowLinked||sharedInventory?<div className="trace-linked-controls">{heading}{filters}</div>:<>{heading}{filters}</>}
  {p.eventsBinding||workflowLinked?<div className="trace-evidence-layout" data-linked-inspector={compactEvidence?(inspected?'selected':'empty'):undefined}>
   {waterfall}
   {compactEvidence?(inspected&&<div className="trace-evidence-slot">{inspector}</div>):inspector}
  </div>:<>{waterfall}<MotionRegion open={Boolean(selected)}>{selected&&<SpanDetail span={selected}/>}</MotionRegion></>}
  {!question.inline&&p.actionId&&<footer className="work-object-footer"><span>{stale??'Times come from the supplied trace.'}</span>{' '}<button type="button" className="primary" disabled={question.busy||!selected||Boolean(stale)} onClick={submit}>{question.busy?'Sending\u2026':label}</button></footer>}
  {!question.inline&&<ActionError error={selectionError||question.error}/>}<Source text={data.source}/>
 </section>;
}
export const WORK_OBJECT_REGISTRY:ComponentRegistry={WorkflowBoard,ArchitectureCanvas,TraceWaterfall};
