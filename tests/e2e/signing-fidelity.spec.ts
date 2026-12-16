import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { Snapshot } from '../../packages/contracts';
import { taskDesignScenes } from '../../scripts/task-design-scenes';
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
 await expect(signature.getByText('Preview',{exact:true})).toBeVisible();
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

async function signingFixture(page: Page, fit?: 'width' | 'page', values: Record<string, unknown> = {}, options: { snapshot?: Snapshot; pages?: number } = {}) {
  const snapshot = options.snapshot ?? taskFixture(signingSpec(fit), {}, { name: 'Alex Morgan', step: 'notices', ...values });
  const fixture = await serveTaskFixture(page, snapshot);
  const pdf = await createSigningPdfFixture({ pages: options.pages ?? 1 }), images = new Map<string, Buffer>();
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

test('desktop signing focus shows the whole active field without replacing the PDF canvas', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const fixture = await signingFixture(page, undefined, { step: 'Email', email: 'work@example.test' });
  const elements = fixture.snapshot.artifacts[0].spec!.elements;
  Object.assign(elements.pdf.props, {
    fieldStateKeys: { Email: 'email' }, activeFieldStateKey: 'step', signatureStateKey: 'signature',
    signatureBox: { page: 1, x: 76, y: 214, width: 300, height: 60 },
  });
  elements.steps.props.steps = [{ key: 'Email', label: 'Notices' }, { key: 'signature', label: 'Signature' }];
  elements.steps.props.presentation = 'field-rail';
  await page.goto('/');
  const preview = page.getByRole('region', { name: 'Agreement.pdf', exact: true });
  await expect(preview).toHaveAttribute('data-preview-state', 'ready', { timeout: 20_000 });
  const highlight = preview.locator('.document-active-field'), canvas = preview.locator('canvas');
  const mounted = await canvas.elementHandle();
  const inset = () => highlight.evaluate(field => {
    const rect = field.getBoundingClientRect(), viewport = field.closest('.document-preview-scroll')!.getBoundingClientRect();
    return Math.min(rect.left - viewport.left, viewport.right - rect.right);
  });
  await expect(highlight).toBeVisible();
  await expect.poll(inset).toBeGreaterThanOrEqual(10);
  const width = (await canvas.boundingBox())!.width;

  const fit = preview.getByRole('button', { name: 'Fit PDF page', exact: true });
  await fit.press('Enter');
  await expect(preview).toHaveAttribute('data-fit', 'page');
  await expect(highlight).toHaveCount(0);
  const focus = preview.getByRole('button', { name: 'Focus active PDF field', exact: true });
  await focus.click();
  await expect(focus).toBeFocused();
  await expect(highlight).toBeVisible();
  await expect.poll(inset).toBeGreaterThanOrEqual(10);

  await preview.getByRole('button', { name: 'Zoom out PDF', exact: true }).press('Enter');
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeLessThan(width - 20);
  await preview.getByRole('button', { name: 'Zoom in PDF', exact: true }).press('Enter');
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeCloseTo(width, 0);
  await page.getByRole('button', { name: 'Next step', exact: true }).press('Enter');
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(width + 20);
  await expect.poll(inset).toBeGreaterThanOrEqual(10);
  expect(await canvas.evaluate((node, previous) => node === previous, mounted)).toBe(true);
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
type Motion='full'|'reduced'|'off';
type StepCue={duration:number;properties:string[]};
type AgreementDraftGate={armed:boolean;release?:()=>void};

async function holdAgreementDraft(page:Page){
 await page.addInitScript(()=>{
  const gate:AgreementDraftGate={armed:false};
  Object.assign(window,{agreementDraftGate:gate});
  const NativeWorker=window.Worker;
  window.Worker=class extends NativeWorker{
   constructor(url:string|URL,options?:WorkerOptions){
    super(url,options);
    if(!String(url).includes('pdf-draft.worker'))return;
    const send=this.postMessage.bind(this);
    this.postMessage=(data:unknown,options?:Transferable[]|StructuredSerializeOptions)=>{
     const post=()=>send(data,Array.isArray(options)?options:options?.transfer??[]);
     if(!gate.armed){post();return;}
     gate.armed=false;
     gate.release=post;
    };
   }
  };
 });
 const arm=()=>page.evaluate(()=>{(window as unknown as {agreementDraftGate:AgreementDraftGate}).agreementDraftGate.armed=true;});
 const release=()=>page.evaluate(()=>{
  const gate=(window as unknown as {agreementDraftGate:AgreementDraftGate}).agreementDraftGate;
  gate.release?.();
  delete gate.release;
 });
 const held=()=>page.evaluate(()=>Boolean((window as unknown as {agreementDraftGate:AgreementDraftGate}).agreementDraftGate.release));
 return {arm,held,release};
}

function activeSignatureBox(preview:Locator){
 return preview.evaluate(panel=>{
  const highlight=panel.querySelector('.document-active-field');
  const frame=highlight?.closest('.document-preview-page');
  if(!highlight||!frame)return null;
  const box=highlight.getBoundingClientRect(),page=frame.getBoundingClientRect();
  return {width:Math.round(box.width/page.width*1000),height:Math.round(box.height/page.height*1000)};
 });
}

function agreementSnapshot(motion:Motion){
 const scene=taskDesignScenes().find(item=>item.id==='document')!;
 const snapshot=taskFixture(scene.spec,scene.inputs,scene.values);
 snapshot.artifacts[0].title=scene.title;
 snapshot.artifacts[0].actions.sign={kind:'agent'};
 snapshot.messages[0].role='user';
 snapshot.messages[0].content=scene.request;
 snapshot.threads[0].title=scene.threadTitle??scene.title;
 snapshot.threads[0].projectName='Task-specific interface review';
 snapshot.settings.theme=motion==='reduced'?'light':'dark';
 if(motion==='off')snapshot.settings.preferences={motion:'off'};
 snapshot.resources.push({id:'agreement',threadId:'task-thread',kind:'attachment',path:'C:/synthetic-recording/agreement',label:'agreement.pdf',writable:false,createdAt:'2026-11-01T00:00:00Z'});
 return snapshot;
}

async function agreementFixture(page:Page,motion:Motion,configure?:(snapshot:Snapshot)=>void,previewState:'ready'|'error'='ready'){
 const snapshot=agreementSnapshot(motion);
 configure?.(snapshot);
 const host=await signingFixture(page,undefined,{}, {snapshot,pages:2});
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await page.setViewportSize({width:1920,height:1080});
 await page.emulateMedia({reducedMotion:motion==='reduced'?'reduce':'no-preference'});
 await page.goto('/');
 expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
 const preview=page.locator('.document-preview');
 await expect(preview).toHaveAttribute('data-preview-state',previewState,{timeout:20000});
 return {host,pngs:host.images,preview,pdfReads:host.downloads};
}

for(const motion of ['full','reduced','off'] as const)test(`desktop saved agreement uses one field rail and preserves the PDF (${motion})`,async({page})=>{
 await page.addInitScript(()=>{
  const cues:StepCue[]=[];
  Object.assign(window,{agreementStepCues:cues});
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   if(this.matches('.task-step-content > [role=group]')&&Array.isArray(frames))cues.push({
    duration:Number(animation.effect?.getTiming().duration),properties:[...new Set(frames.flatMap(frame=>Object.keys(frame)))],
   });
   return animation;
  };
 });
 const {host,pngs,preview,pdfReads}=await agreementFixture(page,motion);
 const rail=page.getByRole('navigation',{name:'Document fields',exact:true});
 const contractor=rail.getByRole('button',{name:'Go to Contractor',exact:true});
 const notices=rail.getByRole('button',{name:'Go to Notices',exact:true});
 const signature=rail.getByRole('button',{name:'Go to Signature',exact:true});
 const review=rail.getByRole('button',{name:'Go to Review',exact:true});
 const railBoxes=await Promise.all([contractor,notices,signature,review].map(button=>button.boundingBox()));
 const y=railBoxes[0]!.y;
 expect.soft(railBoxes.map(box=>box!.y),'All four direct field controls share one desktop row').toEqual([y,y,y,y]);
 const visibleCopy=await rail.evaluate(node=>[...node.querySelectorAll('strong,small,span')]
  .filter(item=>!item.closest('.sr-only')&&item.getBoundingClientRect().width>1)
  .map(item=>item.textContent?.trim()));
 for(const label of ['Agreement fields','Filled','Needs input'])expect.soft(visibleCopy,'The rail presents one label for each step').not.toContain(label);
 const total=rail.getByText('2 of 3 filled',{exact:true});
 await expect(total).toHaveCount(1);
 expect.soft(await total.evaluate(node=>Boolean(node.closest('.sr-only'))),'The aggregate is available to assistive technology without a redundant visual label').toBe(true);
 await expect(rail).toHaveAccessibleDescription('2 of 3 filled');
 const mark=(name:'contractor'|'signature')=>(name==='contractor'?contractor:signature).locator('.task-field-rail-marker');
 await expect(mark('contractor').locator('svg')).toHaveCount(1);
 await expect(mark('signature')).toHaveCount(1);
 await expect(mark('signature').locator('svg')).toHaveCount(0);
 expect.soft(await review.locator('.task-field-rail-marker').count(),'Review has no field completion marker').toBe(0);
 await expect(contractor).toHaveAccessibleDescription('Filled');
 await expect(notices).toHaveAccessibleDescription('Filled');
 await expect(signature).toHaveAccessibleDescription('Needs input');
 await expect(contractor).toHaveAttribute('aria-current','step');
 const company=page.getByRole('radio',{name:/^Acme Studio LLC/});
 await expect(company).toBeEnabled();
 await company.check();
 const stage=page.locator('.task-step-content');
 const firstPanel=await stage.locator(':scope > [role=group]').first().elementHandle();
 await expect.soft(stage,'The initial same-target measurement settles').toHaveAttribute('data-height-phase','settled',{timeout:3500});
 const pdfCanvas=await preview.locator('canvas').elementHandle();
 const dimensions=await preview.boundingBox();
 const next=page.getByRole('button',{name:'Next step',exact:true});
 const back=page.getByRole('button',{name:'Previous step',exact:true});
 await next.press('Enter');
 await expect(notices).toHaveAttribute('aria-current','step');
 await expect(next).toBeFocused();
 await expect(page.getByRole('radio',{name:/^Personal/})).toBeEnabled();
 await page.getByRole('radio',{name:/^Personal/}).check();
 await expect.poll(()=>host.snapshot.userStates[0].values.email).toBe('alex@home.example');
 await expect(preview).toHaveAttribute('data-preview-state','ready');
 await back.press('Enter');
 await expect(contractor).toHaveAttribute('aria-current','step');
 expect.soft(await contractor.evaluate(node=>node===document.activeElement),'Back endpoint focuses Contractor').toBe(true);
 await expect(company).toBeChecked();
 expect(await stage.locator(':scope > [role=group]').first().evaluate((node,prior)=>node===prior,firstPanel)).toBe(true);
 await signature.press('Enter');
 await expect(signature).toHaveAttribute('aria-current','step');
 await expect(signature).toBeFocused();
 const well=page.getByRole('region',{name:'Add your signature',exact:true});
 const image=well.getByRole('img',{name:'Selected visual signature',exact:true});
 const use=well.getByRole('button',{name:'Use this signature',exact:true});
 const label=well.getByText('Preview',{exact:true});
 await expect(image).toBeVisible();
 await expect.poll(()=>image.evaluate(node=>(node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
 await expect(use).toBeVisible();
 expect.soft(await label.count(),'An uncommitted mark has a short Preview label').toBe(1);
 if(await label.count()){
  const labelBox=(await label.boundingBox())!,useBox=(await use.boundingBox())!;
  expect(Math.abs(labelBox.y+labelBox.height/2-useBox.y-useBox.height/2)).toBeLessThanOrEqual(3);
  expect(labelBox.x+labelBox.width).toBeLessThanOrEqual(useBox.x);
 }
 const originalPreview=await image.getAttribute('src');
 expect(pngs.size).toBe(0);
 expect(host.snapshot.userStates[0].values.signature).toBeUndefined();
 await expect.poll(()=>activeSignatureBox(preview)).toEqual({width:490,height:76});
 await well.getByRole('button',{name:'Upload',exact:true}).click();
 await expect.soft(well.getByText('Upload your signature',{exact:true})).toBeVisible({timeout:1000});
 expect.soft(await image.count(),'An uncommitted generated mark is kept out of Upload').toBe(0);
 await expect(use).toHaveCount(0);
 await expect(label).toHaveCount(0);
 await well.getByRole('button',{name:'Generate',exact:true}).click();
 await expect(image).toHaveAttribute('src',originalPreview!);
 await expect(use).toBeVisible();
 await well.getByRole('button',{name:'Draw',exact:true}).click();
 const draw=well.getByRole('application',{name:'Draw visual signature',exact:true});
 await expect(draw).toBeVisible();
 await expect(use).toHaveCount(0);
 await expect(label).toHaveCount(0);
 expect.soft(await well.getByText(/Preview — choose/).count(),'Draw does not show an inactive Generate instruction').toBe(0);
 expect.soft(await well.locator('.signature-controls').count(),'Empty Draw leaves no zero-child controls row').toBe(0);
 await expect.soft(stage,'Switching to Draw settles the signature panel height').toHaveAttribute('data-height-phase','settled',{timeout:3500});
 await draw.scrollIntoViewIfNeeded();
 const drawBox=(await draw.boundingBox())!;
 for(const offset of [.31,.53]){
  await page.mouse.move(drawBox.x+drawBox.width*.18,drawBox.y+drawBox.height*offset);
  await page.mouse.down();
  await page.mouse.move(drawBox.x+drawBox.width*.68,drawBox.y+drawBox.height*(offset+.11),{steps:8});
  await page.mouse.up();
 }
 const signatureState=()=>host.snapshot.userStates[0].values.signature as {kind:string;strokes?:{x:number;y:number}[][]}|undefined;
 await expect.poll(()=>signatureState()?.strokes?.length).toBe(2);
 expect(signatureState()?.kind).toBe('drawn');
 for(const stroke of signatureState()!.strokes!){
  expect(stroke.length).toBeGreaterThan(2);
  expect(stroke.every(point=>point.x>=0&&point.x<=1&&point.y>=0&&point.y<=1)).toBe(true);
 }
 await expect(well.getByRole('button',{name:'Undo last signature stroke',exact:true})).toBeEnabled();
 await expect(signature).toHaveAccessibleDescription('Filled');
 await expect(rail.getByText('3 of 3 filled',{exact:true})).toHaveCount(1);
 expect(pngs.size).toBe(0);
 await next.press('Enter');
 await expect(review).toHaveAttribute('aria-current','step');
 expect.soft(await review.evaluate(node=>node===document.activeElement),'Next endpoint focuses Review').toBe(true);
 await expect.soft(stage,'The final panel height settles').toHaveAttribute('data-height-phase','settled',{timeout:3500});
 const reviewCheckbox=page.getByRole('checkbox',{name:'I have reviewed these details',exact:true});
 const action=page.getByRole('button',{name:'Sign & prepare export',exact:true});
 await expect(action).toBeDisabled();
 await expect(reviewCheckbox).toBeVisible();
 expect.soft(await page.getByText('Your details are ready. Review the prepared local export before saving.',{exact:true}).count()).toBe(0);
 await reviewCheckbox.check();
 await expect(action).toBeEnabled();
 await back.press('Enter');
 await expect(back).toBeFocused();
 await expect(signature).toHaveAttribute('aria-current','step');
 await signature.focus();
 await next.evaluate(button=>(button as HTMLButtonElement).click());
 await expect(review).toHaveAttribute('aria-current','step');
 await expect(signature).toBeFocused();
 await review.press('Enter');
 await expect(review).toBeFocused();
 await expect(reviewCheckbox).toBeChecked();
 const cues=await page.evaluate(()=>(window as unknown as {agreementStepCues:StepCue[]}).agreementStepCues);
 if(motion==='full'){
  expect(cues.some(cue=>cue.duration>0&&cue.properties.includes('transform')&&cue.properties.includes('opacity'))).toBe(true);
 }else{
  expect(cues).toEqual([]);
 }
 expect(host.commands.filter(command=>command.type==='action.submit')).toEqual([]);
 expect(await preview.locator('canvas').evaluate((node,prior)=>node===prior,pdfCanvas)).toBe(true);
 const after=await preview.boundingBox();
 expect({w:after!.width,h:after!.height}).toEqual({w:dimensions!.width,h:dimensions!.height});
 expect(pdfReads()).toBe(1);
});

for(const motion of ['full','reduced','off'] as const)test(`desktop saved agreement routes an unsigned Review to Signature (${motion})`,async({page})=>{
 await page.addInitScript(()=>{
  const cues:StepCue[]=[];
  Object.assign(window,{redirectStepCues:cues});
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   if(this.matches('.task-step-content > [role=group][aria-label="Signature"]')&&Array.isArray(frames)){
    cues.push({duration:Number(animation.effect?.getTiming().duration),properties:[...new Set(frames.flatMap(frame=>Object.keys(frame)))]});
   }
   return animation;
  };
 });
 const {host,preview,pdfReads,pngs}=await agreementFixture(page,motion);
 const rail=page.getByRole('navigation',{name:'Document fields',exact:true});
 const signature=rail.getByRole('button',{name:'Go to Signature',exact:true});
 const review=rail.getByRole('button',{name:'Go to Review',exact:true});
 const form=page.locator('.task-step-content > [aria-label="Review"] form');
 const checked=form.getByRole('checkbox',{name:'I have reviewed these details',exact:true});
 const action=form.getByRole('button');
 const well=page.getByRole('region',{name:'Add your signature',exact:true});
 const signCommands=()=>host.commands.filter(command=>command.type==='action.submit');
 const canvas=await preview.locator('canvas').elementHandle();
 const dimensions=await preview.boundingBox();
 const cues=()=>page.evaluate(()=>(window as unknown as {redirectStepCues:StepCue[]}).redirectStepCues);
 const focusSignature=async()=>{
  await expect(signature).toHaveAttribute('aria-current','step');
  await expect(signature).toBeFocused();
  await expect(well).toBeVisible();
  await expect.poll(()=>activeSignatureBox(preview)).toEqual({width:490,height:76});
  await expect(preview.getByRole('button',{name:'Focus active PDF field',exact:true})).toHaveAttribute('aria-pressed','true');
 };
 const requestSubmit=()=>form.evaluate(node=>(node as HTMLFormElement).requestSubmit());

 await review.press('Enter');
 await expect(review).toHaveAttribute('aria-current','step');
 await expect(signature).toHaveAccessibleDescription('Needs input');
 await expect(checked).not.toBeChecked();
 await expect(action).toHaveCount(1);
 await expect(action).toHaveAccessibleName('Add signature');
 await expect(action).toBeEnabled();
 await expect(form.locator('.form-submit-hint')).toBeHidden();
 const original=await action.elementHandle();
 const actionPosition=()=>action.evaluate(node=>{
  const box=node.getBoundingClientRect(),parent=node.closest('form')!.getBoundingClientRect();
  return [box.x-parent.x,box.y-parent.y];
 });
 const position=await actionPosition();

 await action.press('Enter');
 await focusSignature();
 await expect(well.getByRole('img',{name:'Selected visual signature',exact:true})).toBeVisible();
 await expect(well.getByRole('button',{name:'Use this signature',exact:true})).toBeEnabled();
 expect(host.snapshot.userStates[0].values.signature).toBeUndefined();
 expect(pngs.size).toBe(0);
 expect(signCommands()).toHaveLength(0);
 if(motion==='full')expect(await cues()).toContainEqual({duration:expect.any(Number),properties:['opacity','transform']});
 else expect(await cues()).toEqual([]);

 await review.press('Enter');
 await expect(checked).not.toBeChecked();
 await checked.check();
 await expect(action).toHaveAccessibleName('Add signature');
 await expect(action).toBeEnabled();
 expect(await action.evaluate((node,previous)=>node===previous,original)).toBe(true);
 await requestSubmit();
 await focusSignature();
 expect(signCommands()).toHaveLength(0);

 await well.getByRole('button',{name:'Draw',exact:true}).press('Enter');
 const draw=well.getByRole('application',{name:'Draw visual signature',exact:true});
 await draw.press('Enter');
 await draw.press('Shift+ArrowRight');
 await draw.press('Shift+ArrowDown');
 await draw.press('Enter');
 await expect(signature).toHaveAccessibleDescription('Filled');
 await expect.poll(()=>host.snapshot.userStates[0].values.signature).toMatchObject({kind:'drawn',points:[{x:.2,y:.5},{x:.2,y:.5},{x:.25,y:.5},{x:.25,y:.55}]});
 const mark=host.snapshot.userStates[0].values.signature as {kind:string;points:{x:number;y:number}[]};
 expect(mark.points.length).toBeGreaterThan(2);
 expect(mark.points.every(point=>point.x>=0&&point.x<=1&&point.y>=0&&point.y<=1)).toBe(true);

 await requestSubmit();
 await expect(signature).toHaveAttribute('aria-current','step');
 expect(signCommands()).toHaveLength(0);
 await review.press('Enter');
 await expect(checked).toBeChecked();
 await expect(action).toHaveAccessibleName('Sign & prepare export');
 await expect(action).toBeEnabled();
 expect(await action.evaluate((node,previous)=>node===previous,original)).toBe(true);
 const readyPosition=await actionPosition();
 expect(Math.abs(readyPosition[0]-position[0])).toBeLessThanOrEqual(1);
 expect(Math.abs(readyPosition[1]-position[1])).toBeLessThanOrEqual(1);
 await action.press('Enter');
 await expect.poll(()=>signCommands().map(({payload})=>({
  actionId:payload.actionId,payload:payload.payload,dataRevisions:payload.dataRevisions,
 }))).toEqual([{actionId:'sign',payload:{name:'Alex Morgan',email:'alex@studio.example',signature:mark,accepted:true},dataRevisions:{}}]);

 await signature.press('Enter');
 await well.getByRole('button',{name:'Clear',exact:true}).press('Enter');
 await expect(signature).toHaveAccessibleDescription('Needs input');
 await expect.poll(()=>host.snapshot.userStates[0].values.signature).toBeNull();
 await review.press('Enter');
 await expect(checked).toBeChecked();
 await expect(action).toHaveAccessibleName('Add signature');
 await expect(action).toBeEnabled();
 expect(await action.evaluate((node,previous)=>node===previous,original)).toBe(true);
 await action.press('Enter');
 await focusSignature();
 expect(signCommands()).toHaveLength(1);
 await expect(preview).toHaveAttribute('data-preview-state','ready');
 expect(await preview.locator('canvas').evaluate((node,previous)=>node===previous,canvas)).toBe(true);
 const finalDimensions=await preview.boundingBox();
 expect([finalDimensions!.width,finalDimensions!.height]).toEqual([dimensions!.width,dimensions!.height]);
 expect(pdfReads()).toBe(1);
 expect(pngs.size).toBe(0);
});

test('desktop saved agreement keeps a malformed restored mark out of the signing action',async({page})=>{
 const {host}=await agreementFixture(page,'off',snapshot=>{
  Object.assign(snapshot.userStates[0].values,{step:'review',accepted:true,signature:{kind:'drawn',points:[{x:1.1,y:.3},{x:.7,y:.6}]}});
 },'error');
 const rail=page.getByRole('navigation',{name:'Document fields',exact:true});
 const signature=rail.getByRole('button',{name:'Go to Signature',exact:true});
 const action=page.getByRole('button',{name:'Add signature',exact:true});
 await expect(signature).toHaveAccessibleDescription('Needs input');
 await expect(rail).toHaveAccessibleDescription('2 of 3 filled');
 await expect(action).toBeEnabled();
 await action.press('Enter');
 await expect(signature).toHaveAttribute('aria-current','step');
 await expect(signature).toBeFocused();
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});

test('desktop nonmatching agreement keeps the authored form behavior',async({page})=>{
 const {host}=await agreementFixture(page,'off',snapshot=>{
  const preview=snapshot.artifacts[0].spec!.elements.pdf;
  preview.props.activeFieldStateKey='independentStep';
  snapshot.userStates[0].values.step='review';
 });
 const form=page.getByRole('group',{name:'Review',exact:true}).locator('form');
 const checked=form.getByRole('checkbox',{name:'I have reviewed these details',exact:true});
 const action=form.getByRole('button',{name:'Sign & prepare export',exact:true});
 await expect(form.getByRole('button',{name:'Add signature',exact:true})).toHaveCount(0);
 await expect(action).toBeDisabled();
 await checked.check();
 await expect(action).toBeEnabled();
 await action.press('Enter');
 await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').map(({payload})=>payload.payload))
  .toEqual([{name:'Alex Morgan',email:'alex@studio.example',accepted:true}]);
});

test('desktop saved agreement prevents signing if the mark clears while its journal flush waits',async({page})=>{
 const initialMark={kind:'drawn',points:[{x:.2,y:.4},{x:.7,y:.6}]};
 const {host}=await agreementFixture(page,'off',snapshot=>{
  Object.assign(snapshot.userStates[0].values,{step:'review',signature:initialMark});
 });
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 let waiting=false;
 await page.route('**/api/commands',async route=>{
  const {type,payload}=route.request().postDataJSON();
  if(!waiting&&type==='state.save'&&payload.values.accepted===true&&payload.values.signature?.kind==='drawn'){
   waiting=true;
   await gate;
  }
  return route.fallback();
 });
 const rail=page.getByRole('navigation',{name:'Document fields',exact:true});
 const signature=rail.getByRole('button',{name:'Go to Signature',exact:true});
 const review=rail.getByRole('button',{name:'Go to Review',exact:true});
 const form=page.locator('.task-step-content > [aria-label="Review"] form');
 const checked=form.getByRole('checkbox',{name:'I have reviewed these details',exact:true});
 const action=form.getByRole('button');
 const well=page.getByRole('region',{name:'Add your signature',exact:true});
 const signCommands=()=>host.commands.filter(command=>command.type==='action.submit');
 try{
  await checked.check();
  await expect(action).toHaveAccessibleName('Sign & prepare export');
  await expect(action).toBeEnabled();
  await action.press('Enter');
  await expect(form).toHaveAttribute('aria-busy','true');
  await expect.poll(()=>waiting).toBe(true);
  await signature.press('Enter');
  await well.getByRole('button',{name:'Draw',exact:true}).press('Enter');
  await well.getByRole('button',{name:'Clear',exact:true}).press('Enter');
  await expect(signature).toHaveAccessibleDescription('Needs input');
  expect(signCommands()).toHaveLength(0);
  await review.press('Enter');
  await expect(review).toHaveAttribute('aria-current','step');
  release();
  await expect(form).toHaveAttribute('aria-busy','false');
  await expect.poll(()=>host.snapshot.userStates[0].values.signature).toBeNull();
  expect(signCommands()).toHaveLength(0);
  await expect(checked).toBeChecked();
  const error=form.getByRole('alert');
  await expect(error).toHaveText('The signature or review changed. Review the current details and try again.');
  await expect(error).toBeFocused();
  await expect(action).toHaveAccessibleName('Add signature');
  await expect(action).toBeEnabled();
 }finally{release();}
});

test('desktop linked agreement removes a revoked saved signature from both previews',async({page})=>{
 const colors=[[30,92,140],[112,37,160],[151,42,95]] as const;
 const pngs=(await page.evaluate(source=>source.map(rgb=>{
  const canvas=document.createElement('canvas');canvas.width=16;canvas.height=8;
  const context=canvas.getContext('2d')!;
  context.fillStyle=`rgb(${rgb.join(',')})`;
  context.fillRect(0,0,8,4);context.fillRect(8,4,8,4);
  return canvas.toDataURL('image/png').split(',')[1];
 }),colors)).map(source=>Buffer.from(source,'base64'));
 const snapshot=agreementSnapshot('off');
 const resourceId='test-pattern-png';
 const mark={kind:'image',resourceId};
 Object.assign(snapshot.userStates[0].values,{step:'review',accepted:true,signature:mark});
 const grant={id:resourceId,threadId:'task-thread',kind:'attachment' as const,path:'C:/synthetic-recording/test-pattern.png',label:'test-pattern.png',writable:false,createdAt:'2026-11-01T00:00:00Z',identity:{dev:'1',ino:'20'}};
 snapshot.resources.push(grant);
 const draft=await holdAgreementDraft(page);
 const host=await signingFixture(page,undefined,{}, {snapshot,pages:2});
 const pngRequests:number[]=[];
 let supplied=0;
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await page.route('**/api/resources/test-pattern-png/content*',route=>{
  const granted=snapshot.resources.some(resource=>resource.id===resourceId&&resource.threadId==='task-thread');
  pngRequests.push(granted?supplied:-1);
  return granted?route.fulfill({contentType:'image/png',body:pngs[supplied]}):route.fulfill({status:403});
 });
 await page.setViewportSize({width:1920,height:1080});
 await page.emulateMedia({reducedMotion:'no-preference'});
 await page.goto('/');
 expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);

 const preview=page.locator('.document-preview'),canvas=preview.locator('canvas');
 const source=preview.getByRole('link',{name:'Open source PDF',exact:true});
 const mask=preview.locator('.document-signature-overlay[data-revoked-signature]');
 const action=page.locator('.surface-form button.primary');
 const rail=page.getByRole('navigation',{name:'Document fields',exact:true});
 const signature=rail.getByRole('button',{name:'Go to Signature',exact:true});
 const review=rail.getByRole('button',{name:'Go to Review',exact:true});
 const well=page.getByRole('region',{name:'Add your signature',exact:true});
 const image=page.locator('.signature-pad img[alt="Selected visual signature"]');
 const unavailable=well.getByRole('status').filter({hasText:'Saved signature unavailable.'});
 const raster=()=>canvas.evaluate((node:HTMLCanvasElement,targets)=>{
  const pixels=node.getContext('2d')!.getImageData(0,0,node.width,node.height).data;
  const counts=targets.map(()=>0);
  for(let i=0;i<pixels.length;i+=4)targets.forEach(([red,green,blue],index)=>{
   if(Math.abs(pixels[i]-red)<8&&Math.abs(pixels[i+1]-green)<8&&Math.abs(pixels[i+2]-blue)<8)counts[index]++;
  });
  return counts;
 },colors);
 const imagePixel=()=>image.evaluate((node:HTMLImageElement)=>{
  if(!node.complete||!node.naturalWidth)return null;
  const sample=document.createElement('canvas');sample.width=node.naturalWidth;sample.height=node.naturalHeight;
  const context=sample.getContext('2d')!;
  context.drawImage(node,0,0);
  return [...context.getImageData(2,2,1,1).data];
 });
 const size=()=>canvas.evaluate((node:HTMLCanvasElement)=>[node.width,node.height]);
 const follow=preview.getByRole('button',{name:'Focus active PDF field',exact:true});

 try{
  await expect(action).toHaveAccessibleName('Sign & prepare export');
  await expect(signature).toHaveAccessibleDescription('Filled');
  await expect(preview).toHaveAttribute('data-preview-state','ready',{timeout:20000});
  await expect.poll(async()=>(await raster())[0]).toBeGreaterThan(100);
  await expect(image).toHaveCount(1);
  await expect.poll(imagePixel).toEqual([...colors[0],255]);
  const mounted=await canvas.elementHandle(),originalSource=await source.elementHandle();
  const dimensions=await size();

  await draft.arm();
  snapshot.resources=snapshot.resources.filter(resource=>resource.id!==resourceId);
  await host.publish();
  await expect(action).toHaveAccessibleName('Add signature');
  await expect(signature).toHaveAccessibleDescription('Needs input');
  await expect.poll(draft.held).toBe(true);
  await expect(mask).toBeVisible();
  await expect(mask.locator('rect[fill=white]')).toHaveCount(1);
  await expect(mask.locator('image,polyline,text')).toHaveCount(0);
  const cover=await mask.evaluate(node=>{
   const box=node.getBoundingClientRect(),frame=node.closest('.document-preview-page')!.getBoundingClientRect();
   const expected={left:frame.left+frame.width*76/612,right:frame.left+frame.width*376/612,
    top:frame.top+frame.height*(792-274)/792,bottom:frame.top+frame.height*(792-214)/792};
   return {margins:[expected.left-box.left,box.right-expected.right,expected.top-box.top,box.bottom-expected.bottom],
    fill:getComputedStyle(node.querySelector('rect')!).fill,opacity:getComputedStyle(node).opacity,animations:node.getAnimations({subtree:true}).length};
  });
  expect(cover).toMatchObject({fill:'rgb(255, 255, 255)',opacity:'1',animations:0});
  for(const margin of cover.margins){
   expect(margin).toBeGreaterThanOrEqual(-.1);
   expect(margin).toBeLessThanOrEqual(2);
  }
  expect((await raster())[0]).toBeGreaterThan(100);
  expect(await canvas.evaluate((node,previous)=>node===previous,mounted)).toBe(true);
  await expect(image).toHaveCount(0);

  await draft.release();
  await expect.poll(raster).toEqual([0,0,0]);
  await expect(preview).toHaveAttribute('data-preview-state','ready');
  await expect(mask).toHaveCount(0);
  expect(await size()).toEqual(dimensions);
  expect(await canvas.evaluate((node,previous)=>node===previous,mounted)).toBe(true);
  expect(await source.evaluate((node,previous)=>node===previous,originalSource)).toBe(true);

  await signature.press('Enter');
  await expect(signature).toBeFocused();
  await expect(unavailable).toHaveText('Saved signature unavailable.');
  await expect(image).toHaveCount(0);
  await expect.poll(()=>activeSignatureBox(preview)).toEqual({width:490,height:76});
  await expect(follow).toHaveAttribute('aria-pressed','true');

  supplied=1;
  snapshot.resources.push({...grant});
  await host.publish();
  await expect(signature).toHaveAccessibleDescription('Filled');
  await expect(image).toBeVisible();
  await expect.poll(imagePixel).toEqual([...colors[1],255]);
  await expect.poll(async()=>{
   const [obsolete,current,future]=await raster();
   return {noObsolete:obsolete===0&&future===0,painted:current>100};
  }).toEqual({noObsolete:true,painted:true});
  await expect(unavailable).toHaveCount(0);
  await expect(signature).toBeFocused();
  await expect(follow).toHaveAttribute('aria-pressed','true');

  supplied=2;
  snapshot.resources=snapshot.resources.map(resource=>resource.id===resourceId?{...grant,identity:{dev:'1',ino:'21'}}:resource);
  await host.publish();
  await expect.poll(imagePixel).toEqual([...colors[2],255]);
  await expect.poll(async()=>{
   const [obsolete,previous,current]=await raster();
   return {noObsolete:obsolete===0&&previous===0,painted:current>100};
  }).toEqual({noObsolete:true,painted:true});
  await expect(preview).toHaveAttribute('data-preview-state','ready');
  await expect(mask).toHaveCount(0);
  await expect(signature).toBeFocused();
  await expect(follow).toHaveAttribute('aria-pressed','true');
  await expect.poll(()=>activeSignatureBox(preview)).toEqual({width:490,height:76});
  await review.press('Enter');
  await expect(action).toHaveAccessibleName('Sign & prepare export');
  await expect(page.getByRole('checkbox',{name:'I have reviewed these details',exact:true})).toBeChecked();
  expect(snapshot.userStates[0].values.signature).toEqual(mark);
  expect(await canvas.evaluate((node,previous)=>node===previous,mounted)).toBe(true);
  expect(await source.evaluate((node,previous)=>node===previous,originalSource)).toBe(true);
  expect(host.downloads()).toBe(1);
  expect(pngRequests).toEqual(expect.arrayContaining([0,1,2]));
  expect(pngRequests).not.toContain(-1);
  expect(host.commands.filter(command=>command.type==='action.submit'||command.type==='resource.upload')).toEqual([]);
 }finally{await draft.release();}
});

test('desktop linked agreement keeps the local image pending from upload receipt to grant projection',async({page})=>{
 const snapshot=agreementSnapshot('off');
 snapshot.userStates[0].values.step='signature';
 const resourceId='fixture-new-mark',mark={kind:'image',resourceId};
 const grant={id:resourceId,threadId:'task-thread',kind:'attachment' as const,path:'C:/synthetic-recording/new-mark.png',label:'new-mark.png',writable:false,createdAt:'2026-11-01T00:00:00Z',identity:{dev:'1',ino:'20'}};
 const host=await signingFixture(page,undefined,{}, {snapshot,pages:2});
 let releaseReceipt!:()=>void,releaseImage!:()=>void;
 const receiptGate=new Promise<void>(resolve=>{releaseReceipt=resolve;});
 const imageGate=new Promise<void>(resolve=>{releaseImage=resolve;});
 await page.route('**/api/resources/fixture-new-mark/content*',async route=>{
  await imageGate;
  return route.fallback();
 });
 const uploads:Buffer[]=[];
 await page.route('**/api/commands',async route=>{
  const {id,type,payload}=route.request().postDataJSON();
  if(type!=='resource.upload')return route.fallback();
  const bytes=Buffer.from(payload.base64,'base64');
  uploads.push(bytes);
  await receiptGate;
  host.images.set(resourceId,bytes);
  return route.fulfill({json:{commandId:id,seq:snapshot.seq,result:grant}});
 });
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await page.setViewportSize({width:1920,height:1080});
 await page.goto('/');
 expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
 const preview=page.locator('.document-preview'),canvas=preview.locator('canvas');
 const signature=page.getByRole('button',{name:'Go to Signature',exact:true});
 const well=page.getByRole('region',{name:'Add your signature',exact:true});
 const image=well.getByRole('img',{name:'Selected visual signature',exact:true});
 const saving=well.getByText('Saving signature…',{exact:true});
 const unavailable=well.getByText('Saved signature unavailable.',{exact:true});
 await expect(preview).toHaveAttribute('data-preview-state','ready');
 const mounted=await canvas.elementHandle();
 await expect(image).toBeVisible();
 await well.evaluate(node=>{
  const result={unavailable:false,blank:false};
  Object.assign(window,{signatureProjectionTrail:result});
  new MutationObserver(()=>{
   if([...node.querySelectorAll('[role=status]')].some(status=>status.textContent==='Saved signature unavailable.'))result.unavailable=true;
   if(!node.querySelector('img[alt="Selected visual signature"]')?.getAttribute('src'))result.blank=true;
  }).observe(node,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['src']});
 });
 try{
  await well.getByRole('button',{name:'Use this signature',exact:true}).press('Enter');
  await expect(saving).toBeVisible();
  await expect.poll(()=>uploads.length).toBe(1);
  const receipt=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands'&&
   response.request().postDataJSON()?.type==='resource.upload');
  releaseReceipt();
  await receipt;
  await expect.poll(()=>snapshot.userStates[0].values.signature).toEqual(mark);
  expect(snapshot.resources.some(resource=>resource.id===resourceId)).toBe(false);
  await expect(signature).toHaveAccessibleDescription('Needs input');
  expect.soft(await image.isVisible()).toBe(true);
  expect.soft(await saving.isVisible()).toBe(true);
  expect.soft(await unavailable.count()).toBe(0);

  const expectedImage=`data:image/png;base64,${uploads[0].toString('base64')}`;
  const showsExpectedImage=()=>image.evaluateAll((images,src)=>
   images.length===1&&images[0].getAttribute('src')===src&&(images[0] as HTMLImageElement).naturalWidth>0,expectedImage);
  snapshot.resources.push(grant);
  await host.publish();
  await expect(signature).toHaveAccessibleDescription('Filled');
  await expect(saving).toHaveCount(0);
  // If the authorized reader requests PNG bytes, keep that request held through a paint.
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  expect.soft(await image.isVisible()).toBe(true);
  expect.soft(await showsExpectedImage()).toBe(true);
  releaseImage();
  await expect(image).toBeVisible();
  await expect.poll(showsExpectedImage).toBe(true);
  await expect(unavailable).toHaveCount(0);
  await expect(preview).toHaveAttribute('data-preview-state','ready');
  expect(await page.evaluate(()=>(window as unknown as {signatureProjectionTrail:{unavailable:boolean;blank:boolean}}).signatureProjectionTrail))
   .toEqual({unavailable:false,blank:false});
  expect(await canvas.evaluate((node,previous)=>node===previous,mounted)).toBe(true);
  expect(host.downloads()).toBe(1);
  expect(uploads).toHaveLength(1);
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
 }finally{releaseReceipt();releaseImage();}
});

