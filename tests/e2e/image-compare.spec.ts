import { test, expect, type Page } from '@playwright/test';
import { deflateSync, crc32 } from 'node:zlib';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';

function png(width: number, height: number, rgb: [number, number, number]) {
  const chunk = (type: string, bytes: Buffer) => { const name = Buffer.from(type), length = Buffer.alloc(4), crc = Buffer.alloc(4); length.writeUInt32BE(bytes.length); crc.writeUInt32BE(crc32(Buffer.concat([name, bytes]))); return Buffer.concat([length, name, bytes, crc]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) rows[y * (width * 3 + 1) + 1 + x * 3 + c] = rgb[c];
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const bootstraps = new WeakMap<Page, Promise<void>>();
async function fixture(page: Page, differentSizes = false, workbench = false) {
  bootstraps.set(page, page.waitForResponse('**/api/snapshot').then(() => {}));
  const snapshot = taskFixture({ root: 'compare', elements: { compare: { type: 'ImageCompare', props: { beforeResourceId: 'before', afterResourceId: 'after', stateKey: 'comparison', title: 'Front elevation' } } } });
  if (workbench) {
    const elements = snapshot.artifacts[0].spec!.elements;
    elements.compare.props.presentation = 'export-workbench';
    elements.compare.children = ['parameters', 'annotation'];
    elements.parameters = { type: 'ParameterControls', props: { dataBinding: 'parameters', stateKey: 'export', actionId: 'ask' } };
    elements.annotation = { type: 'ImageAnnotator', props: { resourceId: 'after', alt: 'Revised elevation', stateKey: 'pins', actionId: 'feedback', actionLabel: 'Send image feedback' } };
    snapshot.artifacts[0].bindings.parameters = { mode: 'live', id: 'parameters' };
    snapshot.data.push({ id: 'parameters', threadId: 'task-thread', revision: 1, value: { controls: [{ id: 'width', label: 'Width', type: 'number', value: 1600, min: 320, max: 3840 }] }, provenance: 'Synthetic image parameters', createdAt: '2026-10-30' });
  }
  snapshot.resources = ['before', 'after', 'replacement'].map(id => ({ id, threadId: 'task-thread', kind: 'file' as const, path: `C:/fixture/${id}.png`, label: `${id}.png`, writable: false, createdAt: '2026-10-30' }));
  const host = await serveTaskFixture(page, snapshot); let denied = false, delayed: Promise<void> | undefined, release = () => {}, requests = 0;
  await page.route('**/api/resources/**/content', async route => {
    requests++; const id = new URL(route.request().url()).pathname.split('/')[3];
    if (id === 'replacement') { await delayed; if (denied) return route.fulfill({ status: 403 }); }
    return route.fulfill({ contentType: 'image/png', body: png(id === 'after' && differentSizes ? 160 : 320, 200, id === 'before' ? [30, 80, 140] : [195, 115, 45]) });
  });
  return { ...host, requests: () => requests, deny() { denied = true; }, allow() { denied = false; }, hold() { delayed = new Promise<void>(resolve => { release = resolve; }); }, release() { release(); } };
}
const ready = async (page: Page) => { await bootstraps.get(page); await expect(page.locator('html')).toHaveAttribute('data-motion', /^(system|reduced|off)$/); await expect(page.getByRole('slider', { name: 'Comparison position', exact: true })).toBeEnabled(); };

test('export workbench retains its pixels and proposal while pinning feedback to the after image', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const host = await fixture(page, true, true);
  await page.goto('/');
  await ready(page);
  const stage = page.locator('.image-compare-stage');
  const after = await page.getByRole('img', { name: 'After', exact: true }).elementHandle();
  const previousStage = await stage.elementHandle();
  const requests = host.requests();
  await page.getByRole('spinbutton', { name: 'Width' }).fill('1920');
  await page.getByRole('button', { name: 'Image feedback', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: 'Width' })).toHaveCount(0);
  const target = page.getByRole('button', { name: 'Add pin to image', exact: true });
  await expect(target).toBeEnabled();
  const bounds = (await target.boundingBox())!;
  expect(bounds.width / bounds.height).toBeCloseTo(.8, 2);
  await target.click({ position: { x: bounds.width / 4, y: bounds.height * .75 } });
  await page.getByRole('textbox', { name: 'Pin feedback' }).fill('Inspect the elevation detail.');
  await page.getByRole('button', { name: 'Send image feedback', exact: true }).click();
  const actions = () => host.commands.find(command => command.type === 'action.submit')?.payload.payload as { resourceId: string; annotations: Array<{ x: number; y: number; text: string }> } | undefined;
  await expect.poll(() => actions()?.resourceId).toBe('after');
  expect(actions()?.annotations[0]).toMatchObject({ text: 'Inspect the elevation detail.' });
  expect(actions()?.annotations[0].x).toBeCloseTo(.25, 1);
  expect(actions()?.annotations[0].y).toBeCloseTo(.75, 1);
  expect(await stage.evaluate((node, prior) => node === prior, previousStage)).toBe(true);
  expect(await page.getByRole('img', { name: 'After', exact: true }).evaluate((node, prior) => node === prior, after)).toBe(true);
  expect(host.requests()).toBe(requests);
  await page.getByRole('button', { name: 'Compare supplied images', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: 'Width' })).toHaveValue('1920');
  await expect(page.getByRole('textbox', { name: 'Pin feedback' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Image feedback', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Pin feedback' })).toHaveValue('Inspect the elevation detail.');
  host.snapshot.settings.preferences = { motion: 'off' };
  await host.publish();
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'off');
  const pin = page.getByRole('button', { name: 'Pin 1', exact: true });
  await page.getByRole('button', { name: 'Add pin', exact: true }).click();
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await pin.scrollIntoViewIfNeeded();
  const beforePress = (await pin.boundingBox())!;
  const pressX = beforePress.x + beforePress.width / 2, pressY = beforePress.y + beforePress.height / 2;
  await page.mouse.move(pressX, pressY);
  await page.mouse.down();
  try {
    const pressed = (await pin.boundingBox())!;
    expect(pressed.x + pressed.width / 2).toBeCloseTo(pressX, 1);
    expect(pressed.y + pressed.height / 2).toBeCloseTo(pressY, 1);
  } finally {
    await page.mouse.up();
  }
});

