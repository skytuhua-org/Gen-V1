import { expect, test, type Locator, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import type { HostCommand } from '../../packages/contracts';
import { unavailableIdentity } from '../../packages/contracts/authentication';
import { getPreferences, PROJECT_PALETTE, type UiPreferences } from '../../packages/contracts/preferences';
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
  await page.getByRole('button',{name:'Open artifact in workspace',exact:true}).click();await expect(page.getByRole('region',{name:'Workspace panel',exact:true})).toBeVisible();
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
  await page.getByRole('button',{name:'App controls',exact:true}).click();await page.getByRole('menuitem',{name:'Settings',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Settings',exact:true});await expect(dialog).toBeVisible();
  await dialog.getByRole('tablist',{name:'Settings sections'}).getByRole('tab',{name:'Appearance',exact:true}).click();await expect(dialog.getByRole('heading',{name:'Appearance',exact:true})).toBeVisible();await capture(`settings-${theme}`);
  expect(await dialog.evaluate(node=>getComputedStyle(node).boxShadow)).not.toBe('none');
  await flatFill('.ui-modal.settings-dialog','--canvas');await flatFill('.settings-navigation','--sidebar');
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
  else { await page.getByRole('button',{name:'App controls',exact:true}).click();await page.getByRole('menuitem',{name:'Settings',exact:true}).click(); }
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
  const time = dialog.getByRole('combobox', {name: 'Time format', exact: true});
  await time.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('Saved', {exact: true})).toBeVisible();
  await expect(time).toHaveText(/12 hour/);
  await expect(time).toBeFocused();

  const unpin = dialog.getByRole('switch', {name: 'Unpin confirmation', exact: true});
  await unpin.click();
  await expect(dialog.getByText('Saved', {exact: true})).toBeVisible();
  await expect(unpin).toHaveAttribute('aria-checked', 'true');
  await expect(unpin).toBeFocused();
});

test('failed settings saves restore focus to the initiating control', async ({page}) => {
  const {dialog} = await openSettings(page);
  await page.route('**/api/commands', async route => {
    const command = route.request().postDataJSON() as HostCommand;
    if (command.type !== 'settings.update') return route.fallback();
    await route.fulfill({ status: 500, json: { error: { code: 'TEST_FAILURE', message: 'Synthetic save failure' } } });
  });
  const unpin = dialog.getByRole('switch', {name: 'Unpin confirmation', exact: true});
  await unpin.focus();
  await page.keyboard.press('Space');
  await expect(dialog.getByText('Synthetic save failure', {exact: true})).toBeVisible();
  await expect(unpin).toHaveAttribute('aria-checked', 'false');
  await expect(unpin).toBeFocused();
});

test('saving settings restores focus at narrow width', async ({page}) => {
  await page.setViewportSize({width: 520, height: 720});
  const {dialog} = await openSettings(page);
  const unpin = dialog.getByRole('switch', {name: 'Unpin confirmation', exact: true});
  await unpin.focus();
  await page.keyboard.press('Space');
  await expect(dialog.getByText('Saved', {exact: true})).toBeVisible();
  await expect(unpin).toHaveAttribute('aria-checked', 'true');
  await expect(unpin).toBeFocused();
});

test('rapid repeated activation queues only one settings write and restores focus', async ({page}) => {
  const {dialog, commands} = await openSettings(page);
  let releaseWrite!: () => void;
  const pendingWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
  await page.route('**/api/commands', async route => {
    const command = route.request().postDataJSON() as HostCommand;
    if (command.type === 'settings.update') await pendingWrite;
    await route.fallback();
  });
  const unpin = dialog.getByRole('switch', {name: 'Unpin confirmation', exact: true});
  await unpin.focus();
  try {
    await page.keyboard.press('Space');
    await expect(unpin).toBeDisabled();
    await expect(unpin).toBeFocused({timeout: 2000});
    await page.keyboard.press('Space');
    await expect(dialog).toBeVisible();
  } finally {
    releaseWrite();
  }
  await expect(dialog.getByText('Saved', {exact: true})).toBeVisible();
  await expect(unpin).toHaveAttribute('aria-checked', 'true');
  expect(commands.filter(command => command.type === 'settings.update')).toHaveLength(1);
  await expect(unpin).toBeFocused();
});

test('font sizes accept individual keystrokes and commit only bounded values',async({page})=>{
  const {dialog,nav,commands}=await openSettings(page);await nav.getByRole('tab',{name:'Appearance',exact:true}).click();
  const size=dialog.getByRole('spinbutton',{name:'Chat size',exact:true});await size.fill('');await size.pressSequentially('20');
  await expect(size).toHaveValue('20');await dialog.getByRole('button',{name:'Apply',exact:true}).click();
  await expect.poll(()=>commands.filter(command=>command.type==='settings.update').at(-1)?.payload.preferences).toMatchObject({chatFontSize:20});
  await size.fill('');await expect(size).toHaveAttribute('aria-invalid','true');await size.press('Tab');await expect(size).toHaveValue('');
  await size.fill('');await size.pressSequentially('99');await expect(size).toHaveAttribute('aria-invalid','true');await size.press('Tab');await expect(size).toHaveValue('99');expect(commands.filter(command=>command.type==='settings.update')).toHaveLength(1);
});

