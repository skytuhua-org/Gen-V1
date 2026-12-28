import { expect, test, type Locator, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import type { HostCommand } from '../../packages/contracts';
import { unavailableIdentity } from '../../packages/contracts/authentication';
import { getPreferences, PROJECT_ACCENT_INK, PROJECT_PALETTE, type UiPreferences } from '../../packages/contracts/preferences';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';
import {mkdir} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {openApp} from './app-ready';

for(const theme of ['dark','light'] as const)test(`ornament remains decorative and respects contrast preferences in ${theme}`,async({page})=>{
  const ornament=readFileSync(new URL('../../apps/web/src/ornament.css',import.meta.url),'utf8');
  expect(ornament).not.toMatch(/gradient|sage|clay|grain|turbulence|url\(|@keyframes|animation:|will-change:|(?:hsl|oklch)\(/i);
  for(const hex of ornament.match(/#[\da-f]{3,8}\b/gi)??[]){
    const rgb=hex.length<=5?hex.slice(1,4).split(''):hex.slice(1,7).match(/../g)!;
    expect(new Set(rgb).size,hex).toBe(1);
  }
  await page.setViewportSize({width:1440,height:900});
  const directory=process.env.ORNAMENT_CAPTURE_DIR;
  const capture=async(name:string)=>{if(directory){const close=page.getByRole('button',{name:'Dismiss notification',exact:true});let count=await close.count();while(count){await close.first().click();await expect(close).toHaveCount(--count);}await page.evaluate(()=>Promise.all(document.getAnimations().filter(animation=>animation.playState==='running'&&animation.effect?.getComputedTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{}))));await mkdir(directory,{recursive:true});await page.screenshot({path:resolve(directory,name+'.png')});}};
  const empty=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Ready'}}}});
  empty.settings.theme=theme;empty.threads=[];empty.messages=[];empty.artifacts=[];empty.userStates=[];empty.activeThreadId=null;
  await serveTaskFixture(page,empty);await openApp(page);await expect(page.locator('.workspace-switcher')).toBeVisible();
  await expect(page.locator('.sidebar .brand-mark')).toBeVisible();
  expect(await page.locator('body').evaluate(node=>{const s=getComputedStyle(node,'::after');return {content:s.content,image:s.backgroundImage,animation:s.animationName};})).toEqual({content:'none',image:'none',animation:'none'});
  const canvas=page.locator('.conversation-frame:visible').first();
  expect(await canvas.evaluate(node=>getComputedStyle(node).backgroundImage)).toBe('none');
  const ground=()=>page.locator('body').evaluate(node=>{const s=getComputedStyle(node,'::before');return {content:s.content,image:s.backgroundImage,position:s.position,pointer:s.pointerEvents,animation:s.animationName,duration:s.animationDuration,transform:s.transform};});
  await page.evaluate(()=>document.documentElement.dataset.motion='system');
  expect(await ground()).toMatchObject({content:'none',image:'none',animation:'none',transform:'none'});
  const flatFill=async(selector:string,token:string)=>{
    const fill=await page.locator(selector).first().evaluate((node,token)=>{const s=getComputedStyle(node),probe=document.createElement('span');probe.style.backgroundColor=`var(${token})`;node.append(probe);const expected=getComputedStyle(probe).backgroundColor;probe.remove();return {actual:s.backgroundColor,expected,image:s.backgroundImage};},token);
    expect(fill.actual).toBe(fill.expected);expect(fill.actual).not.toBe('rgba(0, 0, 0, 0)');expect(fill.image).toBe('none');expect(new Set(fill.actual.match(/[\d.]+/g)!.slice(0,3)).size).toBe(1);return fill.actual;
  };
  await flatFill('.app-shell','--canvas');
  await flatFill('.app-shell .sidebar','--sidebar');
  for(const mode of ['off','reduced']){
    await page.evaluate(mode=>document.documentElement.dataset.motion=mode,mode);
    expect(await ground()).toMatchObject({animation:'none',transform:'none'});
    expect((await ground()).image).toBe('none');
  }
  await page.evaluate(()=>document.documentElement.dataset.motion='system');
  await page.emulateMedia({reducedMotion:'reduce'});expect(await ground()).toMatchObject({animation:'none',transform:'none'});
  await page.emulateMedia({reducedMotion:'no-preference'});
  expect((await ground()).animation).toBe('none');
  await expect(canvas.locator('.composer')).toHaveCount(0);
  expect(await page.locator('.composer:visible').first().evaluate(node=>getComputedStyle(node).backgroundImage)).toBe('none');
  await capture(`empty-${theme}`);
  const value=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'A considered workspace. Clear priorities, small changes, dependable outcomes.'}}}});
  value.settings.theme=theme;value.threads[0].title='Review the release checklist';value.threads[0].projectName='Fieldwork';
  value.messages[0].content='## Release review\n\nThe workspace is ready for a focused review. Keep the scope small, verify the details, and leave a clear handoff.\n\n- Confirm the expected behavior\n- Review the final changes\n- Record the verification results';
  await serveTaskFixture(page,value);await openApp(page);await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();
  await expect(page.getByText('A considered workspace. Clear priorities, small changes, dependable outcomes.',{exact:true})).toBeVisible();
  if(theme==='dark'){
    await page.setViewportSize({width:390,height:844});await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await capture('mobile-dark');await page.setViewportSize({width:1440,height:900});
  }
  await page.getByRole('button',{name:'Open in side panel',exact:true}).click();await expect(page.getByRole('region',{name:'Workspace panel',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Release review',exact:true})).toBeInViewport();await expect(page.getByText('A considered workspace. Clear priorities, small changes, dependable outcomes.',{exact:true})).toBeInViewport();
  for(const pane of await page.locator('.split-pane:visible').all())expect(await pane.evaluate(node=>getComputedStyle(node).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  await flatFill('.workspace-right','--surface');
  await flatFill('.composer:visible','--surface');
  expect(await page.locator('.composer:visible').first().evaluate(node=>getComputedStyle(node).boxShadow)).not.toBe('none');
  await capture(`conversation-${theme}`);
  expect(await page.locator('.sidebar-thread-row.active').evaluate(node=>getComputedStyle(node,'::before').content)).toBe('none');
  expect(await page.locator('.artifact:visible').first().evaluate(node=>getComputedStyle(node,'::after').content)).toBe('none');
  for(const selector of ['.workspace-switcher','.workspace-header:visible','.split-pane-header:visible','.workspace-right-header','.artifact:visible'])expect(await page.locator(selector).first().evaluate(node=>getComputedStyle(node).borderBottomColor)).toBe('rgba(0, 0, 0, 0)');
  const unchanged=await page.evaluate(()=>{
    const elements=[document.querySelector('.composer'),document.querySelector('.workspace-right'),document.querySelector('.split-divider')].filter((node):node is Element=>Boolean(node));
    const sample=()=>elements.map(node=>{const s=getComputedStyle(node);return {color:s.color,borderLeft:s.borderLeft,borderRight:s.borderRight,width:s.width,height:s.height};});
    const on=sample(),sheets=[...document.styleSheets].filter(sheet=>sheet.ownerNode instanceof Element&&sheet.ownerNode.getAttribute('data-vite-dev-id')?.endsWith('/ornament.css'));
    for(const sheet of sheets)sheet.disabled=true;const off=sample();for(const sheet of sheets)sheet.disabled=false;return {on,off,count:sheets.length};
  });
  expect(unchanged.count).toBeGreaterThan(0);expect(unchanged.on).toEqual(unchanged.off);
  await page.getByRole('button', { name: /^Settings/ }).first().click();const dialog=page.getByRole('dialog',{name:'Settings',exact:true});await expect(dialog).toBeVisible();
  await dialog.getByRole('tablist',{name:'Settings sections'}).getByRole('tab',{name:'Appearance',exact:true}).click();await expect(dialog.getByRole('heading',{name:'Appearance',exact:true})).toBeVisible();await capture(`settings-${theme}`);
  expect(await dialog.evaluate(node=>getComputedStyle(node).boxShadow)).not.toBe('none');
  await flatFill('.ui-modal.settings-dialog','--surface');await flatFill('.settings-navigation',theme==='dark'?'--canvas':'--subtle');
  const mark=page.locator('.sidebar .brand-mark');await flatFill('.sidebar .brand-mark','--ornament-mark');
  const markColors=await mark.evaluate(node=>{const s=getComputedStyle(node);return {fill:s.backgroundColor,ink:s.color};});
  expect(markColors).toEqual(theme==='dark'?{fill:'rgb(238, 238, 238)',ink:'rgb(17, 17, 17)'}:{fill:'rgb(32, 32, 32)',ink:'rgb(255, 255, 255)'});
  const selection=await page.locator('.composer').first().evaluate(node=>{const s=getComputedStyle(node,'::selection');return {fill:s.backgroundColor,ink:s.color,text:getComputedStyle(node).color};});
  expect(selection.fill).toBe(theme==='dark'?'rgb(64, 64, 64)':'rgb(222, 222, 222)');expect(selection.ink).toBe(selection.text);
  const expectDecorationsDisabled=async()=>{
    expect(await ground()).toMatchObject({content:'none',image:'none',animation:'none'});expect(await page.locator('body').evaluate(node=>getComputedStyle(node,'::after').content)).toBe('none');expect(await mark.evaluate(node=>getComputedStyle(node).backgroundImage)).toBe('none');expect(await dialog.evaluate(node=>getComputedStyle(node).backgroundImage)).toBe('none');
    const fills=await page.evaluate(()=>{
      const elements=['.app-shell','.sidebar','.workspace-right','.composer','.ui-modal.settings-dialog','.settings-navigation'].map(selector=>document.querySelector(selector)!);
      const sample=()=>elements.map(node=>{const s=getComputedStyle(node);return {fill:s.backgroundColor,shadow:s.boxShadow,color:s.color};});
      const on=sample(),sheets=[...document.styleSheets].filter(sheet=>sheet.ownerNode instanceof Element&&sheet.ownerNode.getAttribute('data-vite-dev-id')?.endsWith('/ornament.css'));
      for(const sheet of sheets)sheet.disabled=true;const off=sample();for(const sheet of sheets)sheet.disabled=false;return {on,off};
    });
    expect(fills.on).toEqual(fills.off);
  };
  await page.evaluate(()=>document.querySelectorAll<HTMLElement>('.app-shell').forEach(node=>node.dataset.contrast='high'));
  await expectDecorationsDisabled();
  await page.evaluate(()=>document.querySelectorAll<HTMLElement>('.app-shell').forEach(node=>node.dataset.contrast='normal'));
  await page.emulateMedia({forcedColors:'active'});
  await expectDecorationsDisabled();
  await page.emulateMedia({forcedColors:'none'});
  const session=await page.context().newCDPSession(page);await session.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-transparency',value:'reduce'}]});
  expect(await page.evaluate(()=>matchMedia('(prefers-reduced-transparency: reduce)').matches)).toBe(true);
  await expectDecorationsDisabled();
  await session.detach();
});


async function openSettings(page: Page, theme: 'dark' | 'light' = 'dark', mutate?: (snapshot: ReturnType<typeof taskFixture>) => void) {
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Settings regression fixture' } } } });
  snapshot.settings.theme = theme;
  mutate?.(snapshot);
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/commands', async route => {
    const command = route.request().postDataJSON() as HostCommand;
    if (command.type !== 'settings.update') return route.fallback();
    host.commands.push(command);
    snapshot.settings.preferences = { ...getPreferences(snapshot.settings), ...(command.payload.preferences as Partial<UiPreferences>) };
    snapshot.seq++;
    await route.fulfill({ json: { commandId: command.id, seq: snapshot.seq, result: {} } });
  });
  await page.route('**/api/workspace', route => route.fulfill({ json: { projects: [], state: { version: 1, revision: 0, activeCanvasId: 'workspace-default', canvases: [{ version: 1, id: 'workspace-default', name: 'Workspace', preset: 'workspace', viewport: { x: 0, y: 0, zoom: 1 }, panels: [], filter: 'active', projectIds: [] }], profiles: [], disabledKinds: [], integrations: {} } } }));
  await page.route('**/api/environment', route => route.fulfill({ json: { revision: 0, entries: [], secretStorageAvailable: false, appliesTo: 'new-project-terminals' } }));
  await openApp(page);
  const width = page.viewportSize()?.width ?? 1440;
  if (width <= 700) await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await page.getByRole('button', { name: 'Source-bound task fixture Ready', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(composer).toBeEnabled();
  await composer.fill('Retain this conversation draft');
  if (width < 760) { await composer.blur(); await page.keyboard.press('Control+,'); }
  else { await page.getByRole('button', { name: /^Settings/ }).first().click(); }
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  return { ...host, dialog, composer, nav: dialog.getByRole('tablist', { name: 'Settings sections' }), search: dialog.getByRole('searchbox', { name: 'Search all settings' }) };
}

async function scalarText(content: Locator) {
  return content.evaluate(node => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const numbers: string[] = [];
    while (walker.nextNode()) if (/^\s*\d+\s*$/.test(walker.currentNode.textContent ?? '') && walker.currentNode.parentElement === node) numbers.push(walker.currentNode.textContent!.trim());
    return numbers;
  });
}


test('saving settings restores focus to the initiating control', async ({page}) => {
  const {dialog} = await openSettings(page);
  const shortcut = dialog.getByRole('combobox', {name: 'Send shortcut', exact: true});
  await dialog.getByRole('tablist', {name: 'Settings sections'}).getByRole('tab', {name: 'Chat', exact: true}).click();
  await shortcut.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('Saved', {exact: true})).toBeVisible();
  await expect(shortcut).toHaveText(/multiline/);
  await expect(shortcut).toBeFocused();

  const spelling = dialog.getByRole('switch', {name: 'Check spelling', exact: true});
  await spelling.click();
  await expect(dialog.getByText('Saved', {exact: true})).toBeVisible();
  await expect(spelling).toHaveAttribute('aria-checked', 'true');
  await expect(spelling).toBeFocused();
});

test('failed settings saves restore focus to the initiating control', async ({page}) => {
  const {dialog, nav} = await openSettings(page);
  await nav.getByRole('tab', {name: 'Chat', exact: true}).click();
  await page.route('**/api/commands', async route => {
    const command = route.request().postDataJSON() as HostCommand;
    if (command.type !== 'settings.update') return route.fallback();
    await route.fulfill({ status: 500, json: { error: { code: 'TEST_FAILURE', message: 'Synthetic save failure' } } });
  });
  const spelling = dialog.getByRole('switch', {name: 'Check spelling', exact: true});
  await spelling.focus();
  await page.keyboard.press('Space');
  await expect(dialog.getByText('Synthetic save failure', {exact: true})).toBeVisible();
  await expect(spelling).toHaveAttribute('aria-checked', 'false');
  await expect(spelling).toBeFocused();
});

test('saving settings restores focus at narrow width', async ({page}) => {
  await page.setViewportSize({width: 520, height: 720});
  const {dialog} = await openSettings(page);
  await dialog.getByRole('combobox', {name: 'Settings section', exact: true}).click();
  await page.getByRole('option', {name: 'Chat', exact: true}).click();
  const spelling = dialog.getByRole('switch', {name: 'Check spelling', exact: true});
  await spelling.focus();
  await page.keyboard.press('Space');
  await expect(dialog.getByText('Saved', {exact: true})).toBeVisible();
  await expect(spelling).toHaveAttribute('aria-checked', 'true');
  await expect(spelling).toBeFocused();
});

test('rapid repeated activation queues only one settings write and restores focus', async ({page}) => {
  const {dialog, nav, commands} = await openSettings(page);
  await nav.getByRole('tab', {name: 'Chat', exact: true}).click();
  let releaseWrite!: () => void;
  const pendingWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
  await page.route('**/api/commands', async route => {
    const command = route.request().postDataJSON() as HostCommand;
    if (command.type === 'settings.update') await pendingWrite;
    await route.fallback();
  });
  const spelling = dialog.getByRole('switch', {name: 'Check spelling', exact: true});
  await spelling.focus();
  try {
    await page.keyboard.press('Space');
    await expect(spelling).toBeDisabled();
    await expect(spelling).toBeFocused({timeout: 2000});
    await page.keyboard.press('Space');
    await expect(dialog).toBeVisible();
  } finally {
    releaseWrite();
  }
  await expect(dialog.getByText('Saved', {exact: true})).toBeVisible();
  await expect(spelling).toHaveAttribute('aria-checked', 'true');
  expect(commands.filter(command => command.type === 'settings.update')).toHaveLength(1);
  await expect(spelling).toBeFocused();
});

test('the accent picker has one keyboard stop, saves each move at once and keeps focus',async({page})=>{
 const {dialog,nav,snapshot}=await openSettings(page);
 await nav.getByRole('tab',{name:'Appearance',exact:true}).click();
 const accent=dialog.getByRole('radiogroup',{name:'Accent',exact:true}),first=accent.getByRole('radio').first(),last=accent.getByRole('radio').last();
 await expect(accent.locator('button[tabindex="0"]')).toHaveCount(1);
 await expect(first).toBeChecked();await first.focus();
 await page.keyboard.press('ArrowUp');
 await expect(last).toBeChecked();await expect(last).toBeFocused();
 await expect.poll(()=>getPreferences(snapshot.settings).appearanceAccent).toBe('green');
 await expect.poll(()=>page.locator('html').evaluate(node=>node.style.getPropertyValue('--project-accent'))).toBe(PROJECT_PALETTE.green);
 await expect(accent.locator('button[tabindex="0"]')).toHaveCount(1);
});

test('Environments and every section stay free of stray scalars through blank, matching, empty and reset search', async ({ page }, info) => {
  const { dialog, nav, search, composer } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Environment variables', exact: true }).click();
  await expect(dialog.getByText('No variables configured.', { exact: true })).toBeVisible();
  await dialog.screenshot({ path: info.outputPath('environments.png') });
  expect(await scalarText(dialog.locator('.settings-content'))).toEqual([]);
  for (const label of await nav.getByRole('tab').allTextContents()) {
    await nav.getByRole('tab', { name: label, exact: true }).click();
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(dialog.getByRole('heading', { level: 1, name: label, exact: true })).toBeVisible();
    expect(await scalarText(dialog.locator('.settings-content')), `${label}: blank`).toEqual([]);
    await search.fill('chat width');
    const chatWidthResult = dialog.getByRole('button', { name: /^Chat width/ });
    await expect(chatWidthResult).toBeVisible();
    await expect(nav.locator('[aria-current]')).toHaveCount(0);
    expect(await scalarText(dialog.locator('.settings-content')), `${label}: matching`).toEqual([]);
    await chatWidthResult.click();
    await expect(dialog.getByRole('combobox', { name: 'Chat width', exact: true })).toBeVisible();
    await nav.getByRole('tab', { name: label, exact: true }).click();
    await search.fill('no-match-9f8c7b6a');
    await expect(dialog.getByText('No matching settings.', { exact: true })).toBeVisible();
    expect(await scalarText(dialog.locator('.settings-content')), `${label}: empty results`).toEqual([]);
    await search.fill('   ');
    await expect(nav.getByRole('tab', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
    expect(await scalarText(dialog.locator('.settings-content')), `${label}: reset`).toEqual([]);
  }
  await nav.getByRole('tab', { name: 'About', exact: true }).click();
  await expect(dialog.getByRole('region', { name: 'Gen updates' })).toBeVisible();
  await search.fill('update');
  await dialog.getByRole('button', { name: /^Version and updates/ }).click();
  await expect(dialog.getByRole('region', { name: 'Gen updates' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await expect(composer).toHaveValue('Retain this conversation draft');
});

test('search results navigate to the real target with reveal and focus; Escape clears search before closing (T06)', async ({ page }) => {
  const { dialog, nav, search } = await openSettings(page);
  await search.fill('theme');
  await expect(dialog.getByRole('heading', { name: /^Search results \(\d+\)$/ })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Density', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: /^Theme/ }).click();
  await expect(nav.getByRole('tab', { name: 'Appearance', exact: true })).toHaveAttribute('aria-current', 'page');
  const scheme = dialog.getByRole('combobox', { name: 'Theme', exact: true });
  await expect(scheme).toBeVisible();
  await expect(scheme).toBeFocused();
  expect(await dialog.locator('[data-setting-id="appearance-theme"]').evaluate(node=>getComputedStyle(node).outlineStyle)).toBe('none');
  await expect(dialog.getByRole('combobox', { name: 'Density', exact: true })).toBeVisible();
  await search.fill('density');
  await expect(dialog.getByRole('heading', { name: /Search results/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('Accounts states every provider honestly, and provider search opens and focuses its row',async({page})=>{
  const {dialog,search}=await openSettings(page),states:Record<string,string>={openai:'configured','claude-code':'authenticated','github-copilot':'rejected','gemini-cli':'unknown'};
  await page.route('**/api/account-auth?*',route=>{const providerId=new URL(route.request().url()).searchParams.get('providerId')!;return route.fulfill({json:{providerId,accountId:null,state:states[providerId]??'signed-out',identity:unavailableIdentity(),lastCheckedAt:null,localSignout:false,message:'Synthetic status.'}});});
  for(const provider of [{id:'gemini-cli',query:'Gemini'},{id:'cursor-sdk',query:'Cursor'},{id:'gemini-cli',query:'Gemini'}]){
    await search.fill(provider.query);await dialog.getByRole('button',{name:new RegExp('^'+provider.query)}).click();
    const target=dialog.locator(`[data-setting-id="provider-${provider.id}"]`);await expect(target).toBeVisible();
    await expect(dialog.locator('.providers-detail:visible')).toHaveCount(1);
    await expect.poll(()=>target.evaluate(node=>node.contains(document.activeElement))).toBe(true);
  }
  for(const [id,label] of [['openai','Signed in'],['claude-code','Signed in'],['github-copilot','Needs attention'],['gemini-cli','Status unknown'],['xai','Not signed in']])await expect(dialog.locator(`[data-provider-nav="${id}"] .providers-list-status`)).toHaveText(label);
});

test('runtime search reveals one environment controls target and keeps focus in its section',async({page})=>{
  const {dialog,search}=await openSettings(page);await search.fill('environment variables');await dialog.getByRole('button',{name:/^Environment variables/}).click();
  await expect(dialog.locator('[data-setting-id="harness-runtime"]')).toHaveCount(1);
  const target=dialog.locator('[data-setting-id="harness-runtime"]');await expect(target.locator('.environment-settings')).toBeVisible();
  await expect.poll(()=>target.evaluate(node=>node===document.activeElement||node.contains(document.activeElement))).toBe(true);
});

test('browser notification delivery controls are disabled without permission requests or value rewrites', async ({ page }) => {
  const { dialog, nav, commands } = await openSettings(page, 'dark', snapshot => {
    snapshot.settings.preferences = { ...getPreferences({}), inAppNotifications: false, notificationPreview: 'private', notificationQuietHours: { enabled: true, start: '23:00', end: '07:00' } };
  });
  await page.evaluate(() => {
    (window as unknown as { __notifRequests: number }).__notifRequests = 0;
    Object.defineProperty(window, 'Notification', { configurable: true, value: { requestPermission: async () => { (window as unknown as { __notifRequests: number }).__notifRequests++; return 'denied'; } } });
  });
  await nav.getByRole('tab', { name: 'General', exact: true }).click();
  for (const name of ['Task notifications', 'Preview privacy']) await expect(dialog.getByRole('combobox', { name, exact: true })).toHaveCount(0);
  for (const name of ['In-app notifications', 'Quiet hours']) await expect(dialog.getByRole('switch', { name, exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __notifRequests: number }).__notifRequests)).toBe(0);
  expect(commands.filter(command => command.type === 'settings.update')).toHaveLength(0);
});

test('dropdown popovers anchor to their trigger inside the settings dialog with default motion', async ({ page }) => {
  const { dialog, nav, commands } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Chat', exact: true }).click();
  // Let the entrance animation finish; a forwards-filled transform used to keep the dialog
  // as the containing block for the fixed popover, shifting it and clipping it at the dialog edge.
  await page.evaluate(() => Promise.all(document.getAnimations().filter(animation => animation.playState === 'running' ).map(animation => animation.finished.catch(() => {}))));
  const trigger = dialog.getByRole('combobox', { name: 'Send shortcut', exact: true });
  await trigger.click();
  const list = dialog.getByRole('listbox', { name: 'Send shortcut', exact: true });
  await expect(list).toBeVisible();
  await expect.poll(async () => {
    const anchor = await trigger.boundingBox(), popup = await list.boundingBox();
    return Math.abs(popup!.x - anchor!.x) <= 2 && Math.abs(popup!.y - (anchor!.y + anchor!.height + 8)) <= 2;
  }, { timeout: 3000 }).toBe(true);
  const popup = await list.boundingBox();
  const viewport = page.viewportSize()!;
  expect(popup!.x).toBeGreaterThanOrEqual(0);
  expect(popup!.x + popup!.width).toBeLessThanOrEqual(viewport.width);
  expect(popup!.y + popup!.height).toBeLessThanOrEqual(viewport.height);
  expect(await list.evaluate(node => (node as HTMLElement).offsetParent)).toBeNull();
  await list.getByRole('option', { name: 'Ctrl / ⌘ Enter', exact: true }).click();
  await expect(trigger).toContainText('Ctrl / ⌘ Enter');
  await expect.poll(() => commands.filter(command => command.type === 'settings.update').at(-1)?.payload.preferences).toMatchObject({ sendShortcut: 'mod-enter' });
});

test('a dropdown opened during the dialog entrance re-anchors when the entrance ends', async ({ page }) => {
  const { dialog, nav } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Chat', exact: true }).click();
  const trigger = dialog.getByRole('combobox', { name: 'Send shortcut', exact: true });
  await trigger.click();
  const list = dialog.getByRole('listbox', { name: 'Send shortcut', exact: true });
  await expect(list).toBeVisible();
  await expect.poll(async () => {
    const anchor = await trigger.boundingBox(), popup = await list.boundingBox();
    return Math.abs(popup!.x - anchor!.x) <= 2 && Math.abs(popup!.y - (anchor!.y + anchor!.height + 8)) <= 2;
  }, { timeout: 3000 }).toBe(true);
  await list.getByRole('option', { name: 'Ctrl / ⌘ Enter (multiline)', exact: true }).click();
  await expect(trigger).toContainText('multiline');
});

test('preferences and supported environment actions remain usable after search reset', async ({ page }) => {
  const { dialog, nav, search, publish, commands } = await openSettings(page);
  await search.fill('chat width');
  await dialog.getByRole('button', { name: /^Chat width/ }).click();
  await dialog.getByRole('combobox', { name: 'Chat width', exact: true }).click();
  await dialog.getByRole('option', { name: 'Full width', exact: true }).click();
  await expect.poll(() => commands.filter(command => command.type === 'settings.update').map(command => command.payload.preferences)).toContainEqual(expect.objectContaining({ chatWidth: 'full' }));
  await expect(dialog.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Chat width', exact: true })).toContainText('Full width');
  await nav.getByRole('tab', { name: 'Environment variables', exact: true }).click();
  await expect(search).toHaveValue('');
  const entry = { scope: 'device', name: 'EXAMPLE_VALUE', secret: false, configured: true, updatedAt: '2026-11-05T00:00:00.000Z' };
  const mutations: { method: string; payload: Record<string, unknown> }[] = [];
  await page.route('**/api/environment', async route => {
    const request = route.request();
    mutations.push({ method: request.method(), payload: request.postDataJSON() });
    await route.fulfill({ json: { revision: mutations.length, entries: request.method() === 'PUT' ? [entry] : [], secretStorageAvailable: false, appliesTo: 'new-project-terminals' } });
  });
  await dialog.getByLabel('Store as a protected secret', { exact: true }).uncheck();
  await dialog.getByLabel('Variable name', { exact: true }).fill('EXAMPLE_VALUE');
  await dialog.getByLabel('Value', { exact: true }).fill('synthetic-value');
  await publish();
  await expect(dialog.getByLabel('Value', { exact: true })).toHaveValue('synthetic-value');
  await dialog.getByRole('button', { name: 'Save variable', exact: true }).click();
  await expect(dialog.getByText('EXAMPLE_VALUE', { exact: true })).toBeVisible();
  await dialog.getByLabel('Variable name', { exact: true }).fill('TYPED_NEXT');
  const remove = dialog.getByRole('button', { name: 'Remove EXAMPLE_VALUE', exact: true });
  await remove.click();
  await dialog.getByRole('button', { name: 'Keep', exact: true }).click();
  await expect(remove).toBeFocused();
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Keep', exact: true }).press('Escape');
  await expect(remove).toBeFocused();
  expect(mutations).toHaveLength(1);
  await dialog.getByRole('button', { name: 'Remove EXAMPLE_VALUE', exact: true }).click();
  await dialog.getByRole('group', { name: 'Remove EXAMPLE_VALUE?', exact: true }).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(dialog.getByLabel('Variable name', { exact: true })).toHaveValue('TYPED_NEXT');
  await expect(dialog.getByText('No variables configured.', { exact: true })).toBeVisible();
  expect(mutations).toEqual([
    { method: 'PUT', payload: { scope: 'device', name: 'EXAMPLE_VALUE', value: 'synthetic-value', secret: false, baseRevision: 0 } },
    { method: 'DELETE', payload: { scope: 'device', name: 'EXAMPLE_VALUE', baseRevision: 1 } },
  ]);
});

for (const theme of ['dark', 'light'] as const) for (const zoom of [1, 1.25, 1.5]) {
  test(`${theme} navigation separates hover from selection and shows keyboard focus at ${zoom * 100}% CSS zoom`, async ({ page }, info) => {
    const { dialog, nav, search } = await openSettings(page, theme);
    await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
    const providersTab = nav.getByRole('tab', { name: 'Providers', exact: true }), toolsTab = nav.getByRole('tab', { name: 'Tools', exact: true });
    await providersTab.click();
    const restingBackground = await toolsTab.evaluate(node => getComputedStyle(node).backgroundColor);
    await toolsTab.hover();
    await expect.poll(() => toolsTab.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(restingBackground);
    await dialog.screenshot({ path: info.outputPath('navigation.png') });
    const selected = await providersTab.boundingBox(), hovered = await toolsTab.boundingBox();
    expect(hovered!.y - selected!.y - selected!.height).toBeGreaterThanOrEqual(1 * zoom - 0.1);
    await expect(nav.locator('[aria-current]')).toHaveCount(1);
    await expect(providersTab).toHaveAttribute('aria-current', 'page');
    await expect(toolsTab).not.toHaveAttribute('aria-current');
    const selectedStyle = await providersTab.evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.color, style.fontWeight]; });
    await expect.poll(() => toolsTab.evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.color, style.fontWeight]; })).not.toEqual(selectedStyle);
    await search.focus();
    await page.keyboard.press('Tab');
    await expect(providersTab).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(nav.locator(':focus')).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(providersTab).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(toolsTab).toBeFocused();
    await expect(toolsTab).toHaveAttribute('aria-current', 'page');
    await expect(providersTab).not.toHaveAttribute('aria-current');
    await expect(dialog.getByRole('tabpanel', { name: 'Tools', exact: true })).toBeVisible();
    const focus = await toolsTab.evaluate(node => { const style = getComputedStyle(node); return { visible: node.matches(':focus-visible'), width: style.outlineWidth, offset: style.outlineOffset, style: style.outlineStyle, pixelRatio: devicePixelRatio }; });
    expect(focus.visible).toBe(true);
    expect(focus.style).toBe('solid');
    expect(parseFloat(focus.width) * zoom).toBeGreaterThanOrEqual(1.9);
    // CSS zoom can round outline width and offset differently; bound the outer edge in device pixels.
    const inset = -(parseFloat(focus.offset) + parseFloat(focus.width)) * zoom * focus.pixelRatio;
    expect(inset).toBeGreaterThanOrEqual(0);
    expect(inset).toBeLessThanOrEqual(1);
    const geometry = await nav.getByRole('tab').evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      return { label: node.textContent, height: rect.height, width: rect.width, unclipped: text.left >= rect.left && text.right <= rect.right && text.top >= rect.top && text.bottom <= rect.bottom, overflow: node.scrollWidth > node.clientWidth };
    }));
    expect(geometry.filter(row => row.height < 32 * zoom - 0.1 || row.width < 32 * zoom - 0.1 || !row.unclipped || row.overflow)).toEqual([]);
    const localizedLabel = 'Skills & Integrations with a longer localized label';
    await nav.getByRole('tab', { name: 'About', exact: true }).evaluate((node, label) => { node.textContent = label; }, localizedLabel);
    const longLabel = nav.getByRole('tab', { name: localizedLabel, exact: true });
    await longLabel.scrollIntoViewIfNeeded();
    expect(await longLabel.evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); const text = range.getBoundingClientRect(), rect = node.getBoundingClientRect(); return text.right <= rect.right && text.bottom <= rect.bottom && node.scrollWidth <= node.clientWidth; })).toBe(true);
    await dialog.screenshot({ path: info.outputPath('long-label.png') });
    await page.setViewportSize({width:1440,height:520});
    for(const label of ['Theme','Density','Chat width']){
      await search.fill(label);await dialog.getByRole('button',{name:new RegExp('^'+label)}).click();
      const field=dialog.getByRole('combobox',{name:label,exact:true});await expect(field).toBeFocused();
      const bounds=await field.boundingBox(),content=await dialog.locator('.settings-content').boundingBox(),frame=await dialog.boundingBox(),title=await dialog.getByRole('heading',{name:'Settings',exact:true}).boundingBox();
      expect(bounds!.y).toBeGreaterThanOrEqual(content!.y);expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(content!.y+content!.height);expect(title!.y).toBeGreaterThanOrEqual(frame!.y);
    }
  });
}

test('appearance changes save and apply at once; a failed save keeps the accepted look', async ({ page }) => {
  const { dialog, nav, snapshot, commands } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Appearance', exact: true }).click();
  const choose = async (label: string, option: string) => { await dialog.getByRole('combobox', { name: label, exact: true }).click(); await dialog.getByRole('option', { name: option, exact: true }).click(); };
  await choose('Density', 'Touch');
  await expect(page.locator('html')).toHaveAttribute('data-density', 'touch');
  await dialog.getByRole('switch', { name: 'High contrast', exact: true }).click();
  await expect(page.locator('.app-shell:not(.embedded-thread-app)')).toHaveAttribute('data-contrast', 'high');
  await choose('Motion', 'Off');
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'off');
  await choose('Diff colors', 'Blue and orange');
  await nav.getByRole('tab', { name: 'Chat', exact: true }).click();
  await choose('Chat width', 'Full width');
  await expect(page.locator('.app-shell:not(.embedded-thread-app)')).toHaveAttribute('data-chat-width', 'full');
  await expect.poll(() => getPreferences(snapshot.settings)).toMatchObject({ density: 'touch', chatWidth: 'full', contrast: 'high', motion: 'off', diffColors: 'blue-orange' });
  expect(commands.filter(command => command.type === 'settings.update').map(command => command.payload.preferences)).toEqual([{ density: 'touch' }, { contrast: 'high' }, { motion: 'off' }, { diffColors: 'blue-orange' }, { chatWidth: 'full' }]);
  await nav.getByRole('tab', { name: 'Appearance', exact: true }).click();
  await page.route('**/api/commands', route => route.request().postDataJSON().type === 'settings.update' ? route.fulfill({ status: 503, json: { error: { message: 'Synthetic save failure' } } }) : route.fallback());
  await choose('Density', 'Compact');
  await expect(dialog.getByText('Synthetic save failure', { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-density', 'touch');
  await expect(dialog.getByRole('combobox', { name: 'Density', exact: true })).toHaveText(/Touch/);
});

test('a pending post-save refresh does not hold closing or reopening Settings', async ({ page }) => {
  const { dialog, nav, commands, snapshot } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Appearance', exact: true }).click();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/snapshot', async route => { await gate; await route.fallback(); });
  await dialog.getByRole('combobox', { name: 'Density', exact: true }).click();
  await dialog.getByRole('option', { name: 'Touch', exact: true }).click();
  await expect.poll(() => commands.filter(command => command.type === 'settings.update').length).toBe(1);
  await expect.poll(() => getPreferences(snapshot.settings).density).toBe('touch');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: /^Settings/ }).first().click();
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
  release();
  await nav.getByRole('tab', { name: 'Appearance', exact: true }).click();
  await expect(dialog.getByRole('combobox', { name: 'Density', exact: true })).toHaveText(/Touch/);
});

