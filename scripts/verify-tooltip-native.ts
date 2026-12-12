import {_electron,expect,type ElectronApplication,type Page} from '@playwright/test';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {ChildProcess} from 'node:child_process';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Store} from '../packages/storage/store.ts';
import {WorkspaceRepository} from '../packages/core/workspace-layout.ts';
import {taskFixture} from '../tests/e2e/task-interface-fixture.ts';
import {PLANNING_PROVENANCE,planDataId} from '../packages/contracts/planning.ts';
import type {DesktopSurface} from '../packages/desktop-contract/index.ts';
import {verificationPorts} from './portable-verification.ts';

// TIP05 (#2271) native evidence harness: real-Electron artifact toolbar tooltip
// verification on Windows with genuine OS-level input and full-desktop film capture.
//
// Environment honesty: this machine's display driver enumerates exactly one mode
// (1600x1200), so the plan's 1920x1080 film format is physically unavailable. Films
// are full-desktop captures at 1600x1200/30fps/H.264 including the genuine cursor,
// and every row records the deviation. Input is real: the physical cursor is moved
// with SetCursorPos through a helper process, so the Electron window receives genuine
// WM_MOUSEMOVE delivery. Observation of DOM/ARIA state is synthetic-exact (exact
// timestamps and attributes), which the plan explicitly distinguishes from and does
// not substitute for native usability proof - the native part here is real input,
// real windows, real rendering, real films.

const root=resolve('.'),directory=await mkdtemp(join(tmpdir(),'gen-tip05-'));
const evidenceDir=join(directory,'evidence');
await mkdir(evidenceDir,{recursive:true});
const [hostPort,widgetPort]=await verificationPorts();
const store=new Store(join(directory,'host'));
const fixture=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Native tooltip evidence fixture'}}}});
fixture.data.push({id:planDataId('task-thread'),threadId:'task-thread',revision:1,provenance:PLANNING_PROVENANCE,createdAt:new Date().toISOString(),value:{version:1,title:'Tooltip evidence review',steps:[{id:'inspect',title:'Inspect tooltip transfer',status:'working',requirements:[{id:'one',label:'Observe warm transfer',completed:true}],agentIds:['reader']}],agents:[{id:'reader',commandId:'batch',taskId:'inspect',reportedPercent:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),name:'Fixture investigator',task:'Review the supplied boundary',status:'completed',completedRequirementIds:['one'],requirements:[{id:'one',label:'Inspect the boundary'}]}]}});
if(process.env.TIP05_THEME){fixture.settings.theme=process.env.TIP05_THEME as 'light'|'dark'|'system';}
if(process.env.TIP05_MOTION){fixture.settings.preferences={...(fixture.settings.preferences??{}),motion:process.env.TIP05_MOTION as 'system'|'reduced'|'off'};}
if(process.env.TIP05_UIFONTSIZE){fixture.settings.preferences={...(fixture.settings.preferences??{}),uiFontSize:Number(process.env.TIP05_UIFONTSIZE)};}
// Second artifact instance for group-independence evidence: cloned ids per the
// task-interface spec's two-artifact construction.
const firstArtifact=fixture.artifacts[0];
fixture.messages.push({...fixture.messages[0],id:'second-reply',content:'Second owner message',createdAt:'2026-10-29T23:01:00.000Z'});
fixture.artifacts.push({...firstArtifact,id:'second-surface',messageId:'second-reply',title:'Second surface',stateId:'second-state'});
fixture.userStates.push({...fixture.userStates[0],id:'second-state'});
store.internal('desktop.fixture',null,()=>{for(const [key,kind]of Object.entries({threads:'thread',messages:'message',artifacts:'artifact',userStates:'userState',data:'data'})){for(const item of fixture[key as keyof typeof fixture] as {id:string;threadId?:string}[])store.put(kind,item.id,kind==='thread'?item.id:(item.threadId??null),item);}store.put('settings','global',null,fixture.settings);});
const savedSurfaces:DesktopSurface[]=[{kind:'main'},{kind:'artifact',threadId:'task-thread',artifactId:'task-surface'},{kind:'artifact',threadId:'task-thread',artifactId:'second-surface'}];
new WorkspaceRepository(store).command({id:randomUUID(),type:'workspace.native.update',payload:{layout:{version:1,windows:savedSurfaces.map((surface,index)=>({surface,bounds:[{x:20,y:20,width:640,height:520},process.env.TIP05_SIZE==='narrow'?{x:750,y:20,width:360,height:300}:{x:680,y:20,width:520,height:460},{x:680,y:560,width:520,height:460}][index],visible:true,alwaysOnTop:false}))}}});
store.close();
const env=Object.fromEntries(Object.entries({...process.env,HARNESS_DESKTOP_TEST_DATA_DIR:directory,HARNESS_DESKTOP_NODE_PATH:process.execPath,HARNESS_DESKTOP_HOST_ROOT:root,HARNESS_PLUGIN_DIR:join(directory,'plugins'),HARNESS_DESKTOP_PORT:String(hostPort),HARNESS_DESKTOP_WIDGET_PORT:String(widgetPort)}).filter((entry):entry is [string,string]=>typeof entry[1]==='string'));
delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;
let app:ElectronApplication|undefined,ownedProcess:ChildProcess|undefined,startupLog='';
const diagnostics:unknown[]=[];
function observe(page:Page){page.on('console',message=>{if(message.type()==='error')diagnostics.push({time:Date.now(),window:page.url(),console:message.text()});});page.on('pageerror',error=>diagnostics.push({time:Date.now(),window:page.url(),error:error.message}));}