test('provider, accent and project pickers each have one keyboard stop and move selection',async({page})=>{
 const host=await openSettings(page,'dark',snapshot=>{
   snapshot.threads[0].projectId='keyboard-project';
   snapshot.threads[0].projectName='Keyboard project';
   snapshot.settings.preferences={projectColors:{'["local","keyboard-project"]':'#123abc'}};
 });
 const {dialog,nav}=host;
 const oneStop=(group:Locator)=>expect(group.locator('button[tabindex="0"]')).toHaveCount(1);
 await nav.getByRole('tab',{name:'Models & Accounts',exact:true}).click();
 const providers=dialog.getByRole('radiogroup',{name:'Subscription providers',exact:true});
 await oneStop(providers);
 const firstProvider=providers.getByRole('radio').first(),lastProvider=providers.getByRole('radio').last();
 await providers.getByRole('radio',{checked:true}).focus();
 await page.keyboard.press('End');
 await expect(lastProvider).toBeFocused();await expect(lastProvider).toBeChecked();
 await page.keyboard.press('ArrowRight');
 await expect(firstProvider).toBeFocused();await expect(firstProvider).toBeChecked();
 await page.keyboard.press('Tab');
 expect(await providers.evaluate(node=>node.contains(document.activeElement))).toBe(false);

 await nav.getByRole('tab',{name:'Appearance',exact:true}).click();
 const accent=dialog.getByRole('radiogroup',{name:'Accent',exact:true});
 await oneStop(accent);
 const accentFirst=accent.getByRole('radio').first(),accentLast=accent.getByRole('radio').last();
 await accent.getByRole('radio',{checked:true}).focus();
 await page.keyboard.press('Home');
 await expect(accentFirst).toBeFocused();await expect(accentFirst).toBeChecked();
 await page.keyboard.press('ArrowUp');
 await expect(accentLast).toBeFocused();await expect(accentLast).toBeChecked();
 const swatchShadow = (swatch: Locator) => swatch.evaluate(node => getComputedStyle(node).boxShadow);
 expect(await swatchShadow(accentLast)).not.toBe(await swatchShadow(accentFirst));

 const project=dialog.getByRole('radiogroup',{name:'Keyboard project',exact:true});
 await oneStop(project);
 await expect(project.getByRole('radio',{checked:true})).toHaveCount(0);
 let releaseSave!: () => void;
 const saveGate = new Promise<void>(resolve => { releaseSave = resolve; });
 let projectSaves = 0;
 await page.route('**/api/commands', async route => {
   const command = route.request().postDataJSON() as HostCommand;
   if (command.type === 'settings.update' && (command.payload.preferences as Partial<UiPreferences>)?.projectColors) {
     projectSaves++;
     await saveGate;
   }
   await route.fallback();
 });
 const next=project.getByRole('radio').nth(1);
 try {
   await project.getByRole('radio').first().focus();
   await page.keyboard.press('ArrowDown');
   await expect(next).toHaveAttribute('aria-disabled', 'true');
   await expect(next).toBeFocused();
   await page.keyboard.press('ArrowDown');
   await page.keyboard.press('Space');
   await expect(next).toBeFocused();
 } finally {
   releaseSave();
 }
 await expect(next).toBeChecked();await expect(next).toBeFocused();
 expect(projectSaves).toBe(1);
 await expect.poll(()=>getPreferences(host.snapshot.settings).projectColors['["local","keyboard-project"]']).toBe(Object.values(PROJECT_PALETTE)[1]);
 await oneStop(project);
 await page.keyboard.press('Tab');
 await expect(dialog.getByRole('textbox',{name:'Custom color for Keyboard project',exact:true})).toBeFocused();
});

test('settings search hides but does not unmount unsaved appearance edits',async({page})=>{
  const {dialog,nav,search}=await openSettings(page);
  await nav.getByRole('tab',{name:'Appearance',exact:true}).click();
  const size=dialog.getByRole('spinbutton',{name:'Chat size',exact:true});
  await size.fill('20');
  await search.fill('chat width');
  await expect(dialog.getByRole('button',{name:/^Chat width/})).toBeVisible();
  await expect(size).toBeHidden();
  await search.fill('');
  await expect(size).toBeVisible();
  await expect(size).toHaveValue('20');
});

