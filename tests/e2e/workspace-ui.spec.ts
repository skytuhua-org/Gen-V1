import {test,expect,type Page} from '@playwright/test';
import {resolve} from 'node:path';
import {taskFixture,serveTaskFixture} from './task-interface-fixture';
import type {WorkspaceEnvelope} from '../../packages/contracts/workspace';

const fixtureModule='/@fs/'+encodeURI(resolve(import.meta.dirname,'workspace-app-fixture.tsx').replaceAll('\\','/'));

async function pendingReads(page:Page){
 await page.addInitScript(()=>{
  const w=window as any,original=window.fetch,calls:any[]=[];w.__pendingWorkspaceReads=calls;
  window.fetch=(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
   if(url.pathname!=='/api/models')return original(input,init);
   const signal=init?.signal,call={id:calls.length,url:url.pathname+url.search,hasSignal:Boolean(signal),aborted:false,completed:false,complete:(_value?:unknown)=>{}};calls.push(call);
   return new Promise<Response>((accept,reject)=>{
    const abort=()=>{call.aborted=true;reject(new DOMException('Read cancelled','AbortError'));};
    call.complete=value=>{if(call.aborted||call.completed)return;call.completed=true;signal?.removeEventListener('abort',abort);accept(Response.json(value??{models:[{id:'test/model',provider:'test',name:'Retained model'}]}));};
    if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
   });
  };
 });
 return()=>page.evaluate(()=>(window as any).__pendingWorkspaceReads.map(({id,url,hasSignal,aborted,completed}:any)=>({id,url,hasSignal,aborted,completed})) as {id:number;url:string;hasSignal:boolean;aborted:boolean;completed:boolean}[]);
}
async function fixture(page:Page){
 await page.addInitScript(()=>localStorage.setItem('harness:selected-thread','task-thread'));
 const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Unused artifact fixture'}}}});
 snapshot.artifacts=[];snapshot.userStates=[];snapshot.settings.theme='dark';
 snapshot.threads[0]={...snapshot.threads[0],title:'Main investigation',projectId:'project'};
 const host=await serveTaskFixture(page,snapshot);
 const envelope:WorkspaceEnvelope={projects:[],state:{version:1,revision:0,activeCanvasId:'canvas',canvases:[{version:1,id:'canvas',name:'Workspace',preset:'workspace',viewport:{x:0,y:0,zoom:1},panels:[],filter:'active',projectIds:[]}],profiles:[],disabledKinds:[],integrations:{}}};
 await page.route('**/api/workspace',route=>route.fulfill({json:envelope}));
 await page.route('**/workspace-app-check',route=>route.fulfill({contentType:'text/html',body:`<html><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${fixtureModule}');</script></body></html>`}));
 await page.goto('/workspace-app-check');
 await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeVisible();
 return host;
}
async function openSurface(page:Page,name:string){
 await page.getByRole('button',{name:'Open workspace panel',exact:true}).click();
 const panel=page.getByRole('region',{name:'Workspace panel',exact:true});
 await panel.getByRole('region',{name:'Side panel surfaces',exact:true}).getByRole('button',{name,exact:true}).click();
 await expect(panel.getByRole('tab',{name,exact:true})).toHaveAttribute('aria-selected','true');
 return panel;
}

