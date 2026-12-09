import {test,expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {EMPTY_USAGE} from '../../packages/contracts';
import {projectContextSchema} from '../../packages/contracts/workspace';
import {PLANNING_PROVENANCE,planDataId} from '../../packages/contracts/planning';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';

const snapshot=()=>{
 const value=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Inspect the checkout calculation.'}}}});
 value.data.push({id:planDataId('task-thread'),threadId:'task-thread',revision:1,provenance:PLANNING_PROVENANCE,createdAt:'2026-10-30T00:00:00Z',value:{version:1,title:'Repair checkout failures',steps:[{id:'inspect',title:'Find the failing boundary',status:'working',requirements:[{id:'first',label:'Reproduce the exact quantity assertion',completed:true},{id:'second',label:'Compare the existing implementation',completed:false}],agentIds:['reader']}],agents:[{id:'reader',commandId:'batch',taskId:'inspect',reportedPercent:null,createdAt:'2026-10-30T00:00:00Z',updatedAt:'2026-10-30T00:00:00Z',name:'Test investigator',task:'Trace the quantity assertion and compare both affected caller paths.',status:'working',completedRequirementIds:['one'],requirements:[{id:'one',label:'Locate the quantity assertion'},{id:'two',label:'Compare the empty-basket boundary'}]}]}});
 value.usage['task-thread']={...EMPTY_USAGE,inputTokens:12640,outputTokens:820,contextTokens:35000,contextWindow:200000};return value;
};
const captureDirectory=process.env.RESERVED_RAIL_CAPTURE_DIR;
async function stableWorkspaceWidth(page:Page){
 const workspace=page.locator('main.workspace');let previous:number|undefined;
 for(let attempt=0;attempt<20;attempt++){
  const current=(await workspace.boundingBox())!.width;
  if(current===previous)return current;
  previous=current;await page.waitForTimeout(100);
 }
 throw new Error('The workspace width did not stabilize.');
}
async function showPlan(page:Page){await expect(page.locator('[data-split-view="thread:task-thread"]').getByRole('textbox',{name:'Message',exact:true})).toBeEnabled({timeout:15000});const trigger=page.locator('.workspace-overview-trigger'),panel=page.getByRole('region',{name:'Project overview window',exact:true});await expect(trigger).toBeVisible();await trigger.evaluate(node=>{if(node.getAttribute('aria-expanded')!=='true')(node as HTMLElement).click();});await expect(trigger).toHaveAttribute('aria-expanded','true');await expect(panel).toBeVisible();return panel;}
for(const theme of ['dark','light'] as const)test(`consolidated conversation and narrow plan headers in ${theme}`,async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const value=snapshot();value.settings.theme=theme;
 await serveTaskFixture(page,value);await page.goto('/');
 const draft=page.getByRole('textbox',{name:'Message',exact:true});await expect(draft).toBeEnabled({timeout:15000});
 const header=page.locator('.split-thread-header>.chat-view-header');await expect(header).toBeVisible();
 const pane=header.locator('xpath=ancestor::*[@data-split-pane][1]');
 await expect(pane.getByRole('tablist')).toBeHidden();
 await expect.poll(async()=>(await pane.locator('.split-pane-header').boundingBox())?.height).toBe(40);
 await header.getByRole('button',{name:'Find in conversation',exact:true}).focus();
 await page.keyboard.press('Control+f');await expect(page.getByRole('textbox',{name:'Find phrase',exact:true})).toBeFocused();
 await page.keyboard.press('Escape');await expect(header.getByRole('button',{name:'Find in conversation',exact:true})).toBeFocused();
 await draft.focus();
 for(const width of [1100,1440]){
  await page.setViewportSize({width,height:900});
  await expect.poll(async()=>(await pane.locator('.split-pane-header').boundingBox())?.height).toBe(40);
  for(const selector of ['.breadcrumb-project','.breadcrumb>strong']){
   const label=header.locator(selector);
   const visibleText=selector==='.breadcrumb-project'?await label.locator('span').first().textContent():await label.textContent();
   await expect(label).toHaveAttribute('title',visibleText!);
   await expect(label).toHaveCSS('white-space','nowrap');await expect(label).toHaveCSS('text-overflow','ellipsis');
   // Measure the text itself: the project label also carries an icon and the nested
   // decorative slash, whose natural flex baseline offsets are not a second text line.
   const textTarget=selector==='.breadcrumb-project'?label.locator('span').first():label;
   expect(await textTarget.evaluate(node=>{const range=document.createRange();range.selectNodeContents(node);return new Set([...range.getClientRects()].map(rect=>rect.top)).size;})).toBe(1);
  }
  const project=await header.locator('.breadcrumb-project').boundingBox(),title=await header.locator('.breadcrumb>strong').boundingBox();
  expect(project!.width).toBeLessThan(title!.width);
  const actions=header.locator('.header-actions');await expect(actions).toHaveCSS('flex-shrink','0');
  expect(await actions.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  const row=(await header.boundingBox())!,buttons=(await actions.boundingBox())!;
  expect(buttons.x+buttons.width).toBeLessThanOrEqual(row.x+row.width);
  if(width===1100&&process.env.HEADER_CAPTURE_DIR)await page.screenshot({path:resolve(process.env.HEADER_CAPTURE_DIR,`conversation-${theme}-1100.png`)});
 }
 const plan=page.getByRole('region',{name:'Task plan: Repair checkout failures',exact:true});await expect(plan).toBeVisible();
 const progress=plan.getByRole('progressbar',{name:'Completed or accepted steps',exact:true});
 const bar=(await progress.boundingBox())!,toolbar=(await plan.locator('.plan-status-header').boundingBox())!;
 expect(bar.height).toBe(2);expect(bar.y+bar.height).toBeCloseTo(toolbar.y+toolbar.height,1);
 await expect(plan.locator('.plan-boundary:not(.plan-end)')).toHaveCount(0);
 await expect(plan.getByText('End of published plan',{exact:true})).toBeVisible();
 const directory=process.env.HEADER_CAPTURE_DIR;
 if(directory){await mkdir(directory,{recursive:true});await page.screenshot({path:resolve(directory,`conversation-${theme}.png`)});}
 await plan.click({position:{x:5,y:5}});
 const tools=page.locator('.split-root-workarea .split-workspace').first();
 await tools.evaluate(node=>{Object.assign((node as HTMLElement).style,{width:'350px',minWidth:'350px',maxWidth:'350px',marginLeft:'auto'});});
 await expect(tools.getByRole('combobox',{name:'Active workspace area',exact:true})).toBeVisible();
 await expect(tools.locator('.split-workspace-tools')).toHaveCount(0);
 await expect(tools.locator('.split-tab-strip')).toBeHidden();
 if(directory)await page.screenshot({path:resolve(directory,`narrow-plan-${theme}.png`)});
});
// Await the retained conversation before checking its launcher during initial App replacement.
async function showUsage(page:Page){const owner=page.locator('[data-split-view="thread:task-thread"]');await expect(owner.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled({timeout:15000});const usage=page.getByRole('region',{name:'Live usage',exact:true}),launcher=owner.getByRole('button',{name:'Show live usage',exact:true});
 // Below the composer overflow breakpoint the launcher collapses into the ⋯ menu.
 if(await launcher.isVisible())await launcher.click();else{await owner.getByRole('button',{name:'More composer actions',exact:true}).click();await page.getByRole('menuitem',{name:'Show live usage',exact:true}).click();}
 await expect(usage).toBeVisible();return usage;}
async function open(page:Page,value=snapshot()){
 await serveTaskFixture(page,value);await page.goto('/');const plan=await showPlan(page);await expect.poll(()=>plan.evaluate(el=>el.getAnimations().filter(a=>a.playState==='running').length)).toBe(0);return plan;
}

test('workspace artifact stays inside its panel while summaries yield space and keeps the same renderer',async({page})=>{
 await page.setViewportSize({width:1920,height:1080});await open(page);await showUsage(page);
 const text=await page.getByText('Inspect the checkout calculation.',{exact:true}).elementHandle();await page.getByRole('button',{name:'Open artifact in workspace',exact:true}).click();
 const panel=page.getByRole('region',{name:'Workspace panel',exact:true}),artifact=page.locator('.artifact-in-workspace');await expect(panel).toBeVisible();await expect(artifact).toBeVisible();
 await expect(page.getByRole('region',{name:'Project overview window',exact:true})).toBeHidden();await expect(page.getByRole('region',{name:'Live usage',exact:true})).toBeHidden();
 await expect.poll(async()=>{const w=await panel.boundingBox(),a=await artifact.boundingBox();return Boolean(w&&a&&Math.abs(w.x+w.width-1920)<1&&a.x>=w.x&&a.x+a.width<=w.x+w.width+1);}).toBe(true);
 expect(await page.getByText('Inspect the checkout calculation.',{exact:true}).evaluate((node,old)=>node===old,text)).toBe(true);
});
test('the direct usage launcher stays compact and readable instead of reserving an oversized tool',async({page})=>{
 await page.setViewportSize({width:1600,height:1080});await open(page);const usage=page.getByRole('region',{name:'Live usage',exact:true});await showUsage(page);const launcher=usage.getByRole('button',{name:'Open Usage details',exact:true});await expect(launcher).toBeVisible();expect(await usage.getAttribute('data-collapsed')).toBeNull();await expect(usage.locator('.floating-usage-details')).toHaveCount(0);await expect(launcher).toContainText('12,640 input tokens');await expect.poll(async()=>Math.round((await usage.boundingBox())!.height)).toBeLessThanOrEqual(44);
});
test('live usage stays compact while Project overview remains closed on narrow screens',async({page})=>{
 await page.setViewportSize({width:390,height:844});const value=snapshot();value.data=[];await serveTaskFixture(page,value);await page.goto('/');await showUsage(page);
 await expect(page.locator('.workspace-overview-trigger')).toHaveAttribute('aria-expanded','false');
 await expect.poll(async()=>Math.round((await page.getByRole('complementary',{name:'Conversation summaries',exact:true}).boundingBox())!.height)).toBeLessThanOrEqual(110);
 await expect.poll(async()=>Math.round((await page.getByRole('region',{name:'Live usage',exact:true}).boundingBox())!.height)).toBe(38);
});
test('the usage summary stays in its rail until an explicit artifact panel takes over',async({page})=>{
 const frame=page.locator('.split-root-workarea .split-workspace');
 await page.setViewportSize({width:1600,height:1000});const plan=await open(page),overviewTrigger=page.locator('.workspace-overview-trigger');await showUsage(page);await expect(overviewTrigger).toHaveAttribute('aria-expanded','false');await expect(page.locator('.project-overview-popover')).toHaveCount(0);await expect(page.getByRole('region',{name:'Live usage',exact:true})).toBeVisible();const main=(await frame.boundingBox())!,dock=(await page.getByRole('complementary',{name:'Conversation summaries',exact:true}).boundingBox())!;expect(dock.y).toBeGreaterThanOrEqual(main.y+main.height-1);expect(dock.x+dock.width).toBeCloseTo(main.x+main.width,0);expect(dock.height).toBeLessThanOrEqual(110);
 await page.getByRole('button',{name:'Open artifact in workspace',exact:true}).click();await expect(plan).toBeHidden();await expect.poll(async()=>{const main=await frame.boundingBox(),panel=await page.locator('.workspace-right').boundingBox();return panel&&main?panel.x>main.x+main.width-1&&panel.x+panel.width>1580&&main.width<1100:null;}).toBe(true);
});
test('the Project overview popover preserves the full chat frame',async({page})=>{
 await page.setViewportSize({width:1440,height:1000});const plan=await open(page);await showUsage(page);await showPlan(page);
 const main=(await page.locator('main.workspace').boundingBox())!,header=(await page.locator('.workspace-header').boundingBox())!,composer=(await page.locator('.composer-dock').boundingBox())!;
 const dock=(await page.getByRole('complementary',{name:'Conversation summaries',exact:true}).boundingBox())!;expect(main.width).toBeGreaterThanOrEqual(420);expect(dock.y).toBeGreaterThanOrEqual(main.y+main.height-1);expect(dock.x).toBeCloseTo(main.x,0);expect(dock.x+dock.width).toBeCloseTo(1440,0);expect(header.x).toBeGreaterThanOrEqual(main.x-1);expect(header.x+header.width).toBeLessThanOrEqual(main.x+main.width+1);expect(composer.x+composer.width/2).toBeCloseTo(main.x+main.width/2,0);
 const overview=(await plan.boundingBox())!;expect(overview.x).toBeGreaterThanOrEqual(0);expect(overview.x+overview.width).toBeLessThanOrEqual(1440);expect(overview.y).toBeGreaterThanOrEqual(0);expect(overview.y+overview.height).toBeLessThanOrEqual(composer.y);
});

test('the Project overview popover has no window controls and keeps the composer draft',async({page})=>{
 await page.setViewportSize({width:1600,height:1100});const plan=await open(page);
 await page.getByRole('textbox',{name:'Message',exact:true}).fill('Keep composing');
 const overviewTrigger=page.locator('.workspace-overview-trigger');await overviewTrigger.evaluate(node=>{if(node.getAttribute('aria-expanded')!=='true')(node as HTMLElement).click();});await expect(overviewTrigger).toHaveAttribute('aria-expanded','true');await expect(plan.getByRole('button',{name:/^Move |^Resize |^Detach |^Close |^Reset /})).toHaveCount(0);await overviewTrigger.click();await expect(overviewTrigger).toHaveAttribute('aria-expanded','false');await expect(page.locator('.project-overview-popover')).toHaveCount(0);await overviewTrigger.click();await expect(overviewTrigger).toHaveAttribute('aria-expanded','true');await expect(page.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('Keep composing');
});

test('closing Project overview leaves the chat frame and artifact renderer intact',async({page})=>{
 await page.setViewportSize({width:1440,height:1000});const plan=await open(page),before=(await page.locator('main.workspace').boundingBox())!;
 const overviewTrigger=page.locator('.workspace-overview-trigger');await overviewTrigger.click();await expect(overviewTrigger).toHaveAttribute('aria-expanded','false');await expect(page.locator('.project-overview-popover')).toHaveCount(0);await expect.poll(async()=>(await page.locator('main.workspace').boundingBox())!.width).toBeCloseTo(before.width,0);
 await overviewTrigger.click();await expect(overviewTrigger).toHaveAttribute('aria-expanded','true');await expect(plan).toBeVisible();await expect(page.getByText('Inspect the checkout calculation.',{exact:true})).toBeVisible();
});

test('narrow explicit tools occupy a bounded flow region without covering composer or Stop',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});const value=snapshot();value.threads[0].status='working';value.threads[0].runId='fixture-run';await serveTaskFixture(page,value);await page.goto('/');await showPlan(page);const usage=await showUsage(page);await expect(usage.getByRole('button',{name:'Open Usage details',exact:true})).toBeVisible();
 const rail=page.getByRole('complementary',{name:'Conversation summaries',exact:true});await expect(rail).toBeVisible();const main=await page.locator('main.workspace').boundingBox(),region=await rail.boundingBox();expect(main!.y+main!.height).toBeLessThanOrEqual(region!.y+1);
 for(const name of ['Message','Stop agent']){const el=name==='Message'?page.getByRole('textbox',{name,exact:true}):page.getByRole('button',{name,exact:true});expect(await el.evaluate(node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);}expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
});
if(captureDirectory)for(const mode of ['light','dark','narrow','narrow-compact']as const)test(`capture floating tools ${mode}`,async({page})=>{
 const narrow=mode.startsWith('narrow');await page.setViewportSize(narrow?{width:390,height:844}:{width:1920,height:1080});const value=snapshot();value.settings.theme=mode==='dark'?'dark':'light';
 if(mode==='narrow-compact'){await serveTaskFixture(page,value);await page.goto('/');await showUsage(page);}
 else{const panel=await open(page,value);await expect(panel.getByText('Repair checkout failures',{exact:true})).toBeVisible();await page.getByRole('button',{name:'Open workspace panel',exact:true}).click();await page.getByRole('tab',{name:'Plan',exact:true}).click();const reader=page.locator('[data-agent-id="reader"]');await expect(reader.getByText('Compare the empty-basket boundary',{exact:true})).toBeVisible();await expect(reader.locator('.plan-agent-summary')).toContainText('50%');await page.getByRole('button',{name:'Hide workspace panel',exact:true}).click();await showPlan(page);await showUsage(page);await expect(page.getByRole('button',{name:'Open Usage details',exact:true})).toBeVisible();}
 await page.waitForTimeout(750);await mkdir(captureDirectory,{recursive:true});await page.screenshot({path:resolve(captureDirectory,`floating-tools-${mode}.png`)});
});

// --- Project picker overview (PR #1307 / issue #1297): picker-embedded overview acceptance ---
const pickerCaptureDirectory=process.env.PROJECT_OVERVIEW_CAPTURE_DIR;
const project={id:'overview-project',name:'Fieldwork',rootPath:'C:/Projects/fieldwork',authority:{kind:'local'} as const,createdAt:'2026-11-04T00:00:00Z'};
const projectHead='a'.repeat(40);
const projectSnapshot=()=>{
 const value=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Inspect the checkout calculation.'}}}});
 value.threads[0].projectId=project.id;value.threads[0].projectName=project.name;
 value.data.push({id:planDataId('task-thread'),threadId:'task-thread',revision:1,provenance:PLANNING_PROVENANCE,createdAt:'2026-10-30T00:00:00Z',value:{version:1,title:'Repair checkout failures',steps:[{id:'inspect',title:'Find the failing boundary',status:'working',requirements:[{id:'first',label:'Reproduce the exact quantity assertion',completed:true},{id:'second',label:'Compare the existing implementation',completed:false}],agentIds:['reader']}],agents:[{id:'reader',commandId:'batch',taskId:'inspect',reportedPercent:null,createdAt:'2026-10-30T00:00:00Z',updatedAt:'2026-10-30T00:00:00Z',name:'Test investigator',task:'Trace the quantity assertion and compare both affected caller paths.',status:'working',completedRequirementIds:['one'],requirements:[{id:'one',label:'Locate the quantity assertion'},{id:'two',label:'Compare the empty-basket boundary'}]}]}});
 value.usage['task-thread']={...EMPTY_USAGE,inputTokens:12640,outputTokens:820,contextTokens:35000,contextWindow:200000};return value;
};

async function serveProject(page:Page,value=projectSnapshot()){
 const host=await serveTaskFixture(page,value);
 await page.route('**/api/workspace',route=>route.fulfill({json:{projects:[project,{...project,id:'other-project',name:'Other project',rootPath:'C:/Projects/other'}],state:{version:1,revision:0,activeCanvasId:'workspace',canvases:[{id:'workspace',name:'Workspace',preset:'workspace',version:1,panels:[],filter:'active',projectIds:[],viewport:{x:0,y:0,zoom:1}}],profiles:[],disabledKinds:[],integrations:{}}}}));
 const context=projectContextSchema.parse({
  project,threadId:'task-thread',machineName:'Local workspace',editor:{available:true,label:'VS Code'},
  branch:'main',head:projectHead,revision:'fixture-revision',changes:{added:18,removed:4,files:3},
  lineage:[],scripts:[{id:'test',name:'Run tests',command:'pnpm test'}],capabilities:{git:true,terminal:true,pullRequests:false},
 });
 await page.route('**/api/projects/*/context*',route=>route.fulfill({json:context}));
 return host;
}

async function showPickerOverview(page:Page){
 await expect(page.locator('[data-split-view="thread:task-thread"]').getByRole('textbox',{name:'Message',exact:true})).toBeEnabled({timeout:30000});
 const panel=page.getByRole('region',{name:'Project overview',exact:true});
 if(!await panel.isVisible())await page.getByRole('button',{name:'Select project',exact:true}).click();
 await expect(panel).toBeVisible();await expect(page.getByRole('combobox',{name:'Search projects',exact:true})).toBeFocused();return panel;
}

async function showUsageOutsidePicker(page:Page){
 if(await page.getByRole('dialog',{name:'Select project',exact:true}).isVisible())await page.keyboard.press('Escape');
 const owner=page.locator('[data-split-view="thread:task-thread"]');await expect(owner.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled({timeout:30000});
 const usage=page.getByRole('region',{name:'Live usage',exact:true});if(!await usage.isVisible())await owner.getByRole('button',{name:'Show live usage',exact:true}).click();await expect(usage).toBeVisible();return usage;
}

async function openPickerOverview(page:Page,value=projectSnapshot()){
 await serveProject(page,value);await page.goto('/');await showUsageOutsidePicker(page);return showPickerOverview(page);
}


test('picker overview sits above the project list without changing workspace geometry',async({page})=>{
 await page.setViewportSize({width:1440,height:1000});await serveProject(page);await page.goto('/');await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled({timeout:30000});
 await expect(page.locator('[data-split-view="plan:task-thread"]')).toBeVisible();const beforeWidth=await stableWorkspaceWidth(page),panel=await showPickerOverview(page),picker=page.getByRole('dialog',{name:'Select project',exact:true});
 const list=picker.getByRole('listbox',{name:'Projects',exact:true});expect((await panel.boundingBox())!.y+(await panel.boundingBox())!.height).toBeLessThanOrEqual((await list.boundingBox())!.y);
 await expect(picker.getByRole('heading',{name:'Current project',exact:true})).toBeVisible();await expect(picker.getByRole('heading',{name:'Switch project',exact:true})).toBeVisible();
 for(const text of [project.rootPath,'Branch','Uncommitted changes','+18','−4','Plan','Repair checkout failures','0 of 1 done'])await expect(panel.getByText(text,{exact:true})).toBeVisible();
 await expect(panel.getByText('Project tools',{exact:true})).toHaveCount(0);await expect(list.getByRole('option',{name:project.name,exact:true})).toContainText('Current');
 const close=picker.getByRole('button',{name:'Close dialog',exact:true});await close.hover();
 expect(await close.locator('svg').evaluate(node=>{const rgb=getComputedStyle(node).color.match(/[\d.]+/g)!;return rgb[0]===rgb[1]&&rgb[1]===rgb[2];})).toBe(true);
 expect(await panel.locator('.project-context-section,.project-context-plan-summary,.project-context-tools,.project-context-group').evaluateAll(nodes=>nodes.every(node=>['Top','Bottom','Left','Right'].every(side=>parseFloat(getComputedStyle(node).getPropertyValue('border-'+side.toLowerCase()+'-width'))===0)))).toBe(true);
 await expect(list.getByRole('option',{name:project.name,exact:true})).toHaveAttribute('aria-selected','true');await expect(list.getByRole('option',{name:'Other project',exact:true})).toBeVisible();
 expect(await stableWorkspaceWidth(page)).toBeCloseTo(beforeWidth,0);
 await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Select project',exact:true})).toBeFocused();expect(await stableWorkspaceWidth(page)).toBeCloseTo(beforeWidth,0);
});

test('visible project actions preserve their payloads and recover after a failed commit',async({page})=>{
 await serveProject(page);const actions:Record<string,unknown>[]=[];
 await page.route('**/api/projects/*/actions',async route=>{expect(new URL(route.request().url()).pathname).toBe('/api/projects/overview-project/actions');const action=route.request().postDataJSON();actions.push(action);await route.fulfill(action.type==='commit'?{status:500,json:{error:{code:'INTERNAL',message:'Synthetic commit failure'}}}:{json:{}});});
 await page.goto('/');const panel=await showPickerOverview(page);
 for(const name of ['Open in VS Code','Add script','Run tests','Commit'])await expect(panel.getByRole('button',{name,exact:true})).toBeVisible();
 await panel.getByRole('button',{name:'Open in VS Code',exact:true}).click();await expect(panel.getByRole('button',{name:'Add script',exact:true})).toBeEnabled();
 await panel.getByRole('button',{name:'Run tests',exact:true}).click();await expect(panel.getByRole('button',{name:'Add script',exact:true})).toBeEnabled();
 await panel.getByRole('button',{name:'Add script',exact:true}).click();await panel.getByRole('textbox',{name:'Script name',exact:true}).fill('Check');await panel.getByRole('textbox',{name:'Command',exact:true}).fill('pnpm check');await panel.locator('form').getByRole('button',{name:'Add script',exact:true}).click();await expect(panel.getByRole('button',{name:'Commit',exact:true})).toBeEnabled();
 await panel.getByRole('button',{name:'Commit',exact:true}).click();await panel.getByRole('textbox',{name:'Commit message',exact:true}).fill('Review picker');await panel.getByRole('button',{name:'Commit changes',exact:true}).click();await expect(panel.getByRole('alert')).toContainText('Synthetic commit failure');
 expect(actions.map(({type,payload,threadId})=>({type,payload,threadId}))).toEqual([{type:'open-editor',payload:{},threadId:'task-thread'},{type:'run-script',payload:{scriptId:'test',expectedThreadEpoch:0},threadId:'task-thread'},{type:'add-script',payload:{name:'Check',command:'pnpm check'},threadId:'task-thread'},{type:'commit',payload:{message:'Review picker',expectedHead:projectHead,revision:'fixture-revision'},threadId:'task-thread'}]);
 await expect(panel.getByRole('button',{name:'Commit changes',exact:true})).toBeEnabled();await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Select project',exact:true})).toBeFocused();
});

test('overview dismissal keeps the composer draft and exposes no floating-window controls',async({page})=>{
 await page.setViewportSize({width:1600,height:1100});const plan=await openPickerOverview(page);await page.keyboard.press('Escape');
 await expect(plan).toBeHidden();await expect(page.getByRole('button',{name:'Select project',exact:true})).toBeFocused();
 const composer=page.getByRole('textbox',{name:'Message',exact:true});await composer.fill('Keep composing');await expect(composer).toHaveValue('Keep composing');await showPickerOverview(page);
 await expect(plan.getByRole('button',{name:/^Move |^Resize |^Detach |^Close |^Reset /})).toHaveCount(0);await page.keyboard.press('Escape');await expect(plan).toBeHidden();await showPickerOverview(page);await expect(composer).toHaveValue('Keep composing');
});

test('picker polling preserves overview identity and search; reopening keeps the artifact renderer stable',async({page})=>{
 await page.setViewportSize({width:1440,height:1000});const host=await serveProject(page);await page.goto('/');const plan=await showPickerOverview(page),body=await plan.elementHandle(),artifact=await page.getByText('Inspect the checkout calculation.',{exact:true}).elementHandle();
 const search=page.getByRole('combobox',{name:'Search projects',exact:true});await search.fill('Other');await host.publish();await expect(search).toHaveValue('Other');expect(await plan.evaluate((node,old)=>node===old,body)).toBe(true);
 await page.keyboard.press('Escape');await showPickerOverview(page);expect(await page.getByText('Inspect the checkout calculation.',{exact:true}).evaluate((node,old)=>node===old,artifact)).toBe(true);
});

test('overview actions retain their bound project, report failures, and remain keyboard reachable',async({page})=>{
 await serveProject(page);await page.goto('/');const plan=await showPickerOverview(page),search=page.getByRole('combobox',{name:'Search projects',exact:true});
 await expect(plan.getByRole('button',{name:'main',exact:true})).toBeEnabled();await search.press('Shift+Tab');await expect(plan.getByRole('button',{name:'Project memory',exact:true})).toBeFocused();
 await plan.getByRole('button',{name:'main',exact:true}).click();await plan.getByRole('textbox',{name:'New branch',exact:true}).fill('review-picker');
 let action:unknown;await page.route('**/api/projects/*/actions',async route=>{action=route.request().postDataJSON();expect(new URL(route.request().url()).pathname).toBe('/api/projects/overview-project/actions');await route.fulfill({status:500,json:{error:{code:'INTERNAL',message:'Synthetic branch failure'}}});});
 await plan.getByRole('button',{name:'Create branch',exact:true}).click();await expect(plan.getByRole('alert')).toContainText('Synthetic branch failure');expect(action).toMatchObject({type:'branch',threadId:'task-thread',payload:{name:'review-picker',expectedHead:projectHead,revision:'fixture-revision'}});
 await expect(search).toBeEnabled();await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Select project',exact:true})).toBeFocused();
 await showPickerOverview(page);await expect(plan.getByRole('button',{name:'Open full plan',exact:true})).toHaveCount(0);
 await plan.getByRole('button',{name:/^Uncommitted changes/}).click();await expect(page.getByRole('dialog',{name:'Select project',exact:true})).toBeHidden();await expect(page.locator('[data-split-view="diff:task-thread"]')).toBeVisible();
});

test('narrow picker stays within the viewport and returns keyboard access to composer and Stop',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});const value=projectSnapshot();value.threads[0].status='working';value.threads[0].runId='fixture-run';await serveProject(page,value);await page.goto('/');await showPickerOverview(page);
 const picker=page.getByRole('dialog',{name:'Select project',exact:true}),bounds=(await picker.boundingBox())!;expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.y).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(390);expect(bounds.y+bounds.height).toBeLessThanOrEqual(844);
 await expect(picker.getByRole('option',{name:project.name,exact:true})).toBeVisible();
 await picker.getByRole('button',{name:'Add project',exact:true}).press('Tab');
 await expect(picker.getByRole('button',{name:'Change color for Fieldwork',exact:true})).toBeFocused();
 await page.keyboard.press('Escape');
 await expect(page.getByRole('button',{name:'Select project',exact:true})).toBeFocused();
 for(const name of ['Message','Stop agent']){const el=name==='Message'?page.getByRole('textbox',{name,exact:true}):page.getByRole('button',{name,exact:true});expect(await el.evaluate(node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);}expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
});
if(pickerCaptureDirectory)for(const mode of ['light','dark','mobile']as const)test('capture project picker '+mode,async({page})=>{
 await page.setViewportSize(mode==='mobile'?{width:390,height:844}:{width:1440,height:900});const value=projectSnapshot();value.settings.theme=mode==='light'?'light':'dark';await serveProject(page,value);await page.goto('/');await showPickerOverview(page);
 const picker=page.getByRole('dialog',{name:'Select project',exact:true});await expect(picker.getByRole('button',{name:'main',exact:true})).toBeEnabled();
 await picker.evaluate(node=>Promise.all(node.getAnimations().map(a=>a.finished.catch(()=>{}))));await mkdir(pickerCaptureDirectory,{recursive:true});await page.screenshot({path:resolve(pickerCaptureDirectory,'project-picker-'+mode+'.png')});
});
