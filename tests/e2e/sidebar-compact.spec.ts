import {test,expect} from '@playwright/test';
import {resolve} from 'node:path';
const fixture='/@fs/'+encodeURI(resolve(import.meta.dirname,'sidebar-compact-fixture.tsx').replaceAll('\\','/'));
test.beforeEach(async({page})=>{
 await page.route('**/sidebar-compact-check*',route=>route.fulfill({contentType:'text/html',body:`<html><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${fixture}');</script></body></html>`}));
 await page.goto('/sidebar-compact-check');
 await expect(page.getByRole('complementary',{name:'Thread navigation'})).toBeVisible();
});
test('compact rows show project context, readable title and metadata, and preserve detail access',async({page})=>{
 const searchBox=await page.getByRole('textbox',{name:'Search threads',exact:true}).boundingBox();
 const filterBox=await page.getByRole('button',{name:'Filter threads',exact:true}).boundingBox();
 const newThreadBox=await page.getByRole('button',{name:'New thread',exact:true}).boundingBox();
 expect(Math.abs(searchBox!.y-filterBox!.y)).toBeLessThanOrEqual(4);
 expect(Math.abs(searchBox!.y-newThreadBox!.y)).toBeLessThanOrEqual(4);

 const row=page.locator('.sidebar-thread-row').first(),item=row.locator('.thread-item');
 await expect(item.locator(':scope > :first-child')).toHaveClass('thread-item-context');
 await expect(item.locator('.thread-project-badge')).toHaveText('EP');
 await expect(item.locator('.thread-project-label')).toHaveText('Example project');
 await expect(page.locator('.thread-project-header')).toHaveCount(0);
 await expect(item.locator('.thread-branch-meta')).toContainText('feature/compact-sidebar');
 expect((await row.boundingBox())!.height).toBeLessThanOrEqual(73);
 expect((await page.locator('.sidebar-thread-row').nth(3).boundingBox())!.height).toBeLessThanOrEqual(58);
 expect(await item.evaluate(node=>getComputedStyle(node).borderLeftWidth)).toBe('0px');
 expect(await item.locator('.thread-item-title').evaluate(node=>parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(13);
 expect(await item.locator('.thread-item-meta').evaluate(node=>parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(11.5);
 await expect(item).not.toHaveAttribute('title',/./);await item.hover();await expect(page.locator('.thread-hover-card')).toContainText('A long useful thread title that remains available in full');await expect(page.locator('.thread-hover-card')).toContainText('openai/gpt-6.1-sol');await page.keyboard.press('Escape');
 await row.getByRole('button',{name:/Options for/}).focus();
 await page.keyboard.press('Enter');
 await page.getByRole('menuitem',{name:'Pin thread',exact:true}).click();
 expect(await page.evaluate(()=>(window as unknown as {sidebarCompactCalls:string[]}).sidebarCompactCalls)).toContain('presentation:{"pinned":true}');
});
test('active filter shows a visible chip that clears back to all',async({page})=>{
 await page.getByRole('button',{name:'Filter threads',exact:true}).click();
 await page.getByRole('menuitemradio',{name:'Working',exact:true}).click();
 const chip=page.locator('.sidebar-filter-chip');
 await expect(chip).toContainText('Showing working threads');
 await chip.getByRole('button',{name:'Clear thread filter'}).click();
 await expect(chip).toHaveCount(0);
});
test('sidebar footer and brand menu invoke supplied actions while plug-in navigation survives',async({page})=>{
 const footerSettings=page.locator('.sidebar-footer').getByRole('button',{name:'Settings',exact:true});
 await expect(footerSettings).toBeVisible();await expect(footerSettings).toContainText('Ctrl+,');await footerSettings.click();
 expect(await page.evaluate(()=>(window as unknown as {sidebarCompactCalls:string[]}).sidebarCompactCalls)).toEqual(['settings']);
 await page.evaluate(()=>{(window as unknown as {sidebarCompactCalls:string[]}).sidebarCompactCalls.length=0;});
 for(const name of ['Settings','Pull requests','Usage','Check for updates']){
  await page.getByRole('button',{name:'App controls',exact:true}).click();
  await page.getByRole('menuitem',{name,exact:true}).click();
 }

 await page.getByRole('navigation',{name:'Installed plug-ins'}).getByRole('button').click();
 expect(await page.evaluate(()=>(window as unknown as {sidebarCompactCalls:string[]}).sidebarCompactCalls)).toEqual(['settings','pull-requests','usage','update:check','plugin']);
});
test('brand menu keeps the settings shortcut and update-ready affordance',async({page})=>{
 await page.goto('/sidebar-compact-check?update=ready');
 await expect(page.locator('.sidebar-update-dot')).toBeVisible();
 await page.getByRole('button',{name:'App controls',exact:true}).click();
 await expect(page.getByRole('menuitem',{name:'Settings',exact:true})).toContainText('Ctrl+,');
 await page.getByRole('menuitem',{name:'Restart to update',exact:true}).click();
 expect(await page.evaluate(()=>(window as unknown as {sidebarCompactCalls:string[]}).sidebarCompactCalls)).toEqual(['update:restart']);
});
test('brand menu keyboard restores focus and explains the disabled updater',async({page})=>{
 await page.goto('/sidebar-compact-check?update=unavailable');
 const trigger=page.getByRole('button',{name:'App controls',exact:true});
 await trigger.focus();
 await page.keyboard.press('ArrowDown');
 const updates=page.getByRole('menuitem',{name:'Check for updates',exact:true});
 await page.keyboard.press('End');
 await expect(updates).toBeFocused();
 await expect(updates).toHaveAttribute('aria-disabled','true');
 await expect(updates).toHaveAccessibleDescription('Install Gen to receive automatic updates.');
 await updates.dispatchEvent('click');
 expect(await page.evaluate(()=>(window as unknown as {sidebarCompactCalls:string[]}).sidebarCompactCalls)).toEqual([]);
 await page.keyboard.press('Escape');
 await expect(page.getByRole('menu',{name:'App controls',exact:true})).toHaveCount(0);
 await expect(trigger).toBeFocused();
});
test('brand menu falls back to its existing workspace context',async({page})=>{
 await page.goto('/sidebar-compact-check?fallback=1');
 for(const name of ['Pull requests','Usage']){
  await page.getByRole('button',{name:'App controls',exact:true}).click();
  await page.getByRole('menuitem',{name,exact:true}).click();
 }
 expect(await page.evaluate(()=>(window as unknown as {sidebarCompactCalls:string[]}).sidebarCompactCalls)).toEqual(['workspace:linked-pull-requests','workspace:usage']);
});
test('hidden scrollbar keeps wheel and keyboard navigation usable',async({page})=>{
 const list=page.locator('.thread-list');
 expect(await list.evaluate(node=>getComputedStyle(node).scrollbarWidth)).toBe('none');
 await list.hover();await page.mouse.wheel(0,600);
 await expect.poll(()=>list.evaluate(node=>node.scrollTop)).toBeGreaterThan(100);
 await list.focus();await page.keyboard.press('End');
 await expect.poll(()=>list.evaluate(node=>node.scrollTop+node.clientHeight>=node.scrollHeight-2)).toBe(true);
 const controls=page.locator('.brand-row').getByRole('button',{name:'App controls',exact:true});
 await expect(controls).toBeVisible();
 expect((await controls.boundingBox())!.y+(await controls.boundingBox())!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
});

test('ready rows show age while working and input states stay announced without visible text',async({page})=>{
 const ready=page.locator('.sidebar-thread-row').first();
 await expect(ready.locator('.thread-item-status')).toHaveCount(0);
 await expect(ready.locator('.thread-item-meta')).toHaveText(/^(now|\d+[mhd])$/);
 await expect(ready.locator('.thread-item')).toHaveAttribute('aria-label',/Ready/);
 const working=page.locator('.sidebar-thread-row').nth(1);
 await expect(working.locator('.thread-item-meta')).toHaveAttribute('data-thread-state','working');
 await expect(working.locator('.thread-item-status')).toHaveAttribute('title','Working');
 await expect(working.locator('.thread-item-status .thread-run-badge')).toHaveCount(1);
 await expect(working.locator('.thread-item-status')).toHaveText('');
 await expect(working.locator('.thread-item-state')).toHaveText('Working');
 const awaiting=page.locator('.sidebar-thread-row').nth(2);
 await expect(awaiting.locator('.thread-item-meta')).toHaveAttribute('data-thread-state','awaiting_input');
 await expect(awaiting.locator('.thread-item-status')).toHaveAttribute('title','Your input');
 await expect(awaiting.locator('.thread-item-status .pending-dot')).toHaveCount(1);
 await expect(awaiting.locator('.thread-item-status')).toHaveText('');
 await expect(awaiting.locator('.thread-item-state')).toHaveText('Your input');
});

test('detach callbacks expose no entrypoints and ordinary thread menus still work',async({page})=>{
 await page.goto('/sidebar-compact-check?navigation=1');
 await expect(page.getByRole('button',{name:/detach/i})).toHaveCount(0);
 await expect(page.locator('.brand-row .desktop-window-actions')).toHaveCount(0);
 const options=page.locator('.sidebar-thread-row').first().getByRole('button',{name:/Options for/});
 await page.locator('.sidebar-thread-row').first().hover();
 await options.click();
 await expect(page.getByRole('button',{name:/detach/i})).toHaveCount(0);
 await page.getByRole('menuitem',{name:'Rename thread',exact:true}).click();
 await page.locator('.sidebar-thread-row').first().hover();
 await options.click();
 await page.getByRole('menuitem',{name:'Archive thread',exact:true}).click();
 expect(await page.evaluate(()=>(window as unknown as {sidebarCompactCalls:string[]}).sidebarCompactCalls)).toEqual(['rename','archive']);
 await expect(page.getByRole('navigation',{name:'Installed plug-ins'})).toBeVisible();
});
