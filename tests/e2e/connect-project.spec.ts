import {test,expect,type Page,type Route} from '@playwright/test';
import {AxeBuilder} from '@axe-core/playwright';
import {taskFixture,serveTaskFixture,serveTaskSplitLayout} from './task-interface-fixture.ts';

const projectContext={project:{id:'capture-project',name:'Audit project',rootPath:'/synthetic/project',authority:{kind:'local'},createdAt:'2026-11-06T00:00:00.000Z'},machineName:'Fixture machine',editor:{available:false,label:'Synthetic editor'},branch:'wo-1/ui-capture',head:'a'.repeat(40),changes:{added:3,removed:1,files:2},lineage:[],scripts:[],capabilities:{git:true,terminal:true,pullRequests:false}};

const p={id:'project-a',name:'Alpha',authority:{kind:'local'},rootPath:'C:/Synthetic/Alpha',createdAt:'2026-01-01T00:00:00.000Z'};

const connected={...p,id:'project-connected',name:'New local project',rootPath:'/canonical/new-local'};
type ConnectionFixture={mode:'empty'|'unprojected'|'bound';hold?:Promise<void>};

async function host(page:Page,fixture?:ConnectionFixture,platform='Linux x86_64'){
  await page.addInitScript(value=>Object.defineProperty(navigator,'platform',{value}),platform);
  const s=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Synthetic project flow'}}}});
  s.artifacts=[];s.data=[];s.messages=[];s.userStates=[];
  const initial={...s.threads[0],sessionPath:null};
  if(fixture?.mode==='empty'){s.threads=[];s.activeThreadId=null;}
  else if(fixture?.mode==='bound')s.threads=[{...initial,projectId:p.id,projectName:p.name}];
  else if(fixture?.mode==='unprojected')s.threads=[{...initial,projectName:null}];
  const h=await serveTaskFixture(page,s);
  await serveTaskSplitLayout(page,fixture?s:undefined);
  const workspace={state:{version:1,revision:1,activeCanvasId:'main',canvases:[{id:'main',version:1,name:'Workspace',preset:'workspace',viewport:{x:0,y:0,zoom:1},panels:[],filter:'all',projectIds:[]}],disabledKinds:[],integrations:{},profiles:[]},projects:[p]};
  await page.route('**/api/workspace',(r:Route)=>r.fulfill({json:workspace}));
  await page.route('**/api/workspace/commands',async(r:Route)=>{
    const c=r.request().postDataJSON();h.commands.push(c);
    if(c.type!=='workspace.project.connect')return r.fulfill({json:{commandId:c.id,eventSeq:s.seq,result:workspace}});
    if(!fixture)return r.fulfill({status:500,json:{error:{code:'UNAVAILABLE',message:'The selected path is unavailable'}}});
    await fixture.hold;
    if(!workspace.projects.some(project=>project.id===connected.id))workspace.projects.push(connected);
    workspace.state.revision++;s.seq++;
    const owner=s.threads.find(thread=>thread.id===c.payload.threadId);
    if(owner){owner.projectId=connected.id;owner.projectName=connected.name;}
    await r.fulfill({json:{commandId:c.id,eventSeq:s.seq,result:{...workspace,connectedProjectId:connected.id}}});
    if(owner)await h.publish();
  });
  await page.route(/\/api\/projects\/[^/]+\/context(?:\?|$)/,r=>{
    const url=new URL(r.request().url()),threadId=url.searchParams.get('threadId'),project=workspace.projects.find(item=>url.pathname.split('/')[3]===item.id);
    return r.fulfill(project?{json:{...projectContext,project,threadId}}:{status:404,json:{error:{code:'NOT_FOUND'}}});
  });
  await page.route('**/api/commands',async(r:Route)=>{
    const c=r.request().postDataJSON();h.commands.push(c);s.seq++;
    if(c.type==='thread.create'){
      const project=workspace.projects.find(item=>item.id===c.payload.projectId);
      const thread={...initial,id:'created-thread-'+s.seq,title:'New thread',projectId:project?.id,projectName:project?.name??null};
      s.threads.push(thread);s.activeThreadId=thread.id;
      return r.fulfill({json:{commandId:c.id,seq:s.seq,result:thread}});
    }
    return r.fulfill({json:{commandId:c.id,seq:s.seq,result:{}}});
  });
  await page.goto('/');await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeVisible({timeout:15000});
  return h;
}

