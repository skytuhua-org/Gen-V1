import {test,expect,type Page} from '@playwright/test';
import {DEFAULT_PREFERENCES} from '../../packages/contracts/preferences';
import {taskDesignScenes} from '../../scripts/task-design-scenes';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';

// Explicit renderer fixtures. No source write, publishing or provider execution.
const review={title:'Review the compatibility note',items:[
  {id:'signature',label:'Public signature',detail:'Existing callers keep the same function signature.',evidence:[{label:'Proposed note',value:'The checkout total accepts the existing items argument. No caller changes are required.'}]},
  {id:'empty',label:'Empty basket',detail:'An empty basket returns zero.',evidence:[{label:'Proposed note',value:'An empty basket returns 0 without throwing.'}]},
]};
const parameters={title:'Image adjustments',controls:[
  {id:'quality',label:'Quality',type:'range',min:10,max:100,step:5,value:80},
  {id:'width',label:'Width',type:'number',min:320,max:4096,step:1,value:1600},
  {id:'metadata',label:'Include metadata',type:'boolean',value:false},
  {id:'format',label:'Format',type:'choice',value:'png',options:[{value:'png',label:'PNG'},{value:'webp',label:'WebP'}]},
  {id:'limit',label:'File size limit',type:'number',min:1,max:20,value:null},
]};
async function open(page:Page,type:'ReviewQueue'|'ParameterControls',action?:Parameters<typeof serveTaskFixture>[2],motion:'system'|'off'='system'){
  const snapshot=taskFixture({root:'view',elements:{view:{type,props:{dataBinding:'data',stateKey:'draft',actionId:'ask',actionLabel:type==='ReviewQueue'?'Send review':'Apply adjustments'}}}},{data:type==='ReviewQueue'?review:parameters});
  snapshot.artifacts[0].title=type==='ReviewQueue'?review.title:parameters.title;
  snapshot.settings.preferences={...DEFAULT_PREFERENCES,...snapshot.settings.preferences,motion};
  const host=await serveTaskFixture(page,snapshot,action);await page.goto('/');
  await expect(page.locator('.interaction-tools')).toBeVisible();return host;
}

async function decideReview(page:Page){
  await page.getByRole('radio',{name:'Accept',exact:true}).check();
  await page.getByRole('button',{name:'Next item',exact:true}).click();
  await page.getByRole('radio',{name:'Defer',exact:true}).check();
}

test('review puts the supplied material before its compact navigation and decisions',async({page})=>{
  await open(page,'ReviewQueue');
  const material=page.getByText(review.items[0].evidence[0].value,{exact:true});await expect(material).toBeVisible();
  const geometry=await page.locator('.review-queue-layout').evaluate(node=>{
    const material=node.querySelector('.review-item-material')!.getBoundingClientRect(),decisions=node.querySelector('.review-decisions')!.getBoundingClientRect(),nav=node.querySelector('nav')!.getBoundingClientRect();
    return {materialBottom:material.bottom,decisionsTop:decisions.top,navTop:nav.top,bodyTop:material.top};
  });
  expect(geometry.decisionsTop).toBeGreaterThanOrEqual(geometry.materialBottom-1);expect(geometry.navTop).toBeGreaterThan(geometry.decisionsTop);
  expect((await page.getByRole('textbox',{name:'Review comment',exact:true}).boundingBox())!.height).toBeLessThan(75);
});

test('material review keeps decisions, comments, validation and the exact content envelope across reload',async({page})=>{
  const host=await open(page,'ReviewQueue');
  await page.getByRole('radio',{name:'Request changes',exact:true}).check();await page.getByRole('button',{name:'Next item',exact:true}).click();
  await page.getByRole('radio',{name:'Accept',exact:true}).check();await page.getByRole('button',{name:'Send review',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'Add a comment'})).toBeVisible();await expect(page.getByText(review.items[0].evidence[0].value,{exact:true})).toBeVisible();
  await page.getByRole('textbox',{name:'Review comment',exact:true}).fill('State which argument remains compatible.');
  await expect.poll(()=>host.snapshot.userStates[0].values.draft).toMatchObject({selectedId:'signature',items:{signature:{decision:'revise',comment:'State which argument remains compatible.'},empty:{decision:'approve'}}});
  await page.reload();await expect(page.getByRole('radio',{name:'Request changes',exact:true})).toBeChecked();await expect(page.getByRole('textbox',{name:'Review comment',exact:true})).toHaveValue('State which argument remains compatible.');
  await page.getByRole('button',{name:'Send review',exact:true}).click();
  await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({reviews:[{itemId:'signature',decision:'revise',comment:'State which argument remains compatible.'},{itemId:'empty',decision:'approve',comment:''}]});
  expect(host.commands.some(command=>command.type==='operation.approve')).toBe(false);
});

for (const presentation of ['passages', 'patch-notes'] as const) test(`${presentation} keeps both evidence items visible while editing their decisions`, async ({ page }) => {
  const patch = presentation === 'patch-notes';
  const source = patch ? { ...review, items: [
    { ...review.items[0], patch: { file: 'src/cart.ts', before: 'return price;', after: 'return price * quantity;', beforeStart: 18, afterStart: 20 } },
    { ...review.items[1], patch: { file: 'tests/cart.test.ts', before: '', after: 'expect(total([])).toBe(0);' } }
  ] } : review;
  const snapshot = taskFixture({ root: 'review', elements: {
    review: { type: 'ReviewQueue', props: { dataBinding: 'review', stateKey: 'decisions', actionId: 'ask', presentation } }
  } }, { review: source });
  const host = await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const signature = page.getByRole('article', { name: 'Public signature', exact: true });
  const empty = page.getByRole('article', { name: 'Empty basket', exact: true });
  await expect(signature.getByText(review.items[0].evidence[0].value, { exact: true })).toBeVisible();
  await expect(empty.getByText(review.items[1].evidence[0].value, { exact: true })).toBeVisible();
  const inspector = page.getByRole('region', { name: 'Review decision', exact: true });
  await expect(inspector.getByRole('heading', { name: 'Public signature', exact: true })).toBeVisible();
  const editor = await inspector.getByRole('textbox', { name: 'Review comment', exact: true }).elementHandle();
  const hunk = page.getByRole('figure', { name: 'Selected patch', exact: true });
  if (patch) {
    await expect(hunk).toContainText('src/cart.ts');
    await expect(hunk).toContainText('return price * quantity;');
    await expect(hunk.getByText('Before line 18', { exact: true })).toBeAttached();
    await expect(hunk.getByText('After line 20', { exact: true })).toBeAttached();
    await expect(hunk.getByText('18', { exact: true })).toBeVisible();
    await expect(hunk.getByText('20', { exact: true })).toBeVisible();
    expect((await hunk.boundingBox())!.y).toBeLessThan((await signature.boundingBox())!.y);
  }
  await inspector.getByRole('radio', { name: 'Request changes', exact: true }).check();
  await inspector.getByRole('textbox', { name: 'Review comment', exact: true }).fill('Name the compatible argument.');
  await empty.getByRole('button', { name: 'Review Empty basket', exact: true }).click();
  await expect(inspector.getByRole('heading', { name: 'Empty basket', exact: true })).toBeVisible();
  expect(await inspector.getByRole('textbox', { name: 'Review comment', exact: true }).evaluate((node, previous) => node === previous, editor)).toBe(true);
  if (patch) {
    await expect(hunk).toContainText('tests/cart.test.ts');
    await expect(hunk).toContainText('expect(total([])).toBe(0);');
    await expect(hunk.getByText(/(?:Before|After) line [0-9]/)).toHaveCount(0);
  }
  await inspector.getByRole('radio', { name: 'Accept', exact: true }).check();
  await expect(signature).toContainText('Name the compatible argument.');
  await page.getByRole('button', { name: 'Send review', exact: true }).click();
  await expect.poll(() => host.commands.find(command => command.type === 'action.submit')?.payload.payload).toEqual({
    reviews: [{ itemId: 'signature', decision: 'revise', comment: 'Name the compatible argument.' }, { itemId: 'empty', decision: 'approve', comment: '' }]
  });
});

