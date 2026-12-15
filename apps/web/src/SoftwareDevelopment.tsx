import {useContext,useEffect,useId,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import {useStateStore,type ComponentRenderProps,type ComponentRegistry} from '@json-render/react';
import {ShieldCheck,ArrowRight,ArrowUpRight,Braces,FileCode2,GitBranch,Terminal} from 'lucide-react';
import {SOFTWARE_DATA_SCHEMAS,SOFTWARE_SCHEMAS,type PipelineData,type SoftwareProps} from '../../../packages/ui-catalog/software-development';
import {artifactSourceContent,openArtifactSourceLink} from './artifact-source';
import {ArtifactTitle,inputPath,ReleaseInspectionContext,statePath,useTaskAction} from './task-context';
import {StatusIcon,type StatusKind} from './task-status';
import {animateTask} from './task-motion';
import './software-development.css';

type CheckStatus='not-run'|'running'|'passed'|'failed'|'skipped'|'blocked'|'unknown';
const statusKind:Record<CheckStatus,StatusKind>={'not-run':'neutral',running:'running',passed:'success',failed:'error',skipped:'neutral',blocked:'pending',unknown:'pending'};
const statusLabel:Record<CheckStatus,string>={'not-run':'Not run',running:'Running',passed:'Passed',failed:'Failed',skipped:'Skipped',blocked:'Blocked',unknown:'Unknown'};
const duration=(value:number|undefined)=>value===undefined?'':value>=1000?`${(value/1000).toFixed(value>=10000?0:1)}s`:`${Math.round(value)}ms`;
function CheckState({status}:{status:CheckStatus}){const feedback=useDetailMotion<HTMLSpanElement>(status,false);return <span ref={feedback} className={`software-check-state software-state-${status}`}><StatusIcon status={statusKind[status]}/><span>{statusLabel[status]}</span></span>;}
function DiagnosticStatus({status}:{status:CheckStatus}){
  const ref=useRef<HTMLSpanElement>(null),previous=useRef(status);
  useLayoutEffect(()=>{
    const changed=previous.current!==status;
    previous.current=status;
    if(!changed)return;
    const passed=status==='passed';
    const animation=animateTask(ref.current,passed?[{opacity:.55},{opacity:1,filter:'brightness(1.35)',offset:.45},{opacity:1,filter:'brightness(1)'}]:[{opacity:.55},{opacity:1}],passed?240:160,{duration:passed?'--ui-motion-success':'--ui-motion-status',easing:'--ui-ease-enter'});
    return()=>animation?.cancel();
  },[status]);
  return <span ref={ref} className={`software-state-${status}`}>{statusLabel[status]}</span>;
}
function useSelected<T extends {id:string}>(items:T[],key:string,preferred?:string){
  const store=useStateStore(),saved=store.get(statePath(key));
  const selected=items.find(item=>item.id===saved)??items.find(item=>item.id===preferred)??items[0];
  useEffect(()=>{if(!selected||saved===selected.id)return;queueMicrotask(()=>{if(!items.some(item=>item.id===store.get(statePath(key))))store.set(statePath(key),selected.id);});},[selected?.id,saved,key,store,items]);
  return {selected,select:(id:string)=>store.set(statePath(key),id)};
}
function useDetailMotion<T extends HTMLElement=HTMLDivElement>(selected:string|undefined,travel=true,scope?:string){
  const ref=useRef<T>(null),previous=useRef({selected,scope}),animation=useRef<Animation|undefined>(undefined);
  useLayoutEffect(()=>{
    const node=ref.current,before=previous.current;previous.current={selected,scope};
    if(!node)return;
    // Switching endpoints already moves the parent inspector. Only a local
    // response selection needs its own transition; source snapshots stay quiet.
    if(before.scope!==scope){animation.current?.cancel();return;}
    if(before.selected===selected)return;
    const style=getComputedStyle(node),opacity=Number(style.opacity),continuing=animation.current?.playState==='running';animation.current?.cancel();
    animation.current=animateTask(node,travel?[{opacity:continuing?opacity:Math.min(.7,opacity),transform:style.transform==='none'?'translateY(3px)':style.transform},{opacity:1,transform:'translateY(0)'}]:[{opacity:continuing?opacity:Math.min(.55,opacity)},{opacity:1}],travel?220:160,{duration:travel?'--ui-motion-panel-enter':'--ui-motion-status',easing:'--ui-ease-enter'});
  },[selected,travel,scope]);
  useLayoutEffect(()=>{
    const settle=()=>animation.current?.cancel(),preference=matchMedia('(prefers-reduced-motion: reduce)');
    const interact=(event:Event)=>{if(event.target instanceof Node&&ref.current?.contains(event.target))settle();};
    const theme=new MutationObserver(settle);theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
    document.addEventListener('pointerdown',interact);document.addEventListener('keydown',interact);preference.addEventListener('change',settle);
    return()=>{settle();theme.disconnect();document.removeEventListener('pointerdown',interact);document.removeEventListener('keydown',interact);preference.removeEventListener('change',settle);};
  },[]);return ref;
}
function Title({title,children}:{title?:string;children?:ReactNode}){const outer=useContext(ArtifactTitle);return <header className="software-heading">{title&&title!==outer&&<h4>{title}</h4>}{children}</header>;}
function Source({text,children}:{text?:string;children?:ReactNode}){
  const source=artifactSourceContent(text);
  if(!source&&!children)return null;
  return <details className="software-source"><summary>Source</summary>
    {source&&(source.kind==='link'?<a href={source.text} target="_blank" rel="noopener" onClick={event=>openArtifactSourceLink(event,source.text)}>{source.text}</a>:<p>{source.text}</p>)}
    {children}
  </details>;
}
function Unavailable({name}:{name:string}){return <p className="task-unavailable">{name} data is unavailable. Ask the agent to refresh its source.</p>;}
type ListItem={id:string;label:string;ariaLabel?:string;description?:string;meta?:ReactNode;icon?:ReactNode};
function SelectList({items,selected,select,label,panelId,className=''}:{items:ListItem[];selected?:string;select:(id:string)=>void;label:string;panelId:string;className?:string}){
  return <div className={`software-list ${className}`} role="tablist" aria-label={label} aria-orientation="horizontal">{items.map((item,index)=><button key={item.id} type="button" role="tab" aria-label={item.ariaLabel??item.label} aria-description={item.description} aria-selected={item.id===selected} tabIndex={item.id===selected?0:-1} aria-controls={panelId} onClick={()=>select(item.id)} onKeyDown={event=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(['ArrowDown','ArrowRight'].includes(event.key)?1:-1)+items.length)%items.length;select(items[next].id);(event.currentTarget.parentElement?.children[next] as HTMLButtonElement|undefined)?.focus();}}>
    <span className="software-item-copy">{item.icon}<span>{item.label}</span></span>
    {Boolean(item.meta)&&<span className="software-item-meta">{item.meta}</span>}
  </button>)}</div>;
}
function Action({props,payload,fallback,unavailable}:{props:SoftwareProps;payload:Record<string,unknown>;fallback:string;unavailable?:string}){
  const action=useTaskAction();
  return <footer className="software-actions">{props.actionId?<button type="button" className="secondary" disabled={action.busy} onClick={()=>void action.run(props.actionId!,payload)}>{action.busy?'Requesting…':props.actionLabel??fallback}<ArrowUpRight size={13}/></button>:unavailable?<><button type="button" className="secondary" disabled title={unavailable}>{fallback}</button>{' '}<span className="software-unavailable">{unavailable}</span></>:null}{action.error&&<span role="status" className="error-text">{' '}{action.error}</span>}</footer>;
}
function CodeBlock({text,label}:{text:string;label?:string}){return <figure className="software-code">{label&&<figcaption>{label}</figcaption>}<pre tabIndex={0} aria-label={label??'Code'}><code>{text}</code></pre></figure>;}
const responseLabels:Record<number,string>={200:'OK',201:'Created',202:'Accepted',204:'No content',400:'Bad request',401:'Unauthorized',403:'Forbidden',404:'Not found',409:'Conflict',422:'Unprocessable content',429:'Too many requests',500:'Server error',502:'Bad gateway',503:'Unavailable'};
function Counts({items}:{items:{status:CheckStatus}[]}){
  const order:CheckStatus[]=['failed','running','blocked','passed','not-run','skipped','unknown'];
  return <div className="software-counts" aria-label="Recorded results">{items.length?order.map(status=>{const count=items.filter(item=>item.status===status).length;return count?<span key={status} className={`software-state-${status}`}><i aria-hidden="true"/>{count} {statusLabel[status].toLowerCase()}</span>:null;}):<span>No checks</span>}</div>;
}

