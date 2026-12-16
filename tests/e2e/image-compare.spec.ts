import { test, expect, type Locator, type Page } from '@playwright/test';
import { deflateSync, crc32 } from 'node:zlib';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';
import { taskDesignScenes } from '../../scripts/task-design-scenes';
import { proceduralComparisonPng } from '../../scripts/expanded-review-host';
import type { ParameterControlsData } from '../../packages/ui-catalog/interactions';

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

test('malformed registry props render the existing fallback instead of throwing', async ({ page }) => {
  const spec = { root: 'compare', elements: { compare: { type: 'ImageCompare', props: { beforeResourceId: null, afterResourceId: 'after', stateKey: 'comparison' } } } } as unknown as Parameters<typeof taskFixture>[0];
  const snapshot = taskFixture(spec); await serveTaskFixture(page, snapshot); await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: 'Choose two granted images to compare.' })).toBeVisible();
  await expect(page.getByText('Choose two granted images to compare.', { exact: true })).toBeVisible();
});
async function startComparisonDrag(page: Page) {
  const stage = page.locator('.image-compare-stage');
  await stage.scrollIntoViewIfNeeded();
  const bounds = (await stage.boundingBox())!;
  await stage.hover({ position: { x: bounds.width * .3, y: bounds.height * .5 } });
  await page.mouse.down();
  return (await stage.boundingBox())!;
}

async function comparisonPixels(page: Page, stage: Locator) {
  const screenshot = await stage.screenshot();
  return page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const y = Math.floor(bitmap.height * .52);
    const sampled = [.27, .73].map(fraction =>
      [...context.getImageData(Math.floor(bitmap.width * fraction), y, 1, 1).data]);
    bitmap.close();
    return sampled;
  }, screenshot.toString('base64'));
}