test('saving a project color preserves the active appearance preview',async({page})=>{
  const host=await openSettings(page,'dark',snapshot=>{
    snapshot.threads[0].projectId='preview-project';
    snapshot.threads[0].projectName='Preview project';
  });
  await host.nav.getByRole('tab',{name:'Appearance',exact:true}).click();await host.dialog.getByRole('combobox',{name:'Density',exact:true}).click();await page.getByRole('option',{name:/^Touch/}).click();
  await host.dialog.getByRole('button',{name:'Preview',exact:true}).click();await expect(page.locator('html')).toHaveAttribute('data-density','touch');
  await host.dialog.getByRole('textbox',{name:'Custom color for Preview project',exact:true}).fill('#123abc');await host.dialog.getByRole('button',{name:'Save color',exact:true}).click();
  await expect(host.dialog.getByRole('button',{name:'Reset color for Preview project',exact:true})).toBeVisible();
  const painted=await page.evaluate(async()=>{const values=[];for(let index=0;index<5;index++){await new Promise(requestAnimationFrame);values.push(document.documentElement.dataset.density);}return values;});
  expect(painted.every(value=>value==='touch')).toBe(true);await expect(host.dialog.getByRole('status').filter({hasText:/^Preview$/})).toBeVisible();
  await host.dialog.getByRole('button',{name:'Cancel',exact:true}).click();await expect(page.locator('html')).toHaveAttribute('data-density','comfortable');
  expect(getPreferences(host.snapshot.settings).projectColors['["local","preview-project"]']).toBe('#123abc');
});

async function installManualBrowserFixture(page:Page){
  await page.addInitScript(()=>{
    const context:{windowId:string;surface:{kind:string};windows:unknown[];dockedBrowser?:{browserId:string;state:{url:string;title:string;canGoBack:boolean;canGoForward:boolean;loading:boolean}}}={windowId:'main',surface:{kind:'main'},windows:[]},calls:unknown[]=[];
    (window as unknown as {manualBrowserCalls:unknown[]}).manualBrowserCalls=calls;
    window.harnessDesktop={getContext:async()=>context,ready:async()=>context,list:async()=>[],reattach:async()=>{},minimize:async()=>{},resetBounds:async()=>{},focus:async()=>{},browser:async(value:unknown)=>{calls.push(value);if((value as {type?:string})?.type==='open')context.dockedBrowser={browserId:'browser-fixture',state:{url:'about:blank',title:'',canGoBack:false,canGoForward:false,loading:false}};},onState:()=>()=>{},onCloseRequested:()=>()=>{},onWorkspaceChanged:()=>()=>{}} as unknown as NonNullable<Window['harnessDesktop']>;
  });
}

test('browser launch leaves the draft and owning modal intact when its save guard rejects',async({page})=>{
  await installManualBrowserFixture(page);const {dialog,nav}=await openSettings(page);
  await page.evaluate(async()=>{const path='/src/editor-handoff.ts';const module=await import(path);module.registerEditorHandoff('synthetic-browser-block',async()=>{throw Error('Keep this draft safe');});});
  await nav.getByRole('tab',{name:'Browser',exact:true}).click();await dialog.getByRole('button',{name:'Open browser',exact:true}).click();
  await expect(dialog.getByRole('status').filter({hasText:'Keep this draft safe'})).toBeVisible();await expect(dialog).toBeVisible();
  expect(await page.evaluate(()=>(window as unknown as {manualBrowserCalls:unknown[]}).manualBrowserCalls)).toEqual([]);
  await expect(page.locator('textarea[aria-label="Message"]')).toHaveValue('Retain this conversation draft');
});

test('desktop browser opens from the default anchored workspace after the save guard',async({page})=>{
  await installManualBrowserFixture(page);
  const {dialog,nav,commands}=await openSettings(page);await nav.getByRole('tab',{name:'Browser',exact:true}).click();
  await dialog.getByRole('button',{name:'Open browser',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {manualBrowserCalls:unknown[]}).manualBrowserCalls)).toContainEqual({type:'open'});
  await expect(dialog).toHaveCount(0);expect(commands.filter(command=>command.type==='thread.create')).toHaveLength(0);
});

