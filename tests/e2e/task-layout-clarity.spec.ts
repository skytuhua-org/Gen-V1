import { expect, test } from '@playwright/test';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';

for (const width of [320, 1440]) test(`task source opens in place and restores its ${width}px trigger`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  const code = Array.from({ length: 72 }, (_, index) => `checkout request #${index} with source evidence`).join('\n');
  const snapshot = taskFixture({ root: 'content', elements: { content: { type: 'Code', props: { code } } } });
  const task = snapshot.artifacts[0];
  task.title = 'Review the checkout release and all attached artifacts';
  snapshot.settings.preferences = { motion: 'off' };
  await serveTaskFixture(page, snapshot);
  await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
  await page.goto('/');
  const card = page.locator('.artifact[data-artifact-inline=true]');
  const header = card.locator('.artifact-header');
  const title = header.locator('.artifact-title strong');
  await expect(title).toHaveText(task.title);
  const narrow = width < 480;
  const trigger = header.getByRole('button', { name: narrow ? 'More task actions' : 'View artifact source' });
  await trigger.focus();
  const titleClipping = await title.evaluate(node => Math.max(node.scrollWidth - node.clientWidth, node.scrollHeight - node.clientHeight));
  const cardHeight = (await card.boundingBox())!.height;
  const scroller = page.locator('.conversation-scroll');
  const scrollTop = await scroller.evaluate(node => node.scrollTop);
  if (narrow) {
    await trigger.press('ArrowDown');
    await expect(page.getByRole('menu', { name: 'More task actions' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'View artifact source' }).press('Enter');
  } else await trigger.press('Enter');
  const source = page.getByRole('dialog', { name: 'Artifact source', exact: true });
  const heading = source.getByRole('heading', { name: 'Artifact source', exact: true });
  await expect(heading).toBeInViewport();
  await expect(heading).toBeFocused();
  await expect(source.getByText('Immutable source · revision 1')).toBeInViewport();
  const raw = source.getByRole('region', { name: 'Immutable artifact source', exact: true });
  expect(await raw.locator('pre').textContent()).toEqual(JSON.stringify(task.spec, null, 2));
  expect(await raw.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(20);
  expect(await raw.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThan(844);
  expect(await source.evaluate(node => node.getAnimations().length)).toBe(0);
  await raw.focus();
  await raw.press('PageDown');
  await expect.poll(() => raw.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await raw.press('Escape');
  await expect(source).toBeHidden();
  await expect(trigger).toBeFocused();
  expect((await card.boundingBox())!.height).toBeCloseTo(cardHeight, 0);
  expect(await scroller.evaluate(node => node.scrollTop)).toBeCloseTo(scrollTop, 0);
  expect(titleClipping).toBeLessThanOrEqual(1);
});

test('narrow save recovery keeps the draft visible and retries its original value', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const snapshot = taskFixture({ root: 'note', elements: { note: { type: 'Input', props: { label: 'Release note', stateKey: 'note' } } } }, {}, { note: 'Saved note' });
  snapshot.settings.preferences = { motion: 'off' };
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
  let unavailable = true;
  await page.route('**/api/commands', route => {
    if (unavailable && route.request().postDataJSON().type === 'state.save') {
      return route.fulfill({ status: 503, json: { error: { code: 'OFFLINE', message: 'The workspace is offline.' } } });
    }
    return route.fallback();
  });
  await page.goto('/');
  const artifact = page.locator('.artifact[data-artifact-inline=true]');
  const note = artifact.getByRole('textbox', { name: 'Release note' });
  await expect(note).toHaveValue('Saved note');
  await note.fill('Keep this release draft');
  const status = artifact.locator('.artifact-save-feedback').getByRole('status');
  await expect(status).toContainText('Draft retained');
  await expect(status).toBeInViewport();
  await expect(note).toBeFocused();
  await page.reload();
  await expect(note).toHaveValue('Keep this release draft');
  await expect(status).toHaveText('Recovered draft · save to sync');
  const retry = artifact.getByRole('button', { name: 'Retry save', exact: true });
  await expect(retry).toBeInViewport();
  unavailable = false;
  await retry.click();
  await expect(status).toHaveText('Saved');
  await expect(retry).toBeHidden();
  await expect(artifact.getByRole('button', { name: 'Saved', exact: true })).toBeFocused();
  expect(host.commands.find(command => command.type === 'state.save')?.payload.values).toEqual({ note: 'Keep this release draft' });
});

test('a collapsed evidence disclosure takes its natural height alongside a longer view', async ({ page }) => {
  const snapshot = taskFixture({ root: 'split', elements: {
    split: { type: 'Split', props: { ratio: .6 }, children: ['records', 'query'] },
    records: { type: 'Code', props: { title: 'Records', code: Array.from({ length: 12 }, (_, i) => 'record ' + i).join('\n') } },
    query: { type: 'Disclosure', props: { title: 'View query', stateKey: 'showQuery', text: 'Query details.' } },
  } });
  await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'View query' });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  const heights = await page.locator('.surface-split').evaluate(node => Array.from(node.children, child => child.getBoundingClientRect().height));
  expect(heights[0]).toBeGreaterThan(160);
  expect(heights[1]).toBeLessThan(70);
  await trigger.click();
  await expect(page.getByText('Query details.')).toBeVisible();
});

