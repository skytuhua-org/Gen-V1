import {observeMotionPolicy,readMotionPolicy} from './motion-policy';
import {useEffect,useId,useLayoutEffect,useRef,useState,type CSSProperties,type PointerEvent} from 'react';
import { drainBoundedBody } from './bounded-stream';
import { storageKeyFor, readJson, writeJson } from './local-store';
import {ToolContentPortal} from '../../../packages/ui-shell/ToolDock';
import {useStateStore} from '@json-render/react';
import {FileText,GripVertical,PanelRightClose,PanelRightOpen,X} from 'lucide-react';
import {getResourceContent} from './api';
import {useWorkspace} from './workspace-context';
import {useSecureArtifact} from './secure-artifact-context';
import {useDocumentEvidence} from './document-evidence';
import {statePath} from './task-context';
import {Markdown} from './Markdown';
import {useDesktop,useDesktopCloseGuard} from './desktop-context';
import {animateTask,MotionRegion,reducedMotion} from './task-motion';
import './document-window.css';
import {ErrorState} from '../../../packages/ui-shell/Feedback';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

const MAX_BYTES=256*1024,MAX_CHARS=100_000;
type Draft={text:string;baseHash?:string;baseText?:string;sourceId:string};
type DocumentFrame={left:number;top:number;width:number;height:number};
function documentFrame(panel:HTMLElement|null):DocumentFrame{
 const parent=panel?.offsetParent;
 if(!(parent instanceof HTMLElement))return {left:0,top:0,width:innerWidth,height:innerHeight};
 const rect=parent.getBoundingClientRect();
 return {left:rect.left+parent.clientLeft,top:rect.top+parent.clientTop,width:parent.clientWidth,height:parent.clientHeight};
}
function constrainDocumentPosition(frame:DocumentFrame,x:number,y:number){
 return {x:Math.max(8,Math.min(frame.width-80,x)),y:Math.max(8,Math.min(frame.height-80,y))};
}
function bounded(text:string){if(text.length>MAX_CHARS||new TextEncoder().encode(text).byteLength>MAX_BYTES)throw new Error('This document exceeds the editable preview limit.');if(text.includes('\0'))throw new Error('This file has no text preview.');return text;}
function draftValue(value:unknown):Draft|null{if(!value||typeof value!=='object'||Array.isArray(value))return null;const draft=value as Partial<Draft>;if(typeof draft.sourceId!=='string'||typeof draft.text!=='string'||!(typeof draft.baseHash==='string'&&/^[a-f0-9]{64}$/.test(draft.baseHash)||typeof draft.baseText==='string'))return null;try{bounded(draft.text);if(draft.baseText!==undefined)bounded(draft.baseText);}catch{return null;}return draft as Draft;}
export function documentDraftForSubmission(binding:string, source:unknown, saved:unknown){
 if(typeof source!=='string')throw new Error('The handoff document is unavailable.');
 const text=bounded(source),draft=draftValue(saved);
 if(draft&&draft.sourceId!==`binding:${binding}`)throw new Error('The saved draft belongs to a different source. Reopen that document to continue.');
 return draft??{text};
}
async function readText(response:Response){
 if(!response.ok)throw new Error(`The document could not be read (${response.status}).`);
 if(!/^(?:text\/|application\/(?:json|xml|x-yaml|yaml)(?:;|$))/i.test(response.headers.get('content-type')??''))throw new Error('This file has no editable text preview. Open its source document instead.');
 if(!response.body)throw new Error('The document response is empty.');
 const bytes=await drainBoundedBody(response.body,MAX_BYTES,()=>new Error('This document exceeds the editable preview limit.'));
 return bounded(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}

/** A presentation of the owning artifact's text and draft, never a separate editor session. */
export function WindowDocument({props,text,deliverySourceReview=false}:{props:Record<string,unknown>;text?:string;deliverySourceReview?:boolean}){
 const workspace=useWorkspace(),scope=useSecureArtifact(),evidence=useDocumentEvidence(),desktop=useDesktop(),store=useStateStore(),localId=useId();
 const id=`${scope?.artifactId??'document'}:${localId}`,title=typeof props.title==='string'?props.title:'Document';
 const embedded=props.presentation==='embedded';
 const [editing,setEditing]=useState(false);
 const showEditor=Boolean(props.editableStateKey&&(!embedded||editing));
 const nativeOwner=desktop?.context.surface.kind==='artifact'&&desktop.context.surface.artifactId===scope?.artifactId;
 const [localOpen,setLocalOpen]=useState(Boolean(nativeOwner)),[localPlacement,setLocalPlacement]=useState<'docked'|'floating'>('floating');
 const controlled=Boolean(workspace.requestOpenDocument),moved=controlled?workspace.documentWindow?.id===id:localOpen;
 const open=(moved||embedded)&&scope?.active!==false&&scope?.editable!==false;
 const placement=embedded&&!moved?'embedded':controlled?workspace.documentWindow?.placement??'docked':localPlacement;
 const compactSourceReview=deliverySourceReview&&placement==='embedded';
 const resourceId=typeof props.resourceId==='string'?props.resourceId:undefined,path=typeof props.resourcePath==='string'?props.resourcePath:'';
 const grant=resourceId?evidence?.resources.find(item=>item.id===resourceId&&item.threadId===scope?.threadId):undefined;
 const allowed=!resourceId||Boolean(grant),sourceId=resourceId?JSON.stringify([resourceId,path,grant?.identity??grant?.createdAt]):`binding:${String(props.dataBinding??'text')}`;
 const [loaded,setLoaded]=useState<{id:string;text:string}|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0),[reading,setReading]=useState(false);
 const draftPath=statePath(props.editableStateKey),value=props.editableStateKey?store.get(draftPath):undefined;
 const retainedDraft=draftValue(value),foreignDraft=Boolean(retainedDraft&&retainedDraft.sourceId!==sourceId),draft=retainedDraft?.sourceId===sourceId?retainedDraft:null,source=text!==undefined?text:loaded?.id===sourceId?loaded.text:undefined;
 let sourceError='';try{if(source!==undefined)bounded(source);}catch(cause){sourceError=errorMessage(cause, 'Document unavailable.');}
 const visibleSource=allowed&&!sourceError?source:undefined,display=draft?.text??visibleSource??'';
 const [fingerprint,setFingerprint]=useState<{text:string;id:string;hash:string}|null>(null),[editError,setEditError]=useState('');
 const verifiedSource=fingerprint?.id===sourceId?fingerprint:null;
 const sourceHash=verifiedSource?.text===visibleSource?verifiedSource?.hash:undefined;
 const sourceDiffers=Boolean(draft&&verifiedSource&&(draft.baseHash?draft.baseHash!==verifiedSource.hash:draft.baseText!==verifiedSource.text));
 const changed=Boolean(sourceHash&&sourceDiffers);
 const offerSource=compactSourceReview&&visibleSource!==undefined&&sourceDiffers;
 const canEditDraft=!foreignDraft&&Boolean(sourceHash||compactSourceReview&&draft&&visibleSource!==undefined);
 const saveDraft=(nextText:string,adopt=false)=>{
  if(!canEditDraft||adopt&&!sourceHash)return false;
  try{
   bounded(nextText);
   const keepBaseText=!adopt&&draft?.baseText!==undefined&&(!sourceHash||draft.baseText!==visibleSource);
   const baseHash=adopt?sourceHash:draft?.baseHash??(keepBaseText?undefined:sourceHash);
   const next:Draft={text:nextText,baseHash,...(keepBaseText?{baseText:draft?.baseText}:{}),sourceId};
   const values={...(store.getSnapshot().values as Record<string,unknown>),[String(props.editableStateKey)]:next};
   if(JSON.stringify(values).length>131072)throw new Error('This edit exceeds the saved draft limit. Shorten it before continuing.');
   store.set(draftPath,next);setEditError('');
   return true;
  }catch(cause){
   setEditError(cause instanceof Error?cause.message:'The draft could not be saved.');
   return false;
  }
 };
 const windowRef=useRef<HTMLElement>(null),editor=useRef<HTMLTextAreaElement>(null),prose=useRef<HTMLDivElement>(null),editToggle=useRef<HTMLButtonElement>(null),opener=useRef<HTMLButtonElement>(null),stopDrag=useRef<()=>void>(()=>{}),dragPointer=useRef<number|null>(null),focused=useRef(false),previousOpen=useRef<boolean|undefined>(undefined),[rendered,setRendered]=useState(open),[position,setPosition]=useState<{x:number;y:number}|null>(null);
 const sourceReplace=useRef<HTMLButtonElement>(null);
 const focusDraft=()=>{
  const edit=editor.current;
  (edit&&!edit.hidden?edit:editToggle.current)?.focus({preventScroll:true});
 };
 useEffect(()=>{
  if(visibleSource===undefined)return;
  let current=true;
  void crypto.subtle.digest('SHA-256',new TextEncoder().encode(visibleSource)).then(bytes=>{
   if(!current)return;
   const hash=Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
   if(sourceReplace.current&&sourceReplace.current===document.activeElement){
    const latest=draftValue(store.get(draftPath));
    const returnedToDraft=latest?.sourceId===sourceId&&(latest.baseHash?latest.baseHash===hash:latest.baseText===visibleSource);
    // Keep focus before the retiring offer becomes inert.
    if(returnedToDraft)focusDraft();
   }
   setFingerprint({id:sourceId,text:visibleSource,hash});
  }).catch(()=>{if(current)setEditError('The document could not be prepared for editing. Reopen it to try again.');});
  return()=>{current=false;};
 },[visibleSource,sourceId,draftPath,store]);
 const replaceSource=()=>{
  if(changed&&visibleSource!==undefined&&saveDraft(visibleSource,true))focusDraft();
 };
 const previousEditing=useRef(editing);
 useLayoutEffect(()=>{
  if(!embedded||previousEditing.current===editing)return;
  previousEditing.current=editing;
  (editing?editor.current:editToggle.current)?.focus({preventScroll:true});
  const animation=animateTask(editing?editor.current:prose.current,[{opacity:.65,transform:'translateY(3px)'},{opacity:1,transform:'translateY(0)'}],180,{duration:'--ui-motion-insert',easing:'--ui-ease-enter'});
  return()=>animation?.cancel();
 },[editing,embedded]);
 const [portalRoot,setPortalRoot]=useState<Element|null>(null);
 // The owning artifact is stable across expansion and workspace placement.
 // Keeping its window in that DOM branch preserves modal focus and editor identity.
 useLayoutEffect(()=>{setPortalRoot(opener.current?.closest('.artifact')??document.body);},[]);
 const viewKey=storageKeyFor.documentView(String(scope?.threadId),String(scope?.artifactId),String(props.editableStateKey??props.dataBinding??resourceId??'document')),restoredView=useRef('');
 const rememberView=()=>{const node=showEditor?editor.current:prose.current;if(!node)return;writeJson(viewKey,{sourceId,top:node.scrollTop});/* Text drafts do not depend on optional view preferences. */};
 useDesktopCloseGuard(`document-view:${id}`,async()=>rememberView());
 useLayoutEffect(()=>{if(!open){restoredView.current='';return;}if(visibleSource===undefined||restoredView.current===sourceId)return;const node=showEditor?editor.current:prose.current;if(!node)return;restoredView.current=sourceId;const saved=readJson<{sourceId?:string;top?:number}|null>(viewKey,null);if(saved?.sourceId===sourceId&&typeof saved.top==='number'&&Number.isFinite(saved.top)&&saved.top>=0&&saved.top<=10_000_000)node.scrollTop=saved.top;/* A stale layout preference cannot block the document. */},[open,sourceId,visibleSource,viewKey,portalRoot,showEditor]);
 const launch=()=>{setPosition(null);if(controlled)workspace.requestOpenDocument?.(id);else{setLocalPlacement(embedded?'docked':'floating');setLocalOpen(true);}};
 const transferOrigin=useRef<{left:number;top:number;scrollTop:number;selStart:number;selEnd:number;selDir:string}|null>(null),transferAnim=useRef<Animation|null>(null);
 const cancelTransfer=()=>{transferAnim.current?.cancel();transferAnim.current=null;transferOrigin.current=null;};
 // Pointer-only dock/float transfer: sample the visible shell rect (incl. any live
 // transform) and the editor's scroll/selection before committing the placement.
 const togglePlacement=(viaPointer:boolean)=>{
  const shell=windowRef.current;
  cancelTransfer();
  if(viaPointer&&shell&&open&&!nativeOwner&&innerWidth>700&&readMotionPolicy()==='full'&&document.visibilityState!=='hidden'){
   const box=shell.getBoundingClientRect(),edit=editor.current;
   transferOrigin.current={left:box.left,top:box.top,scrollTop:edit?.scrollTop??0,selStart:edit?.selectionStart??0,selEnd:edit?.selectionEnd??0,selDir:edit?.selectionDirection??'none'};
  }
  setPosition(null);place(placement==='docked'?'floating':'docked');
 };
 useEffect(()=>observeMotionPolicy(policy=>{if(policy!=='full')cancelTransfer();}),[]);
 const close=()=>{cancelTransfer();rememberView();stopDrag.current();controlled?workspace.closeDocument?.(id):setLocalOpen(false);(embedded?(showEditor?editor.current:editToggle.current):opener.current)?.focus({preventScroll:true});};
 const place=(next:'docked'|'floating')=>{controlled?workspace.placeDocument?.(id,next):setLocalPlacement(next);};
 useEffect(()=>{if(!open||!resourceId||!allowed)return;const controller=new AbortController();let current=true;setReading(true);setLoaded(null);setError('');const timer=setTimeout(()=>controller.abort(),15_000);
  void getResourceContent(resourceId,path,controller.signal).then(readText).then(body=>{if(current)setLoaded({id:sourceId,text:body});}).catch(cause=>{if(current)setError(errorMessage(cause, 'The document could not be read.'));}).finally(()=>{clearTimeout(timer);if(current)setReading(false);});return()=>{current=false;clearTimeout(timer);controller.abort();};
 },[open,resourceId,path,allowed,sourceId,retry]);
 useEffect(()=>{setError('');setLoaded(null);},[sourceId]);
 useEffect(()=>{if(scope?.active===false||scope?.editable===false)workspace.closeDocument?.(id);},[scope?.active,scope?.editable,id]);
 useLayoutEffect(()=>{if(!open)stopDrag.current();},[open]);
 useEffect(()=>{if(!open){focused.current=false;return;}if(!embedded&&visibleSource!==undefined&&!focused.current){const target=editor.current??windowRef.current?.querySelector<HTMLElement>('button');if(target){focused.current=true;target.focus({preventScroll:true});}}},[embedded,open,visibleSource,portalRoot]);
 useEffect(()=>()=>{stopDrag.current();workspace.closeDocument?.(id);},[id]);
 useLayoutEffect(()=>{
  const wasOpen=previousOpen.current;previousOpen.current=open;
  const invokerOrigin=()=>{const rect=windowRef.current?.getBoundingClientRect(),invoker=opener.current?.isConnected?opener.current.getBoundingClientRect():null;return rect&&invoker?`${invoker.left+invoker.width/2-rect.left}px ${invoker.top+invoker.height/2-rect.top}px`:'center';};
  if(!open){
    const origin=invokerOrigin();
    const animation=wasOpen&&!reducedMotion()&&windowRef.current?.closest('.app-shell')?.getAttribute('data-panel-animations')!=='false'?animateTask(windowRef.current,[{opacity:1,transform:'scale(1)',transformOrigin:origin},{opacity:0,transform:'scale(.97)',transformOrigin:origin}],140,{duration:'--ui-motion-popup-exit',easing:'--ui-ease-move'}):undefined;
    if(!animation){setRendered(false);return;}
    let active=true;void animation.finished.then(()=>{if(active)setRendered(false);}).catch(()=>{});
    return()=>{active=false;animation.cancel();};
  }
  setRendered(true);
  if(embedded||!portalRoot)return;
  const origin=invokerOrigin();
  const animation=animateTask(windowRef.current,[{opacity:0,transform:'scale(.95)',transformOrigin:origin},{opacity:1,transform:'scale(1)',transformOrigin:origin}],180,{duration:'--ui-motion-popup-enter',easing:'--ui-ease-enter'});
  return()=>animation?.cancel();
 },[embedded,open,portalRoot]);
 // After a placement commit, slide the same DOM node from its sampled origin to the
 // resting rect for 220ms — translate only, never scale or width/height tweens.
 useLayoutEffect(()=>{
  const old=transferOrigin.current,shell=windowRef.current;
  if(!old)return;
  if(!open||!shell){transferOrigin.current=null;return;}
  const box=shell.getBoundingClientRect(),dx=old.left-box.left,dy=old.top-box.top;
  const edit=editor.current;
  const regionOk=()=>{if(!edit||document.activeElement!==edit)return true;const r=edit.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;};
  const animation=(dx||dy)&&regionOk()?animateTask(shell,[{transform:`translate(${dx}px,${dy}px)`},{transform:'translate(0,0)'}],220,{duration:'--ui-motion-panel-enter',easing:'--ui-ease-move'}):null;
  transferAnim.current=animation??null;
  // The DOM node and editor are kept across the transfer; only restore metrics the
  // browser itself disturbed (never call saveDraft or replace the value).
  if(edit&&edit.isConnected){if(edit.scrollTop!==old.scrollTop)edit.scrollTop=old.scrollTop;if(edit.selectionStart!==old.selStart||edit.selectionEnd!==old.selEnd)edit.setSelectionRange(old.selStart,old.selEnd,old.selDir as 'forward'|'backward'|'none');}
  return()=>{animation?.cancel();};
 },[placement,open]);
 useEffect(()=>{if(!open)return;const resize=()=>setPosition(before=>before?constrainDocumentPosition(documentFrame(windowRef.current),before.x,before.y):before);window.addEventListener('resize',resize);return()=>window.removeEventListener('resize',resize);},[open]);
 const moveTo=(x:number,y:number)=>{
  const frame=documentFrame(windowRef.current);
  place('floating');
  setPosition(constrainDocumentPosition(frame,x-frame.left,y-frame.top));
 };
 const move=(event:PointerEvent<HTMLButtonElement>)=>{
  if(event.button!==0||dragPointer.current!==null)return;event.preventDefault();cancelTransfer();const box=windowRef.current!.getBoundingClientRect(),origin={x:event.clientX,y:event.clientY},pointerId=event.pointerId;dragPointer.current=pointerId;let started=false;
  const update=(next:globalThis.PointerEvent)=>{if(next.pointerId!==pointerId)return;if(!started&&Math.hypot(next.clientX-origin.x,next.clientY-origin.y)<4)return;started=true;moveTo(box.left+next.clientX-origin.x,box.top+next.clientY-origin.y);};
  const finish=(ending?:Event)=>{if(ending instanceof globalThis.PointerEvent&&ending.pointerId!==pointerId)return;dragPointer.current=null;window.removeEventListener('pointermove',update);window.removeEventListener('pointerup',finish);window.removeEventListener('pointercancel',finish);window.removeEventListener('blur',finish);};stopDrag.current=finish;window.addEventListener('pointermove',update);window.addEventListener('pointerup',finish);window.addEventListener('pointercancel',finish);window.addEventListener('blur',finish);
 };
 const style:CSSProperties=placement==='floating'&&position?{left:position.x,top:position.y,right:'auto',bottom:'auto'}:{};
 const unavailable=!allowed?'Access to this document is no longer available.':sourceError||error;
 const panel=(open||rendered)&&<section ref={windowRef} role="region" aria-label={`${title} document window`} className="document-text-window" data-escape-scope={placement!=='embedded'?'':undefined} data-placement={placement} data-native-owner={nativeOwner} inert={!open} aria-hidden={!open} style={style} onScrollCapture={rememberView} onKeyDown={event=>{if(placement!=='embedded'&&event.key==='Escape'&&!event.nativeEvent.isComposing&&event.nativeEvent.keyCode!==229){event.stopPropagation();close();}}}>
  <header>{placement==='embedded'?<div className="document-window-heading"><FileText size={14}/><strong>{title}</strong></div>:<button className="document-window-move" aria-label={`Move ${title}`} onPointerDown={move} onKeyDown={event=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();cancelTransfer();const box=windowRef.current!.getBoundingClientRect();moveTo(box.left+(event.key==='ArrowRight'?12:event.key==='ArrowLeft'?-12:0),box.top+(event.key==='ArrowDown'?12:event.key==='ArrowUp'?-12:0));}}><GripVertical size={14}/><strong>{title}</strong></button>}
   {embedded&&typeof props.editableStateKey==='string'&&<button ref={editToggle} type="button" className="quiet document-edit-toggle" disabled={!editing&&!canEditDraft} onClick={()=>setEditing(value=>!value)}>{editing?'Preview draft':'Edit draft'}</button>}
   <button className="icon-button" aria-label={placement==='docked'?'Float document':'Dock document'} onClick={event=>{if(placement==='embedded')launch();else togglePlacement(event.detail>0);}}>{placement==='docked'?<PanelRightClose size={15}/>:<PanelRightOpen size={15}/>}</button>
   {placement!=='embedded'&&<button className="icon-button document-window-close" aria-label={embedded?'Return to handoff':'Close document'} onClick={close}><X size={15}/></button>}
  </header>
  {unavailable?<ErrorState className="document-window-message" message={unavailable} onRetry={allowed&&resourceId?()=>setRetry(value=>value+1):undefined}/>:visibleSource===undefined?<p className="document-window-message" role="status">{reading?'Reading document…':'Document content is not available.'}</p>:<>
   {!compactSourceReview&&changed&&<div className="document-source-update" role="status"><span>New source available</span><button className="quiet" onClick={()=>saveDraft(visibleSource,true)}>Use updated source</button></div>}
   {foreignDraft&&<p className="document-window-message" role="status">A draft for another source is retained. Reopen that document to edit it.</p>}
   {editError&&<p className="document-window-message error-text" role="alert">{editError}</p>}
   {Boolean(props.editableStateKey)&&<textarea ref={editor} hidden={!showEditor} className="document-text-editor" aria-label="Document text" value={display} maxLength={MAX_CHARS} readOnly={!canEditDraft} onChange={event=>saveDraft(event.target.value)}/>}
   {(!showEditor||embedded)&&<div ref={prose} hidden={showEditor} className="document-window-prose">{!showEditor&&<Markdown text={display}/>}</div>}
   <footer data-delivery-source-footer={compactSourceReview||undefined}>
    {props.editableStateKey?<span role="status">{scope?.saveStatus??'Draft retained locally'}</span>:<span>Prepared document</span>}
    {compactSourceReview?<MotionRegion open={offerSource} className="document-source-revision">
     <div className="document-source-revision-content">
      <span role="status">{offerSource?'New source available':''}</span>
      <button ref={sourceReplace} type="button" className="quiet" aria-disabled={!changed} onClick={replaceSource}>Replace draft</button>
     </div>
    </MotionRegion>:<span>{embedded?'Local handoff draft':'Editing this draft does not deliver it.'}</span>}
   </footer>
  </>}
 </section>;
 if(embedded)return <div className="document-embedded">{panel}</div>;
 return <section className="document document-window-launcher"><div className="document-heading"><FileText size={16}/>{title}</div>{draft&&<span className="document-window-draft" role="status">{scope?.saveStatus??'Draft retained locally'}</span>}<button ref={opener} className="secondary" type="button" onClick={launch}>{typeof props.linkLabel==='string'?props.linkLabel:'Open document'}</button>{panel&&<ToolContentPortal target={portalRoot}>{panel}</ToolContentPortal>}</section>;
}