async function signatureRecoveryFixture(page:Page,motion:Motion='off',name='Alex Morgan'){
 const png=Buffer.from(await page.evaluate(()=>{
  const canvas=document.createElement('canvas');canvas.width=16;canvas.height=8;
  const context=canvas.getContext('2d')!;
  context.fillStyle='#1e5c8c';context.fillRect(0,0,8,4);context.fillRect(8,4,8,4);
  return canvas.toDataURL('image/png').split(',')[1];
 }),'base64');
 const snapshot=agreementSnapshot(motion);
 const resourceId='fixture-recovery-mark',mark={kind:'image',resourceId};
 const grant={id:resourceId,threadId:'task-thread',kind:'attachment' as const,path:'C:/synthetic-recording/recovery-mark.png',label:'recovery-mark.png',writable:false,createdAt:'2026-11-01T00:00:00Z',identity:{dev:'1',ino:'20'}};
 Object.assign(snapshot.userStates[0].values,{step:'review',name,accepted:true,signature:mark});
 snapshot.resources.push(grant);
 const host=await signingFixture(page,undefined,{}, {snapshot,pages:2});
 host.images.set(resourceId,png);
 const uploads:Buffer[]=[];
 const replacement={...grant,id:'fixture-replacement-mark',path:'C:/synthetic-recording/replacement.png',label:'replacement.png',identity:{dev:'1',ino:'21'}};
 await page.route('**/api/commands',route=>{
  const {id,type,payload}=route.request().postDataJSON();
  if(type!=='resource.upload')return route.fallback();
  const image=Buffer.from(payload.base64,'base64');
  uploads.push(image);
  host.images.set(replacement.id,image);
  snapshot.resources.push(replacement);
  return route.fulfill({json:{commandId:id,seq:snapshot.seq,result:replacement}});
 });
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await page.route('**/api/resources/fixture-recovery-mark/content*',route=>snapshot.resources.some(resource=>resource.id===resourceId)
  ?route.fallback():route.fulfill({status:403}));
 await page.setViewportSize({width:1920,height:1080});
 await page.emulateMedia({reducedMotion:motion==='reduced'?'reduce':'no-preference'});
 await page.goto('/');
 expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
 const preview=page.locator('.document-preview');
 await expect(preview).toHaveAttribute('data-preview-state','ready');
 const canvas=await preview.locator('canvas').elementHandle();
 const signature=page.getByRole('button',{name:'Go to Signature',exact:true});
 await expect(signature).toHaveAccessibleDescription('Filled');
 snapshot.resources=snapshot.resources.filter(resource=>resource.id!==resourceId);
 await host.publish();
 await page.getByRole('button',{name:'Add signature',exact:true}).press('Enter');
 await expect(signature).toBeFocused();
 await expect(signature).toHaveAccessibleDescription('Needs input');
 const well=page.getByRole('region',{name:'Add your signature',exact:true});
 await expect(well.getByText('Saved signature unavailable.',{exact:true})).toBeVisible();
 await page.evaluate(()=>document.fonts.ready);
 return {host,preview,canvas,signature,well,snapshot,grant,mark,uploads,replacement};
}