type ComparisonFrame = { fraction: number; badges: (string | null)[]; divider: boolean; valueText: string | null };
async function sampleComparisonMode(page: Page, button: Locator, target: 'split' | 'overlay') {
  await button.evaluate((control, targetMode) => {
    const compare = control.closest('.image-compare')!;
    const stage = compare.querySelector<HTMLElement>('.image-compare-stage')!;
    const slider = compare.querySelector('.image-compare-position input')!;
    const painted = (node: Element) => Boolean(node.getClientRects().length) &&
      getComputedStyle(node).visibility === 'visible' && Number(getComputedStyle(node).opacity) > 0;
    const frames = new Promise<ComparisonFrame[]>(resolve => {
      control.addEventListener('click', () => {
        const observed: ComparisonFrame[] = [];
        const deadline = performance.now() + 2500;
        const sample = () => {
          const fraction = Number(stage.style.getPropertyValue('--image-compare-split-progress'));
          observed.push({
            fraction,
            badges: [...stage.querySelectorAll('.image-compare-label')].filter(painted).map(node => node.textContent),
            divider: [...stage.querySelectorAll('.image-compare-divider')].some(painted),
            valueText: slider.getAttribute('aria-valuetext'),
          });
          if ((stage.dataset.mode === targetMode && fraction === (targetMode === 'split' ? 1 : 0)) || performance.now() >= deadline) {
            resolve(observed);
          } else requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }, { once: true });
    });
    Object.assign(window, { comparisonModeFrames: frames });
  }, target);
  await button.press('Enter');
  await expect(button).toBeFocused();
  return page.evaluate(() => (window as unknown as { comparisonModeFrames: Promise<ComparisonFrame[]> }).comparisonModeFrames);
}

for (const motion of ['full', 'reduced', 'off'] as const) test(`desktop image comparison names the visible authored image at exact overlay limits (${motion})`, async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const host = await fixture(page, false, true);
  if (motion !== 'full') host.snapshot.settings.preferences = { motion };
  const beforeLabel = 'Original elevation supplied for architectural publication';
  const afterLabel = 'Revised elevation showing the approved facade treatment';
  Object.assign(host.snapshot.artifacts[0].spec!.elements.compare.props, { beforeLabel, afterLabel });
  await page.goto('/');
  await ready(page);
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
  await expect(page.locator('html')).toHaveAttribute('data-motion', motion === 'full' ? 'system' : motion);
  const stage = page.locator('.image-compare-stage');
  const slider = page.locator('.image-compare-position input');
  const labels = [beforeLabel, afterLabel];
  const visibleBadges = () => stage.locator('.image-compare-label').evaluateAll(nodes =>
    nodes.filter(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible' &&
      Number(getComputedStyle(node).opacity) > 0).map(node => node.textContent));
  const visibleDivider = () => stage.locator('.image-compare-divider').evaluateAll(nodes =>
    nodes.some(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible' &&
      Number(getComputedStyle(node).opacity) > 0));
  const beforeColor = [30, 80, 140, 255], afterColor = [195, 115, 45, 255];
  await expect(slider).toHaveValue('50');
  await expect(slider).toHaveAttribute('aria-valuetext', `50% ${beforeLabel}`);
  await expect.poll(visibleBadges).toEqual(labels);
  expect(await visibleDivider()).toBe(true);
  expect(await comparisonPixels(page, stage)).toEqual([beforeColor, afterColor]);
  await slider.focus();
  const range = await slider.boundingBox(), stageBox = await stage.boundingBox();
  const before = stage.locator('.image-compare-before img'), after = stage.locator('.image-compare-after img');
  await expect(before).toHaveAttribute('alt', beforeLabel);
  await expect(after).toHaveAttribute('alt', afterLabel);
  const targets = [stage, slider, before, after];
  const original = await Promise.all(targets.map(target => target.elementHandle()));
  const requests = host.requests();
  const expectLimit = async (percent: 0 | 100, label: string) => {
    await expect(slider).toHaveValue(String(percent));
    await expect(slider).toHaveAttribute('aria-valuetext', `${label} only`);
    expect(await visibleBadges()).toEqual([label]);
    expect(await visibleDivider()).toBe(false);
    const survivingBadge = stage.locator('.image-compare-label').filter({ hasText: label });
    expect(await survivingBadge.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    expect(await slider.boundingBox()).toEqual(range);
    expect(await stage.boundingBox()).toEqual(stageBox);
  };

  await slider.press('Home');
  await expect(slider).toBeFocused();
  await expectLimit(0, afterLabel);
  expect(await comparisonPixels(page, stage)).toEqual([afterColor, afterColor]);
  await slider.press('ArrowRight');
  await expect(slider).toBeFocused();
  await expect(slider).toHaveValue('1');
  await expect(slider).toHaveAttribute('aria-valuetext', `1% ${beforeLabel}`);
  expect(await visibleBadges()).toEqual(labels);
  expect(await visibleDivider()).toBe(true);
  await slider.press('End');
  await expect(slider).toBeFocused();
  await expectLimit(100, beforeLabel);
  expect(await comparisonPixels(page, stage)).toEqual([beforeColor, beforeColor]);
  await slider.press('ArrowLeft');
  await expect(slider).toHaveValue('99');
  await expect(slider).toHaveAttribute('aria-valuetext', `99% ${beforeLabel}`);
  expect(await visibleBadges()).toEqual(labels);
  expect(await visibleDivider()).toBe(true);

  const bounds = stageBox!;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width * .52, y);
  await page.mouse.down();
  try {
    await page.mouse.move(bounds.x - 15, y, { steps: 3 });
    await expectLimit(0, afterLabel);
    await page.mouse.move(bounds.x + bounds.width + 15, y, { steps: 3 });
    await expectLimit(100, beforeLabel);
  } finally {
    await page.mouse.up();
  }
  await expect.poll(() => host.snapshot.userStates[0].values.comparison).toMatchObject({ percent: 100, mode: 'overlay' });

  const split = page.getByRole('button', { name: 'Side by side', exact: true });
  const overlay = page.getByRole('button', { name: 'Overlay', exact: true });
  const splitting = await sampleComparisonMode(page, split, 'split');
  await expect(split).toHaveAttribute('aria-pressed', 'true');
  await expect(slider).toBeDisabled();
  expect(splitting.at(-1)?.fraction).toBe(1);
  const rollback = await sampleComparisonMode(page, overlay, 'overlay');
  expect(rollback.at(-1)?.fraction).toBe(0);
  for (const frame of [...splitting, ...rollback]) {
    const visiblySplit = frame.fraction > 0;
    expect(frame).toMatchObject({
      badges: visiblySplit ? labels : [beforeLabel],
      divider: false,
      valueText: visiblySplit ? `100% ${beforeLabel}` : `${beforeLabel} only`,
    });
  }
  const intermediate = (frames: ComparisonFrame[]) => frames.filter(frame => frame.fraction > 0 && frame.fraction < 1);
  if (motion === 'full') {
    expect(new Set(intermediate(splitting).map(frame => frame.fraction)).size).toBeGreaterThan(1);
    expect(new Set(intermediate(rollback).map(frame => frame.fraction)).size).toBeGreaterThan(1);
  } else {
    expect(intermediate(splitting)).toEqual([]);
    expect(intermediate(rollback)).toEqual([]);
  }
  await expect(overlay).toHaveAttribute('aria-pressed', 'true');
  await expect(slider).toBeEnabled();
  await expectLimit(100, beforeLabel);
  expect(await Promise.all(targets.map((target, index) =>
    target.evaluate((node, prior) => node === prior, original[index])))).toEqual([true, true, true, true]);
  expect(host.requests()).toBe(requests);

  await expect.poll(() => host.snapshot.userStates[0].values.comparison).toMatchObject({ percent: 100, mode: 'overlay' });
  await page.reload();
  await ready(page);
  await expect(page.locator('html')).toHaveAttribute('data-motion', motion === 'full' ? 'system' : motion);
  await expect(slider).toHaveValue('100');
  await expect(slider).toHaveAttribute('aria-valuetext', `${beforeLabel} only`);
  expect(await visibleBadges()).toEqual([beforeLabel]);
  expect(await visibleDivider()).toBe(false);
  await expect(overlay).toHaveAttribute('aria-pressed', 'true');
  expect(host.commands.some(command => command.type === 'action.submit')).toBe(false);
});

test('desktop restored fractional positions keep both images named when a rounded range reads an edge', async ({ page }) => {
  const host = await fixture(page);
  host.snapshot.settings.preferences = { motion: 'off' };
  for (const [position, rounded] of [[.25, 0], [99.75, 100]] as const) {
    host.snapshot.userStates[0].values.comparison = { percent: position, mode: 'overlay' };
    await page.goto('/');
    await ready(page);
    const stage = page.locator('.image-compare-stage');
    await expect(page.getByRole('slider', { name: 'Comparison position', exact: true })).toHaveAttribute('aria-valuetext', `${rounded}% Before`);
    expect(await stage.evaluate(node => (node as HTMLElement).style.getPropertyValue('--image-compare-position'))).toBe(`${position}%`);
    await expect(stage.locator('.image-compare-label-before')).toBeVisible();
    await expect(stage.locator('.image-compare-label-after')).toBeVisible();
    await expect(stage.locator('.image-compare-divider')).toHaveCSS('opacity', '1');
  }
});