test('desktop patch review keeps its decision controls anchored on a note-only item', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const source = { ...review, items: [
    { ...review.items[0], patch: { file: 'src/cart.ts', before: 'return price;', after: 'return price * quantity;' } },
    review.items[1],
  ] };
  const snapshot = taskFixture({ root: 'review', elements: {
    review: { type: 'ReviewQueue', props: { dataBinding: 'review', stateKey: 'decisions', actionId: 'ask', presentation: 'patch-notes' } },
  } }, { review: source });
  const host = await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const inspector = page.getByRole('region', { name: 'Review decision', exact: true });
  const comment = inspector.getByRole('textbox', { name: 'Review comment', exact: true });
  const hunk = page.getByRole('figure', { name: 'Selected patch', exact: true });
  await expect(hunk).toContainText('return price * quantity;');
  await inspector.getByRole('radio', { name: 'Request changes', exact: true }).check();
  await comment.fill('List the compatible callers.');
  const previousInspector = await inspector.elementHandle();
  const anchor = await inspector.boundingBox();
  const commentAnchor = await comment.boundingBox();

  const next = inspector.getByRole('button', { name: 'Next item', exact: true });
  await next.press('Enter');
  await expect(inspector.getByRole('heading', { name: 'Empty basket', exact: true })).toBeVisible();
  await expect(hunk).toHaveCount(0);
  await expect(page.getByText('No code hunk supplied for this item.', { exact: true })).toBeVisible();
  await expect(next).toBeFocused();
  await expect(next).toBeDisabled();
  await next.press('Enter');
  await expect(inspector.getByRole('heading', { name: 'Empty basket', exact: true })).toBeVisible();
  expect(await inspector.boundingBox()).toEqual(anchor);
  expect(await comment.boundingBox()).toEqual(commentAnchor);

  await inspector.getByRole('radio', { name: 'Accept', exact: true }).check();
  await inspector.getByRole('button', { name: 'Previous item', exact: true }).press('Enter');
  await expect(hunk).toContainText('return price * quantity;');
  await expect(comment).toHaveValue('List the compatible callers.');
  expect(await inspector.evaluate((node, previous) => node === previous, previousInspector)).toBe(true);
  expect(await inspector.boundingBox()).toEqual(anchor);
  expect(host.commands.filter(command => command.type === 'action.submit')).toHaveLength(0);
});

for (const motion of ['no-preference', 'reduce'] as const) {
  test(`desktop saved patch review anchors decisions and the exact submission (${motion})`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.emulateMedia({ reducedMotion: motion });
    await page.addInitScript(() => {
      const original = Element.prototype.animate;
      const receipts: { frames: Keyframe[]; duration: number | CSSNumericValue | string | undefined }[] = [];
      Object.assign(window, { patchReceiptCues: receipts });
      Element.prototype.animate = function (frames, options) {
        if (this.closest('.review-submit-action') && this.textContent === 'Review sent' && Array.isArray(frames)) {
          receipts.push({ frames, duration: typeof options === 'number' ? options : options?.duration });
        }
        return original.call(this, frames, options);
      };
    });
    const scene = taskDesignScenes().find(entry => entry.id === 'review-patch')!;
    const snapshot = taskFixture(scene.spec, scene.inputs, scene.values);
    snapshot.artifacts[0].title = scene.title;
    snapshot.artifacts[0].actions.sendReview = { kind: 'agent' };
    snapshot.messages[0].role = 'user';
    snapshot.messages[0].content = scene.request;
    snapshot.threads[0].title = scene.threadTitle!;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const host = await serveTaskFixture(page, snapshot, async () => { await held; });
    await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));

    const queue = page.getByRole('region', { name: 'Compatibility wording', exact: true });
    const inspector = queue.getByRole('region', { name: 'Review decision', exact: true });
    const signature = queue.getByRole('article', { name: 'Public signature', exact: true });
    const empty = queue.getByRole('article', { name: 'Empty basket', exact: true });
    const hunk = queue.getByRole('figure', { name: 'Selected patch', exact: true });
    const comment = inspector.getByRole('textbox', { name: 'Review comment', exact: true });
    const next = inspector.getByRole('button', { name: 'Next item', exact: true });
    const previous = inspector.getByRole('button', { name: 'Previous item', exact: true });
    const button = (name: string) => queue.getByRole('button', { name, exact: true });
    const send = button('Send review');
    const count = queue.getByRole('status');
    const disclosure = page.getByRole('button', { name: 'Full supplied patch', exact: true });
    const reviewComment = 'State which callers were checked.';
    const commands = () => host.commands.filter(command => command.type === 'action.submit')
      .map(({ payload }) => ({ actionId: payload.actionId, payload: payload.payload }));
    const cues = () => page.evaluate(() => (window as unknown as { patchReceiptCues: unknown[] }).patchReceiptCues);
    const visibleTextCount = (text: string) => queue.getByText(text, { exact: true }).filter({ visible: true })
      .evaluateAll(nodes => nodes.filter(node => {
        const { width, height } = node.getBoundingClientRect();
        return width > 1 && height > 1 && getComputedStyle(node).clip === 'auto';
      }).length);
    const geometry = () => queue.evaluate(node => {
      const boxes = (selector: string) => node.querySelector(selector)!.getBoundingClientRect().toJSON();
      return {
        action: boxes('.review-submit-action'),
        pager: boxes('.review-item-pagination'),
        comment: boxes('.review-comment textarea'),
      };
    });
    try {
      await page.goto('/');
      expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
      await expect(hunk).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expect(signature.getByText('Checkout totals now include item quantity. Existing callers keep the same total(items) signature.', { exact: true })).toBeVisible();
      await expect(empty.getByText('An empty basket returns zero without throwing.', { exact: true })).toBeVisible();
      await expect(hunk).toContainText('return sum + item.price;');
      await expect(hunk).toContainText('return sum + item.price * item.quantity;');
      await expect(hunk.getByText('Before line 12', { exact: true })).toBeAttached();
      await expect(hunk.getByText('After line 12', { exact: true })).toBeAttached();
      await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
      expect.soft(await visibleTextCount('Public signature')).toBe(1);
      expect.soft(await hunk.locator('figcaption').innerText()).toBe('src/total.ts');
      await expect.soft(hunk).toHaveAccessibleDescription('Public signature', { timeout: 800 });
      expect.soft(await visibleTextCount('0 of 2 reviewed')).toBe(1);
      expect.soft(await queue.getByText('Decide on 2 more items.', { exact: true }).count()).toBe(0);
      expect.soft(await inspector.getByRole('button', { name: 'Send review', exact: true }).count()).toBe(1);

      const choices = inspector.locator('.review-decision-choice');
      await expect(choices).toHaveText(['Accept', 'Request changes', 'Defer']);
      expect.soft(await choices.evaluateAll(nodes => new Set(nodes.map(node => node.getBoundingClientRect().top)).size)).toBe(1);
      const initial = await geometry();
      expect.soft(initial.action.top).toBeGreaterThanOrEqual(initial.pager.bottom);
      expect.soft(initial.action.top - initial.pager.bottom, 'Submit belongs directly after its decision pager').toBeLessThanOrEqual(16);
      const control = await send.elementHandle();
      const announcement = await count.elementHandle();

      await inspector.getByRole('radio', { name: 'Request changes', exact: true }).check();
      await next.press('Enter');
      await expect(next).toBeFocused();
      await expect(next).toBeDisabled();
      await expect(hunk).toHaveCount(0);
      await expect(empty.getByText('No code hunk supplied for this item.', { exact: true })).toBeVisible();
      await expect(empty.getByRole('button', { name: 'Review Empty basket', exact: true })).toHaveAttribute('aria-current', 'step');
      expect.soft(await visibleTextCount('Empty basket')).toBe(1);
      const note = await geometry();
      expect.soft(note.action).toEqual(initial.action);
      expect.soft(note.comment).toEqual(initial.comment);
      await inspector.getByRole('radio', { name: 'Accept', exact: true }).check();
      await expect(queue.getByText('Explain the requested changes before sending.', { exact: true })).toBeVisible();
      await send.press('Enter');
      await expect(queue.getByRole('status').filter({ hasText: 'Add a comment explaining the requested changes.' })).toBeVisible();
      await expect(inspector.getByRole('heading', { name: 'Public signature', exact: true })).toBeVisible();
      expect(commands()).toEqual([]);
      await comment.fill(reviewComment);
      await next.press('Enter');
      await expect(inspector.getByRole('radio', { name: 'Accept', exact: true })).toBeChecked();
      await expect(signature).toContainText(reviewComment);
      await previous.press('Enter');
      await expect(previous).toBeFocused();
      await expect(previous).toBeDisabled();
      await expect(hunk).toContainText('src/total.ts');
      await expect(comment).toHaveValue(reviewComment);
      expect.soft((await geometry()).action).toEqual(initial.action);
      await next.press('Enter');

      await disclosure.press('Enter');
      await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
      const fullPatch = page.locator('.artifact .diff');
      await expect(fullPatch).toBeVisible();
      await expect(fullPatch).toContainText('return sum + item.price * item.quantity;');
      expect.soft(await visibleTextCount('2 of 2 reviewed')).toBe(1);
      expect.soft(await queue.getByText('Ready to send 2 decisions.', { exact: true }).count()).toBe(0);
      const ready = (await geometry()).action;
      await send.press('Enter');
      const sending = button('Sending…');
      await expect(sending).toBeFocused();
      await expect(sending).toHaveAttribute('aria-busy', 'true');
      expect((await geometry()).action).toEqual(ready);
      expect(await sending.evaluate((node, original) => node === original, control)).toBe(true);
      const expected = [{
        actionId: 'sendReview',
        payload: { reviews: [
          { itemId: 'signature', decision: 'revise', comment: reviewComment },
          { itemId: 'empty', decision: 'approve', comment: '' },
        ] },
      }];
      await expect.poll(commands).toEqual(expected);
      await sending.press('Enter');
      release();
      const sent = button('Review sent');
      await expect(sent).toBeFocused();
      await expect(sent).toBeDisabled();
      expect((await geometry()).action).toEqual(ready);
      expect(await sent.evaluate((node, original) => node === original, control)).toBe(true);
      expect.soft(await visibleTextCount('Review sent')).toBe(1);
      const announced = count.filter({ hasText: '2 decisions sent for review' });
      await expect(announced).toHaveText('2 decisions sent for review');
      expect(await announced.evaluate((node, original) => node === original, announcement)).toBe(true);
      expect.soft(await visibleTextCount('2 decisions sent for review')).toBe(0);
      const acceptedCue = [{ frames: [{ opacity: .48 }, { opacity: 1 }], duration: motion === 'reduce' ? 80 : 160 }];
      await expect.configure({ soft: true }).poll(cues, { timeout: 1200 }).toEqual(acceptedCue);
      await expect.poll(() => sent.evaluate(node => node.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length)).toBe(0);
      await sent.press('Enter');
      expect(commands()).toEqual(expected);

      await host.publish();
      await expect(sent).toBeFocused();
      expect.soft(await cues()).toEqual(acceptedCue);
      await page.reload();
      await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
      await expect(inspector.getByRole('radio', { name: 'Accept', exact: true })).toBeChecked();
      await expect(sent).toHaveCount(0);
      expect(await cues()).toEqual([]);
      await previous.press('Enter');
      await expect(comment).toHaveValue(reviewComment);
      expect(commands()).toEqual(expected);
    } finally {
      release();
    }
  });
}

