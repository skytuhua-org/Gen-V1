import {test, expect, type Page} from '@playwright/test';
import {resolve} from 'node:path';
import {expectOpaqueEntry, expectTooltipEntry, expectVisibleKeyboardFocus, pauseNextEntry} from './overlay-motion-assertions';

const fixture = '/@fs/' + encodeURI(resolve(import.meta.dirname, 'sidebar-shared-menu-fixture.tsx').replaceAll('\\', '/'));
const calls = (page: Page) => page.evaluate(() => (window as unknown as {sidebarMenuCalls: unknown[]}).sidebarMenuCalls);
const options = (page: Page, title = 'Other conversation') => page.getByRole('button', {name: `Options for ${title}`, exact: true});
const menu = (page: Page, title = 'Other conversation') => page.getByRole('menu', {name: `Options for ${title}`, exact: true});
// Real-user physics: the pointer must arrive over the row (revealing its actions) before an action click can land.
const openOptions = async (page: Page, title = 'Other conversation') => { await page.locator('.sidebar-thread-row', {has: options(page, title)}).hover(); await options(page, title).click(); };
for (const width of [1024, 1440]) test(`sidebar focus and hover cards enter at tooltip timing at ${width}px`, async ({page}) => {
  await page.setViewportSize({width, height: 1000});
  await page.emulateMedia({reducedMotion: 'no-preference'});
  const row = page.getByRole('button', {name: 'Other conversation Working', exact: true});
  const card = page.getByRole('dialog', {name: 'Thread details: Other conversation', exact: true});
  await pauseNextEntry(page, '.thread-hover-card[data-state="open"]');
  await page.getByRole('textbox', {name: 'Search threads', exact: true}).focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  await expectVisibleKeyboardFocus(row); await expectOpaqueEntry(card);
  await row.press('Escape'); await expect(card).toHaveCount(0);
  await page.getByRole('button', {name: 'Outside target', exact: true}).focus();
  await pauseNextEntry(page, '.thread-hover-card[data-state="open"]'); await row.hover();
  await expect(card).toBeVisible(); await expectTooltipEntry(card);
});
test('Escape dismisses a keyboard-opened hover card before the sidebar search fallback', async ({page}) => {
  const row = page.getByRole('button', {name: 'Other conversation Working', exact: true});
  const card = page.getByRole('dialog', {name: 'Thread details: Other conversation', exact: true});
  const search = page.getByRole('textbox', {name: 'Search threads', exact: true});
  await row.focus(); await expect(card).toBeVisible(); await expect(row).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0); await expect(row).toBeFocused(); await expect(row).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Escape'); await expect(search).toBeFocused();
});

test('pointer-opened Escape keeps focus on its existing owner', async ({page}) => {
  const row = page.getByRole('button', {name: 'Other conversation Working', exact: true});
  const card = page.getByRole('dialog', {name: 'Thread details: Other conversation', exact: true});
  const outside = page.getByRole('button', {name: 'Outside target', exact: true});
  await outside.focus(); await row.hover(); await expect(card).toBeVisible();
  await page.keyboard.press('Escape'); await expect(card).toHaveCount(0); await expect(outside).toBeFocused();
});

test('modified Escape chords remain with the sidebar fallback', async ({page}) => {
  const row = page.getByRole('button', {name: 'Other conversation Working', exact: true});
  const card = page.getByRole('dialog', {name: 'Thread details: Other conversation', exact: true});
  const search = page.getByRole('textbox', {name: 'Search threads', exact: true});
  await row.focus(); await expect(card).toBeVisible();
  await page.keyboard.press('Shift+Escape'); await expect(search).toBeFocused();
});