test('desktop export workbench retains its pixels and proposal while pinning feedback to the after image', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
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
async function authoredExportFixture(page: Page, action?: Parameters<typeof serveTaskFixture>[2],
  configure?: (snapshot: ReturnType<typeof taskFixture>) => void) {
  const scene = taskDesignScenes().find(item => item.id === 'image-work')!;
  const snapshot = taskFixture(structuredClone(scene.spec), structuredClone(scene.inputs), structuredClone(scene.values));
  snapshot.settings.theme = 'dark';
  snapshot.artifacts[0].title = scene.title;
  snapshot.artifacts[0].actions.prepareExport = { kind: 'agent' };
  snapshot.artifacts[0].actions.sendFeedback = { kind: 'agent' };
  snapshot.messages[0].role = 'user';
  snapshot.messages[0].content = scene.request;
  snapshot.threads[0].title = scene.threadTitle!;
  const assets = new Map([
    ['before-image', proceduralComparisonPng(false)],
    ['after-image', proceduralComparisonPng(true)],
  ]);
  snapshot.resources = [...assets.keys()].map(id => ({
    id, threadId: 'task-thread', kind: 'attachment', path: `C:/synthetic-recording/${id}`,
    label: `${id}.png`, writable: false, createdAt: '2026-10-29T23:00:00.000Z',
  }));
  configure?.(snapshot);
  const host = await serveTaskFixture(page, snapshot, action);
  await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
  const requests: string[] = [];
  await page.route('**/api/resources/*/content*', route => {
    const id = new URL(route.request().url()).pathname.split('/')[3];
    requests.push(id);
    const asset = assets.get(id);
    return route.fulfill(asset ? { contentType: 'image/png', body: Buffer.from(asset) } : { status: 404 });
  });
  return { ...host, scene, requests };
}

type ExportCue = { frames: Keyframe[]; duration: number };
type SourceViewCue = ExportCue & { target: 'original' | 'comparison' };

async function trackSourceViewMotion(page: Page) {
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    const cues: SourceViewCue[] = [];
    Object.assign(window, { sourceViewCues: cues });
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (Array.isArray(frames) && this.matches('.image-workbench-original, .image-workbench-layout')) {
        const target = this.matches('.image-workbench-original') ? 'original' : 'comparison';
        cues.push({ target, frames, duration: Number(animation.effect?.getTiming().duration) });
      }
      return animation;
    };
  });
  return () => page.evaluate(() => (window as unknown as { sourceViewCues: SourceViewCue[] }).sourceViewCues);
}
for (const motion of ['no-preference', 'reduce'] as const) {
  test(`desktop saved image export anchors the inline draft and one exact proposal (${motion})`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.emulateMedia({ reducedMotion: motion });
    const sourceViewCues = await trackSourceViewMotion(page);
    await page.addInitScript(() => {
      const original = Element.prototype.animate;
      const cues: ExportCue[] = [];
      Object.assign(window, { exportReceiptCues: cues });
      Element.prototype.animate = function (frames, options) {
        const animation = original.call(this, frames, options);
        if (this.closest('.parameter-controls button') && this.textContent === 'Proposal sent' && Array.isArray(frames)) {
          cues.push({ frames, duration: Number(animation.effect?.getTiming().duration) });
        }
        return animation;
      };
    });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const host = await authoredExportFixture(page, async () => { await held; return { accepted: true }; });
    const stage = page.locator('.image-compare-stage');
    const settings = page.getByRole('region', { name: 'Export settings', exact: true });
    const width = settings.getByRole('spinbutton', { name: 'Width', exact: true });
    const widthRow = settings.locator('[data-parameter-id="width"]');
    const inlineRegion = widthRow.locator('.parameter-inline-region');
    const priorValue = widthRow.locator('.parameter-inline-change');
    const reset = settings.getByRole('button', { name: 'Reset Width', exact: true });
    const button = (name: string) => settings.getByRole('button', { name, exact: true });
    const send = button('Review export proposal');
    const workbench = page.locator('.image-workbench');
    const toolbar = workbench.getByRole('group', { name: 'Image workspace', exact: true });
    const originalImage = toolbar.getByRole('button', { name: 'Original image', exact: true });
    const compareImages = toolbar.getByRole('button', { name: 'Compare supplied images', exact: true });
    const originalView = workbench.locator('.image-workbench-original');
    const sourceImage = originalView.getByAltText('Original source image');
    const compareLayout = workbench.locator('.image-workbench-layout');
    const cues = () => page.evaluate(() => (window as unknown as { exportReceiptCues: ExportCue[] }).exportReceiptCues);
    const commands = () => host.commands.filter(command => command.type === 'action.submit')
      .map(({ payload }) => ({ actionId: payload.actionId, payload: payload.payload, dataRevisions: payload.dataRevisions }));
    const expected = [{
      actionId: 'prepareExport', payload: { values: { quality: 85, width: 1920, format: 'png', metadata: false } },
      dataRevisions: { 'input-parameters': 1 },
    }];
    try {
      await page.goto('/');
      expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
      await expect(stage).toHaveAttribute('data-ready', 'true');
      const slider = page.getByRole('slider', { name: 'Comparison position', exact: true });
      await slider.press('ArrowRight');
      await expect(slider).toHaveValue('51');
      await page.getByRole('button', { name: 'Side by side', exact: true }).press('Enter');
      await expect.poll(() => stage.evaluate(node => (node as HTMLElement).style.getPropertyValue('--image-compare-split-progress'))).toBe('1');
      const stageNode = await stage.elementHandle();
      const settingsNode = await settings.elementHandle();
      const feedback = compareLayout.locator('.image-annotator');
      await expect(feedback).toBeAttached();
      const feedbackNode = await feedback.elementHandle();
      const imageNodes = await stage.locator('img').elementHandles();
      const imageRequests = [...host.requests];
      const splitBox = (await stage.boundingBox())!;
      await expect(originalImage).toHaveAttribute('aria-pressed', 'false');
      expect(await sourceViewCues()).toEqual([]);
      await originalImage.press('Enter');
      await expect(originalImage).toBeFocused();
      await expect(originalImage).toBeInViewport({ ratio: 1 });
      await expect(originalImage).toHaveAttribute('aria-pressed', 'true');
      await expect(compareImages).toHaveAttribute('aria-pressed', 'false');
      await expect(sourceImage).toBeVisible();
      await expect(sourceImage).toHaveAttribute('src', '/api/resources/before-image/content');
      await expect(workbench.getByRole('img')).toHaveCount(1);
      await expect(stage).toBeHidden();
      await expect(compareLayout).toHaveAttribute('inert', '');
      expect(await stage.evaluate((node, prior) => node === prior, stageNode)).toBe(true);
      expect(await compareLayout.locator('[aria-label="Export settings"]').evaluate((node, prior) => node === prior, settingsNode)).toBe(true);
      expect(await feedback.evaluate((node, prior) => node === prior, feedbackNode)).toBe(true);
      await expect(stage.locator('img')).toHaveCount(2);
      expect(await stage.locator('img').evaluateAll((nodes, prior) => nodes.every((node, index) => node === prior[index]), imageNodes)).toBe(true);
      const originalBox = (await sourceImage.boundingBox())!;
      expect(originalBox.width).toBeCloseTo(splitBox.width, 0);
      expect(originalBox.width / originalBox.height).toBeCloseTo(1.6, 2);
      const imageCue = { frames: [{ opacity: .65 }, { opacity: 1 }], duration: motion === 'reduce' ? 80 : 160 };
      await expect.poll(sourceViewCues).toEqual([{ ...imageCue, target: 'original' }]);

      await compareImages.press('Enter');
      await expect(compareImages).toBeFocused();
      await expect(compareImages).toBeInViewport({ ratio: 1 });
      await expect(compareImages).toHaveAttribute('aria-pressed', 'true');
      await expect(originalImage).toHaveAttribute('aria-pressed', 'false');
      await expect(sourceImage).toBeHidden();
      await expect(stage).toBeVisible();
      await expect(compareLayout).not.toHaveAttribute('inert');
      await expect(page.getByRole('button', { name: 'Side by side', exact: true })).toHaveAttribute('aria-pressed', 'true');
      expect(await stage.evaluate((node, prior) => node === prior, stageNode)).toBe(true);
      expect(await stage.locator('img').evaluateAll((nodes, prior) => nodes.every((node, index) => node === prior[index]), imageNodes)).toBe(true);
      expect(await settings.evaluate((node, prior) => node === prior, settingsNode)).toBe(true);
      expect((await stage.boundingBox())!).toMatchObject({ width: splitBox.width, height: splitBox.height });
      expect(host.requests).toEqual(imageRequests);
      expect(commands()).toEqual([]);
      await expect.poll(sourceViewCues).toEqual([{ ...imageCue, target: 'original' }, { ...imageCue, target: 'comparison' }]);
      await expect.poll(() => host.snapshot.userStates[0].values.comparison).toMatchObject({ mode: 'split', percent: 51 });
      await page.evaluate(() => document.fonts.ready);
      const canvas = (await stage.boundingBox())!;
      const widthNode = await width.elementHandle();
      await expect(send).toBeEnabled();
      expect.soft(await settings.locator('[data-export-proposal]').count()).toBe(1);
      const restHeight = await inlineRegion.count() ? await inlineRegion.evaluate(node => node.getBoundingClientRect().height) : 0;
      expect.soft(restHeight).toBe(0);

      await width.fill('1920');
      await expect(width).toBeFocused();
      expect.soft(await settings.getByText('1 change', { exact: true }).count()).toBe(0);
      expect.soft(await settings.getByRole('region', { name: 'Changes to apply', exact: true }).count()).toBe(0);
      expect.soft(await priorValue.count()).toBe(1);
      if (await priorValue.count()) {
        await expect(inlineRegion).toHaveAttribute('data-motion-phase', 'open');
        const previousValue = priorValue.getByText('Was 1600', { exact: true });
        await expect(previousValue).toBeVisible();
        const fit = await previousValue.evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const text = range.getBoundingClientRect(), bounds = node.getBoundingClientRect();
          return {
            lines: new Set(Array.from(range.getClientRects(), rect => Math.round(rect.y))).size,
            fits: text.left >= bounds.left - 1 && text.right <= bounds.right + 1,
          };
        });
        expect(fit).toEqual({ lines: 1, fits: true });
        const fields = await settings.evaluate(node => ['width', 'format', 'metadata'].map(id =>
          node.querySelector(`[data-parameter-id="${id}"] :is(input,button[role="combobox"])`)!.getBoundingClientRect().y));
        expect(Math.max(...fields) - Math.min(...fields)).toBeLessThanOrEqual(1);
        await expect(widthRow.getByRole('button', { name: 'Reset Width', exact: true })).toBeVisible();
        expect((await priorValue.boundingBox())!.y).toBeGreaterThanOrEqual((await width.boundingBox())!.y + (await width.boundingBox())!.height);
      } else {
        await expect(settings.locator('.parameter-proposal-region')).toHaveAttribute('data-motion-phase', 'open');
      }
      const stagedCanvas = (await stage.boundingBox())!;
      const addedInlineHeight = await inlineRegion.count() ? await inlineRegion.evaluate(node => node.getBoundingClientRect().height) : 0;
      expect(stagedCanvas).toMatchObject({ x: canvas.x, width: canvas.width, height: canvas.height });
      expect.soft(Math.abs(stagedCanvas.y - canvas.y), 'Tail following moves only by the added inline row height')
        .toBeLessThanOrEqual(addedInlineHeight + 1);
      const status = settings.getByRole('status');
      expect.soft(await status.count()).toBe(1);
      const announcement = await status.count() === 1 ? await status.elementHandle() : null;
      const action = await send.elementHandle();
      const actionBox = await send.boundingBox();
      await send.press('Enter');
      const pending = button('Sending…');
      await expect(pending).toBeDisabled();
      expect.soft(await pending.getAttribute('aria-disabled')).toBe('true');
      expect.soft(await pending.evaluate(node => node === document.activeElement)).toBe(true);
      expect.soft(await pending.boundingBox()).toEqual(actionBox);
      expect(await pending.evaluate((node, original) => node === original, action)).toBe(true);
      expect(await stage.boundingBox()).toEqual(stagedCanvas);
      await expect.poll(commands).toEqual(expected);
      expect((host.commands.find(command => command.type === 'action.submit')!.payload.submittedState as { parameters: unknown }).parameters)
        .toEqual({ values: { width: '1920' } });

      release();
      await expect(pending).toHaveCount(0);
      const sent = button('Proposal sent');
      expect.soft(await sent.count()).toBe(1);
      if (await sent.count()) {
        await expect(sent).toBeFocused();
        await expect(sent).toBeDisabled();
        expect(await sent.boundingBox()).toEqual(actionBox);
        expect(await sent.evaluate((node, original) => node === original, action)).toBe(true);
        expect(await settings.getByText('Proposal sent', { exact: true }).filter({ visible: true }).evaluateAll(nodes =>
          nodes.filter(node => getComputedStyle(node).clip === 'auto' && node.getBoundingClientRect().width > 1).length)).toBe(1);
      }
      if (announcement) {
        await expect(status).toHaveText('Proposal sent');
        expect(await status.evaluate((node, original) => node === original, announcement)).toBe(true);
        expect(await status.evaluate(node => getComputedStyle(node).clip)).toBe('rect(0px, 0px, 0px, 0px)');
      }
      const cue = [{ frames: [{ opacity: .5 }, { opacity: 1 }], duration: motion === 'reduce' ? 80 : 160 }];
      await expect.configure({ soft: true }).poll(cues, { timeout: 1200 }).toEqual(cue);
      if (!await sent.count()) await send.focus();
      const duplicate = page.waitForRequest(request => request.url().endsWith('/api/commands') &&
        request.method() === 'POST' && request.postDataJSON().type === 'action.submit', { timeout: 750 }).catch(() => null);
      await page.keyboard.press('Enter');
      expect.soft(await duplicate).toBeNull();
      await host.publish();
      expect.soft(await cues()).toEqual(cue);
      expect.soft(commands()).toEqual(expected);
      expect(await stage.boundingBox()).toEqual(stagedCanvas);
      if (await sent.count()) {
        const source = settings.locator('summary').filter({ hasText: /^Source$/ });
        await expect(source).toHaveCount(1);
        const sourceBox = (await source.boundingBox())!;
        const sentBox = (await sent.boundingBox())!;
        expect(sourceBox.x + sourceBox.width).toBeLessThan(sentBox.x);
        expect(sourceBox.y + sourceBox.height / 2).toBeGreaterThan(sentBox.y);
        expect(sourceBox.y + sourceBox.height / 2).toBeLessThan(sentBox.y + sentBox.height);
        await source.press('Enter');
        await expect(settings.getByText(
          'Bundled illustrative export parameters. Apply sends values to the owning task; no export is executed.',
          { exact: true },
        )).toBeVisible();
        await source.press('Enter');
      }

      await page.getByRole('button', { name: 'Image feedback', exact: true }).press('Enter');
      await expect(width).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Add pin to image', exact: true })).toBeEnabled();
      await page.getByRole('button', { name: 'Compare supplied images', exact: true }).press('Enter');
      await expect(width).toHaveValue('1920');
      await expect.poll(async () => (await stage.boundingBox())?.height).toBe(stagedCanvas?.height);
      expect(await width.evaluate((node, original) => node === original, widthNode)).toBe(true);
      expect(await stage.locator('img').evaluateAll((nodes, originals) => nodes.every((node, index) => node === originals[index]), imageNodes)).toBe(true);
      expect.soft(await cues()).toEqual(cue);
      await expect.poll(() => host.snapshot.userStates[0].values.parameters).toEqual({ values: { width: '1920' } });
      await page.reload();
      await expect(stage).toHaveAttribute('data-ready', 'true');
      await expect(width).toHaveValue('1920');
      await expect(send).toBeEnabled();
      expect(await cues()).toEqual([]);
      await reset.press('Enter');
      await expect(width).toBeFocused();
      await expect(width).toHaveValue('1600');
      if (await inlineRegion.count()) await expect.poll(() => inlineRegion.evaluate(node => node.getBoundingClientRect().height)).toBe(0);
      expect(host.snapshot.data.find(record => record.id === 'input-parameters')?.value).toEqual(host.scene.inputs.parameters);
    } finally {
      release();
    }
  });
}