test('desktop copy review keeps labeled decisions compact with stable pager focus and motion', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(() => {
    const cues: { frames: Keyframe[]; duration: number | CSSNumericValue | string | undefined }[] = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (this.matches('.review-decision-panel h4') && Array.isArray(frames)) {
        cues.push({ frames, duration: typeof options === 'number' ? options : options?.duration });
      }
      return animate.call(this, frames, options);
    };
    Object.assign(window, { copyHeadingCues: cues });
  });
  const snapshot = taskFixture({ root: 'review', elements: {
    review: { type: 'ReviewQueue', props: { dataBinding: 'review', stateKey: 'decisions', actionId: 'ask', presentation: 'passages' } },
  } }, { review });
  snapshot.settings.preferences = { ...DEFAULT_PREFERENCES, motion: 'system' };
  const host = await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const inspector = page.getByRole('region', { name: 'Review decision', exact: true });
  await expect(inspector.getByRole('heading', { name: 'Public signature', exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const choices = inspector.locator('.review-decision-choice');
  await expect(choices).toHaveText(['Accept', 'Request changes', 'Defer']);
  expect(await choices.evaluateAll(nodes => new Set(nodes.map(node => Math.round(node.getBoundingClientRect().y))).size)).toBe(1);
  const pane = page.getByRole('region', { name: 'Review passages', exact: true });
  await expect(pane.getByRole('article')).toHaveCount(2);
  expect(await pane.evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);

  const comment = inspector.getByRole('textbox', { name: 'Review comment' });
  await inspector.getByRole('radio', { name: 'Request changes' }).check();
  await comment.fill('Name the compatible argument.');
  const next = inspector.getByRole('button', { name: 'Next item' });
  const previous = inspector.getByRole('button', { name: 'Previous item' });
  await next.press('Enter');
  await expect(inspector.getByRole('heading', { name: 'Empty basket' })).toBeVisible();
  await expect(next).toBeFocused();
  await expect(next).toBeDisabled();
  await inspector.getByRole('radio', { name: 'Accept' }).check();
  await previous.press('Enter');
  await expect(previous).toBeFocused();
  await expect(previous).toBeDisabled();
  await expect(comment).toHaveValue('Name the compatible argument.');

  const cues = () => page.evaluate(() => (window as unknown as { copyHeadingCues: { frames: Keyframe[]; duration: number }[] }).copyHeadingCues);
  expect((await cues()).map(cue => cue.frames)).toEqual(Array.from({ length: 2 }, () => [{ opacity: .9 }, { opacity: 1 }]));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await next.press('Enter');
  await expect(inspector.getByRole('heading', { name: 'Empty basket' })).toBeVisible();
  await expect.poll(async () => (await cues()).length).toBe(3);
  expect((await cues())[2].frames).toEqual([{ opacity: .9 }, { opacity: 1 }]);
  expect((await cues())[2].duration).toBeLessThanOrEqual(80);

  snapshot.settings.preferences = { ...DEFAULT_PREFERENCES, motion: 'off' };
  await host.publish();
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'off');
  await previous.press('Enter');
  await expect(comment).toHaveValue('Name the compatible argument.');
  expect(await cues()).toHaveLength(3);
  await page.getByRole('button', { name: 'Send review', exact: true }).click();
  await expect.poll(() => host.commands.find(command => command.type === 'action.submit')?.payload.payload).toEqual({
    reviews: [{ itemId: 'signature', decision: 'revise', comment: 'Name the compatible argument.' }, { itemId: 'empty', decision: 'approve', comment: '' }],
  });
});