test('Environments and every section stay free of stray scalars through blank, matching, empty and reset search', async ({ page }, info) => {
  const { dialog, nav, search, composer } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Models & Accounts', exact: true }).click();
  await dialog.getByText('Environment variables and advanced runtime settings',{exact:true}).click();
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
  await nav.getByRole('tab', { name: 'About & Licenses', exact: true }).click();
  await expect(dialog.getByRole('region', { name: 'Gen updates' })).toBeVisible();
  await search.fill('update');
  await dialog.getByRole('button', { name: /^Version & updates/ }).click();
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
  const scheme = dialog.getByRole('combobox', { name: 'Color scheme', exact: true });
  await expect(scheme).toBeVisible();
  await expect(scheme).toBeFocused();
  expect(await dialog.locator('[data-setting-id="appearance-theme"]').evaluate(node=>getComputedStyle(node).outlineStyle)).toBe('none');
  // The whole appearance panel renders — no independent child query filter remains.
  await expect(dialog.getByRole('combobox', { name: 'Density', exact: true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Project colors', exact: true })).toBeVisible();
  await search.fill('density');
  await expect(dialog.getByRole('heading', { name: /Search results/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('provider search selects its detail and repeats without probing unrelated providers',async({page})=>{
  const {dialog,search}=await openSettings(page),reads:string[]=[];
  await page.route('**/api/account-auth?*',route=>{const providerId=new URL(route.request().url()).searchParams.get('providerId')!;reads.push(providerId);return route.fulfill({json:{providerId,accountId:null,state:'unknown',identity:unavailableIdentity(),lastCheckedAt:null,localSignout:false,message:'Synthetic selected-provider status.'}});});
  for(const provider of [{id:'gemini-cli',query:'Gemini'},{id:'cursor-sdk',query:'Cursor'},{id:'gemini-cli',query:'Gemini'}]){
    await search.fill(provider.query);await dialog.getByRole('button',{name:new RegExp('^'+provider.query)}).click();
    const target=dialog.locator(`[data-setting-id="provider-${provider.id}"]`);await expect(target).toBeVisible();
    await expect(target.locator('.connection-account-auth')).toHaveAttribute('data-state','unknown');await expect(target.locator('.connection-auth-summary strong')).toHaveText('Status unknown');await expect(dialog.locator('.connection-row')).toHaveCount(1);
    await expect(dialog.getByRole('radiogroup',{name:'Subscription providers'}).getByRole('radio',{name:provider.query,exact:true})).toBeChecked();
    await expect.poll(()=>target.evaluate(node=>node===document.activeElement||node.contains(document.activeElement))).toBe(true);
  }
  expect(reads).toEqual(['gemini-cli','cursor-sdk','gemini-cli']);
});

for(const provider of [{query:'OpenCode runtime',id:'opencode',name:/^OpenCode runtime/},{query:'Meta / Muse',id:'meta',name:/^Meta \/ Muse/}])test(`unavailable-provider search keeps keyboard focus on an enabled target (${provider.id})`,async({page})=>{
  const {dialog,search}=await openSettings(page);await search.fill(provider.query);await dialog.getByRole('button',{name:provider.name}).click();
  const target=dialog.locator(`[data-setting-id="provider-${provider.id}"]`);await expect(target).toBeVisible();
  await expect(target.locator('summary')).toBeFocused();
});

test('provider radio group supports roving keyboard selection (#2743 T01/T03)',async({page})=>{
  const {dialog,nav}=await openSettings(page);
  await nav.getByRole('tab',{name:'Models & Accounts',exact:true}).click();
  const group=dialog.getByRole('radiogroup',{name:'Subscription providers',exact:true}),radios=group.getByRole('radio');
  await expect(radios).toHaveCount(12);
  await expect(radios.first()).toHaveAttribute('aria-checked','true');
  await expect(radios.first()).toHaveAttribute('tabindex','0');
  await expect(radios.nth(1)).toHaveAttribute('tabindex','-1');
  await radios.first().focus();await page.keyboard.press('ArrowRight');
  await expect(radios.nth(1)).toHaveAttribute('aria-checked','true');
  await expect(radios.nth(1)).toHaveAttribute('tabindex','0');
  await expect(radios.nth(1)).toBeFocused();
  await expect(dialog.locator('[data-provider="openai-codex"]')).toBeVisible();
  await page.keyboard.press('End');
  await expect(radios.last()).toHaveAttribute('aria-checked','true');
  await expect(radios.last()).toBeFocused();
  await expect(dialog.locator('[data-provider="meta"]')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(radios.first()).toHaveAttribute('aria-checked','true');
  await expect(radios.first()).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(radios.last()).toHaveAttribute('aria-checked','true');
  await expect(radios.last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(radios.first()).toHaveAttribute('aria-checked','true');
  await expect(radios.first()).toBeFocused();
  await expect(dialog.locator('[data-provider="openai"]')).toBeVisible();
});

test('runtime search reveals one environment controls target and keeps focus in its section',async({page})=>{
  const {dialog,search}=await openSettings(page);await search.fill('environment variables');await dialog.getByRole('button',{name:/^Local runtime & environments/}).click();
  await expect(dialog.locator('[data-setting-id="harness-runtime"]')).toHaveCount(1);
  const target=dialog.locator('[data-setting-id="harness-runtime"]');await expect(target.locator('.environment-settings')).toBeVisible();
  await expect.poll(()=>target.evaluate(node=>node===document.activeElement||node.contains(document.activeElement))).toBe(true);
});

test('nested settings search reaches collapsed disclosures and labeled controls',async({page})=>{
  const {dialog,search,nav}=await openSettings(page);
  for(const [query,name] of [['save rules','Save rules'],['runtime','Runtime and setup details'],['variable','Variable name'],['automatic learning reviews','Automatic learning reviews'],['blue accent','blue accent'],['environment variables and advanced runtime settings','Environment variables and advanced runtime settings']] as const){
    await search.fill(query);
    await expect(dialog.getByRole('button',{name:new RegExp('^'+name)})).toBeVisible();
  }
  await search.fill('terminal');
  await dialog.getByRole('button',{name:/^Connect from a terminal/}).click();
  await expect(search).toHaveValue('');
  await expect(nav.getByRole('tab',{name:'Models & Accounts',exact:true})).toHaveAttribute('aria-selected','true');
  const target=dialog.locator('[data-setting-id="connect-from-terminal"]');
  await expect(target).toHaveCount(1);
  await expect(target).toHaveJSProperty('open',true);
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
  await nav.getByRole('tab', { name: 'Notifications & Usage', exact: true }).click();
  await expect(dialog.getByText('Desktop notifications and sounds only work in the Windows app.')).toHaveCount(1);
  await expect(dialog.getByText('These delivery preferences apply only in the Windows app. Inbox history remains available here.', { exact: true })).toHaveCount(1);
  await expect(dialog.getByRole('combobox', { name: 'Task notifications', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('switch', { name: 'In-app notifications', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('switch', { name: 'In-app notifications', exact: true })).toHaveAttribute('aria-checked', 'false');
  await expect(dialog.getByRole('slider', { name: 'Notification volume', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Preview sound', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('combobox', { name: 'Notification preview privacy', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('combobox', { name: 'Notification preview privacy', exact: true })).toContainText('Private · no content');
  await expect(dialog.getByRole('switch', { name: 'Quiet hours', exact: true })).toBeDisabled();
  await expect(dialog.locator('[aria-label="Quiet hours start"]')).toBeDisabled();
  await expect(dialog.locator('[aria-label="Quiet hours start"]')).toHaveValue('23:00');
  await expect(dialog.locator('[aria-label="Quiet hours end"]')).toBeDisabled();
  await expect(dialog.locator('[aria-label="Quiet hours end"]')).toHaveValue('07:00');
  expect(await page.evaluate(() => (window as unknown as { __notifRequests: number }).__notifRequests)).toBe(0);
  expect(commands.filter(command => command.type === 'settings.update')).toHaveLength(0);
});

test('dropdown popovers anchor to their trigger inside the settings dialog with default motion', async ({ page }) => {
  const { dialog, commands } = await openSettings(page);
  // Let the entrance animation finish; a forwards-filled transform used to keep the dialog
  // as the containing block for the fixed popover, shifting it and clipping it at the dialog edge.
  await page.evaluate(() => Promise.all(document.getAnimations().filter(animation => animation.playState === 'running' ).map(animation => animation.finished.catch(() => {}))));
  const trigger = dialog.getByRole('combobox', { name: 'Time format', exact: true });
  await trigger.click();
  const list = dialog.getByRole('listbox', { name: 'Time format', exact: true });
  await expect(list).toBeVisible();
  await expect.poll(async () => {
    const anchor = await trigger.boundingBox(), popup = await list.boundingBox();
    return Math.abs(popup!.x + popup!.width - (anchor!.x + anchor!.width)) <= 2 && Math.abs(popup!.y - (anchor!.y + anchor!.height + 8)) <= 2;
  }, { timeout: 3000 }).toBe(true);
  const popup = await list.boundingBox();
  const viewport = page.viewportSize()!;
  expect(popup!.x).toBeGreaterThanOrEqual(0);
  expect(popup!.x + popup!.width).toBeLessThanOrEqual(viewport.width);
  expect(popup!.y + popup!.height).toBeLessThanOrEqual(viewport.height);
  expect(await list.evaluate(node => (node as HTMLElement).offsetParent)).toBeNull();
  await list.getByRole('option', { name: '24 hour', exact: true }).click();
  await expect(trigger).toContainText('24 hour');
  await expect.poll(() => commands.filter(command => command.type === 'settings.update').at(-1)?.payload.preferences).toMatchObject({ timeFormat: '24h' });
});

test('a dropdown opened during the dialog entrance re-anchors when the entrance ends', async ({ page }) => {
  const { dialog } = await openSettings(page);
  const trigger = dialog.getByRole('combobox', { name: 'Time format', exact: true });
  await trigger.click();
  const list = dialog.getByRole('listbox', { name: 'Time format', exact: true });
  await expect(list).toBeVisible();
  await expect.poll(async () => {
    const anchor = await trigger.boundingBox(), popup = await list.boundingBox();
    return Math.abs(popup!.x + popup!.width - (anchor!.x + anchor!.width)) <= 2 && Math.abs(popup!.y - (anchor!.y + anchor!.height + 8)) <= 2;
  }, { timeout: 3000 }).toBe(true);
  await list.getByRole('option', { name: '12 hour', exact: true }).click();
  await expect(trigger).toContainText('12 hour');
});

test('preferences and supported environment actions remain usable after search reset', async ({ page }) => {
  const { dialog, nav, search, publish, commands } = await openSettings(page);
  await search.fill('chat width');
  await dialog.getByRole('button', { name: /^Chat width/ }).click();
  await dialog.getByRole('combobox', { name: 'Chat width', exact: true }).click();
  await dialog.getByRole('option', { name: 'Full available width', exact: true }).click();
  await dialog.getByRole('button', {name:'Apply',exact:true}).click();
  await expect.poll(() => commands.filter(command => command.type === 'settings.update').map(command => command.payload.preferences)).toContainEqual(expect.objectContaining({ chatWidth: 'full' }));
  await expect(dialog.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Chat width', exact: true })).toContainText('Full available width');
  await nav.getByRole('tab', { name: 'Models & Accounts', exact: true }).click();
  await dialog.getByText('Environment variables and advanced runtime settings',{exact:true}).click();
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
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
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
    const projects = nav.getByRole('tab', { name: 'Projects & Working Copies', exact: true }), sourceControl = nav.getByRole('tab', { name: 'Source Control & Reviews', exact: true });
    await projects.click();
    const restingBackground = await sourceControl.evaluate(node => getComputedStyle(node).backgroundColor);
    await sourceControl.hover();
    await expect.poll(() => sourceControl.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(restingBackground);
    await dialog.screenshot({ path: info.outputPath('navigation.png') });
    const selected = await projects.boundingBox(), hovered = await sourceControl.boundingBox();
    expect(hovered!.y - selected!.y - selected!.height).toBeGreaterThanOrEqual(4 * zoom - 0.1);
    await expect(nav.locator('[aria-current]')).toHaveCount(1);
    await expect(projects).toHaveAttribute('aria-current', 'page');
    await expect(sourceControl).not.toHaveAttribute('aria-current');
    const selectedStyle = await projects.evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.color, style.fontWeight]; });
    await expect.poll(() => sourceControl.evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.color, style.fontWeight]; })).not.toEqual(selectedStyle);
    await search.focus();
    await page.keyboard.press('Tab');
    await expect(projects).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(nav.locator(':focus')).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(projects).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(sourceControl).toBeFocused();
    await expect(sourceControl).toHaveAttribute('aria-current', 'page');
    await expect(projects).not.toHaveAttribute('aria-current');
    await expect(dialog.getByRole('tabpanel', { name: 'Source Control & Reviews', exact: true })).toBeVisible();
    const focus = await sourceControl.evaluate(node => { const style = getComputedStyle(node); return { visible: node.matches(':focus-visible'), width: style.outlineWidth, offset: style.outlineOffset, style: style.outlineStyle, pixelRatio: devicePixelRatio }; });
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
    await nav.getByRole('tab', { name: 'Skills & Integrations', exact: true }).evaluate((node, label) => { node.textContent = label; }, localizedLabel);
    const longLabel = nav.getByRole('tab', { name: localizedLabel, exact: true });
    await longLabel.scrollIntoViewIfNeeded();
    expect(await longLabel.evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); const text = range.getBoundingClientRect(), rect = node.getBoundingClientRect(); return text.right <= rect.right && text.bottom <= rect.bottom && node.scrollWidth <= node.clientWidth; })).toBe(true);
    await dialog.screenshot({ path: info.outputPath('long-label.png') });
    await page.setViewportSize({width:1440,height:520});
    for(const label of ['Composer font','Code font','Chat width']){
      await search.fill(label);await dialog.getByRole('button',{name:new RegExp('^'+label)}).click();
      const field=dialog.getByRole('combobox',{name:label,exact:true});await expect(field).toBeFocused();
      const bounds=await field.boundingBox(),content=await dialog.locator('.settings-content').boundingBox(),frame=await dialog.boundingBox(),title=await dialog.getByRole('heading',{name:'Settings',exact:true}).boundingBox();
      expect(bounds!.y).toBeGreaterThanOrEqual(content!.y);expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(content!.y+content!.height);expect(title!.y).toBeGreaterThanOrEqual(frame!.y);
    }
  });
}

test('appearance preview, cancel, failed apply and retry preserve accepted preferences', async ({ page }) => {
  const { dialog, nav, snapshot, commands } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Appearance', exact: true }).click();
  await dialog.getByRole('combobox', {name:'Density',exact:true}).click();
  await dialog.getByRole('option', {name:'Touch · 44 px',exact:true}).click();
  await dialog.getByRole('spinbutton', {name:'Chat size',exact:true}).fill('18');
  await dialog.getByRole('combobox', {name:'Chat width',exact:true}).click();
  await dialog.getByRole('option', {name:'Full available width',exact:true}).click();
  await dialog.getByRole('combobox', {name:'Motion',exact:true}).click();
  await dialog.getByRole('option', {name:'Off',exact:true}).click();
  await dialog.getByRole('button', {name:'Preview',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-density','touch');
  await expect(page.locator('.app-shell:not(.embedded-thread-app)')).toHaveAttribute('data-chat-width','full');
  await expect(page.locator('html')).toHaveAttribute('data-motion','off');
  expect(await page.locator('html').evaluate(node => node.style.getPropertyValue('--chat-font-size'))).toBe('18px');
  expect(commands.filter(command => command.type === 'settings.update')).toEqual([]);
  await dialog.getByRole('button', {name:'Cancel',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-density','comfortable');
  await expect(page.locator('.app-shell:not(.embedded-thread-app)')).toHaveAttribute('data-chat-width','wide');
  await dialog.getByRole('spinbutton', {name:'Chat size',exact:true}).fill('19');
  await page.route('**/api/commands', route => route.request().postDataJSON().type === 'settings.update' ? route.fulfill({status:503,json:{error:{message:'Synthetic save failure'}}}) : route.fallback());
  await dialog.getByRole('button', {name:'Apply',exact:true}).click();
  await expect(dialog.getByText('Appearance could not be saved. Your changes are ready to retry.',{exact:true})).toBeVisible();
  await expect(dialog.getByRole('spinbutton',{name:'Chat size',exact:true})).toHaveValue('19');
  expect(getPreferences(snapshot.settings).chatFontSize).toBe(14);
  await page.unroute('**/api/commands');
  await page.route('**/api/commands', async route => {
    const command=route.request().postDataJSON() as HostCommand; commands.push(command);
    if(command.type==='settings.update') snapshot.settings.preferences={...getPreferences(snapshot.settings),...command.payload.preferences as Partial<UiPreferences>};
    snapshot.seq++; await route.fulfill({json:{commandId:command.id,seq:snapshot.seq,result:{}}});
  });
  await dialog.getByRole('button',{name:'Apply',exact:true}).click();
  await expect.poll(()=>getPreferences(snapshot.settings).chatFontSize).toBe(19);
  await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-density','comfortable');
  expect(await page.locator('html').evaluate(node=>node.style.getPropertyValue('--chat-font-size'))).toBe('19px');
});

test('a pending post-save refresh does not hold closing or reopening Settings', async ({ page }) => {
  const { dialog, nav, commands, snapshot } = await openSettings(page);
  await nav.getByRole('tab', { name: 'Appearance', exact: true }).click();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/snapshot', async route => { await gate; await route.fallback(); });
  await dialog.getByRole('spinbutton', { name: 'Chat size', exact: true }).fill('19');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(() => commands.filter(command => command.type === 'settings.update').length).toBe(1);
  await expect.poll(() => getPreferences(snapshot.settings).chatFontSize).toBe(19);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button',{name:'App controls',exact:true}).click();await page.getByRole('menuitem',{name:'Settings',exact:true}).click();
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
  release();
  await nav.getByRole('tab', { name: 'Appearance', exact: true }).click();
  await expect(dialog.getByRole('spinbutton', { name: 'Chat size', exact: true })).toHaveValue('19');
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
  await dialog.getByRole('spinbutton', { name: 'Chat size', exact: true }).fill('19');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(() => reads).toBeGreaterThan(1);
  await expect.poll(() => page.locator('html').evaluate(node => node.style.getPropertyValue('--chat-font-size'))).toBe('19px');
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

test('manual-browser start page persists and the injected adapter opens the accepted value',async({page})=>{
  const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Synthetic browser preference fixture'}}}});
  await serveTaskFixture(page,snapshot);
  await page.addInitScript(value=>Object.assign(window,{settingsFixture:value,openedUrls:[]}),snapshot);
  await page.route('**/api/commands',async route=>{
    const command=route.request().postDataJSON() as HostCommand;
    if(command.type==='settings.update') snapshot.settings.preferences={...getPreferences(snapshot.settings),...command.payload.preferences as Partial<UiPreferences>};
    snapshot.seq++;await route.fulfill({json:{commandId:command.id,seq:snapshot.seq,result:{}}});
  });
  const fixture='/@fs/'+resolve('tests/e2e/settings-manual-browser-fixture.tsx').replaceAll('\\','/');
  await page.route(url=>url.pathname==='/settings-manual-fixture',route=>route.fulfill({contentType:'text/html',body:`<html data-theme="dark"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${encodeURI(fixture)}');</script></body></html>`}));
  await page.goto('/settings-manual-fixture');
  const dialog=page.getByRole('dialog',{name:'Settings',exact:true});
  await dialog.getByRole('textbox',{name:'Browser start page',exact:true}).fill('https://example.com/review');
  await dialog.getByRole('button',{name:'Save start page',exact:true}).click();
  await expect.poll(()=>getPreferences(snapshot.settings).browserStartUrl).toBe('https://example.com/review');
  await dialog.getByRole('textbox',{name:'Browser start page',exact:true}).fill('https://example.com/unsaved');
  await dialog.getByRole('button',{name:'Open browser',exact:true}).click();
  expect(await page.evaluate(()=>(window as unknown as {openedUrls:string[]}).openedUrls)).toEqual(['https://example.com/review']);
  await expect(dialog).toHaveCount(0);
});

for (const [theme, width] of [['dark', 1440], ['light', 1440], ['dark', 390], ['light', 390]] as const) test(`all Settings sections remain clear and reachable ${theme} ${width}`, async ({page}, info) => {
  await page.setViewportSize({width, height: 900}); await page.emulateMedia({reducedMotion: 'reduce'});
  const host = await openSettings(page, theme), picker = host.dialog.getByRole('combobox', {name: 'Settings section', exact: true});
  const sections = ['General', 'Appearance', 'Chat & Composer', 'Models & Accounts', 'Projects & Working Copies', 'Source Control & Reviews', 'Skills & Integrations', 'Notifications & Usage', 'Keyboard Shortcuts', 'Data & Recovery', 'About & Licenses'];
  if (width < 700) await expect(picker).toBeVisible(); else await expect(host.nav).toBeVisible();
  for (const [index, label] of sections.entries()) {
    if (width < 700) { await picker.click(); await host.dialog.getByRole('option', {name: label, exact: true}).click(); }
    else await host.nav.getByRole('tab', {name: label, exact: true}).click();
    await expect(host.dialog.getByRole('heading', {level: 1})).toHaveText(label);
    if (width >= 700 && label === 'General') {
      expect((await host.dialog.boundingBox())!.width).toBeLessThanOrEqual(960);
      expect((await host.nav.getByRole('tab',{name:'General',exact:true}).boundingBox())!.height).toBeLessThanOrEqual(36);
      expect((await host.dialog.locator('.settings-row').first().boundingBox())!.height).toBeLessThanOrEqual(66);
    }
    const tones = await host.dialog.evaluate((node, narrow) => {
      const label = node.querySelector(narrow ? '.settings-section-select .ui-select-trigger>span' : '.settings-navigation [aria-current="page"] span')!;
      const style = getComputedStyle(label), parent = getComputedStyle(label.parentElement!), probe=document.createElement('span');
      probe.style.color=getComputedStyle(node).getPropertyValue('--text').trim();node.append(probe);const neutral=getComputedStyle(probe).color;probe.remove();
      return {label:style.color,parent:parent.color,background:style.backgroundColor,heading:getComputedStyle(node.querySelector('h1')!).color,neutral};
    }, width < 700);
    expect(tones.background).toBe('rgba(0, 0, 0, 0)');expect(tones.label).toBe(tones.parent);expect(tones.heading).toBe(tones.neutral);
    expect(await host.dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    if (process.env.HARNESS_CAPTURE_UI === '1' && ((theme === 'dark' && width === 1440) || label === 'Models & Accounts' || (label === 'Appearance' && width === 390 && theme === 'light') || (label === 'General' && width === 1440 && theme === 'light'))) await host.dialog.screenshot({path: info.outputPath(`settings-${theme}-${width}-${index}.png`)});
  }
  expect(host.commands.filter(command => command.type === 'settings.update' || command.type.startsWith('account.') || command.type === 'message.send')).toEqual([]);
  await page.keyboard.press('Escape'); await expect(host.dialog).toHaveCount(0); await expect(host.composer).toHaveValue('Retain this conversation draft');
});


for (const theme of ['dark','light'] as const) test(`keyboard focus keeps section frames neutral and composer glass accent-free in ${theme}`,async({page})=>{
  const host=await openSettings(page,theme);
  host.snapshot.settings.preferences={...getPreferences(host.snapshot.settings),customAccent:'#c026d3'};await host.publish();
  await expect.poll(()=>page.locator('html').evaluate(node=>node.style.getPropertyValue('--project-accent-ink'))).toBe('#c026d3');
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
  expect(composer.border).not.toBe('rgb(192, 38, 211)');expect(composer.shadow).not.toContain('192, 38, 211');await expect(host.composer).toHaveValue('Retain this conversation draft');
  await host.composer.blur();const box=page.locator('form.composer:visible');await box.dispatchEvent('dragover');await expect(box).toHaveClass(/dragging/);
  const readDrag=()=>box.evaluate(node=>{const probe=document.createElement('span');probe.style.borderColor='var(--composer-focus-border)';node.append(probe);const neutral=getComputedStyle(probe).borderColor;probe.remove();return{neutral,paint:getComputedStyle(node).borderColor};});
  await expect.poll(async()=>{const drag=await readDrag();return drag.paint===drag.neutral;},{timeout:1000}).toBe(true);
  const drag=await readDrag();expect(drag.paint).not.toBe('rgb(192, 38, 211)');
  const readDrop=()=>box.evaluate(node=>{const probe=document.createElement('span');probe.style.background='var(--hover)';node.append(probe);const neutral=getComputedStyle(probe).backgroundColor;probe.remove();return{neutral,paint:getComputedStyle(node).backgroundColor};});
  await expect.poll(async()=>{const drop=await readDrop();return drop.paint===drop.neutral;},{timeout:1000}).toBe(true);
  await box.dispatchEvent('dragleave');await expect(box).not.toHaveClass(/dragging/);await expect(host.composer).toHaveValue('Retain this conversation draft');
});


test('grant removal confirmation traps Tab focus inside the strip until resolved (#2744)',async({page})=>{
  page.on('console',message=>{if(message.text().includes('trap-debug'))console.log('BROWSER:',message.text());});
  const host=await openSettings(page,'dark',snapshot=>{
    snapshot.resources=[{id:'grant-1',threadId:'task-thread',kind:'file',path:'/fixture/agreement.pdf',label:'agreement.pdf',writable:false,createdAt:'2026-10-29T23:00:00.000Z'}];
  });
  await host.nav.getByRole('tab',{name:'Projects & Working Copies',exact:true}).click();
  const trigger=host.dialog.getByRole('button',{name:'agreement.pdf options',exact:true});
  await expect(trigger).toBeVisible();
  await trigger.click();
  await host.dialog.locator('.ui-control-option',{hasText:'Remove grant'}).click();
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
  test('advanced runtime disclosure keeps a full touch target on wide layouts',async({page})=>{
    await page.setViewportSize({width:1440,height:1000});const host=await openSettings(page);
    await host.nav.getByRole('tab',{name:'Models & Accounts',exact:true}).tap();
    const summary=host.dialog.locator('.settings-runtime-details>summary');await expect(summary).toBeVisible();
    expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);await summary.tap();
    await expect(host.dialog.getByText('No variables configured.',{exact:true})).toBeVisible();
  });
});
