import {test,expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {EMPTY_USAGE} from '../../packages/contracts';
import {PLANNING_PROVENANCE,planDataId} from '../../packages/contracts/planning';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';

const snapshot=()=>{
 const value=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Inspect the checkout calculation.'}}}});
 value.data.push({id:planDataId('task-thread'),threadId:'task-thread',revision:1,provenance:PLANNING_PROVENANCE,createdAt:'2026-10-30T00:00:00Z',value:{version:1,title:'Repair checkout failures',steps:[{id:'inspect',title:'Find the failing boundary',status:'working',requirements:[{id:'first',label:'Reproduce the exact quantity assertion',completed:true},{id:'second',label:'Compare the existing implementation',completed:false}],agentIds:['reader']}],agents:[{id:'reader',commandId:'batch',taskId:'inspect',reportedPercent:null,createdAt:'2026-10-30T00:00:00Z',updatedAt:'2026-10-30T00:00:00Z',name:'Test investigator',task:'Trace the quantity assertion and compare both affected caller paths.',status:'working',completedRequirementIds:['one'],requirements:[{id:'one',label:'Locate the quantity assertion'},{id:'two',label:'Compare the empty-basket boundary'}]}]}});
 value.usage['task-thread']={...EMPTY_USAGE,inputTokens:12640,outputTokens:820,contextTokens:35000,contextWindow:200000};return value;
};
for(const theme of ['dark','light'] as const)test(`consolidated conversation header in ${theme}`,async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const value=snapshot();value.settings.theme=theme;
 await serveTaskFixture(page,value);await page.goto('/');
 const draft=page.getByRole('textbox',{name:'Message',exact:true});await expect(draft).toBeEnabled({timeout:15000});
 const header=page.locator('.workspace-header.chat-view-header');await expect(header).toBeVisible();
 await expect.poll(async()=>(await header.boundingBox())?.height).toBe(48);
 await draft.focus();
 for(const width of [1100,1440]){
  await page.setViewportSize({width,height:900});
  await expect.poll(async()=>(await header.boundingBox())?.height).toBe(48);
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
 const directory=process.env.HEADER_CAPTURE_DIR;
 if(directory){await mkdir(directory,{recursive:true});await page.screenshot({path:resolve(directory,`conversation-${theme}.png`)});}
});
test('workspace artifact stays inside its panel and keeps the same renderer',async({page})=>{
 await page.setViewportSize({width:1920,height:1080});await serveTaskFixture(page,snapshot());await page.goto('/');
 const text=await page.getByText('Inspect the checkout calculation.',{exact:true}).elementHandle();await page.getByRole('button',{name:'Open in side panel',exact:true}).click();
 const panel=page.getByRole('region',{name:'Workspace panel',exact:true}),artifact=page.locator('.artifact-in-workspace');await expect(panel).toBeVisible();await expect(artifact).toBeVisible();
 await expect.poll(async()=>{const w=await panel.boundingBox(),a=await artifact.boundingBox();return Boolean(w&&a&&Math.abs(w.x+w.width-1920)<1&&a.x>=w.x&&a.x+a.width<=w.x+w.width+1);}).toBe(true);
 expect(await page.getByText('Inspect the checkout calculation.',{exact:true}).evaluate((node,old)=>node===old,text)).toBe(true);
});
test('narrow explicit tools occupy a bounded flow region without covering composer or Stop',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});const value=snapshot();value.threads[0].status='working';value.threads[0].runId='fixture-run';await serveTaskFixture(page,value);await page.goto('/');await page.getByRole('button',{name:'Open workspace panel',exact:true}).click();
 const panel=page.locator('.workspace-right');await expect(panel).toBeVisible();await expect.poll(async()=>{const main=(await page.locator('main.chat-view-surface').boundingBox())!,region=(await panel.boundingBox())!;return main.y+main.height<=region.y+1&&region.y+region.height<=845;}).toBe(true);
 for(const name of ['Message','Stop agent']){const el=name==='Message'?page.getByRole('textbox',{name,exact:true}):page.getByRole('button',{name,exact:true});expect(await el.evaluate(node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);}expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
});
// --- Project picker, opened from the empty conversation ---
const project={id:'overview-project',name:'Fieldwork',rootPath:'C:/Projects/fieldwork',authority:{kind:'local'} as const,createdAt:'2026-11-04T00:00:00Z'};
const projectSnapshot=()=>{const value=snapshot();value.messages=[];value.artifacts=[];value.threads[0].projectId=project.id;value.threads[0].projectName=project.name;return value;};

async function serveProject(page:Page,value=projectSnapshot()){
 const host=await serveTaskFixture(page,value);
 await page.route('**/api/workspace',route=>route.fulfill({json:{projects:[project,{...project,id:'other-project',name:'Other project',rootPath:'C:/Projects/other'}],state:{version:1,revision:0,activeCanvasId:'workspace',canvases:[{id:'workspace',name:'Workspace',preset:'workspace',version:1,panels:[],filter:'active',projectIds:[],viewport:{x:0,y:0,zoom:1}}],profiles:[],disabledKinds:[],integrations:{}}}}));
 return host;
}

async function showPicker(page:Page){
 await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled({timeout:30000});
 await page.locator('.composer-project').click();
 const picker=page.getByRole('dialog',{name:'Select project',exact:true});await expect(picker).toBeVisible();await expect(page.getByRole('combobox',{name:'Search projects',exact:true})).toBeFocused();return picker;
}

test('picker polling preserves its identity and search, and dismissal keeps the composer draft',async({page})=>{
 await page.setViewportSize({width:1440,height:1000});const host=await serveProject(page);await page.goto('/');
 const composer=page.getByRole('textbox',{name:'Message',exact:true});await expect(composer).toBeEnabled({timeout:30000});await composer.fill('Keep composing');
 const picker=await showPicker(page),body=await picker.elementHandle(),search=page.getByRole('combobox',{name:'Search projects',exact:true});
 await search.fill('Other');await host.publish();await expect(search).toHaveValue('Other');expect(await picker.evaluate((node,old)=>node===old,body)).toBe(true);
 await page.keyboard.press('Escape');await expect(picker).toBeHidden();await expect(page.locator('.composer-project')).toBeFocused();await expect(composer).toHaveValue('Keep composing');
});

test('narrow picker stays within the viewport and returns keyboard access to composer and Stop',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});const value=projectSnapshot();value.threads[0].status='working';value.threads[0].runId='fixture-run';await serveProject(page,value);await page.goto('/');const picker=await showPicker(page),bounds=(await picker.boundingBox())!;expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.y).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(390);expect(bounds.y+bounds.height).toBeLessThanOrEqual(844);
 await expect(picker.getByRole('option',{name:project.name,exact:true})).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(page.locator('.composer-project')).toBeFocused();
 for(const name of ['Message','Stop agent']){const el=name==='Message'?page.getByRole('textbox',{name,exact:true}):page.getByRole('button',{name,exact:true});expect(await el.evaluate(node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);}expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
});