for (const policy of ['full', 'reduced', 'off'] as const) {
  test(`desktop saved copy review counts completed comments and focuses the blocker (${policy})`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.emulateMedia({ reducedMotion: policy === 'reduced' ? 'reduce' : 'no-preference' });
    await page.addInitScript(() => {
      const original = Element.prototype.animate;
      const cues: { target: string | null; frames: Keyframe[]; duration: unknown }[] = [];
      Object.assign(window, { copyReviewCues: cues });
      Element.prototype.animate = function (frames, options) {
        if (this.matches('.review-decision-panel h4, .review-submission-receipt') && Array.isArray(frames)) {
          cues.push({ target: this.textContent, frames, duration: typeof options === 'number' ? options : options?.duration });
        }
        return original.call(this, frames, options);
      };
    });
    const scene = taskDesignScenes().find(entry => entry.id === 'review-copy')!;
    const snapshot = taskFixture(scene.spec, scene.inputs, scene.values);
    snapshot.artifacts[0].title = scene.title;
    snapshot.artifacts[0].actions.sendReview = { kind: 'agent' };
    snapshot.messages[0].role = 'user';
    snapshot.messages[0].content = scene.request;
    snapshot.threads[0].title = scene.threadTitle ?? scene.title;
    snapshot.settings.preferences = { ...DEFAULT_PREFERENCES, motion: policy === 'off' ? 'off' : 'system' };
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const host = await serveTaskFixture(page, snapshot, async () => { await held; });
    await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));

    const queue = page.getByRole('region', { name: 'Compatibility wording', exact: true });
    const inspector = queue.getByRole('region', { name: 'Review decision', exact: true });
    const signature = queue.getByRole('article', { name: 'Public signature', exact: true });
    const empty = queue.getByRole('article', { name: 'Empty basket', exact: true });
    const comment = inspector.getByRole('textbox', { name: 'Review comment', exact: true });
    const button = (name: string) => queue.getByRole('button', { name, exact: true });
    const action = queue.locator('.review-submit-action');
    const activeLabel = action.locator('[data-active]');
    const requirement = 'For Public signature';
    const footer = queue.getByText(requirement, { exact: true });
    const geometry = () => action.evaluate(node => {
      const box = node.getBoundingClientRect(), row = node.closest('.interaction-footer')!.getBoundingClientRect();
      return { x: box.x - row.x, y: box.y - row.y, width: box.width, height: box.height };
    });
    const submitCommands = () => host.commands.filter(command => command.type === 'action.submit').map(({ payload }) => ({
      actionId: payload.actionId, payload: payload.payload, dataRevisions: payload.dataRevisions,
    }));
    const readCues = () => page.evaluate(() => (window as unknown as { copyReviewCues: unknown[] }).copyReviewCues);
    const duration = policy === 'reduced' ? 80 : 160;
    const selectionCue = (target: string) => ({ target, frames: [{ opacity: .9 }, { opacity: 1 }], duration });

    try {
      await page.goto('/');
      expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
      await expect(signature.getByText('Checkout totals now include item quantity. Existing callers keep the same total(items) signature.', { exact: true })).toBeVisible();
      await expect(empty.getByText('An empty basket returns zero without throwing.', { exact: true })).toBeVisible();
      const originalComment = await comment.elementHandle();
      const originalSend = await action.elementHandle();
      await expect(action).toHaveAccessibleName('Send review');
      expect(await readCues()).toEqual([]);

      await inspector.getByRole('radio', { name: 'Request changes', exact: true }).check();
      await comment.fill('   ');
      await expect(queue.getByText('0 of 2 reviewed', { exact: true })).toBeVisible();
      await action.press('Enter');
      await expect(queue.getByText('Choose a decision for every item before sending the review.', { exact: true })).toBeVisible();
      await expect(footer).toHaveCount(0);
      expect(submitCommands()).toEqual([]);

      await inspector.getByRole('button', { name: 'Next item', exact: true }).press('Enter');
      await expect(inspector.getByRole('heading', { name: 'Empty basket', exact: true })).toBeVisible();
      await inspector.getByRole('radio', { name: 'Accept', exact: true }).check();
      await expect(queue.getByText('1 of 2 reviewed', { exact: true })).toBeVisible();
      await expect(signature.getByText('Comment needed', { exact: true })).toBeVisible();
      await expect.soft(footer).toHaveCount(1, { timeout: 750 });
      await expect(comment).not.toHaveAttribute('aria-invalid', 'true');
      await expect(action).toBeEnabled();
      await expect.soft(action).toHaveAccessibleName('Add comment', { timeout: 750 });
      await expect.soft(activeLabel).toHaveText('Add comment', { timeout: 750 });
      await expect.soft(action).toHaveAccessibleDescription(requirement, { timeout: 750 });
      const { gap, rowOffset } = await action.evaluate(node => {
        const button = node.getBoundingClientRect();
        const note = node.closest('.interaction-footer')!.querySelector('.review-readiness')!.getBoundingClientRect();
        return { gap: button.left - note.right, rowOffset: Math.abs((button.top + button.bottom - note.top - note.bottom) / 2) };
      });
      expect.soft(gap, 'The named correction description sits beside the action it explains').toBeLessThanOrEqual(16);
      expect(gap).toBeGreaterThanOrEqual(8);
      expect(rowOffset).toBeLessThanOrEqual(2);
      const actionBox = await geometry();

      await action.press('Enter');
      await expect(inspector.getByRole('heading', { name: 'Public signature', exact: true })).toBeVisible();
      await expect(comment).toBeFocused();
      await expect(comment).toHaveValue('   ');
      await expect(comment).toHaveAttribute('aria-invalid', 'true');
      await expect(comment).toHaveAttribute('aria-required', 'true');
      await expect.soft(comment).toHaveAccessibleDescription(requirement, { timeout: 750 });
      const footerId = await queue.locator('.review-readiness').getAttribute('id');
      expect(footerId).toBeTruthy();
      await expect(comment).toHaveAttribute('aria-describedby', footerId!);
      expect(await comment.evaluate((node, original) => node === original, originalComment)).toBe(true);
      expect(await action.evaluate((node, original) => node === original, originalSend)).toBe(true);
      await expect.soft(footer).toHaveCount(1, { timeout: 750 });
      expect(await geometry()).toEqual(actionBox);
      await expect(queue.getByText('Add a comment explaining the requested changes.', { exact: true })).toHaveCount(0);
      const selectionCues = policy === 'off' ? [] : [selectionCue('Empty basket'), selectionCue('Public signature')];
      expect(await readCues()).toEqual(selectionCues);

      await action.press('Enter');
      await expect(comment).toBeFocused();
      expect(await readCues()).toEqual(selectionCues);
      expect(submitCommands()).toEqual([]);

      const corrected = '  State which argument remains compatible.  ';
      await comment.fill(corrected);
      await expect(comment).toBeFocused();
      await expect(comment).not.toHaveAttribute('aria-invalid', 'true');
      await expect(footer).toHaveCount(0);
      await expect(signature.getByText('Changes requested', { exact: true })).toBeVisible();
      await expect(queue.getByText('2 of 2 reviewed', { exact: true })).toBeVisible();
      await expect(queue.getByText('Ready to send 2 decisions.', { exact: true })).toBeVisible();
      await expect(action).toHaveAccessibleName('Send review');
      expect(await geometry()).toEqual(actionBox);
      expect(submitCommands()).toEqual([]);

      await action.press('Enter');
      const sending = button('Sending…');
      await expect(sending).toBeFocused();
      await expect(sending).toBeDisabled();
      expect(await geometry()).toEqual(actionBox);
      expect(await sending.evaluate((node, original) => node === original, originalSend)).toBe(true);
      const expected = [{
        actionId: 'sendReview',
        payload: { reviews: [
          { itemId: 'signature', decision: 'revise', comment: corrected },
          { itemId: 'empty', decision: 'approve', comment: '' },
        ] },
        dataRevisions: { 'input-passages': 1 },
      }];
      await expect.poll(submitCommands).toEqual(expected);
      await sending.press('Enter');
      release();

      const sent = button('Review sent');
      const status = '2 decisions sent for review';
      await expect(sent).toBeFocused();
      await expect(sent).toBeDisabled();
      expect(await geometry()).toEqual(actionBox);
      expect(await sent.evaluate((node, original) => node === original, originalSend)).toBe(true);
      await expect(queue.getByRole('status').filter({ hasText: status })).toHaveText(status);
      const receiptFrames = policy === 'full'
        ? [{ opacity: .48, transform: 'translateY(3px)' }, { opacity: 1, transform: 'translateY(0)' }]
        : [{ opacity: .48 }, { opacity: 1 }];
      const expectedCues = policy === 'off' ? [] : [...selectionCues, { target: status, frames: receiptFrames, duration }];
      expect(await readCues()).toEqual(expectedCues);
      await sent.press('Enter');
      expect(submitCommands()).toEqual(expected);

      await host.publish();
      await expect(sent).toBeFocused();
      expect(await readCues()).toEqual(expectedCues);
    } finally {
      release();
    }
  });
}