for(const motion of ['full','reduced','off'] as const)test(`desktop linked agreement opens a replacement signature from compact recovery (${motion})`,async({page})=>{
 await page.addInitScript(()=>{
  const reveals:StepCue[]=[];
  Object.assign(window,{recoveryReveals:reveals});
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   if(this.matches('.signature-image-preview')&&Array.isArray(frames))reveals.push({
    duration:Number(animation.effect?.getTiming().duration),properties:[...new Set(frames.flatMap(frame=>Object.keys(frame)))],
   });
   return animation;
  };
 });
 const {host,preview,canvas,signature,well,snapshot,mark,grant,uploads,replacement}=await signatureRecoveryFixture(page,motion);
 const choices=well.getByRole('group',{name:'Signature input method',exact:true});
 const status=well.getByRole('status');
 await expect(status).toHaveText('Saved signature unavailable.');
 await expect(choices.getByRole('button')).toHaveText(['Generate','Draw','Upload PNG']);
 await expect(choices.getByRole('button',{pressed:true})).toHaveCount(0);
 await expect(well.locator('.signature-well')).toBeHidden();
 await expect(well.getByRole('button',{name:'Another style',exact:true})).toHaveCount(0);
 await expect(well.getByRole('button',{name:'Edit name',exact:true})).toHaveCount(0);
 await expect(well.getByText('Signature help',{exact:true})).toHaveCount(0);
 const compact=(await well.boundingBox())!;
 expect(compact.height).toBeLessThanOrEqual(125);
 expect((await status.boundingBox())!.y).toBeLessThan((await choices.boundingBox())!.y);
 const stage=page.locator('.task-step-content');
 await expect(stage).toHaveAttribute('data-height-phase','settled');

 const generate=choices.getByRole('button',{name:'Generate',exact:true});
 await expect(generate).toBeEnabled();
 await generate.press('Enter');
 const image=well.getByRole('img',{name:'Selected visual signature',exact:true});
 const use=well.getByRole('button',{name:'Use this signature',exact:true});
 await expect(image).toBeVisible();
 await expect(use).toBeFocused();
 await expect(signature).toHaveAttribute('aria-current','step');
 await expect(signature).toHaveAccessibleDescription('Needs input');
 await expect(stage).toHaveAttribute('data-height-phase','settled');
 expect((await well.boundingBox())!.height).toBeGreaterThan(compact.height);
 await expect.poll(()=>activeSignatureBox(preview)).toEqual({width:490,height:76});
 const readDecodedImage=()=>image.evaluate(node=>
  node instanceof HTMLImageElement&&node.complete&&node.naturalWidth>0?node.getAttribute('src'):null);
 await expect.poll(readDecodedImage).not.toBeNull();
 const originalPreview=await readDecodedImage();
 const reveals=()=>page.evaluate(()=>(window as unknown as {recoveryReveals:StepCue[]}).recoveryReveals);
 if(motion==='full'){
  await expect.poll(reveals).toEqual([{duration:550,properties:['clipPath','opacity','offset']}]);
 }else expect(await reveals()).toEqual([]);
 expect(snapshot.userStates[0].values.signature).toEqual(mark);
 expect(uploads).toHaveLength(0);

 await well.getByRole('button',{name:'Another style',exact:true}).press('Enter');
 await expect.poll(async()=>{
  const current=await readDecodedImage();
  return current!==null&&current!==originalPreview;
 }).toBe(true);
 const restyled=await readDecodedImage();
 await well.getByRole('button',{name:'Edit name',exact:true}).press('Enter');
 await well.getByRole('textbox',{name:'Type your name',exact:true}).fill('Alex Example');
 await expect.poll(async()=>{
  const current=await readDecodedImage();
  return current!==null&&current!==restyled;
 }).toBe(true);
 await use.focus();
 const candidate=(await readDecodedImage())!;
 expect(snapshot.userStates[0].values.signature).toEqual(mark);
 expect(uploads).toHaveLength(0);

 await well.evaluate((node,expected)=>{
  const result={changed:false};
  Object.assign(window,{recoveryCandidateTrail:result});
  new MutationObserver(()=>{
   if(node.querySelector('img[alt="Selected visual signature"]')?.getAttribute('src')!==expected)result.changed=true;
  }).observe(node,{childList:true,subtree:true,attributes:true,attributeFilter:['src']});
 },candidate);
 snapshot.resources.push({...grant});
 await host.publish();
 await expect(signature).toHaveAccessibleDescription('Filled');
 await expect(use).toBeFocused();
 // The authorized old mark has repainted in the document, but the Pad still displays the candidate.
 await expect.poll(()=>preview.locator('canvas').evaluate((node:HTMLCanvasElement)=>{
  const pixels=node.getContext('2d')!.getImageData(0,0,node.width,node.height).data;
  let original=0;
  for(let i=0;i<pixels.length;i+=4)if(pixels[i]>23&&pixels[i]<40&&pixels[i+1]>80&&pixels[i+1]<105&&pixels[i+2]>120&&pixels[i+2]<155)original++;
  return original;
 })).toBeGreaterThan(100);
 await expect(preview).toHaveAttribute('data-preview-state','ready');
 expect(await image.evaluate((node,expected)=>node.getAttribute('src')===expected,candidate)).toBe(true);
 expect(await page.evaluate(()=>(window as unknown as {recoveryCandidateTrail:{changed:boolean}}).recoveryCandidateTrail.changed)).toBe(false);
 expect(snapshot.userStates[0].values.signature).toEqual(mark);
 expect(uploads).toHaveLength(0);

 await use.press('Enter');
 await expect.poll(()=>uploads.length).toBe(1);
 expect(uploads[0].equals(Buffer.from(candidate.split(',')[1],'base64'))).toBe(true);
 await expect.poll(()=>snapshot.userStates[0].values.signature).toEqual({kind:'image',resourceId:replacement.id});
 await expect(use).toHaveCount(0);
 await expect(generate).toBeFocused();
 await expect(preview).toHaveAttribute('data-preview-state','ready');
 await expect.poll(()=>activeSignatureBox(preview)).toEqual({width:490,height:76});
 if(motion==='off'){
  await expect(signature).toHaveAccessibleDescription('Filled');
  snapshot.resources=snapshot.resources.filter(resource=>resource.id!==replacement.id);
  await host.publish();
  await expect(status).toHaveText('Saved signature unavailable.');
  await expect(signature).toHaveAccessibleDescription('Needs input');
  await expect(well.locator('.signature-well')).toBeHidden();
  await expect(choices.getByRole('button',{pressed:true})).toHaveCount(0);
  expect((await well.boundingBox())!.height).toBeLessThanOrEqual(125);
  expect(snapshot.userStates[0].values.signature).toEqual({kind:'image',resourceId:replacement.id});
  expect(uploads).toHaveLength(1);
 }
 expect(await preview.locator('canvas').evaluate((node,prior)=>node===prior,canvas)).toBe(true);
 expect(host.downloads()).toBe(1);
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});

