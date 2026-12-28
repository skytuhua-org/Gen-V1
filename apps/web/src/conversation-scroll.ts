import {createSpringValue} from './motion-spring';
import {readMotionPolicy,observeMotionPolicy} from './motion-policy';
import {captureReadingAnchor,resolveReadingTop,type ReadingAnchor,type ReadingMetric} from './conversation-reading-anchor';

export type ConversationPosition={top:number;tail:boolean};
export type ConversationAnchor={height:number;top:number};

type ScrollGeometry = Pick<HTMLElement, 'scrollHeight' | 'scrollTop'>;

/** Stage one anchor for the next commit, not for the lifetime of a page request. */
export function createHistoryAnchor() {
 let pending: { owner: string; element: ScrollGeometry; geometry: ConversationAnchor } | undefined;
 return {
  capture(owner: string, activeOwner: string, element: ScrollGeometry | null) {
   if (owner === activeOwner && element) pending = { owner, element, geometry: { height: element.scrollHeight, top: element.scrollTop } };
  },
  consume(owner: string, element: ScrollGeometry) {
   const anchor = pending;
   pending = undefined;
   if (anchor?.owner === owner && anchor.element === element) return anchor.geometry;
  },
 };
}


const scrollControllers=new WeakMap<HTMLElement,(top:number)=>ConversationPosition>();
/** Route a programmatic transcript scroll through the owning controller so a live tail-follow spring is interrupted before the write. */
export function scrollConversation(element:HTMLElement,top:number){
 const controller=scrollControllers.get(element);
 if(controller){controller(top);return;}
 element.scrollTop=Math.max(0,Math.min(Math.max(0,element.scrollHeight-element.clientHeight),top));
}

/** cubic-bezier(0.2, 0, 0, 1) as y(x): prompt navigation's only movement curve. */
const promptEase=(x:number)=>{
 const X=(t:number)=>((1.6*t-1.2)*t+0.6)*t,Y=(t:number)=>((-2*t+3)*t)*t;
 let t=x;
 for(let i=0;i<6;i++){const dx=X(t)-x;if(Math.abs(dx)<1e-6)return Y(t);const slope=4.8*t*t-2.4*t+0.6;if(Math.abs(slope)<1e-6)break;t-=dx/slope;}
 let lo=0,hi=1;t=x;
 while(hi-lo>1e-5){if(X(t)<x)lo=t;else hi=t;t=(lo+hi)/2;}
 return Y(t);
};

export type ReadingScrollOptions={
 readingRoot?:(owner:string)=>HTMLElement|null;
 onPositionChange?:(owner:string,position:{top:number;tail:false},reason:'reading-compensation')=>void;
};

type RetainedReading={anchor:ReadingAnchor;elements:{primary?:HTMLElement;next?:HTMLElement;previous?:HTMLElement}};

