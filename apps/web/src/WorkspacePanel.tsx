import {useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {ChevronLeft,ChevronRight,MessagesSquare,PanelRight,Pin,Plus,X} from 'lucide-react';
import {Select} from '../../../packages/ui-shell/Select';
import {ActionMenu} from '../../../packages/ui-shell/ActionMenu';
import type {ArtifactRecord, Snapshot} from '../../../packages/contracts';
import type {UiPreferences} from '../../../packages/contracts/preferences';
import {useWorkspace,type WorkspaceTab} from './workspace-context';
import type {ShellLayout} from './shell-layout';
import {WorkspaceLauncher,deviceUnavailableReason,type WorkspaceWindowAction} from './WorkspacePanelBodies';
import type {TerminalExcerptComposer} from './TerminalBody';
import {WorkspaceSurfaceBody, type ReviewRequest} from './WorkspaceSurfaceBody';
import type {FileRevealRequest} from './files/file-reveal';
import {ApiError, command} from './api';
import type {workspacePanelBounds} from './panel-geometry';
import {clamp} from '../../../packages/ui-shell/format-utils';

export function ResizeHandle({ label, value, minimum, maximum, change, side }: { label: string; value: number; minimum: number; maximum: number; change: (width: number) => void; side: 'left' | 'right' }) {
  const cleanup = useRef<() => void>(() => {}), activePointer = useRef<number | null>(null);
  useEffect(() => () => cleanup.current(), []);
  return <div role="separator" tabIndex={0} aria-label={label} aria-orientation="vertical" aria-valuenow={Math.round(value)} aria-valuemin={minimum} aria-valuemax={maximum} className={`panel-resizer panel-resizer-${side}`} onDoubleClick={() => change(clamp(side === 'left' ? 248 : 520, minimum, maximum))} onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); change(clamp(value + (event.key === 'ArrowRight' ? 20 : -20) * (side === 'left' ? 1 : -1), minimum, maximum)); } }} onPointerDown={event => {
    if (event.button !== 0 || activePointer.current !== null) return;
    event.preventDefault(); const start = event.clientX, pointerId = event.pointerId, element = event.currentTarget; activePointer.current = pointerId;
    const move = (next: PointerEvent) => { if (next.pointerId !== pointerId) return; change(clamp(value + (next.clientX - start) * (side === 'left' ? 1 : -1), minimum, maximum)); };
    let stopped = false;
    const stop = (ending?: Event) => { if (stopped || ending instanceof PointerEvent && ending.pointerId !== pointerId) return; stopped = true; activePointer.current = null; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop); window.removeEventListener('blur', stop); element.removeEventListener('lostpointercapture', stop); if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId); document.documentElement.classList.remove('resizing-panel'); };
    cleanup.current = stop; document.documentElement.classList.add('resizing-panel'); window.addEventListener('pointermove', move); window.addEventListener('pointerup', stop); window.addEventListener('pointercancel', stop); window.addEventListener('blur', stop); element.addEventListener('lostpointercapture', stop);
    element.setPointerCapture?.(pointerId);
  }} />;
}
function ArchivedArtifactRow({ artifact, pending, failure, restore }: { artifact: ArtifactRecord; pending: boolean; failure: 'retry' | 'missing' | undefined; restore: (artifact: ArtifactRecord) => Promise<void> }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (failure) button.current?.focus(); }, [failure]);
  return <div className="workspace-archived-row" data-error={failure || undefined} data-archived-artifact={artifact.id}>
    <span className="workspace-archived-title" title={artifact.title}>{artifact.title}</span>
    {failure && <span className="workspace-archived-error" role="alert">{failure === 'missing' ? 'The artifact is no longer available.' : 'The artifact could not be restored. Try again.'}</span>}
    {failure !== 'missing' && <button ref={button} className="workspace-archived-restore" disabled={pending} aria-label={failure ? 'Retry' : `Restore ${artifact.title}`} onClick={() => void restore(artifact)}>{pending ? 'Restoring…' : failure ? 'Retry' : 'Restore'}</button>}
  </div>;
}