test.beforeEach(async ({page}) => {
  await page.route('**/api/**', route => route.fulfill({json: {}}));
  await page.route('**/api/bootstrap', route => route.fulfill({json: {csrfToken: 'synthetic'}}));
  await page.route('**/sidebar-shared-menu-check*', route => route.fulfill({contentType: 'text/html', body: `<html data-theme="${new URL(route.request().url()).searchParams.get('theme') === 'light' ? 'light' : 'dark'}"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${fixture}');</script></body></html>`}));
  await page.goto('/sidebar-shared-menu-check');
});

test('options open a shared menu without selecting or detaching its thread', async ({page}) => {
  await openOptions(page);
  await expect(menu(page)).toBeVisible();
  await expect(options(page)).toHaveAttribute('aria-haspopup', 'menu');
  const items=menu(page).getByRole('menuitem');
  const names=['Place in workspace','Detach thread','Rename thread','Move up','Move down','Pin thread','Mark as unread','Export as Markdown…','Settle thread','Archive thread'];
  await expect(items).toHaveCount(names.length);
  for(const [index,name] of names.entries())await expect(items.nth(index)).toHaveAccessibleName(name);
  for(const name of names){
    const icon=menu(page).getByRole('menuitem', {name, exact: true}).locator(':scope > svg');
    await expect(icon).toHaveCount(1); await expect(icon).toHaveAttribute('aria-hidden','true');
  }
  for(const name of names)await expect(menu(page).getByRole('menuitem', {name, exact: true}).locator(':scope > svg')).toHaveAttribute('width','13');
  await expect(menu(page).getByRole('menuitem', {name: 'Place in workspace'}).locator('kbd')).toHaveText('Alt+↩');
  for(const [name,chord] of [['Move up','Alt+↑'],['Move down','Alt+↓']] as const){
    const shortcut=menu(page).getByRole('menuitem', {name, exact: true}).locator('kbd');
    await expect(shortcut).toHaveText(chord);
    await expect(shortcut).toHaveCSS('font-size','10px');
  }
  await expect(menu(page).getByRole('menuitemcheckbox', {name: 'Mute completion alerts'})).toHaveAttribute('aria-checked', 'false');
  expect(await calls(page)).toEqual([]);
  await expect(page.locator('.thread-item[aria-current="page"]')).toHaveAttribute('aria-label', 'Selected conversation Ready');
});

test('narrow mobile drawer menu includes the reorder actions', async ({page}) => {
  await page.setViewportSize({width: 480, height: 800});
  await page.goto('/sidebar-shared-menu-check?mobile');
  await openOptions(page);
  await expect(menu(page).getByRole('menuitem', {name: 'Move up', exact: true})).toBeVisible();
  await expect(menu(page).getByRole('menuitem', {name: 'Move down', exact: true})).toBeVisible();
});

test('keyboard navigation reaches disabled archive, supports typeahead and ignores IME', async ({page}) => {
  const trigger = options(page);
  await trigger.focus(); await page.keyboard.press('ArrowUp');
  const archive = menu(page).getByRole('menuitem', {name: 'Archive thread'});
  await expect(archive).toBeFocused();
  await expect(archive).toBeDisabled();
  await expect(archive).toHaveAccessibleDescription('Stop the task before archiving.');
  await expect(archive).toHaveAttribute('title', 'Stop the task before archiving.');
  await archive.dispatchEvent('click'); expect(await calls(page)).toEqual([]);
  await page.keyboard.press('Home'); await expect(menu(page).getByRole('menuitem', {name: 'Place in workspace'})).toBeFocused();
  await page.keyboard.press('ArrowUp'); await expect(archive).toBeFocused();
  await page.keyboard.press('ArrowUp'); await expect(menu(page).getByRole('menuitem', {name: 'Settle thread'})).toBeFocused();
  await page.keyboard.press('r'); const rename = menu(page).getByRole('menuitem', {name: 'Rename thread'}); await expect(rename).toBeFocused();
  for (const key of ['Enter', ' ', 'Escape', 'ArrowDown', 'p']) await rename.dispatchEvent('keydown', {key, isComposing: true});
  await rename.dispatchEvent('keydown', {key: 'Enter', keyCode: 229});
  await expect(rename).toBeFocused(); await expect(menu(page)).toBeVisible(); expect(await calls(page)).toEqual([]);
  await page.keyboard.press('Escape'); await expect(menu(page)).toHaveCount(0); await expect(trigger).toBeFocused();
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Tab'); await expect(menu(page)).toHaveCount(0);
  await expect(trigger).not.toBeFocused();
  await page.locator('.sidebar-thread-row', {has: trigger}).hover(); await trigger.click(); await page.getByRole('button', {name: 'Outside target', exact: true}).click();
  await expect(menu(page)).toHaveCount(0); await expect(page.getByRole('button', {name: 'Outside target', exact: true})).toBeFocused();
});

