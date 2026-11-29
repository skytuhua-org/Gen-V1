import {test,expect,type Page} from '@playwright/test';
import {resolve} from 'node:path';
const fixture='/@fs/'+resolve('tests/e2e/context-compact-fixture.tsx').replaceAll('\\','/');
test.beforeEach(async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.route('**/api/bootstrap',route=>route.fulfill({json:{csrfToken:'synthetic'}}));
 await page.route('**/context-compact-check*',route=>route.fulfill({contentType:'text/html',body:`<html data-theme="dark"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${encodeURI(fixture)}');</script></body></html>`}));
});
for(const width of [1440,390])test(`context popup is compact and keeps actual values at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:844});await page.goto('/context-compact-check');await page.getByRole('button',{name:'Inspect context usage'}).click();
 const popup=page.getByRole('dialog',{name:'Context inspector'});await expect(popup).toBeVisible();
 const bounds=(await popup.boundingBox())!;expect(bounds.width).toBeLessThanOrEqual(328);expect(bounds.height).toBeLessThan(260);expect(bounds.x).toBeGreaterThanOrEqual(8);expect(bounds.x+bounds.width).toBeLessThanOrEqual(width-8);
 await expect(popup.getByRole('button',{name:'Close context inspector'})).toHaveCount(0);
 await expect(popup).toContainText('8K of 272K');await expect(popup).toContainText('3%');await expect(popup).toContainText('Category breakdown not reported');await expect(popup).not.toContainText('62%');
 await expect(popup).not.toContainText('Usage details');
 await expect(popup).not.toContainText('Reported by the runtime. Provider reset times and quota breakdowns are unavailable.');
 expect(await popup.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});
test('context popup closes through Escape, outside click and its toggle without an X',async({page})=>{
 await page.goto('/context-compact-check');const toggle=page.getByRole('button',{name:'Inspect context usage'}),popup=page.getByRole('dialog',{name:'Context inspector'});
 await toggle.click();await popup.getByRole('button',{name:'Compact now',exact:true}).focus();await page.keyboard.press('Escape');await expect(popup).toHaveCount(0);await expect(toggle).toBeFocused();
 await toggle.click();await page.getByRole('button',{name:'Outside action'}).click();await expect(popup).toHaveCount(0);
 await toggle.click();await toggle.click();await expect(popup).toHaveCount(0);
});
test('unsupported compaction remains disabled and sends no command',async({page})=>{
 const commands:unknown[]=[];await page.route('**/api/commands',route=>{commands.push(route.request().postDataJSON());return route.fulfill({json:{commandId:'fixture',seq:1,result:{}}});});
 await page.goto('/context-compact-check?unavailable=1');await page.getByRole('button',{name:'Inspect context usage'}).click();const compact=page.getByRole('button',{name:'Compact now',exact:true});
 await expect(compact).toBeDisabled();await expect(compact).toHaveAttribute('title',/Gemini.*does not support/);await compact.evaluate(node=>(node as HTMLButtonElement).click());expect(commands).toEqual([]);
});
test('available compaction keeps its owning-thread command without treating acknowledgement as completion',async({page})=>{
 const commands:{type:string;threadId?:string}[]=[];await page.route('**/api/commands',route=>{commands.push(route.request().postDataJSON());return route.fulfill({json:{commandId:'fixture',seq:1,result:{runId:'compaction-run'}}});});
 await page.goto('/context-compact-check');await page.getByRole('button',{name:'Inspect context usage'}).click();await page.getByRole('button',{name:'Compact now',exact:true}).click();
 await expect.poll(()=>commands.map(value=>[value.type,value.threadId])).toEqual([['run.compact','owning-thread']]);
 await expect(page.getByRole('dialog',{name:'Context inspector'})).toContainText('Result not reported');
 await expect(page.locator('.ui-toast').filter({hasText:'Context compacted'})).toHaveCount(0);
});

async function reportCompaction(page:Page,status:'accepted'|'failed'|'cancelled'){
 await page.evaluate(status=>{
  const owner={threadId:'owning-thread',sessionPath:'/fixture/pi/tasks/owning-thread/sessions/session.jsonl',runId:'compaction-run',epoch:1};
  window.dispatchEvent(new CustomEvent('fixture-compaction',{detail:{...owner,status,...(status==='accepted'?{receipt:{...owner,id:'accepted-compaction',beforeTokens:10000,afterTokens:8000,contextWindow:272000}}:{})}}));
 },status);
}
for(const status of ['failed','cancelled'] as const)test(`${status} compaction does not announce success`,async({page})=>{
 await page.route('**/api/commands',route=>route.fulfill({json:{commandId:'fixture',seq:1,result:{runId:'compaction-run'}}}));
 await page.goto('/context-compact-check');await page.getByRole('button',{name:'Inspect context usage'}).click();
 await page.getByRole('button',{name:'Compact now',exact:true}).click();await reportCompaction(page,status);
 await expect(page.getByRole('dialog',{name:'Context inspector'})).toContainText(status==='failed'?'Compaction failed':'Compaction stopped');
 await expect(page.locator('.ui-toast').filter({hasText:'Context compacted'})).toHaveCount(0);
});
test('one owner-validated accepted receipt announces successful compaction once',async({page})=>{
 await page.route('**/api/commands',route=>route.fulfill({json:{commandId:'fixture',seq:1,result:{runId:'compaction-run'}}}));
 await page.goto('/context-compact-check');await page.getByRole('button',{name:'Inspect context usage'}).click();
 await page.getByRole('button',{name:'Compact now',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Context inspector'})).toContainText('Result not reported');
 await expect(page.locator('.ui-toast').filter({hasText:'Context compacted'})).toHaveCount(0);
 await reportCompaction(page,'accepted');await expect(page.getByRole('dialog',{name:'Context inspector'})).toContainText('Freed 2K tokens');
 await expect(page.locator('.ui-toast').filter({hasText:'Context compacted'})).toHaveCount(1);
 await reportCompaction(page,'accepted');await expect(page.locator('.ui-toast').filter({hasText:'Context compacted'})).toHaveCount(1);
});

test('an unreported session disables Compact now with a reason instead of a dead control',async({page})=>{
 const commands:unknown[]=[];await page.route('**/api/commands',route=>{commands.push(route.request().postDataJSON());return route.fulfill({json:{commandId:'fixture',seq:1,result:{}}});});
 await page.goto('/context-compact-check?unreported=1');await page.getByRole('button',{name:'Inspect context usage'}).click();
 const popup=page.getByRole('dialog',{name:'Context inspector'});await expect(popup).toContainText("Context use isn't reported for this session yet.");await expect(popup).toContainText('Not reported');
 const compact=popup.getByRole('button',{name:'Compact now',exact:true});
 await expect(compact).toBeDisabled();await expect(compact).toHaveAttribute('title','Nothing to compact');await expect(compact).toHaveAttribute('aria-disabled','true');
 await compact.evaluate(node=>(node as HTMLButtonElement).click());expect(commands).toEqual([]);
});

test('an owner-validated native request measurement enables compaction when token usage is unreported',async({page})=>{
 const commands:{type:string;threadId?:string}[]=[];await page.route('**/api/commands',route=>{commands.push(route.request().postDataJSON());return route.fulfill({json:{commandId:'fixture',seq:1,result:{runId:'compaction-run'}}});});
 await page.goto('/context-compact-check?native-request=1');await page.getByRole('button',{name:'Inspect context usage'}).click();
 const popup=page.getByRole('dialog',{name:'Context inspector'});await expect(popup).toContainText("Context use isn't reported for this session yet.");
 const compact=popup.getByRole('button',{name:'Compact now',exact:true});await expect(compact).toBeEnabled();await compact.click();
 await expect.poll(()=>commands.map(value=>[value.type,value.threadId])).toEqual([['run.compact','owning-thread']]);
});

test('a failed compaction reports a toast and re-enables the control',async({page})=>{
 await page.route('**/api/commands',route=>route.fulfill({status:500,json:{error:{code:'FAILED',message:'Synthetic compaction failure'}}}));
 await page.goto('/context-compact-check');await page.getByRole('button',{name:'Inspect context usage'}).click();
 const popup=page.getByRole('dialog',{name:'Context inspector'});
 await popup.getByRole('button',{name:'Compact now',exact:true}).click();
 await expect(page.getByRole('alert').filter({hasText:"Couldn't compact — try again"})).toBeVisible();
 await expect(popup.getByRole('button',{name:'Retry compaction'})).toBeEnabled();
});