function ArchivedArtifacts({ snapshot, threadId, refresh }: { snapshot: Snapshot; threadId?: string; refresh: (snapshot?: Snapshot) => Promise<void> }) {
  const workspace = useWorkspace();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [failures, setFailures] = useState<Record<string, 'retry' | 'missing'>>({});
  const [missing, setMissing] = useState<Record<string, ArtifactRecord>>({});
  const [announcement, setAnnouncement] = useState('');
  const focusArtifact = useRef<string | null>(null);
  useEffect(() => {
    const id = focusArtifact.current;
    if (!id || workspace.activeArtifactId !== id) return;
    let cancelled = false, timer = 0, attempts = 0;
    const focus = () => {
      if (cancelled || focusArtifact.current !== id) return;
      const button = document.querySelector<HTMLButtonElement>(`[data-artifact-id="${CSS.escape(id)}"].artifact-in-workspace [aria-label="Return artifact to conversation"]`);
      if (button && !button.disabled) { button.focus({ preventScroll: true }); focusArtifact.current = null; return; }
      if (++attempts < 40) timer = window.setTimeout(focus, 50); else focusArtifact.current = null;
    };
    focus();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [workspace.activeArtifactId, snapshot.seq]);
  const restore = async (artifact: ArtifactRecord) => {
    if (pendingId) return;
    setPendingId(artifact.id);
    setFailures(previous => { const next = { ...previous }; delete next[artifact.id]; return next; });
    try {
      await command('artifact.restore', { artifactId: artifact.id }, artifact.threadId);
      await refresh();
      const text = `${artifact.title} restored.`;
      setAnnouncement('');
      window.setTimeout(() => setAnnouncement(text), 0);
      focusArtifact.current = artifact.id;
      workspace.requestOpenArtifact(artifact.id);
    } catch (error) {
      await refresh().catch(() => {});
      if (error instanceof ApiError && error.code === 'INVALID_INPUT') return;
      if (error instanceof ApiError && error.code === 'NOT_FOUND') {
        setMissing(previous => ({ ...previous, [artifact.id]: artifact }));
        setFailures(previous => ({ ...previous, [artifact.id]: 'missing' }));
      } else setFailures(previous => ({ ...previous, [artifact.id]: 'retry' }));
    } finally { setPendingId(null); }
  };
  const archived = snapshot.artifacts
    .filter(item => item.threadId === threadId && item.lifecycle === 'archived')
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.title.localeCompare(right.title, undefined, { numeric: true }));
  const rows = [...archived, ...Object.values(missing).filter(item => !archived.some(artifact => artifact.id === item.id))];
  if (!rows.length && !announcement) return null;
  return <>
    <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
    {rows.length > 0 && <section className="workspace-archived" aria-labelledby="workspace-archived-heading">
      <h2 id="workspace-archived-heading">Archived</h2>
      {rows.map(artifact => <ArchivedArtifactRow key={artifact.id} artifact={artifact} pending={pendingId === artifact.id} failure={failures[artifact.id]} restore={restore} />)}
    </section>}
  </>;
}

