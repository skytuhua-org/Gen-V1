import {spawn} from 'node:child_process';
import {mkdir,writeFile,access,readFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {resolve,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {expect,type Page,type Locator} from '@playwright/test';
import {CAPABILITIES,validateSurface} from '../packages/ui-catalog/index.ts';
import type {HostCommand} from '../packages/contracts/index.ts';
import {DEFAULT_PREFERENCES,projectColorSchema} from '../packages/contracts/preferences.ts';
import {taskFixture,serveTaskFixture} from '../tests/e2e/task-interface-fixture.ts';
import {createSigningPdfFixture} from '../tests/e2e/document-preview-fixture.ts';
import {proceduralComparisonPng} from './expanded-review-host.ts';
import {openCaptureBrowser,recordWindow,captureTheme,installThemeAudit,type CaptureTheme} from './review-capture.ts';
import {graphData,graphSpec,type PRPhase} from './review-pr.ts';
import {taskDesignScenes,TASK_DESIGN_SELECTORS,TASK_DESIGN_PROVENANCE,type TaskDesignScene} from './task-design-scenes.ts';

const argument=(name:string)=>{const index=process.argv.indexOf(name);return index<0?undefined:process.argv[index+1];};
const themeArgument=argument('--theme');
const requestedTheme=captureTheme(themeArgument),customAccent=argument('--custom-accent');
if(process.argv.includes('--custom-accent')&&!projectColorSchema.safeParse(customAccent).success)throw new Error('Use a six-digit hex color for --custom-accent.');
const cursorMode:'synthetic'|'none'=process.argv.includes('--no-cursor')?'none':'synthetic';
const appUrlArgument=argument('--app-url'),fixtureFile=argument('--fixtures'),browserExecutable=argument('--browser');
const revision=argument('--revision')??null;
const motion=argument('--motion')??'full';
if(!['full','reduced','off'].includes(motion))throw new Error('Use --motion full, reduced, or off.');
if(revision!==null&&!/^[0-9a-f]{40}$/i.test(revision))throw new Error('Use a full Git commit SHA for --revision.');
const appUrl=new URL(appUrlArgument??'http://127.0.0.1:5465/');
if(!['http:','https:'].includes(appUrl.protocol)||!['127.0.0.1','localhost','[::1]'].includes(appUrl.hostname)||appUrl.username||appUrl.password||appUrl.search||appUrl.hash)throw new Error('Use a loopback HTTP app URL without authentication, query, or fragment.');
const viewportArgument=argument('--viewport')??'1920x1080',viewportMatch=/^(\d{3,4})x(\d{3,4})$/.exec(viewportArgument);
const viewport={width:Number(viewportMatch?.[1]),height:Number(viewportMatch?.[2])};
if(!viewportMatch||viewport.width<320||viewport.width>1920||viewport.height<480||viewport.height>1080||viewport.width%2||viewport.height%2)throw new Error('Use an even WIDTHxHEIGHT from 320×480 to 1920×1080.');
const commandHelp='pnpm exec tsx scripts/record-task-design.ts --output <fresh-directory> [--app-url http://127.0.0.1:PORT] [--revision SHA] [--custom-accent HEX] [--viewport WIDTHxHEIGHT] [--motion full|reduced|off] [--browser PATH] [--fixtures FILE] [--stills-only] [--scenes id,id] [--variants light,dark,narrow,recording] [--no-cursor] [--continue-on-error]';
const captureOptions={appUrl:appUrl.href,revision,viewport,motion,cursorMode,customAccent};
const SYNTHETIC_CREDENTIAL='SYNTHETIC_RECORDING_TOKEN_NOT_A_SECRET';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const authored=taskDesignScenes(),authoredIds=new Set(authored.map(scene=>scene.id));
const scenes:TaskDesignScene[]=fixtureFile?JSON.parse(await readFile(fixtureFile,'utf8')) as TaskDesignScene[]:authored;
const advertised=CAPABILITIES.map(item=>item.name).sort();
if(!Array.isArray(scenes)||scenes.length!==authoredIds.size||new Set(scenes.map(scene=>scene.id)).size!==authoredIds.size||scenes.some(scene=>!authoredIds.has(scene.id)))throw new Error('The fixture file must contain one definition for each authored scene.');
const componentNames=(scene:TaskDesignScene)=>[...new Set(Object.values(scene.spec.elements).map(node=>node.type))].sort();
function recordedSelector(scene:TaskDesignScene,component:string){
 const selector=TASK_DESIGN_SELECTORS[component];
 return scene.id==='image-work'&&component==='Disclosure'
  ?`${selector},.image-workbench-tools[aria-label="Image workspace"] button[data-original-inspection][aria-pressed]`
  :selector;
}
for(const scene of scenes)validateSurface(scene.spec);
const missing=advertised.filter(name=>!scenes.some(scene=>componentNames(scene).includes(name)));
if(missing.length)throw new Error('Recording scenes omit advertised components: '+missing.join(', '));
for(const name of advertised)if(!TASK_DESIGN_SELECTORS[name])throw new Error('No visible selector for '+name);
if(process.argv.includes('--list')||process.argv.includes('--dry-run')){
 console.log(JSON.stringify({provenance:TASK_DESIGN_PROVENANCE,capture:captureOptions,advertised,missing,scenes:scenes.map(scene=>({id:scene.id,title:scene.title,components:componentNames(scene)})),command:commandHelp},null,2));
}else await record();

type FixtureHost=Awaited<ReturnType<typeof serveTaskFixture>>;
type Fixture=Awaited<ReturnType<typeof installFixture>>;
type Chapter={title:string;startSeconds:number;frame:string;visibleComponents:string[]};
type Observation={component:string;scene:string;variant:string;chapter:string;frame:string;selector:string;interaction?:string};
type ActionMark={label:string;startSeconds:number;endSeconds:number;primary:true;bounds:{x:number;y:number;width:number;height:number}};
type SceneResult={scene:string;title:string;variant:string;theme:CaptureTheme;themeAudit?:unknown;motion:string;viewport:{width:number;height:number};fixture:true;fixtureHash:string;specHash:string;caption:string;video?:string;chapters:Chapter[];actions:ActionMark[];observations:Observation[];probe?:unknown;commands?:{type:string;actionId?:unknown}[];failed?:string};
type Context={page:Page;host:Fixture;scene:TaskDesignScene;stills:boolean;chapter:(title:string)=>Promise<void>;hold:(ms?:number)=>Promise<void>;click:(locator:Locator,label?:string)=>Promise<void>;mark:(label:string,locator:Locator,perform:()=>Promise<unknown>)=>Promise<void>;check:(component:string,description:string)=>void};
function recordWait(stills:boolean,ms=700){return delay(stills?Math.min(140,ms):ms);}

async function startVite(){
 try{await fetch('http://127.0.0.1:5465',{signal:AbortSignal.timeout(500)});throw new Error('Port5465 is already in use; no existing server will be adopted.');}catch(error){if(error instanceof Error&&error.message.startsWith('Port5465'))throw error;}
 const root=resolve(import.meta.dirname,'..'),child=spawn(process.execPath,[join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port','5465','--strictPort'],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
 let output='',failure:Error|undefined;child.stdout?.on('data',bytes=>{output=(output+String(bytes)).slice(-12000);});child.stderr?.on('data',bytes=>{output=(output+String(bytes)).slice(-12000);});child.on('error',error=>{failure=error;});
 const stop=()=>new Promise<void>(done=>{if(child.exitCode!==null){done();return;}const timer=setTimeout(()=>{child.kill('SIGKILL');done();},4000);child.once('exit',()=>{clearTimeout(timer);done();});child.kill('SIGTERM');});
 try{for(let attempt=0;attempt<80;attempt++){if(failure)throw failure;if(child.exitCode!==null)throw new Error('Owned Vite5465 exited: '+output);if(output.includes('http://127.0.0.1:5465'))try{const response=await fetch('http://127.0.0.1:5465',{signal:AbortSignal.timeout(500)});if(response.ok)return {child,stop};}catch{}await delay(150);}throw new Error('Owned Vite5465 did not become ready: '+output);}catch(error){await stop();throw error;}
}

async function installFixture(page:Page,scene:TaskDesignScene,theme:'light'|'dark',stills:boolean){
 // tsx preserves function names inside serialized fixture callbacks. Supply its
 // naming helper to this intercepted test page; no application code uses it.
 await page.addInitScript({content:'globalThis.__name = (target, name) => Object.defineProperty(target, "name", {value: name, configurable: true});'});
 const snapshot=taskFixture(structuredClone(scene.spec),structuredClone(scene.inputs),structuredClone(scene.values??{}));
 snapshot.settings.theme=theme;snapshot.artifacts[0].title=scene.title;snapshot.artifacts[0].purpose='Synthetic renderer review';snapshot.messages[0].content=scene.request;snapshot.messages[0].role='user';snapshot.threads[0].title=scene.threadTitle??'Task review';snapshot.threads[0].projectName='Task-specific interface review';
 snapshot.settings.preferences={...DEFAULT_PREFERENCES,...snapshot.settings.preferences,motion:motion==='off'?'off':'system',...(customAccent?{customAccent}:{})};
 const referencedResources=new Set(Object.values(scene.spec.elements).flatMap(node=>
  ['resourceId','beforeResourceId','afterResourceId'].flatMap(key=>typeof node.props[key]==='string'?[node.props[key]]:[])));
 const assets=new Map<string,{bytes:Uint8Array;type:string}>();
 if(referencedResources.has('before-image'))assets.set('before-image',{bytes:proceduralComparisonPng(false),type:'image/png'});
 if(referencedResources.has('after-image'))assets.set('after-image',{bytes:proceduralComparisonPng(true),type:'image/png'});
 if(referencedResources.has('agreement'))assets.set('agreement',{bytes:await createSigningPdfFixture({pages:2}),type:'application/pdf'});
 const grant=(id:string)=>({id,threadId:'task-thread',kind:'attachment' as const,path:`C:/synthetic-recording/${id}`,label:id==='agreement'?'agreement.pdf':id+'.png',writable:false,createdAt:new Date().toISOString()});
 snapshot.resources=[...assets.keys()].map(grant);
 const actionIds=new Set(Object.values(scene.spec.elements).flatMap(node=>['actionId','onOpenActionId','feedbackActionId'].flatMap(key=>typeof node.props[key]==='string'?[String(node.props[key])]:[])));
 for(const id of [...actionIds,'resolve','merge','answer','ask'])snapshot.artifacts[0].actions[id]={kind:'agent'};
 let host!:FixtureHost;
 let acknowledgeProposal:(()=>void)|undefined;
 let acknowledgePrPhase:(()=>void)|undefined;
 const holdPrPhase=()=>new Promise<void>(resolve=>{expect(acknowledgePrPhase).toBeUndefined();acknowledgePrPhase=resolve;});
 const publish=async()=>{snapshot.artifacts[0].updatedAt=new Date().toISOString();await host.publish();};
 const phase=async(value:PRPhase,completed=0)=>{host.setInput('graph',graphData(value,completed));snapshot.artifacts[0].spec=graphSpec('vertical',value);snapshot.artifacts[0].revision++;await publish();};
 host=await serveTaskFixture(page,snapshot,async command=>{
  const actionId=command.payload.actionId;
  if(scene.id.startsWith('pr-')&&actionId==='resolve'){
   await phase('resolving');await delay(1100);
   const recorded=holdPrPhase();
   await phase('resolving',8);await recorded;
   await phase('resolving',42);await delay(600);await phase('ready');
  }else if(scene.id.startsWith('pr-')&&actionId==='merge'){
   const recorded=holdPrPhase();
   await phase('merging');await recorded;await phase('merged');
  }
  else if((scene.id==='time-offered'&&actionId==='propose')||
   (scene.id==='work-objects'&&['proposeMove','inspectNode','inspectSpan'].includes(String(actionId)))){
   expect(acknowledgeProposal).toBeUndefined();
   await new Promise<void>(resolve=>{acknowledgeProposal=resolve;});
  }
  else if((scene.id==='records'&&actionId==='submitRecords')||
   (scene.id==='review-patch'&&actionId==='sendReview')||
   (scene.id==='time-visits'&&actionId==='propose')||
   (scene.id==='image-work'&&actionId==='prepareExport')||
   (scene.id==='measurements'&&actionId==='choose')||
   (scene.id==='log-incident'&&actionId==='investigateEvent')){await recordWait(stills,480);}
  else if(scene.id==='questions'&&actionId==='answer'){
   host.setInput('retry',{status:'pending'});await publish();await recordWait(stills,600);
   host.setInput('retry',{status:'ready',answer:'Reuse the same idempotency key when retrying the same order. Inspect the recorded result before starting a different order.',followupsPending:true});await publish();await recordWait(stills,500);
   snapshot.artifacts[0].spec!.elements.followup={type:'Disclosure',props:{title:'When should the key change?',stateKey:'keyOpen',text:'Use a new key for a different order, not for another delivery attempt of the same order.'}};snapshot.artifacts[0].spec!.elements.retry.children!.push('followup');snapshot.artifacts[0].revision++;host.setInput('retry',{status:'ready',answer:'Reuse the same idempotency key when retrying the same order. Inspect the recorded result before starting a different order.',followupsPending:false});await publish();
  }else if(scene.id==='questions'&&actionId==='ask'){
   const question=String((command.payload.payload as Record<string,unknown>)?.question??'');
   if(question.trim()){snapshot.artifacts[0].spec!.elements.newQuestion={type:'Disclosure',props:{title:question,stateKey:'newQuestionOpen',defaultOpen:true,text:'Inspect the response and existing order using the same key before submitting a different order.'}};snapshot.artifacts[0].spec!.elements.questions.children!.splice(-1,0,'newQuestion');snapshot.artifacts[0].revision++;await publish();}
  }
  return {accepted:true,fixture:true};
 });
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await page.route('**/api/resources/*/content*',async route=>{const id=decodeURIComponent(new URL(route.request().url()).pathname.split('/')[3]??''),asset=assets.get(id);await route.fulfill(asset?{contentType:asset.type,body:Buffer.from(asset.bytes)}:{status:404});});
 await page.route('**/api/commands',async route=>{const command=route.request().postDataJSON() as HostCommand;if(command.type==='message.send'&&scene.id==='questions'){
  await route.fallback();const question=String(command.payload.content??'').trim();if(!question)return;
  snapshot.artifacts[0].spec!.elements.newQuestion={type:'Disclosure',props:{title:question,stateKey:'newQuestionOpen',defaultOpen:true,text:'Inspect the response and existing order using the same key before submitting a different order.'}};
  snapshot.artifacts[0].spec!.elements.questions.children!.push('newQuestion');snapshot.artifacts[0].revision++;await publish();return;
 }if(command.type!=='resource.upload')return route.fallback();const bytes=Buffer.from(String(command.payload.base64),'base64'),id='recorded-mark-'+randomUUID(),resource=grant(id);assets.set(id,{bytes,type:'image/png'});snapshot.resources.push(resource);snapshot.seq++;await route.fulfill({json:{commandId:command.id,seq:snapshot.seq,result:resource}});});
 let tokenPresent=false,version=0,acknowledgeCredential:(()=>void)|undefined;
 const credentialWrites:{method:string;version:number}[]=[];
 if(scene.id==='private-entry')await page.route('**/api/artifacts/task-surface/credentials/projectApiToken*',async route=>{
  const method=route.request().method();
  if(method!=='GET'){
   const body=route.request().postDataJSON();
   expect([body.threadId,body.artifactRevision,body.version]).toEqual(['task-thread',1,version]);
   expect(method).toBe(tokenPresent?'DELETE':'PUT');
   expect(method==='PUT'?body.token===SYNTHETIC_CREDENTIAL:!Object.hasOwn(body,'token')).toBe(true);
   expect(acknowledgeCredential).toBeUndefined();
   credentialWrites.push({method,version});
   await new Promise<void>(resolve=>{acknowledgeCredential=resolve;});
   tokenPresent=method==='PUT';
   version++;
  }
  await route.fulfill({json:{present:tokenPresent,version,expiresAt:tokenPresent?Date.now()+3600000:null}});
 });
 const initialArtifact=snapshot.artifacts[0];
 if(!stills)snapshot.artifacts=[];
 return {...host,credentialWrites,acknowledgeProposal:()=>{
  const acknowledge=acknowledgeProposal;
  if(!acknowledge)throw new Error('The synthetic proposal has not arrived');
  acknowledgeProposal=undefined;
  acknowledge();
 },acknowledgePrPhase:()=>{
  const acknowledge=acknowledgePrPhase;
  if(!acknowledge)throw new Error('The synthetic PR phase has not arrived');
  acknowledgePrPhase=undefined;
  acknowledge();
 },acknowledgeCredential:()=>{
  const acknowledge=acknowledgeCredential;
  if(!acknowledge)throw new Error('The synthetic credential write has not arrived');
  acknowledgeCredential=undefined;
  acknowledge();
 },publishInitial:async()=>{if(!snapshot.artifacts.length){snapshot.artifacts.push(initialArtifact);await host.publish();}}};
}

async function record(){
 const stills=process.argv.includes('--stills-only'),wanted=argument('--scenes')?.split(','),selected=wanted?scenes.filter(scene=>wanted.includes(scene.id)):scenes;
 if(!selected.length||wanted?.some(id=>!selected.some(scene=>scene.id===id)))throw new Error('Use --list to choose valid scene IDs.');
 const variants=stills?(argument('--variants')??'light,dark,narrow').split(','):['recording'];if(variants.some(value=>!['light','dark','narrow','recording'].includes(value)))throw new Error('Variants: light,dark,narrow,recording');
 const output=resolve(argument('--output')??`docs/evidence/task-specific-ui-${new Date().toISOString().replace(/[:.]/g,'-')}`);await mkdir(output,{recursive:true});
 try{await access(join(output,'manifest.json'));throw new Error('Choose a fresh output directory; prior evidence will not be overwritten.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 const manifest={provenance:TASK_DESIGN_PROVENANCE,capture:captureOptions,cursorMode,renderer:appUrlArgument?'Provided loopback app bundle; HTTP/SSE protocol is intercepted by explicit fixtures.':'Actual Vite source renderer on an exclusively owned loopback server; HTTP/SSE protocol is intercepted by explicit fixtures.',mode:stills?'stills':'video',createdAt:new Date().toISOString(),advertised,sourceCompositionPairs:[['time-offered','time-visits'],['review-copy','review-patch'],['investigation-failure','investigation-latency']].filter(pair=>pair.every(id=>selected.some(scene=>scene.id===id))),captures:[] as SceneResult[],coverage:[] as Observation[],missing:advertised.slice()};
 const save=async()=>{manifest.coverage=manifest.captures.flatMap(result=>result.observations);manifest.missing=advertised.filter(name=>!manifest.coverage.some(row=>row.component===name));await writeFile(join(output,'manifest.json'),JSON.stringify(manifest,null,2));};
 const owned=appUrlArgument?undefined:await startVite();let browser:Awaited<ReturnType<typeof openCaptureBrowser>>|undefined;
 try{
  browser=await openCaptureBrowser(browserExecutable);await browser.context.close();
  for(const scene of selected)for(const variant of variants){
   const theme=variant==='dark'?'dark':variant==='light'?'light':themeArgument?requestedTheme:scene.theme??requestedTheme;
   const sceneViewport=variant==='narrow'?{width:390,height:844}:viewport;
   const context=await browser.browser.newContext({viewport:sceneViewport,deviceScaleFactor:1,colorScheme:theme,reducedMotion:motion==='reduced'?'reduce':'no-preference'}),page=await context.newPage();const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
   const audit=await installThemeAudit(page,theme);
   const result:SceneResult={scene:scene.id,title:scene.title,variant,theme,motion,viewport:sceneViewport,fixture:true,fixtureHash:hash([scene.request,scene.inputs,scene.values??{}]),specHash:hash(scene.spec),caption:scene.caption??TASK_DESIGN_PROVENANCE,chapters:[],actions:[],observations:[]};manifest.captures.push(result);
   let stop:undefined|(()=>Promise<Record<string,unknown>>);let started=performance.now();const base=scene.id+'-'+variant,observed=new Set<string>(),interactions=new Map<string,string>();
   try{
    const host=await installFixture(page,scene,theme,stills);await page.goto(appUrl.href);await expect(page.locator('textarea[aria-label="Message"]')).toBeVisible({timeout:30000});await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
    await expect(page.locator('html')).toHaveAttribute('data-motion',motion==='off'?'off':'system');
    if(customAccent)await expect(page.locator('html')).toHaveCSS('--project-accent',customAccent);
    audit.reset();
    const effectiveMotion=await page.evaluate(()=>document.documentElement.dataset.motion==='off'?'off':matchMedia('(prefers-reduced-motion: reduce)').matches?'reduced':'full');
    expect(effectiveMotion,'The browser uses the requested motion policy').toBe(motion);
    if(stills){audit.reset();}else{result.video=base+'.mp4';stop=await recordWindow(browser.server,page,join(output,result.video),{cursor:cursorMode});started=performance.now();await delay(900);await host.publishInitial();}
    await expect(page.locator('.artifact')).toBeVisible();if(stills)audit.reset();await audit.assert();
    if(scene.id==='document')await expect(page.locator('.document-preview')).toHaveAttribute('data-preview-state','ready',{timeout:25000});
    if(scene.id==='image-work')await expect(page.locator('.image-compare-stage')).toHaveAttribute('data-ready','true');
    const chapter=async(title:string)=>{
     await delay(stills?650:500);
     // QA stills inspect settled frames; video audits remain continuous through
     // navigation, including all transient root-theme changes.
     if(stills)audit.reset();await audit.assert();const visible:string[]=[];
     for(const component of componentNames(scene)){
      const locator=page.locator('.artifact').locator(recordedSelector(scene,component)).filter({visible:true}).first();
      if(await locator.count()&&await locator.isVisible()&&await locator.evaluate(node=>{const r=node.getBoundingClientRect();return r.bottom>70&&r.top<innerHeight-90&&r.right>0&&r.left<innerWidth;})){visible.push(component);observed.add(component);}
     }
     const frame=`${base}-chapter-${result.chapters.length+1}.png`;await page.screenshot({path:join(output,frame)});const chapterEntry={title,startSeconds:(performance.now()-started)/1000,frame,visibleComponents:visible};result.chapters.push(chapterEntry);
     for(const component of visible)result.observations.push({component,scene:scene.id,variant,chapter:title,frame,selector:recordedSelector(scene,component),...(interactions.has(component)?{interaction:interactions.get(component)}:{})});
    };
    const hold=(ms=700)=>recordWait(stills,ms);
    const mark:Context['mark']=async(label,locator,perform)=>{
     await locator.scrollIntoViewIfNeeded();
     const bounds=await locator.evaluate(element=>{
      const rect=(element.closest('.artifact')??element).getBoundingClientRect();
      return {x:rect.x,y:rect.y,width:rect.width,height:rect.height};
     });
     const startSeconds=(performance.now()-started)/1000;
     await perform();await hold();
     result.actions.push({label,startSeconds,endSeconds:(performance.now()-started)/1000,primary:true,bounds});
    };
    const click:Context['click']=async(locator,label)=>{
     await locator.scrollIntoViewIfNeeded();const bounds=await locator.boundingBox();if(!bounds)throw new Error('Control has no geometry');
     await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2,{steps:stills?1:14});await hold(180);
     if(label)await mark(label,locator,()=>locator.click());else{await locator.click();await hold();}
    };
    const ctx:Context={page,host,scene,stills,chapter,hold,click,mark,check:(component,description)=>interactions.set(component,description)};
    await hold(1100);await chapter('Opening · '+scene.title);await actions(ctx);
    for(const component of componentNames(scene))if(!observed.has(component)){
     const locator=page.locator('.artifact').locator(recordedSelector(scene,component)).filter({visible:true}).first();await expect(locator,`Visible ${component} in ${scene.id}`).toBeVisible();await locator.scrollIntoViewIfNeeded();await expect(locator).toBeInViewport({ratio:.01});await chapter('Inspect '+component);
    }
    expect(errors,'Browser errors in '+scene.id).toEqual([]);expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),'No page-wide overflow').toBe(false);
    expect(result.actions.length,'Each scene has at least one timed task interaction').toBeGreaterThan(0);
    const omitted=componentNames(scene).filter(component=>!observed.has(component));expect(omitted,'Unobserved scene components').toEqual([]);
    await chapter('Settled · same artifact and saved choices');await hold(1200);result.commands=host.commands.map(command=>({type:command.type,...(command.type==='action.submit'?{actionId:command.payload.actionId}:{})}));
    await audit.assert();result.themeAudit=audit.records();if(stop){result.probe=await stop();stop=undefined;}console.log('CAPTURED '+base+' ('+observed.size+' visible component types)');
   }catch(error){result.failed=String(error);if(stop){result.probe=await stop().catch(cause=>({error:String(cause)}));stop=undefined;}await page.screenshot({path:join(output,base+'-failed.png')}).catch(()=>{});if(!process.argv.includes('--continue-on-error'))throw error;console.error('CAPTURE FAILED '+base+' '+result.failed);}
   finally{try{await context.close();}finally{await save();}}
  }
  await writeFile(join(output,'index.html'),reviewIndex(manifest));await writeFile(join(output,'README.md'),`# Task-specific interface review\n\n${TASK_DESIGN_PROVENANCE}\n\nOpen index.html for chaptered recordings or captures. manifest.json records per-component visible selector evidence, state interactions, cursor mode and failures. Cursor mode is ${cursorMode}; pass --no-cursor to omit the synthetic cursor overlay in a fresh recording context. No fixture is claimed as genuine generation, approved execution or production-host acceptance.\n\nCommand: pnpm exec tsx scripts/record-task-design.ts --output <fresh-directory>${stills?' --stills-only':''}${cursorMode==='none'?' --no-cursor':''}\n`);console.log('REVIEW_OUTPUT '+output);
  expect(manifest.captures.filter(result=>result.failed).map(result=>result.scene),'Every requested scene records').toEqual([]);
  if(!wanted)expect(manifest.missing,'Every advertised component has visible chapter evidence').toEqual([]);
 }finally{try{await browser?.browser.close();}finally{try{await browser?.server.close();}finally{await owned?.stop();await save();}}}
}

async function actions(c:Context){
 const {page,host,scene,chapter,hold,click,mark,check}=c;const button=(name:string)=>page.getByRole('button',{name,exact:true}),tab=(name:string)=>page.getByRole('tab',{name,exact:true});
 const recordedAction=async(locator:Locator,label?:string)=>{const count=host.commands.filter(command=>command.type==='action.submit').length;await click(locator,label);await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(count+1);};
 if(scene.id==='time-offered'){
  const schedule=page.getByRole('region',{name:'Design review',exact:true});
  const option=(name:string)=>schedule.getByRole('option',{name,exact:true});
  const initial=option('Design review'),tentative=option('Afternoon review'),working=option('Working session');
  const action=schedule.getByRole('button',{name:'Propose time',exact:true});
  await expect(option('Team review')).toBeDisabled();
  await mark('Inspect the tentative window with the keyboard',initial,()=>initial.press('End'));
  await expect(tentative).toBeFocused();
  await expect(schedule.getByText('Confirm with the reviewer.',{exact:true})).toBeVisible();
  await chapter('Tentative window and its supplied note');
  await mark('Choose the 90-minute working session',tentative,()=>tentative.press('ArrowUp'));
  await expect(working).toBeFocused();
  await expect(working).toHaveAttribute('aria-selected','true');
  await expect.poll(()=>host.snapshot.userStates[0].values.chosenTime).toMatchObject({selectedId:'long',visibleDate:'2026-11-03'});
  check('SchedulePicker','The supplied time zone, exact range and duration stay attached to the chosen window.');
  await chapter('Selected working session');
  await mark('Propose the selected interval with the keyboard',action,async()=>{
   await action.press('Enter');
   await expect(schedule.getByRole('button',{name:'Sending…',exact:true})).toBeVisible();
   await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
   await chapter('Waiting for the proposal acknowledgment');
   host.acknowledgeProposal();
   await expect(schedule.getByText('Time proposed',{exact:true}).first()).toBeVisible();
  });
  const submissions=host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
  expect(submissions).toEqual([{actionId:'propose',payload:{slotId:'long',start:'2026-11-03T11:30:00-08:00',end:'2026-11-03T13:00:00-08:00',timeZone:'America/Los_Angeles'}}]);
  await chapter('The source acknowledges the time proposal');
 }else if(scene.id.startsWith('time-')){
  const visit=scene.id==='time-visits';
  if(visit){
   const venue=button('Select Fern & Fig');
   await click(venue,'Choose the venue');await expect(venue).toHaveAttribute('aria-pressed','true');
   const map=page.locator('.task-map'),style=await map.getAttribute('data-map-theme')==='paper'?'Night':'Paper';
   await click(button(style),'Change the map style');await expect(map).toHaveAttribute('data-map-theme',style.toLowerCase());
   await expect(venue).toHaveAttribute('aria-pressed','true');
   check('MapView','Map selection persists through a local theme change.');await chapter('Visit location and local theme');
  }
  const interval=page.getByRole('option',{name:'Working session',exact:true});await click(interval,'Select the supplied interval');await expect(interval).toHaveAttribute('aria-selected','true');await expect.poll(()=>host.snapshot.userStates[0].values.chosenTime).toMatchObject({selectedId:'long'});check('SchedulePicker','A 90-minute source interval is selected and retained on reload.');await chapter('Select the actual interval');await page.reload();await expect(interval).toHaveAttribute('aria-selected','true');await recordedAction(button(visit?'Propose visit':'Propose time'),'Submit the local proposal');
  if(visit){
   await expect(page.locator('.schedule-picker')).toContainText('Visit proposed');
   const submissions=host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
   expect(submissions).toEqual([{actionId:'propose',payload:{slotId:'long',start:'2026-11-03T11:30:00-08:00',end:'2026-11-03T13:00:00-08:00',timeZone:'America/Los_Angeles',pointId:'fern'}}]);
  }
  await chapter(visit?'Visit proposal and acknowledgment':'A time proposal · no calendar booking');
 }else if(scene.id==='place-comparison'){
  await click(button('Select The Boathouse'));
  await expect(page.getByRole('radio',{name:/^The Boathouse/})).toHaveAttribute('aria-checked','true');
  await chapter('Focus the same place on the map and in the comparison');
  await click(page.getByRole('radio',{name:/^Lumen Coffee/}),'Select a different place from the table');
  await expect(button('Select Lumen Coffee')).toHaveAttribute('aria-pressed','true');
  check('MapView','Marker and comparison selections use the same verified source identity.');
  check('Comparison','Comparison selection updates the map without losing the supplied facts.');
  await recordedAction(button('Propose place'),'Propose the selected place');
  await chapter('Submit a local proposal for the selected place');
 }else if(scene.id==='log-incident'){
  await click(page.getByRole('option',{name:'error: Quantity assertion failed',exact:true}),'Inspect the correlated failure');
  const evidence=page.getByRole('region',{name:'Selected event evidence',exact:true});
  const related=page.getByRole('region',{name:'Correlated events',exact:true});
  const relatedToggle=page.getByRole('button',{name:'Correlated events',exact:true});
  await expect(evidence).toContainText('checkout-17');
  check('LogExplorer','The exact supplied failure and its known correlation remain inspectable.');
  await chapter('Selected failure and its raw assertion');
  if(await relatedToggle.count())await click(relatedToggle,'Inspect the exact correlated events');
  else await mark('Inspect the exact correlated events',related,()=>related.scrollIntoViewIfNeeded());
  await expect(related).toContainText('Checkout request accepted');
  await expect(related).not.toContainText('Imported diagnostic note');
  const search=page.getByRole('searchbox',{name:'Search logs',exact:true});
  await mark('Filter the timeline while keeping the evidence',search,()=>search.fill('quantity'));
  await expect(page.getByRole('listbox',{name:'Log events',exact:true}).getByRole('option')).toHaveCount(1);
  await expect(related).toContainText('Checkout request accepted');
  await chapter('Filtered timeline and exact correlated events');
  await recordedAction(button('Investigate event'),'Request investigation for the supplied failure');
  const submitted=host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
  expect(submitted).toEqual([{actionId:'investigateEvent',payload:{eventId:'failure',correlationId:'checkout-17'}}]);
  await chapter('After requesting investigation');
  if(await relatedToggle.count()){
   await click(relatedToggle,'Return to the selected failure');
   await expect(related).toBeHidden();
  }else await mark('Return to the selected failure',evidence,()=>evidence.scrollIntoViewIfNeeded());
  await chapter('Return to the selected failure');
 }else if(scene.id.startsWith('review-')){
  const comment='State which callers were checked.',accept=page.getByRole('radio',{name:'Accept',exact:true});
  await expect(page.getByText('Checkout totals now include item quantity. Existing callers keep the same total(items) signature.',{exact:true})).toBeVisible();
  await click(page.getByRole('radio',{name:'Request changes',exact:true}));
  await page.getByRole('textbox',{name:'Review comment',exact:true}).fill(comment);
  await click(button('Next item'),'Review the next supplied item');
  await click(accept);
  const review=Object.values(scene.spec.elements).find(node=>node.type==='ReviewQueue');
  const reviewState=String(review?.props.stateKey);
  await expect.poll(()=>host.snapshot.userStates[0].values[reviewState]).toMatchObject({selectedId:'empty',items:{signature:{decision:'revise',comment},empty:{decision:'approve'}}});
  check('ReviewQueue','Material decisions/comments retain stable item IDs and submit one exact review.');
  if(scene.id==='review-patch'){await click(button('Full supplied patch'));check('Diff','The separate supplied full patch remains available in source inspection.');}
  await chapter('Decisions attached to the supplied material');
  await recordedAction(button('Send review'),'Submit the item decisions');
  const submitted=host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
  expect(submitted).toEqual([{actionId:'sendReview',payload:{reviews:[{itemId:'signature',decision:'revise',comment},{itemId:'empty',decision:'approve',comment:''}]}}]);
  if(scene.id==='review-patch'){
   await expect(button('Review sent')).toBeVisible();
   await chapter('Review acknowledgment beside the source wording');
  }
  await page.reload();
  await expect(accept).toBeChecked({timeout:20000});
  await chapter('Review restored after reload');
 }else if(scene.id==='investigation-failure'){
  await expect(page.getByRole('region',{name:'Assertion comparison',exact:true})).toContainText('12');await click(tab('empty basket returns zero'));await click(tab('includes item quantity'),'Select the actual failure');check('Diagnostics','Passed and failed source checks select their own details; the assertion remains sourced.');await chapter('Assertion mismatch and related source');
  const supplied=structuredClone(scene.inputs.failures) as {items:Array<{status:string}>};supplied.items[2].status='passed';await mark('Receive the updated check status',page.locator('.artifact'),async()=>{host.setInput('failures',supplied);await host.publish();});await chapter('Supplied check result update · illustrative, no test execution');
 }else if(scene.id==='investigation-latency'){
  await click(tab('Response time'));await expect(page.getByRole('region',{name:'Selected statistic',exact:true})).toContainText('184');check('Stats','Metric selection changes the sourced measurement/trend.');await chapter('Measurement, without duplicated navigation values');
  await click(page.getByRole('treeitem',{name:'Parse document',exact:true}),'Select the failed span');check('TraceWaterfall','Selecting the actual failed span exposes its supplied duration.');await chapter('The relevant nested span');
  const suppliedLogs=page.getByRole('button',{name:/^(Other logs|Supplied logs)$/});if(await suppliedLogs.isVisible())await click(suppliedLogs,'Open the supplied log explorer');
  await click(page.getByRole('option',{name:'error: Quantity assertion failed',exact:true}),'Select the supplied checkout event');const details=page.locator('.log-selection');await expect(details).toContainText('checkout-17');await click(details.getByText('Event details',{exact:true}),'Inspect the checkout event details');check('LogExplorer','An event expands its own source details and correlation context.');await chapter('Inspect the separately supplied logs');
 }else if(scene.id==='software-release'){
  await click(tab('Changes'));await click(tab('tests/total.test.ts'));await expect(page.getByLabel('Selected patch',{exact:true})).toContainText('includes quantity');await click(tab('src/total.ts'));check('ChangeSet','File selection preserves the exact supplied hunk and rationale.');await chapter('Review the actual file and hunk');
  await click(tab('API contract'));await click(tab('GET /orders/{id}'));check('ApiExplorer','Endpoint and response selection inspect the contract without making a request.');await chapter('Method/path and request–response exchange');
  const response=page.getByRole('tab',{name:'Response 404',exact:true});if(await response.count()){await click(response);await chapter('Choose a supplied response example');}await click(tab('Check output'));await click(page.getByRole('group',{name:'Pipeline stages',exact:true}).getByRole('button',{name:'Build',exact:true}));check('Pipeline','The blocked stage links to its actual failed prerequisite.');await expect(button('Inspect Typecheck prerequisite')).toBeVisible();await chapter('Dependency and blocking cause');await click(button('Inspect Typecheck prerequisite'),'Inspect the actual blocking prerequisite');await expect(page.locator('.software-pipeline .software-detail')).toContainText('Type number');await chapter('Inspect the failed prerequisite');
 }else if(scene.id==='image-work'){
  const stage=page.locator('.image-compare-stage'),slider=page.getByRole('slider',{name:'Comparison position',exact:true});
  await slider.press('ArrowRight');const comparisonPosition=await slider.inputValue();
  await click(button('Side by side'),'Compare the supplied images side by side');
  await expect(button('Side by side')).toHaveAttribute('aria-pressed','true');
  const comparisonStage=await stage.elementHandle();
  check('ImageCompare','Pointer/keyboard comparison modes inspect two actual supplied images.');await chapter('Compare the supplied pixels');

  const workspace=page.getByRole('group',{name:'Image workspace',exact:true});
  const originalView=workspace.getByRole('button',{name:'Original image',exact:true});
  const hasOriginalView=await originalView.count()===1;
  const openOriginal=hasOriginalView?originalView:button('Original image');
  await click(openOriginal,'Inspect the granted original');
  const sourceImage=page.locator('img.surface-image').and(page.getByAltText('Original source image',{exact:true}));
  await expect(sourceImage).toBeVisible();
  if(hasOriginalView)await expect(stage).toBeHidden();else await expect(stage).toBeVisible();
  await sourceImage.scrollIntoViewIfNeeded();
  check('Image','Source inspection shows the full granted original.');await chapter('Inspect the granted original');

  const returnToComparison=hasOriginalView?workspace.getByRole('button',{name:'Compare supplied images',exact:true}):openOriginal;
  await click(returnToComparison,'Return to the same comparison');
  await expect(sourceImage).toBeHidden();await expect(stage).toBeVisible();
  expect(await stage.evaluate((node,original)=>node===original,comparisonStage)).toBe(true);
  await expect(button('Side by side')).toHaveAttribute('aria-pressed','true');
  await expect(stage.locator('..').locator('input[aria-label="Comparison position"]')).toHaveValue(comparisonPosition);
  await stage.scrollIntoViewIfNeeded();await chapter('Return to the same comparison');

  const width=page.getByRole('spinbutton',{name:'Width',exact:true});
  await mark('Stage the changed export width',width,()=>width.fill('1920'));
  check('ParameterControls','Source→draft proposal shows only changed parameters; source image remains unchanged.');
  await expect(stage).toBeVisible();await chapter('Source image beside precise adjustment proposal');
  await recordedAction(button('Review export proposal'),'Send the export proposal');
  const submitted=host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
  expect(submitted).toEqual([{actionId:'prepareExport',payload:{values:{quality:85,width:1920,format:'png',metadata:false}}}]);
  await chapter('After sending the export proposal');
  await click(button('Reset Width'));await expect(width).toBeFocused();await chapter('Reset the proposal and return to its source control');
  await click(button('Image feedback'));await expect(button('Add pin')).toBeEnabled();await click(button('Add pin'),'Place feedback on the supplied image');
  const pinNote='Keep more separation around the export controls.',pin=button('Pin 1');
  await page.getByRole('textbox',{name:'Pin feedback',exact:true}).fill(pinNote);
  await pin.press('Shift+ArrowRight');const pinId=await pin.getAttribute('data-pin-id');expect(pinId).toBeTruthy();
  check('ImageAnnotator','A normalized feedback pin and its comment remain attached to the supplied image.');
  await chapter('Feedback attached to the image');await recordedAction(button('Send image feedback'));
  const feedback=host.commands.filter(command=>command.type==='action.submit'&&command.payload.actionId==='sendFeedback');
  expect(feedback.map(command=>command.payload.payload)).toEqual([{resourceId:'after-image',annotations:[{id:pinId,x:.55,y:.5,text:pinNote}]}]);
 }else if(scene.id==='measurements'){
  const supportingMeasurements=page.locator('.everyday-measurements > :is(summary,button)');
  if(await supportingMeasurements.count())await click(supportingMeasurements,'Open the supplied measurements');
  const statistic=page.getByRole('region',{name:'Selected statistic',exact:true});
  await click(tab('Cost'),'Inspect the unknown cost');await expect(statistic).toContainText('Unavailable');await chapter('Cost is unavailable');
  await click(tab('Response time'),'Inspect the response time trend');await expect(statistic).toContainText('184');await chapter('Response time and source trend');
  await click(page.getByRole('radio',{name:/^Studio/}),'Choose Studio in the evidence table');
  await click(page.getByRole('checkbox',{name:/^(Differences only|Hide matching values)$/}));check('Comparison','Source criteria drive differences-only inspection and explicit selection.');await chapter('Compare actual differences');
  await recordedAction(button('Save preference'),'Acknowledge the selected preference');
  const submitted=host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
  expect(submitted).toEqual([{actionId:'choose',payload:{optionId:'studio',label:'Studio'}}]);
  await chapter('After saving the selected preference');
  if(await supportingMeasurements.count()){await click(supportingMeasurements,'Close the measurements');await expect(statistic).toBeHidden();await chapter('Return to the selected plan');}
 }else if(scene.id==='private-entry'){
  const entry=page.locator('.credential-entry'),field=entry.getByLabel('Project API token',{exact:true});
  const status=entry.locator('.credential-status');
  await expect(field).toBeEnabled();
  await expect(field).toHaveAttribute('type','password');
  await field.fill(SYNTHETIC_CREDENTIAL);
  await mark('Save the masked synthetic token with the keyboard',button('Save token'),async()=>{
   await button('Save token').press('Enter');
   await expect.poll(()=>host.credentialWrites.length).toBe(1);
   await expect(field).toHaveValue('');
   await expect(status).toHaveText(/^(Checking private token|Saving token)…$/);
   await chapter('Waiting for the save acknowledgment');
   host.acknowledgeCredential();
   await expect(status).toHaveText('Saved for this host session');
  });
  check('CredentialEntry','Only the scoped synthetic credential endpoint processes the masked entry and its removal.');
  await chapter('Host acknowledges the session token');
  await mark('Open replacement using the keyboard',button('Replace token'),()=>button('Replace token').press('Enter'));
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await chapter('Replacement is a separate empty field');
  await mark('Cancel replacement without writing',button('Cancel'),()=>button('Cancel').press('Enter'));
  await expect(status).toHaveText('Saved for this host session');
  await mark('Remove the saved synthetic token with the keyboard',button('Remove token'),async()=>{
   await button('Remove token').press('Enter');
   await expect.poll(()=>host.credentialWrites.length).toBe(2);
   await expect(status).toHaveText(/^(Checking private token|Removing token)…$/);
   await chapter('Waiting for the removal acknowledgment');
   host.acknowledgeCredential();
   await expect(status).toHaveText('No token saved');
  });
  await expect(field).toBeEnabled();
  await expect(field).toHaveValue('');
  expect(host.credentialWrites).toEqual([{method:'PUT',version:0},{method:'DELETE',version:1}]);
  expect(JSON.stringify([host.snapshot,host.commands])).not.toContain(SYNTHETIC_CREDENTIAL);
  expect(host.commands.filter(command=>command.type==='action.submit')).toEqual([]);
  await chapter('Host acknowledges removal and restores entry');
 }else if(scene.id==='document'){
  const documentCanvas=page.locator('.document-preview canvas');
  const originalCanvas=await documentCanvas.elementHandle();
  const rendered=page.locator('.document-preview');
  const originalFrame=await rendered.boundingBox();
  await click(page.getByRole('radio',{name:/Acme Studio LLC/}),'Choose the contractor');
  await click(button('Next step'),'Open the notices step beside the same PDF');
  await click(page.getByRole('radio',{name:/Personal/}),'Choose the personal notices address');
  check('ChoiceList','The selected notices address updates the highlighted field in the PDF.');
  await chapter('Notices address in the PDF');
  await click(button('Next step'),'Open the signature step');
  await expect(page.getByRole('img',{name:'Selected visual signature',exact:true})).toBeVisible();
  await expect(button('Use this signature')).toBeVisible();
  await chapter('Generated signature preview');
  await click(button('Draw'),'Switch from the generated preview to Draw');
  const drawing=page.getByRole('application',{name:'Draw visual signature',exact:true});
  await expect(drawing).toBeVisible();
  await chapter('Empty signature drawing well');
  await mark('Draw two independent signature strokes',drawing,async()=>{
   const box=(await drawing.boundingBox())!;
   for(const offset of [0,.2]){
    await page.mouse.move(box.x+box.width*.15,box.y+box.height*(.42+offset));
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*.7,box.y+box.height*(.3+offset),{steps:18});
    await page.mouse.up();
   }
  });
  check('SignaturePad','Two pointer strokes update the signature on the source PDF.');
  check('DocumentPreview','The same PDF canvas displays bound field values and the visual mark.');
  await chapter('Two strokes in the signature and PDF');
  const next=button('Next step'), submit=button('Sign & prepare export');
  await mark('Open Review with the keyboard',next,()=>next.press('Enter'));
  check('Steps','The Review step retains the edited details in the same artifact.');
  await expect(submit).toBeDisabled();
  await chapter('Review confirmation required');
  await click(page.getByRole('checkbox',{name:'I have reviewed these details',exact:true}),'Confirm the synthetic details for review');
  await expect(submit).toBeEnabled();
  await expect(rendered).toHaveAttribute('data-preview-state','ready');
  expect(await documentCanvas.evaluate((current,original)=>current===original,originalCanvas)).toBe(true);
  expect(await rendered.boundingBox()).toEqual(originalFrame);
  expect(host.commands.filter(command=>command.type==='action.submit')).toEqual([]);
  await chapter('Review confirmed without submitting');
 }else if(scene.id.startsWith('pr-')){
  const graph=page.locator('.task-graph'),summary=graph.locator('.task-graph-summary');
  const resolve=button('Resolve conflicts'),resolving=button('Resolving…');
  await click(resolve,'Resolve the fixture conflicts');
  await expect(resolving).toBeDisabled();
  await expect(summary).toHaveText('Running checks · 8/42');
  check('Button','The clicked operation control remains disabled in its source-declared busy phase.');
  await chapter('Resolve stays mounted while source phases change');
  await expect(resolving).toBeDisabled();
  host.acknowledgePrPhase();
  const merge=button('Merge'),merging=button('Merging…');
  await expect(merge).toBeVisible({timeout:10000});
  check('RelationshipGraph','The same vertical history grows a resolution and source-declared readiness checks.');
  await chapter('Resolution history and readiness');
  await click(merge,'Merge after the supplied checks');
  await expect(merging).toBeDisabled();
  await chapter('Source-declared merging phase');
  await expect(merging).toBeDisabled();
  host.acknowledgePrPhase();
  await expect(graph).toHaveAttribute('data-tone','merged',{timeout:10000});
  await expect(graph.locator('.task-graph-checks')).toHaveCount(0);
  await chapter('Purple completion · simulated external effect');
  const submissions=host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
  expect(submissions).toEqual([{actionId:'resolve',payload:{}},{actionId:'merge',payload:{}}]);
 }else if(scene.id==='questions'){
  const questionButton=(name:string)=>page.getByRole('navigation',{name:'Questions',exact:true}).getByRole('button',{name,exact:true});
  await click(questionButton('How should retries work?'),'Reveal the source answer and follow-up');await expect(page.getByText('Reuse the same idempotency key when retrying the same order. Inspect the recorded result before starting a different order.',{exact:true})).toBeVisible();await expect(questionButton('When should the key change?')).toBeVisible();check('Code','The request snippet is part of the specific retry explanation.');await chapter('Read the answer and its request example');
  await click(questionButton('When should the key change?'),'Open the retained follow-up branch');check('Disclosure','Pending answer, content arrival and a nested follow-up preserve the earlier branch.');await chapter('An answer grows its own follow-up');
  await click(questionButton('What happens when a request conflicts?'));const composer=page.getByRole('textbox',{name:'Message',exact:true});await composer.fill('Can I inspect an existing order?');await composer.press('Enter');await expect(questionButton('Can I inspect an existing order?')).toBeVisible();await expect(composer).toBeFocused();await chapter('New root, preserved branches and focus');
 }else if(scene.id==='migration'){
  const names=['workspaces','users','projects','messages'],activeTable=page.getByRole('tabpanel').filter({visible:true});
  for(const [index,name]of names.entries()){
   await click(tab(name));
   const original=host.snapshot.data.find(record=>record.id==='input-'+name)!.value as {id:string;name:string;workspace?:string|null}[];
   const workspaces=host.snapshot.data.find(record=>record.id==='input-workspaces')!.value as {id:string}[];
   const accepted=index?original.map((row,i)=>({...row,workspace:workspaces[i%workspaces.length].id})):original;
   if(index)for(const row of accepted)expect(workspaces.map(workspace=>workspace.id),'Every assignment resolves to a shown workspace').toContain(row.workspace);
   host.setInput(name,accepted);
   host.setInput(name+'Changes',{revision:index+1,activeRowId:original[0].id,rows:original.map(row=>({id:row.id,status:index?'updated':'added',cells:[{key:index?'workspace':'name',status:index?'updated':'added',...(index?{before:null}:{})}]}))});
   host.setInput('migrationTabs',{detail:index===3?'All supplied assignments reviewed':'Inspect the accepted assignments',status:index===3?'success':'running',items:names.map((label,i)=>({label,status:i<=index?'success':'neutral'}))});
   host.setInput('migrationSummary',`**2 workspace records** · **${index*2} of 6 assignments reviewed**`);
   const schema=structuredClone(scene.inputs.migrationSchema) as {nodes:{id:string;status?:string}[]};
   for(const node of schema.nodes)node.status=names.indexOf(node.id)<=index?'success':'neutral';
   const firstRow=activeTable.locator('tr[data-row-id]').first();
   await mark('Publish accepted '+name+' rows',firstRow,async()=>{host.setInput('migrationSchema',schema);host.setInput('progress',(index+1)*2);await host.publish();});
   if(index)await expect(firstRow.locator('td[data-column-key="workspace"] .task-table-value')).toHaveText(String(accepted[0].workspace));
   await expect(page.getByText('Change metadata is unavailable from this source.',{exact:true})).toHaveCount(0);await chapter('Accepted source changes · '+name);
  }
  host.setInput('result',{status:'success',label:'Workspace links reviewed'});
  await host.publish();await click(button('Migration evidence'));
  check('Table','Accepted source rows/cells update in place; completed tabs remain inspectable.');
  check('Tabs','Each completed table can be revisited without losing its identity.');
  check('Progress','The review amount and maximum follow the supplied fixture.');
  check('Status','Completion is an explicit fixture source state.');
  check('Timeline','Supplied operation events retain their source meaning.');
  check('Chart','The chart exposes actual supplied row counts.');
  const progress=page.getByRole('progressbar',{name:'Reviewed records',exact:true});
  const suppliedTotal=scene.inputs.count;
  expect(suppliedTotal).toBe(8);
  await expect(progress).toHaveAttribute('value','8');
  await expect(progress).toHaveAttribute('max','8');
  const progressNode=await progress.elementHandle();
  await chapter('Migration evidence with matching totals');
  await mark('Publish the independent supplied record total',progress,async()=>{
   host.setInput('count',10);await host.publish();
   await expect(page.locator('.migration-evidence .surface-metric').filter({hasText:'Supplied records'}).locator('strong')).toHaveText('10');
  });
  check('Metric','A different supplied record total remains visible alongside the review maximum.');
  await chapter('A separate supplied total remains visible');
  await mark('Restore the matching supplied record total',progress,async()=>{host.setInput('count',suppliedTotal);await host.publish();});
  await expect(progress).toHaveAttribute('max','8');
  expect(await progress.evaluate((current,original)=>current===original,progressNode)).toBe(true);
  await chapter('Migration totals agree again');
  await click(button('users.workspace_id'),'Link the schema to its affected records');await expect(tab('users')).toHaveAttribute('aria-selected','true');check('RelationshipGraph','A schema endpoint opens its table, whose workspace assignments match the shown target IDs.');await chapter('Follow a schema link to its accepted rows');
  await click(button(String(scene.spec.elements.sqlDetails.props.title)),'Open the supplied SQL');
  check('Code','The complete supplied SQL stays behind explicit inspection.');await chapter('Inspect the supplied SQL');
 }else if(scene.id==='work-objects'){
  const board=page.getByRole('region',{name:'Release preparation',exact:true});
  const activeInspector=page.getByRole('tabpanel').filter({visible:true});
  const submissions=()=>host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
  const ask=async(kind:'node'|'span',number:number)=>{
   const action=activeInspector.getByRole('button',{name:`Ask about ${kind}`,exact:true});
   await mark(`Ask about the selected ${kind}`,action,async()=>{
    await action.press('Enter');
    await expect(activeInspector.getByRole('button',{name:'Sending…',exact:true})).toBeVisible();
    await expect.poll(()=>submissions().length).toBe(number);
    await chapter(`Sending the ${kind} question`);
    host.acknowledgeProposal();
    await expect(activeInspector.getByRole('button',{name:new RegExp(`^(Ask about ${kind}|Request sent)$`)})).toBeVisible();
   });
   await chapter(`Host acknowledges the ${kind} question`);
  };
  const retry=board.getByRole('button',{name:'Keep retries ordered',exact:true});
  await mark('Move the card from Ready to In review',retry,()=>retry.press('Alt+ArrowRight'));
  await expect(board.getByRole('region',{name:'In review',exact:true}).getByRole('button',{name:'Keep retries ordered',exact:true})).toBeVisible();
  await expect(retry).toBeFocused();
  const proposal=board.getByRole('region',{name:'Proposed lane changes',exact:true});
  await expect(proposal).toContainText('Ready → In review');
  check('WorkflowBoard','The staged move keeps its exact source and destination with the selected card.');
  await chapter('Local move from Ready to In review');
  await button('Bound document grants').press('Enter');
  const architectureLink=button('Inspect architecture: Bounded parser');
  await mark('Inspect the linked architecture node',architectureLink,()=>architectureLink.press('Enter'));
  await expect(page.locator('[data-architecture-node="parser"]')).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:/^(Focus neighbors|Highlight connected nodes)$/}).press('Enter');
  check('ArchitectureCanvas','The linked card opens the supplied node and its real neighboring connections.');
  await chapter('Linked architecture node and connections');
  await ask('node',1);
  const traceLink=button('Inspect trace: Validate grant');
  await mark('Inspect the linked trace span',traceLink,()=>traceLink.press('Enter'));
  await expect(page.getByRole('treeitem',{name:'Validate grant',exact:true})).toHaveAttribute('aria-selected','true');
  await ask('span',2);
  await page.getByRole('treeitem',{name:'Parse document',exact:true}).press('Enter');
  check('TraceWaterfall','Exact linked span timing, nested source spans and the unknown duration remain inspectable.');
  await chapter('Linked trace and the supplied failure');
  await retry.press('Enter');
  const send=proposal.getByRole('button',{name:'Send move proposal',exact:true});
  await mark('Send the staged move proposal',send,async()=>{
   await send.press('Enter');
   await expect(proposal.getByRole('button',{name:'Sending…',exact:true})).toBeVisible();
   await expect.poll(()=>submissions().length).toBe(3);
   await chapter('Waiting for the proposal acknowledgment');
   host.acknowledgeProposal();
   await expect(proposal.getByRole('button',{name:/^(Send move proposal|Proposal sent)$/})).toBeVisible();
  });
  expect(submissions()).toEqual([
   {actionId:'inspectNode',payload:{sourceRevision:'review-architecture-1',nodeId:'parser'}},
   {actionId:'inspectSpan',payload:{sourceRevision:'review-trace-1',spanId:'grant'}},
   {actionId:'proposeMove',payload:{sourceRevision:'review-board-1',moves:[{cardId:'retry',fromLaneId:'ready',toLaneId:'review'}]}},
  ]);
  await chapter('Host acknowledges the exact local move');
 }else if(scene.id==='delivery'){
  const chat=page.getByRole('main',{name:'Chat',exact:true});
  const before=await chat.boundingBox();
  const documentWindow=page.getByRole('region',{name:'Delivery handoff document window',exact:true}),editor=documentWindow.getByRole('textbox',{name:'Document text',exact:true});
  const documentButton=(name:string)=>documentWindow.getByRole('button',{name,exact:true});
  const editDraft=async()=>{const edit=documentButton('Edit draft');if(await edit.isVisible())await click(edit);await expect(editor).toBeEditable();};
  await expect(documentWindow).toHaveAttribute('data-placement','embedded');await editDraft();await expect(editor).toHaveValue(String(scene.inputs.handoff));
  const draft=String(scene.inputs.handoff)+'\n\nKeep the source alongside the PDF.';await editor.fill(draft);await expect.poll(()=>host.snapshot.userStates[0].values.handoffDraft).toMatchObject({text:draft});
  check('Document','The prepared handoff opens as actual editable text; its draft survives placement changes and reload.');await chapter('Read and edit the prepared handoff');
  await click(documentButton('Dock document'));await expect(documentWindow).toHaveAttribute('data-placement','docked');
  await click(documentButton('Float document'),'Float the same handoff editor');await expect(documentWindow).toHaveAttribute('data-placement','floating');await expect(editor).toHaveValue(draft);await chapter('Float the same document beside the conversation');
  await click(documentWindow.getByRole('button',{name:'Dock document',exact:true}));await expect(documentWindow).toHaveAttribute('data-placement','docked');
  const move=documentWindow.getByRole('button',{name:'Move Delivery handoff',exact:true}),bounds=await move.boundingBox();if(!bounds)throw new Error('Document move handle has no geometry');
  await page.mouse.move(bounds.x+Math.min(70,bounds.width/2),bounds.y+bounds.height/2);await page.mouse.down();await page.mouse.move(bounds.x-60,bounds.y+55,{steps:c.stills?1:20});await page.mouse.up();await hold();await expect(documentWindow).toHaveAttribute('data-placement','floating');await expect(editor).toHaveValue(draft);
  await click(documentButton('Return to handoff'),'Return the same draft to the handoff');await expect(documentWindow).toHaveAttribute('data-placement','embedded');await expect.poll(async()=> (await chat.boundingBox())!.width).toBeCloseTo(before!.width,0);await chapter('Return the same draft to the handoff');
  await page.reload();await expect(documentWindow).toHaveAttribute('data-placement','embedded');await editDraft();await expect(editor).toHaveValue(draft);await chapter('Read the same draft after reload');
  await page.getByRole('textbox',{name:'Delivery note',exact:true}).fill('Keep the source alongside the PDF.');await click(page.getByRole('combobox',{name:'Format',exact:true}));await click(page.getByRole('option',{name:'PDF and source',exact:true}));
  await click(page.getByRole('checkbox',{name:/^Include (the original|original in download)$/}),'Change whether the download includes the original');check('Grid','Related fields share a compact responsive group.');check('Select','A supplied format is selected and included in the action.');check('Toggle','The boolean choice retains its actual false value.');await chapter('Prepare the local handoff choices');
  await click(button('Source files'),'Open the supplied source files');check('Panel','The source bundle groups its supplied document and inspectable evidence.');check('Tree','The supplied bundle hierarchy is inspectable.');check('EvidenceList','Source identities remain secondary to the decision.');check('Text','The supplied file detail remains visible alongside the source inventory.');await chapter('Inspect the source bundle');
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);await recordedAction(button('Prepare download'),'Submit the exact local handoff proposal');expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);expect(host.commands.find(command=>command.type==='action.submit')?.payload).toMatchObject({actionId:'proposeDelivery',payload:{note:'Keep the source alongside the PDF.',format:'source',includeOriginal:false,document:{text:draft}}});check('Form','The exact chosen handoff proposal is submitted once; the fixture performs no export.');check('Input','The delivery note remains durable user state.');
 }else if(scene.id==='records'){
  const quantity=page.getByRole('spinbutton',{name:'Prints · Quantity',exact:true});await mark('Change the quantity on the supplied row',quantity,()=>quantity.fill('6'));await click(page.getByRole('combobox',{name:'Prints · Priority',exact:true}));await click(page.getByRole('option',{name:'Urgent',exact:true}));check('EditableTable','Typed edits preserve stable record identity and remain an explicit proposal.');await chapter('Review changed records');
  const records=page.locator('.editable-table');
  await recordedAction(records.getByRole('button',{name:/^(Review changes|Send changes for review)$/}),'Send the changed records for review');
  await expect(records.getByRole('button',{name:/^(Review sent|Sent for review)$/})).toBeVisible();
  expect(host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}))).toEqual([{
   actionId:'submitRecords',payload:{changes:[{rowId:'prints',columnId:'quantity',value:6},{rowId:'prints',columnId:'priority',value:'urgent'}]},
  }]);
 }
 await hold(500);
}

