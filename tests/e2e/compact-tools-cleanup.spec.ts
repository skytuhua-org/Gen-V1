import {test,expect,type Page} from '@playwright/test';
import {resolve} from 'node:path';
import {createWorkspaceCanvas} from '../../packages/core/workspace-layout';
import {planDataId,PLANNING_PROVENANCE} from '../../packages/contracts/planning';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';

const fixtureModule='/@fs/'+encodeURI(resolve(import.meta.dirname,'workspace-app-fixture.tsx').replaceAll('\\','/'));
async function fixture(page:Page,stablePlugins=false){
 const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Authored cleanup fixture'}}}});
 snapshot.artifacts=[];snapshot.userStates=[];snapshot.settings.theme='dark';snapshot.threads[0]={...snapshot.threads[0],title:'Original conversation',projectId:'project',projectName:'Original project'};
 snapshot.messages=[{id:'owner-message',threadId:'task-thread',role:'user',content:'Keep this original conversation readable while project details and live usage are expanded. '.repeat(3),runId:null,createdAt:'2026-11-04'}];
 snapshot.usage['task-thread']={inputTokens:1200,outputTokens:80,contextTokens:3000,contextWindow:100000,cost:0.002,activity:'idle',sessionPercent:null,weeklyPercent:null};
 const host=await serveTaskFixture(page,snapshot);
 if(stablePlugins)await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[],extensions:[]}}));
 await page.route('**/api/workspace',route=>route.fulfill({json:{projects:[{id:'project',name:'Original project',authority:{kind:'local'},createdAt:'2026-11-04T00:00:00.000Z'}],state:{version:1,revision:0,activeCanvasId:'main',canvases:[createWorkspaceCanvas('workspace','Workspace','main')],profiles:[],disabledKinds:[],integrations:{}}}}));
 await page.route('**/api/projects/project/context?*',route=>route.fulfill({json:{project:{id:'project',name:'Original project',authority:{kind:'local'},createdAt:'2026-11-04'},threadId:'task-thread',machineName:'Fixture',editor:{available:false,label:'Editor'},branch:null,head:null,changes:{added:null,removed:null,files:null},lineage:[{id:'previous',title:'Previous agent',status:'ready'}],scripts:[],capabilities:{git:false,terminal:false,pullRequests:false}}}));
 await page.route('**/compact-tools-check',route=>route.fulfill({contentType:'text/html',body:`<html><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${fixtureModule}');</script></html>`}));
 await page.emulateMedia({reducedMotion:'reduce'});await page.goto('/compact-tools-check');await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();return host;
}

async function openOverview(page:Page){
 const trigger=page.getByRole('button',{name:'Expand Project overview',exact:true});if(await trigger.count())await trigger.click();
 const overview=page.locator('.project-overview-popover');await expect(overview).toBeVisible();return overview;
}
async function showLiveUsage(page:Page){
 const direct=page.locator('.composer-usage-launcher');await expect(direct).toHaveAttribute('aria-label','Show live usage');
 if(await direct.isVisible())await direct.click();else{await page.getByRole('button',{name:'More composer actions',exact:true}).click();await page.getByRole('menuitem',{name:'Show live usage',exact:true}).click();}
 const usage=page.getByRole('region',{name:'Live usage',exact:true});await expect(usage).toBeVisible();
 await page.getByRole('button',{name:'Inspect live usage',exact:true}).click();await expect(page.getByRole('region',{name:'Runtime usage details',exact:true})).toBeVisible();return usage;
}
const overlap=(a:{x:number;y:number;width:number;height:number},b:{x:number;y:number;width:number;height:number})=>a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;
test('expanded protected tools stay compact and clear the original conversation and composer',async({page})=>{
 await fixture(page);
 const baseWidth=(await page.locator('.split-workspace').boundingBox())!.width,usage=await showLiveUsage(page),context=await openOverview(page);
 const c=(await context.boundingBox())!,u=(await usage.boundingBox())!;
 expect(c.width).toBeLessThanOrEqual(320);expect(c.height).toBeLessThanOrEqual(420);expect(u.width).toBeLessThanOrEqual(300);
 const bubble=(await page.locator('.message-user>.message-content').boundingBox())!,composer=(await page.locator('.composer').boundingBox())!;
 expect(overlap(u,composer)).toBe(false);expect(overlap(u,bubble)).toBe(false);expect(overlap(c,composer)).toBe(false);
 await expect(context.getByRole('button',{name:/Close|Move|Resize|Detach/})).toHaveCount(0);await expect(usage.getByRole('button',{name:/Close|Move|Resize|Detach/})).toHaveCount(0);
 await page.screenshot({path:'.harness-ui-cleanup-20261104/compact-ui/expanded-desktop.png'});
 await page.keyboard.press('Escape');await page.getByRole('button',{name:'Minimize live usage',exact:true}).click();
 await expect.poll(async()=>(await page.locator('.split-workspace').boundingBox())!.width).toBeCloseTo(baseWidth,0);
});