test('project picker offers a list, search and Add project',async({page})=>{
 await fixture(page);
 await page.getByRole('button',{name:/Select project$/}).click();
 const picker=page.getByRole('dialog',{name:'Select project',exact:true});
 await expect(picker.getByRole('combobox',{name:'Search projects'})).toBeFocused();
 await expect(picker.getByRole('region',{name:'Project overview',exact:true})).toHaveCount(0);
 await expect(picker.getByRole('option',{name:'No project',exact:true})).toBeVisible();await expect(picker.getByRole('button',{name:'Add project',exact:true})).toBeEnabled();
 await page.keyboard.press('Escape');await expect(picker).toBeHidden();await expect(page.getByRole('button',{name:/Select project$/})).toBeFocused();
});
test('closing Settings cancels its pending catalog read and leaves the conversation read alive',async({page})=>{
 const reads=await pendingReads(page);await fixture(page);
 await expect.poll(async()=>(await reads()).filter(read=>read.url.includes('threadId=task-thread')).length).toBe(1);
 const settings=page.locator('.sidebar-footer').getByRole('button',{name:'Settings',exact:true});await settings.click();
 const dialog=page.getByRole('dialog',{name:'Settings',exact:true});await expect(dialog).toBeVisible();
 await expect.poll(async()=>(await reads()).filter(read=>read.url==='/api/models?refresh=1').length).toBe(1);
 await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
 await expect.poll(async()=>(await reads()).find(read=>read.url==='/api/models?refresh=1')?.aborted).toBe(true);
 expect((await reads()).filter(read=>read.url.includes('threadId=task-thread')).every(read=>!read.aborted)).toBe(true);
 await expect(settings).toBeFocused();
 await page.evaluate(()=>(window as any).__pendingWorkspaceReads.filter((read:any)=>!read.aborted).forEach((read:any)=>read.complete()));
 await expect(page.locator('.model-picker-trigger')).toContainText('Retained model');
 await expect(page.getByRole('alert')).toHaveCount(0);
});
test('Git history file diff failure alerts and retries the patch read (#2769)',async({page})=>{
 await fixture(page);
 let fileAttempts=0;const file={path:'src/fixture.ts',status:'M',untracked:false,additions:1,deletions:1};
 await page.route('**/api/projects/project/checkpoints/capability**',route=>route.fulfill({json:{available:false}}));
 await page.route('**/api/projects/project/git**',route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/git'))return route.fulfill({json:{projectId:'project',threadId:'task-thread',workingCopyId:'work-one',head:'a'.repeat(40),revision:'rev-one',branch:'main',gitWrite:false,files:[],diff:'',stagedDiff:''}});
  if(path.endsWith('/git/history'))return route.fulfill({json:{snapshotId:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',branch:'main',headOid:'a'.repeat(40),upstreamRef:null,commits:[{oid:'a'.repeat(40),subject:'Fixture commit',author:'Fixture author',authoredAt:'2026-11-10T18:42:00Z',filesChanged:1,pushState:'unknown'}],nextCursor:null}});
  if(path.endsWith('/git/history/commit'))return route.fulfill({json:{comparisonId:'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',oid:'a'.repeat(40),parentOid:null,basis:'root',files:[file],filesTruncated:false}});
  if(path.endsWith('/git/history/file')){
   fileAttempts++;
   if(fileAttempts===1)return route.fulfill({status:500,json:{error:{code:'HTTP_ERROR',message:'Synthetic patch failure'}}});
   return route.fulfill({json:{comparisonId:'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',file,state:'text',text:'--- a/src/fixture.ts\n+++ b/src/fixture.ts\n@@ -1 +1 @@\n-old\n+new'}});
  }
  return route.fulfill({status:404,json:{error:{code:'NOT_FOUND',message:'Unexpected fixture route'}}});
 });
 const shell=await openSurface(page,'Diff');
 await shell.getByRole('button',{name:'Git history',exact:true}).click();
 await shell.getByRole('button',{name:/Open commit Fixture commit/}).click();
 await shell.getByRole('button',{name:/Open diff for src\/fixture\.ts/}).click();
 await expect(shell.getByRole('alert')).toContainText('Synthetic patch failure');
 expect(fileAttempts).toBe(1);
 await shell.getByRole('button',{name:'Retry',exact:true}).click();
 await expect.poll(()=>fileAttempts).toBe(2);
 await expect(shell.locator('.unified-diff')).toContainText('+new');
});
test('Git history changed-file rows expose a rotating disclosure affordance (#2771)',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 await fixture(page);
 const file={path:'src/fixture.ts',status:'M',untracked:false,additions:1,deletions:1};
 await page.route('**/api/projects/project/checkpoints/capability**',route=>route.fulfill({json:{available:false}}));
 await page.route('**/api/projects/project/git**',route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/git'))return route.fulfill({json:{projectId:'project',threadId:'task-thread',workingCopyId:'work-one',head:'a'.repeat(40),revision:'rev-one',branch:'main',gitWrite:false,files:[],diff:'',stagedDiff:''}});
  if(path.endsWith('/git/history'))return route.fulfill({json:{snapshotId:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',branch:'main',headOid:'a'.repeat(40),upstreamRef:null,commits:[{oid:'a'.repeat(40),subject:'Fixture commit',author:'Fixture author',authoredAt:'2026-11-10T18:42:00Z',filesChanged:1,pushState:'unknown'}],nextCursor:null}});
  if(path.endsWith('/git/history/commit'))return route.fulfill({json:{comparisonId:'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',oid:'a'.repeat(40),parentOid:null,basis:'root',files:[file],filesTruncated:false}});
  if(path.endsWith('/git/history/file'))return route.fulfill({json:{comparisonId:'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',file,state:'text',text:'--- a/src/fixture.ts\n+++ b/src/fixture.ts\n@@ -1 +1 @@\n-old\n+new'}});
  return route.fulfill({status:404,json:{error:{code:'NOT_FOUND',message:'Unexpected fixture route'}}});
 });
 const shell=await openSurface(page,'Diff');
 await shell.getByRole('button',{name:'Git history',exact:true}).click();
 await shell.getByRole('button',{name:/Open commit Fixture commit/}).click();
 const toggle=shell.locator('.git-history-files .git-history-row').first(),chevron=toggle.locator('.git-history-row-chevron');
 await expect(toggle).toBeVisible();await expect(toggle).toHaveAttribute('aria-label','Open diff for src/fixture.ts');await expect(toggle).not.toHaveAttribute('aria-expanded');
 await expect(chevron).toBeAttached();
 const motion=await chevron.evaluate(node=>({transform:getComputedStyle(node).transform,property:getComputedStyle(node).transitionProperty,duration:getComputedStyle(node).transitionDuration}));
 expect(motion.transform).toBe('none');expect(motion.property==='none'||motion.duration==='0s').toBe(true);
 await toggle.click();
 await expect(toggle).toHaveAttribute('aria-label','Close diff for src/fixture.ts');await expect(toggle).toHaveAttribute('aria-expanded','true');
 expect(await chevron.evaluate(node=>getComputedStyle(node).transform)).not.toBe('none');
 await expect(shell.locator('.unified-diff')).toContainText('+new');
 await toggle.click();
 await expect(toggle).toHaveAttribute('aria-label','Open diff for src/fixture.ts');await expect(toggle).not.toHaveAttribute('aria-expanded');
 expect(await chevron.evaluate(node=>getComputedStyle(node).transform)).toBe('none');
});
test('side panel tabs close by button, middle-click and Delete, and an empty panel lists its surfaces',async({page})=>{
 await fixture(page);
 const panel=await openSurface(page,'Files'),surfaces=panel.getByRole('region',{name:'Side panel surfaces',exact:true}),tab=(name:string)=>panel.getByRole('tab',{name,exact:true});
 for(const name of ['Diff','Notes','Plan']){await panel.getByRole('button',{name:'Add surface',exact:true}).click();await page.getByRole('menuitemcheckbox',{name,exact:true}).click();await expect(tab(name)).toBeFocused();}
 await tab('Files').hover();
 await panel.getByRole('button',{name:'Close Files tab',exact:true}).click();
 await expect(tab('Files')).toHaveCount(0);await expect(tab('Plan')).toHaveAttribute('aria-selected','true');await expect(tab('Plan')).toBeFocused();
 await page.keyboard.press('Delete');
 await expect(tab('Plan')).toHaveCount(0);await expect(tab('Notes')).toHaveAttribute('aria-selected','true');await expect(tab('Notes')).toBeFocused();
 await tab('Diff').click({button:'middle'});
 await expect(tab('Diff')).toHaveCount(0);await expect(surfaces).toHaveCount(0);
 await tab('Notes').focus();await page.keyboard.press('Delete');
 await expect(panel.getByRole('tab')).toHaveCount(0);await expect(surfaces).toBeVisible();await expect(panel).toBeFocused();
});