function diagnosticLocation(item:{file?:string;line?:number;column?:number}|undefined){
  if(!item?.file)return '';
  return item.file+(item.line!==undefined?`:${item.line}${item.column!==undefined?`:${item.column}`:''}`:'');
}

export function Diagnostics({element:{props}}:ComponentRenderProps){
  const p=SOFTWARE_SCHEMAS.Diagnostics.parse(props),store=useStateStore(),raw=store.get(inputPath(p.dataBinding));
  const parsed=useMemo(()=>raw&&typeof raw==='object'&&Array.isArray((raw as {items?:unknown}).items)&&(raw as {items:unknown[]}).items.length<=100?SOFTWARE_DATA_SCHEMAS.Diagnostics.safeParse(raw):null,[raw]);
  const items=parsed?.success?parsed.data.items:[],{selected,select}=useSelected(items,p.stateKey,items.find(item=>item.status==='failed')?.id),detail=useDetailMotion(selected?.id),panelId=useId();
  if(!parsed?.success)return <Unavailable name="Diagnostic"/>;
  const compact=!p.actionId&&items.length>0&&items.length<=4;
  const comparison=selected&&(selected.expected!==undefined||selected.actual!==undefined);
  const location=diagnosticLocation(selected);
  const title=compact&&items.some(item=>item.title===parsed.data.title)?undefined:parsed.data.title;
  const repeatedOutput=compact&&selected?.expected!==undefined&&selected.actual!==undefined&&
    selected.message===`Expected ${selected.expected}, received ${selected.actual}`;
  const inventory=<SelectList key="checks" className="software-check-inventory" items={items.map(item=>{
    const file=diagnosticLocation(item);
    return {id:item.id,label:item.title,description:compact?`${statusLabel[item.status]}.${file?` Source ${file}.`:''}`:undefined,
      icon:<span className={`software-diagnostic-node software-state-${item.status}`}><StatusIcon status={statusKind[item.status]}/></span>,
      meta:<>{!compact&&<span>{item.file}{item.line?`:${item.line}`:''}</span>}<DiagnosticStatus status={item.status}/></>};
  })} selected={selected?.id} select={select} label="Diagnostics" panelId={panelId}/>;
  const assertion=comparison&&<section key="assertion" className="software-assertion" data-status={selected.status} aria-label="Assertion comparison"><div><span>Expected</span><pre><code>{selected.expected??'Not supplied'}</code></pre></div><ArrowRight size={16} aria-hidden="true"/><div><span>Received</span><pre><code>{selected.actual??'Not supplied'}</code></pre></div></section>;
  const metadata=selected&&(location||selected.durationMs!==undefined)&&<p key="location" className="software-file-location">
    {location&&<><FileCode2 size={13} aria-hidden="true"/><code>{location}</code></>}
    {selected.durationMs!==undefined&&<span>Duration<strong>{duration(selected.durationMs)}</strong></span>}
  </p>;
  const evidence=selected&&<div key="evidence" ref={detail} className="software-detail" role="tabpanel" id={panelId} aria-label={selected.title} tabIndex={compact?0:undefined}>
    {!compact&&<div className="software-detail-heading"><h4>{selected.title}</h4><CheckState status={selected.status}/></div>}
    {compact?[assertion,metadata]:[metadata,assertion]}
    {selected.message&&!repeatedOutput&&(comparison?<details className="software-diagnostic-details"><summary>Recorded output</summary><p className="software-diagnostic-message">{selected.message}</p></details>:<p className="software-diagnostic-message">{selected.message}</p>)}
    {selected.code&&<CodeBlock text={selected.code} label="Source context"/>}
    {!comparison&&!selected.message&&!selected.code&&<p className="software-empty">{selected.status==='not-run'?'This check has no recorded result yet.':'No additional details were supplied for this check.'}</p>}
    {p.actionId&&<Action props={p} payload={{diagnosticId:selected.id,file:selected.file,line:selected.line,status:selected.status}} fallback="Investigate"/>}
  </div>;
  return <section className="software-surface software-diagnostics" data-compact-diagnostics={compact||undefined} aria-label={parsed.data.title??'Diagnostics'}>
    <Title title={title}>{!compact&&<Counts items={items}/>}</Title>
    {selected?<div className="software-inspector software-investigation" data-compact-diagnostics={compact||undefined}>
      {compact?[inventory,evidence]:[evidence,inventory]}
    </div>:<p className="software-empty">No diagnostics reported.</p>}
    <Source text={parsed.data.source}>{repeatedOutput&&<p>{selected?.message}</p>}</Source>
  </section>;
}

