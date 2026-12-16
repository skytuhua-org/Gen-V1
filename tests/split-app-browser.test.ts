import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {spawn,type ChildProcess} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {chromium,expect as pw,type Browser} from '@playwright/test';
import type {HostCommand} from '../packages/contracts/index.ts';
import type {PluginManifest} from '../packages/plugins/contracts.ts';
import {panelBindingSchema,type SurfaceRef,type WorkspaceEnvelope} from '../packages/contracts/workspace.ts';
import {splitWorkspaceLayoutSchema,type SplitWorkspaceLayout} from '../packages/contracts/split-workspace.ts';
import {createSplitWorkspaceLayout,applySplitWorkspaceCommand} from '../packages/core/split-workspace-layout.ts';
import {planDataId,PLANNING_PROVENANCE} from '../packages/contracts/planning.ts';
import {taskFixture,serveTaskFixture} from './e2e/task-interface-fixture.ts';

const enabled=process.env.GEN_SPLIT_APP_BROWSER==='1';
const root=fileURLToPath(new URL('../',import.meta.url));
const origin='http://127.0.0.1:5598';
const fixtureModule='/@fs/'+encodeURI(fileURLToPath(new URL('./e2e/split-app-fixture.tsx',import.meta.url)).replaceAll('\\','/'));
const stamp='2026-11-04T12:00:00.000Z';
const pluginFrameReadyTimeout=process.env.CI?60_000:20_000;
const pluginWorkspaceTestTimeout=process.env.CI?90_000:30_000;
const inlineScriptValue=(value:unknown)=>(JSON.stringify(value)??'null').replace(/</g,'\\u003c');
const canonicalPlan=()=>({id:planDataId('thread-a'),threadId:'thread-a',revision:7,provenance:PLANNING_PROVENANCE,createdAt:stamp,value:{version:1,title:'Inspect then verify',steps:[{id:'inspect',title:'Inspect the source',status:'completed',requirements:[{id:'source',label:'Read the actual source',completed:true}]},{id:'verify',title:'Verify the result',status:'working',requirements:[{id:'retention',label:'Retain the original draft',completed:false}]}],agents:[]}});