async function openDialog(page:Page){
  await page.getByRole('button',{name:'Expand Project overview',exact:true}).click();
  await page.locator('.project-context-card').getByRole('button',{name:'Connect this project to a local folder',exact:true}).click();
  return page.getByRole('dialog',{name:'Connect project',exact:true});
}

test('Project overview keyboard traversal enters, exits, and restores without a focus loop',async({page})=>{
  await host(page);
  const trigger=page.locator('.workspace-overview-trigger');
  await trigger.focus();await page.keyboard.press('Enter');
  const overview=page.locator('.project-overview-popover'),connect=overview.getByRole('button',{name:'Connect this project to a local folder',exact:true});
  await expect(overview).toBeVisible();await expect(connect).toBeFocused();
  expect(await overview.evaluate(node=>node.hasAttribute('tabindex'))).toBe(false);
  expect(await trigger.evaluate(node=>node.hasAttribute('aria-haspopup'))).toBe(false);
  expect((await new AxeBuilder({page}).include('.project-overview-popover').analyze()).violations).toEqual([]);
  await expect(overview.locator('button:not([disabled])')).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(overview).toHaveCount(0);await expect(page.locator('.workspace-panel-toggle')).toBeFocused();
  expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(false);
  const collapsed=page.locator('.workspace-overview-trigger');
  await collapsed.focus();await page.keyboard.press('Enter');
  await expect(connect).toBeFocused();await page.keyboard.press('Shift+Tab');
  await expect(overview).toHaveCount(0);await expect(collapsed).toBeFocused();
  expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(false);
  await page.evaluate(()=>{const trigger=document.querySelector('.workspace-overview-trigger');const next=document.createElement('button');next.id='overview-next-focus-test';next.type='button';next.textContent='Temporary next control';trigger?.insertAdjacentElement('afterend',next);});
  await collapsed.focus();await page.keyboard.press('Enter');await expect(connect).toBeFocused();
  await page.keyboard.press('Tab');await expect(overview).toHaveCount(0);await expect(page.locator('#overview-next-focus-test')).toBeFocused();
});

test('Project overview pointer opening keeps trigger focus and Tab enters the first action',async({page})=>{
  await host(page);
  const trigger=page.locator('.workspace-overview-trigger');
  await trigger.click();
  const overview=page.locator('.project-overview-popover'),connect=overview.getByRole('button',{name:'Connect this project to a local folder',exact:true});
  await expect(trigger).toBeFocused();await expect(connect).not.toBeFocused();
  await page.keyboard.press('Tab');await expect(connect).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(overview).toHaveCount(0);await expect(trigger).toBeFocused();
  expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(false);
});

for(const [width,motion] of [[500,'reduce'],[360,'reduce'],[280,'off']] as const)test(`Project overview keyboard escape remains bounded at ${width}px with ${motion} motion`,async({page})=>{
  await page.setViewportSize({width,height:800});
  if(motion==='reduce')await page.emulateMedia({reducedMotion:'reduce'});
  await host(page);
  if(motion==='off')await page.evaluate(()=>{document.documentElement.dataset.motion='off';});
  const trigger=page.locator('.workspace-overview-trigger');
  await trigger.focus();await page.keyboard.press('Enter');
  const overview=page.locator('.project-overview-popover');
  await expect(overview).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.keyboard.press('Escape');await expect(overview).toHaveCount(0);await expect(trigger).toBeFocused();
  expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(false);
});

test('Connect project opens from Project overview with Linux placeholder and name hint',async({page})=>{
  await host(page);
  const dialog=await openDialog(page);
  await expect(dialog).toBeVisible();
  const folder=dialog.getByLabel('Local folder',{exact:true});
  await expect(folder).toHaveAttribute('placeholder','/home/you/projects/my-project');
  const name=dialog.getByLabel('Project name',{exact:true});
  await expect(name).toHaveAttribute('aria-describedby','connect-project-name-hint');
  await expect(dialog.locator('#connect-project-name-hint')).toHaveText('Shown in the project picker · up to 100 characters');
});

for(const dismissal of ['cancel','escape','close','backdrop'] as const)test(`Connect project ${dismissal} dismissal from Project overview restores overview focus`,async({page})=>{
  await host(page);
  const dialog=await openDialog(page);
  const overview=page.getByRole('button',{name:'Expand Project overview',exact:true});
  await expect(dialog).toBeVisible();
  if(dismissal==='cancel')await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
  else if(dismissal==='escape')await page.keyboard.press('Escape');
  else if(dismissal==='close')await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
  else await page.mouse.click(20,20);
  await expect(dialog).toHaveCount(0);
  await expect(overview).toBeFocused();
  await expect(page.locator('.project-overview-popover')).toHaveCount(0);
  expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(false);
});