type PatchLine={text:string;kind:'hunk'|'added'|'removed'|'context'|'metadata';oldLine?:number;newLine?:number};
function patchLines(patch:string):PatchLine[]{
  let oldLine:number|undefined,newLine:number|undefined;
  return patch.split('\n').map(text=>{
    const hunk=/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if(hunk){oldLine=Number(hunk[1]);newLine=Number(hunk[2]);return {text,kind:'hunk'};}
    if(/^(?:diff |index |--- |\+\+\+ |\\)/.test(text))return {text,kind:'metadata'};
    if(text.startsWith('-'))return {text:text.slice(1),kind:'removed',oldLine:oldLine===undefined?undefined:oldLine++};
    if(text.startsWith('+'))return {text:text.slice(1),kind:'added',newLine:newLine===undefined?undefined:newLine++};
    if(text.startsWith(' '))return {text:text.slice(1),kind:'context',oldLine:oldLine===undefined?undefined:oldLine++,newLine:newLine===undefined?undefined:newLine++};
    return {text,kind:'metadata'};
  });
}
export function ChangeSet({element:{props}}:ComponentRenderProps){
  const p=SOFTWARE_SCHEMAS.ChangeSet.parse(props),store=useStateStore(),raw=store.get(inputPath(p.dataBinding));
  const parsed=useMemo(()=>raw&&typeof raw==='object'&&Array.isArray((raw as {files?:unknown}).files)&&(raw as {files:unknown[]}).files.length<=100?SOFTWARE_DATA_SCHEMAS.ChangeSet.safeParse(raw):null,[raw]);
  const files=parsed?.success?parsed.data.files:[],{selected,select}=useSelected(files,p.stateKey),detail=useDetailMotion(selected?.id),panelId=useId();
  if(!parsed?.success)return <Unavailable name="Change"/>;
  const lines=patchLines(selected?.patch??'');
  return <section className="software-surface software-changes" aria-label={parsed.data.title??'Changes'}>
    <Title title={parsed.data.title}><span className="software-counts">{files.length} {files.length===1?'file':'files'}</span></Title>
    {selected?<div className="software-inspector software-file-review">
      <SelectList items={files.map(file=>{const parts=file.path.split(/[\\/]/);return {id:file.id,label:parts.at(-1)!,ariaLabel:file.path,icon:<FileCode2 size={14}/>,meta:<><span>{parts.length>1?parts.slice(0,-1).join('/') : file.status}</span><span className="software-diff-counts">{file.additions!==undefined&&<b>+{file.additions}</b>}{file.deletions!==undefined&&<i>−{file.deletions}</i>}</span></>};})} selected={selected.id} select={select} label="Changed files" panelId={panelId}/>
      <div ref={detail} className="software-detail" role="tabpanel" id={panelId} aria-label={selected.path}>
        <div className="software-detail-heading"><h4><code>{selected.path}</code></h4><span className="software-file-status">{selected.status}</span></div>
        {selected.previousPath&&<p className="software-file-location">From <code>{selected.previousPath}</code></p>}{selected.note&&<p className="software-change-note">{selected.note}</p>}
        <div className="software-patch-heading"><span>Before</span><span>After</span><div className="software-patch-key" aria-label="Patch legend"><span><b aria-hidden="true">−</b>Removed</span><span><b aria-hidden="true">+</b>Added</span></div></div>
        <pre className="software-patch" aria-label="Selected patch" tabIndex={0}><code>{lines.slice(0,600).map((line,index)=><span key={index} className={`patch-${line.kind}`} data-line-kind={line.kind} data-old-line={line.oldLine} data-new-line={line.newLine}><span className="patch-old-line" aria-hidden="true">{line.oldLine??''}</span><span className="patch-new-line" aria-hidden="true">{line.newLine??''}</span><span className="patch-gutter" aria-hidden="true">{line.kind==='added'?'+':line.kind==='removed'?'−':''}</span><span className="patch-code">{line.text||' '}</span></span>)}</code></pre>
        {lines.length>600&&<details><summary>Full patch ({lines.length} lines)</summary><CodeBlock text={selected.patch}/></details>}
        <Action props={p} payload={{fileId:selected.id,path:selected.path,status:selected.status}} fallback="Review change"/>
      </div>
    </div>:<p className="software-empty">No changed files reported.</p>}
    <Source text={parsed.data.source}/>
  </section>;
}