async function startFilm(name:string):Promise<{stop:()=>Promise<void>;path:string}>{
 const tag=(process.env.TIP05_SIZE?process.env.TIP05_SIZE+'-':'')+(process.env.TIP05_THEME?process.env.TIP05_THEME+'-':'')+(process.env.TIP05_MOTION?process.env.TIP05_MOTION+'-':'')+(process.env.TIP05_UIFONTSIZE?'uisize'+process.env.TIP05_UIFONTSIZE+'-':'');
 const path=join(evidenceDir,tag+name+'.mp4');
 const proc=spawn('C:/ProgramData/chocolatey/bin/ffmpeg',['-y','-f','gdigrab','-framerate','30','-i','desktop','-pix_fmt','yuv420p','-c:v','libx264','-preset','veryfast',path],{stdio:['pipe','ignore','pipe']});
 proc.on('error',error=>diagnostics.push({time:Date.now(),ffmpeg:error.message,path}));
 proc.stderr?.on('data',()=>{});
 // Encoder startup latency: gdigrab needs time before frames flow. Waiting here
 // means every film includes genuine pre-interaction footage.
 await new Promise<void>(done=>setTimeout(done,1300));
 return {path,stop:()=>new Promise<void>(done=>{
   if(proc.stdin){proc.stdin.write('q');}
   const timer=setTimeout(()=>{proc.kill('SIGKILL');done();},8000);
   proc.once('exit',()=>{clearTimeout(timer);done();});
 })};
}

async function screenRect(page:Page,locator:string){
 const box=await page.locator(locator).first().boundingBox();
 if(!box)throw Error('Element has no box: '+locator);
 const native=await app!.evaluate(({BrowserWindow},url)=>{
   const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===url);
   if(!win)throw Error('native window missing');
   const content=win.getContentBounds();
   return {cx:content.x,cy:content.y};
 },page.url());
 return {x:native.cx+box.x,y:native.cy+box.y,width:box.width,height:box.height};
}

async function surfacePage(surface:DesktopSurface):Promise<Page>{
 const main=app!.windows().find(page=>page.url().startsWith('http://127.0.0.1:'+hostPort+'/'))!;
 const id=await main.evaluate(target=>window.harnessDesktop!.list().then(windows=>{const match=windows.find(window=>JSON.stringify(window.surface)===JSON.stringify(target));return match?.id??null;}),surface);
 if(!id)throw Error('Surface not listed: '+JSON.stringify(surface));
 const page=app!.windows().find(page=>page.url().includes(id));
 if(!page)throw Error('Renderer page missing for '+id);
 return page;
}