test('a transient post-save refresh failure retries and recovers the accepted settings view', async ({ page }) => {
  const { dialog, nav } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Appearance', exact: true }).click();
  let reads = 0;
  await page.route('**/api/snapshot', async route => {
    reads++;
    if (reads === 1) return route.fulfill({ status: 503, json: { error: { message: 'Synthetic refresh failure' } } });
    await route.fallback();
  });
  await dialog.getByRole('combobox', { name: 'Density', exact: true }).click();
  await dialog.getByRole('option', { name: 'Touch', exact: true }).click();
  await expect.poll(() => reads).toBeGreaterThan(1);
  await expect.poll(() => page.locator('html').getAttribute('data-density')).toBe('touch');
  await expect(dialog.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
});

for(const theme of ['dark','light'] as const) test(`${theme} short narrow settings keep nav, controls and keyboard menus within the modal`,async({page},info)=>{
  await page.setViewportSize({width:520,height:520});
  const {dialog}=await openSettings(page,theme),sections=dialog.getByRole('combobox',{name:'Settings section',exact:true});
  await sections.focus();await sections.press('ArrowDown');await page.keyboard.press('Home');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
  await expect(dialog.getByRole('heading',{level:1})).toHaveText('Appearance');
  const density=dialog.getByRole('combobox',{name:'Density',exact:true});
  await density.focus(); await density.press('ArrowDown');
  const options=dialog.getByRole('listbox',{name:'Density',exact:true});
  await expect(options).toBeVisible();
  const rect=await options.boundingBox(); expect(rect!.x).toBeGreaterThanOrEqual(8);expect(rect!.x+rect!.width).toBeLessThanOrEqual(512);expect(rect!.y+rect!.height).toBeLessThanOrEqual(512);
  await page.keyboard.press('Escape');await expect(density).toBeFocused();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  expect(await dialog.locator('.settings-content').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await dialog.screenshot({path:info.outputPath('appearance-short-narrow.png')});
});

for (const [theme, width] of [['dark', 1440], ['light', 1440], ['dark', 390], ['light', 390]] as const) test(`all Settings sections remain clear and reachable ${theme} ${width}`, async ({page}, info) => {
  await page.setViewportSize({width, height: 900}); await page.emulateMedia({reducedMotion: 'reduce'});
  const host = await openSettings(page, theme), picker = host.dialog.getByRole('combobox', {name: 'Settings section', exact: true});
  const sections = ['General', 'Appearance', 'Chat', 'Keyboard shortcuts', 'Providers', 'Tools', 'Instructions and hooks', 'Projects and files', 'Protected files', 'Environment variables', 'About'];
  if (width < 700) await expect(picker).toBeVisible(); else await expect(host.nav).toBeVisible();
  for (const [index, label] of sections.entries()) {
    if (width < 700) { await picker.click(); await host.dialog.getByRole('option', {name: label, exact: true}).click(); }
    else await host.nav.getByRole('tab', {name: label, exact: true}).click();
    await expect(host.dialog.getByRole('heading', {level: 1})).toHaveText(label);
    if (width >= 700 && label === 'General') {
      expect((await host.dialog.boundingBox())!.width).toBeLessThanOrEqual(1010);
      expect((await host.nav.getByRole('tab',{name:'General',exact:true}).boundingBox())!.height).toBeLessThanOrEqual(36);
      expect((await host.dialog.locator('.settings-row').first().boundingBox())!.height).toBeLessThanOrEqual(80);
    }
    const tones = await host.dialog.evaluate((node, narrow) => {
      const label = node.querySelector(narrow ? '.settings-section-select .ui-select-trigger>span' : '.settings-navigation [aria-current="page"] span')!;
      const style = getComputedStyle(label), parent = getComputedStyle(label.parentElement!), probe=document.createElement('span');
      probe.style.color=getComputedStyle(node).getPropertyValue('--text').trim();node.append(probe);const neutral=getComputedStyle(probe).color;probe.remove();
      return {label:style.color,parent:parent.color,background:style.backgroundColor,heading:getComputedStyle(node.querySelector('h1')!).color,neutral};
    }, width < 700);
    expect(tones.background).toBe('rgba(0, 0, 0, 0)');expect(tones.label).toBe(tones.parent);expect(tones.heading).toBe(tones.neutral);
    expect(await host.dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    if (process.env.HARNESS_CAPTURE_UI === '1' && ((theme === 'dark' && width === 1440) || label === 'Accounts' || (label === 'Appearance' && width === 390 && theme === 'light') || (label === 'General' && width === 1440 && theme === 'light'))) await host.dialog.screenshot({path: info.outputPath(`settings-${theme}-${width}-${index}.png`)});
  }
  expect(host.commands.filter(command => command.type === 'settings.update' || command.type.startsWith('account.') || command.type === 'message.send')).toEqual([]);
  await page.keyboard.press('Escape'); await expect(host.dialog).toHaveCount(0); await expect(host.composer).toHaveValue('Retain this conversation draft');
});


for (const theme of ['dark','light'] as const) test(`keyboard focus keeps section frames neutral and composer glass accent-free in ${theme}`,async({page})=>{
  const host=await openSettings(page,theme);
  host.snapshot.settings.preferences={...getPreferences(host.snapshot.settings),appearanceAccent:'rose'};await host.publish();
  await expect.poll(()=>page.locator('html').evaluate(node=>node.style.getPropertyValue('--project-accent-ink'))).toBe(PROJECT_ACCENT_INK.rose);
  await host.search.focus();await page.keyboard.press('Tab');await host.search.focus();
  const search=await host.search.evaluate(node=>{const label=node.closest('label')!,probe=document.createElement('span');probe.style.color='var(--ui-focus-ring)';label.append(probe);const neutral=getComputedStyle(probe).color;probe.remove();const style=getComputedStyle(label);return{neutral,color:style.outlineColor,style:style.outlineStyle,width:style.outlineWidth};});
  expect(search.color).toBe(search.neutral);expect(search.style).toBe('solid');expect(search.width).toBe('2px');
  const button=host.nav.getByRole('tab',{name:'General',exact:true});await button.focus();
  expect(await button.evaluate(node=>getComputedStyle(node).outlineColor)).toBe(search.neutral);
  await page.keyboard.press('Escape');await expect(host.dialog).toHaveCount(0);await host.composer.focus();
  const readComposer=()=>host.composer.evaluate(node=>{const style=getComputedStyle(node.closest('.composer')!);return{border:style.borderColor,shadow:style.boxShadow};});
  const expectedBorder=theme==='dark'?'rgba(145, 167, 255, 0.48)':'rgba(59, 91, 219, 0.42)',expectedShadow=theme==='dark'?'24px 58px -16px':'18px 46px -16px';
  await expect.poll(async()=>{const composer=await readComposer();return composer.border===expectedBorder&&composer.shadow.includes(expectedShadow);},{timeout:1000}).toBe(true);
  const composer=await readComposer();
  expect(composer.shadow).toContain(expectedShadow);
  await expect(host.composer).toHaveValue('Retain this conversation draft');
  await host.composer.blur();const box=page.locator('form.composer:visible');await box.dispatchEvent('dragover');await expect(box).toHaveClass(/dragging/);
  const readDrag=()=>box.evaluate(node=>{const probe=document.createElement('span');probe.style.borderColor='var(--composer-focus-border)';node.append(probe);const neutral=getComputedStyle(probe).borderColor;probe.remove();return{neutral,paint:getComputedStyle(node).borderColor};});
  await expect.poll(async()=>{const drag=await readDrag();return drag.paint===drag.neutral;},{timeout:1000}).toBe(true);
  
  const readDrop=()=>box.evaluate(node=>{const probe=document.createElement('span');probe.style.background='var(--hover)';node.append(probe);const neutral=getComputedStyle(probe).backgroundColor;probe.remove();return{neutral,paint:getComputedStyle(node).backgroundColor};});
  await expect.poll(async()=>{const drop=await readDrop();return drop.paint===drop.neutral;},{timeout:1000}).toBe(true);
  await box.dispatchEvent('dragleave');await expect(box).not.toHaveClass(/dragging/);await expect(host.composer).toHaveValue('Retain this conversation draft');
});


test('grant removal confirmation traps Tab focus inside the strip until resolved (#2744)',async({page})=>{
  page.on('console',message=>{if(message.text().includes('trap-debug'))console.log('BROWSER:',message.text());});
  const host=await openSettings(page,'dark',snapshot=>{
    snapshot.resources=[{id:'grant-1',threadId:'task-thread',kind:'file',path:'/fixture/agreement.pdf',label:'agreement.pdf',writable:false,createdAt:'2026-10-29T23:00:00.000Z'}];
  });
  await host.nav.getByRole('tab',{name:'Projects and files',exact:true}).click();
  const trigger=host.dialog.getByRole('button',{name:'agreement.pdf options',exact:true});
  await expect(trigger).toBeVisible();
  await trigger.click();
  await host.dialog.locator('.ui-control-option',{hasText:'Remove access'}).click();
  const strip=host.dialog.locator('.grant-confirm');
  await expect(strip).toBeVisible();
  const removeButton=strip.getByRole('button',{name:'Remove',exact:true});
  const keepButton=strip.getByRole('button',{name:'Keep',exact:true});
  await expect(removeButton).toBeFocused();
  const focusInStrip=()=>page.evaluate(()=>!!document.activeElement?.closest('.grant-confirm'));
  await page.keyboard.press('Tab');
  await expect(keepButton).toBeFocused();
  expect(await focusInStrip()).toBe(true);
  await page.keyboard.press('Tab');
  await expect(removeButton).toBeFocused();
  expect(await focusInStrip()).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect(keepButton).toBeFocused();
  expect(await focusInStrip()).toBe(true);
  for(let index=0;index<6;index++)await page.keyboard.press(index%2?'Shift+Tab':'Tab');
  expect(await focusInStrip()).toBe(true);
  await page.keyboard.press('Escape');
  await expect(strip).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(host.dialog).toBeVisible();
});

test.describe('touch Settings targets',()=>{
  test.use({hasTouch:true,isMobile:true,viewport:{width:390,height:844}});
  test('compact navigation preserves full search and section-picker touch targets',async({page})=>{
    const host=await openSettings(page),picker=host.dialog.getByRole('combobox',{name:'Settings section',exact:true});await host.dialog.evaluate(node=>Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{}))));
    expect((await host.dialog.locator('.settings-search').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await picker.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await picker.tap();const option=host.dialog.getByRole('option',{name:'Appearance',exact:true});await expect(option).toBeVisible();await option.evaluate(node=>Promise.all(node.parentElement!.getAnimations().map(animation=>animation.finished)));expect((await option.boundingBox())!.height).toBeGreaterThanOrEqual(44);await option.tap();
    await expect(host.dialog.getByRole('heading',{level:1})).toHaveText('Appearance');
    expect(await host.dialog.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  });
  test('Environment variables is reachable directly on wide touch layouts',async({page})=>{
    await page.setViewportSize({width:1440,height:1000});const host=await openSettings(page);
    await host.nav.getByRole('tab',{name:'Environment variables',exact:true}).tap();
    await expect(host.dialog.getByText('No variables configured.',{exact:true})).toBeVisible();
  });
});

test('typed text survives other pages, and closing asks before it is dropped', async ({ page }) => {
  const { dialog, nav } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Environment variables', exact: true }).click();
  const name = dialog.getByLabel('Variable name', { exact: true });
  await name.fill('TYPED_NAME');
  await nav.getByRole('tab', { name: 'Chat', exact: true }).click();
  await expect(name).toBeHidden();
  await nav.getByRole('tab', { name: 'Environment variables', exact: true }).click();
  await expect(name).toHaveValue('TYPED_NAME');
  const question = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await name.press('Escape');
  await question.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(name).toHaveValue('TYPED_NAME');
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await question.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: /^Settings/ }).first().click();
  await nav.getByRole('tab', { name: 'Environment variables', exact: true }).click();
  await expect(name).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('taking a used shortcut swaps the two, and Reset never leaves one shortcut on two actions', async ({ page }) => {
  const { dialog, nav } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Keyboard shortcuts', exact: true }).click();
  const search = dialog.getByRole('textbox', { name: 'Search threads shortcut', exact: true }), created = dialog.getByRole('textbox', { name: 'New thread shortcut', exact: true });
  await expect(dialog.getByRole('textbox', { name: 'Open settings shortcut', exact: true })).toHaveValue('Ctrl+,');
  await search.focus();
  await page.keyboard.press('Control+Shift+O');
  await dialog.getByRole('button', { name: 'Use anyway', exact: true }).click();
  await expect(dialog.getByText('Swapped with New thread.', { exact: true })).toBeVisible();
  await expect(search).toHaveValue('Ctrl+Shift+O');
  await expect(created).toHaveValue('Ctrl+K');
  await dialog.getByRole('button', { name: 'Reset New thread to Ctrl+Shift+O', exact: true }).click();
  await dialog.getByRole('button', { name: 'Use anyway', exact: true }).click();
  await expect(created).toHaveValue('Ctrl+Shift+O');
  await expect(search).toHaveValue('Ctrl+K');
  await dialog.getByRole('textbox', { name: 'Stop active run shortcut', exact: true }).focus();
  await page.keyboard.press('Control+Shift+O');
  await expect(dialog.getByRole('alert')).toHaveText('Already used by New thread. Change that shortcut first.');
});

test('a swap that could not be saved does not say it happened', async ({ page }) => {
  const { dialog, nav } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Keyboard shortcuts', exact: true }).click();
  await page.route('**/api/commands', route => route.fulfill({ status: 500, json: { error: { code: 'FAILED', message: 'Disk is full.' } } }));
  await dialog.getByRole('textbox', { name: 'Search threads shortcut', exact: true }).focus();
  await page.keyboard.press('Control+Shift+O');
  await dialog.getByRole('button', { name: 'Use anyway', exact: true }).click();
  await expect(dialog.getByText('Disk is full.', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Swapped with New thread.', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('textbox', { name: 'Search threads shortcut', exact: true })).toHaveValue('Ctrl+K');
});

test('Tools reads the integrations again when it comes back from another page', async ({ page }) => {
  const { dialog, nav } = await openSettings(page);
  let configured = false;
  await page.route('**/api/integrations', route => route.fulfill({ json: { integrations: [{ id: 'context7', name: 'Context7', version: '1.0.0', state: 'ready', installed: true, enabled: true, configured, capabilities: { mcp: true, skills: [], commands: [], hooks: [] } }] } }));
  await nav.getByRole('tab', { name: 'Tools', exact: true }).click();
  await expect(dialog.getByText(/add CONTEXT7_API_KEY/)).toBeVisible();
  await nav.getByRole('tab', { name: 'Environment variables', exact: true }).click();
  configured = true;
  await nav.getByRole('tab', { name: 'Tools', exact: true }).click();
  await expect(dialog.getByRole('switch', { name: 'Context7', exact: true })).toBeVisible();
  await expect(dialog.getByText(/add CONTEXT7_API_KEY/)).toHaveCount(0);
});

test('a failed save stays in view while scrolled and leaves with the page', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  const { dialog, nav } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Appearance', exact: true }).click();
  await page.route('**/api/commands', route => route.fulfill({ status: 500, json: { error: { code: 'FAILED', message: 'Disk is full.' } } }));
  await dialog.getByRole('switch', { name: 'Code line wrap', exact: true }).click();
  await expect(dialog.getByText('Disk is full.', { exact: true })).toBeInViewport();
  await nav.getByRole('tab', { name: 'Chat', exact: true }).click();
  await expect(dialog.getByText('Disk is full.', { exact: true })).toHaveCount(0);
});

test('Escape in Add account closes only that form', async ({ page }) => {
  const { dialog, nav } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Providers', exact: true }).click();
  await dialog.getByRole('button', { name: 'Add account', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Account label', exact: true }).press('Escape');
  await expect(dialog.getByRole('textbox', { name: 'Account label', exact: true })).toHaveCount(0);
  await expect(dialog).toBeVisible();
});
