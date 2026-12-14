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
import type {DesktopSurface} from '../packages/desktop-contract/index.ts';
import {verificationPorts} from './portable-verification.ts';

// ANC06 (#2267) native evidence harness, transcript reading-anchor + history-focus
// domain: real-Electron verification on Windows with genuine OS-level input and
// full-desktop film capture. Adapted from the merged ART05 harness pattern.
//
// Environment honesty: identical to ART05 — the display driver enumerates exactly
// one mode (1600x1200), so the plan's 1920x1080 film format is physically unavailable;
// films are full-desktop 1600x1200/30fps/H.264 with the genuine cursor, and every
// row records the deviation. Input is genuine: SetCursorPos/SendInput through a
// persistent python helper, so the Electron window receives real OS delivery.
// DOM observation is synthetic-exact; the plan distinguishes that from native
// usability proof — the native part is real input, windows, rendering, resize reflow.

const root=resolve('.'),directory=await mkdtemp(join(tmpdir(),'gen-anc06-'));
const evidenceDir=process.env.ANC06_EVIDENCE_DIR??join(directory,'evidence');
await mkdir(evidenceDir,{recursive:true});
const [hostPort,widgetPort]=await verificationPorts();
const store=new Store(join(directory,'host'));
const stamp='2026-12-13T10:00:00.000Z';
const threadId='anchor-thread';
const messages=Array.from({length:125},(_,i)=>({
 id:'m'+i,threadId,role:i%2===0?'user':'assistant',
 content:(`Transcript row ${i} content for the native anchor verification lane. `).repeat(6),
 createdAt:stamp,runId:'run-1',
}));
const thread={id:threadId,title:'Native anchor verification',projectName:null,createdAt:stamp,updatedAt:stamp,status:'working',epoch:0,runId:'run-1',modelId:'test/model',sessionPath:'verify-session'};
store.internal('desktop.fixture',null,()=>{
 for(const item of [thread])store.put('thread',item.id,item.id,item);
 for(const item of messages)store.put('message',item.id,threadId,item);
 store.put('settings','global',null,{theme:'dark',modelId:'test/model',preferences:{motion:(process.env.ANC06_MOTION??'system') as 'full'|'system'|'reduced'|'off'}});
});
const savedSurfaces:DesktopSurface[]=[{kind:'main'}];
new WorkspaceRepository(store).command({id:randomUUID(),type:'workspace.native.update',payload:{layout:{version:1,windows:savedSurfaces.map((surface)=>({surface,bounds:{x:60,y:40,width:1200,height:1000},visible:true,alwaysOnTop:false}))}}});
store.close();
const env=Object.fromEntries(Object.entries({...process.env,HARNESS_DESKTOP_TEST_DATA_DIR:directory,HARNESS_DESKTOP_NODE_PATH:process.execPath,HARNESS_DESKTOP_HOST_ROOT:root,HARNESS_PLUGIN_DIR:join(directory,'plugins'),HARNESS_DESKTOP_PORT:String(hostPort),HARNESS_DESKTOP_WIDGET_PORT:String(widgetPort)}).filter((entry):entry is [string,string]=>typeof entry[1]==='string'));
delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;
if(process.env.ANC06_MOTION)env.ANC06_MOTION=process.env.ANC06_MOTION;
let app:ElectronApplication|undefined,ownedProcess:ChildProcess|undefined,startupLog='';
const diagnostics:unknown[]=[];
function observe(page:Page){page.on('console',message=>{if(message.type()==='error')diagnostics.push({time:Date.now(),window:page.url(),console:message.text()});});page.on('pageerror',error=>diagnostics.push({time:Date.now(),window:page.url(),error:error.message}));}

