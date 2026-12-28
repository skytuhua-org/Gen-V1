import {useContext,useId,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type KeyboardEvent} from 'react';
import {useStateStore,type ComponentRegistry,type ComponentRenderProps} from '@json-render/react';
import {ArrowRight,Check,ChevronDown,ChevronRight,Focus,Search} from 'lucide-react';
import {WORK_OBJECT_SCHEMAS,WORK_OBJECT_DATA_SCHEMAS,boundedWorkObjectData,type TraceData} from '../../../packages/ui-catalog/work-objects';
import {ArtifactInline,ArtifactTitle,inputPath,statePath,useTaskAction} from './task-context';
import {MotionRegion,animateTask} from './task-motion';
import {Select} from '../../../packages/ui-shell/Select';
import {ArchitectureLegend,ArchitectureView} from './ArchitectureView';
import './work-objects.css';

const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};

function Heading({title,caption}:{title?:string;caption:string}){
 const outer=useContext(ArtifactTitle);
 return <header className="work-object-heading">{title&&title!==outer?<h3>{title}</h3>:<span/>}<span>{caption}</span></header>;
}
function ActionError({error}:{error:string}){return error?<p className="error-text" role="status">{error}</p>:null;}

type Cause='pointer'|'keyboard'|'program';

function ArchitectureCanvas({element:{props}}:ComponentRenderProps){
 const p=WORK_OBJECT_SCHEMAS.ArchitectureCanvas.parse(props),store=useStateStore(),action=useTaskAction(),raw=store.get(inputPath(p.dataBinding)),[selectionError,setSelectionError]=useState('');
 const parsed=useMemo(()=>boundedWorkObjectData('ArchitectureCanvas',raw)?WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas.safeParse(raw):null,[raw]),data=parsed?.success?parsed.data:null,saved=object(store.get(statePath(p.stateKey)));
 const selected=data?.nodes.find(node=>node.id===saved.selectedId),focus=saved.neighborsOnly===true,detailMotion=useRef(true);
 if(!data)return <p role="status" className="work-object-empty">Nothing to show yet.</p>;
 const save=(patch:Record<string,unknown>)=>{setSelectionError('');const current=object(store.get(statePath(p.stateKey)));store.set(statePath(p.stateKey),{...current,sourceRevision:patch.selectedId!==undefined?data.revision:current.sourceRevision??data.revision,...patch});};
 const select=(nodeId:string,cause:Cause)=>{
  save({selectedId:nodeId});detailMotion.current=cause!=='keyboard';
 };
 const submit=()=>{
  const raw=store.get(inputPath(p.dataBinding)),latest=boundedWorkObjectData('ArchitectureCanvas',raw)?WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas.safeParse(raw):null,current=object(store.get(statePath(p.stateKey)));
  if(!latest?.success||current.sourceRevision!==latest.data.revision||!latest.data.nodes.some(node=>node.id===current.selectedId)){setSelectionError('This graph changed. Select a current node before sending.');return;}
  if(p.actionId)void action.run(p.actionId,{sourceRevision:latest.data.revision,nodeId:current.selectedId});
 };
 const canAsk=Boolean(p.actionId&&(action.busy||(selected&&saved.sourceRevision===data.revision)));
 const staleSelection=Boolean(p.actionId&&selected&&saved.sourceRevision!==data.revision);
 return <section className="work-object architecture-canvas" aria-label={data.title??'Architecture schematic'}>
  <Heading title={data.title} caption={`${data.nodes.length} ${data.nodes.length===1?'node':'nodes'} \u00b7 ${data.edges.length} ${data.edges.length===1?'connection':'connections'}`}/>
  {selected&&<div className="architecture-toolbar"><button type="button" className="secondary" aria-pressed={focus} onClick={()=>save({neighborsOnly:!focus})}><Focus size={13}/>Focus neighbors</button></div>}
  <ArchitectureView data={data} selectedId={selected?.id} dimOthers={focus} onSelect={select}/>
  {data.nodes.length>0&&<ArchitectureLegend data={data}/>}
  <MotionRegion open={Boolean(selected)} animate={detailMotion.current}>{selected&&<div className="architecture-detail"><div className="architecture-detail-copy"><h4>{selected.label}</h4>{selected.detail&&<p>{selected.detail}</p>}{selected.facts&&<dl>{selected.facts.map((fact,index)=><div key={index}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>}</div><div className="architecture-connections"><h5 className="architecture-connections-label">Connected nodes</h5>{data.edges.filter(edge=>edge.from===selected.id||edge.to===selected.id).map(edge=>{const outgoing=edge.from===selected.id,node=data.nodes.find(node=>node.id===(outgoing?edge.to:edge.from))!;return <button type="button" key={JSON.stringify([edge.from,edge.to])} onClick={event=>select(node.id,event.detail>0?'pointer':'keyboard')}><span>{node.label}<small>{edge.label?`${outgoing?'\u2192':'\u2190'} ${edge.label}`:outgoing?'\u2192 outgoing':'\u2190 incoming'}</small></span><ArrowRight size={13}/></button>;})}{!data.edges.some(edge=>edge.from===selected.id||edge.to===selected.id)&&<p>No connections.</p>}</div></div>}</MotionRegion>
  {!data.nodes.length&&<p className="work-object-empty">No nodes.</p>}
  {(canAsk||staleSelection)&&<footer className="work-object-footer">{staleSelection&&<span>Select a node again after the source changed.</span>}{canAsk&&<button type="button" className="primary" disabled={action.busy} onClick={submit}>{action.busy?'Sending…':p.actionLabel??'Ask about this node'}</button>}</footer>}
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
 const inline=useContext(ArtifactInline),outer=useContext(ArtifactTitle);
 const p=WORK_OBJECT_SCHEMAS.TraceWaterfall.parse(props),store=useStateStore(),action=useTaskAction(),raw=store.get(inputPath(p.dataBinding)),tree=useRef<HTMLDivElement>(null),scroll=useRef<HTMLDivElement>(null),tracePrefix=useId().replace(/[^a-zA-Z0-9_-]/g,''),[selectionError,setSelectionError]=useState(''),[viewportWidth,setViewportWidth]=useState(0);
 const parsed=useMemo(()=>boundedWorkObjectData('TraceWaterfall',raw)?WORK_OBJECT_DATA_SCHEMAS.TraceWaterfall.safeParse(raw):null,[raw]),data=parsed?.success?parsed.data:null,saved=object(store.get(statePath(p.stateKey))),query=typeof saved.query==='string'?saved.query.slice(0,200):'',status=['ok','error','unknown'].includes(String(saved.status))?String(saved.status):'all',zoom=[1,2,4].includes(Number(saved.zoom))?Number(saved.zoom):1;
 const collapsed=useMemo(()=>new Set(Array.isArray(saved.collapsedIds)&&saved.collapsedIds.length<=200?saved.collapsedIds.filter((value):value is string=>typeof value==='string'&&value.length<=160):[]),[saved.collapsedIds]),layout=useMemo(()=>data?traceLayout(data.spans,query,status,collapsed):null,[data,query,status,collapsed]),selected=data?.spans.find(span=>span.id===saved.selectedId),detailMotion=useRef(true),anchor=useRef<{id:string;top:number}|null>(null),previousStatus=useRef(new Map<string,string>()),statusBaseline=useRef(false);
 useLayoutEffect(()=>{const node=scroll.current;if(!node)return;const measure=()=>setViewportWidth(node.clientWidth);measure();const observer=new ResizeObserver(measure);observer.observe(node);return()=>observer.disconnect();},[Boolean(data)]);
 useLayoutEffect(()=>{
  const node=scroll.current;if(!node)return;
  if(anchor.current){const row=node.querySelector<HTMLElement>(`[data-trace-span="${CSS.escape(anchor.current.id)}"]`);if(row)node.scrollTop+=row.getBoundingClientRect().top-anchor.current.top;}
  const top=node.getBoundingClientRect().top,visible=[...node.querySelectorAll<HTMLElement>('[data-trace-span]')].find(entry=>entry.getBoundingClientRect().bottom>=top-1);
  anchor.current=visible?{id:visible.dataset.traceSpan!,top:visible.getBoundingClientRect().top}:null;
  const next=new Map<string,string>();
  for(const row of layout?.rows??[]){next.set(row.span.id,row.span.status);const before=previousStatus.current.get(row.span.id);if(statusBaseline.current&&before&&before!==row.span.status){const label=node.querySelector<HTMLElement>(`[data-trace-span="${CSS.escape(row.span.id)}"] .trace-span-label`);if(label)animateTask(label,[{opacity:.65},{opacity:1}],120);}}
  previousStatus.current=next;statusBaseline.current=true;
 });
 if(!data||!layout)return <p role="status" className="work-object-empty">Nothing to show yet.</p>;
 const save=(patch:Record<string,unknown>)=>{setSelectionError('');const current=object(store.get(statePath(p.stateKey)));store.set(statePath(p.stateKey),{...current,sourceRevision:patch.selectedId!==undefined?data.revision:current.sourceRevision??data.revision,...patch});};
 const toggle=(spanId:string)=>{
  const next=new Set(collapsed);if(next.has(spanId))next.delete(spanId);else next.add(spanId);
  const rows=traceLayout(data.spans,query,status,next).rows,active=tree.current?.querySelector<HTMLElement>('.trace-row:focus'),activeId=active?.dataset.traceSpan??selected?.id;
  if(tree.current?.contains(document.activeElement)&&activeId&&!rows.some(row=>row.span.id===activeId)){
   const entry=rows.find(row=>row.span.id===selected?.id)??rows[0];
   if(entry)tree.current.querySelector<HTMLElement>(`[data-trace-span="${entry.span.id}"]`)?.focus();
  }
  save({collapsedIds:[...next]});
 };
 const select=(span:Span,cause:Cause='program')=>{save({selectedId:span.id});detailMotion.current=cause!=='keyboard';const target=tree.current?.querySelector<HTMLElement>(`[data-trace-span="${span.id}"]`);if(cause==='keyboard'){target?.scrollIntoView({block:'nearest'});target?.focus({preventScroll:true});}anchor.current=target?{id:span.id,top:target.getBoundingClientRect().top}:anchor.current;};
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
 const visibleSelected=selected&&layout.rows.some(row=>row.span.id===selected.id)?selected:undefined,hiddenSelected=Boolean(selected&&!visibleSelected);
 const canAsk=Boolean(p.actionId&&(action.busy||(visibleSelected&&saved.sourceRevision===data.revision&&data.spans.some(span=>span.id===visibleSelected.id))));
 const statusNote=p.actionId&&selected&&saved.sourceRevision!==data.revision?'Select a step again after the source changed.':p.actionId&&hiddenSelected?'Selected step hidden by filters.':'';
 return <section className="work-object trace-waterfall" aria-label={data.title??'Trace waterfall'} style={{'--trace-label-width':`${labelWidth}px`} as CSSProperties}>
  <header className="work-object-heading trace-heading">
   {data.title&&data.title!==outer?<h3>{data.title}</h3>:<span/>}
   <div className="trace-summary">
    {layout.timed&&<span className="trace-stat-total">{milliseconds(layout.partial?Math.floor((layout.end-layout.start)*100)/100:layout.end-layout.start)}{layout.partial?'+':''}</span>}
    {errorCount>0&&<><span className="trace-sep" aria-hidden="true">&middot;</span><span className="trace-stat-error">{errorCount} {errorCount===1?'error':'errors'}</span></>}
    <span className="trace-sep" aria-hidden="true">&middot;</span>
    <span className="trace-count">{layout.filtering?`${layout.rows.length} of ${data.spans.length} steps`:`${data.spans.length} ${data.spans.length===1?'step':'steps'}`}</span>
   </div>
  </header>
  {!data.spans.length?<p className="work-object-empty">No steps in this trace.</p>:<><div className="trace-toolbar"><label className="trace-filter"><Search size={13}/><input type="search" aria-label="Filter spans" placeholder="Filter spans..." value={query} maxLength={200} onChange={event=>{detailMotion.current=false;save({query:event.target.value});}}/></label><Select aria-label="Span status" value={status} onValueChange={status=>{detailMotion.current=false;save({status});}} options={[{value:'all',label:'All statuses'},{value:'ok',label:'OK'},{value:'error',label:'Error'},{value:'unknown',label:'Unknown'}]}/>{!inline&&<Select aria-label="Timeline zoom" value={String(zoom)} onValueChange={zoom=>save({zoom:Number(zoom)})} options={[{value:'1',label:'1x zoom'},{value:'2',label:'2x zoom'},{value:'4',label:'4x zoom'}]}/>}</div>
  <div className="trace-scroll" ref={scroll} onScroll={event=>{const node=event.currentTarget,top=node.getBoundingClientRect().top,visible=[...node.querySelectorAll<HTMLElement>('[data-trace-span]')].find(entry=>entry.getBoundingClientRect().bottom>=top-1);anchor.current=visible?{id:visible.dataset.traceSpan!,top:visible.getBoundingClientRect().top}:null;}}><div className="trace-timeline" style={{minWidth:labelWidth+trackWidth}}>
   <div className="trace-ruler"><span>Span / service</span><div style={{width:trackWidth}}>{layout.timed?[0,.25,.5,.75,1].map(tick=><span key={tick} style={{left:`${tick*100}%`}}>{milliseconds(layout.start+(layout.end-layout.start)*tick)}</span>):<span className="trace-no-time">No timing</span>}</div></div>
   <div className="trace-tree" role="tree" aria-label="Steps in this trace" ref={tree}>{layout.rows.map(({span,depth,hasChildren,expanded},index)=>{
    const timed=span.startMs!==undefined&&span.durationMs!==undefined,durationText=timed?milliseconds(span.durationMs!):'',durationWidth=durationText.length*6+13,barLeft=timed?(span.startMs!-layout.start)/range*trackWidth:0,barWidth=timed?span.durationMs!/range*trackWidth:0,afterBar=barLeft+barWidth+4,durationLeft=timed?(afterBar+durationWidth<=trackWidth?afterBar:Math.max(0,barLeft-durationWidth-4)):0;
    const labelledBy=[`${tracePrefix}-${span.id}-name`,span.service?`${tracePrefix}-${span.id}-service`:null,`${tracePrefix}-${span.id}-timing`,`${tracePrefix}-${span.id}-status`].filter(Boolean).join(' ');
    return <div className="trace-row" key={span.id} role="treeitem" data-selected={selected?.id===span.id} data-status={span.status} data-depth={Math.min(depth,8)} data-trace-span={span.id} aria-selected={selected?.id===span.id} aria-level={depth+1} aria-expanded={hasChildren?expanded:undefined} aria-labelledby={labelledBy} tabIndex={tabEntry===span.id?0:-1} onClick={event=>select(span,event.detail>0?'pointer':'keyboard')} onKeyDown={event=>keyboard(event,index)}><button type="button" className="trace-collapse" tabIndex={-1} style={{left:Math.min(depth,8)*12+4}} disabled={!hasChildren} aria-label={`${expanded?'Collapse':'Expand'} ${span.name}`} onClick={event=>{event.stopPropagation();toggle(span.id);}}>{hasChildren?(expanded?<ChevronDown size={11}/>:<ChevronRight size={11}/>):<span/>}</button><span className="trace-span-content"><span className="trace-span-label" style={{paddingLeft:Math.min(depth,8)*12+22}}><span className={`trace-status is-${span.status}`} aria-hidden="true">{span.status==='ok'&&<Check size={8}/>}</span><span><strong id={`${tracePrefix}-${span.id}-name`}>{span.name}</strong>{' '}<small id={span.service?`${tracePrefix}-${span.id}-service`:undefined}>{span.service??''}</small>{' '}</span></span><span className="trace-track" style={{width:trackWidth}}>{timed?<>{span.durationMs===0?<span className="trace-bar trace-bar-zero" style={{left:`${(span.startMs!-layout.start)/range*100}%`}} title={`${milliseconds(span.startMs!)} start \u00b7 ${milliseconds(0)} duration`}/>:<span className={`trace-bar is-${span.status}`} style={{left:`${(span.startMs!-layout.start)/range*100}%`,width:span.durationMs!/range*trackWidth}} title={`${milliseconds(span.startMs!)} start \u00b7 ${milliseconds(span.durationMs!)} duration`}/>}<span id={`${tracePrefix}-${span.id}-timing`} className={`trace-duration is-${span.status}`} style={{left:durationLeft}}>{durationText}</span></>:<span id={`${tracePrefix}-${span.id}-timing`} className="trace-unknown">No timing</span>}</span>{' '}<span id={`${tracePrefix}-${span.id}-status`} className="sr-only">status {span.status}</span></span></div>;
   })}</div>
   {!layout.rows.length&&<p className="work-object-empty">No steps match these filters.</p>}
  </div></div></>}
  {hiddenSelected&&<p className="trace-filtered-selection" role="status">The selected step is hidden by the current filters. Clear the filters to inspect it.</p>}
  <MotionRegion open={Boolean(visibleSelected)} animate={detailMotion.current}>{visibleSelected&&<div className="trace-detail"><div><h4>{visibleSelected.name}</h4>{visibleSelected.service&&<span className="trace-detail-service">{visibleSelected.service}</span>}{visibleSelected.detail&&<p>{visibleSelected.detail}</p>}</div><dl><div><dt>Status</dt><dd className={`trace-detail-status is-${visibleSelected.status}`}>{visibleSelected.status}</dd></div><div><dt>Relative start</dt><dd>{visibleSelected.startMs===undefined?'No timing':milliseconds(visibleSelected.startMs)}</dd></div><div><dt>Duration</dt><dd>{visibleSelected.durationMs===undefined?'No timing':milliseconds(visibleSelected.durationMs)}</dd></div></dl></div>}</MotionRegion>
  {(canAsk||statusNote)&&<footer className="work-object-footer">{statusNote&&<span>{statusNote}</span>}{canAsk&&<button type="button" className="primary" disabled={action.busy} onClick={submit}>{action.busy?'Sending…':p.actionLabel??'Ask about this step'}</button>}</footer>}
  <ActionError error={selectionError||action.error}/>
 </section>;
}
export const WORK_OBJECT_REGISTRY:ComponentRegistry={ArchitectureCanvas,TraceWaterfall};