for (const policy of ['system', 'reduced', 'off'] as const) {
  test('view changes keep evidence readable and respect ' + policy + ' motion', async ({ page }) => {
    await page.addInitScript(() => {
      const changes: number[][] = [];
      Object.assign(window, { taskViewMotion: changes });
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        if (this.matches('.task-tab-panel') && Array.isArray(frames)) changes.push(frames.map(frame => Number(frame.opacity)));
        return animate.call(this, frames, options);
      };
    });
    const snapshot = taskFixture({ root: 'views', elements: {
      views: { type: 'Tabs', props: { labels: ['Summary', 'Evidence'], stateKey: 'view' }, children: ['summary', 'evidence'] },
      summary: { type: 'Input', props: { label: 'Summary draft', stateKey: 'draft' } },
      evidence: { type: 'Text', props: { text: 'The source carries two supplied records.' } },
    } }, {}, { view: 'Summary', draft: 'Keep this edit' });
    snapshot.settings.preferences = { motion: policy };
    await serveTaskFixture(page, snapshot);
    await page.goto('/');
    const summary = page.getByRole('tab', { name: 'Summary' });
    const evidence = page.getByRole('tab', { name: 'Evidence' });
    await expect(summary).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Summary' })).toBeVisible();
    expect(await page.getByRole('tabpanel', { name: 'Summary' }).evaluate(node => node.getAnimations().length)).toBe(0);
    const frames = () => page.evaluate(() => (window as unknown as {taskViewMotion:number[][]}).taskViewMotion);
    expect(await frames()).toEqual([]);
    await summary.focus();
    await summary.press('ArrowRight');
    await expect(evidence).toBeFocused();
    await expect(page.getByRole('tabpanel', { name: 'Evidence' })).toContainText('The source carries two supplied records.');
    expect(await frames()).toEqual(policy === 'system' ? [[.84, 1]] : []);
    await evidence.press('ArrowLeft');
    await expect(page.getByRole('textbox', { name: 'Summary draft' })).toHaveValue('Keep this edit');
  });
}

test('publication keeps real card evidence in place and readable in every entrance frame', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { artifactEntrance: [] });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (this.matches('.artifact-body') && Array.isArray(frames)) Object.assign(window, { artifactEntrance: frames });
      return animate.call(this, frames, options);
    };
  });
  const snapshot = taskFixture({ root: 'note', elements: { note: { type: 'Text', props: { text: 'Supplied checkout evidence.' } } } });
  const artifacts = snapshot.artifacts;
  snapshot.artifacts = [];
  const host = await serveTaskFixture(page, snapshot);
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeEnabled();
  snapshot.artifacts = artifacts;
  await host.publish();
  await expect(page.getByText('Supplied checkout evidence.')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { artifactEntrance: Keyframe[] }).artifactEntrance))
    .toEqual([{ opacity: .86 }, { opacity: 1 }]);
});
