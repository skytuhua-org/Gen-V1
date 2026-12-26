import { test, expect, type Page } from '@playwright/test';
import { branchGraphData, branchGraphSpec, migrationTableSpec, serveTaskFixture, taskFixture } from './task-interface-fixture';

const flushFrames = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

test('accepted cell values reveal with the change highlight and sweep follows declared rows without replay', async ({ page }) => {
  const initial = taskFixture(migrationTableSpec, { rows: [{ id: 'one', name: 'Ada', workspace_id: null }, { id: 'two', name: 'Lin', workspace_id: null }], projects: [], changes: { rows: [] } });
  const fixture = await serveTaskFixture(page, initial); await page.goto('/');
  await expect(page.locator('tr[data-row-id=one] td[data-column-key=workspace_id]')).toHaveText('NULL');
  fixture.setInput('rows', [{ id: 'one', name: 'Ada', workspace_id: 'studio' }, { id: 'two', name: 'Lin', workspace_id: null }]);
  fixture.setInput('changes', { revision: 1, activeRowId: 'one', rows: [{ id: 'one', cells: [{ key: 'workspace_id', status: 'updated', before: null }] }] }); await fixture.publish();
  const cell = page.locator('tr[data-row-id=one] td[data-column-key=workspace_id]'); await expect(cell).toContainText('studio');
  await expect.poll(() => cell.evaluate(node => node.querySelector('.task-table-value')?.getAnimations().length ?? 0)).toBeGreaterThan(0);
  const sweep = page.getByLabel('Source records', { exact: true }).locator('.task-table-sweep');
  await expect(sweep).toBeVisible();
  const firstTop = await sweep.evaluate(node => node.getBoundingClientRect().top);
  fixture.setInput('changes', { revision: 2, activeRowId: 'two', rows: [{ id: 'one', cells: [{ key: 'workspace_id', status: 'updated', before: null }] }] }); await fixture.publish();
  await expect.poll(() => sweep.evaluate(node => node.getBoundingClientRect().top)).toBeGreaterThan(firstTop + 20);
  await expect.poll(() => cell.evaluate(node => node.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running' ).length)).toBe(0); await fixture.publish();
  await flushFrames(page);
  expect(await cell.evaluate(node => node.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length)).toBe(0);
});

test('removing a column keeps the remaining header mounted', async ({ page }) => {
  const spec = { root: 'table', elements: { table: { type: 'Table', props: { rowsBinding: 'rows', columns: [{ key: 'workspace', label: 'Workspace' }, { key: 'name', label: 'Name' }], rowKey: 'id' } } } };
  const fixture = await serveTaskFixture(page, taskFixture(spec, { rows: [{ id: 'one', name: 'Ada', workspace: 'studio' }] })); await page.goto('/');
  const header = page.getByRole('columnheader', { name: 'Name' }); const identity = await header.elementHandle();
  fixture.snapshot.artifacts[0].spec!.elements.table.props.columns = [{ key: 'name', label: 'Name' }]; fixture.snapshot.artifacts[0].revision++; await fixture.publish();
  await expect(page.getByRole('columnheader', { name: 'Workspace' })).toHaveCount(0);
  expect(await header.evaluate((node, old) => node === old, identity)).toBe(true);
});

test('context popover keeps header, limits and footer bands and compacting never predicts token totals', async ({ page }) => {
  const initial = taskFixture(branchGraphSpec('vertical'), { graph: branchGraphData });
  initial.usage['task-thread'] = { contextTokens: 600000, contextWindow: 1000000, inputTokens: 1000, outputTokens: 500, cost: null, sessionPercent: 68, weeklyPercent: 24, activity: 'idle', contextBreakdown: [{ label: 'System', tokens: 20000 }, { label: 'Messages', tokens: 580000 }] };
  const fixture = await serveTaskFixture(page, initial); await page.goto('/');
  await page.evaluate(() => {
    const starts: number[] = [];
    Object.assign(window, { contextShellAnimationStarts: starts });
    document.addEventListener('animationstart', event => {
      if (event.animationName === 'context-shell-enter') starts.push(event.timeStamp);
    }, true);
  });
  await page.locator('.context-button').click();
  const dialog = page.getByRole('dialog', { name: 'Context usage' });
  const identity = await dialog.elementHandle();
  const bands = await dialog.evaluate(node => Array.from(node.querySelectorAll(':scope > header,:scope > .context-limits,:scope > footer')).map(band => band.tagName.toLowerCase()));
  expect(bands).toEqual(['header', 'dl', 'footer']);
  expect(await dialog.evaluate(node => [getComputedStyle(node).animationName, getComputedStyle(node).animationDuration])).toEqual(['context-shell-enter', '0.18s']);
  const starts = () => dialog.evaluate(() => (window as unknown as { contextShellAnimationStarts: number[] }).contextShellAnimationStarts.length);
  await expect.poll(starts).toBe(1);
  await fixture.publish();
  await flushFrames(page);
  // A finished entrance may drop out of getAnimations(), but a snapshot must never restart it.
  expect(await starts()).toBe(1);
  expect(await dialog.evaluate((node, old) => node === old, identity)).toBe(true);
  fixture.snapshot.usage['task-thread'].activity = 'compacting'; await fixture.publish();
  await expect(dialog.getByRole('status')).toHaveText('Compacting'); await expect(dialog.locator('header')).toContainText('60%');
  await flushFrames(page); await expect(dialog.locator('header')).toContainText('60%');
  await flushFrames(page); await expect(dialog.locator('header')).toContainText('60%');
});
test('a token decrease without a host receipt never claims freed tokens and keeps controls responsive', async ({ page }) => {
  const initial=taskFixture(branchGraphSpec('vertical'),{graph:branchGraphData});
  initial.usage['task-thread']={contextTokens:600000,contextWindow:1000000,inputTokens:1000,outputTokens:500,cost:null,sessionPercent:null,weeklyPercent:null,activity:'idle'};
  const fixture=await serveTaskFixture(page,initial);await page.goto('/');await page.locator('.context-button').click();
  const dialog=page.getByRole('dialog',{name:'Context usage'});await dialog.getByRole('button',{name:'Compact now',exact:true}).click();
  initial.usage['task-thread']={...initial.usage['task-thread'],contextTokens:80000};await fixture.publish();
  await flushFrames(page);await expect(dialog.getByRole('status')).not.toContainText('Freed');
  await expect(dialog.getByRole('button',{name:'Compact now',exact:true})).toBeEnabled();
  await expect(dialog.getByRole('status')).toContainText('Result not reported',{timeout:2500});
  await expect(dialog.getByRole('status')).not.toContainText('Freed');
});