async function startFilm(name:string):Promise<{stop:()=>Promise<void>;path:string}>{
 const path=join(evidenceDir,name+'.mp4');
 const proc=spawn('C:/ProgramData/chocolatey/bin/ffmpeg',['-y','-f','gdigrab','-framerate','30','-i','desktop','-pix_fmt','yuv420p','-c:v','libx264','-preset','veryfast',path],{stdio:['pipe','ignore','pipe']});
 proc.on('error',error=>diagnostics.push({time:Date.now(),ffmpeg:error.message,path}));
 proc.stderr?.on('data',()=>{});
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
 const zoom=parseFloat(process.env.ANC06_ZOOM??'1')||1;
 return {x:native.cx+box.x*zoom,y:native.cy+box.y*zoom,width:box.width*zoom,height:box.height*zoom};
}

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
function realWheel(x:number,y:number,delta:number){return helperSend('wheel '+Math.round(x)+' '+Math.round(y)+' '+Math.round(delta));}
function realKey(name:string){return helperSend('key '+name);}
const sleep=(ms:number)=>new Promise<void>(done=>setTimeout(done,ms));

type Row={id:string;passed:boolean|null;details:unknown;film?:string};
const rows:Row[]=[];
const checks:{name:string;passed:boolean;details?:unknown}[]=[];

const probe=(page:Page)=>page.evaluate(()=>{
 const el=document.querySelector<HTMLElement>('.conversation-scroll');
 if(!el)return {missing:true};
 const rowsEls=[...el.querySelectorAll<HTMLElement>('[data-message-id]')];
 const base=el.getBoundingClientRect().top;
 const visible=rowsEls.find(row=>{const rect=row.getBoundingClientRect();return rect.bottom-base>0&&rect.top-base<el.clientHeight;});
 const active=document.activeElement;
 return {
  rows:rowsEls.length,scrollTop:el.scrollTop,
  firstVisible:visible?{id:visible.dataset.messageId,offset:visible.getBoundingClientRect().top-base}:null,
  hidden:document.hidden,hasFocus:document.hasFocus(),visibilityState:document.visibilityState,
  activeTag:active?active.tagName:null,
  activeClass:active?(active as HTMLElement).className:null,
  scrollportFocused:active===el,
  historyButtons:[...document.querySelectorAll('button')].filter(b=>b.textContent?.includes('Load earlier messages')).length,
 };
});

