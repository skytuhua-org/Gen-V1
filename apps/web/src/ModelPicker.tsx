import {useEffect,useId,useMemo,useRef,useState,useImperativeHandle,type Ref,type KeyboardEvent} from 'react';
import {Popover} from '../../../packages/ui-shell/Popover';
import {isComposing} from '../../../packages/ui-shell/list-navigation';
import {workareaBoundary} from './popover-boundary';
import {Check,ChevronDown,CircleAlert,Search,SearchX,Star} from 'lucide-react';
import type {ModelInfo} from '../../../packages/contracts';
import type {ConnectionAccount} from '../../../packages/contracts/accounts';
import {splitModelKey} from './model-key';
import type {ModelSource} from './project-model-defaults';
import {SUBSCRIPTION_CONNECTIONS} from '../../../packages/contracts/connections';
import {useDesktop} from './desktop-context';
import './model-picker.css';

export interface ModelPickerHandle {open():void}
export interface ModelPickerProps {
 ref?:Ref<ModelPickerHandle>;
 /** Entries are keyed by model and account (see model-key.ts). */
 models:ModelInfo[];modelId:string;onChange:(id:string)=>void;disabled?:boolean;
 accounts?:readonly Pick<ConnectionAccount,'id'|'label'>[];
 thinkingLevel?:string;onThinkingChange?:(level:string)=>void;
  /** Resolved model provenance (issue #1481): `project` shows the color dot, `project-unavailable` asks for a pick. */
 source?:ModelSource;projectColor?:string;projectName?:string;
 /** Why the picker is locked while the thread is held (read-only/archived/detached/pending/closing). */
 heldReason?:string;
 /** Opens model settings from the empty-catalog recovery state. */
 onOpenSettings?:()=>void;
}
const providerDisplayName=(provider:string)=>provider.trim().split(/[-_\s]+/).filter(Boolean).map(word=>word.charAt(0).toUpperCase()+word.slice(1)).join(' ');
const providerLabel=(provider:string)=>SUBSCRIPTION_CONNECTIONS.find(connection=>connection.id===provider)?.label||providerDisplayName(provider);
const effortLabel=(value:string)=>value==='xhigh'?'Extra high':value.replaceAll('_',' ').replaceAll('-',' ').replace(/\b\w/g,letter=>letter.toUpperCase());
import { storageKeys, readJson, writeJson } from './local-store';
/* keep in sync with --ui-motion-popup-exit */
const POPUP_EXIT_MS=140;
function readFavorites():string[]{
 {const value=readJson<unknown>(storageKeys.modelFavoritesV1,[]);return Array.isArray(value)?value.filter((id):id is string=>typeof id==='string'):[];}
}