test('desktop passive copy review keeps local decisions and the original count', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const scene = taskDesignScenes().find(entry => entry.id === 'review-copy')!;
  const props = scene.spec.elements[scene.spec.root].props;
  delete props.actionId;
  const host = await serveTaskFixture(page, taskFixture(scene.spec, scene.inputs, scene.values));
  await page.goto('/');
  const queue = page.getByRole('region', { name: 'Compatibility wording', exact: true });
  const inspector = queue.getByRole('region', { name: 'Review decision', exact: true });
  const signature = queue.getByRole('article', { name: 'Public signature', exact: true });
  const comment = inspector.getByRole('textbox', { name: 'Review comment', exact: true });

  await inspector.getByRole('radio', { name: 'Request changes', exact: true }).check();
  await expect(queue.getByText('1 of 2 reviewed', { exact: true })).toBeVisible();
  await expect(signature.getByText('Changes requested', { exact: true })).toBeVisible();
  await expect(comment).not.toHaveAttribute('aria-invalid', 'true');
  await expect(queue.getByRole('button', { name: 'Send review', exact: true })).toHaveCount(0);
  await expect(queue.getByText('Add a comment for Public signature.', { exact: true })).toHaveCount(0);
  await expect.poll(() => host.snapshot.userStates[0].values.copyReview).toMatchObject({
    selectedId: 'signature', items: { signature: { decision: 'revise', comment: '' } },
  });
  expect(host.commands.some(command => command.type === 'action.submit')).toBe(false);
});

test('desktop restored copy review routes successive blockers in source order', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const scene = taskDesignScenes().find(entry => entry.id === 'review-copy')!;
  const snapshot = taskFixture(scene.spec, scene.inputs, {
    copyReview: { selectedId: 'empty', items: {
      empty: { decision: 'revise', comment: '   ' },
      signature: { decision: 'revise', comment: '' },
    } },
  });
  snapshot.artifacts[0].actions.sendReview = { kind: 'agent' };
  const host = await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const queue = page.getByRole('region', { name: 'Compatibility wording', exact: true });
  const inspector = queue.getByRole('region', { name: 'Review decision', exact: true });
  const action = queue.getByRole('button', { name: 'Add comment', exact: true });
  const comment = inspector.getByRole('textbox', { name: 'Review comment', exact: true });

  await expect(inspector.getByRole('heading', { name: 'Empty basket', exact: true })).toBeVisible();
  await expect(queue.getByText('0 of 2 reviewed', { exact: true })).toBeVisible();
  await expect(queue.getByText('Comment needed', { exact: true })).toHaveCount(2);
  await expect(action).toHaveAccessibleDescription('For Public signature');
  await action.press('Enter');
  await expect(inspector.getByRole('heading', { name: 'Public signature', exact: true })).toBeVisible();
  await expect(comment).toBeFocused();
  await expect(comment).toHaveAccessibleDescription('For Public signature');

  await comment.fill('Name the supported argument.');
  await expect(queue.getByText('1 of 2 reviewed', { exact: true })).toBeVisible();
  await expect(action).toHaveAccessibleDescription('For Empty basket');
  await expect(comment).toBeFocused();
  await action.press('Enter');
  await expect(inspector.getByRole('heading', { name: 'Empty basket', exact: true })).toBeVisible();
  await expect(comment).toBeFocused();
  await expect(comment).toHaveValue('   ');
  await expect(comment).toHaveAccessibleDescription('For Empty basket');
  expect(host.commands.some(command => command.type === 'action.submit')).toBe(false);
});

for (const activation of ['keyboard', 'pointer'] as const) test(`desktop copy review prioritizes missing then overlong comments and guards a stale correction activation (${activation})`, async ({ page }) => {
  const scene = taskDesignScenes().find(entry => entry.id === 'review-copy')!;
  scene.spec.elements[scene.spec.root].props.actionLabel = 'Send compatibility review';
  const overlong = 'x'.repeat(2001);
  const atLimit = overlong.slice(0, 2000);
  const emptyComment = 'Explain that the empty basket still returns zero.';
  const snapshot = taskFixture(scene.spec, scene.inputs, {
    copyReview: { selectedId: 'signature', items: {
      signature: { decision: 'revise', comment: overlong },
      empty: { decision: 'revise', comment: '   ' },
    } },
  });
  snapshot.artifacts[0].actions.sendReview = { kind: 'agent' };
  snapshot.settings.preferences = { ...DEFAULT_PREFERENCES, motion: 'off' };
  const host = await serveTaskFixture(page, snapshot);
  const submitted = () => host.commands.filter(command => command.type === 'action.submit').map(({ payload }) => ({
    actionId: payload.actionId, payload: payload.payload, dataRevisions: payload.dataRevisions,
  }));
  await page.goto('/');
  const queue = page.getByRole('region', { name: 'Compatibility wording', exact: true });
  const inspector = queue.getByRole('region', { name: 'Review decision', exact: true });
  const action = queue.locator('.review-submit-action');
  const comment = inspector.getByRole('textbox', { name: 'Review comment', exact: true });
  await expect(queue.getByText('0 of 2 reviewed', { exact: true })).toBeVisible();
  await expect(queue.getByRole('article', { name: 'Public signature', exact: true }).getByText('Comment too long', { exact: true })).toBeVisible();
  await expect(queue.getByRole('article', { name: 'Empty basket', exact: true }).getByText('Comment needed', { exact: true })).toBeVisible();
  await expect(action).toHaveAccessibleName('Add comment');
  await expect(action).toHaveAccessibleDescription('For Empty basket');
  const sameAction = await action.elementHandle();
  const sameComment = await comment.elementHandle();
  const size = await action.evaluate(node => {
    const { width, height } = node.getBoundingClientRect();
    return { width, height };
  });
  await action.press('Enter');
  await expect(inspector.getByRole('heading', { name: 'Empty basket', exact: true })).toBeVisible();
  await expect(comment).toBeFocused();
  await expect(comment).toHaveAccessibleDescription('For Empty basket');
  await expect(comment).toHaveValue('   ');
  expect(submitted()).toEqual([]);

  await comment.fill(emptyComment);
  await expect(comment).toBeFocused();
  await expect(queue.getByText('1 of 2 reviewed', { exact: true })).toBeVisible();
  await expect(action).toHaveAccessibleName('Shorten comment');
  await expect(action.locator('[data-active]')).toHaveText('Shorten comment');
  const limitDescription = 'Public signature · 2,000 character limit';
  await expect(action).toHaveAccessibleDescription(limitDescription);
  await expect(queue.getByText(limitDescription, { exact: true })).toBeVisible();
  await action.press('Enter');
  await expect(inspector.getByRole('heading', { name: 'Public signature', exact: true })).toBeVisible();
  await expect(comment).toBeFocused();
  await expect(comment).toHaveAccessibleDescription(limitDescription);
  await expect(comment).toHaveAttribute('aria-invalid', 'true');
  await expect(comment).toHaveAttribute('maxlength', '2000');
  await expect(comment).toHaveValue(overlong);
  expect(await comment.evaluate((node, original) => node === original, sameComment)).toBe(true);
  expect(await action.evaluate((node, original) => node === original, sameAction)).toBe(true);
  expect(submitted()).toEqual([]);

  // The activation starts on the correction. The capture-phase input makes the draft ready before React handles the click.
  await page.evaluate(value => {
    const button = document.querySelector<HTMLButtonElement>('.review-submit-action')!;
    const editor = document.querySelector<HTMLTextAreaElement>('.review-comment textarea')!;
    document.addEventListener('click', event => {
      if (!(event.target instanceof Node) || !button.contains(event.target)) return;
      const before = button.getAttribute('aria-label');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, value);
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      Object.assign(window, { staleCorrection: { trusted: event.isTrusted, before, after: button.getAttribute('aria-label') } });
    }, { capture: true, once: true });
  }, atLimit);
  if (activation === 'keyboard') await action.press('Enter');
  else await action.click();
  expect(await page.evaluate(() => (window as unknown as { staleCorrection: unknown }).staleCorrection)).toEqual({
    trusted: true, before: 'Shorten comment', after: 'Send compatibility review',
  });
  await expect.poll(() => host.snapshot.userStates[0].values.copyReview).toMatchObject({
    items: { signature: { decision: 'revise', comment: atLimit }, empty: { decision: 'revise', comment: emptyComment } },
  });
  expect(submitted(), 'The trusted correction activation never submits the now-ready draft').toEqual([]);
  await expect(action).toHaveAccessibleName('Send compatibility review', { timeout: 2500 });
  await expect(action).toBeFocused();
  await expect(comment).not.toHaveAttribute('aria-invalid', 'true');
  await expect(queue.getByText('2 of 2 reviewed', { exact: true })).toBeVisible();
  await expect(queue.getByText(limitDescription, { exact: true })).toHaveCount(0);
  expect(await action.evaluate(node => {
    const { width, height } = node.getBoundingClientRect();
    return { width, height };
  })).toEqual(size);

  await action.press('Enter');
  await expect(action).toHaveAccessibleName('Review sent');
  await expect(action).toBeFocused();
  expect(await action.evaluate((node, original) => node === original, sameAction)).toBe(true);
  expect(submitted()).toEqual([{
    actionId: 'sendReview',
    payload: { reviews: [
      { itemId: 'signature', decision: 'revise', comment: atLimit },
      { itemId: 'empty', decision: 'revise', comment: emptyComment },
    ] },
    dataRevisions: { 'input-passages': 1 },
  }]);
});

