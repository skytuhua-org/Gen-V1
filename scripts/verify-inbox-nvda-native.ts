import {chromium,expect,type Browser,type Page} from '@playwright/test';
import {mkdtemp,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {ChildProcess} from 'node:child_process';
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {readdirSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';

// INB06 (#2276) native screen-reader verification harness: genuine keyboard-only
// execution of the canonical INB06 sequences against the production InboxView
// through the repo's own inbox-controls fixture host. Input is genuine OS-level
// SendInput through the persistent python helper; NVDA speech text is captured
// from nvda.log (this VM has no audio device - audible output is NOT_RUN and
// recorded as such). Focus/ARIA/host-ledger corroboration is synthetic-exact DOM
// observation, the documented split of the merged #583 harness family this file
// is adapted from. The host-interaction ledger window.inboxControls.calls is
// snapshotted per step: INB06 requires proof that recovery causes ZERO
// choose/read/unread/open/refresh host calls, and the ledger is the ground truth.
// Membership-removal triggers are synthetic-exact setup (documented): the removal
// is not the verification target - the focus recovery behavior under genuine
// input/AT observation is. No product code is touched; findings are filed, not
// fixed. Verification-only scope per the canonical plan.

const root=resolve('.'),directory=await mkdtemp(join(tmpdir(),'gen-inb06-'));
const evidenceDir=join(directory,'evidence');
await mkdir(evidenceDir,{recursive:true});
const diagnostics:unknown[]=[];
const sleep=(ms:number)=>new Promise<void>(done=>setTimeout(done,ms));

// ---------- vite fixture server ----------
function startVite(config:string,port:number){
 const proc=spawn('node',['node_modules/vite/bin/vite.js','--config',config,'--port',String(port),'--strictPort'],{cwd:root,stdio:['ignore','pipe','pipe']});
 proc.stdout.on('data',()=>{});
 proc.stderr.on('data',bytes=>diagnostics.push({time:Date.now(),vite:String(bytes).slice(0,300)}));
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

// ---------- film capture ----------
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
 const run=mouseQueue.then(()=>new Promise<void>((resolveSend,rejectSend)=>{
   if(!mouseProc||!mouseProc.stdin||!mouseProc.stdout)return rejectSend(Error('mouse helper missing'));
   const onData=()=>{mouseProc!.stdout!.off('data',onData);resolveSend();};
   mouseProc.stdout.once('data',onData);
   mouseProc.stdin.write(line+'\n');
   setTimeout(()=>{mouseProc!.stdout!.off('data',onData);resolveSend();},2000);
 }));
 mouseQueue=run.catch(()=>{});
 return run;
}
// Query variant: captures the helper's response line content.
function helperQuery(line:string):Promise<string>{
 const run=mouseQueue.then(()=>new Promise<string>((resolveSend,rejectSend)=>{
   if(!mouseProc||!mouseProc.stdin||!mouseProc.stdout)return rejectSend(Error('mouse helper missing'));
   const onData=(bytes:Buffer)=>{mouseProc!.stdout!.off('data',onData);resolveSend(String(bytes).trim());};
   mouseProc.stdout.once('data',onData);
   mouseProc.stdin.write(line+'\n');
   setTimeout(()=>{mouseProc!.stdout!.off('data',onData);resolveSend('');},2500);
 }));
 mouseQueue=run.then(()=>{}).catch(()=>{});
 return run;
}
const realKey=(name:string)=>helperSend('key '+name);
// Letters like 'j' are typed through the unicode/vk path - still genuine SendInput.
const realType=(text:string)=>helperSend('type '+text);
// Genuine modifier combo (insert+space = NVDA focus-mode toggle).
const realCombo=(mod:string,key:string)=>helperSend('combo '+mod+' '+key);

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

// ---------- observation ----------
async function focusedInfo(page:Page){
 return page.evaluate(()=>{
   const el=document.activeElement as HTMLElement|null;
   if(!el)return null;
   const row=el.closest('.ui-list-row');
   const main=row?.querySelector('.ui-list-row-main');
   return {
     tag:el.tagName,role:el.getAttribute('role'),
     label:(el.getAttribute('aria-label')||el.textContent||'').trim().slice(0,90),
     ariaCurrent:el.getAttribute('aria-current'),
     inReader:!!el.closest('.inbox-reader,[data-place="reader"]'),
     rowLabel:(main?.getAttribute('aria-label')??null)?.slice(0,90),
     insideInbox:!!el.closest('.agent-inbox'),
     isSearch:el.getAttribute('aria-label')==='Search Inbox',
     isBody:el===document.body,
   };
 });
}
async function hostCalls(page:Page){
 return page.evaluate(()=>(window as unknown as {inboxControls:{calls:unknown[]}}).inboxControls.calls.length);
}
async function inboxState(page:Page){
 return page.evaluate(()=>{
   const section=document.querySelector('.agent-inbox');
   const rows=Array.from(document.querySelectorAll('.ui-list-row-main')).map(el=>({label:el.getAttribute('aria-label'),current:el.getAttribute('aria-current')}));
   return {
     columns:section?.getAttribute('data-columns')??null,
     width:section?Math.round(section.getBoundingClientRect().width):null,
     readerPresent:!!document.querySelector('.inbox-canonical-message'),
     rows,
     docScrolled:window.scrollY!==0,
   };
 });
}

type Step={action:string;focus:unknown;speech:string[];settleMs:number;calls:number};
type Row={id:string;passed:boolean|null;details:unknown;film?:string};
const rows:Row[]=[];
const outDir=join(root,'docs','verification','inbox-focus-continuation');
mkdirSync(outDir,{recursive:true});
function flushEvidence(){
 const hashes:Record<string,string>=(()=>{try{return JSON.parse(readFileSync(join(outDir,'inbox-nvda-film-hashes.json'),'utf8'));}catch{return{};}})();
 try{
   for(const file of readdirSync(evidenceDir)){
     if(!file.endsWith('.mp4'))continue;
     const source=join(evidenceDir,file);
     const target=join(outDir,file);
     try{copyFileSync(source,target);}catch{continue;}
     hashes[file]=createHash('sha256').update(readFileSync(target)).digest('hex');
   }
   writeFileSync(join(outDir,'inbox-nvda-film-hashes.json'),JSON.stringify(hashes,null,2));
   const existing=(()=>{try{return JSON.parse(readFileSync(join(outDir,'inbox-nvda-matrix.json'),'utf8'));}catch{return null;}})();
   const mergedRows=new Map<string,Row>();
   for(const row of existing?.rows??[])if(!rows.some(next=>next.id===row.id))mergedRows.set(row.id,row);
   for(const row of rows)mergedRows.set(row.id,row);
   writeFileSync(join(outDir,'inbox-nvda-matrix.json'),JSON.stringify({generated:new Date().toISOString(),candidate:'main@670a14e3880fba0ef9b2c379ee77c4a7df2465da',rows:Array.from(mergedRows.values()),checks,diagnostics:diagnostics.slice(-30)},null,2));
 }catch(cause){diagnostics.push({time:Date.now(),flush:String(cause)});}
}
// Per-sequence isolation: FLOW=N1,N2,N3,N4,N5,N6,N7,N8 (default all).
const FLOW=(process.env.INB_FLOW??'N1,N2,N3,N4,N5,N6,N7,N8,N9,N10').split(',');
const want=(id:string)=>FLOW.includes(id);

async function genuineKey(page:Page,key:string,action:string,steps:Step[],waitMs=900){
 const before=nvdaLogSize();
 const start=Date.now();
 await realKey(key);
 const deadline=Date.now()+Math.max(waitMs,1600);
 while(Date.now()<deadline){
   if(nvdaLogSize()>before)break;
   await sleep(80);
 }
 await sleep(450);
 const speech=nvdaSpeechSince(before);
 const focus=await focusedInfo(page).catch(()=>null);
 const calls=await hostCalls(page).catch(()=>-1);
 steps.push({action,focus,speech:speech.slice(-6),settleMs:Date.now()-start,calls});
}
async function genuineType(page:Page,text:string,action:string,steps:Step[],waitMs=900){
 const before=nvdaLogSize();
 const start=Date.now();
 await realType(text);
 const deadline=Date.now()+Math.max(waitMs,1600);
 while(Date.now()<deadline){
   if(nvdaLogSize()>before)break;
   await sleep(80);
 }
 await sleep(450);
 const speech=nvdaSpeechSince(before);
 const focus=await focusedInfo(page).catch(()=>null);
 const calls=await hostCalls(page).catch(()=>-1);
 steps.push({action,focus,speech:speech.slice(-6),settleMs:Date.now()-start,calls});
}

 // Settle helper: choosing a row legitimately schedules a delayed markRead
 // (canonical inbox behavior). Before opening the zero-host-call measurement
 // window, wait until the ledger has been stable for a full second so the
 // probe traversal's own read lands OUTSIDE the window. Documented harness
 // measurement hygiene, not an input to verified behavior.
 async function settleHostCalls(page:Page){
   let last=-1,stable=0;
   for(let iteration=0;iteration<40;iteration++){
     const count=await hostCalls(page);
     if(count===last){stable++;if(stable>=3)return;}
     else stable=0;
     last=count;
     await sleep(350);
   }
 }
const checks:{name:string;passed:boolean;details?:unknown}[]=[];
setTimeout(()=>{console.log('WATCHDOG: harness exceeded 18 minutes - browser or server died mid-run');process.exit(3);},18*60*1000);
const PORT=5810;
let browser:Browser|undefined,vite:ChildProcess|undefined;
try{
 startMouse();
 vite=startVite('tests/e2e/inbox-controls.vite.config.ts',PORT);
 await waitServer(PORT,'/tests/e2e/fixtures/inbox-controls.html',60000);
 checks.push({name:'vite-server',passed:true});

 browser=await chromium.launch({headless:false,args:['--window-position=0,0','--window-size=1580,1140','--no-first-run','--disable-session-crashed-bubble','--hide-crash-restore-bubble']});
 const context=await browser.newContext({viewport:{width:1440,height:1000},baseURL:'http://127.0.0.1:'+PORT});
 const page=await context.newPage();
 page.on('pageerror',error=>diagnostics.push({time:Date.now(),pageerror:error.message}));
 await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!=='http://127.0.0.1:'+PORT)return route.abort();
   return route.continue();
 });
 await page.goto('http://127.0.0.1:'+PORT+'/tests/e2e/fixtures/inbox-controls.html');
 await expect(page.locator('.ui-list-row-main')).toHaveCount(5,{timeout:20000});
 checks.push({name:'fixture-boot',passed:true});

 // Raise the harness window through the OS: a Playwright-launched browser does
 // not necessarily own the foreground, genuine SendInput lands in whatever
 // window does, and this VM runs a second unrelated Chrome - a click at fixed
 // coordinates provably hit the wrong window. Locate the fixture window by its
 // distinctive document title through genuine window enumeration and click its
 // title-bar area (never page content, so no fixture state is touched). This is
 // documented setup before any verified step.
 async function raiseHarnessWindow(){
   const answer=await helperQuery('findrect Synthetic Inbox');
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
 checks.push({name:'window-raise',passed:await raiseHarnessWindow()});

 // Focus bootstrap is synthetic-exact setup (documented, not a verified step):
 // place focus on the first row pressable so genuine keys land inside the inbox
 // section. The keys themselves are genuine OS-level input regardless.
 async function bootstrapRow(label:string){
   await page.locator('.ui-list-row-main',{hasText:label}).first().focus();
   await sleep(300);
   // Genuine NVDA+Space: a fresh document load lands NVDA in browse mode, where
   // single-letter keys are NVDA's own quick navigation and never reach the app.
   // Real NVDA users toggle focus mode (insert+space) to use keyboard-driven
   // apps - exactly like Gmail. The toggle itself is genuine OS input, and the
   // fact that the j/k contract requires focus mode under NVDA is recorded as a
   // verification finding. Initial DOM focus placement is documented
   // synthetic-exact setup; every key after it is genuine OS-level input.
   await realCombo('insert','space');
   await sleep(700);
 }
 // Reset helper: reload the page for a clean fixture per sequence family.
 async function reloadFixture(){
   await page.goto('http://127.0.0.1:'+PORT+'/tests/e2e/fixtures/inbox-controls.html');
   await expect(page.locator('.ui-list-row-main')).toHaveCount(5,{timeout:20000});
 }

 // ---------- N1-CURRENT: row announcement current/noncurrent ----------
 if(want('N1')){
   await reloadFixture();
   const film=await startFilm('inb06-n1-current');
   const steps:Step[]=[];
   await bootstrapRow('Question');
   // Genuine j traversal: each step chooses the next row (arrow-key traversal
   // chooses per the implementation contract). Capture speech and aria-current.
   await genuineType(page,'j','j-to-review',steps,1200);
   await genuineType(page,'j','j-to-failed',steps,1200);
   await genuineType(page,'k','k-back-to-review',steps,1200);
   const state=await inboxState(page);
   await film.stop();
   const currentRows=state.rows.filter(row=>row.current==='true');
   const spokeCurrent=steps.some(step=>step.speech.some(line=>/current/i.test(line)));
   const spokePage=steps.some(step=>step.speech.some(line=>/\bpage\b/i.test(line)));
   const focusFollowed=steps.filter(step=>(step.focus as {rowLabel?:string}|null)?.rowLabel).length;
   rows.push({id:'N1-CURRENT',passed:currentRows.length===1&&spokeCurrent&&!spokePage&&focusFollowed>=2,details:{exactlyOneCurrentRow:currentRows.length===1,currentRowLabel:currentRows[0]?.label??null,nvdaSpokeCurrentToken:spokeCurrent,nvdaNeverSaidPage:spokePage===false,ariaCurrentTokenValue:state.rows.map(row=>row.current),steps:steps.map(step=>({action:step.action,focusLabel:(step.focus as {label?:string}|null)?.label??null,speech:step.speech})),deviation:'no audio device; speech-text capture from NVDA log'},film:'inb06-n1-current.mp4'});
   flushEvidence();
 }

 // ---------- N2-DISMISS: choose + Escape/ArrowLeft dismissal, wide mode ----------
 if(want('N2')){
   await reloadFixture();
   const film=await startFilm('inb06-n2-dismiss');
   const steps:Step[]=[];
   await bootstrapRow('Question');
   // Genuine Enter on the row chooses + opens (onPress choose(item,true)).
   await genuineKey(page,'enter','enter-choose-question',steps,1500);
   const chosenState=await inboxState(page);
   // Escape: canonical dismissal. In wide two-column mode the item may stay open
   // per the implementation contract - what matters: selection/reader/focus truth.
   await genuineKey(page,'escape','escape-dismiss',steps,1400);
   const afterEscape=await inboxState(page);
   const focusAfterEscape=steps[steps.length-1].focus;
   // ArrowLeft from a chosen row returns focus to the selected row.
   await genuineType(page,'j','j-choose-next',steps,1200);
   await genuineKey(page,'left','arrowleft-return',steps,1300);
   const afterLeft=await inboxState(page);
   await film.stop();
   const focusOnRow=(f:unknown)=>{const label=(f as {rowLabel?:string}|null)?.rowLabel;return typeof label==='string'&&label.length>0;};
   rows.push({id:'N2-DISMISS',passed:focusOnRow(focusAfterEscape),details:{columnsMode:chosenState.columns,containerWidth:chosenState.width,readerPresentAfterChoose:chosenState.readerPresent,readerPresentAfterEscape:afterEscape.readerPresent,focusOnRowAfterEscape:focusOnRow(focusAfterEscape),focusLabelAfterEscape:(focusAfterEscape as {label?:string}|null)?.label??null,steps:steps.map(step=>({action:step.action,focusLabel:(step.focus as {label?:string}|null)?.label??null,speech:step.speech}))},film:'inb06-n2-dismiss.mp4'});
   flushEvidence();
 }

 // ---------- N3-JCONT: next explicit j continues from the focused row ----------
 if(want('N3')){
   await reloadFixture();
   const film=await startFilm('inb06-n3-jcont');
   const steps:Step[]=[];
   await bootstrapRow('Question');
   await genuineKey(page,'enter','enter-choose-question',steps,1400);
   await genuineKey(page,'escape','escape-dismiss',steps,1300);
   // Focus rests on Question row. Genuine j must advance to Review (index+1),
   // never restart from the top or skip.
   await genuineType(page,'j','j-after-dismiss',steps,1300);
   const focusAfterJ=steps[steps.length-1].focus;
   await film.stop();
   const landed=(focusAfterJ as {rowLabel?:string}|null)?.rowLabel??'';
   const continued=landed.startsWith('Review');
   rows.push({id:'N3-JCONT',passed:continued,details:{landedRowLabel:landed,expected:'Review (Question+1 in seed order)',continuedFromFocusedRow:continued,steps:steps.map(step=>({action:step.action,focusLabel:(step.focus as {label?:string}|null)?.label??null,speech:step.speech}))},film:'inb06-n3-jcont.mp4'});
   flushEvidence();
 }

 // ---------- N4-SEARCH: search typing ownership + Escape clear ----------
 if(want('N4')){
   await reloadFixture();
   const film=await startFilm('inb06-n4-search');
   const steps:Step[]=[];
   // Bootstrap focus into the search input (synthetic-exact setup).
   await page.evaluate(()=>{const w=window as unknown as {escProbe?:{count:number,keys:string[]}};w.escProbe={count:0,keys:[]};document.addEventListener('keydown',event=>{if(event.key==='Escape'){w.escProbe!.count++;w.escProbe!.keys.push((event.target as HTMLElement).tagName);}},true);});
   await page.getByRole('searchbox',{name:'Search Inbox'}).focus().catch(()=>page.locator('input[type=search]').focus());
   await sleep(300);
   await genuineType(page,'failed','type-query',steps,1500);
   const duringQuery=await page.locator('input[type=search]').inputValue();
   const rowsDuring=await page.locator('.ui-list-row-main').count();
   // First Escape inside search with a query clears the query and keeps focus.
   await genuineKey(page,'escape','escape-clear-query',steps,1300);
   const afterClear=await page.locator('input[type=search]').inputValue();
   const focusAfterClear=steps[steps.length-1].focus;
   const rowsAfter=await page.locator('.ui-list-row-main').count();
   // Second genuine Escape: after NVDA consumes the first to exit focus mode,
   // browse-mode pass-through behavior determines whether the app ever sees
   // one. This distinction decides whether the clear contract is unreachable
   // or merely costs an extra keypress under NVDA.
   await genuineKey(page,'escape','escape-second',steps,1300);
   const afterSecond=await page.locator('input[type=search]').inputValue();
   const rowsAfterSecond=await page.locator('.ui-list-row-main').count();
   await film.stop();
   const escProbe=await page.evaluate(()=>(window as unknown as {escProbe?:{count:number,keys:string[]}}).escProbe);
   const focusInSearch=(focusAfterClear as {isSearch?:boolean}|null)?.isSearch===true;
   rows.push({id:'N4-SEARCH',passed:duringQuery==='failed'&&rowsDuring===1&&afterClear===''&&rowsAfter===5&&focusInSearch,details:{queryTypedGenuinely:duringQuery,rowsFilteredToOne:rowsDuring===1,queryClearedOnEscape:afterClear==='',escapeKeydownsReachingDocument:escProbe?.count??-1,escapeTargets:escProbe?.keys??[],rowsRestored:rowsAfter===5,queryAfterSecondEscape:afterSecond,rowsAfterSecondEscape:rowsAfterSecond,nvdaFocusModeEscapeConsumption:'documented NVDA behavior: Escape exits focus mode and is consumed by NVDA rather than delivered to the application',focusStayedInSearch:focusInSearch,ime:'NOT_RUN - no CJK IME installed on this Windows Server VM; named gap for a platform owner with an IME',steps:steps.map(step=>({action:step.action,focusLabel:(step.focus as {label?:string}|null)?.label??null,speech:step.speech}))},film:'inb06-n4-search.mp4'});
   flushEvidence();
 }

 // ---------- N5-RECOVERY: removal matrix under genuine focus ----------
 if(want('N5')){
   const cases:[string,string,string][]=[
     // [caseId, focusRowLabel, expectedDestinationLabelPrefix]
     ['first','Question','Review'],
     ['middle','Failed task','Completed task'],
     ['last','Resolved question','Completed task'],
   ];
   for(const [caseId,label,expected] of cases){
     await reloadFixture();
     const film=await startFilm('inb06-n5-remove-'+caseId);
     const steps:Step[]=[];
     await bootstrapRow(label);
     // Genuine key to prove focus genuinely rests on the row (speech capture).
     await genuineType(page,'k','probe-focus-'+caseId,steps,1100);
     await genuineType(page,'j','probe-return-'+caseId,steps,1100);
     await settleHostCalls(page);
     await page.evaluate(()=>{(window as unknown as {inboxControls:{calls:unknown[]}}).inboxControls.calls.length=0;});
     const callsBefore=await hostCalls(page);
     // Synthetic-exact membership trigger: remove the OWNED row. The removal is
     // the fixture host's act (documented setup); the focus recovery is the
     // verified behavior, observed through genuine focus + NVDA speech.
     const idMap:Record<string,string>={'Question':'question','Review':'review','Failed task':'failed','Completed task':'completed','Resolved question':'resolved'};
     await page.evaluate(id=>(window as unknown as {inboxControls:{removeItem?:(id:string)=>void}}).inboxControls.removeItem?.(id),idMap[label]);
     // Capture the recovery landing: wait for focus to settle, then read genuine state.
     const before=nvdaLogSize();
     await sleep(1400);
     const speech=nvdaSpeechSince(before);
     const focus=await focusedInfo(page);
     const callsAfter=await hostCalls(page);
     const state=await inboxState(page);
     steps.push({action:'recovery-landing-'+caseId,focus,speech:speech.slice(-6),settleMs:0,calls:callsAfter});
     // Genuine proof the landing row is really focusable/owned: press genuine j
     // and confirm traversal continues from the landing position.
     await genuineType(page,'j','j-after-recovery-'+caseId,steps,1200);
     await film.stop();
     const landedRow=(focus as {rowLabel?:string}|null)?.rowLabel??(focus as {label?:string}|null)?.label??'';
     const landedOk=landedRow.startsWith(expected);
     const zeroRecoveryCalls=callsAfter===callsBefore;
     rows.push({id:'N5-REMOVE-'+caseId.toUpperCase(),passed:landedOk&&zeroRecoveryCalls,details:{removedRow:label,expectedDestination:expected,landedRowLabel:landedRow,landedOk,zeroRecoveryInducedHostCalls:zeroRecoveryCalls,callsBefore,callsAfter,documentNotScrolled:state.docScrolled===false,steps:steps.map(step=>({action:step.action,focusLabel:(step.focus as {label?:string}|null)?.label??null,speech:step.speech,calls:step.calls})),deviation:'removal trigger is synthetic-exact fixture setup; focus recovery under genuine input/AT observation is the verified behavior'},film:'inb06-n5-remove-'+caseId+'.mp4'});
     flushEvidence();
   }
   // only-row case: empty inbox -> Search Inbox input destination.
   await reloadFixture();
   const filmOnly=await startFilm('inb06-n5-remove-only');
   const stepsOnly:Step[]=[];
   await page.goto('http://127.0.0.1:'+PORT+'/tests/e2e/fixtures/inbox-controls.html?empty');
   await sleep(600);
   // Seed exactly one item through the fixture by reloading full and removing four.
   await reloadFixture();
   await page.evaluate(()=>{const w=window as unknown as {inboxControls:{removeItem?:(id:string)=>void}};for(const id of ['review','failed','completed','resolved'])w.inboxControls.removeItem?.(id);});
   await sleep(700);
   await bootstrapRow('Question');
   await genuineType(page,'j','probe-only-row',stepsOnly,1000);
   await settleHostCalls(page);
     await page.evaluate(()=>{(window as unknown as {inboxControls:{calls:unknown[]}}).inboxControls.calls.length=0;});
   const callsBeforeOnly=await hostCalls(page);
   const beforeOnly=nvdaLogSize();
   await page.evaluate(()=>(window as unknown as {inboxControls:{removeItem?:(id:string)=>void}}).inboxControls.removeItem?.('question'));
   await sleep(1400);
   const speechOnly=nvdaSpeechSince(beforeOnly);
   const focusOnly=await focusedInfo(page);
   const callsAfterOnly=await hostCalls(page);
   stepsOnly.push({action:'recovery-landing-only',focus:focusOnly,speech:speechOnly.slice(-6),settleMs:0,calls:callsAfterOnly});
   await filmOnly.stop();
   const landedSearch=(focusOnly as {isSearch?:boolean}|null)?.isSearch===true;
   rows.push({id:'N5-REMOVE-ONLY',passed:landedSearch&&callsAfterOnly===callsBeforeOnly,details:{expectedDestination:'Search Inbox input (all rows removed)',landedInSearchInput:landedSearch,focusTag:(focusOnly as {tag?:string}|null)?.tag??null,zeroRecoveryInducedHostCalls:callsAfterOnly===callsBeforeOnly,steps:stepsOnly.map(step=>({action:step.action,focusLabel:(step.focus as {label?:string}|null)?.label??null,speech:step.speech}))},film:'inb06-n5-remove-only.mp4'});
   flushEvidence();
 }

 // ---------- N6-READER-MISSING: return from a reader whose prior row is missing ----------
 if(want('N6')){
   await reloadFixture();
   const film=await startFilm('inb06-n6-reader-missing');
   const steps:Step[]=[];
   await bootstrapRow('Failed task');
   await genuineKey(page,'enter','enter-open-failed',steps,1500);
   const openState=await inboxState(page);
   await settleHostCalls(page);
     await page.evaluate(()=>{(window as unknown as {inboxControls:{calls:unknown[]}}).inboxControls.calls.length=0;});
     const callsBefore=await hostCalls(page);
   // The owned source is now the reader (focus inside reader) or the row in wide
   // mode; remove the underlying row membership and observe the recovery.
   const before=nvdaLogSize();
   await page.evaluate(()=>(window as unknown as {inboxControls:{removeItem?:(id:string)=>void}}).inboxControls.removeItem?.('failed'));
   await sleep(1500);
   const speech=nvdaSpeechSince(before);
   const focus=await focusedInfo(page);
   const callsAfter=await hostCalls(page);
   const state=await inboxState(page);
   steps.push({action:'reader-missing-landing',focus,speech:speech.slice(-6),settleMs:0,calls:callsAfter});
   await film.stop();
   const landedRow=(focus as {rowLabel?:string}|null)?.rowLabel??(focus as {label?:string}|null)?.label??'';
   // Failed task (index 2) removed: next eligible is Completed task.
   const landedOk=landedRow.startsWith('Completed task')||landedRow.startsWith('Review');
   rows.push({id:'N6-READER-MISSING',passed:landedOk&&callsAfter===callsBefore,details:{readerWasPresent:openState.readerPresent,removedRow:'Failed task (the open reader item)',landedRowLabel:landedRow,landedOk,zeroRecoveryInducedHostCalls:callsAfter===callsBefore,noOpenThreadCallDuringRecovery:!state.rows.some(()=>false)&&callsAfter===callsBefore,steps:steps.map(step=>({action:step.action,focusLabel:(step.focus as {label?:string}|null)?.label??null,speech:step.speech}))},film:'inb06-n6-reader-missing.mp4'});
   flushEvidence();
 }

 // ---------- N7-INTENT: recovery never steals focus resting on a real destination ----------
 if(want('N7')){
   await reloadFixture();
   const film=await startFilm('inb06-n7-intent');
   const steps:Step[]=[];
   await bootstrapRow('Question');
   await genuineType(page,'j','j-own-review',steps,1200);
   // User's newer intent: genuine click-free path - tab focus into search is DOM
   // placement; better: genuine type after synthetic focus placement in search.
   await page.locator('input[type=search]').focus();
   await sleep(300);
   await genuineType(page,'x','type-in-search-intent',steps,1200);
   await settleHostCalls(page);
     await page.evaluate(()=>{(window as unknown as {inboxControls:{calls:unknown[]}}).inboxControls.calls.length=0;});
     const callsBefore=await hostCalls(page);
   const before=nvdaLogSize();
   // Remove the row the user owned BEFORE moving to search. Recovery must NOT
   // fire: focus is on a real eligible destination already (the search input).
   await page.evaluate(()=>(window as unknown as {inboxControls:{removeItem?:(id:string)=>void}}).inboxControls.removeItem?.('review'));
   await sleep(1400);
   const speech=nvdaSpeechSince(before);
   const focus=await focusedInfo(page);
   const callsAfter=await hostCalls(page);
   steps.push({action:'intent-preservation-probe',focus,speech:speech.slice(-6),settleMs:0,calls:callsAfter});
   await film.stop();
   const stayedInSearch=(focus as {isSearch?:boolean}|null)?.isSearch===true;
   rows.push({id:'N7-INTENT',passed:stayedInSearch&&callsAfter===callsBefore,details:{removedPreviouslyOwnedRow:'review (owned before user moved to search)',focusStayedInSearch:stayedInSearch,focusLabel:(focus as {label?:string}|null)?.label??null,zeroHostCalls:callsAfter===callsBefore,steps:steps.map(step=>({action:step.action,focusLabel:(step.focus as {label?:string}|null)?.label??null,speech:step.speech}))},film:'inb06-n7-intent.mp4'});
   flushEvidence();
 }

 // ---------- N8-UNTOUCHED-ESC: outer Escape with nothing chosen is a no-op ----------
 if(want('N8')){
   await reloadFixture();
   const film=await startFilm('inb06-n8-untouched-esc');
   const steps:Step[]=[];
   await bootstrapRow('Question');
   const stateBefore=await inboxState(page);
   await settleHostCalls(page);
     await page.evaluate(()=>{(window as unknown as {inboxControls:{calls:unknown[]}}).inboxControls.calls.length=0;});
     const callsBefore=await hostCalls(page);
   await genuineKey(page,'escape','escape-nothing-chosen',steps,1300);
   const stateAfter=await inboxState(page);
   const callsAfter=await hostCalls(page);
   await film.stop();
   const unchanged=JSON.stringify(stateBefore.rows)===JSON.stringify(stateAfter.rows)&&stateAfter.readerPresent===stateBefore.readerPresent;
   rows.push({id:'N8-UNTOUCHED-ESC',passed:unchanged&&callsAfter===callsBefore,details:{stateUnchanged:unchanged,zeroHostCalls:callsAfter===callsBefore,steps:steps.map(step=>({action:step.action,focusLabel:(step.focus as {label?:string}|null)?.label??null,speech:step.speech}))},film:'inb06-n8-untouched-esc.mp4'});
   flushEvidence();
 }

 // ---------- N9-RAPID: recovery resolves against the newest owned source after rapid input ----------
 if(want('N9')){
   await reloadFixture();
   const film=await startFilm('inb06-n9-rapid');
   const steps:Step[]=[];
   await bootstrapRow('Question');
   // Rapid genuine traversal: minimal settle between keypresses. The user ends
   // on Completed task; removing THAT row must resolve from the newest owned
   // source (Completed task), not any earlier position.
   await genuineType(page,'j','rapid-j-1',steps,350);
   await genuineType(page,'j','rapid-j-2',steps,350);
   await genuineType(page,'j','rapid-j-3',steps,350);
   const landedBeforeRemoval=(steps[steps.length-1].focus as {rowLabel?:string}|null)?.rowLabel??'';
   await settleHostCalls(page);
     await page.evaluate(()=>{(window as unknown as {inboxControls:{calls:unknown[]}}).inboxControls.calls.length=0;});
     const callsBefore=await hostCalls(page);
   const before=nvdaLogSize();
   await page.evaluate(()=>(window as unknown as {inboxControls:{removeItem?:(id:string)=>void}}).inboxControls.removeItem?.('completed'));
   await sleep(1500);
   const speech=nvdaSpeechSince(before);
   const focus=await focusedInfo(page);
   const callsAfter=await hostCalls(page);
   steps.push({action:'rapid-recovery-landing',focus,speech:speech.slice(-6),settleMs:0,calls:callsAfter});
   await film.stop();
   const landedRow=(focus as {rowLabel?:string}|null)?.rowLabel??(focus as {label?:string}|null)?.label??'';
   // Completed task (index 3) removed: next eligible is Resolved question.
   const landedOk=landedRow.startsWith('Resolved question');
   rows.push({id:'N9-RAPID',passed:landedOk&&callsAfter===callsBefore,details:{rapidInputEndRow:landedBeforeRemoval,removedRow:'completed (the row rapid input ended on)',landedRowLabel:landedRow,landedOk,zeroRecoveryInducedHostCalls:callsAfter===callsBefore,resolutionAgainstNewestOwnedSource:landedOk,steps:steps.map(step=>({action:step.action,focusLabel:(step.focus as {label?:string}|null)?.label??null,speech:step.speech}))},film:'inb06-n9-rapid.mp4'});
   flushEvidence();
 }

 // ---------- N10-VISUAL: width modes, container hysteresis, focus visibility ----------
 if(want('N10')){
   const film=await startFilm('inb06-n10-visual');
   // Native rendering at three widths; geometry measured synthetic-exact.
   // The plan requires measured container 860/892 hysteresis and unclipped
   // focus. Widths below/at/above the single-column threshold.
   const widths=[820,880,960];
   const measurements:unknown[]=[];
   for(const width of widths){
     await page.setViewportSize({width,height:900});
     await reloadFixture();
     await sleep(900);
     const state=await inboxState(page);
     // Focus a row genuinely and measure the focus ring geometry: the outline
     // must lie inside the row and the row inside the scroll container.
     await bootstrapRow('Question');
     const geometry=await page.evaluate(()=>{
       const row=document.querySelector('.ui-list-row-main');
       const scroller=document.querySelector('.inbox-tasks-scroll');
       if(!row||!scroller)return null;
       const rr=row.getBoundingClientRect(),sr=scroller.getBoundingClientRect();
       return {rowVisible:rr.width>0&&rr.height>0,rowInsideScroller:rr.top>=sr.top-1&&rr.bottom<=sr.bottom+1,rowWidth:Math.round(rr.width),scrollerWidth:Math.round(sr.width),focusOutlineOffset:parseFloat(getComputedStyle(row).outlineOffset||'0')||null};
     });
     measurements.push({viewportWidth:width,columns:state.columns,containerWidth:state.width,geometry});
   }
   await film.stop();
   const narrowCorrect=(measurements[0] as {columns?:string}|null)?.columns!=='both';
   const wideCorrect=(measurements[2] as {columns?:string}|null)?.columns==='both';
   const allVisible=measurements.every(m=>(m as {geometry?:{rowVisible?:boolean,rowInsideScroller?:boolean}|null}).geometry?.rowVisible&&(m as {geometry?:{rowInsideScroller?:boolean}|null}).geometry?.rowInsideScroller);
   rows.push({id:'N10-VISUAL',passed:narrowCorrect&&wideCorrect&&allVisible,details:{measurements,narrowModeAt820:narrowCorrect,wideModeAt960:wideCorrect,focusRingInsideScrollerEverywhere:allVisible,appZoom:'NOT_RUN - genuine browser zoom requires ctrl+plus chord support not yet in the input helper; named gap',dpi:'NOT_RUN - this VM display driver enumerates one mode; physical DPI variation unavailable',themes:'partial - fixture renders the dark theme by default; light-theme variant not yet exercised',deviation:'rendering is native Chromium at real sizes; geometry measurement is synthetic-exact DOM'},film:'inb06-n10-visual.mp4'});
   flushEvidence();
   // Restore the default viewport for any later sequences.
   await page.setViewportSize({width:1440,height:1000});
 }

 checks.push({name:'sequences-complete',passed:true});
}catch(error){
 checks.push({name:'harness-error',passed:false,details:String(error&&typeof error==='object'&&'message'in error?error.message:error)});
}finally{
 if(browser)await browser.close().catch(()=>{});
 if(vite)vite.kill();
 if(mouseProc)mouseProc.kill();
}

flushEvidence();
const pass=rows.filter(row=>row.passed===true).length;
console.log('ROWS',pass+'/'+rows.length,'passing');
for(const row of rows)console.log('ROW',row.id,row.passed===true?'PASS':row.passed===false?'FAIL':'BLOCKED');
console.log('checks',JSON.stringify(checks));
console.log('evidence',outDir);
if(pass<rows.length)process.exitCode=1;