for (const [label, value] of [['Pin thread', {pinned: true}], ['Mark as unread', {unread: true}], ['Settle thread', {settled: true}]] as const) {
  test(`${label} preserves the exact thread owner and presentation payload`, async ({page}) => {
    await openOptions(page); await menu(page).getByRole('menuitem', {name: label, exact: true}).click();
    expect(await calls(page)).toEqual([{presentation: expect.objectContaining({id: 'thread-1', projectId: 'project-1', workspaceId: 'copy-1', runId: 'run-other'}), value}]);
    await expect(menu(page)).toHaveCount(0);
    if(label==='Settle thread')await expect(page.getByRole('button',{name:'Other conversation Working',exact:true})).toBeFocused();
    else await expect(options(page)).toBeFocused();
  });
}

test('Mute completion alerts posts the flag, announces the outcome and shows the indicator', async ({page}) => {
  await openOptions(page);
  const item = menu(page).getByRole('menuitemcheckbox', {name: 'Mute completion alerts'});
  await expect(item).toHaveAttribute('aria-checked', 'false');
  await expect(item).toHaveAttribute('title', 'Silence future completion banners and sounds. Failures and requests still follow notification settings.');
  await item.click();
  expect(await calls(page)).toEqual([{presentation: expect.objectContaining({id: 'thread-1', projectId: 'project-1', workspaceId: 'copy-1', runId: 'run-other'}), value: {completionAlertsMuted: true}}]);
  await expect(page.locator('.ui-toast')).toContainText('Future completion alerts muted for \u201cOther conversation\u201d. Failures and requests still follow notification settings.');
  await expect(page.locator('[data-thread-id="thread-1"] .thread-completion-muted-icon')).toBeVisible();
});

test('a muted row carries the indicator and unmute posts false without replaying', async ({page}) => {
  await page.goto('/sidebar-shared-menu-check?flags');
  await expect(page.locator('[data-thread-id="thread-1"] .thread-completion-muted-icon')).toBeVisible();
  await openOptions(page);
  const item = menu(page).getByRole('menuitemcheckbox', {name: 'Mute completion alerts'});
  await expect(item).toHaveAttribute('aria-checked', 'true');
  await item.click();
  expect((await calls(page)).map(call => (call as {value: unknown}).value)).toEqual([{completionAlertsMuted: false}]);
  await expect(page.locator('.ui-toast')).toContainText('Completion alerts unmuted for \u201cOther conversation\u201d. Earlier completions will not replay.');
  await expect(page.locator('[data-thread-id="thread-1"] .thread-completion-muted-icon')).toHaveCount(0);
});

test('a rejected mute write raises the failure toast', async ({page}) => {
  await options(page).waitFor();
  await page.evaluate(() => { (window as unknown as {sidebarPresentation: {mode: string}}).sidebarPresentation.mode = 'reject'; });
  await openOptions(page);
  await menu(page).getByRole('menuitemcheckbox', {name: 'Mute completion alerts'}).click();
  await expect(page.locator('.ui-toast[data-tone="error"]')).toContainText('Could not save completion alert preference. Try again.');
});

