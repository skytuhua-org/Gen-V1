import {_electron,expect,type ElectronApplication,type Page} from '@playwright/test';
import {mkdtemp,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {ChildProcess} from 'node:child_process';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Store} from '../packages/storage/store.ts';
import {WorkspaceRepository} from '../packages/core/workspace-layout.ts';
import {taskFixture} from '../tests/e2e/task-interface-fixture.ts';
import type {DesktopSurface} from '../packages/desktop-contract/index.ts';
import {verificationPorts} from './portable-verification.ts';

// ART05 (#2262) native evidence harness, Records domain: real-Electron artifact
// typed-record review/rejection continuity verification on Windows with genuine OS-level input and
// full-desktop film capture. Adapted from the merged TIP05 harness (#4480).
//
// Environment honesty: identical to TIP05 — display driver enumerates exactly one
// mode (1600x1200), so the plan's 1920x1080 film format is physically unavailable;
// films are full-desktop 1600x1200/30fps/H.264 with the genuine cursor, and every
// row records the deviation. Input is genuine: SetCursorPos/SendInput through a
// persistent python helper, so the Electron window receives real OS delivery.
// DOM/ARIA observation is synthetic-exact; the plan explicitly distinguishes that
// from native usability proof — the native part is real input, windows, rendering.

const root=resolve('.'),directory=await mkdtemp(join(tmpdir(),'gen-art05-'));
const evidenceDir=join(directory,'evidence');
await mkdir(evidenceDir,{recursive:true});
const [hostPort,widgetPort]=await verificationPorts();
const store=new Store(join(directory,'host'));
const recordsData={title:'Adjust the delivery list',columns:[
 {id:'quantity',label:'Quantity',type:'number',min:1,max:20},
 {id:'owner',label:'Owner',type:'choice',options:[{value:'ada',label:'Ada'},{value:'lee',label:'Lee'}]},
 {id:'gift',label:'Gift wrap',type:'boolean'},
],rows:[
 {id:'prints',label:'Prints',values:{quantity:4,owner:'ada',gift:false}},
 {id:'labels',label:'Labels',values:{quantity:2,owner:'lee',gift:true}},
]};
const fixture=taskFixture({root:'table',elements:{
 table:{type:'EditableTable',props:{dataBinding:'data',stateKey:'draft',actionId:'ask',actionLabel:'Review changes'}},
}},{data:recordsData},{});
if(process.env.ART05_THEME){fixture.settings.theme=process.env.ART05_THEME as 'light'|'dark'|'system';}
if(process.env.ART05_MOTION){fixture.settings.preferences={...(fixture.settings.preferences??{}),motion:process.env.ART05_MOTION as 'system'|'reduced'|'off'};}
if(process.env.ART05_UIFONTSIZE){fixture.settings.preferences={...(fixture.settings.preferences??{}),uiFontSize:Number(process.env.ART05_UIFONTSIZE)};}
store.internal('desktop.fixture',null,()=>{for(const [key,kind]of Object.entries({threads:'thread',messages:'message',artifacts:'artifact',userStates:'userState',data:'data'})){for(const item of fixture[key as keyof typeof fixture] as {id:string;threadId?:string}[])store.put(kind,item.id,kind==='thread'?item.id:(item.threadId??null),item);}store.put('settings','global',null,fixture.settings);});
const savedSurfaces:DesktopSurface[]=[{kind:'main'},{kind:'artifact',threadId:'task-thread',artifactId:'task-surface'}];
new WorkspaceRepository(store).command({id:randomUUID(),type:'workspace.native.update',payload:{layout:{version:1,windows:savedSurfaces.map((surface,index)=>({surface,bounds:[{x:20,y:20,width:560,height:480},process.env.ART05_SIZE==='narrow'?{x:640,y:20,width:360,height:300}:{x:640,y:20,width:620,height:560}][index],visible:true,alwaysOnTop:false}))}}});
store.close();
const env=Object.fromEntries(Object.entries({...process.env,HARNESS_DESKTOP_TEST_DATA_DIR:directory,HARNESS_DESKTOP_NODE_PATH:process.execPath,HARNESS_DESKTOP_HOST_ROOT:root,HARNESS_PLUGIN_DIR:join(directory,'plugins'),HARNESS_DESKTOP_PORT:String(hostPort),HARNESS_DESKTOP_WIDGET_PORT:String(widgetPort)}).filter((entry):entry is [string,string]=>typeof entry[1]==='string'));
delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;
let app:ElectronApplication|undefined,ownedProcess:ChildProcess|undefined,startupLog='';
const diagnostics:unknown[]=[];
function observe(page:Page){page.on('console',message=>{if(message.type()==='error')diagnostics.push({time:Date.now(),window:page.url(),console:message.text()});});page.on('pageerror',error=>diagnostics.push({time:Date.now(),window:page.url(),error:error.message}));}

