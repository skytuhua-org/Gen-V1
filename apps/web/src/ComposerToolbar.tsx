import {AlertTriangle,Info,X} from 'lucide-react';
import {useEffect,useLayoutEffect,useRef,useState,type ReactNode,type Ref,type RefObject} from 'react';
import type {ModelInfo} from '../../../packages/contracts';
import type {ModelSource} from './project-model-defaults';
import {Popover,setPopoverFocusProxy} from '../../../packages/ui-shell/Popover';
import {useListNavigation} from '../../../packages/ui-shell/list-navigation';
import {ModelPicker,type ModelPickerHandle} from './ModelPicker';
import {useComposerPointerPress} from './composer-pointer-press';
import './composer-toolbar.css';
import {errorMessage} from '../../../packages/ui-shell/format-utils';
export interface ComposerToolbarProps {
 modelPickerRef?:Ref<ModelPickerHandle>;
 models:ModelInfo[];modelId:string;onModelChange:(id:string)=>void;
 thinkingLevel:string;onThinkingChange:(level:string)=>void;
 projectLabel?:string;changeSummary?:{added:number;removed:number};threadProjectId:string|null;
 onProject:()=>void|Promise<void>;onChanges:()=>void|Promise<void>;onCreatePR:()=>void|Promise<void>;
 onTranscript:(text:string)=>void;disabled?:boolean;working?:boolean;
 modelScopeHint?:string;onModelNewTask?:(modelId:string)=>void;onModelSettings?:()=>void;
 modelSource?:ModelSource;modelProjectColor?:string;modelProjectName?:string;
 separateActions?:boolean;leading?:ReactNode;runtime?:ReactNode;context?:ReactNode;trailing?:ReactNode;enhance?:ReactNode;
}
interface VoiceResult {isFinal:boolean;length:number;[index:number]:{transcript:string}}
interface VoiceEvent {resultIndex:number;results:ArrayLike<VoiceResult>}
interface VoiceRecognition {
 continuous:boolean;interimResults:boolean;lang:string;
 onresult:((event:VoiceEvent)=>void)|null;onend:(()=>void)|null;
 onerror:((event:{error?:string})=>void)|null;onstart:(()=>void)|null;
 start:()=>void;stop:()=>void;abort:()=>void;
}
type VoiceConstructor=new()=>VoiceRecognition;
function voiceConstructor():VoiceConstructor|undefined {
 const browser=window as unknown as {SpeechRecognition?:VoiceConstructor;webkitSpeechRecognition?:VoiceConstructor};
 return browser.SpeechRecognition??browser.webkitSpeechRecognition;
}
function Glyph({children}:{children:ReactNode}){return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;}
const folder=<Glyph><path d="M2.5 6.2V4.5h5l1.5 2h8.5v9h-15z"/></Glyph>;
const branch=<Glyph><circle cx="6" cy="4" r="1.7"/><circle cx="14" cy="5" r="1.7"/><circle cx="6" cy="16" r="1.7"/><path d="M6 5.8v8.4M14 6.8v1.6c0 3-8 1.2-8 4.3"/></Glyph>;
const changes=<Glyph><path d="M5 3.5h7l3 3v10H5zM12 3.5v3h3M7.5 10h5M7.5 13h3"/></Glyph>;
const microphone=<Glyph><rect x="7" y="2.5" width="6" height="10" rx="3"/><path d="M4.5 9a5.5 5.5 0 0 0 11 0M10 14.5v3M7.5 17.5h5"/></Glyph>;
const close=<Glyph><path d="m5 5 10 10M15 5 5 15"/></Glyph>;
const ellipsis=<Glyph><circle cx="4" cy="10" r="1.4"/><circle cx="10" cy="10" r="1.4"/><circle cx="16" cy="10" r="1.4"/></Glyph>;
const validCounts=(value:ComposerToolbarProps['changeSummary'])=>value&&Number.isSafeInteger(value.added)&&value.added>=0&&Number.isSafeInteger(value.removed)&&value.removed>=0?value:undefined;
export const showTaskActions=(threadProjectId:string|null|undefined)=>threadProjectId!=null&&threadProjectId.length>0;