test('desktop copy review contains a long authored Send label in a real Split', async ({ page }) => {
  const scene = taskDesignScenes().find(entry => entry.id === 'review-copy')!;
  const reviewId = scene.spec.root;
  const label = ('Send ' + 'compatibility'.repeat(12)).slice(0, 160);
  scene.spec.elements[reviewId].props.actionLabel = label;
  scene.spec.root = 'reviewSplit';
  scene.spec.elements.reviewSplit = { type: 'Split', props: { ratio: .48 }, children: [reviewId, 'context'] };
  scene.spec.elements.context = { type: 'Text', props: { text: 'Supplied release context' } };
  const snapshot = taskFixture(scene.spec, scene.inputs, {
    copyReview: { selectedId: 'empty', items: {
      signature: { decision: 'revise', comment: '' },
      empty: { decision: 'approve', comment: '' },
    } },
  });
  snapshot.artifacts[0].actions.sendReview = { kind: 'agent' };
  snapshot.settings.preferences = { ...DEFAULT_PREFERENCES, motion: 'off' };
  const host = await serveTaskFixture(page, snapshot);
  await page.goto('/');
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);

  const queue = page.getByRole('region', { name: 'Compatibility wording', exact: true });
  const action = queue.locator('.review-submit-action');
  const comment = queue.getByRole('textbox', { name: 'Review comment', exact: true });
  const layout = () => action.evaluate(node => {
    const box = node.getBoundingClientRect(), footer = node.closest('.interaction-footer')!.getBoundingClientRect();
    const label = node.querySelector('[data-active]')!, text = document.createRange();
    text.selectNodeContents(label);
    const lines = [...text.getClientRects()];
    return {
      box: { x: box.left - footer.left, y: box.top - footer.top, width: box.width, height: box.height },
      footerWidth: footer.width, lineCount: lines.length,
      fitsFooter: box.left >= footer.left - 1 && box.right <= footer.right + 1,
      fitsButton: lines.every(line => line.left >= box.left - 1 && line.right <= box.right + 1 &&
        line.top >= box.top - 1 && line.bottom <= box.bottom + 1),
    };
  });
  await expect(action).toHaveAccessibleName('Add comment');
  const original = await action.elementHandle();
  await page.evaluate(() => document.fonts.ready);
  const correction = await layout();
  expect(correction.footerWidth).toBeGreaterThan(250);
  expect(correction.footerWidth).toBeLessThan(410);
  expect(correction.fitsFooter).toBe(true);
  expect(correction.fitsButton).toBe(true);
  await action.press('Enter');
  await expect(comment).toBeFocused();
  await comment.fill('Specify the existing items argument.');
  await expect(action).toHaveAccessibleName(label);
  await expect(action.locator('[data-active]')).toHaveText(label);
  const ready = await layout();
  expect(ready.fitsFooter).toBe(true);
  expect(ready.fitsButton, 'Every authored Send text fragment stays within the actual button').toBe(true);
  expect(ready.lineCount).toBeGreaterThan(1);
  expect(ready.box).toEqual(correction.box);
  expect(await action.evaluate((node, prior) => node === prior, original)).toBe(true);
  expect(host.commands.filter(command => command.type === 'action.submit')).toHaveLength(0);
  await action.press('Enter');
  await expect(action).toHaveAccessibleName('Review sent');
  await expect(action).toBeFocused();
  const sent = await layout();
  const { x, width, height } = correction.box;
  expect(sent.box).toMatchObject({ x, width, height });
  expect(Math.abs(sent.box.y - correction.box.y)).toBeLessThanOrEqual(4);
  expect(sent.fitsFooter && sent.fitsButton).toBe(true);
  expect(await action.evaluate((node, prior) => node === prior, original)).toBe(true);
  const receipt = queue.getByRole('status').filter({ hasText: '2 decisions sent for review' });
  await expect(receipt).toHaveCount(1);
  await expect(receipt).toBeVisible();
  const receiptBox = (await receipt.boundingBox())!, actionBox = (await action.boundingBox())!;
  expect(receiptBox.y + receiptBox.height).toBeLessThanOrEqual(actionBox.y);
  expect(host.commands.filter(command => command.type === 'action.submit')).toHaveLength(1);
});