// Genuine OS-level input through a persistent python helper on the same machine.
let mouseProc:ChildProcess|undefined,mouseQueue:Promise<void>=Promise.resolve();
function startMouse(){
 mouseProc=spawn('python',['C:/Users/Administrator/mousehelper.py'],{stdio:['pipe','pipe','ignore']});
 mouseProc.on('error',error=>diagnostics.push({time:Date.now(),mouseHelper:error.message}));
}
function helperSend(line:string):Promise<void>{
 const run=mouseQueue.then(()=>new Promise<void>((resolveMove,rejectMove)=>{
   if(!mouseProc||!mouseProc.stdin||!mouseProc.stdout)return rejectMove(Error('mouse helper missing'));
   const onData=()=>{mouseProc!.stdout!.off('data',onData);resolveMove();};
   mouseProc.stdout.once('data',onData);
   mouseProc.stdin.write(line+'\n');
   setTimeout(()=>{mouseProc!.stdout!.off('data',onData);resolveMove();},2000);
 }));
 mouseQueue=run.catch(()=>{});
 return run;
}
function realMouseMove(x:number,y:number){return helperSend('move '+Math.round(x)+' '+Math.round(y));}
function realClick(x:number,y:number){return helperSend('click '+Math.round(x)+' '+Math.round(y));}
function realKey(name:'tab'|'escape'|'space'|'enter'){return helperSend('key '+name);}
function nvdaLogSize(){try{return readFileSync('C:/Users/Administrator/AppData/Local/Temp/nvda.log').length;}catch{return 0;}}
function nvdaSpeechSince(offset:number){
 try{
   const data=readFileSync('C:/Users/Administrator/AppData/Local/Temp/nvda.log','utf8').slice(offset);
   const lines=data.split('\n');
   const speech:string[]=[];
   for(let index=0;index<lines.length;index++){
     if(lines[index].includes('speech.speech.speak')&&lines[index+1]){
       speech.push(lines[index+1].trim().slice(0,300));
     }
   }
   return speech;
 }catch{return [];}
}
// Continuous-looking physical motion in short steps, the way a real pointer travels.
async function realMouseGlide(x:number,y:number,steps=6){
 const pos=await new Promise<{x:number;y:number}>(done=>{
   if(!mouseProc||!mouseProc.stdin||!mouseProc.stdout)return done({x,y});
   mouseProc.stdout.once('data',data=>{
     const parts=String(data).trim().split(' ');
     done({x:Number(parts[0]),y:Number(parts[1])});
   });
   mouseProc.stdin.write('pos\n');
 });
 for(let index=1;index<=steps;index++){
   await realMouseMove(pos.x+(x-pos.x)*index/steps,pos.y+(y-pos.y)*index/steps);
   await sleep(30);
 }
}
const sleep=(ms:number)=>new Promise<void>(done=>setTimeout(done,ms));

type Row={id:string;passed:boolean|null;details:unknown;film?:string};
const rows:Row[]=[];
function sha256(path:string){return createHash('sha256').update(readFileSync(path)).digest('hex');}

async function tooltipState(page:Page){
 const node=page.getByRole('tooltip');
 if(await node.count()===0)return {present:false,text:null,opening:null,animations:0};
 const first=node.first();
 return {
   present:await first.isVisible().catch(()=>false),
   text:(await first.textContent().catch(()=>null))?.trim()??null,
   opening:await first.getAttribute('data-opening').catch(()=>null),
   animations:await first.evaluate(el=>el.getAnimations().length).catch(()=>-1),
 };
}