describe.runIf(enabled)('actual App split workspace',()=>{
 let server:ChildProcess|undefined,browser:Browser|undefined,serverLog='';
 beforeAll(async()=>{
  server=spawn(process.execPath,['node_modules/vite/bin/vite.js','--config','tests/e2e/vite.config.ts','--host','127.0.0.1','--port','5598','--strictPort'],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
  server.stdout?.on('data',chunk=>{serverLog+=String(chunk);});server.stderr?.on('data',chunk=>{serverLog+=String(chunk);});
  let ready=false;for(let i=0;i<300;i++){if(server.exitCode!==null)throw Error('Owned Vite exited: '+serverLog);try{const response=await fetch(origin,{signal:AbortSignal.timeout(500)});if(response.ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
  if(!ready)throw Error('Owned Vite did not start: '+serverLog);
  browser=await chromium.launch({headless:true,channel:process.env.GEN_TEST_BROWSER_CHANNEL??'chrome'});
  // Compile the app graph once here: the first fixture would otherwise carry the
  // cold Vite transform inside its own readiness wait on a loaded runner.
  const warm=await browser.newPage();try{await warm.goto(origin,{timeout:60000,waitUntil:'load'});}finally{await warm.close();}
 },120000);
 afterAll(async()=>{try{await browser?.close();}finally{if(server&&server.exitCode===null){server.kill();await new Promise<void>(resolve=>{const timer=setTimeout(resolve,2000);server!.once('exit',()=>{clearTimeout(timer);resolve();});});}}});

 async function fixture({plan=false,plugins=[],retainedCanvas=false,retainedPlan=false,unstarted=false,width=1600,height=1000,deferPluginFlush=false,mode='split',singleThread=false,mainTabs=false,axis='horizontal',thirdThread=false,transcriptLength=0}:{plan?:boolean;plugins?:PluginManifest[];retainedCanvas?:boolean;retainedPlan?:boolean;unstarted?:boolean;width?:number;height?:number;deferPluginFlush?:boolean;mode?:'split'|'chat'|'default';singleThread?:boolean;mainTabs?:boolean;axis?:'horizontal'|'vertical';thirdThread?:boolean;transcriptLength?:number}={}){
  const page=await browser!.newPage({viewport:{width,height}});page.setDefaultTimeout(20000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));const consoleMessages:string[]=[];page.on('console',message=>{if(['error','warning'].includes(message.type())&&consoleMessages.length<20)consoleMessages.push(message.type()+': '+message.text());});
  await page.addInitScript((initialMode)=>{if(window.parent===window){localStorage.setItem('harness:selected-thread','thread-a');if(initialMode==='split')localStorage.setItem('harness:workspace-mode:v3','split');(window as any).__pluginMessageLog=[];window.addEventListener('message',event=>{const value=event.data as any;if(value&&typeof value.type==='string'&&value.type.startsWith('gen.plugin'))(window as any).__pluginMessageLog.push({type:value.type,pluginId:value.pluginId,session:value.session,origin:event.origin,ports:event.ports.length,sourceFrame:Array.from(document.querySelectorAll('iframe')).findIndex(frame=>frame.contentWindow===event.source),at:Math.round(performance.now())});},true);}},mode);
  const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Synthetic artifact retained in the original renderer'}}}});
  const main={...snapshot.threads[0]!,id:'thread-a',title:'First investigation',projectId:'project-a',projectName:'First project',modelId:'test/model-a'};
  snapshot.threads=[main,{...main,id:'thread-b',title:'Second investigation',projectId:'project-b',projectName:'Second project',modelId:'test/model-b'},{...main,id:'agent-a',title:'Inspect source',kind:'delegate',parentThreadId:'thread-a',status:'working'},{...main,id:'side-a',title:'Related discussion',kind:'side',sideParentId:'thread-a'}];
  if(thirdThread)snapshot.threads.push({...main,id:'thread-c',title:'Third investigation',projectId:'project-a',projectName:'First project',modelId:'test/model-a'});
  if(unstarted)snapshot.threads[0]!.sessionPath=null;
  snapshot.activeThreadId='thread-a';snapshot.settings.theme='dark';snapshot.settings.modelId='test/model-a';snapshot.messages=[{...snapshot.messages[0]!,id:'message-a',threadId:'thread-a',content:'First transcript only'},{...snapshot.messages[0]!,id:'message-b',threadId:'thread-b',content:'Second transcript only'}];
  if(transcriptLength>0){const filler=snapshot.messages[0]!;snapshot.messages=[...Array(transcriptLength)].map((_,index)=>({...filler,id:'transcript-'+index,threadId:'thread-a',role:index%2?'assistant':'user',content:'Transcript entry '+(index+1)+' of the overflow verification transcript, with enough text to occupy layout height.'}));}
  snapshot.artifacts[0]={...snapshot.artifacts[0]!,threadId:'thread-a',messageId:'message-a'};snapshot.userStates[0]={...snapshot.userStates[0]!,threadId:'thread-a'};
  snapshot.data=[];if(plan)snapshot.data.push(canonicalPlan());
  const host=await serveTaskFixture(page,snapshot);
  let layout=createSplitWorkspaceLayout();
  if(mainTabs){layout=applySplitWorkspaceCommand(layout,'view.open',{view:{id:'thread:thread-a',kind:'thread',binding:{authority:{kind:'local'},threadId:'thread-a',projectId:'project-a'}}});layout=applySplitWorkspaceCommand(layout,'view.open',{paneId:'pane-main',view:{id:'thread:thread-b',kind:'thread',binding:{authority:{kind:'local'},threadId:'thread-b',projectId:'project-b'}}});layout=applySplitWorkspaceCommand(layout,'view.activate',{paneId:'pane-main',viewId:'thread:thread-a'});}
  else{layout=applySplitWorkspaceCommand(layout,'view.open',{view:{id:'thread:thread-a',kind:'thread',binding:{authority:{kind:'local'},threadId:'thread-a',projectId:'project-a'}}});
  if(!singleThread)layout=applySplitWorkspaceCommand(layout,'pane.split',{paneId:'pane-main',newPaneId:'right',splitId:'columns',axis,view:{id:'thread:thread-b',kind:'thread',binding:{authority:{kind:'local'},threadId:'thread-b',projectId:'project-b'}}});}
  const envelope:WorkspaceEnvelope={projects:['a','b'].map(key=>({id:'project-'+key,name:key==='a'?'First project':'Second project',authority:{kind:'local'},rootPath:'C:/synthetic/'+key,createdAt:stamp})),state:{version:1,revision:0,activeCanvasId:'workspace-default',canvases:[{version:1,id:'workspace-default',name:'Workspace',preset:'workspace',viewport:{x:0,y:0,zoom:1},panels:[],filter:'active',projectIds:[]}],profiles:[],disabledKinds:[],integrations:{}}};
  if(retainedCanvas)envelope.state.canvases[0]!.panels.push({id:'retained-usage',canvasId:'workspace-default',kind:'usage',binding:{authority:{kind:'local'},threadId:'thread-a',projectId:'project-a'},placement:'canvas',visible:true,collapsed:false,bounds:{x:56,y:72,width:352,height:320},order:9,alwaysOnTop:false});
  if(retainedPlan)envelope.state.canvases[0]!.panels.push({id:'retained-plan',canvasId:'workspace-default',kind:'plan',binding:{authority:{kind:'local'},threadId:'thread-a',projectId:'project-a'},placement:'canvas',visible:true,collapsed:false,bounds:{x:56,y:72,width:480,height:560},order:10,alwaysOnTop:false});
  if(retainedCanvas||retainedPlan)envelope.state.profiles.push({version:1,id:'retained-desk',name:'Retained desk',createdAt:stamp,updatedAt:stamp,canvases:structuredClone(envelope.state.canvases),activeCanvasId:envelope.state.activeCanvasId,disabledKinds:[],integrations:{}});
  const splitCommands:HostCommand[]=[],workspaceCommands:HostCommand[]=[],receipts=new Map<string,unknown>();
  const profiles=new Map<string,{id:string;name:string;updatedAt:string;layout:SplitWorkspaceLayout}>();
  const authorize=(view:SurfaceRef)=>{if(view.binding.authority.kind!=='local'||view.binding.liveProject)throw Error('Only explicit local view bindings belong to this workspace.');if(view.binding.threadId){const owner=snapshot.threads.find(thread=>thread.id===view.binding.threadId);if(!owner)throw Error('The owning conversation is unavailable.');if(view.binding.projectId!==undefined&&view.binding.projectId!==owner.projectId)throw Error('The conversation project binding changed.');}};
  await page.route('**/api/models?*',route=>route.fulfill({json:{models:[{id:'test/model-a',provider:'test',name:'Model A'},{id:'test/model-b',provider:'test',name:'Model B'}]}}));
  await page.route('**/api/workspace',route=>route.fulfill({json:envelope}));
  await page.route('**/api/workspace/commands',async route=>{const command=route.request().postDataJSON() as HostCommand;workspaceCommands.push(command);if(command.type==='workspace.profile.apply'){const saved=envelope.state.profiles.find(profile=>profile.id===command.payload.profileId)!;envelope.state.canvases=structuredClone(saved.canvases);envelope.state.activeCanvasId=saved.activeCanvasId;}if(command.type==='workspace.canvas.select')envelope.state.activeCanvasId=String(command.payload.canvasId);if(command.type==='workspace.project.connect'){const target=snapshot.threads.find(thread=>thread.id===command.payload.threadId),project=envelope.projects.find(item=>item.rootPath===command.payload.path&&item.name===command.payload.name);if(!target||!project)return route.fulfill({status:404,json:{error:{code:'NOT_FOUND',message:'The canonical project or conversation is unavailable.'}}});if(target.runId||target.sessionPath||target.workspaceId)return route.fulfill({status:409,json:{error:{code:'PROJECT_BUSY',message:'This started conversation keeps its existing project.'}}});target.projectId=project.id;target.projectName=project.name;}envelope.state.revision++;await route.fulfill({json:{commandId:command.id,eventSeq:snapshot.seq,result:envelope}});if(command.type==='workspace.project.connect')await host.publish();});
  await page.route('**/api/commands',async route=>{const command=route.request().postDataJSON() as HostCommand;
   if(command.type==='thread.archive'){host.commands.push(command);const id=String(command.threadId??'');snapshot.threads=snapshot.threads.filter(thread=>thread.id!==id);snapshot.activeThreadId=snapshot.threads.find(thread=>thread.kind!=='delegate'&&thread.kind!=='side')?.id??null;const viewId='thread:'+id;delete layout.views[viewId];for(const pane of Object.values(layout.panes)){pane.viewIds=pane.viewIds.filter(value=>value!==viewId);if(pane.activeViewId===viewId)pane.activeViewId=pane.viewIds.at(-1);}layout.parkedViewIds=layout.parkedViewIds.filter(value=>value!==viewId);layout={...layout,revision:layout.revision+1};snapshot.seq++;await route.fulfill({json:{commandId:command.id,eventSeq:snapshot.seq,result:{}}});await host.publish();await page.evaluate(()=>window.dispatchEvent(new Event('harness:workspace-changed')));return;}
   if(command.type!=='thread.create')return route.fallback();host.commands.push(command);const created={id:'new-thread-'+(snapshot.threads.filter(thread=>thread.id.startsWith('new-thread-')).length+1),title:'New conversation',projectName:null,createdAt:stamp,updatedAt:stamp,status:'ready' as const,epoch:0,runId:null,sessionPath:null,modelId:null,accountId:null,...(typeof command.payload.projectId==='string'?{projectId:command.payload.projectId,projectName:envelope.projects.find(project=>project.id===command.payload.projectId)?.name??null}:{})};snapshot.threads.push(created);snapshot.seq++;await route.fulfill({json:{commandId:command.id,eventSeq:snapshot.seq,result:created}});await host.publish();});
  await page.route('**/api/split-workspace?*',route=>route.fulfill({json:layout}));
  await page.route('**/api/split-workspace/profiles?*',route=>route.fulfill({json:[...profiles.values()].map(({id,name,updatedAt})=>({id,name,updatedAt}))}));
  await page.route('**/api/split-workspace/commands',route=>{
   const command=route.request().postDataJSON() as HostCommand;splitCommands.push(command);const replay=receipts.get(command.id);if(replay)return route.fulfill({json:replay});
   try{
    const type=command.type.replace(/^split-workspace\./,'');
    if(type==='thread.reconcile'){
     if(Object.keys(command.payload).sort().join(',')!=='baseRevision,expectedBinding,projectId,viewId,workspaceId'||command.payload.workspaceId!==layout.id||command.payload.baseRevision!==layout.revision)throw Error('The captured workspace identity or revision changed.');
     const expected=panelBindingSchema.parse(command.payload.expectedBinding),target=layout.views[String(command.payload.viewId)];
     if(!target||target.kind!=='thread'||target.binding.authority.kind!=='local'||!target.binding.threadId)throw Error('Only an existing local conversation view can be reconciled.');
     if(!isDeepStrictEqual(target.binding,expected))throw Error('The captured conversation owner binding changed.');
     const owner=snapshot.threads.find(thread=>thread.id===target.binding.threadId);if(!owner||(owner.projectId??null)!==command.payload.projectId)throw Error('The canonical conversation project changed.');
     const reconcile=(source:SplitWorkspaceLayout)=>{const next=structuredClone(source);for(const view of Object.values(next.views)){if(view.kind!=='thread'||view.binding.authority.kind!=='local'||view.binding.threadId!==owner.id)continue;if(owner.projectId==null)delete view.binding.projectId;else view.binding.projectId=owner.projectId;}return splitWorkspaceLayoutSchema.parse(next);};
     const next={...reconcile(layout),revision:layout.revision+1},saved=[...profiles.values()].map(profile=>({profile,layout:reconcile(profile.layout)}));authorize(next.views[target.id]!);layout=next;for(const entry of saved)entry.profile.layout=entry.layout;
    }else if(type.startsWith('profile.')){
     if(command.payload.baseRevision!==layout.revision)throw Error('The layout revision changed.');
     const profileId=String(command.payload.profileId??'layout-'+(profiles.size+1)),saved=profiles.get(profileId);
     if(type==='profile.save'){for(const view of Object.values(layout.views))authorize(view);profiles.set(profileId,{id:profileId,name:String(command.payload.name).trim(),updatedAt:stamp,layout:structuredClone(layout)});layout={...layout,revision:layout.revision+1};}
     else if(type==='profile.rename'&&saved){saved.name=String(command.payload.name).trim();layout={...layout,revision:layout.revision+1};}
     else if(type==='profile.apply'&&saved){for(const view of Object.values(saved.layout.views))authorize(view);layout={...structuredClone(saved.layout),revision:layout.revision+1};}
     else if(type==='profile.remove'&&saved){profiles.delete(profileId);layout={...layout,revision:layout.revision+1};}
     else throw Error('The saved layout is no longer available.');
    }else{if(command.payload.view)authorize(command.payload.view as SurfaceRef);layout=applySplitWorkspaceCommand(layout,command.type,command.payload);}
    const saved=command.type==='split-workspace.profile.save'&&command.payload.resultVersion===2?[...profiles.values()].find(profile=>profile.id===String(command.payload.profileId??'layout-'+profiles.size)):undefined;
    const receipt={commandId:command.id,eventSeq:++snapshot.seq,result:saved?{version:2,layout,profile:{id:saved.id,updatedAt:saved.updatedAt}}:layout};receipts.set(command.id,receipt);return route.fulfill({json:receipt});
   }catch(cause){return route.fulfill({status:409,json:{error:{code:'WORKSPACE_CHANGED',message:cause instanceof Error?cause.message:'Layout changed'}}});}
  });
  await page.route('**/api/projects/*/context?*',route=>{const projectId=new URL(route.request().url()).pathname.split('/')[3]!,project=envelope.projects.find(value=>value.id===projectId)!;return route.fulfill({json:{project,machineName:'Synthetic host',editor:{available:false,label:'Editor'},branch:'feature/fixture',head:null,changes:{added:4,removed:1,files:2},lineage:[],scripts:[],capabilities:{git:true,terminal:false,pullRequests:false}}});});
  await page.route('**/api/plugins',route=>route.fulfill({json:{plugins}}));
  await page.route('**/api/plugins/*/frame-bootstrap',async route=>{const value=route.request().postDataJSON() as {session?:string;token?:string};return route.fulfill({status:value.token==='fixture-bootstrap'?200:403,json:value.token==='fixture-bootstrap'?{ok:true}:{error:{code:'INVALID_BOOTSTRAP',message:'The plug-in frame bootstrap is unavailable.'}}});});
  await page.route('**/api/attention',route=>route.fulfill({json:{items:[],unread:0,sequence:snapshot.seq}}));
  // Deliberately deliver the document's first bootstrap after the parent load event:
  // cross-process message ordering must not invalidate a trusted initial frame.
  await page.route('**/plugins/*/frame?*',route=>{const url=new URL(route.request().url()),session=url.searchParams.get('session'),pluginId=url.pathname.split('/')[2];return route.fulfill({contentType:'text/html',body:`<html><head><meta name="gen-plugin-bootstrap" content="fixture-bootstrap"></head><body>Scoped workspace fixture<script>
   const channel=new MessageChannel();window.fixtureConnected=false;window.fixtureFlushPending=[];window.fixtureEvents=['script'];let hold=${inlineScriptValue(deferPluginFlush&&url.searchParams.has('workspace'))};
   const acknowledge=value=>channel.port1.postMessage({type:'gen.plugin.flushed',session:${inlineScriptValue(session)},id:value.id,ok:true});window.releaseFixtureFlush=()=>{hold=false;window.fixtureFlushPending.splice(0).forEach(acknowledge);};
   channel.port1.onmessage=e=>{if(e.data.type==='gen.plugin.connected'){window.fixtureEvents.push('connected');window.fixtureConnected=true;channel.port1.postMessage({type:'gen.plugin.ready',pluginId:${inlineScriptValue(pluginId)},session:${inlineScriptValue(session)}});}if(e.data.type==='gen.plugin.flush'){if(hold)window.fixtureFlushPending.push(e.data);else acknowledge(e.data);}};channel.port1.start();addEventListener('load',()=>setTimeout(()=>parent.postMessage({type:'gen.plugin.connect',pluginId:${inlineScriptValue(pluginId)},session:${inlineScriptValue(session)},bootstrap:document.querySelector('meta[name=gen-plugin-bootstrap]')?.content},'*',[channel.port2]),50),{once:true});
  </script></body></html>`});});
  await page.route('**/split-app-check',route=>route.fulfill({contentType:'text/html',body:`<html><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${fixtureModule}');</script></body></html>`}));
  // Cold Vite module loading has its own startup budget; interactions retain a
  // twenty-second timeout and each test's existing overall bound.
  const served=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/snapshot'&&response.status()===200,{timeout:40000});
  await page.goto(origin+'/split-app-check',{timeout:20000});
  await served;
  if(mode==='split'){
   if(width<700){await page.getByRole('combobox',{name:'Active workspace area',exact:true}).click();await page.getByRole('option',{name:'First investigation',exact:true}).click();}
   await page.locator('[data-split-view="thread:thread-a"]').getByRole('textbox',{name:'Message',exact:true}).waitFor({state:'visible',timeout:20000});
  }else if(mode==='default'){
   await page.locator('[data-split-view="thread:thread-a"] textarea[aria-label="Message"], .shell-workarea textarea[aria-label="Message"]').first().waitFor({state:'visible',timeout:20000});
  }else await page.locator('.shell-workarea').getByRole('textbox',{name:'Message',exact:true}).first().waitFor({state:'visible',timeout:20000});
  return{...host,page,errors,consoleMessages,splitCommands,workspaceCommands,envelope,profiles,get layout(){return layout;},async issue(type:string,payload:Record<string,unknown>){layout=applySplitWorkspaceCommand(layout,type,payload);await page.evaluate(()=>window.dispatchEvent(new Event('harness:workspace-changed')));}};
 }




 it('archiving the selected conversation leaves an explicit empty main that never revives activeThreadId, even after reload (T02/R02)',async()=>{
  const host=await fixture({mode:'default',singleThread:true}),{page}=host;try{
   await page.locator('[data-split-view="thread:thread-a"]').getByRole('textbox',{name:'Message',exact:true}).waitFor({state:'visible'});
   // Real-user physics: the pointer must arrive over the row (revealing its actions) before the action click can land.
   await page.getByRole('button',{name:'First investigation Ready',exact:true}).hover();
   await page.getByRole('button',{name:'Options for First investigation',exact:true}).click();
   await page.getByRole('menuitem',{name:'Archive thread',exact:true}).click();
   await page.getByRole('button',{name:'Archive thread',exact:true}).click();
   await page.waitForFunction(()=>!document.querySelector('[data-split-view="thread:thread-a"]'));
   // The host dropped thread-a and pointed activeThreadId at thread-b; give any revival time to land.
   await page.waitForTimeout(750);
   expect(await page.locator('[data-split-view="thread:thread-b"]').count()).toBe(0);
   expect(await page.getByText('Second transcript only').count()).toBe(0);
   await page.reload();
   await page.locator('.shell-workarea, .split-workspace').first().waitFor({state:'visible'});
   await page.waitForTimeout(750);
   expect(await page.locator('[data-split-view="thread:thread-b"]').count()).toBe(0);
   expect(await page.getByText('Second transcript only').count()).toBe(0);
   expect(host.errors).toEqual([]);
  }finally{await page.close();}
 },30000);





















 it('divider resize reflows real pane widths without scaling content (T03/R04 #4)',async()=>{
  const host=await fixture({mode:'split'}),{page}=host;try{
   const main=page.locator('[data-split-pane="pane-main"]'),divider=page.getByRole('separator',{name:'Resize columns'});
   await divider.waitFor({state:'visible'});
   const before=(await main.boundingBox())!;
   const box=(await divider.boundingBox())!;
   await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
   await page.mouse.move(box.x+box.width/2-120,box.y+box.height/2,{steps:6});await page.mouse.up();
   await page.waitForFunction(width=>{const node=document.querySelector('[data-split-pane="pane-main"]');return !!node&&Math.abs(node.getBoundingClientRect().width-width)>40;},before.width);
   const after=(await main.boundingBox())!;
   expect(Math.abs(after.width-before.width)).toBeGreaterThan(40);
   const scale=await page.locator('[data-split-view="thread:thread-a"]').evaluate(node=>{const m=new DOMMatrixReadOnly(getComputedStyle(node).transform);return m.a;});
   expect(scale).toBe(1);
   expect(host.errors).toEqual([]);
  }finally{await page.close();}
 },30000);

 it('embedded transcript Stop routes through the shared composer owner, not raw run.stop (AUD-05)',async()=>{
  const page=await browser!.newPage({viewport:{width:1200,height:800}});page.setDefaultTimeout(20000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  try{
   const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Synthetic working transcript'}}}});
   const base=snapshot.threads[0]!;
   snapshot.threads=[{...base,id:'thread-a',title:'Working conversation',status:'working',runId:'run-a',modelId:'test/model',projectId:'project-a',projectName:'First project'}];
   snapshot.activeThreadId='thread-a';
   snapshot.messages=[{...snapshot.messages[0]!,id:'message-a',threadId:'thread-a',content:'Working transcript'}];
   snapshot.artifacts=[];snapshot.userStates=[];snapshot.data=[];
   const host=await serveTaskFixture(page,snapshot);
   await page.route('**/api/models?*',route=>route.fulfill({json:{models:[{id:'test/model',provider:'test',name:'Model'}]}}));
   const stopModule='/@fs/'+encodeURI(fileURLToPath(new URL('./e2e/split-stop-owner-fixture.tsx',import.meta.url)).replaceAll('\\','/'));
   await page.route('**/split-stop-check',route=>route.fulfill({contentType:'text/html',body:`<html><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${stopModule}');</script></body></html>`}));
   await page.goto(origin+'/split-stop-check');
   await page.waitForLoadState('networkidle').catch(()=>{});
   const stopButton=page.locator('.working-status').getByRole('button',{name:'Stop',exact:true});
   await stopButton.waitFor({state:'visible'});
   await stopButton.dispatchEvent('click');
   await page.waitForFunction(()=>((window as unknown as {__stopOwnerCalls?:unknown[]}).__stopOwnerCalls??[]).length>0,null,{timeout:4000}).catch(()=>{});
   const calls=await page.evaluate(()=>(window as unknown as {__stopOwnerCalls?:unknown[]}).__stopOwnerCalls??[]);
   expect(calls).toHaveLength(1);
   expect(calls[0]).toMatchObject({kind:'conversation',threadId:'thread-a'});
   expect(host.commands.some(command=>command.type==='run.stop')).toBe(false);
   expect(errors).toEqual([]);
  }finally{await page.close();}
 },30000);

 it('places a sidebar thread into a spatial edge target without duplicating its composer',async()=>{
  const host=await fixture(),{page}=host;try{
   const second=page.locator('[data-split-view="thread:thread-b"]'),draft=second.getByRole('textbox',{name:'Message',exact:true});await draft.waitFor({state:'visible'});await draft.fill('Keep sidebar placement draft');
   const transfer=await page.evaluateHandle(()=>new DataTransfer());await page.locator('.sidebar .thread-item').filter({hasText:'Second investigation'}).dispatchEvent('dragstart',{dataTransfer:transfer});
   const box=await page.locator('[data-split-pane="pane-main"] .split-pane-slot').boundingBox();if(!box)throw Error('Missing target');
   const target={clientX:box.x+box.width/2,clientY:box.y+box.height-8};await page.locator('.split-workspace').dispatchEvent('dragover',{dataTransfer:transfer,...target});await page.getByText('Below',{exact:true}).waitFor({state:'visible'});await page.locator('.split-workspace').dispatchEvent('drop',{dataTransfer:transfer,...target});
   await page.waitForFunction(()=>document.querySelectorAll('[data-split-pane]').length===3);expect(Object.values(host.layout.views).filter(view=>view.kind==='thread'&&view.binding.threadId==='thread-b')).toHaveLength(1);expect(await second.locator('textarea[aria-label="Message"]').inputValue()).toBe('Keep sidebar placement draft');expect(host.errors).toEqual([]);
  }finally{await page.close();}
 },30000);


 it('starts a new chat in the chosen project while preserving a started pane and its pinned account',async()=>{
  const host=await fixture(),{page}=host;try{
   const original=host.snapshot.threads.find(thread=>thread.id==='thread-a')!;original.accountId='account-a';await host.publish();const before=structuredClone(original);
   const first=page.locator('[data-split-view="thread:thread-a"]'),draft=first.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Keep the started conversation draft');
   await first.getByRole('button',{name:/Select project$/}).click();const picker=page.getByRole('dialog',{name:'Select project',exact:true});await picker.waitFor({state:'visible'});expect(await picker.getByRole('option',{name:'Second project',exact:true}).count()).toBe(1);
   await picker.getByRole('option',{name:'Second project',exact:true}).click();const newView=page.locator('[data-split-view="thread:new-thread-1"]');await newView.getByRole('textbox',{name:'Message',exact:true}).waitFor({state:'visible'});
   expect(host.snapshot.threads.find(thread=>thread.id==='thread-a')).toEqual(before);expect(host.snapshot.threads.find(thread=>thread.id==='new-thread-1')?.projectId).toBe('project-b');
   expect(host.commands.find(command=>command.type==='thread.create')?.payload.projectId).toBe('project-b');expect(host.workspaceCommands.filter(command=>command.type==='workspace.project.connect')).toEqual([]);expect(host.commands.some(command=>command.type==='message.send')).toBe(false);
   expect(await first.locator('textarea[aria-label="Message"]').inputValue()).toBe('Keep the started conversation draft');expect(host.errors).toEqual([]);
  }finally{await page.close();}
 },30000);







 it('shows installed generic workspaces without replacing the personal workspace bar',async()=>{
  const absent=await fixture();try{expect(await absent.page.getByRole('button',{name:'Company',exact:true}).count()).toBe(0);expect(await absent.page.getByRole('button',{name:'Studio',exact:true}).count()).toBe(0);}finally{await absent.page.close();}
  const plugin:PluginManifest={id:'sample-visuals',name:'Sample visuals',version:'1.0.0',apiVersion:1,compatibleGenVersions:'>=0.6.5 <0.7.0',frontendEntry:'frontend/index.html',hostEntry:'host/index.mjs',workspaces:[{id:'studio',title:'Studio',entryView:'map',defaultLayout:'studio'}]};
  const present=await fixture({plugins:[plugin],deferPluginFlush:true});try{
   const studio=present.page.getByRole('button',{name:'Studio',exact:true});expect(await studio.count()).toBe(1);await studio.click();const frame=present.page.getByTitle('Studio',{exact:true});await frame.waitFor({state:'visible'});expect(await frame.getAttribute('sandbox')).toBe('allow-scripts');await pw(frame).toHaveAttribute('src',/&workspace=studio&view=map/);
   const scoped=await (await frame.elementHandle())!.contentFrame();if(!scoped)throw Error('The Studio iframe is unavailable.');try{await scoped.waitForFunction(()=>(window as any).fixtureConnected===true,null,{timeout:pluginFrameReadyTimeout});}catch(cause){const childState=await scoped.evaluate(()=>({connected:(window as any).fixtureConnected,events:(window as any).fixtureEvents,readyState:document.readyState,url:location.href,scripts:[...document.scripts].map(node=>node.textContent?.slice(0,160)),html:document.documentElement.outerHTML.slice(0,500)})).catch(String);const parentLog=await present.page.evaluate(()=>(window as any).__pluginMessageLog).catch(String);console.log('plugin frame connection diagnostics',JSON.stringify({childState,parentLog,consoleMessages:present.consoleMessages}));throw cause;}await present.page.getByRole('navigation',{name:'Installed plug-ins',exact:true}).getByRole('button',{name:'Sample visuals',exact:true}).click();await scoped.waitForFunction(()=>(window as any).fixtureFlushPending.length>0,null,{timeout:pluginFrameReadyTimeout});expect(await frame.isVisible()).toBe(true);expect(await studio.getAttribute('aria-pressed')).toBe('true');expect(await present.page.getByTitle('Sample visuals',{exact:true}).count()).toBe(0);await scoped.evaluate(()=>(window as any).releaseFixtureFlush());
   const conversationFrame=present.page.getByTitle('Sample visuals',{exact:true});await conversationFrame.waitFor({state:'visible'});expect(await frame.isVisible()).toBe(false);
   const conversation=await (await conversationFrame.elementHandle())!.contentFrame();if(!conversation)throw Error('The plug-in conversation iframe is unavailable.');try{await conversation.waitForFunction(()=>(window as any).fixtureConnected===true,null,{timeout:pluginFrameReadyTimeout});}catch(cause){const childState=await conversation.evaluate(()=>({connected:(window as any).fixtureConnected,events:(window as any).fixtureEvents,readyState:document.readyState,url:location.href,scripts:[...document.scripts].map(node=>node.textContent?.slice(0,160)),html:document.documentElement.outerHTML.slice(0,500)})).catch(String);const parentLog=await present.page.evaluate(()=>(window as any).__pluginMessageLog).catch(String);console.log('conversation plug-in frame connection diagnostics',JSON.stringify({childState,parentLog,consoleMessages:present.consoleMessages}));throw cause;}
   const workspace=present.page.getByRole('button',{name:'Workspace',exact:true});expect(await workspace.isVisible()).toBe(true);await workspace.click();await present.page.locator('.shell-workarea').getByRole('textbox',{name:'Message',exact:true}).first().waitFor({state:'visible'});expect(await present.page.locator('.split-workspace').count()).toBeGreaterThan(0);expect(present.errors).toEqual([]);
   }finally{await present.page.close();}
 },pluginWorkspaceTestTimeout);

 it('defaults ordinary Workspace to the shared split plane without a pre-seeded split mode (T02/R02)',async()=>{
  const host=await fixture({mode:'default'}),{page}=host;try{
   expect(await page.locator('.split-workspace').count()).toBeGreaterThan(0);
   const main=page.locator('[data-split-view="thread:thread-a"]');
   await main.getByRole('textbox',{name:'Message',exact:true}).waitFor({state:'visible'});
   expect(await main.textContent()).toContain('First transcript only');
   expect(await main.textContent()).not.toContain('Second transcript only');
   expect(host.errors).toEqual([]);
  }finally{await page.close();}
 },30000);

 it('a browser dock shares the tool width budget and preserves chat space',async()=>{
  const{page}=await fixture({width:1440,height:900,mode:'chat'});
  try{
   await page.getByRole('button',{name:'Open workspace panel',exact:true}).click();
   await page.evaluate(()=>{const slot=document.createElement('section');slot.className='desktop-browser-dock';slot.setAttribute('aria-label','Synthetic browser geometry');slot.textContent='Browser slot geometry';(document.querySelector('.workspace-tools')??document.querySelector('.shell-workarea'))!.appendChild(slot);});
   const boxes=await page.evaluate(()=>{const box=(selector:string)=>{const a=document.querySelector(selector)!.getBoundingClientRect();return{x:a.x,y:a.y,right:a.right,bottom:a.bottom,width:a.width};};return{chat:box('.split-root-workarea'),panel:box('.workspace-right'),browser:box('.desktop-browser-dock'),owner:box('.shell-workarea')};});
   expect(boxes.chat.width).toBeGreaterThanOrEqual(420);expect(boxes.chat.right).toBeLessThanOrEqual(boxes.panel.x);
   expect(boxes.browser.right).toBeLessThanOrEqual(boxes.owner.right+1);expect(boxes.browser.y).toBeGreaterThanOrEqual(boxes.panel.bottom);
  }finally{await page.close();}
 },20000);
 it('artifacts stay inside the plane conversation without horizontal overflow (T02)',async()=>{
  const{page}=await fixture({mode:'chat'});
  try{
   const artifact=page.locator('[data-split-view="thread:thread-a"] .artifact').first();await artifact.waitFor({state:'visible'});
   const original=await artifact.elementHandle();await page.waitForTimeout(150);
   const bounds=await page.evaluate(()=>{const a=document.querySelector('[data-split-view="thread:thread-a"] .artifact')!.getBoundingClientRect();const c=document.querySelector('[data-split-view="thread:thread-a"]')!.getBoundingClientRect();return{artifact:{x:a.x,right:a.right,y:a.y,bottom:a.bottom},view:{x:c.x,right:c.right,y:c.y,bottom:c.bottom},overflow:document.documentElement.scrollWidth-innerWidth};});
   expect(bounds.artifact.x).toBeGreaterThanOrEqual(bounds.view.x-1);expect(bounds.artifact.right).toBeLessThanOrEqual(bounds.view.right+1);
   expect(bounds.overflow).toBeLessThanOrEqual(1);
   expect(await artifact.evaluate((node,old)=>node===old,original)).toBe(true);
  }finally{await page.close();}
 },20000);
 for(const size of [{width:1920,height:1080},{width:1440,height:900},{width:1024,height:768}])it(`panel bounds retain chat and title bar at drag extremes ${size.width}x${size.height}`,async()=>{
  const{page}=await fixture({...size,mode:'chat'});
  try{
   await page.getByRole('button',{name:'Open workspace panel',exact:true}).click();
   const separator=page.getByRole('separator',{name:'Resize workspace panel',exact:true});
   for(const end of [1,size.width-1]){
    const handle=(await separator.boundingBox())!;await page.mouse.move(handle.x+handle.width/2,handle.y+30);await page.mouse.down();await page.mouse.move(end,handle.y+30,{steps:5});await page.mouse.up();
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const boxes=await page.evaluate(()=>{const box=(selector:string)=>{const a=document.querySelector(selector)!.getBoundingClientRect();return{x:a.x,y:a.y,right:a.right,bottom:a.bottom,width:a.width,height:a.height};};return{chat:box('.split-root-workarea'),panel:box('.workspace-right'),owner:box('.shell-workarea'),title:box('.workspace-switcher'),overflow:document.documentElement.scrollWidth-innerWidth};});
    expect(boxes.chat.width).toBeGreaterThanOrEqual(420);expect(boxes.panel.width).toBeLessThanOrEqual(Math.min(720,boxes.owner.width-426)+1);
    expect(boxes.chat.right).toBeLessThanOrEqual(boxes.panel.x);expect(boxes.panel.y).toBeGreaterThanOrEqual(boxes.title.bottom);
    expect(boxes.panel.right).toBeLessThanOrEqual(boxes.owner.right+1);expect(boxes.overflow).toBeLessThanOrEqual(1);
   }
   expect(await page.getByRole('button',{name:'Maximize workspace panel',exact:true}).count()).toBe(0);
  }finally{await page.close();}
 },30000);
 it('keeps stacked conversation composers accessible in a wide, short workspace',async()=>{
  const{page}=await fixture({axis:'vertical'});
  try{
   const root=page.locator('.split-workspace').first();
   const first=root.locator('[data-split-view="thread:thread-a"]').getByRole('textbox',{name:'Message',exact:true});
   const second=root.locator('[data-split-view="thread:thread-b"]').getByRole('textbox',{name:'Message',exact:true});
   await pw(first).toBeInViewport();
   await pw(second).toBeInViewport();
   await first.click();
   await first.fill('Draft before the window shrinks');

   await page.setViewportSize({width:1600,height:380});
   const area=root.getByRole('combobox',{name:'Active workspace area',exact:true});
   await pw(area).toBeVisible();
   await pw(first).toBeInViewport({ratio:1});
   await area.click();
   await page.getByRole('option',{name:'Second investigation',exact:true}).click();
   await pw(second).toBeInViewport({ratio:1});

   await page.setViewportSize({width:1600,height:1000});
   await pw(first).toBeInViewport();
   await pw(second).toBeInViewport();
   await pw(first).toHaveValue('Draft before the window shrinks');
  }finally{await page.close();}
 },30000);
 it('panel bounds stack tools below chat in a narrow workarea',async()=>{
  const{page}=await fixture({width:900,height:700,mode:'chat'});
  try{
   await page.getByRole('button',{name:'Open workspace panel',exact:true}).click();
   const boxes=await page.evaluate(()=>{const box=(selector:string)=>{const a=document.querySelector(selector)!.getBoundingClientRect();return{x:a.x,y:a.y,right:a.right,bottom:a.bottom,width:a.width,height:a.height};};return{chat:box('.split-root-workarea'),panel:box('.workspace-right'),owner:box('.shell-workarea'),title:box('.workspace-switcher')};});
   expect(boxes.panel.y).toBeGreaterThanOrEqual(boxes.chat.bottom);expect(boxes.panel.bottom).toBeLessThanOrEqual(boxes.owner.bottom+1);
   expect(boxes.panel.height).toBeLessThanOrEqual(boxes.owner.height*.45+1);expect(boxes.chat.height).toBeGreaterThanOrEqual(240);
   expect(boxes.panel.y).toBeGreaterThanOrEqual(boxes.title.bottom);
  }finally{await page.close();}
 },20000);
 it('keeps jump-to-latest inside the conversation frame clear of the composer and exposes chat landmarks (UI-001/UI-006 verification)',async()=>{
  const{page,publish}=await fixture({mode:'default',singleThread:true,transcriptLength:80});
  try{
   const scroller=page.locator('.conversation-scroll').first();
   await pw(scroller).toBeVisible();
   await pw(page.getByText('Transcript entry 80', {exact:false}).first()).toBeVisible();
   // UI-006 landmark evidence: the chat surface is a named main landmark, the
   // transcript scroll region is named, and the composer input is labelled.
   await pw(page.getByRole('main',{name:'Chat',exact:true}).first()).toBeVisible();
   await pw(page.getByRole('textbox',{name:'Message',exact:true}).first()).toBeVisible();
   const scrollName=await scroller.evaluate(node=>(node as HTMLElement).getAttribute('aria-label'));
   expect(scrollName).toBe('Conversation');

   await scroller.evaluate(node=>{(node as HTMLElement).scrollTop=0;node.dispatchEvent(new Event('scroll'));});
   await publish();
   const jump=page.getByRole('button',{name:'Jump to latest',exact:true});
   await pw(jump).toBeVisible();
   const boxes=await page.evaluate(()=>{
    const box=(selector:string)=>{const node=document.querySelector(selector);if(!node)return null;const rect=node.getBoundingClientRect();return{x:rect.x,y:rect.y,right:rect.right,bottom:rect.bottom,width:rect.width,height:rect.height};};
    return{jump:box('.jump-latest'),composer:box('.composer-dock'),frame:box('.conversation-frame')};
   });
   expect(boxes.jump).not.toBeNull();expect(boxes.composer).not.toBeNull();expect(boxes.frame).not.toBeNull();
   const j=boxes.jump!,c=boxes.composer!,f=boxes.frame!;
   // UI-001: the control must stay inside the conversation frame and never
   // intersect the composer dock (whose chips live inside the dock rectangle).
   expect(j.bottom).toBeLessThanOrEqual(f.bottom+1);
   expect(j.y).toBeGreaterThanOrEqual(f.y-1);
   const intersects=!(j.bottom<=c.y||j.y>=c.bottom||j.right<=c.x||j.x>=c.right);
   expect(intersects).toBe(false);
  }finally{await page.close();}
 },30000);
});
