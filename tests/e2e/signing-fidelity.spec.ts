import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createSigningPdfFixture } from './document-preview-fixture';
import { serveTaskFixture, taskFixture, type TaskSpec } from './task-interface-fixture';

const signingSpec = (fit?: 'width' | 'page'): TaskSpec => ({ root: 'pair', elements: {
  pair: { type: 'Split', props: { ratio: .5 }, children: ['pdf', 'steps'] },
  pdf: { type: 'DocumentPreview', props: { resourceId: 'agreement', title: 'Agreement.pdf', ...(fit ? { fit } : {}) } },
  steps: { type: 'Steps', props: { stateKey: 'step', steps: [{ key: 'notices', label: 'Notices' }, { key: 'signature', label: 'Signature' }] }, children: ['choices', 'signature'] },
  choices: { type: 'ChoiceList', props: { stateKey: 'email', label: 'Where should notices go?', options: [{ value: 'work@example.test', label: 'Work' }, { value: 'personal@example.test', label: 'Personal' }], custom: { label: 'Something else', placeholder: 'Your email address', inputType: 'email' } } },
  signature: { type: 'SignaturePad', props: { stateKey: 'signature', nameStateKey: 'name', label: 'Add your signature', initialMode: 'generate' } },
} });

test('generated mount preview stays local until explicitly used',async({page})=>{
 const fixture=await signingFixture(page,undefined,{step:'signature'});await page.goto('/');
 const signature=page.getByRole('region',{name:'Add your signature',exact:true}),use=signature.getByRole('button',{name:'Use this signature',exact:true});
 await expect(signature.getByText('Preview. Choose "Use this signature" to save',{exact:true})).toBeVisible();
 await expect(use).toBeVisible();
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(fixture.images.size).toBe(0);
 expect(fixture.snapshot.userStates[0].values.signature).toBeUndefined();
 await use.click();
 await expect.poll(()=>fixture.images.size).toBe(1);
 await expect.poll(()=>(fixture.snapshot.userStates[0].values.signature as {kind?:string}|undefined)?.kind).toBe('image');
 await expect(use).toHaveCount(0);
 await signature.getByRole('button',{name:'Another style',exact:true}).click();
 await expect.poll(()=>fixture.images.size).toBe(2);
});
test('unmount preserves the last points of an active signature',async({page})=>{
 const host=await signingFixture(page,undefined,{step:'signature',name:''});await page.goto('/');
 const signature=page.getByRole('region',{name:'Add your signature',exact:true});await signature.getByRole('button',{name:'Draw',exact:true}).click();
 const canvas=signature.getByRole('application',{name:'Draw visual signature',exact:true});await canvas.scrollIntoViewIfNeeded();
 await canvas.evaluate(node=>{const el=node as HTMLCanvasElement, r=el.getBoundingClientRect();el.setPointerCapture=()=>{};for(const [type,x] of [['pointerdown',.2],['pointermove',.4],['pointermove',.6]] as const)el.dispatchEvent(new PointerEvent(type,{pointerId:77,pointerType:'mouse',isPrimary:true,button:0,buttons:1,clientX:r.left+r.width*x,clientY:r.top+r.height*.5,bubbles:true}));});
 host.snapshot.artifacts[0].spec!.root='pdf';await host.publish();await expect(signature).toHaveCount(0);
 await expect.poll(()=>(host.snapshot.userStates[0].values.signature as {points?:unknown[]}|null)?.points?.length).toBe(4);
});
test('journal updates do not end an active signature stroke',async({page})=>{
 const host=await signingFixture(page,undefined,{step:'signature',name:''});await page.goto('/');
 const signature=page.getByRole('region',{name:'Add your signature',exact:true});await signature.getByRole('button',{name:'Draw',exact:true}).click();
 const canvas=signature.getByRole('application',{name:'Draw visual signature',exact:true});await canvas.scrollIntoViewIfNeeded();const box=(await canvas.boundingBox())!;
 await page.mouse.move(box.x+box.width*.2,box.y+box.height*.5);await page.mouse.down();
 await expect.poll(()=>(host.snapshot.userStates[0].values.signature as {points?:unknown[]}|null)?.points?.length).toBe(2);
 await page.mouse.move(box.x+box.width*.6,box.y+box.height*.5);await page.mouse.up();
 await expect.poll(()=>(host.snapshot.userStates[0].values.signature as {points?:unknown[]}|null)?.points?.length).toBeGreaterThan(2);
});
test('window blur ends a pointer stroke without accepting later movement',async({page})=>{
 const host=await signingFixture(page,undefined,{step:'signature',name:''});await page.goto('/');
 const signature=page.getByRole('region',{name:'Add your signature',exact:true});await signature.getByRole('button',{name:'Draw',exact:true}).click();
 const canvas=signature.getByRole('application',{name:'Draw visual signature',exact:true});await canvas.scrollIntoViewIfNeeded();const box=(await canvas.boundingBox())!;
 await page.mouse.move(box.x+box.width*.2,box.y+box.height*.5);await page.mouse.down();
 await expect.poll(()=>(host.snapshot.userStates[0].values.signature as {points?:unknown[]}|null)?.points?.length).toBe(2);
 await canvas.evaluate(node=>{const rect=node.getBoundingClientRect();for(const x of [.3,.4])node.dispatchEvent(new PointerEvent('pointermove',{pointerId:1,clientX:rect.left+rect.width*x,clientY:rect.top+rect.height*.5,bubbles:true}));window.dispatchEvent(new Event('blur'));});
 await expect.poll(()=>(host.snapshot.userStates[0].values.signature as {points?:unknown[]}|null)?.points?.length).toBe(4);
 const before=await canvas.evaluate(node=>(node as HTMLCanvasElement).toDataURL());
 await page.mouse.move(box.x+box.width*.8,box.y+box.height*.5);await page.mouse.up();
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(await canvas.evaluate(node=>(node as HTMLCanvasElement).toDataURL())).toBe(before);
 await expect.poll(()=>(host.snapshot.userStates[0].values.signature as {points?:unknown[]}|null)?.points?.length).toBe(4);
});
test('a competing primary pointer cannot replace a signature stroke',async({page})=>{
 const host=await signingFixture(page,undefined,{step:'signature',name:''});await page.goto('/');
 const signature=page.getByRole('region',{name:'Add your signature',exact:true});await signature.getByRole('button',{name:'Draw',exact:true}).click();
 const canvas=signature.getByRole('application',{name:'Draw visual signature',exact:true});await canvas.scrollIntoViewIfNeeded();const box=(await canvas.boundingBox())!;
 await page.mouse.move(box.x+box.width*.2,box.y+box.height*.5);await page.mouse.down();
 await expect.poll(()=>(host.snapshot.userStates[0].values.signature as {points?:unknown[]}|null)?.points?.length).toBe(2);
 const before=await canvas.evaluate(node=>(node as HTMLCanvasElement).toDataURL());
 await canvas.evaluate(node=>{const target=node as HTMLCanvasElement,native=target.setPointerCapture.bind(target),rect=target.getBoundingClientRect();target.setPointerCapture=id=>{if(id!==77)native(id);};target.dispatchEvent(new PointerEvent('pointerdown',{pointerId:77,pointerType:'touch',isPrimary:true,button:0,clientX:rect.left+rect.width*.8,clientY:rect.top+rect.height*.5,bubbles:true}));});
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(await canvas.evaluate((node,old)=>(node as HTMLCanvasElement).toDataURL()===old,before)).toBe(true);
 await page.mouse.move(box.x+box.width*.4,box.y+box.height*.5);await page.mouse.up();
 await expect.poll(()=>(host.snapshot.userStates[0].values.signature as {points?:unknown[]}|null)?.points?.length).toBeGreaterThan(2);
});
test('a pointer can follow a keyboard stroke without losing it',async({page})=>{
 const host=await signingFixture(page,undefined,{step:'signature',name:''});await page.goto('/');
 const signature=page.getByRole('region',{name:'Add your signature',exact:true});await signature.getByRole('button',{name:'Draw',exact:true}).click();
 const canvas=signature.getByRole('application',{name:'Draw visual signature',exact:true});await canvas.focus();await canvas.press('Enter');await canvas.press('ArrowRight');
 await expect.poll(()=>(host.snapshot.userStates[0].values.signature as {points?:unknown[]}|null)?.points?.length).toBe(3);
 await canvas.scrollIntoViewIfNeeded();const box=(await canvas.boundingBox())!;await page.mouse.move(box.x+box.width*.4,box.y+box.height*.5);await page.mouse.down();await page.mouse.move(box.x+box.width*.6,box.y+box.height*.5);await page.mouse.up();
 await expect.poll(()=>(host.snapshot.userStates[0].values.signature as {strokes?:unknown[]}|null)?.strokes?.length).toBe(2);
});
test('canonical dark signature ink stays readable in the image-backed well in dark theme',async({page})=>{
 const fixture=await signingFixture(page,undefined,{step:'signature'});fixture.snapshot.settings.theme='dark';await page.goto('/');await expect(page.locator('.signature-image-preview img')).toBeVisible();
 const contrast=await page.locator('.signature-well[data-mode="generate"]').evaluate(node=>{const color=getComputedStyle(node).backgroundColor.match(/[\d.]+/g)!.slice(0,3).map(Number);const luminance=(rgb:number[])=>rgb.map(value=>{const n=value/255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;}).reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index],0);const background=luminance(color),ink=luminance([25,27,48]);return(Math.max(background,ink)+.05)/(Math.min(background,ink)+.05);});expect(contrast).toBeGreaterThan(7);
});