export function WorkspacePanel({ snapshot, threadId, preferences, layout, setWidth, resizeBounds, close, preferredResourceId, standalone=false,refresh=async()=>{},excerptComposer,leaving=false,onLeave,reviewRequest,onReviewHandled,fileReveal,onFileRevealHandled,onConnect,regionRef,onOpenBrowser,onOpenSideChat }: { regionRef?:RefObject<HTMLElement | null>; fileReveal?:FileRevealRequest|null; onFileRevealHandled?:(id:number)=>void; reviewRequest?:ReviewRequest; onReviewHandled?:(id:number)=>void; onConnect?:()=>void; onOpenBrowser?:()=>void; onOpenSideChat?:()=>void; excerptComposer?:TerminalExcerptComposer; leaving?:boolean; onLeave?:()=>void; refresh?:()=>Promise<void>; standalone?:boolean; preferredResourceId?:string; snapshot: Snapshot; threadId?: string; preferences: UiPreferences; layout: ShellLayout; setWidth: (width: number) => void; resizeBounds?: ReturnType<typeof workspacePanelBounds>; close?: () => void }) {
  const workspace = useWorkspace();
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = content.current, owner = body?.closest<HTMLElement>('.shell-workarea[data-tool-layout]');
    if (!body || !owner || standalone) return;
    const toolbar = body.querySelector<HTMLElement>('.panel-toolbar');
    const keys = ['left','top','width','height'] as const;
    let frame = 0, last = '';
    const measure = () => {
      const rect = body.getBoundingClientRect(), bounds = owner.getBoundingClientRect();
      const left = Math.max(0, rect.left, bounds.left) + 12, top = Math.max(0, rect.top, toolbar?.getBoundingClientRect().bottom ?? 0, bounds.top) + 12;
      const right = Math.min(innerWidth, rect.right, bounds.right) - 12, bottom = Math.min(innerHeight, rect.bottom, bounds.bottom) - 12;
      const values = [left, top, Math.max(0, right - left), Math.max(0, bottom - top)], key = JSON.stringify(values);
      if (key !== last) {
        last = key;
        keys.forEach((name,index) => owner.style.setProperty(`--artifact-dock-${name}`,`${values[index]}px`));
        owner.dataset.artifactDockReady = String(values[2] > 0 && values[3] > 0);
      }
      // Entrance transforms move the visual slot without notifying ResizeObserver.
      if (body.parentElement?.getAnimations().some(animation => animation.playState === 'running')) schedule();
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); }); };
    measure(); const observer = new ResizeObserver(schedule);
    observer.observe(body); observer.observe(owner); if (toolbar) observer.observe(toolbar); if (body.parentElement) observer.observe(body.parentElement);
    const motionEvents = ['animationstart','animationend','animationcancel','transitionrun','transitionend','transitioncancel'];
    motionEvents.forEach(name => body.parentElement?.addEventListener(name,schedule));
    window.addEventListener('resize',schedule); window.addEventListener('scroll',schedule,true); document.fonts?.addEventListener('loadingdone',schedule);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); motionEvents.forEach(name => body.parentElement?.removeEventListener(name,schedule)); window.removeEventListener('resize',schedule); window.removeEventListener('scroll',schedule,true); document.fonts?.removeEventListener('loadingdone',schedule); delete owner.dataset.artifactDockReady; keys.forEach(name => owner.style.removeProperty(`--artifact-dock-${name}`)); };
  },[standalone,workspace.activeTab,workspace.activeArtifactId]);
  const [handoffError,setHandoffError]=useState('');
  useEffect(()=>setHandoffError(''),[threadId,workspace.activeTab]);
  const tabStrip=useRef<HTMLDivElement>(null);
  const userScrolled=useRef(false),programmaticScroll=useRef(false),programmaticTimer=useRef<ReturnType<typeof setTimeout>|null>(null),panelWidth=useRef(-1),revealKey=useRef('');
  useEffect(()=>()=>{if(programmaticTimer.current)clearTimeout(programmaticTimer.current);},[]);
  const [overflowStart,setOverflowStart]=useState(false),[overflowEnd,setOverflowEnd]=useState(false),[stripMetrics,setStripMetrics]=useState({clientWidth:0,scrollWidth:0});
  const pinnedTabs=workspace.pinnedTabs??['artifact'];
  const [tabMenu,setTabMenu]=useState<{id:WorkspaceTab;x?:number;y?:number}|null>(null);
  const tabMenuAnchor=useRef<HTMLElement|null>(null);
  const tabLabels: Record<WorkspaceTab, string> = {artifact:'Artifact',plan:'Plan',diff:'Diff',files:'Files',terminal:'Terminal','pull-request':'Pull request','linked-pull-requests':'Linked pull requests',notes:'Memory',output:'Executor output',usage:'Usage'};
  const openTabs = workspace.openTabs ?? layout.openTabs;
  const focusTabWhenReady=(id:WorkspaceTab)=>{
    let attempts=0;
    const attempt=()=>{
      const element=document.getElementById(`workspace-tab-${id}`);
      if(element){element.focus({preventScroll:true});if(document.activeElement===element)return;}
      if(++attempts<8)requestAnimationFrame(attempt);
    };
    requestAnimationFrame(attempt);
  };
  const closeSurfaceTab=(id:WorkspaceTab)=>{
    if(pinnedTabs.includes(id)||!workspace.closeTab)return;
    const remaining=openTabs.filter(tab=>tab!==id);
    const next=workspace.activeTab===id?(remaining.length?remaining[remaining.length-1]:'artifact'):workspace.activeTab;
    workspace.closeTab(id);
    focusTabWhenReady(next);
  };
  const openTabMenu=(id:WorkspaceTab,element:HTMLElement,point?:{x:number;y:number})=>{
    tabMenuAnchor.current=element;
    setTabMenu({id,...point});
  };
  const closeMany=(tabs:WorkspaceTab[],focusTab:WorkspaceTab)=>{
    if(!workspace.closeTab)return;
    const activeClosed=tabs.includes(workspace.activeTab);
    tabs.forEach(tab=>workspace.closeTab?.(tab));
    if(activeClosed)workspace.setActiveTab(focusTab);
    focusTabWhenReady(focusTab);
  };
  const closeOtherTabs=(id:WorkspaceTab)=>closeMany(openTabs.filter(tab=>tab!==id&&!pinnedTabs.includes(tab)),id);
  const closeTabsAfter=(id:WorkspaceTab)=>{
    const index=openTabs.indexOf(id);
    closeMany(openTabs.slice(index+1).filter(tab=>!pinnedTabs.includes(tab)),id);
  };
  useLayoutEffect(()=>{
    const strip=tabStrip.current;if(!strip)return;
    const mark=()=>{
      const width=strip.parentElement?.clientWidth??0;
      if(panelWidth.current!==width){panelWidth.current=width;userScrolled.current=false;}
      const end=strip.scrollLeft+strip.clientWidth<strip.scrollWidth-1,start=strip.scrollLeft>1;
      strip.dataset.overflowEnd=String(end);strip.dataset.overflowStart=String(start);
      setOverflowEnd(value=>value===end?value:end);setOverflowStart(value=>value===start?value:start);
      setStripMetrics(value=>value.clientWidth===strip.clientWidth&&value.scrollWidth===strip.scrollWidth?value:{clientWidth:strip.clientWidth,scrollWidth:strip.scrollWidth});
    };
    const scrolled=()=>{if(!programmaticScroll.current)userScrolled.current=true;mark();};
    const wheel=(event:WheelEvent)=>{
      if(strip.scrollWidth>strip.clientWidth&&Math.abs(event.deltaY)>Math.abs(event.deltaX)){userScrolled.current=true;strip.scrollLeft+=event.deltaY;}
    };
    mark();strip.addEventListener('scroll',scrolled);strip.addEventListener('wheel',wheel);const observer=new ResizeObserver(mark);observer.observe(strip);
    return()=>{strip.removeEventListener('scroll',scrolled);strip.removeEventListener('wheel',wheel);observer.disconnect();};
  },[openTabs.length]);
  const scrollStrip=(direction:number)=>{
    const strip=tabStrip.current;if(!strip)return;
    userScrolled.current=true;
    strip.scrollBy({left:direction*160,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  };
  // T01 (#1741): reveal the active tab whenever selection or tab count changes.
  useLayoutEffect(()=>{
    const strip=tabStrip.current;if(!strip)return;
    const key=workspace.activeTab+':'+openTabs.length;
    if(revealKey.current!==key){revealKey.current=key;userScrolled.current=false;}
    if(userScrolled.current)return;
    const tab=strip.querySelector<HTMLElement>(`#workspace-tab-${workspace.activeTab}`);if(!tab)return;
    const item=tab.closest<HTMLElement>('.workspace-tab-item')??tab;
    const tr=item.getBoundingClientRect(),sr=strip.getBoundingClientRect();
    if(tr.left>=sr.left&&tr.right<=sr.right)return;
    programmaticScroll.current=true;
    if(programmaticTimer.current)clearTimeout(programmaticTimer.current);
    programmaticTimer.current=setTimeout(()=>{programmaticScroll.current=false;programmaticTimer.current=null;},700);
    item.scrollIntoView({block:'nearest',inline:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  },[workspace.activeTab,openTabs.length,stripMetrics.clientWidth,stripMetrics.scrollWidth]);
  // T02 (#1741): APG tablist arrow-key navigation (automatic activation).
  const onStripKeyDown=(event:React.KeyboardEvent<HTMLDivElement>)=>{
    const tabElement=(event.target as HTMLElement).closest<HTMLElement>('[role="tab"]');
    const tabId=tabElement?.id.startsWith('workspace-tab-')?tabElement.id.slice(14) as WorkspaceTab:undefined;
    if(tabId&&openTabs.includes(tabId)&&((event.key==='F10'&&event.shiftKey)||event.key==='ContextMenu'||event.key==='Menu')){
      event.preventDefault();openTabMenu(tabId,tabElement!);return;
    }
    if(tabId&&event.key==='Delete'&&!pinnedTabs.includes(tabId)){
      event.preventDefault();closeSurfaceTab(tabId);return;
    }
    const index=openTabs.indexOf(workspace.activeTab);if(index<0)return;
    let next=-1;
    if(event.key==='ArrowRight')next=(index+1)%openTabs.length;
    else if(event.key==='ArrowLeft')next=(index+openTabs.length-1)%openTabs.length;
    else if(event.key==='Home')next=0;
    else if(event.key==='End')next=openTabs.length-1;
    else return;
    event.preventDefault();
    const id=openTabs[next];workspace.setActiveTab(id);
    tabStrip.current?.querySelector<HTMLElement>(`#workspace-tab-${id}`)?.focus();
  };
  const artifacts = snapshot.artifacts.filter(item => item.threadId === threadId && item.lifecycle === 'active');
  const activeArtifact = artifacts.find(item => item.id === workspace.activeArtifactId);
  const [addOpen,setAddOpen]=useState(false);
  const addable: WorkspaceTab[] = (Object.keys(tabLabels) as WorkspaceTab[]).filter(tab => tab !== 'artifact');
  const closedAddable = addable.filter(tab => tab === 'usage' && !standalone ? true : !openTabs.includes(tab));
  const windowActions:WorkspaceWindowAction[]=[];
  if(onOpenBrowser)windowActions.push({id:'browser',label:'Browser',description:'Docked browser window',icon:<PanelRight size={18}/>,open:onOpenBrowser});
  if(onOpenSideChat)windowActions.push({id:'side-chat',label:'Side chat',description:'A conversation beside the main task',icon:<MessagesSquare size={18}/>,open:onOpenSideChat});
  const allSurfacesOpen = windowActions.length===0&&addable.every(tab => tab === 'usage' && !standalone ? true : openTabs.includes(tab));
  const addItems = [
    {id:'open-views-heading',label:'Open views',disabled:true,onSelect:()=>{}},
    ...openTabs.map(tab=>({
      id:'open-'+tab,
      label:tabLabels[tab],
      title:workspace.activeTab===tab?'Current view':'Switch to this view',
      checked:workspace.activeTab===tab,
      onSelect:()=>{workspace.setActiveTab(tab);focusTabWhenReady(tab);},
    })),
    {id:'add-surfaces-heading',label:'Add surfaces',disabled:true,onSelect:()=>{}},
    ...(allSurfacesOpen?[{id:'add-empty',label:'All surfaces open',disabled:true,onSelect:()=>{}}]:[]),
    ...windowActions.map(({id,label,description,open})=>({id:'add-'+id,label,title:description,onSelect:open})),
    ...closedAddable.map(tab => {
      const usageDialog = tab === 'usage' && !standalone;
      const checked = tab === 'usage' ? undefined : false;
      return {
        id: 'add-' + tab,
        label: usageDialog ? 'Usage (dialog)' : tabLabels[tab],
        title: usageDialog ? 'Opens the Usage dialog' : undefined,
        checked,
        onSelect: () => {
          workspace.openTab?.(tab);
          if(!usageDialog)focusTabWhenReady(tab);
        },
      };
    }),
    {id:'unavailable-heading',label:'Unavailable',disabled:true,onSelect:()=>{}},
    {id:'unavailable-device',label:'Device',accessibleLabel:'Device',title:deviceUnavailableReason,disabled:true,onSelect:()=>{}},
  ];
  return <aside ref={regionRef} className="workspace-right" role={regionRef?'region':undefined} tabIndex={-1} inert={regionRef?leaving||undefined:undefined} aria-label="Workspace panel" data-state={leaving?"closed":undefined} onAnimationEnd={event=>{if(leaving&&event.target===event.currentTarget&&event.animationName==="panel-exit")onLeave?.();}}>
    {!standalone && !resizeBounds?.stacked && <ResizeHandle label="Resize workspace panel" value={resizeBounds?.width ?? layout.rightPanelWidth} minimum={resizeBounds?.minimum ?? 280} maximum={resizeBounds?.maximum ?? 720} side="right" change={setWidth} />}
    <header className="workspace-right-header">
      {overflowStart&&<button type="button" className="workspace-tab-scroll" tabIndex={-1} aria-label="Scroll workspace views backward" onMouseDown={event=>event.preventDefault()} onClick={()=>scrollStrip(-1)}><ChevronLeft size={14} aria-hidden="true"/></button>}
      <div ref={tabStrip} role="tablist" aria-label="Workspace views" onKeyDown={onStripKeyDown}>{openTabs.map(id => {const pinned=pinnedTabs.includes(id);return <div role="presentation" className="workspace-tab-item" key={id}><button role="tab" id={`workspace-tab-${id}`} tabIndex={workspace.activeTab === id ? 0 : -1} aria-selected={workspace.activeTab === id} aria-controls={workspace.activeTab===id?`workspace-view-${id}`:undefined} onClick={() => workspace.setActiveTab(id)} onContextMenu={event=>{event.preventDefault();openTabMenu(id,event.currentTarget,{x:event.clientX,y:event.clientY});}} onMouseDown={event=>{if(event.button===1&&!pinned){event.preventDefault();closeSurfaceTab(id);}}} title={tabLabels[id]} aria-description={pinned?'Pinned workspace tab':`${tabLabels[id]} tab — press Delete to close`}>{tabLabels[id]}{pinned&&<Pin size={14} className="workspace-tab-pin" aria-hidden="true"/>}</button>{!pinned&&<button type="button" className="workspace-tab-close" tabIndex={workspace.activeTab === id ? 0 : -1} title={`Close ${tabLabels[id]} tab`} aria-label={`Close ${tabLabels[id]} tab`} onClick={event=>{event.stopPropagation();closeSurfaceTab(id);}}><X size={14} aria-hidden="true"/></button>}</div>;})}</div>
      {overflowEnd&&<button type="button" className="workspace-tab-scroll" tabIndex={-1} aria-label="Scroll workspace views forward" onMouseDown={event=>event.preventDefault()} onClick={()=>scrollStrip(1)}><ChevronRight size={14} aria-hidden="true"/></button>}
      <ActionMenu label="Add surface" icon={<Plus size={14} aria-hidden="true"/>} iconOnly menuClassName="workspace-add-menu" open={addOpen} onOpenChange={setAddOpen} items={addItems}/>
      {standalone&&close&&<button className="icon-button" aria-label="Close workspace panel" onClick={close}><X size={15} /></button>}
    </header>
    {tabMenu&&(()=>{const id=tabMenu.id,pinned=pinnedTabs.includes(id),index=openTabs.indexOf(id),others=openTabs.filter(tab=>tab!==id&&!pinnedTabs.includes(tab)),after=openTabs.slice(index+1).filter(tab=>!pinnedTabs.includes(tab));return <ActionMenu label={`${tabLabels[id]} view actions`} hideTrigger anchorRef={tabMenuAnchor} getAnchorRect={()=>{
      if(tabMenu.x!==undefined&&tabMenu.y!==undefined)return {left:tabMenu.x,right:tabMenu.x,top:tabMenu.y,bottom:tabMenu.y};
      const rect=tabMenuAnchor.current?.getBoundingClientRect();
      return rect?{left:rect.right,right:rect.right,top:rect.top,bottom:rect.bottom}:{left:0,right:0,top:0,bottom:0};
    }} open onOpenChange={next=>{if(!next)setTabMenu(null);}} items={[
      {id:'close',label:'Close',disabled:pinned,title:pinned?'Unpin this view before closing it':undefined,onSelect:()=>closeSurfaceTab(id)},
      {id:'pin',label:pinned?'Unpin view':'Pin view',onSelect:()=>requestAnimationFrame(()=>workspace.setTabPinned?.(id,!pinned))},
      {id:'close-others',label:'Close other views',disabled:!others.length,title:!others.length?'No closable views remain':undefined,onSelect:()=>closeOtherTabs(id)},
      {id:'close-right',label:'Close views to the right',disabled:!after.length,title:!after.length?'No closable views to the right':undefined,onSelect:()=>closeTabsAfter(id)},
    ]} menuClassName="workspace-tab-menu" menuWidth={220}/>;})()}
    {handoffError&&<p role="status" className="error-text">{handoffError}</p>}
    <div ref={content} className="workspace-panel-content" role="tabpanel" id={`workspace-view-${workspace.activeTab}`} aria-labelledby={`workspace-tab-${workspace.activeTab}`}>
      {workspace.activeTab === 'artifact' && <><div className="panel-toolbar"><span className="panel-artifact-picker" title={artifacts.length === 0 ? 'No artifacts yet' : undefined}><Select aria-label="Workspace artifact" disabled={artifacts.length === 0} value={activeArtifact?.id ?? ''} onValueChange={workspace.requestOpenArtifact} options={[{value:'',label:'Choose an artifact'},...artifacts.map(artifact=>({value:artifact.id,label:artifact.title}))]}/></span>{artifacts.length === 0 && <small className="panel-artifact-empty">Artifacts the agent creates appear here.</small>}</div><ArchivedArtifacts snapshot={snapshot} threadId={threadId} refresh={refresh} />{!activeArtifact && <WorkspaceLauncher windowActions={windowActions}/>}</>}
      {workspace.activeTab !== 'artifact' && <WorkspaceSurfaceBody reviewRequest={reviewRequest} onReviewHandled={onReviewHandled} fileReveal={fileReveal} onFileRevealHandled={onFileRevealHandled} excerptComposer={excerptComposer} kind={workspace.activeTab} binding={{authority:{kind:'local'},...(threadId?{threadId}:{}),...(preferredResourceId?{resourceId:preferredResourceId}:{})}} snapshot={snapshot} refresh={refresh} preferences={preferences} onConnect={onConnect}/>}
    </div>
  </aside>;
}