function reviewIndex(manifest:{provenance:string;captures:SceneResult[];missing:string[]}){
 const esc=(text:string)=>text.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
 return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Task-specific interface review</title><style>body{margin:0;background:#000;color:#e6e6e6;font:14px/1.6 system-ui}main{max-width:1400px;margin:auto;padding:36px 24px}h1,h2{font-weight:550}p{max-width:900px;color:#aaa}article{margin:32px 0;padding-top:24px;border-top:1px solid #282828}video,img{display:block;max-width:100%;height:auto;background:#0f0f0f;border-radius:8px}video{width:100%}.frames{display:flex;flex-wrap:wrap;gap:12px}.frames a{flex:1 1 320px;max-width:600px}.chapters{display:flex;flex-wrap:wrap;gap:7px;margin-top:10px}button{background:#1f1f1f;color:#ddd;border:1px solid #3d3d3d;border-radius:6px;padding:6px 9px;cursor:pointer}a{color:#bcbcbc}a:focus-visible,button:focus-visible{outline:2px solid #91a7ff}small{color:#aaa}</style><main><h1>Task-specific interfaces</h1><p>${esc(manifest.provenance)}</p><p>These are current source-renderer demonstrations, separate from historical videos and genuine-Pi evidence. Videos use H.264 at 30 fps and each capture’s recorded viewport. Unchanged compositor frames are held without interpolation.</p>${manifest.captures.map((capture,index)=>`<article><h2>${esc(capture.title)} · ${esc(capture.variant)}</h2><p>${esc(capture.caption)}</p>${capture.failed?`<p>FAILED: ${esc(capture.failed)}</p>`:capture.video?`<video id="video-${index}" controls playsinline preload="metadata" poster="${esc(capture.chapters[0]?.frame??'')}" src="${esc(capture.video)}"></video><div class="chapters">${capture.chapters.map(chapter=>`<button data-video="video-${index}" data-time="${chapter.startSeconds}">${esc(chapter.title)}</button>`).join('')}</div>`:`<div class="frames">${capture.chapters.map(chapter=>`<a href="${esc(chapter.frame)}"><img loading="lazy" src="${esc(chapter.frame)}" alt="${esc(chapter.title)}"><small>${esc(chapter.title)}</small></a>`).join('')}</div>`}</article>`).join('')}<p><a href="manifest.json">Visible component coverage and recording provenance</a></p><p>${manifest.missing.length?'Not covered in this selected subset: '+esc(manifest.missing.join(', ')):'Every advertised component has visible chapter evidence.'}</p></main><script>document.querySelectorAll('[data-video]').forEach(button=>button.addEventListener('click',()=>{const video=document.getElementById(button.dataset.video);video.currentTime=Number(button.dataset.time);video.play();}));</script></html>`;
}