test('expanded Fit page fits the whole PDF without replacing its canvas',async({page})=>{
 const host=await signingFixture(page);host.snapshot.artifacts[0].spec!.root='pdf';host.snapshot.artifacts[0].placement='expanded';await page.goto('/');const preview=page.locator('.document-preview');await expect(preview).toHaveAttribute('data-preview-state','ready');
 await preview.evaluate(node=>{(node as HTMLElement).style.height='360px';(node as HTMLElement).style.minHeight='0px';Object.assign(window,{fitCanvas:node.querySelector('canvas')});});await preview.hover();await page.getByRole('button',{name:'Fit PDF page',exact:true}).click();await expect(preview).toHaveAttribute('data-fit','page');await expect(page.getByRole('button',{name:'Fit PDF page',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect.poll(()=>preview.evaluate(node=>{const page=node.querySelector('.document-preview-page')!.getBoundingClientRect(),viewport=node.querySelector('.document-preview-scroll')!.getBoundingClientRect();return Math.min(page.top-viewport.top,viewport.bottom-page.bottom);})).toBeGreaterThanOrEqual(0);
 expect(await preview.evaluate(node=>node.querySelector('canvas')===(window as unknown as {fitCanvas:Element}).fitCanvas)).toBe(true);expect(host.downloads()).toBe(1);
});

test('a delayed PNG decode cannot replace a newer drawn mark',async({page})=>{
 await page.addInitScript(()=>{const decode=window.createImageBitmap.bind(window);window.createImageBitmap=(async(...args:Parameters<typeof createImageBitmap>)=>{const bitmap=await (decode as (...args:unknown[])=>Promise<ImageBitmap>)(...args);return new Promise<ImageBitmap>(resolve=>Object.assign(window,{releaseMarkDecode:()=>resolve(bitmap)}));}) as typeof createImageBitmap;});
 const host=await signingFixture(page,undefined,{step:'signature',name:''});await page.goto('/');const signature=page.getByRole('region',{name:'Add your signature',exact:true});await signature.getByRole('button',{name:'Upload',exact:true}).click();const base64=await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=100;canvas.height=50;canvas.getContext('2d')!.fillRect(10,10,70,10);return canvas.toDataURL('image/png').split(',')[1];});
 await signature.getByLabel('Upload PNG signature',{exact:true}).setInputFiles({name:'mark.png',mimeType:'image/png',buffer:Buffer.from(base64,'base64')});await expect.poll(()=>page.evaluate(()=>typeof (window as unknown as {releaseMarkDecode?:unknown}).releaseMarkDecode)).toBe('function');
 await signature.getByRole('button',{name:'Draw',exact:true}).click();const canvas=signature.getByRole('application',{name:'Draw visual signature',exact:true});await canvas.focus();await canvas.press('Enter');await canvas.press('ArrowRight');await canvas.press('ArrowDown');await canvas.press('Enter');await expect.poll(()=>(host.snapshot.userStates[0].values.signature as {kind:string})?.kind).toBe('drawn');
 await page.evaluate(async()=>{(window as unknown as {releaseMarkDecode:()=>void}).releaseMarkDecode();await new Promise(requestAnimationFrame);});await expect(signature.getByText('Saving signature…',{exact:true})).toHaveCount(0);expect(host.images.size).toBe(0);expect((host.snapshot.userStates[0].values.signature as {kind:string}).kind).toBe('drawn');
});

async function signingFixture(page: Page, fit?: 'width' | 'page', values: Record<string, unknown> = {}) {
  const snapshot = taskFixture(signingSpec(fit), {}, { name: 'Alex Morgan', step: 'notices', ...values });
  const fixture = await serveTaskFixture(page, snapshot);
  const pdf = await createSigningPdfFixture({ pages: 1 }), images = new Map<string, Buffer>();
  let downloads = 0;
  await page.route('**/api/resources/**', route => {
    const id = new URL(route.request().url()).pathname.split('/')[3];
    if (id === 'agreement') { downloads++; return route.fulfill({ contentType: 'application/pdf', body: Buffer.from(pdf) }); }
    return images.has(id) ? route.fulfill({ contentType: 'image/png', body: images.get(id)! }) : route.fulfill({ status: 404 });
  });
  await page.route('**/api/commands', async route => {
    const command = route.request().postDataJSON();
    if (command.type !== 'resource.upload') return route.fallback();
    const id = `mark-${images.size}`;
    images.set(id, Buffer.from(command.payload.base64, 'base64'));
    return route.fulfill({ json: { commandId: command.id, seq: snapshot.seq, result: { id, threadId: 'task-thread', kind: 'attachment', label: 'signature.png' } } });
  });
  return { ...fixture, images, downloads: () => downloads };
}

for (const [kind, signature] of Object.entries({ typed: { kind: 'typed', text: 'Alex Morgan' }, drawn: { kind: 'drawn', points: [{ x: .2, y: .4 }, { x: .8, y: .6 }] } })) {
  test(`legacy ${kind} signature remains legible in the generated well in dark theme`, async ({ page }) => {
    const fixture = await signingFixture(page, undefined, { step: 'signature', signature });
    fixture.snapshot.settings.theme = 'dark';
    await page.goto('/');
    const mark = page.locator(kind === 'drawn' ? '.signature-image-preview svg' : '.signature-generated-name');
    await expect(mark).toBeVisible();
    const contrast = await mark.evaluate(node => {
      const rgb = (value: string) => value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
      const luminance = (color: number[]) => color.map(value => { const n = value / 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
      const background = luminance(rgb(getComputedStyle(node.closest('.signature-well')!).backgroundColor));
      const ink = luminance(rgb(getComputedStyle(node).color));
      return (Math.max(background, ink) + .05) / (Math.min(background, ink) + .05);
    });
    expect(contrast).toBeGreaterThan(7);
    expect(fixture.images.size).toBe(0);
  });
}

test('page fit reveals the entire PDF and changes fit without remounting or downloading again', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  const fixture = await signingFixture(page, 'page');
  // Exercise explicit standalone fit modes at a width where width-fit exceeds
  // the bounded viewport. A narrow paired half can fit naturally in both modes.
  fixture.snapshot.artifacts[0].spec!.root = 'pdf';
  await page.goto('/');
  const preview = page.getByRole('region', { name: 'Agreement.pdf', exact: true });
  await expect(preview).toHaveAttribute('data-preview-state', 'ready', { timeout: 15_000 });
  await preview.hover();
  const fits = () => preview.evaluate(element => {
    const page = element.querySelector('.document-preview-page')!.getBoundingClientRect(), viewport = element.querySelector('.document-preview-scroll')!.getBoundingClientRect();
    return { top: page.top - viewport.top, bottom: viewport.bottom - page.bottom, left: page.left - viewport.left, right: viewport.right - page.right };
  });
  expect((await fits()).top).toBeGreaterThanOrEqual(34);
  expect((await fits()).bottom).toBeGreaterThanOrEqual(32);
  expect((await fits()).left).toBeGreaterThanOrEqual(0);
  expect((await fits()).right).toBeGreaterThanOrEqual(0);
  await page.evaluate(() => Object.assign(window, { signingCanvas: document.querySelector('.document-preview canvas') }));
  fixture.snapshot.artifacts[0].spec!.elements.pdf.props.fit = 'width'; await fixture.publish();
  await expect(preview).toHaveAttribute('data-fit', 'width');
  await expect.poll(async () => (await fits()).bottom).toBeLessThan(0);
  fixture.snapshot.artifacts[0].spec!.elements.pdf.props.fit = 'page'; await fixture.publish();
  await expect(preview).toHaveAttribute('data-fit', 'page');
  await expect.poll(async () => (await fits()).bottom).toBeGreaterThanOrEqual(32);
  expect(await page.evaluate(() => document.querySelector('.document-preview canvas') === (window as unknown as { signingCanvas: Element }).signingCanvas)).toBe(true);
  expect(fixture.downloads()).toBe(1);
});

test('custom choice appears on demand and restores the same saved non-option value after reload', async ({ page }) => {
  const fixture = await signingFixture(page); await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Something else, custom answer', exact: true })).toHaveCount(0);
  const choiceHeight = (await page.getByRole('group', { name: 'Where should notices go?' }).boundingBox())!.height;
  await page.getByRole('radio', { name: 'Something else', exact: true }).check();
  const custom = page.getByRole('textbox', { name: 'Something else, custom answer', exact: true });
  await expect(custom).toBeFocused(); await custom.fill('other@example.test');
  const grownHeight = (await page.getByRole('group', { name: 'Where should notices go?' }).boundingBox())!.height;
  expect(grownHeight - choiceHeight).toBeGreaterThanOrEqual(30); expect(grownHeight - choiceHeight).toBeLessThanOrEqual(60);
  await expect.poll(() => fixture.snapshot.userStates[0].values.email).toBe('other@example.test');
  await page.reload(); await expect(custom).toHaveValue('other@example.test');
  await page.getByRole('radio', { name: 'Work', exact: true }).check();
  await expect(custom).toHaveCount(0);
  await expect.poll(() => fixture.snapshot.userStates[0].values.email).toBe('work@example.test');
});

test('custom choice keeps its label, validates email input, and Escape clears the value', async ({ page }) => {
  const fixture = await signingFixture(page); await page.goto('/');
  const radio = page.getByRole('radio', { name: 'Something else', exact: true });
  await radio.check();
  await expect(radio).toBeChecked();
  const copy = page.locator('.task-choice-custom .task-choice-copy');
  await expect(copy).toHaveText('Something else');
  const custom = page.getByRole('textbox', { name: 'Something else, custom answer', exact: true });
  await expect(custom).toBeFocused();
  await custom.blur();
  await expect(custom).toHaveCount(0);
  await expect(radio).not.toBeChecked();
  await radio.check();
  await expect(custom).toBeFocused();
  await custom.fill('not-an-email');
  await custom.blur();
  const alert = page.getByRole('alert');
  await expect(alert).toHaveText('Enter a valid email address.');
  await expect(custom).toHaveAttribute('aria-invalid', 'true');
  expect(await custom.getAttribute('aria-describedby')).toBe(await alert.getAttribute('id'));
  await custom.fill('a@b.co');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect.poll(() => fixture.snapshot.userStates[0].values.email).toBe('a@b.co');
  await custom.blur();
  await expect(custom).toHaveCount(1);
  await expect(radio).toBeChecked();
  await custom.fill('not-an-email');
  await custom.press('Escape');
  await expect(page.getByRole('textbox', { name: 'Something else, custom answer', exact: true })).toHaveCount(0);
  await expect(copy).toHaveText('Something else');
  await expect(radio).not.toBeChecked();
});

test('completed document and centered receipt retain a legible whole-page presentation', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const fixture = await signingFixture(page, 'page');
  const spec = fixture.snapshot.artifacts[0].spec!;
  spec.elements.steps = { type: 'Panel', props: { align: 'center' }, children: ['receipt'] };
  delete spec.elements.choices; delete spec.elements.signature;
  spec.elements.receipt = { type: 'Status', props: { label: 'Signed for Alex Morgan', status: 'success', presentation: 'receipt' } };
  await page.goto('/');
  const preview = page.locator('.document-preview'); await expect(preview).toHaveAttribute('data-preview-state', 'ready');
  expect((await preview.locator('.document-preview-page').boundingBox())!.height).toBeGreaterThanOrEqual(380);
  await expect(page.getByRole('status').filter({ hasText: 'Signed for Alex Morgan' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('signature modes share one well; style variation saves a different PNG without a duplicate preview', async ({ page }) => {
  const fixture = await signingFixture(page, undefined, { step: 'signature' }); await page.goto('/');
  const signature = page.getByRole('region', { name: 'Add your signature', exact: true });
  await expect(signature.locator('.signature-well')).toHaveCount(1);
  await expect(signature.getByRole('textbox', { name: 'Type your name', exact: true })).toHaveCount(0);
  await expect(signature.getByRole('img', { name: 'Selected visual signature' })).toBeVisible();
  const before = await signature.locator('.signature-well').boundingBox();
  expect(fixture.images.size).toBe(0);
  await signature.getByRole('button', { name: 'Use this signature', exact: true }).click();
  await expect.poll(() => fixture.images.size).toBe(1); const first = [...fixture.images.values()][0];
  await signature.getByRole('button', { name: 'Another style', exact: true }).click();
  await expect.poll(() => fixture.images.size).toBe(2); expect([...fixture.images.values()][1].equals(first)).toBe(false);
  await signature.getByRole('button', { name: 'Draw', exact: true }).click();
  const draw = await signature.locator('.signature-well').boundingBox(); expect(draw!.height).toBeCloseTo(before!.height, 0);
  await signature.getByRole('button', { name: 'Upload', exact: true }).click();
  const upload = await signature.locator('.signature-well').boundingBox(); expect(upload!.height).toBeCloseTo(before!.height, 0);
  await signature.getByRole('button', { name: 'Generate', exact: true }).click();
  await signature.getByRole('button', { name: 'Edit name', exact: true }).click();
  await signature.getByRole('textbox', { name: 'Type your name', exact: true }).fill('Ada Lovelace');
  await expect.poll(() => fixture.images.size).toBeGreaterThan(2);
  await expect(signature.getByRole('img', { name: 'Selected visual signature' })).toHaveCount(1);
});

test('step transition keeps both panels mounted, outgoing controls inert and saved edits intact', async ({ page }) => {
  const fixture = await signingFixture(page); await page.goto('/');
  await page.getByRole('radio', { name: 'Work', exact: true }).check();
  await page.evaluate(() => Object.assign(window, { signingPanel: document.querySelector('.task-step-content>div') }));
  const observed = await page.evaluate(async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="Next step"]')!.click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const panels = [...document.querySelectorAll<HTMLElement>('.task-step-content>div')];
    return panels.map(element => ({ hidden: element.hidden, inert: element.inert, phase: element.dataset.phase, animations: element.getAnimations().map(animation => animation.effect?.getTiming().duration) }));
  });
  expect(observed[0].hidden).toBe(false); expect(observed[0].inert).toBe(true); expect(observed[0].phase).toBe('leaving');
  expect(observed[1].inert).toBe(false); expect(observed[1].animations.some(duration=>typeof duration==='number'&&duration>=180&&duration<=320)).toBe(true);
  await expect(page.locator('.task-step-content>div').first()).toBeHidden();
  await page.getByRole('button', { name: 'Previous step' }).click();
  await expect(page.getByRole('radio', { name: 'Work', exact: true })).toBeChecked();
  expect(await page.evaluate(() => document.querySelector('.task-step-content>div') === (window as unknown as { signingPanel: Element }).signingPanel)).toBe(true);
  await expect.poll(() => fixture.snapshot.userStates[0].values.email).toBe('work@example.test');
});

test('reduced motion switches steps immediately without exposing outgoing controls', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); await signingFixture(page); await page.goto('/');
  await page.getByRole('button', { name: 'Next step', exact: true }).click();
  await expect(page.locator('.task-step-content>div').first()).toBeHidden();
  expect(await page.locator('.task-step-content>div').evaluateAll(elements => elements.flatMap(element => element.getAnimations()))).toEqual([]);
});
test('step-form submit is gated by the required toggle and a rejection stays inline', async ({ page }) => {
  const spec: TaskSpec = { root: 'review', elements: {
    review: { type: 'Form', props: { actionId: 'sign', submitLabel: 'Sign & prepare export', payloadFromState: { accepted: 'accepted' } }, children: ['accept'] },
    accept: { type: 'Toggle', props: { stateKey: 'accepted', label: 'I have reviewed these details', required: true } },
  } };
  const snapshot = taskFixture(spec);
  snapshot.artifacts[0].actions.sign = { kind: 'agent' };
  const fixture = await serveTaskFixture(page, snapshot, async command => {
    if (command.payload.actionId === 'sign' && command.payload.payload && (command.payload.payload as Record<string, unknown>).accepted !== true) throw new Error('Review and add a signature before continuing.');
    return {};
  });
  await page.goto('/');
  const submit = page.getByRole('button', { name: 'Sign & prepare export' });
  // gated while the required toggle is unchecked
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveAttribute('aria-disabled', 'true');
  expect(await submit.evaluate(element => getComputedStyle(element).cursor)).toBe('not-allowed');
  const css = readFileSync(new URL('../../apps/web/src/task-interface.css', import.meta.url), 'utf8');
  for (const required of ['var(--accent-solid) 92%,black', 'var(--accent-solid) 96%,black', 'var(--accent-solid) 40%,transparent', 'form-error-in var(--ui-motion-hover) ease-out both', 'transform:translateY(4px)']) expect(css).toContain(required);
  const hint = page.locator('.form-submit-hint');
  await expect(hint).toHaveText('Check "I have reviewed these details" to continue.');
  expect(await submit.getAttribute('aria-describedby')).toBe(await hint.getAttribute('id'));
  // no submit command may fire while gated
  await submit.click({ force: true });
  expect(fixture.commands.filter(command => command.type === 'action.submit')).toHaveLength(0);
  // checking the toggle ungates; its label is explicitly bound by for/id
  const toggle = page.getByRole('checkbox', { name: 'I have reviewed these details' });
  await toggle.check();
  const toggleId = await toggle.getAttribute('id');
  await expect(page.locator(`label[for="${toggleId}"]`)).toHaveText('I have reviewed these details');
  await expect(submit).toBeEnabled();
  await expect(page.locator('.form-submit-hint')).toHaveCount(0);
  // a server-side rejection renders inline and never interrupts the run
  await page.getByRole('checkbox', { name: 'I have reviewed these details' }).uncheck();
  await expect(submit).toBeDisabled();
  await page.getByRole('checkbox', { name: 'I have reviewed these details' }).check();
  await expect(submit).toBeEnabled();
  await page.getByRole('checkbox', { name: 'I have reviewed these details' }).press('Enter');
  await expect.poll(() => fixture.commands.filter(command => command.type === 'action.submit').length).toBe(1);
});

test('a rejected step-form action renders inline role=alert and the run stays ready', async ({ page }) => {
  const spec: TaskSpec = { root: 'review', elements: {
    review: { type: 'Form', props: { actionId: 'sign', submitLabel: 'Sign & prepare export', payloadFromState: { accepted: 'accepted' } }, children: ['accept'] },
    accept: { type: 'Toggle', props: { stateKey: 'accepted', label: 'I have reviewed these details', required: true } },
  } };
  const rejecting = taskFixture(spec, {}, { accepted: true });
  rejecting.artifacts[0].actions.sign = { kind: 'agent' };
  const rejections: Array<() => void> = [];
  await serveTaskFixture(page, rejecting, () => new Promise((_, reject) => {
    rejections.push(() => reject(new Error('Review and add a signature before continuing.')));
  }));
  await page.goto('/');
  const submit = page.getByRole('button', { name: 'Sign & prepare export' });
  const formSubmit = page.locator('.surface-form button[type="submit"]');
  const toggle = page.getByRole('checkbox', { name: 'I have reviewed these details' });
  const spinner = page.locator('.form-submit-spinner');
  await expect(submit).toBeEnabled();
  await submit.click();
  // submitting keeps the action pending inline: Saving label, 14px spinner, and inputs disabled
  await expect(formSubmit).toContainText('Saving…');
  await expect(spinner).toBeVisible();
  expect(await spinner.evaluate(element => ({ width: getComputedStyle(element).width, duration: getComputedStyle(element).animationDuration, iterations: getComputedStyle(element).animationIterationCount }))).toEqual({ width: '14px', duration: '0.8s', iterations: 'infinite' });
  await expect(toggle).toBeDisabled();
  rejections[0]!();
  const alert = page.locator('.surface-form .error-text[role="alert"]');
  await expect(alert).toContainText('Review and add a signature before continuing.');
  await expect(alert).toHaveAttribute('tabindex', '-1');
  await expect(alert).toBeFocused();
  expect(await alert.evaluate(element => ({ fontSize: getComputedStyle(element).fontSize, marginTop: getComputedStyle(element).marginTop, duration: getComputedStyle(element).animationDuration }))).toEqual({ fontSize: '12px', marginTop: '8px', duration: '0.12s' });
  // the thread is not interrupted: no Resume affordance appears and status stays ready
  await expect(page.getByRole('button', { name: 'Resume' })).toHaveCount(0);
  await expect(page.locator('.surface-form')).toBeVisible();
  // reduced motion removes the spinner and error animation rather than animating them slowly
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await formSubmit.click();
  await expect(formSubmit).toContainText('Saving…');
  await expect(spinner).toBeHidden();
  await expect(toggle).toBeDisabled();
  rejections[1]!();
  await expect(alert).toContainText('Review and add a signature before continuing.');
  expect(await alert.evaluate(element => element.getAnimations().length)).toBe(0);
});


test('UI-02 explicit style replaces one ready ink asset', async ({ page }) => {
  await page.addInitScript(() => {
    const win = window as unknown as { __animates: { cls: string; duration?: number }[]; __gates: HTMLImageElement[]; __releaseGates: () => void };
    win.__animates = []; win.__gates = [];
    const nativeAnimate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) { win.__animates.push({ cls: String((this as HTMLElement).className || this.tagName), duration: typeof args[1] === 'number' ? args[1] : (args[1] as KeyframeAnimationOptions | undefined)?.duration as number | undefined }); return nativeAnimate.apply(this, args); };
    const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
    class GatedImage extends Image { set src(value: string) { (this as unknown as { __held: string }).__held = value; win.__gates.push(this); } get src() { return (this as unknown as { __held?: string }).__held ?? ''; } }
    window.Image = GatedImage as unknown as typeof Image;
    win.__releaseGates = () => { for (const image of win.__gates.splice(0)) descriptor.set!.call(image, (image as unknown as { __held?: string }).__held ?? ''); };
  });
  const fixture = await signingFixture(page, undefined, { step: 'signature', name: 'Alex Morgan' });
  await page.goto('/');
  const signature = page.getByRole('region', { name: 'Add your signature', exact: true });
  const mark = signature.locator('.signature-image-preview img');
  await expect(mark).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => fixture.images.size).toBe(1);
  const first = [...fixture.images.values()][0], firstSrc = await mark.getAttribute('src');
  // Gate the detached candidate: the previous authorized mark must stay visible.
  await signature.getByRole('button', { name: 'Another style', exact: true }).click();
  await expect.poll(() => fixture.images.size).toBe(2);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __gates: unknown[] }).__gates.length)).toBeGreaterThan(0);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await signature.locator('.signature-image-preview img').count()).toBe(1);
  expect(await mark.getAttribute('src')).toBe(firstSrc);
  await page.evaluate(() => (window as unknown as { __releaseGates: () => void }).__releaseGates());
  await expect(mark).not.toHaveAttribute('src', firstSrc!);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __animates: { cls: string }[] }).__animates.filter(item => item.cls === 'signature-image-preview').length)).toBe(1);
  const animation = (await page.evaluate(() => (window as unknown as { __animates: { duration?: number }[] }).__animates)).at(-1)!;
  expect(animation.duration).toBe(240);
  expect([...fixture.images.values()][1].equals(first)).toBe(false);
  const frames = await page.evaluate(() => new Promise<number[]>(resolve => { const widths: number[] = [], img = document.querySelector<HTMLImageElement>('.signature-image-preview img')!; const sample = (count: number) => { widths.push(img.naturalWidth); count < 4 ? requestAnimationFrame(() => sample(count + 1)) : resolve(widths); }; sample(0); }));
  expect(new Set(frames).size).toBe(1); expect(frames[0]).toBe(960);
  // A Draw switch abandons a still-gated stale decode; no old image may appear.
  await signature.getByRole('button', { name: 'Another style', exact: true }).click();
  await expect.poll(() => fixture.images.size).toBe(3);
  await signature.getByRole('button', { name: 'Draw', exact: true }).click();
  await page.evaluate(() => (window as unknown as { __releaseGates: () => void }).__releaseGates());
  await expect(signature.locator('.signature-canvas')).toBeVisible();
  await expect(signature.locator('.signature-image-preview img')).toHaveCount(0);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect((await page.evaluate(() => (window as unknown as { __animates: { cls: string }[] }).__animates.filter(item => item.cls === 'signature-image-preview').length))).toBe(1);
});
