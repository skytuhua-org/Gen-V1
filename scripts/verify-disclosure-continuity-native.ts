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

// ART05 (#2262) native evidence harness, Disclosure domain: real-Electron artifact
// disclosure continuity verification on Windows with genuine OS-level input and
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
const fixture=taskFixture({root:'transfers',elements:{
 transfers:{type:'Disclosure',props:{title:'How do transfers work?',stateKey:'transfersOpen',text:'These answers are synthetic examples for the interaction test.'},children:['timing','currencies']},
 timing:{type:'Disclosure',props:{title:'How long do international transfers take?',stateKey:'timingOpen',text:'The timing depends on the selected payment network.'}},
 currencies:{type:'Disclosure',props:{title:'Which currencies can I hold?',stateKey:'currenciesOpen',text:'Check the connected account for supported currencies.'}},
}},{},{});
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
 await expect(artifactPage.locator('.artifact-content .disclosure-trigger').first()).toBeVisible({timeout:15000});
 startMouse();
 // Focus and raise the artifact window so it genuinely receives OS input.
 await app!.evaluate(({BrowserWindow},url)=>{const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===url);win?.focus();win?.moveTop();},artifactPage.url()).catch(()=>{});
 checks.push({name:'boot+surfaces',passed:true});

 const trigger=(title:string)=>'.artifact-content .disclosure-trigger:has-text("'+title+'")';
 async function disclosureState(page:Page){
  return page.locator('.artifact-content').evaluate(()=>{
    const triggers=Array.from(document.querySelectorAll<HTMLElement>('.artifact-content .disclosure-trigger'));
    return triggers.map(trigger=>{
      const expanded=trigger.getAttribute('aria-expanded');
      const region=document.getElementById((trigger.getAttribute('aria-controls')||'').split(' ')[0]||'');
      return {title:trigger.textContent?.trim()??'',expanded,controls:trigger.getAttribute('aria-controls'),regionVisible:region?getComputedStyle(region).display!=='none'&&region.getBoundingClientRect().height>0:false};
    });
  }).catch(()=>null);
 }

 // ---------- ROW D-OPEN: genuine click opens the root disclosure immediately ----------
 {
   const film=await startFilm('d-open');
   await realMouseMove(30,1150);
   await sleep(700);
   const before=await disclosureState(artifactPage);
   const rect=await screenRect(artifactPage,trigger('How do transfers work?'));
   const clickedAt=Date.now();
   await realClick(rect.x+rect.width/2,rect.y+rect.height/2);
   let openMs=-1,after=null as Awaited<ReturnType<typeof disclosureState>>;
   const deadline=Date.now()+2000;
   while(Date.now()<deadline){
     after=await disclosureState(artifactPage);
     const rootRow=after?.find(row=>row.title.includes('transfers'));
     if(rootRow&&rootRow.expanded==='true'){openMs=Date.now()-clickedAt;break;}
     await sleep(40);
   }
   await sleep(400);
   after=await disclosureState(artifactPage);
   await film.stop();
   const rootRow=after?.find(row=>row.title.includes('transfers'));
   const pass=before?.find(row=>row.title.includes('transfers'))?.expanded==='false'&&rootRow?.expanded==='true'&&openMs>=0&&rootRow?.regionVisible===true;
   rows.push({id:'D-OPEN',passed:pass,details:{before:before?.map(row=>({title:row.title.slice(0,30),expanded:row.expanded})),openMs,afterExpanded:rootRow?.expanded,regionVisible:rootRow?.regionVisible,deviation:'filmed at 1600x1200 desktop, not 1920x1080'},film:filmTag+'d-open.mp4'});
 }

 // ---------- ROW D-REPEAT: repeated genuine open/close toggles stay consistent ----------
 {
   const film=await startFilm('d-repeat');
   const transitions:{click:number;expandedAfter:string|null;regionVisible:boolean|null}[]=[];
   for(let clickIndex=0;clickIndex<4;clickIndex++){
     const rect=await screenRect(artifactPage,trigger('How do transfers work?'));
     await realClick(rect.x+rect.width/2,rect.y+rect.height/2);
     await sleep(450);
     const state=await disclosureState(artifactPage);
     const rootRow=state?.find(row=>row.title.includes('transfers'));
     transitions.push({click:clickIndex+1,expandedAfter:rootRow?.expanded??null,regionVisible:rootRow?.regionVisible??null});
   }
   await sleep(300);
   await film.stop();
   // Started open from D-OPEN: click1 closes, click2 opens, click3 closes, click4 opens.
   const expectPattern=['false','true','false','true'];
   const pass=transitions.every((t,index)=>t.expandedAfter===expectPattern[index]&&t.regionVisible===(expectPattern[index]==='true'));
   rows.push({id:'D-REPEAT',passed:pass,details:{transitions,expectPattern},film:filmTag+'d-repeat.mp4'});
 }

 // ---------- ROW D-NESTED: nested child disclosures open independently ----------
 {
   const film=await startFilm('d-nested');
   // Root currently open. Open the nested child 'How long do international transfers take?'
   const childRect=await screenRect(artifactPage,trigger('How long do international transfers take?')).catch(()=>null);
   let childResult=null as null|{expanded:string|null;regionVisible:boolean|null};
   if(childRect){
     await realClick(childRect.x+childRect.width/2,childRect.y+childRect.height/2);
     await sleep(500);
     const state=await disclosureState(artifactPage);
     const child=state?.find(row=>row.title.includes('international transfers'));
     const sibling=state?.find(row=>row.title.includes('currencies'));
     const rootRow=state?.find(row=>row.title.includes('transfers work'));
     childResult={expanded:child?.expanded??null,regionVisible:child?.regionVisible??null};
     rows.push({id:'D-NESTED',passed:child?.expanded==='true'&&child?.regionVisible===true&&sibling?.expanded==='false'&&rootRow?.expanded==='true',details:{child:childResult,siblingExpanded:sibling?.expanded,rootExpanded:rootRow?.expanded,note:'child opens independently; sibling stays closed; root stays open'},film:filmTag+'d-nested.mp4'});
   }else{
     rows.push({id:'D-NESTED',passed:false,details:{error:'child trigger has no box - nested branches may not be rendering'},film:filmTag+'d-nested.mp4'});
   }
   await sleep(200);
   await film.stop();
 }

 // ---------- ROW D-KBD: genuine keyboard toggles disclosure with focus truthful ----------
 {
   const film=await startFilm('d-kbd');
   // Focus the root trigger with a genuine click, close it first for a clean baseline.
   const rect=await screenRect(artifactPage,trigger('How do transfers work?'));
   await realClick(rect.x+rect.width/2,rect.y+rect.height/2);
   await sleep(400);
   const baseline=await disclosureState(artifactPage);
   // Space toggles open.
   await realKey('space');
   await sleep(450);
   const afterSpace=await disclosureState(artifactPage);
   // Enter toggles closed again.
   await realKey('enter');
   await sleep(450);
   const afterEnter=await disclosureState(artifactPage);
   await sleep(300);
   await film.stop();
   const stateOf=(state:Awaited<ReturnType<typeof disclosureState>>)=>state?.find(row=>row.title.includes('transfers work'))?.expanded??null;
   rows.push({id:'D-KBD',passed:stateOf(afterSpace)==='true'&&stateOf(afterEnter)==='false',details:{baseline:stateOf(baseline),afterSpace:stateOf(afterSpace),afterEnter:stateOf(afterEnter)},film:filmTag+'d-kbd.mp4'});
 }

 // ---------- ROW D-NVDA: NVDA announces expansion truthfully during genuine toggling ----------
 {
   const film=await startFilm('d-nvda');
   const logOffset=nvdaLogSize();
   const rect=await screenRect(artifactPage,trigger('How do transfers work?'));
   await realClick(rect.x+rect.width/2,rect.y+rect.height/2);
   await sleep(800);
   await realKey('space');
   await sleep(900);
   const speech=nvdaSpeechSince(logOffset);
   await sleep(300);
   await film.stop();
   const disclosureSpeech=speech.filter(line=>/transfers|expanded|collapsed/i.test(line));
   rows.push({id:'D-NVDA',passed:disclosureSpeech.length>0,details:{speechCount:speech.length,disclosureSpeechLines:disclosureSpeech.slice(0,8),deviation:'no audio device on this VM; speech-text capture from NVDA log, audible output NOT_RUN'},film:filmTag+'d-nvda.mp4'});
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