export function ApiExplorer({element:{props}}:ComponentRenderProps){
  const p=SOFTWARE_SCHEMAS.ApiExplorer.parse(props),store=useStateStore(),raw=store.get(inputPath(p.dataBinding));
  const compact=useContext(ReleaseInspectionContext)?.view==='contract'&&!p.actionId;
  const parsed=useMemo(()=>raw&&typeof raw==='object'&&Array.isArray((raw as {endpoints?:unknown}).endpoints)&&(raw as {endpoints:unknown[]}).endpoints.length<=80?SOFTWARE_DATA_SCHEMAS.ApiExplorer.safeParse(raw):null,[raw]);
  const endpoints=parsed?.success?parsed.data.endpoints:[],{selected,select}=useSelected(endpoints,p.stateKey),detail=useDetailMotion(selected?.id),panelId=useId(),responseId=useId();
  const [responseSelections,setResponseSelections]=useState<Record<string,string>>({});
  const responses=selected?.responses??[],responseIndex=Math.max(0,responses.findIndex((response,index)=>`${response.status}:${index}`===responseSelections[selected?.id??''])),response=responses[responseIndex];
  const responseMotion=useDetailMotion(String(responseIndex),true,selected?.id);
  if(!parsed?.success)return <Unavailable name="API contract"/>;
  const selectResponse=(index:number)=>{if(selected&&responses[index])setResponseSelections(current=>({...current,[selected.id]:`${responses[index].status}:${index}`}));};
  const requestExample=selected?.request,hasRequest=requestExample!==undefined,hasResponse=responses.length>0;
  const missingExample=hasRequest?(hasResponse?'':'No response example supplied'):
    hasResponse?'No request example supplied':'No request or response examples supplied';
  const parameters=selected?.parameters?.length?<details className="software-parameter-details"><summary>Parameters <span>{selected.parameters.length}</span></summary><div className="software-table-scroll"><table className="software-parameters"><thead><tr><th>Name</th><th>Type</th><th>Location</th></tr></thead><tbody>{selected.parameters.map((parameter,index)=><tr key={parameter.location+parameter.name+index}><td><code>{parameter.name}</code>{parameter.required&&<small>required</small>}{parameter.description&&<p>{parameter.description}</p>}</td><td><code>{parameter.type}</code></td><td>{parameter.location}</td></tr>)}</tbody></table></div></details>:null;
  return <section className="software-surface software-api" aria-label={parsed.data.title??'API contract'}>
    <Title title={parsed.data.title}><span className="software-counts">{endpoints.length} {endpoints.length===1?'endpoint':'endpoints'}</span></Title>
    {selected?<div className="software-inspector software-contract">
      <SelectList items={endpoints.map(endpoint=>({id:endpoint.id,label:endpoint.path,ariaLabel:`${endpoint.method} ${endpoint.path}`,icon:<span className={`software-method method-${endpoint.method.toLowerCase()}`}>{endpoint.method}</span>}))} selected={selected.id} select={select} label="API endpoints" panelId={panelId}/>
      <div ref={detail} className="software-detail" data-compact-contract={compact||undefined} role="tabpanel" id={panelId} aria-label={`${selected.method} ${selected.path}`}>
        {!compact&&<div className="software-detail-heading software-endpoint-heading"><h4><span className={`software-method method-${selected.method.toLowerCase()}`}>{selected.method}</span><code>{selected.path}</code></h4><Braces size={16} aria-hidden="true"/></div>}
        {selected.summary&&<p className="software-endpoint-summary">{selected.summary}</p>}
        {compact?(parameters||missingExample)&&<div className="software-contract-meta">{parameters}{missingExample&&<span>{missingExample}</span>}</div>:parameters}
        {(!compact||hasRequest||hasResponse)&&<div className="software-api-flow" data-compact-contract={compact||undefined} data-single-example={compact&&(!hasRequest||!hasResponse)||undefined}>
          {(!compact||hasRequest)&&<section className="software-request" aria-label="Request example">
            <header><h5>Request example</h5></header>
            {requestExample?<CodeBlock text={requestExample}/>:compact?<p className="software-example-empty">Empty request example</p>:<p className="software-no-body">No request body</p>}
          </section>}
          {(!compact||(hasRequest&&hasResponse))&&<ArrowRight className="software-flow-arrow" size={17} aria-hidden="true"/>}
          {(!compact||hasResponse)&&<section className="software-response" aria-label="Response example">
            <header><h5>Response example</h5>{hasResponse&&<div className="software-response-tabs" role="tablist" aria-label="Response examples">{responses.map((item,index)=><button key={item.status+':'+index} id={`${responseId}-${index}`} role="tab" type="button" aria-selected={index===responseIndex} aria-controls={responseId} aria-label={`Response ${item.status}`} tabIndex={index===responseIndex?0:-1} onClick={()=>selectResponse(index)} onKeyDown={event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?responses.length-1:(index+(event.key==='ArrowRight'?1:-1)+responses.length)%responses.length;selectResponse(next);(event.currentTarget.parentElement?.children[next] as HTMLButtonElement|undefined)?.focus();}}><span>{item.status}</span>{responseLabels[item.status]&&<span className="software-response-label">{responseLabels[item.status]}</span>}<span className="sr-only">Response {item.status}</span></button>)}</div>}</header>
            {hasResponse?<div ref={responseMotion} className="software-response-content" id={responseId} role="tabpanel" aria-labelledby={`${responseId}-${responseIndex}`}>
              {response?.description&&<p className="software-response-description">{response.description}</p>}
              {response&&(compact&&response.body===''?<p className="software-example-empty">Empty response example</p>:<CodeBlock text={response.body}/>)}
            </div>:<p className="software-no-body">No response example supplied</p>}
          </section>}
        </div>}
        {!compact&&<Action props={p} payload={{endpointId:selected.id,method:selected.method,path:selected.path}} fallback="Review endpoint" unavailable="No API executor connected"/>}
      </div>
    </div>:<p className="software-empty">No endpoints in this contract.</p>}
    <Source text={parsed.data.source}/>
  </section>;
}