export function ModelPicker({ref,models,modelId,accounts=[],onChange,disabled=false,thinkingLevel='',onThinkingChange,source,projectColor,projectName,heldReason,onOpenSettings}:ModelPickerProps){
 const desktop=useDesktop();
 const id=useId(),trigger=useRef<HTMLButtonElement>(null),popover=useRef<HTMLDivElement>(null),search=useRef<HTMLInputElement>(null),efforts=useRef<HTMLDivElement>(null);
 const [open,setOpen]=useState(false),[present,setPresent]=useState(false),[query,setQuery]=useState(''),[activeId,setActiveId]=useState(modelId);
 const [keyboard,setKeyboard]=useState(false),[favorites,setFavorites]=useState(readFavorites);
 const selected=models.find(model=>model.id===modelId),locked=disabled||(!models.length&&!modelId),combined=Boolean(onThinkingChange),unavailable=Boolean(modelId)&&!models.some(model=>model.id===modelId);
 const levels=[...new Set(selected?.thinkingLevels?.filter(level=>typeof level==='string'&&level.length>0)??[])];
 const selectedEffort=levels.includes(thinkingLevel)?thinkingLevel:'';
 // A provider with several accounts gets one group per account, named after it.
 const accountName=(accountId:string|null|undefined)=>accountId?accounts.find(account=>account.id===accountId)?.label??'Other account':'Main';
 const groupLabel=(model:ModelInfo)=>providerLabel(model.provider)+(model.accountId||models.some(other=>other.provider===model.provider&&other.accountId)?' · '+accountName(model.accountId):'');
 const filtered=useMemo(()=>{
  const tokens=query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  // One provider's accounts stay next to each other, in the order the providers came.
  const providers=[...new Set(models.map(model=>model.provider))];
  return [...models].sort((left,right)=>providers.indexOf(left.provider)-providers.indexOf(right.provider)).filter(model=>tokens.every(token=>(model.name+' '+model.id+' '+groupLabel(model)).toLowerCase().includes(token)));
 },[models,accounts,query]);
 // Starred models lead in their own group; the rest stay under their provider.
 const groups=useMemo(()=>{
  const starred=filtered.filter(model=>favorites.includes(model.id)),result=new Map<string,ModelInfo[]>();
  for(const model of filtered){if(starred.includes(model))continue;const label=groupLabel(model),group=result.get(label)??[];group.push(model);result.set(label,group);}
  return [...(starred.length?[['Favorites',starred] as const]:[]),...result.entries()];
 },[filtered,favorites]);
 const visible=groups.flatMap(([,group])=>group),active=visible.find(model=>model.id===activeId)??visible[0];
 const optionId=(model:ModelInfo)=>id+'-option-'+models.indexOf(model);
 const chosen=splitModelKey(modelId),account=chosen.accountId?accountName(chosen.accountId):'';
 const name=source==='project-unavailable'?'Choose a model':selected?.name??(chosen.modelId||'Select model'),caption=combined&&selectedEffort?effortLabel(selectedEffort):'';
 function close(restoreFocus=false){setOpen(false);if(restoreFocus)trigger.current?.focus();}
 function show(){if(locked)return;setQuery('');setActiveId(modelId);setKeyboard(false);setPresent(true);setOpen(true);}
 useImperativeHandle(ref,()=>({open:show}));
 const emptyModels=!models.length,missingSelection=emptyModels&&!modelId,label=emptyModels?(chosen.modelId||'No model'):name;
 const triggerTitle=missingSelection?'No model connected. Open Settings › Models to connect one':heldReason&&disabled?`Model selection is locked: thread is ${heldReason}`:disabled?'Wait for the active run to finish to change models':source==='project'?'Project default for '+(projectName??'project'):[name,account,caption].filter(Boolean).join(' · ');
 const triggerLabel=unavailable?'Model, '+chosen.modelId+', unavailable':missingSelection||heldReason&&disabled?triggerTitle:'Model';
 function choose(model:ModelInfo){if(locked)return;onChange(model.id);if(!combined)close(true);}
 function chooseEffort(level:string){if(locked||!onThinkingChange||level===thinkingLevel||(level!==''&&!levels.includes(level)))return;onThinkingChange(level);}
 function toggleFavorite(model:ModelInfo){
  const next=favorites.includes(model.id)?favorites.filter(value=>value!==model.id):[...favorites,model.id];
  setFavorites(next);
  writeJson(storageKeys.modelFavoritesV1,next);/* Favorites still work for this session without storage. */
 }
 function navigate(event:KeyboardEvent<HTMLInputElement>){
  if(isComposing(event)){if(event.key==='Escape')event.preventDefault();return;}
  if(event.altKey||event.ctrlKey||event.metaKey)return;
  if(event.key==='Escape'&&!event.shiftKey){event.preventDefault();event.stopPropagation();close(true);return;}
  // Tab is handled at the popover boundary so non-combined mode keeps the composite controls reachable.
  if(event.key==='Enter'){event.preventDefault();if(active)choose(active);return;}
  if(!['ArrowDown','ArrowUp','Home','End','PageUp','PageDown'].includes(event.key))return;
  // Home/End stay caret and selection keys mid-text; they navigate the list only when a collapsed caret is already at that edge.
  const caret=(key:'Home'|'End')=>!event.shiftKey&&event.currentTarget.selectionStart===event.currentTarget.selectionEnd&&event.currentTarget.selectionStart===(key==='Home'?0:event.currentTarget.value.length);
  if((event.key==='Home'||event.key==='End')&&!caret(event.key))return;
  event.preventDefault();const index=visible.findIndex(model=>model.id===active?.id),count=visible.length;if(!count)return;
  const next=event.key==='ArrowDown'?(index+1)%count:event.key==='ArrowUp'?(index-1+count)%count:event.key==='Home'?0:event.key==='End'?count-1:event.key==='PageUp'?Math.max(0,index-10):Math.min(count-1,index+10);
  setActiveId(visible[next].id);setKeyboard(true);
 }
 function effortNavigate(event:KeyboardEvent<HTMLDivElement>){
  if(isComposing(event)||event.altKey||event.ctrlKey||event.metaKey)return;
  const options=['',...levels],index=options.indexOf(selectedEffort);let next:string|undefined;
  if(event.key==='ArrowDown'||event.key==='ArrowRight')next=options[(index+1)%options.length];
  else if(event.key==='ArrowUp'||event.key==='ArrowLeft')next=options[(index-1+options.length)%options.length];
  else if(event.key==='Home')next=options[0];
  else if(event.key==='End')next=options[options.length-1];
  else return;
  event.preventDefault();chooseEffort(next);
  efforts.current?.querySelector<HTMLElement>(`[data-effort="${CSS.escape(next)}"]`)?.focus();
 }
 function visibleFocusable(root:ParentNode):HTMLElement[]{
  return [...root.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href],[tabindex]')].filter(element=>element.tabIndex>=0&&element.getClientRects().length>0&&!element.closest('[inert]'));
 }
 function pickerTabOrder():HTMLElement[]{
  const root=popover.current,input=search.current;if(!root||!input)return[];
  const rest=visibleFocusable(root).filter(element=>element!==input&&(element.classList.contains('model-picker-favorite')||element.classList.contains('model-picker-effort')||element.classList.contains('model-picker-settings')||element.classList.contains('quiet')));
  return [input,...rest];
 }
 function focusAfterTrigger(){
  const anchor=trigger.current,document=anchor?.ownerDocument;if(!anchor||!document)return;
  const next=visibleFocusable(document).filter(element=>element!==anchor&&!popover.current?.contains(element)&&(anchor.compareDocumentPosition(element)&Node.DOCUMENT_POSITION_FOLLOWING)!==0)[0];
  (next??anchor).focus();
 }
 useEffect(()=>{if(open||!present)return;const timeout=window.setTimeout(()=>setPresent(false),POPUP_EXIT_MS);return()=>window.clearTimeout(timeout);},[open,present]);
 useEffect(()=>{if(locked)setOpen(false);},[locked]);
 const wasOpen=useRef(false);
 useEffect(()=>{const opened=open&&!wasOpen.current;wasOpen.current=open;if(!open||!active)return;
  // Defer past placement/font settle; center on open so the selected row is fully revealed even in short narrow lists.
  const frame=requestAnimationFrame(()=>requestAnimationFrame(()=>{popover.current?.ownerDocument.getElementById(optionId(active))?.scrollIntoView({block:opened?'center':'nearest'});}));
  return()=>cancelAnimationFrame(frame);},[open,active?.id]);
 return <>
  <button ref={trigger} type="button" role="combobox" aria-label={triggerLabel} aria-expanded={open&&!locked} aria-haspopup={combined?'dialog':'listbox'} aria-controls={open?(combined?id+'-picker':id+'-list'):undefined} aria-disabled={locked||undefined} data-locked={locked||undefined} data-unavailable={unavailable||undefined} className="composer-tool model-picker-trigger" title={triggerTitle} onClick={()=>{if(locked)return;open?close(true):show()}} onKeyDown={event=>{if(isComposing(event)||event.altKey||event.ctrlKey||event.metaKey)return;if(['ArrowDown','ArrowUp','Enter',' '].includes(event.key)){event.preventDefault();if(open)search.current?.focus();else show();}}}>
   {unavailable&&<CircleAlert className="model-picker-trigger-icon" size={14} strokeWidth={2} aria-hidden="true"/>}{source==='project'&&<span className="model-picker-project-dot" style={{background:projectColor}} aria-hidden="true"/>}<span className="model-picker-trigger-name" title={unavailable?chosen.modelId:undefined}>{label}</span>{account&&<span className="model-picker-trigger-effort">{account}</span>}{caption&&<span className="model-picker-trigger-effort">{caption}</span>}<ChevronDown size={12} data-open={open}/>

  </button>
  <Popover anchor={trigger} contentRef={popover} initialFocus={search} open={open&&!locked} present={present}
   getBoundary={()=>workareaBoundary(trigger.current)}
   onReady={()=>{popover.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'});}}
   width={300} height={360} contentSized
   onDismiss={()=>close()}
   id={id+'-picker'} role={combined?'dialog':undefined} aria-label={combined?'Model and reasoning':undefined}
   className="model-picker-popover" onKeyDown={event=>{
    if(event.key==='Escape'&&isComposing(event)){event.preventDefault();return;}
    if(event.key==='Tab'&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!isComposing(event)){
     const order=pickerTabOrder(),index=order.indexOf(event.target as HTMLElement);
     if(index>=0){
      event.preventDefault();
      if(event.shiftKey){if(index===0)close(true);else order[index-1]?.focus();}
      else if(index===order.length-1){close(false);focusAfterTrigger();}
      else order[index+1]?.focus();
      return;
     }
    }
    if(desktop&&(event.ctrlKey||event.metaKey)&&!event.altKey&&!isComposing(event)&&/^[1-9]$/.test(event.key)){
     const model=visible[Number(event.key)-1];
     if(model){event.preventDefault();choose(model);}
    }
   }}>
   <div className="model-picker-grid" data-combined={combined&&!emptyModels}>
   <div className="model-picker-main">
    <div className="model-picker-search"><Search size={16} aria-hidden="true"/><input ref={search} type="search" aria-label="Search models" placeholder="Search models…" value={query} autoComplete="off" spellCheck={false} aria-autocomplete="list" aria-controls={id+'-list'} aria-activedescendant={active?optionId(active):undefined} onChange={event=>{setQuery(event.target.value);setActiveId(modelId);setKeyboard(false);}} onKeyDown={navigate}/></div>
    <div id={id+'-list'} role={emptyModels?undefined:'listbox'} aria-label="Available models" tabIndex={-1} className="model-picker-list">
     {emptyModels&&<div className="model-picker-unavailable"><h3>No models available</h3><p>Sign in to a provider first.</p>{onOpenSettings&&<button type="button" className="secondary model-picker-settings" onClick={()=>{close();onOpenSettings();}}>Open accounts</button>}</div>}
     {!emptyModels&&groups.length===0&&<div className="model-picker-empty" aria-live="polite"><SearchX size={16} aria-hidden="true"/><h3>No matching models</h3>
      <p>No models match “{query.trim()}”.</p>
      <button type="button" className="quiet" onClick={()=>{setQuery('');setActiveId(modelId);search.current?.focus();}}>Clear search</button>
     </div>}
     {groups.map(([value,group])=><div role="group" aria-label={value} className="model-picker-group" key={value}><div className="model-picker-provider" aria-hidden="true">{value}</div>{group.map(model=>{
      const shortcut=visible.indexOf(model),favorite=favorites.includes(model.id);
      return <div className="model-picker-row" key={model.id}>
       <div id={optionId(model)} role="option" aria-label={model.name} aria-describedby={optionId(model)+'-identity'} aria-selected={model.id===modelId} data-active={keyboard&&model.id===active?.id} className="model-picker-option" onPointerMove={()=>{setActiveId(model.id);setKeyboard(false);}} onMouseDown={event=>event.preventDefault()} onClick={()=>choose(model)}><span><span>{model.name}</span><small id={optionId(model)+'-identity'} className={value==='Favorites'&&groupLabel(model)!==providerLabel(model.provider)||models.some(other=>other!==model&&other.name===model.name&&other.provider===model.provider&&other.accountId===model.accountId)?undefined:'sr-only'}>{value==='Favorites'?groupLabel(model):splitModelKey(model.id).modelId}</small></span>{desktop&&shortcut>=0&&shortcut<9&&<kbd aria-hidden="true">Ctrl {shortcut+1}</kbd>}{model.id===modelId&&<Check className="model-picker-check" size={16} aria-hidden="true"/>}</div>
       <button type="button" className="model-picker-favorite" aria-pressed={favorite} aria-label={(favorite?'Remove ':'Add ')+splitModelKey(model.id).modelId+(model.accountId?' ('+accountName(model.accountId)+')':'')+(favorite?' from favorites':' to favorites')} tabIndex={model.id===active?.id?0:-1} onClick={event=>{event.stopPropagation();toggleFavorite(model);}}><Star size={14} aria-hidden="true" fill={favorite?'currentColor':'none'}/></button>
      </div>;
     })}</div>)}
    </div>
   </div>
   {combined&&!emptyModels&&levels.length>0&&<div className="model-picker-reasoning" role="group" aria-label="Reasoning">
    <span className="model-picker-reasoning-head" aria-hidden="true">Reasoning</span>
    <div ref={efforts} role="radiogroup" aria-label="Reasoning effort" className="model-picker-efforts" onKeyDown={effortNavigate}>
      {['',...levels].map(level=><button type="button" key={level||'default'} role="radio" aria-checked={level===selectedEffort} data-effort={level} tabIndex={level===selectedEffort?0:-1} className="model-picker-effort" onClick={()=>chooseEffort(level)}>{level?effortLabel(level):'Default'}</button>)}
     </div>
   </div>}
   </div>
  </Popover>
 </>;
}