test('desktop saved original image restores its legacy state and follows its own grant', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const viewCues = await trackSourceViewMotion(page);
  const host = await authoredExportFixture(page, undefined, snapshot => {
    snapshot.userStates[0].values = {
      originalOpen: true, comparison: { percent: 73, mode: 'split' }, parameters: { values: { width: '1920' } },
    };
  });
  const [beforeGrant, afterGrant] = host.snapshot.resources;
  const workbench = page.locator('.image-workbench');
  const toolbar = workbench.getByRole('group', { name: 'Image workspace', exact: true });
  const original = toolbar.getByRole('button', { name: 'Original image', exact: true });
  const compare = toolbar.getByRole('button', { name: 'Compare supplied images', exact: true });
  const feedback = toolbar.getByRole('button', { name: 'Image feedback', exact: true });
  const pixels = workbench.locator('.image-workbench-original').getByAltText('Original source image');
  const stage = workbench.locator('.image-compare-stage');
  await page.goto('/');
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
  await expect(original).toHaveAttribute('aria-pressed', 'true');
  await expect(pixels).toBeVisible();
  await expect(stage).toBeHidden();
  await expect(stage).toHaveAttribute('data-ready', 'true');
  await expect.poll(() => pixels.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(960);
  const originalNode = await pixels.elementHandle();
  const requests = [...host.requests];
  expect(await viewCues()).toEqual([]);
  expect(host.commands.filter(command => command.type === 'action.submit')).toEqual([]);

  host.snapshot.resources = [beforeGrant];
  await host.publish();
  await expect(compare).toBeDisabled();
  await expect(feedback).toBeDisabled();
  await expect(original).toHaveAttribute('aria-pressed', 'true');
  await expect(pixels).toBeVisible();
  await expect(workbench.getByRole('img')).toHaveCount(1);
  expect(await pixels.evaluate((node, prior) => node === prior, originalNode)).toBe(true);
  expect(host.requests).toEqual(requests);

  host.snapshot.resources = [];
  await host.publish();
  await expect(pixels).toHaveCount(0);
  await expect(workbench.getByRole('img')).toHaveCount(0);
  expect(await originalNode!.evaluate(node => node.isConnected)).toBe(false);
  expect(host.requests).toEqual(requests);
  expect(await viewCues()).toEqual([]);

  host.snapshot.resources = [beforeGrant, afterGrant];
  host.snapshot.settings.preferences = { motion: 'off' };
  await host.publish();
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'off');
  await expect(original).toHaveAttribute('aria-pressed', 'true');
  await expect(pixels).toBeVisible();
  await expect(compare).toBeEnabled();
  await compare.press('Enter');
  await expect(compare).toBeFocused();
  await expect(stage).toHaveAttribute('data-ready', 'true');
  await expect(stage).toBeVisible();
  await expect(page.getByRole('button', { name: 'Side by side', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('spinbutton', { name: 'Width', exact: true })).toHaveValue('1920');
  await expect.poll(() => host.snapshot.userStates[0].values.originalOpen).toBe(false);
  await page.getByRole('button', { name: 'Overlay', exact: true }).press('Enter');
  await expect(page.getByRole('slider', { name: 'Comparison position', exact: true })).toHaveValue('73');
  await original.press('Enter');
  await expect(original).toBeFocused();
  await expect(pixels).toBeVisible();
  await expect(compare).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => host.snapshot.userStates[0].values.originalOpen).toBe(true);
  expect(await viewCues()).toEqual([]);
  expect(host.commands.filter(command => command.type === 'action.submit')).toEqual([]);
});

