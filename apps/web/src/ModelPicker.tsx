import {useEffect,useId,useMemo,useRef,useState,useImperativeHandle,type Ref,type KeyboardEvent} from 'react';
import {Popover} from '../../../packages/ui-shell/Popover';
import {isComposing} from '../../../packages/ui-shell/list-navigation';
import {workareaBoundary} from './popover-boundary';
import {Bot,Check,ChevronDown,CircleAlert,LayoutGrid,Search,SearchX,Star} from 'lucide-react';
import type {ModelInfo} from '../../../packages/contracts';
import type {ModelSource} from './project-model-defaults';
import {SUBSCRIPTION_CONNECTIONS} from '../../../packages/contracts/connections';
import {useDesktop} from './desktop-context';
import './model-picker.css';

export interface ModelPickerHandle {open():void}
export interface ModelPickerProps {
 ref?:Ref<ModelPickerHandle>;
 models:ModelInfo[];modelId:string;onChange:(id:string)=>void;disabled?:boolean;
 thinkingLevel?:string;onThinkingChange?:(level:string)=>void;
 /** New-task binding note; selecting a profile never rebinds an existing thread. */
 scopeHint?:string;onNewTask?:(modelId:string)=>void;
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
type ModelFilter={kind:'all'|'favorites'}|{kind:'provider';provider:string};

export function ModelPicker({ref,models,modelId,onChange,disabled=false,thinkingLevel='',onThinkingChange,scopeHint,onNewTask,source,projectColor,projectName,heldReason,onOpenSettings}:ModelPickerProps){
 const desktop=useDesktop();
 const id=useId(),trigger=useRef<HTMLButtonElement>(null),popover=useRef<HTMLDivElement>(null),search=useRef<HTMLInputElement>(null),efforts=useRef<HTMLDivElement>(null);
 const [open,setOpen]=useState(false),[present,setPresent]=useState(false),[query,setQuery]=useState(''),[activeId,setActiveId]=useState(modelId);
 const [keyboard,setKeyboard]=useState(false),[filter,setFilter]=useState<ModelFilter>({kind:'all'}),[favorites,setFavorites]=useState(readFavorites);
 const selected=models.find(model=>model.id===modelId),locked=disabled||(!models.length&&!modelId),combined=Boolean(onThinkingChange),unavailable=Boolean(modelId)&&!models.some(model=>model.id===modelId);
 const levels=[...new Set(selected?.thinkingLevels?.filter(level=>typeof level==='string'&&level.length>0)??[])];
 const selectedEffort=levels.includes(thinkingLevel)?thinkingLevel:'';
 const providers=[...new Set(models.map(model=>model.provider))];
 const filtered=useMemo(()=>{
  const tokens=query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return models.filter(model=>tokens.every(token=>(model.name+' '+model.id+' '+providerLabel(model.provider)).toLowerCase().includes(token)));
 },[models,query]);
 const favoriteCount=filtered.filter(model=>favorites.includes(model.id)).length;
 const groups=useMemo(()=>{
  const scoped=filter.kind==='provider'?filtered.filter(model=>model.provider===filter.provider):filter.kind==='favorites'?filtered.filter(model=>favorites.includes(model.id)):filtered;
  const result=new Map<string,ModelInfo[]>();
  for(const model of scoped){const group=result.get(model.provider)??[];group.push(model);result.set(model.provider,group);}
  return [...result.entries()];
 },[filtered,filter,favorites]);
 const visible=groups.flatMap(([,group])=>group),active=visible.find(model=>model.id===activeId)??visible[0];
 const optionId=(model:ModelInfo)=>id+'-option-'+models.indexOf(model);
 const name=source==='project-unavailable'?'Choose a model':selected?.name??(modelId||'Select model'),caption=combined&&selectedEffort?effortLabel(selectedEffort):'';
 function close(restoreFocus=false){setOpen(false);if(restoreFocus)trigger.current?.focus();}
 function show(){if(locked)return;setQuery('');setActiveId(modelId);setKeyboard(false);setFilter({kind:'all'});setPresent(true);setOpen(true);}
 useImperativeHandle(ref,()=>({open:show}));
 const emptyModels=!models.length,missingSelection=emptyModels&&!modelId,label=emptyModels?(modelId||'No model'):name;
 const triggerTitle=missingSelection?'No model connected. Open Settings › Models to connect one':heldReason&&disabled?`Model selection is locked: thread is ${heldReason}`:disabled?'Wait for the active run to finish to change models':source==='project'?'Project default for '+(projectName??'project'):name+(caption?' · '+caption:'');
 const triggerLabel=unavailable?'Model, '+modelId+', unavailable':missingSelection||heldReason&&disabled?triggerTitle:'Model';
 function choose(model:ModelInfo){if(locked)return;onChange(model.id);if(!combined)close(true);}
 function chooseEffort(level:string){if(locked||!onThinkingChange||level===thinkingLevel||(level!==''&&!levels.includes(level)))return;onThinkingChange(level);}
 function applyFilter(next:ModelFilter){setFilter(next);setActiveId(modelId);setKeyboard(false);}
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
  if(event.key==='ArrowDown')next=options[(index+1)%options.length];
  else if(event.key==='ArrowUp')next=options[(index-1+options.length)%options.length];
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
  const focusable=visibleFocusable(root),rail=focusable.filter(element=>element.closest('.model-picker-rail'));
  const rest=focusable.filter(element=>!element.closest('.model-picker-rail')&&element!==input&&(element.classList.contains('model-picker-favorite')||element.classList.contains('model-picker-new-task')||element.classList.contains('model-picker-effort')||element.classList.contains('model-picker-settings')||element.classList.contains('quiet')));
  return emptyModels?[input,...rest]:[input,...rail,...rest];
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
   {unavailable?<CircleAlert className="model-picker-trigger-icon" size={16} strokeWidth={2} aria-hidden="true"/>:<Bot className="model-picker-trigger-icon" size={16} aria-hidden="true"/>}{source==='project'&&<span className="model-picker-project-dot" style={{background:projectColor}} aria-hidden="true"/>}<span className="model-picker-trigger-name" title={unavailable?modelId:undefined}>{label}</span>{caption&&<span className="model-picker-trigger-effort">{caption}</span>}<ChevronDown size={12} data-open={open}/>

  </button>
  <Popover anchor={trigger} contentRef={popover} initialFocus={search} open={open&&!locked} present={present}
   getBoundary={()=>workareaBoundary(trigger.current)}
   onReady={()=>{popover.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'});}}
   width={combined?720:560} height={440}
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
   <div className="model-picker-rail" role="group" aria-label="Model filters">
    <button type="button" className="model-picker-rail-item" aria-pressed={filter.kind==='all'} aria-label={'All models, '+filtered.length+(filtered.length===1?' model':' models')} onClick={()=>applyFilter({kind:'all'})}><LayoutGrid size={15} aria-hidden="true"/><span className="model-picker-rail-label">All models</span><small aria-hidden="true">{filtered.length}</small></button>
    <button type="button" className="model-picker-rail-item" aria-pressed={filter.kind==='favorites'} aria-label={'Favorites, '+favoriteCount+(favoriteCount===1?' model':' models')} onClick={()=>applyFilter({kind:'favorites'})}><Star size={15} aria-hidden="true"/><span className="model-picker-rail-label">Favorites</span><small aria-hidden="true">{favoriteCount}</small></button>
    <div className="model-picker-rail-sep" aria-hidden="true"/>
    {providers.map(provider=>{const count=filtered.filter(model=>model.provider===provider).length;return <button type="button" key={provider} className="model-picker-rail-item" data-empty={query.trim()&&count===0?true:undefined} aria-pressed={filter.kind==='provider'&&filter.provider===provider} aria-label={providerLabel(provider)+', '+count+(count===1?' model':' models')} onClick={()=>applyFilter({kind:'provider',provider})}><span className="model-picker-rail-mark" aria-hidden="true">{providerLabel(provider).charAt(0)}</span><span className="model-picker-rail-label">{providerLabel(provider)}</span><small aria-hidden="true">{count}</small></button>;})}
   </div>
   <div className="model-picker-main">
    <div className="model-picker-search"><Search size={16} aria-hidden="true"/><input ref={search} type="search" aria-label="Search models" placeholder="Search models…" value={query} autoComplete="off" spellCheck={false} aria-autocomplete="list" aria-controls={id+'-list'} aria-activedescendant={active?optionId(active):undefined} onChange={event=>{setQuery(event.target.value);setActiveId(modelId);setKeyboard(false);}} onKeyDown={navigate}/><kbd aria-hidden="true">Esc</kbd></div>
    <div id={id+'-list'} role={emptyModels?undefined:'listbox'} aria-label="Available models" tabIndex={-1} className="model-picker-list">
     {emptyModels&&<div className="model-picker-unavailable"><h3>No models available</h3><p>Connect the original account to use this conversation.</p>{onOpenSettings&&<button type="button" className="secondary model-picker-settings" onClick={()=>{close();onOpenSettings();}}>Open model settings</button>}</div>}
     {!emptyModels&&groups.length===0&&<div className="model-picker-empty" aria-live="polite"><SearchX size={16} aria-hidden="true"/><h3>No matching models</h3>{query.trim()?<>
      <p>No models match “{query.trim()}”.</p>
      <button type="button" className="quiet" onClick={()=>{setQuery('');setActiveId(modelId);search.current?.focus();}}>Clear search</button>
     </>:<>
      <p>{filter.kind==='favorites'?'Star a model to pin it here.':filter.kind==='provider'?`No ${providerLabel(filter.provider)} models are enabled.`:''}</p>
      <button type="button" className="quiet" onClick={()=>applyFilter({kind:'all'})}>Show all models</button>
     </>}</div>}
     {groups.map(([value,group])=><div role="group" aria-label={providerLabel(value)} className="model-picker-group" key={value}><div className="model-picker-provider" aria-hidden="true">{providerLabel(value)}</div>{group.map(model=>{
      const shortcut=visible.indexOf(model),favorite=favorites.includes(model.id);
      return <div className="model-picker-row" key={model.id}>
       <div id={optionId(model)} role="option" aria-label={model.name} aria-describedby={optionId(model)+'-identity'} aria-selected={model.id===modelId} data-active={keyboard&&model.id===active?.id} className="model-picker-option" onPointerMove={()=>{setActiveId(model.id);setKeyboard(false);}} onMouseDown={event=>event.preventDefault()} onClick={()=>choose(model)}><Bot size={17} aria-hidden="true"/><span><span>{model.name}</span><small id={optionId(model)+'-identity'}>{model.id}</small></span>{desktop&&shortcut>=0&&shortcut<9&&<kbd aria-hidden="true">Ctrl {shortcut+1}</kbd>}{model.id===modelId&&<Check className="model-picker-check" size={16} aria-hidden="true"/>}</div>
       <button type="button" className="model-picker-favorite" aria-pressed={favorite} aria-label={(favorite?'Remove ':'Add ')+model.id+(favorite?' from favorites':' to favorites')} tabIndex={model.id===active?.id?0:-1} onClick={event=>{event.stopPropagation();toggleFavorite(model);}}><Star size={14} aria-hidden="true" fill={favorite?'currentColor':'none'}/></button>
      </div>;
     })}</div>)}
    </div>
    {!emptyModels&&scopeHint&&<p className="model-picker-scope" role="note">{scopeHint}</p>}
    {!emptyModels&&onNewTask&&<button type="button" className="model-picker-new-task" disabled={!modelId} onClick={()=>{onNewTask(modelId);close();}}>Start new task with {name}</button>}
   </div>
   {combined&&!emptyModels&&<div className="model-picker-reasoning" role="group" aria-label="Reasoning">
    <div className="model-picker-reasoning-head"><span>Reasoning</span><small>{selected?.name??(modelId||'Select model')}</small></div>
    {levels.length?
     <div ref={efforts} role="radiogroup" aria-label="Reasoning effort" className="model-picker-efforts" onKeyDown={effortNavigate}>
      {['',...levels].map(level=><button type="button" key={level||'default'} role="radio" aria-checked={level===selectedEffort} data-effort={level} tabIndex={level===selectedEffort?0:-1} className="model-picker-effort" onClick={()=>chooseEffort(level)}><span className="model-picker-effort-dot" aria-hidden="true"/>{level?effortLabel(level):'Default'}</button>)}
     </div>
     :<p className="model-picker-no-effort">No reasoning settings</p>}
   </div>}
   </div>
  </Popover>
 </>;
}