test('desktop export workbench fits side-by-side evidence and keeps the overlay position', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const host = await fixture(page, false, true);
  await page.goto('/');
  await ready(page);
  const stage = page.locator('.image-compare-stage');
  const slider = page.getByRole('slider', { name: 'Comparison position', exact: true });
  const settings = page.getByRole('region', { name: 'Export settings', exact: true });
  const overlayBox = (await stage.boundingBox())!;
  const workbenchBox = (await page.locator('.image-workbench-layout').boundingBox())!;
  const settingsPanel = await settings.elementHandle();
  const requests = host.requests();
  const originalImage = await stage.getByRole('img', { name: 'Before', exact: true }).elementHandle();
  await slider.press('End');

  const split = page.getByRole('button', { name: 'Side by side', exact: true });
  await split.evaluate(button => {
    const card = button.closest('.artifact')!;
    const preview = card.querySelector<HTMLElement>('.image-compare-stage')!;
    const heights = [card.getBoundingClientRect().height];
    const transitionHeights = new Promise<number[]>(resolve => {
      button.addEventListener('click', () => {
        const start = performance.now();
        const sample = () => {
          heights.push(card.getBoundingClientRect().height);
          if (preview.style.getPropertyValue('--image-compare-split-progress') === '1' || performance.now() - start > 2000) resolve(heights);
          else requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }, { once: true });
    });
    Object.assign(window, { transitionHeights });
  });
  await split.press('Enter');
  await expect(split).toBeFocused();
  await expect(slider).toBeHidden();
  await expect.poll(async () => (await stage.boundingBox())!.width).toBeCloseTo(workbenchBox.width, 1);
  const splitBox = (await stage.boundingBox())!;
  expect(splitBox).toMatchObject({ x: overlayBox.x, y: overlayBox.y });
  expect(splitBox.height).toBeCloseTo(splitBox.width / 3.2, 1);
  const heights = await page.evaluate(() => (window as unknown as { transitionHeights: Promise<number[]> }).transitionHeights);
  expect(heights.length).toBeGreaterThan(2);
  expect(Math.max(...heights)).toBeLessThanOrEqual(Math.max(heights[0]!, heights.at(-1)!) + 1);
  expect((await settings.boundingBox())!.y).toBeGreaterThanOrEqual(splitBox.y + splitBox.height);
  expect(await settings.evaluate((node, prior) => node === prior, settingsPanel)).toBe(true);
  expect(await stage.getByRole('img', { name: 'Before', exact: true }).evaluate((node, prior) => node === prior, originalImage)).toBe(true);
  expect(host.requests()).toBe(requests);

  await page.getByRole('button', { name: 'Image feedback', exact: true }).click();
  await expect.poll(async () => (await stage.boundingBox())!.height).toBeCloseTo(overlayBox.height, 1);
  await page.getByRole('button', { name: 'Compare supplied images', exact: true }).click();
  await expect(split).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await stage.boundingBox())!.height).toBeCloseTo(splitBox.height, 1);

  await page.getByRole('button', { name: 'Overlay', exact: true }).press('Enter');
  await expect(slider).toHaveValue('100');
  await expect.poll(async () => (await stage.boundingBox())!.height).toBeCloseTo(overlayBox.height, 1);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await split.press('Enter');
  expect(await stage.evaluate((node: HTMLElement) => node.style.getPropertyValue('--image-compare-split-progress'))).toBe('1');
  expect(await stage.boundingBox()).toEqual(splitBox);
});
test('another pointer losing capture cannot end the active comparison drag', async ({ page }) => {
  await fixture(page); await page.goto('/'); await ready(page);
  const stage = page.locator('.image-compare-stage'), slider = page.getByRole('slider', { name: 'Comparison position', exact: true }), bounds = (await stage.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width * .3, bounds.y + bounds.height * .5); await page.mouse.down();
  await stage.dispatchEvent('pointerdown', { pointerId: 77, pointerType: 'touch', isPrimary: true, button: 0, bubbles: true });
  await stage.dispatchEvent('lostpointercapture', { pointerId: 77, pointerType: 'touch', bubbles: true });
  await page.mouse.move(bounds.x + bounds.width * .72, bounds.y + bounds.height * .5); await page.mouse.up();
  await expect(slider).toHaveValue('72');
});
test('comparison follows the pointer immediately and keeps keyboard and saved view state through reload', async ({ page }) => {
  const host = await fixture(page); await page.goto('/'); await ready(page);
  const slider = page.getByRole('slider', { name: 'Comparison position', exact: true }); await slider.focus(); await slider.press('End'); await expect(slider).toHaveValue('100'); await slider.press('Home'); await expect(slider).toHaveValue('0'); await slider.press('ArrowRight'); await expect(slider).toHaveValue('1');
  const stage = page.locator('.image-compare-stage'), bounds = (await stage.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width * .3, bounds.y + bounds.height * .5); await page.mouse.down(); await page.mouse.move(bounds.x + bounds.width * .72, bounds.y + bounds.height * .5, { steps: 3 }); await page.mouse.up();
  await expect.poll(() => host.snapshot.userStates[0].values.comparison).toMatchObject({ percent: 72, mode: 'overlay' });
  expect(await stage.evaluate(node => node.querySelector('.image-compare-before')!.getAnimations().length)).toBe(0);
  await page.getByRole('button', { name: 'Side by side', exact: true }).click(); await expect.poll(() => host.snapshot.userStates[0].values.comparison).toMatchObject({ percent: 72, mode: 'split' });
  await page.reload(); await expect(page.getByRole('button', { name: 'Side by side', exact: true })).toHaveAttribute('aria-pressed', 'true'); await page.getByRole('button', { name: 'Overlay', exact: true }).click(); await expect(slider).toHaveValue('72');
});
test('mode changes keep the same loaded images and do not distort different source aspect ratios', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  const host = await fixture(page, true); await page.goto('/'); await ready(page); const before = await page.getByRole('img', { name: 'Before', exact: true }).elementHandle(); const after = await page.getByRole('img', { name: 'After', exact: true }).elementHandle(), requests = host.requests();
  await page.locator('.image-compare').screenshot({ path: testInfo.outputPath('image-compare-light-overlay.png') });
  await page.getByRole('button', { name: 'Side by side', exact: true }).click();
  await page.evaluate(() => Promise.all(document.getAnimations().filter(animation => animation.playState === 'running' ).map(animation => animation.finished.catch(() => {}))));
  expect(await page.getByRole('img', { name: 'Before', exact: true }).evaluate((node, prior) => node === prior, before)).toBe(true); expect(await page.getByRole('img', { name: 'After', exact: true }).evaluate((node, prior) => node === prior, after)).toBe(true); expect(host.requests()).toBe(requests);
  for (const image of await page.locator('.image-compare img').all()) expect(await image.evaluate(node => getComputedStyle(node).objectFit)).toBe('contain');
  await expect(page.getByText('Different image sizes', { exact: true })).toBeVisible();
  host.snapshot.settings.theme = 'dark'; await host.publish(); await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.getByRole('img', { name: 'Before', exact: true }).evaluate((node, prior) => node === prior, before)).toBe(true); expect(host.requests()).toBe(requests);
  await page.locator('.image-compare').screenshot({ path: testInfo.outputPath('image-compare-dark-split.png') });
});
test('changing either source clears prior pixels while loading and a denied replacement stays cleared until retry', async ({ page }) => {
  const host = await fixture(page); await page.goto('/'); await ready(page); host.hold(); host.deny(); host.snapshot.artifacts[0].spec!.elements.compare.props.afterResourceId = 'replacement'; host.snapshot.artifacts[0].revision++; await host.publish();
  await expect(page.locator('.image-compare').getByRole('status')).toContainText('Loading images'); await expect(page.locator('.image-compare-stage')).toHaveAttribute('data-ready', 'false'); await expect(page.getByRole('slider', { name: 'Comparison position', exact: true })).toBeDisabled();
  host.release(); await expect(page.locator('.image-compare').getByRole('status')).toContainText('After image could not be loaded'); await expect(page.locator('.image-compare img')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry images', exact: true })).toBeVisible();
  host.allow(); await page.getByRole('button', { name: 'Retry images', exact: true }).click(); await ready(page); await expect(page.getByRole('img', { name: 'After', exact: true })).toHaveAttribute('src', '/api/resources/replacement/content');
});
test('narrow and reduced-motion comparison remains keyboard operable without travelling mode effects', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.emulateMedia({ reducedMotion: 'reduce' }); await fixture(page); await page.goto('/'); await ready(page);
  const slider = page.getByRole('slider', { name: 'Comparison position', exact: true }); await slider.focus(); await slider.press('ArrowRight'); await expect(slider).toHaveValue('51'); await page.getByRole('button', { name: 'Side by side', exact: true }).click();
  expect(await page.locator('.image-compare-stage').evaluate(node => node.getAnimations({ subtree: true }).filter(animation => animation.effect instanceof KeyframeEffect && animation.effect.getKeyframes().some(frame => frame.transform && frame.transform !== 'none')).length)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('.image-compare').screenshot({ path: testInfo.outputPath('image-compare-narrow-split.png') });
});

test('revoking either grant or moving it to another thread clears both images without another content request', async ({ page }) => {
  const host = await fixture(page); await page.goto('/'); await ready(page); const requests = host.requests();
  host.snapshot.resources.find(resource => resource.id === 'after')!.threadId = 'other-thread'; await host.publish();
  await expect(page.getByRole('status').filter({ hasText: 'no longer available to this thread' })).toBeVisible(); await expect(page.locator('.image-compare img')).toHaveCount(0); expect(host.requests()).toBe(requests);
  host.snapshot.resources.find(resource => resource.id === 'after')!.threadId = 'task-thread'; await host.publish(); await ready(page);
  host.snapshot.resources = host.snapshot.resources.filter(resource => resource.id !== 'before'); await host.publish(); await expect(page.getByRole('status').filter({ hasText: 'no longer available to this thread' })).toBeVisible(); await expect(page.locator('.image-compare img')).toHaveCount(0);
});

for(const policy of ['off','reduced'] as const){
 test(`app ${policy} settles active image geometry without replay`,async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});await fixture(page);await page.goto('/');await ready(page);
  await page.getByRole('button',{name:'Side by side',exact:true}).click();
  const values=await page.locator('.image-compare-stage').evaluate(async(node,policy)=>{const stage=node as HTMLElement,before=stage.style.getPropertyValue('--image-compare-width');document.documentElement.dataset.motion=policy;await Promise.resolve();const after=stage.style.getPropertyValue('--image-compare-width');document.documentElement.dataset.motion='system';await Promise.resolve();return {before,after,restored:stage.style.getPropertyValue('--image-compare-width')};},policy);
  expect(values.before).not.toBe('50%');expect(values.after).toBe('50%');expect(values.restored).toBe('50%');
 });
 test(`saved ${policy} reload reaches image geometry immediately`,async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});const host=await fixture(page);await page.goto('/');await ready(page);
  await page.evaluate(async policy=>{await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'saved-motion',type:'settings.update',payload:{preferences:{motion:policy}}})});},policy);
  expect(host.snapshot.settings.preferences?.motion).toBe(policy);await page.reload();await ready(page);await expect(page.locator('html')).toHaveAttribute('data-motion',policy);
  await page.getByRole('button',{name:'Side by side',exact:true}).click();expect(await page.locator('.image-compare-stage').evaluate(node=>(node as HTMLElement).style.getPropertyValue('--image-compare-width'))).toBe('50%');
  const source=await (await page.request.get('/src/SentenceReveal.tsx')).text(),main=await (await page.request.get('/src/main.tsx')).text();
  const reactPath=source.match(/["']([^"']*\/react\.js[^"']*)["']/)![1],domPath=main.match(/["']([^"']*\/react-dom_client\.js[^"']*)["']/)![1];
  const position=await page.evaluate(async({reactPath,domPath})=>{
   const react=await import(reactPath),React=react.default??react,dom=await import(domPath),revealPath='/src/SentenceReveal.tsx',scrollPath='/src/conversation-scroll.ts';
   const {SentenceReveal}=await import(revealPath),{createConversationScroll}=await import(scrollPath);
   const scroll=document.createElement('div'),body=document.createElement('div');scroll.style.cssText='height:100px;overflow:auto';body.style.height='500px';scroll.append(body);document.body.append(scroll);
   const controller=createConversationScroll(scroll);controller.update('saved',{top:0,tail:true});body.style.height='1000px';controller.update('saved',{top:400,tail:true});const followed=scroll.scrollTop;controller.scrollTo(100);controller.jump();const jumped=scroll.scrollTop;controller.dispose();scroll.remove();
   const host=document.createElement('div');host.className='saved-policy-prose';document.body.append(host);const root=(dom.createRoot??dom.default.createRoot)(host),animations:unknown[]=[];const animate=Element.prototype.animate;
   Element.prototype.animate=function(frames,options){if(this.classList.contains('sentence-reveal-veil'))animations.push(frames);return animate.call(this,frames,options);};
   root.render(React.createElement(SentenceReveal,{text:'Fresh prose after a saved preference reload.',animate:true,initialReveal:true},'Fresh prose after a saved preference reload.'));
   Object.assign(window,{savedProseAnimations:animations,unmountSavedProse:()=>{root.unmount();host.remove();Element.prototype.animate=animate;}});return {followed,jumped};
  },{reactPath,domPath});
  expect(position).toEqual({followed:900,jumped:900});await expect(page.locator('.saved-policy-prose')).toHaveText('Fresh prose after a saved preference reload.');
  expect(await page.locator('.saved-policy-prose [data-reveal-start]').count()).toBe(0);expect(await page.evaluate(()=>(window as unknown as {savedProseAnimations:unknown[]}).savedProseAnimations.length)).toBe(0);
  await page.evaluate(()=>(window as unknown as {unmountSavedProse:()=>void}).unmountSavedProse());
 });
}

test('System follows a live OS reduction without replaying image geometry',async({page})=>{
 await page.emulateMedia({reducedMotion:'no-preference'});await fixture(page);await page.goto('/');await ready(page);await page.getByRole('button',{name:'Side by side',exact:true}).click();
 await page.emulateMedia({reducedMotion:'reduce'});await expect.poll(()=>page.locator('.image-compare-stage').evaluate(node=>(node as HTMLElement).style.getPropertyValue('--image-compare-width'))).toBe('50%');
 await page.emulateMedia({reducedMotion:'no-preference'});expect(await page.locator('.image-compare-stage').evaluate(node=>(node as HTMLElement).style.getPropertyValue('--image-compare-width'))).toBe('50%');
});