export function ComposerTaskActions({changeSummary,onChanges,onCreatePR,disabled=false,working=false}:Pick<ComposerToolbarProps,'changeSummary'|'onChanges'|'onCreatePR'|'disabled'|'working'>){
 const pointerPress=useComposerPointerPress();
 const [error,setError]=useState(''),counts=validCounts(changeSummary);
 async function invoke(action:()=>void|Promise<void>){setError('');try{await action();}catch(reason){setError(errorMessage(reason, 'The action could not finish. Try again.'));}}
 return <div className="composer-secondary-actions" role="group" aria-label="Task actions" {...pointerPress}>
  <button type="button" className="composer-context-chip composer-changes" aria-label="Inspect changes" title="Inspect recorded changes" disabled={disabled} onClick={()=>void invoke(onChanges)}>{changes}{counts&&counts.added+counts.removed>0?<span className="composer-change-counts"><span>+{counts.added}</span><span>−{counts.removed}</span></span>:<span>Changes</span>}</button>
  <button type="button" className="composer-context-chip composer-pr" aria-label="Create PR" title={working?'Wait for the active run to finish':'Ask the agent to prepare a pull request'} disabled={disabled||working} onClick={()=>void invoke(onCreatePR)}>{branch}<span>Create PR</span></button>
  {error&&<div className="composer-toolbar-error" role="status">{error}<button type="button" className="composer-dismiss" aria-label="Dismiss task action error" onClick={()=>setError('')}>{close}</button></div>}
 </div>;
}

/** One-line model-provenance notices above the composer toolbar (#1481 §6.3). */
export function ComposerModelNotice({source,reasoningDropped,projectName,droppedLevel,modelName,dismissed,onChooseModel,onEditProjectDefaults,onDismiss}:{source?:ModelSource;reasoningDropped?:boolean;projectName?:string;droppedLevel?:string;modelName:string;dismissed?:boolean;onChooseModel:()=>void;onEditProjectDefaults?:()=>void;onDismiss:()=>void}){
 if(source==='project-unavailable')return <div className="composer-model-notice" role="status"><AlertTriangle size={14} aria-hidden="true"/><span>{`${projectName??'Project'}'s default model isn't available with your selected accounts. Choose a model to send.`}</span><button type="button" className="composer-model-notice-action" onClick={onChooseModel}>Choose model</button>{onEditProjectDefaults&&<button type="button" className="composer-model-notice-action" onClick={onEditProjectDefaults}>Edit project defaults</button>}</div>;
 if(source==='project'&&reasoningDropped&&!dismissed)return <div className="composer-model-notice composer-model-notice-info" role="status"><Info size={14} aria-hidden="true"/><span>{`${modelName} doesn't offer ${droppedLevel} reasoning, so it uses the model default.`}</span><button type="button" className="composer-model-notice-action" aria-label="Dismiss" onClick={onDismiss}><X size={13} aria-hidden="true"/></button></div>;
 return null;
}

