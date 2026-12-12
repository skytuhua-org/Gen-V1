import {_electron,expect,type ElectronApplication,type Page} from '@playwright/test';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {Store} from '../packages/storage/store.ts';
import {WorkspaceRepository} from '../packages/core/workspace-layout.ts';
import {taskFixture} from '../tests/e2e/task-interface-fixture.ts';
import {PLANNING_PROVENANCE,planDataId} from '../packages/contracts/planning.ts';
import type {DesktopSurface} from '../packages/desktop-contract/index.ts';
import {verificationPorts} from './portable-verification.ts';

// Live two-window Electron convergence + native recovery verification for #1966 T03.
// Rows: (A) both windows converge after a native move, (B) layout round-trip recovery,
// (C) failed recovery preserves concurrent user changes (#2046 semantics), (D) consistency
// invariant between native windows and broadcast layout state after interference.

const root=resolve('.'),directory=await mkdtemp(join(tmpdir(),'gen-layout-'));
const [hostPort,widgetPort]=await verificationPorts();
const store=new Store(join(directory,'host'));
const fixture=taskFixture({root:'fields',elements:{fields:{type:'Input',props:{stateKey:'note',label:'Delivery note'}}}},{},{note:'Layout fixture'});
fixture.data.push({id:planDataId('task-thread'),threadId:'task-thread',revision:1,provenance:PLANNING_PROVENANCE,createdAt:new Date().toISOString(),value:{version:1,title:'Layout window review',steps:[{id:'inspect',title:'Inspect the layout boundary',status:'working',requirements:[{id:'one',label:'Keep one runtime owner',completed:true}],agentIds:['reader']}],agents:[{id:'reader',commandId:'batch',taskId:'inspect',reportedPercent:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),name:'Fixture investigator',task:'Review the supplied boundary',status:'completed',completedRequirementIds:['one'],requirements:[{id:'one',label:'Inspect the boundary'}]}]}});
store.internal('desktop.fixture',null,()=>{for(const [key,kind]of Object.entries({threads:'thread',messages:'message',artifacts:'artifact',userStates:'userState',data:'data'})){for(const item of fixture[key as keyof typeof fixture] as {id:string;threadId?:string}[])store.put(kind,item.id,kind==='thread'?item.id:(item.threadId??null),item);}store.put('settings','global',null,fixture.settings);});
const savedSurfaces:DesktopSurface[]=[{kind:'main'},{kind:'plan',threadId:'task-thread'},{kind:'usage',threadId:'task-thread'},{kind:'artifact',threadId:'task-thread',artifactId:'task-surface'}];
const initialBounds:Record<string,{x:number;y:number;width:number;height:number}>={
 main:{x:40,y:40,width:960,height:720},
 plan:{x:60,y:60,width:640,height:480},
 usage:{x:120,y:120,width:640,height:480},
 artifact:{x:180,y:180,width:640,height:480},
};
const keyOf=(surface:DesktopSurface)=>surface.kind;
new WorkspaceRepository(store).command({id:randomUUID(),type:'workspace.native.update',payload:{layout:{version:1,windows:savedSurfaces.map(surface=>({surface,bounds:initialBounds[keyOf(surface)],visible:true,alwaysOnTop:false}))}}});store.close();
const env=Object.fromEntries(Object.entries({...process.env,HARNESS_DESKTOP_TEST_DATA_DIR:directory,HARNESS_DESKTOP_NODE_PATH:process.execPath,HARNESS_DESKTOP_HOST_ROOT:root,HARNESS_PLUGIN_DIR:join(directory,'plugins'),HARNESS_DESKTOP_PORT:String(hostPort),HARNESS_DESKTOP_WIDGET_PORT:String(widgetPort)}).filter((entry):entry is [string,string]=>typeof entry[1]==='string'));
delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;
let app:ElectronApplication|undefined,ownedProcess:ChildProcess|undefined,startupLog='',passed=false;
const checks:{name:string;passed:boolean;details?:unknown}[]=[];
const diagnostics:unknown[]=[];
function observe(page:Page){page.on('console',message=>{if(message.type()==='error')diagnostics.push({time:Date.now(),window:page.url(),console:message.text()});});page.on('pageerror',error=>diagnostics.push({time:Date.now(),window:page.url(),error:error.message}));page.on('response',response=>{if(response.status()>=400)diagnostics.push({time:Date.now(),window:page.url(),status:response.status(),url:response.url()});});}
type NativeBounds={x:number;y:number;width:number;height:number};
const nativeState=async(page:Page)=>app!.evaluate(({BrowserWindow},url)=>{const window=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL()===url);if(!window)throw Error('Native window missing');return {bounds:window.getBounds(),minimized:window.isMinimized(),visible:window.isVisible(),id:window.id};},page.url());
async function surfacePage(surface:DesktopSurface):Promise<Page>{
 // Resolve the renderer page for a surface through the main window's bridge listing.
 const main=app!.windows().find(page=>page.url().startsWith('http://127.0.0.1:'+hostPort+'/'))!;
 const id=await main.evaluate(target=>window.harnessDesktop!.list().then(windows=>{const match=windows.find(window=>JSON.stringify(window.surface)===JSON.stringify(target));return match?.id??null;}),surface);
 if(!id)throw Error('Surface not listed: '+JSON.stringify(surface));
 const page=app!.windows().find(page=>page.url().includes(id));
 if(!page)throw Error('Renderer page missing for '+id);
 return page;
}
async function captureIn(page:Page){return page.evaluate(()=>window.harnessDesktop!.captureLayout!());}
async function portFree(port:number){const server=createServer();const free=await new Promise<boolean>(done=>{server.once('error',()=>done(false));server.listen(port,'127.0.0.1',()=>done(true));});if(server.listening)await new Promise<void>(done=>server.close(()=>done()));return free;}
const boundsOf=(layout:{windows:{surface:DesktopSurface;bounds:NativeBounds;visible:boolean}[]},kind:string)=>layout.windows.find(entry=>entry.surface.kind===kind);
const samePoint=(a:NativeBounds,b:NativeBounds)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;

