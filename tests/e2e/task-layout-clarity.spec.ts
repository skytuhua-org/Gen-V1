import { expect, test } from '@playwright/test';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';

test('a narrow task keeps its title readable and reveals secondary actions on demand', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const snapshot = taskFixture({ root: 'note', elements: { note: { type: 'Text', props: { text: 'Evidence for this task.' } } } });
  snapshot.artifacts[0].title = 'Review the checkout release';
  await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const header = page.locator('.artifact-header');
  const title = header.locator('.artifact-title strong');
  await expect(title).toHaveText('Review the checkout release');
  expect(await title.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const actions = header.getByRole('button', { name: 'More task actions' });
  await actions.focus();
  await actions.press('Enter');
  await expect(page.getByRole('menu', { name: 'More task actions' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'View artifact source' }).press('Enter');
  await expect(page.getByText('Immutable source · revision 1')).toBeVisible();
  await expect(actions).toBeFocused();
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