test('desktop long copy review keeps the chosen wording beside decisions through navigation and reload', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const items = Array.from({ length: 6 }, (_, index) => ({
    id: `passage-${index + 1}`, label: `Passage ${index + 1}`,
    detail: 'Check that this release note describes the supported workflow. The existing selection is kept with the saved draft.',
    evidence: [{ label: 'Proposed wording', value: `Exact supplied wording ${index + 1}. Existing workflows keep their saved preferences when using the new view.` }],
  }));
  const commentText = 'Clarify which preferences the release retains.';
  const saved = { selectedId: items[0].id, items: Object.fromEntries(items.map(item => [item.id, { decision: 'defer', comment: '' }])) };
  const snapshot = taskFixture({ root: 'review', elements: {
    review: { type: 'ReviewQueue', props: { dataBinding: 'review', stateKey: 'decisions', actionId: 'ask', presentation: 'passages' } },
  } }, { review: { title: 'Release wording', items } }, { decisions: saved });
  const host = await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const inspector = page.getByRole('region', { name: 'Review decision', exact: true });
  const next = inspector.getByRole('button', { name: 'Next item', exact: true });
  const transcript = page.locator('.conversation-scroll:visible').first();
  await expect(inspector).toBeInViewport({ ratio: 1 });
  const startTop = await transcript.evaluate(node => node.scrollTop);
  const last = items.at(-1)!;
  for (let index = 1; index < items.length; index++) {
    await next.press('Enter');
    await expect(inspector.getByRole('heading', { name: items[index].label, exact: true })).toBeVisible();
  }
  const wording = page.getByText(last.evidence[0].value, { exact: true });
  await expect(wording).toBeInViewport({ ratio: 1 });
  await expect(inspector).toBeInViewport({ ratio: 1 });
  await expect(next).toBeFocused();
  await expect(next).toBeDisabled();
  expect(await transcript.evaluate(node => node.scrollTop)).toBe(startTop);

  const pane = page.getByRole('region', { name: 'Review passages', exact: true });
  await expect(pane.getByRole('article')).toHaveCount(6);
  const evidenceTop = await pane.evaluate(node => node.scrollTop);
  expect(evidenceTop).toBeGreaterThan(0);
  await inspector.getByRole('radio', { name: 'Request changes', exact: true }).check();
  await inspector.getByRole('textbox', { name: 'Review comment', exact: true }).fill(commentText);
  expect(await pane.evaluate(node => node.scrollTop)).toBe(evidenceTop);
  await expect.poll(() => host.snapshot.userStates[0].values.decisions).toMatchObject({
    selectedId: last.id, items: { [last.id]: { decision: 'revise', comment: commentText } },
  });
  await page.reload();
  await expect(wording).toBeInViewport({ ratio: 1 });
  await expect(inspector.getByRole('textbox', { name: 'Review comment', exact: true })).toHaveValue(commentText);

  const previous = inspector.getByRole('button', { name: 'Previous item', exact: true });
  await previous.press('Enter');
  await expect(previous).toBeFocused();
  await expect(pane.getByRole('article', { name: last.label, exact: true })).toContainText(commentText);
  await page.getByRole('button', { name: 'Send review', exact: true }).click();
  await expect.poll(() => host.commands.find(command => command.type === 'action.submit')?.payload.payload).toEqual({
    reviews: items.map(item => ({ itemId: item.id, decision: item === last ? 'revise' : 'defer', comment: item === last ? commentText : '' })),
  });
  expect(host.commands.some(command => command.type === 'operation.approve')).toBe(false);
});

test('desktop maximum copy queue opens a long restored passage at its heading and keeps all source reachable', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const longText = Array.from({ length: 28 }, (_, index) => `Clause ${index + 1} retains the stated compatibility requirement.`).join('\n');
  const finalClause = 'The final supplied clause remains available in full.';
  const items = Array.from({ length: 24 }, (_, index) => ({
    id: `passage-${index + 1}`, label: `Passage ${index + 1}`,
    evidence: index === 23 ? [{ label: 'Exact release note', value: longText }, { label: 'Final clause', value: finalClause }]
      : [{ label: 'Exact release note', value: `Original release wording for passage ${index + 1}.` }],
  }));
  const saved = { selectedId: items[23].id, items: { [items[0].id]: { decision: 'revise', comment: 'x'.repeat(2000) } } };
  const snapshot = taskFixture({ root: 'review', elements: {
    review: { type: 'ReviewQueue', props: { dataBinding: 'review', stateKey: 'decisions', presentation: 'passages' } },
  } }, { review: { title: 'Release evidence', items } }, { decisions: saved });
  const host = await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const pane = page.getByRole('region', { name: 'Review passages', exact: true });
  const inspector = page.getByRole('region', { name: 'Review decision', exact: true });
  const last = pane.getByRole('article', { name: 'Passage 24', exact: true });
  await expect(pane.getByRole('article')).toHaveCount(24);
  await expect(last.getByRole('heading')).toBeInViewport({ ratio: 1 });
  await expect(inspector.getByRole('heading', { name: 'Passage 24', exact: true })).toBeInViewport({ ratio: 1 });
  expect(await last.locator('dd').first().textContent()).toBe(longText);
  await expect(pane.getByRole('article', { name: 'Passage 1', exact: true })).toContainText(saved.items[items[0].id].comment);

  await pane.press('End');
  await expect(pane).toBeFocused();
  await expect(last.getByText(finalClause, { exact: true })).toBeInViewport({ ratio: 1 });
  const readTop = await pane.evaluate(node => node.scrollTop);
  await host.publish();
  expect(await pane.evaluate(node => node.scrollTop)).toBe(readTop);
  await expect(inspector.getByRole('textbox', { name: 'Review comment' })).toBeInViewport({ ratio: 1 });

  host.setInput('review', { title: 'Release evidence', items: [items[23], ...items.slice(0, -1)] });
  await host.publish();
  await expect(last.getByRole('heading')).toBeInViewport({ ratio: 1 });
  await expect(inspector.getByRole('heading', { name: 'Passage 24', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(pane).toBeFocused();

  const direct = pane.getByRole('button', { name: 'Review Passage 12', exact: true });
  await direct.press('Enter');
  await expect(direct).toBeFocused();
  await expect(direct).toHaveAttribute('aria-current', 'step');
  await expect(pane.getByText(items[11].evidence[0].value, { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(inspector.getByRole('heading', { name: 'Passage 12', exact: true })).toBeInViewport({ ratio: 1 });
});

test('parameter adjustments expose a precise source to draft proposal and reset only the chosen change',async({page})=>{
  const host=await open(page,'ParameterControls');
  const quality=page.getByRole('slider',{name:'Quality',exact:true});await quality.focus();await page.keyboard.press('ArrowRight');
  await page.getByRole('spinbutton',{name:'Width',exact:true}).fill('1920');
  const proposal=page.getByRole('region',{name:'Changes to apply',exact:true});await expect(proposal).toBeVisible();
  await expect(proposal).toContainText('Quality');await expect(proposal).toContainText('80');await expect(proposal).toContainText('85');await expect(proposal).toContainText('1600');await expect(proposal).toContainText('1920');
  await page.getByRole('button',{name:'Reset Quality',exact:true}).click();await expect(quality).toHaveValue('80');await expect(page.getByRole('spinbutton',{name:'Width',exact:true})).toHaveValue('1920');
  await expect.poll(()=>host.snapshot.userStates[0].values.draft).toMatchObject({values:{width:'1920'}});await page.reload();await expect(quality).toHaveValue('80');await expect(page.getByRole('spinbutton',{name:'Width',exact:true})).toHaveValue('1920');
  await page.getByRole('button',{name:'Apply adjustments',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({values:{quality:80,width:1920,metadata:false,format:'png',limit:null}});
  expect(host.snapshot.data[0].value).toEqual(parameters);
});

test('invalid adjustment proposals stay editable and show the failed constraint without sending',async({page})=>{
  const host=await open(page,'ParameterControls');await page.getByRole('spinbutton',{name:'Width',exact:true}).fill('100');
  await expect(page.getByRole('region',{name:'Changes to apply',exact:true})).toContainText('Minimum 320');
  await page.getByRole('button',{name:'Apply adjustments',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'Minimum 320'})).toBeVisible();
  expect(host.commands.some(command=>command.type==='action.submit')).toBe(false);await page.reload();await expect(page.getByRole('spinbutton',{name:'Width',exact:true})).toHaveValue('100');
});

test('review acknowledgment keeps evidence and focus and blocks only the identical sent draft',async({page})=>{
  let release!:()=>void;const accepted=new Promise<void>(resolve=>{release=resolve;});
  const host=await open(page,'ReviewQueue',async()=>{await accepted;return {};});
  await decideReview(page);
  const button=page.getByRole('button',{name:'Send review',exact:true});const original=await button.elementHandle();
  await button.click();await expect(page.getByRole('button',{name:'Sending…',exact:true})).toBeDisabled();await host.publish();
  expect(await page.getByRole('button',{name:'Sending…',exact:true}).evaluate((node,old)=>node===old,original)).toBe(true);await expect(page.getByText(review.items[1].evidence[0].value,{exact:true})).toBeVisible();
  release();
  const receipt=page.getByRole('status').filter({hasText:'2 decisions sent for review'});
  await expect(receipt).toBeVisible();
  const sent=page.getByRole('button',{name:'Review sent',exact:true});
  await expect(sent).toBeDisabled();await expect(sent).toBeFocused();
  expect(await sent.evaluate((node,old)=>node===old,original)).toBe(true);
  await sent.press('Enter');await sent.evaluate((node:HTMLButtonElement)=>node.click());
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);
  await page.getByRole('button',{name:'Previous item',exact:true}).click();
  await expect(sent).toBeDisabled();
  const comment=page.getByRole('textbox',{name:'Review comment',exact:true});
  await comment.fill('Confirm the existing signature.');
  await expect(receipt).toHaveCount(0);await expect(button).toBeEnabled();
  await comment.fill('');
  await expect(sent).toBeDisabled();await expect(receipt).toBeVisible();
  await host.publish();
  await expect(sent).toBeDisabled();
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);
});

test('a rejected review remains ready to retry with the same selected values',async({page})=>{
  let reject=true;
  const host=await open(page,'ReviewQueue',async()=>{
    if(reject)throw new Error('The review could not be sent. Try again.');
    return {};
  });
  await decideReview(page);
  const button=page.getByRole('button',{name:'Send review',exact:true});
  await button.click();
  await expect(page.getByRole('status').filter({hasText:'The review could not be sent. Try again.'})).toBeVisible();
  await expect(page.getByRole('radio',{name:'Defer',exact:true})).toBeChecked();
  await expect(button).toBeEnabled();
  reject=false;await button.click();
  await expect(page.getByRole('button',{name:'Review sent',exact:true})).toBeDisabled();
  const submissions=host.commands.filter(command=>command.type==='action.submit');
  expect(submissions).toHaveLength(2);
  expect(submissions[1].payload.payload).toEqual(submissions[0].payload.payload);
});

test('a new review source supersedes a pending acknowledgment and can send the same decisions',async({page})=>{
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});let submissions=0;
  const host=await open(page,'ReviewQueue',async()=>{if(++submissions===1)await pending;return {};});
  await decideReview(page);
  const button=page.getByRole('button',{name:'Send review',exact:true});
  await button.click();
  await expect(page.getByRole('button',{name:'Sending…',exact:true})).toBeDisabled();
  const updated={...review,items:[review.items[0],{...review.items[1],evidence:[{label:'Proposed note',value:'The empty basket returns zero with no rounding step.'}]}]};
  host.setInput('data',updated);await host.publish();
  await expect(page.getByText(updated.items[1].evidence[0].value,{exact:true})).toBeVisible();
  await expect(button).toBeEnabled();
  await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/api/commands')&&response.request().postDataJSON().type==='action.submit'),
    Promise.resolve().then(release),
  ]);
  await expect(page.getByRole('button',{name:'Review sent',exact:true})).toHaveCount(0);
  await button.click();
  await expect(page.getByRole('button',{name:'Review sent',exact:true})).toBeDisabled();
  const sent=host.commands.filter(command=>command.type==='action.submit');
  expect(sent).toHaveLength(2);
  expect(sent[1].payload.payload).toEqual(sent[0].payload.payload);
  expect(sent.map(command=>command.payload.dataRevisions)).toEqual([{'input-data':1},{'input-data':2}]);
  host.setInput('data',review);await host.publish();
  await expect(page.getByText(review.items[1].evidence[0].value,{exact:true})).toBeVisible();
  await expect(button).toBeEnabled();
});

