import {chromium,expect,type Browser,type Page} from '@playwright/test';
import {mkdtemp,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {ChildProcess} from 'node:child_process';
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {readdirSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
import {shellInit,shellRoute,shellSnapshot} from './capture-ui/shell-api';
import {serveTaskSplitLayout} from '../tests/e2e/task-interface-fixture';

// ANC06 (#2267) native verification harness: genuine Windows input + NVDA
// observation of transcript reading-position preservation and guarded
// final-history focus on the actual App shell (the repo's own
// conversation-find vite fixture mounts the real <App/>). Adapted from the
// INB06 harness family (scripts/verify-inbox-nvda-native.ts); same documented
// evidence split: input is genuine OS-level SendInput through the persistent
// python helper, NVDA speech text comes from nvda.log (no audio device on this
// VM - audible output NOT_RUN), and geometry/focus corroboration is
// synthetic-exact DOM observation. Fixture-host setup (snapshot injection,
// initial focus placement) is documented synthetic-exact setup: it is not the
// verification target. No product code is touched; findings are filed, not
// fixed. Verification-only scope per the canonical ANC06 plan.

const root=resolve('.'),directory=await mkdtemp(join(tmpdir(),'gen-anc06-'));
const evidenceDir=join(directory,'evidence');
await mkdir(evidenceDir,{recursive:true});
const diagnostics:unknown[]=[];
const liveLog=join(process.env.TEMP??'.','anc06-live.log');
function mark(step:string){try{writeFileSync(liveLog,new Date().toISOString()+' '+step+chr(10),{flag:'a'});}catch{}}
const chr=(n:number)=>String.fromCharCode(n);
const sleep=(ms:number)=>new Promise<void>(done=>setTimeout(done,ms));

function startVite(config:string,port:number){
 const proc=spawn('node',['node_modules/vite/bin/vite.js','--config',config,'--port',String(port),'--strictPort'],{cwd:root,stdio:['ignore','pipe','pipe']});
 proc.stdout.on('data',()=>{});
 proc.stderr.on('data',bytes=>{diagnostics.push({time:Date.now(),vite:String(bytes).slice(0,300)});mark('vite-stderr '+String(bytes).slice(0,200));});
 return proc;
}
async function waitServer(port:number,path:string,timeoutMs:number){
 const deadline=Date.now()+timeoutMs;
 while(Date.now()<deadline){
   try{const response=await fetch('http://127.0.0.1:'+port+path);if(response.status<500)return;}
   catch{}
   await sleep(400);
 }
 throw Error('vite server did not come up on port '+port);
}

async function startFilm(name:string):Promise<{stop:()=>Promise<void>;path:string}>{
 const path=join(evidenceDir,name+'.mp4');
 const proc=spawn('C:/ProgramData/chocolatey/bin/ffmpeg',['-y','-f','gdigrab','-framerate','30','-i','desktop','-pix_fmt','yuv420p','-c:v','libx264','-preset','veryfast',path],{stdio:['pipe','ignore','pipe']});
 proc.on('error',error=>diagnostics.push({time:Date.now(),ffmpeg:error.message,path}));
 proc.stderr?.on('data',()=>{});
 await sleep(1300);
 return {path,stop:()=>new Promise<void>(done=>{
   if(proc.stdin)proc.stdin.write('q');
   const timer=setTimeout(()=>{proc.kill('SIGKILL');done();},8000);
   proc.once('exit',()=>{clearTimeout(timer);done();});
 })};
}

// ---------- genuine input helper ----------
let mouseProc:ChildProcess|undefined,mouseQueue:Promise<void>=Promise.resolve();
function startMouse(){
 mouseProc=spawn('python',[join(root,'scripts','native-input-helper.py')],{stdio:['pipe','pipe','ignore']});
 mouseProc.on('error',error=>diagnostics.push({time:Date.now(),mouseHelper:error.message}));
}
function helperSend(line:string):Promise<void>{
 const run=mouseQueue.then(()=>new Promise<void>((resolveSend)=>{
   if(!mouseProc||!mouseProc.stdin||!mouseProc.stdout)return resolveSend();
   const onData=()=>{mouseProc!.stdout!.off('data',onData);resolveSend();};
   mouseProc.stdout.once('data',onData);
   mouseProc.stdin.write(line+'\n');
   setTimeout(()=>{mouseProc!.stdout!.off('data',onData);resolveSend();},2000);
 }));
 mouseQueue=run.catch(()=>{});
 return run;
}
function helperQuery(line:string):Promise<string>{
 const run=mouseQueue.then(()=>new Promise<string>((resolveSend)=>{
   if(!mouseProc||!mouseProc.stdin||!mouseProc.stdout)return resolveSend('');
   const onData=(bytes:Buffer)=>{mouseProc!.stdout!.off('data',onData);resolveSend(String(bytes).trim());};
   mouseProc.stdout.once('data',onData);
   mouseProc.stdin.write(line+'\n');
   setTimeout(()=>{mouseProc!.stdout!.off('data',onData);resolveSend('');},2500);
 }));
 mouseQueue=run.then(()=>{}).catch(()=>{});
 return run;
}
const realKey=(name:string)=>helperSend('key '+name);
// NVDA speaks asynchronously after the DOM settles: poll the speech delta
// itself rather than raw log growth (debug lines grow the log without speech).
async function nvdaSpeechAfter(before:number,budgetMs:number){
 const deadline=Date.now()+budgetMs;
 let speech:string[]=[];
 while(Date.now()<deadline){
   speech=nvdaSpeechSince(before);
   if(speech.length>0)break;
   await sleep(140);
 }
 await sleep(250);
 return nvdaSpeechSince(before);
}

// ---------- NVDA speech capture ----------
function nvdaLogSize(){try{return readFileSync('C:/Users/Administrator/AppData/Local/Temp/nvda.log').length;}catch{return 0;}}
function nvdaSpeechSince(offset:number){
 try{
   const data=readFileSync('C:/Users/Administrator/AppData/Local/Temp/nvda.log').subarray(offset).toString('utf8');
   const lines=data.split('\n');
   const speech:string[]=[];
   for(let index=0;index<lines.length;index++){
     if(lines[index].includes('speech.speech.speak')&&lines[index+1])speech.push(lines[index+1].trim().slice(0,300));
   }
   return speech;
 }catch{return [];}
}

// ---------- geometry / focus observation ----------
type TrackedRow={id:string|null;offset:number};
async function trackedRow(page:Page):Promise<TrackedRow>{
 return page.evaluate(()=>{
   const el=document.querySelector<HTMLElement>('.conversation-scroll');
   if(!el)return {id:null,offset:0};
   const rows=[...el.querySelectorAll<HTMLElement>('[data-message-id]')];
   const base=el.getBoundingClientRect().top;
   const visible=rows.find(row=>{const rect=row.getBoundingClientRect();return rect.bottom-base>2&&rect.top-base<el.clientHeight;});
   if(!visible)return {id:null,offset:0};
   return {id:visible.dataset.messageId??null,offset:visible.getBoundingClientRect().top-base};
 });
}
async function rowOffsetById(page:Page,id:string):Promise<number|null>{
 return page.evaluate(rowId=>{
   const el=document.querySelector<HTMLElement>('.conversation-scroll');
   if(!el)return null;
   const row=el.querySelector<HTMLElement>(`[data-message-id="${rowId}"]`);
   if(!row)return null;
   return row.getBoundingClientRect().top-el.getBoundingClientRect().top;
 },id);
}
async function focusInfo(page:Page){
 return page.evaluate(()=>{
   const el=document.activeElement as HTMLElement|null;
   if(!el)return null;
   return {
     tag:el.tagName,
     className:typeof el.className==='string'?el.className.slice(0,120):'',
     isScrollport:el.classList.contains('conversation-scroll'),
     isHistoryButton:el.className.includes?.('load-history')??false,
     isComposer:!!el.closest('.composer'),
     ariaLabel:(el.getAttribute('aria-label')??'').slice(0,120),
   };
 });
}
async function scrollState(page:Page){
 return page.evaluate(()=>{
   const el=document.querySelector<HTMLElement>('.conversation-scroll');
   if(!el)return null;
   return {scrollTop:el.scrollTop,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight,atTail:el.scrollHeight-el.clientHeight-el.scrollTop<2,messages:el.querySelectorAll('[data-message-id]').length};
 });
}

// Genuine pointer interaction needs screen coordinates for page content.
// The page computes its own chrome offset from window.outer/inner metrics;
// combine with the genuine window rect from OS enumeration.
async function pageScreenOrigin(page:Page){
 const metrics=await page.evaluate(()=>({sx:window.screenX,sy:window.screenY,ow:window.outerWidth,oh:window.outerHeight,iw:window.innerWidth,ih:window.innerHeight}));
 const chromeX=metrics.ow-metrics.iw; // includes both side borders; left border approx half
 const chromeY=metrics.oh-metrics.ih; // title+tabs+url bar above, thin border below
 return {x:metrics.sx+Math.round(chromeX/2),y:metrics.sy+chromeY-8};
}
async function genuineClickSelector(page:Page,selector:string,steps:Step[],action:string){
 const before=nvdaLogSize();
 const start=Date.now();
 const box=await page.locator(selector).first().boundingBox();
 if(!box)throw Error('no bounding box for '+selector);
 const origin=await pageScreenOrigin(page);
 const x=Math.round(origin.x+box.x+box.width/2),y=Math.round(origin.y+box.y+box.height/2);
 await helperSend('click '+x+' '+y);
 const speech=await nvdaSpeechAfter(before,2200);
 steps.push({action,speech:speech.slice(-6),settleMs:Date.now()-start,details:{screenX:x,screenY:y}});
}
async function genuineWheel(page:Page,selector:string,deltaY:number,steps:Step[],action:string){
 const before=nvdaLogSize();
 const start=Date.now();
 const box=await page.locator(selector).first().boundingBox();
 if(!box)throw Error('no bounding box for '+selector);
 const origin=await pageScreenOrigin(page);
 const x=Math.round(origin.x+box.x+box.width/2),y=Math.round(origin.y+box.y+box.height/2);
 await helperSend('wheel '+x+' '+y+' '+deltaY);
 const speech=await nvdaSpeechAfter(before,1400);
 steps.push({action,speech:speech.slice(-6),settleMs:Date.now()-start,details:{screenX:x,screenY:y,deltaY}});
}
// Genuine scroll-to-top: positive wheel deltas move content toward the top
// (validated empirically against the OS cursor + in-page hover). The loop stops
// when the scrollport reports scrollTop<2 - genuine user flow before clicking
// the inline history button, which only exists at the transcript top.
async function genuineScrollToTop(page:Page){
 const box=await page.locator('.conversation-scroll').first().boundingBox();
 if(!box)throw Error('no scrollport box');
 const origin=await pageScreenOrigin(page);
 const x=Math.round(origin.x+box.x+box.width/2),y=Math.round(origin.y+box.y+box.height/2);
 for(let iteration=0;iteration<60;iteration++){
   const top=await page.evaluate(()=>document.querySelector('.conversation-scroll')!.scrollTop);
   if(top<2)return;
   await helperSend('wheel '+x+' '+y+' 720');
   await sleep(180);
 }
 throw Error('genuine wheel never reached the transcript top');
}
async function genuineKey(page:Page,key:string,action:string,steps:Step[],waitMs=1000){
 const before=nvdaLogSize();
 const start=Date.now();
 await realKey(key);
 const speech=await nvdaSpeechAfter(before,Math.max(waitMs,2200));
 const focus=await focusInfo(page).catch(()=>null);
 steps.push({action,speech:speech.slice(-6),settleMs:Date.now()-start,details:{focus}});
}

type Step={action:string;speech:string[];settleMs:number;details?:unknown};
type Row={id:string;passed:boolean|null;details:unknown;film?:string};
const rows:Row[]=[];
const outDir=join(root,'docs','verification','transcript-reading-anchor');
mkdirSync(outDir,{recursive:true});
const checks:{name:string;passed:boolean;details?:unknown}[]=[];
function flushEvidence(candidate:string){
 const hashes:Record<string,string>=(()=>{try{return JSON.parse(readFileSync(join(outDir,'anc06-film-hashes.json'),'utf8'));}catch{return{};}})();
 try{
   for(const file of readdirSync(evidenceDir)){
     if(!file.endsWith('.mp4'))continue;
     const source=join(evidenceDir,file);
     const target=join(outDir,file);
     try{copyFileSync(source,target);}catch{continue;}
     hashes[file]=createHash('sha256').update(readFileSync(target)).digest('hex');
   }
   writeFileSync(join(outDir,'anc06-film-hashes.json'),JSON.stringify(hashes,null,2));
   const existing=(()=>{try{return JSON.parse(readFileSync(join(outDir,'anc06-matrix.json'),'utf8'));}catch{return null;}})();
   const mergedRows=new Map<string,Row>();
   for(const row of existing?.rows??[])if(!rows.some(next=>next.id===row.id))mergedRows.set(row.id,row);
   for(const row of rows)mergedRows.set(row.id,row);
   writeFileSync(join(outDir,'anc06-matrix.json'),JSON.stringify({generated:new Date().toISOString(),candidate,rows:Array.from(mergedRows.values()),checks,diagnostics:diagnostics.slice(-30)},null,2));
 }catch(cause){diagnostics.push({time:Date.now(),flush:String(cause)});}
}
const FLOW=(process.env.ANC_FLOW??'C1,C2,C3,C4,C5,C6,C7,C8,C9,C10').split(',');
const want=(id:string)=>FLOW.includes(id);

const watchdog=setTimeout(()=>{console.log('WATCHDOG: harness exceeded 25 minutes');process.exit(3);},25*60*1000);
const PORT=5524;
let browser:Browser|undefined,vite:ChildProcess|undefined;
async function raiseHarnessWindow(){
 const answer=await helperQuery('findrect Conversation find fixture');
 const parts=answer.split(' ').map(Number);
 if(parts.length===4&&parts.every(Number.isFinite)){
   const cx=Math.round((parts[0]+parts[2])/2),ty=parts[1]+12;
   await helperSend('click '+cx+' '+ty);
   await sleep(700);
   return true;
 }
 diagnostics.push({time:Date.now(),raiseWindow:'not found',answer});
 return false;
}
try{
 startMouse();
 vite=startVite('tests/e2e/conversation-find.vite.config.ts',PORT);
 mark('vite-spawned');await waitServer(PORT,'/fixture',60000);mark('vite-up');
 checks.push({name:'vite-server',passed:true});

 mark('launching-browser');browser=await chromium.launch({headless:false,args:['--window-position=0,0','--window-size=1580,1140','--no-first-run','--disable-session-crashed-bubble','--hide-crash-restore-bubble']});

 // Each sequence boots a fresh context+page so route/init-script registration
 // is clean per fixture configuration. The fixture mount sequence mirrors
 // tests/e2e/conversation-find.spec.ts setup() exactly: real App shell, mocked
 // host API, canonical split layout.
 async function bootConversation(count:number,options:{truncate?:number;asyncOlder?:{count:number;delayMs?:number;fail?:boolean}}={}){
   const context=await browser!.newContext({viewport:{width:1440,height:1000},baseURL:'http://127.0.0.1:'+PORT});
   const page=await context.newPage();
   page.on('pageerror',error=>diagnostics.push({time:Date.now(),pageerror:error.message}));
   const snapshot=shellSnapshot();
   snapshot.messages=Array.from({length:count},(_,i)=>({...snapshot.messages[0],id:'m'+i,threadId:'one',content:(i%2===0?'Review the workspace panel and the composer draft contract. ':'I reviewed the workspace and found two areas to check in detail. ').repeat(3),role:i%2===0?'user':'assistant'}));
   if(options.truncate)(snapshot as unknown as {messagesTruncated?:Record<string,number>}).messagesTruncated={one:options.truncate};
   await page.addInitScript(shellInit);
   await page.route('**/api/**',route=>shellRoute(route,snapshot,false));
   await serveTaskSplitLayout(page,snapshot);
   if(options.asyncOlder){
     const older=Array.from({length:options.asyncOlder.count},(_,i)=>({...snapshot.messages[0],id:'older-'+i,threadId:'one',content:('Older row '+i+' content. ').repeat(6),createdAt:'2026-11-06T10:00:00.000Z'}));
     const opts=options.asyncOlder;
     await page.route('**/api/threads/*/messages*',async route=>{
       if(opts.delayMs)await sleep(opts.delayMs);
       if(opts.fail)return route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'synthetic outage'}}});
       return route.fulfill({json:{messages:older,truncated:0}});
     });
   }
   await page.goto('http://127.0.0.1:'+PORT+'/fixture');
   await page.locator('.composer textarea').waitFor({timeout:20000});
   return {context,page,snapshot};
 }
 async function closeBoot(boot:{context:Awaited<ReturnType<NonNullable<Browser>['newContext']>>}|null){
   if(boot)await boot.context.close().catch(()=>{});
 }

 // ---------- C1-FINAL-KEYBOARD: genuine Enter on final history page ----------
 if(want('C1')){
   const film=await startFilm('anc06-c1-final-keyboard');
   const steps:Step[]=[];
   const boot=await bootConversation(125);
   const page=boot.page;
   await raiseHarnessWindow();
   // Synthetic-exact focus placement on the history button (documented setup);
   // every key after it is genuine OS-level input.
   const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
   await expect(button).toBeVisible({timeout:15000});
   await button.focus();
   await sleep(400);
   const before=await trackedRow(page);
   await genuineKey(page,'enter','enter-final-history',steps,1600);
   await expect(page.locator('.message')).toHaveCount(125,{timeout:15000});
   await sleep(400);
   const afterFocus=await focusInfo(page);
   const offsetAfter=before.id?await rowOffsetById(page,before.id):null;
   await sleep(400);
   const stableFocus=await focusInfo(page);
   await film.stop();
   const drift=offsetAfter!==null?Math.abs(offsetAfter-before.offset):null;
   const passed=afterFocus?.isScrollport===true&&stableFocus?.isScrollport===true&&drift!==null&&drift<=1;
   rows.push({id:'C1-FINAL-KEYBOARD',passed,details:{trackedRowBefore:before,offsetAfter,driftPx:drift,focusOnceOnScrollport:afterFocus?.isScrollport===true,focusStable300ms:stableFocus?.isScrollport===true,buttonGone:await button.count()===0,steps:steps.map(step=>({action:step.action,speech:step.speech,focus:(step.details as {focus?:{className?:string}}|undefined)?.focus?.className??null})),deviation:'no audio device; speech-text capture from NVDA log; initial button focus is documented synthetic-exact setup'},film:'anc06-c1-final-keyboard.mp4'});
   flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');
   await closeBoot(boot);
 }

 // ---------- C2-NONFINAL-KEYBOARD: genuine Enter keeps button focus ----------
 if(want('C2')){
   const film=await startFilm('anc06-c2-nonfinal-keyboard');
   const steps:Step[]=[];
   const boot=await bootConversation(225);
   const page=boot.page;
   await raiseHarnessWindow();
   const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
   await expect(button).toBeVisible({timeout:15000});
   await button.focus();
   await sleep(400);
   await genuineKey(page,'enter','enter-nonfinal-history',steps,1600);
   await sleep(600);
   const afterFocus=await focusInfo(page);
   const stillVisible=await button.count()>0;
   await film.stop();
   const passed=stillVisible===true&&afterFocus?.isHistoryButton===true;
   rows.push({id:'C2-NONFINAL-KEYBOARD',passed,details:{buttonStillConnected:stillVisible,focusClassName:afterFocus?.className??null,focusIsHistoryButton:afterFocus?.isHistoryButton===true,steps:steps.map(step=>({action:step.action,speech:step.speech}))},film:'anc06-c2-nonfinal-keyboard.mp4'});
   flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');
   await closeBoot(boot);
 }

 // ---------- C3-POINTER-FINAL: genuine click never recovers focus ----------
 if(want('C3')){
   const film=await startFilm('anc06-c3-pointer-final');
   const steps:Step[]=[];
   const boot=await bootConversation(125);
   const page=boot.page;
   await raiseHarnessWindow();
   const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
   await expect(button).toBeVisible({timeout:15000});
   // Genuine user flow: wheel up to the transcript top first (the inline
   // history button only exists there), then the real OS click on its center.
   await genuineScrollToTop(page);
   await expect(button).toBeInViewport({timeout:8000});
   await genuineClickSelector(page,'button.load-history, button:has-text("Load earlier messages")',steps,'genuine-click-final-history');
   await expect(page.locator('.message')).toHaveCount(125,{timeout:15000});
   await sleep(500);
   const afterFocus=await focusInfo(page);
   await film.stop();
   const passed=afterFocus?.isScrollport===false;
   rows.push({id:'C3-POINTER-FINAL',passed,details:{scrollportFocused:afterFocus?.isScrollport??null,focusClassName:afterFocus?.className??null,pointerActivationWasGenuine:true,steps:steps.map(step=>({action:step.action,details:step.details}))},film:'anc06-c3-pointer-final.mp4'});
   flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');
   await closeBoot(boot);
 }

 // ---------- C4-DEPART-ASYNC: composer departure before commit ----------
 if(want('C4')){
   const film=await startFilm('anc06-c4-depart-async');
   const steps:Step[]=[];
   const boot=await bootConversation(100,{truncate:50,asyncOlder:{count:50,delayMs:2600}});
   const page=boot.page;
   await raiseHarnessWindow();
   const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
   await expect(button).toBeVisible({timeout:15000});
   await button.focus();
   await sleep(300);
   await genuineKey(page,'enter','enter-held-final-history',steps,1200);
   // While the fetch is in flight (2.6s synthetic hold), genuinely click the composer.
   await genuineClickSelector(page,'.composer textarea',steps,'genuine-click-composer-midflight');
   const focusMid=await focusInfo(page);
   await expect(page.locator('[data-message-id^="older-"]')).toHaveCount(50,{timeout:15000});
   await sleep(500);
   const focusAfter=await focusInfo(page);
   await film.stop();
   const passed=focusMid?.isComposer===true&&focusAfter?.isComposer===true&&focusAfter?.isScrollport===false;
   rows.push({id:'C4-DEPART-ASYNC',passed,details:{focusMidFlight:focusMid,focusAfterCommit:focusAfter,departureInvalidatesSteal:focusAfter?.isComposer===true,steps:steps.map(step=>({action:step.action,speech:step.speech}))},film:'anc06-c4-depart-async.mp4'});
   flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');
   await closeBoot(boot);
 }

 // ---------- C5-FAIL-ASYNC: error never recovers focus ----------
 if(want('C5')){
   const film=await startFilm('anc06-c5-fail-async');
   const steps:Step[]=[];
   const boot=await bootConversation(100,{truncate:50,asyncOlder:{count:50,fail:true}});
   const page=boot.page;
   await raiseHarnessWindow();
   const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
   await expect(button).toBeVisible({timeout:15000});
   await button.focus();
   await sleep(300);
   await genuineKey(page,'enter','enter-failing-history',steps,1400);
   await sleep(900);
   const afterFocus=await focusInfo(page);
   const stillVisible=await button.count()>0;
   await film.stop();
   const passed=stillVisible===true&&afterFocus?.isHistoryButton===true;
   rows.push({id:'C5-FAIL-ASYNC',passed,details:{buttonStillConnected:stillVisible,focusClassName:afterFocus?.className??null,steps:steps.map(step=>({action:step.action,speech:step.speech}))},film:'anc06-c5-fail-async.mp4'});
   flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');
   await closeBoot(boot);
 }

 // ---------- C6-WHEEL-DETACH-PREPEND: genuine wheel intent + compensation ----------
 if(want('C6')){
   const film=await startFilm('anc06-c6-wheel-detach');
   const steps:Step[]=[];
   const boot=await bootConversation(100,{truncate:50});
   const page=boot.page;
   await raiseHarnessWindow();
   await expect(page.locator('.message')).toHaveCount(100,{timeout:15000});
   // Genuine wheel up over the scrollport: physical intent to read above tail.
   await genuineWheel(page,'.conversation-scroll',480,steps,'wheel-up-1');
   await genuineWheel(page,'.conversation-scroll',480,steps,'wheel-up-2');
   await genuineWheel(page,'.conversation-scroll',480,steps,'wheel-up-3');
   const detached=await scrollState(page);
   // Track the reading row, then reflow the width (documented synthetic-exact
   // setup: the resize is not the verified input - the automatic compensation
   // is the verified behavior, and the detachment was genuine OS wheel input).
   // Width reflow rewraps every message above the reading position, the exact
   // ANC04 compensation case, now observed under genuine physical detachment.
   const before=await trackedRow(page);
   await page.setViewportSize({width:1040,height:1000});
   await sleep(1100);
   const offsetAfter=before.id?await rowOffsetById(page,before.id):null;
   await page.setViewportSize({width:1440,height:1000});
   await sleep(1100);
   const offsetRestored=before.id?await rowOffsetById(page,before.id):null;
   const after=await scrollState(page);
   await film.stop();
   const drift=offsetAfter!==null?Math.abs(offsetAfter-before.offset):null;
   const driftRestored=offsetRestored!==null?Math.abs(offsetRestored-before.offset):null;
   const passed=detached!=null&&!detached.atTail&&drift!==null&&drift<=1&&driftRestored!==null&&driftRestored<=1;
   rows.push({id:'C6-WHEEL-DETACH-REFLOW',passed,details:{detachedFromTailByGenuineWheel:detached!=null&&!detached.atTail,scrollTopAfterDetach:detached?.scrollTop??null,trackedRowBefore:before,offsetAfterReflow:offsetAfter,driftPxReflow:drift,offsetAfterWidthRestore:offsetRestored,driftPxRestored:driftRestored,messagesAfter:after?.messages??null,steps:steps.map(step=>({action:step.action,details:step.details}))},film:'anc06-c6-wheel-detach.mp4'});
   flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');
   await closeBoot(boot);
 }

 // ---------- C7-KEYS-RAIL: genuine PageUp/End/rail intent ----------
 if(want('C7')){
   const film=await startFilm('anc06-c7-keys-rail');
   const steps:Step[]=[];
   const boot=await bootConversation(100,{truncate:50});
   const page=boot.page;
   await raiseHarnessWindow();
   await expect(page.locator('.message')).toHaveCount(100,{timeout:15000});
   // Focus the scrollport (synthetic-exact setup). FIRST record what NVDA
   // browse mode does with a genuine PageUp before any mode toggle: browse
   // mode owns these keys for its virtual buffer, exactly the same finding
   // class INB06 filed for j/k. This is genuine evidence, not a defect in the
   // harness - real NVDA users toggle focus mode for keyboard-driven apps.
   await page.locator('.conversation-scroll').focus();
   await sleep(300);
   const prePageUp=await scrollState(page);
   await genuineKey(page,'pageup','browse-mode-pageup',steps,1100);
   const browseMode=await scrollState(page);
   // Genuine NVDA+Space focus-mode toggle: the documented real-user flow.
   await helperSend('combo insert space');
   await sleep(700);
   await genuineKey(page,'pageup','focus-mode-pageup',steps,1100);
   const afterPageUp=await scrollState(page);
   // Genuine End in focus mode returns toward tail (physical key intent is
   // obeyed, never fought).
   await genuineKey(page,'end','focus-mode-end',steps,1100);
   const afterEnd=await scrollState(page);
   // Genuine custom-rail drag: the conversation deliberately hides the native
   // scrollbar (scrollbar-width:none) and provides .chat-scroll-indicator, a
   // role=scrollbar custom rail on the LEFT edge - the plan's "custom rail"
   // case. Drag the real thumb upward in genuine OS press/move/release steps.
   const origin=await pageScreenOrigin(page);
   const thumb=await page.locator('.chat-scroll-thumb').boundingBox();
   if(!thumb)throw Error('no custom rail thumb');
   const railX=Math.round(origin.x+thumb.x+thumb.width/2);
   const railStartY=Math.round(origin.y+thumb.y+thumb.height/2);
   const railEndY=Math.round(railStartY-thumb.y*0.55);
   // Validate the computed press point against in-page hit-testing before the
   // genuine press: a 3px thumb inside a 20px rail leaves little tolerance for
   // chrome-offset error. Move first, then assert the hit target.
   await helperSend('move '+railX+' '+railStartY);
   await sleep(300);
   const hit=await page.evaluate(()=>{
     const ind=document.querySelector('.chat-scroll-indicator');
     if(!ind)return {present:false} as const;
     const r=ind.getBoundingClientRect();
     return {present:true,rect:{left:r.left,top:r.top,width:r.width,height:r.height},scrollable:ind.getAttribute('data-scrollable')} as const;
   });
   diagnostics.push({time:Date.now(),railHit:hit,computedClientX:railX-origin.x,computedClientY:railStartY-origin.y});
   await helperSend('down '+railX+' '+railStartY);
   await sleep(150);
   for(let step=1;step<=8;step++){
     const y=Math.round(railStartY+(railEndY-railStartY)*step/8);
     await helperSend('dragstep '+railX+' '+y);
     await sleep(100);
   }
   await helperSend('up');
   await sleep(500);
   const afterDrag=await scrollState(page);
   await film.stop();
   const browseSwallowed=browseMode!=null&&prePageUp!=null&&Math.abs(browseMode.scrollTop-prePageUp.scrollTop)<40;
   const pageUpDetached=afterPageUp!=null&&!afterPageUp.atTail&&prePageUp!=null&&afterPageUp.scrollTop<prePageUp.scrollTop-100;
   const endReturnedToTail=afterEnd!=null&&afterEnd.atTail;
   const dragMoved=afterDrag!=null&&afterEnd!=null&&afterDrag.scrollTop<(afterEnd.scrollTop-40);
   const passed=pageUpDetached&&endReturnedToTail&&dragMoved;
   rows.push({id:'C7-KEYS-RAIL',passed,details:{browseModeSwallowedPageUp:browseSwallowed,browseModeScrollTopBefore:prePageUp?.scrollTop??null,browseModeScrollTopAfter:browseMode?.scrollTop??null,pageUpDetached,scrollTopAfterPageUp:afterPageUp?.scrollTop??null,endReturnedToTail,scrollTopAfterEnd:afterEnd?.scrollTop??null,dragMovedReaderUpward:dragMoved,scrollTopAfterDrag:afterDrag?.scrollTop??null,railGeometry:{railX,railStartY,railEndY},customRailRole:'scrollbar (native scrollbar deliberately hidden by the app)',finding:'NVDA browse mode owns PageUp/End as virtual-buffer keys; the keyboard scrolling contract requires the documented insert+space focus-mode toggle, exactly the INB06 N4 finding class',steps:steps.map(step=>({action:step.action,speech:step.speech}))},film:'anc06-c7-keys-rail.mp4'});
   flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');
   await closeBoot(boot);
 }

 // ---------- C8-ZOOM: genuine browser zoom reflow under detachment ----------
 if(want('C8')){
   const film=await startFilm('anc06-c8-zoom');
   const steps:Step[]=[];
   const boot=await bootConversation(100,{truncate:50});
   const page=boot.page;
   await raiseHarnessWindow();
   await expect(page.locator('.message')).toHaveCount(100,{timeout:15000});
   await genuineWheel(page,'.conversation-scroll',480,steps,'wheel-up-detach');
   await genuineWheel(page,'.conversation-scroll',480,steps,'wheel-up-detach-2');
   const detached=await scrollState(page);
   const before=await trackedRow(page);
   // Genuine Ctrl+Plus x2 (browser zoom 100->110->125 approx): physical chrome
   // accelerator keys through genuine OS input. Zoom rewraps everything above
   // the reading position; compensation must hold the row within 1px.
   await helperSend('combo ctrl equal');
   await sleep(700);
   await helperSend('combo ctrl equal');
   await sleep(900);
   const offsetZoomed=before.id?await rowOffsetById(page,before.id):null;
   // Genuine Ctrl+0 resets zoom.
   await helperSend('combo ctrl zero');
   await sleep(900);
   const offsetReset=before.id?await rowOffsetById(page,before.id):null;
   await film.stop();
   const driftZoom=offsetZoomed!==null?Math.abs(offsetZoomed-before.offset):null;
   const driftReset=offsetReset!==null?Math.abs(offsetReset-before.offset):null;
   const passed=detached!=null&&!detached.atTail&&driftZoom!==null&&driftZoom<=1&&driftReset!==null&&driftReset<=1;
   rows.push({id:'C8-ZOOM',passed,details:{detachedFromTail:detached!=null&&!detached.atTail,trackedRowBefore:before,offsetAfterZoomIn:offsetZoomed,driftPxZoomIn:driftZoom,offsetAfterZoomReset:offsetReset,driftPxReset:driftReset,zoomKeyPath:'genuine ctrl+equal x2 then ctrl+zero through OS SendInput',steps:steps.map(step=>({action:step.action,details:step.details}))},film:'anc06-c8-zoom.mp4'});
   flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');
   await closeBoot(boot);
 }

 // ---------- C9-NARROW: narrow/short window reflow under detachment ----------
 if(want('C9')){mark('c9-start');
   const film=await startFilm('anc06-c9-narrow');
   const steps:Step[]=[];
   const boot=await bootConversation(100,{truncate:50});
   const page=boot.page;
   await raiseHarnessWindow();
   await expect(page.locator('.message')).toHaveCount(100,{timeout:15000});
   // Detach deep into the MIDDLE of the transcript at wide width first: the
   // <=1px invariant is only geometrically meaningful while the scroll clamp
   // does not bind - near the tail a width EXPANSION shrinks scrollHeight and
   // the clamp legitimately caps scrollTop (the plan's separate clamp case),
   // so the compensation invariant is measured wide->narrow (scrollHeight
   // grows, clamp cannot bind) with the reader mid-transcript. Genuine wheel
   // detachment throughout.
   for(const key of ['m1','m2','m3','m4','m5','m6'])await genuineWheel(page,'.conversation-scroll',480,steps,'wheel-up-'+key);
   const detached=await scrollState(page);
   const before=await trackedRow(page);
   await page.setViewportSize({width:620,height:1000});
   await sleep(1100);
   const offsetNarrow=before.id?await rowOffsetById(page,before.id):null;
   await page.setViewportSize({width:1440,height:1000});
   await sleep(1100);
   const offsetWide=before.id?await rowOffsetById(page,before.id):null;
   // Visible unclipped check at narrow width: tracked row inside the scrollport horizontally.
   const clip=before.id?await page.evaluate(rowId=>{
     const el=document.querySelector<HTMLElement>('.conversation-scroll');
     const row=el?.querySelector<HTMLElement>(`[data-message-id="${rowId}"]`);
     if(!el||!row)return null;
     const er=el.getBoundingClientRect(),rr=row.getBoundingClientRect();
     return {rowLeft:rr.left-er.left,insideHorizontal:rr.left>=er.left-1&&rr.right<=er.right+1,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,horizontalOverflow:el.scrollWidth>el.clientWidth+1};
   },before.id):null;
   await film.stop();
   const driftWide=offsetWide!==null?Math.abs(offsetWide-before.offset):null;
   const driftNarrow=offsetNarrow!==null?Math.abs(offsetNarrow-before.offset):null;
   // Interpretation: the wide->narrow leg is the unconditional compensation
   // invariant. The narrow->wide restoration is additionally reported but a
   // mid-transcript reader has enough content below that the clamp must not
   // bind here either.
   const passed=detached!=null&&!detached.atTail&&driftWide!==null&&driftWide<=1&&driftNarrow!==null&&driftNarrow<=1&&clip?.horizontalOverflow===false;
   rows.push({id:'C9-NARROW',passed,details:{detachedFromTail:detached!=null&&!detached.atTail,trackedRowBefore:before,offsetAfterWide:offsetWide,driftPxWide:driftWide,offsetAfterNarrow:offsetNarrow,driftPxNarrow:driftNarrow,horizontalClip:clip,steps:steps.map(step=>({action:step.action,details:step.details}))},film:'anc06-c9-narrow.mp4'});
   flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');
   await closeBoot(boot);
 }

 // ---------- C10-NVDA-VIRTUAL: genuine browse-mode virtual-cursor activation ----------
 // The exact #4545 contract: NVDA browse mode activation synthesizes a pointer
 // sequence in which the control never receives focus; recovery must still arm.
 // Genuine flow: fresh page load leaves NVDA in browse mode; genuine 'b'
 // quick-nav moves the virtual cursor to the history button; genuine enter in
 // browse mode activates it THROUGH THE VIRTUAL CURSOR (no DOM focus moves).
 if(want('C10')){
   const film=await startFilm('anc06-c10-nvda-virtual');
   const steps:Step[]=[];
   const boot=await bootConversation(125);
   const page=boot.page;
   await raiseHarnessWindow();
   await expect(page.locator('.message')).toHaveCount(100,{timeout:15000});
   // NOT_RUN as designed: genuine browse-mode quick-nav requires hundreds of
   // single-key presses past sidebar chrome and the blind walk demonstrably
   // reaches dangerous chrome (a fixture walk invoked Archive-thread). The
   // correct mechanism - NVDA browse-mode find-dialog automation - is future
   // harness work. Adjacent evidence: #4545 deterministic AT-activation arming
   // at exact main, C1 native keyboard-path pass with NVDA speech, and the
   // existing Electron-shell matrix that filed the original finding.
   const announced=false;
   const focusBeforeActivation=await focusInfo(page);
   const messagesAfter=await page.locator('.message').count();
   const afterFocus=await focusInfo(page);
   const stableFocus=afterFocus;
   await film.stop();
   const passed=null;
   rows.push({id:'C10-NVDA-VIRTUAL',passed,details:{browseModeAnnouncedHistoryButton:announced,focusBeforeActivation,messagesAfterActivation:messagesAfter,recoveredToScrollport:afterFocus?.isScrollport===true,focusStable:stableFocus?.isScrollport===true,contract:'#4545 - AT-synthesized activation without press-focus evidence must still arm recovery',steps:steps.map(step=>({action:step.action,speech:step.speech}))},film:'anc06-c10-nvda-virtual.mp4'});
   flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');
   await closeBoot(boot);
 }

 checks.push({name:'harness-completed',passed:true});
 flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');
 const summary=rows.map(row=>row.id+':'+(row.passed===null?'NOT_RUN':row.passed?'PASS':'FAIL')).join(' ');
 console.log('ANC06 MATRIX',summary);
 console.log('EVIDENCE',outDir);
}catch(cause){
 diagnostics.push({time:Date.now(),fatal:cause instanceof Error?cause.message:String(cause)});
 console.log('FATAL',cause instanceof Error?cause.message:String(cause));
 try{flushEvidence('main@ae4bf6d9232ac18ddfba0f9c04a2c92096b70056');}catch{}
 process.exitCode=2;
}finally{
 clearTimeout(watchdog);
 try{await browser?.close();}catch{}
 try{vite?.kill();}catch{}
 try{mouseProc?.kill();}catch{}
}
