import {test,expect,type Locator,type Page} from '@playwright/test';
import {AxeBuilder} from '@axe-core/playwright';
import {createWorkspaceCanvas} from '../../packages/core/workspace-layout';
import type {HostCommand,Thread} from '../../packages/contracts';
import type {WorkspaceEnvelope} from '../../packages/contracts/workspace';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';
import {snapshotServed,warmApp} from './app-ready';

test.beforeAll(async({browser,baseURL})=>{await warmApp(browser,baseURL);});

async function fixture(page:Page,started=false,empty=false,modelsState:'ready'|'empty'|'error'='ready',model?:string){
 const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Fixture content'}}}});
 snapshot.artifacts=[];snapshot.userStates=[];snapshot.settings.theme='dark';if(model)snapshot.settings.modelId=model;
 snapshot.threads[0]={...snapshot.threads[0],title:'Original chat',projectId:'first',projectName:'First project',mode:'build',modelId:model??null,sessionPath:started?'fixture-session':null};
 snapshot.messages=Array.from({length:55},(_,index)=>({id:'message-'+index,threadId:'task-thread',role:'assistant' as const,content:'Original conversation message '+index,runId:null,createdAt:'2026-11-04'}));
 if(empty)snapshot.messages=[];
 const host=await serveTaskFixture(page,snapshot),commands:HostCommand[]=[],workspaceCommands:HostCommand[]=[];
 if(modelsState!=='ready')await page.route('**/api/models**',route=>route.fulfill(modelsState==='error'?{status:500,json:{error:{code:'INTERNAL',message:'Synthetic model catalog unavailable'}}}:{json:{models:[]}}));
  if(model)await page.route(`**/api/models**`,route=>route.fulfill({json:{models:[{id:model,provider:model.split('/')[0],name:'Fixture'}]}}));
 const envelope:WorkspaceEnvelope={projects:[{id:'first',name:'First project',rootPath:'C:/fixture/first',authority:{kind:'local'},createdAt:'2026-11-04T00:00:00.000Z'},{id:'second',name:'Second project',rootPath:'C:/fixture/second',authority:{kind:'local'},createdAt:'2026-11-04T00:00:00.000Z'},{id:'private',name:'Other authority',authority:{kind:'plugin',pluginId:'fixture-plugin',scopeId:'private'},rootPath:'C:/not-personal',createdAt:'2026-11-04T00:00:00.000Z'}],state:{version:1,revision:0,activeCanvasId:'main',canvases:[createWorkspaceCanvas('workspace','Workspace','main')],profiles:[],disabledKinds:[],integrations:{}}};
 await page.route('**/api/workspace',route=>route.fulfill({json:envelope}));
 await page.route('**/api/workspace/commands',async route=>{
  const command=route.request().postDataJSON() as HostCommand;workspaceCommands.push(command);const p=command.payload;
  if(command.type==='workspace.project.connect'){
   const thread=snapshot.threads.find(value=>value.id===p.threadId)!;
   if(thread.runId||thread.sessionPath||thread.workspaceId)return route.fulfill({status:409,json:{error:{code:'PROJECT_BUSY',message:'Start a new chat to use another project.'}}});
   const project=envelope.projects.find(value=>value.rootPath===p.path)!;thread.projectId=project.id;thread.projectName=project.name;
  }
  if(command.type==='workspace.canvas.create'){
   const owner=snapshot.threads.find(value=>value.id===p.threadId),canvas=createWorkspaceCanvas(p.preset as 'research',String(p.name),'canvas-'+envelope.state.canvases.length,owner?{authority:{kind:'local'},threadId:owner.id,projectId:owner.projectId}:undefined);envelope.state.canvases.push(canvas);envelope.state.activeCanvasId=canvas.id;
  }
  if(command.type==='workspace.canvas.select')envelope.state.activeCanvasId=String(p.canvasId);
  if(command.type==='workspace.canvas.viewport'){const canvas=envelope.state.canvases.find(value=>value.id===p.canvasId)!;canvas.viewport={x:Number(p.x),y:Number(p.y),zoom:Number(p.zoom)};}
  envelope.state.revision++;return route.fulfill({json:{commandId:command.id,eventSeq:snapshot.seq,result:envelope}});
 });
 await page.route('**/api/commands',async route=>{
  const command=route.request().postDataJSON() as HostCommand;commands.push(command);let result:unknown={};
  if(command.type==='thread.mode')snapshot.threads.find(value=>value.id===command.threadId)!.mode=command.payload.mode as Thread['mode'];
  else if(command.type==='thread.create'){const sideParentId=typeof command.payload.sideParentId==='string'?command.payload.sideParentId:undefined,projectId=typeof command.payload.projectId==='string'?command.payload.projectId:undefined,created={...snapshot.threads[0],id:sideParentId?'side-thread':'new-thread',title:'New chat',sideParentId,projectId,projectName:projectId?envelope.projects.find(value=>value.id===projectId)?.name??'Conversations':'Conversations',sessionPath:null,workspaceId:undefined,runId:null};snapshot.threads.push(created);result=created;}
  else if(command.type==='resource.revoke'){snapshot.resources=snapshot.resources.filter(resource=>resource.id!==command.payload.resourceId);}
  else return route.fallback();
  snapshot.seq++;return route.fulfill({json:{commandId:command.id,seq:snapshot.seq,result}});
 });
 const served=snapshotServed(page);await page.goto('/');await served;await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();
 return {...host,envelope,commands,workspaceCommands};
}

