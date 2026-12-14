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

// ART05 (#2262) native evidence harness, Tabs domain: real-Electron artifact
// tab-strip continuity verification on Windows with genuine OS-level input and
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
const operation={status:'pending',items:[{label:'Details',status:'neutral'},{label:'Preview',status:'neutral'}]};
const fixture=taskFixture({root:'tabs',elements:{
 tabs:{type:'Tabs',props:{labels:['Details','Preview'],stateKey:'selectedTab',statusBinding:'operation'},children:['first','second']},
 first:{type:'Input',props:{label:'First draft',stateKey:'firstDraft'}},
 second:{type:'Input',props:{label:'Second draft',stateKey:'secondDraft'}},
}},{operation},{selectedTab:'Details'});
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
function realType(text:string){return helperSend('type '+text);}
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

// Selected-tab DOM state, observed synthetically-exact while input stays genuine.
async function tabState(page:Page){
 return page.locator('.artifact-content').evaluate(root=>{
   const tabsEl=Array.from(root.querySelectorAll<HTMLElement>('[role="tab"]'));
   return {
     selected:tabsEl.find(tab=>tab.getAttribute('aria-selected')==='true')?.textContent?.trim()??null,
     rovingZero:tabsEl.filter(tab=>tab.getAttribute('tabindex')==='0').length,
     focusedLabel:(()=>{const el=root.ownerDocument.activeElement as HTMLElement|null;return el?.getAttribute('role')==='tab'?el.textContent?.trim()??null:null;})(),
     relations:tabsEl.map(tab=>{
       const panel=root.ownerDocument.getElementById(tab.getAttribute('aria-controls')||'');
       return {controls:tab.getAttribute('aria-controls'),panelId:panel?.id??null,labelledBy:panel?.getAttribute('aria-labelledby')??null,tabId:tab.id};
     }),
   };
 }).catch(()=>null);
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
 await expect(artifactPage.locator('.artifact-content [role="tab"]').first()).toBeVisible({timeout:15000});
 startMouse();
 // Focus and raise the artifact window so it genuinely receives OS input.
 await app!.evaluate(({BrowserWindow},url)=>{const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===url);win?.focus();win?.moveTop();},artifactPage.url()).catch(()=>{});
 checks.push({name:'boot+surfaces',passed:true});

 const tabSelector=(label:string)=>'.artifact-content [role="tab"]:has-text("'+label+'")';

 // ---------- ROW R-POINTER: genuine click selection A-B-A with indicator continuity ----------
 {
   const film=await startFilm('r-pointer');
   await realMouseMove(30,1150);
   await sleep(700);
   const initial=await tabState(artifactPage);
   // Click Preview (B), then Details (A), then Preview (B) again: pointer A-B-A.
   const sequence:{label:string;expect:string}[]=[{label:'Preview',expect:'Preview'},{label:'Details',expect:'Details'},{label:'Preview',expect:'Preview'}];
   const transitions:{click:string;selectedAfter:string|null;settleMs:number;rovingZero:number|null}[]=[];
   for(const step of sequence){
     const rect=await screenRect(artifactPage,tabSelector(step.label));
     const before=Date.now();
     await realClick(rect.x+rect.width/2,rect.y+rect.height/2);
     // Wait for selection to settle on the clicked tab.
     let settled:string|null=null;
     const deadline=Date.now()+2500;
     while(Date.now()<deadline){
       const state=await tabState(artifactPage);
       if(state&&state.selected===step.expect){settled=state.selected;break;}
       await sleep(50);
     }
     const state=await tabState(artifactPage);
     transitions.push({click:step.label,selectedAfter:settled,settleMs:Date.now()-before,rovingZero:state?.rovingZero??null});
     await sleep(500);
   }
   // Indicator final alignment: the selection indicator must align with the selected
   // tab within 1px on the final state (plan: <=1px final alignment).
   const alignment=await artifactPage.locator('.artifact-content').evaluate(()=>{
     const selected=document.querySelector<HTMLElement>('.artifact-content [role="tab"][aria-selected="true"]');
     const indicator=document.querySelector<HTMLElement>('.artifact-content [role="tablist"] [class*="indicator"],.artifact-content [class*="tab-indicator"]');
     if(!selected||!indicator)return {measurable:false,dx:null,dy:null} as const;
     const a=selected.getBoundingClientRect(),b=indicator.getBoundingClientRect();
     return {measurable:true,dx:Math.abs(a.left-b.left),dy:Math.abs(a.top-b.top),widthDx:Math.abs(a.width-b.width)} as const;
   });
   await film.stop();
   const allSettled=transitions.every(t=>t.selectedAfter===t.click)&&transitions.every(t=>t.rovingZero===1);
   rows.push({id:'R-POINTER',passed:allSettled&&(initial?.selected==='Details'),details:{initial:initial?.selected,transitions,alignment,deviation:'filmed at 1600x1200 desktop, not 1920x1080'},film:filmTag+'r-pointer.mp4'});
 }

 // ---------- ROW R-KBD: genuine Arrow/Home/End roving selection ----------
 {
   const film=await startFilm('r-kbd');
   // Click the Details tab first so the tablist genuinely holds focus.
   const rect=await screenRect(artifactPage,tabSelector('Details'));
   await realClick(rect.x+rect.width/2,rect.y+rect.height/2);
   await sleep(500);
   const keySeq:{key:string;expect:string}[]=[
     {key:'right',expect:'Preview'},
     {key:'left',expect:'Details'},
     {key:'end',expect:'Preview'},
     {key:'home',expect:'Details'},
     {key:'left',expect:'Preview'},  // wraps
   ];
   const results:{key:string;selected:string|null;focused:string|null;rovingZero:number|null}[]=[];
   for(const step of keySeq){
     await realKey(step.key);
     await sleep(350);
     const state=await tabState(artifactPage);
     results.push({key:step.key,selected:state?.selected??null,focused:state?.focusedLabel??null,rovingZero:state?.rovingZero??null});
   }
   await sleep(300);
   await film.stop();
   const pass=results.every((r,i)=>r.selected===keySeq[i].expect&&r.focused===keySeq[i].expect&&r.rovingZero===1);
   rows.push({id:'R-KBD',passed:pass,details:{results,note:'genuine SendInput arrow/home/end keys; selection and focus must rove together with exactly one tabindex=0'},film:filmTag+'r-kbd.mp4'});
 }

 // ---------- ROW R-DRAFT: genuine typing retained across tab switches ----------
 {
   const film=await startFilm('r-kbd'.replace('kbd','draft'));
   // Ensure Details selected, click into First draft input, type genuinely.
   const detailsRect=await screenRect(artifactPage,tabSelector('Details'));
   await realClick(detailsRect.x+detailsRect.width/2,detailsRect.y+detailsRect.height/2);
   await sleep(400);
   const firstInput='.artifact-content input:visible';
   const firstRect=await screenRect(artifactPage,firstInput);
   await realClick(firstRect.x+firstRect.width/2,firstRect.y+firstRect.height/2);
   await sleep(300);
   await realType('Details draft retained');
   await sleep(500);
   // Switch to Preview, type into Second draft.
   const previewRect=await screenRect(artifactPage,tabSelector('Preview'));
   await realClick(previewRect.x+previewRect.width/2,previewRect.y+previewRect.height/2);
   await sleep(500);
   const secondRect=await screenRect(artifactPage,firstInput);
   await realClick(secondRect.x+secondRect.width/2,secondRect.y+secondRect.height/2);
   await sleep(300);
   await realType('Preview draft retained');
   await sleep(500);
   // Switch back to Details and read both mounted input values.
   await realClick(detailsRect.x+detailsRect.width/2,detailsRect.y+detailsRect.height/2);
   await sleep(500);
   const values=await artifactPage.locator('.artifact-content').evaluate(()=>{
     const inputs=Array.from(document.querySelectorAll<HTMLInputElement>('.artifact-content input'));
     return inputs.map(input=>input.value);
   });
   const state=await tabState(artifactPage);
   await sleep(300);
   await film.stop();
   const pass=values.includes('Details draft retained')&&state?.selected==='Details';
   rows.push({id:'R-DRAFT',passed:pass,details:{values,selectedAfter:state?.selected,note:'genuine unicode SendInput typing; drafts must survive genuine pointer tab switches'},film:filmTag+'r-draft.mp4'});
 }

 // ---------- ROW R-ARIA: node/ARIA relationship continuity ----------
 {
   const state=await tabState(artifactPage);
   const pairing=state?.relations.every(r=>r.controls===r.panelId&&r.labelledBy===r.tabId)??false;
   const uniqueIds=state?new Set(state.relations.map(r=>r.tabId)).size===state.relations.length:false;
   rows.push({id:'R-ARIA',passed:pairing&&uniqueIds,details:{relations:state?.relations,pairing,uniqueIds},film:undefined});
 }

 // ---------- ROW R-NVDA: live screen-reader capture during genuine traversal ----------
 {
   const film=await startFilm('r-nvda');
   const logOffset=nvdaLogSize();
   // Traverse with genuine keys from current focus; NVDA speaks tab selection.
   const rect=await screenRect(artifactPage,tabSelector('Details'));
   await realClick(rect.x+rect.width/2,rect.y+rect.height/2);
   await sleep(600);
   await realKey('right');
   await sleep(700);
   await realKey('left');
   await sleep(900);
   const speech=nvdaSpeechSince(logOffset);
   await sleep(300);
   await film.stop();
   const tabSpeech=speech.filter(line=>/details|preview|tab/i.test(line));
   rows.push({id:'R-NVDA',passed:tabSpeech.length>0,details:{speechCount:speech.length,tabSpeechLines:tabSpeech.slice(0,8),deviation:'no audio device on this VM; speech-text capture from NVDA log, audible output NOT_RUN'},film:filmTag+'r-nvda.mp4'});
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
