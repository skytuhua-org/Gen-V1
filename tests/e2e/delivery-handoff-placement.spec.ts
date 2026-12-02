import { createHash } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { taskDesignScenes } from '../../scripts/task-design-scenes';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';

test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

test('desktop delivery keeps the form reachable beside the same docked and floated draft', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const scene = taskDesignScenes().find(item => item.id === 'delivery')!;
  const snapshot = taskFixture(scene.spec, scene.inputs, scene.values);
  snapshot.settings.theme = 'dark';
  snapshot.messages[0].role = 'user';
  snapshot.messages[0].content = scene.request;
  snapshot.artifacts[0].actions.proposeDelivery = { kind: 'agent' };
  const host = await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const documentWindow = page.getByRole('region', { name: 'Delivery handoff document window', exact: true });
  const prepare = page.getByRole('button', { name: 'Prepare download', exact: true });
  const note = page.getByRole('textbox', { name: 'Delivery note', exact: true });
  await expect(documentWindow).toHaveAttribute('data-placement', 'embedded');
  await documentWindow.getByRole('button', { name: 'Edit draft', exact: true }).click();
  const editor = documentWindow.getByRole('textbox', { name: 'Document text', exact: true });
  const originalEditor = await editor.elementHandle();
  const source = String(scene.inputs.handoff);
  const draft = source + '\n\nAttach the reviewed source.';
  await editor.fill(draft);
  await note.fill('For local review');

  const canClick = () => prepare.evaluate(button => {
    const rect = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  });
  const formUsesReleasedColumn = () => prepare.evaluate(button => {
    const split = button.closest('.surface-split')!.getBoundingClientRect();
    const form = button.closest('form')!.getBoundingClientRect();
    return { inset: Math.abs(form.left - split.left), width: form.width / split.width, right: form.right };
  });

  const dock = () => documentWindow.getByRole('button', { name: 'Dock document', exact: true }).click();
  await dock();
  await expect(documentWindow).toHaveAttribute('data-placement', 'docked');
  await expect.poll(canClick, { message: 'Prepare download remains pointer reachable after docking' }).toBe(true);
  const docked = (await documentWindow.boundingBox())!;
  const workareaRight = await documentWindow.evaluate(window => window.closest('.shell-workarea')!.getBoundingClientRect().right);
  expect(workareaRight - docked.x - docked.width).toBeCloseTo(12, 0);
  const dockedForm = await formUsesReleasedColumn();
  expect(dockedForm.inset).toBeLessThan(2);
  expect(dockedForm.width).toBeGreaterThan(.95);
  expect(docked.x).toBeGreaterThan(dockedForm.right);

  await documentWindow.getByRole('button', { name: 'Float document', exact: true }).press('Enter');
  await expect(documentWindow).toHaveAttribute('data-placement', 'floating');
  await expect.poll(canClick).toBe(true);
  const floatedForm = await formUsesReleasedColumn();
  expect(floatedForm.width).toBeGreaterThan(.95);
  expect((await documentWindow.boundingBox())!.x).toBeGreaterThan(floatedForm.right);
  expect(await editor.evaluate((node, first) => node === first, originalEditor)).toBe(true);
  await expect(editor).toHaveValue(draft);

  await dock();
  await expect(documentWindow).toHaveAttribute('data-placement', 'docked');
  const handle = documentWindow.getByRole('button', { name: 'Move Delivery handoff', exact: true });
  const beforeDrag = (await documentWindow.boundingBox())!;
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + 25, grip.y + 12);
  await page.mouse.down();
  await page.mouse.move(grip.x - 39, grip.y + 44, { steps: 4 });
  await page.mouse.up();
  await expect(documentWindow).toHaveAttribute('data-placement', 'floating');
  const afterDrag = (await documentWindow.boundingBox())!;
  expect(afterDrag.x - beforeDrag.x).toBeCloseTo(-64, 0);
  expect(afterDrag.y - beforeDrag.y).toBeCloseTo(32, 0);
  await handle.press('ArrowRight');
  expect((await documentWindow.boundingBox())!.x - afterDrag.x).toBeCloseTo(12, 0);

  await editor.press('Escape');
  await expect(documentWindow).toHaveAttribute('data-placement', 'embedded');
  await expect(editor).toBeFocused();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  await dock();
  await expect.poll(canClick).toBe(true);
  await documentWindow.getByRole('button', { name: 'Return to handoff', exact: true }).click();
  await expect(documentWindow).toHaveAttribute('data-placement', 'embedded');
  await expect(editor).toBeFocused();
  expect(await editor.evaluate((node, first) => node === first, originalEditor)).toBe(true);

  await prepare.click();
  const submitted = () => host.commands.filter(command => command.type === 'action.submit');
  await expect.poll(submitted).toHaveLength(1);
  expect(submitted()[0].payload.actionId).toBe('proposeDelivery');
  expect(submitted()[0].payload.payload).toEqual({
    note: 'For local review', format: 'pdf', includeOriginal: true,
    document: { text: draft, baseHash: createHash('sha256').update(source).digest('hex'), sourceId: 'binding:handoff' },
  });
});

type HandoffCue = { target: 'editor' | 'preview' | 'window'; duration: number; opacity: unknown[]; travels: boolean };

