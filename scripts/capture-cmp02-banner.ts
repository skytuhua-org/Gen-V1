// CMP02 banner evidence capture: simultaneous workspace banners (notice + error)
// through the genuine widget discard-release failure channel, recorded in msedge
// at 1920x1080/30fps H.264. Harness ported from tests/e2e/frontend.spec.ts host().
// Usage: node node_modules/tsx/dist/cli.mjs scripts/capture-cmp02-banner.ts <outdir> [--zoom 1] [--theme dark]
import {sha256Hex} from './hashing.ts';
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium, type Page} from '@playwright/test';
import {build} from 'esbuild';
import {widgetShellDocument} from '../packages/widgets/document';
import {WIDGET_WORKER_CSP} from '../packages/widgets/protocol';
import {serveTaskSplitLayout} from '../tests/e2e/task-interface-fixture';
import type {ArtifactRecord, HostCommand, Snapshot, Thread} from '../packages/contracts';

const outdir=process.argv[2];
if(!outdir)throw new Error('usage: capture-cmp02-banner.ts <outdir>');
mkdirSync(outdir,{recursive:true});
const arg=(name:string,fallback:string)=>{const index=process.argv.indexOf('--'+name);return index>=0?process.argv[index+1]!:fallback;};
const zoom=Number(arg('zoom','1'));
const theme=arg('theme','dark');
const shape=arg('shape','full'); // full|narrow|short
const sha=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim();
const timestamp='2026-10-29T23:00:00.000Z';

function thread(id:string,title:string):Thread{
 return {id,title,projectName:null,createdAt:timestamp,updatedAt:timestamp,status:'ready',epoch:0,runId:null,modelId:'test/model',sessionPath:'test-session'};
}
function widgetSnapshot():Snapshot{
 const artifact:ArtifactRecord={
  id:'artifact-one',threadId:'one',messageId:'assistant-one',title:'Review workspace',purpose:'Explicit synthetic protocol fixture',kind:'widget',revision:1,spec:null,bindings:{},actions:{},
  widget:{hash:'fixture-hash',html:`<label>Widget note<input id="note" aria-label="Widget note"></label><output id="receipt"></output><script>
    let edited=false;
    harness.onUpdate(h=>{if(!edited)document.getElementById('note').value=h.state.note||'';});
    document.getElementById('note').oninput=()=>{edited=true;harness.setDirty(true);};
  </script>`,inputSchema:{type:'object'},eventSchema:{type:'object'},stateSchema:{type:'object',required:['note'],properties:{note:{type:'string'}},additionalProperties:false},stateSchemaVersion:1},
  stateId:'state-one',lifecycle:'active',placement:'inline',pinned:false,catalogVersion:'1.0.0',createdAt:timestamp,updatedAt:timestamp,
 };
 return {
  seq:1,threads:[thread('one','First task'),thread('two','Second task')],activeThreadId:'one',
  messages:[{id:'assistant-one',threadId:'one',role:'assistant',content:'Review the source-backed records below.',createdAt:timestamp,runId:null}],
  artifacts:[artifact],userStates:[{id:'state-one',threadId:'one',revision:0,schemaVersion:1,values:{note:'Original checkpoint'}}],data:[],requests:[],operations:[],resources:[],usage:{},
  settings:{theme:'system',modelId:'test/model'},
 };
}

const workerBundle=build({entryPoints:['packages/widgets/worker.ts'],bundle:true,platform:'browser',format:'iife',write:false});

