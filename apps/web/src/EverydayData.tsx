import {useContext,useEffect,useId,useLayoutEffect,useMemo,useRef,useState,type KeyboardEvent} from 'react';
import {useStateStore,type ComponentRegistry,type ComponentRenderProps} from '@json-render/react';
import {ArrowUpRight,Check,ChevronRight,Minus} from 'lucide-react';
import {EVERYDAY_SCHEMAS,EVERYDAY_DATA_SCHEMAS,boundedEverydayData,type ComparisonData,type StatsData,type CredentialEntryProps} from '../../../packages/ui-catalog/everyday';
import {mapData} from '../../../packages/ui-catalog/workflow';
import {artifactSourceContent,openArtifactSourceLink} from './artifact-source';
import {ArtifactTitle,LinkedPlaceComparison,SharedTraceLogs,inputPath,statePath,useTaskAction} from './task-context';
import {animateTask,MotionRegion} from './task-motion';
import {useSecureArtifact} from './secure-artifact-context';
import {CredentialEntry} from './CredentialEntry';
import './everyday-data.css';
import {useTableOverflow} from './use-table-overflow';

function TableScroll({label, children}: {label:string; children:import('react').ReactNode}) {
  const ref=useRef<HTMLDivElement>(null), overflowing=useTableOverflow(ref);
  return <div ref={ref} className="everyday-comparison-scroll" role={overflowing?'region':undefined} tabIndex={overflowing?0:undefined} aria-label={overflowing?label:undefined}>{children}</div>;
}
const numberFormat=new Intl.NumberFormat(undefined,{maximumFractionDigits:2}),currencyFormats=new Map<string,Intl.NumberFormat>();
const number=(value:number)=>numberFormat.format(value);
function metricValue(metric:StatsData['metrics'][number],value=metric.value){
  if(value===null)return 'Unavailable';
  if(metric.format==='currency'){const code=metric.currency!;let format=currencyFormats.get(code);if(!format){format=new Intl.NumberFormat(undefined,{style:'currency',currency:code,maximumFractionDigits:2});currencyFormats.set(code,format);}return format.format(value);}
  return number(value)+(metric.format==='percent'?'%':'');
}
function Source({text,label='Source'}:{text?:string;label?:string}){const source=artifactSourceContent(text);return source?<details className="everyday-source"><summary>{label}</summary>{source.kind==='link'?<a href={source.text} target="_blank" rel="noopener" onClick={event=>openArtifactSourceLink(event,source.text)}>{source.text}</a>:<p>{source.text}</p>}</details>:null;}
function useSelectionMotion(identity:string|undefined){
  const ref=useRef<HTMLDivElement>(null),previous=useRef(identity);
  useEffect(()=>{const changed=previous.current!==identity;previous.current=identity;if(!changed)return;const animation=animateTask(ref.current,[{opacity:.7,transform:'translateY(3px)'},{opacity:1,transform:'translateY(0)'}],200);return()=>animation?.cancel();},[identity]);return ref;
}
function Trend({metric,compact=false}:{metric:StatsData['metrics'][number];compact?:boolean}){
  const series=metric.series??[],known=series.filter((point):point is typeof point&{value:number}=>point.value!==null);
  const low=Math.min(...known.map(point=>point.value)),high=Math.max(...known.map(point=>point.value)),spread=high-low;let drawing=false;
  const x=(index:number)=>18+(series.length>1?index/(series.length-1):.5)*684,y=(value:number)=>spread?160-(value-low)/spread*132:94;
  const path=series.map((point,index)=>{if(point.value===null){drawing=false;return '';}const command=drawing?'L':'M';drawing=true;return `${command}${x(index).toFixed(2)} ${y(point.value).toFixed(2)}`;}).join(' ');
  if(!series.length)return <p className="everyday-empty">No trend values supplied.</p>;
  const scaleValue=(value:number)=>metricValue(metric,value)+(metric.unit&&metric.format!=='percent'?` ${metric.unit}`:'');
  return <><div className="everyday-trend" data-scaled={known.length>0}>{known.length>0&&<div className={`everyday-trend-scale${spread?'':' is-flat'}`} role="group" aria-label="Trend scale"><span className="is-upper">{scaleValue(high)}</span>{spread>0&&<span className="is-lower">{scaleValue(low)}</span>}</div>}<svg viewBox="0 0 720 192" preserveAspectRatio={compact?'none':undefined} role="img" aria-label={`${metric.label} trend`}><title>{metric.label} trend</title><path className="everyday-trend-baseline" d="M18 169H702"/>{known.length>0&&<path className="everyday-trend-line" d={path}/>} {series.map((point,index)=>point.value===null?null:<circle className="everyday-trend-point" key={index} cx={x(index)} cy={y(point.value)} r={3}><title>{point.label}: {scaleValue(point.value)}</title></circle>)}</svg>{!known.length&&<span className="everyday-trend-missing">Trend unavailable</span>}</div>
    <div className="everyday-trend-labels" aria-hidden="true"><span>{series[0].label}</span><span>{series.at(-1)?.label}</span></div>
    <details className="everyday-source-values"><summary>View source values</summary><TableScroll label={`${metric.label} source values`}><table><caption>{metric.label} source values</caption><thead><tr><th scope="col">Period</th><th scope="col" className="number">Value{metric.unit?` (${metric.unit})`:''}</th></tr></thead><tbody>{series.map((point,index)=><tr key={index}><th scope="row">{point.label}</th><td className="number">{metricValue(metric,point.value)}</td></tr>)}</tbody></table></TableScroll></details></>;
}
export function Stats({element:{props}}:ComponentRenderProps){
  return <StatsView {...EVERYDAY_SCHEMAS.Stats.parse(props)}/>;
}
function StatsView({dataBinding,stateKey,compact=false,measurementReadings=false}:{dataBinding:string;stateKey:string;compact?:boolean;measurementReadings?:boolean}){
  const store=useStateStore(),outer=useContext(ArtifactTitle),raw=store.get(inputPath(dataBinding));
  const latencyTrend=useContext(SharedTraceLogs)==='trend';
  const parsed=useMemo(()=>boundedEverydayData('Stats',raw)?EVERYDAY_DATA_SCHEMAS.Stats.safeParse(raw):null,[raw]);
  const metrics=parsed?.success?parsed.data.metrics:[],saved=store.get(statePath(stateKey)),selected=metrics.find(metric=>metric.id===saved)??metrics[0],id=useId(),detail=useSelectionMotion(selected?.id);
  useEffect(()=>{if(selected&&saved!==selected.id)queueMicrotask(()=>{if(!metrics.some(metric=>metric.id===store.get(statePath(stateKey))))store.set(statePath(stateKey),selected.id);});},[selected?.id,saved,store,stateKey,metrics]);
  if(!parsed?.success||!selected)return <p className="everyday-unavailable" role="status">Statistics are unavailable from the connected source.</p>;
  const select=(value:string)=>store.set(statePath(stateKey),value);
  const keyboard=(event:KeyboardEvent<HTMLButtonElement>,index:number)=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?metrics.length-1:(index+(event.key==='ArrowRight'?1:-1)+metrics.length)%metrics.length;select(metrics[next].id);(event.currentTarget.parentElement?.children[next] as HTMLButtonElement|undefined)?.focus();};
  const delta=selected.comparison,showReadings=measurementReadings&&metrics.length>1&&metrics.length<=4;
  const comparison=delta&&<p className={`everyday-stat-comparison${delta.favorable===true?' is-favorable':delta.favorable===false?' is-unfavorable':''}`}><span>{delta.value===null?'Change unavailable':`${delta.value>0?'+':''}${number(delta.value)}${delta.unit==='percent'?'%':delta.unit==='percentage-points'?' pp':''}`}</span>{delta.label}</p>;
  const unit=(metric:StatsData['metrics'][number])=>metric.value!==null&&metric.unit&&metric.format!=='percent'?metric.unit:undefined;
  const title=latencyTrend?`${selected.label} trend`:parsed.data.title;
  const heading=title&&(latencyTrend||title!==outer)?title:undefined;
  const hasTrend=Boolean(selected.series?.length);
  const plotWithComparison=showReadings&&delta?.value!=null&&selected.series?.some(point=>point.value!==null);
  return <section className="everyday-stats" data-compact={compact} data-measurement-tabs={showReadings||undefined} aria-label={title??'Statistics'}>
    {(heading||parsed.data.period)&&<header className="everyday-heading">{heading?<h3>{heading}</h3>:<span/>}{parsed.data.period&&<span>{parsed.data.period}</span>}</header>}
    {metrics.length>1&&<div className="everyday-metric-nav" role="tablist" aria-label="Statistics">{metrics.map((metric,index)=>{
      const readingId=`${id}-${metric.id}-reading`;
      return <button key={metric.id} type="button" role="tab" aria-label={metric.label} aria-describedby={showReadings?readingId:undefined}
        id={`${id}-${metric.id}`} aria-controls={`${id}-selected`} aria-selected={metric.id===selected.id} tabIndex={metric.id===selected.id?0:-1}
        onClick={()=>select(metric.id)} onKeyDown={event=>keyboard(event,index)}>
        <span>{metric.label}</span>{showReadings&&<strong className="everyday-tab-reading" id={readingId}>{metricValue(metric)}{unit(metric)&&<> <small>{unit(metric)}</small></>}</strong>}
      </button>;
    })}</div>}
    <div className="everyday-selected-stat" ref={detail} role="region" aria-label="Selected statistic" id={`${id}-selected`}
      data-has-trend={showReadings&&hasTrend||undefined} data-has-comparison={showReadings&&Boolean(delta)||undefined}
      data-plot-with-comparison={plotWithComparison||undefined}>
      {showReadings?<><span className="sr-only">{selected.label} {metricValue(selected)}{unit(selected)&&` ${unit(selected)}`}</span>{comparison}</>:<div className="everyday-stat-summary">
        {!latencyTrend&&<p className="everyday-stat-label">{selected.label}</p>}
        <div className="everyday-stat-result"><strong className="everyday-stat-value">{metricValue(selected)}</strong>{unit(selected)&&<span>{unit(selected)}</span>}</div>
        {comparison}{compact&&!latencyTrend&&metrics.some(metric=>metric.id!==selected.id&&metric.value===null)&&<div className="everyday-missing-metrics">{metrics.filter(metric=>metric.id!==selected.id&&metric.value===null).map(metric=><span key={metric.id}>{metric.label} unavailable</span>)}</div>}
      </div>}
      {(!showReadings||hasTrend)&&<div className="everyday-stat-evidence"><Trend metric={selected} compact={compact}/></div>}
    </div><Source text={parsed.data.source} label={compact?'Measurement source':undefined}/></section>;
}
type ComparisonState={selectedId?:string;differencesOnly?:boolean};
type ComparisonOption=ComparisonData['options'][number];
type MapPoint=ReturnType<typeof mapData.parse>['points'][number];
const comparisonValue=(value:string|number|boolean|null|undefined)=>value==null?'Unavailable':typeof value==='boolean'?(value?'Yes':'No'):typeof value==='number'?number(value):value;