for (const motion of ['full', 'reduced', 'off'] as const) {
  test(`desktop floating delivery preview fits the supplied prose (${motion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion === 'reduced' ? 'reduce' : 'no-preference' });
    await page.addInitScript(() => {
      const animate = Element.prototype.animate;
      const cues: HandoffCue[] = [];
      Object.assign(window, { handoffCues: cues });
      Element.prototype.animate = function (frames, options) {
        const animation = animate.call(this, frames, options);
        if (this.matches('.document-text-window, .document-text-editor, .document-window-prose') && Array.isArray(frames)) {
          const target = this.matches('.document-text-editor') ? 'editor' : this.matches('.document-window-prose') ? 'preview' : 'window';
          cues.push({ target, duration: Number(animation.effect?.getTiming().duration),
            opacity: frames.map(frame => frame.opacity), travels: frames.some(frame => frame.transform !== undefined) });
        }
        return animation;
      };
    });
    const scene = taskDesignScenes().find(item => item.id === 'delivery')!;
    const snapshot = taskFixture(scene.spec, scene.inputs, scene.values);
    snapshot.settings.theme = 'dark';
    if (motion === 'off') snapshot.settings.preferences = { motion: 'off' };
    snapshot.artifacts[0].title = scene.title;
    snapshot.artifacts[0].actions.proposeDelivery = { kind: 'agent' };
    snapshot.messages[0].role = 'user';
    snapshot.messages[0].content = scene.request;
    snapshot.threads[0].title = scene.threadTitle!;
    const host = await serveTaskFixture(page, snapshot);
    await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
    await page.goto('/');
    expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
    const panel = page.getByRole('region', { name: 'Delivery handoff document window', exact: true });
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    const prose = panel.locator('.document-window-prose'), editor = panel.locator('textarea.document-text-editor');
    const paragraph = (text: string) => prose.getByText(text, { exact: true });
    const lastLine = paragraph('Confirm the recipient and delivery note, then prepare the local download.');
    const header = panel.locator(':scope > header'), footer = panel.locator(':scope > footer');
    const cues = () => page.evaluate(() => (window as unknown as { handoffCues: HandoffCue[] }).handoffCues);
    const expectedCues = (...targets: HandoffCue['target'][]): HandoffCue[] => motion === 'off' ? [] : targets.map(target => ({
      target, duration: motion === 'reduced' ? 80 : 180, opacity: [.65, 1], travels: motion === 'full',
    }));
    const tail = (text: ReturnType<typeof paragraph>) => text.evaluate(node =>
      node.closest('.document-text-window')!.querySelector(':scope > footer')!.getBoundingClientRect().top - node.getBoundingClientRect().bottom);
    await expect(lastLine).toBeVisible();
    const paneNode = await panel.elementHandle(), proseNode = await prose.elementHandle(), editorNode = await editor.elementHandle();
    await button('Dock document').press('Enter');
    await expect(panel).toHaveAttribute('data-placement', 'docked');
    const docked = (await panel.boundingBox())!;
    expect(docked.height).toBeGreaterThan(640);
    await button('Float document').press('Enter');
    await expect(panel).toHaveAttribute('data-placement', 'floating');
    await expect(button('Dock document')).toBeFocused();
    await expect(lastLine).toBeInViewport({ ratio: 1 });
    const initial = (await panel.boundingBox())!;
    expect(initial.height, 'The short floating preview fits its supplied prose').toBeLessThan(500);
    expect(await tail(lastLine)).toBeCloseTo(20, 0);
    expect(await cues()).toEqual([]);

    await button('Edit draft').press('Enter');
    await expect(editor).toBeFocused();
    await expect(prose).toBeHidden();
    expect((await panel.boundingBox())!).toEqual({ ...initial, height: 640 });
    await expect.poll(cues).toEqual(expectedCues('editor'));
    const lines = Array.from({ length: 34 }, (_, i) => `Delivery detail ${i + 1}. Keep the reviewed agreement and its original together.`);
    await editor.fill(lines.join('\n\n'));
    await button('Preview draft').press('Enter');
    await expect(button('Edit draft')).toBeFocused();
    await expect(editor).toBeHidden();
    await expect(paragraph(lines.at(-1)!)).toBeAttached();
    await expect.poll(cues).toEqual(expectedCues('editor', 'preview'));
    expect((await panel.boundingBox())!).toEqual({ ...initial, height: 640 });
    const canScroll = () => prose.evaluate(node => ({ scrollTop: node.scrollTop, overflow: node.scrollHeight - node.clientHeight }));
    expect((await canScroll()).overflow).toBeGreaterThan(300);
    const headerBox = await header.boundingBox(), footerBox = await footer.boundingBox();
    await prose.hover();
    await page.mouse.wheel(0, 4000);
    await expect.poll(async () => (await canScroll()).scrollTop).toBeGreaterThan(0);
    await expect(paragraph(lines.at(-1)!)).toBeInViewport({ ratio: 1 });
    expect(await header.boundingBox()).toEqual(headerBox);
    expect(await footer.boundingBox()).toEqual(footerBox);
    await expect(header).toBeInViewport({ ratio: 1 });
    await expect(footer).toBeInViewport({ ratio: 1 });

    await button('Edit draft').press('Enter');
    await expect(editor).toBeFocused();
    expect((await panel.boundingBox())!).toEqual({ ...initial, height: 640 });
    const trimmed = 'Keep the signed copy in the delivery bundle.';
    await editor.fill(trimmed);
    await button('Preview draft').press('Enter');
    await expect(button('Edit draft')).toBeFocused();
    await expect(paragraph(trimmed)).toBeVisible();
    await expect.poll(() => panel.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
    await expect.poll(cues).toEqual(expectedCues('editor', 'preview', 'editor', 'preview'));
    const short = (await panel.boundingBox())!;
    expect(short).toMatchObject({ x: initial.x, y: initial.y, width: initial.width });
    expect(short.height).toBeLessThan(initial.height - 100);
    expect(await tail(paragraph(trimmed))).toBeCloseTo(20, 0);
    expect(await canScroll()).toEqual({ scrollTop: 0, overflow: 0 });

    const move = button('Move Delivery handoff');
    const grip = (await move.boundingBox())!;
    await page.mouse.move(grip.x + 25, grip.y + 12);
    await page.mouse.down();
    await page.mouse.move(grip.x - 35, grip.y + 45, { steps: 4 });
    await page.mouse.up();
    const moved = (await panel.boundingBox())!;
    expect(moved).toEqual({ ...short, x: short.x - 60, y: short.y + 33 });
    await button('Dock document').press('Enter');
    await expect(panel).toHaveAttribute('data-placement', 'docked');
    expect(await panel.boundingBox()).toEqual(docked);
    await button('Float document').press('Enter');
    await expect(panel).toHaveAttribute('data-placement', 'floating');
    expect(await panel.boundingBox()).toEqual(short);
    await button('Return to handoff').press('Escape');
    await expect(panel).toHaveAttribute('data-placement', 'embedded');
    await expect(button('Edit draft')).toBeFocused();
    expect(await panel.evaluate((node, prior) => node === prior, paneNode)).toBe(true);
    expect(await prose.evaluate((node, prior) => node === prior, proseNode)).toBe(true);
    expect(await editor.evaluate((node, prior) => node === prior, editorNode)).toBe(true);
    await expect(editor).toHaveValue(trimmed);
    await expect(paragraph(trimmed)).toBeVisible();
    expect(await cues()).toEqual(expectedCues('editor', 'preview', 'editor', 'preview'));
    await expect.poll(() => host.snapshot.userStates[0].values.handoffDraft).toMatchObject({
      text: trimmed, sourceId: 'binding:handoff',
    });
    expect(host.snapshot.data.find(item => item.id === 'input-handoff')?.value).toBe(scene.inputs.handoff);
    expect(host.commands.filter(command => command.type === 'action.submit')).toEqual([]);
  });
}

test('desktop saved delivery keeps compact source, exact choices and the same handoff draft together', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const scene = taskDesignScenes().find(item => item.id === 'delivery')!;
  const snapshot = taskFixture(scene.spec, scene.inputs, scene.values);
  snapshot.resources.push({
    id: 'agreement', threadId: snapshot.threads[0].id, kind: 'attachment',
    path: 'C:/synthetic-recording/agreement', label: 'agreement.pdf', writable: false, createdAt: snapshot.threads[0].createdAt,
  });
  snapshot.artifacts[0].actions.proposeDelivery = { kind: 'agent' };
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
  const sourceRequests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/resources/agreement/content') sourceRequests.push(request.url());
  });
  await page.goto('/');
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);

  const handoff = page.getByRole('region', { name: 'Delivery handoff document window', exact: true });
  await handoff.getByRole('button', { name: 'Edit draft', exact: true }).click();
  const editor = handoff.getByRole('textbox', { name: 'Document text', exact: true });
  const originalEditor = await editor.elementHandle();
  const base = String(scene.inputs.handoff);
  const draft = base + '\n\nKeep these reviewed delivery details.';
  await editor.fill(draft);

  const note = page.getByRole('textbox', { name: 'Delivery note', exact: true });
  const prepare = page.getByRole('button', { name: 'Prepare download', exact: true });
  const initialNoteHeight = (await note.boundingBox())!.height;
  const message = 'Share this local packet with the internal review group. Keep all comments in the handoff, preserve the original review and delivery details, and wait for the recipient to confirm receipt before making any follow-up arrangements.';
  await note.fill(message);
  await expect(note).toHaveValue(message);
  const wrapped = await note.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    return { height: bounds.height, width: bounds.width, form: node.closest('form')!.getBoundingClientRect().width,
      hiddenHeight: node.scrollHeight - node.clientHeight };
  });
  expect(wrapped.width / wrapped.form).toBeGreaterThan(.95);
  expect(wrapped.height).toBeGreaterThan(initialNoteHeight + 12);
  expect(wrapped.hiddenHeight).toBeLessThanOrEqual(1);

  const includeOriginal = page.getByRole('checkbox', { name: 'Include original in download', exact: true });
  await expect(includeOriginal).toBeChecked();
  await includeOriginal.uncheck();
  await page.getByRole('combobox', { name: 'Format', exact: true }).click();
  await page.getByRole('option', { name: 'PDF and source', exact: true }).click();
  await page.evaluate(() => document.fonts.ready);
  const geometry = () => prepare.evaluate(button => {
    const form = button.closest('form')!;
    const rect = (node: Element) => {
      const box = node.getBoundingClientRect();
      return [box.left, box.top, box.width, box.height].map(Math.round);
    };
    return { button: rect(button), form: rect(form), note: rect(form.querySelector('textarea,input[type=text]')!) };
  });
  const anchored = await geometry();
  const source = page.getByRole('button', { name: 'Source files', exact: true });
  const sourceBranch = page.locator('.disclosure-node').filter({ has: source }).locator('.disclosure-branch-region');
  await expect(source).toHaveAttribute('aria-expanded', 'false');
  await expect(sourceBranch).toHaveAttribute('inert', '');
  await source.press('Enter');
  await expect(source).toBeFocused();
  await expect(source).toHaveAttribute('aria-expanded', 'true');
  await expect(sourceBranch).toHaveAttribute('data-motion-phase', 'open');
  expect((await sourceBranch.boundingBox())!.height).toBeLessThan(255);
  expect(await geometry()).toEqual(anchored);
  await expect(prepare).toBeInViewport({ ratio: 1 });
  expect(await editor.evaluate((node, first) => node === first, originalEditor)).toBe(true);

  await expect(sourceBranch.getByText('Agreement bundle', { exact: true })).toHaveCount(1);
  await expect(sourceBranch.getByText('Service agreement.pdf', { exact: true })).toBeVisible();
  for (const name of ['agreement.pdf', 'original.pdf']) {
    await expect(sourceBranch.getByText(name, { exact: true })).toBeVisible();
    expect(await sourceBranch.locator('summary').allTextContents()).not.toContain(name);
    await expect(sourceBranch.getByRole('link', { name, exact: true })).toHaveCount(0);
  }
  const provenance = sourceBranch.locator('.evidence-list').getByRole('listitem');
  await expect(provenance).toBeVisible();
  await expect(provenance).toHaveText(/^Synthetic source PDF\s*Bundled review fixture$/);
  await expect(sourceBranch.getByText('Chat attachments are managed separately.', { exact: true })).toBeVisible();
  const pdf = sourceBranch.getByRole('link', { name: 'Open source PDF', exact: true });
  await expect(pdf).toHaveAttribute('href', '/api/resources/agreement/content');
  await expect(pdf).toHaveAttribute('target', '_blank');
  await source.press('Tab');
  await expect(pdf).toBeFocused();

  await source.press('Enter');
  await expect(source).toBeFocused();
  await expect(sourceBranch).toHaveAttribute('inert', '');
  await expect(sourceBranch).toHaveAttribute('data-motion-phase', 'closed');
  await expect(pdf).toHaveCount(0);
  expect(await geometry()).toEqual(anchored);
  await source.press('Enter');
  await expect.poll(() => host.snapshot.userStates[0].values).toMatchObject({
    bundleSources: true, note: message, format: 'source', original: false, handoffDraft: { text: draft },
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(source).toHaveAttribute('aria-expanded', 'true');
  await expect(sourceBranch).toHaveAttribute('data-motion-phase', 'open');
  await expect(pdf).toBeVisible();
  await expect(note).toHaveValue(message);
  await expect(includeOriginal).not.toBeChecked();
  await source.press('Enter');
  await expect(source).toBeFocused();
  await expect(sourceBranch).toHaveAttribute('data-motion-phase', 'closed');
  await expect.poll(() => host.snapshot.userStates[0].values.bundleSources).toBe(false);

  const submissions = () => host.commands.filter(command => command.type === 'action.submit');
  expect(submissions()).toHaveLength(0);
  expect(sourceRequests).toEqual([]);
  await prepare.click();
  await expect.poll(submissions).toHaveLength(1);
  expect(submissions()[0].payload.actionId).toBe('proposeDelivery');
  expect(submissions()[0].payload.payload).toEqual({
    note: message, format: 'source', includeOriginal: false,
    document: { text: draft, baseHash: createHash('sha256').update(base).digest('hex'), sourceId: 'binding:handoff' },
  });
});

test('desktop source uses the ordinary renderer without a linked handoff form', async ({ page }) => {
  const scene = taskDesignScenes().find(item => item.id === 'delivery')!;
  const spec = structuredClone(scene.spec);
  delete spec.elements.form.props.documentDraft;
  const snapshot = taskFixture(spec, scene.inputs, scene.values);
  snapshot.artifacts[0].actions.proposeDelivery = { kind: 'agent' };
  await serveTaskFixture(page, snapshot);
  await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
  await page.goto('/');
  await expect(page.getByRole('checkbox', { name: 'Include the original', exact: true })).toBeChecked();
  const source = page.getByRole('button', { name: 'Source files', exact: true });
  await source.press('Enter');
  await expect(source).toBeFocused();
  const sourceBranch = page.locator('.disclosure-node').filter({ has: source }).locator('.disclosure-branch-region');
  await expect(sourceBranch).toHaveAttribute('data-motion-phase', 'open');
  await expect(sourceBranch.getByText('Agreement bundle', { exact: true })).toHaveCount(2);
  await expect(sourceBranch.getByRole('link', { name: 'Open source PDF', exact: true })).toHaveAttribute('href', '/api/resources/agreement/content');
  await expect(sourceBranch.getByText('The original file stays attached.', { exact: true })).toBeVisible();
  const panel = page.getByRole('region', { name: 'Delivery handoff document window', exact: true });
  await panel.getByRole('button', { name: 'Dock document', exact: true }).press('Enter');
  await panel.getByRole('button', { name: 'Float document', exact: true }).press('Enter');
  await expect(panel).toHaveAttribute('data-placement', 'floating');
  await expect(panel.locator('.document-window-prose')).toBeVisible();
  expect((await panel.boundingBox())!.height).toBe(640);
});

const draftHash = (text: string) => createHash('sha256').update(text).digest('hex');

async function openDeliveryDraftReview(page: Page, motion: 'full' | 'reduced' | 'off') {
  await page.emulateMedia({ reducedMotion: motion === 'reduced' ? 'reduce' : 'no-preference' });
  const scene = taskDesignScenes().find(item => item.id === 'delivery')!;
  const snapshot = taskFixture(scene.spec, scene.inputs, scene.values);
  snapshot.settings.theme = 'dark';
  if (motion === 'off') snapshot.settings.preferences = { motion: 'off' };
  snapshot.artifacts[0].title = scene.title;
  snapshot.artifacts[0].actions.proposeDelivery = { kind: 'agent' };
  snapshot.messages[0].role = 'user';
  snapshot.messages[0].content = scene.request;
  snapshot.threads[0].title = scene.threadTitle!;
  snapshot.resources.push({
    id: 'agreement', threadId: snapshot.threads[0].id, kind: 'attachment',
    path: 'C:/synthetic-recording/agreement', label: 'agreement.pdf', writable: false, createdAt: snapshot.threads[0].createdAt,
  });
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
  await page.goto('/');
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
  const artifact = page.getByRole('region', { name: scene.title, exact: true });
  const panel = artifact.getByRole('region', { name: 'Delivery handoff document window', exact: true });
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  return { host, artifact, panel, button, source: String(scene.inputs.handoff),
    editor: panel.getByRole('textbox', { name: 'Document text', exact: true }),
    prose: panel.locator('.document-window-prose'),
    offer: panel.locator('.document-source-revision'),
    notice: panel.getByText('New source available', { exact: true }),
    replace: button('Replace draft'),
    draft: () => host.snapshot.userStates[0].values.handoffDraft,
  };
}

type SourceFrame = { body: number[]; scroll: number[]; offerHeight: number };

async function captureDeliverySourceFrames(page: Page, body: Locator) {
  await body.evaluate(node => {
    const panel = node.closest('.document-text-window')!;
    const conversation = node.closest('.conversation-scroll');
    const frames: SourceFrame[] = [];
    let frame: number;
    const record = () => {
      const box = node.getBoundingClientRect();
      const offer = panel.querySelector<HTMLElement>('.document-source-revision');
      frames.push({ body: [box.x, box.y, box.width, box.height], scroll: [node.scrollTop, conversation?.scrollTop ?? 0],
        offerHeight: offer?.getBoundingClientRect().height ?? 0 });
      frame = requestAnimationFrame(record);
    };
    record();
    Object.assign(window, { deliverySourceFrames: { frames, stop: () => cancelAnimationFrame(frame) } });
  });
  return () => page.evaluate(() => {
    const { frames, stop } = (window as unknown as { deliverySourceFrames: { frames: SourceFrame[]; stop: () => void } }).deliverySourceFrames;
    stop();
    return frames;
  });
}

for (const motion of ['full', 'reduced', 'off'] as const) {
  test(`desktop delivery anchors a draft when its source changes (${motion})`, async ({ page }) => {
    const { host, artifact, panel, button, source, editor, prose, offer, notice, replace, draft } = await openDeliveryDraftReview(page, motion);
    const note = artifact.getByRole('textbox', { name: 'Delivery note', exact: true });
    const format = artifact.getByRole('combobox', { name: 'Format', exact: true });
    const includeOriginal = artifact.getByRole('checkbox', { name: 'Include original in download', exact: true });
    const prepare = artifact.getByRole('button', { name: 'Prepare download', exact: true });
    const sourceFiles = artifact.getByRole('button', { name: 'Source files', exact: true });
    await note.fill('Keep the reviewed bundle for the local handoff.');
    await includeOriginal.uncheck();
    await format.click();
    await page.getByRole('option', { name: 'PDF and source', exact: true }).click();
    await sourceFiles.press('Enter');
    const sourcePdf = artifact.getByRole('link', { name: 'Open source PDF', exact: true });
    await expect(sourcePdf).toHaveAttribute('href', '/api/resources/agreement/content');

    await button('Edit draft').press('Enter');
    await expect(editor).toBeFocused();
    const oldEditor = await editor.elementHandle();
    const oldProse = await prose.elementHandle();
    const paragraphs = Array.from({ length: 32 }, (_, index) => `Local handoff detail ${index + 1}. Keep the reviewed agreement together.`);
    const retained = [source, ...paragraphs].join('\n\n');
    const exactDraft = (text: string, base: string) => ({ text, baseHash: draftHash(base), sourceId: 'binding:handoff' });
    await editor.fill(retained);
    await expect.poll(draft).toEqual(exactDraft(retained, source));
    await page.evaluate(() => document.fonts.ready);
    await panel.evaluate(node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))));
    await editor.evaluate(node => {
      (node as HTMLTextAreaElement).setSelectionRange(38, 45);
      node.scrollTop = 150;
    });
    const selection = () => editor.evaluate(node => {
      const field = node as HTMLTextAreaElement;
      return [field.selectionStart, field.selectionEnd, field.scrollTop];
    });
    expect(await selection()).toEqual([38, 45, 150]);

    const revealSource = async (body: Locator, text: string) => {
      const stop = await captureDeliverySourceFrames(page, body);
      host.setInput('handoff', text);
      await host.publish();
      await expect(notice).toBeVisible();
      const footer = panel.locator(':scope > footer[data-delivery-source-footer]');
      await expect(footer.getByRole('status').filter({ hasText: 'New source available' })).toHaveCount(1);
      await expect(footer.getByRole('button', { name: 'Replace draft', exact: true })).toBeVisible();
      await expect(panel.getByText('Local handoff draft', { exact: true })).toHaveCount(0);
      await expect(panel.getByRole('button', { name: 'Use updated source', exact: true })).toHaveCount(0);
      await expect(offer).toHaveAttribute('data-motion-phase', 'open');
      const frames = await stop();
      const [first] = frames;
      const final = frames.at(-1)!;
      expect(final.offerHeight).toBeGreaterThan(0);
      expect(final.offerHeight).toBeLessThanOrEqual(36);
      expect(frames.every(frame => frame.body.every((value, index) => Math.abs(value - first.body[index]) < .25)),
        'The editor or preview stays anchored during every rendered frame').toBe(true);
      expect(frames.map(frame => frame.scroll)).toEqual(frames.map(() => first.scroll));
      const intermediate = frames.filter(frame => frame.offerHeight > 1 && frame.offerHeight < final.offerHeight - 1);
      expect(intermediate.length > 0, 'Only full motion reveals the compact footer through intermediate heights').toBe(motion === 'full');
      await expect(replace).toBeEnabled();
    };

    const revised = source.replace('saving the delivery bundle.', 'saving the revised delivery bundle.');
    await revealSource(editor, revised);
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(retained);
    expect(await selection()).toEqual([38, 45, 150]);
    expect(draft()).toEqual(exactDraft(retained, source));
    expect(await editor.evaluate((node, previous) => node === previous, oldEditor)).toBe(true);

    await replace.press('Enter');
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(revised);
    await expect.poll(draft).toEqual(exactDraft(revised, revised));
    await expect(replace).toHaveCount(0);
    await expect(offer).toHaveAttribute('data-motion-phase', 'closed');
    expect(await editor.evaluate((node, previous) => node === previous, oldEditor)).toBe(true);

    const retainedPreview = [revised, ...paragraphs].join('\n\n');
    await editor.fill(retainedPreview);
    await expect.poll(draft).toEqual(exactDraft(retainedPreview, revised));
    await button('Preview draft').press('Enter');
    const edit = button('Edit draft');
    await expect(edit).toBeFocused();
    const oldEdit = await edit.elementHandle();
    await expect(prose.getByText(paragraphs[0], { exact: true })).toBeVisible();
    await panel.evaluate(node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))));
    const previewScroll = await prose.evaluate(node => {
      const scroll = node.closest('.conversation-scroll')!;
      scroll.scrollTop = 80;
      return scroll.scrollTop;
    });
    expect(previewScroll).toBeGreaterThan(0);
    const newest = revised.replace('revised delivery bundle', 'final review bundle');
    await revealSource(prose, newest);
    await expect(edit).toBeFocused();
    await expect(prose.getByText(paragraphs[0], { exact: true })).toBeVisible();
    expect(draft()).toEqual(exactDraft(retainedPreview, revised));
    expect(await prose.evaluate((node, previous) => node === previous, oldProse)).toBe(true);

    await replace.press('Enter');
    await expect(edit).toBeFocused();
    expect(await edit.evaluate((node, previous) => node === previous, oldEdit)).toBe(true);
    await expect(prose.getByText('Please review the completed service agreement before saving the final review bundle.', { exact: true })).toBeVisible();
    await expect(prose.getByText(paragraphs[0], { exact: true })).toHaveCount(0);
    await expect.poll(draft).toEqual(exactDraft(newest, newest));
    expect(await prose.evaluate((node, previous) => node === previous, oldProse)).toBe(true);

    await expect(note).toHaveValue('Keep the reviewed bundle for the local handoff.');
    await expect(format).toHaveText('PDF and source');
    await expect(includeOriginal).not.toBeChecked();
    await expect(sourceFiles).toHaveAttribute('aria-expanded', 'true');
    await expect(sourcePdf).toHaveAttribute('href', '/api/resources/agreement/content');
    await expect(prepare).toBeEnabled();
    expect(host.commands.filter(command => command.type === 'action.submit')).toEqual([]);
  });
}

type DeliveryHashes = {
  hold: (revision: string, text: string) => void;
  waiting: () => string[];
  release: (revision: string) => void;
};

async function controlDeliverySourceHashes(page: Page) {
  await page.addInitScript(() => {
    const digest = SubtleCrypto.prototype.digest;
    const held = new Map<string, string>();
    const pending = new Map<string, () => void>();
    SubtleCrypto.prototype.digest = function (algorithm, data) {
      const text = new TextDecoder().decode(data);
      const revision = held.get(text);
      const result = digest.call(this, algorithm, data);
      if (!revision) return result;
      held.delete(text);
      return new Promise<void>(resolve => { pending.set(revision, resolve); }).then(() => result);
    };
    const control: DeliveryHashes = {
      hold: (revision, text) => { held.set(text, revision); },
      waiting: () => [...pending.keys()],
      release: revision => {
        const resume = pending.get(revision);
        if (!resume) throw new Error(`Missing pending revision ${revision}`);
        pending.delete(revision);
        resume();
      },
    };
    Object.assign(window, { deliveryDraftHashes: control });
  });
  return {
    hold: (revision: string, text: string) => page.evaluate(([key, value]) =>
      (window as unknown as { deliveryDraftHashes: DeliveryHashes }).deliveryDraftHashes.hold(key, value), [revision, text] as const),
    waiting: () => page.evaluate(() =>
      (window as unknown as { deliveryDraftHashes: DeliveryHashes }).deliveryDraftHashes.waiting()),
    release: (revision: string) => page.evaluate(key =>
      (window as unknown as { deliveryDraftHashes: DeliveryHashes }).deliveryDraftHashes.release(key), revision),
  };
}

test('desktop delivery keeps typing available and guards a superseded source offer', async ({ page }) => {
  const { hold, waiting, release } = await controlDeliverySourceHashes(page);
  const { host, button, source, editor, offer, replace, draft } = await openDeliveryDraftReview(page, 'off');
  const exactDraft = (text: string, base: string) => ({ text, baseHash: draftHash(base), sourceId: 'binding:handoff' });
  await button('Edit draft').press('Enter');
  const localDraft = source + '\n\nRetain these delivery notes.';
  await editor.fill(localDraft);
  await expect.poll(draft).toEqual(exactDraft(localDraft, source));

  const second = source + '\n\nThis is the second verified source.';
  await hold('second', second);
  host.setInput('handoff', second);
  await host.publish();
  await expect.poll(waiting).toEqual(['second']);
  await expect(editor).toBeFocused();
  await expect(editor).toBeEditable({ timeout: 3000 });
  await expect(replace).toHaveCount(0);
  await editor.press('End');
  await page.keyboard.insertText(' Keep typing.');
  const firstEdit = localDraft + ' Keep typing.';
  await expect.poll(draft).toEqual(exactDraft(firstEdit, source));

  await release('second');
  await expect(replace).toBeEnabled();
  await expect(offer).toHaveAttribute('data-motion-phase', 'open');
  await replace.focus();
  await expect(replace).toBeFocused();
  const oldReplace = await replace.elementHandle();

  const third = source + '\n\nThis is the third verified source.';
  await hold('third', third);
  host.setInput('handoff', third);
  await host.publish();
  await expect.poll(waiting).toEqual(['third']);
  await expect(replace).toHaveAttribute('aria-disabled', 'true');
  await expect(replace).toBeFocused();
  expect(await replace.evaluate((node, previous) => node === previous, oldReplace)).toBe(true);
  await page.keyboard.press('Enter');
  await expect(replace).toBeFocused();
  await expect(editor).toHaveValue(firstEdit);
  expect(draft()).toEqual(exactDraft(firstEdit, source));

  await editor.focus();
  await editor.press('End');
  await page.keyboard.insertText(' Still local.');
  const secondEdit = firstEdit + ' Still local.';
  await expect.poll(draft).toEqual(exactDraft(secondEdit, source));
  await release('third');
  await expect(replace).toBeEnabled();
  await expect(editor).toBeFocused();
  expect(await replace.evaluate((node, previous) => node === previous, oldReplace)).toBe(true);
  await expect(editor).toHaveValue(secondEdit);
  await replace.press('Enter');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(third);
  await expect.poll(draft).toEqual(exactDraft(third, third));
  await expect(replace).toHaveCount(0);
  const adopted = host.commands.filter(command => command.type === 'state.save')
    .map(command => (command.payload.values as { handoffDraft?: { text?: string } }).handoffDraft?.text)
    .filter(text => text === second || text === third);
  expect(adopted).toEqual([third]);
  expect(host.commands.filter(command => command.type === 'action.submit')).toEqual([]);
});

test('desktop delivery restores focus when the verified source returns to the retained base', async ({ page }) => {
  const { hold, waiting, release } = await controlDeliverySourceHashes(page);
  const { host, button, source, editor, prose, offer, replace, draft } = await openDeliveryDraftReview(page, 'off');
  await button('Edit draft').press('Enter');
  const retain = 'Keep the local handoff note.';
  const retained = source + '\n\n' + retain;
  const exactDraft = { text: retained, baseHash: draftHash(source), sourceId: 'binding:handoff' };
  await editor.fill(retained);
  await expect.poll(draft).toEqual(exactDraft);

  for (const view of ['editor', 'preview'] as const) {
    if (view === 'preview') await button('Preview draft').press('Enter');
    const destination = view === 'editor' ? editor : button('Edit draft');
    const destinationNode = await destination.elementHandle();
    const newer = source + `\n\nOffer the newer revision in ${view}.`;
    host.setInput('handoff', newer);
    await host.publish();
    await expect(replace).toBeEnabled();
    await replace.focus();
    const replacementNode = await replace.elementHandle();

    await hold(view, source);
    host.setInput('handoff', source);
    await host.publish();
    await expect.poll(waiting).toEqual([view]);
    await expect(replace).toHaveAttribute('aria-disabled', 'true');
    await expect(replace).toBeFocused();
    expect(await replace.evaluate((node, previous) => node === previous, replacementNode)).toBe(true);
    await page.keyboard.press('Enter');
    expect(draft()).toEqual(exactDraft);

    await release(view);
    await expect(replace).toHaveCount(0);
    await expect(offer).toHaveAttribute('data-motion-phase', 'closed');
    await expect.soft(destination, `The retired offer returns focus to the existing ${view} control`).toBeFocused({ timeout: 1200 });
    expect(await destination.evaluate((node, previous) => node === previous, destinationNode)).toBe(true);
    if (view === 'editor') await expect(editor).toHaveValue(retained);
    else await expect(prose.getByText(retain, { exact: true })).toBeVisible();
    expect(draft()).toEqual(exactDraft);
  }
  expect(host.commands.filter(command => command.type === 'action.submit')).toEqual([]);
});

async function holdDeliverySave(page: Page, text: string) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let waiting = false;
  await page.route('**/api/commands', async route => {
    const { type, payload } = route.request().postDataJSON();
    if (type === 'state.save' && payload.values.handoffDraft?.text === text && !waiting) {
      waiting = true;
      await gate;
    }
    return route.fallback();
  });
  return { waiting: () => waiting, release };
}

const prepareAgain = 'Draft changed. Prepare again.';
type PrepareFeedbackCue = { duration: number; opacity: number[]; travels: boolean; local: boolean };

for (const motion of ['full', 'reduced', 'off'] as const) {
  test(`desktop delivery does not prepare an obsolete draft after a held save (${motion})`, async ({ page }) => {
    await page.addInitScript(message => {
      const animate = Element.prototype.animate;
      const cues: PrepareFeedbackCue[] = [];
      Object.assign(window, { prepareFeedbackCues: cues });
      Element.prototype.animate = function (frames, options) {
        const animation = animate.call(this, frames, options);
        const form = this.closest('form.surface-form');
        if (form && this.textContent?.includes(message) && animation.effect instanceof KeyframeEffect) {
          const rendered = animation.effect.getKeyframes();
          cues.push({ duration: Number(animation.effect.getTiming().duration),
            opacity: rendered.map(frame => Number(frame.opacity)), travels: rendered.some(frame => frame.transform !== undefined),
            local: this !== form && !this.querySelector('button[type=submit]') });
        }
        return animation;
      };
    }, prepareAgain);
    const { host, artifact, button, source, editor, draft } = await openDeliveryDraftReview(page, motion);
    const clicked = source + '\n\nThis draft was reviewed at Prepare.';
    const current = source + '\n\nThese changes were typed while preparing.';
    const latestDraft = { text: current, baseHash: draftHash(source), sourceId: 'binding:handoff' };
    const held = await holdDeliverySave(page, clicked);
    const form = artifact.locator('form.surface-form');
    const action = form.locator('button[type=submit]');
    const note = form.getByRole('textbox', { name: 'Delivery note', exact: true });
    const status = form.locator(':scope > [role=status]');
    const feedback = status.filter({ hasText: prepareAgain });
    const submitted = () => host.commands.filter(command => command.type === 'action.submit');
    const cues = () => page.evaluate(() =>
      (window as unknown as { prepareFeedbackCues: PrepareFeedbackCue[] }).prepareFeedbackCues);
    try {
      await note.fill('Use the inspected local draft.');
      await button('Edit draft').press('Enter');
      await editor.fill(clicked);
      const editorNode = await editor.elementHandle();
      await expect(action).toHaveAccessibleName('Prepare download');
      await expect(action).toBeEnabled();
      await expect(status).toHaveText('');
      const statusNode = await status.elementHandle();
      const actionNode = await action.elementHandle();
      const initialBox = (await action.boundingBox())!;
      const initialForm = await form.boundingBox();
      await action.press('Enter');
      await expect(form).toHaveAttribute('aria-busy', 'true');
      await expect.poll(held.waiting).toBe(true);
      await expect(action).toHaveAccessibleName('Preparing…');
      await expect(action).toHaveAttribute('aria-disabled', 'true');
      expect(await action.evaluate(node => (node as HTMLButtonElement).disabled)).toBe(false);
      await expect(action).toBeFocused();
      expect(await action.boundingBox()).toEqual(initialBox);
      expect(await form.boundingBox()).toEqual(initialForm);
      expect(await action.evaluate((node, first) => node === first, actionNode)).toBe(true);

      await page.keyboard.press('Enter');
      await form.evaluate(node => (node as HTMLFormElement).requestSubmit());
      expect(submitted()).toEqual([]);
      expect(await cues()).toEqual([]);
      await expect(editor).toBeEditable();
      await editor.fill(current);
      await editor.evaluate(node => (node as HTMLTextAreaElement).setSelectionRange(27, 37));
      await expect(editor).toBeFocused();
      held.release();

      await expect(form).toHaveAttribute('aria-busy', 'false');
      await expect.poll(draft).toEqual(latestDraft);
      expect(submitted()).toEqual([]);
      await expect(feedback).toHaveCount(1);
      await expect(feedback).toHaveText(prepareAgain);
      expect(await status.evaluate((node, first) => node === first, statusNode)).toBe(true);
      await expect(feedback).toBeVisible();
      const feedbackBox = (await feedback.boundingBox())!;
      expect(feedbackBox.y).toBeGreaterThanOrEqual(initialBox.y + initialBox.height);
      expect(feedbackBox.height).toBeLessThanOrEqual(30);
      await expect(action).toHaveAccessibleName('Prepare download');
      await expect(action).toBeEnabled();
      expect(await action.boundingBox()).toEqual(initialBox);
      expect(await action.evaluate((node, first) => node === first, actionNode)).toBe(true);
      expect(await editor.evaluate((node, first) => node === first, editorNode)).toBe(true);
      await expect(editor).toBeFocused();
      await expect(editor).toHaveValue(current);
      expect(await editor.evaluate(node => {
        const field = node as HTMLTextAreaElement;
        return [field.selectionStart, field.selectionEnd];
      })).toEqual([27, 37]);

      if (motion === 'full') {
        await expect.poll(cues).toHaveLength(1);
        const [cue] = await cues();
        expect(cue.duration).toBeGreaterThan(0);
        expect(cue.duration).toBeLessThanOrEqual(220);
        expect(cue.opacity[0]).toBeGreaterThan(0);
        expect(cue.opacity[0]).toBeLessThan(1);
        expect(cue.opacity.at(-1)).toBe(1);
        expect(cue.travels).toBe(false);
        expect(cue.local).toBe(true);
      } else {
        expect(await cues()).toEqual([]);
        expect(await feedback.evaluate(node => getComputedStyle(node).opacity)).toBe('1');
      }

      await action.press('Enter');
      await expect.poll(submitted).toHaveLength(1);
      await expect(form).toHaveAttribute('aria-busy', 'false');
      expect(submitted()).toHaveLength(1);
      expect(submitted()[0].payload.actionId).toBe('proposeDelivery');
      expect(submitted()[0].payload.payload).toEqual({
        note: 'Use the inspected local draft.', format: 'pdf', includeOriginal: true, document: latestDraft,
      });
      expect(submitted()[0].payload.submittedState).toMatchObject({ handoffDraft: latestDraft });
      await expect(status).toHaveText('');
      expect(await status.evaluate((node, first) => node === first, statusNode)).toBe(true);
      expect(await action.boundingBox()).toEqual(initialBox);
      expect(await form.boundingBox()).toEqual(initialForm);
    } finally {
      held.release();
    }
  });
}

test('desktop delivery prepares the intentionally retained draft while a newer source is offered', async ({ page }) => {
  const { host, artifact, button, source, editor, notice, replace, draft } = await openDeliveryDraftReview(page, 'off');
  const retained = source + '\n\nKeep the locally reviewed handoff.';
  const retainedDraft = { text: retained, baseHash: draftHash(source), sourceId: 'binding:handoff' };
  const held = await holdDeliverySave(page, retained);
  const form = artifact.locator('form.surface-form');
  const action = form.locator('button[type=submit]');
  const submitted = () => host.commands.filter(command => command.type === 'action.submit');
  const initialRevision = host.snapshot.data.find(row => row.id === 'input-handoff')!.revision;
  try {
    await button('Edit draft').press('Enter');
    await editor.fill(retained);
    await action.press('Enter');
    await expect(form).toHaveAttribute('aria-busy', 'true');
    await expect.poll(held.waiting).toBe(true);
    const newer = source + '\n\nNew source for review next time.';
    host.setInput('handoff', newer);
    await host.publish();
    await expect(notice).toBeVisible();
    await expect(replace).toBeEnabled();
    await expect(editor).toHaveValue(retained);
    expect(submitted()).toEqual([]);

    held.release();
    await expect.poll(submitted).toHaveLength(1);
    await expect(form).toHaveAttribute('aria-busy', 'false');
    expect(submitted()[0].payload.actionId).toBe('proposeDelivery');
    expect(submitted()[0].payload.payload).toEqual({ format: 'pdf', includeOriginal: true, document: retainedDraft });
    expect(submitted()[0].payload.submittedState).toMatchObject({ handoffDraft: retainedDraft });
    expect(submitted()[0].payload.dataRevisions).toMatchObject({ 'input-handoff': initialRevision });
    await expect.poll(draft).toEqual(retainedDraft);
    await expect(notice).toBeVisible();
    await expect(form.getByRole('status').filter({ hasText: prepareAgain })).toHaveCount(0);
  } finally {
    held.release();
  }
});