function StageGraph({stages,selected,select,panelId,linked=false}:{stages:PipelineData['stages'];selected:string;select:(id:string)=>void;panelId?:string;linked?:boolean}){
  const arrowId=useId();
  const layout=useMemo(()=>{
    const byId=new Map(stages.map(stage=>[stage.id,stage])),depths=new Map<string,number>();
    const depth=(id:string,visiting=new Set<string>()):number=>{const known=depths.get(id);if(known!==undefined)return known;if(visiting.has(id))return 0;const next=new Set(visiting).add(id),value=Math.min(stages.length,Math.max(-1,...(byId.get(id)?.dependsOn??[]).map(parent=>depth(parent,next)))+1);depths.set(id,value);return value;};
    for(const stage of stages)depth(stage.id);
    const maxDepth=Math.max(0,...depths.values()),columns=Math.min(panelId?3:4,maxDepth+1),rows=new Map<number,number>(),bandHeights=new Map<number,number>();
    const positions=new Map(stages.map(stage=>{const level=depths.get(stage.id)??0,row=rows.get(level)??0;rows.set(level,row+1);const band=Math.floor(level/columns);bandHeights.set(band,Math.max(bandHeights.get(band)??0,row+1));return [stage.id,{depth:level,column:level%columns,band,row}];}));
    const offsets=new Map<number,number>();let height=0;for(let band=0;band<=Math.floor(maxDepth/columns);band++){offsets.set(band,height);height+=bandHeights.get(band)??1;}
    for(const position of positions.values())position.row+=(offsets.get(position.band)??0);
    return {positions,columns,rows:Math.max(1,height)};
  },[panelId,stages]);
  const linear=linked&&layout.rows===1&&stages.length>1&&stages.length===layout.columns&&stages.every(stage=>{
    const column=layout.positions.get(stage.id)!.column,parents=stage.dependsOn??[];
    return column===0?parents.length===0:parents.length===1&&layout.positions.get(parents[0]!)?.column===column-1;
  });
  const rowHeight=80,width=900,height=layout.rows*rowHeight;
  return <div className="software-list software-stage-rail software-stage-graph" role={panelId?'tablist':'group'} aria-label="Pipeline stages" aria-orientation={panelId?'vertical':undefined} data-release-linear={linear||undefined} style={{'--stage-columns':layout.columns,'--stage-rows':layout.rows} as CSSProperties}>
    <svg className="software-stage-connections" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true"><defs><marker id={arrowId} viewBox="0 0 8 8" refX="4" refY="4" markerWidth="8" markerHeight="8" orient="auto" markerUnits="userSpaceOnUse"><path className="software-stage-arrow" d="M1 1 L7 4 L1 7 Z"/></marker></defs>{stages.flatMap(stage=>(stage.dependsOn??[]).map(parent=>{const from=layout.positions.get(parent),to=layout.positions.get(stage.id);if(!from||!to)return null;const sx=(from.column+.5)*width/layout.columns,sy=(from.row+.5)*rowHeight,tx=(to.column+.5)*width/layout.columns,ty=(to.row+.5)*rowHeight,mx=(sx+tx)/2,my=(sy+ty)/2;return <path key={`${parent}:${stage.id}`} data-from={parent} data-to={stage.id} markerMid={`url(#${arrowId})`} d={`M${sx} ${sy} C${mx} ${sy} ${mx} ${sy} ${mx} ${my} C${mx} ${ty} ${mx} ${ty} ${tx} ${ty}`}/>;}))}</svg>
    {stages.map((stage,index)=>{
      const position=layout.positions.get(stage.id)!, descriptionId=linked?`${arrowId}-stage-${index}`:undefined;
      const dependency=stage.dependsOn?.length?`After ${stage.dependsOn.map(id=>stages.find(item=>item.id===id)?.name).join(', ')}`:'';
      const elapsed=duration(stage.durationMs), description=[statusLabel[stage.status],dependency,elapsed].filter(Boolean).join('. ')+'.';
      return <button key={stage.id} type="button" role={panelId?'tab':undefined} aria-label={stage.name} aria-describedby={descriptionId} aria-selected={panelId?stage.id===selected:undefined} aria-pressed={panelId?undefined:stage.id===selected} aria-controls={panelId} tabIndex={!panelId||stage.id===selected?0:-1} data-stage-id={stage.id} data-depth={position.depth} style={{gridColumn:position.column+1,gridRow:position.row+1}} onClick={()=>select(stage.id)} onKeyDown={event=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?stages.length-1:(index+(['ArrowDown','ArrowRight'].includes(event.key)?1:-1)+stages.length)%stages.length;select(stages[next].id);event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(':scope > button')[next]?.focus();}}>
      <span className="software-item-copy"><span className={`software-stage-node software-state-${stage.status}`}><StatusIcon status={statusKind[stage.status]}/></span><span className="software-stage-name">{stage.name}</span><span className={`software-stage-result software-state-${stage.status}`}>{statusLabel[stage.status]}</span></span>
      <span className="software-item-meta" data-stage-duration={elapsed?true:undefined}><span className="software-stage-after">{dependency}</span>{elapsed&&<span className="software-stage-duration">{elapsed}</span>}</span>
      {descriptionId&&<span className="sr-only" id={descriptionId}>{description}</span>}
    </button>;})}
  </div>;
}