async function host(page:Page,initial:Snapshot){
 const state={snapshot:initial,commands:[] as HostCommand[],failRelease:false,mounts:0,bootstraps:0,expired:false,leases:new Map<string,string>()};
 await page.addInitScript(`
  var streams=[];
  class MockEventSource extends EventTarget{
   constructor(){super();streams.push(this);var s=this;queueMicrotask(function(){s.onopen&&s.onopen();});}
   close(){var index=streams.indexOf(this);if(index>=0)streams.splice(index,1);}
  }
  Object.defineProperty(window,'EventSource',{value:MockEventSource});
  window.__emitWorkspace=function(seq){streams.forEach(function(stream){stream.dispatchEvent(new MessageEvent('workspace',{data:JSON.stringify({seq:seq,id:'event-'+seq,type:'test',threadId:null,payload:{},occurredAt:new Date().toISOString()})}));});};
 `);

 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url());
  if(url.pathname==='/api/bootstrap'){state.bootstraps++;return route.fulfill({json:{csrfToken:'test-csrf-token',widgetOrigin:'http://localhost:4318'}});}
  if(url.pathname==='/api/models')return route.fulfill({json:{models:[{id:'test/model',provider:'test',name:'Test model'}]}});
  if(url.pathname==='/api/snapshot')return route.fulfill({json:state.snapshot});
  if(url.pathname==='/api/shell-settings')return route.fulfill({json:state.snapshot.settings});
  if(url.pathname==='/api/plugins')return route.fulfill({json:{plugins:[]}});
  if(url.pathname==='/api/workspace')return route.fulfill({json:{projects:[],state:{version:1,revision:0,activeCanvasId:'workspace',canvases:[{id:'workspace',name:'Workspace',preset:'workspace',version:1,panels:[],filter:'active',projectIds:[],viewport:{x:0,y:0,zoom:1}}],profiles:[],disabledKinds:[],integrations:{}}}});
  if(url.pathname.endsWith('/mount')){
   state.mounts++;
   const artifact=state.snapshot.artifacts.find(item=>item.id===url.pathname.split('/')[3])!;
   return route.fulfill({json:{url:`http://localhost:4318/widget/${artifact.id}/${artifact.revision}?ticket=test-${state.mounts}#token=token-${state.mounts}&mountId=mount-${state.mounts}`,token:`token-${state.mounts}`,mountId:`mount-${state.mounts}`,revision:artifact.revision}});
  }
  if(url.pathname.endsWith('/source'))return route.fulfill({body:JSON.stringify(state.snapshot.artifacts[0]?.spec??{})});
  if(url.pathname.startsWith('/api/session-branches/'))return route.fulfill({json:{enabled:{branch:false,import:false},capabilities:{inspect:'SUPPORTED',quote:'SUPPORTED',nativeFork:'UNSUPPORTED',adapters:[]},captures:[],branch:null,children:[],imports:[]}});
  if(/^\/api\/threads\/[^/]+\/tool-programs$/.test(url.pathname))return route.fulfill({json:{programs:[],kernels:[],available:{javascript:false,python:false,replay:false},resetNotice:''}});
  const workbench=url.pathname.match(/^\/api\/workbench\/threads\/([^/]+)(\/inputs)?$/);
  if(workbench){
   const owner=state.snapshot.threads.find(item=>item.id===workbench[1]);
   const logicalOwner={threadId:workbench[1],projectId:owner?.projectId??null,workspaceId:owner?.workspaceId??null};
   return route.fulfill({json:workbench[2]?{logicalOwner,inputs:[]}:{logicalOwner,enabled:false,sources:[],sourceCapabilities:[]}});
  }
  if(/^\/api\/threads\/[^/]+\/verification$/.test(url.pathname))return route.fulfill({json:{seq:state.snapshot.seq,verification:{workflow:null,label:null,staleBanner:false,summary:{verified:0,failed:0,unverified:0,blocked:0,missing:[]},rows:[],findings:{rows:[],omitted:0},securityFindings:{items:[],truncated:false,invalid:0}}}});
  if(url.pathname!=='/api/commands')return route.fulfill({status:404,json:{error:{code:'NOT_FOUND',message:'Unknown test API route.'}}});
  const cmd=route.request().postDataJSON() as HostCommand;
  state.commands.push(cmd);
  const p=cmd.payload as Record<string,unknown>;let result:unknown={};
  if(cmd.type==='edit.begin'){
   const owner=state.leases.get(String(p.stateId));
   if(owner&&owner!==p.clientId)return route.fulfill({status:409,json:{error:{code:'USER_EDIT_CONFLICT',message:'Another client owns this edit.'}}});
   state.leases.set(String(p.stateId),String(p.clientId));
  }
  if(cmd.type==='edit.end'&&state.failRelease)return route.fulfill({status:409,json:{error:{code:'USER_EDIT_CONFLICT',message:'Lease release failed; retain your draft.'}}});
  if(cmd.type==='edit.end'&&state.leases.get(String(p.stateId))===p.clientId)state.leases.delete(String(p.stateId));
  if(cmd.type==='state.save'||cmd.type==='widget.checkpoint'){
   const record=state.snapshot.userStates.find(item=>item.id===(p.stateId??state.snapshot.artifacts.find(item=>item.id===p.artifactId)?.stateId))!;
   if(cmd.type==='widget.checkpoint'&&state.leases.get(record.id)!==p.clientId)return route.fulfill({status:409,json:{error:{code:'EDIT_LEASE_REQUIRED',message:'Checkpoint must own the edit lease.'}}});
   if((p.baseRevision??p.baseStateRevision)!==record.revision)return route.fulfill({status:409,json:{error:{code:'STALE_USER_STATE',message:'Revision mismatch.'}}});
   record.values=p.values as Record<string,unknown>;record.revision++;result=record;
  }
  if(cmd.type==='message.send')state.snapshot.messages.push({id:`message-${state.commands.length}`,threadId:cmd.threadId!,role:'user',content:String(p.content),createdAt:timestamp,runId:null});
  state.snapshot.seq++;
  await route.fulfill({json:{commandId:cmd.id,eventSeq:state.snapshot.seq,result}});
  await page.evaluate(seq=>(window as unknown as {__emitWorkspace:(seq:number)=>void}).__emitWorkspace(seq),state.snapshot.seq);
 });
 await page.route('http://localhost:4318/widget/**',async route=>{
  const id=new URL(route.request().url()).pathname.split('/')[2];
  return route.fulfill({contentType:'text/html',body:widgetShellDocument(id)});
 });
 await page.route('**/widget-runtime/worker.js',async route=>route.fulfill({contentType:'text/javascript',headers:{'Content-Security-Policy':WIDGET_WORKER_CSP,'X-Content-Type-Options':'nosniff'},body:Buffer.from((await workerBundle).outputFiles[0]!.contents)}));
 await serveTaskSplitLayout(page,state.snapshot);
 return state;
}