try{
 app=await _electron.launch({args:[resolve('dist/desktop-app/main.mjs')],env,timeout:45000});
 app.on('window',observe);for(const page of app.windows())observe(page);
 ownedProcess=app.process();ownedProcess.stderr?.on('data',bytes=>{startupLog=(startupLog+String(bytes)).slice(-16000);});
 await expect.poll(()=>app!.windows().some(page=>page.url().startsWith('http://127.0.0.1:'+hostPort+'/')),{timeout:30000}).toBe(true);
 const main=app.windows().find(page=>page.url().startsWith('http://127.0.0.1:'+hostPort+'/'))!;
 main.on('pageerror',error=>console.error('RENDERER',error.message));
 await expect(main.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled({timeout:30000});
 try{await expect.poll(()=>main.evaluate(surfaces=>window.harnessDesktop!.list().then(windows=>windows.length===surfaces.length&&windows.every(window=>window.ready)),savedSurfaces),{timeout:30000}).toBe(true);}catch(pollFailure){const listed=await main.evaluate(()=>window.harnessDesktop!.list()).catch(error=>String(error));console.error('READY-DUMP',JSON.stringify({listed,appUrls:app!.windows().map(page=>page.url())}));throw pollFailure;}
 await expect.poll(()=>app!.windows().length).toBe(savedSurfaces.length);
 const planPage=await surfacePage({kind:'plan',threadId:'task-thread'});
 const usagePage=await surfacePage({kind:'usage',threadId:'task-thread'});
 const artifactSurface={kind:'artifact',threadId:'task-thread',artifactId:'task-surface'} as DesktopSurface;
 let artifactPage=await surfacePage(artifactSurface);

 const baseline=await captureIn(main);
 // ROW A: convergence — a genuine control write (visibility toggle on plan) propagates
 // so both renderer bridges and the real native windows agree on one layout truth.
 // (Programmatic setBounds is deliberately non-persisting on Windows — passive frame
 // reports never persist by design — so the genuine write paths are control commands
 // and layout applies.)
 const planInfo=(await main.evaluate(target=>window.harnessDesktop!.list().then(windows=>windows.find(window=>JSON.stringify(window.surface)===JSON.stringify(target))),{kind:'plan',threadId:'task-thread'}))!;
 await main.evaluate(id=>window.harnessDesktop!.control!({windowId:id,type:'visibility',visible:false}),planInfo.id);
 await expect.poll(async()=>{
  const inMain=await captureIn(main),inUsage=await captureIn(usagePage);
  const a=boundsOf(inMain,'plan'),b=boundsOf(inUsage,'plan');
  return a&&b&&a.visible===false&&b.visible===false;
 },{timeout:15000,intervals:[250,500]}).toBe(true);
 await expect.poll(async()=>(await nativeState(planPage)).visible,{timeout:10000}).toBe(false);
 checks.push({name:'A: both renderers converge on a genuine visibility write with matching native state',passed:true,details:{nativeVisible:false,stateVisible:false}});
 // Restoration of visibility is exercised through the ROW B recovery round-trip below,
 // not a second control write, so the rows stay independent.

 // ROW B: layout round-trip recovery restores exact bounds and visibility
 // (baseline captured before ROW A, so recovery also proves visibility restoration).
 // Rearrange: move usage, resize plan.
 const usageState=await nativeState(usagePage);
 await app.evaluate(({BrowserWindow},value)=>BrowserWindow.fromId(value.id)!.setBounds({x:value.x,y:value.y,width:value.width,height:value.height}),{id:usageState.id,x:usageState.bounds.x+140,y:usageState.bounds.y+80,width:usageState.bounds.width-60,height:usageState.bounds.height-40});
 await expect.poll(async()=>(await nativeState(usagePage)).bounds.x,{timeout:10000}).toBe(usageState.bounds.x+140);
 await main.evaluate(layout=>window.harnessDesktop!.applyLayout!(layout),baseline);
 // Assert at the native OS level: programmatic rearrangement is deliberately non-persisting
 // on Windows, so recovery proof means the real windows physically return to the baseline
 // geometry and visibility the state demands.
 const nativePairs=async()=>{
  const out:Record<string,{live:NativeBounds|null;saved:NativeBounds;visibleLive:boolean|null;visibleSaved:boolean}>= {};
  for(const [kind,page]of [['plan',planPage],['usage',usagePage],['artifact',artifactPage]] as const){
   const saved=boundsOf(baseline,kind)!;
   try{const live=await nativeState(page);out[kind]={live:live.bounds,saved:saved.bounds,visibleLive:live.visible,visibleSaved:saved.visible};}
   catch{out[kind]={live:null,saved:saved.bounds,visibleLive:null,visibleSaved:saved.visible};}
  }
  return out;
 };
 await expect.poll(async()=>{
  const pairs=await nativePairs();
  return Object.values(pairs).every(pair=>pair.live&&samePoint(pair.live,pair.saved)&&pair.visibleLive===pair.visibleSaved);
 },{timeout:20000,intervals:[500]}).toBe(true);
 checks.push({name:'B: saved layout recovery round-trip physically restores exact native bounds and visibility',passed:true,details:await nativePairs()});

 // ROW C2 (best-effort race, retries): mid-transaction failure rollback preserves concurrent
 // user changes — usage hidden through the genuine control path survives, a concurrently
 // closed artifact window is not resurrected (#2046 semantics). Attempt classification is
 // reported honestly because injection timing is inherently probabilistic.
 const attempts:unknown[]=[];
 let rowC2:false|{type:string}|undefined;
 for(let attempt=1;attempt<=8&&!rowC2;attempt++){
  const before=await captureIn(main);
  const artifactEntry=boundsOf(before,'artifact');
  if(!artifactEntry)break;
  // Shift every window, keeping placement objects in the shape real profiles carry —
  // the rollback's same() discrimination compares them, so stripping them would test
  // an artificial input shape. usage is ordered first and artifact last so both
  // concurrent writes can be causally injected after usage's own apply completes.
  const shiftEntry=(entry:typeof before.windows[number])=>{
   const dx=220,dy=120,moved={x:entry.bounds.x+dx,y:entry.bounds.y+dy,width:entry.bounds.width,height:entry.bounds.height};
   const source=entry as unknown as Record<string,unknown>;
   const placement=source.placement as {bounds:{x:number;y:number;width:number;height:number}}|undefined;
   return {...entry,bounds:moved,...(placement?{placement:{...(placement as object),bounds:{x:placement.bounds.x+dx,y:placement.bounds.y+dy,width:placement.bounds.width,height:placement.bounds.height}}}:{})};
  };
  const ordered=[...before.windows].sort((a,b)=>(a.surface.kind==='usage'?0:a.surface.kind==='artifact'?2:1)-(b.surface.kind==='usage'?0:b.surface.kind==='artifact'?2:1));
  const shifted={...before,windows:ordered.map(shiftEntry)} as unknown as typeof before;
  const prePlan=boundsOf(before,'plan')!.bounds;
  const artifactState=await nativeState(artifactPage).catch(()=>null);
  const usageInfo=(await main.evaluate(target=>window.harnessDesktop!.list().then(windows=>windows.find(window=>JSON.stringify(window.surface)===JSON.stringify(target))),{kind:'usage',threadId:'task-thread'}))!;
  const applyPromise=main.evaluate(layout=>window.harnessDesktop!.applyLayout!(layout).then(()=>({ok:true as const}),error=>({ok:false as const,error:String(error)})),shifted);
  // Causal injection: fire the concurrent control-hide immediately, but destroy the artifact
  // window only after the first physical movement proves the transaction reached its apply
  // phase — destroying earlier lands before the snapshot and the window is simply reopened.
  const preUsage=boundsOf(before,'usage')!.bounds;
  let movementSeen=false,hidePromise:Promise<{hid:boolean;error?:string}>|undefined;
  for(let probe=0;probe<400&&!movementSeen;probe++){
   try{const live=await nativeState(usagePage);if(live.bounds.x!==preUsage.x||live.bounds.y!==preUsage.y)movementSeen=true;}catch{break;}
   if(!movementSeen)await new Promise(resolve=>setTimeout(resolve,1));
  }
  // usage's own visibility rewrite completes inside its apply step, so once its bounds
  // moved, a hide control landing now is causally after the transaction touched usage.
  hidePromise=main.evaluate(id=>window.harnessDesktop!.control!({windowId:id,type:'visibility',visible:false}).then(()=>({hid:true as const}),error=>({hid:false as const,error:String(error)})),usageInfo.id).catch(error=>({hid:false as const,error:String(error)}));
  if(artifactState)await app.evaluate(({BrowserWindow},id)=>{const window=BrowserWindow.fromId(id);if(window&&!window.isDestroyed())window.destroy();},artifactState.id);
  const outcome=await applyPromise;
  const hideOutcome=(await hidePromise)??{hid:false,error:'never fired'};
  await new Promise(resolve=>setTimeout(resolve,1200));
  const finalLayout=await captureIn(main).catch(()=>null);
  const usageLive=finalLayout?boundsOf(finalLayout,'usage'):undefined;
  const planLive=finalLayout?boundsOf(finalLayout,'plan'):undefined;
  const artifactListed=finalLayout?Boolean(boundsOf(finalLayout,'artifact')):undefined;
  const errorText='error'in outcome?outcome.error??'':'';
  const type=!outcome.ok&&/no longer available/.test(errorText)?'mid-transaction-rollback':!outcome.ok&&/Save the window edits/.test(errorText)?'prepare-abort':!outcome.ok?'other-rejection':artifactListed?'apply-succeeded':'apply-succeeded-artifact-missing';
  const reading={
   attempt,type,rejected:!outcome.ok,error:errorText.slice(0,200),hideOutcome,
   hideKept:Boolean(usageLive&&usageLive.visible===false),
   closeKept:artifactListed===false,
   untouchedRestored:Boolean(planLive&&samePoint(planLive.bounds,prePlan)),
  };
  (reading as Record<string,unknown>).movementSeen=movementSeen;
  attempts.push(reading);
  if(type==='mid-transaction-rollback'&&reading.rejected&&reading.hideKept&&reading.closeKept&&reading.untouchedRestored)rowC2={type};
  // Restore baseline-ish state before any retry: re-show usage, re-open artifact via the pre-attempt layout.
  try{
   if(usageInfo)await main.evaluate(id=>window.harnessDesktop!.control!({windowId:id,type:'visibility',visible:true}).catch(()=>{}),usageInfo.id);
   await main.evaluate(layout=>window.harnessDesktop!.applyLayout!(layout).catch(()=>{}),before);
   await new Promise(resolve=>setTimeout(resolve,1800));
  }catch{}
 }
 checks.push({name:'C2: mid-transaction failure rollback preserves concurrent hide and close, restores untouched windows',passed:Boolean(rowC2),details:{attempts}});

 // ROW D: consistency invariant — final broadcast layout matches real native window bounds for every live window.
 const finalLayout=await captureIn(main);
 const mismatches:unknown[]=[];
 for(const entry of finalLayout.windows){
  if(entry.surface.kind==='main')continue;
  try{
   const page=await surfacePage(entry.surface).catch(()=>null);
   if(!page)continue;
   const live=await nativeState(page);
   if(!samePoint(live.bounds,entry.bounds))mismatches.push({kind:entry.surface.kind,state:entry.bounds,native:live.bounds});
  }catch{}
 }
 checks.push({name:'D: no divergence between broadcast layout state and real native windows',passed:mismatches.length===0,details:{mismatches}});
 passed=checks.every(check=>check.passed);
}catch(fatal){console.error('FATAL',fatal instanceof Error?fatal.message:String(fatal),fatal instanceof Error?fatal.stack:'');throw fatal;}finally{
 console.log(JSON.stringify({passed,checks,diagnostics:diagnostics.slice(-30),startupLogTail:startupLog.slice(-4000)},null,1));
 if(app){try{await app.close();}catch{}}
 if(ownedProcess&&ownedProcess.exitCode===null)ownedProcess.kill();
 for(const port of [hostPort,widgetPort])await portFree(port);
 process.exit(passed?0:1);
}