export function Pipeline({element:{props}}:ComponentRenderProps){
  const p=SOFTWARE_SCHEMAS.Pipeline.parse(props),store=useStateStore(),raw=store.get(inputPath(p.dataBinding));
  const release=useContext(ReleaseInspectionContext);
  const parsed=useMemo(()=>raw&&typeof raw==='object'&&Array.isArray((raw as {stages?:unknown}).stages)&&(raw as {stages:unknown[]}).stages.length<=40?SOFTWARE_DATA_SCHEMAS.Pipeline.safeParse(raw):null,[raw]);
  const stages=parsed?.success?parsed.data.stages:[],attention=stages.find(stage=>stage.status==='failed')??stages.find(stage=>stage.status==='running')??stages.find(stage=>stage.status==='blocked');
  const overview=p.presentation==='overview',detailOnly=p.presentation==='detail';
  const {selected,select}=useSelected(stages,p.stateKey,attention?.id);
  const detail=useDetailMotion(detailOnly?undefined:selected?.id),panelId=useId();
  const checkHeading=useRef<HTMLHeadingElement>(null),logOutput=useRef<HTMLDetailsElement>(null),inspectTarget=useRef<string|null>(null);
  const focusRequest=detailOnly&&release?.view==='detail'?release.focus:null;
  useLayoutEffect(()=>{
    const target=inspectTarget.current;
    inspectTarget.current=null;
    const requested=focusRequest?.stageId===selected?.id&&focusRequest;
    if(requested&&logOutput.current)logOutput.current.open=true;
    if(target===selected?.id||requested)checkHeading.current?.focus({preventScroll:true});
    if(requested&&checkHeading.current)release?.clearFocus(requested);
  },[selected?.id,focusRequest]);
  if(!parsed?.success)return <Unavailable name="Pipeline"/>;
  const byId=new Map(stages.map(stage=>[stage.id,stage]));
  const dependencies=(selected?.dependsOn??[]).map(id=>byId.get(id)!);
  const prerequisites=dependencies.filter(stage=>stage.status==='failed'||stage.status==='blocked');
  const otherDependencies=detailOnly?dependencies.filter(stage=>!prerequisites.includes(stage)):dependencies;
  const waitingOn=otherDependencies.filter(stage=>stage.status!=='passed').map(stage=>stage.name);
  const blockedOutput=detailOnly&&selected?.status==='blocked';
  const requirements=blockedOutput?otherDependencies.filter(stage=>stage.status==='passed'):otherDependencies;
  const blockedStages=stages.filter(stage=>stage.status==='blocked').map(stage=>({
    stage,
    blockers:(stage.dependsOn??[]).map(id=>byId.get(id)!).filter(dependency=>dependency.status==='failed'||dependency.status==='blocked'),
  }));
  const linked=(overview&&release?.view==='overview')||(detailOnly&&release?.view==='detail');
  const [blocked]=blockedStages;
  const primary=linked&&blockedStages.length===1&&blocked?.blockers.length===1&&blocked.blockers[0]?.status==='failed'
    ? {stage:blocked.stage, prerequisite:blocked.blockers[0]}:null;
  const showPrerequisites=prerequisites.length>0&&!(detailOnly&&primary?.stage.id===selected?.id);
  const openStage=(id:string)=>{
    select(id);
    if(p.detailView)store.set(statePath(p.detailView.stateKey),p.detailView.label);
  };
  return <section className="software-surface software-pipeline" aria-label={parsed.data.title??'Pipeline'}>
    {!detailOnly&&<div className="software-pipeline-heading">
      <Title title={parsed.data.title}><Counts items={stages}/></Title>
      {overview&&blockedStages.length>0&&(primary?<div className="software-release-blockers software-release-primary">
        <span role="status"><StatusIcon status="pending"/><strong>{primary.stage.name} blocked</strong></span>
        <button type="button" className="quiet" aria-label={`Inspect ${primary.prerequisite.name} prerequisite`} onClick={()=>{
          release?.requestFocus(primary.prerequisite.id);
          openStage(primary.prerequisite.id);
        }}>Inspect {primary.prerequisite.name}<ArrowRight size={13} aria-hidden="true"/></button>
      </div>:<div className="software-release-blockers" role="status"><StatusIcon status="pending"/><ul>
        {blockedStages.map(({stage,blockers})=><li key={stage.id}><strong>{stage.name}</strong>{' is blocked'}{blockers.length?` by ${blockers.map(dependency=>dependency.name).join(', ')}`:'. Reason unavailable.'}</li>)}
      </ul></div>)}
    </div>}
    {selected?<div className="software-inspector software-release-gate">
      {!detailOnly&&<StageGraph stages={stages} selected={selected.id} select={openStage} panelId={overview?undefined:panelId} linked={linked}/>}
      {!overview&&<div ref={detail} className={`software-detail${detailOnly?' software-release-detail':''}`} role={detailOnly?'region':'tabpanel'} id={panelId} aria-label={selected.name}>
        <div className="software-detail-heading"><h4 ref={checkHeading} tabIndex={detailOnly?-1:undefined}>{selected.name}</h4><CheckState status={selected.status}/></div>
        {requirements.length>0&&<p className="software-dependencies"><GitBranch size={13}/>Requires {requirements.map(stage=>stage.name).join(', ')}</p>}
        {showPrerequisites&&<div className="software-blocking-checks" role="group" aria-label={blockedOutput?'Blocking prerequisites':'Prerequisite checks'}>
          {blockedOutput&&<span>Blocked by</span>}
          {prerequisites.map(stage=><button key={stage.id} type="button" className="quiet" aria-label={`Inspect ${stage.name} prerequisite`} onClick={()=>{
            if(detailOnly)inspectTarget.current=stage.id;
            select(stage.id);
          }}><StatusIcon status={statusKind[stage.status]}/><span>{stage.name}</span><span className={`software-state-${stage.status}`}>{statusLabel[stage.status]}</span></button>)}
        </div>}
        {blockedOutput&&waitingOn.length>0&&<p className="software-dependencies">Waiting for {waitingOn.join(', ')}.</p>}
        {selected.detail&&<p className="software-stage-description">{selected.detail}</p>}
        {selected.command&&<div className="software-command"><Terminal size={13}/><span className="software-command-label">Command</span><code>{selected.command}</code></div>}
        {selected.log?<details ref={logOutput} key={selected.id} className="software-log" open={selected.status==='failed'}><summary><span>Stage output</span><span className="software-log-name"> · {selected.name}</span></summary><CodeBlock text={selected.log}/></details>
          :(!blockedOutput||(!prerequisites.length&&!waitingOn.length))&&<p className="software-empty">{selected.status==='not-run'?'This stage has not run.':selected.status==='blocked'?`Waiting for ${waitingOn.length?waitingOn.join(', '):'required checks'}.`:'No stage output supplied.'}</p>}
        {(!detailOnly||p.actionId)&&<Action props={p} payload={{stageId:selected.id,name:selected.name,command:selected.command,status:selected.status}} fallback="Inspect stage" unavailable="No build or release executor connected"/>}
      </div>}
    </div>:<p className="software-empty">No stages reported.</p>}
    {!detailOnly&&<Source text={parsed.data.source}/>}
  </section>;
}

