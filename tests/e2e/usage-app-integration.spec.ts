import {test,expect,type Locator,type Page} from '@playwright/test';
import {taskFixture,serveTaskFixture} from './task-interface-fixture';
import {createSplitWorkspaceLayout,applySplitWorkspaceCommand} from '../../packages/core/split-workspace-layout';
const modal=(page:Page)=>page.getByRole('dialog',{name:'Usage',exact:true});
async function expectLiveUsageAccess(scope:Page|Locator){
 const direct=scope.getByRole('button',{name:'Show live usage',exact:true}),overflow=scope.getByRole('button',{name:'More composer actions',exact:true});
 await expect.poll(async()=>await direct.isVisible()||await overflow.isVisible()).toBe(true);
}
async function expectLiveUsagePressed(scope:Page|Locator,page:Page,label:'Show live usage'|'Hide live usage',pressed:'true'|'false'){
 const direct=scope.locator('.composer-usage-launcher');
 // The overflow keeps its real control mounted out of flow. Wait for that
 // source of truth before choosing the visible direct or overflow contract;
 // role queries alone can race the transient overflow trigger during reloads.
 await expect(direct).toHaveAttribute('aria-label',label);
 await expect(direct).toHaveAttribute('aria-pressed',pressed);
 if(await direct.isVisible())return;
 const overflow=scope.getByRole('button',{name:'More composer actions',exact:true});
 await expect(overflow).toBeVisible();
 await overflow.click();
 const item=page.getByRole('menuitem',{name:label,exact:true});
 await expect(item).toHaveAttribute('aria-pressed',pressed);
 await page.keyboard.press('Escape');
}
async function clickLiveUsage(scope:Page|Locator,page:Page,label:'Show live usage'|'Hide live usage'){
 const direct=scope.getByRole('button',{name:label,exact:true}),overflow=scope.getByRole('button',{name:'More composer actions',exact:true});
 await expect.poll(async()=>await direct.isVisible()||await overflow.isVisible()).toBe(true);
 if(await direct.isVisible()){await direct.click();return;}
 await overflow.click();
 const item=page.getByRole('menuitem',{name:label,exact:true});
 await expect(item).toBeVisible();await item.click();
}