test('inverse flags and fallback ordering preserve existing payloads', async ({page}) => {
  await page.goto('/sidebar-shared-menu-check?flags');
  for (const label of ['Unpin thread', 'Mark as read', 'Return to inbox']) {
    await openOptions(page); await menu(page).getByRole('menuitem', {name: label, exact: true}).click();
  }
  expect((await calls(page)).map(value => (value as {value: unknown}).value)).toEqual([{pinned: false}, {unread: false}, {settled: false}]);
});

test('placement and rename hand off the original owner while runless working archive stays enabled', async ({page}) => {
  for (const label of ['Place in workspace', 'Rename thread']) {
    await openOptions(page); await menu(page).getByRole('menuitem', {name: label, exact: true}).click();
  }
  const working = 'Working without run';
  await openOptions(page, working); await menu(page, working).getByRole('menuitem', {name: 'Archive thread'}).click();
  expect(await calls(page)).toEqual([{place: expect.objectContaining({id: 'thread-1', projectId: 'project-1', workspaceId: 'copy-1'})}, {rename: expect.objectContaining({id: 'thread-1', projectId: 'project-1', workspaceId: 'copy-1'})}, {archive: 'thread-2'}]);
  await expect(options(page, working)).toBeFocused();
  await page.getByRole('button', {name: 'Other conversation Working', exact: true}).focus(); await page.keyboard.press('Alt+Enter');
  expect(await calls(page)).toHaveLength(4);
  expect((await calls(page))[3]).toEqual({place: expect.objectContaining({id: 'thread-1', workspaceId: 'copy-1'})});
});

test('Custom has no placement action or shortcut and row context keys add no menu', async ({page}) => {
  await page.goto('/sidebar-shared-menu-check?custom');
  const row = page.getByRole('button', {name: 'Other conversation Working', exact: true});
  await row.dispatchEvent('contextmenu'); await row.focus(); await page.keyboard.press('Shift+F10');
  await row.dispatchEvent('keydown', {key: 'ContextMenu'}); await expect(page.getByRole('menu')).toHaveCount(0);
  await page.keyboard.press('Alt+Enter'); expect(await calls(page)).toEqual([]);
  await expect(row).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
  await openOptions(page); await expect(menu(page).getByRole('menuitem', {name: 'Place in workspace'})).toHaveCount(0);
});

