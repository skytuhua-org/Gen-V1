import { test, expect, type Page } from '@playwright/test';
import { migrationTableSpec, serveTaskFixture, taskFixture } from './task-interface-fixture';

const flushFrames = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const scrollSettled = (locator: ReturnType<Page['locator']>) => locator.evaluate(node => new Promise<void>(resolve => {
  let last = node.scrollTop, still = 0, frames = 0;
  const tick = () => { const delta = Math.abs(node.scrollTop - last); last = node.scrollTop; still = delta < .5 ? still + 1 : 0; if (++frames > 240 || still >= 10) resolve(); else requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}));

function followingFixture() {
  const snapshot=taskFixture(migrationTableSpec, { rows: Array.from({ length: 60 }, (_, index) => ({ id: String(index + 1), name: `Person ${index + 1}`, workspace_id: null })), projects: [], changes: { rows: [] } });
  snapshot.artifacts[0].placement='expanded';
  return snapshot;
}

test('cloned accepted table snapshots do not restart an ongoing follow movement', async ({ page }) => {
  const host = await serveTaskFixture(page, followingFixture()); await page.goto('/'); const grid = page.getByLabel('Source records', { exact: true }); await expect(grid).toBeVisible();
  await grid.evaluate(node => {
    const original = node.scrollTo.bind(node); Object.assign(window, { tableScrollRequests: 0 });
    node.scrollTo = ((...args: Parameters<HTMLElement['scrollTo']>) => { (window as unknown as {tableScrollRequests:number}).tableScrollRequests++; return original(...args); }) as HTMLElement['scrollTo'];
  });
  host.setInput('changes', { revision: 1, activeRowId: '55', rows: [] }); await host.publish();
  await expect.poll(() => grid.evaluate(node => node.scrollTop)).toBeGreaterThan(20);
  const before = await page.evaluate(() => (window as unknown as {tableScrollRequests:number}).tableScrollRequests);
  host.snapshot.data = structuredClone(host.snapshot.data); await host.publish(); await flushFrames(page);
  const after = await page.evaluate(() => (window as unknown as {tableScrollRequests:number}).tableScrollRequests);
  expect(after).toBe(before);
});

test('interacting with a table cell takes over and freezes automatic following immediately', async ({ page }) => {
  const host = await serveTaskFixture(page, followingFixture()); await page.goto('/'); const grid = page.getByLabel('Source records', { exact: true }); await expect(grid).toBeVisible();
  host.setInput('changes', { revision: 1, activeRowId: '55', rows: [] }); await host.publish();
  await expect.poll(() => grid.evaluate(node => node.scrollTop)).toBeGreaterThan(20);
  await grid.evaluate(node => node.querySelector('td')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', button: 0 })));
  await expect(grid).toHaveAttribute('data-following', 'false');
  const stopped = await grid.evaluate(node => node.scrollTop); await scrollSettled(grid);
  expect(Math.abs(await grid.evaluate(node => node.scrollTop) - stopped)).toBeLessThan(2);
  host.setInput('changes', { revision: 2, activeRowId: '60', rows: [] }); await host.publish(); await flushFrames(page);
  expect(Math.abs(await grid.evaluate(node => node.scrollTop) - stopped)).toBeLessThan(2);
});

test('a newer row target replaces scrolling direction without a viewport overshoot', async ({ page }) => {
  const host = await serveTaskFixture(page, followingFixture()); await page.goto('/'); const grid = page.getByLabel('Source records', { exact: true }); await expect(grid).toBeVisible();
  host.setInput('changes', { revision: 1, activeRowId: '55', rows: [] }); await host.publish(); await expect.poll(() => grid.evaluate(node => node.scrollTop)).toBeGreaterThan(100);
  await grid.evaluate(node => Object.assign(window, { rowRetargetObservation: new Promise(resolve => {
    const observer = new MutationObserver(() => {
      if (!node.querySelector('[data-row-id="1"][data-active="true"]')) return; observer.disconnect();
      const baseline = node.scrollTop, values: number[] = [], started = performance.now();
      const sample = () => { values.push(node.scrollTop); if (performance.now() - started < 500) requestAnimationFrame(sample); else resolve({ baseline, values }); }; requestAnimationFrame(sample);
    }); observer.observe(node, { attributes: true, subtree: true, attributeFilter: ['data-active'] });
  }) }));
  host.setInput('changes', { revision: 2, activeRowId: '1', rows: [] }); await host.publish();
  const observation = await page.evaluate(() => (window as unknown as {rowRetargetObservation:Promise<{baseline:number;values:number[]}>}).rowRetargetObservation);
  expect(Math.max(...observation.values)).toBeLessThanOrEqual(observation.baseline + 1); expect(observation.values.at(-1)).toBeLessThan(2);
});