test('desktop image export keeps an authored original-image action independent', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const host = await authoredExportFixture(page, undefined, snapshot => {
    Object.assign(snapshot.artifacts[0].spec!.elements.original.props, {
      onOpenActionId: 'ask', payload: { purpose: 'inspect-supplied-original' },
    });
  });
  await page.goto('/');
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
  const toolbar = page.getByRole('group', { name: 'Image workspace', exact: true });
  await expect(toolbar.getByRole('button', { name: 'Original image', exact: true })).toHaveCount(0);
  const disclosure = page.getByRole('button', { name: 'Original image', exact: true });
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await disclosure.press('Enter');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await expect(disclosure).toBeFocused();
  await expect(page.getByAltText('Original source image')).toBeVisible();
  await expect(page.locator('.image-compare-stage')).toBeVisible();
  await expect.poll(() => host.commands.filter(command => command.type === 'action.submit').map(({ payload }) =>
    ({ actionId: payload.actionId, input: payload.payload }))).toEqual([
    { actionId: 'ask', input: { purpose: 'inspect-supplied-original' } },
  ]);
});

for (const change of ['draft', 'parameter source', 'compared grant'] as const) {
  test(`desktop export proposal rejects a stale acknowledgment after the ${change} changes`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let submissions = 0;
    const host = await authoredExportFixture(page, async command => {
      if (command.payload.actionId === 'prepareExport' && ++submissions === 1) await held;
      return { accepted: true };
    });
    const settings = page.getByRole('region', { name: 'Export settings', exact: true });
    const stage = page.locator('.image-compare-stage');
    const width = settings.getByRole('spinbutton', { name: 'Width', exact: true });
    const send = settings.getByRole('button', { name: 'Review export proposal', exact: true });
    const accepted = settings.getByRole('button', { name: 'Proposal sent', exact: true });
    const values = (width: number, quality = 85) => ({ values: { quality, width, format: 'png', metadata: false } });
    const commands = () => host.commands.filter(command => command.type === 'action.submit').map(({ payload }) => ({
      actionId: payload.actionId, payload: payload.payload, dataRevisions: payload.dataRevisions,
    }));
    try {
      await page.goto('/');
      expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
      await expect(stage).toHaveAttribute('data-ready', 'true');
      await width.fill('1920');
      await send.press('Enter');
      await expect(settings.getByRole('button', { name: 'Sending…', exact: true })).toBeFocused();
      const first = { actionId: 'prepareExport', payload: values(1920), dataRevisions: { 'input-parameters': 1 } };
      await expect.poll(commands).toEqual([first]);

      if (change === 'draft') {
        await width.fill('2080');
      } else if (change === 'parameter source') {
        const input = host.scene.inputs.parameters as ParameterControlsData;
        host.setInput('parameters', { ...input, controls: input.controls.map(control =>
          control.id === 'quality' ? { ...control, value: 90 } : control) });
        await host.publish();
        await expect(settings.getByRole('slider', { name: 'Quality', exact: true })).toHaveValue('90');
      } else {
        const previousStage = await stage.elementHandle();
        const grant = host.snapshot.resources.find(resource => resource.id === 'after-image')!;
        grant.path = 'C:/synthetic-recording/replaced-after-image.png';
        await host.publish();
        await expect.poll(() => stage.evaluate((node, previous) => node !== previous, previousStage)).toBe(true);
        await expect(stage).toHaveAttribute('data-ready', 'true');
      }

      await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/api/commands') && response.request().method() === 'POST' &&
          response.request().postDataJSON().type === 'action.submit'),
        Promise.resolve().then(release),
      ]);
      await expect(send).toBeEnabled();
      await expect(accepted).toHaveCount(0);
      await expect(settings.getByRole('status').filter({ hasText: 'Proposal sent' })).toHaveCount(0);
      await expect(width).toHaveValue(change === 'draft' ? '2080' : '1920');
      expect(commands()).toEqual([first]);
      await send.press('Enter');
      await expect(accepted).toBeFocused();
      await expect(accepted).toBeDisabled();
      expect(commands()).toEqual([first, {
        actionId: 'prepareExport',
        payload: values(change === 'draft' ? 2080 : 1920, change === 'parameter source' ? 90 : 85),
        dataRevisions: { 'input-parameters': change === 'parameter source' ? 2 : 1 },
      }]);
    } finally {
      release();
    }
  });
}

