import { test, expect, type Page, type Route } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import type { HostCommand, TaskMemory as Note } from '../../packages/contracts';
import type { MemoryFixture, Setup } from './fixtures/memory-recovery';

declare global { interface Window { memoryFixture: MemoryFixture; memoryMotionEvents?: { animationName: string; className: string; key: string }[] } }
const savedKey = 'memory-draft:thread-a:saved:decision', createKey = 'memory-draft:thread-a:create';
const draft = { key: 'decision', content: 'Recovered exact draft.\nSecond line.', baseRevision: 2 };
const note = (key = 'decision', revision = 3, threadId = 'thread-a'): Note => ({ id: `${threadId}:${key}`, threadId, key, content: 'Saved decision.', revision, author: 'user', updatedAt: '2026-11-07T00:00:00Z' });
const audits = new WeakMap<Page, { blocked: string[]; errors: string[] }>();
test.afterEach(async ({ page }) => { const audit = audits.get(page); if (audit) { expect(audit.blocked).toEqual([]); expect(audit.errors).toEqual([]); } });
async function mount(page: Page, setup: Setup = {}, respond?: (route: Route, command: HostCommand) => Promise<void>) {
  const commands: HostCommand[] = [], blocked: string[] = [], errors: string[] = []; audits.set(page, { blocked, errors });
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(value => Object.assign(window, { memorySetup: value }), setup);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:5816') { blocked.push(url.href); await route.abort(); return; }
    if (!url.pathname.startsWith('/api/')) { await route.continue(); return; }
    if (url.pathname === '/api/bootstrap') { await route.fulfill({ json: { csrfToken: 'synthetic-memory-csrf' } }); return; }
    if (url.pathname === '/api/commands') {
      const command = route.request().postDataJSON() as HostCommand;
      if (!['memory.save', 'memory.delete'].includes(command.type)) { blocked.push(command.type); await route.abort(); return; }
      expect(route.request().headers()['x-harness-csrf']).toBe('synthetic-memory-csrf'); commands.push(command);
      if (respond) await respond(route, command);
      else await route.fulfill({ json: { commandId: command.id, seq: 2, result: { ...note(String(command.payload.key), Number(command.payload.baseRevision) + 1), ...command.payload, revision: Number(command.payload.baseRevision) + 1 } } });
      return;
    }
    blocked.push(url.href); await route.abort();
  });
  await page.goto('/tests/e2e/fixtures/memory-recovery.html');
  await expect(page.getByRole('region', { name: 'Notes', exact: true })).toBeVisible();
  return commands;
}
const editor = (page: Page) => page.getByRole('textbox', { name: 'Note content: decision', exact: true });
const held = (page: Page, key = savedKey) => expect.poll(() => page.evaluate(key => window.memoryFixture.held().includes(key), key)).toBe(true);
const release = (page: Page, key = savedKey, fail = false) => page.evaluate(({ key, fail }) => window.memoryFixture.release(key, fail), { key, fail });
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

test('Thread memory empty state guides the first note (issue #3874)', async ({page}) => {
  const commands = await mount(page, {notes: []});
  const empty = page.locator('.memory-empty');
  await expect(empty).toBeVisible();
  await expect(empty).toContainText('Write down something the agent should remember in this thread.');
  const addVisible = empty.getByRole('button', {name: 'Add note', exact: true});
  await expect(addVisible).toBeVisible();
  // pointer activation of the empty-state control opens the create form, hides the empty state, focuses the name
  await addVisible.click();
  await expect(empty).toHaveCount(0);
  const keyInput = page.getByRole('textbox', {name: 'Name', exact: true});
  await expect(keyInput).toBeFocused();
  // cancel path: collapse returns the empty state unconditionally
  await page.keyboard.press('Escape');
  await expect(empty).toBeVisible();
  // keyboard activation of the empty-state control
  await addVisible.focus();
  await page.keyboard.press('Enter');
  await expect(empty).toHaveCount(0);
  await expect(keyInput).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(empty).toBeVisible();
  await addVisible.click();
  await expect(keyInput).toBeFocused();
  // save the first note: command sent, and once published the empty state stays gone
  await keyInput.fill('first');
  await page.getByRole('textbox', {name: 'Note content: new thread note', exact: true}).fill('Durable decision.');
  await page.getByRole('button', {name: 'Add note', exact: true}).click();
  await expect.poll(() => commands.filter(command => command.type === 'memory.save').length).toBe(1);
  await page.evaluate(saved => window.memoryFixture.publish([saved]), note('first', 1));
  await expect(page.locator('.memory-empty')).toHaveCount(0);
  // deleting the last note reappears the empty state immediately
  const row = page.locator('.memory-note').filter({has: page.getByRole('textbox', {name: 'Note content: first', exact: true})});
  await row.getByRole('button', {name: 'Forget first', exact: true}).click();
  await row.getByRole('button', {name: /Confirm forget first/, exact: false}).click();
  await expect.poll(() => commands.filter(command => command.type === 'memory.delete').length).toBe(1);
  await page.evaluate(() => window.memoryFixture.publish([]));
  await expect(page.locator('.memory-empty')).toBeVisible();
});

test('Thread memory empty state fits a 320px layout without horizontal overflow (issue #3874)', async ({page}) => {
  await page.setViewportSize({width: 320, height: 800});
  await mount(page, {notes: []});
  const empty = page.locator('.memory-empty');
  await expect(empty).toBeVisible();
  const metrics = await empty.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return {right: rect.right, scrollWidth: document.documentElement.scrollWidth, viewport: window.innerWidth};
  });
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.viewport + 1);
  expect(metrics.right).toBeLessThanOrEqual(metrics.viewport + 1);
  await expect(empty.getByRole('button', {name: 'Add note', exact: true})).toBeVisible();
});

