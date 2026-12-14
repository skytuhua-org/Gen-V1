import {useEffect,useId,useLayoutEffect,useRef,useState,type KeyboardEvent,type CSSProperties} from 'react';
import {ArrowLeft,ArrowUpRight,Bell,Bot,Check,Circle,Inbox,RefreshCw,Search,TriangleAlert,X} from 'lucide-react';
import type {AttentionItem} from '../../../packages/contracts/attention.ts';
import {Select} from '../../../packages/ui-shell/Select';
import {shownColumns,oneColumn} from '../../../third-party/vespin/inbox-columns.ts';
import {InboxList,InboxItemRow,InboxPane} from '../../../third-party/vespin/inbox-presentation.tsx';
import {projectColor} from './project-colors';
import {formatLocalDateTime,type TimeFormat} from './time-format';
import './agent-inbox.css';

type Filter='all'|'needs-you'|'unread'|'completed';
const filters=[{value:'all',label:'All'},{value:'needs-you',label:'Needs you'},{value:'unread',label:'Unread'},{value:'completed',label:'Completed'}];
const needsYou=(item:AttentionItem)=>item.actionable||item.state==='failed';
export const inboxFooterHint=(item:AttentionItem)=>item.actionable?'Answer or review the current request there.':item.state==='resolved'?'This request has already been resolved.':item.state==='failed'?'Read what went wrong, then open the conversation to retry.':'Read the result and its supporting evidence.';
const labels:Record<AttentionItem['state'],string>={'needs-input':'Needs your input','needs-review':'Review change',completed:'Finished',failed:'Needs attention',resolved:'Resolved'};
const age=(value:string)=>{const minutes=Math.max(0,Math.floor((Date.now()-Date.parse(value))/60_000));return minutes<1?'now':minutes<60?minutes+'m':minutes<1440?Math.floor(minutes/60)+'h':Math.floor(minutes/1440)+'d';};