async function settleAnimations(locator:Locator){
 await locator.evaluate(async root=>{
  const elements=[root,...root.querySelectorAll('*')];
  await Promise.allSettled(elements.flatMap(element=>element.getAnimations().map(animation=>animation.finished)));
 });
}

async function composerGeometry(page:Page){
 return page.locator('.composer').first().evaluate(node=>{
  const measure=(selector:string)=>{const element=node.querySelector(selector);if(!element)return null;const rect=element.getBoundingClientRect(),style=getComputedStyle(element);return{width:rect.width,height:rect.height,visibility:style.visibility,display:style.display};};
  return {clientWidth:node.clientWidth,scrollWidth:node.scrollWidth,controls:{
   attach:measure('.attach-button'),context:measure('.context-button'),send:measure('.send-button'),model:measure('.model-picker-trigger')
  }};
 });
}

test('composer keeps its four controls visible at every width',async({page})=>{
 await fixture(page);
 const minimums={attach:[28,28],context:[28,28],send:[30,30],model:[1,1]} as const;
 for(const width of [320,360,500,700,1000,1440]){
  await page.setViewportSize({width,height:900});
  await expect.poll(async()=>{const geometry=await composerGeometry(page);return geometry.scrollWidth-geometry.clientWidth;}).toBeLessThanOrEqual(1);
  const geometry=await composerGeometry(page);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  for(const key of Object.keys(minimums) as (keyof typeof minimums)[]){
   const control=geometry.controls[key],[minWidth,minHeight]=minimums[key];
   expect(control?.visibility,key).toBe('visible');
   expect(control?.width??0,key).toBeGreaterThanOrEqual(minWidth);
   expect(control?.height??0,key).toBeGreaterThanOrEqual(minHeight);
  }
 }
 await page.setViewportSize({width:700,height:900});
 await page.getByRole('textbox',{name:'Message',exact:true}).focus();
 for(let index=0;index<12;index++){
  await page.keyboard.press('Tab');
  const hiddenFocused=await page.locator('.composer').first().evaluate(node=>{const active=document.activeElement;return active instanceof HTMLElement&&node.contains(active)&&getComputedStyle(active).visibility==='hidden';});
  expect(hiddenFocused).toBe(false);
 }
});