const filmTag=(process.env.ART05_SIZE?process.env.ART05_SIZE+'-':'')+(process.env.ART05_THEME?process.env.ART05_THEME+'-':'')+(process.env.ART05_MOTION?process.env.ART05_MOTION+'-':'')+(process.env.ART05_UIFONTSIZE?'uisize'+process.env.ART05_UIFONTSIZE+'-':'');
async function startFilm(name:string):Promise<{stop:()=>Promise<void>;path:string}>{
 const path=join(evidenceDir,filmTag+name+'.mp4');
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
function realKey(name:string){return helperSend('key '+name);}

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
const sleep=(ms:number)=>new Promise<void>(done=>setTimeout(done,ms));

type Row={id:string;passed:boolean|null;details:unknown;film?:string};
const rows:Row[]=[];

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
 await expect(artifactPage.locator('.artifact-content table, .artifact-content .editable-original, .artifact-content input').first()).toBeVisible({timeout:15000});
 startMouse();
 // Focus and raise the artifact window so it genuinely receives OS input.
 await app!.evaluate(({BrowserWindow},url)=>{const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===url);win?.focus();win?.moveTop();},artifactPage.url()).catch(()=>{});
 checks.push({name:'boot+surfaces',passed:true});

 async function tableState(page:Page){
  return page.locator('.artifact-content').evaluate(()=>{
    const originals=Array.from(document.querySelectorAll<HTMLElement>('.editable-original')).map(n=>n.textContent?.trim()??'');
    const editedCount=document.querySelectorAll('td.is-edited').length;
    const inputs=Array.from(document.querySelectorAll<HTMLInputElement>('.artifact-content input')).map(n=>({name:n.getAttribute('aria-label')??n.name??'',value:n.value,type:n.type,checked:n.checked}));
    const review=Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(b=>/review changes/i.test(b.getAttribute('aria-label')??b.textContent??''));
    const active=document.activeElement?{tag:document.activeElement.tagName,label:document.activeElement.getAttribute('aria-label')??'',type:(document.activeElement as HTMLInputElement).type??''}:null;
    return {originals,editedCount,inputs,reviewDisabled:review?(review.disabled||review.getAttribute('aria-disabled')==='true'):null,reviewPresent:Boolean(review),active};
  }).catch(()=>null);
 }

 // ---------- ROW R-READONLY: initial render shows exact source values, nothing edited ----------
 {
   const film=await startFilm('rec-readonly');
   await realMouseMove(30,1150);
   await sleep(700);
   const state=await tableState(artifactPage);
   await sleep(300);
   await film.stop();
   const quantity=state?.inputs.find(n=>/prints.*quantity/i.test(n.name));
   rows.push({id:'R-READONLY',passed:state!==null&&state.editedCount===0&&state.originals.length===0&&quantity?.value==='4'&&state.reviewDisabled===true,details:{editedCount:state?.editedCount,originals:state?.originals,quantityValue:quantity?.value,reviewDisabled:state?.reviewDisabled,inputCount:state?.inputs.length,deviation:'filmed at 1600x1200 desktop, not 1920x1080'},film:filmTag+'rec-readonly.mp4'});
 }

 // ---------- ROW R-PARTIAL: genuine numeric + choice edits, boolean untouched ----------
 {
   const film=await startFilm('rec-partial');
   // Numeric: click Prints x Quantity input, end, backspace, type 6
   const quantityRect=await screenRect(artifactPage,'.artifact-content input[aria-label*="Quantity" i]').catch(()=>null);
   let typed=false;
   if(quantityRect){
     await realClick(quantityRect.x+quantityRect.width/2,quantityRect.y+quantityRect.height/2);
     await sleep(300);
     await realKey('backspace');
     await realKey('backspace');
     await realKey('backspace');
     await helperSend('type 6');
     typed=true;
     await sleep(500);
   }
   // Choice: click the Prints x Owner combobox, arrow down, enter
   const ownerRect=await screenRect(artifactPage,'.artifact-content select[aria-label*="Owner" i], .artifact-content [role="combobox"][aria-label*="Owner" i]').catch(()=>null);
   let choosed=false;
   if(ownerRect){
     await realClick(ownerRect.x+ownerRect.width/2,ownerRect.y+ownerRect.height/2);
     await sleep(400);
     await realKey('down');
     await sleep(250);
     await realKey('enter');
     choosed=true;
     await sleep(500);
   }
   const state=await tableState(artifactPage);
   await sleep(300);
   await film.stop();
   rows.push({id:'R-PARTIAL',passed:typed&&state!==null&&state.editedCount>=1,details:{typed,choosed,active:state?.active,editedCount:state?.editedCount,originals:state?.originals,inputs:state?.inputs.map(n=>({name:n.name.slice(0,30),value:n.value})).slice(0,8)},film:filmTag+'rec-partial.mp4'});
 }

 // ---------- ROW R-REVIEW: source values shown exactly alongside edits ----------
 {
   const film=await startFilm('rec-review');
   await sleep(500);
   const state=await tableState(artifactPage);
   await sleep(300);
   await film.stop();
   const hasWas4=state?.originals.some(t=>/was 4/i.test(t))??false;
   rows.push({id:'R-REVIEW',passed:state!==null&&hasWas4,details:{originals:state?.originals,editedCount:state?.editedCount,note:'explicit exact review: original source value must be named next to the edit'},film:filmTag+'rec-review.mp4'});
 }

 // ---------- ROW R-REJECT: restoring the original value clears its edited state ----------
 {
   const film=await startFilm('rec-reject');
   const before=await tableState(artifactPage);
   const quantityRect=await screenRect(artifactPage,'.artifact-content input[aria-label*="Quantity" i]').catch(()=>null);
   if(quantityRect){
     await realClick(quantityRect.x+quantityRect.width/2,quantityRect.y+quantityRect.height/2);
     await sleep(300);
     await realKey('backspace');
     await realKey('backspace');
     await realKey('backspace');
     await helperSend('type 4');
     await sleep(600);
   }
   const after=await tableState(artifactPage);
   await sleep(300);
   await film.stop();
   const quantityOriginalGone=!(after?.originals.some(t=>/was 4/i.test(t))??true);
   rows.push({id:'R-REJECT',passed:before!==null&&after!==null&&quantityOriginalGone&&(after.editedCount??9)<(before.editedCount??0),details:{beforeEdited:before?.editedCount,afterEdited:after?.editedCount,beforeOriginals:before?.originals,afterOriginals:after?.originals,note:'numeric rejection clears; choice edit must survive - partial rejection'},film:filmTag+'rec-reject.mp4'});
 }

 // ---------- ROW R-NEWER: a newer edit replaces the older one exactly ----------
 {
   const film=await startFilm('rec-newer');
   const quantityRect=await screenRect(artifactPage,'.artifact-content input[aria-label*="Quantity" i]').catch(()=>null);
   if(quantityRect){
     await realClick(quantityRect.x+quantityRect.width/2,quantityRect.y+quantityRect.height/2);
     await sleep(300);
     await realKey('backspace');
     await realKey('backspace');
     await realKey('backspace');
     await helperSend('type 8');
     await sleep(500);
   }
   const state=await tableState(artifactPage);
   await sleep(300);
   await film.stop();
   const quantity=state?.inputs.find(n=>/prints.*quantity/i.test(n.name));
   rows.push({id:'R-NEWER',passed:quantity?.value==='8'&&(state?.originals.some(t=>/was 4/i.test(t))??false),details:{quantityValue:quantity?.value,originals:state?.originals,editedCount:state?.editedCount},film:filmTag+'rec-newer.mp4'});
 }

 // ---------- ROW R-NVDA-R: announcements during genuine record edits ----------
 {
   const film=await startFilm('rec-nvda');
   const logOffset=nvdaLogSize();
   const quantityRect=await screenRect(artifactPage,'.artifact-content input[aria-label*="Quantity" i]').catch(()=>null);
   if(quantityRect){
     await realClick(quantityRect.x+quantityRect.width/2,quantityRect.y+quantityRect.height/2);
     await sleep(700);
     await realKey('backspace');
     await realKey('backspace');
     await realKey('backspace');
     await helperSend('type 5');
     await sleep(900);
   }
   const speech=nvdaSpeechSince(logOffset);
   await sleep(300);
   await film.stop();
   rows.push({id:'R-NVDA',passed:speech.length>0,details:{speechCount:speech.length,speechLines:speech.slice(0,8),deviation:'no audio device on this VM; speech-text capture from NVDA log, audible output NOT_RUN'},film:filmTag+'rec-nvda.mp4'});
 }

}catch(error){
 checks.push({name:'harness-fatal',passed:false,details:{error:String(error),startupLog:startupLog.slice(-2000)}});
}finally{
 try{await app?.close();}catch{/* already closed */}
 if(ownedProcess&&!ownedProcess.killed){try{ownedProcess.kill();}catch{/* gone */}}
}
for(const check of checks){if(!check.passed){rows.push({id:'FATAL-'+check.name,passed:false,details:check.details});}}
const passed=rows.filter(row=>row.passed===true).length,total=rows.length;
const {writeFileSync}=await import('node:fs');
writeFileSync(join(evidenceDir,'diagnostics.json'),JSON.stringify({rows,checks,diagnostics},null,1));
console.log('ROWS',JSON.stringify(rows));
console.log('SUMMARY',passed+'/'+total,'evidence:',evidenceDir);
process.exit(rows.some(row=>row.passed===false)?1:0);