for(const mode of ['normal','reduce','data-reduced','off'] as const)test(`Thread memory entry motion follows the ${mode} policy`,async({page})=>{
  await page.setViewportSize({width:480,height:700});
  await page.emulateMedia({reducedMotion:mode==='reduce'?'reduce':'no-preference'});
  const reduced=mode==='reduce'||mode==='data-reduced';
  let attempts=0;
  await page.addInitScript(()=>{
    window.memoryMotionEvents=[];
    window.addEventListener('animationstart',event=>{
      const animation=event as AnimationEvent,target=event.target;
      if(!(target instanceof Element)||!target.matches('.memory-note')||!['memory-in','memory-fade'].includes(animation.animationName))return;
      window.memoryMotionEvents?.push({animationName:animation.animationName,className:String(target.className),key:target.querySelector('header strong')?.textContent??'create'});
    },true);
  });
  const initialNotes=[note(),...Array.from({length:11},(_,index)=>note(`existing-${index}`))];
  await mount(page,{notes:initialNotes},async(route,command)=>{
    if(command.type==='memory.save'&&++attempts===1){
      await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_SAVE',message:'Synthetic note could not be saved.'}}});
      return;
    }
    await route.fulfill({json:{commandId:command.id,seq:2,result:note('created',1)}});
  });
  if(mode==='data-reduced'||mode==='off')await page.evaluate(value=>{document.documentElement.dataset.motion=value;},mode==='off'?'off':'reduced');
  const noteEntries=()=>page.evaluate(()=>window.memoryMotionEvents??[]);
  await page.waitForTimeout(220);
  expect(await noteEntries()).toEqual([]);
  await page.evaluate(saved=>window.memoryFixture.publish([saved]),note());
  const add=page.getByRole('button',{name:'Add memory note',exact:true});
  await add.click();
  const text=page.getByRole('textbox',{name:'Note content: new thread note',exact:true});
  const form=page.locator('.memory-note').filter({has:text});
  const expectedName=mode==='off'?'none':reduced?'memory-fade':'memory-in';
  await expect(form).toHaveCSS('animation-name',expectedName);
  if(mode==='normal'){
    await expect(form).toHaveCSS('animation-duration','0.18s');
    await expect(form).toHaveCSS('animation-timing-function','cubic-bezier(0.16, 1, 0.3, 1)');
  }
  if(reduced){
    await expect(form).toHaveCSS('animation-duration','0.08s');
    await expect(form).toHaveCSS('animation-timing-function','linear');
    await expect(form).toHaveCSS('transform','none');
  }
  await expect.poll(async()=>(await noteEntries()).length).toBe(mode==='off'?0:1);
  if(mode!=='off')expect((await noteEntries())[0]).toMatchObject({animationName:expectedName,key:'create'});

  await page.getByRole('textbox',{name:'Name',exact:true}).fill('created');
  await text.fill('Draft retained');
  await page.getByRole('button',{name:'Add note',exact:true}).click();
  const error=form.locator('.error-text').filter({hasText:'Synthetic note could not be saved.'});
  await expect(error).toHaveCSS('animation-name',expectedName==='memory-in'?'memory-fade':expectedName);
  if(mode==='normal'){
    await expect(error).toHaveCSS('animation-duration','0.16s');
    await expect(error).toHaveCSS('transform','none');
  }
  if(reduced)await expect(error).toHaveCSS('animation-duration','0.08s');
  expect((await noteEntries()).filter(entry=>entry.key==='created')).toEqual([]);

  await text.press('Escape');
  await expect(form).toHaveCount(0);
  const resume=page.getByRole('button',{name:'Resume unsaved note',exact:true});
  await expect(resume).toHaveCSS('animation-name',expectedName);
  await resume.click();
  await expect(form.locator('.error-text')).toHaveCount(0);
  await expect(form.locator('.memory-field-error')).toHaveCount(0);
  await expect.poll(async()=>(await noteEntries()).filter(entry=>entry.key==='create').length).toBe(mode==='off'?0:2);
  await text.fill('Updated note');
  await page.getByRole('button',{name:'Add note',exact:true}).click();
  await expect.poll(()=>attempts).toBe(2);
  await page.evaluate(saved=>window.memoryFixture.publish([saved]),note('created',1));
  const row=page.locator('.memory-note').filter({has:page.getByRole('textbox',{name:'Note content: created',exact:true})});
  await expect(row).toBeVisible();
  await expect.poll(async()=>(await noteEntries()).filter(entry=>entry.key==='created').length).toBe(mode==='off'?0:1);
  if(mode!=='off')expect((await noteEntries()).find(entry=>entry.key==='created')).toMatchObject({animationName:expectedName});
  expect((await noteEntries()).filter(entry=>entry.key==='create')).toHaveLength(mode==='off'?0:2);

  await page.evaluate(saved=>window.memoryFixture.publish([saved]),note('created',1));
  await page.evaluate(()=>window.memoryFixture.change('thread-b'));
  await expect(row).toHaveCount(0);
  await page.evaluate(()=>window.memoryFixture.change('thread-a'));
  await expect(row).toBeVisible();
  await page.waitForTimeout(220);
  expect((await noteEntries()).filter(entry=>entry.key==='created')).toHaveLength(mode==='off'?0:1);
  await page.evaluate(()=>window.memoryFixture.show(false));
  await page.evaluate(()=>window.memoryFixture.show(true));
  await expect(row).toBeVisible();
  await page.waitForTimeout(220);
  expect((await noteEntries()).filter(entry=>entry.key==='created')).toHaveLength(mode==='off'?0:1);
  await row.getByRole('button',{name:'Forget created',exact:true}).click();
  await page.evaluate(()=>window.memoryFixture.publish([]));
  await expect(row).toHaveCount(0);
});