for(const method of ['Draw','Upload PNG'] as const)test(`desktop linked signature recovery focuses the existing ${method} editor`,async({page})=>{
 const {host,preview,canvas,signature,well,snapshot,mark,uploads,grant}=await signatureRecoveryFixture(page);
 const choices=well.getByRole('group',{name:'Signature input method',exact:true});
 await choices.getByRole('button',{name:method,exact:true}).press('Enter');
 const editor=method==='Draw'?well.getByRole('application',{name:'Draw visual signature',exact:true}):well.getByLabel('Upload PNG signature',{exact:true});
 await expect(editor).toBeFocused();
 await expect(well.getByRole('img',{name:'Selected visual signature',exact:true})).toHaveCount(0);
 await expect(signature).toHaveAttribute('aria-current','step');
 await expect(signature).toHaveAccessibleDescription('Needs input');
 if(method==='Draw'){
  snapshot.resources.push({...grant});
  await host.publish();
  await expect(signature).toHaveAccessibleDescription('Filled');
  await expect(editor).toBeFocused();
  const generate=choices.getByRole('button',{name:'Generate',exact:true});
  await expect(generate).toBeEnabled();
  await generate.press('Enter');
  await expect(well.getByRole('button',{name:'Use this signature',exact:true})).toBeFocused();
  await expect(well.getByRole('img',{name:'Selected visual signature',exact:true})).toBeVisible();
 }
 expect(snapshot.userStates[0].values.signature).toEqual(mark);
 expect(uploads).toHaveLength(0);
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
 expect(await preview.locator('canvas').evaluate((node,prior)=>node===prior,canvas)).toBe(true);
 expect(host.downloads()).toBe(1);
});