/** Scoped adaptation of Vespin's list/reader composition; canonical Gen actions stay in their thread. */
export interface InboxViewProps {attention:{items:AttentionItem[];unread:number;error:string;refresh():Promise<void>;markRead(id:string):Promise<void>;markUnread(id:string):Promise<void>};onOpenThread:(threadId:string)=>void|Promise<void>;emptyTitle?:string;emptyMessage?:string;projectColorFor?:(projectId?:string)=>string|undefined;timeFormat?:TimeFormat}
export function InboxView({attention,onOpenThread,emptyTitle,emptyMessage,projectColorFor,timeFormat='system'}:InboxViewProps){
 const [filter,setFilter]=useState<Filter>('all'),[query,setQuery]=useState(''),[chosen,setChosen]=useState<string>(),[pinned,setPinned]=useState<string|null>(null),[explicitDismissed,setExplicitDismissed]=useState(false),[single,setSingle]=useState(false),[actionError,setActionError]=useState(''),root=useRef<HTMLElement>(null),reader=useRef<HTMLElement>(null),rows=useRef(new Map<string,HTMLButtonElement>()),heading=useId(),actionVersion=useRef(0),markTimer=useRef<ReturnType<typeof setTimeout>>(undefined);
 type FocusRequest={instance:number;intent:number;interaction:number;kind:'return'|'reader'|'membership';requestedId:string;source:'back'|'escape'|'choose'|'removal';priorVisibleIds:string[];priorIndex:number;expectedNode?:HTMLElement};
 // The last actually focused owned source: a registered row or the reader
 // pane. Rows and reader controls are the only sources; sections are sources
 // too but never destinations, and toolbar/search controls are neither — focus
 // resting on them is a real user destination that recovery must never move.
 const ownedSource=useRef<{kind:'row';id:string}|{kind:'reader'}|null>(null);
 const chosenRef=useRef<string|undefined>(undefined),instanceGeneration=useRef(0),intentGeneration=useRef(0),interactionGeneration=useRef(0),focusFrame=useRef<number|undefined>(undefined),focusRequest=useRef<FocusRequest|undefined>(undefined),committedVisibleIds=useRef<string[]>([]),committedListSignature=useRef<string|undefined>(undefined);
 const searchInput=useRef<HTMLInputElement>(null);
 const clearSearch=()=>{setPinned(null);setQuery('');searchInput.current?.focus();};
 useEffect(()=>()=>{clearTimeout(markTimer.current);actionVersion.current++;instanceGeneration.current++;interactionGeneration.current++;if(focusFrame.current!==undefined)cancelAnimationFrame(focusFrame.current);focusFrame.current=undefined;focusRequest.current=undefined;},[]);
 const [,setTick]=useState(0);
 useEffect(()=>{const id=setInterval(()=>setTick(t=>t+1),30_000);return()=>clearInterval(id);},[]);
 const [showAll,setShowAll]=useState(false);
 const seenIds=useRef<Set<string>>(new Set()),primedRows=useRef(false),expandFocus=useRef<string>(undefined),capButton=useRef<HTMLButtonElement>(null);
 const visible=attention.items.filter(item=>(filter==='all'||filter==='needs-you'&&needsYou(item)||filter==='unread'&&!item.read||filter==='completed'&&(item.state==='completed'||item.state==='resolved'))&&`${item.title} ${item.summary} ${labels[item.state]}`.toLowerCase().includes(query.toLowerCase().trim())),pinnedItem=filter==='unread'&&pinned?attention.items.find(item=>item.id===pinned):undefined;
 if(pinnedItem&&!visible.some(item=>item.id===pinnedItem.id))visible.push(pinnedItem);
 const renderCap=showAll?Infinity:200,capped=visible.length>renderCap,rendered=capped?visible.slice(0,renderCap):visible;
 const selected=visible.find(item=>item.id===chosen),columns=explicitDismissed?'list':shownColumns(single,selected?.id);
 useLayoutEffect(()=>{if(visible.length)primedRows.current=true;for(const item of visible)seenIds.current.add(item.id);});
 useLayoutEffect(()=>{if(!expandFocus.current)return;const row=rows.current.get(expandFocus.current);expandFocus.current=undefined;if(row){row.focus();row.scrollIntoView({block:'nearest'});}});
 useEffect(()=>{const node=root.current;if(!node)return;const measure=(width:number)=>{if(width>0)setSingle(was=>oneColumn(width,was));};measure(node.getBoundingClientRect().width);const observer=new ResizeObserver(entries=>{if(entries[0])measure(entries[0].contentRect.width);});observer.observe(node);return()=>observer.disconnect();},[]);
 useLayoutEffect(()=>{
  const ids=rendered.map(item=>item.id),signature=rendered.map(item=>[item.id,item.title,item.summary,item.updatedAt,item.read,item.state,item.actionable,item.kind].join('\u0000')).join('\u0001'),prior=committedListSignature.current;
  if(prior!==undefined&&prior!==signature)interactionGeneration.current++;
  // Membership recovery detection compares against the pre-commit order, so
  // capture it before overwriting. React unmounts a focused node in the
  // mutation phase, so by this layout effect a removed owned source has
  // already stranded focus on <body>; a real user destination anywhere
  // (inside or outside the inbox) means the removal did not strand focus
  // and recovery must not fire.
  const orderBefore=committedVisibleIds.current;
  committedVisibleIds.current=ids;committedListSignature.current=signature;
  const source=ownedSource.current;
  const removedRow=source?.kind==='row'&&orderBefore.includes(source.id)&&!ids.includes(source.id)?source.id:undefined;
  const removedReader=source?.kind==='reader'&&chosenRef.current&&orderBefore.includes(chosenRef.current)&&!ids.includes(chosenRef.current)?chosenRef.current:undefined;
  const removedId=removedRow??removedReader;
  if(removedId&&orderBefore.length){
   const active=document.activeElement;
   // Recovery must resolve against the pre-removal order: the committed ids
   // were already overwritten above, and without the override the removed
   // row's index is lost and the next/previous scan starts from the wrong end.
   if(!active||active===document.body)requestFocus('membership',removedId,'removal',orderBefore);
  }
 });
 useEffect(()=>{
  const node=root.current;if(!node)return;
  const track=(event:FocusEvent)=>{
   const target=event.target as HTMLElement|null;
   if(!target)return;
   if(reader.current&&(target===reader.current||reader.current.contains(target))){ownedSource.current={kind:'reader'};return;}
   // Rows register their main pressable button, but row meta controls (the
   // read toggle) live in the enclosing li outside that button — owned sources
   // are anything inside the row element.
   for(const [id,el] of rows.current){const rowEl=el.closest('.ui-list-row');if(rowEl?.contains(target)){ownedSource.current={kind:'row',id};return;}}
  };
  node.addEventListener('focusin',track);
  return()=>node.removeEventListener('focusin',track);
 },[]);
 useEffect(()=>{
  const invalidate=()=>{interactionGeneration.current++;},hide=()=>{if(document.hidden)invalidate();};
  window.addEventListener('keydown',invalidate,true);window.addEventListener('pointerdown',invalidate,true);window.addEventListener('focusin',invalidate,true);window.addEventListener('wheel',invalidate,true);window.addEventListener('blur',invalidate);document.addEventListener('visibilitychange',hide);
  return()=>{window.removeEventListener('keydown',invalidate,true);window.removeEventListener('pointerdown',invalidate,true);window.removeEventListener('focusin',invalidate,true);window.removeEventListener('wheel',invalidate,true);window.removeEventListener('blur',invalidate);document.removeEventListener('visibilitychange',hide);};
 },[]);
 const requestFocus=(kind:FocusRequest['kind'],requestedId:string,source:FocusRequest['source'],orderOverride?:string[])=>{
  const intent=++intentGeneration.current,interaction=interactionGeneration.current;
  const order=orderOverride??committedVisibleIds.current;
  focusRequest.current={instance:instanceGeneration.current,intent,interaction,kind,requestedId,source,priorVisibleIds:[...order],priorIndex:order.indexOf(requestedId),expectedNode:kind==='return'?rows.current.get(requestedId):undefined};
  if(focusFrame.current!==undefined)cancelAnimationFrame(focusFrame.current);
  focusFrame.current=requestAnimationFrame(()=>{
   focusFrame.current=undefined;
   const request=focusRequest.current;
   if(!request||request.instance!==instanceGeneration.current||request.intent!==intentGeneration.current||request.interaction!==interactionGeneration.current||document.hidden)return;
   const owner=root.current;if(!owner?.isConnected||owner.getClientRects().length===0)return;
   const eligible=(node:HTMLElement|undefined|null,expected?:HTMLElement):node is HTMLElement=>Boolean(node&&node.isConnected&&owner.contains(node)&&!(node as HTMLButtonElement).disabled&&!node.closest('[hidden],[inert]')&&(node as HTMLElement).getClientRects().length>0&&(!expected||node===expected));
   let target:HTMLElement|undefined;
   if(request.kind==='reader'){
    const pane=reader.current;
    if(!eligible(pane)||chosenRef.current!==request.requestedId)return;
    target=pane;
   }else{
    // INB03 order: the requested row itself when still eligible, then next,
    // previous and first in the captured order, then the named Search Inbox
    // input and the visible enabled Refresh inbox button. Rejection leaves
    // present focus alone; sections and scroll containers are never targets.
    const row=(id:string,expected?:HTMLElement)=>eligible(rows.current.get(id),expected)?rows.current.get(id):undefined;
    target=row(request.requestedId,request.kind==='return'?request.expectedNode:undefined);
    if(!target){
     const order=request.priorVisibleIds,index=Math.max(0,request.priorIndex);
     for(let i=index+1;i<order.length&&!target;i++)target=row(order[i]);
     for(let i=index-1;i>=0&&!target;i--)target=row(order[i]);
     if(!target)target=row(committedVisibleIds.current[0]);
    }
    if(!target&&eligible(searchInput.current))target=searchInput.current;
    if(!target&&eligible(refreshButton.current))target=refreshButton.current;
    if(!target)return;
   }
   focusRequest.current=undefined;
   target.focus({preventScroll:true});
   if(request.kind!=='reader'){
    // Reveal minimally and immediately within the inbox scroller only — no
    // smooth scroll, centering, or document movement.
    const scroller=target.closest('.inbox-tasks-scroll');
    if(scroller){
     const rowRect=target.getBoundingClientRect(),scrollRect=scroller.getBoundingClientRect();
     if(rowRect.top<scrollRect.top)scroller.scrollTop-=scrollRect.top-rowRect.top;
     else if(rowRect.bottom>scrollRect.bottom)scroller.scrollTop+=rowRect.bottom-scrollRect.bottom;
    }
   }
  });
 };
 const activeReads=useRef(new Map<string,Promise<void>>()),unreadWrites=useRef(new Map<string,Promise<void>>());
 const [,setWriteTick]=useState(0),bumpWrites=()=>setWriteTick(tick=>tick+1);
 const act=(work:()=>void|Promise<void>,version=++actionVersion.current)=>{
  const request=Promise.resolve().then(work);
  void request.then(()=>{if(version===actionVersion.current)setActionError('');},cause=>{if(version===actionVersion.current)setActionError(cause instanceof Error?cause.message:String(cause));});
  return request;
 };
 const recordRead=(id:string,version:number)=>{
  const pending=activeReads.current.get(id);
  const request=act(()=>pending??attention.markRead(id),version);if(pending)return;activeReads.current.set(id,request);bumpWrites();
  const finish=()=>{activeReads.current.delete(id);bumpWrites();};void request.then(finish,finish);
 };
 const markUnread=(id:string)=>{
  clearTimeout(markTimer.current);
  // An explicit unread must be the last write, even if the delayed read already started.
  const read=activeReads.current.get(id),request=act(async()=>{await read?.catch(()=>{});await attention.markUnread(id);});
  unreadWrites.current.set(id,request);bumpWrites();
  const finish=()=>{unreadWrites.current.delete(id);bumpWrites();};void request.then(finish,finish);
  return request;
 };
 // The reader action is reversible and immediate: an unread item offers Mark read with no
 // auto-read delay, and it cancels the pending delayed write so it cannot double-write.
 const markReadNow=(id:string)=>{clearTimeout(markTimer.current);recordRead(id,++actionVersion.current);};
 // Arrow-key traversal calls choose() per step; only the settled selection
 // earns a mark-read write, so coalesce rapid choices into one request.
 const choose=(item:AttentionItem,focusReader=false)=>{const version=++actionVersion.current;chosenRef.current=item.id;setChosen(item.id);setPinned(item.id);setExplicitDismissed(false);setActionError('');clearTimeout(markTimer.current);if(!item.read)markTimer.current=setTimeout(()=>recordRead(item.id,version),500);if(focusReader&&single)requestFocus('reader',item.id,'choose');};
 const back=(source:'back'|'escape'='back')=>{const id=chosenRef.current;actionVersion.current++;chosenRef.current=undefined;clearTimeout(markTimer.current);setChosen(undefined);setPinned(null);setExplicitDismissed(true);setActionError('');if(id)requestFocus('return',id,source);};
 const keyboard=(event:KeyboardEvent<HTMLElement>)=>{const native=event.nativeEvent;if(event.defaultPrevented||native.isComposing||native.keyCode===229||(event.target as HTMLElement).closest('input,textarea,select,[role=combobox],[role=listbox],[contenteditable=true]'))return;
  const inReader=Boolean((event.target as HTMLElement).closest('.inbox-view-items'));
  const focusSelectedRow=()=>{const row=chosenRef.current?rows.current.get(chosenRef.current):undefined;const target=row??capButton.current??rows.current.values().next().value;target?.focus();target?.scrollIntoView({block:'nearest'});};
  if(event.key==='Escape'){
   // Two-column mode keeps the item open: Escape inside the reader only returns
   // focus to its row. Single-column item mode keeps the existing back() behavior.
   if(inReader&&columns!=='item'){if(chosenRef.current){event.preventDefault();event.stopPropagation();focusSelectedRow();}return;}
   if(chosenRef.current){event.preventDefault();event.stopPropagation();back('escape');}return;}
  if(inReader&&event.key==='ArrowLeft'){if(chosenRef.current){event.preventDefault();focusSelectedRow();}return;}
  if((event.key==='ArrowRight'||event.key==='l')&&!inReader){
   // Direct route into the reader from the already-selected row. Two-column mode
   // only moves focus; one-column list mode opens the reader like Enter/onPress (#3096).
   const pressed=(event.target as HTMLElement).closest('.ui-list-row-main'),focusedId=pressed?[...rows.current.entries()].find(([,node])=>node===pressed)?.[0]:undefined;
   if(focusedId&&focusedId===chosenRef.current){
    if(columns==='both'){event.preventDefault();reader.current?.focus();}
    else if(columns==='list'){const item=rendered.find(entry=>entry.id===focusedId);if(item){event.preventDefault();choose(item,true);}}}
   return;}
  const direction=event.key==='ArrowDown'||event.key==='j'?1:event.key==='ArrowUp'||event.key==='k'?-1:0;if(!direction&&event.key!=='Home'&&event.key!=='End')return;event.preventDefault();
  const pressed=(event.target as HTMLElement).closest('.ui-list-row-main'),focusedId=pressed?[...rows.current.entries()].find(([,node])=>node===pressed)?.[0]:undefined;
  const index=rendered.findIndex(item=>item.id===(focusedId??chosenRef.current)),next=event.key==='Home'?0:event.key==='End'?rendered.length-1:Math.max(0,Math.min(rendered.length-1,index<0?direction>0?0:rendered.length-1:index+direction)),item=rendered[next];if(item){choose(item);const row=rows.current.get(item.id);if(columns!=='item'){row?.focus();row?.scrollIntoView({block:'nearest'});}}};
 const sourceLabels:Record<AttentionItem['kind'],string>={request:'Question',operation:'Change review','thread-completed':'Task result','thread-failed':'Task needs attention'};
 const hasItems=attention.items.length>0;
 const error=actionError||attention.error;
 const reconnecting=!actionError&&error==='Inbox is reconnecting…';
 const empty=<div className="agent-inbox-empty"><Inbox size={27}/><h3>{hasItems?'Nothing matches':emptyTitle??'You are all caught up'}</h3><p>{hasItems?'Try another view or search.':emptyMessage??'Questions, reviews and task results will appear here.'}</p>{hasItems&&<button type="button" className="quiet inbox-filter-reset" onClick={()=>{setFilter('all');clearSearch();}}>Clear search and filter</button>}</div>;
 const [markingAll,setMarkingAll]=useState(false);
 const [refreshing,setRefreshing]=useState(false),[refreshedAt,setRefreshedAt]=useState<number|null>(null);
 const errorRef=useRef(attention.error);errorRef.current=attention.error;
 useEffect(()=>{if(refreshedAt===null)return;const timer=setTimeout(()=>setRefreshedAt(null),2400);return()=>clearTimeout(timer);},[refreshedAt]);
 // refresh() reports failure through attention.error rather than rejecting, so the post-refresh
 // error decides the confirmation wording; errorRef reads the store value after the await settles.
 const refreshButton=useRef<HTMLButtonElement>(null),retryButton=useRef<HTMLButtonElement>(null),refocusRefresh=useRef(false),returnRetryFocus=useRef(false);
 // Re-enabling is a React state commit after the work settles, so focus restoration waits for
 // refreshing to clear; focusing a still-disabled button is a silent no-op.
 useEffect(()=>{if(!refreshing&&refocusRefresh.current){refocusRefresh.current=false;if(document.activeElement===root.current?.querySelector('.inbox-list-head'))refreshButton.current?.focus();}},[refreshing]);
 useLayoutEffect(()=>{
  if(refreshing||!returnRetryFocus.current)return;
  returnRetryFocus.current=false;
  const target=retryButton.current??(columns==='item'?reader.current:refreshButton.current);
  if(target&&target.ownerDocument.activeElement===target.ownerDocument.body)target.focus({preventScroll:true});
 },[columns,refreshing]);
 const onRefresh=()=>{
  if(refreshing)return;
  refocusRefresh.current=document.activeElement===refreshButton.current;
  // Disabling the focused button would strand focus on <body>, cutting keyboard events off from
  // the inbox for the whole flight; hand it to the adjacent filter control until the refresh settles.
  if(refocusRefresh.current)(root.current?.querySelector('.inbox-list-head') as HTMLElement|null)?.focus();
  setRefreshing(true);
  const finish=()=>setRefreshing(false);
  void act(async()=>{
   let failed=false;
   try{await attention.refresh();failed=Boolean(errorRef.current);}
   catch(cause){setRefreshedAt(-1);throw cause;}
   setRefreshedAt(failed?-1:Date.now());
  }).then(finish,finish);
 };
 const refreshFeedback=refreshedAt===null?null:refreshedAt===-1?'Refresh failed':(()=>{const time=new Date(refreshedAt);return 'Updated '+String(time.getHours()).padStart(2,'0')+':'+String(time.getMinutes()).padStart(2,'0');})();
 const markAllRead=()=>{
  const unreadItems=attention.items.filter(item=>!item.read);
  if(!unreadItems.length||markingAll)return;
  setMarkingAll(true);
  void act(async()=>{
   const settled=await Promise.allSettled(unreadItems.map(item=>attention.markRead(item.id)));
   await attention.refresh();
   const failed=settled.find(entry=>entry.status==='rejected');
   if(failed)throw (failed as PromiseRejectedResult).reason;
  }).finally(()=>setMarkingAll(false));
 };
 const head=<header className="ui-toolbar inbox-list-head" data-place="inbox" tabIndex={-1}><h2 id={heading}>Inbox</h2>{(attention.unread>0||refreshFeedback)&&<span className="inbox-unread-count" aria-live="polite" aria-label={refreshFeedback?undefined:attention.unread+' unread'}><span key={refreshFeedback??attention.unread}>{refreshFeedback??attention.unread}</span></span>}<div className="inbox-view-controls"><Select aria-label="Inbox filter" value={filter} options={filters} onValueChange={value=>{setPinned(null);setFilter(value as Filter);}}/>{attention.unread>0&&<button type="button" className="quiet" aria-label="Mark all as read" disabled={markingAll} onClick={markAllRead}>{markingAll?"Marking…":"Mark all read"}</button>}<button type="button" className="icon-button" aria-label="Refresh inbox" title={refreshing?'Refreshing\u2026':'Refresh inbox'} disabled={refreshing} aria-busy={refreshing||undefined} onClick={onRefresh} ref={refreshButton}><RefreshCw size={14} aria-hidden="true" className={refreshing?'spinning':undefined}/></button></div></header>;
 const search=<search className="inbox-search"><div className="inbox-search-field"><Search size={14} aria-hidden="true"/><input ref={searchInput} type="search" placeholder="Search inbox" aria-label="Search Inbox" value={query} onChange={event=>{setPinned(null);setQuery(event.target.value);}} onKeyDown={event=>{if(event.key==='Escape'&&query&&!event.nativeEvent.isComposing&&event.nativeEvent.keyCode!==229){event.preventDefault();event.stopPropagation();clearSearch();}}}/>{query&&<button type="button" className="inbox-search-clear" aria-label="Clear search" title="Clear search" onClick={clearSearch}><X size={11} aria-hidden="true"/></button>}</div></search>;

 const toolbar=selected?<header className="ui-toolbar inbox-item-toolbar" data-place="inbox-item">{single&&<button type="button" className="quiet" onClick={()=>back()}><ArrowLeft size={14}/>Inbox</button>}<span className="inbox-item-crumb"><Bot size={13}/>{sourceLabels[selected.kind]}</span><span className="inbox-item-toolbar-actions">{(()=>{const updating=activeReads.current.has(selected.id)||unreadWrites.current.has(selected.id);return selected.read?<button type="button" className="quiet" aria-label="Mark as unread" disabled={updating} aria-disabled={updating||undefined} title={updating?'Updating read state':undefined} onClick={()=>void markUnread(selected.id)}><Circle size={12}/>Mark unread</button>:<button type="button" className="quiet" aria-label="Mark as read" disabled={updating} aria-disabled={updating||undefined} title={updating?'Updating read state':undefined} onClick={()=>markReadNow(selected.id)}><Check size={12}/>Mark read</button>;})()}</span></header>:null;
 const footer=selected?<div className="agent-inbox-answer"><button type="button" className="primary" onClick={()=>{void act(()=>onOpenThread(selected.destination.threadId));}}>Open conversation<ArrowUpRight size={14}/></button><small>{inboxFooterHint(selected)}</small></div>:null;
 return <section className="agent-inbox inbox-view" aria-label="Agent inbox" ref={root} data-columns={columns} onKeyDown={keyboard}>
  <InboxList label="Inbox items" hidden={columns==='item'} head={head} search={search} empty={!visible.length} note={!visible.length?empty:capped?<button type="button" className="inbox-render-cap" ref={capButton} onClick={()=>{expandFocus.current=visible[renderCap]?.id;setShowAll(true);}}>{`Show all ${visible.length} items`}</button>:undefined}>
   {rendered.map(item=><InboxItemRow key={item.id} pressRef={node=>{if(node)rows.current.set(item.id,node);else rows.current.delete(item.id);}} title={item.title} description={<>{item.actionable&&<Bell size={11}/>}<span>{item.summary}</span></>} lead={{icon:<span className="inbox-holder-mark" style={{'--inbox-project':item.state==='failed'?'var(--danger)':projectColorFor?projectColorFor(item.projectId):projectColor({kind:'local'},item.projectId)} as CSSProperties}>{item.state==='failed'?<TriangleAlert size={13}/>:item.state==='completed'||item.state==='resolved'?<Check size={13}/>:<Bot size={13}/>}</span>,label:sourceLabels[item.kind]}} meta={<><button type="button" className="inbox-row-read-toggle" aria-label={item.read?"Mark as unread":"Mark as read"} title={item.read?"Mark as unread":"Mark as read"} onClick={event=>{event.stopPropagation();if(item.read)void markUnread(item.id);else void recordRead(item.id,++actionVersion.current);}}>{item.read?<Circle size={11}/>:<Check size={12}/>}</button><time dateTime={item.updatedAt}>{age(item.updatedAt)}</time></>} unread={!item.read} current={chosen===item.id} muted={item.state==='completed'||item.state==='resolved'} state={item.state} className={primedRows.current&&!seenIds.current.has(item.id)?'row-enter':undefined} label={`${item.title}, ${labels[item.state]}${!item.read?', unread':''}`} onPress={()=>choose(item,true)}/>)}
  </InboxList>
  {!explicitDismissed&&<InboxPane title={selected?.title} hidden={columns==='list'} toolbar={toolbar} paneRef={reader} footer={footer} empty={<div className="agent-inbox-empty"><Inbox size={29}/><h3>Select an item</h3><p>Read it here, then open its conversation when needed.</p></div>}>
   {selected&&<div className="inbox-canonical-message" key={selected.id}><div className="inbox-message-meta"><span data-state={selected.state}>{labels[selected.state]}</span><time dateTime={selected.updatedAt}>{formatLocalDateTime(selected.updatedAt,timeFormat,undefined,{dateStyle:'medium',timeStyle:'short'})}</time></div><p>{selected.summary}</p></div>}
  </InboxPane>}
  {error&&<div className="agent-inbox-error" data-tone={reconnecting?'info':'danger'}>
   <span data-tone={reconnecting?'info':'danger'} role={reconnecting?'status':'alert'} aria-atomic="true">{error}</span>
   {!reconnecting&&<button ref={retryButton} type="button" className="agent-inbox-retry" disabled={refreshing} onClick={event=>{
    returnRetryFocus.current=event.currentTarget.ownerDocument.activeElement===event.currentTarget;
    onRefresh();
   }}>Retry</button>}
  </div>}
 </section>;
}
