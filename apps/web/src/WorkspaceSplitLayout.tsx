import {isComposing,useListNavigation} from '../../../packages/ui-shell/list-navigation';
import {createContext,useCallback,useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type DragEvent,type KeyboardEvent,type MouseEvent as ReactMouseEvent,type PointerEvent as ReactPointerEvent,type ReactNode} from 'react';
import type {SurfaceRef} from '../../../packages/contracts/workspace.ts';
import type {SplitDropEdge,SplitWorkspaceLayout,SplitWorkspaceNode} from '../../../packages/contracts/split-workspace.ts';
import {minimumSplitSize,minimumViewSize,splitDropEdge,splitPaneIds} from '../../../packages/core/split-workspace-layout.ts';
import {chatBounds,clampChatRect,resizeChatRect,type ChatRect,type ChatViewport} from '../../../packages/ui-shell/chat-layout.ts';
import {ChevronDown,ChevronLeft,ChevronRight,GripVertical,MoreHorizontal} from 'lucide-react';
import {ActionMenu} from '../../../packages/ui-shell/ActionMenu';
import {Popover} from '../../../packages/ui-shell/Popover';
import {Select} from '../../../packages/ui-shell/Select';
import {ChatHeaderTargetContext} from '../../../packages/ui-shell/ChatView';
import {readMotionPolicy} from './motion-policy';
import './workspace-split.css';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

const GEN_THREAD_DRAG_TYPE='application/x-gen-thread';
const GEN_VIEW_DRAG_TYPE='application/x-gen-workspace-view';
export interface WorkspaceSplitLayoutProps {
 layout:SplitWorkspaceLayout;
 onCommand:(type:string,payload:Record<string,unknown>)=>Promise<unknown>;
 renderView:(view:SurfaceRef,active:boolean)=>ReactNode;
 onActiveViewsChange?:(workspaceId:string,viewIds:string[])=>void;
 title?:(view:SurfaceRef)=>string;
 onDropThread?:(threadId:string,paneId:string,edge:SplitDropEdge,outer?:boolean)=>Promise<void>;
 editorOptions?:{id:string;title:string}[];
 onSelectEditor?:(kind:string,paneId:string)=>Promise<void>;
 prepare?:()=>Promise<void>;
 showHistory?:boolean;
 toolDock?:boolean;
 className?:string;
 floating?:Record<string,ChatRect>;
 onReturnFloat?:(view:SurfaceRef)=>void;
 onDetachView?:(view:SurfaceRef,rect?:ChatRect)=>void;
 onMoveFloat?:(viewId:string,rect:ChatRect)=>void;
 onRaiseFloat?:(viewId:string)=>void;
 onDockFloat?:(view:SurfaceRef,paneId:string,edge:SplitDropEdge,outer?:boolean)=>void|Promise<void>;
 emptyMainPaneId?:string;
}
interface SlotRect {left:number;top:number;width:number;height:number}
interface ResizeGesture {pointerId:number;splitId:string;axis:'horizontal'|'vertical';start:number;span:number;ratio:number;currentRatio:number;minimum:number;maximum:number;revision:number;element:HTMLElement;splitEl:HTMLElement|null}
interface CornerGesture {pointerId:number;paneId:string;x:number;y:number;element:HTMLElement;revision:number}
function ThreadHeaderSlot({paneId,onTarget,...props}:{paneId:string;onTarget:(paneId:string,target:HTMLDivElement|null)=>void;draggable:boolean;onDragStart:(event:DragEvent<HTMLDivElement>)=>void;onDragEnd:()=>void}){
 const ref=useCallback((node:HTMLDivElement|null)=>onTarget(paneId,node),[paneId,onTarget]);
 return <div {...props} ref={ref} className="split-thread-header"/>;
}
const edgeLabel:Record<SplitDropEdge,string>={left:'Left',right:'Side by side',top:'Above',bottom:'Below',center:'Open as tab'};
const defaultTitle=(view:SurfaceRef)=>view.kind==='thread'?'Conversation':view.kind.replaceAll('-',' ');


/** Enqueue layout commands in order; only a directly adjacent resize is superseded. */
export function enqueueSplitCommand<T extends {kind:'resize'|'op'}>(queued:readonly T[],entry:T):T[]{
 if(entry.kind==='resize'&&queued.at(-1)?.kind==='resize')return [...queued.slice(0,-1),entry];
 return [...queued,entry];
}

/** Clamp bounds a divider accepts along its axis: 5% floors, raised by each subtree's minimum size. */
export function splitBounds(layout:SplitWorkspaceLayout,node:Extract<SplitWorkspaceNode,{kind:'split'}>,span:number):{low:number;high:number}{
 const horizontal=node.axis==='horizontal',first=minimumSplitSize(layout,node.first),second=minimumSplitSize(layout,node.second);
 return{low:Math.max(.05,(horizontal?first.width:first.height)/span),high:Math.min(.95,1-(horizontal?second.width:second.height)/span)};
}

const percent=(value:number)=>Math.round(value*10000)/100;

function hasStackedPanes(node:SplitWorkspaceNode):boolean{
 return node.kind==='split'&&(node.axis==='vertical'||hasStackedPanes(node.first)||hasStackedPanes(node.second));
}

function keepFloatVisible(rect:ChatRect,viewport:ChatViewport):ChatRect{
 if(viewport.width<=0||viewport.height<=0)return rect;const bounds=chatBounds(viewport);
 return rect.x>=bounds.left&&rect.y>=bounds.top&&rect.x+rect.width<=bounds.right&&rect.y+rect.height<=bounds.bottom?rect:clampChatRect(rect,viewport);
}

/** True while a view renders inside a pane narrower than 480px. Views read it to compact chrome their own styles cannot reach (placeholder text, labelled buttons). */
export const PaneCompactContext=createContext(false);

