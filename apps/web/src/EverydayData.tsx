import {useContext,useLayoutEffect,useMemo,useRef,useState,type KeyboardEvent,type ReactNode} from 'react';
import {useStateStore,type ComponentRegistry,type ComponentRenderProps} from '@json-render/react';
import {ArrowUpRight,Check,Minus} from 'lucide-react';
import {EVERYDAY_SCHEMAS,EVERYDAY_DATA_SCHEMAS,boundedEverydayData} from '../../../packages/ui-catalog/everyday';
import {ArtifactTitle,inputPath,statePath,useTaskAction} from './task-context';
import {animateTask} from './task-motion';
import {useTableOverflow} from './use-table-overflow';
import './everyday-data.css';

function TableScroll({label, children}: {label:string; children:ReactNode}) {
  const ref=useRef<HTMLDivElement>(null), overflowing=useTableOverflow(ref);
  return <div ref={ref} className="everyday-comparison-scroll" role={overflowing?'region':undefined} tabIndex={overflowing?0:undefined} aria-label={overflowing?label:undefined}>{children}</div>;
}
const numberFormat=new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
const number=(value:number)=>numberFormat.format(value);
type ComparisonState={selectedId:string;differencesOnly:boolean};
const comparisonValue=(value:string|number|boolean|null|undefined)=>value==null?'Unavailable':typeof value==='boolean'?(value?'Yes':'No'):typeof value==='number'?number(value):value;
export function Comparison({element:{props}}:ComponentRenderProps){
  const p=EVERYDAY_SCHEMAS.Comparison.parse(props),store=useStateStore(),outer=useContext(ArtifactTitle),action=useTaskAction(),raw=store.get(inputPath(p.dataBinding));
  const parsed=useMemo(()=>boundedEverydayData('Comparison',raw)?EVERYDAY_DATA_SCHEMAS.Comparison.safeParse(raw):null,[raw]),options=parsed?.success?parsed.data.options:[];
  const saved=store.get(statePath(p.stateKey)),record=saved&&typeof saved==='object'?saved as Partial<ComparisonState>:{selectedId:typeof saved==='string'?saved:undefined};
  const selected=options.find(option=>option.id===record.selectedId)??options[0],differencesOnly=record.differencesOnly===true;
  const section=useRef<HTMLElement>(null),cellAnimations=useRef<Animation[]>([]);
  const previousValues=useRef(new Map<string,unknown>()),initializedValues=useRef(false);
  const [receipt,setReceipt]=useState<{optionId:string;generation:number}|undefined>(undefined),intent=useRef(0),selectedRef=useRef(selected?.id);
  const labelRef=useRef<HTMLSpanElement>(null);
  useLayoutEffect(()=>{
    const root=section.current;if(!root||!parsed?.success)return;
    const next=new Map<string,unknown>(),changed:{optionId:string;criterionId:string}[]=[];
    for(const option of options)for(const criterion of parsed.data.criteria){
      const key=option.id+' '+criterion.id,value=option.values[criterion.id]??null;
      next.set(key,value);
      if(initializedValues.current&&!Object.is(previousValues.current.get(key),value)&&previousValues.current.has(key))changed.push({optionId:option.id,criterionId:criterion.id});
    }
    previousValues.current=next;initializedValues.current=true;
    if(!changed.length)return;
    for(const target of changed){
      const cell=root.querySelector<HTMLElement>(`[role=cell][data-column="${CSS.escape(target.optionId)}"][data-criterion="${CSS.escape(target.criterionId)}"]`);
      if(!cell)continue;
      const animation=animateTask(cell,[{opacity:.45},{opacity:1}],140);
      if(animation){cellAnimations.current.push(animation);const drop=()=>{const index=cellAnimations.current.indexOf(animation);if(index>=0)cellAnimations.current.splice(index,1);};animation.addEventListener('finish',drop,{once:true});animation.addEventListener('cancel',drop,{once:true});}
    }
  });
  useLayoutEffect(()=>()=>{for(const animation of cellAnimations.current)animation.cancel();cellAnimations.current=[];},[]);
  useLayoutEffect(()=>{
    intent.current++;selectedRef.current=selected?.id;setReceipt(undefined);
  },[selected?.id]);
  useLayoutEffect(()=>{const node=labelRef.current;if(node&&receipt)animateTask(node,[{opacity:.8},{opacity:1}],120);},[receipt]);
  if(!parsed?.success||!selected)return <p className="everyday-unavailable" role="status">Comparison data is unavailable from the connected source.</p>;
  const criteria=parsed.data.criteria.filter(criterion=>!differencesOnly||options.some(option=>!Object.is(option.values[criterion.id]??null,options[0].values[criterion.id]??null)));
  const save=(patch:Partial<ComparisonState>)=>store.set(statePath(p.stateKey),{selectedId:selected.id,differencesOnly,...patch});
  const choose=(id:string)=>{if(id!==selected.id)save({selectedId:id});};
  const submit=async()=>{
    const generation=++intent.current,optionId=selected.id;
    setReceipt(undefined);
    const ok=await action.run(p.actionId!,{optionId,label:selected.label});
    if(ok&&intent.current===generation&&selectedRef.current===optionId)setReceipt({optionId,generation});
  };
  const busyLabel=action.busy?'Submitting…':receipt?'Preference submitted':p.actionLabel??`Continue with ${selected.label}`;
  const keyboard=(event:KeyboardEvent<HTMLButtonElement>,index:number)=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?options.length-1:(index+(event.key==='ArrowRight'?1:-1)+options.length)%options.length;choose(options[next].id);(event.currentTarget.parentElement?.children[next] as HTMLButtonElement|undefined)?.focus();};
  return <section ref={section} className="everyday-comparison" aria-label={parsed.data.title??'Comparison'}>
    <header className="everyday-heading">{parsed.data.title&&parsed.data.title!==outer?<h3>{parsed.data.title}</h3>:<span/>}<label className="everyday-difference-toggle"><input type="checkbox" checked={differencesOnly} onChange={event=>save({differencesOnly:event.target.checked})}/>Differences only</label></header>
    <div className="everyday-option-grid" role="radiogroup" aria-label="Options">{options.map((option,index)=><button key={option.id} type="button" role="radio" aria-checked={option.id===selected.id} tabIndex={option.id===selected.id?0:-1} className="everyday-option-card" data-selected={option.id===selected.id} onClick={()=>choose(option.id)} onKeyDown={event=>keyboard(event,index)}><span className="everyday-option-selector" aria-hidden="true">{option.id===selected.id&&<Check size={10}/>}</span><span className="everyday-option-text"><strong>{option.label}</strong>{option.summary&&<small>{option.summary}</small>}</span></button>)}</div>
    <TableScroll label="Comparison details"><div className="everyday-diff" role="table" aria-label="Compare options" style={{gridTemplateColumns:`minmax(110px,auto) repeat(${options.length},minmax(11rem,1fr))`}}><div className="everyday-diff-row is-head" role="row"><span role="columnheader"/><>{options.map(option=><span key={option.id} role="columnheader" data-column={option.id} className={option.id===selected.id?'is-selected':''}>{option.label}</span>)}</></div>{criteria.map(criterion=><div className="everyday-diff-row" role="row" key={criterion.id}><span role="rowheader" className="everyday-diff-label">{criterion.label}{criterion.unit&&<small>{criterion.unit}</small>}</span>{options.map(option=><span key={option.id} role="cell" data-column={option.id} data-criterion={criterion.id} className={`${option.id===selected.id?'is-selected ':''}${option.values[criterion.id]==null?'is-unavailable':''} ${typeof option.values[criterion.id]==='number'?'number':''}`}>{comparisonValue(option.values[criterion.id])}</span>)}</div>)}</div></TableScroll>
    {!criteria.length&&<p className="everyday-empty"><Minus size={13}/>The supplied values are the same for every option.</p>}
    {p.actionId&&<footer className="everyday-comparison-footer"><button type="button" className="primary" disabled={action.busy} onClick={()=>void submit()}><span className="everyday-action-labels"><span aria-hidden="true">{p.actionLabel??`Continue with ${selected.label}`}</span><span aria-hidden="true">Submitting…</span><span aria-hidden="true">Preference submitted</span><span ref={labelRef} className="everyday-action-current">{busyLabel}</span></span><ArrowUpRight size={13}/></button>{receipt&&<span role="status" className="sr-only">Preference submitted</span>}</footer>}
    {action.error&&<p className="error-text" role="status">{action.error}</p>}</section>;
}
export const EVERYDAY_REGISTRY:ComponentRegistry={Comparison};
