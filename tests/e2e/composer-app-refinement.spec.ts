import {test,expect,type Locator,type Page} from '@playwright/test';
import {AxeBuilder} from '@axe-core/playwright';
import {createWorkspaceCanvas} from '../../packages/core/workspace-layout';
import type {HostCommand,Thread} from '../../packages/contracts';
import type {WorkspaceEnvelope} from '../../packages/contracts/workspace';
import {planDataId,PLANNING_PROVENANCE} from '../../packages/contracts/planning';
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

// Below the composer overflow breakpoint tier-2 actions live in the ⋯ menu;
// click the real control when it is visible, otherwise go through the menu.
async function composerAction(page:Page,name:string){
 const direct=page.getByRole('button',{name,exact:true}).first();
 if(await direct.isVisible()){await direct.click();return;}
 await page.getByRole('button',{name:'More composer actions',exact:true}).click();
 await page.getByRole('menuitem',{name,exact:true}).click();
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
  const rect=node.getBoundingClientRect(),style=getComputedStyle(node),contentWidth=rect.width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-parseFloat(style.borderLeftWidth)-parseFloat(style.borderRightWidth);
  return {width:contentWidth,clientWidth:node.clientWidth,scrollWidth:node.scrollWidth,controls:{
   attach:measure('.attach-button'),project:measure('.composer-project'),runtime:measure('.runtime-pill'),mode:measure('.mode-toggle'),usage:measure('.composer-usage-launcher'),context:measure('.context-button'),voice:measure('.composer-voice'),enhance:measure('.composer-enhance'),send:measure('.send-button'),model:measure('.model-picker-trigger'),overflow:measure('.composer-overflow')
  }};
 });
}

