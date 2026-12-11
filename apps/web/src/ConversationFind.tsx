import {useCallback,useContext,useId,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {ChatHeaderTargetContext} from '../../../packages/ui-shell/ChatView';
import {ArrowDown,ArrowUp,Search,X} from 'lucide-react';
import {usableFocusable} from '../../../packages/ui-shell/focus-retention';
import {coalescedTranscriptScan,conversationRanges,highlightConversation,nextFindIndex,retainFindIndex,type ConversationMatch} from './conversation-find';
import {promptClipBoundary,promptClipEntry,rangeClippedBy} from './prompt-clips';
import {scrollConversation} from './conversation-scroll';
import {readMotionPolicy} from './motion-policy';
import {Select} from '../../../packages/ui-shell/Select';
import {ariaKeyShortcuts,chordFor,shortcutKeys} from './keyboard-bindings';
import {matchesShortcut} from './shell-layout';
import './conversation-find.css';
export interface ConversationFindProps {
 ownerKey:string;
 transcript:RefObject<HTMLElement|null>;
 /** Includes the owner's composer so Ctrl+F never changes another conversation. */
 scope:RefObject<HTMLElement|null>;
 active?:boolean;
 /** Empty transcript: trigger stays disabled and the shortcut is a no-op. */
 empty?:boolean;
 onNavigate?:()=>void;
 /** Fires before a jump writes scroll position, so other owners can cancel their movement first. */
 onBeforeNavigate?:()=>void;
 onLoadEarlier?:()=>void;
 historyPending?:boolean;
 historyLimited?:boolean;
 historyError?:string|null;
 /** Uses frame-mounted positioning when the caller renders the bar inside the conversation frame. */
 frameMounted?:boolean;
}
interface FindShortcutOwner {
 scope:HTMLElement;
 /** Portaled pane-chrome header of this conversation: focus there also owns the shortcut. */
 extraRoot?:HTMLElement|null;
 transcript:RefObject<HTMLElement|null>;
 empty:boolean;
 show: (opener:HTMLElement|null)=>void;
}
interface FindShortcutRegistry {
 owners:Set<FindShortcutOwner>;
 key:(event:KeyboardEvent)=>void;
}
const findShortcuts=new WeakMap<Document,FindShortcutRegistry>();
function focusedSplitPane(scope:HTMLElement):boolean {
 const view=scope.closest<HTMLElement>('[data-split-view]');
 const paneId=view?.dataset.paneId;
 return Boolean(paneId&&view?.closest('.split-workspace')
  ?.querySelector(`.split-pane.is-focused[data-split-pane="${CSS.escape(paneId)}"]`));
}
function registerFindShortcut(owner:FindShortcutOwner){
 const document=owner.scope.ownerDocument;
 let registry=findShortcuts.get(document);
 if(!registry){
  const owners=new Set<FindShortcutOwner>();
  const key=(event:KeyboardEvent)=>{
   if(event.defaultPrevented||event.isComposing||event.keyCode===229||!matchesShortcut(event,chordFor('find-in-conversation')))return;
   if(document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]:not([hidden])'))return;
   const opener=document.activeElement as HTMLElement|null;
   const visible=[...owners].filter(({scope,transcript})=>scope.isConnected&&!scope.closest('[hidden],[inert]')&&Boolean(transcript.current?.getClientRects().length));
   const local=visible.findLast(candidate=>candidate.scope.contains(opener)||Boolean(opener&&candidate.extraRoot?.contains(opener)));
   const available=visible.filter(candidate=>!candidate.empty);
   const target=local??available.find(candidate=>focusedSplitPane(candidate.scope))??available[0];
   if(!target)return;
   event.preventDefault();
   if(!target.empty)target.show(opener);
  };
  registry={owners,key};
  document.addEventListener('keydown',key);
  findShortcuts.set(document,registry);
 }
 const {owners,key}=registry;
 owners.add(owner);
 return()=>{
  owners.delete(owner);
  if(!owners.size){document.removeEventListener('keydown',key);findShortcuts.delete(document);}
 };
}

/** Reusable by ordinary, canvas and scoped transcript owners. No command/draft authority. */
export function useConversationFindControls({ownerKey,transcript,scope,active=true,onNavigate,onBeforeNavigate,onLoadEarlier,historyPending,historyLimited,historyError,frameMounted}:ConversationFindProps){
 const headerTarget=useContext(ChatHeaderTargetContext);
 const id=useId(),input=useRef<HTMLInputElement>(null),trigger=useRef<HTMLButtonElement>(null),restoreFocus=useRef(false),opener=useRef<HTMLElement|null>(null);
 const [open,setOpen]=useState(false),[query,setQuery]=useState(''),[count,setCount]=useState(0),[index,setIndex]=useState(-1),[includeSurfaces,setIncludeSurfaces]=useState(true);
 // Empty-transcript gate (issue #1724): the trigger is disabled and the shortcut is a no-op
 // while the transcript has no messages; emptiness is observed on the transcript DOM so all
 // three mount points (canvas, embedded, scoped) share one source of truth.
 const [empty,setEmpty]=useState(true),[transcriptVersion,setTranscriptVersion]=useState(0);
 // The bar overlays pane chrome and can be clipped by narrow split surfaces: cap its
 // width to the measured conversation width so the field never hides inside the clip.
 const [barMax,setBarMax]=useState<number|null>(null);
 const matches=useRef<ConversationMatch[]>([]),selected=useRef<string|null>(null),lastQuery=useRef(''),pendingReveal=useRef<string|null>(null);
 const openRef=useRef(false);openRef.current=open;
 const navigateRef=useRef(onNavigate);navigateRef.current=onNavigate;
 const beforeNavigateRef=useRef(onBeforeNavigate);beforeNavigateRef.current=onBeforeNavigate;
 const jump=useCallback((value:number)=>{
  const match=matches.current[value],root=transcript.current;if(!match||!root)return;
  const boundary=promptClipBoundary(match.range.commonAncestorContainer);
  if(boundary){
   const entry=promptClipEntry(boundary),clip=entry?.clip();
   if(entry&&clip&&entry.collapsed()&&rangeClippedBy(clip,match.range)){
    pendingReveal.current=match.key;
    entry.reveal(()=>{
     const key=pendingReveal.current;pendingReveal.current=null;
     if(!key||!openRef.current)return;
     const latest=matches.current.findIndex(candidate=>candidate.key===key);
     if(latest>=0)jump(latest);
    });
    return;
   }
  }
  const start=match.range.startContainer,startElement=start.nodeType===Node.ELEMENT_NODE?start as Element:start.parentElement;
  for(let element=startElement;element;element=element.parentElement)if(element instanceof HTMLDetailsElement&&!element.open)element.open=true;
  const node=match.range.startContainer.parentElement;
  if(node?.closest('[data-conversation-text^="artifact:"]')){
   beforeNavigateRef.current?.();
   node.scrollIntoView({block:'nearest',inline:'nearest',behavior:readMotionPolicy()==='full'?'smooth':'auto'});
  }else{
   const rect=match.range.getBoundingClientRect(),bounds=root.getBoundingClientRect();
   beforeNavigateRef.current?.();scrollConversation(root,root.scrollTop+rect.top-bounds.top-root.clientHeight/2+rect.height/2);
  }
  selected.current=match.key;setIndex(value);highlightConversation(root.ownerDocument,id,matches.current,value);navigateRef.current?.();
 },[transcript,id]);
 const close=useCallback(()=>{restoreFocus.current=true;setOpen(false);},[]);
 // No dependency array: transcript content is React-rendered by the owner, so every
 // message mutation already passes through a commit of this component's subtree.
 useLayoutEffect(()=>{
  const root=transcript.current;if(!root)return;
  if(open){const width=Math.floor(root.getBoundingClientRect().width);if(width>0)setBarMax(value=>value===width?value:width);}
  // Visibility-agnostic on purpose: split-tab switches keep the conversation
  // mounted but hidden, and its messages must still count — closing Find there
  // would discard the query and highlights (whereas a truly empty transcript
  // has no markers at all).
  const isEmpty=!root.querySelector('[data-message-id],[data-conversation-text],.message');
  setEmpty(previous=>previous===isEmpty?previous:isEmpty);
  if(isEmpty&&openRef.current)close();
 });
 useLayoutEffect(()=>{setOpen(false);setQuery('');selected.current=null;matches.current=[];setCount(0);setIndex(-1);pendingReveal.current=null;},[ownerKey]);
 const showFromShortcut=useRef<(element:HTMLElement|null)=>void>(()=>{});
 showFromShortcut.current=element=>{
  if(!open){opener.current=element;setOpen(true);return;}
  input.current?.focus();input.current?.select();
 };
 useLayoutEffect(()=>{
  const root=scope.current;
  if(!root||!active)return;
  return registerFindShortcut({scope:root,transcript,empty,extraRoot:headerTarget,show:element=>showFromShortcut.current(element)});
 },[active,empty,scope,transcript,headerTarget]);
 // Error-boundary recovery can replace the transcript element without any
 // commit from this sibling component, while the ref object itself remains
 // stable. Watch the stable owner scope for identity/connectivity changes and
 // version them into the scan effect below; otherwise Find keeps observing the
 // discarded transcript and never searches the recovered messages. Scope refs
 // can be unavailable during the first child layout pass, so attachment is a
 // lazy no-op on later renders rather than a one-shot mount attempt.
 const transcriptObserver=useRef<{root:HTMLElement;observer:MutationObserver}|null>(null);
 useLayoutEffect(()=>{
  const root=scope.current;
  if(!root||transcriptObserver.current?.root===root)return;
  transcriptObserver.current?.observer.disconnect();
  let attached=transcript.current,connected=attached?.isConnected??false;
  const observer=new MutationObserver(()=>{
   const next=transcript.current,nextConnected=next?.isConnected??false;
   if(next===attached&&nextConnected===connected)return;
   attached=next;connected=nextConnected;
   setTranscriptVersion(value=>value+1);
  });
  observer.observe(root,{childList:true,subtree:true});
  transcriptObserver.current={root,observer};
 });
 useLayoutEffect(()=>()=>{
  transcriptObserver.current?.observer.disconnect();
  transcriptObserver.current=null;
 },[transcriptObserver]);
 useLayoutEffect(()=>{
  if(open){input.current?.focus();return;}
  if(!restoreFocus.current)return;
  restoreFocus.current=false;
  const preferred=opener.current?.isConnected?opener.current:trigger.current;
  const viewport=transcript.current,root=scope.current;
  const target=preferred&&!preferred.matches(':disabled')&&!preferred.closest('[hidden],[inert]')?preferred
   :viewport&&viewport.tabIndex>=0?viewport:root?usableFocusable(root):undefined;
  target?.focus({preventScroll:true});
 },[open,scope,transcript]);
 useLayoutEffect(()=>{if(empty&&open)close();},[empty,open,close]);
 useLayoutEffect(()=>{
  const root=transcript.current;if(!root)return;
  if(!open||!active){highlightConversation(root.ownerDocument,id,[],-1);return;}
  const scan=()=>{
   const found=conversationRanges(root,query,includeSurfaces),changed=query!==lastQuery.current;
   const next=retainFindIndex(found.map(m=>m.key),changed?null:selected.current);
   matches.current=found;lastQuery.current=query;selected.current=found[next]?.key??null;
   setCount(found.length);setIndex(next);highlightConversation(root.ownerDocument,id,found,next);
   if(changed&&next>=0)jump(next);
  };
  scan();const stopScan=coalescedTranscriptScan(root,()=>Boolean(query),scan);
  return()=>{stopScan();highlightConversation(root.ownerDocument,id,[],-1);};
 },[open,active,query,includeSurfaces,ownerKey,transcript,transcriptVersion,id,jump]);
 const triggerButton=active?<button ref={trigger} type="button" className="quiet conversation-find-trigger" aria-label="Find in conversation" disabled={empty} aria-disabled={empty||undefined} aria-keyshortcuts={empty?undefined:ariaKeyShortcuts(['find-in-conversation'])} title={empty?'No messages to search':`Find in conversation (${shortcutKeys('Ctrl+F')})`} onClick={event=>{opener.current=event.currentTarget;setOpen(true);}}><Search size={14}/></button>:null;
 const bar=active?<div className={`conversation-find${frameMounted?' conversation-find-frame':''}`} style={barMax?{maxWidth:barMax}:undefined} role="search" aria-label="Find in conversation" onKeyDown={event=>{
  if(event.nativeEvent.isComposing||event.keyCode===229)return;
  if(matchesShortcut(event,chordFor('close-find'))){event.preventDefault();event.stopPropagation();close();}
  if(event.target===input.current&&matchesShortcut(event,chordFor('find-next-match'))){event.preventDefault();jump(nextFindIndex(index,1,count));}
  if(event.target===input.current&&matchesShortcut(event,chordFor('find-previous-match'))){event.preventDefault();jump(nextFindIndex(index,-1,count));}
 }}>
  <div className="conversation-find-row"><Search size={14}/><input ref={input} aria-label="Find phrase" value={query} onChange={event=>setQuery(event.target.value)} autoComplete="off" spellCheck={false}/>
   <span className="conversation-find-count" role="status" aria-live="polite">{query?count?`${index+1} of ${count}`:'No matches':'Find a phrase'}</span>
   <button type="button" className="quiet" aria-label="Previous match" disabled={!count} onClick={()=>jump(nextFindIndex(index,-1,count))}><ArrowUp size={14}/></button>
   <button type="button" className="quiet" aria-label="Next match" disabled={!count} onClick={()=>jump(nextFindIndex(index,1,count))}><ArrowDown size={14}/></button>
   <button type="button" className="quiet" aria-label="Close find" onClick={close}><X size={14}/></button>
  </div>
  <div className="conversation-find-scope"><Select aria-label="Find scope" value={includeSurfaces?'surfaces':'messages'} onValueChange={value=>setIncludeSurfaces(value==='surfaces')} options={[{value:'surfaces',label:'Messages + surfaces'},{value:'messages',label:'Messages only'}]}/>{onLoadEarlier&&<button className="quiet" type="button" disabled={historyPending||historyLimited} onClick={()=>{onLoadEarlier();input.current?.focus({preventScroll:true});}}>{historyLimited?'History limit reached':historyPending?'Loading older messages…':'Load older messages'}</button>}</div>
  {historyError&&<p role="alert">{historyError}</p>}
 </div>:null;
 return {open:active&&open,trigger:triggerButton,bar};
}

/** Reusable by ordinary, canvas and scoped transcript owners. No command/draft authority. */
export function ConversationFind(props:ConversationFindProps){
 const find=useConversationFindControls(props);
 if(props.active===false)return null;
 return <div className="conversation-find-owner">{find.open?find.bar:find.trigger}</div>;
}