const dependencySeverityOrder=['critical','high','medium','low','unknown'];
const dependencySeverityLabel:Record<string,string>={critical:'Critical',high:'High',medium:'Moderate',low:'Low',unknown:'Unknown'};
function DependencyCheck({element:{props}}:ComponentRenderProps){
 const p=SOFTWARE_SCHEMAS.DependencyCheck.parse(props),store=useStateStore(),raw=store.get(inputPath(p.dataBinding));
 const parsed=useMemo(()=>raw&&typeof raw==='object'&&Array.isArray((raw as {findings?:unknown}).findings)&&(raw as {findings:unknown[]}).findings.length<=500?SOFTWARE_DATA_SCHEMAS.DependencyCheck.safeParse(raw):null,[raw]);
 const findings=useMemo(()=>parsed?.success?[...parsed.data.findings].sort((a,b)=>dependencySeverityOrder.indexOf(a.severity)-dependencySeverityOrder.indexOf(b.severity)):[],[parsed]);
 const {selected,select}=useSelected(findings,p.stateKey),detail=useDetailMotion(selected?.id),panelId=useId();
 if(!parsed?.success)return <Unavailable name="Dependency check"/>;
 const status=parsed.data.status??'complete';
 return <section className="software-surface software-dependency-check" aria-label={parsed.data.title??'Dependency check'}>
  <Title title={parsed.data.title}><span className="software-counts">{findings.length} {findings.length===1?'finding':'findings'}</span></Title>
  {selected?<div className="software-inspector software-dependency-inspector">
   <SelectList items={findings.map(finding=>({id:finding.id,label:finding.packageName,ariaLabel:`${finding.packageName} ${dependencySeverityLabel[finding.severity]??finding.severity}`,icon:<span className={`software-dependency-severity dependency-severity-${finding.severity}`}><ShieldCheck size={12} aria-hidden="true"/>{dependencySeverityLabel[finding.severity]??finding.severity}</span>}))} selected={selected.id} select={select} label="Dependency findings" panelId={panelId}/>
   <div ref={detail} className="software-detail" role="tabpanel" id={panelId} aria-label={`${selected.packageName} dependency finding`}>
    <div className="software-detail-heading"><h4>{selected.packageName}</h4><span className={`software-dependency-severity dependency-severity-${selected.severity}`}><ShieldCheck size={13} aria-hidden="true"/>{dependencySeverityLabel[selected.severity]??selected.severity}</span></div>
    <div className="software-dependency-version"><span>{selected.installedVersion}</span><ArrowRight size={13} aria-hidden="true"/><span>{selected.fixedVersions?.[0]??'No applicable fixed version reported'}</span></div>
    <dl className="software-dependency-facts">
     <div><dt>Ecosystem</dt><dd>{selected.ecosystem}</dd></div>
     <div><dt>Directness</dt><dd>{selected.directness}</dd></div>
     <div><dt>Lockfile</dt><dd>{selected.lockPath}</dd></div>
    </dl>
    {selected.detail&&<p className="software-stage-description">{selected.detail}</p>}
    <div className="software-advisories"><span>Advisories</span>{selected.advisoryIds.map(advisory=><a key={advisory} href={`https://osv.dev/vulnerability/${encodeURIComponent(advisory)}`} target="_blank" rel="noreferrer">{advisory}<ArrowUpRight size={11} aria-hidden="true"/></a>)}</div>
    {selected.fixedVersions?.length?<p className="software-fixed-versions">Fixed in {selected.fixedVersions.join(', ')}</p>:null}
    <p className="software-empty">Scan status: {status}. Evidence review only; no dependency write is prepared by this component.</p>
    <Action props={p} payload={{findingId:selected.id,packageName:selected.packageName,severity:selected.severity}} fallback="Review finding" unavailable="No dependency upgrade executor connected"/>
   </div>
  </div>:<p className="software-empty">No dependency findings reported.</p>}
 </section>;
}

export const SOFTWARE_REGISTRY={DependencyCheck,Diagnostics,ChangeSet,ApiExplorer,Pipeline} satisfies ComponentRegistry;
