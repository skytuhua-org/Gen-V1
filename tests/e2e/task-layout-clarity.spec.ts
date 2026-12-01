import { expect, test } from '@playwright/test';
import { migrationSpec } from '../../scripts/review-fixtures';
import { taskDesignScenes } from '../../scripts/task-design-scenes';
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

test('existing changed-record splits give the table and SQL source the full width', async ({ page }) => {
  const columns = [{ key: 'id', label: 'Id' }, { key: 'name', label: 'Name' }, { key: 'workspace', label: 'Workspace' }];
  const snapshot = taskFixture({ root: 'legacySplit', elements: {
    legacySplit: { type: 'Split', props: { ratio: .61 }, children: ['records', 'source'] },
    records: { type: 'Tabs', props: { labels: ['Users', 'Projects'], stateKey: 'table' }, children: ['users', 'projects'] },
    users: { type: 'Table', props: { rowsBinding: 'users', changesBinding: 'userChanges', rowKey: 'id', columns } },
    projects: { type: 'Table', props: { rowsBinding: 'projects', changesBinding: 'projectChanges', rowKey: 'id', columns } },
    source: { type: 'Disclosure', props: { title: 'Migration SQL', stateKey: 'showQuery' }, children: ['query'] },
    query: { type: 'Code', props: { language: 'sql', code: 'UPDATE users SET workspace_id = :workspace;' } },
  } }, {
    users: [{ id: 'ada', name: 'Ada', workspace: 'studio' }],
    userChanges: { revision: 2, rows: [{ id: 'ada', cells: [{ key: 'workspace', status: 'updated', before: 'personal' }] }] },
    projects: [{ id: 'release', name: 'Release', workspace: 'studio' }],
    projectChanges: { revision: 1, rows: [] },
  }, { table: 'Users' });
  await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const split = page.locator('.surface-split');
  const table = split.getByRole('table');
  const changedCell = table.locator('td[data-column-key="workspace"]');
  const query = split.getByRole('button', { name: 'Migration SQL', exact: true });
  await expect(changedCell).toContainText('studio');
  await expect(query).toHaveAttribute('aria-expanded', 'false');
  const bounds = () => split.evaluate(element => {
    const parent = element.getBoundingClientRect();
    const records = element.children[0].getBoundingClientRect();
    const source = element.children[1].getBoundingClientRect();
    return {
      unusedWidth: parent.width - records.width,
      sourceUnusedWidth: parent.width - source.width,
      gap: source.top - records.bottom,
    };
  });
  const closed = await bounds();
  expect(closed.unusedWidth).toBeLessThanOrEqual(1);
  expect(closed.sourceUnusedWidth).toBeLessThanOrEqual(1);
  expect(closed.gap).toBeGreaterThanOrEqual(0);
  expect(closed.gap).toBeLessThanOrEqual(12);
  const mountedTable = await table.elementHandle();
  await query.click();
  await expect(query).toHaveAttribute('aria-expanded', 'true');
  await expect(split.locator('code')).toContainText('UPDATE users SET workspace_id');
  expect(await bounds()).toEqual(closed);
  expect(await table.evaluate((node, initial) => node === initial, mountedTable)).toBe(true);
  await expect(split.getByRole('tab', { name: 'Users' })).toHaveAttribute('aria-selected', 'true');
  await query.click();
  await expect(query).toHaveAttribute('aria-expanded', 'false');
  expect(await bounds()).toEqual(closed);
  await expect(changedCell).toContainText('studio');
  const tableGutter = () => table.evaluate(node => node.parentElement!.clientWidth - node.getBoundingClientRect().width);
  await expect.poll(tableGutter).toBeLessThanOrEqual(15);
  await page.setViewportSize({ width: 900, height: 1000 });
  await expect.poll(tableGutter).toBeGreaterThanOrEqual(10);
  await expect.poll(tableGutter).toBeLessThanOrEqual(15);
  const resizer = table.getByRole('separator', { name: 'Resize Workspace column' });
  await resizer.press('Home');
  const manualWidth = await resizer.getAttribute('aria-valuemin');
  await expect(resizer).toHaveAttribute('aria-valuenow', manualWidth!);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect.poll(tableGutter).toBeGreaterThan(15);
  await expect(resizer).toHaveAttribute('aria-valuenow', manualWidth!);
});