// Tier-2 controls move into this overflow menu below the 720px composer
// breakpoint (see composer-toolbar.css). The real controls stay mounted out of
// flow so their state and anchored popovers survive; each row forwards a
// click to the matching control, keeping behavior identical in both modes.
const OVERFLOW_TARGETS=([
 {key:'changes',selector:'.composer-secondary-actions .composer-changes'},
 {key:'create-pr',selector:'.composer-secondary-actions .composer-pr'},
 {key:'saved-drafts',selector:'.saved-drafts-trigger'},
 {key:'usage',selector:'.composer-usage-launcher'},
 {key:'context',selector:'.context-anchor .context-button'},
 {key:'voice',selector:'.composer-voice'},
] as const) satisfies readonly {key:string;selector:string}[];
interface OverflowRow {label:string;title:string;disabled:boolean;pressed?:boolean;target:HTMLElement}
function ComposerOverflow({toolbar}:{toolbar:RefObject<HTMLDivElement|null>}){
 const trigger=useRef<HTMLButtonElement>(null),first=useRef<HTMLButtonElement>(null);
 const [rows,setRows]=useState<OverflowRow[]>([]);
 const open=rows.length>0;
 const dismiss=()=>setRows([]);
 // The ⋯ trigger only exists below the container breakpoint; when the
 // composer widens past it the trigger unmounts visually (offsetParent null)
 // and any open menu must close with it.
 useEffect(()=>{
  const element=trigger.current;
  if(!open||!element)return;
  const observer=new ResizeObserver(()=>{if(!element.offsetParent)setRows([]);});
  observer.observe(element);
  return()=>observer.disconnect();
 },[open]);
 const navigation=useListNavigation(rows,index=>{rows[index].target.click();dismiss();},dismiss);
 // While collapsed, any focus landing on a hidden tier-2 control (e.g. an
 // anchored popover returning focus to its trigger on dismiss) is moved to
 // the visible ⋯ trigger so keyboard users keep their place.
 useEffect(()=>{
  const element=toolbar.current;
  if(!element)return;
  const scope=element.closest('.composer')??element;
  if(trigger.current)for(const {selector} of OVERFLOW_TARGETS){
   const target=scope.querySelector<HTMLElement>(selector);
   if(target)setPopoverFocusProxy(target,trigger.current);
  }
  function onFocusIn(event:FocusEvent){
   const button=trigger.current;
   if(!button||!button.offsetParent)return;
   const node=event.target;
   if(node instanceof HTMLElement&&OVERFLOW_TARGETS.some(({selector})=>node.matches(selector)))button.focus();
  }
  element.addEventListener('focusin',onFocusIn);
  return()=>element.removeEventListener('focusin',onFocusIn);
 });
 function openMenu(){
  const scope=toolbar.current?.closest('.composer')??toolbar.current;
  if(!scope)return;
  const next:OverflowRow[]=[];
  for(const {selector} of OVERFLOW_TARGETS){
   const target=scope.querySelector<HTMLElement>(selector);
   if(!target)continue;
   const disabled=target instanceof HTMLButtonElement?target.disabled:target.getAttribute('aria-disabled')==='true';
   next.push({label:(target.getAttribute('aria-label')||target.textContent||'').trim(),title:target.title||target.getAttribute('title')||'',disabled,pressed:target.getAttribute('aria-pressed')===null?undefined:target.getAttribute('aria-pressed')==='true',target});
  }
  setRows(next);
 }
 const firstEnabled=rows.findIndex(row=>!row.disabled);
 return <div className="composer-overflow">
  <button ref={trigger} type="button" className="icon-button composer-overflow-trigger" aria-label="More composer actions" title="More composer actions" aria-haspopup="menu" aria-expanded={open} onClick={openMenu}>{ellipsis}</button>
  <Popover anchor={trigger} open={open} width={184} height={rows.length*32+14} preferredSide="above" align="end" role="menu" aria-label="More composer actions" className="composer-overflow-menu" onDismiss={dismiss} onKeyDown={navigation.onKeyDown} initialFocus={first}>
   {rows.map((row,index)=><button key={index} ref={element=>{navigation.rows.current[index]=element;if(index===firstEnabled)first.current=element;}} type="button" role="menuitem" className="composer-overflow-item" disabled={row.disabled} aria-pressed={row.pressed} title={row.title||undefined} onClick={()=>{trigger.current?.focus();row.target.click();dismiss();}} onFocus={()=>navigation.onFocus(index)}>{row.label}</button>)}
  </Popover>
 </div>;
}