for(const policy of ['full','reduced','off'] as const)test(`review acceptance follows ${policy} motion without replaying on restore`,async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({reducedMotion:policy==='reduced'?'reduce':'no-preference'});
  await page.addInitScript(()=>{
    const animate=Element.prototype.animate;
    Element.prototype.animate=function(frames,options){
      if(this.classList.contains('review-submission-receipt')&&Array.isArray(frames)){
        const target=document.documentElement;
        target.dataset.reviewCue=JSON.stringify({count:1+(JSON.parse(target.dataset.reviewCue??'{}').count??0),frames,duration:typeof options==='number'?options:options?.duration});
      }
      return animate.call(this,frames,options);
    };
  });
  const host=await open(page,'ReviewQueue',undefined,policy==='off'?'off':'system');
  await decideReview(page);
  await page.getByRole('button',{name:'Send review',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'2 decisions sent for review'})).toBeVisible();
  const readCue=()=>page.locator('html').evaluate(node=>JSON.parse(node.dataset.reviewCue??'{}'));
  const cue=await readCue();
  if(policy==='off')expect(cue).toEqual({});
  else{
    expect(cue.count).toBe(1);
    expect(cue.frames.some((frame:Keyframe)=>frame.opacity!==undefined)).toBe(true);
    if(policy==='full')expect(cue.frames.some((frame:Keyframe)=>frame.transform!==undefined)).toBe(true);
    else{expect(cue.duration).toBeLessThanOrEqual(80);expect(cue.frames.every((frame:Keyframe)=>frame.transform===undefined)).toBe(true);}
  }
  await host.publish();await expect(page.getByRole('button',{name:'Review sent',exact:true})).toBeDisabled();
  expect(await readCue()).toEqual(cue);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await page.reload();await expect(page.getByRole('radio',{name:'Defer',exact:true})).toBeChecked();
  await expect(page.getByRole('button',{name:'Send review',exact:true})).toBeEnabled();
  expect(await readCue()).toEqual({});
});

test('a rejected adjustment visibly preserves its exact draft and supports an explicit retry',async({page})=>{
  const host=await open(page,'ParameterControls');let reject=true;
  await page.route('**/api/commands',async route=>{if(reject&&route.request().postDataJSON().type==='action.submit')return route.fulfill({status:409,json:{error:{code:'STALE_ACTION',message:'The source changed. Review the current values before applying.'}}});await route.fallback();});
  await page.getByRole('spinbutton',{name:'Width',exact:true}).fill('1920');await page.getByRole('button',{name:'Apply adjustments',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'The source changed'})).toBeVisible();await expect(page.getByRole('spinbutton',{name:'Width',exact:true})).toHaveValue('1920');await expect(page.getByRole('region',{name:'Changes to apply',exact:true})).toContainText('1920');
  reject=false;await page.getByRole('button',{name:'Apply adjustments',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toMatchObject({values:{width:1920}});
});

for(const type of ['ReviewQueue','ParameterControls'] as const)test(`${type} is neutral, keyboard accessible and grows inside chat on a narrow view`,async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});await open(page,type);
  if(type==='ReviewQueue'){const radio=page.getByRole('radio',{name:'Defer',exact:true});await radio.focus();await page.keyboard.press('Space');await expect(radio).toBeChecked();}
  else{await page.getByRole('spinbutton',{name:'Width',exact:true}).fill('1920');await page.getByRole('button',{name:'Reset Width',exact:true}).focus();await page.keyboard.press('Enter');await expect(page.getByRole('spinbutton',{name:'Width',exact:true})).toHaveValue('1600');}
  const neutral=await page.locator(type==='ReviewQueue'?'.review-decision-choice[data-selected=true]':'.parameter-list').evaluate(node=>{const rgb=getComputedStyle(node).backgroundColor.match(/[\d.]+/g)!.slice(0,3).map(Number);return Math.max(...rgb)-Math.min(...rgb);});expect(neutral).toBeLessThanOrEqual(4);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  const inner=await page.locator('.interaction-tools').evaluate(node=>Array.from(node.querySelectorAll('*')).filter(child=>['auto','scroll'].includes(getComputedStyle(child).overflowY)&&child.scrollHeight>child.clientHeight+1).length);expect(inner).toBe(0);
});