test('hover is suppressed while the menu is open and drag retains its scoped payload', async ({page}) => {
  const row = page.getByRole('button', {name: 'Other conversation Working', exact: true});
  await row.hover(); await expect(page.locator('.thread-hover-card[data-state="open"]')).toBeVisible();
  await openOptions(page); await expect(menu(page)).toBeVisible();
  await expect(page.locator('.thread-hover-card[data-state="open"]')).toHaveCount(0);
  await row.hover(); await expect(page.locator('.thread-hover-card[data-state="open"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const payload = await row.evaluate(node => {const dataTransfer = new DataTransfer(); node.dispatchEvent(new DragEvent('dragstart', {bubbles: true, dataTransfer})); const value = dataTransfer.getData('application/x-gen-thread'); node.dispatchEvent(new DragEvent('dragend', {bubbles: true, dataTransfer})); return JSON.parse(value);});
  expect(payload).toEqual({threadId: 'thread-1', binding: {authority: {kind: 'local'}, threadId: 'thread-1', projectId: 'project-1'}});
  expect(await calls(page)).toEqual([]);
});

test('hover reads keep the thread project scope and side or delegate copies never start personal reads', async ({page}) => {
  const reads: string[] = [];
  await page.route('**/api/projects/**', route => {reads.push(new URL(route.request().url()).pathname + new URL(route.request().url()).search); return route.fulfill({json: {}});});
  for (const title of ['Side conversation Ready', 'Delegate conversation Ready']) {
    await page.getByRole('button', {name: title, exact: true}).hover();
    await expect(page.locator('.thread-hover-card[data-state="open"]')).toContainText(title.replace(' Ready', ''));
    await page.mouse.move(700, 600);
    await expect(page.locator('.thread-hover-card[data-state="open"]')).toHaveCount(0);
  }
  expect(reads).toEqual([]);
  await page.getByRole('button', {name: 'Other conversation Working', exact: true}).hover();
  await expect.poll(() => reads.length).toBe(2);
  expect(reads.sort()).toEqual(['/api/projects/project-1/context?threadId=thread-1', '/api/projects/project-1/pull-requests?linked=1&threadId=thread-1']);
  expect(await calls(page)).toEqual([]);
});

test('fold, hide, collapse and removed owners dismiss without leaving a popup', async ({page}) => {
  await page.goto('/sidebar-shared-menu-check?flags');
  await options(page).focus(); await page.keyboard.press('ArrowDown');
  await page.getByRole('button', {name: /^Pinned/}).click(); await expect(page.getByRole('menu')).toHaveCount(0);
  for (const [query, action] of [['mobile', 'Hide mobile sidebar'], ['', 'Collapse sidebar'], ['', 'Remove threads']]) {
    await page.goto('/sidebar-shared-menu-check?' + query); await options(page).focus(); await page.keyboard.press('ArrowDown');
    await page.getByRole('button', {name: action, exact: true}).last().evaluate(node => (node as HTMLButtonElement).click());
    await expect(page.getByRole('menu')).toHaveCount(0);
    expect(await calls(page)).toEqual([]);
  }
});

test('short viewport keeps the portalled menu bounded and its last item reachable', async ({page}, info) => {
  await page.setViewportSize({width: 760, height: 240}); await openOptions(page);
  const popup = menu(page); await expect(popup).toBeVisible();
  const box = (await popup.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(8); expect(box.y).toBeGreaterThanOrEqual(8);
  expect(box.x + box.width).toBeLessThanOrEqual(752); expect(box.y + box.height).toBeLessThanOrEqual(232);
  await page.keyboard.press('End'); const last = popup.getByRole('menuitem', {name: 'Archive thread'}); await expect(last).toBeFocused();
  const lastBox = (await last.boundingBox())!; expect(lastBox.y).toBeGreaterThanOrEqual(box.y); expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(box.y + box.height);
  await page.screenshot({path: info.outputPath('short-sidebar-menu.png')});
});

for (const theme of ['dark', 'light']) test(`${theme} menu retains shared surface colors and the compact trigger`, async ({page}, info) => {
  await page.goto('/sidebar-shared-menu-check?theme=' + theme); await openOptions(page);
  await expect(menu(page)).toHaveCSS('background-color', theme === 'dark' ? 'rgb(15, 15, 15)' : 'rgb(255, 255, 255)');
  expect((await options(page).boundingBox())!.width).toBe(23);
  expect((await options(page).boundingBox())!.height).toBe(23);
  await page.screenshot({path: info.outputPath(`${theme}-sidebar-menu.png`)});
});


for(const settled of [false,true])for(const outcome of ['accepted','rejected'] as const){
 test(`${settled?'return':'settle'} announces success only after an ${outcome} presentation write`,async({page})=>{
  if(settled)await page.goto('/sidebar-shared-menu-check?settled');
  await expect(options(page,'Selected conversation')).toBeVisible();
  await page.evaluate(()=>{window.sidebarPresentation.mode='hold';});
  await openOptions(page,'Selected conversation');
  await menu(page,'Selected conversation').getByRole('menuitem',{name:settled?'Return to inbox':'Settle thread',exact:true}).click();
  await expect.poll(()=>calls(page)).toHaveLength(1);
  const settledRow=page.locator('.thread-group-settled .thread-item[aria-current="page"]');
  await expect(settledRow).toHaveCount(settled?1:0);
  expect(await page.locator('.ui-toast').count()).toBe(0);
  await expect.poll(()=>page.evaluate(()=>typeof window.sidebarPresentation.accept)).toBe('function');
  if(outcome==='rejected'){
   await page.evaluate(()=>window.sidebarPresentation.reject!());
   await expect(page.getByRole('alert')).toHaveText('Presentation was rejected.');
   await expect(page.locator('.ui-toast[data-tone="info"]')).toHaveCount(0);
   await expect(settledRow).toHaveCount(settled?1:0);
   await expect(options(page,'Selected conversation')).toBeFocused();
  }else{
   await page.evaluate(()=>window.sidebarPresentation.accept!());
   await expect(page.locator('.sr-only[role="status"]')).toHaveText(`"Selected conversation" ${settled?'restored to working':'settled'}`);
   await expect(settledRow).toHaveCount(settled?0:1);
   await expect(page.getByRole('button',{name:'Selected conversation Ready',exact:true})).toBeFocused();
  }
 });
}

test('empty Pinned group names the keyboard path and the options menu provides it', async ({page}) => {
  const hint = page.locator('.thread-group-pinned .sidebar-pinned-empty');
  await expect(hint).toHaveText('Pin a thread from its ⋯ menu, or drag it here.');
  await expect(hint).toHaveAttribute('role', 'note');
  await openOptions(page);
  await expect(menu(page).getByRole('menuitem', {name: 'Pin thread', exact: true})).toBeVisible();
});

test('paused reorder explains search and filter locks while leaving row selection enabled',async({page})=>{
 const row=page.getByRole('button',{name:'Other conversation Working',exact:true});
 const search=page.getByRole('textbox',{name:'Search threads',exact:true});
 const sidebar=page.getByRole('complementary',{name:'Thread navigation',exact:true});
 const status=sidebar.getByRole('status');
 const paused='Reordering is paused while search or a filter is active';
 await search.fill('Other');
 await expect(row).toBeEnabled();
 await expect(row).toHaveAttribute('draggable','false');
 await expect(row).toHaveAttribute('aria-keyshortcuts','Alt+Enter');
 await expect(row).toHaveAccessibleDescription(new RegExp(paused));
 await expect(sidebar.locator('[data-thread-id="thread-1"]')).toHaveAttribute('title',paused);
 expect(await row.evaluate(node=>getComputedStyle(node).cursor)).toBe('default');
 await expect(status).not.toHaveText(paused);
 await row.focus();await page.keyboard.press('Alt+ArrowDown');
 await expect(status).toHaveText(paused);
 await row.dispatchEvent('keydown',{key:'ArrowDown',altKey:true,repeat:true});
 await expect(status).toHaveText(paused);
 expect(await calls(page)).toEqual([]);
 await row.press('Enter');
 expect(await calls(page)).toEqual([{select:'thread-1'}]);
 await search.fill('');
 await expect(row).toHaveAttribute('draggable','true');
 await expect(row).toHaveAttribute('aria-keyshortcuts','Alt+Enter Alt+ArrowUp Alt+ArrowDown');
 await expect(row).not.toHaveAccessibleDescription(paused);
 await expect(sidebar.locator('[data-thread-id="thread-1"]')).not.toHaveAttribute('title',paused);
 expect(await row.evaluate(node=>getComputedStyle(node).cursor)).toBe('grab');
 await sidebar.getByRole('button',{name:/^(Filter threads|Thread filter: all)$/}).click();
 await page.getByRole('menuitemradio',{name:'Working',exact:true}).click();
 await expect(row).toHaveAccessibleDescription(new RegExp(paused));
 await expect(status).toHaveText('Showing working threads');
 await row.press('Alt+ArrowUp');
 await expect(status).toHaveText(paused);
 await sidebar.getByRole('button',{name:'Clear thread filter',exact:true}).click();
 await expect(row).toHaveAttribute('draggable','true');
});