for (const fallback of ['standalone', 'native operation', 'undeclared action'] as const) {
  test(`desktop ${fallback} export parameters keep the ordinary change review`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const host = await authoredExportFixture(page, undefined, snapshot => {
      const artifact = snapshot.artifacts[0];
      if (fallback === 'standalone') {
        artifact.spec = { root: 'parameters', elements: { parameters: artifact.spec!.elements.parameters } };
      } else if (fallback === 'native operation') {
        artifact.actions.prepareExport = { kind: 'operation', operationId: 'synthetic-export-operation' };
      } else {
        delete artifact.actions.prepareExport;
      }
    });
    await page.goto('/');
    expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
    await page.getByRole('spinbutton', { name: 'Width', exact: true }).fill('1920');
    const proposal = page.getByRole('region', { name: 'Changes to apply', exact: true });
    await expect(proposal).toBeVisible();
    await expect(proposal).toContainText('1600');
    await expect(proposal).toContainText('1920');
    await expect(page.locator('[data-export-proposal], .parameter-inline-change')).toHaveCount(0);
    expect(host.commands.filter(command => command.type === 'action.submit')).toHaveLength(0);
  });
}

test('desktop longer export settings keep a full proposal and submit explicit null', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const host = await authoredExportFixture(page, undefined, snapshot => {
    const parameters = snapshot.data.find(value => value.id === 'input-parameters')!.value as ParameterControlsData;
    parameters.controls.push({ id: 'limit', label: 'File size limit', type: 'number', value: null });
  });
  await page.goto('/');
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
  const settings = page.getByRole('region', { name: 'Export settings', exact: true });
  await settings.getByRole('spinbutton', { name: 'Width', exact: true }).fill('1920');
  await expect(settings.getByRole('region', { name: 'Proposed export settings', exact: true })).toContainText('1920');
  await expect(settings.locator('.parameter-inline-change')).toHaveCount(0);
  await settings.getByRole('button', { name: 'Review export proposal', exact: true }).press('Enter');
  await expect(settings.getByRole('button', { name: 'Proposal sent', exact: true })).toBeFocused();
  expect(host.commands.filter(command => command.type === 'action.submit').map(({ payload }) => payload.payload)).toEqual([
    { values: { quality: 85, width: 1920, format: 'png', metadata: false, limit: null } },
  ]);
});

