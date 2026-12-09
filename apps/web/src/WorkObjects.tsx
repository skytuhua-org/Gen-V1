import {useContext,useId,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type KeyboardEvent,type RefObject} from 'react';
import {useStateStore,type ComponentRegistry,type ComponentRenderProps} from '@json-render/react';
import {ArrowRight,Check,ChevronDown,ChevronRight,Database,Focus,GripVertical,Layers,Monitor,Search,Server,Workflow} from 'lucide-react';
import {WORK_OBJECT_SCHEMAS,WORK_OBJECT_DATA_SCHEMAS,boundedWorkObjectData,readBoardDraft,boardDraftMatchesSource,boardProposal,type BoardDraft,type WorkflowData,type ArchitectureData,type TraceData} from '../../../packages/ui-catalog/work-objects';
import {ArtifactInline,ArtifactTitle,inputPath,statePath,useTaskAction} from './task-context';
import {MotionRegion,animateTask} from './task-motion';
import {readMotionPolicy,observeMotionPolicy} from './motion-policy';
import {Select} from '../../../packages/ui-shell/Select';
import './work-objects.css';

const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
function Heading({title,caption}:{title?:string;caption:string}){
 const outer=useContext(ArtifactTitle);
 return <header className="work-object-heading">{title&&title!==outer?<h3>{title}</h3>:<span/>}<span>{caption}</span></header>;
}
function ActionError({error}:{error:string}){return error?<p className="error-text" role="status">{error}</p>:null;}

type Cause='pointer'|'keyboard'|'program';
/** Exact duration on the repository enter curve; animateTask owns policy/speed. */
const accent=(element:Element|null|undefined,frames:Keyframe[],ms:number)=>animateTask(element??null,frames,ms,{duration:'--ui-motion-none',easing:'--ui-ease-enter'});

/** One first-publication ornament per surface. Runs only while the owning artifact
 * is in its host "entering" phase under full effective motion, cancels on first
 * input, policy downgrade, source swap or unmount. */
function useEntryOrnament(ref:RefObject<HTMLElement|null>,enabled:boolean,decorate:(root:HTMLElement)=>Animation[]){
 const done=useRef(false),decorateRef=useRef(decorate);decorateRef.current=decorate;
 useLayoutEffect(()=>{
  if(!enabled||done.current)return;
  let animations:Animation[]=[],stopObserving=()=>{};
  const frame=requestAnimationFrame(()=>{
   const element=ref.current;
   if(!element||done.current)return;
   const artifact=element.closest('.artifact');
   if(artifact?.getAttribute('data-entry-phase')!=='entering'||readMotionPolicy()!=='full')return;
   done.current=true;
   animations=decorateRef.current(element);
   const stop=()=>animations.forEach(item=>item.cancel());
   const stopAll=()=>{artifact.removeEventListener('pointerdown',stop);artifact.removeEventListener('focusin',stop);stopObserving();};
   stopObserving=observeMotionPolicy(policy=>{if(policy!=='full')stop();});
   artifact.addEventListener('pointerdown',stop,{once:true});
   artifact.addEventListener('focusin',stop,{once:true});
   Promise.allSettled(animations.map(item=>item.finished)).then(stopAll);
  });
  return()=>{cancelAnimationFrame(frame);stopObserving();animations.forEach(item=>item.cancel());};
 },[enabled,ref]);
}

/** Pending local move: rect snapshot taken before the store write, consumed by the
 * first committed layout carrying the expected revision and destination. Only a
 * pointer-validated move claims one; keyboard, restore and remote updates settle. */
type PendingMove={cardId:string;laneId:string;revision:string;rects:Map<string,DOMRect>};
type Proposal=NonNullable<ReturnType<typeof boardProposal>>;
const submittedMatchesProposal=(submitted:BoardDraft['submitted'],proposal:Proposal):boolean=>Boolean(submitted&&submitted.sourceRevision===proposal.sourceRevision&&submitted.moves.length===proposal.moves.length&&submitted.moves.every((move,index)=>{const other=proposal.moves[index]!;return move.cardId===other.cardId&&move.fromLaneId===other.fromLaneId&&move.toLaneId===other.toLaneId;}));

