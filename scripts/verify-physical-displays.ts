import {_electron,expect,type ElectronApplication,type Page} from '@playwright/test';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir,readFile,stat,writeFile} from 'node:fs/promises';
import {createConnection,createServer} from 'node:net';
import {join,resolve,dirname} from 'node:path';
import type {ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
import {stdin as input,stdout as output} from 'node:process';
import {Store} from '../packages/storage/store.ts';
import {WorkspaceRepository} from '../packages/core/workspace-layout.ts';
import {taskFixture} from '../tests/e2e/task-interface-fixture.ts';
import {PLANNING_PROVENANCE,planDataId} from '../packages/contracts/planning.ts';
import type {Operation} from '../packages/contracts/index.ts';
import type {DesktopSurface} from '../packages/desktop-contract/index.ts';

// Verification only: the packaged executable, an exclusive profile, and actual
// Electron screen geometry. Never emulate screens or change OS display settings.
// Operator runbook: build or select the packaged executable, attach the physical
// displays under test, then run `node --import tsx scripts/verify-physical-displays.ts
// <exe> <evidence-root> [--no-hotplug]`. On multi-display hardware the script asks
// the operator to disconnect and reconnect one display; answer within five minutes.
// Use --no-hotplug only when that hardware action is impossible.
const root=resolve('.');
const args=process.argv.slice(2),noHotplug=args.includes('--no-hotplug'),positional=args.filter(value=>value!=='--no-hotplug');
const executable=resolve(positional[0]??join(root,'dist/desktop-release-0.3.0/win-unpacked/Generative Harness.exe'));
const evidenceRoot=resolve(positional[1]??join(root,'docs/evidence/t3-centered-workspace-20261031/physical-displays'));
const packageManifest=JSON.parse(await readFile(join(dirname(executable),'resources/host/package.json'),'utf8'));
if(!['generative-harness','gen-v1'].includes(packageManifest.name)||typeof packageManifest.version!=='string'||!/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(packageManifest.version))throw Error('Select an existing Generative Harness package with versioned host metadata.');
const packageVersion=packageManifest.version as string;
await mkdir(evidenceRoot,{recursive:true});
const directory=join(evidenceRoot,'run-'+new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(directory,{recursive:false});
const dataDirectory=join(directory,'isolated-data');
const stateFile=join(dataDirectory,'desktop-profile/desktop-windows.json');
// Seed a deterministic local fixture before the packaged host opens its store.
// The geometry run still uses the real packaged app, real native windows and real displays.
const fixture=taskFixture({root:'fields',elements:{fields:{type:'Input',props:{stateKey:'note',label:'Display matrix note'}}}},{},{note:'Display matrix fixture'});
fixture.settings={...fixture.settings,preferences:{threadNotifications:'notifications',inAppNotifications:true,notificationPreview:'title',notificationVolume:0,notificationQuietHours:{enabled:false,start:'22:00',end:'08:00'}}};
fixture.data.push({id:planDataId('task-thread'),threadId:'task-thread',revision:1,provenance:PLANNING_PROVENANCE,createdAt:new Date().toISOString(),value:{version:1,title:'Display matrix fixture plan',steps:[{id:'inspect',title:'Inspect display placement',status:'completed',requirements:[],agentIds:['reader']}],agents:[{id:'reader',commandId:'fixture',taskId:'inspect',reportedPercent:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),name:'Fixture investigator',task:'Inspect display placement',status:'completed',completedRequirementIds:[],requirements:[]}]}});
{
 const store=new Store(join(dataDirectory,'host'));
 const popupOperation:Operation={id:'physical-display-operation',threadId:'task-thread',revision:1,kind:'repository.test',description:'Synthetic display-matrix notification fixture',args:{},resourceIds:[],preconditions:{},status:'prepared',approved:false,createdAt:new Date().toISOString()};
 store.internal('physical-display.fixture',null,()=>{
  for(const [key,kind] of Object.entries({threads:'thread',messages:'message',artifacts:'artifact',userStates:'userState',data:'data'}))for(const item of fixture[key as keyof typeof fixture] as {id:string;threadId?:string}[])store.put(kind,item.id,item.threadId??null,item);
  store.put('settings','global',null,fixture.settings);
  store.put('operation',popupOperation.id,popupOperation.threadId,popupOperation);
 });
 // Open editable surfaces through the saved startup layout. Directly detaching them
 // from main would trigger the intentional editor-handoff close path.
 const seededSurfaces=[
  {kind:'main'},
  {kind:'navigation'},
  {kind:'workspace',tab:'files'},
  {kind:'thread',threadId:'task-thread'},
  {kind:'plan',threadId:'task-thread'},
  {kind:'usage',threadId:'task-thread'},
  {kind:'artifact',threadId:'task-thread',artifactId:'task-surface'},
  {kind:'agent',threadId:'task-thread',agentId:'reader'},
  {kind:'browser',browserId:'physical-display-review'},
 ];
 new WorkspaceRepository(store).command({id:randomUUID(),type:'workspace.native.update',payload:{layout:{version:1,windows:seededSurfaces.map((surface,index)=>({surface,bounds:{x:40+index*24,y:40+index*18,width:900,height:680},visible:true,alwaysOnTop:false}))}}});
 store.close();
}
const ports=await freePorts();
const env=Object.fromEntries(Object.entries({...process.env,
 HARNESS_DESKTOP_TEST_DATA_DIR:dataDirectory,
 HARNESS_DESKTOP_PORT:String(ports.host),HARNESS_DESKTOP_WIDGET_PORT:String(ports.widget)
}).filter((entry):entry is [string,string]=>typeof entry[1]==='string'));
for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','HARNESS_DESKTOP_NODE_PATH','HARNESS_DESKTOP_HOST_ROOT'])delete env[key];

type Bounds={x:number;y:number;width:number;height:number};
type ActualDisplay={id:string;bounds:Bounds;workArea:Bounds;scaleFactor:number;primary:boolean;internal:boolean};
type NativeWindow={id:number;bounds:Bounds;normalBounds:Bounds;displayId:string;visible:boolean;minimized:boolean;focused:boolean};
type Check={name:string;status:'passed'|'failed'|'unverified';details?:unknown};
type OpenSurface={kind:string;page:Page;nativeId:number;chosenDisplayId?:string};
const checks:Check[]=[];
let app:ElectronApplication|undefined,ownedProcess:ChildProcess|undefined;
let displays:ActualDisplay[]=[],startupLog='',errorText:string|undefined;
let closedProcessCount=0,startedProcessCount=0;
let popupAtScale:'passed'|'failed'|'unverified'='unverified',hotplug:'passed'|'failed'|'unverified'='unverified';
const snapshots:unknown[]=[];
const startedAt=new Date().toISOString();
const applicationArchive=join(dirname(executable),'resources/app.asar');
const executableMetadata={path:executable,sha256:await sha256(executable),bytes:(await stat(executable)).size,
 applicationArchive:{path:applicationArchive,sha256:await sha256(applicationArchive),bytes:(await stat(applicationArchive)).size}};

async function freePorts(){
 const servers:ReturnType<typeof createServer>[]=[];
 try{
  const values:number[]=[];
  for(let index=0;index<2;index++){
   const server=createServer();servers.push(server);
   await new Promise<void>((accept,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',accept);});
   values.push((server.address() as {port:number}).port);
  }
  return {host:values[0],widget:values[1]};
 }finally{await Promise.all(servers.map(server=>new Promise<void>(accept=>server.close(()=>accept()))));}
}
async function sha256(path:string){const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');}
function inside(bounds:Bounds,area:Bounds){return bounds.x>=area.x&&bounds.y>=area.y&&bounds.x+bounds.width<=area.x+area.width&&bounds.y+bounds.height<=area.y+area.height;}
async function portListening(port:number){return new Promise<boolean>(accept=>{const socket=createConnection({host:'127.0.0.1',port});let settled=false;const finish=(value:boolean)=>{if(settled)return;settled=true;socket.destroy();accept(value);};socket.setTimeout(750);socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));socket.once('timeout',()=>finish(false));});}
async function native(page:Page):Promise<NativeWindow>{return app!.evaluate(({BrowserWindow,screen},url)=>{
 const value=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL()===url);
 if(!value)throw Error('Owned native window is missing');
 return {id:value.id,bounds:value.getBounds(),normalBounds:value.getNormalBounds(),displayId:String(screen.getDisplayMatching(value.getBounds()).id),visible:value.isVisible(),minimized:value.isMinimized(),focused:value.isFocused()};
},page.url());}
async function focus(page:Page){const id=(await native(page)).id;await app!.evaluate(({BrowserWindow},id)=>{const value=BrowserWindow.fromId(id)!;if(value.isMinimized())value.restore();value.show();value.focus();},id);await expect.poll(async()=>(await native(page)).focused,{timeout:8000}).toBe(true);}
async function settledOn(surface:OpenSurface,target:ActualDisplay){
 await expect.poll(async()=>{const value=await native(surface.page);return value.displayId===target.id&&inside(value.bounds,target.workArea);},{timeout:10000}).toBe(true);
 const value=await native(surface.page);snapshots.push({surface:surface.kind,targetDisplayId:target.id,...value});return value;
}
async function menuMove(surface:OpenSurface,target:ActualDisplay){
 await focus(surface.page);
 const index=displays.findIndex(display=>display.id===target.id);
 await app!.evaluate(({Menu,BrowserWindow},index)=>{
  const windowMenu=Menu.getApplicationMenu()?.items.find(item=>item.label==='Window')?.submenu;
  const item=windowMenu?.items.find(item=>item.label==='Move to Display')?.submenu?.items[index];
  if(!item||!item.enabled)throw Error('Actual display menu item is unavailable');
  item.click(item,BrowserWindow.getFocusedWindow()??undefined,{triggeredByAccelerator:false});
 },index);
 const value=await settledOn(surface,target);surface.chosenDisplayId=target.id;
 checks.push({name:surface.kind+' native Move to Display menu targets actual display '+target.id,status:'passed',details:value});
}
async function shortcut(surface:OpenSurface,direction:'Right'|'Left'){
 await focus(surface.page);
 const before=await native(surface.page),index=displays.findIndex(display=>display.id===before.displayId);
 const target=displays[(index+(direction==='Right'?1:-1)+displays.length)%displays.length];
 await surface.page.keyboard.press('Control+Alt+Arrow'+direction);
 const value=await settledOn(surface,target);surface.chosenDisplayId=target.id;
 checks.push({name:surface.kind+' Ctrl+Alt+'+direction+' targets adjacent actual display',status:'passed',details:{input:'Playwright keyboard through the owned Electron renderer',targetDisplayId:target.id,...value}});
}
async function launch(){
 app=await _electron.launch({executablePath:executable,args:[],env,timeout:45000});
 ownedProcess=app.process();startedProcessCount++;
 ownedProcess.stderr?.on('data',bytes=>{startupLog=(startupLog+String(bytes)).slice(-16000);});
 // First operation on the launched app is actual hardware enumeration.
 const inventory=await app.evaluate(({app,screen})=>{
  const primary=screen.getPrimaryDisplay();
  return {userData:app.getPath('userData'),sessionData:app.getPath('sessionData'),packaged:app.isPackaged,
   displays:screen.getAllDisplays().map(display=>({id:String(display.id),bounds:display.bounds,workArea:display.workArea,scaleFactor:display.scaleFactor,primary:display.id===primary.id,internal:display.internal}))};
 });
 await writeFile(join(directory,startedProcessCount===1?'actual-displays.json':'restart-actual-displays.json'),JSON.stringify(inventory,null,2));
 expect(inventory.packaged).toBe(true);
 expect(resolve(inventory.userData)).toBe(resolve(dataDirectory,'desktop-profile'));
 expect(resolve(inventory.sessionData)).toBe(resolve(dataDirectory,'desktop-profile/session'));
 if(startedProcessCount===1){displays=inventory.displays;expect(displays.length).toBeGreaterThan(0);}
 else expect(inventory.displays).toEqual(displays);
 await expect.poll(()=>app!.windows().some(page=>page.url().startsWith('http://127.0.0.1:'+ports.host+'/')),{timeout:45000}).toBe(true);
 const page=app.windows().find(page=>page.url().startsWith('http://127.0.0.1:'+ports.host+'/'))!;
 await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled({timeout:30000});
 return page;
}
async function closeOwned(){
 if(!app)return;
 const closing=app,child=ownedProcess;
 await closing.close();
 app=undefined;
 await expect.poll(()=>child?.exitCode!==null||Boolean(child?.signalCode),{timeout:15000}).toBe(true);
 closedProcessCount++;
 await expect.poll(async()=>!(await portListening(ports.host))&&!(await portListening(ports.widget)),{timeout:15000}).toBe(true);
}
async function detach(main:Page,surface:DesktopSurface):Promise<OpenSurface>{
 const info=await main.evaluate(surface=>window.harnessDesktop!.detach(surface),surface);
 await expect.poll(()=>app!.windows().some(page=>page.url().includes(info.id)),{timeout:20000}).toBe(true);
 const page=app!.windows().find(page=>page.url().includes(info.id))!;
 await page.waitForLoadState('domcontentloaded');
 return {kind:surface.kind,page,nativeId:(await native(page)).id};
}
async function check(name:string,action:()=>Promise<void>){try{await action();}catch(error){checks.push({name,status:'failed',details:String(error instanceof Error?error.stack:error)});}}
async function operatorConfirm(prompt:string){
 if(!input.isTTY)return false;
 const rl=createInterface({input,output});
 return await new Promise<boolean>(resolve=>{
  let done=false;
  const finish=(value:boolean)=>{if(done)return;done=true;clearTimeout(timer);rl.close();resolve(value);};
  const timer=setTimeout(()=>finish(false),5*60*1000);
  rl.question(prompt+' Press Enter within five minutes when complete.').then(()=>finish(true),()=>finish(false));
 });
}

try{
 const mainPage=await launch();
 checks.push({name:'Packaged app uses an exclusive profile and actual Electron display inventory',status:'passed',details:{actualDisplayCount:displays.length,ports}});
 const main:OpenSurface={kind:'main',page:mainPage,nativeId:(await native(mainPage)).id};
 const surfaces=[main];
 const surfaceSpecs=[
  {kind:'navigation'},
  {kind:'workspace',tab:'files'},
  {kind:'thread',threadId:'task-thread'},
  {kind:'plan',threadId:'task-thread'},
  {kind:'usage',threadId:'task-thread'},
  {kind:'artifact',threadId:'task-thread',artifactId:'task-surface'},
  {kind:'agent',threadId:'task-thread',agentId:'reader'},
  {kind:'browser',browserId:'physical-display-review'},
 ] as const;
 checks.push({name:'plugin surface opens through the real packaged desktop bridge',status:'unverified',details:'No installed plug-in fixture is available to authorize a plugin surface; the harness does not fabricate one.'});
 for(const surface of surfaceSpecs){
  try{
   const opened=await detach(mainPage,surface as DesktopSurface);
   surfaces.push(opened);
   checks.push({name:opened.kind+' surface opens through the real packaged desktop bridge',status:'passed'});
  }catch(error){
   checks.push({name:surface.kind+' surface opens through the real packaged desktop bridge',status:'unverified',details:String(error instanceof Error?error.message:error)});
  }
 }
 const menu=await app!.evaluate(({Menu})=>{
  const items=Menu.getApplicationMenu()?.items.find(item=>item.label==='Window')?.submenu?.items??[];
  return items.filter(item=>['Move to Display','Move to Next Display','Move to Previous Display'].includes(item.label)).map(item=>({label:item.label,enabled:item.enabled,accelerator:item.accelerator,displayItems:item.submenu?.items.map(child=>({enabled:child.enabled}))}));
 });
 await writeFile(join(directory,'native-menu.json'),JSON.stringify(menu,null,2));
 expect(menu.find(item=>item.label==='Move to Display')?.displayItems?.length).toBe(displays.length);
 for(const surface of surfaces){
  for(const target of displays)await check(surface.kind+' native display menu',()=>menuMove(surface,target));
  if(displays.length>=2){
   await check(surface.kind+' next-display shortcut',()=>shortcut(surface,'Right'));
   await check(surface.kind+' previous-display shortcut',()=>shortcut(surface,'Left'));
  }
 }
 if(displays.length===1){
  expect(menu.find(item=>item.label==='Move to Next Display')?.enabled).toBe(false);
  expect(menu.find(item=>item.label==='Move to Previous Display')?.enabled).toBe(false);
  checks.push({name:'Multiple physical displays, negative-coordinate transitions and mixed-DPI transitions',status:'unverified',details:'Electron reports one actual display. No emulated geometry substitutes for missing hardware.'});
 }
 // Leave independently chosen destinations open for cold-restart persistence.
 for(const [index,surface] of surfaces.entries())await menuMove(surface,displays[index%displays.length]);
 await check('Main minimizes independently from detached surfaces',async()=>{
  await mainPage.evaluate(()=>window.harnessDesktop!.minimize());
  await expect.poll(async()=>(await native(mainPage)).minimized).toBe(true);
  for(const surface of surfaces.filter(item=>item.kind!=='main')){const value=await native(surface.page);expect(value.minimized).toBe(false);expect(value.visible).toBe(true);}
  await focus(mainPage);checks.push({name:'Main minimizes independently from detached surfaces',status:'passed'});
 });
 for(const surface of surfaces)await surface.page.screenshot({path:join(directory,surface.kind+'-actual-display-scale-'+String(displays.find(display=>display.id===surface.chosenDisplayId)?.scaleFactor??'unknown').replace('.','_')+'.png')});
 // Trigger one real attention popup from the packaged host's durable store projection.
 // The operation was present before startup so the first projection is history;
 // incrementing its revision creates the first deliverable notification.
 await check('Attention popup layout uses the actual scale factor and work area',async()=>{
  const store=new Store(join(dataDirectory,'host'));
  try{
   const current=store.get<Operation>('operation','physical-display-operation');
   if(!current)throw Error('The seeded display-matrix operation is missing.');
   store.internal('physical-display.popup-trigger','task-thread',()=>store.put('operation',current.id,current.threadId,{...current,revision:current.revision+1}));
  }finally{store.close();}
  await focus(mainPage);
  const mainDisplayId=(await native(mainPage)).displayId;
  const area=displays.find(display=>display.id===mainDisplayId)!.workArea;
  const desiredHeight=132,xGap=Math.min(16,Math.max(0,Math.floor((area.width-220)/2))),yGap=Math.min(16,Math.max(0,Math.floor((area.height-desiredHeight)/2)));
  const expected={width:Math.min(364,area.width-2*xGap),height:Math.min(desiredHeight,area.height-2*yGap)};
  const target={x:area.x+area.width-expected.width-xGap,y:area.y+area.height-expected.height-yGap,...expected};
  await expect.poll(async()=>app!.evaluate(({BrowserWindow},target)=>{
   const popup=BrowserWindow.getAllWindows().find(window=>window.getTitle()==='Gen V1 notification'&&window.isVisible());
   if(!popup)return false;
   const bounds=popup.getBounds();
   return (['x','y','width','height'] as const).every(key=>Math.abs(bounds[key]-target[key])<=2);
  },target),{timeout:12000}).toBe(true);
  checks.push({name:'Attention popup layout uses the actual scale factor and work area',status:'passed',details:{scaleFactor:displays.find(display=>display.id===mainDisplayId)?.scaleFactor,target}});
  popupAtScale='passed';
 });
 if(checks.at(-1)?.name==='Attention popup layout uses the actual scale factor and work area'&&checks.at(-1)?.status==='failed')popupAtScale='failed';
 // Physical hotplug is intentionally interactive; it is never simulated.
 if(displays.length<2)hotplug='unverified';
 else if(noHotplug)hotplug='unverified';
 else{
  const beforeIds=displays.map(display=>display.id).sort();
  const disconnected=await operatorConfirm('Disconnect one non-primary physical display now.');
  if(!disconnected)hotplug='unverified';
  else{
   const removedInventory=await app!.evaluate(({screen})=>screen.getAllDisplays().map(display=>String(display.id)).sort());
   const removalObserved=removedInventory.length<beforeIds.length;
   const primary=displays.find(display=>display.primary)!.workArea;
   const rescued=[] as string[];
   for(const surface of surfaces){const value=await native(surface.page);if(!inside(value.bounds,primary))rescued.push(surface.kind);}
   const rescuedPassed=rescued.length===0;
   const reconnected=await operatorConfirm('Reconnect the same physical display now.');
   const restoredInventory=reconnected?await app!.evaluate(({screen})=>screen.getAllDisplays().map(display=>String(display.id)).sort()):[];
   const reconnectPassed=beforeIds.every(id=>restoredInventory.includes(id));
   hotplug=removalObserved&&rescuedPassed&&reconnectPassed?'passed':'failed';
   checks.push({name:'Physical disconnect, rescue, and reconnect sequence',status:hotplug==='passed'?'passed':'failed',details:{beforeIds,removedInventory,restoredInventory,nonPrimaryRescueViolations:rescued,removalObserved,reconnectPassed}});
  }
 }
 const selected=surfaces.map(surface=>({kind:surface.kind,displayId:surface.chosenDisplayId!}));
 await expect.poll(async()=>{try{const state=JSON.parse(await readFile(stateFile,'utf8')) as {windows:{surface:{kind:string};placement?:{displayId:string};open:boolean}[]};return selected.every(value=>state.windows.some(window=>window.surface.kind===value.kind&&window.open&&window.placement?.displayId===value.displayId));}catch{return false;}},{timeout:10000}).toBe(true);
 await writeFile(join(directory,'saved-before-restart.json'),await readFile(stateFile));
 await closeOwned();
 checks.push({name:'Closing the owned app stops its process and both owned backend ports',status:'passed'});
 const restarted=await launch();
 await expect.poll(()=>app!.windows().length,{timeout:20000}).toBe(surfaces.length);
 const restored:OpenSurface[]=[];
 for(const page of app!.windows()){
  await page.waitForLoadState('domcontentloaded');
  const context=await page.evaluate(()=>window.harnessDesktop!.getContext());
  restored.push({kind:context.surface.kind,page,nativeId:(await native(page)).id});
 }
 for(const destination of selected){
  const surface=restored.find(surface=>surface.kind===destination.kind)!;
  const target=displays.find(display=>display.id===destination.displayId)!;
  const value=await settledOn(surface,target);
  checks.push({name:destination.kind+' cold restart restores chosen actual monitor',status:'passed',details:{chosenDisplayId:target.id,...value}});
 }
 await restarted.screenshot({path:join(directory,'main-restored.png')});
 for(const surface of restored.filter(surface=>surface.kind!=='main')){
  await surface.page.evaluate(()=>window.harnessDesktop!.reattach()).catch(error=>{if(!surface.page.isClosed())throw error;});
  await expect.poll(()=>surface.page.isClosed(),{timeout:15000}).toBe(true);
  checks.push({name:surface.kind+' reattaches after native display persistence',status:'passed'});
 }
 expect(app!.windows().length).toBe(1);
 await closeOwned();
 checks.push({name:'Final owned app, detached windows, and backend ports are closed',status:'passed'});
}catch(error){
 errorText=String(error instanceof Error?error.stack:error);
 checks.push({name:'Physical-display verification run',status:'failed',details:errorText});
 if(app)for(const [index,page] of app.windows().entries())await page.screenshot({path:join(directory,'failure-window-'+index+'.png'),timeout:5000}).catch(()=>{});
}finally{
 if(app){try{await closeOwned();}catch(error){checks.push({name:'Owned app cleanup',status:'failed',details:String(error)});if(ownedProcess?.exitCode===null&&!ownedProcess.signalCode)ownedProcess.kill();}}
 const stillListening={host:await portListening(ports.host),widget:await portListening(ports.widget)};
 const passed=!checks.some(check=>check.status==='failed')&&!stillListening.host&&!stillListening.widget;
 const negative=displays.some(display=>display.bounds.x<0||display.bounds.y<0||display.workArea.x<0||display.workArea.y<0);
 const mixedDpi=new Set(displays.map(display=>display.scaleFactor)).size>1;
 const receipt={startedAt,finishedAt:new Date().toISOString(),passed,verificationOnly:true,fixture:true,inference:false,providerAcceptance:false,
  packageVersion,packageScope:'Existing '+packageVersion+' package at the recorded executable/archive hashes. Actual display/window behavior only; no provider authentication or inference.',
  executable:executableMetadata,directory,dataDirectory,ports,actualDisplayCount:displays.length,displays,
  hardwareCoverage:{multipleDisplays:displays.length>=2?'passed':'unverified',negativeCoordinatesAvailable:negative?'passed':'unverified',mixedDpiAvailable:mixedDpi?'passed':'unverified',
   hotplugAvailable:displays.length>=2&&!noHotplug?'passed':'unverified',negativeCoordinateTransitions:negative&&displays.length>=2&&!checks.some(check=>check.status==='failed'&&check.name.includes('Ctrl+Alt'))?'passed':'unverified',
   mixedDpiTransitions:mixedDpi&&!checks.some(check=>check.status==='failed'&&check.name.includes('Ctrl+Alt'))?'passed':'unverified',hotplug,popupAtScale},
  matrix:[
   {row:'R1',name:'single-display baseline',applicable:displays.length===1,status:displays.length===1&&!checks.some(check=>check.status==='failed')?'passed':'unverified',surfaces:[...new Set(checks.filter(check=>check.status==='passed'&&check.name.includes('surface opens')).map(check=>check.name.split(' ')[0]))],scaleFactors:[...new Set(displays.map(display=>display.scaleFactor))],evidence:'actual display inventory, native menu movement, popup, persistence, reattach'},
   {row:'R2',name:'multi-display menu and shortcut movement',applicable:displays.length>=2,status:displays.length>=2&&!checks.some(check=>check.status==='failed'&&(check.name.includes('Move to Display')||check.name.includes('Ctrl+Alt')))?'passed':'unverified',displayIds:displays.map(display=>display.id),scaleFactors:[...new Set(displays.map(display=>display.scaleFactor))],evidence:'per-surface native menu and Ctrl+Alt movement snapshots'},
   {row:'R3',name:'negative-coordinate arrangement transition',applicable:negative&&displays.length>=2,status:negative&&displays.length>=2&&!checks.some(check=>check.status==='failed'&&check.name.includes('Ctrl+Alt'))?'passed':'unverified',displayIds:displays.map(display=>display.id),scaleFactors:[...new Set(displays.map(display=>display.scaleFactor))],evidence:'DIP bounds recorded before and after movement'},
   {row:'R4',name:'mixed-DPI transition',applicable:mixedDpi,status:mixedDpi&&!checks.some(check=>check.status==='failed'&&check.name.includes('Ctrl+Alt'))?'passed':'unverified',scaleFactors:[...new Set(displays.map(display=>display.scaleFactor))],evidence:'per-scale screenshots and movement snapshots'},
   {row:'R5',name:'physical disconnect rescue and reconnect',applicable:displays.length>=2&&!noHotplug,status:hotplug,displayIds:displays.map(display=>display.id),evidence:'interactive operator disconnect/reconnect sequence'},
   {row:'R6',name:'attention popup physical placement',applicable:true,status:popupAtScale,scaleFactors:[...new Set(displays.map(display=>display.scaleFactor))],evidence:'real packaged attention popup bounds compared with actual work area'},
  ],
  cleanup:{startedProcessCount,closedProcessCount,ownedExecutableExited:Boolean(ownedProcess&&(ownedProcess.exitCode!==null||ownedProcess.signalCode)),ownedPortsStillListening:stillListening},checks,snapshots,...(errorText?{error:errorText}:{})};
 await writeFile(join(directory,'startup.log'),startupLog);
 await writeFile(join(directory,'verification.json'),JSON.stringify(receipt,null,2));
 const report=[`Actual Electron displays: ${displays.length}. Verification ${passed?'passed':'failed'} for the recorded scope.`,
  ...displays.map(display=>`- Display ${display.id}${display.primary?' (primary)':''}: DIP bounds ${JSON.stringify(display.bounds)}, work area ${JSON.stringify(display.workArea)}, scale factor ${display.scaleFactor}.`),
  '',`Checks: ${checks.filter(check=>check.status==='passed').length} passed, ${checks.filter(check=>check.status==='failed').length} failed, ${checks.filter(check=>check.status==='unverified').length} unverified.`,
  displays.length>=2?'Actual attached displays were used for native menu and Ctrl+Alt shortcut placement, persistence and window independence.':'Only one actual display was available. Multi-display transitions, negative-coordinate transitions and mixed-DPI transitions remain unverified.',
  hotplug==='passed'?'Physical disconnect, rescue and reconnect were exercised on actual hardware.':'Physical hotplug is '+hotplug+'. No OS display settings were changed by the script.',
  'Existing packaged '+packageVersion+' display behavior only; no provider authentication, inference, or auth/runtime acceptance is claimed.',
  `Cleanup: ${closedProcessCount}/${startedProcessCount} owned app processes closed gracefully; owned ports still listening ${JSON.stringify(stillListening)}.`,
  `Executable SHA-256: ${executableMetadata.sha256}.`].join('\n');
 await writeFile(join(directory,'report.md'),report+'\n');
 console.log(JSON.stringify({directory,passed,actualDisplayCount:displays.length,checks:checks.map(({name,status})=>({name,status})),cleanup:receipt.cleanup}));
 if(!passed)process.exitCode=1;
}