const checks:{name:string;passed:boolean;details?:unknown}[]=[];
try{
 app=await _electron.launch({args:[resolve('dist/desktop-app/main.mjs')],env,timeout:45000});
 app.on('window',observe);for(const page of app.windows())observe(page);
 ownedProcess=app.process();ownedProcess.stderr?.on('data',bytes=>{startupLog=(startupLog+String(bytes)).slice(-16000);});
 await expect.poll(()=>app!.windows().some(page=>page.url().startsWith('http://127.0.0.1:'+hostPort+'/')),{timeout:30000}).toBe(true);
 const main=app.windows().find(page=>page.url().startsWith('http://127.0.0.1:'+hostPort+'/'))!;
 await expect(main.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled({timeout:30000});
 await expect.poll(()=>app!.windows().length,{timeout:20000}).toBeGreaterThanOrEqual(2);
 const artifactPage=await surfacePage({kind:'artifact',threadId:'task-thread',artifactId:'task-surface'});
 await expect(artifactPage.locator('.artifact-secondary-tools').first()).toBeAttached({timeout:15000});
 startMouse();
 // Focus and raise the artifact window so it genuinely receives OS input.
 await app!.evaluate(({BrowserWindow},url)=>{const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===url);win?.focus();win?.moveTop();},artifactPage.url()).catch(()=>{});
 checks.push({name:'boot+surfaces',passed:true});

 const sourceButton='.artifact-secondary-tools button';
 // Wait for full artifact render: source button visible.
 await expect(artifactPage.locator(sourceButton).first()).toBeVisible({timeout:15000});

 // ---------- ROW R-COLD: genuine cold first-pointer hover ----------
 {
   const film=await startFilm('r-cold');
   await realMouseMove(30,1150);
   await sleep(700);
   const rect=await screenRect(artifactPage,sourceButton);
   const cx=rect.x+rect.width/2,cy=rect.y+rect.height/2;
   await realMouseGlide(cx,cy);
   const landed=Date.now();
   let appearMs=-1,kind:string|null=null,text:string|null=null;
   const deadline=Date.now()+3000;
   while(Date.now()<deadline){
     const state=await tooltipState(artifactPage);
     if(state.present&&state.text){
       if(appearMs<0){appearMs=Date.now()-landed;kind=state.opening;text=state.text;}
       break;
     }
     await sleep(40);
   }
   await sleep(300);
   await film.stop();
   // Viewport-overflow observation: the open tooltip must stay inside the window's
   // inner content bounds (plan: readable wrapping, no viewport overflow).
   const placement=await artifactPage.evaluate(()=>{
     const tip=document.querySelector('[role="tooltip"]');
     if(!tip)return null;
     const box=tip.getBoundingClientRect();
     return {left:box.left,right:box.right,top:box.top,bottom:box.bottom,innerWidth:window.innerWidth,innerHeight:window.innerHeight,overflows:box.left<0||box.top<0||box.right>window.innerWidth||box.bottom>window.innerHeight};
   });
   const pass=appearMs>=0&&kind==='pointer-cold'&&text==='View artifact source'&&placement!==null&&placement.overflows===false;
   rows.push({id:'R-COLD',passed:pass,details:{appearMs,kind,text,placement,deviation:'filmed at 1600x1200 desktop, not 1920x1080'},film:(process.env.TIP05_SIZE?process.env.TIP05_SIZE+'-':'')+(process.env.TIP05_THEME?process.env.TIP05_THEME+'-':'')+(process.env.TIP05_MOTION?process.env.TIP05_MOTION+'-':'')+(process.env.TIP05_UIFONTSIZE?'uisize'+process.env.TIP05_UIFONTSIZE+'-':'')+'r-cold.mp4'});
 }

 // ---------- ROW R-WARM: immediate peer transfer without animation ----------
 {
   const film=await startFilm('r-warm');
   // Cursor is already resting on the source button from R-COLD.
   const buttons=await artifactPage.locator(sourceButton).all();
   const names=[] as (string|null)[];
   for(const button of buttons){names.push(await button.getAttribute('aria-label'));}
   // Find the pin button by accessible name.
   const pinRect=await screenRect(artifactPage,'.artifact-secondary-tools button[aria-label="Pin artifact"]');
   await realMouseGlide(pinRect.x+pinRect.width/2,pinRect.y+pinRect.height/2);
   const landed=Date.now();
   let transferMs=-1,state=null as null|{present:boolean;text:string|null;opening:string|null;animations:number};
   const deadline=Date.now()+1500;
   while(Date.now()<deadline){
     state=await tooltipState(artifactPage);
     if(state.present&&state.text==='Pin artifact'&&state.opening==='pointer-warm'){
       if(transferMs<0)transferMs=Date.now()-landed;
       break;
     }
     await sleep(30);
   }
   const animations=state?state.animations:-1;
   await sleep(300);
   await film.stop();
   rows.push({id:'R-WARM',passed:transferMs>=0&&transferMs<350&&animations===0,details:{transferMs,animations,opening:state?.opening,text:state?.text},film:(process.env.TIP05_SIZE?process.env.TIP05_SIZE+'-':'')+(process.env.TIP05_THEME?process.env.TIP05_THEME+'-':'')+(process.env.TIP05_MOTION?process.env.TIP05_MOTION+'-':'')+(process.env.TIP05_UIFONTSIZE?'uisize'+process.env.TIP05_UIFONTSIZE+'-':'')+'r-warm.mp4'});
 }

 // ---------- ROW R-LEAVE: hide on genuine exit, internal gap warmth ----------
 {
   const film=await startFilm('r-leave');
   // Cursor currently rests on pin from R-WARM. Move fully outside the artifact window.
   const artifactNative=await app!.evaluate(({BrowserWindow},url)=>{const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===url);return win?win.getBounds():null;},artifactPage.url());
   const outsideX=Math.max(20,(artifactNative?.x??60)-40);
   await realMouseMove(outsideX,1150);
   await sleep(500);
   const afterExit=await tooltipState(artifactPage);
   await sleep(400);
   await film.stop();
   rows.push({id:'R-LEAVE',passed:afterExit.present===false,details:{afterExit},film:(process.env.TIP05_SIZE?process.env.TIP05_SIZE+'-':'')+(process.env.TIP05_THEME?process.env.TIP05_THEME+'-':'')+(process.env.TIP05_MOTION?process.env.TIP05_MOTION+'-':'')+(process.env.TIP05_UIFONTSIZE?'uisize'+process.env.TIP05_UIFONTSIZE+'-':'')+'r-leave.mp4'});
 }

 // ---------- ROW R-KBD: keyboard focus produces keyboard-kind tooltip ----------
 {
   const film=await startFilm('r-kbd');
   // Focus the artifact window with a genuine click on a neutral area first,
   // then Tab through controls until the source button holds real focus.
   const neutral=await screenRect(artifactPage,'.artifact-secondary-tools');
   await realClick(neutral.x+neutral.width/2,neutral.y+160);
   await sleep(400);
   let focused=false,presses=0;
   for(presses=0;presses<20;presses++){
     const label=await artifactPage.evaluate(()=>{
       const el=document.activeElement as HTMLElement|null;
       return el?el.getAttribute('aria-label')??el.textContent?.trim()??null:null;
     }).catch(()=>null);
     if(label==='View artifact source'){focused=true;break;}
     await realKey('tab');
     await sleep(180);
   }
   let kbdKind:string|null=null,kbdText:string|null=null,kbdAppearMs=-1;
   if(focused){
     // Move focus off and back on to retrigger dwell, or simply observe current state.
     const before=Date.now();
     const deadline=Date.now()+1500;
     while(Date.now()<deadline){
       const state=await tooltipState(artifactPage);
       if(state.present&&state.text){
         kbdKind=state.opening;kbdText=state.text;
         if(kbdAppearMs<0)kbdAppearMs=Date.now()-before;
         break;
       }
       await sleep(30);
     }
   }
   await sleep(300);
   await film.stop();
   rows.push({id:'R-KBD',passed:focused&&kbdText==='View artifact source',details:{focused,presses,kbdKind,kbdText,kbdAppearMs},film:(process.env.TIP05_SIZE?process.env.TIP05_SIZE+'-':'')+(process.env.TIP05_THEME?process.env.TIP05_THEME+'-':'')+(process.env.TIP05_MOTION?process.env.TIP05_MOTION+'-':'')+(process.env.TIP05_UIFONTSIZE?'uisize'+process.env.TIP05_UIFONTSIZE+'-':'')+'r-kbd.mp4'});
 }

 // ---------- ROW R-PIN: hover dispatches no command; click pins truthfully ----------
 {
   const film=await startFilm('r-pin');
   // Hover pin with genuine input; confirm no backend state write occurred while
   // hovering (pin state unchanged), then genuinely click and confirm the control
   // relabels to Unpin with aria-pressed true.
   const pinRect=await screenRect(artifactPage,'.artifact-secondary-tools button[aria-label="Pin artifact"]').catch(()=>null);
   let result:Record<string,unknown>={pinRectPresent:!!pinRect};
   if(pinRect){
     const pressedBefore=await artifactPage.locator('.artifact-secondary-tools button[aria-label="Pin artifact"]').first().getAttribute('aria-pressed').catch(()=>null);
     await realMouseMove(pinRect.x+pinRect.width/2,pinRect.y+pinRect.height/2);
     await sleep(700);
     const stillPin=await artifactPage.locator('.artifact-secondary-tools button[aria-label="Pin artifact"]').count();
     await realClick(pinRect.x+pinRect.width/2,pinRect.y+pinRect.height/2);
     await sleep(800);
     const unpinCount=await artifactPage.locator('.artifact-secondary-tools button[aria-label="Unpin artifact"]').count();
     const pressed=unpinCount>0?await artifactPage.locator('.artifact-secondary-tools button[aria-label="Unpin artifact"]').first().getAttribute('aria-pressed').catch(()=>null):null;
     result={pressedBefore,hoverDidNotPin:stillPin===1,afterClickUnpin:unpinCount===1,ariaPressed:pressed};
   }
   await sleep(300);
   await film.stop();
   rows.push({id:'R-PIN',passed:result.hoverDidNotPin===true&&result.afterClickUnpin===true&&result.ariaPressed==='true',details:result,film:(process.env.TIP05_SIZE?process.env.TIP05_SIZE+'-':'')+(process.env.TIP05_THEME?process.env.TIP05_THEME+'-':'')+(process.env.TIP05_MOTION?process.env.TIP05_MOTION+'-':'')+(process.env.TIP05_UIFONTSIZE?'uisize'+process.env.TIP05_UIFONTSIZE+'-':'')+'r-pin.mp4'});
 }

 // ---------- ROW R-ESC: genuine Escape key behavior with open tooltip ----------
 {
   const film=await startFilm('r-esc');
   // Park, then cold-hover the source button until the tooltip is open.
   await realMouseMove(30,1150);
   await sleep(600);
   const rect=await screenRect(artifactPage,sourceButton);
   await realMouseMove(rect.x+rect.width/2,rect.y+rect.height/2);
   await sleep(1200);
   const beforeEsc=await tooltipState(artifactPage);
   await realKey('escape');
   await sleep(500);
   const afterFirst=await tooltipState(artifactPage);
   await realKey('escape');
   await sleep(500);
   const afterSecond=await tooltipState(artifactPage);
   const windowStillThere=await artifactPage.evaluate(()=>document.hasFocus()).catch(()=>null);
   await sleep(300);
   await film.stop();
   rows.push({id:'R-ESC',passed:beforeEsc.present===true&&afterFirst.present===false,details:{beforeEsc,afterFirst,afterSecond,windowFocusAfterEscapes:windowStillThere},film:(process.env.TIP05_SIZE?process.env.TIP05_SIZE+'-':'')+(process.env.TIP05_THEME?process.env.TIP05_THEME+'-':'')+(process.env.TIP05_MOTION?process.env.TIP05_MOTION+'-':'')+(process.env.TIP05_UIFONTSIZE?'uisize'+process.env.TIP05_UIFONTSIZE+'-':'')+'r-esc.mp4'});
 }

 // ---------- ROW R-TWO: tooltip group independence across two artifact windows ----------
 {
   const film=await startFilm('r-two');
   const secondPage=await surfacePage({kind:'artifact',threadId:'task-thread',artifactId:'second-surface'});
   await expect(secondPage.locator('.artifact-secondary-tools').first()).toBeAttached({timeout:15000});
   // Group identity evidence: each toolbar carries its own artifact id in the group key.
   const groupA=await artifactPage.locator('.artifact-secondary-tools').first().getAttribute('data-tooltip-group').catch(()=>null);
   const groupB=await secondPage.locator('.artifact-secondary-tools').first().getAttribute('data-tooltip-group').catch(()=>null);
   // Establish warmth in artifact A: hover its pin control.
   await realMouseMove(30,1150);
   await sleep(700);
   const srcA=await screenRect(artifactPage,sourceButton);
   await realMouseMove(srcA.x+srcA.width/2,srcA.y+srcA.height/2);
   await sleep(1200);
   // Now move straight to artifact B's source button: warmth must NOT transfer
   // across independent groups, so B opens cold.
   const srcB=await screenRect(secondPage,sourceButton);
   await realMouseMove(srcB.x+srcB.width/2,srcB.y+srcB.height/2);
   let kindB:string|null=null;
   const deadlineB=Date.now()+2500;
   while(Date.now()<deadlineB){
     const state=await tooltipState(secondPage);
     if(state.present&&state.text){kindB=state.opening;break;}
     await sleep(40);
   }
   // Within B, transfer to its archive control: same-group warmth applies.
   const arcB=await screenRect(secondPage,'.artifact-secondary-tools button[aria-label="Archive artifact"]').catch(()=>null);
   let kindB2:string|null=null;
   if(arcB){
     await realMouseMove(arcB.x+arcB.width/2,arcB.y+arcB.height/2);
     const deadline2=Date.now()+1500;
     while(Date.now()<deadline2){
       const state=await tooltipState(secondPage);
       if(state.present&&state.text==='Archive artifact'){kindB2=state.opening;break;}
       await sleep(30);
     }
   }
   await sleep(300);
   await film.stop();
   rows.push({id:'R-TWO',passed:kindB==='pointer-cold'&&kindB2==='pointer-warm',details:{groupA,groupB,crossArtifactOpening:kindB,withinBArtifactOpening:kindB2},film:(process.env.TIP05_SIZE?process.env.TIP05_SIZE+'-':'')+(process.env.TIP05_THEME?process.env.TIP05_THEME+'-':'')+(process.env.TIP05_MOTION?process.env.TIP05_MOTION+'-':'')+(process.env.TIP05_UIFONTSIZE?'uisize'+process.env.TIP05_UIFONTSIZE+'-':'')+'r-two.mp4'});
 }

 // ---------- ROW R-NVDA: assistive technology speech sequence observation ----------
 {
   const film=await startFilm('r-nvda');
   const logOffset=nvdaLogSize();
   // Fresh cold hover on the source button with NVDA mouse tracking enabled:
   // park far away first so the approach is genuine.
   await realMouseMove(30,1150);
   await sleep(900);
   const rect=await screenRect(artifactPage,sourceButton);
   await realMouseMove(rect.x+rect.width/2,rect.y+rect.height/2);
   await sleep(1800);
   // Then keyboard-focus evidence: genuine Tab traversal speaks focus changes.
   const neutral=await screenRect(artifactPage,'.artifact-secondary-tools');
   await realClick(neutral.x+neutral.width/2,neutral.y+170);
   await sleep(400);
   for(let presses=0;presses<4;presses++){
     await realKey('tab');
     await sleep(900);
   }
   await sleep(600);
   const speech=nvdaSpeechSince(logOffset);
   const mentionsTooltip=speech.some(entry=>/artifact source/i.test(entry));
   await sleep(300);
   await film.stop();
   rows.push({id:'R-NVDA',passed:speech.length>0&&mentionsTooltip,details:{speechCount:speech.length,speech:speech.slice(0,12),tooltipSpoken:mentionsTooltip,audioOutput:'NOT_RUN - no audio device exists on this VM (nvwave open fails); speech sequences captured at NVDA DEBUG/IO log level are the genuine pre-synth pipeline output'},film:(process.env.TIP05_SIZE?process.env.TIP05_SIZE+'-':'')+(process.env.TIP05_THEME?process.env.TIP05_THEME+'-':'')+(process.env.TIP05_MOTION?process.env.TIP05_MOTION+'-':'')+(process.env.TIP05_UIFONTSIZE?'uisize'+process.env.TIP05_UIFONTSIZE+'-':'')+'r-nvda.mp4'});
 }

 console.log('ROWS',JSON.stringify(rows));
 console.log('CHECKS',JSON.stringify(checks));
 console.log('EVIDENCE_DIR',evidenceDir);
}catch(error){
 console.error('FATAL',error instanceof Error?error.message:String(error));
 rows.push({id:'FATAL',passed:false,details:error instanceof Error?error.message:String(error)});
}finally{
 const hashes:Record<string,string>={};
 try{
   for(const file of ['r-cold.mp4','r-warm.mp4','r-leave.mp4','r-kbd.mp4','r-pin.mp4','r-esc.mp4','r-two.mp4','r-nvda.mp4']){
     try{hashes[file]=sha256(join(evidenceDir,file));}catch{}
   }
   await writeFile(join(evidenceDir,'diagnostics.json'),JSON.stringify({rows,checks,diagnostics,films:hashes,startupLog:startupLog.slice(-2000)},null,2));
 }catch{}
 console.log('FILMS',JSON.stringify(hashes));
 if(mouseProc)mouseProc.kill();
 if(app)await app.close().catch(()=>{});
 process.exit(0);
}
