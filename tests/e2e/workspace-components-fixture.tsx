import {useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {DesktopBridge,DesktopContext,DesktopLayout,DesktopState} from '../../packages/desktop-contract';
import type {PanelPlacement,ProjectContext,ProjectScriptSuggestions,WorkspaceEnvelope} from '../../packages/contracts/workspace';
import {workspaceEnvelopeSchema} from '../../packages/contracts/workspace';
import {DesktopProvider,useDesktop} from '../../apps/web/src/desktop-context';
import {WorkspaceCanvas} from '../../apps/web/src/WorkspaceCanvas';
import {detachPanelToNative,panelNativeWindow} from '../../apps/web/src/workspace-native';
import {WorkspaceControls} from '../../apps/web/src/WorkspaceControls';
import {ProjectContextCard} from '../../apps/web/src/ProjectContextCard';
import {PlanStatus} from '../../apps/web/src/PlanStatus';
import {timelinePlan,timelineSnapshot} from './plan-timeline-fixture';
import '../../apps/web/src/styles.css';

const fixtureWindow=window as typeof window&{
 __workspaceCalls:[string,unknown][];__failApply?:boolean;__failPrepare?:boolean;__failPanelUpdate?:boolean;__holdDetach?:boolean;__releaseDetach?:()=>void;__planOpen:()=>void;__suggestions:ProjectScriptSuggestions|Error;
};
fixtureWindow.__workspaceCalls=[];
const record=(type:string,payload:unknown)=>fixtureWindow.__workspaceCalls.push([type,structuredClone(payload)]);
const nativeLayout:DesktopLayout={version:1,windows:[{surface:{kind:'main'},bounds:{x:0,y:0,width:1200,height:800},visible:true,alwaysOnTop:false}]};
const desktopContext:DesktopContext={windowId:'main',surface:{kind:'main'},windows:[{id:'main',surface:{kind:'main'},ready:true,minimized:false,visible:true}]};
const unsupported=async()=>{throw Error('This fixture does not support native window mutation.');};
let publishDesktopState:(state:DesktopState)=>void=()=>{};
const bridge:DesktopBridge={getContext:async()=>desktopContext,ready:async()=>desktopContext,
 detach:async surface=>{record('native.detach',surface);if(fixtureWindow.__holdDetach)await new Promise<void>(resolve=>{fixtureWindow.__releaseDetach=()=>resolve();});const info={id:'native-'+('panelId' in surface?surface.panelId:'surface'),surface,ready:true,minimized:false,visible:true};desktopContext.windows=[...desktopContext.windows.filter(value=>value.id!==info.id),info];publishDesktopState({windows:desktopContext.windows});return info;},reattach:unsupported,minimize:unsupported,signIn:unsupported,resetBounds:unsupported,
 focus:async windowId=>{record('native.focus',{windowId});},browser:unsupported,zoom:unsupported,setZoomKeyPassthrough:unsupported,
 list:async()=>desktopContext.windows,onState:listener=>{publishDesktopState=listener;return()=>{publishDesktopState=()=>{};};},onCloseRequested:()=>()=>{},
 control:async value=>{record('native.control',value);const info=desktopContext.windows.find(item=>item.id===value.windowId);if(!info)throw Error('Missing native window');if(value.type==='visibility')info.visible=value.visible;publishDesktopState({windows:desktopContext.windows});},
 captureLayout:async()=>structuredClone(nativeLayout),
 applyLayout:async value=>{record('native.applyLayout',value);if(fixtureWindow.__failApply){fixtureWindow.__failApply=false;throw Error('Synthetic native readiness failure');}},
};
const sourcePanel:PanelPlacement={id:'source-panel',kind:'files',canvasId:'canvas',binding:{authority:{kind:'local'},projectId:'project'},placement:'canvas',visible:true,collapsed:false,bounds:{x:24,y:56,width:480,height:500},order:0,alwaysOnTop:false};
const canvas={version:1 as const,id:'canvas',name:'Fixture canvas',preset:'custom' as const,viewport:{x:0,y:0,zoom:1},filter:'all' as const,projectIds:[],panels:[sourcePanel]};
const initial:WorkspaceEnvelope={projects:[],state:{version:1,revision:0,activeCanvasId:'canvas',canvases:[canvas],disabledKinds:[],integrations:{},profiles:[{version:1,id:'profile',name:'Fixture recovery',activeCanvasId:'canvas',canvases:[{...structuredClone(canvas),name:'Recovered canvas',panels:[]}],disabledKinds:[],integrations:{},nativeLayout,createdAt:'2026-11-02T00:00:00Z',updatedAt:'2026-11-02T00:00:00Z'}]}};
const plan=timelinePlan();plan.title='Validated fixture plan';plan.steps=[];
plan.agents=plan.agents.filter(job=>job.id==='ui'||job.id==='available').map(({stepId,...job})=>job);
const snapshot=timelineSnapshot('fixture-task');snapshot.data[0].value=plan;
const fixtureContext:ProjectContext={project:{id:'project',name:'Fixture project',authority:{kind:'local'},rootPath:'/fixture',createdAt:'2026-11-02T00:00:00Z'},machineName:'fixture host',editor:{available:false,label:'Editor'},branch:'main',head:'abc123',changes:{added:0,removed:0,files:0},lineage:[],scripts:[{id:'s1',name:'dev',command:'pnpm run dev'}],capabilities:{git:true,gitWrite:true,terminal:true,pullRequests:true}};
fixtureWindow.__suggestions={status:'ok',runner:'pnpm',runnerSource:'packageManager',multipleLockfiles:false,skipped:2,suggestions:[{name:'build',body:'vite build',command:'pnpm run build'},{name:'test',body:'vitest',command:'pnpm run test'},{name:'lint',body:'tsc --noEmit',command:'pnpm run lint'}]};
const loadFixtureSuggestions=async():Promise<ProjectScriptSuggestions>=>{const value=fixtureWindow.__suggestions;if(value instanceof Error)throw value;return structuredClone(value);};

type ActiveCanvas=WorkspaceEnvelope['state']['canvases'][number];
type UpdatePanel=(panel:PanelPlacement,patch:Partial<PanelPlacement>)=>Promise<void>;
function DetachableCanvas({canvas,latest,publish,updatePanel}:{canvas:ActiveCanvas;latest:{current:WorkspaceEnvelope};publish:(next:WorkspaceEnvelope)=>WorkspaceEnvelope;updatePanel:UpdatePanel}){
 const desktop=useDesktop();
 const renderBody=(panel:PanelPlacement)=>{
  if(desktop){const native=panelNativeWindow(panel,desktop.windows);if(native)return <div className="panel-note"><p>This view is open in another window.</p><button type="button" className="quiet" onClick={()=>void desktop.bridge.focus(native.id)}>Focus window</button></div>;}
  return <p>Granted file contents</p>;
 };
 return <WorkspaceCanvas canvas={canvas} panels={canvas.panels} projects={[]} disabledKinds={[]} title={()=>'Granted files'} updatePanel={updatePanel} updateViewport={async viewport=>{const next=structuredClone(latest.current);next.state.canvases[0].viewport=viewport;publish(next);}} setFilter={unsupported} detach={desktop?async panel=>{await detachPanelToNative(panel,desktop.detachSurface,updatePanel);}:undefined} renderBody={renderBody}/>;
}

function Fixture(){
 const [envelope,setEnvelope]=useState(()=>workspaceEnvelopeSchema.parse(structuredClone(initial))),latest=useRef(envelope);latest.current=envelope;
 const [planOpen,setPlanOpen]=useState(false);fixtureWindow.__planOpen=()=>setPlanOpen(true);
 const publish=(next:WorkspaceEnvelope)=>{const value=workspaceEnvelopeSchema.parse(next);latest.current=value;setEnvelope(value);return value;};
 const send=async(type:string,payload:Record<string,unknown>={})=>{
  record(type,payload);const next=structuredClone(latest.current);
  if(type==='workspace.profile.apply'){
   const profile=next.state.profiles.find(value=>value.id===payload.profileId);if(!profile)throw Error('Missing fixture profile');
   Object.assign(next.state,{activeCanvasId:profile.activeCanvasId,canvases:profile.canvases,disabledKinds:profile.disabledKinds,integrations:profile.integrations,nativeLayout:profile.nativeLayout});
  }else if(type==='workspace.profile.restore')next.state=structuredClone(payload.state as WorkspaceEnvelope['state']);
  else if(type==='workspace.panel.update'){
   const panel=next.state.canvases.flatMap(value=>value.panels).find(value=>value.id===payload.panelId);if(!panel)throw Error('Missing fixture panel');Object.assign(panel,payload.patch);
  }else throw Error('Unsupported fixture workspace command');
  next.state.revision++;return publish(next);
 };
 const prepare=async()=>{if(fixtureWindow.__failPrepare)throw Error('Synthetic draft flush refused');};
 const updatePanel=async(panel:PanelPlacement,patch:Partial<PanelPlacement>)=>{if(fixtureWindow.__failPanelUpdate){fixtureWindow.__failPanelUpdate=false;throw Error('Synthetic placement write failure');}await send('workspace.panel.update',{panelId:panel.id,patch});};
 const active=envelope.state.canvases.find(value=>value.id===envelope.state.activeCanvasId)!;
 return <DesktopProvider bridge={bridge} context={desktopContext}><main style={{height:'100vh',display:'flex',flexDirection:'column'}}>
  <label>Outside composer<input aria-label="Outside composer"/></label>
  <WorkspaceControls envelope={envelope} send={send} prepare={prepare} panels={active.panels} title={()=>'Granted files'} addPanel={unsupported} updatePanel={updatePanel} workspaceMode="retained-canvas"/>
  <div style={{display:'grid',gridTemplateColumns:'minmax(600px,1fr) 420px',flex:1,minHeight:0}}>
   <DetachableCanvas canvas={active} latest={latest} publish={publish} updatePanel={updatePanel}/>
   <ProjectContextCard threadTitle="Fixture project" plan={<PlanStatus snapshot={snapshot} threadId="fixture-task"/>} planOpen={planOpen} onTogglePlan={()=>setPlanOpen(value=>!value)} context={fixtureContext} threadId="fixture-task" onAction={async(type,payload)=>{record('project.'+type,payload);}} loadSuggestions={loadFixtureSuggestions}/>
  </div>
 </main></DesktopProvider>;
}
const rootHost=document.getElementById('root')! as HTMLElement&{__genRoot?:ReturnType<typeof createRoot>};
if(!rootHost.__genRoot)rootHost.__genRoot=createRoot(rootHost);
rootHost.__genRoot.render(<Fixture/>);