test('composer attachment chips use 24px removal targets without changing global resource chips',async({page})=>{
 const host=await fixture(page);
 host.snapshot.resources=[{id:'attached-notes',threadId:'task-thread',kind:'attachment',path:'C:/fixture/notes.txt',label:'notes.txt',writable:true,createdAt:'2026-11-05T00:00:00Z'}];await host.publish();
 const chip=page.locator('.composer-attachment-band .resource-chip',{hasText:'notes.txt'}),remove=chip.getByRole('button',{name:'Remove resource notes.txt',exact:true});
 await expect(chip).toBeVisible();await expect(remove).toBeVisible();
 await settleAnimations(page.locator('.composer-attachment-band'));
 const chipBox=await chip.boundingBox(),removeBox=await remove.boundingBox();
 expect(chipBox!.height).toBeCloseTo(32,1);expect(removeBox!.width).toBeCloseTo(24,1);expect(removeBox!.height).toBeCloseTo(24,1);
 const outside=await page.evaluate(()=>{
  const chip=document.createElement('span');chip.className='resource-chip';chip.textContent='outside.txt';
  const button=document.createElement('button');button.className='resource-chip-remove';chip.appendChild(button);document.body.appendChild(chip);
  const chipRect=chip.getBoundingClientRect(),buttonRect=button.getBoundingClientRect();chip.remove();
  return{chipHeight:chipRect.height,removeWidth:buttonRect.width,removeHeight:buttonRect.height};
 });
 expect(outside.removeWidth).toBeCloseTo(16,1);expect(outside.removeHeight).toBeCloseTo(16,1);
 await remove.click();
 expect(host.commands.filter(command=>command.type==='resource.revoke').map(command=>command.payload.resourceId)).toEqual(['attached-notes']);
 await expect(chip).toHaveCount(0);
});
for(const modelsState of ['empty','error'] as const)test('empty workspace setup remains actionable with '+modelsState+' models',async({page})=>{
 await fixture(page,false,true,modelsState);
 const hero=page.getByRole('region',{name:'Start a conversation',exact:true});
 await expect(page.locator('.composer-caption:visible').getByRole('button',{name:'Connect a model to start',exact:true})).toHaveCount(0);
 await hero.getByRole('button',{name:'Connect a model',exact:true}).click();
 await expect(page.getByRole('dialog').last()).toContainText(/Models|Providers|Accounts/i);await page.keyboard.press('Escape');
 await page.locator('.composer-project').click();
 await expect(page.getByRole('dialog',{name:'Select project',exact:true})).toBeVisible();
});
test('empty workspace entrance honors every motion policy',async({page})=>{
 await fixture(page,false,true);
 const hero=page.getByRole('region',{name:'Start a conversation',exact:true});
 for(const mode of ['reduced','off']){
  await page.evaluate(mode=>document.documentElement.dataset.motion=mode,mode);
  expect(await hero.evaluate(node=>getComputedStyle(node).transform)).toBe('none');
  expect(await hero.evaluate(node=>getComputedStyle(node).animationName)).toBe(mode==='off'?'none':'empty-workspace-fade');
 }
 await page.evaluate(()=>{document.documentElement.dataset.motion='system';document.querySelectorAll<HTMLElement>('.app-shell').forEach(node=>node.dataset.panelAnimations='false');});
 expect(await hero.evaluate(node=>getComputedStyle(node).animationName)).toBe('none');
 await page.evaluate(()=>document.querySelectorAll<HTMLElement>('.app-shell').forEach(node=>node.dataset.panelAnimations='true'));
 await page.emulateMedia({reducedMotion:'reduce'});
 expect(await hero.evaluate(node=>getComputedStyle(node).animationName)).toBe('empty-workspace-fade');
});