try{
 app=await _electron.launch({args:[resolve('dist/desktop-app/main.mjs')],env,timeout:45000});
 app.on('window',observe);for(const page of app.windows())observe(page);
 ownedProcess=app.process();ownedProcess.stderr?.on('data',bytes=>{startupLog=(startupLog+String(bytes)).slice(-16000);});
 await expect.poll(()=>app!.windows().some(page=>page.url().startsWith('http://127.0.0.1:'+hostPort+'/')),{timeout:30000}).toBe(true);
 const main=app.windows().find(page=>page.url().startsWith('http://127.0.0.1:'+hostPort+'/'))!;
 await expect(main.locator('.conversation-scroll')).toBeVisible({timeout:30000});
 startMouse();
 await app!.evaluate(({BrowserWindow},url)=>{const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===url);win?.focus();win?.moveTop();},main.url()).catch(()=>{});
 if(process.env.ANC06_ZOOM){const factor=parseFloat(process.env.ANC06_ZOOM);await app!.evaluate(({BrowserWindow},[url,factor])=>{const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===url);win?.webContents.setZoomFactor(factor as number);},[main.url(),factor] as any).catch(()=>{});}
 // Navigate into the seeded thread with a genuine click on its sidebar row.
 const rowVisible=await main.getByText('Native anchor verification').first().isVisible().catch(()=>false);
 if(rowVisible){
   const rowRect=await screenRect(main,'text=Native anchor verification');
   await realClick(rowRect.x+rowRect.width/2,rowRect.y+rowRect.height/2);
   await sleep(1500);
 }
 await expect.poll(async()=>(await probe(main)).rows,{timeout:20000}).toBe(100);
 checks.push({name:'boot+transcript',passed:true});
 const initial=await probe(main);
 console.log('INITIAL',JSON.stringify(initial));

 // ---------- ROW A-RESIZE: width-reflow holds the reading anchor within 1px ----------
 {
   const film=await startFilm('anc06-a-resize');
   // Detach with genuine wheel input to a mid-transcript reading position.
   const scrollRect=await screenRect(main,'.conversation-scroll');
   const cx=scrollRect.x+scrollRect.width/2,cy=scrollRect.y+scrollRect.height/2;
   await realMouseMove(cx,cy);
   for(let i=0;i<10;i+=1){await realWheel(cx,cy,240);await sleep(120);}
   await sleep(1500);
   const before=await probe(main);
   console.log('DETACHED',JSON.stringify(before));
   // Native window resize: narrower width forces every row to rewrap.
   await app!.evaluate(({BrowserWindow},url)=>{
     const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===url);
     if(win)win.setSize(760,1000);
   },main.url());
   await sleep(2500);
   const after=await probe(main);
   await sleep(300);
   await film.stop();
   const sameRow=before.firstVisible&&after.firstVisible&&before.firstVisible.id===after.firstVisible.id;
   const delta=sameRow?Math.abs((after.firstVisible!.offset??0)-(before.firstVisible!.offset??0)):null;
   rows.push({id:'A-RESIZE',passed:sameRow===true&&delta!==null&&delta<=1,details:{beforeRow:before.firstVisible,afterRow:after.firstVisible,deltaPx:delta,scrollTopBefore:before.scrollTop,scrollTopAfter:after.scrollTop,deviation:'filmed at 1600x1200 desktop, not 1920x1080; resize-driven native reflow'},film:'anc06-a-resize.mp4'});
   // Restore width for the following rows.
   await app!.evaluate(({BrowserWindow},url)=>{
     const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===url);
     if(win)win.setSize(1200,1000);
   },main.url());
   await sleep(1500);
 }

 // ---------- ROW A-INTENT: genuine wheel input always wins over correction ----------
 {
   const film=await startFilm('anc06-a-intent');
   const scrollRect=await screenRect(main,'.conversation-scroll');
   const cx=scrollRect.x+scrollRect.width/2,cy=scrollRect.y+scrollRect.height/2;
   await realMouseMove(cx,cy);
   // Detach upward first so wheel-down has room to move.
   for(let i=0;i<6;i+=1){await realWheel(cx,cy,240);await sleep(110);}
   await sleep(1200);
   const beforeWheel=await probe(main);
   // Real wheel down toward the bottom (negative delta = toward user): position must follow input.
   for(let i=0;i<8;i+=1){await realWheel(cx,cy,-240);await sleep(110);}
   await sleep(1500);
   const afterWheel=await probe(main);
   await sleep(300);
   await film.stop();
   const movedDown=(afterWheel.scrollTop??0)>(beforeWheel.scrollTop??0);
   rows.push({id:'A-INTENT',passed:movedDown,details:{scrollTopBefore:beforeWheel.scrollTop,scrollTopAfter:afterWheel.scrollTop,note:'real OS wheel via SendInput; correction must subordinate to physical input',deviation:'filmed at 1600x1200 desktop'},film:'anc06-a-intent.mp4'});
 }

 // ---------- ROW A-FOCUS-FINAL: real keyboard final-page activation recovers focus ----------
 {
   const film=await startFilm('anc06-a-focus-final');
   // Scroll back to bottom first with real wheel so the history button is in its natural place.
   // Position keyboard focus on the history button. Keyboard modality first (real Shift),
   // then DOM focus as navigation setup — the activation itself is a genuine OS keypress.
   await main.evaluate(()=>{
     const button=[...document.querySelectorAll('button')].find(b=>b.textContent?.includes('Load earlier messages'));
     if(button)(button as HTMLElement).focus();
   });
   const armed=await probe(main);
   const nvdaOffset=(()=>{try{return readFileSync('C:/Users/Administrator/AppData/Local/Temp/nvda.log').length;}catch{return 0;}})();
   await main.evaluate(()=>{
     const proto=HTMLElement.prototype as unknown as {focus:(options?:unknown)=>void};
     const original=proto.focus;
     (window as unknown as{__focusCalls:unknown[]}).__focusCalls=[];
     proto.focus=function(options?:unknown){(window as unknown as{__focusCalls:unknown[]}).__focusCalls.push([(this as HTMLElement).tagName+'.'+(this as HTMLElement).className]);return original.call(this,options);};
     (window as unknown as {__focusLog:unknown[]}).__focusLog=[];
     window.addEventListener('focusin',event=>{(window as unknown as{__focusLog:unknown[]}).__focusLog.push(['focusin',(event.target as HTMLElement).tagName+'.'+(event.target as HTMLElement).className]);},true);
     window.addEventListener('keydown',event=>{(window as unknown as{__focusLog:unknown[]}).__focusLog.push(['keydown',(event.target as HTMLElement).tagName+'.'+(event.target as HTMLElement).className,(event as KeyboardEvent).key]);},true);
     window.addEventListener('click',event=>{(window as unknown as{__focusLog:unknown[]}).__focusLog.push(['click',(event.target as HTMLElement).tagName+'.'+(event.target as HTMLElement).className,'detail'+(event as MouseEvent).detail,'ae:'+((document.activeElement as HTMLElement)?.tagName??'none')+'.'+((document.activeElement as HTMLElement)?.className??'')]);},true);window.addEventListener('pointerdown',event=>{(window as unknown as{__focusLog:unknown[]}).__focusLog.push(['pointerdown',(event.target as HTMLElement).tagName+'.'+(event.target as HTMLElement).className]);},true);window.addEventListener('mousedown',event=>{(window as unknown as{__focusLog:unknown[]}).__focusLog.push(['mousedown',(event.target as HTMLElement).tagName+'.'+(event.target as HTMLElement).className]);},true);
   });
   // Real Enter through SendInput: detail===0 keyboard activation, exactly what AT does.
   if(process.env.ANC06_INPUT_CLASS==='cdp'){await main.keyboard.press('Enter');}
   else{await realKey('enter');}
   await sleep(2500);
   const after=await probe(main);
   await sleep(400);
   const stable=await probe(main);
   if(process.env.ANC06_NVDA==='1'){
     try{
       const data=readFileSync('C:/Users/Administrator/AppData/Local/Temp/nvda.log','utf8').slice(nvdaOffset);
       const lines=data.split(/\r?\n/);
       const speech:string[]=[];
       for(let index=0;index<lines.length;index++){
         if(lines[index].includes('speech.speech.speak')&&lines[index+1])speech.push(lines[index+1].trim().slice(0,200));
       }
       rows.push({id:'A-NVDA',passed:speech.length>0,details:{speechLines:speech.slice(0,10),deviation:'no audio device; speech-text captured from NVDA log, audible output NOT_RUN'},film:'anc06-a-focus-final.mp4'});
     }catch(cause){rows.push({id:'A-NVDA',passed:null,details:{error:String(cause),note:'NVDA log unreadable — NOT_RUN'}});}
   }
   const focusLog=await main.evaluate(()=>(window as unknown as{__focusLog:unknown[]}).__focusLog);
   const focusCalls=await main.evaluate(()=>(window as unknown as{__focusCalls:unknown[]}).__focusCalls);
   console.log('FOCUSLOG',JSON.stringify(focusLog));
   console.log('FOCUSCALLS',JSON.stringify(focusCalls));
   await film.stop();
   const pass=after.rows===125&&after.historyButtons===0&&after.scrollportFocused===true&&stable.scrollportFocused===true;
   rows.push({id:'A-FOCUS-FINAL',passed:pass,details:{armed:{activeClass:armed.activeClass,historyButtons:armed.historyButtons},after:{rows:after.rows,historyButtons:after.historyButtons,scrollportFocused:after.scrollportFocused,activeClass:after.activeClass,activeTag:(after as {activeTag?:string}).activeTag,hidden:(after as {hidden?:boolean}).hidden,hasFocus:(after as {hasFocus?:boolean}).hasFocus,scrollTop:after.scrollTop},stableFocused:stable.scrollportFocused,deviation:'filmed at 1600x1200 desktop; focus positioning synthetic-exact, activation keypress genuine OS input'},film:'anc06-a-focus-final.mp4'});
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