test('only the sidebar owns collapse while the header preserves reopen and mobile access',async({page})=>{
 await fixture(page);const sidebar=page.getByRole('complementary',{name:'Thread navigation',exact:true}),draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Keep this original draft');
 await expect(sidebar.getByRole('button',{name:'Collapse sidebar',exact:true})).toBeVisible();await expect(page.locator('.workspace-header .desktop-sidebar-toggle')).toHaveCount(0);
 await sidebar.getByRole('button',{name:'Collapse sidebar',exact:true}).click();await page.getByRole('button',{name:'Expand sidebar',exact:true}).click();await expect(sidebar.getByRole('button',{name:'Collapse sidebar',exact:true})).toBeVisible();
 await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'Open navigation',exact:true}).click();await expect(sidebar).toBeVisible();await sidebar.getByRole('button',{name:'Close navigation',exact:true}).click();await expect(page.getByRole('button',{name:'Open navigation',exact:true})).toBeVisible();
 await expect(draft).toHaveValue('Keep this original draft');
});

for(const width of [1280,1100,960,700,390])test(`expanded tools leave chat usable at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:844});await fixture(page);const draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Still writing in the original chat');
 const usage=await showLiveUsage(page),context=await openOverview(page);
 for(const tool of [context,usage]){await expect(tool).toBeVisible();const rect=(await tool.boundingBox())!;expect(rect.x).toBeGreaterThanOrEqual(0);expect(rect.x+rect.width).toBeLessThanOrEqual(width);expect(rect.y+rect.height).toBeLessThanOrEqual(844);}
 const composer=(await page.locator('.composer').boundingBox())!,bubble=(await page.locator('.message-user>.message-content').boundingBox())!;
 for(const target of [composer,bubble])expect(overlap((await usage.boundingBox())!,target)).toBe(false);
 expect(overlap((await context.boundingBox())!,composer)).toBe(false);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await expect(draft).toHaveValue('Still writing in the original chat');
 await page.screenshot({path:`.harness-ui-cleanup-20261104/compact-ui/expanded-${width}.png`});
});

test('a ready long plan expands the compact context without taking draft focus',async({page})=>{
 const host=await fixture(page),draft=page.getByRole('textbox',{name:'Message',exact:true});await expect(page.locator('.project-overview-popover')).toHaveCount(0);await draft.fill('Keep writing as the plan arrives');await draft.focus();
 host.snapshot.data.push({id:planDataId('task-thread'),threadId:'task-thread',revision:1,provenance:PLANNING_PROVENANCE,createdAt:'2026-11-04T00:00:00Z',value:{version:1,title:'Review the next steps',steps:Array.from({length:15},(_,i)=>({id:'step-'+i,title:`Review source step ${i+1}`,status:i===0?'working':'pending',requirements:[],agentIds:[]})),agents:[]}});
 await host.publish();const context=page.locator('.project-overview-popover');await expect(context).toBeVisible();await expect(context.getByRole('region',{name:'Plan summary',exact:true})).toContainText('Review the next steps');
 const planRail=page.locator('.plan-status:visible');await expect(planRail).toContainText('Review source step 1');await expect(draft).toBeFocused();await expect(draft).toHaveValue('Keep writing as the plan arrives');
 expect((await context.boundingBox())!.height).toBeLessThanOrEqual(420);
 await page.getByRole('button',{name:'Collapse Project overview',exact:true}).click();const collapsed=page.getByRole('button',{name:'Expand Project overview',exact:true});await expect(collapsed).toHaveAttribute('aria-expanded','false');await collapsed.click();await expect(context.getByRole('region',{name:'Plan summary',exact:true})).toContainText('Review the next steps');
 await planRail.getByText('Review source step 15',{exact:true}).scrollIntoViewIfNeeded();await expect(planRail.getByText('Review source step 15',{exact:true})).toBeVisible();
 await page.screenshot({path:'.harness-ui-cleanup-20261104/compact-ui/ready-plan.png'});
});

test('minimized tools leave the first message and composer clear without reserving a chat column',async({page})=>{
 await fixture(page);for(const width of [1280,1440]){
  await page.setViewportSize({width,height:1000});const before=(await page.locator('.split-workspace').boundingBox())!.width;
  await expect(page.locator('.project-overview-popover')).toHaveCount(0);await expect(page.getByRole('region',{name:'Live usage',exact:true})).toHaveCount(0);
  await expect(page.locator('.message-user>.message-content')).toBeVisible();await expect(page.locator('.composer')).toBeVisible();
  expect((await page.locator('.split-workspace').boundingBox())!.width).toBeCloseTo(before,0);expect(await page.locator('main.workspace').evaluate(node=>getComputedStyle(node).paddingRight)).toBe('0px');
 }
 await page.screenshot({path:'.harness-ui-cleanup-20261104/compact-ui/minimized-desktop.png'});
});

test('compact workspace chrome keeps one 36px row with keyboard-safe icon actions',async({page})=>{
 await page.setViewportSize({width:390,height:760});
 await fixture(page,true);
 const row=page.locator('.workspace-switcher'),navigation=page.getByRole('button',{name:'Open navigation',exact:true}),workspace=page.getByRole('button',{name:'Workspace',exact:true}),allAgents=page.getByRole('button',{name:'All Agents',exact:true}),overview=page.getByRole('button',{name:'Expand Project overview',exact:true}),layouts=page.getByRole('button',{name:'Layouts',exact:true}),panel=page.getByRole('button',{name:'Open workspace panel',exact:true});
 for(const control of [navigation,workspace,allAgents,overview,layouts,panel])await expect(control).toBeVisible();
 const rowBox=(await row.boundingBox())!;
 expect(rowBox.height).toBe(36);
 const geometry=[] as {name:string;x:number;y:number;width:number;height:number}[];
 for(const [name,control] of [['navigation',navigation],['workspace',workspace],['allAgents',allAgents],['overview',overview],['layouts',layouts],['panel',panel]] as const){
  const box=(await control.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(rowBox.y);expect(box.y+box.height).toBeLessThanOrEqual(rowBox.y+rowBox.height+0.5);expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(390);
  geometry.push({name,...box});
 }
 for(const control of [navigation,overview,layouts,panel]){const box=(await control.boundingBox())!;expect(box.width).toBe(28);expect(box.height).toBe(28);}
 expect((await navigation.boundingBox())!.x).toBe(8);
 expect(await workspace.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);expect(await allAgents.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
 for(let index=1;index<geometry.length;index+=1)expect(geometry[index].x).toBeGreaterThanOrEqual(geometry[index-1].x+geometry[index-1].width);
 await navigation.focus();
 for(const control of [workspace,allAgents,overview,layouts,panel]){await page.keyboard.press('Tab');await expect(control).toBeFocused();}
 await overview.press('Enter');await expect(page.getByRole('region',{name:'Project overview window',exact:true})).toBeVisible();await page.keyboard.press('Escape');await expect(overview).toBeFocused();
 await layouts.press('Enter');await expect(page.getByRole('dialog',{name:'Saved layouts',exact:true})).toBeVisible();await page.keyboard.press('Escape');await expect(layouts).toBeFocused();
 const panelToggle=row.locator('.workspace-panel-toggle');await panel.press('Enter');await expect(panelToggle).toHaveAttribute('aria-pressed','true');await panelToggle.press('Enter');await expect(panelToggle).toHaveAttribute('aria-pressed','false');
 expect(await row.boundingBox().then(box=>box!.height)).toBe(36);expect(await page.locator('.canvas-filter').count()).toBe(0);
 await page.screenshot({path:'.harness-ui-cleanup-20261104/compact-ui/workspace-chrome-390.png'});
});
