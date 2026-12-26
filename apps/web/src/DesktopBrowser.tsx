import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,ChevronDown,ChevronUp,LoaderCircle,MoreHorizontal,RotateCcw,Search,Square,X} from 'lucide-react';
import type {DesktopBrowserBoundsResult,DesktopBrowserState,DesktopBrowserFindState,DesktopBrowserWidthPreset} from '../../../packages/desktop-contract';
import {ActionMenu,type ActionMenuItem} from '../../../packages/ui-shell/ActionMenu';
import {DesktopWindowActions,useDesktop} from './desktop-context';
import {errorMessage} from '../../../packages/ui-shell/format-utils';
import {browserSlotRect} from './browser-slot-bounds';
import {throttleLatest} from './coalesced-updates';
function DesktopBrowserFindBar({find,run}:{find:DesktopBrowserFindState;run:(action:()=>Promise<unknown>)=>Promise<boolean>}){
 const desktop=useDesktop(),input=useRef<HTMLInputElement>(null),timer=useRef<ReturnType<typeof setTimeout>>(undefined),editSequence=useRef(0);
 const [draft,setDraft]=useState(find.query);
 useEffect(()=>{setDraft(find.query);const node=input.current;if(node){node.focus();node.select();}},[find.openRequest]);
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 const change=(value:string)=>{editSequence.current++;setDraft(value);clearTimeout(timer.current);timer.current=setTimeout(()=>{timer.current=undefined;if(desktop)void run(()=>desktop.bridge.browser({type:'find-query',query:value}));},120);};
 const step=(forward:boolean)=>{if(!desktop)return;const sequence=editSequence.current,sendStep=()=>{void run(()=>desktop.bridge.browser({type:forward?'find-next':'find-prev'}));};if(timer.current!==undefined){clearTimeout(timer.current);timer.current=undefined;void run(()=>desktop.bridge.browser({type:'find-query',query:draft})).then(ok=>{if(ok&&sequence===editSequence.current)sendStep();});}else sendStep();};
 const close=()=>{if(desktop)run(()=>desktop.bridge.browser({type:'find-close'}));};
 return <div className="desktop-browser-find" role="search">
  <input ref={input} aria-label="Find in page" placeholder="Find in page" value={draft} maxLength={1024} onChange={event=>change(event.target.value)} onKeyDown={event=>{if(event.nativeEvent.isComposing)return;if(event.key==='Enter'){event.preventDefault();step(!event.shiftKey);}else if(event.key==='Escape'){event.preventDefault();close();}}}/>
  <span className="desktop-browser-find-count" role="status" aria-live="polite" aria-atomic="true">{find.searching?`Searching ${find.ordinal} of ${find.matches}`:`${find.ordinal} of ${find.matches}`}</span>
  <button type="button" className="icon-button" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!find.matches} onClick={()=>step(false)}><ChevronUp size={14}/></button>
  <button type="button" className="icon-button" aria-label="Next match" title="Next match (Enter)" disabled={!find.matches} onClick={()=>step(true)}><ChevronDown size={14}/></button>
  <button type="button" className="icon-button browser-close" aria-label="Close find in page" title="Close find (Escape)" onClick={close}><X size={15}/></button>
  {find.error&&<p role="alert" className="error-text">{find.error}</p>}
 </div>;
}
const findShortcut=(event:React.KeyboardEvent,open?:()=>void)=>{
 if(event.nativeEvent.isComposing||event.altKey||!(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=='f')return;
 event.preventDefault();open?.();
};
const PRESETS:readonly DesktopBrowserWidthPreset[]=['fit',390,768];
const occlusionMutationSelector='dialog,.artifact-expanded,[aria-modal="true"],.workspace-menu,.ui-popover';
const occlusionMutationElement=(node:Node)=>node instanceof Element?node.closest(occlusionMutationSelector):null;
const browserSlotMutationRelevant=(element:HTMLElement,records:MutationRecord[])=>{
 const chain=new Set<Element>();
 for(let parent=element.parentElement;parent;parent=parent.parentElement)chain.add(parent);
 return records.some(record=>{
  if(record.target===document.documentElement||record.target===document.body||chain.has(record.target as Element))return true;
  if(occlusionMutationElement(record.target))return true;
  if(record.type!=='childList')return false;
  return [...record.addedNodes,...record.removedNodes].some(node=>Boolean(occlusionMutationElement(node))||node instanceof Element&&Boolean(node.querySelector(occlusionMutationSelector)));
 });
};
const observeBrowserSlotMutations=(element:HTMLElement,queue:()=>void)=>{
 const mutations=new MutationObserver(records=>{if(browserSlotMutationRelevant(element,records))queue();});
 mutations.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['inert','open','class','hidden','style']});
 return mutations;
};
export interface BrowserSizingView {
 preset:DesktopBrowserWidthPreset;
 availability?:{390:boolean;768:boolean};
 readout:string;
 reasons:string;
 notice:string;
 select(preset:DesktopBrowserWidthPreset):void;
}
export interface BrowserSlotSizing {
 preset:DesktopBrowserWidthPreset;
 attempt:number;
 ack?:DesktopBrowserBoundsResult;
 onMetrics(update:{pending?:boolean;result?:DesktopBrowserBoundsResult;error?:true}):void;
}
export function DesktopBrowserToolbar({state,detached=false,sizing}:{state?:DesktopBrowserState;detached?:boolean;sizing?:BrowserSizingView}){
 const desktop=useDesktop(),[url,setUrl]=useState(state?.url??''),[error,setError]=useState(''),[menuOpen,setMenuOpen]=useState(false);useEffect(()=>setUrl(state?.url==='about:blank'?'':state?.url??''),[state?.url]);
 const actionSequence=useRef(0),addressInput=useRef<HTMLInputElement>(null);
 const run=(action:()=>Promise<unknown>)=>{const sequence=++actionSequence.current;return action().then(()=>{if(sequence===actionSequence.current)setError('');return sequence===actionSequence.current;},cause=>{if(sequence===actionSequence.current)setError(errorMessage(cause, 'Browser action failed.'));return false;});};
 const find=state?.find;
 const reason=(option:DesktopBrowserWidthPreset)=>option!=='fit'&&sizing?.availability?.[option]===false?`${option} px needs ${option} px; available width is too small`:'';
 const menuItems:ActionMenuItem[]=[
  {id:'find',label:'Find in page',icon:<Search size={14} aria-hidden="true"/>,checked:find?.open===true,onSelect:()=>desktop&&void run(()=>desktop.bridge.browser({type:find?.open?'find-close':'find-open'}))},
  ...(sizing?PRESETS.map(option=>({
   id:`preset-${option}`,
   label:option==='fit'?'Width: Fit':`Width: ${option} px`,
   checked:sizing.preset===option,
   radio:true,
   disabled:option!=='fit'&&sizing.availability?.[option]===false,
   title:reason(option)||undefined,
   onSelect:()=>sizing.select(option),
  })):[]),
 ];
 const emptyAddress=!state?.url||state.url==='about:blank';
 return <div className="desktop-browser-toolbar"><header>{error||state?.error?<span className="changes-error-banner" role="alert"><span className="error-text" title={error||state?.error}>{error||state?.error}</span><button type="button" onClick={()=>desktop&&run(()=>desktop.bridge.browser({type:url? 'navigate':'reload',...(url?{url}:{})}))}>Retry</button></span>:<strong>{state?.title||'Browser'}</strong>}<span className="header-actions">{sizing?.readout&&<span className="desktop-browser-readout">{sizing.readout}</span>}<ActionMenu iconOnly label="Browser actions" icon={<MoreHorizontal size={15} aria-hidden="true"/>} open={menuOpen} onOpenChange={setMenuOpen} triggerClassName="icon-button desktop-browser-more-trigger" items={menuItems}/>{detached?<DesktopWindowActions/>:desktop?.state.dockedBrowser?<button type="button" className="icon-button browser-close" aria-label="Close browser" title="Close browser" onClick={()=>desktop&&run(()=>desktop.bridge.browser({type:'close'}))}><X size={15}/></button>:null}</span>{sizing&&(sizing.reasons||sizing.notice)&&<p className="desktop-browser-meta"><span className="desktop-browser-reasons">{sizing.reasons}</span><span role="status" className="desktop-browser-notice">{sizing.notice}</span></p>}</header><form onSubmit={event=>{event.preventDefault();if(desktop)run(()=>desktop.bridge.browser({type:'navigate',url}));}}><button type="button" className="icon-button" aria-label="Browser back" disabled={!state?.canGoBack} onClick={()=>desktop&&run(()=>desktop.bridge.browser({type:'back'}))}><ArrowLeft size={15}/></button><button type="button" className="icon-button" aria-label="Browser forward" disabled={!state?.canGoForward} onClick={()=>desktop&&run(()=>desktop.bridge.browser({type:'forward'}))}><ArrowRight size={15}/></button><button type="button" className="icon-button" aria-label={state?.loading?'Stop browser loading':'Reload browser'} onClick={()=>desktop&&run(()=>desktop.bridge.browser({type:state?.loading?'stop':'reload'}))}>{state?.loading?<Square size={13}/>:<RotateCcw size={14}/>}</button><input ref={addressInput} aria-label="Browser address" placeholder="Enter a website address" value={url} onChange={event=>setUrl(event.target.value)}/><button className="quiet" type="submit">Go</button>{state?.loading&&<LoaderCircle size={13} className="spinning" aria-label="Loading page"/>}</form>{emptyAddress&&!state?.loading&&!error&&!state?.error&&<p className="panel-note desktop-browser-empty">Pages opened in this preview browser appear here. <button type="button" className="quiet" onClick={()=>addressInput.current?.focus()}>Enter an address</button></p>}{find?.open&&<DesktopBrowserFindBar find={find} run={run}/>}</div>;
}
function DetachedBrowserSlot(){
 const desktop=useDesktop(),slot=useRef<HTMLDivElement>(null),attached=Boolean(desktop?.state.browser);
 useLayoutEffect(()=>{if(!desktop||!attached)return;let frame=0,last='';
  const update=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{const element=slot.current;if(!element)return;const rect=element.getBoundingClientRect(),{left,top,right,bottom}=browserSlotRect(rect,{width:innerWidth,height:innerHeight},[]);const blocked=Boolean(element.closest('[inert],[hidden]'))||right<=left||bottom<=top;const value=blocked?{x:0,y:0,width:0,height:0}:{x:left,y:top,width:Math.max(0,right-left),height:Math.max(0,bottom-top)},key=JSON.stringify([devicePixelRatio,value]);if(key!==last){last=key;void desktop.bridge.browser({type:'bounds',bounds:value}).catch(()=>{});}});};
  const observer=new ResizeObserver(update);observer.observe(slot.current!);const coalesced=throttleLatest(200,update);const mutations=observeBrowserSlotMutations(slot.current!,()=>coalesced.queue());window.addEventListener('resize',update);update();
  return()=>{cancelAnimationFrame(frame);coalesced.cancel();observer.disconnect();mutations.disconnect();window.removeEventListener('resize',update);void desktop.bridge.browser({type:'bounds',bounds:{x:0,y:0,width:0,height:0}}).catch(()=>{});};
 },[desktop?.bridge,attached]);
 return <div ref={slot} className="desktop-browser-native" aria-label="Isolated browser content"/>;
}
export function DesktopBrowserSurface(){const desktop=useDesktop();return <main className="desktop-browser-surface" onKeyDown={event=>findShortcut(event,()=>desktop&&void desktop.bridge.browser({type:'find-open'}).catch(()=>{}))}><DesktopBrowserToolbar state={desktop?.browser} detached/><DetachedBrowserSlot/></main>;}
export function DesktopBrowserSlot({sizing}:{sizing?:BrowserSlotSizing}){
 const desktop=useDesktop(),bounds=useRef<HTMLDivElement>(null),docked=desktop?.state.dockedBrowser;
 const latest=useRef(sizing);latest.current=sizing;const tick=useRef<()=>void>(()=>{});
 useLayoutEffect(()=>{if(!desktop||!docked||!bounds.current)return;let frame=0,last='',failed='',sequence=0;const update=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{const element=bounds.current;if(!element)return;const rect=element.getBoundingClientRect(),{left,top,right,bottom}=browserSlotRect(rect,{width:innerWidth,height:innerHeight},[...document.querySelectorAll('.panel-resizer,.split-divider')].map(node=>node.getBoundingClientRect()));const blocked=Boolean(document.querySelector('dialog[open],.artifact-expanded,[aria-modal="true"],.workspace-menu,.ui-popover'))||Boolean(element.closest('[inert],[hidden]'))||document.documentElement.classList.contains('workspace-canvas-interaction')||right<=left||bottom<=top;const points=[[left+1,top+1],[right-1,top+1],[left+1,bottom-1],[right-1,bottom-1],[(left+right)/2,(top+bottom)/2]];const occluded=!blocked&&points.some(([x,y])=>{const hit=document.elementFromPoint(x,y);return hit&&!element.contains(hit);});const value=blocked||occluded?{x:0,y:0,width:0,height:0}:{x:left,y:top,width:Math.max(0,right-left),height:Math.max(0,bottom-top)},request=latest.current,key=JSON.stringify([devicePixelRatio,value,request?.preset,request?.attempt]);const ack=request?.ack;if(ack&&!ack.hidden&&ack.effective!=='fit'&&!blocked&&!occluded){const ax=ack.bounds.x-left,ay=ack.bounds.y-top,aw=ack.bounds.width,ah=ack.bounds.height,line='linear-gradient(var(--border),var(--border))';element.style.backgroundImage=`${line},${line},${line},${line}`;element.style.backgroundPosition=`left ${ax-1}px top ${ay}px,left ${ax+aw}px top ${ay}px,left ${ax}px top ${ay-1}px,left ${ax}px top ${ay+ah}px`;element.style.backgroundSize=`1px ${ah}px,1px ${ah}px,${aw}px 1px,${aw}px 1px`;element.style.backgroundRepeat='no-repeat';}else element.style.backgroundImage='';if(key===last||key===failed)return;const id=++sequence;const send=request?desktop.bridge.browser({type:'bounds',bounds:value,widthPreset:request.preset}):desktop.bridge.browser({type:'bounds',bounds:value});send.then(result=>{if(id!==sequence)return;last=key;failed='';if(request&&result&&typeof result==='object'&&'kind'in result&&result.kind==='bounds')request.onMetrics({result});else if(request)request.onMetrics({pending:false});}).catch(()=>{if(id!==sequence)return;failed=key;request?.onMetrics({error:true});});});};tick.current=update;const observer=new ResizeObserver(update);observer.observe(bounds.current);const coalesced=throttleLatest(200,update);const mutations=observeBrowserSlotMutations(bounds.current,()=>coalesced.queue());window.addEventListener('resize',update);window.addEventListener('scroll',update,true);window.addEventListener('harness:canvas-layout',update);update();return()=>{sequence++;tick.current=()=>{};cancelAnimationFrame(frame);coalesced.cancel();observer.disconnect();mutations.disconnect();window.removeEventListener('resize',update);window.removeEventListener('scroll',update,true);window.removeEventListener('harness:canvas-layout',update);void desktop.bridge.browser({type:'bounds',bounds:{x:0,y:0,width:0,height:0}}).catch(()=>{});};},[desktop?.bridge,docked?.browserId]);
 useEffect(()=>{tick.current();});
 return <div className="desktop-browser-slot">{sizing&&<p className="desktop-browser-gutter-readout">{sizing.ack&&!sizing.ack.hidden&&sizing.ack.effective!=='fit'?`${sizing.ack.effective} px actual`:'Fit'}</p>}<div ref={bounds} className="desktop-browser-native" aria-label="Isolated browser content"/></div>;
}
export function DesktopBrowserDock(){
 const desktop=useDesktop(),docked=desktop?.state.dockedBrowser;
 const prevBrowser=useRef<string|undefined>(undefined);const [preset,setPreset]=useState<DesktopBrowserWidthPreset>('fit'),[attempt,setAttempt]=useState(0),[ack,setAck]=useState<DesktopBrowserBoundsResult>(),[pending,setPending]=useState(false),[stale,setStale]=useState(false),[notice,setNotice]=useState('');
 useEffect(()=>{const id=docked?.browserId;if(!id||id===prevBrowser.current){if(id)prevBrowser.current=id;return;}const had=prevBrowser.current;prevBrowser.current=id;if(had===undefined)return;setPreset('fit');setAttempt(0);setAck(undefined);setPending(false);setStale(false);setNotice('');},[docked?.browserId]);
 if(!docked)return null;
 const onMetrics=({pending:wait,result,error}:{pending?:boolean;result?:DesktopBrowserBoundsResult;error?:true})=>{if(error){setStale(true);return;}if(wait!==undefined)setPending(wait);if(!result)return;setAck(result);setStale(false);setPending(false);if(result.effective!==preset&&result.fallback){setPreset('fit');setNotice(`${result.requested} px no longer fits. Switched to Fit.`);}};
 const select=(next:DesktopBrowserWidthPreset)=>{setPreset(next);setAttempt(value=>value+1);setPending(true);setNotice('');};
 const reasons=[390,768].filter(option=>ack?.availability[option as 390|768]===false).map(option=>`${option} px needs ${option} px; available ${Math.floor(ack?.availableWidth??0)} px`).join(' · ');
 const sizing:BrowserSizingView={preset,availability:ack?.availability,reasons,notice:notice||(stale?'Preview size could not be updated.':''),readout:pending?'Updating':!ack?'Updating':ack.hidden?'Preview hidden':ack.effective==='fit'?`Fit · ${Math.round(ack.actualWidth)} px actual`:`${ack.effective} px actual`,select};
 return <section className="desktop-browser-dock" aria-label="Docked browser" onKeyDown={event=>findShortcut(event,()=>desktop&&void desktop.bridge.browser({type:'find-open'}).catch(()=>{}))}><DesktopBrowserToolbar state={docked.state} sizing={sizing}/><DesktopBrowserSlot sizing={{preset,attempt,ack,onMetrics}}/></section>;
}