/** Own only tail-following scrolls. Reading history and user intent always win. */
export function createConversationScroll(element:HTMLElement,options?:ReadingScrollOptions){
 let thread='',following=false,disposed=false,ownedTop:number|undefined,dragging=false,nativePointer:number|undefined;
 // ANC03 opt-in reading compensation. Without a readingRoot option every path
 // below stays inert and the controller behaves exactly as before.
 let reading:RetainedReading|null=null,readingGeneration=0,pendingReadingFrame=0,readingRootObserved:HTMLElement|null=null;
 const geometryAttributeFilter=['hidden','inert','aria-hidden','class','style','open'];
 const maximum=()=>Math.max(0,element.scrollHeight-element.clientHeight);
 const nearTail=()=>maximum()-element.scrollTop<80;
 // Without anything to scroll, the wheel or a key says nothing about where the user wants to read.
 const fits=()=>maximum()<1;
 const write=(value:number)=>{element.scrollTop=Math.min(maximum(),Math.max(0,value));ownedTop=element.scrollTop;};
 let spring=createSpringValue(element.scrollTop,write);
 // A long prompt opened at the tail returns there when it is closed again without scrolling.
 let prompt:'none'|'open'|'closing'='none';
 let navFrame=0,navSettle:(()=>void)|null=null;
 const cancelNavigation=()=>{if(navFrame)cancelAnimationFrame(navFrame);navFrame=0;navSettle=null;};
 const cancelPendingReading=()=>{if(pendingReadingFrame)cancelAnimationFrame(pendingReadingFrame);pendingReadingFrame=0;};
 const interrupt=(internal?:boolean)=>{if(!internal)readingGeneration++;cancelPendingReading();cancelNavigation();spring.dispose();spring=createSpringValue(element.scrollTop,write);ownedTop=undefined;following=false;prompt='none';};
 const rowsOf=(root:HTMLElement):HTMLElement[]=>[...root.querySelectorAll<HTMLElement>('[data-message-id]')];
 const metricsOf=(rows:readonly HTMLElement[],base:number):ReadingMetric[]=>rows.map(row=>{const rect=row.getBoundingClientRect();return {id:row.dataset.messageId??'',top:rect.top-base,bottom:rect.bottom-base};});
 /** Bounded visibility check: the reading root up to the scrollport, never the document. */
 const visiblyMounted=(root:HTMLElement):boolean=>{
  if(!root.isConnected||!element.getClientRects().length||!element.contains(root))return false;
  for(let node:HTMLElement|null=root;node;node=node===element?null:node.parentElement){
   if(node.hidden||node.hasAttribute('inert')||node.getAttribute('aria-hidden')==='true')return false;
   if(!node.getClientRects().length)return false;
   if(node===element)break;
  }
  return true;
 };
 const scheduleReadingInvalidation=()=>{
  if(pendingReadingFrame||disposed||!options?.readingRoot||!reading)return;
  const generation=readingGeneration;
  pendingReadingFrame=requestAnimationFrame(()=>{pendingReadingFrame=0;if(generation===readingGeneration)invalidateReading();});
 };
 const readingMutations=options?.readingRoot?new MutationObserver(()=>scheduleReadingInvalidation()):null;
 const rebindReadingObservation=(root:HTMLElement)=>{
  if(!readingMutations)return;
  readingMutations.disconnect();readingRootObserved=root;
  // Geometry-affecting attributes are observed across the owner root subtree so
  // row-level equal-total-height movement invalidates; visibility attributes on
  // the bounded ancestor chain below catch owner hide/inert switches. Mutation
  // observation is cheap - the cost guards live in the rAF-batched validation.
  readingMutations.observe(root,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:geometryAttributeFilter});
  // The chain walk starts above the root: a second observe() call on the same
  // target replaces the first, so observing the root again here would wipe its
  // subtree coverage.
  for(let node:HTMLElement|null=root.parentElement;node;node=node===element?null:node.parentElement){
   readingMutations.observe(node,{attributes:true,attributeFilter:geometryAttributeFilter});
   if(node===element)break;
  }
 };
 /** Capture the current reading anchor. May walk mounted rows once; never per streamed byte. */
 const captureReading=()=>{
  if(!options?.readingRoot||!thread||disposed){reading=null;return;}
  const root=options.readingRoot(thread);
  if(!root||!visiblyMounted(root)){reading=null;return;}
  const rows=rowsOf(root),base=element.getBoundingClientRect().top;
  const anchor=captureReadingAnchor(thread,metricsOf(rows,base),element.clientHeight);
  if(!anchor){reading=null;return;}
  const byId=new Map(rows.map(row=>[row.dataset.messageId??'',row]));
  reading={anchor,elements:{
   primary:byId.get(anchor.primary.id),
   next:anchor.next?byId.get(anchor.next.id):undefined,
   previous:anchor.previous?byId.get(anchor.previous.id):undefined,
  }};
  if(readingRootObserved!==root)rebindReadingObservation(root);
 };
 const invalidateReading=()=>{
  if(disposed||!options?.readingRoot||!reading||!thread)return;
  const generation=readingGeneration;
  // Idle detached active owner only: tail following, drags and live controller
  // navigation never compensate.
  if(following||dragging||navFrame!==0||navSettle!==null)return;
  const root=options.readingRoot(thread);
  if(!root||!visiblyMounted(root)){reading=null;return;}
  const base=element.getBoundingClientRect().top;
  const measured:ReadingMetric[]=[];
  let survivors=0;
  for(const row of [reading.elements.primary,reading.elements.next,reading.elements.previous]){
   if(row&&row.isConnected&&root.contains(row)){
    const rect=row.getBoundingClientRect();
    measured.push({id:row.dataset.messageId??'',top:rect.top-base,bottom:rect.bottom-base});
    survivors++;
   }
  }
  if(!survivors){
   // All retained candidates disappeared: one full row walk rebuilds membership.
   measured.push(...metricsOf(rowsOf(root),base));
  }
  const resolved=resolveReadingTop(reading.anchor,measured,element.scrollTop,maximum());
  if(resolved===null){captureReading();return;}
  if(Math.abs(resolved-element.scrollTop)<=1)return;
  write(resolved);
  if(!disposed&&generation===readingGeneration)options.onPositionChange?.(thread,{top:element.scrollTop,tail:false},'reading-compensation');
  captureReading();
 };
 const follow=()=>{if(!disposed&&!dragging&&following)spring.to(maximum(),readMotionPolicy()!=='full'||document.visibilityState==='hidden'||!element.getClientRects().length);};
 const resized=()=>{if(prompt==='closing'&&nearTail()){prompt='none';following=true;}follow();scheduleReadingInvalidation();};
 const observed=new Set<Element>();
 const observer=new ResizeObserver(resized);
 observer.observe(element);
 const observeContent=()=>{
  const children=new Set(element.children);
  for(const child of observed)if(!children.has(child)){observer.unobserve(child);observed.delete(child);}
  for(const child of children)if(!observed.has(child)){observed.add(child);observer.observe(child);}
 };
 const wheel=(event:WheelEvent)=>{if(event.ctrlKey||fits())return;interrupt();if(event.deltaY>=0&&nearTail())following=true;};
 const touchStart=()=>{interrupt();};
 const touchEnd=()=>{following=nearTail();};
 const pointerDown=(event:PointerEvent)=>{
  // Ordinary button clicks should not detach a conversation from the tail.
  // The scrollbar and middle-button pan do constitute reading intent.
  if(dragging||event.button!==1&&!(event.target===element&&event.clientX>=element.getBoundingClientRect().left+element.clientWidth))return;
  nativePointer=event.pointerId;dragging=true;interrupt();
 };
 // Opening inline details is reading intent. Keep the reader in place when the content grows.
 const preserveDisclosurePosition=(event:MouseEvent)=>{
  if(!(event.target instanceof Element))return;
  const summary=event.target.closest('summary[data-preserve-reading-position]');
  if(summary?.parentElement instanceof HTMLDetailsElement && !summary.parentElement.open)interrupt();
  const toggle=event.target.closest('.up-disclosure-toggle');
  if(toggle?.getAttribute('aria-expanded')==='false'){const tail=following;interrupt();if(tail)prompt='open';}
  else if(toggle&&prompt==='open')prompt='closing';
 };
 const pointerEnd=(event:PointerEvent)=>{if(dragging&&nativePointer!==undefined&&event.pointerId===nativePointer){nativePointer=undefined;dragging=false;following=nearTail();}};
 const key=(event:KeyboardEvent)=>{
  if(event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||!['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(event.key))return;
  const target=event.target as HTMLElement|null;
  if(fits()||target?.closest?.('input,textarea,select,button,a,summary,[contenteditable="true"],[role="slider"]'))return;
  interrupt();
  const towardTail=['ArrowDown','PageDown','End'].includes(event.key)||(event.key===' '&&!event.shiftKey);
  if(towardTail&&nearTail())following=true;
 };
 const settleHidden=()=>{if(document.visibilityState!=='hidden')return;navSettle?.();if(following)spring.to(maximum(),true);};
 const selectionChanged=()=>{
  const selection=element.ownerDocument?.getSelection();
  if(selection&&!selection.isCollapsed&&(element.contains(selection.anchorNode)||element.contains(selection.focusNode)))interrupt();
 };
 const stopObservingMotion=observeMotionPolicy(policy=>{if(policy==='full')return;navSettle?.();if(following&&!dragging)spring.to(maximum(),true);});
 element.addEventListener('wheel',wheel,{passive:true});
 element.addEventListener('touchstart',touchStart,{passive:true});
 element.addEventListener('touchend',touchEnd,{passive:true});
 element.addEventListener('touchcancel',touchEnd,{passive:true});
 element.addEventListener('click',preserveDisclosurePosition);
 element.addEventListener('pointerdown',pointerDown);
 element.addEventListener('keydown',key);
 document.addEventListener('pointerup',pointerEnd);
 document.addEventListener('pointercancel',pointerEnd);
 document.addEventListener('visibilitychange',settleHidden);
 document.addEventListener('selectionchange',selectionChanged);
 const api={
  beginManualScroll(){if(!disposed){nativePointer=undefined;dragging=true;interrupt();}},
  scrollTo(top:number):ConversationPosition{
   if(!disposed&&Number.isFinite(top)){interrupt();element.scrollTop=Math.max(0,Math.min(maximum(),top));following=!dragging&&nearTail();}
   return {top:element.scrollTop,tail:following};
  },
  endManualScroll(){if(!disposed){nativePointer=undefined;dragging=false;following=nearTail();captureReading();}},
  update(id:string,position:ConversationPosition,anchor?:ConversationAnchor){
   if(disposed)return;
   observeContent();
   if(thread!==id){
    thread=id;interrupt();following=position.tail;spring.to(position.tail?maximum():position.top,true);
    if(!position.tail)captureReading();else reading=null;
   }
   else if(anchor){
    interrupt();following=position.tail;spring.to(anchor.top+element.scrollHeight-anchor.height,true);
    if(!position.tail)captureReading();else reading=null;
   }
   else follow();
  },
  remember():ConversationPosition|null{
   // Native input handlers cancel navigation before scroll delivery; events
   // observed while a controller move is still active are stale, not new intent.
   if(disposed||navFrame!==0||navSettle!==null||ownedTop!==undefined&&Math.abs(element.scrollTop-ownedTop)<1)return null;
   interrupt();following=nearTail();ownedTop=element.scrollTop;
   if(!following)captureReading();
   return {top:element.scrollTop,tail:following};
  },
  position():ConversationPosition{
   // A stale `following` (a scroll that no listener observed) must not
   // report tail=true: only claim the tail while the spring is catching
   // up or the view is actually near it.
   return {top:element.scrollTop,tail:fits()||following&&(spring.active||nearTail())};
  },
  jump():ConversationPosition{
   readingGeneration++;following=true;reading=null;cancelPendingReading();follow();return {top:maximum(),tail:true};
  },
  /** Controller-owned reading jump: interrupts pending tail motion and never
   * reattaches to the tail; an explicit jump()/user intent resumes normal
   * behavior. */
  jumpToReadingPosition(top:number):ConversationPosition{
   if(disposed)return {top:element.scrollTop,tail:false};
   interrupt();element.scrollTop=Math.max(0,Math.min(maximum(),top));ownedTop=element.scrollTop;
   captureReading();
   return {top:element.scrollTop,tail:false};
  },
  /** Prompt navigation: one cancellable controller-owned 220ms move. The caller
   * keeps the returned handle; every existing interrupt path also cancels it. */
  navigateTo(top:number,landed?:()=>void):{cancel:()=>void}|null{
   if(disposed||!Number.isFinite(top))return null;
   interrupt(true);
   const target=Math.max(0,Math.min(maximum(),top)),start=element.scrollTop,began=performance.now();
   const settle=()=>{if(navSettle!==settle)return;navSettle=null;if(navFrame){cancelAnimationFrame(navFrame);navFrame=0;}write(target);landed?.();};
   const step=(now:number)=>{
    navFrame=0;
    if(disposed)return;
    if(document.visibilityState==='hidden'||readMotionPolicy()!=='full'){settle();return;}
    const progress=Math.min(1,(now-began)/220);
    write(start+(target-start)*promptEase(progress));
    if(progress>=1){navSettle=null;landed?.();}
    else navFrame=requestAnimationFrame(step);
   };
   if(Math.abs(target-start)<1||document.visibilityState==='hidden'||readMotionPolicy()!=='full'){write(target);landed?.();return {cancel:()=>{}};}
   navSettle=settle;navFrame=requestAnimationFrame(step);
   return {cancel(){if(navSettle===settle)cancelNavigation();}};
  },
  /** Begin explicit navigation ownership: invalidates reading correction and
   * tail motion and returns the generation token endNavigation must match. */
  beginNavigation():number{
   if(disposed)return readingGeneration;
   interrupt();
   return readingGeneration;
  },
  /** End explicit navigation: only a live token records the actual position as
   * detached reading and recaptures the anchor there; stale tokens are null. */
  endNavigation(token:number):ConversationPosition|null{
   if(disposed||token!==readingGeneration)return null;
   following=false;ownedTop=element.scrollTop;
   captureReading();
   return {top:element.scrollTop,tail:false};
  },
  /** Read-only snapshot of the current retained reading anchor, if any. */
  readingAnchor():ReadingAnchor|null{
   return reading?{...reading.anchor,primary:{...reading.anchor.primary},...(reading.anchor.next?{next:{...reading.anchor.next}}:{}),...(reading.anchor.previous?{previous:{...reading.anchor.previous}}:{})}:null;
  },
  dispose(){
   if(disposed)return;disposed=true;scrollControllers.delete(element);cancelNavigation();cancelPendingReading();readingMutations?.disconnect();readingRootObserved=null;spring.dispose();observer.disconnect();observed.clear();
   element.removeEventListener('click',preserveDisclosurePosition);
   element.removeEventListener('wheel',wheel);element.removeEventListener('touchstart',touchStart);element.removeEventListener('touchend',touchEnd);element.removeEventListener('touchcancel',touchEnd);element.removeEventListener('pointerdown',pointerDown);element.removeEventListener('keydown',key);
   document.removeEventListener('pointerup',pointerEnd);document.removeEventListener('pointercancel',pointerEnd);document.removeEventListener('visibilitychange',settleHidden);document.removeEventListener('selectionchange',selectionChanged);stopObservingMotion();
  },
 };
 scrollControllers.set(element,api.scrollTo);
 return api;
}

/** Observe the viewport and its immediate content containers. Deeper mutations
 * still schedule a measurement, but cannot change which children we observe. */
export function observeConversationExtent(element:HTMLElement,schedule:()=>void,options?:{geometryAttributes?:boolean}):()=>void{
 const resize=new ResizeObserver(schedule);
 const observe=()=>{resize.disconnect();resize.observe(element);for(const child of element.children)resize.observe(child);};
 const mutation=new MutationObserver(records=>{
  if(records.some(record=>record.type==='childList'&&record.target===element))observe();
  schedule();
 });
 resize.observe(element);
 for(const child of element.children)resize.observe(child);
 if(options?.geometryAttributes)mutation.observe(element,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden','inert','aria-hidden','class','style','open']});
 else mutation.observe(element,{childList:true,subtree:true,characterData:true});
 return ()=>{resize.disconnect();mutation.disconnect();};
}