function readComparison(raw:unknown){
  if(!boundedEverydayData('Comparison',raw))return null;
  const parsed=EVERYDAY_DATA_SCHEMAS.Comparison.safeParse(raw);
  return parsed.success?parsed.data:null;
}
function readComparisonPoints(raw:unknown):MapPoint[]{
  const parsed=mapData.safeParse(raw);
  return parsed.success?parsed.data.points:[];
}
function comparisonIdentity(dataBinding:string,actionId:string|undefined,option:ComparisonOption,point?:MapPoint){
  return JSON.stringify([dataBinding,actionId,option,point]);
}

export function Comparison({element:{props}}:ComponentRenderProps){
  const p=EVERYDAY_SCHEMAS.Comparison.parse(props),store=useStateStore(),outer=useContext(ArtifactTitle),artifact=useSecureArtifact();
  const embeddedMeasurements=Boolean(p.measurements&&!p.placeSelection);
  const measuredPreference=embeddedMeasurements&&p.actionId!==undefined&&artifact?.agentActionIds?.includes(p.actionId)===true;
  const linkedPlace=useContext(LinkedPlaceComparison)&&Boolean(p.placeSelection);
  const placeScope=p.placeSelection&&p.actionId!==undefined&&artifact?.agentActionIds?.includes(p.actionId)===true
    ?JSON.stringify([artifact.threadId,artifact.artifactId,artifact.revision,p.actionId,p.dataBinding,p.stateKey,p.placeSelection.dataBinding,p.placeSelection.stateKey]):undefined;
  const placeProposal=linkedPlace&&placeScope!==undefined;
  const raw=store.get(inputPath(p.dataBinding)),rawPlaces=p.placeSelection?store.get(inputPath(p.placeSelection.dataBinding)):undefined;
  const data=useMemo(()=>readComparison(raw),[raw]),options=data?.options??[];
  const points=useMemo(()=>readComparisonPoints(rawPlaces),[rawPlaces]);
  const preferenceScope=useMemo(()=>measuredPreference&&data?JSON.stringify([artifact?.threadId,artifact?.artifactId,artifact?.revision,p.dataBinding,p.stateKey,p.actionId,p.measurements,data]):null,
    [measuredPreference,data,artifact?.threadId,artifact?.artifactId,artifact?.revision,p.dataBinding,p.stateKey,p.actionId,p.measurements?.dataBinding,p.measurements?.stateKey]);
  const action=useTaskAction(measuredPreference?preferenceScope:undefined);
  const saved=store.get(statePath(p.stateKey));
  const record:ComparisonState=saved&&typeof saved==='object'?saved as ComparisonState:{selectedId:typeof saved==='string'?saved:undefined};
  const placeId=p.placeSelection?store.get(statePath(p.placeSelection.stateKey)):undefined;
  const selectedPoint=points.find(point=>point.id===placeId),placeComparison=Boolean(p.placeSelection);
  const selectables=p.placeSelection?options.filter(option=>points.some(point=>point.id===option.id)):options;
  const selected=p.placeSelection?options.find(option=>option.id===selectedPoint?.id):options.find(option=>option.id===record.selectedId)??options[0];
  const differencesOnly=record.differencesOnly===true,inlineChoices=Boolean(p.measurements||p.placeSelection);
  const detail=useSelectionMotion(inlineChoices?undefined:selected?.id),table=useRef<HTMLDivElement>(null),receipt=useRef<HTMLSpanElement>(null);
  const [acknowledged,setAcknowledged]=useState<string>(),[selectionError,setSelectionError]=useState('');
  const [observed,setObserved]=useState(false),[measurementsOpen,setMeasurementsOpen]=useState(false);
  const measurementsId=useId(),choiceDescriptionId=useId();
  const [preferenceReceipt,setPreferenceReceipt]=useState<string|null>(null);
  const [submittedChoice,setSubmittedChoice]=useState<{scope:string;optionId:string;label:string}|null>(null);
  const choiceInFlight=useRef<typeof submittedChoice>(null);
  const preferenceNotice=useRef<HTMLSpanElement>(null),playedPreferenceCue=useRef<string|null>(null);
  const previousChoice=useRef(selected?.id);
  useEffect(()=>{
    const changed=previousChoice.current!==selected?.id;
    previousChoice.current=selected?.id;
    if(!inlineChoices||!changed||!selected?.id)return;
    const activeHeader=table.current?.querySelector('[role="columnheader"].is-selected');
    const motion=animateTask(activeHeader??null,[{opacity:.62},{opacity:1}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
    return ()=>motion?.cancel();
  },[inlineChoices,selected?.id]);
  const identity=selected?comparisonIdentity(p.dataBinding,p.actionId,selected,selectedPoint):undefined;
  const proposed=Boolean(inlineChoices&&identity&&identity===acknowledged);
  const preferenceKey=preferenceScope&&identity?JSON.stringify([preferenceScope,identity]):null;
  const currentPreference=useRef(preferenceKey),currentScope=useRef(preferenceScope);
  useLayoutEffect(()=>{
    currentPreference.current=preferenceKey;
    if(currentScope.current===preferenceScope)return;
    currentScope.current=preferenceScope;
    choiceInFlight.current=null;
    setSubmittedChoice(null);
    setPreferenceReceipt(null);
    playedPreferenceCue.current=null;
  },[preferenceKey,preferenceScope]);
  const preferenceAccepted=preferenceKey!==null&&preferenceKey===preferenceReceipt;
  const pendingPreference=action.busy&&submittedChoice?.scope===preferenceScope?submittedChoice:null;
  const showPendingPreference=pendingPreference!==null&&pendingPreference.optionId!==selected?.id;
  const pendingPlace=placeScope&&action.busy&&submittedChoice?.scope===placeScope?submittedChoice:null;
  const placeAction=placeProposal||pendingPlace!==null;
  const placeLabel=pendingPlace?.label??selectedPoint?.label??selected?.label;
  const showReceipt=proposed&&(!placeAction||!action.busy);
  const preferencePhase=action.busy?'sending':preferenceAccepted?'sent':'ready';
  useLayoutEffect(()=>{
    if(!preferenceAccepted||playedPreferenceCue.current===preferenceReceipt)return;
    playedPreferenceCue.current=preferenceReceipt;
    const motion=animateTask(preferenceNotice.current,[{opacity:.45},{opacity:1}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
    return ()=>motion?.cancel();
  },[preferenceAccepted,preferenceReceipt]);
  useEffect(()=>{
    if(!showReceipt)return;
    const motion=animateTask(receipt.current,[{opacity:.45},{opacity:1}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
    return ()=>motion?.cancel();
  },[showReceipt]);
  useEffect(()=>{
    if(!placeComparison||!selected?.id)return;
    const scroller=table.current?.parentElement,active=table.current?.querySelector('[role="radio"][aria-checked="true"]');
    if(!scroller||!active||scroller.scrollWidth<=scroller.clientWidth)return;
    const area=scroller.getBoundingClientRect(),button=active.getBoundingClientRect();
    const delta=button.left<area.left?button.left-area.left:Math.max(0,button.right-area.right);
    if(delta)scroller.scrollBy({left:delta,behavior:'instant'});
  },[placeComparison,selected?.id]);
  if(!data)return <p className="everyday-unavailable" role="status">Comparison data is unavailable from the connected source.</p>;
  const criteria=differencesOnly?data.criteria.filter(({id})=>{
    const first=options[0].values[id];
    return first==null||options.some(option=>!Object.is(option.values[id],first));
  }):data.criteria;
  const filter=(enabled:boolean)=>store.set(statePath(p.stateKey),p.placeSelection
    ?{differencesOnly:enabled}:{selectedId:selected?.id,differencesOnly:enabled});
  const select=(option:ComparisonOption)=>{
    if(!selectables.some(item=>item.id===option.id))return;
    setSelectionError('');
    if(p.placeSelection)store.set(statePath(p.placeSelection.stateKey),option.id);
    else store.set(statePath(p.stateKey),{selectedId:option.id,differencesOnly});
  };
  const keyboard=(event:KeyboardEvent<HTMLButtonElement>,option:ComparisonOption)=>{
    if(event.nativeEvent.isComposing||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
    const index=selectables.findIndex(item=>item.id===option.id);
    if(index<0)return;
    event.preventDefault();
    const forward=event.key==='ArrowRight'||event.key==='ArrowDown';
    const next=event.key==='Home'?0:event.key==='End'?selectables.length-1:(index+(forward?1:-1)+selectables.length)%selectables.length;
    select(selectables[next]);
    const group=inlineChoices?table.current:event.currentTarget.parentElement;
    group?.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')[next]?.focus();
  };
  const choose=(option:ComparisonOption)=>{
    const checked=option.id===selected?.id,enabled=selectables.some(item=>item.id===option.id);
    return <button key={option.id} type="button" role="radio" aria-checked={checked} disabled={!enabled}
      tabIndex={enabled&&(checked||!selected&&option.id===selectables[0]?.id)?0:-1} className="everyday-option-card" data-selected={checked}
      onClick={()=>select(option)} onKeyDown={event=>keyboard(event,option)}>
      <span className="everyday-option-selector" aria-hidden="true">{checked&&<Check size={10}/>}</span>
      <span className="everyday-option-text"><strong>{option.label}</strong>{option.summary&&<small>{option.summary}</small>}{!enabled&&<small>Map point unavailable</small>}</span>
    </button>;
  };
  const submit=async()=>{
    if(!p.actionId||!selected||measuredPreference&&(!preferenceScope||preferenceAccepted||action.busy||choiceInFlight.current)||
        placeAction&&(proposed||action.busy||choiceInFlight.current))return;
    if(p.placeSelection){
      const currentPoints=readComparisonPoints(store.get(inputPath(p.placeSelection.dataBinding)));
      const selectedId=store.get(statePath(p.placeSelection.stateKey));
      const point=currentPoints.find(item=>item.id===selectedId);
      const current=readComparison(store.get(inputPath(p.dataBinding)))?.options.find(option=>option.id===point?.id);
      if(!point||!current||comparisonIdentity(p.dataBinding,p.actionId,current,point)!==identity){
        setSelectionError('The linked place or comparison changed. Review the current selection.');
        return;
      }
      setSelectionError('');
    }
    const payload={optionId:selected.id,label:selected.label};
    const scope=preferenceScope??(placeProposal?placeScope:undefined);
    const attempt=scope?{scope,...payload}:null;
    if(attempt){
      choiceInFlight.current=attempt;
      setSubmittedChoice(attempt);
    }
    const accepted=await action.run(p.actionId,payload);
    if(attempt&&choiceInFlight.current===attempt){
      choiceInFlight.current=null;
      setSubmittedChoice(null);
    }
    if(!accepted)return;
    if(measuredPreference){
      if(preferenceKey!==null&&preferenceKey===currentPreference.current)setPreferenceReceipt(preferenceKey);
    }else if(inlineChoices)setAcknowledged(identity);
  };
  const comparisonTable=<div className="everyday-diff" ref={inlineChoices?table:detail} role="table" aria-label="Compare options"
    style={{gridTemplateColumns:`${inlineChoices?'minmax(78px,.9fr)':'minmax(110px,auto)'} repeat(${options.length},minmax(0,1fr))`,minWidth:p.placeSelection?68+options.length*74:undefined}}>
    <div className="everyday-diff-row is-head" role="row"><span role="columnheader"/>
      {options.map(option=><span key={option.id} role="columnheader" className={option.id===selected?.id?'is-selected':''}>{inlineChoices?choose(option):option.label}</span>)}
    </div>
    {criteria.map(criterion=><div className="everyday-diff-row" role="row" key={criterion.id}>
      <span role="rowheader" className="everyday-diff-label">{criterion.label}{criterion.unit&&<small>{criterion.unit}</small>}</span>
      {options.map(option=><span key={option.id} role="cell" className={[
        option.id===selected?.id?'is-selected':'',option.values[criterion.id]==null?'is-unavailable':'',typeof option.values[criterion.id]==='number'?'number':'',
      ].filter(Boolean).join(' ')}>{comparisonValue(option.values[criterion.id])}</span>)}
    </div>)}
  </div>;
  const preferenceLabels={ready:p.actionLabel??'Save preference',sending:'Submitting…',sent:'Preference submitted'};
  const placeLabels={ready:p.actionLabel??'Propose place',sending:'Submitting…',sent:'Place proposed'};
  const placePhase=action.busy?'sending':showReceipt?'sent':'ready';
  return <section className="everyday-comparison" data-measurements={Boolean(p.measurements)} data-inline-choices={inlineChoices} data-place-comparison={placeComparison}
    data-measured-preference={measuredPreference||undefined} data-place-proposal={placeAction||undefined} aria-label={data.title??'Comparison'}>
    <header className="everyday-heading">{data.title&&data.title!==outer?<h3>{data.title}</h3>:!linkedPlace&&<span/>}<label className="everyday-difference-toggle"><input type="checkbox" checked={differencesOnly} onChange={event=>filter(event.target.checked)}/>Hide matching values</label></header>
    {!inlineChoices&&<div className="everyday-option-grid" role="radiogroup" aria-label="Options">{options.map(choose)}</div>}
    {p.placeSelection?<TableScroll label="Place comparison columns">{comparisonTable}</TableScroll>:comparisonTable}
    {!criteria.length&&<p className="everyday-empty"><Minus size={13}/>The supplied values are the same for every option.</p>}
    {p.placeSelection&&!selected&&<p className="everyday-place-notice" role="status">Select a place with comparison evidence.</p>}
    {p.actionId&&<footer className="everyday-comparison-footer">{measuredPreference?<>
      <div className="everyday-preference-context">
        <Source text={data.source}/>
        {(pendingPreference||selected)&&<span id={choiceDescriptionId} className={showPendingPreference?'everyday-preference-target':undefined} hidden={!showPendingPreference}>
          {pendingPreference?<><span className="sr-only">Plan being saved </span><strong>{pendingPreference.label}</strong></>:<>Selected plan {selected?.label}</>}
        </span>}
      </div>
      <button type="button" className="primary everyday-measured-action" aria-disabled={!selected||preferencePhase!=='ready'||undefined}
        aria-busy={action.busy||undefined} aria-label={preferenceLabels[preferencePhase]} aria-describedby={pendingPreference||selected?choiceDescriptionId:undefined}
        data-phase={preferencePhase} onClick={()=>void submit()}>
        {Object.entries(preferenceLabels).map(([phase,label])=><span key={phase} ref={phase==='sent'?preferenceNotice:undefined} data-active={phase===preferencePhase||undefined} aria-hidden="true">{label}</span>)}
      </button>
    </>:<>
      {!placeAction&&inlineChoices&&selected&&<p aria-live="polite">
        {!linkedPlace&&<span>{p.placeSelection?'Selected place':'Selected plan'}</span>}
        <strong>{placeLabel}</strong>
        {showReceipt&&<span ref={receipt} className="everyday-preference-receipt"><Check size={13} aria-hidden="true"/>{p.placeSelection?'Place proposed':'Preference submitted'}</span>}
      </p>}
      {placeAction? <>
        {pendingPlace&&<p className="everyday-place-target"><strong>{pendingPlace.label}</strong></p>}
        <button type="button" className="primary everyday-place-action" data-phase={placePhase}
          aria-disabled={!selected||action.busy||proposed||undefined} aria-busy={action.busy||undefined}
          aria-label={placeLabels[placePhase]} aria-describedby={placeLabel?choiceDescriptionId:undefined} onClick={()=>void submit()}>
          <span aria-hidden="true">{Object.entries(placeLabels).map(([phase,label])=>
            <span key={phase} ref={phase==='sent'?receipt:undefined} data-active={phase===placePhase||undefined}>
              {label}{phase==='sent'?<Check size={13}/>:<ArrowUpRight size={13}/>}
            </span>,
          )}</span>
        </button>
        {placeLabel&&<span id={choiceDescriptionId} hidden>{pendingPlace?`Proposing ${pendingPlace.label}`:`Selected place ${placeLabel}`}</span>}
        <span className="sr-only" role="status">{placePhase==='sent'?placeLabels.sent:''}</span>
      </>:<button type="button" className="primary" disabled={!selected||action.busy||proposed} onClick={()=>void submit()}>{action.busy?'Submitting…':p.actionLabel??(selected?`Continue with ${selected.label}`:'Propose place')}<ArrowUpRight size={13}/></button>}
    </>}</footer>}
    {measuredPreference&&<span className="sr-only" role="status">{preferenceAccepted?'Preference submitted':''}</span>}
    {(selectionError||action.error)&&<p className="error-text" role="status">{selectionError||action.error}</p>}{!measuredPreference&&<Source text={data.source}/>}
    {p.measurements&&(embeddedMeasurements?<div className="everyday-measurements">
      <button type="button" className="everyday-measurements-toggle" aria-expanded={measurementsOpen} aria-controls={measurementsId}
        onClick={()=>{setObserved(true);setMeasurementsOpen(open=>!open);}}><ChevronRight size={13} aria-hidden="true"/>Measurements</button>
      <MotionRegion open={measurementsOpen} id={measurementsId} className="everyday-measurements-region">
        {observed&&<StatsView {...p.measurements} compact measurementReadings/>}
      </MotionRegion>
    </div>:<details className="everyday-measurements" onToggle={event=>{if(event.currentTarget.open)setObserved(true);}}>
      <summary>Measurements</summary>{observed&&<StatsView {...p.measurements} compact/>}
    </details>)}
  </section>;
}
export const EVERYDAY_REGISTRY:ComponentRegistry={Stats,Comparison,CredentialEntry:({element:{props}})=><CredentialEntry {...props as CredentialEntryProps}/>};