test('desktop linked signature recovery focuses the blank name before generating a local preview',async({page})=>{
 const {host,preview,canvas,signature,well,snapshot,mark,uploads}=await signatureRecoveryFixture(page,'off','');
 const generate=well.getByRole('button',{name:'Generate',exact:true});
 await expect(generate).toBeEnabled();
 await generate.press('Enter');
 const name=well.getByRole('textbox',{name:'Type your name',exact:true});
 const use=well.getByRole('button',{name:'Use this signature',exact:true});
 await expect(name).toBeFocused();
 await expect(name).toHaveValue('');
 await expect(use).toHaveCount(0);
 await name.fill('Alex Example');
 await expect(use).toBeEnabled();
 await expect(well.getByRole('img',{name:'Selected visual signature',exact:true})).toBeVisible();
 await expect(signature).toHaveAccessibleDescription('Needs input');
 expect(snapshot.userStates[0].values.signature).toEqual(mark);
 expect(uploads).toHaveLength(0);
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
 expect(await preview.locator('canvas').evaluate((node,prior)=>node===prior,canvas)).toBe(true);
 expect(host.downloads()).toBe(1);
});

test('desktop saved agreement retains signature focus when a pending PDF edit commits with motion off',async({page})=>{
 const draft=await holdAgreementDraft(page);
 const {host,preview,pdfReads}=await agreementFixture(page,'off');
 const canvas=await preview.locator('canvas').elementHandle();
 try{
  await page.getByRole('button',{name:'Next step',exact:true}).press('Enter');
  await draft.arm();
  await page.getByRole('radio',{name:/^Personal/}).check();
  await expect.poll(draft.held).toBe(true);
  await expect(preview).toHaveAttribute('data-preview-state','updating');
  await page.getByRole('button',{name:'Previous step',exact:true}).press('Enter');
  await page.getByRole('button',{name:'Go to Signature',exact:true}).press('Enter');
  await expect(page.getByRole('img',{name:'Selected visual signature',exact:true})).toBeVisible();
  await expect.poll(()=>activeSignatureBox(preview)).toEqual({width:490,height:76});
  await draft.release();
  await expect(preview).toHaveAttribute('data-preview-state','ready');
  await expect(preview.getByRole('button',{name:'Focus active PDF field',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect.poll(()=>activeSignatureBox(preview)).toEqual({width:490,height:76});
  expect(await preview.locator('canvas').evaluate((node,prior)=>node===prior,canvas)).toBe(true);
  await expect.poll(()=>host.snapshot.userStates[0].values.email).toBe('alex@home.example');
  expect(pdfReads()).toBe(1);
  expect(host.commands.filter(command=>command.type==='action.submit')).toEqual([]);
 }finally{await draft.release();}
});