test('saved migration shows every record tab and changed value on a phone before the diagram', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const spec = migrationSpec();
  spec.elements.root.children = ['outcome', 'schema', 'previousLayout'];
  spec.elements.previousLayout = { type: 'Split', props: { ratio: .61 }, children: ['tables', 'sqlDetails'] };
  const snapshot = taskFixture(spec, {
    migrationSummary: '**2 workspace records** · **6 assignments to review**',
    migrationTabs: { detail: 'Inspect the proposed assignments', status: 'neutral', items: ['workspaces', 'users', 'projects', 'messages'].map(label => ({ label, status: 'neutral' })) },
    migrationSchema: { nodes: [{ id: 'users', label: 'users.workspace_id', kind: 'endpoint', column: 0, lane: 0 }, { id: 'workspaces', label: 'workspaces.id', kind: 'endpoint', column: 2, lane: 0 }], edges: [{ from: 'users', to: 'workspaces', label: 'workspace_id → id' }] },
    migrationSql: 'UPDATE users SET workspace_id = :workspace;',
    users: [{ id: 'users-1', name: 'Ada', workspace: 'workspaces-2' }, { id: 'users-2', name: 'Lin', workspace: null }],
    usersChanges: { revision: 2, rows: [{ id: 'users-1', cells: [{ key: 'workspace', status: 'updated', before: 'workspaces-1' }] }] },
  }, { table: 'users' });
  await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const tabs = page.locator('.artifact').getByRole('tablist', { name: 'Views' });
  await expect(tabs.getByRole('tab')).toHaveCount(4);
  await expect.poll(() => tabs.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const rows = page.getByRole('table').locator('tbody');
  await expect(rows).toContainText('Lin');
  await page.locator('.conversation-scroll:visible').first().evaluate(node => { node.scrollTop = 0; });
  const chart = page.getByRole('figure', { name: 'Workspace links' });
  const composer = page.locator('.composer-dock');
  const rowBox = (await rows.boundingBox())!;
  expect(rowBox.y + rowBox.height).toBeLessThan((await chart.boundingBox())!.y);
  expect(rowBox.y + rowBox.height).toBeLessThan((await composer.boundingBox())!.y);
  const value = rows.locator('td[data-column-key="workspace"] .task-table-value').first();
  await expect(value).toHaveText('workspaces-2');
  expect(await value.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const bounds = range.getBoundingClientRect(), cell = node.closest('td')!.getBoundingClientRect();
    return bounds.right <= cell.right + 1 && bounds.bottom <= cell.bottom + 1;
  })).toBe(true);
});

test('saved migration SQL opens after the linked graph without moving the assignments', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const { spec, inputs } = taskDesignScenes().find(scene => scene.id === 'migration')!;
  spec.elements.root.children = ['outcome', 'schema', 'recordsAndSql', 'summary'];
  spec.elements.recordsAndSql = { type: 'Split', props: { ratio: .61 }, children: ['tables', 'sqlDetails'] };
  const snapshot = taskFixture(spec, inputs, { table: 'users' });
  snapshot.settings.preferences = { motion: 'system' };
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
  await page.goto('/');
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);

  const chart = page.getByRole('figure', { name: 'Workspace links' });
  const endpoint = chart.getByRole('button', { name: 'projects.workspace_id', exact: true });
  await endpoint.press('Enter');
  await expect(endpoint).toBeFocused();
  const rows = page.getByRole('tabpanel', { name: 'projects' }).getByRole('table');
  await expect(rows).toContainText('Design system');
  const mountedRows = await rows.elementHandle();
  await page.evaluate(() => document.fonts.ready);

  const sql = page.getByRole('button', { name: 'Inspect SQL', exact: true });
  await expect(sql).toHaveAttribute('aria-expanded', 'false');
  const initial = await chart.evaluate(node => node.getBoundingClientRect().top);
  const displacement = () => chart.evaluate(async (node, top) => {
    let maximum = 0;
    const end = performance.now() + 400;
    do {
      maximum = Math.max(maximum, Math.abs(node.getBoundingClientRect().top - top));
      await new Promise(requestAnimationFrame);
    } while (performance.now() < end);
    return maximum;
  }, initial);
  await sql.press('Enter');
  await expect(sql).toBeFocused();
  await expect(sql).toHaveAttribute('aria-expanded', 'true');
  expect(await displacement()).toBeLessThanOrEqual(1);
  const code = page.locator('.disclosure-node code');
  await expect(code).toBeVisible();
  await expect(code).toContainText('UPDATE users SET workspace_id');
  const graphBeforeSql = await sql.evaluate((node, graph) => Boolean(node.compareDocumentPosition(graph!) & Node.DOCUMENT_POSITION_PRECEDING), await chart.elementHandle());
  expect(graphBeforeSql).toBe(true);
  await expect(page.getByRole('tab', { name: 'projects', exact: true })).toHaveAttribute('aria-selected', 'true');
  expect(await rows.evaluate((node, original) => node === original, mountedRows)).toBe(true);

  await sql.press('Enter');
  await expect(sql).toBeFocused();
  await expect(sql).toHaveAttribute('aria-expanded', 'false');
  expect(await displacement()).toBeLessThanOrEqual(1);
  await expect(rows).toContainText('Design system');
  expect(host.commands.some(command => command.type === 'action.submit')).toBe(false);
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