async function host(page:Page,{split=false,mode='split'}:{split?:boolean;mode?:'missing'|'v2-chat'|'v3-chat'|'split'}={}){
 const s=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Synthetic Usage App integration'}}}});
 s.artifacts=[];s.data=[];s.messages=[];s.userStates=[];
 s.threads[0].sessionPath='/fixture/pi/tasks/task-thread/sessions/session.jsonl';
 s.usage={'task-thread':{contextTokens:8000,contextWindow:10000,inputTokens:7,outputTokens:null,cost:null,activity:'idle',sessionPercent:null,weeklyPercent:null}};
 s.settings.preferences={showUsageFooter:true,showComposerContext:true};
 if(split){s.threads.push({...s.threads[0],id:'other',title:'Other synthetic owner'});s.usage.other={...s.usage['task-thread'],inputTokens:999};}
 s.memory=[{id:'note',threadId:'task-thread',key:'preserved',content:'Keep the existing source decision.',revision:3,author:'user',updatedAt:'2026-11-05T00:00:00.000Z'}];
 const h=await serveTaskFixture(page,s);
 await page.route(/\/api\/threads\/[^/]+\/tool-programs$/,r=>r.fulfill({json:{programs:[],kernels:[],available:{javascript:false,python:false,replay:false},resetNotice:'Reset clears variables. It does not undo files or prior remote effects. Previous cells are never replayed.'}}));
 await page.route('**/api/workspace',r=>r.fulfill({json:{state:{version:1,revision:1,activeCanvasId:'main',canvases:[{id:'main',version:1,name:'Workspace',preset:'workspace',viewport:{x:0,y:0,zoom:1},panels:[],filter:'all',projectIds:[]}],disabledKinds:[],integrations:{},profiles:[]},projects:[]}}));
 if(split){
  await page.addInitScript(mode=>{localStorage.removeItem('harness:workspace-mode:v2');localStorage.removeItem('harness:workspace-mode:v3');if(mode!=='missing')localStorage.setItem(mode==='v2-chat'?'harness:workspace-mode:v2':'harness:workspace-mode:v3',mode==='split'?'split':'chat');},mode);
  let layout=applySplitWorkspaceCommand(createSplitWorkspaceLayout(),'view.open',{paneId:'pane-main',view:{id:'thread:task-thread',kind:'thread',binding:{authority:{kind:'local'},threadId:'task-thread'}}});
  layout=applySplitWorkspaceCommand(layout,'pane.split',{paneId:'pane-main',newPaneId:'pane-other',splitId:'usage-split',axis:'horizontal',view:{id:'thread:other',kind:'thread',binding:{authority:{kind:'local'},threadId:'other'}}});
  await page.route('**/api/split-workspace?*',r=>r.fulfill({json:layout}));
  await page.route('**/api/split-workspace/profiles?*',r=>r.fulfill({json:[]}));
  await page.route('**/api/split-workspace/commands',r=>{const c=r.request().postDataJSON();layout=applySplitWorkspaceCommand(layout,c.type,c.payload);return r.fulfill({json:{commandId:c.id,eventSeq:1,result:layout}});});
 }
 await page.goto('/');await expect(page.locator('textarea[aria-label="Message"]').first()).toBeVisible({timeout:15000});return h;
}
test('actual App sidebar Usage opens canonical modal and retains the conversation draft',async({page})=>{
 const h=await host(page),draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Preserve this draft');
 await page.getByRole('button',{name:'App controls',exact:true}).click();await page.getByRole('menuitem',{name:'Usage',exact:true}).click();await expect(modal(page)).toBeVisible();
 await modal(page).getByRole('tab',{name:'Tokens',exact:true}).click();await expect(modal(page)).toContainText('7');await expect(modal(page)).toContainText('Not reported');
 await expect(modal(page)).not.toContainText('Thread memory');await page.keyboard.press('Escape');await expect(draft).toHaveValue('Preserve this draft');
 expect(h.commands.filter(x=>x.type==='thread.create'||x.type==='message.send')).toHaveLength(0);
});
for(const width of [375,768,1440])test(`actual App live usage launcher starts closed and toggles the direct summary launcher at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:900});await host(page);
 const summary=page.getByRole('region',{name:'Live usage',exact:true}),open=summary.getByRole('button',{name:'Open Usage details',exact:true});
 await expectLiveUsageAccess(page);await expectLiveUsagePressed(page,page,'Show live usage','false');await expect(summary).toBeHidden();await expect(modal(page)).toHaveCount(0);
 await clickLiveUsage(page,page,'Show live usage');await expectLiveUsagePressed(page,page,'Hide live usage','true');await expect(summary).toBeVisible();
 await expect(open).toBeVisible();await expect(open).toContainText('7 input tokens');expect(await open.getAttribute('aria-expanded')).toBeNull();await expect(summary.getByRole('region',{name:'Runtime usage details'})).toHaveCount(0);
 await clickLiveUsage(page,page,'Hide live usage');await expect(summary).toBeHidden();await expectLiveUsagePressed(page,page,'Show live usage','false');
 await clickLiveUsage(page,page,'Show live usage');await expect(open).toBeVisible();await expect(summary.getByRole('region',{name:'Runtime usage details'})).toHaveCount(0);
 await page.reload();await expectLiveUsagePressed(page,page,'Hide live usage','true');
 await expect(open).toBeVisible();await expect(summary.getByRole('region',{name:'Runtime usage details'})).toHaveCount(0);
 await clickLiveUsage(page,page,'Hide live usage');await expect(summary).toBeHidden();
 await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('harness:task-tool-open:usage:v1') ?? 'null'))).toEqual({open:false});
 await page.reload();await expectLiveUsagePressed(page,page,'Show live usage','false');await expect(summary).toBeHidden();
});
test('actual App Live usage preference controls the composer launcher without opening the summary',async({page})=>{
 const h=await host(page),launcher=page.locator('.composer-usage-launcher'),summary=page.getByRole('region',{name:'Live usage',exact:true});
 h.snapshot.settings.preferences={...h.snapshot.settings.preferences,showUsageFooter:false};await h.publish();await expect(launcher).toHaveCount(0);await expect(summary).toBeHidden();
 h.snapshot.settings.preferences={...h.snapshot.settings.preferences,showUsageFooter:true};await h.publish();await expect(launcher).toBeVisible();await expect(launcher).toHaveAttribute('aria-pressed','false');await expect(summary).toBeHidden();
 await launcher.click();await expect(summary).toBeVisible();
 h.snapshot.settings.preferences={...h.snapshot.settings.preferences,showUsageFooter:false};await h.publish();await expect(launcher).toHaveCount(0);await expect(summary).toBeHidden();
});
test('split conversation launchers control the shared direct launcher for the active pane and restore shared open state after reload',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 await host(page,{split:true});
 const first=page.locator('[data-split-view="thread:task-thread"]'),second=page.locator('[data-split-view="thread:other"]');
 const summary=page.getByRole('region',{name:'Live usage',exact:true}),launchers=page.locator('.composer-usage-launcher'),open=summary.getByRole('button',{name:'Open Usage details',exact:true});
 await expect(launchers).toHaveCount(2);await expect(summary).toBeHidden();
 for(const pane of [first,second])await expectLiveUsagePressed(pane,page,'Show live usage','false');
 await first.getByRole('textbox',{name:'Message',exact:true}).fill('Keep the first pane draft');
 await clickLiveUsage(first,page,'Show live usage');
 await expectLiveUsagePressed(first,page,'Hide live usage','true');
 await expect(summary).toBeVisible();await expect(summary).toContainText('7 input tokens');expect(await open.getAttribute('aria-expanded')).toBeNull();
 await second.getByRole('textbox',{name:'Message',exact:true}).fill('Keep the second pane draft');
 await expect(summary.getByText('999 input tokens',{exact:true})).toBeVisible();
 await expectLiveUsagePressed(second,page,'Hide live usage','true');
 await clickLiveUsage(second,page,'Hide live usage');await expect(summary).toBeHidden();
 await clickLiveUsage(second,page,'Show live usage');await expect(summary).toBeVisible();
 await expect(summary.getByText('999 input tokens',{exact:true})).toBeVisible();await expect(summary.getByRole('region',{name:'Runtime usage details'})).toHaveCount(0);
 await open.click();await expect(modal(page)).toBeVisible();
 await modal(page).getByRole('tab',{name:'Tokens',exact:true}).click();await expect(modal(page)).toContainText('Other synthetic owner');await expect(modal(page)).toContainText('999');
 await page.keyboard.press('Escape');await expect(open).toBeFocused();
 await page.reload();await expect(launchers).toHaveCount(2);await expect(summary).toBeVisible();
 await expect(open).toBeVisible();expect(await open.getAttribute('aria-expanded')).toBeNull();
 for(const pane of [first,second])await expectLiveUsagePressed(pane,page,'Hide live usage','true');
 await expect(first.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('Keep the first pane draft');
 await expect(second.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('Keep the second pane draft');
});
test('actual App Live usage row is a direct launcher and opens the same Usage modal',async({page})=>{
 await host(page);await clickLiveUsage(page,page,'Show live usage');const summary=page.getByRole('region',{name:'Live usage',exact:true}),open=summary.getByRole('button',{name:'Open Usage details',exact:true});
 await expect(open).toBeVisible();expect(await open.getAttribute('aria-expanded')).toBeNull();await expect(summary.locator('.lucide-chevron-down')).toHaveCount(0);await expect(summary.locator('.lucide-arrow-up-right')).toHaveCount(1);
 await open.click();await expect(modal(page)).toBeVisible();
 await page.keyboard.press('Escape');await expect(open).toBeFocused();
});
test('actual App context portal protects IME, retains its owner command, and never infers a receipt',async({page})=>{
 const h=await host(page),opener=page.getByRole('button',{name:'Inspect context usage',exact:true});await opener.click();
 const popup=page.getByRole('dialog',{name:'Context inspector'}),compact=popup.getByRole('button',{name:'Compact now',exact:true});
 await compact.focus();await compact.dispatchEvent('keydown',{key:'Escape',isComposing:true});await expect(popup).toBeVisible();
 await compact.click();await expect(popup).toBeVisible();await expect.poll(()=>h.commands.filter(x=>x.type==='run.compact').map(x=>x.threadId)).toEqual(['task-thread']);
 h.snapshot.usage['task-thread'].contextTokens=4000;await h.publish();await expect(popup).not.toContainText('Freed');
 await page.keyboard.press('Escape');await expect(opener).toBeFocused();
});
test('actual App captured usage scope does not switch to another thread on snapshots',async({page})=>{
 const h=await host(page);await page.getByRole('button',{name:'App controls',exact:true}).click();await page.getByRole('menuitem',{name:'Usage',exact:true}).click();await modal(page).getByRole('tab',{name:'Tokens',exact:true}).click();
 h.snapshot.threads.push({...h.snapshot.threads[0],id:'other',title:'Other synthetic owner'});h.snapshot.usage.other={...h.snapshot.usage['task-thread'],inputTokens:999};h.snapshot.activeThreadId='other';await h.publish();
 await expect(modal(page)).toContainText('Source-bound task fixture');await expect(modal(page)).not.toContainText('999');
});
test('canonical App migrates the old Usage route without a modal and leaves saved Thread memory reachable',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('harness:shell-layout:v1',JSON.stringify({activeTab:'usage',rightPanelOpen:true,rightPanelWidth:380,sidebarCollapsed:false,folded:{}})));
 await host(page);await expect(modal(page)).toHaveCount(0);
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('harness:shell-layout:v1')??'null')?.activeTab)).toBe('notes');
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('harness:shell-layout:v1')??'null')?.openTabs)).toContain('notes');
 await expect(page.getByRole('region',{name:'Thread memory',exact:true})).toHaveCount(1);
 await expect(page.getByRole('textbox',{name:'Note content: preserved',exact:true})).toHaveValue('Keep the existing source decision.');
 await page.getByRole('button',{name:'Close Memory tab',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('harness:shell-layout:v1')??'null')?.activeTab)).toBe('artifact');
 await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('harness:shell-layout:v1')??'null')?.openTabs)).toEqual(['artifact']);
 await expect(page.getByRole('tab',{name:'Memory',exact:true})).toHaveCount(0);
 await expect(modal(page)).toHaveCount(0);
});


test('review: a closed remembered Usage tab must not open a blocking dialog on launch',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('harness:shell-layout:v1',JSON.stringify({activeTab:'usage',rightPanelOpen:false})));
 await host(page);await expect(modal(page)).toHaveCount(0);
});
test('Usage opened after restored-route migration resolves its loaded conversation scope',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('harness:shell-layout:v1',JSON.stringify({activeTab:'usage',rightPanelOpen:true})));
 await host(page);await expect(modal(page)).toHaveCount(0);await page.getByRole('button',{name:'App controls',exact:true}).click();await page.getByRole('menuitem',{name:'Usage',exact:true}).click();await expect(modal(page)).toBeVisible();await modal(page).getByRole('tab',{name:'Tokens',exact:true}).click();
 await expect(modal(page)).toContainText('7');await expect(modal(page)).toContainText('Source-bound task fixture');
});


for(const mode of ['missing','v2-chat','v3-chat','split'] as const)test(`restored Usage stays closed for the canonical renderer with ${mode} mode and keeps both composers available`,async({page})=>{
 await page.setViewportSize({width:1920,height:900});
 await page.addInitScript(()=>localStorage.setItem('harness:shell-layout:v1',JSON.stringify({activeTab:'usage',rightPanelOpen:true})));
 const h=await host(page,{split:true,mode});
 await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('harness:shell-layout:v1')??'null')?.activeTab)).toBe('notes');
 await expect(modal(page)).toHaveCount(0);
 const first=page.locator('[data-split-view="thread:task-thread"]').getByRole('textbox',{name:'Message',exact:true}),second=page.locator('[data-split-view="thread:other"]').getByRole('textbox',{name:'Message',exact:true});
 for(const draft of [first,second]){await expect(draft).toBeVisible();await expect(draft).toBeEnabled();}
 await first.fill('Keep the first split draft');await second.fill('Keep the second split draft');
 await expect.poll(()=>page.evaluate(async()=>{const path='/src/journal.ts',journal=await import(path);return Promise.all(['draft:task-thread','draft:other'].map(key=>journal.journalRead(key)));})).toEqual(['Keep the first split draft','Keep the second split draft']);
 await page.reload();
 await expect(first).toHaveValue('Keep the first split draft');await expect(second).toHaveValue('Keep the second split draft');
 await expect(modal(page)).toHaveCount(0);
 expect(h.commands.filter(command=>command.type==='thread.create'||command.type==='message.send')).toHaveLength(0);
});

for (const state of ['malformed','storage denied'] as const) test(`actual App Live Usage stays usable with ${state} state`,async({page})=>{
 await page.addInitScript(state=>{
  const key='harness:task-tool-open:usage:v1';
  if(state==='malformed'){localStorage.setItem(key,'{"open":"true"}');return;}
  const read=Storage.prototype.getItem,write=Storage.prototype.setItem;
  Storage.prototype.getItem=function(name){if(name===key)throw new DOMException('Fixture storage denied','SecurityError');return read.call(this,name);};
  Storage.prototype.setItem=function(name,value){if(name===key)throw new DOMException('Fixture storage denied','SecurityError');write.call(this,name,value);};
 },state);
 await host(page);
 const summary=page.getByRole('region',{name:'Live usage',exact:true});
 await expectLiveUsagePressed(page,page,'Show live usage','false');
 await clickLiveUsage(page,page,'Show live usage');await expect(summary).toBeVisible();
 await clickLiveUsage(page,page,'Hide live usage');await expect(summary).toBeHidden();
 if(state==='storage denied'){
  await clickLiveUsage(page,page,'Show live usage');await expect(summary).toBeVisible();
  await page.reload();await expectLiveUsagePressed(page,page,'Show live usage','false');
  await expect(summary).toBeHidden();
 }
});

test('actual App reads a saved open Live Usage object without reviving the retired disclosure',async({page})=>{
 await page.addInitScript(()=>{
  localStorage.setItem('harness:task-tool-open:usage:v1','{"open":true}');
  localStorage.setItem('harness:summary:usage:v1','{"collapsed":true}');
 });
 await host(page);
 await expectLiveUsagePressed(page,page,'Hide live usage','true');
 const summary=page.getByRole('region',{name:'Live usage',exact:true}),open=summary.getByRole('button',{name:'Open Usage details',exact:true});
 await expect(open).toBeVisible();expect(await open.getAttribute('aria-expanded')).toBeNull();expect(await summary.getAttribute('data-collapsed')).toBeNull();await expect(summary.getByRole('region',{name:'Runtime usage details'})).toHaveCount(0);
});