for(const dismissal of ['Cancel','Add resource'] as const)test(`resource picker ${dismissal} preserves a newly focused composer before its deferred frame`,async({page})=>{
 const host=await fixture(page),settings=page.getByRole('button',{name:'Settings',exact:true});
 await settings.click();
 await page.getByRole('dialog',{name:'Settings',exact:true}).getByRole('tab',{name:'Projects and files',exact:true}).click();
 await page.locator('[data-setting-id="project-overview"]').getByRole('button',{name:'Add',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Add a resource',exact:true});await expect(dialog).toBeVisible();
 if(dismissal==='Add resource')await dialog.getByRole('textbox',{name:'Absolute local path',exact:true}).fill('C:/fixture/first');
 // Hold the next frame so a deliberate new focus can occur after the modal
 // unmounts and before the deferred restoration runs. No production timers change.
 await page.evaluate(()=>{
  const original=requestAnimationFrame,callbacks:FrameRequestCallback[]=[];
  window.requestAnimationFrame=callback=>{callbacks.push(callback);return callbacks.length;};
  Object.assign(window,{releaseResourceFrames:()=>{window.requestAnimationFrame=original;for(const callback of callbacks)callback(performance.now());}});
 });
 await dialog.getByRole('button',{name:dismissal,exact:true}).click();await expect(dialog).toHaveCount(0);
 const draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.focus();await expect(draft).toBeFocused();
 await page.evaluate(()=>(window as unknown as {releaseResourceFrames:()=>void}).releaseResourceFrames());
 await expect(draft).toBeFocused();await page.keyboard.insertText('Keep the input after closing the resource picker.');
 await expect(draft).toHaveValue('Keep the input after closing the resource picker.');
 await expect(page.getByRole('button',{name:'Send message',exact:true})).toBeEnabled();
 expect(host.commands.filter(command=>command.type==='resource.grant')).toHaveLength(dismissal==='Add resource'?1:0);
});

test('resource picker keyboard dismissal restores its opener when focus was not moved',async({page})=>{
 await fixture(page);const settings=page.getByRole('button',{name:'Settings',exact:true});await settings.click();
 await page.getByRole('dialog',{name:'Settings',exact:true}).getByRole('tab',{name:'Projects and files',exact:true}).click();
 await page.locator('[data-setting-id="project-overview"]').getByRole('button',{name:'Add',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Add a resource',exact:true});await expect(dialog).toBeVisible();
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(settings).toBeFocused();
});

for(const motion of ['no-preference','reduce'] as const)test(`attachment band exists only for attached resources and preserves input under ${motion}`,async({page})=>{
 await page.emulateMedia({reducedMotion:motion});const host=await fixture(page),draft=page.getByRole('textbox',{name:'Message',exact:true}),original=await draft.elementHandle();
 await draft.fill('Preserve my draft');await expect(page.locator('.composer-attachment-band')).toHaveCount(0);const before=(await page.locator('.composer').boundingBox())!.height;
 host.snapshot.resources.push({id:'project-resource',threadId:'task-thread',kind:'project',path:'C:/fixture/first',label:'First project',writable:false,createdAt:'2026-11-05T00:00:00Z'});await host.publish();
 await expect(page.locator('.composer-attachment-band')).toHaveCount(0);
 host.snapshot.resources.push({id:'attached-notes',threadId:'task-thread',kind:'attachment',path:'C:/fixture/notes.txt',label:'notes.txt',writable:false,createdAt:'2026-11-05T00:00:00Z'});await host.publish();
 await expect(page.locator('.resource-chip',{hasText:'notes.txt'})).toBeVisible();await expect(page.getByRole('group',{name:'Attachments',exact:true})).toBeVisible();await expect.poll(async()=>(await page.locator('.composer').boundingBox())!.height-before).toBeGreaterThanOrEqual(24);
 expect(await draft.evaluate((node,old)=>node===old,original)).toBe(true);await expect(draft).toHaveValue('Preserve my draft');
 await draft.focus();await draft.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,keyCode:229});expect(host.commands.some(value=>value.type==='message.send')).toBe(false);
 host.snapshot.resources=host.snapshot.resources.filter(resource=>resource.id!=='attached-notes');await host.publish();await expect(page.locator('.composer-attachment-band')).toHaveCount(0);
 expect(Math.abs((await page.locator('.composer').boundingBox())!.height-before)).toBeLessThanOrEqual(1);expect(await draft.evaluate((node,old)=>node===old,original)).toBe(true);await expect(draft).toHaveValue('Preserve my draft');
});

test('attachment band reverses an interrupted exit without removing the live row',async({page})=>{
 await page.emulateMedia({reducedMotion:'no-preference'});const host=await fixture(page);
 await page.evaluate(()=>document.documentElement.style.setProperty('--ui-motion-remove','10s'));
 const attachment={id:'attached-notes',threadId:'task-thread',kind:'attachment' as const,path:'C:/fixture/notes.txt',label:'notes.txt',writable:false,createdAt:'2026-11-05T00:00:00Z'};
 host.snapshot.resources=[attachment];await host.publish();const band=page.locator('.composer-attachment-band');await expect(band).toBeVisible();
 host.snapshot.resources=[];await host.publish();await expect(band.locator('.resource-chip[data-leaving]')).toHaveCount(1);await expect(band).toHaveAttribute('data-state','open');
 host.snapshot.resources=[attachment];await host.publish();await expect(band.locator('.resource-chip:not([data-leaving])',{hasText:'notes.txt'})).toHaveCount(1);await expect(band.locator('.resource-chip[data-leaving]')).toHaveCount(0);
 await expect(band).toBeVisible();
});

test('composer removes repeated captions and toggles Plan mode without changing its draft',async({page})=>{
 const host=await fixture(page),draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Keep this thought');
 for(const text of ['Local workspace','Enter to send · Shift + Enter for a new line','Legacy connection'])await expect(page.getByText(text,{exact:true})).toHaveCount(0);
 const add=page.getByRole('button',{name:'Add to message',exact:true}),planItem=page.getByRole('menuitemcheckbox',{name:'Plan mode',exact:true}),off=page.getByRole('button',{name:'Turn off Plan mode',exact:true});
 const planLocked=async(checked:boolean)=>{await add.click();await expect(planItem).toHaveAttribute('aria-disabled','true');await expect(planItem).toHaveAttribute('aria-checked',String(checked));await expect(planItem).toHaveAttribute('title','Wait for the active run to finish to change task mode.');await page.keyboard.press('Escape');};
 await expect(off).toHaveCount(0);await add.focus();await page.keyboard.press('Enter');await expect(planItem).toHaveAttribute('aria-checked','false');await planItem.focus();await page.keyboard.press('Enter');
 await expect(off).toBeVisible();await expect(page.locator('.composer-plan-chip')).toContainText('Plan');
 expect((await new AxeBuilder({page}).include('.composer-dock').withRules(['label-content-name-mismatch']).analyze()).violations.flatMap(violation=>violation.nodes).filter(node=>node.target.join(' ').includes('.composer-plan-chip'))).toEqual([]);
 await off.click();await expect(off).toHaveCount(0);await expect(draft).toHaveValue('Keep this thought');
 expect(host.commands.filter(value=>value.type==='thread.mode').map(value=>value.payload.mode)).toEqual(['plan','build']);
 let releaseUpload!:()=>void;const uploadGate=new Promise<void>(resolve=>{releaseUpload=resolve;});await page.route('**/api/commands',async route=>{const command=route.request().postDataJSON();if(command.type!=='resource.upload')return route.fallback();await uploadGate;return route.fallback();});
 await page.locator('.composer-dock input[type=file]').setInputFiles({name:'busy.txt',mimeType:'text/plain',buffer:Buffer.from('busy')});await planLocked(false);releaseUpload();await expect.poll(()=>host.commands.some(value=>value.type==='resource.upload')).toBe(true);
 host.snapshot.threads[0].runId='active-run';host.snapshot.threads[0].status='working';host.snapshot.threads[0].mode='build';await host.publish();await expect(page.getByRole('button',{name:'Stop agent',exact:true})).toBeVisible();await planLocked(false);
 host.snapshot.threads[0].mode='plan';await host.publish();await expect(off).toBeDisabled();await expect(off).toHaveAttribute('title','Wait for the active run to finish to change task mode.');await planLocked(true);
 host.snapshot.threads[0].runId=null;host.snapshot.threads[0].status='ready';host.snapshot.threads[0].mode='build';await host.publish();await expect(off).toHaveCount(0);await add.click();await expect(planItem).not.toHaveAttribute('aria-disabled','true');await page.keyboard.press('Escape');
 const composer=page.locator('.composer'),border=()=>composer.evaluate(node=>getComputedStyle(node).borderTopColor);await page.getByRole('textbox',{name:'Search threads',exact:true}).focus();await settleAnimations(composer);const resting=await border();
 await draft.focus();await expect.poll(border).not.toBe(resting);expect(await composer.evaluate(node=>getComputedStyle(node).outlineStyle)).toBe('none');
 await page.emulateMedia({reducedMotion:'reduce'});expect(await page.locator('.composer').evaluate(node=>getComputedStyle(node).animationName)).toBe('none');
 await page.screenshot({path:'.harness-frontend-refinement/shell-desktop.png'});
 await page.setViewportSize({width:390,height:844});await expect(draft).toHaveValue('Keep this thought');await expect(add).toBeVisible();
 const send=await page.getByRole('button',{name:'Send message',exact:true}).boundingBox();expect(send!.x+send!.width).toBeLessThanOrEqual(390);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:'.harness-frontend-refinement/shell-narrow.png'});
});
test('project selection uses the explicit local host binding and leaves attachments on plus',async({page})=>{
 const host=await fixture(page,false,true),draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Unsent draft');
 await page.getByRole('button',{name:/Select project$/}).click();const dialog=page.getByRole('dialog',{name:'Select project',exact:true});await expect(dialog).toBeVisible();await expect(dialog.getByText('Other authority',{exact:true})).toHaveCount(0);
 await dialog.getByRole('option',{name:'Second project',exact:true}).click();await expect(dialog).toHaveCount(0);
 expect(host.workspaceCommands.find(value=>value.type==='workspace.project.connect')?.payload).toMatchObject({threadId:'task-thread',name:'Second project',path:'C:/fixture/second'});await expect(draft).toHaveValue('Unsent draft');expect(host.snapshot.threads[0].projectId).toBe('second');
 const choosing=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Add to message',exact:true}).click();await page.getByRole('menuitem',{name:'Attach files',exact:true}).click();expect((await choosing).isMultiple()).toBe(true);
});
test('started chat opens a new draft in the chosen project and retains its original binding and draft',async({page})=>{
 const host=await fixture(page,true,true);await page.getByRole('textbox',{name:'Message',exact:true}).fill('Original draft stays here');await page.getByRole('button',{name:/Select project$/}).click();
 await page.getByRole('dialog',{name:'Select project',exact:true}).getByRole('option',{name:'Second project',exact:true}).click();await expect(page.getByRole('dialog',{name:'Select project',exact:true})).toHaveCount(0);
 await expect(page.locator('.breadcrumb')).toContainText('New conversation');await expect(page.locator('.breadcrumb-project')).toHaveAttribute('title','Second project');await expect(page.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('');
 expect(host.workspaceCommands.filter(value=>value.type==='workspace.project.connect')).toEqual([]);expect(host.snapshot.threads[0].projectId).toBe('first');
 await page.getByRole('button',{name:/^Settled \d+$/}).click();await page.getByRole('button',{name:'Original chat Ready',exact:true}).click();await expect(page.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('Original draft stays here');
});

test('chat header omits retired controls while sidebar rename, settle and delete remain available and detach stays desktop-only',async({page})=>{
 await fixture(page);
 const header=page.locator('.workspace-header');
 await expect(header.locator('.desktop-window-actions,.header-thread-status,.thread-menu-wrap')).toHaveCount(0);
 await expect(header.getByRole('button',{name:/detach (thread|artifact|workspace|plan|navigation|browser)|side conversation|project context|thread options/i})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Open workspace panel',exact:true})).toBeVisible();
 await expect(header.getByText('Ready',{exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:/detach (thread|artifact|workspace|plan|navigation|browser)/i})).toHaveCount(0);
 await page.locator('.sidebar-thread-row',{has:page.getByRole('button',{name:'Options for Original chat',exact:true})}).hover();
 await page.getByRole('button',{name:'Options for Original chat',exact:true}).click();
 await expect(page.getByRole('menuitem',{name:'Rename',exact:true})).toBeVisible();
 await expect(page.getByRole('menuitem',{name:/^(Settle|Un-settle)$/})).toBeVisible();await expect(page.getByRole('menuitem',{name:'Delete…',exact:true})).toBeVisible();
 await expect(page.getByRole('menuitem',{name:'Detach thread',exact:true})).toHaveCount(0);
});

for (const step of ['immediate', 'blur', 'journal-round-trip']) test('paste collapse undo respects ' + step, async ({page}) => {
  await fixture(page);
  const draft = page.getByRole('textbox',{name:'Message',exact:true});
  const chip = page.locator('.pasted-text-chip').first();
  const inputText = Array.from({length:45},(_,i)=>'paste row '+i).join('\n');
  await draft.fill('rough thought');
  await draft.focus();
  await draft.evaluate((node,value)=>{
    const dt = new DataTransfer(); dt.setData('text/plain',value);
    node.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
  },inputText);
  await expect(chip).toBeVisible();
  if (step==='blur') { await page.getByRole('button',{name:'Add to message',exact:true}).focus(); await draft.focus(); }
  if (step === 'journal-round-trip') {
    await draft.evaluate(async () => {
      const path = '/src/journal.ts', journal = await import(path);
      await journal.journalWrite('draft:task-thread', 'temporary draft');
      await journal.journalWrite('draft:task-thread', 'rough thought');
    });
    await expect(draft).toHaveValue('rough thought');
    await expect(draft).toBeFocused();
  }
  await draft.press('Control+z');
  if(step==='immediate') {
    await expect(chip).toBeHidden();
    await expect(draft).toHaveValue('rough thought'+inputText);
  } else {
    await expect(chip).toBeVisible();
    expect(await draft.inputValue()).not.toContain(inputText);
  }
});