test('a 64-character key wraps without horizontal overflow at 280px and dirty forget copy is explicit', async ({ page }) => {
  const key = `long-key-${'x'.repeat(55)}`;
  await page.setViewportSize({ width: 280, height: 800 });
  const commands = await mount(page, { notes: [{ ...note(key), key, id: `thread-a:${key}` }] });
  const row = page.locator('.memory-note').filter({ has: page.getByRole('textbox', { name: `Note content: ${key}`, exact: true }) });
  await expect(row.getByText(key, { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await row.evaluate(node => {
    const box = node.getBoundingClientRect();
    return { right: box.right, width: box.width, overflows: box.right > window.innerWidth || box.width > window.innerWidth };
  })).toEqual(expect.objectContaining({ overflows: false }));
  const textbox = row.getByRole('textbox', { name: `Note content: ${key}`, exact: true });
  await textbox.fill('Unsaved narrow-layout edit.');
  await row.getByRole('button', { name: `Forget ${key}`, exact: true }).click();
  const confirm = row.getByRole('button', { name: `Confirm forget ${key} and discard unsaved changes`, exact: true });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText(`Forget “${key}” and discard unsaved changes?`);
  const controlBoxes = [];
  for (const control of [confirm, row.getByRole('button', { name: `Discard unsaved changes to ${key}`, exact: true }), row.getByRole('button', { name: 'Save note', exact: true })]) {
    await expect(control).toBeVisible();
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(280);
    expect(box.height).toBeGreaterThanOrEqual(28);
    controlBoxes.push(box);
  }
  for (const [index, first] of controlBoxes.entries()) for (const second of controlBoxes.slice(index + 1)) {
    const overlap = first.x < second.x + second.width && second.x < first.x + first.width && first.y < second.y + second.height && second.y < first.y + first.height;
    expect(overlap).toBe(false);
  }
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  expect(commands).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(confirm).toBeVisible();
  await page.keyboard.press('Enter');
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({ type: 'memory.delete', payload: { key, baseRevision: 3 } });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  for (const width of [360, 520]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const visibleButtons = row.locator('footer button:visible');
  const boxes = await visibleButtons.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().y));
  expect(new Set(boxes.map(y => Math.round(y))).size).toBe(1);
});

test('the UTF-8 byte cap gates submit and an exactly-full note still saves', async ({ page }) => {
  const commands = await mount(page, { notes: [] });
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('bytecap');
  const content = page.getByRole('textbox', { name: 'Note content: new thread note', exact: true });
  await content.fill('🙂'.repeat(384)); // 1536 UTF-8 bytes; validation must not discard the extra input
  await expect(content).toHaveAttribute('aria-invalid', 'true');
  const describedBy = (await content.getAttribute('aria-describedby'))?.split(/\s+/) ?? [];
  const limit = page.locator(`#${describedBy[0]}`);
  const fieldError = page.locator(`#${describedBy[1]}`);
  await expect(limit).toHaveText('Up to 768 bytes');
  await expect(fieldError).toHaveText('Shorten this note by 768 bytes.');
  await expect(fieldError).toHaveAttribute('role', 'alert');
  const add = page.getByRole('button', { name: 'Add note', exact: true });
  await expect(add).toBeDisabled();
  await content.fill('x'.repeat(768));
  await expect(content).not.toHaveAttribute('aria-invalid', 'true');
  await expect(limit).toHaveText('Up to 768 bytes');
  await expect(fieldError).toHaveCount(0);
  await expect(add).toBeEnabled();
  await add.click();
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({ type: 'memory.save', payload: { key: 'bytecap', content: 'x'.repeat(768), baseRevision: 0 } });
});

test('client validation explains key and byte limits without dropping input', async ({ page }) => {
  const commands = await mount(page, { notes: [] });
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  const key = page.getByRole('textbox', { name: 'Name', exact: true });
  const content = page.getByRole('textbox', { name: 'Note content: new thread note', exact: true });
  const add = page.getByRole('button', { name: 'Add note', exact: true });
  await expect(page.locator('.memory-field-label')).toHaveText(['Name', 'Note content']);
  await expect(key).not.toHaveAttribute('maxLength', /./);
  await expect(content).not.toHaveAttribute('maxLength', /./);

  await key.fill('bad key');
  expect(await key.evaluate((node: HTMLInputElement) => node.validity.valid)).toBe(false);
  await expect(key).toHaveAttribute('aria-invalid', 'true');
  const keyError = page.locator('.memory-field-error').first();
  await expect(keyError).toHaveText('Start with a letter or number. Use only letters, numbers, dots, dashes and underscores.');
  await expect(keyError).toHaveAttribute('role', 'alert');
  expect((await key.getAttribute('aria-describedby'))?.split(/\s+/)).toContain(await keyError.getAttribute('id'));

  await key.fill('validkey');
  await content.fill('é'.repeat(400));
  await expect(content).toHaveValue('é'.repeat(400));
  await expect(content).toHaveAttribute('aria-invalid', 'true');
  const contentError = page.locator('.memory-field-error').first();
  await expect(contentError).toHaveText('Shorten this note by 32 bytes.');
  await expect(add).toBeDisabled();
  await content.press('Control+Enter');
  expect(commands).toEqual([]);
  await expect(content).toBeFocused();

  await key.fill('a'.repeat(65));
  await expect(keyError).toHaveText('Use 64 characters or fewer.');
  await content.press('Control+Enter');
  expect(commands).toEqual([]);
  await expect(key).toBeFocused();

  await key.fill('a'.repeat(64));
  await content.fill('x'.repeat(768));
  await expect(page.locator('.memory-field-error')).toHaveCount(0);
  await expect(page.locator('.memory-count').first()).toHaveText('64/64');
  await expect(page.locator('.memory-count').nth(1)).toHaveText('768/768 bytes');
  await expect(add).toBeEnabled();
  await content.press('Control+Enter');
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({ type: 'memory.save', payload: { key: 'a'.repeat(64), content: 'x'.repeat(768), baseRevision: 0 } });
  expect((await new AxeBuilder({ page }).include('.task-memory').withRules(['heading-order']).analyze()).violations).toEqual([]);
});

test('duplicate create key explains the conflict and focuses the existing note', async ({ page }) => {
  const commands = await mount(page, {}, async (route, command) => {
    if (command.type === 'memory.save' && command.payload.key === 'decision') {
      await route.fulfill({ status: 400, json: { error: { code: 'STALE_MEMORY', message: 'This note changed. Inspect it before saving again.' } } });
      return;
    }
    await route.fulfill({ json: { commandId: command.id, seq: 2, result: { ...note(String(command.payload.key), 1), content: String(command.payload.content) } } });
  });
  await page.getByRole('button', { name: 'Add memory note' }).click();
  const key = page.getByRole('textbox', { name: 'Name', exact: true });
  await key.fill('decision');
  await page.getByRole('textbox', { name: 'Note content: new thread note', exact: true }).fill('A duplicate draft.');
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  await expect.poll(() => commands.length).toBe(1);
  const taken = page.locator('.memory-key-taken'), alert = taken.getByRole('alert');
  await expect(alert).toHaveText('A note named “decision” already exists.');
  await expect(taken.getByRole('button', { name: 'Edit existing note', exact: true })).toBeVisible();
  await expect(key).toHaveAttribute('aria-invalid', 'true');
  expect((await key.getAttribute('aria-describedby'))?.split(/\s+/)).toContain(await alert.getAttribute('id'));
  await expect(page.locator('.memory-note p').filter({ hasText: 'This note changed. Inspect it before saving again.' })).toHaveCount(0);

  await key.fill('replacement');
  await expect(taken).toHaveCount(0);
  await expect(key).not.toHaveAttribute('aria-invalid', 'true');
  await key.fill('decision');
  await expect(taken).toHaveCount(0);
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  await expect.poll(() => commands.length).toBe(2);
  await expect(alert).toHaveText('A note named “decision” already exists.');

  await taken.getByRole('button', { name: 'Edit existing note', exact: true }).click();
  await expect(key).toHaveCount(0);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(editor(page)).toBeFocused();
});

test('delete confirmation Cancel hides the confirmation and returns focus to the trash button (issue #4096)', async ({ page }) => {
  await mount(page, {});
  await page.getByRole('button', { name: 'Forget decision' }).click();
  const confirm = page.getByRole('button', { name: 'Confirm forget decision', exact: true });
  await expect(confirm).toBeFocused();
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Forget decision', exact: true })).toBeFocused();
  // re-arm and cancel through Escape on the confirmation button
  await page.getByRole('button', { name: 'Forget decision' }).click();
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Forget decision', exact: true })).toBeFocused();
});

test('tabbing off the delete confirmation never strands focus on document.body (issue #4096)', async ({ page }) => {
  await mount(page, {});
  await page.getByRole('button', { name: 'Forget decision' }).click();
  const confirm = page.getByRole('button', { name: 'Confirm forget decision', exact: true });
  await expect(confirm).toBeFocused();
  // tab forward: the deferred blur must not unmount the confirmation mid-transition
  await page.keyboard.press('Tab');
  await page.waitForTimeout(120);
  const landed = await page.evaluate(() => { const el = document.activeElement as HTMLElement; return (el?.tagName ?? '') + ':' + (el?.textContent ?? el?.getAttribute('aria-label') ?? '').slice(0, 30); });
  expect(landed.startsWith('BODY')).toBe(false);
  // confirmation either still open (focus moved within the footer) or focus landed on a real control
  const openCount = await page.getByRole('button', { name: 'Confirm forget decision', exact: true }).count();
  if (openCount === 0) {
    const active = await page.evaluate(() => document.activeElement?.tagName);
    expect(['BUTTON', 'TEXTAREA', 'INPUT']).toContain(active);
  }
});

test('clicking a non-focusable panel region keeps the confirmation open (issue #4096)', async ({ page }) => {
  await mount(page, {});
  await page.getByRole('button', { name: 'Forget decision' }).click();
  const confirm = page.getByRole('button', { name: 'Confirm forget decision', exact: true });
  await expect(confirm).toBeFocused();
  await page.locator('.memory-toolbar-summary').click({ force: true });
  await page.waitForTimeout(120);
  await expect(confirm).toHaveCount(1);
});

test('Delete keeps the existing editor lock until its exact-revision acknowledgment', async ({ page }) => {
  const gate = deferred();
  const commands = await mount(page, {}, async (route, command) => { await gate.promise; await route.fulfill({ json: { commandId: command.id, seq: 2, result: {} } }); });
  await expect(editor(page)).toBeEnabled(); await editor(page).fill('Draft explicitly forgotten.');
  await page.getByRole('button', { name: 'Forget decision' }).click();
  await page.getByRole('button', { name: 'Confirm forget decision' }).click(); await expect.poll(() => commands.length).toBe(1);
  await expect(editor(page)).toBeDisabled(); await page.locator('form').dispatchEvent('submit'); expect(commands).toHaveLength(1);
  gate.resolve(); await expect(editor(page)).toBeEnabled();
  expect(commands[0]).toMatchObject({ type: 'memory.delete', threadId: 'thread-a', payload: { key: 'decision', baseRevision: 3 } });
});

for (const fail of [false, true]) test(`a slow ${fail ? 'failed' : 'successful'} Save retains a newer local edit and its exact revision`, async ({ page }) => {
  const gate = deferred();
  let saved = note(), attempts = 0;
  const commands = await mount(page, {}, async (route, command) => {
    await gate.promise;
    if (++attempts === 1 && fail) { await route.fulfill({ status: 503, json: { error: { code: 'SYNTHETIC_FAILURE', message: 'Synthetic save failed. Your draft is retained.' } } }); return; }
    if (command.payload.baseRevision !== saved.revision) { await route.fulfill({ status: 400, json: { error: { code: 'STALE_MEMORY', message: 'This note changed. Inspect it before saving again.' } } }); return; }
    saved = { ...saved, content: String(command.payload.content), revision: saved.revision + 1 };
    await route.fulfill({ json: { commandId: command.id, seq: 2, result: saved } });
  });
  await expect(editor(page)).toBeEnabled(); await editor(page).fill('Submitted edit.');
  await page.getByRole('button', { name: 'Save note', exact: true }).click(); await expect.poll(() => commands.length).toBe(1);
  await expect(editor(page)).toBeEnabled(); await editor(page).fill('Newer unconfirmed edit.');
  gate.resolve(); await expect(page.getByRole('button', { name: 'Save note', exact: true })).toBeEnabled();
  await expect(editor(page)).toHaveValue('Newer unconfirmed edit.');
  expect(commands[0]).toMatchObject({ type: 'memory.save', threadId: 'thread-a', payload: { key: 'decision', content: 'Submitted edit.', baseRevision: 3 } });
  expect(await page.evaluate(key => window.memoryFixture.read(key), savedKey)).toEqual({ key: 'decision', content: 'Newer unconfirmed edit.', baseRevision: fail ? 3 : 4 });
  await page.evaluate(saved => window.memoryFixture.publish([saved]), saved);
  await page.evaluate(() => window.memoryFixture.show(false)); await page.evaluate(() => window.memoryFixture.show(true));
  await expect(editor(page)).toHaveValue('Newer unconfirmed edit.');
  await page.getByRole('button', { name: 'Save note', exact: true }).click(); await expect.poll(() => commands.length).toBe(2);
  expect(commands[1]).toMatchObject({ type: 'memory.save', payload: { key: 'decision', content: 'Newer unconfirmed edit.', baseRevision: fail ? 3 : 4 } });
  await expect.poll(() => saved.revision).toBe(fail ? 4 : 5); expect(saved.content).toBe('Newer unconfirmed edit.');
  await expect.poll(() => page.evaluate(key => window.memoryFixture.read(key), savedKey)).toBeNull();
});

for (const changeKey of ['none', 'before', 'after'] as const) test(`a pending create retains a savable revision when its key changes ${changeKey === 'none' ? 'never' : changeKey + ' acknowledgment'}`, async ({ page }) => {
  const gate = deferred(), saved = new Map<string, Note>();
  const commands = await mount(page, { notes: [] }, async (route, command) => {
    await gate.promise;
    const key = String(command.payload.key), revision = saved.get(key)?.revision ?? 0;
    if (command.payload.baseRevision !== revision) { await route.fulfill({ status: 400, json: { error: { code: 'STALE_MEMORY', message: 'This note changed. Inspect it before saving again.' } } }); return; }
    const value = { ...note(key, revision + 1), content: String(command.payload.content) }; saved.set(key, value);
    await route.fulfill({ json: { commandId: command.id, seq: 2, result: value } });
  });
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  const key = page.getByRole('textbox', { name: 'Name', exact: true }), content = page.getByRole('textbox', { name: 'Note content: new thread note', exact: true });
  await key.fill('created'); await content.fill('Submitted create.');
  await page.getByRole('button', { name: 'Add note', exact: true }).click(); await expect.poll(() => commands.length).toBe(1);
  if (changeKey === 'before') await key.fill('different');
  await content.fill('Later create edit.');
  gate.resolve(); await expect(page.getByRole('button', { name: 'Add note', exact: true })).toBeEnabled();
  if (changeKey === 'after') await key.fill('different');
  const changedKey = changeKey !== 'none', expected = { key: changedKey ? 'different' : 'created', content: 'Later create edit.', baseRevision: changedKey ? 0 : 1 };
  expect(await page.evaluate(key => window.memoryFixture.read(key), createKey)).toEqual(expected);
  await page.evaluate(notes => window.memoryFixture.publish(notes), [...saved.values()]);
  await page.evaluate(() => window.memoryFixture.show(false)); await page.evaluate(() => window.memoryFixture.show(true));
  await expect(content).toHaveValue(expected.content); await expect(key).toHaveValue(expected.key);
  await page.getByRole('button', { name: 'Add note', exact: true }).click(); await expect.poll(() => commands.length).toBe(2);
  expect(commands[1]).toMatchObject({ type: 'memory.save', payload: expected });
  await expect.poll(() => saved.get(expected.key)?.content).toBe(expected.content);
  expect(saved.get(expected.key)?.revision).toBe(changedKey ? 1 : 2);
  if (changedKey) expect(saved.get('created')?.content).toBe('Submitted create.');
  await expect.poll(() => page.evaluate(key => window.memoryFixture.read(key), createKey)).toBeNull();
});

test('an acknowledged Save does not authorize overwriting a later external revision', async ({ page }) => {
  const gate = deferred(); let saved = note();
  const commands = await mount(page, {}, async (route, command) => {
    await gate.promise;
    if (command.payload.baseRevision !== saved.revision) { await route.fulfill({ status: 400, json: { error: { code: 'STALE_MEMORY', message: 'This note changed. Inspect it before saving again.' } } }); return; }
    saved = { ...saved, content: String(command.payload.content), revision: saved.revision + 1 };
    await route.fulfill({ json: { commandId: command.id, seq: 2, result: saved } });
  });
  await editor(page).fill('Submitted edit.'); await page.getByRole('button', { name: 'Save note', exact: true }).click(); await expect.poll(() => commands.length).toBe(1);
  await editor(page).fill('Retained local edit.'); gate.resolve(); await expect(page.getByRole('button', { name: 'Save note', exact: true })).toBeEnabled();
  saved = { ...saved, content: 'Later external edit.', revision: 5 }; await page.evaluate(saved => window.memoryFixture.publish([saved]), saved);
  await page.getByRole('button', { name: 'Save note', exact: true }).click(); await expect.poll(() => commands.length).toBe(2);
  expect(commands[1]).toMatchObject({ type: 'memory.save', payload: { content: 'Retained local edit.', baseRevision: 4 } });
  await expect(page.locator('.error-text').filter({ hasText: 'This note changed. Inspect it before saving again.' })).toBeVisible();
  await expect(editor(page)).toHaveValue('Retained local edit.'); expect(saved.content).toBe('Later external edit.');
  expect(await page.evaluate(key => window.memoryFixture.read(key), savedKey)).toEqual({ key: 'decision', content: 'Retained local edit.', baseRevision: 4 });
});

test('Cancel and non-composing Escape keep the draft and restore Add focus', async ({ page }) => {
  // Escape goes back to the empty state, which keeps the draft and its text in view.
  const commands = await mount(page, { notes: [] });
  const add = page.getByRole('button', { name: 'Add note', exact: true }); await add.focus(); await add.press('Enter');
  const key = page.getByRole('textbox', { name: 'Name', exact: true }); await expect(key).toBeFocused(); await key.fill('retained');
  const content = page.getByRole('textbox', { name: 'Note content: new thread note', exact: true }); await content.fill('Keep on Cancel.');
  await content.dispatchEvent('keydown', { key: 'Escape', isComposing: true }); await expect(content).toBeVisible();
  await content.press('Escape'); await expect(content).toHaveCount(0); await expect(add).toBeFocused(); await expect(page.locator('.memory-unsaved')).toContainText('Keep on Cancel.');
  await page.getByRole('button', { name: 'Resume unsaved note', exact: true }).click(); await expect(key).toHaveValue('retained');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(add).toBeFocused();
  await page.evaluate(() => window.memoryFixture.show(false)); await expect(page.locator('.task-memory')).toHaveCount(0);
  await page.evaluate(() => window.memoryFixture.show(true));
  await expect(page.getByRole('textbox', { name: 'Note content: new thread note', exact: true })).toHaveValue('Keep on Cancel.'); expect(commands).toEqual([]);
});

test('pending recovery blocks edits, Save and Delete without overwriting the unread draft', async ({ page }, info) => {
  const commands = await mount(page, { drafts: { [savedKey]: draft }, reads: { [savedKey]: 'hold' } }); await held(page);
  await page.screenshot({ path: info.outputPath('01-pending-recovery.png') });
  await expect(editor(page)).toBeDisabled(); await expect(page.getByRole('button', { name: 'Save note', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Forget decision' })).toBeDisabled();
  await page.getByRole('button', { name: 'Forget decision' }).dispatchEvent('click');
  await page.locator('.memory-note').first().dispatchEvent('submit'); expect(commands).toEqual([]);
  await release(page); await expect(editor(page)).toHaveValue(draft.content);
  await expect(editor(page)).toBeEnabled(); await page.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect.poll(() => commands.length).toBe(1); expect(commands[0]).toMatchObject({ type: 'memory.save', threadId: 'thread-a', payload: draft });
});

test('failed recovery stays blocked and keyboard Retry restores the exact key, content and revision', async ({ page }, info) => {
  const recovered = { key: 'date-format', content: 'YYYY-MM-DD\nKeep this exact.', baseRevision: 0 };
  const commands = await mount(page, { notes: [], drafts: { [createKey]: recovered }, reads: { [createKey]: 'fail' } });
  // Opening the empty editor must also be safe while recovery has failed.
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft recovery is unavailable.' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('02-failed-recovery.png') });
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Note content: new thread note', exact: true })).toBeDisabled();
  const retry = page.getByRole('button', { name: 'Retry', exact: true }); await retry.focus(); await retry.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(recovered.key);
  await expect(page.getByRole('textbox', { name: 'Note content: new thread note', exact: true })).toHaveValue(recovered.content);
  await page.getByRole('button', { name: 'Add note', exact: true }).click(); await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({ type: 'memory.save', threadId: 'thread-a', payload: recovered });
});

test('a fresh staged draft reopens automatically on remount without Add', async ({ page }) => {
  const recovered = { key: 'unsaved', content: 'Keep the unsaved create draft.', baseRevision: 0 };
  await mount(page, { notes: [], drafts: { [createKey]: recovered }, staged: true });
  await expect(page.getByRole('textbox', { name: 'Note content: new thread note', exact: true })).toHaveValue(recovered.content);
  await page.getByRole('textbox', { name: 'Note content: new thread note', exact: true }).fill('Newest local edit.');
  await page.evaluate(() => window.memoryFixture.show(false)); await expect(page.locator('.task-memory')).toHaveCount(0);
  await page.evaluate(() => window.memoryFixture.show(true));
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('unsaved');
  await expect(page.getByRole('textbox', { name: 'Note content: new thread note', exact: true })).toHaveValue('Newest local edit.');
});

for (const fail of [false, true]) test(`obsolete read ${fail ? 'error' : 'success'} cannot cross a thread or note change`, async ({ page }) => {
  await mount(page, { drafts: { [savedKey]: draft }, reads: { [savedKey]: 'hold' }, notes: [note(), note('other', 1, 'thread-b')] }); await held(page);
  await page.getByRole('button', { name: 'Switch synthetic thread' }).click();
  const other = page.getByRole('textbox', { name: 'Note content: other', exact: true }); await expect(other).toBeEnabled(); await other.fill('Current thread edit.');
  await release(page, savedKey, fail); await expect(other).toHaveValue('Current thread edit.'); await expect(page.locator('.task-memory [role=status].error-text')).toHaveCount(0);
  await page.getByRole('button', { name: 'Switch synthetic thread' }).click(); await expect(editor(page)).toHaveValue(draft.content);
  await editor(page).fill('Current note edit.'); await page.evaluate(note => window.memoryFixture.publish([note]), note('replacement'));
  await expect(page.getByRole('textbox', { name: 'Note content: replacement', exact: true })).toBeEnabled();
  await page.evaluate(note => window.memoryFixture.publish([note]), note()); await expect(editor(page)).toHaveValue('Current note edit.');
});

test('capacity is quiet until the twelve-note limit', async ({ page }) => {
  await mount(page); await expect(page.getByText('1/12', { exact: true })).toHaveCount(0);
  await page.evaluate(notes => window.memoryFixture.publish(notes), Array.from({ length: 10 }, (_, index) => note(`note-${index}`)));
  await expect(page.getByText('10 saved', { exact: true })).toBeVisible(); await expect(page.locator('.memory-limit-note')).toHaveCount(0);
  await page.evaluate(notes => window.memoryFixture.publish(notes), Array.from({ length: 12 }, (_, index) => note(`note-${index}`)));
  await expect(page.locator('.memory-limit-note')).toBeVisible(); await expect(page.getByRole('button', { name: 'Add memory note' })).toBeDisabled();
});

test('saved-note recovery failure blocks Delete until Retry and keeps stale revision disclosure', async ({ page }) => {
  const commands = await mount(page, { drafts: { [savedKey]: draft }, reads: { [savedKey]: 'fail' } });
  await expect(page.getByRole('status').filter({ hasText: 'Draft recovery is unavailable.' })).toBeVisible(); await expect(editor(page)).toBeDisabled();
  const forget = page.getByRole('button', { name: 'Forget decision' }); await expect(forget).toBeDisabled();
  await forget.dispatchEvent('click'); await page.locator('form').dispatchEvent('submit'); expect(commands).toEqual([]);
  await page.getByRole('button', { name: 'Retry', exact: true }).click(); await expect(editor(page)).toHaveValue(draft.content);
  await expect(page.getByText('A newer saved note is available', { exact: true })).toBeVisible();
  await forget.click(); await page.getByRole('button', { name: 'Confirm forget decision and discard unsaved changes', exact: true }).click(); await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({ type: 'memory.delete', threadId: 'thread-a', payload: { key: 'decision', baseRevision: 2 } });
  await expect.poll(() => page.evaluate(key => window.memoryFixture.read(key), savedKey)).toBeNull();
});

test('Use saved note clears only its captured draft and a subsequent edit uses the saved revision', async ({ page }) => {
  const commands = await mount(page, { drafts: { [savedKey]: draft } }); await expect(editor(page)).toHaveValue(draft.content);
  await page.getByText('A newer saved note is available', { exact: true }).click();
  await page.getByRole('button', { name: 'Use saved note', exact: true }).click();
  await page.getByRole('button', { name: 'Discard my edits and use saved note', exact: true }).click(); await expect(editor(page)).toHaveValue('Saved decision.');
  await editor(page).fill('Edit after adopting the saved note.');
  await page.getByRole('button', { name: 'Save note', exact: true }).click(); await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({ type: 'memory.save', threadId: 'thread-a', payload: { key: 'decision', content: 'Edit after adopting the saved note.', baseRevision: 3 } });
  await expect.poll(() => page.evaluate(key => window.memoryFixture.read(key), savedKey)).toBeNull();
});

test('an acknowledgment from a disposed editor cannot clear a newer remounted draft', async ({ page }) => {
  const gate = deferred();
  const commands = await mount(page, {}, async (route, command) => { await gate.promise; await route.fulfill({ json: { commandId: command.id, seq: 2, result: { ...note(), revision: 4 } } }); });
  await expect(editor(page)).toBeEnabled(); await editor(page).fill('Submitted from old mount.'); await page.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect.poll(() => commands.length).toBe(1);
  await page.evaluate(() => window.memoryFixture.show(false)); await expect(page.locator('.task-memory')).toHaveCount(0);
  await page.evaluate(() => window.memoryFixture.show(true)); await expect(editor(page)).toHaveValue('Submitted from old mount.');
  await editor(page).fill('New mount keeps its own edit.');
  const acknowledgment = page.waitForResponse(response => new URL(response.url()).pathname === '/api/commands');
  gate.resolve(); await (await acknowledgment).finished();
  await page.evaluate(() => window.memoryFixture.flush());
  expect(await page.evaluate(key => window.memoryFixture.read(key), savedKey)).toEqual({ key: 'decision', content: 'New mount keeps its own edit.', baseRevision: 3 });
  await expect(editor(page)).toHaveValue('New mount keeps its own edit.');
});

for (const fail of [false, true]) test(`obsolete ${fail ? 'failed' : 'successful'} read cannot affect a replacement note or later edit`, async ({ page }) => {
  await mount(page, { drafts: { [savedKey]: draft }, reads: { [savedKey]: 'hold' } }); await held(page);
  await page.evaluate(note => window.memoryFixture.publish([note]), note('replacement'));
  const replacement = page.getByRole('textbox', { name: 'Note content: replacement', exact: true }); await expect(replacement).toBeEnabled(); await replacement.fill('Replacement edit.');
  await release(page, savedKey, fail); await expect(replacement).toHaveValue('Replacement edit.'); await expect(page.locator('.task-memory [role=status].error-text')).toHaveCount(0);
});

test('unhandled API requests are actually blocked by the synthetic host', async ({ page }) => {
  await mount(page);
  expect(await page.evaluate(() => fetch('/api/unhandled-memory-probe').then(() => false, () => true))).toBe(true);
  expect(audits.get(page)!.blocked.splice(0)).toEqual(['http://127.0.0.1:5816/api/unhandled-memory-probe']);
});

for (const view of [
  { number: '03', name: 'dark', theme: 'dark', width: 1000, height: 760, failed: false },
  { number: '04', name: 'light-error', theme: 'light', width: 1000, height: 760, failed: true },
  { number: '05', name: 'narrow', theme: 'dark', width: 320, height: 720, failed: false },
  { number: '06', name: 'short-error', theme: 'dark', width: 640, height: 360, failed: true },
  { number: '07', name: 'reduced-motion', theme: 'light', width: 800, height: 600, failed: false },
]) test(`synthetic visual: ${view.name}`, async ({ page }, info) => {
  await page.setViewportSize({ width: view.width, height: view.height });
  if (view.name === 'reduced-motion') await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(page, { drafts: { [savedKey]: draft }, reads: view.failed ? { [savedKey]: 'fail' } : {} });
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, view.theme);
  await page.evaluate(() => document.fonts.ready);
  if (view.failed) { await expect(page.getByRole('status').filter({ hasText: 'Draft recovery is unavailable.' })).toBeVisible(); await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible(); }
  else { await expect(editor(page)).toHaveValue(draft.content); await expect(editor(page)).toBeEnabled(); }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${view.number}-${view.name}.png`), fullPage: true });
  if (view.failed) { const retry = page.getByRole('button', { name: 'Retry', exact: true }); await retry.scrollIntoViewIfNeeded(); await retry.focus(); await retry.press('Enter'); await expect(editor(page)).toHaveValue(draft.content); }
});

test('the newer-saved-note conflict is announced and needs a second confirmation', async ({ page }) => {
  const keyed = (key: string, revision = 3): Note => ({ id: `thread-a:${key}`, threadId: 'thread-a', key, content: `Saved ${key} r${revision}.`, revision, author: 'user', updatedAt: '2026-11-07T00:00:00Z' });
  await mount(page, { notes: [keyed('alpha', 3)] });
  const editor = page.getByRole('textbox', { name: 'Note content: alpha', exact: true });
  // A clean note never renders the conflict region.
  await expect(page.locator('.memory-conflict')).toHaveCount(0);
  await editor.fill('My unsaved edit.');
  // The saved revision advancing elsewhere opens the conflict disclosure, announced politely.
  await page.evaluate(note => window.memoryFixture.publish([note]), keyed('alpha', 5));
  const region = page.locator('.memory-conflict[role="status"][aria-live="polite"]');
  await expect(region).toHaveCount(1);
  const disclosure = region.locator('details');
  await expect(disclosure).not.toHaveAttribute('open', '');
  await disclosure.locator('summary').click();
  const useSaved = page.getByRole('button', { name: 'Use saved note' });
  await expect(useSaved).toBeVisible();
  // First click only arms; the draft is retained.
  await useSaved.click();
  const armed = page.getByRole('button', { name: 'Discard my edits and use saved note' });
  await expect(armed).toBeVisible();
  await expect(editor).toHaveValue('My unsaved edit.');
  // The arming expires after four seconds.
  await page.waitForTimeout(4300);
  await expect(armed).toBeHidden(); await expect(useSaved).toBeVisible();
  // A changed revision resets an armed confirmation before it can complete.
  await useSaved.click(); await expect(armed).toBeVisible();
  await page.evaluate(note => window.memoryFixture.publish([note]), keyed('alpha', 6));
  await expect(armed).toBeHidden(); await expect(useSaved).toBeVisible(); await expect(editor).toHaveValue('My unsaved edit.');
  // Keyboard confirmation adopts the saved note and focuses the editor.
  await useSaved.focus(); await useSaved.press('Enter');
  await expect(armed).toBeVisible(); await armed.press('Enter');
  await expect(editor).toHaveValue('Saved alpha r6.');
  await expect(region).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
});

test('Discard restores the saved note, clears its draft generation and focuses the editor', async ({ page }) => {
  const keyed = (key: string, revision = 3): Note => ({ id: `thread-a:${key}`, threadId: 'thread-a', key, content: `Saved ${key}.`, revision, author: 'user', updatedAt: '2026-11-07T00:00:00Z' });
  await mount(page, { notes: [keyed('alpha')] });
  const noteEditor = page.getByRole('textbox', { name: 'Note content: alpha', exact: true });
  await expect(page.getByRole('button', { name: 'Discard unsaved changes to alpha' })).toBeHidden();
  await noteEditor.fill('Edited body.');
  const discard = page.getByRole('button', { name: 'Discard unsaved changes to alpha' });
  await expect(discard).toBeVisible();
  await discard.focus(); await discard.press('Enter');
  await expect(noteEditor).toHaveValue('Saved alpha.');
  await expect(discard).toBeHidden();
  await expect(noteEditor).toBeFocused();
  await page.evaluate(() => window.memoryFixture.flush());
  await page.evaluate(() => window.memoryFixture.show(false)); await page.evaluate(() => window.memoryFixture.show(true));
  await expect(noteEditor).toHaveValue('Saved alpha.');
  await expect(page.getByRole('button', { name: 'Discard unsaved changes to alpha' })).toBeHidden();
  await noteEditor.fill('Edited again.');
  await page.evaluate(() => window.memoryFixture.flush());
  await page.evaluate(() => window.memoryFixture.show(false)); await page.evaluate(() => window.memoryFixture.show(true));
  await expect(noteEditor).toHaveValue('Edited again.');
  await expect(page.getByRole('button', { name: 'Discard unsaved changes to alpha' })).toBeVisible();
});

test('a successful Add note collapses the form and reopens blank', async ({ page }) => {
  const commands = await mount(page);
  const add = page.getByRole('button', { name: 'Add memory note' });
  await add.click();
  const key = page.getByRole('textbox', { name: 'Name', exact: true }), content = page.getByRole('textbox', { name: 'Note content: new thread note', exact: true });
  await key.fill('created'); await content.fill('Submitted create.');
  await page.getByRole('button', { name: 'Add note', exact: true }).click(); await expect.poll(() => commands.length).toBe(1);
  await expect(add).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Add note', exact: true })).toHaveCount(0);
  await expect(add).toBeFocused();
  expect(await page.evaluate(key => window.memoryFixture.read(key), createKey)).toBeNull();
  await add.click();
  await expect(key).toHaveValue(''); await expect(content).toHaveValue('');
});

test('busy copy names the in-flight action for save, delete and add', async ({ page }) => {
  const pending: Route[] = [];
  const commands = await mount(page, {}, async route => { pending.push(route); });
  const settle = async (route: Route, result: unknown = {}) => route.fulfill({ json: { commandId: (route.request().postDataJSON() as { id: string }).id, seq: 2, result } });
  const editor = page.getByRole('textbox', { name: 'Note content: decision', exact: true });

  // Saved-note save reads "Saving…".
  await editor.fill('Unsaved edit.'); await page.getByRole('button', { name: 'Save note', exact: true }).click();
  const saving = page.getByRole('button', { name: 'Saving…', exact: true });
  await expect(saving).toBeVisible(); await expect(saving).toBeDisabled();
  await expect.poll(() => pending.length).toBe(1);
  await settle(pending.shift()!, { key: 'decision', threadId: 'thread-a', content: 'Unsaved edit.', revision: 4, author: 'user', updatedAt: '2026-11-07T00:00:00Z' });
  await expect(page.getByRole('button', { name: 'Save note', exact: true })).toBeVisible();

  // Delete reads "Deleting…" and Forget reports the busy state; nothing else starts a command.
  await page.getByRole('button', { name: 'Forget decision', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm forget decision', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Deleting…', exact: true })).toBeVisible();
  const forgetting = page.getByRole('button', { name: 'Deleting decision', exact: true });
  await expect(forgetting).toHaveAttribute('aria-busy', 'true'); await expect(forgetting).toBeDisabled();
  await expect.poll(() => pending.length).toBe(1); expect(commands.filter(item => item.type === 'memory.delete')).toHaveLength(1);
  await settle(pending.shift()!);
  await expect(page.getByRole('button', { name: 'Forget decision', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Save note', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deleting…', exact: true })).toBeHidden();

  // Fresh-form save reads "Adding…"; a rejection restores the idle copy.
  await page.getByRole('button', { name: 'Add memory note', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('beta');
  await page.getByRole('textbox', { name: 'Note content: new thread note', exact: true }).fill('Body.');
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Adding…', exact: true })).toBeVisible();
  await expect.poll(() => pending.length).toBe(1);
  await pending.shift()!.fulfill({ status: 503, json: { error: { code: 'SYNTHETIC_FAILURE', message: 'Synthetic save failed.' } } });
  await expect(page.getByRole('button', { name: 'Add note', exact: true })).toBeEnabled();
  await expect(page.locator('.task-memory .error-text')).toContainText('Synthetic save failed.');
});

test('editing either field clears a failed save and a later failure is still announced', async ({page}) => {
  const commands = await mount(page, {notes: []}, async route => {
    await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_FAILURE',message:'Synthetic note save failed.'}}});
  });
  await page.getByRole('button',{name:'Add note',exact:true}).click();
  const key = page.getByRole('textbox',{name:'Name',exact:true});
  const content = page.getByRole('textbox',{name:'Note content: new thread note',exact:true});
  const save = page.getByRole('button',{name:'Add note',exact:true});
  const error = page.locator('.error-text').filter({hasText:'Synthetic note save failed.'});
  await key.fill('initial');
  await content.fill('Initial note.');
  await save.click();
  await expect(error).toBeVisible();
  await key.fill('corrected');
  await expect(error).toHaveCount(0);
  await save.click();
  await expect(error).toBeVisible();
  await content.fill('Corrected note.');
  await expect(error).toHaveCount(0);
  expect(commands).toHaveLength(2);
});

test('a successful edit clears the preceding note draft journal error', async ({page}) => {
  await mount(page);
  await expect(editor(page)).toBeEnabled();
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (store, mode, options) {
      if (mode === 'readwrite' && store === 'entries') {
        IDBDatabase.prototype.transaction = transaction;
        throw new DOMException('Synthetic note journal write failure');
      }
      return transaction.call(this,store,mode,options);
    };
  });
  const error = page.locator('.error-text').filter({hasText:'Draft recovery could not be saved.'});
  await editor(page).fill('Unpersisted edit.');
  await expect(error).toBeVisible();
  await editor(page).fill('Persisted edit.');
  await expect(error).toHaveCount(0);
  await page.evaluate(() => window.memoryFixture.flush());
});

test('only the expanded create form shows recovery and its footer stays in place',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 await mount(page,{reads:{[savedKey]:'hold',[createKey]:'hold'}});
 await held(page);await held(page,createKey);
 const saved=page.locator('.memory-note').filter({has:editor(page)});
 await expect(editor(page)).toBeDisabled();
 await expect(saved.locator('.memory-recovery, .error-text')).toHaveCount(0);
 await expect(page.getByText(/Checking for/)).toHaveCount(0);
 await page.getByRole('button',{name:'Add memory note',exact:true}).click();
 const create=page.locator('.memory-note').filter({has:page.getByRole('textbox',{name:'Note content: new thread note',exact:true})});
 await expect(create.getByRole('status')).toHaveText('Checking for a recovered draft…');
 const prior=await create.locator('footer').boundingBox();
 await release(page,createKey);
 await expect(create.getByRole('textbox',{name:'Note content: new thread note',exact:true})).toBeEnabled();
 await expect(create.getByText('Checking for a recovered draft…',{exact:true})).toHaveCount(0);
 expect((await create.locator('footer').boundingBox())!.y).toBeCloseTo(prior!.y,0);
 await release(page);
 await expect(editor(page)).toBeEnabled();
 await expect(saved.locator('.memory-recovery, .error-text')).toHaveCount(0);
});

test('a deleted note hands keyboard focus to the next, previous or add control', async ({ page }) => {
  const keyed = (key: string, revision = 3): Note => ({ id: `thread-a:${key}`, threadId: 'thread-a', key, content: `Saved ${key}.`, revision, author: 'user', updatedAt: '2026-11-07T00:00:00Z' });
  let failNext = false;
  const commands = await mount(page, { notes: [keyed('alpha'), keyed('beta'), keyed('gamma')] }, async (route, command) => {
    if (command.type === 'memory.delete' && failNext) { failNext = false; await route.fulfill({ status: 503, json: { error: { code: 'SYNTHETIC_FAILURE', message: 'Synthetic delete failed.' } } }); return; }
    await route.fulfill({ json: { commandId: command.id, seq: 2, result: {} } });
  });
  const publish = (keys: string[]) => page.evaluate(list => window.memoryFixture.publish(list), keys.map(keyed));
  const active = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('aria-label') ?? document.activeElement?.tagName);
  const remove = async (key: string, count: number, keyboard = false) => {
    const forget = page.getByRole('button', { name: `Forget ${key}`, exact: true });
    if (keyboard) { await forget.focus(); await forget.press('Enter'); }
    else await forget.click();
    const confirm = page.getByRole('button', { name: `Confirm forget ${key}`, exact: true });
    if (keyboard) await confirm.press('Enter');
    else await confirm.click();
    await expect.poll(() => commands.filter(item => item.type === 'memory.delete').length).toBe(count);
  };
  failNext = true;
  await remove('alpha', 1);
  await expect(page.getByRole('button', { name: 'Forget alpha', exact: true })).toBeVisible();
  await expect.poll(active).toBe('Forget alpha');
  await remove('beta', 2, true);
  await expect.poll(active).toBe('BODY');
  await publish(['alpha', 'beta', 'gamma']);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect.poll(active).toBe('BODY');
  await publish(['alpha', 'gamma']);
  await expect.poll(active).toBe('Forget gamma');
  await remove('gamma', 3);
  await publish(['alpha']);
  await expect.poll(active).toBe('Forget alpha');
  await remove('alpha', 4);
  await publish([]);
  await expect(page.getByRole('button', { name: 'Add note', exact: true })).toBeFocused();
});

test('a delete focus frame is cancelled during replacement thread layout', async ({ page }) => {
  const other = note('other', 1, 'thread-b');
  const commands = await mount(page, { notes: [note(), other] });
  await page.getByRole('button', { name: 'Forget decision', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm forget decision', exact: true }).click();
  await expect.poll(() => commands.filter(command => command.type === 'memory.delete').length).toBe(1);
  await page.evaluate(other => {
    const callbacks = new Map<number, FrameRequestCallback>();
    const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
    let next = 0;
    window.requestAnimationFrame = callback => { const id = ++next; callbacks.set(id, callback); return id; };
    window.cancelAnimationFrame = id => { callbacks.delete(id); };
    Object.assign(window, { deleteLayoutFrames: {
      count: () => callbacks.size,
      release: () => { window.requestAnimationFrame = request; window.cancelAnimationFrame = cancel; for (const callback of callbacks.values()) callback(performance.now()); callbacks.clear(); },
    } });
    window.memoryFixture.publish([other]);
  }, other);
  await expect.poll(() => page.evaluate(() => (window as unknown as { deleteLayoutFrames: { count(): number } }).deleteLayoutFrames.count())).toBe(1);
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find(button => button.textContent === 'Switch synthetic thread')!.focus();
    window.memoryFixture.onNextLayout(() => (window as unknown as { deleteLayoutFrames: { release(): void } }).deleteLayoutFrames.release());
    window.memoryFixture.change('thread-b');
  });
  await expect(page.getByRole('textbox', { name: 'Note content: other', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Switch synthetic thread', exact: true })).toBeFocused();
});

test('a disposed delete command cannot move focus after returning to its thread', async ({ page }) => {
  const gate = deferred(), other = note('other', 1, 'thread-b');
  const commands = await mount(page, { notes: [note(), other] }, async (route, command) => {
    await gate.promise; await route.fulfill({ json: { commandId: command.id, seq: 2, result: {} } });
  });
  await expect(editor(page)).toBeEnabled(); await editor(page).fill('Draft submitted before leaving this thread.');
  await page.evaluate(() => window.memoryFixture.flush());
  await page.getByRole('button', { name: 'Forget decision', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm forget decision and discard unsaved changes', exact: true }).click();
  await expect.poll(() => commands.filter(command => command.type === 'memory.delete').length).toBe(1);
  const switcher = page.getByRole('button', { name: 'Switch synthetic thread', exact: true });
  await switcher.click();
  await expect(page.getByRole('textbox', { name: 'Note content: other', exact: true })).toBeEnabled();
  await switcher.click();
  await expect(editor(page)).toBeEnabled();
  await switcher.focus();
  gate.resolve();
  await expect.poll(() => page.evaluate(key => window.memoryFixture.read(key), savedKey)).toBeNull();
  await page.evaluate(other => window.memoryFixture.publish([other]), other);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(switcher).toBeFocused();
});

test('a current delete still hands off focus when its removal snapshot precedes the receipt', async ({ page }) => {
  const gate = deferred();
  const commands = await mount(page, {}, async (route, command) => {
    await gate.promise; await route.fulfill({ json: { commandId: command.id, seq: 2, result: {} } });
  });
  await expect(editor(page)).toBeEnabled(); await editor(page).fill('Draft submitted before the removal snapshot.');
  await page.evaluate(() => window.memoryFixture.flush());
  await page.getByRole('button', { name: 'Forget decision', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm forget decision and discard unsaved changes', exact: true }).click();
  await expect.poll(() => commands.filter(command => command.type === 'memory.delete').length).toBe(1);
  const switcher = page.getByRole('button', { name: 'Switch synthetic thread', exact: true });
  await switcher.focus();
  await page.evaluate(() => window.memoryFixture.publish([]));
  await expect(editor(page)).toHaveCount(0);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(switcher).toBeFocused();
  gate.resolve();
  await expect.poll(() => page.evaluate(key => window.memoryFixture.read(key), savedKey)).toBeNull();
  await expect(page.getByRole('button', { name: 'Add note', exact: true })).toBeFocused();
});

test('byte-cap add control is inert at exactly 4096 bytes and re-enables after deletion (issue #4095 T03)', async ({ page }) => {
  const pad = (total: number) => {
    const base = Buffer.byteLength(JSON.stringify([{ key: 'cap', content: '' }]));
    return { id: 'thread-a:cap', threadId: 'thread-a', key: 'cap', content: 'x'.repeat(total - base), revision: 1, author: 'user', updatedAt: '2026-11-07T00:00:00Z' } as Note;
  };
  const full = pad(4096);
  expect(Buffer.byteLength(JSON.stringify([{ key: full.key, content: full.content }]))).toBe(4096);
  await mount(page, { notes: [full] });
  const add = page.getByRole('button', { name: 'Add memory note', exact: true });
  await expect(add).toBeDisabled();
  await expect(page.locator('#memory-byte-limit-note')).toHaveText('Thread notes are full. Remove or shorten a note to add another.');
  await expect(add).toHaveAttribute('aria-describedby', 'memory-byte-limit-note');
  await add.click({ force: true });
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await expect(page.getByRole('textbox', { name: /Note content/ })).toHaveCount(1); // only the existing note editor, no fresh form
  await expect(page.locator('#memory-draft\\:thread-a\\:create')).toHaveCount(0);
  await page.evaluate(() => window.memoryFixture.publish([]));
  await expect(page.getByRole('button', { name: 'Add note', exact: true })).toBeEnabled();
});

test('byte-cap add control stays enabled at 4095 bytes (issue #4095)', async ({ page }) => {
  const base = Buffer.byteLength(JSON.stringify([{ key: 'cap', content: '' }]));
  const under = { id: 'thread-a:cap', threadId: 'thread-a', key: 'cap', content: 'x'.repeat(4095 - base), revision: 1, author: 'user', updatedAt: '2026-11-07T00:00:00Z' } as Note;
  expect(Buffer.byteLength(JSON.stringify([{ key: under.key, content: under.content }]))).toBe(4095);
  await mount(page, { notes: [under] });
  await expect(page.getByRole('button', { name: 'Add memory note', exact: true })).toBeEnabled();
  await expect(page.locator('#memory-byte-limit-note')).toHaveCount(0);
});