test('desktop export settings keep one field warning and do not submit an invalid value', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const host = await authoredExportFixture(page);
  await page.goto('/');
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
  const settings = page.getByRole('region', { name: 'Export settings', exact: true });
  const width = settings.getByRole('spinbutton', { name: 'Width', exact: true });
  const row = settings.locator('[data-parameter-id="width"]');
  await width.fill('100');
  await expect(row.locator('.parameter-inline-change')).toContainText('Minimum 640');
  const send = settings.getByRole('button', { name: 'Review export proposal', exact: true });
  await send.press('Enter');
  await expect(width).toHaveAttribute('aria-invalid', 'true');
  const warning = settings.getByRole('status').filter({ hasText: 'Width: Minimum 640' });
  await expect(warning).toHaveText('Width: Minimum 640');
  expect(await settings.getByText(/Minimum 640/).filter({ visible: true }).evaluateAll(nodes =>
    nodes.filter(node => getComputedStyle(node).clip === 'auto').length)).toBe(1);
  expect(host.commands.filter(command => command.type === 'action.submit')).toHaveLength(0);
  await row.getByRole('button', { name: 'Reset Width', exact: true }).press('Enter');
  await expect(width).toBeFocused();
  await expect(width).toHaveValue('1600');
});

test('another pointer losing capture cannot end the active comparison drag', async ({ page }) => {
  await fixture(page); await page.goto('/'); await ready(page);
  const stage = page.locator('.image-compare-stage'), slider = page.getByRole('slider', { name: 'Comparison position', exact: true });
  const bounds = await startComparisonDrag(page);
  await stage.dispatchEvent('pointerdown', { pointerId: 77, pointerType: 'touch', isPrimary: true, button: 0, bubbles: true });
  await stage.dispatchEvent('lostpointercapture', { pointerId: 77, pointerType: 'touch', bubbles: true });
  await page.mouse.move(bounds.x + bounds.width * .72, bounds.y + bounds.height * .5); await page.mouse.up();
  await expect(slider).toHaveValue('72');
});
test('comparison follows the pointer immediately and keeps keyboard and saved view state through reload', async ({ page }) => {
  const host = await fixture(page); await page.goto('/'); await ready(page);
  const slider = page.getByRole('slider', { name: 'Comparison position', exact: true }); await slider.focus(); await slider.press('End'); await expect(slider).toHaveValue('100'); await slider.press('Home'); await expect(slider).toHaveValue('0'); await slider.press('ArrowRight'); await expect(slider).toHaveValue('1');
  const stage = page.locator('.image-compare-stage');
  const bounds = await startComparisonDrag(page);
  await page.mouse.move(bounds.x + bounds.width * .72, bounds.y + bounds.height * .5, { steps: 3 }); await page.mouse.up();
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
  const host = await fixture(page);
  await page.goto('/');
  await ready(page);
  const slider = page.getByRole('slider', { name: 'Comparison position', exact: true });
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Before only');
  await expect.poll(() => host.snapshot.userStates[0].values.comparison).toMatchObject({ percent: 100, mode: 'overlay' });
  host.hold();
  host.deny();
  host.snapshot.artifacts[0].spec!.elements.compare.props.afterResourceId = 'replacement';
  host.snapshot.artifacts[0].revision++;
  await host.publish();
  await expect(page.locator('.image-compare').getByRole('status')).toContainText('Loading images');
  await expect(page.locator('.image-compare-stage')).toHaveAttribute('data-ready', 'false');
  await expect(slider).toBeDisabled();
  await expect(slider).toHaveAttribute('aria-valuetext', '50% Before');

  host.release();
  await expect(page.locator('.image-compare').getByRole('status')).toContainText('After image could not be loaded');
  await expect(page.locator('.image-compare img')).toHaveCount(0);
  await expect(slider).toHaveAttribute('aria-valuetext', '50% Before');
  await expect(page.getByRole('button', { name: 'Retry images', exact: true })).toBeVisible();
  host.allow();
  await page.getByRole('button', { name: 'Retry images', exact: true }).click();
  await ready(page);
  await expect(page.getByRole('img', { name: 'After', exact: true })).toHaveAttribute('src', '/api/resources/replacement/content');
  // A replacement grant starts a new pair and must not inherit the old endpoint.
  await expect(slider).toHaveValue('50');
  await slider.press('End');
  await expect(slider).toHaveValue('100');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Before only');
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
  const start = new Date('2026-10-30T12:00:00Z');
  await page.clock.install({time:start});
  await page.emulateMedia({reducedMotion:'no-preference'});await fixture(page);await page.goto('/');await ready(page);
  await page.clock.pauseAt(new Date(start.getTime() + 60_000));
  const stage = page.locator('.image-compare-stage');
  const width = () => stage.evaluate(node => (node as HTMLElement).style.getPropertyValue('--image-compare-width'));
  await page.getByRole('button',{name:'Side by side',exact:true}).click();
  await expect(stage).toHaveAttribute('data-mode', 'split');
  // The first animation frame sets the transfer's start time. Advance into the move.
  await page.clock.runFor(48);
  const inFlight = parseFloat(await width());
  expect(inFlight).toBeGreaterThan(50);
  expect(inFlight).toBeLessThan(100);

  await page.evaluate(value => { document.documentElement.dataset.motion = value; }, policy);
  expect(await width()).toBe('50%');
  await page.evaluate(() => { document.documentElement.dataset.motion = 'system'; });
  expect(await width()).toBe('50%');
  await page.clock.runFor(48);
  expect(await width()).toBe('50%');
  await page.clock.runFor(250);
  expect(await width()).toBe('50%');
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

test('split height follows the shared formula and hides overlay-only controls', async ({ page }) => {
  await page.setViewportSize({ width: 780, height: 900 });
  await fixture(page); await page.goto('/'); await ready(page);
  const stage = page.locator('.image-compare-stage');
  const measured = await stage.evaluate(node => {
    const r = node.getBoundingClientRect();
    return { width: r.width, height: r.height, innerH: window.innerHeight };
  });
  const ratio = 320 / 200; // fixture pair is 320x200 (aspect 1.6)
  const cap = Math.min(540, measured.innerH * 0.7);
  const expected = Math.min(cap, Math.max(0, measured.width / (2 * ratio)));
  await page.getByRole('button', { name: 'Side by side', exact: true }).click();
  await expect.poll(async () => Math.abs((await stage.boundingBox())!.height - expected)).toBeLessThanOrEqual(1);
  const split = await stage.boundingBox();
  expect(Math.abs(split!.height - expected)).toBeLessThanOrEqual(1);
  // split keeps no comparison-position row and no divider in the accessibility tree
  await expect(page.getByRole('slider', { name: 'Comparison position', exact: true })).toHaveCount(0);
  expect(await page.locator('.image-compare-position').count()).toBe(0);
  const divider = page.locator('.image-compare-divider');
  if (await divider.count()) { // hidden from hit-testing and visibility when split
    const st = await divider.evaluate(el => getComputedStyle(el));
    expect(st.visibility === 'hidden' || st.display === 'none' || st.pointerEvents === 'none').toBeTruthy();
  }
  // same img handles, no extra fetch
  expect(await page.locator('.image-compare-images img').count()).toBe(2);
});