const port=5541;
function startServer():ChildProcess{
 const vite=join('node_modules','.bin','vite.CMD');
 const child=spawn(existsSync(vite)?vite:'pnpm',existsSync(vite)?['--host','127.0.0.1','--port',String(port),'--strictPort']:['exec','vite','--host','127.0.0.1','--port',String(port),'--strictPort'],{stdio:'ignore',shell:process.platform==='win32'});
 child.on('error',err=>{console.error('vite spawn failed',err);process.exit(1);});
 return child;
}
async function waitServer(timeout=90000){
 const start=Date.now();
 while(Date.now()-start<timeout){
  try{const res=await fetch(`http://127.0.0.1:${port}/`);if(res.status<500)return;}catch{}
  await new Promise(r=>setTimeout(r,500));
 }
 throw new Error('vite server did not start');
}

async function main(){
 const server=startServer();
 try{
  await waitServer();
  const browser=await chromium.launch({channel:'msedge'});
  const context=await browser.newContext({
   viewport:shape==='narrow'?{width:Math.round(820/zoom),height:Math.round(1080/zoom)}:shape==='short'?{width:Math.round(1920/zoom),height:Math.round(560/zoom)}:{width:Math.round(1920/zoom),height:Math.round(1080/zoom)},
   recordVideo:{dir:outdir,size:{width:shape==='narrow'?Math.round(820/zoom):Math.round(1920/zoom),height:shape==='short'?Math.round(560/zoom):Math.round(1080/zoom)}},
   deviceScaleFactor:zoom,
   colorScheme:theme as 'dark'|'light',
  });
  const page=await context.newPage();
  const state=await host(page,widgetSnapshot());
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForTimeout(6000);
  console.log('INIT-TYPE',await page.evaluate(()=>typeof (window as unknown as {__emitWorkspace?:unknown}).__emitWorkspace));
  const probe=await page.evaluate(()=>({artifacts:document.querySelectorAll('.artifact').length,iframes:document.querySelectorAll('iframe').length,iframeCls:[...document.querySelectorAll('iframe')].map(f=>f.className),expandBtns:[...document.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')).filter(Boolean).slice(0,20),errors:document.querySelectorAll('.workspace-error').length,body:document.body.innerText.slice(0,200)}));
  console.log('PROBE',JSON.stringify(probe));
  await page.screenshot({path:outdir+'/probe.png'});
  const frame=page.frameLocator('iframe.widget-frame');
  await frame.getByRole('textbox',{name:'Widget note'}).waitFor({timeout:30000});
  await page.waitForTimeout(2000);
  // Edit the hidden widget in the second conversation, then fail the lease release
  // on discard: the genuine concurrent notice+error banner pair.
  await frame.getByRole('textbox',{name:'Widget note'}).fill('Evidence film edits');
  await page.waitForTimeout(800);
  await page.getByRole('button',{name:'Second task Ready'}).click();
  await page.waitForTimeout(1200);
  state.failRelease=true;
  await page.getByRole('button',{name:'Discard hidden widget edits',exact:true}).click();
  await page.waitForTimeout(2600);
  console.log('BANNERS',await page.locator('.workspace-error').count());
  // Hold the simultaneous stack, then dismiss the error and film the inert exit.
  await page.waitForTimeout(1500);
  const dismiss=page.locator('.workspace-error[role="status"]').getByRole('button',{name:'Dismiss error',exact:true});
  if(await dismiss.count())await dismiss.click();
  await page.waitForTimeout(600);
  // Re-add during the exit so the film also captures the stale-exit survival behavior.
  await page.getByRole('button',{name:'Discard hidden widget edits',exact:true}).click().catch(()=>{});
  await page.waitForTimeout(2600);
  state.failRelease=false;
  await context.close();
  await browser.close();
 }finally{
  server.kill();
 }
 const webms=readdirSync(outdir).filter(f=>f.endsWith('.webm')&&!f.startsWith('cmp02-')).map(f=>join(outdir,f));
 if(!webms.length)throw new Error('no video recorded');
 const webm=webms[0];
 const tag=`cmp02-banner-stack-z${Math.round(zoom*100)}-${theme}${shape!=='full'?'-'+shape:''}`;
 const mp4=join(outdir,`${tag}.mp4`);
 await new Promise<void>((res,rej)=>{
  const ff=spawn('ffmpeg',['-y','-i',webm,'-vf',shape==='full'?(zoom>1?'scale=1920:1080:flags=lanczos':'null'):'pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black','-c:v','libx264','-pix_fmt','yuv420p','-r','30','-an','-movflags','+faststart',mp4],{stdio:'ignore'});
  ff.on('error',rej);
  ff.on('close',code=>code===0?res():rej(new Error('ffmpeg exit '+code)));
 });
 const hash=sha256Hex(readFileSync(mp4));
 writeFileSync(join(outdir,`${tag}.captions.txt`),[
  `CMP02 banner-stack evidence film`,
  `source_sha: ${sha}`,
  `scenario: simultaneous workspace banners through the genuine widget discard-release failure channel; notice+error stack, inert exit, stale-exit survival re-add. browser: msedge channel, theme: ${theme}, deviceScaleFactor: ${zoom}`,
  `format: 1920x1080 30fps H.264, no titles/overlays`,
  `sha256: ${hash}`,
 ].join('\n')+'\n');
 renameSync(webm,join(outdir,`${tag}.webm`));
 console.log('FILM',mp4);
 console.log('SHA256',hash);
}
main().catch(err=>{console.error(err);process.exit(1);});