for(const [width,motion] of [[1600,null],[900,null],[500,'reduce'],[280,'off']] as const)test(`Connect project escape dismissal restores overview focus at ${width}px with ${motion??'default'} motion`,async({page})=>{
  await page.setViewportSize({width,height:width===1600?900:800});
  if(motion==='reduce')await page.emulateMedia({reducedMotion:'reduce'});
  await host(page);
  if(motion==='off')await page.evaluate(()=>{document.documentElement.dataset.motion='off';});
  const dialog=await openDialog(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Expand Project overview',exact:true})).toBeFocused();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

for(const fallback of [
  {name:'Layouts',hide:['.workspace-overview-trigger'],target:'.workspace-layouts-trigger'},
  {name:'the workspace panel toggle',hide:['.workspace-overview-trigger','.workspace-layouts-trigger'],target:'.workspace-panel-toggle'},
  {name:'thread search',hide:['.workspace-overview-trigger','.workspace-layouts-trigger','.workspace-panel-toggle'],target:'input[aria-label="Search threads"]'},
] as const)test(`Connect project overview dismissal falls back to ${fallback.name}`,async({page})=>{
  await host(page);
  const dialog=await openDialog(page);
  await page.evaluate(selectors=>{for(const selector of selectors)document.querySelector(selector)?.remove();},fallback.hide);
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(fallback.target)).toBeFocused();
  expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(false);
});

test('Connect project cancellation from Project picker restores the picker',async({page})=>{
  await host(page,{mode:'empty'});
  await page.getByRole('button',{name:/Select project$/}).click();
  const picker=page.getByRole('dialog',{name:'Select project',exact:true});
  await picker.getByRole('button',{name:'Add project'}).click();
  const connect=page.getByRole('dialog',{name:'Connect project',exact:true});
  await connect.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(connect).toHaveCount(0);
  await expect(picker).toBeVisible();
});

test('Connect project focuses and selects the retained name on reopen',async({page})=>{
 await host(page);
 const opener=page.getByRole('complementary',{name:'Thread navigation'}).getByRole('button',{name:'Connect project',exact:true});
 await opener.click();
 const dialog=page.getByRole('dialog',{name:'Connect project',exact:true});
 const name=dialog.getByLabel('Project name',{exact:true});
 await expect(name).toHaveAttribute('placeholder','My project');
 await expect(name).toBeFocused();
 expect(await name.evaluate((input:HTMLInputElement)=>input.selectionStart)).toBe(0);
 await page.keyboard.type('Draft project name');
 await page.keyboard.press('Escape');
 await expect(opener).toBeFocused();
 await opener.press('Enter');
 await expect(name).toBeFocused();
 expect(await name.evaluate((input:HTMLInputElement)=>[input.selectionStart,input.selectionEnd])).toEqual([0,'Draft project name'.length]);
 await page.keyboard.type('Replacement');
 await expect(name).toHaveValue('Replacement');
 await page.keyboard.press('Tab');
 await expect(dialog.getByLabel('Local folder',{exact:true})).toBeFocused();
});

test('Connect project name field caps input at 100 characters',async({page})=>{
  await host(page);
  const dialog=await openDialog(page);
  const name=dialog.getByLabel('Project name',{exact:true});
  await name.fill('x'.repeat(120));
  await expect(name).toHaveValue('x'.repeat(100));
});

test('Connect project failure reports the folder error with aria-invalid',async({page})=>{
  const h=await host(page);
  const dialog=await openDialog(page);
  const name=dialog.getByLabel('Project name',{exact:true});
  const folder=dialog.getByLabel('Local folder',{exact:true});
  await name.fill('Gamma');await folder.fill('/synthetic/gamma');
  await dialog.getByRole('button',{name:'Connect project',exact:true}).click();
  const error=dialog.locator('#connect-project-path-error');
  await expect(error).toHaveText('Couldn\'t connect that folder: The selected path is unavailable');
  await expect(folder).toHaveAttribute('aria-invalid','true');
  await expect(folder).toBeFocused();
  await expect(folder).toHaveAttribute('aria-describedby','connect-project-path-hint connect-project-path-error');
  expect(h.commands.filter(c=>c.type==='workspace.project.connect')).toHaveLength(1);
  await folder.fill('/synthetic/gamma-fixed');
  await expect(error).toHaveCount(0);
  await expect(folder).toHaveAttribute('aria-invalid','false');
});

test('Connect project validates an absolute folder before submit',async({page})=>{
  const h=await host(page);
  const dialog=await openDialog(page);
  const name=dialog.getByLabel('Project name',{exact:true});
  const folder=dialog.getByLabel('Local folder',{exact:true});
  const hint=dialog.locator('#connect-project-path-hint');
  await expect(hint).toHaveText('Absolute path on the host machine');
  await expect(hint).toHaveCSS('font-size','12px');
  await expect(hint).toHaveCSS('margin-bottom','0px');
  await expect(folder).toHaveAttribute('aria-describedby','connect-project-path-hint');
  await expect(folder).toHaveAttribute('aria-invalid','false');
  await name.fill('Gamma');
  await folder.fill('foo');
  await name.click();
  const error=dialog.locator('#connect-project-path-error');
  await expect(error).toHaveText('Enter an absolute folder path. It must start with / (or a drive letter on Windows).');
  await expect(folder).toHaveAttribute('aria-invalid','true');
  await expect(folder).toHaveAttribute('aria-describedby','connect-project-path-hint connect-project-path-error');
  await dialog.getByRole('button',{name:'Connect project',exact:true}).click();
  await expect(folder).toBeFocused();
  await expect(dialog).toBeVisible();
  expect(h.commands.filter(c=>c.type==='workspace.project.connect')).toHaveLength(0);
});

test('Connect project trims folder whitespace before submit',async({page})=>{
  const h=await host(page,{mode:'unprojected'});
  const dialog=await openDialog(page);
  await dialog.getByLabel('Project name',{exact:true}).fill(connected.name);
  await dialog.getByLabel('Local folder',{exact:true}).fill('  /local/新 project  ');
  await dialog.getByRole('button',{name:'Connect project',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  expect(h.commands.find(command=>command.type==='workspace.project.connect')?.payload.path).toBe('/local/新 project');
});

test('Connect project uses the Windows placeholder and accepts a drive path on Windows',async({page})=>{
  const h=await host(page,{mode:'unprojected'},'Win32');
  const dialog=await openDialog(page);
  const folder=dialog.getByLabel('Local folder',{exact:true});
  await expect(folder).toHaveAttribute('placeholder','C:\\Projects\\My project');
  await dialog.getByLabel('Project name',{exact:true}).fill(connected.name);
  await folder.fill('C:\\Projects\\Gamma');
  await dialog.getByRole('button',{name:'Connect project',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  expect(h.commands.find(command=>command.type==='workspace.project.connect')?.payload.path).toBe('C:\\Projects\\Gamma');
});

test('Connect project dialog explains a started-thread rejection before submit',async({page})=>{
  const h=await host(page,{mode:'unprojected'});
  const dialog=await openDialog(page);
  await expect(dialog).not.toContainText('Connect a project before starting this thread.');
  h.snapshot.threads[0].sessionPath='started-session';
  await h.publish();
  await expect(dialog.locator('.panel-note').filter({hasText:'Connect a project before starting this thread.'})).toBeVisible();
});

test('Connect project conversation-level failure stays form-level and off the folder field',async({page})=>{
  await host(page);
  await page.unroute('**/api/workspace/commands');
  await page.route('**/api/workspace/commands',(r:Route)=>{
    const c=r.request().postDataJSON();
    if(c.type==='workspace.project.connect')return r.fulfill({status:409,json:{error:{code:'PROJECT_BUSY',message:'Connect a project before starting this thread.'}}});
    return r.fulfill({json:{commandId:c.id,eventSeq:2,result:{state:{version:1,revision:2,activeCanvasId:'main',canvases:[],disabledKinds:[],integrations:{},profiles:[]},projects:[]}}});
  });
  const dialog=await openDialog(page);
  const name=dialog.getByLabel('Project name',{exact:true});
  const folder=dialog.getByLabel('Local folder',{exact:true});
  await name.fill('Gamma');await folder.fill('/synthetic/gamma');
  await dialog.getByRole('button',{name:'Connect project',exact:true}).click();
  const alert=dialog.getByRole('alert');
  await expect(alert).toHaveText('Connect a project before starting this thread.');
  await expect(name).toBeFocused();
  await expect(folder).toHaveAttribute('aria-invalid','false');
  await expect(dialog.locator('#connect-project-path-error')).toHaveCount(0);
  await folder.fill('/synthetic/gamma-fixed');
  await expect(alert).toHaveText('Connect a project before starting this thread.');
});


async function enterProject(dialog:ReturnType<Page['getByRole']>){
  await dialog.getByLabel('Project name',{exact:true}).fill(connected.name);
  await dialog.getByLabel('Local folder',{exact:true}).fill('/local/新 project');
}

for(const [width,motion] of [[1280,'reduce'],[420,'off']] as const)test(`Connect project creates the empty owner and restores composer focus at ${width}`,async({page})=>{
  await page.setViewportSize({width,height:800});
  if(motion==='reduce')await page.emulateMedia({reducedMotion:'reduce'});
  let finish!:()=>void;
  const hold=new Promise<void>(resolve=>{finish=resolve;});
  const h=await host(page,{mode:'empty',hold});
  if(motion==='off')await page.evaluate(()=>{document.documentElement.dataset.motion='off';});
  const dialog=await openDialog(page);
  await enterProject(dialog);
  await dialog.getByLabel('Local folder',{exact:true}).press('Enter');
  await expect(dialog.locator('form')).toHaveAttribute('aria-busy','true');
  await expect(dialog.getByRole('button',{name:'Connecting…'})).toBeDisabled();
  await expect(dialog.getByRole('button',{name:'Cancel'})).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Tab');
  expect(await dialog.evaluate(element=>element.contains(document.activeElement))).toBe(true);
  finish();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button',{name:/Select project$/})).toHaveText(connected.name);
  await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeFocused();
  const overview=page.getByRole('button',{name:'Expand Project overview',exact:true});
  if(await overview.count())await overview.click();
  await expect(page.locator('.project-context-card')).toContainText(connected.name);
  expect(h.commands.filter(command=>command.type==='workspace.project.connect')).toHaveLength(1);
  expect(h.commands.find(command=>command.type==='thread.create')?.payload).toMatchObject({projectId:connected.id});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('Connect project from the picker continues its empty draft into the new project',async({page})=>{
  const h=await host(page,{mode:'empty'});
  const message=page.getByRole('textbox',{name:'Message',exact:true});
  await message.fill('My unsubmitted draft');
  await page.getByRole('button',{name:/Select project$/}).click();
  await page.getByRole('dialog',{name:'Select project',exact:true}).getByRole('button',{name:'Add project'}).click();
  const connect=page.getByRole('dialog',{name:'Connect project',exact:true});
  await enterProject(connect);
  await connect.getByRole('button',{name:'Connect project',exact:true}).click();
  await expect(connect).toHaveCount(0);
  await expect(page.getByRole('button',{name:/Select project$/})).toHaveText(connected.name);
  await expect(message).toHaveValue('My unsubmitted draft');
  await expect(message).toBeFocused();
  expect(await message.evaluate((element:HTMLTextAreaElement)=>element.selectionStart)).toBe('My unsubmitted draft'.length);
  expect(h.commands.filter(command=>command.type==='thread.create')).toHaveLength(1);
  expect(h.commands.filter(command=>command.type==='message.send')).toHaveLength(0);
});

test('Connect project attaches the overview owner without creating a second conversation',async({page})=>{
  const h=await host(page,{mode:'unprojected'});
  const message=page.getByRole('textbox',{name:'Message',exact:true});
  await message.fill('Keep this draft');
  const dialog=await openDialog(page);
  await enterProject(dialog);
  await dialog.getByRole('button',{name:'Connect project',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button',{name:/Select project$/})).toHaveText(connected.name);
  await expect(message).toHaveValue('Keep this draft');
  await expect(message).toBeFocused();
  expect(h.commands.find(command=>command.type==='workspace.project.connect')?.payload.threadId).toBe('task-thread');
  expect(h.commands.filter(command=>command.type==='thread.create')).toHaveLength(0);
});

test('global Connect project keeps an already bound owner and offers the new project',async({page})=>{
  const h=await host(page,{mode:'bound'});
  await page.getByRole('complementary',{name:'Thread navigation'}).getByRole('button',{name:'Connect project',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Connect project',exact:true});
  await enterProject(dialog);
  await dialog.getByRole('button',{name:'Connect project',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.composer').getByRole('button',{name:/Select project$/})).toHaveText(p.name);
  const notice=page.getByRole('region',{name:'Notifications'}).getByRole('status').filter({hasText:'Project connected'});
  await expect(notice).toContainText('Project connected');
  const select=notice.getByRole('button',{name:/Select project$/});
  await expect(select).toBeFocused();
  await select.press('Enter');
  await expect(page.getByRole('option',{name:connected.name,exact:true})).toHaveAttribute('data-active','true');
  expect(h.commands.filter(command=>command.type==='thread.create')).toHaveLength(0);
});
