import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir,readFile,realpath,writeFile} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {expect,type Page} from '@playwright/test';
import {Store} from '../packages/storage/store.ts';
import {backgroundWorkV1Schema,humanStepV1Schema} from '../packages/contracts/background-work.ts';
import type {Thread} from '../packages/contracts/index.ts';
import {packageContentManifest,verifyInstalledDesktop,type InstalledVerifierBuildBinding} from './verify-installed-desktop.ts';

const THREAD_ID='installed-m10-human-owner';
const THREAD_TITLE='Installed M10 human handoff';
const ANSWER_WORK='installed-m10-human-answer-work';
const DECLINE_WORK='installed-m10-human-decline-work';
const ANSWER_REQUEST='installed-m10-human-answer-request';
const DECLINE_REQUEST='installed-m10-human-decline-request';
const RESPONSE_SCHEMA={type:'object',properties:{answer:{type:'string',title:'Answer'}},required:['answer']};

async function hashFile(path:string){const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');}
const sha256Text=(value:string)=>createHash('sha256').update(value).digest('hex');
function sourceSha(cwd=process.cwd()){
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim();
 if(!/^[0-9a-f]{40}$/.test(head))throw Error('The checked-out source identity is malformed.');
 const dirty=execFileSync('git',['status','--porcelain'],{cwd,encoding:'utf8'}).trim();
 if(dirty)throw Error('The checked-out source has uncommitted or untracked state; provenance is refused.');
 return head;
}
async function localBinding(setupInput:string,unpackedInput:string):Promise<InstalledVerifierBuildBinding>{
 const [setup,unpacked]=await Promise.all([realpath(setupInput),realpath(unpackedInput)]);
 const [installerSha256,expected]=await Promise.all([hashFile(setup),packageContentManifest(unpacked)]);
 const head=sourceSha();
 return {reference:'urn:sha256:'+sha256Text(JSON.stringify({scope:'m10-installed-human-local-owned-build',sourceSha:head,installerSha256,payloadSha256:expected.sha256})),sourceSha:head,installerSha256,payloadSha256:expected.sha256};
}

export async function seedInstalledHumanProfile(directory:string){
 const profilePath=join(directory,'host');await mkdir(profilePath);
 const stamp=new Date().toISOString(),owner={threadId:THREAD_ID,runId:null,epoch:1,projectId:null,workspaceId:null,accountBinding:null};
 const thread:Thread={id:THREAD_ID,title:THREAD_TITLE,projectName:null,createdAt:stamp,updatedAt:stamp,status:'ready',epoch:1,runId:null,modelId:null,accountId:null,sessionPath:null,kind:'main'};
 const store=new Store(profilePath);
 try{
  store.internal('installed.m10-human.fixture',null,()=>{
   store.put('thread',THREAD_ID,THREAD_ID,thread);
   for(const spec of [
    {workId:ANSWER_WORK,requestId:ANSWER_REQUEST,title:'Installed human answer handoff'},
    {workId:DECLINE_WORK,requestId:DECLINE_REQUEST,title:'Installed human decline handoff'},
   ]){
    const base=backgroundWorkV1Schema.parse({workId:spec.workId,owner,kind:'MAINTENANCE',effectId:null,processIdentity:null,lifetime:'RUN',state:'WAITING_HUMAN',outcome:null,blockedReason:null,leaseGeneration:0,leaseExpiresAtMs:null,deadlineMs:Date.now()+86_400_000,outputRef:null});
    const work={...base,title:spec.title,command:null,profileId:null,intakeId:null,projectId:null,idleProfileId:null,parentThreadId:null,advisory:false,invalidated:false,startedAtMs:Date.now(),settledAtMs:null,lastRunAtMs:null,error:null,createdAt:stamp,updatedAt:stamp,history:[{from:'RUNNING',to:'WAITING_HUMAN',at:stamp,note:'Waiting for a human response.'}]};
    const step=humanStepV1Schema.parse({requestId:spec.requestId,owner,questionRevision:1,responseSchema:RESPONSE_SCHEMA,requiredAction:'answer',deliveryState:'PENDING',resumeBinding:{workId:spec.workId,threadId:THREAD_ID}});
    store.put('backgroundWork',spec.workId,THREAD_ID,work);
    store.put('humanStep',spec.requestId,THREAD_ID,step);
   }
   return {fixture:'installed-m10-human-handoff',works:2,humanSteps:2};
  });
 }finally{store.close();}
 return {profilePath,threadId:THREAD_ID,answerWorkId:ANSWER_WORK,declineWorkId:DECLINE_WORK,answerRequestId:ANSWER_REQUEST,declineRequestId:DECLINE_REQUEST};
}

async function openBackgroundDrawer(page:Page){
 await page.getByRole('button',{name:new RegExp(THREAD_TITLE)}).first().click({timeout:30000});
 await page.getByRole('button',{name:'Area actions',exact:true}).first().click({timeout:30000});
 await page.getByRole('menuitem',{name:'Editor: Background work',exact:true}).click({timeout:30000});
 const surface=page.locator('.background-work');await expect(surface).toBeVisible({timeout:30000});return surface;
}
const card=(page:Page,workId:string)=>page.locator(`.background-card[data-work-id="${workId}"]`);
async function screenshot(page:Page,directory:string,name:string){
 const path=join(directory,name);await page.screenshot({path});const bytes=await readFile(path);
 return {file:name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
}
async function backgroundSnapshot(page:Page){
 return page.evaluate(async()=>{const response=await fetch('/api/background',{credentials:'same-origin',cache:'no-store'});if(!response.ok)throw Error('Background read failed');return response.json();});
}

type WindowsImeAction={type:'layout'}|{type:'hotkey';keys:string[]}|{type:'key';key:string}|{type:'text';text:string}|{type:'sleep';seconds:number};
function windowsIme(pid:number,actions:WindowsImeAction[]){
 const output=execFileSync('python',[resolve('scripts/windows-ime-input.py'),String(pid),JSON.stringify(actions)],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000});
 return JSON.parse(output) as {initialLayout:string;finalLayout:string;actions:{type:string;layout:string}[]};
}
const japaneseLayout=(value:string)=>(Number.parseInt(value,16)&0xffff)===0x411;
async function resetImeEvents(answer:ReturnType<Page['locator']>){
 await answer.evaluate(()=>{
  const target=window as unknown as {__m10ImeEvents?:{type:string;data?:string;key?:string;isComposing?:boolean}[]};
  if(target.__m10ImeEvents)target.__m10ImeEvents.length=0;else target.__m10ImeEvents=[];
 });
}
async function recordImeEvents(answer:ReturnType<Page['locator']>){
 await answer.evaluate(element=>{
  const target=window as unknown as {__m10ImeEvents?:{type:string;data?:string;key?:string;isComposing?:boolean}[]};
  target.__m10ImeEvents=[];
  for(const type of ['compositionstart','compositionupdate','compositionend','keydown','keyup'])element.addEventListener(type,event=>{
   const keyboard=event as KeyboardEvent,composition=event as CompositionEvent;
   target.__m10ImeEvents!.push({type:event.type,data:composition.data,key:keyboard.key,isComposing:keyboard.isComposing});
  });
 });
}
async function imeEvents(answer:ReturnType<Page['locator']>){
 return answer.evaluate(()=>((window as unknown as {__m10ImeEvents?:{type:string;data?:string;key?:string;isComposing?:boolean}[]}).__m10ImeEvents??[]));
}
async function osImeAnswerSubmission(answer:ReturnType<Page['locator']>,pid:number|null,posts:string[]){
 if(!pid)throw Error('The owned installed process PID is required for operating-system IME verification.');
 const run=(actions:WindowsImeAction[])=>windowsIme(pid,actions);
 let layout=run([{type:'layout'}]);
 if(!japaneseLayout(layout.finalLayout))layout=run([{type:'hotkey',keys:['alt','shift']},{type:'layout'}]);
 if(!japaneseLayout(layout.finalLayout))throw Error('Microsoft Japanese IME input language did not become active in the owned installed window: '+layout.finalLayout);
 await recordImeEvents(answer);
 const probe=async()=>{
  await answer.fill('');await answer.click();
  await run([{type:'text',text:'n'},{type:'sleep',seconds:.5}]);
  return (await imeEvents(answer)).some(event=>event.type==='compositionstart');
 };
 if(!await probe()){
  await run([{type:'key',key:'escape'},{type:'sleep',seconds:.2},{type:'key',key:'escape'},{type:'sleep',seconds:.2},{type:'key',key:'escape'},{type:'sleep',seconds:.2}]);await answer.fill('');if(await answer.inputValue())throw Error('Unable to clear the operating-system IME probe composition.');
  await run([{type:'hotkey',keys:['alt','`']}]);
  if(!await probe())throw Error('Microsoft Japanese IME did not produce a real composition in the answer field.');
 }
 await run([{type:'key',key:'escape'},{type:'sleep',seconds:.2},{type:'key',key:'escape'},{type:'sleep',seconds:.2},{type:'key',key:'escape'},{type:'sleep',seconds:.2}]);await answer.fill('');if(await answer.inputValue())throw Error('Unable to clear the operating-system IME probe composition.');
 await resetImeEvents(answer);
 await answer.click();
 await run([{type:'text',text:'sakura'},{type:'sleep',seconds:.7}]);
 const composing=await imeEvents(answer);
 if(!composing.some(event=>event.type==='compositionstart')||composing.some(event=>event.type==='compositionend'))throw Error('Operating-system IME composition was not observed before Enter.');
 await run([{type:'key',key:'enter'},{type:'sleep',seconds:.7}]);
 if(posts.filter(type=>type==='background.human.respond').length!==0)throw Error('Operating-system IME composition Enter submitted a human response.');
 const committed=await answer.inputValue(),afterCommit=await imeEvents(answer);
 if(committed!=='さくら')throw Error('Operating-system IME committed unexpected text: '+JSON.stringify(committed));
 if(!afterCommit.some(event=>event.type==='compositionend'))throw Error('Operating-system IME compositionend was not observed.');
 await run([{type:'key',key:'enter'},{type:'sleep',seconds:.7}]);
 return {inputMethod:'Microsoft Japanese IME',inputLanguage:'ja-JP',romajiInput:'sakura',committedText:committed,compositionGuard:'PASS',explicitSubmission:'PASS',initialLayout:layout.initialLayout,finalLayout:layout.finalLayout,events:afterCommit.slice(0,24)};
}

async function runInstalledHumanScenario(page:Page,directory:string,iteration:number,pid:number|null){
 const posts:string[]=[];
 page.context().on('request',request=>{
  if(request.method()!=='POST'||!new URL(request.url()).pathname.endsWith('/api/commands'))return;
  try{const type=(request.postDataJSON() as {type?:unknown}|null)?.type;if(typeof type==='string')posts.push(type);}catch{/* assertions below use durable UI/API state */}
 });
 await openBackgroundDrawer(page);
 const answerCard=card(page,ANSWER_WORK),declineCard=page.locator(`.background-card[data-work-id="${DECLINE_WORK}"]`);
 await expect(answerCard).toBeVisible({timeout:30000});await expect(declineCard).toBeVisible({timeout:30000});
 if(iteration===1){
  await expect(answerCard).toContainText(ANSWER_REQUEST);await expect(answerCard).toContainText('revision 1');await expect(answerCard.locator('.background-state').first()).toHaveText('Waiting for you');
  const answer=answerCard.getByRole('textbox',{name:'Answer',exact:true});await answer.fill('han');await answer.focus();
  await answer.evaluate(element=>element.dispatchEvent(new CompositionEvent('compositionstart',{data:'han',bubbles:true})));
  await page.keyboard.press('Enter');await page.waitForTimeout(500);
  if(posts.filter(type=>type==='background.human.respond').length!==0)throw Error('Composition-active Enter submitted a human response.');
  await expect(answer).toHaveValue('han');
  await answer.evaluate(element=>element.dispatchEvent(new CompositionEvent('compositionend',{data:'',bubbles:true})));
  const osIme=await osImeAnswerSubmission(answer,pid,posts);
  await expect(answerCard.locator('.background-human')).toHaveCount(0,{timeout:30000});
  await expect.poll(()=>posts.filter(type=>type==='background.human.respond').length,{timeout:30000}).toBe(1);
  const afterAnswer=await backgroundSnapshot(page),answered=afterAnswer.humanSteps.find((step:{requestId:string})=>step.requestId===ANSWER_REQUEST);
  if(answered?.deliveryState!=='ANSWERED')throw Error('Installed answer was not durably accepted.');
  const decline=declineCard.getByRole('button',{name:'Decline response for Installed human decline handoff',exact:true});
  await expect(decline).toBeVisible({timeout:30000});
  await decline.click();
  await expect(declineCard.locator('.background-outcome')).toHaveText('Cancelled',{timeout:30000});
  if(posts.filter(type=>type==='background.human.decline').length!==1)throw Error('Installed decline command was not observed exactly once.');
  const shot=await screenshot(page,directory,'m10-human-iteration1.png');
  await page.getByRole('tab',{name:THREAD_TITLE,exact:true}).click();
  await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled({timeout:30000});
  return {kind:'m10-installed-human-handoff',status:'PASS',iteration,compositionGuard:'PASS',osIme,answerAccepted:'PASS',declineCancelled:'PASS',threadEditorRestored:'PASS',commands:posts.filter(type=>type.startsWith('background.human.')),screenshot:shot,limitation:'Renderer CompositionEvent contract plus real Microsoft Japanese IME input in the owned installed window; no third-party IME product automation is claimed.'};
 }
 await expect(answerCard.locator('.background-human')).toHaveCount(0,{timeout:30000});
 await expect(declineCard.locator('.background-outcome')).toHaveText('Cancelled',{timeout:30000});
 const persisted=await backgroundSnapshot(page);
 const answerStep=persisted.humanSteps.find((step:{requestId:string})=>step.requestId===ANSWER_REQUEST),declineStep=persisted.humanSteps.find((step:{requestId:string})=>step.requestId===DECLINE_REQUEST);
 if(answerStep?.deliveryState!=='ANSWERED'||declineStep?.deliveryState!=='DECLINED')throw Error('Human handoff state did not survive installed restart.');
 const shot=await screenshot(page,directory,'m10-human-iteration2.png');
 return {kind:'m10-installed-human-handoff',status:'PASS',iteration,restartPersistence:'PASS',answerState:answerStep.deliveryState,declineState:declineStep.deliveryState,screenshot:shot};
}

export async function runM10InstalledHumanHandoffVerification(input:{setup:string;unpacked:string}){
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('M10 installed human verification requires Windows x64.');
 if(!isAbsolute(input.setup)||!isAbsolute(input.unpacked))throw Error('Pass absolute installer and expected unpacked-directory paths.');
 const installedBuildBinding=await localBinding(input.setup,input.unpacked);
 const result=await verifyInstalledDesktop(input.setup,input.unpacked,{
  installedBuildBinding,
  integrationDisclosure:{scope:'The M10 installed human scenario uses a disposable seeded profile and no credentials, inference or production command execution. Host-owned background UI activation is explicit only in the isolated verification launch.',inference:'none',auth:'none'},
  scenarioEnvironment:{HARNESS_FLAG_JOBS_BACKGROUND_V1:'true'},
  prepareScenario:async directory=>({kind:'m10-installed-human-seed',...(await seedInstalledHumanProfile(directory))}),
  onVerifiedInstalledPage:async context=>{
   if(context.provenance.sourceSha!==installedBuildBinding.sourceSha)throw Error('M10 installed provenance mismatch.');
   return runInstalledHumanScenario(context.page,context.directory,context.iteration,context.pid);
  },
 });
 const evidence={version:1,createdAt:new Date().toISOString(),passed:result.receipt.passed===true,scope:'Installed Windows desktop human handoff renderer/IME-contract evidence: answer acceptance, decline cancellation and restart persistence in the exact owned installed application.',sourceSha:installedBuildBinding.sourceSha,installerSha256:installedBuildBinding.installerSha256,payloadSha256:installedBuildBinding.payloadSha256,installedVerificationDirectory:result.directory,limitations:['No production backend command execution or service-lifetime survival is claimed.','Renderer CompositionEvent coverage is supplemented by real Microsoft Japanese IME input; no third-party operating-system IME product automation is claimed.','No approval, supervisor, fork or external-intake gate is closed by this evidence.'],receipt:result.receipt};
 await writeFile(join(result.directory,'m10-installed-human-evidence.json'),JSON.stringify(evidence,null,2));
 return {evidence,verification:result};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const [setup,unpacked]=process.argv.slice(2);if(!setup||!unpacked)throw Error('Usage: tsx scripts/verify-m10-installed-human-handoff.ts <Setup.exe> <win-unpacked>');
 const result=await runM10InstalledHumanHandoffVerification({setup,unpacked});
 console.log(JSON.stringify({passed:result.evidence.passed,directory:result.evidence.installedVerificationDirectory}));
 if(!result.evidence.passed)process.exitCode=1;
}