test('composer controls move into overflow before compression and keep inline minimum geometry',async({page})=>{
 await fixture(page);
 for(const width of [320,360,500,700,1000]){
  await page.setViewportSize({width,height:900});
  await expect.poll(async()=>(await composerGeometry(page)).controls.overflow?.visibility).toBe('visible');
  const geometry=await composerGeometry(page);
  expect(geometry.width).toBeLessThanOrEqual(720);
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth+1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  for(const key of ['usage','context','voice'] as const)expect(geometry.controls[key]?.visibility).toBe('hidden');
 }
 await page.setViewportSize({width:700,height:900});
 const trigger=page.getByRole('button',{name:'More composer actions',exact:true});await expect(trigger).toBeVisible();
 await page.getByRole('textbox',{name:'Message',exact:true}).focus();
 for(let index=0;index<12;index++){
  await page.keyboard.press('Tab');
  const hiddenFocused=await page.locator('.composer').first().evaluate(node=>{const active=document.activeElement;return active instanceof HTMLElement&&node.contains(active)&&getComputedStyle(active).visibility==='hidden';});
  expect(hiddenFocused).toBe(false);
 }
 await trigger.click();
 const menu=page.getByRole('menu',{name:'More composer actions',exact:true}),usageRow=page.getByRole('menuitem',{name:'Show live usage',exact:true});
 await expect(usageRow).toBeVisible();
 await settleAnimations(menu);
 const menuBox=await menu.boundingBox(),rowBox=await usageRow.boundingBox(),menuStyle=await menu.evaluate(element=>{const style=getComputedStyle(element);return{paddingLeft:style.paddingLeft,paddingRight:style.paddingRight,paddingTop:style.paddingTop,paddingBottom:style.paddingBottom,background:style.backgroundColor,borderColor:style.borderColor,boxShadow:style.boxShadow};}),rowStyle=await usageRow.evaluate(element=>{const style=getComputedStyle(element);return{fontSize:style.fontSize,paddingLeft:style.paddingLeft,paddingRight:style.paddingRight};});
 expect(Math.abs(menuBox!.width-184)).toBeLessThan(0.5);expect(rowBox!.height).toBeCloseTo(32,1);
 expect(menuStyle.paddingLeft).toBe('8px');expect(menuStyle.paddingRight).toBe('8px');expect(menuStyle.paddingTop).toBe('6px');expect(menuStyle.paddingBottom).toBe('6px');
 expect(rowStyle.fontSize).toBe('12px');expect(rowStyle.paddingLeft).toBe('8px');expect(rowStyle.paddingRight).toBe('8px');
 await usageRow.focus();
 const focusStyle=await usageRow.evaluate(element=>{const style=getComputedStyle(element);return{outlineWidth:style.outlineWidth,outlineStyle:style.outlineStyle,outlineOffset:style.outlineOffset};});
 expect(focusStyle.outlineWidth).toBe('2px');expect(focusStyle.outlineStyle).toBe('solid');expect(focusStyle.outlineOffset).toBe('-2px');
 await expect(page.getByRole('menuitem',{name:'Show live usage',exact:true})).toBeVisible();
 expect(await page.getByRole('menuitem',{name:'Show live usage',exact:true}).count()).toBe(1);
 await page.getByRole('menuitem',{name:'Show live usage',exact:true}).click();
 await expect(page.getByRole('region',{name:'Live usage',exact:true})).toBeVisible();

 await page.setViewportSize({width:1440,height:900});
 await expect.poll(async()=>(await composerGeometry(page)).controls.overflow?.display).toBe('none');
 const wide=await composerGeometry(page);
 expect(wide.width).toBeGreaterThan(720);
 expect(wide.scrollWidth).toBeLessThanOrEqual(wide.clientWidth+1);
 const minimums={attach:[29,29],project:[112,29],runtime:[0,29],mode:[0,30],usage:[28,29],context:[28,28],voice:[24,29],enhance:[32,29],send:[30,30],model:[120,0]} as const;
 for(const key of Object.keys(minimums) as (keyof typeof minimums)[]){
  const control=wide.controls[key],[width,height]=minimums[key];
  expect(control?.visibility,key).toBe('visible');
  expect(control?.width??0,key).toBeGreaterThanOrEqual(width);
  expect(control?.height??0,key).toBeGreaterThanOrEqual(height);
 }
 await expect(page.getByRole('button',{name:'Select project',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'More composer actions',exact:true})).toBeHidden();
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
test('empty workspace prompts update the owned draft and focus its final caret',async({page})=>{
 await fixture(page,false,true);
 const hero=page.getByRole('region',{name:'Start a conversation',exact:true}),draft=page.getByRole('textbox',{name:'Message',exact:true});
 await expect(hero).toBeVisible();await expect(hero.getByRole('list',{name:'Get started',exact:true})).toHaveCount(0);
 for(const label of ['Explain this codebase','Fix a failing test','Plan a new feature','Review my changes']){
  await hero.getByRole('button',{name:label,exact:true}).click();await expect(draft).toBeFocused();
  await expect(async()=>{
   const state=await draft.evaluate(node=>({value:(node as HTMLTextAreaElement).value,start:(node as HTMLTextAreaElement).selectionStart,end:(node as HTMLTextAreaElement).selectionEnd}));
   expect(state.value.length).toBeGreaterThan(label.length);expect(state.start).toBe(state.value.length);expect(state.end).toBe(state.value.length);
  }).toPass();
 }
});
for(const modelsState of ['empty','error'] as const)test('empty workspace setup remains actionable with '+modelsState+' models',async({page})=>{
 await fixture(page,false,true,modelsState);
 const hero=page.getByRole('region',{name:'Start a conversation',exact:true});
 await expect(hero.getByRole('list',{name:'Get started',exact:true})).toBeVisible();
 await expect(page.locator('.composer-caption:visible').getByRole('button',{name:'Connect a model to start',exact:true})).toHaveCount(0);
 await hero.getByRole('button',{name:'Connect',exact:true}).click();
 await expect(page.getByRole('dialog').last()).toContainText(/Models|Providers|Accounts/i);await page.keyboard.press('Escape');
 await hero.getByRole('button',{name:'Choose a project',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Select project',exact:true})).toBeVisible();
});
test('empty workspace entrance honors every motion policy',async({page})=>{
 await fixture(page,false,true);
 const heading=page.getByRole('region',{name:'Start a conversation',exact:true}).getByRole('heading');
 for(const mode of ['reduced','off']){
  await page.evaluate(mode=>document.documentElement.dataset.motion=mode,mode);
  expect(await heading.evaluate(node=>getComputedStyle(node).transform)).toBe('none');
  expect(await heading.evaluate(node=>getComputedStyle(node).animationName)).toBe(mode==='off'?'none':'empty-workspace-fade');
 }
 await page.evaluate(()=>{document.documentElement.dataset.motion='system';document.querySelectorAll<HTMLElement>('.app-shell').forEach(node=>node.dataset.panelAnimations='false');});
 expect(await heading.evaluate(node=>getComputedStyle(node).animationName)).toBe('none');
 await page.evaluate(()=>document.querySelectorAll<HTMLElement>('.app-shell').forEach(node=>node.dataset.panelAnimations='true'));
 await page.emulateMedia({reducedMotion:'reduce'});
 expect(await heading.evaluate(node=>getComputedStyle(node).animationName)).toBe('empty-workspace-fade');
});

test('text entry shares its first row with Changes and Create PR at wide and narrow widths',async({page})=>{
 await fixture(page);const draft=page.getByRole('textbox',{name:'Message',exact:true});
 for(const width of [1440,390]){
  await page.setViewportSize({width,height:900});
  // Read related geometry in the same browser task. Separate boundingBox RPCs
  // can straddle the resize and compare controls from different layout frames.
  await expect(async()=>{
   const bounds=await page.locator('.composer').evaluate(composer=>{
    const input=composer.querySelector('textarea')!.getBoundingClientRect();
    const actions=composer.querySelector('[role="group"][aria-label="Task actions"]')!.getBoundingClientRect();
    return {viewport:[innerWidth,innerHeight],topDelta:Math.abs(actions.y-input.y),inputRight:input.right,actionsLeft:actions.left,
     utilities:composer.querySelectorAll('.composer-header-utilities').length,height:composer.getBoundingClientRect().height,overflow:document.documentElement.scrollWidth-innerWidth};
   });
   expect(bounds.viewport).toEqual([width,900]);
   // Below the overflow breakpoint the task actions collapse into the ⋯ menu.
   if(width>560){expect(bounds.topDelta).toBeLessThanOrEqual(6);expect(bounds.inputRight).toBeLessThanOrEqual(bounds.actionsLeft);}
   expect(bounds.utilities).toBe(0);expect(bounds.height).toBeLessThan(150);expect(bounds.overflow).toBeLessThanOrEqual(1);
  }).toPass({timeout:5000});
 }
 await draft.fill('Keep this thought');await composerAction(page,'Create PR');
 await expect(draft).toHaveValue('Create a pull request for the current changes.\n\nKeep this thought');await expect(draft).toBeFocused();
});

test('tier-2 composer controls collapse into the overflow menu below 720px and keep working',async({page})=>{
 await fixture(page);await page.setViewportSize({width:390,height:844});
 const trigger=page.getByRole('button',{name:'More composer actions',exact:true});
 await expect(trigger).toBeVisible();
 await expect(page.getByRole('button',{name:'Create PR',exact:true})).toBeHidden();
 await trigger.click();
 const menu=page.getByRole('menu',{name:'More composer actions',exact:true});
 await expect(menu).toBeVisible();
 await expect(menu.getByRole('menuitem',{name:'Create PR',exact:true})).toBeVisible();
 await expect(menu.getByRole('menuitem',{name:'Show live usage',exact:true})).toBeVisible();
 await menu.getByRole('menuitem',{name:'Show live usage',exact:true}).click();
 await expect(page.getByRole('region',{name:'Live usage',exact:true})).toBeVisible();
 // Widening past the breakpoint restores the real controls and closes the menu.
 await page.setViewportSize({width:1440,height:900});
 await expect(page.getByRole('button',{name:'Create PR',exact:true})).toBeVisible();
 await expect(trigger).toBeHidden();
});

for(const dismissal of ['Cancel','Add resource'] as const)test(`resource picker ${dismissal} preserves a newly focused composer before its deferred frame`,async({page})=>{
 const host=await fixture(page),settings=page.getByRole('button',{name:'App controls',exact:true});
 await settings.click();await page.getByRole('menuitem',{name:'Settings',exact:true}).click();
 await page.getByRole('dialog',{name:'Settings',exact:true}).getByRole('tab',{name:'Projects & Working Copies',exact:true}).click();
 await page.getByRole('button',{name:'Add resource',exact:true}).click();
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
 await fixture(page);const settings=page.getByRole('button',{name:'App controls',exact:true});await settings.click();await page.getByRole('menuitem',{name:'Settings',exact:true}).click();
 await page.getByRole('dialog',{name:'Settings',exact:true}).getByRole('tab',{name:'Projects & Working Copies',exact:true}).click();
 await page.getByRole('button',{name:'Add resource',exact:true}).click();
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

test('composer removes repeated captions and toggles Build Plan without changing its draft',async({page})=>{
 const host=await fixture(page),draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Keep this thought');
 for(const text of ['Local workspace','Enter to send · Shift + Enter for a new line','Legacy connection'])await expect(page.getByText(text,{exact:true})).toHaveCount(0);
 const toggle=page.getByRole('button',{name:'Task mode: Build. Switch to Plan.',exact:true});await expect(toggle).toHaveText('Build');await expect(toggle).toHaveAttribute('aria-pressed','false');await expect(toggle).toHaveAttribute('title','Task mode: Build. Switch to Plan.');
 expect((await new AxeBuilder({page}).include('.composer-dock').withRules(['label-content-name-mismatch']).analyze()).violations.flatMap(violation=>violation.nodes).filter(node=>node.target.join(' ').includes('.mode-toggle'))).toEqual([]);
 await toggle.focus();await page.keyboard.press('Enter');const planToggle=page.getByRole('button',{name:'Task mode: Plan. Switch to Build.',exact:true});await expect(planToggle).toHaveText('Plan');await expect(planToggle).toHaveAttribute('aria-pressed','true');await expect(planToggle).toHaveAttribute('title','Task mode: Plan. Switch to Build.');await expect(planToggle).toBeFocused();
 expect((await new AxeBuilder({page}).include('.composer-dock').withRules(['label-content-name-mismatch']).analyze()).violations.flatMap(violation=>violation.nodes).filter(node=>node.target.join(' ').includes('.mode-toggle'))).toEqual([]);
 await planToggle.click();await expect(toggle).toHaveText('Build');await expect(draft).toHaveValue('Keep this thought');
 expect(host.commands.filter(value=>value.type==='thread.mode').map(value=>value.payload.mode)).toEqual(['plan','build']);
 let releaseUpload!:()=>void;const uploadGate=new Promise<void>(resolve=>{releaseUpload=resolve;});await page.route('**/api/commands',async route=>{const command=route.request().postDataJSON();if(command.type!=='resource.upload')return route.fallback();await uploadGate;return route.fallback();});
 await page.locator('.composer-dock input[type=file]').setInputFiles({name:'busy.txt',mimeType:'text/plain',buffer:Buffer.from('busy')});await expect(toggle).toBeDisabled();await expect(toggle).toHaveAttribute('title','Wait for the active run to finish to change task mode.');await expect(toggle).toHaveAttribute('aria-label','Task mode: Build. Switch to Plan.');releaseUpload();await expect.poll(()=>host.commands.some(value=>value.type==='resource.upload')).toBe(true);await expect(toggle).toBeEnabled();await expect(toggle).toHaveAttribute('title','Task mode: Build. Switch to Plan.');
 host.snapshot.threads[0].runId='active-run';host.snapshot.threads[0].status='working';host.snapshot.threads[0].mode='build';await host.publish();await expect(toggle).toBeDisabled();await expect(toggle).toHaveAttribute('title','Wait for the active run to finish to change task mode.');await expect(toggle).toHaveAttribute('aria-label','Task mode: Build. Switch to Plan.');
 host.snapshot.threads[0].mode='plan';await host.publish();await expect(planToggle).toBeDisabled();await expect(planToggle).toHaveAttribute('title','Wait for the active run to finish to change task mode.');await expect(planToggle).toHaveAttribute('aria-label','Task mode: Plan. Switch to Build.');
 host.snapshot.threads[0].runId=null;host.snapshot.threads[0].status='ready';host.snapshot.threads[0].mode='build';await host.publish();await expect(toggle).toBeEnabled();
 await draft.focus();const composerFocus=await page.locator('.composer').evaluate(node=>{const style=getComputedStyle(node);return{boxShadow:style.boxShadow,outlineStyle:style.outlineStyle};});
 expect(composerFocus.boxShadow).not.toBe('none');expect(composerFocus.outlineStyle).toBe('none');
 await page.emulateMedia({reducedMotion:'reduce'});expect(await page.locator('.composer').evaluate(node=>getComputedStyle(node).animationName)).toBe('none');
 await page.screenshot({path:'.harness-frontend-refinement/shell-desktop.png'});
 await page.setViewportSize({width:390,height:844});await expect(draft).toHaveValue('Keep this thought');await expect(toggle).toBeVisible();await expect(toggle).toHaveAttribute('aria-label','Task mode: Build. Switch to Plan.');
 const send=await page.getByRole('button',{name:'Send message',exact:true}).boundingBox();expect(send!.x+send!.width).toBeLessThanOrEqual(390);await expect(page.getByRole('button',{name:'Select project',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:'.harness-frontend-refinement/shell-narrow.png'});
});
test('project selection uses the explicit local host binding and leaves attachments on plus',async({page})=>{
 const host=await fixture(page),draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Unsent draft');
 await page.getByRole('button',{name:'Select project',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Select project',exact:true});await expect(dialog).toBeVisible();await expect(dialog.getByText('Other authority',{exact:true})).toHaveCount(0);
 await dialog.getByRole('option',{name:'Second project',exact:true}).click();await expect(dialog).toHaveCount(0);
 expect(host.workspaceCommands.find(value=>value.type==='workspace.project.connect')?.payload).toMatchObject({threadId:'task-thread',name:'Second project',path:'C:/fixture/second'});await expect(draft).toHaveValue('Unsent draft');expect(host.snapshot.threads[0].projectId).toBe('second');
 const choosing=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Attach files',exact:true}).click();expect((await choosing).isMultiple()).toBe(true);
});
test('started chat opens an explicitly new project chat and retains its original binding and draft',async({page})=>{
 const host=await fixture(page,true);await page.getByRole('textbox',{name:'Message',exact:true}).fill('Original draft stays here');await page.getByRole('button',{name:'Select project',exact:true}).click();
 await page.getByRole('dialog',{name:'Select project',exact:true}).getByRole('option',{name:'Second project',exact:true}).click();await expect(page.getByRole('dialog',{name:'Select project',exact:true})).toHaveCount(0);
 const created=host.snapshot.threads.find(value=>value.id==='new-thread');expect(created?.projectId).toBe('second');expect(created?.projectName).toBe('Second project');expect(host.snapshot.threads[0].projectId).toBe('first');
 await page.getByRole('button',{name:'Original chat Ready',exact:true}).click();await expect(page.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('Original draft stays here');
});

test('chat header omits retired controls while sidebar rename and archive remain available and detach stays desktop-only',async({page})=>{
 await fixture(page);
 const header=page.locator('.workspace-header');
 await expect(header.locator('.desktop-window-actions,.header-thread-status,.thread-menu-wrap')).toHaveCount(0);
 await expect(header.getByRole('button',{name:/detach (thread|artifact|workspace|plan|navigation|browser)|side conversation|project context|thread options/i})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Open workspace panel',exact:true})).toBeVisible();
 await expect(header.getByText('Ready',{exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:/detach (thread|artifact|workspace|plan|navigation|browser)/i})).toHaveCount(0);
 await page.locator('.sidebar-thread-row',{has:page.getByRole('button',{name:'Options for Original chat',exact:true})}).hover();
 await page.getByRole('button',{name:'Options for Original chat',exact:true}).click();
 await expect(page.getByRole('menuitem',{name:'Rename thread',exact:true})).toBeVisible();
 await expect(page.getByRole('menuitem',{name:'Archive thread',exact:true})).toBeVisible();
 await expect(page.getByRole('menuitem',{name:'Detach thread',exact:true})).toHaveCount(0);
});

test('a ready plan opens automatically and right-side tools can only be minimized',async({page})=>{
 const host=await fixture(page),draft=page.getByRole('textbox',{name:'Message',exact:true});
 await draft.fill('Keep writing while the plan arrives');await draft.focus();
 const context=page.getByRole('region',{name:'Project overview window',exact:true}),overviewTrigger=page.locator('.workspace-overview-trigger');
 host.snapshot.data.push({id:planDataId('task-thread'),threadId:'task-thread',revision:1,provenance:PLANNING_PROVENANCE,createdAt:'2026-11-04T00:00:00Z',value:{version:1,title:'Review the next steps',steps:[{id:'inspect',title:'Inspect the current draft',status:'working',requirements:[],agentIds:[]}],agents:[]}});
 await host.publish();const rail=page.getByRole('region',{name:'Task plan: Review the next steps',exact:true});await expect(rail).toBeVisible();await expect(rail.getByText('Inspect the current draft',{exact:true})).toBeVisible();await expect(overviewTrigger).toHaveAttribute('aria-expanded','true');await expect(context.getByText('Review the next steps',{exact:true})).toBeVisible();await expect(draft).toHaveValue('Keep writing while the plan arrives');
 await overviewTrigger.click();await expect(overviewTrigger).toHaveAttribute('aria-expanded','false');await expect(page.locator('.project-overview-popover')).toHaveCount(0);
 await overviewTrigger.click();await expect(overviewTrigger).toHaveAttribute('aria-expanded','true');await expect(context.getByText('Review the next steps',{exact:true})).toBeVisible();
 await composerAction(page,'Show live usage');const usage=page.getByRole('region',{name:'Live usage',exact:true});await expect(usage).toBeVisible();await expect(overviewTrigger).toHaveAttribute('aria-expanded','false');
 for(const tool of [context,usage])await expect(tool.getByRole('button',{name:/close |detach|reset .*position|resize|^move /i})).toHaveCount(0);
 await expect(draft).toHaveValue('Keep writing while the plan arrives');
});

for(const alias of ['btw','side'])test(`/${alias} still sends a side question without a header button`,async({page})=>{
 const host=await fixture(page),owner=page.locator('[data-split-view="thread:task-thread"]');
 await expect(owner.locator('.side-chat-composer textarea')).toBeEnabled();
 await owner.getByRole('textbox',{name:'Message',exact:true}).fill(`/${alias} Explain the next step`);
 await owner.getByRole('button',{name:'Send message',exact:true}).click();
 await expect.poll(()=>host.commands.filter(command=>command.type==='message.send').map(command=>({threadId:command.threadId,content:command.payload.content}))).toEqual([{threadId:'side-thread',content:'Explain the next step'}]);
 expect(host.commands.find(command=>command.type==='thread.create')?.payload.sideParentId).toBe('task-thread');
 await expect(owner.getByRole('region',{name:'Side conversation window',exact:true})).toBeVisible();
 await expect(owner.locator('.workspace-header').getByRole('button',{name:'Open side conversation',exact:true})).toHaveCount(0);
});

test('enhance rewrites the draft in place with Undo and never sends',async({page})=>{
 const host=await fixture(page,false,false,'ready','openai/model'),draft=page.getByRole('textbox',{name:'Message',exact:true});
 let request:unknown;
 await page.route('**/api/composer-enhance',route=>{request=route.request().postDataJSON();return route.fulfill({json:{draft:'  Enhanced request text  ',usedProjectContext:false}});});
 await draft.fill('rough thought');const enhance=page.getByRole('button',{name:'Enhance prompt',exact:true});await expect(enhance).toBeEnabled();await enhance.click();
 await expect(draft).toHaveValue('  Enhanced request text  ');
 const status=page.getByRole('status').filter({hasText:'Draft enhanced. Review or edit before sending.'});await expect(status).toBeVisible();
 expect(request).toEqual({draft:'rough thought',target:{kind:'thread',threadId:'task-thread'}});
 await expect(page.getByRole('button',{name:'Send message',exact:true})).toBeEnabled();
 await status.getByRole('button',{name:'Undo',exact:true}).click();await expect(draft).toHaveValue('rough thought');await expect(draft).toBeFocused();
 expect(host.commands.filter(command=>command.type==='message.send')).toEqual([]);
});
test('enhance cancel and late replies leave the draft untouched',async({page})=>{
 const host=await fixture(page,false,false,'ready','openai/model'),draft=page.getByRole('textbox',{name:'Message',exact:true});
 let release:(()=>void)|undefined;const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/composer-enhance',async route=>{await held;return route.fulfill({json:{draft:'Late rewrite',usedProjectContext:false}});});
 await draft.fill('keep me');await page.getByRole('button',{name:'Enhance prompt',exact:true}).click();
 const pending=page.getByRole('status').filter({hasText:'Enhancing draft…'});await expect(pending).toBeVisible();
 const cancel=page.getByRole('button',{name:'Cancel enhancement',exact:true});await expect(cancel).toBeVisible();await cancel.click();
 await expect(page.getByRole('status').filter({hasText:'Enhancement cancelled. Draft kept.'})).toBeVisible();
 release!();await expect(draft).toHaveValue('keep me');
 await page.getByRole('button',{name:'Enhance prompt',exact:true}).click();await draft.fill('keep me edited');release!();
 await expect(draft).toHaveValue('keep me edited');expect(host.commands.filter(command=>command.type==='message.send')).toEqual([]);
});
test('enhance maps busy and provider failures to fixed messages',async({page})=>{
 const host=await fixture(page,false,false,'ready','openai/model'),draft=page.getByRole('textbox',{name:'Message',exact:true});
 let code='ENHANCE_BUSY',status=409;
 await page.route('**/api/composer-enhance',route=>route.fulfill({status,json:{error:{code,message:'raw provider detail'}}}));
 await draft.fill('try me');const enhance=page.getByRole('button',{name:'Enhance prompt',exact:true});
 await enhance.click();await expect(page.getByRole('status').filter({hasText:'Enhance is busy. Try again.'})).toBeVisible();await expect(draft).toHaveValue('try me');
 code='ENHANCE_PROVIDER';status=502;
 await enhance.click();await expect(page.getByRole('status').filter({hasText:"Couldn't enhance this draft. Try again."})).toBeVisible();await expect(draft).toHaveValue('try me');
 expect(host.commands.filter(command=>command.type==='message.send')).toEqual([]);
});
test('enhance stays disabled on an unsupported model with an inline reason',async({page})=>{
 const host=await fixture(page),draft=page.getByRole('textbox',{name:'Message',exact:true});
 const enhance=page.getByRole('button',{name:'Enhance prompt',exact:true});
 await expect(enhance).toBeDisabled();
 await draft.fill('typed draft');
 await expect(enhance).toBeDisabled();await expect(page.getByRole('status').filter({hasText:'Enhance is unavailable for this model. You can still send your draft.'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Send message',exact:true})).toBeEnabled();
 expect(host.commands.filter(command=>command.type==='message.send')).toEqual([]);
});
test('enhance control stays reachable at narrow widths',async({page})=>{
 await fixture(page,false,false,'ready','openai/model'),page.setViewportSize({width:390,height:844});
 const draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('narrow draft');
 const enhance=page.getByRole('button',{name:'Enhance prompt',exact:true});await expect(enhance).toBeVisible();await expect(enhance).toBeEnabled();
 const bounds=await enhance.boundingBox();expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(390);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

for (const step of ['immediate', 'blur', 'enhance-and-restore', 'journal-round-trip']) test('paste collapse undo respects ' + step, async ({page}) => {
  await fixture(page,false,false,'ready','openai/model');
  const draft = page.getByRole('textbox',{name:'Message',exact:true});
  const enhancement = page.getByRole('button',{name:'Enhance prompt',exact:true});
  const chip = page.locator('.pasted-text-chip').first();
  const inputText = Array.from({length:45},(_,i)=>'paste row '+i).join('\n');
  await draft.fill('rough thought');
  await expect(enhancement).toBeEnabled();
  await draft.focus();
  await draft.evaluate((node,value)=>{
    const dt = new DataTransfer(); dt.setData('text/plain',value);
    node.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
  },inputText);
  await expect(chip).toBeVisible();
  if (step==='blur') { await enhancement.focus(); await draft.focus(); }
  if (step==='enhance-and-restore') {
    await page.route('**/api/composer-enhance', route=>route.fulfill({json:{draft:'rewritten draft',usedProjectContext:false}}));
    await enhancement.click();
    await expect(draft).toHaveValue('rewritten draft');
    await page.getByRole('status').filter({hasText:'Draft enhanced.'}).getByRole('button',{name:'Undo',exact:true}).click();
    await expect(draft).toHaveValue('rough thought');
    await expect(draft).toBeFocused();
  }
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