export function ComposerToolbar({modelPickerRef,models,modelId,onModelChange,thinkingLevel,onThinkingChange,projectLabel,changeSummary,threadProjectId,onProject,onChanges,onCreatePR,onTranscript,disabled=false,working=false,modelScopeHint,onModelNewTask,onModelSettings,modelSource,modelProjectColor,modelProjectName,separateActions=false,leading,runtime,context,trailing,enhance}:ComposerToolbarProps){
 const pointerPress=useComposerPointerPress();
 const [listening,setListening]=useState(false),[error,setError]=useState('');
 const session=useRef<{recognition:VoiceRecognition;epoch:number;seen:Set<number>}|null>(null),epoch=useRef(0),transcript=useRef(onTranscript);
 transcript.current=onTranscript;
 const Voice=voiceConstructor(),locked=disabled||working;
 function revoke(){const previous=session.current;session.current=null;epoch.current++;previous?.recognition.abort();}
 useLayoutEffect(()=>()=>{revoke();},[]);
 useLayoutEffect(()=>{if(locked){revoke();setListening(false);}},[locked]);
 function startVoice(){
  if(locked||!Voice)return;
  if(session.current){session.current.recognition.stop();return;}
  setError('');const recognition=new Voice(),current={recognition,epoch:++epoch.current,seen:new Set<number>()};session.current=current;
  const owns=()=>session.current===current&&epoch.current===current.epoch;
  recognition.continuous=false;recognition.interimResults=false;recognition.lang=navigator.language;
  recognition.onstart=()=>{if(owns())setListening(true);};
  recognition.onresult=event=>{
   if(!owns())return;
   for(let index=event.resultIndex;index<event.results.length;index++){
    const result=event.results[index];if(!result?.isFinal||current.seen.has(index))continue;
    current.seen.add(index);const text=result[0]?.transcript.trim();if(text)transcript.current(text);
   }
  };
  recognition.onerror=event=>{if(!owns())return;setError(event.error==='not-allowed'?'Allow microphone access to use voice input.':event.error==='no-speech'?'No speech detected. Try again.':'Voice input stopped. Try again.');};
  recognition.onend=()=>{if(owns()){session.current=null;setListening(false);}};
  try{recognition.start();setListening(true);}catch{revoke();setListening(false);setError('Voice input could not start. Try again.');}
 }
 async function invoke(action:()=>void|Promise<void>){setError('');try{await action();}catch(reason){setError(errorMessage(reason, 'The action could not finish. Try again.'));}}
 const toolbar=useRef<HTMLDivElement>(null),taskActionFocus=useRef(false);
 useEffect(()=>{
  function onFocusIn(event:FocusEvent){const target=event.target,root=toolbar.current?.closest('.composer');taskActionFocus.current=target instanceof HTMLElement&&Boolean(root?.contains(target)&&target.closest('.composer-secondary-actions'));}
  document.addEventListener('focusin',onFocusIn,true);
  return()=>document.removeEventListener('focusin',onFocusIn,true);
 },[]);
 useLayoutEffect(()=>{
  if(!showTaskActions(threadProjectId)){
   if(taskActionFocus.current)toolbar.current?.closest('.composer')?.querySelector<HTMLElement>('.composer-project')?.focus({preventScroll:true});
   taskActionFocus.current=false;
  }
 },[threadProjectId]);
 return <div ref={toolbar} className="composer-toolbar" data-separated-actions={separateActions} {...pointerPress}>
  {!separateActions&&showTaskActions(threadProjectId)&&<ComposerTaskActions changeSummary={changeSummary} onChanges={onChanges} onCreatePR={onCreatePR} disabled={disabled} working={working}/>}
  <div className="composer-footer-main">
   <div className="composer-project-controls" role="group" aria-label="Project and runtime">
    {leading}<button type="button" className="composer-tool composer-project" aria-label={projectLabel?projectLabel+', Select project':'Select project'} title={projectLabel?'Select project · '+projectLabel:'Select project'} disabled={disabled} onClick={()=>void invoke(onProject)}>{folder}<span>{projectLabel??'Select project'}</span></button>{runtime}
   </div>
   <div className="composer-runtime-controls" role="group" aria-label="Model, voice and draft tools">
    <ModelPicker ref={modelPickerRef} models={models} modelId={modelId} thinkingLevel={thinkingLevel} onThinkingChange={onThinkingChange} disabled={locked} onChange={onModelChange} scopeHint={modelScopeHint} onNewTask={onModelNewTask} onOpenSettings={onModelSettings} source={modelSource} projectColor={modelProjectColor} projectName={modelProjectName}/>
    {context}<button type="button" className={`composer-tool composer-voice ${listening?'is-listening':''}`} aria-label={!Voice?'Voice input unavailable':listening?'Stop voice input':'Start voice input'} aria-pressed={listening} title={!Voice?'Voice input is unavailable in this browser':listening?'Stop listening':'Dictate into your draft'} disabled={locked||!Voice} onClick={startVoice}>{microphone}<span className="sr-only">{listening?'Listening':''}</span></button>{enhance}<ComposerOverflow toolbar={toolbar}/>{trailing}
   </div>
  </div>
  {error&&<div className="composer-toolbar-error" role="status">{error}<button type="button" className="composer-dismiss" aria-label="Dismiss composer error" onClick={()=>setError('')}>{close}</button></div>}
 </div>;
}