export function WorkflowBoard({element:{props}}:ComponentRenderProps){
 const inline=useContext(ArtifactInline);
 const p=WORK_OBJECT_SCHEMAS.WorkflowBoard.parse(props),store=useStateStore(),action=useTaskAction(),raw=store.get(inputPath(p.dataBinding)),stage=useRef<HTMLDivElement>(null),dragged=useRef<string|null>(null),[dropLane,setDropLane]=useState<string|null>(null),[selectionError,setSelectionError]=useState(''),[liveMessage,setLiveMessage]=useState({sequence:0,text:''});
 const parsed=useMemo(()=>boundedWorkObjectData('WorkflowBoard',raw)?WORK_OBJECT_DATA_SCHEMAS.WorkflowBoard.safeParse(raw):null,[raw]);
 const data=parsed?.success?parsed.data:null,saved=data?readBoardDraft(store.get(statePath(p.stateKey)),data):null,hintId=useId(),cardPrefix=useId().replace(/[^a-zA-Z0-9_-]/g,'');
 const stale=Boolean(data&&saved&&!boardDraftMatchesSource(saved,data)),placements=new Map(stale?data?.cards.map(card=>[card.id,card.laneId]):saved?.placements.map(row=>[row.cardId,row.laneId])),selected=data?.cards.find(card=>card.id===saved?.selectedId),proposal=data?boardProposal(saved,data):null;
 const sentWaiting=Boolean(proposal&&submittedMatchesProposal(saved?.submitted,proposal));
 const pendingMove=useRef<PendingMove|null>(null),transfers=useRef(new Map<string,Animation>()),selectCause=useRef<Cause|null>(null);
 const layoutKey=JSON.stringify([data?.revision,saved?.placements]);
 const stopTransfers=()=>{transfers.current.forEach(item=>item.cancel());transfers.current.clear();};
 useLayoutEffect(()=>{
  const pending=pendingMove.current;pendingMove.current=null;
  if(stale||!data){stopTransfers();return;}
  if(!pending||pending.revision!==data.revision||placements.get(pending.cardId)!==pending.laneId||readMotionPolicy()!=='full')return;
  for(const card of stage.current?.querySelectorAll<HTMLElement>('[data-work-card]')??[]){
   const id=card.dataset.workCard!,before=pending.rects.get(id),after=card.getBoundingClientRect();
   if(!before)continue;
   const dx=before.left-after.left,dy=before.top-after.top;
   if(Math.hypot(dx,dy)<=1||after.bottom<0||after.top>innerHeight)continue;
   transfers.current.get(id)?.cancel();
   const animation=card.animate([{transform:`translate(${dx}px,${dy}px)`},{transform:'translate(0px,0px)'}],{duration:220,easing:'cubic-bezier(.4,0,.2,1)'});
   transfers.current.set(id,animation);
   animation.addEventListener('finish',()=>transfers.current.delete(id),{once:true});
   animation.addEventListener('cancel',()=>transfers.current.delete(id),{once:true});
  }
 },[layoutKey]);
 useLayoutEffect(()=>{
  const stopObservingMotion=observeMotionPolicy(policy=>{if(policy!=='full')stopTransfers();});
  return()=>{stopObservingMotion();stopTransfers();};
 },[]);
 useEntryOrnament(stage,Boolean(data),element=>{const lane=[...element.querySelectorAll<HTMLElement>('.workflow-lane')].find(item=>item.querySelector('.workflow-card'));const count=lane?.querySelector<HTMLElement>('.workflow-lane-count');if(!count)return[];const mark=document.createElement('i');mark.className='workflow-count-underline';mark.setAttribute('aria-hidden','true');count.append(mark);return [animateTask(mark,[{transform:'scaleX(0)'},{transform:'scaleX(1)'}],120)!].filter(Boolean);});
 if(!data||!saved)return <p role="status" className="work-object-empty">Workflow data is unavailable from the connected source.</p>;
 const current=()=>readBoardDraft(store.get(statePath(p.stateKey)),data);
 const save=(value:ReturnType<typeof current>)=>{setSelectionError('');store.set(statePath(p.stateKey),value);};
 const select=(cardId:string)=>save({...current(),selectedId:cardId});
 const announce=(text:string)=>setLiveMessage(current=>({sequence:current.sequence+1,text}));
 const move=(cardId:string,laneId:string,cause:Cause)=>{
  const latest=current();if(!boardDraftMatchesSource(latest,data)||!data.cards.some(card=>card.id===cardId)||!data.lanes.some(lane=>lane.id===laneId))return;
  if(latest.placements.find(row=>row.cardId===cardId)?.laneId===laneId){
   save({...latest,selectedId:cardId});
   requestAnimationFrame(()=>stage.current?.querySelector<HTMLButtonElement>(`[data-card-select="${cardId}"]`)?.focus({preventScroll:true}));
   return;
  }
  if(cause==='pointer'){stopTransfers();const rects=new Map<string,DOMRect>();stage.current?.querySelectorAll<HTMLElement>('[data-work-card]').forEach(card=>rects.set(card.dataset.workCard!,card.getBoundingClientRect()));pendingMove.current={cardId,laneId,revision:data.revision,rects};}
  const nextPlacements=latest.placements.map(row=>row.cardId===cardId?{...row,laneId}:row),nextDraft={...latest,selectedId:cardId,placements:nextPlacements};
  save(nextDraft);
  const card=data.cards.find(item=>item.id===cardId)!,lane=data.lanes.find(item=>item.id===laneId)!,unsent=nextPlacements.filter(row=>{const source=data.cards.find(item=>item.id===row.cardId)!;return source.laneId!==row.laneId;}).length,nextProposal=boardProposal(nextDraft,data),alreadySent=nextProposal&&submittedMatchesProposal(nextDraft.submitted,nextProposal);
  announce(!unsent?`${card.title} moved back to ${lane.label}. No unsent moves.`:alreadySent?`${card.title} moved to ${lane.label}. ${unsent} ${unsent===1?'move':'moves'} already sent, waiting for the source to update.`:`${card.title} moved to ${lane.label}. ${unsent} unsent ${unsent===1?'move':'moves'}.`);
  requestAnimationFrame(()=>stage.current?.querySelector<HTMLButtonElement>(`[data-card-select="${cardId}"]`)?.focus({preventScroll:true}));
 };
 const keyboard=(event:KeyboardEvent<HTMLButtonElement>,card:WorkflowData['cards'][number])=>{
  if(!event.altKey||!['ArrowLeft','ArrowRight'].includes(event.key))return;event.preventDefault();const index=data.lanes.findIndex(lane=>lane.id===placements.get(card.id)),next=index+(event.key==='ArrowRight'?1:-1);if(data.lanes[next])move(card.id,data.lanes[next].id,'keyboard');
 };
 const submit=()=>{
  const latest=store.get(inputPath(p.dataBinding)),source=boundedWorkObjectData('WorkflowBoard',latest)?WORK_OBJECT_DATA_SCHEMAS.WorkflowBoard.safeParse(latest):null,payload=source?.success?boardProposal(readBoardDraft(store.get(statePath(p.stateKey)),source.data),source.data):null;
  if(!payload){setSelectionError('The source or local draft changed. Review the current cards before sending.');return;}
  if(p.actionId)void (async()=>{const sent=await action.run(p.actionId!,payload);if(sent){const draft=readBoardDraft(store.get(statePath(p.stateKey)),data);save({...draft,submitted:JSON.parse(JSON.stringify(payload))});announce(`Proposal sent: ${payload.moves.length} ${payload.moves.length===1?'move':'moves'}. Waiting for the source to update.`);}else announce('Proposal not sent. Review the error message.');})();
 };
 return <section className="work-object workflow-board" aria-label={data.title??'Workflow board'}>
  <Heading title={data.title} caption={`${data.cards.length} cards \u00b7 ${stale?'local draft out of date':proposal?(sentWaiting?`${proposal.moves.length} ${proposal.moves.length===1?'move':'moves'} sent, waiting for source`:`${proposal.moves.length} unsent ${proposal.moves.length===1?'move':'moves'}`):'no unsent changes'}`}/><p className="surface-purpose">These are the source's cards. Move a card to propose a change. Nothing moves until you send it.</p>
  <p className="work-object-legend">Lane dots show moved cards — empty = none · half-filled = some · filled = all</p><div className="workflow-lanes-scroll"><div className="workflow-lanes" aria-describedby={hintId} ref={stage} style={{gridTemplateColumns:inline?'repeat(auto-fit,minmax(min(100%,170px),1fr))':`repeat(${data.lanes.length},minmax(170px,1fr))`}}>
   {data.lanes.map((lane)=>{
    const cards=data.cards.filter(card=>placements.get(card.id)===lane.id);
    return <section key={lane.id} role="region" aria-label={`${lane.label}, ${cards.length} ${cards.length===1?'card':'cards'}, ${cards.length&&cards.every(card=>placements.get(card.id)!==card.laneId)?'all cards moved locally':cards.some(card=>placements.get(card.id)!==card.laneId)?'some cards moved locally':'no cards moved locally'}`} className="workflow-lane" data-drop-target={dropLane===lane.id} onDragOver={event=>{if(!dragged.current||stale)return;event.preventDefault();event.dataTransfer.dropEffect='move';setDropLane(lane.id);}} onDragLeave={event=>{if(!(event.relatedTarget instanceof Node)||!event.currentTarget.contains(event.relatedTarget))setDropLane(null);}} onDrop={event=>{event.preventDefault();const cardId=dragged.current;dragged.current=null;setDropLane(null);if(cardId)move(cardId,lane.id,'pointer');}}>
     <header><span className={`workflow-lane-mark mark-${cards.length&&cards.every(card=>placements.get(card.id)!==card.laneId)?2:cards.some(card=>placements.get(card.id)!==card.laneId)?1:0}`} aria-hidden="true"/><h4>{lane.label}</h4>{' '}<span className="workflow-lane-count">{cards.length}</span></header>{lane.detail&&<p className="workflow-lane-description">{lane.detail}</p>}
     <div className="workflow-lane-cards">{cards.map(card=><article key={card.id} className="workflow-card" data-work-card={card.id} data-selected={selected?.id===card.id} draggable={!stale} onDragStart={event=>{if(stale){event.preventDefault();return;}dragged.current=card.id;event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',card.id);select(card.id);}} onDragEnd={()=>{dragged.current=null;setDropLane(null);}}>
      <button type="button" className="workflow-card-select" data-card-select={card.id} aria-labelledby={`${cardPrefix}-${card.id}-tag ${cardPrefix}-${card.id}-title ${cardPrefix}-${card.id}-owner${placements.get(card.id)!==card.laneId?` ${cardPrefix}-${card.id}-moved`:''}`} aria-pressed={selected?.id===card.id} onClick={()=>select(card.id)} onKeyDown={event=>keyboard(event,card)}><span className="workflow-card-tag" id={`${cardPrefix}-${card.id}-tag`}>{card.tag??'Work item'}<GripVertical size={12} aria-hidden="true"/></span><strong id={`${cardPrefix}-${card.id}-title`}>{card.title}</strong><span className="workflow-card-owner">{card.owner?<><span className="workflow-avatar" aria-hidden="true">{card.owner.slice(0,1).toUpperCase()}</span><span id={`${cardPrefix}-${card.id}-owner`}>{card.owner}</span></>:<span id={`${cardPrefix}-${card.id}-owner`}>Unassigned</span>}{placements.get(card.id)!==card.laneId&&<span className="workflow-local" id={`${cardPrefix}-${card.id}-moved`}>{sentWaiting?'Move sent':'Moved (not sent)'}</span>}</span></button>
     </article>)}{!cards.length&&<p className="workflow-lane-empty">Drop a card here</p>}</div>
    </section>;
   })}
  </div></div>
  <p className="work-object-legend" id={hintId}>Drag cards or use Alt + Left / Right</p>
  <MotionRegion open={Boolean(selected)}><div className="workflow-selected">{selected&&<><div><strong id={`${cardPrefix}-selected-title`}>{selected.title}</strong>{selected.detail&&<p>{selected.detail}</p>}</div><label><span>Change lane</span><span className="workflow-move-select" onPointerDownCapture={()=>{selectCause.current='pointer';}} onKeyDownCapture={()=>{selectCause.current='keyboard';}}><Select aria-label="Change lane" aria-describedby={`${cardPrefix}-selected-title`} value={placements.get(selected.id)??''} disabled={stale} onValueChange={laneId=>{const cause=selectCause.current??'program';selectCause.current=null;move(selected.id,laneId,cause);}} options={data.lanes.map(lane=>({value:lane.id,label:lane.label}))}/></span></label></>}</div></MotionRegion>
  {stale&&<div className="workflow-stale"><p>The source moved on. Your local move is out of date. Reset to the source or re-do the move.</p><button type="button" className="secondary" onClick={()=>{const {previous,...checkpoint}=current();save({sourceRevision:data.revision,selectedId:null,placements:data.cards.map(card=>({cardId:card.id,laneId:card.laneId})),previous:checkpoint});}}>Reset to source</button></div>}
  <span role="status" aria-live="polite" aria-atomic="true" className="sr-only"><span key={liveMessage.sequence}>{liveMessage.text}</span></span>
  <footer className="work-object-footer"><span className="work-object-footer-caption">Sends your local moves to the agent as a proposal.</span><span>{proposal?(sentWaiting?`${proposal.moves.length} ${proposal.moves.length===1?'move':'moves'} sent, waiting for source`:`${proposal.moves.length} unsent ${proposal.moves.length===1?'move':'moves'}`):''}</span>{p.actionId&&<>{' '}<button type="button" className="primary" disabled={action.busy||!proposal||stale} onClick={submit}>{action.busy?'Sending…':proposal?(sentWaiting?(proposal.moves.length===1?'Send 1 card again':`Send ${proposal.moves.length} cards again`):!stale&&p.actionLabel?p.actionLabel:proposal.moves.length===1?'Send 1 card':`Send ${proposal.moves.length} cards`):'No moves to send'}</button></>}</footer>
  <ActionError error={selectionError||action.error}/>
 </section>;
}

// Selection decoration is event-driven: restored state never replays it.
function useSelectionHalo(){
 const cleanup=useRef<(()=>void)|undefined>(undefined);
 useLayoutEffect(()=>()=>cleanup.current?.(),[]);
 return (target:HTMLElement|null,durationMs=360)=>{
  cleanup.current?.();cleanup.current=undefined;
  if(!target||readMotionPolicy()!=='full')return;
  const halo=document.createElement('span');halo.className='work-selection-halo';halo.setAttribute('aria-hidden','true');target.append(halo);
  const animation=halo.animate([{opacity:0,borderColor:'var(--ui-focus-ring,#808080)'},{opacity:.65,borderColor:'var(--ui-focus-ring,#808080)',offset:.35},{opacity:0,borderColor:'var(--ui-focus-ring,#808080)'}],{duration:durationMs,easing:'cubic-bezier(.16,1,.3,1)'});
  let disposed=false;
  const settle=()=>{if(disposed)return;disposed=true;observer.disconnect();stopObservingMotion();animation.removeEventListener('finish',settle);animation.removeEventListener('cancel',settle);animation.cancel();halo.remove();};
  const observer=new MutationObserver(settle);observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  const stopObservingMotion=observeMotionPolicy(policy=>{if(policy!=='full')settle();});
  animation.addEventListener('finish',settle);animation.addEventListener('cancel',settle);cleanup.current=settle;
 };
}
const nodeIcons={client:Monitor,service:Server,store:Database,queue:Layers};
function architectureLayout(data:ArchitectureData,availableWidth?:number){
 if(availableWidth!==undefined){
  const width=Math.max(174,availableWidth),columns=Math.max(1,Math.floor(width/190)),columnWidth=width/columns,positions=new Map<string,{x:number;y:number}>(),labels=new Map<string,{x:number;y:number}>();let top=0;
  for(let offset=0;offset<data.layers.length;offset+=columns){
   const layers=data.layers.slice(offset,offset+columns),groups=layers.map(layer=>data.nodes.filter(node=>node.layerId===layer.id));
   layers.forEach((layer,index)=>{const x=index*columnWidth+(columnWidth-144)/2;labels.set(layer.id,{x,y:top+19});groups[index].forEach((node,row)=>positions.set(node.id,{x,y:top+60+row*100}));});
   top+=Math.max(1,...groups.map(group=>group.length))*100+65;
  }
  return {width,height:Math.max(210,top),positions,labels};
 }
 const width=Math.max(360,data.layers.length*190+30),groups=data.layers.map(layer=>data.nodes.filter(node=>node.layerId===layer.id)),height=Math.max(210,...groups.map(group=>group.length*100+65));
 const positions=new Map<string,{x:number;y:number}>();groups.forEach((nodes,index)=>nodes.forEach((node,row)=>positions.set(node.id,{x:30+index*190,y:60+row*100})));
 return {width,height,positions,labels:new Map(data.layers.map((layer,index)=>[layer.id,{x:30+index*190,y:19}]))};
}
function ArchitectureCanvas({element:{props}}:ComponentRenderProps){
 const selectionHalo=useSelectionHalo();
 const inline=useContext(ArtifactInline),viewport=useRef<HTMLDivElement>(null),[availableWidth,setAvailableWidth]=useState(360);
 const p=WORK_OBJECT_SCHEMAS.ArchitectureCanvas.parse(props),store=useStateStore(),action=useTaskAction(),raw=store.get(inputPath(p.dataBinding)),markerId=useId().replace(/[^a-zA-Z0-9_-]/g,''),nodePrefix=useId().replace(/[^a-zA-Z0-9_-]/g,''),stage=useRef<HTMLDivElement>(null),[selectionError,setSelectionError]=useState('');
 const parsed=useMemo(()=>boundedWorkObjectData('ArchitectureCanvas',raw)?WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas.safeParse(raw):null,[raw]),data=parsed?.success?parsed.data:null,saved=object(store.get(statePath(p.stateKey)));
 const selected=data?.nodes.find(node=>node.id===saved.selectedId),focus=saved.neighborsOnly===true,neighbors=new Set(selected?[selected.id,...data!.edges.flatMap(edge=>edge.from===selected.id?[edge.to]:edge.to===selected.id?[edge.from]:[])]:[]),layout=useMemo(()=>data?architectureLayout(data,inline?availableWidth:undefined):null,[data,inline,availableWidth]),detailMotion=useRef(true);
 useLayoutEffect(()=>{const area=viewport.current;if(!inline||!area)return;const measure=()=>{if(area.clientWidth)setAvailableWidth(area.clientWidth);};measure();const observer=new ResizeObserver(measure);observer.observe(area);return()=>observer.disconnect();},[inline,Boolean(data)]);
 useEntryOrnament(stage,Boolean(data&&layout&&data.edges.length),element=>{const edge=data!.edges[0],positions=layout!.positions,from=positions.get(edge.from)!,to=positions.get(edge.to)!,forward=to.x>from.x,vertical=inline&&Math.abs(to.x-from.x)<1,tip=vertical?{x:to.x+72,y:to.y+(to.y>from.y?0:66)}:{x:forward?to.x:to.x+144,y:to.y+33},angle=vertical?(to.y>from.y?90:-90):forward?0:180;const head=document.createElementNS('http://www.w3.org/2000/svg','path');head.setAttribute('d','M0 0 L6 3 L0 6 Z');head.setAttribute('transform',`translate(${tip.x} ${tip.y}) rotate(${angle}) translate(-5 -3)`);head.setAttribute('class','architecture-entry-arrow');element.querySelector('svg')?.append(head);return [animateTask(head,[{opacity:.55},{opacity:1}],140)!].filter(Boolean);});
 if(!data||!layout)return <p role="status" className="work-object-empty">Architecture data is unavailable from the connected source.</p>;
 const save=(patch:Record<string,unknown>)=>{setSelectionError('');const current=object(store.get(statePath(p.stateKey)));store.set(statePath(p.stateKey),{...current,sourceRevision:patch.selectedId!==undefined?data.revision:current.sourceRevision??data.revision,...patch});};
 const select=(nodeId:string,cause:Cause)=>{
  const reselect=saved.selectedId===nodeId;
  save({selectedId:nodeId});detailMotion.current=cause!=='keyboard';
  if(cause==='pointer'&&!reselect)selectionHalo(stage.current?.querySelector<HTMLElement>(`[data-architecture-node="${nodeId}"]`)??null,140);
 };
 const keyboard=(event:KeyboardEvent<HTMLButtonElement>,index:number)=>{
  if(!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?data.nodes.length-1:Math.max(0,Math.min(data.nodes.length-1,index+(['ArrowDown','ArrowRight'].includes(event.key)?1:-1)));const node=data.nodes[next];select(node.id,'keyboard');stage.current?.querySelector<HTMLButtonElement>(`[data-architecture-node="${node.id}"]`)?.focus({preventScroll:true});
 };
 const submit=()=>{
  const raw=store.get(inputPath(p.dataBinding)),latest=boundedWorkObjectData('ArchitectureCanvas',raw)?WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas.safeParse(raw):null,current=object(store.get(statePath(p.stateKey)));
  if(!latest?.success||current.sourceRevision!==latest.data.revision||!latest.data.nodes.some(node=>node.id===current.selectedId)){setSelectionError('This graph changed. Select a current node before sending.');return;}
  if(p.actionId)void action.run(p.actionId,{sourceRevision:latest.data.revision,nodeId:current.selectedId});
 };
 return <section className="work-object architecture-canvas" aria-label={data.title??'Architecture schematic'}>
  <Heading title={data.title} caption={`${data.nodes.length} nodes \u00b7 ${data.edges.length} connections`}/><p className="surface-purpose">The supplied map of components. Select a node to inspect its connections; the agent is told which node.</p>
  <div className="architecture-toolbar"><span><Workflow size={14}/>Supplied architecture</span><button type="button" className="secondary" aria-pressed={focus} disabled={!selected} onClick={()=>save({neighborsOnly:!focus})}><Focus size={13}/>Focus neighbors</button><span className="work-object-legend">Dims everything except the selected node's direct connections</span></div>
  <div className="architecture-scroll" ref={viewport}><div className="architecture-stage" ref={stage} style={{width:layout.width,height:layout.height}}>
   {data.layers.map(layer=>{const point=layout.labels.get(layer.id)!;return <span className="architecture-layer-label" key={layer.id} style={{left:point.x,top:point.y}}>{layer.label}</span>;})}
   <svg width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`} aria-label="Supplied directed connections" role="img"><defs><marker id={markerId} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6"/></marker></defs>{data.edges.map(edge=>{
    const from=layout.positions.get(edge.from)!,to=layout.positions.get(edge.to)!,forward=to.x>from.x,start=forward?from.x+144:from.x,end=forward?to.x:to.x+144,curve=Math.max(30,Math.abs(end-start)/2),connected=Boolean(selected&&(edge.from===selected.id||edge.to===selected.id));
    const vertical=inline&&Math.abs(to.x-from.x)<1,down=to.y>from.y,fromY=from.y+(down?66:0),toY=to.y+(down?0:66),middle=(fromY+toY)/2;
    const route=vertical?`M${from.x+72} ${fromY} C${from.x+72} ${middle},${to.x+72} ${middle},${to.x+72} ${toY}`:`M${start} ${from.y+33} C${start+(forward?curve:-curve)} ${from.y+33},${end-(forward?curve:-curve)} ${to.y+33},${end} ${to.y+33}`;
    return <g key={JSON.stringify([edge.from,edge.to])} data-focused={connected} data-dimmed={focus&&selected&&!connected?'true':'false'}><title>{data.nodes.find(node=>node.id===edge.from)!.label} to {data.nodes.find(node=>node.id===edge.to)!.label}{edge.label?`: ${edge.label}`:''}</title><path className="architecture-edge" d={route} markerEnd={`url(#${markerId})`}/></g>;
   })}</svg>
   {data.nodes.map((node,index)=>{const position=layout.positions.get(node.id)!,Icon=nodeIcons[node.kind];return <button type="button" className={`architecture-node is-${node.kind}`} data-architecture-node={node.id} data-dimmed={focus&&selected&&!neighbors.has(node.id)?'true':'false'} key={node.id} style={{left:position.x,top:position.y}} aria-labelledby={`${nodePrefix}-${node.id}-kind ${nodePrefix}-${node.id}-label`} aria-pressed={selected?.id===node.id} onClick={event=>select(node.id,event.detail>0?'pointer':'keyboard')} onKeyDown={event=>keyboard(event,index)}><Icon size={17} aria-hidden="true"/><span><small id={`${nodePrefix}-${node.id}-kind`}>{node.kind}</small><strong id={`${nodePrefix}-${node.id}-label`}>{node.label}</strong></span></button>;})}
  </div></div>
  <MotionRegion open={Boolean(selected)} animate={detailMotion.current}>{selected&&<div className="architecture-detail"><div className="architecture-detail-copy"><h4>{selected.label}</h4>{selected.detail&&<p>{selected.detail}</p>}{selected.facts&&<dl>{selected.facts.map((fact,index)=><div key={index}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>}</div><div className="architecture-connections"><h5 className="architecture-connections-label">Connected nodes</h5>{data.edges.filter(edge=>edge.from===selected.id||edge.to===selected.id).map(edge=>{const outgoing=edge.from===selected.id,node=data.nodes.find(node=>node.id===(outgoing?edge.to:edge.from))!;return <button type="button" key={JSON.stringify([edge.from,edge.to])} onClick={event=>select(node.id,event.detail>0?'pointer':'keyboard')}><span>{node.label}<small>{edge.label?`${outgoing?'\u2192':'\u2190'} ${edge.label}`:outgoing?'\u2192 outgoing':'\u2190 incoming'}</small></span><ArrowRight size={13}/></button>;})}{!data.edges.some(edge=>edge.from===selected.id||edge.to===selected.id)&&<p>No connections in the supplied map.</p>}</div></div>}</MotionRegion>
  {!data.nodes.length&&<p className="work-object-empty">No architecture nodes were supplied.</p>}
  {p.actionId&&<footer className="work-object-footer"><span className="work-object-footer-caption">Tells the agent you want to discuss the selected node.</span><span>{selected&&saved.sourceRevision!==data.revision?'Select a node again after the source changed.':'Select a node to inspect its connections.'}</span>{' '}<button type="button" className="primary" disabled={action.busy||!selected||saved.sourceRevision!==data.revision} onClick={submit}>{action.busy?'Sending…':p.actionLabel??'Ask about this node'}</button></footer>}
  <ActionError error={selectionError||action.error}/>
 </section>;
}

type Span=TraceData['spans'][number];
function traceLayout(spans:Span[],query:string,status:string,collapsed:Set<string>){
 const byId=new Map(spans.map(span=>[span.id,span])),children=new Map<string|undefined,Span[]>();
 for(const span of spans){const group=children.get(span.parentId)??[];group.push(span);children.set(span.parentId,group);}
 const matching=new Set<string>(),filtering=Boolean(query||status!=='all');
 for(const span of spans){if((status==='all'||span.status===status)&&(!query||`${span.name} ${span.service??''} ${span.detail??''}`.toLowerCase().includes(query.toLowerCase()))){matching.add(span.id);let parent=span.parentId;while(parent){matching.add(parent);parent=byId.get(parent)?.parentId;}}}
 const rows:{span:Span;depth:number;hasChildren:boolean;expanded:boolean}[]=[];
 const visit=(parent:string|undefined,depth:number)=>{for(const span of children.get(parent)??[]){if(filtering&&!matching.has(span.id))continue;const expanded=Boolean(children.get(span.id)?.some(child=>!filtering||matching.has(child.id)))&&(filtering||!collapsed.has(span.id));rows.push({span,depth,hasChildren:children.has(span.id),expanded});if(expanded)visit(span.id,depth+1);}};visit(undefined,0);
 const timed=spans.filter((span):span is Span&{startMs:number;durationMs:number}=>span.startMs!==undefined&&span.durationMs!==undefined),started=spans.filter((span):span is Span&{startMs:number}=>span.startMs!==undefined),start=started.length?Math.min(...started.map(span=>span.startMs)):0,end=started.length?Math.max(...started.map(span=>span.startMs+(span.durationMs??0))):0,partial=spans.some(span=>span.startMs!==undefined&&span.durationMs===undefined);
 return {rows,start,end,timed:timed.length>0,partial,filtering};
}
const durationFormat=new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
const milliseconds=(value:number)=>`${durationFormat.format(value)} ms`;
function TraceWaterfall({element:{props}}:ComponentRenderProps){
 const selectionHalo=useSelectionHalo();
 const inline=useContext(ArtifactInline);
 const p=WORK_OBJECT_SCHEMAS.TraceWaterfall.parse(props),store=useStateStore(),action=useTaskAction(),raw=store.get(inputPath(p.dataBinding)),tree=useRef<HTMLDivElement>(null),scroll=useRef<HTMLDivElement>(null),tracePrefix=useId().replace(/[^a-zA-Z0-9_-]/g,''),[selectionError,setSelectionError]=useState(''),[viewportWidth,setViewportWidth]=useState(0);
 const parsed=useMemo(()=>boundedWorkObjectData('TraceWaterfall',raw)?WORK_OBJECT_DATA_SCHEMAS.TraceWaterfall.safeParse(raw):null,[raw]),data=parsed?.success?parsed.data:null,saved=object(store.get(statePath(p.stateKey))),query=typeof saved.query==='string'?saved.query.slice(0,200):'',status=['ok','error','unknown'].includes(String(saved.status))?String(saved.status):'all',zoom=[1,2,4].includes(Number(saved.zoom))?Number(saved.zoom):1;
 const collapsed=useMemo(()=>new Set(Array.isArray(saved.collapsedIds)&&saved.collapsedIds.length<=200?saved.collapsedIds.filter((value):value is string=>typeof value==='string'&&value.length<=160):[]),[saved.collapsedIds]),layout=useMemo(()=>data?traceLayout(data.spans,query,status,collapsed):null,[data,query,status,collapsed]),selected=data?.spans.find(span=>span.id===saved.selectedId),detailMotion=useRef(true),anchor=useRef<{id:string;top:number}|null>(null),previousStatus=useRef(new Map<string,string>()),statusBaseline=useRef(false);
 useLayoutEffect(()=>{const node=scroll.current;if(!node)return;const measure=()=>setViewportWidth(node.clientWidth);measure();const observer=new ResizeObserver(measure);observer.observe(node);return()=>observer.disconnect();},[Boolean(data)]);
 // Reader anchor: keep the previously visible row at its viewport y across source
 // appends/replacements that retain it; a status change on a visible span gets a
 // 120 ms label-opacity accent.
 useLayoutEffect(()=>{
  const node=scroll.current;if(!node)return;
  if(anchor.current){const row=node.querySelector<HTMLElement>(`[data-trace-span="${CSS.escape(anchor.current.id)}"]`);if(row)node.scrollTop+=row.getBoundingClientRect().top-anchor.current.top;}
  const top=node.getBoundingClientRect().top,visible=[...node.querySelectorAll<HTMLElement>('[data-trace-span]')].find(entry=>entry.getBoundingClientRect().bottom>=top-1);
  anchor.current=visible?{id:visible.dataset.traceSpan!,top:visible.getBoundingClientRect().top}:null;
  const next=new Map<string,string>();
  for(const row of layout?.rows??[]){next.set(row.span.id,row.span.status);const before=previousStatus.current.get(row.span.id);if(statusBaseline.current&&before&&before!==row.span.status){const label=node.querySelector<HTMLElement>(`[data-trace-span="${CSS.escape(row.span.id)}"] .trace-span-label`);if(label)accent(label,[{opacity:.65},{opacity:1}],120);}}
  previousStatus.current=next;statusBaseline.current=true;
 });
 useEntryOrnament(scroll,Boolean(layout?.timed),element=>{const first=data!.spans.find(span=>span.startMs!==undefined&&span.durationMs!==undefined);if(!first)return[];const range=layout!.end>layout!.start?layout!.end-layout!.start:1,tick=document.createElement('i');tick.className='trace-entry-tick';tick.setAttribute('aria-hidden','true');tick.style.left=`${(first.startMs!-layout!.start)/range*100}%`;element.querySelector('.trace-ruler>div')?.append(tick);return [animateTask(tick,[{transform:'scaleY(0)'},{transform:'scaleY(1)'}],120)!].filter(Boolean);});
 if(!data||!layout)return <p role="status" className="work-object-empty">Trace data is unavailable from the connected source.</p>;
 const save=(patch:Record<string,unknown>)=>{setSelectionError('');const current=object(store.get(statePath(p.stateKey)));store.set(statePath(p.stateKey),{...current,sourceRevision:patch.selectedId!==undefined?data.revision:current.sourceRevision??data.revision,...patch});};
 const toggle=(spanId:string)=>{
  const next=new Set(collapsed);if(next.has(spanId))next.delete(spanId);else next.add(spanId);
  const rows=traceLayout(data.spans,query,status,next).rows,active=tree.current?.querySelector<HTMLElement>('.trace-row:focus'),activeId=active?.dataset.traceSpan??selected?.id;
  // Keep the saved selection and its source authority when pointer collapse hides it.
  if(tree.current?.contains(document.activeElement)&&activeId&&!rows.some(row=>row.span.id===activeId)){
   const entry=rows.find(row=>row.span.id===selected?.id)??rows[0];
   if(entry)tree.current.querySelector<HTMLElement>(`[data-trace-span="${entry.span.id}"]`)?.focus();
  }
  save({collapsedIds:[...next]});
 };
 const select=(span:Span,cause:Cause='program')=>{const reselect=saved.selectedId===span.id;save({selectedId:span.id});detailMotion.current=cause!=='keyboard';const target=tree.current?.querySelector<HTMLElement>(`[data-trace-span="${span.id}"]`);if(cause==='pointer'&&!reselect){const bar=target?.querySelector<HTMLElement>('.trace-bar');if(bar)selectionHalo(bar,120);else accent(target?.querySelector('.trace-status'),[{backgroundColor:'var(--ui-focus-ring,#808080)'}],120);}else if(cause==='keyboard'){target?.scrollIntoView({block:'nearest'});target?.focus({preventScroll:true});}anchor.current=target?{id:span.id,top:target.getBoundingClientRect().top}:anchor.current;};
 const keyboard=(event:KeyboardEvent<HTMLDivElement>,index:number)=>{
  if(!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();
  const row=layout.rows[index];
  if(event.key==='ArrowRight'){
   if(row.hasChildren&&!row.expanded&&!layout.filtering){toggle(row.span.id);return;}
   const child=layout.rows[index+1];if(child?.span.parentId===row.span.id)select(child.span,'keyboard');return;
  }
  if(event.key==='ArrowLeft'){
   if(row.expanded&&!layout.filtering){toggle(row.span.id);return;}
   const parent=layout.rows.find(candidate=>candidate.span.id===row.span.parentId);if(parent)select(parent.span,'keyboard');return;
  }
  const next=event.key==='Home'?0:event.key==='End'?layout.rows.length-1:Math.max(0,Math.min(layout.rows.length-1,index+(event.key==='ArrowDown'?1:-1)));select(layout.rows[next].span,'keyboard');
 };
 const submit=()=>{
  const raw=store.get(inputPath(p.dataBinding)),latest=boundedWorkObjectData('TraceWaterfall',raw)?WORK_OBJECT_DATA_SCHEMAS.TraceWaterfall.safeParse(raw):null,current=object(store.get(statePath(p.stateKey)));
  if(!latest?.success||current.sourceRevision!==latest.data.revision||!latest.data.spans.some(span=>span.id===current.selectedId)){setSelectionError('This trace changed. Select a current span before sending.');return;}
  if(p.actionId)void action.run(p.actionId,{sourceRevision:latest.data.revision,spanId:current.selectedId});
 };
 const labelWidth=inline?Math.min(220,Math.max(120,viewportWidth*.45)):220;
 const errorCount=data.spans.filter(span=>span.status==='error').length;
 const range=layout.end>layout.start?layout.end-layout.start:1,tabEntry=layout.rows.some(row=>row.span.id===selected?.id)?selected?.id:layout.rows[0]?.span.id,trackWidth=inline?Math.max(1,viewportWidth-labelWidth):Math.max(360,viewportWidth-220)*zoom;
 return <section className="work-object trace-waterfall" aria-label={data.title??'Trace waterfall'} style={{'--trace-label-width':`${labelWidth}px`} as CSSProperties}>
  <header className="work-object-heading trace-heading">
   {data.title?<h3>{data.title}</h3>:<span/>}
   <div className="trace-summary">
    {layout.timed&&<span className="trace-stat-total">{milliseconds(layout.partial?Math.floor((layout.end-layout.start)*100)/100:layout.end-layout.start)}{layout.partial?'+':''}</span>}
    {errorCount>0&&<><span className="trace-sep" aria-hidden="true">&middot;</span><span className="trace-stat-error">{errorCount} {errorCount===1?'error':'errors'}</span></>}
    <span className="trace-sep" aria-hidden="true">&middot;</span>
    <span className="trace-count">{layout.filtering?`${layout.rows.length} of ${data.spans.length} steps`:`${data.spans.length} steps in this trace`}</span>
   </div>
  </header>
  <div className="trace-toolbar"><label className="trace-filter"><Search size={13}/><input type="search" aria-label="Filter spans" placeholder="Filter spans..." value={query} maxLength={200} onChange={event=>save({query:event.target.value})}/></label><Select aria-label="Span status" value={status} onValueChange={status=>save({status})} options={[{value:'all',label:'All statuses'},{value:'ok',label:'OK'},{value:'error',label:'Error'},{value:'unknown',label:'Unknown'}]}/>{!inline&&<Select aria-label="Timeline zoom" value={String(zoom)} onValueChange={zoom=>save({zoom:Number(zoom)})} options={[{value:'1',label:'1x zoom'},{value:'2',label:'2x zoom'},{value:'4',label:'4x zoom'}]}/>}</div>
  <div className="trace-scroll" ref={scroll} onScroll={event=>{const node=event.currentTarget,top=node.getBoundingClientRect().top,visible=[...node.querySelectorAll<HTMLElement>('[data-trace-span]')].find(entry=>entry.getBoundingClientRect().bottom>=top-1);anchor.current=visible?{id:visible.dataset.traceSpan!,top:visible.getBoundingClientRect().top}:null;}}><div className="trace-timeline" style={{minWidth:labelWidth+trackWidth}}>
   <div className="trace-ruler"><span>Span / service</span><div style={{width:trackWidth}}>{layout.timed?[0,.25,.5,.75,1].map(tick=><span key={tick} style={{left:`${tick*100}%`}}>{milliseconds(layout.start+(layout.end-layout.start)*tick)}</span>):<span className="trace-no-time">No timing in this record</span>}</div></div>
   <div className="trace-tree" role="tree" aria-label="Steps in this trace" ref={tree}>{layout.rows.map(({span,depth,hasChildren,expanded},index)=>{
    const timed=span.startMs!==undefined&&span.durationMs!==undefined,durationText=timed?milliseconds(span.durationMs!):'',durationWidth=durationText.length*6+13,barLeft=timed?(span.startMs!-layout.start)/range*trackWidth:0,barWidth=timed?span.durationMs!/range*trackWidth:0,afterBar=barLeft+barWidth+4,durationLeft=timed?(afterBar+durationWidth<=trackWidth?afterBar:Math.max(0,barLeft-durationWidth-4)):0;
    const labelledBy=[`${tracePrefix}-${span.id}-name`,span.service?`${tracePrefix}-${span.id}-service`:null,`${tracePrefix}-${span.id}-timing`,`${tracePrefix}-${span.id}-status`].filter(Boolean).join(' ');
    return <div className="trace-row" key={span.id} role="treeitem" data-selected={selected?.id===span.id} data-status={span.status} data-depth={Math.min(depth,8)} data-trace-span={span.id} aria-selected={selected?.id===span.id} aria-level={depth+1} aria-expanded={hasChildren?expanded:undefined} aria-labelledby={labelledBy} tabIndex={tabEntry===span.id?0:-1} onClick={event=>select(span,event.detail>0?'pointer':'keyboard')} onKeyDown={event=>keyboard(event,index)}><button type="button" className="trace-collapse" tabIndex={-1} style={{left:Math.min(depth,8)*12+4}} disabled={!hasChildren} aria-label={`${expanded?'Collapse':'Expand'} ${span.name}`} onClick={event=>{event.stopPropagation();toggle(span.id);}}>{hasChildren?(expanded?<ChevronDown size={11}/>:<ChevronRight size={11}/>):<span/>}</button><span className="trace-span-content"><span className="trace-span-label" style={{paddingLeft:Math.min(depth,8)*12+22}}><span className={`trace-status is-${span.status}`} aria-hidden="true">{span.status==='ok'&&<Check size={8}/>}</span><span><strong id={`${tracePrefix}-${span.id}-name`}>{span.name}</strong>{' '}<small id={span.service?`${tracePrefix}-${span.id}-service`:undefined}>{span.service??''}</small>{' '}</span></span><span className="trace-track" style={{width:trackWidth}}>{timed?<>{span.durationMs===0?<span className="trace-bar trace-bar-zero" style={{left:`${(span.startMs!-layout.start)/range*100}%`}} title={`${milliseconds(span.startMs!)} start \u00b7 ${milliseconds(0)} duration`}/>:<span className={`trace-bar is-${span.status}`} style={{left:`${(span.startMs!-layout.start)/range*100}%`,width:span.durationMs!/range*trackWidth}} title={`${milliseconds(span.startMs!)} start \u00b7 ${milliseconds(span.durationMs!)} duration`}/>}<span id={`${tracePrefix}-${span.id}-timing`} className={`trace-duration is-${span.status}`} style={{left:durationLeft}}>{durationText}</span></>:<span id={`${tracePrefix}-${span.id}-timing`} className="trace-unknown">No timing in this record</span>}</span>{' '}<span id={`${tracePrefix}-${span.id}-status`} className="sr-only">status {span.status}</span></span></div>;
   })}</div>
   {!layout.rows.length&&<p className="work-object-empty">{data.spans.length?'No steps match these filters.':'No steps in this trace record.'}</p>}
  </div></div>
  <MotionRegion open={Boolean(selected)} animate={detailMotion.current}>{selected&&<div className="trace-detail"><div><h4>{selected.name}</h4>{selected.service&&<span className="trace-detail-service">{selected.service}</span>}{selected.detail&&<p>{selected.detail}</p>}</div><dl><div><dt>Status</dt><dd className={`trace-detail-status is-${selected.status}`}>{selected.status}</dd></div><div><dt>Relative start</dt><dd>{selected.startMs===undefined?'No timing in this record':milliseconds(selected.startMs)}</dd></div><div><dt>Duration</dt><dd>{selected.durationMs===undefined?'No timing in this record':milliseconds(selected.durationMs)}</dd></div></dl></div>}</MotionRegion>
  {p.actionId&&<footer className="work-object-footer"><span className="work-object-footer-caption">Tells the agent you want to discuss the selected step.</span><span>{selected&&saved.sourceRevision!==data.revision?'Select a step again after the source changed.':'Times come from the trace record.'}</span>{' '}<button type="button" className="primary" disabled={action.busy||!selected||saved.sourceRevision!==data.revision} onClick={submit}>{action.busy?'Sending…':p.actionLabel??'Ask about this step'}</button></footer>}
  <ActionError error={selectionError||action.error}/>
 </section>;
}
export const WORK_OBJECT_REGISTRY:ComponentRegistry={WorkflowBoard,ArchitectureCanvas,TraceWaterfall};