/** View bodies keep one stable DOM parent; layout changes only reposition their slots. */
export function WorkspaceSplitLayout({layout,onCommand,renderView,onActiveViewsChange,title=defaultTitle,onDropThread,editorOptions=[],onSelectEditor,prepare,toolDock=false,className='',floating,onReturnFloat,onDetachView,onMoveFloat,onRaiseFloat,onDockFloat,emptyMainPaneId}:WorkspaceSplitLayoutProps){
 const root=useRef<HTMLDivElement>(null),slots=useRef(new Map<string,HTMLDivElement>()),splitEls=useRef(new Map<string,HTMLDivElement>()),resize=useRef<ResizeGesture|null>(null),corner=useRef<CornerGesture|null>(null),cornerDragged=useRef(false),cornerInvoked=useRef<string|null>(null),pending=useRef(false),draggingView=useRef<SurfaceRef|null>(null),lastFocus=useRef<HTMLElement|null>(null),pendingEmptyChoice=useRef<string|null>(null);
 const splitHeaderAnimation=useRef<Animation|null>(null),cancelHeaderMotion=useRef<(()=>void)|null>(null);
 useEffect(()=>()=>{cancelHeaderMotion.current?.();splitHeaderAnimation.current?.cancel();},[]);
 const keyPreview=useRef<{splitId:string;ratio:number;element:HTMLDivElement}|null>(null),keyTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const[rects,setRects]=useState<Record<string,SlotRect>>({}),[splitRects,setSplitRects]=useState<Record<string,SlotRect>>({}),[size,setSize]=useState({width:0,height:0}),[previewRatio,setPreviewRatio]=useState<{id:string;ratio:number}|null>(null),[drop,setDropState]=useState<{paneId:string;edge:SplitDropEdge;outer?:boolean;joinFrom?:string;label?:string}|null>(null),[busy,setBusy]=useState(false),[errors,setErrors]=useState<{id:number;text:string}[]>([]),[menuPane,setMenuPane]=useState<string|null>(null),[emptyMenuPane,setEmptyMenuPane]=useState<string|null>(null),[dragging,setDragging]=useState(false),[tabMenu,setTabMenu]=useState<string|null>(null);
 const strips=useRef(new Map<string,HTMLDivElement>()),[overflowed,setOverflowed]=useState<Record<string,boolean>>({}),lastActive=useRef<Record<string,string|undefined>>({});
 // Commands always carry the freshest committed revision, not the frozen prop
 // from the render that built them.
 const layoutRef=useRef(layout),commandRevision=useRef(layout.revision);
 if(layoutRef.current.id!==layout.id)commandRevision.current=layout.revision;
 else if(layout.revision>commandRevision.current)commandRevision.current=layout.revision;
 layoutRef.current=layout;
 const queued=useRef<{action:()=>Promise<unknown>;flush:boolean;kind:'resize'|'op';owner:string;generation:number}[]>([]),errorSeq=useRef(0),queueGeneration=useRef(0),queueAlive=useRef(true);
 const queueCurrent=(entry:{owner:string;generation:number})=>queueAlive.current&&entry.owner===layoutRef.current.id&&entry.generation===queueGeneration.current;
 const revisionConflict=(cause:unknown)=>cause instanceof Error&&((cause as{code?:string}).code==='WORKSPACE_CHANGED'||/revision/i.test(cause.message));
 const pushError=(cause:unknown)=>{const raw=cause instanceof Error?cause.message:typeof cause==='string'?cause:'The layout could not be saved. Your views are retained.';const text=revisionConflict(cause)?"Couldn't apply that change because the layout changed. Try again.":raw;setErrors(list=>list.some(item=>item.text===text)?list:[...list,{id:++errorSeq.current,text}]);};
 const dropRef=useRef<{paneId:string;edge:SplitDropEdge;outer?:boolean;joinFrom?:string;label?:string}|null>(null);
 const setDrop=useCallback((next:{paneId:string;edge:SplitDropEdge;outer?:boolean;joinFrom?:string;label?:string}|null)=>{const cur=dropRef.current;if(cur===next||(cur&&next&&cur.paneId===next.paneId&&cur.edge===next.edge&&cur.outer===next.outer&&cur.joinFrom===next.joinFrom&&cur.label===next.label))return;dropRef.current=next;setDropState(next);},[]);
 const resizeFrame=useRef(0),floatFrame=useRef(0),pendingFloatPoint=useRef<{x:number;y:number}|null>(null);
 const[floatRects,setFloatRects]=useState<Record<string,ChatRect>>({});
 const[headerTargets,setHeaderTargets]=useState<Record<string,HTMLDivElement|null>>({});
 const setHeaderTarget=useCallback((paneId:string,target:HTMLDivElement|null)=>setHeaderTargets(current=>current[paneId]===target?current:{...current,[paneId]:target}),[]);
 const[floatMenu,setFloatMenu]=useState<string|null>(null),[dockedPreview,setDockedPreview]=useState<string|null>(null),[floatStatuses,setFloatStatuses]=useState<Record<string,string>>({});
 // Structural focus placement: a one-shot record written when a keyboard or menu
 // user initiates a structural command, resolved once after the committed pane
 // tree renders. Keeps focus inside the workspace instead of dropping to body.
 const pendingFocus=useRef<{kind:string;paneId?:string;viewId?:string;beforePaneIds?:string[]}|null>(null);
 const[focusStatus,setFocusStatus]=useState('');
 const focusStatusTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 useEffect(()=>()=>{if(focusStatusTimer.current)clearTimeout(focusStatusTimer.current);},[]);
 const announceFocus=useCallback((text:string)=>{setFocusStatus(text);if(focusStatusTimer.current)clearTimeout(focusStatusTimer.current);focusStatusTimer.current=setTimeout(()=>setFocusStatus(''),1000);},[]);
 const floatDragged=useRef(false);
 const floatGripAnchor=useRef<HTMLElement|null>(null),floatMenuContent=useRef<HTMLDivElement|null>(null),floatMenuItem=useRef<HTMLButtonElement|null>(null);
 const dockedFloatCleanup=useRef<(()=>void)|null>(null);
 const floatStatusTimers=useRef(new Map<string,{announced:number;text?:string;trailing?:ReturnType<typeof setTimeout>;clear?:ReturnType<typeof setTimeout>}>()),focusRestoreInProgress=useRef(false),keyboardFocusMode=useRef(false),keyboardDockTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const setFloatStatus=useCallback((viewId:string,text:string)=>setFloatStatuses(current=>text?{...current,[viewId]:text}:(()=>{const next={...current};delete next[viewId];return next;})()),[]);
 const announceFloatStatus=useCallback((viewId:string,text:string)=>{
  const now=Date.now(),entry=floatStatusTimers.current.get(viewId)??{announced:0};entry.text=text;floatStatusTimers.current.set(viewId,entry);
  if(entry.clear)clearTimeout(entry.clear);entry.clear=setTimeout(()=>setFloatStatus(viewId,''),1000);
  const emit=()=>{entry.announced=Date.now();entry.trailing=undefined;setFloatStatus(viewId,entry.text??text);};
  if(now-entry.announced>=250)emit();
  else if(!entry.trailing)entry.trailing=setTimeout(emit,250-(now-entry.announced));
 },[setFloatStatus]);
 useEffect(()=>()=>{for(const entry of floatStatusTimers.current.values()){if(entry.trailing)clearTimeout(entry.trailing);if(entry.clear)clearTimeout(entry.clear);}if(keyboardDockTimer.current)clearTimeout(keyboardDockTimer.current);},[]);
 const floatGesture=useRef<{viewId:string;mode:'move'|'resize';pointerId:number;startX:number;startY:number;startRect:ChatRect;element:HTMLElement;el:HTMLElement|null;rect:ChatRect;docked?:SurfaceRef;sourceRect?:ChatRect}|null>(null);
 const floatRectOf=(viewId:string)=>{const rect=floatRects[viewId]??floating?.[viewId];return rect?keepFloatVisible(rect,size):undefined;};
 const floatSurfaceEl=(g:NonNullable<typeof floatGesture.current>)=>{if(!g.el){for(const node of root.current?.querySelectorAll<HTMLElement>('.split-surface')??[])if(node.dataset.splitView===g.viewId){g.el=node;break;}}return g.el;};
 const paintFloatRect=(el:HTMLElement,rect:ChatRect)=>{el.style.left=`${rect.x}px`;el.style.top=`${rect.y}px`;el.style.width=`${rect.width}px`;el.style.height=`${rect.height}px`;};
 const releaseFloat=useCallback(()=>{cancelAnimationFrame(floatFrame.current);floatFrame.current=0;pendingFloatPoint.current=null;const g=floatGesture.current;floatGesture.current=null;if(g&&g.element.hasPointerCapture?.(g.pointerId))g.element.releasePointerCapture(g.pointerId);dockedFloatCleanup.current?.();dockedFloatCleanup.current=null;setDragging(false);},[]);
 const cancelFloat=useCallback(()=>{const g=floatGesture.current;if(!g)return;setDrop(null);releaseFloat();if(g.el){const viewport=root.current?.getBoundingClientRect();paintFloatRect(g.el,!g.docked&&viewport?keepFloatVisible(g.sourceRect??g.startRect,{width:viewport.width,height:viewport.height}):g.startRect);}setDockedPreview(null);if(g.docked)setFloatRects(current=>{const next={...current};delete next[g.viewId];return next;});},[releaseFloat,setDrop]);
 useLayoutEffect(()=>{cancelFloat();},[layout.id,layout.revision,size.width,size.height,cancelFloat]);
 const beginFloat=(event:ReactPointerEvent<HTMLElement>,viewId:string,mode:'move'|'resize')=>{if(event.button!==0||event.isPrimary===false||busy||pending.current||floatGesture.current||resize.current||corner.current)return;const sourceRect=floatRects[viewId]??floating?.[viewId],rect=floatRectOf(viewId);if(!sourceRect||!rect)return;floatDragged.current=false;event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);setDragging(true);floatGesture.current={viewId,mode,pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,startRect:rect,element:event.currentTarget,el:event.currentTarget.closest('.split-surface'),rect,sourceRect};};
 // Preview a docked drag without writing placement until the owning release.
 const beginDockedFloat=(event:ReactPointerEvent<HTMLElement>,view:SurfaceRef,paneId:string)=>{if(!onDetachView||event.button!==0||event.isPrimary===false||busy||pending.current||floatGesture.current||resize.current||corner.current)return;event.preventDefault();floatDragged.current=false;const slot=rects[paneId],basis=root.current?.getBoundingClientRect();let startRect:ChatRect;if(slot&&size.width>0&&slot.width>size.width*.65){const w=Math.min(slot.width,Math.max(420,Math.round(size.width*.58))),h=Math.min(slot.height,Math.max(400,Math.round(size.height*.78))),px=basis?event.clientX-basis.left-w*.5:slot.left,py=basis?event.clientY-basis.top-16:slot.top;startRect=clampChatRect({x:px,y:py,width:w,height:h},{width:size.width,height:size.height});}else{startRect=slot?{x:slot.left,y:slot.top,width:slot.width,height:slot.height}:clampChatRect({x:48,y:48,width:480,height:680},{width:size.width,height:size.height});}event.currentTarget.setPointerCapture(event.pointerId);setDragging(true);floatGesture.current={viewId:view.id,mode:'move',pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,startRect,element:event.currentTarget,el:null,rect:startRect,docked:view};const asReact=(e:globalThis.PointerEvent)=>e as unknown as ReactPointerEvent<HTMLElement>;const move=(e:globalThis.PointerEvent)=>moveFloat(asReact(e)),up=(e:globalThis.PointerEvent)=>{if(floatGesture.current?.pointerId!==e.pointerId)return;releaseDocked();endFloat(asReact(e));},cancel=(e:globalThis.PointerEvent)=>{if(floatGesture.current?.pointerId!==e.pointerId)return;releaseDocked();cancelFloat();},releaseDocked=()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',cancel);};dockedFloatCleanup.current=releaseDocked;window.addEventListener('pointermove',move);window.addEventListener('pointerup',up);window.addEventListener('pointercancel',cancel);};
 const flushFloatFrame=()=>{
  floatFrame.current=0;
  const g=floatGesture.current,pt=pendingFloatPoint.current;if(!g||!pt)return;
  const dx=pt.x-g.startX,dy=pt.y-g.startY;
  if(g.mode==='move'&&onDockFloat){const target=locateDropAt(pt.x,pt.y);const dockable=target&&target.edge!=='center'&&fitSplit(target.paneId,target.edge,target.outer,layout.views[g.viewId])?target:null;setDrop(dockable);}
  const next=g.mode==='move'?{...g.startRect,x:g.startRect.x+dx,y:g.startRect.y+dy}:{...g.startRect,width:g.startRect.width+dx,height:g.startRect.height+dy};
  g.rect=clampChatRect(next,{width:size.width,height:size.height});
  const el=floatSurfaceEl(g);if(el)paintFloatRect(el,g.rect);
 };
 const moveFloat=(event:ReactPointerEvent<HTMLElement>)=>{const g=floatGesture.current;if(!g||g.pointerId!==event.pointerId)return;const dx=event.clientX-g.startX,dy=event.clientY-g.startY;if(g.mode==='move'&&!floatDragged.current&&Math.hypot(dx,dy)<3)return;const firstDockedMove=g.docked&&!floatDragged.current;floatDragged.current=true;pendingFloatPoint.current={x:event.clientX,y:event.clientY};if(firstDockedMove){if(onDockFloat){const target=locateDropAt(event.clientX,event.clientY);const dockable=target&&target.edge!=='center'&&fitSplit(target.paneId,target.edge,target.outer,layout.views[g.viewId])?target:null;setDrop(dockable);}const next={...g.startRect,x:g.startRect.x+dx,y:g.startRect.y+dy};g.rect=clampChatRect(next,{width:size.width,height:size.height});setFloatRects(current=>({...current,[g.viewId]:g.rect}));setDockedPreview(g.viewId);const el=floatSurfaceEl(g);if(el)paintFloatRect(el,g.rect);return;}if(!floatFrame.current)floatFrame.current=requestAnimationFrame(flushFloatFrame);};
 const endFloat=(event:ReactPointerEvent<HTMLElement>)=>{
  const g=floatGesture.current;if(!g||g.pointerId!==event.pointerId)return;const dx=event.clientX-g.startX,dy=event.clientY-g.startY,moved=g.mode==='resize'?(dx!==0||dy!==0):floatDragged.current||Math.hypot(dx,dy)>=3;
  const target=g.mode==='move'&&moved&&onDockFloat?locateDropAt(event.clientX,event.clientY):null,dock=target&&target.edge!=='center'&&fitSplit(target.paneId,target.edge,target.outer,layout.views[g.viewId])?target:null;setDrop(null);
  const next=g.mode==='move'?{...g.startRect,x:g.startRect.x+dx,y:g.startRect.y+dy}:{...g.startRect,width:g.startRect.width+dx,height:g.startRect.height+dy},rect=moved?clampChatRect(next,{width:size.width,height:size.height}):g.startRect;floatDragged.current=moved;if(!g.docked&&!moved){cancelFloat();return;}releaseFloat();
  if(g.docked){if(!moved)return;const view=g.docked;setFloatRects(current=>({...current,[view.id]:rect}));setDockedPreview(view.id);if(g.el)paintFloatRect(g.el,rect);void run(async()=>{try{if(dock&&onDockFloat)await onDockFloat(view,dock.paneId,dock.edge,dock.outer);else await onDetachView?.(view,rect);}finally{setDockedPreview(null);setFloatRects(current=>{const next={...current};delete next[view.id];return next;});}},false);return;}
  if(dock&&onDockFloat){const view=layout.views[g.viewId];if(view){pendingFocus.current={kind:'dock',viewId:view.id};onDockFloat(view,dock.paneId,dock.edge,dock.outer);}return;}
  if(g.el&&moved)paintFloatRect(g.el,rect);setFloatRects(current=>({...current,[g.viewId]:rect}));onMoveFloat?.(g.viewId,rect);
 };
 const keyFloat=(event:KeyboardEvent<HTMLElement>,viewId:string)=>{
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home'].includes(event.key)||isComposing(event)||event.altKey||event.ctrlKey||event.metaKey)return;
  const rect=floatRectOf(viewId);
  if(!rect||!size.width||!size.height)return;
  event.preventDefault();event.stopPropagation();
  if(busy||pending.current||floatGesture.current||resize.current||corner.current)return;
  const viewport={width:size.width,height:size.height},step=event.shiftKey?32:8,dx=event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0,dy=event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0;
  const bounds=chatBounds(viewport),next=event.key==='Home'?clampChatRect({...rect,x:bounds.right-rect.width,y:bounds.bottom-rect.height},viewport):clampChatRect({...rect,x:rect.x+dx,y:rect.y+dy},viewport);
  if(next.x===rect.x&&next.y===rect.y)return;
  setFloatRects(current=>({...current,[viewId]:next}));
  announceFloatStatus(viewId,`Window position ${Math.round(next.x)} across, ${Math.round(next.y)} down.`);
  onMoveFloat?.(viewId,next);
 };
 const keyFloatResize=(event:KeyboardEvent<HTMLElement>,viewId:string)=>{
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)||isComposing(event)||event.altKey||event.ctrlKey||event.metaKey)return;
  const rect=floatRectOf(viewId);
  if(!rect||!size.width||!size.height)return;
  event.preventDefault();event.stopPropagation();
  if(busy||pending.current||floatGesture.current||resize.current||corner.current)return;
  const step=event.shiftKey?32:8;
  const dx=event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0;
  const dy=event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0;
  const next=resizeChatRect(rect,'se',dx,dy,size);
  if(next.width===rect.width&&next.height===rect.height)return;
  setFloatRects(current=>({...current,[viewId]:next}));
  announceFloatStatus(viewId,`Window size ${Math.round(next.width)} by ${Math.round(next.height)} pixels.`);
  onMoveFloat?.(viewId,next);
 };
 useEffect(()=>{const escape=(event:globalThis.KeyboardEvent)=>{if(event.key==='Escape'){if(floatGesture.current){event.preventDefault();cancelFloat();}setFloatMenu(null);}};const blur=()=>{cancelFloat();setFloatMenu(null);};window.addEventListener('keydown',escape);window.addEventListener('blur',blur);return()=>{window.removeEventListener('keydown',escape);window.removeEventListener('blur',blur);cancelFloat();};},[cancelFloat]);
 useEffect(()=>{const keyboard=(event:globalThis.KeyboardEvent)=>{if(event.key==='Tab'||event.key.startsWith('Arrow')||event.key==='Home'||event.key==='End')keyboardFocusMode.current=true;},pointer=()=>{keyboardFocusMode.current=false;};window.addEventListener('keydown',keyboard,true);window.addEventListener('pointerdown',pointer,true);return()=>{window.removeEventListener('keydown',keyboard,true);window.removeEventListener('pointerdown',pointer,true);};},[]);
 const minimum=minimumSplitSize(layout);
 const narrow=size.width>0&&(size.width<minimum.width||(!toolDock&&size.width<700)
  ||(size.height<minimum.height&&(toolDock||hasStackedPanes(layout.root))));
 const topBar=0;
 useEffect(()=>{if(menuPane&&(!layout.panes[menuPane]||layout.panes[menuPane].collapsed||narrow&&layout.focusedPaneId!==menuPane))setMenuPane(null);},[menuPane,layout.panes,layout.focusedPaneId,narrow]);
 // A menu the corner button opened returns focus to that corner on close.
 useEffect(()=>{if(menuPane||!cornerInvoked.current)return;const paneId=cornerInvoked.current;cornerInvoked.current=null;{const target=root.current?.querySelector<HTMLElement>(`[data-split-pane="${paneId}"] .split-corner`);if(target){focusRestoreInProgress.current=true;try{target.focus();}finally{focusRestoreInProgress.current=false;}}}},[menuPane]);
 useEffect(()=>{if(emptyMenuPane&&(!layout.panes[emptyMenuPane]||layout.panes[emptyMenuPane].collapsed||narrow&&layout.focusedPaneId!==emptyMenuPane))setEmptyMenuPane(null);},[emptyMenuPane,layout.panes,layout.focusedPaneId,narrow]);
 const measure=useCallback(()=>{
  const host=root.current;if(!host)return;const basis=host.getBoundingClientRect(),next:Record<string,SlotRect>={};
  for(const[id,slot]of slots.current){const rect=slot.getBoundingClientRect();next[id]={left:rect.left-basis.left,top:rect.top-basis.top,width:rect.width,height:rect.height};}
  const splits:Record<string,SlotRect>={};
  for(const[id,el]of splitEls.current){const rect=el.getBoundingClientRect();splits[id]={left:rect.left-basis.left,top:rect.top-basis.top,width:rect.width,height:rect.height};}
  setSize(current=>current.width===basis.width&&current.height===basis.height?current:{width:basis.width,height:basis.height});
  setRects(current=>JSON.stringify(current)===JSON.stringify(next)?current:next);
  setSplitRects(current=>JSON.stringify(current)===JSON.stringify(splits)?current:splits);
 },[]);
 useLayoutEffect(()=>{measure();const observer=new ResizeObserver(measure);if(root.current)observer.observe(root.current);for(const slot of slots.current.values())observer.observe(slot);for(const el of splitEls.current.values())observer.observe(el);return()=>observer.disconnect();},[layout.root,layout.panes,narrow,measure]);
 const clearQueuedCommands=useCallback(()=>{queueGeneration.current++;queued.current=[];},[]);
 useEffect(()=>{queueAlive.current=true;return()=>{queueAlive.current=false;clearQueuedCommands();};},[clearQueuedCommands]);
 const recordCommandResult=(result:unknown)=>{
  if(!result||typeof result!=='object'||!('revision' in result)||typeof result.revision!=='number'||!('root' in result)||!('panes' in result))return;
  if('id' in result&&result.id!==layoutRef.current.id)return;
  commandRevision.current=Math.max(commandRevision.current,result.revision);
 };
 const run=useCallback(async(action:()=>Promise<unknown>,flush=true,kind:'resize'|'op'='op')=>{
  const entry={action,flush,kind,owner:layoutRef.current.id,generation:queueGeneration.current};
  // Preserve every structural command in FIFO order. Only adjacent resize
  // commits coalesce, because their newest ratio supersedes the prior preview.
  if(pending.current){
   queued.current=enqueueSplitCommand(queued.current,entry);
   return;
  }
  if(!queueCurrent(entry))return;
  pending.current=true;
  // Busy controls go :disabled, which drops their focus to <body>; restore it
  // to the element that was focused when the action began once busy clears.
  const focusHost=document.activeElement instanceof HTMLElement?document.activeElement:null;
  setBusy(true);
  try{
   if(flush)await prepare?.();
   try{recordCommandResult(await action());}catch(cause){
    // One automatic refresh + retry on a revision conflict; the action thunk
    // re-reads the newest acknowledged revision so the retry sends the new base.
    if(revisionConflict(cause)&&queueCurrent(entry)){await prepare?.();if(!queueCurrent(entry))throw cause;recordCommandResult(await action());}else throw cause;
   }
  }catch(cause){if(queueAlive.current)pushError(cause);}
  finally{
   pending.current=false;
   if(queueAlive.current){
    setBusy(false);setDrop(null);
    if(focusHost)requestAnimationFrame(()=>{if(document.activeElement===document.body&&focusHost.isConnected){focusRestoreInProgress.current=true;try{focusHost.focus({preventScroll:true});}finally{focusRestoreInProgress.current=false;}}});
   }
   let held:typeof entry|undefined;
   while(queued.current.length){
    const next=queued.current.shift()!;
    if(queueCurrent(next)){held=next;break;}
   }
   if(held)void run(held.action,held.flush,held.kind);
  }
 },[prepare]);
 const baseRevision=()=>Math.max(layoutRef.current.revision,commandRevision.current);
 const send=(type:string,payload:Record<string,unknown>,flush=true)=>{if(payload.preserveFocus===true)pendingFocus.current=null;return run(()=>onCommand(type,{...payload,baseRevision:baseRevision()}),flush,type==='pane.resize'?'resize':'op');};
 const cancelKeyResize=useCallback(()=>{const preview=keyPreview.current;if(keyTimer.current){clearTimeout(keyTimer.current);keyTimer.current=null;}keyPreview.current=null;if(preview)setPreviewRatio(current=>current?.id===preview.splitId?null:current);},[]);
 const cancel=useCallback(()=>{clearQueuedCommands();cancelAnimationFrame(resizeFrame.current);resizeFrame.current=0;if(resize.current){const clamped=Math.max(resize.current.minimum,Math.min(resize.current.maximum,resize.current.ratio));resize.current.splitEl?.style.setProperty('--split-ratio',String(resize.current.ratio));resize.current.element.setAttribute('aria-valuenow',String(percent(clamped)));}for(const gesture of [resize.current,corner.current]){if(gesture&&gesture.element.hasPointerCapture?.(gesture.pointerId))gesture.element.releasePointerCapture(gesture.pointerId);}resize.current=null;corner.current=null;cancelKeyResize();if(keyboardDockTimer.current){clearTimeout(keyboardDockTimer.current);keyboardDockTimer.current=null;}setPreviewRatio(null);setDrop(null);setDragging(false);},[setDrop,clearQueuedCommands,cancelKeyResize]);
 useLayoutEffect(()=>()=>{if(keyTimer.current){clearTimeout(keyTimer.current);keyTimer.current=null;}keyPreview.current=null;},[layout.id]);
 useLayoutEffect(()=>{const preview=keyPreview.current;if(preview&&(!preview.element.isConnected||!preview.element.getClientRects().length))cancelKeyResize();},[layout.root,narrow,cancelKeyResize]);
 useEffect(()=>{const escape=(event:globalThis.KeyboardEvent)=>{if(event.key==='Escape'&&(resize.current||corner.current||drop||keyPreview.current)){event.preventDefault();cancel();}};const blur=()=>{if(resize.current||corner.current||keyPreview.current)cancel();};window.addEventListener('keydown',escape);window.addEventListener('blur',blur);return()=>{window.removeEventListener('keydown',escape);window.removeEventListener('blur',blur);};},[cancel,drop]);
 useEffect(()=>{cancel();},[layout.id,cancel]);
 // Overflow affordance: re-measure whenever the layout changes; the observer tracks
 // container resize plus tab-content growth (new tabs, longer titles).
 useEffect(()=>{
  const measureOverflow=()=>setOverflowed(prev=>{const next:Record<string,boolean>={};for(const[id,node]of strips.current)next[id]=node.scrollWidth>node.clientWidth+1;return Object.keys(next).length===Object.keys(prev).length&&Object.entries(next).every(([id,value])=>prev[id]===value)?prev:next;});
  const observer=new ResizeObserver(measureOverflow);
  for(const node of strips.current.values()){observer.observe(node);for(const child of node.children)observer.observe(child);}
  measureOverflow();return()=>observer.disconnect();
 },[layout]);
 // Keep the active tab revealed only when activation changes, so user scrolling is never overridden.
 useEffect(()=>{for(const[paneId,pane]of Object.entries(layout.panes)){if(lastActive.current[paneId]===pane.activeViewId)continue;lastActive.current[paneId]=pane.activeViewId;if(pane.activeViewId)strips.current.get(paneId)?.querySelector<HTMLElement>('[role=tab][aria-selected="true"]')?.scrollIntoView({inline:'nearest',block:'nearest'});}},[layout.panes]);
 const reducedMotion=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
 const scrollTabs=(paneId:string,direction:1|-1)=>{const node=strips.current.get(paneId);node?.scrollBy({left:direction*Math.max(60,node.clientWidth*0.75),behavior:reducedMotion()?'auto':'smooth'});};
 const tabStripKey=(event:KeyboardEvent<HTMLDivElement>,paneId:string)=>{if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;event.preventDefault();const buttons=Array.from(strips.current.get(paneId)?.querySelectorAll<HTMLButtonElement>('[role=tab]')??[]);const next=buttons[buttons.indexOf(event.target as HTMLButtonElement)+(event.key==='ArrowRight'?1:-1)];next?.focus();};
 const fitSplit=(paneId:string,edge:SplitDropEdge,outer=false,incoming?:SurfaceRef|'thread')=>{
  const slot=outer?{width:size.width,height:size.height-topBar}:rects[paneId];if(!slot)return false;const pane=layout.panes[paneId],view=pane?.activeViewId?layout.views[pane.activeViewId]:undefined,minimum=outer?minimumSplitSize(layout):minimumViewSize(view),horizontal=edge==='left'||edge==='right';
  const added=incoming==='thread'?{width:320,height:220}:minimumViewSize(incoming);
  return horizontal?slot.width>=minimum.width+added.width+6:slot.height>=minimum.height+added.height+6;
 };
 const splitPane=(paneId:string,edge:SplitDropEdge='right',view?:SurfaceRef,outer=false)=>{
  if(!fitSplit(paneId,edge,outer,view)){pushError('Make this area larger before splitting it.');return Promise.resolve();}
  pendingFocus.current={kind:'split',beforePaneIds:Object.keys(layout.panes)};
  const viewId=layout.panes[paneId]?.activeViewId;
  const findHeader=()=>viewId?root.current?.querySelector<HTMLElement>(`[data-split-view="${CSS.escape(viewId)}"] .chat-view-header[aria-label]`)??root.current?.querySelector<HTMLElement>(`[data-split-pane="${CSS.escape(paneId)}"] .split-thread-header>.chat-view-header[aria-label]`):null;
  const previousWidth=findHeader()?.getBoundingClientRect().width??0;
  return run(async()=>{
   await onCommand('pane.split',{paneId,newPaneId:'pane-'+crypto.randomUUID(),splitId:'split-'+crypto.randomUUID(),axis:edge==='left'||edge==='right'?'horizontal':'vertical',before:edge==='left'||edge==='top',...(view?{view}:{}),...(outer?{outer:true}:{}),baseRevision:baseRevision()});
   if(!previousWidth||(edge!=='left'&&edge!=='right')||readMotionPolicy()!=='full')return;
   // The portaled conversation header can remount when the layout changes, so the
   // observer must watch the stable pane element and re-query the live header.
   const paneElement=root.current?.querySelector<HTMLElement>(`[data-split-pane="${CSS.escape(paneId)}"]`);
   if(!paneElement)return;
   cancelHeaderMotion.current?.();
   // The command settles before the slot observer applies the new pane width.
   const observer=new ResizeObserver(()=>{
    if(resize.current||readMotionPolicy()!=='full'){cancel();return;}
    const header=findHeader();
    if(!header)return;
    const width=header.getBoundingClientRect().width;
    if(!width||width>=previousWidth)return;
    cancel();
    if(![440,520].some(threshold=>previousWidth>=threshold&&width<threshold))return;
    splitHeaderAnimation.current?.cancel();
    splitHeaderAnimation.current=header.querySelector('.breadcrumb')?.animate([{opacity:.78},{opacity:1}],{duration:150,easing:'ease-out'})??null;
   });
   const timer=setTimeout(()=>cancel(),1500);
   const cancel=()=>{clearTimeout(timer);observer.disconnect();cancelHeaderMotion.current=null;};
   cancelHeaderMotion.current=cancel;
   observer.observe(paneElement);
  });
 };
 const locateDropAt=(clientX:number,clientY:number)=>{
  const host=root.current;if(!host)return null;const box=host.getBoundingClientRect(),x=clientX-box.left,y=clientY-box.top;
  const entry=Object.entries(rects).find(([paneId,rect])=>(!narrow||paneId===layout.focusedPaneId)&&rect.width>0&&rect.height>0&&x>=rect.left&&x<=rect.left+rect.width&&y>=rect.top-36&&y<=rect.top+rect.height);
  if(!entry)return null;const[paneId,rect]=entry,outerEdge:SplitDropEdge|undefined=!narrow?(x<16?'left':x>box.width-16?'right':y>box.height-16?'bottom':y<topBar+20?'top':undefined):undefined;return{paneId,edge:y<rect.top+36?'center':(outerEdge??splitDropEdge({x:x-rect.left,y:y-rect.top,width:rect.width,height:rect.height})),...(outerEdge?{outer:true}:{})};
 };
 const locateDrop=(event:DragEvent<HTMLDivElement>)=>locateDropAt(event.clientX,event.clientY);
 const recognized=(event:DragEvent)=>Array.from(event.dataTransfer.types).some(type=>type===GEN_THREAD_DRAG_TYPE||type===GEN_VIEW_DRAG_TYPE);
 const dragOver=(event:DragEvent<HTMLDivElement>)=>{if(!recognized(event))return;event.preventDefault();event.dataTransfer.dropEffect='move';const destination=locateDrop(event);
  // The preview must use the same minimum-fit validation as the commit: an impossible
  // edge split shows no hint (center move/join stays usable).
  if(destination&&destination.edge!=='center'){const incoming=Array.from(event.dataTransfer.types).includes(GEN_VIEW_DRAG_TYPE)?(draggingView.current??undefined):'thread';if(!fitSplit(destination.paneId,destination.edge,destination.outer,incoming)){setDrop(null);return;}}
  setDrop(destination);};
 const dropView=(event:DragEvent<HTMLDivElement>)=>{
  if(!recognized(event))return;event.preventDefault();const destination=locateDrop(event);setDrop(null);if(!destination)return;
  const{paneId,edge,outer}=destination;
  try{
   const own=event.dataTransfer.getData(GEN_VIEW_DRAG_TYPE);
   if(own){const value=JSON.parse(own) as {workspaceId?:string;viewId?:string;revision?:number};if(value.workspaceId!==layout.id||value.revision!==layout.revision||!value.viewId||!Object.hasOwn(layout.views,value.viewId))throw Error('The dragged view changed. Pick it up again.');const view=layout.views[value.viewId]!;if(edge==='center')void send('view.move',{viewId:view.id,paneId});else void splitPane(paneId,edge,view,outer);return;}
   const raw=event.dataTransfer.getData(GEN_THREAD_DRAG_TYPE);let threadId:string;try{const value=JSON.parse(raw) as {threadId?:unknown;binding?:{authority?:{kind?:unknown};threadId?:unknown}};if(typeof value.threadId!=='string'||value.binding&&value.binding.authority?.kind!=='local'||value.binding?.threadId!==undefined&&value.binding.threadId!==value.threadId)throw Error();threadId=value.threadId;}catch{if(/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,199}$/.test(raw))threadId=raw;else throw Error('Drag an existing local conversation from the sidebar.');}
   if(!onDropThread)throw Error('Conversation placement is unavailable in this workspace.');
   if(edge!=='center'&&!fitSplit(paneId,edge,outer,'thread'))throw Error('Make this area larger before splitting it.');
   void run(()=>onDropThread(threadId,paneId,edge,outer),false);
  }catch(cause){pushError(errorMessage(cause, 'This view could not be placed.'));}
 };
 const beginResize=(event:ReactPointerEvent<HTMLDivElement>,node:Extract<SplitWorkspaceNode,{kind:'split'}>,effectiveRatio=node.ratio)=>{
  if(event.button!==0||busy||resize.current||corner.current||floatGesture.current)return;event.preventDefault();const splitEl=event.currentTarget.parentElement,region=splitEl?.getBoundingClientRect();if(!region)return;const horizontal=node.axis==='horizontal',span=(horizontal?region.width:region.height)-6,{low,high}=splitBounds(layout,node,span);if(low>high)return;
  cancelHeaderMotion.current?.();splitHeaderAnimation.current?.cancel();
  cancelKeyResize();event.currentTarget.setPointerCapture(event.pointerId);resize.current={pointerId:event.pointerId,splitId:node.id,axis:node.axis,start:horizontal?event.clientX:event.clientY,span,ratio:effectiveRatio,currentRatio:effectiveRatio,minimum:low,maximum:high,revision:layout.revision,element:event.currentTarget,splitEl};setDragging(true);setPreviewRatio({id:node.id,ratio:effectiveRatio});
 };
 const moveResize=(event:ReactPointerEvent<HTMLDivElement>)=>{const gesture=resize.current;if(!gesture||gesture.pointerId!==event.pointerId)return;const delta=((gesture.axis==='horizontal'?event.clientX:event.clientY)-gesture.start)/gesture.span;gesture.currentRatio=Math.max(gesture.minimum,Math.min(gesture.maximum,gesture.ratio+delta));if(!resizeFrame.current)resizeFrame.current=requestAnimationFrame(()=>{resizeFrame.current=0;const g=resize.current;if(!g)return;g.splitEl?.style.setProperty('--split-ratio',String(g.currentRatio));g.element.setAttribute('aria-valuenow',String(percent(g.currentRatio)));const badge=g.element.querySelector('span');if(badge)badge.textContent=`${Math.round(g.currentRatio*100)}% ${g.axis==='horizontal'?'width':'height'}`;});};
 const endResize=(event:ReactPointerEvent<HTMLDivElement>)=>{const gesture=resize.current;if(!gesture||gesture.pointerId!==event.pointerId)return;cancelAnimationFrame(resizeFrame.current);resizeFrame.current=0;resize.current=null;const ratio=gesture.currentRatio;setPreviewRatio(null);setDragging(false);if(Math.abs(ratio-gesture.ratio)<1e-4)return;void run(()=>onCommand('pane.resize',{splitId:gesture.splitId,ratio,span:gesture.span,baseRevision:baseRevision()}),false,'resize');};
 const resetResize=(event:ReactPointerEvent<HTMLDivElement>|ReactMouseEvent<HTMLDivElement>,node:Extract<SplitWorkspaceNode,{kind:'split'}>)=>{if(busy)return;const region=event.currentTarget.parentElement?.getBoundingClientRect();if(!region)return;const horizontal=node.axis==='horizontal',span=(horizontal?region.width:region.height)-6,{low,high}=splitBounds(layout,node,span);if(low>high)return;const ratio=Math.max(low,Math.min(high,.5));void run(()=>onCommand('pane.resize',{splitId:node.id,ratio,span,baseRevision:baseRevision()}),false,'resize');};
 // Keyboard resize mirrors the drag path: presses accumulate into an
 // optimistic preview (reused --split-ratio tooltip + aria-valuenow) and
 // commits debounce so a pending op updates the preview instead of dropping
 // the press. Escape/blur cancels without sending; a settled commit clears
 // the preview only when no newer press arrived.
 const keyResize=(event:KeyboardEvent<HTMLDivElement>,node:Extract<SplitWorkspaceNode,{kind:'split'}>,effectiveRatio=node.ratio)=>{
  const direction=node.axis==='horizontal'?event.key==='ArrowLeft'?-1:event.key==='ArrowRight'?1:0:event.key==='ArrowUp'?-1:event.key==='ArrowDown'?1:0;if(!direction&&event.key!=='Home'&&event.key!=='End')return;event.preventDefault();const rect=event.currentTarget.parentElement?.getBoundingClientRect();if(!rect)return;const span=(node.axis==='horizontal'?rect.width:rect.height)-6,{low,high}=splitBounds(layout,node,span);if(low>high)return;
  const base=keyPreview.current?.splitId===node.id?keyPreview.current.ratio:effectiveRatio,ratio=event.key==='Home'?low:event.key==='End'?high:Math.max(low,Math.min(high,base+direction*(event.shiftKey?.05:.01)));
  keyPreview.current={splitId:node.id,ratio,element:event.currentTarget};setPreviewRatio({id:node.id,ratio});
  const commit=()=>{const sent=keyPreview.current;if(!sent||sent.splitId!==node.id)return;void run(()=>onCommand('pane.resize',{splitId:node.id,ratio:sent.ratio,span,baseRevision:baseRevision()}),false,'resize').then(()=>{if(keyPreview.current===sent){keyPreview.current=null;setPreviewRatio(current=>current?.id===node.id&&current.ratio===sent.ratio?null:current);}});};
  if(event.key==='Home'||event.key==='End'){if(keyTimer.current){clearTimeout(keyTimer.current);keyTimer.current=null;}commit();return;}
  const arm=()=>{keyTimer.current=setTimeout(()=>{keyTimer.current=null;if(pending.current)arm();else commit();},150);};
  if(keyTimer.current)clearTimeout(keyTimer.current);arm();
 };
 const beginCorner=(event:ReactPointerEvent<HTMLButtonElement>,paneId:string)=>{if(event.button!==0||busy||corner.current||resize.current||floatGesture.current)return;event.preventDefault();cornerDragged.current=false;event.currentTarget.setPointerCapture(event.pointerId);setDragging(true);corner.current={pointerId:event.pointerId,paneId,x:event.clientX,y:event.clientY,element:event.currentTarget,revision:layout.revision};};
 const moveCorner=(event:ReactPointerEvent<HTMLButtonElement>)=>{const gesture=corner.current;if(!gesture||gesture.pointerId!==event.pointerId)return;const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;if(Math.hypot(dx,dy)<16)return;cornerDragged.current=true;const basis=root.current?.getBoundingClientRect(),other=basis&&Object.entries(rects).find(([paneId,rect])=>paneId!==gesture.paneId&&event.clientX>=basis.left+rect.left&&event.clientX<=basis.left+rect.left+rect.width&&event.clientY>=basis.top+rect.top&&event.clientY<=basis.top+rect.top+rect.height);if(other){setDrop({paneId:other[0],edge:'center',joinFrom:gesture.paneId});return;}const edge=Math.abs(dx)>Math.abs(dy)?dx>0?'right':'left':dy>0?'bottom':'top';setDrop(fitSplit(gesture.paneId,edge,false,undefined)?{paneId:gesture.paneId,edge}:null);};
 const endCorner=(event:ReactPointerEvent<HTMLButtonElement>)=>{const gesture=corner.current;if(!gesture||gesture.pointerId!==event.pointerId)return;corner.current=null;setDragging(false);const target=dropRef.current;setDrop(null);if(target&&gesture.revision===layout.revision){if(target.joinFrom){pendingFocus.current={kind:'join'};void send('pane.join',{paneId:target.joinFrom,targetPaneId:target.paneId});}else void splitPane(gesture.paneId,target.edge);}};
 const paneTitle=(view?:SurfaceRef)=>view?title(view):'Empty area';
 const areaMenuItems=(pane:SplitWorkspaceLayout['panes'][string],fromEmpty=false)=>{
  const paneId=pane.id,current=pane.activeViewId?layout.views[pane.activeViewId]:undefined;
  return [
   {id:'split-columns',label:'Split left / right',disabled:busy||narrow,onSelect:()=>{void splitPane(paneId,'right');}},
   {id:'split-rows',label:'Split above / below',disabled:busy||narrow,onSelect:()=>{void splitPane(paneId,'bottom');}},
   {id:'join',label:'Join adjacent area',disabled:busy||Object.keys(layout.panes).length<2,onSelect:()=>{pendingFocus.current={kind:'join'};void send('pane.join',{paneId});}},
   ...(current?splitPaneIds(layout.root).filter(targetId=>targetId!==paneId).map(targetId=>{
    const targetViewId=layout.panes[targetId]!.activeViewId;
    return {id:`move-to:${targetId}`,label:`Move to ${paneTitle(targetViewId?layout.views[targetViewId]:undefined)}`,disabled:busy,onSelect:()=>{
     pendingFocus.current={kind:'move',viewId:current.id,paneId:targetId};void send('view.move',{viewId:current.id,paneId:targetId});
    }};
   }):[]),
   ...(current?[{id:'park',label:'Park current view',disabled:busy,onSelect:()=>{pendingFocus.current={kind:'park',paneId};void send('view.park',{viewId:current.id});}}]:[]),
   ...(current&&onDetachView&&current.kind==='thread'?[{id:'detach',label:'Detach conversation',disabled:busy,onSelect:()=>{pendingFocus.current={kind:'detach',viewId:current.id};onDetachView(current);}}]:[]),
   ...(onSelectEditor?editorOptions.map(option=>({id:`editor:${option.id}`,label:`Editor: ${option.title}`,disabled:busy,onSelect:()=>{void run(async()=>{if(fromEmpty)pendingEmptyChoice.current=paneId;try{await onSelectEditor(option.id,paneId);}catch(cause){if(pendingEmptyChoice.current===paneId)pendingEmptyChoice.current=null;throw cause;}});}})):[]),
   ...layout.parkedViewIds.map(viewId=>({id:`recover:${viewId}`,label:`Recover: ${title(layout.views[viewId]!)}`,disabled:busy,onSelect:()=>{pendingFocus.current={kind:'recover',viewId,paneId};void send('view.move',{viewId,paneId});}})),
  ];
 };
 const renderPane=(paneId:string)=>{
  const pane=layout.panes[paneId]!,current=pane.activeViewId?layout.views[pane.activeViewId]:undefined;
  return <section key={paneId} className={`split-pane${pane.collapsed?' is-collapsed':''}${layout.focusedPaneId===paneId?' is-focused':''}${(rects[paneId]?.width??Infinity)<480?' is-compact':''}`} data-split-pane={paneId} aria-label={paneTitle(current)}>
    <header className="split-pane-header" onPointerDown={event=>{if(!(event.target as HTMLElement).closest('button,summary,select')&&!busy&&layout.focusedPaneId!==paneId)void send('pane.focus',{paneId},false);}}>
    <button className="split-corner" aria-label="Split or open area menu" aria-haspopup="menu" title="Drag to split, or press Enter for area actions." disabled={busy} onClick={event=>{if(cornerDragged.current&&event.detail!==0){cornerDragged.current=false;return;}cornerDragged.current=false;cornerInvoked.current=paneId;setMenuPane(paneId);}} onPointerDown={event=>beginCorner(event,paneId)} onPointerMove={moveCorner} onPointerUp={endCorner} onPointerCancel={event=>{if(corner.current?.pointerId===event.pointerId)cancel();}} onLostPointerCapture={event=>{if(corner.current?.pointerId===event.pointerId)cancel();}} onContextMenu={event=>{event.preventDefault();cancel();}}>◩</button>
    {narrow&&<div className="split-area-selector"><label>Area<Select aria-label="Active workspace area" value={layout.focusedPaneId} disabled={busy} onValueChange={paneId=>{void send('pane.focus',{paneId},false);}} options={splitPaneIds(layout.root).map(paneId=>{const viewId=layout.panes[paneId]!.activeViewId;return{value:paneId,label:viewId?title(layout.views[viewId]!):'Empty area'};})}/></label></div>}
    {(!narrow||pane.viewIds.length>1)&&!pane.collapsed&&overflowed[paneId]&&<button type="button" className="split-scroll-btn" aria-label="Scroll tabs left" disabled={busy} onClick={()=>scrollTabs(paneId,-1)}><ChevronLeft size={12}/></button>}
    {(!narrow||pane.viewIds.length>1)&&<div className="split-tab-strip" role="tablist" aria-label="Area views" ref={node=>{if(node)strips.current.set(paneId,node);else strips.current.delete(paneId);}} onKeyDown={event=>tabStripKey(event,paneId)}>{pane.viewIds.filter(viewId=>title(layout.views[viewId]!)!=='').map(viewId=><button key={viewId} role="tab" tabIndex={pane.activeViewId===viewId?0:-1} aria-selected={pane.activeViewId===viewId} draggable={!busy} onDragStart={event=>{draggingView.current=layout.views[viewId]??null;event.dataTransfer.setData(GEN_VIEW_DRAG_TYPE,JSON.stringify({workspaceId:layout.id,viewId,revision:layout.revision}));event.dataTransfer.effectAllowed='move';}} onDragEnd={()=>{draggingView.current=null;}} onFocus={event=>event.currentTarget.scrollIntoView({inline:'nearest',block:'nearest'})} onClick={()=>{void send('view.activate',{paneId,viewId},false);}} title={title(layout.views[viewId]!)}><span className="split-tab-label">{title(layout.views[viewId]!)}</span></button>)}</div>}
    {(!narrow||pane.viewIds.length>1)&&!pane.collapsed&&overflowed[paneId]&&<button type="button" className="split-scroll-btn" aria-label="Scroll tabs right" disabled={busy} onClick={()=>scrollTabs(paneId,1)}><ChevronRight size={12}/></button>}
    {(!narrow||pane.viewIds.length>1)&&!pane.collapsed&&overflowed[paneId]&&<ActionMenu label="All tabs" icon={<ChevronDown size={12} aria-hidden="true"/>} iconOnly open={tabMenu===paneId} onOpenChange={open=>setTabMenu(open?paneId:null)} disabled={busy} items={pane.viewIds.map(viewId=>({id:viewId,label:title(layout.views[viewId]!),checked:pane.activeViewId===viewId,disabled:busy,onSelect:()=>{void send('view.activate',{paneId,viewId},false);}}))}/>}
    <div className="split-area-controls">{current&&onDetachView&&current.kind==='thread'&&<button ref={node=>{if(floatMenu===current.id)floatGripAnchor.current=node;}} type="button" className="split-view-grip" style={dockedPreview===current.id?{visibility:'hidden'}:undefined} aria-hidden={dockedPreview===current.id||undefined} aria-label={`Move or detach ${title(current)}`} aria-haspopup="menu" aria-expanded={floatMenu===current.id} title="Drag to detach this conversation; drag onto an area edge to dock it back" disabled={busy} onPointerDown={event=>beginDockedFloat(event,current,paneId)} onPointerCancel={event=>{if(floatGesture.current?.pointerId===event.pointerId)cancelFloat();}} onLostPointerCapture={event=>{if(floatGesture.current?.element===event.currentTarget&&floatGesture.current.pointerId===event.pointerId)cancelFloat();}} onClick={event=>{if(event.detail===0||!floatDragged.current)setFloatMenu(value=>value===current.id?null:current.id);}}><GripVertical size={14}/></button>}<ActionMenu label="Area actions" icon={<MoreHorizontal size={16} aria-hidden="true"/>} iconOnly open={menuPane===paneId} onOpenChange={open=>setMenuPane(open?paneId:null)} disabled={busy} items={areaMenuItems(pane)}/></div>
    <button className="split-collapse" disabled={busy} aria-label={pane.collapsed?'Restore area':'Minimize area'} title={pane.collapsed&&current?title(current):undefined} aria-expanded={!pane.collapsed} onClick={()=>{pendingFocus.current={kind:pane.collapsed?'expand':'collapse',paneId};void send('pane.collapse',{paneId,collapsed:!pane.collapsed},false);}}>{pane.collapsed?<><span aria-hidden="true">▾</span><span className="split-collapsed-title">{current?title(current):'Empty area'}</span></>:'▴'}</button>
    {current?.kind==='thread'&&pane.viewIds.length===1&&<ThreadHeaderSlot paneId={paneId} onTarget={setHeaderTarget} draggable={!busy} onDragStart={event=>{if((event.target as HTMLElement).closest('button,input,textarea,a')){event.preventDefault();return;}draggingView.current=current;event.dataTransfer.setData(GEN_VIEW_DRAG_TYPE,JSON.stringify({workspaceId:layout.id,viewId:current.id,revision:layout.revision}));event.dataTransfer.effectAllowed='move';}} onDragEnd={()=>{draggingView.current=null;}}/>}
   </header>
   {!pane.collapsed&&<div className="split-pane-slot" ref={node=>{if(node)slots.current.set(paneId,node);else slots.current.delete(paneId);}}>{(!current||(paneId===emptyMainPaneId&&current.kind==='thread'))&&<div className="split-empty"><strong>{onDropThread?'Empty area':'Add a tool'}</strong><span>{onDropThread?'Drop a thread here, or choose a view:':'Choose a tool from Panels or the area menu. Split its area to arrange tools together.'}</span><div className="split-empty-actions"><ActionMenu label="Choose a view" open={emptyMenuPane===paneId} onOpenChange={open=>setEmptyMenuPane(open?paneId:null)} disabled={busy} items={areaMenuItems(pane,true)}/></div></div>}</div>}
  </section>;
 };
 const renderNode=(node:SplitWorkspaceNode):ReactNode=>{
  if(node.kind==='pane')return renderPane(node.paneId);const ratio=previewRatio?.id===node.id?previewRatio.ratio:node.ratio,firstCollapsed=splitPaneIds(node.first).every(id=>layout.panes[id]!.collapsed),secondCollapsed=splitPaneIds(node.second).every(id=>layout.panes[id]!.collapsed);
  const region=splitRects[node.id],span=region?(node.axis==='horizontal'?region.width:region.height)-6:0,bounds=span>0?splitBounds(layout,node,span):undefined,splittable=!bounds||bounds.low<=bounds.high,announcedRatio=bounds&&splittable?Math.max(bounds.low,Math.min(bounds.high,ratio)):ratio;
  const style={'--split-ratio':announcedRatio,...(firstCollapsed!==secondCollapsed?{[node.axis==='horizontal'?'gridTemplateColumns':'gridTemplateRows']:firstCollapsed?'36px 6px minmax(0,1fr)':'minmax(0,1fr) 6px 36px'}:{})} as CSSProperties;
  return <div key={node.id} ref={el=>{if(el)splitEls.current.set(node.id,el);else splitEls.current.delete(node.id);}} className={`split-node split-${node.axis}`} style={style}>{renderNode(node.first)}<div role="separator" tabIndex={splittable?0:-1} aria-label={`Resize ${node.axis==='horizontal'?'columns':'rows'}`} aria-orientation={node.axis==='horizontal'?'vertical':'horizontal'} aria-valuenow={splittable?percent(announcedRatio):undefined} aria-valuemin={bounds&&splittable?percent(bounds.low):undefined} aria-valuemax={bounds&&splittable?percent(bounds.high):undefined} title="Drag to resize · Double-click to reset to 50%" className={`split-divider${previewRatio?.id===node.id?' is-dragging':''}`} onPointerDown={event=>beginResize(event,node,announcedRatio)} onPointerMove={moveResize} onPointerUp={endResize} onDoubleClick={event=>resetResize(event,node)} onPointerCancel={event=>{if(resize.current?.pointerId===event.pointerId)cancel();}} onLostPointerCapture={event=>{if(resize.current?.pointerId===event.pointerId)cancel();}} onContextMenu={event=>{event.preventDefault();cancel();}} onBlur={cancelKeyResize} onKeyDown={event=>keyResize(event,node,announcedRatio)}>{previewRatio?.id===node.id&&<span>{Math.round(ratio*100)}% {node.axis==='horizontal'?'width':'height'}</span>}</div>{renderNode(node.second)}</div>;
 };
 const visibleOwner=new Map<string,string>();for(const pane of Object.values(layout.panes)){const active=pane.activeViewId?layout.views[pane.activeViewId]:undefined;if(!pane.collapsed&&active&&(pane.id!==emptyMainPaneId||active.kind!=='thread')&&(!narrow||pane.id===layout.focusedPaneId))visibleOwner.set(active.id,pane.id);}
 const viewPlacements=Object.values(layout.views).map(view=>{
  const paneId=dockedPreview===view.id?undefined:visibleOwner.get(view.id),slot=paneId?rects[paneId]:undefined,floatRect=!paneId&&(dockedPreview===view.id||layout.parkedViewIds.includes(view.id))?floatRectOf(view.id):undefined,active=Boolean(slot&&slot.width>0&&slot.height>0)||Boolean(floatRect);
  const style:CSSProperties=floatRect?{left:floatRect.x,top:floatRect.y,width:floatRect.width,height:floatRect.height}:active?{left:slot!.left,top:slot!.top,width:slot!.width,height:slot!.height}:{display:'none'};
  return{view,paneId,floatRect,active,style,compact:Boolean(paneId&&(rects[paneId]?.width??Infinity)<480)};
 });
 const floatingOrder=new Map(Object.keys(floating??{}).map((viewId,index)=>[viewId,index])),orderedFloatingPlacements=viewPlacements.filter(placement=>placement.floatRect).sort((left,right)=>{
  const leftOrder=floatingOrder.get(left.view.id),rightOrder=floatingOrder.get(right.view.id);
  if(leftOrder===undefined&&rightOrder===undefined)return 0;
  if(leftOrder===undefined)return 1;
  if(rightOrder===undefined)return -1;
  return leftOrder-rightOrder;
 }),orderedViewPlacements=[...viewPlacements];
 let floatingPlacementIndex=0;
 for(let index=0;index<orderedViewPlacements.length;index++)if(orderedViewPlacements[index]!.floatRect)orderedViewPlacements[index]=orderedFloatingPlacements[floatingPlacementIndex++]!;
 const frontFloatId=Object.keys(floating??{}).at(-1),raiseFloat=(viewId:string)=>{
  if(viewId!==frontFloatId)onRaiseFloat?.(viewId);
 };
 const activeViewKey=JSON.stringify(viewPlacements.filter(placement=>placement.active).map(placement=>placement.view.id).sort());
 // When a focused view backgrounds, the browser can drop focus to body before layout effects run.
 useLayoutEffect(()=>{
  const previous=lastFocus.current;
  if(!previous?.isConnected)return;
  const surface=previous.closest<HTMLElement>('[data-split-view]');
  if(!surface||!surface.hasAttribute('inert'))return;
  const current=document.activeElement;
  if(current!==document.body&&!surface.contains(current))return;
  const viewId=surface.dataset.splitView??'',pane=Object.values(layout.panes).find(item=>item.viewIds.includes(viewId));
  const tab=pane?root.current?.querySelector<HTMLElement>(`[data-split-pane="${CSS.escape(pane.id)}"] [role="tab"][aria-selected="true"]`):null;
  if(tab){focusRestoreInProgress.current=true;try{tab.focus({preventScroll:true});}finally{focusRestoreInProgress.current=false;}}
 },[activeViewKey,layout.panes]);
 useLayoutEffect(()=>{
  const paneId=pendingEmptyChoice.current;if(!paneId)return;
  const pane=layout.panes[paneId],current=pane?.activeViewId?layout.views[pane.activeViewId]:undefined;
  if(!pane||!current||(paneId===emptyMainPaneId&&current.kind==='thread'))return;
  pendingEmptyChoice.current=null;
  {const target=root.current?.querySelector<HTMLElement>(`[data-split-pane="${CSS.escape(paneId)}"] [role="tab"][aria-selected="true"]`);if(target){focusRestoreInProgress.current=true;try{target.focus({preventScroll:true});}finally{focusRestoreInProgress.current=false;}}}
 },[layout.panes,layout.views,emptyMainPaneId]);
 useLayoutEffect(()=>{
  if(!onActiveViewsChange)return;
  onActiveViewsChange(layout.id,JSON.parse(activeViewKey));
  return()=>onActiveViewsChange(layout.id,[]);
 },[layout.id,activeViewKey,onActiveViewsChange]);
 // Resolve a pending structural focus record exactly once, after the committed
 // pane tree renders. Priority per pane: selected tab, Choose a view, collapse
 // button, Area actions. Falls back to the first visible pane.
 useLayoutEffect(()=>{
  const record=pendingFocus.current;
  if(!record)return;
  // Busy controls are :disabled and cannot take focus; wait for the settled
  // commit instead of consuming the record against a transient tree.
  if(busy)return;
  // A user who focused newer work inside a view surface while the command was
  // in flight keeps it: placement never steals live content focus. Pane chrome
  // (menu triggers, collapse controls) does not count — restoring focus to
  // chrome after a menu close must not block the structural destination.
  const active=document.activeElement;
  if(active instanceof HTMLElement&&active.isConnected&&active.closest('[data-split-view]')){pendingFocus.current=null;return;}
  pendingFocus.current=null;
  const host=root.current;
  if(!host)return;
  const focusInPane=(paneId:string):boolean=>{
   const pane=host.querySelector<HTMLElement>(`[data-split-pane="${CSS.escape(paneId)}"]`);
   if(!pane)return false;
   for(const selector of ['[role="tab"][aria-selected="true"]','.split-empty-actions button','.split-collapse','[aria-label="Area actions"]']){
    const target=pane.querySelector<HTMLElement>(selector);
    if(target&&target.offsetParent!==null){focusRestoreInProgress.current=true;try{target.focus({preventScroll:true});}finally{focusRestoreInProgress.current=false;}return true;}
   }
   return false;
  };
  const statusByKind:Record<string,string>={split:'Split area created.',join:'Area joined.',move:'View moved.',park:'View parked.',recover:'View recovered.',collapse:'Area collapsed.',expand:'Area expanded.',detach:'Conversation detached. Arrow keys move the window. Shift with arrow keys moves it faster.',return:'Conversation returned to main.',dock:'Conversation docked.'};
  if(record.kind==='detach'){
   const grip=record.viewId?host.querySelector<HTMLElement>(`[data-split-view="${CSS.escape(record.viewId)}"] .split-float-grip`):null;
   if(grip){grip.focus({preventScroll:true});announceFocus(statusByKind.detach);}
   return;
  }
  let paneId=record.paneId;
  // pane.join commits with focusedPaneId on the surviving pane; that is the
  // destination in nested trees where the first visible pane is unrelated.
  if(record.kind==='join'&&!paneId)paneId=layout.focusedPaneId??paneId;
  if(record.kind==='split')paneId=Object.keys(layout.panes).find(id=>!record.beforePaneIds?.includes(id))??paneId;
  if(record.viewId&&['return','dock','recover','move'].includes(record.kind)){
   const owner=Object.values(layout.panes).find(pane=>pane.viewIds.includes(record.viewId!));
   if(owner)paneId=owner.id;
  }
  const firstVisible=splitPaneIds(layout.root)[0];
  const resolved=paneId??firstVisible;
  if(resolved&&focusInPane(resolved))announceFocus(statusByKind[record.kind]??'');
  else if(firstVisible&&firstVisible!==resolved&&focusInPane(firstVisible))announceFocus(statusByKind[record.kind]??'');
 },[layout,busy,announceFocus]);
 const overlay=drop?rects[drop.paneId]:undefined;
 const dropStyle=drop&&overlay?(()=>{
  const base=drop.outer?{left:0,top:topBar,width:size.width,height:size.height-topBar}:{left:overlay.left,top:overlay.top,width:overlay.width,height:overlay.height};
  if(drop.edge==='left')return{left:base.left,top:base.top,width:base.width/2,height:base.height};
  if(drop.edge==='right')return{left:base.left+base.width/2,top:base.top,width:base.width/2,height:base.height};
  if(drop.edge==='top')return{left:base.left,top:base.top,width:base.width,height:base.height/2};
  if(drop.edge==='bottom')return{left:base.left,top:base.top+base.height/2,width:base.width,height:base.height/2};
  return base;
 })():undefined;
 const floatMenuView=floatMenu?layout.views[floatMenu]:undefined;
 const floatingPlacement=Boolean(floatMenuView&&layout.parkedViewIds.includes(floatMenuView.id));
 const dockTooltip='Make the focused area larger before docking.';
 const dockMenuLabel=(edge:SplitDropEdge)=>edge==='left'?'Dock left of focused area':edge==='right'?'Dock right of focused area':edge==='top'?'Dock above focused area':'Dock below focused area';
 const dockPreviewLabel=(edge:SplitDropEdge)=>edge==='left'?'Dock left':edge==='right'?'Dock right':edge==='top'?'Dock above':'Dock below';
 const floatMenuItems:( {id:string;label:string;disabled?:boolean;title?:string;edge?:SplitDropEdge})[]=floatMenuView?[
  {id:'primary',label:floatingPlacement?'Return to main':'Detach conversation'},
  ...(floatingPlacement?(['left','right','top','bottom'] as SplitDropEdge[]).map(edge=>({id:`dock-${edge}`,label:dockMenuLabel(edge),edge,disabled:!layout.focusedPaneId||!fitSplit(layout.focusedPaneId,edge,false,floatMenuView),title:dockTooltip})):[]),
 ]:[];
 const dockFromMenu=(view:SurfaceRef,edge:SplitDropEdge)=>{
  const paneId=layoutRef.current.focusedPaneId;
  if(!paneId||!fitSplit(paneId,edge,false,view))return;
  setDrop({paneId,edge,label:dockPreviewLabel(edge)});
  if(keyboardDockTimer.current)clearTimeout(keyboardDockTimer.current);
  keyboardDockTimer.current=setTimeout(()=>{
   keyboardDockTimer.current=null;setDrop(null);
   const currentView=layoutRef.current.views[view.id];
   if(!currentView)return;
   pendingFocus.current={kind:'dock',viewId:view.id};
   void run(async()=>{
    try{await onDockFloat?.(currentView,paneId,edge,false);}
    catch(cause){pendingFocus.current=null;root.current?.querySelector<HTMLElement>(`[data-split-view="${CSS.escape(view.id)}"] .split-float-grip`)?.focus({preventScroll:true});throw cause;}
   },false);
  },160);
 };
 const chooseFloatMenuItem=(index:number)=>{
  const item=floatMenuItems[index],view=floatMenuView;
  if(!item||item.disabled||!view)return;
  setFloatMenu(null);
  if(item.edge){dockFromMenu(view,item.edge);return;}
  if(floatingPlacement){pendingFocus.current={kind:'return',viewId:view.id};onReturnFloat?.(view);}
  else{pendingFocus.current={kind:'detach',viewId:view.id};void run(()=>Promise.resolve(onDetachView?.(view)),false);}
 };
 const floatNavigation=useListNavigation(floatMenuItems,chooseFloatMenuItem,()=>setFloatMenu(null),{focusDisabled:true});
 const floatMenuKeyDown=(event:KeyboardEvent<HTMLElement>)=>{
  if(event.key==='Home'||event.key==='End'){
   event.preventDefault();
   const enabled=floatMenuItems.map((item,index)=>item.disabled?-1:index).filter(index=>index>=0),target=event.key==='Home'?enabled[0]:enabled[enabled.length-1];
   if(target!==undefined)floatNavigation.focus(target);
   return;
  }
  floatNavigation.onKeyDown(event);
 };
 return <div ref={root} className={`split-workspace${narrow?' is-narrow':''} ${className}`} data-workspace-id={layout.id} data-dragging={dragging||undefined} aria-busy={busy} onKeyDownCapture={event=>{if(event.key==='Tab'||event.key.startsWith('Arrow')||event.key==='Home'||event.key==='End')keyboardFocusMode.current=true;}} onPointerDownCapture={event=>{keyboardFocusMode.current=false;const paneId=(event.target as HTMLElement).closest<HTMLElement>('[data-split-view]')?.dataset.paneId??(event.target as HTMLElement).closest('.split-thread-header')?.closest<HTMLElement>('[data-split-pane]')?.dataset.splitPane;if(paneId&&paneId!==layout.focusedPaneId&&!busy)void send('pane.focus',{paneId},false);}} onFocusCapture={event=>{const target=event.target as HTMLElement;lastFocus.current=target;if(!keyboardFocusMode.current||focusRestoreInProgress.current||busy||dragging||resize.current||corner.current||floatGesture.current)return;let paneId=target.closest<HTMLElement>('[data-split-pane]')?.dataset.splitPane??target.closest<HTMLElement>('[data-split-view]')?.dataset.paneId;if(!paneId&&target.classList.contains('split-divider')){const previous=target.previousElementSibling as HTMLElement|null,panes=previous?.querySelectorAll<HTMLElement>('[data-split-pane]');paneId=previous?.dataset.splitPane??(panes?.length?panes[panes.length-1]!.dataset.splitPane:undefined);}if(paneId&&paneId!==layout.focusedPaneId)void send('pane.focus',{paneId},false);}} onDragOver={dragOver} onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setDrop(null);}} onDrop={dropView}>
  <p className="sr-only" role="status" aria-live="polite">{focusStatus}</p>
  {errors.map(item=><p key={item.id} role="alert" className="split-layout-error">{item.text}<button onClick={()=>setErrors(list=>list.filter(entry=>entry.id!==item.id))}>Dismiss</button></p>)}
  <div className="split-tree">{narrow?renderPane(layout.focusedPaneId):renderNode(layout.root)}</div>
  <div className="split-surface-plane">{orderedViewPlacements.map(({view,paneId,floatRect,active,style,compact})=><div key={view.id} className={`split-surface${floatRect?' split-surface-float':''}`} data-split-view={view.id} data-pane-id={paneId} data-floating={floatRect?true:undefined} style={style} inert={!active} aria-hidden={!active} onPointerDownCapture={floatRect?()=>raiseFloat(view.id):undefined} onFocusCapture={floatRect?()=>raiseFloat(view.id):undefined}>{floatRect&&<span className="sr-only" role="status" aria-live="polite">{floatStatuses[view.id]??''}</span>}<PaneCompactContext.Provider value={compact}><ChatHeaderTargetContext.Provider value={active&&!floatRect&&paneId&&layout.panes[paneId]?.viewIds.length===1?headerTargets[paneId]??null:null}>{renderView(view,active)}</ChatHeaderTargetContext.Provider></PaneCompactContext.Provider>{floatRect&&<div className="split-float-header"><button type="button" ref={node=>{if(floatMenu===view.id)floatGripAnchor.current=node;}} className="split-float-grip" aria-label={`Placement and move for ${title(view)}`} aria-haspopup="menu" aria-expanded={floatMenu===view.id} aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Home" onPointerDown={event=>beginFloat(event,view.id,'move')} onPointerMove={moveFloat} onPointerUp={endFloat} onPointerCancel={event=>{if(floatGesture.current?.pointerId===event.pointerId)cancelFloat();}} onLostPointerCapture={event=>{if(floatGesture.current?.pointerId===event.pointerId)cancelFloat();}} onClick={()=>{if(floatDragged.current)return;setFloatMenu(current=>current===view.id?null:view.id);}} onKeyDown={event=>keyFloat(event,view.id)}>{title(view)}</button></div>}{floatRect&&<button type="button" className="split-float-resize" aria-label={`Resize ${title(view)}`} title="Resize. Arrow keys adjust size; Shift for larger steps." aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight" onKeyDown={event=>keyFloatResize(event,view.id)} onPointerDown={event=>beginFloat(event,view.id,'resize')} onPointerMove={moveFloat} onPointerUp={endFloat} onPointerCancel={event=>{if(floatGesture.current?.pointerId===event.pointerId)cancelFloat();}} onLostPointerCapture={event=>{if(floatGesture.current?.pointerId===event.pointerId)cancelFloat();}}/>}</div>)}</div>
  {drop&&dropStyle&&<div className={`split-drop-preview edge-${drop.edge}${drop.label?' split-drop-preview-keyboard':''}`} style={dropStyle}><span>{drop.joinFrom?'Join into this area':drop.label??edgeLabel[drop.edge]}</span></div>}
  {floatMenu&&floatMenuView&&(floatingPlacement?onReturnFloat:onDetachView)&&<Popover anchor={floatGripAnchor} contentRef={floatMenuContent} initialFocus={floatMenuItem} open width={floatingPlacement?260:220} height={floatingPlacement?233:46} preferredSide="below" align="start" role="menu" aria-label={`Placement for ${title(floatMenuView)}`} data-popover-motion className={`ui-control-popup${floatingPlacement?' split-float-menu':''}`} onDismiss={()=>{if(keyboardDockTimer.current){clearTimeout(keyboardDockTimer.current);keyboardDockTimer.current=null;setDrop(null);}setFloatMenu(null);}} onKeyDown={floatMenuKeyDown}>{floatMenuItems.map((item,index)=>{
   const row=<button key={item.id} ref={node=>{floatNavigation.rows.current[index]=node;if(index===0)floatMenuItem.current=node;}} type="button" tabIndex={-1} role="menuitem" aria-disabled={item.disabled||undefined} title={item.disabled?item.title:undefined} className="ui-control-option split-float-menu-option" onFocus={()=>floatNavigation.onFocus(index)} onClick={()=>chooseFloatMenuItem(index)}>{item.label}</button>;
   return floatingPlacement&&index===1?[<div key="dock-separator" className="split-float-menu-separator" role="separator"/>,row]:row;
  })}</Popover>}
 </div>;
}
