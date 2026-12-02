import { expect, test } from '@playwright/test';
import { migrationSpec } from '../../scripts/review-fixtures';
import { taskDesignScenes } from '../../scripts/task-design-scenes';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';

for (const width of [320, 1440, 1920]) test(`task source opens in place and restores its ${width}px trigger`, async ({ page }) => {
  const height = width === 1920 ? 1080 : 844;
  await page.setViewportSize({ width, height });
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
  const source = card.getByRole('region', { name: `Immutable source for ${task.title}, revision 1`, exact: true });
  await expect(source.getByText('Immutable source · revision 1')).toBeInViewport();
  if (!narrow) await header.getByRole('button', { name: 'Hide artifact source' }).press('Tab');
  await expect(source.getByRole('button', { name: 'Close source', exact: true })).toBeFocused();
  const raw = source.getByLabel('Artifact source text', { exact: true });
  expect(await raw.textContent()).toEqual(JSON.stringify(task.spec, null, 2));
  expect(await raw.evaluate(node => node.scrollWidth - node.clientWidth)).toBeGreaterThan(20);
  expect(await raw.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThan(height);
  expect(await source.evaluate(node => node.getAnimations().length)).toBe(0);
  await raw.focus();
  await raw.press('ArrowRight');
  await expect.poll(() => raw.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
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
  const evidence = page.getByRole('button', { name: 'Migration evidence', exact: true });
  await evidence.press('Enter');
  await expect(evidence).toBeFocused();
  await expect(page.locator('figure.migration-counts').getByRole('heading', { name: 'Rows by table', exact: true })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Reviewed records', exact: true })).toHaveAttribute('max', '8');
  await expect(page.getByText('0 / 8', { exact: true })).toBeVisible();
  await expect(page.getByText('Supplied records', { exact: true })).toHaveCount(0);
  expect(await rows.evaluate((node, original) => node === original, mountedRows)).toBe(true);
  expect(host.commands.some(command => command.type === 'action.submit')).toBe(false);
});


test.describe('native desktop migration evidence', () => {
  test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

  test('desktop migration shows the source total once when it matches the reviewed denominator', async ({ page }, testInfo) => {
    const { spec, inputs } = taskDesignScenes().find(scene => scene.id === 'migration')!;
    const snapshot = taskFixture(spec, inputs, { table: 'messages' });
    snapshot.settings.preferences = { motion: 'off' };
    const host = await serveTaskFixture(page, snapshot);
    await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
    await page.goto('/');
    expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);

    const evidence = page.getByRole('button', { name: 'Migration evidence', exact: true });
    const panel = page.locator('.migration-evidence .disclosure-branch-region');
    const tab = page.getByRole('tab', { name: 'messages', exact: true });
    const rows = page.getByRole('tabpanel', { name: 'messages' }).getByRole('table');
    await page.evaluate(() => document.fonts.ready);
    await expect(panel).toHaveAttribute('data-motion-phase', 'closed');
    expect(await panel.evaluate(node => node.getBoundingClientRect().height)).toBe(0);
    await evidence.evaluate(button => {
      button.addEventListener('keydown', () => requestAnimationFrame(() => {
        const branch = button.closest('.disclosure-node')?.querySelector<HTMLElement>('.disclosure-branch-region');
        if (branch?.dataset.motionPhase) button.dataset.firstFramePhase = branch.dataset.motionPhase;
      }), { once: true });
    });
    await evidence.press('Enter');
    await expect(evidence).toBeFocused();
    await expect(evidence).toHaveAttribute('aria-expanded', 'true');
    await expect(evidence).toHaveAttribute('data-first-frame-phase', 'open');
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    const progress = page.getByRole('progressbar', { name: 'Reviewed records', exact: true });
    await expect(progress).toHaveAttribute('value', '0');
    await expect(progress).toHaveAttribute('max', '8');
    await expect(page.getByText('0 / 8', { exact: true })).toBeVisible();
    const supplied = page.getByText('Supplied records', { exact: true });
    await expect(supplied).toHaveCount(0);
    const evidenceHeight = async () => {
      await expect(panel).toHaveAttribute('data-motion-phase', 'open');
      return panel.evaluate(node => node.getBoundingClientRect().height);
    };
    const compactHeight = await evidenceHeight();
    const progressNode = await progress.elementHandle();
    const rowsNode = await rows.elementHandle();
    const total = panel.locator('.surface-metric strong');
    const publish = async (count: unknown, reviewed: unknown) => {
      host.setInput('count', count);
      host.setInput('progress', reviewed);
      await host.publish();
    };

    await publish(10, 0);
    await expect(total).toHaveText('10');
    await expect(progress).toHaveAttribute('value', '0');
    await expect(progress).toHaveAttribute('max', '8');
    await expect.poll(async () => Math.round(await evidenceHeight() - compactHeight)).toBe(27);
    const independentHeight = await evidenceHeight();
    await testInfo.attach('migration-total-height', {
      body: JSON.stringify({ compactHeight, independentHeight }), contentType: 'application/json',
    });
    await publish(null, 1);
    await expect(total).toHaveText('—');
    await expect(progress).toHaveAttribute('value', '1');
    await publish('8', 2);
    await expect(total).toHaveText('8');
    await expect(progress).toHaveAttribute('value', '2');
    await publish(8, null);
    await expect(total).toHaveText('8');
    await expect(progress).not.toHaveAttribute('value');
    for (const provisional of ['3', 1.5, 9]) {
      await publish(8, provisional);
      await expect(progress).toHaveAttribute('value', String(provisional));
      await expect(total).toBeVisible();
    }
    await publish(8, 4);
    await expect(progress).toHaveAttribute('value', '4');
    await expect(supplied).toHaveCount(0);
    await expect.poll(evidenceHeight).toBe(compactHeight);
    expect(await progress.evaluate((node, mounted) => node === mounted, progressNode)).toBe(true);
    expect(await rows.evaluate((node, mounted) => node === mounted, rowsNode)).toBe(true);
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(evidence).toBeFocused();
    await evidence.press('Enter');
    await expect(evidence).toBeFocused();
    await expect(panel).toHaveAttribute('data-motion-phase', 'closed');
    expect(await panel.evaluate(node => node.getBoundingClientRect().height)).toBe(0);
    expect(host.commands.some(command => command.type === 'action.submit')).toBe(false);
  });

  test('desktop migration keeps accepted rows visible while inspecting the evidence and SQL', async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.addInitScript(() => {
      document.addEventListener('keydown', event => {
        const button = event.target;
        if (event.key !== 'Enter' || !(button instanceof HTMLButtonElement) ||
            !['Migration evidence', 'Inspect SQL'].includes(button.textContent?.trim() ?? '') ||
            button.getAttribute('aria-expanded') !== 'false') return;
        const branch = button.closest('.disclosure-node')?.querySelector('.disclosure-branch-region');
        if (!branch) return;
        const root = document.documentElement;
        delete root.dataset.migrationOpening;
        const deadline = performance.now() + 3000;
        const heights = [branch.getBoundingClientRect().height];
        const sample = () => {
          const height = branch.getBoundingClientRect().height;
          heights.push(height);
          if ((height > 0 && branch.getAttribute('data-motion-phase') === 'open') || performance.now() > deadline) {
            root.dataset.migrationOpening = JSON.stringify(heights);
          } else requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }, { capture: true });
    });

    const scene = taskDesignScenes().find(scene => scene.id === 'migration')!;
    const snapshot = taskFixture(scene.spec, scene.inputs, { table: 'messages' });
    snapshot.artifacts[0].title = scene.title;
    snapshot.messages[0].role = 'user';
    snapshot.messages[0].content = scene.request;
    snapshot.threads[0].title = scene.threadTitle ?? 'Ownership migration';
    snapshot.threads[0].projectName = 'Task-specific interface review';
    snapshot.settings.theme = 'dark';
    snapshot.settings.preferences = { motion: 'system' };
    const host = await serveTaskFixture(page, snapshot);
    const names = ['workspaces', 'users', 'projects', 'messages'];
    const workspaceIds = (scene.inputs.workspaces as { id: string }[]).map(row => row.id);
    for (const [index, name] of names.entries()) {
      const original = scene.inputs[name] as { id: string; name: string }[];
      host.setInput(name, index === 0 ? original : original.map((row, rowIndex) => ({ ...row, workspace: workspaceIds[rowIndex] })));
      host.setInput(name + 'Changes', {
        revision: index + 1, activeRowId: original[0].id,
        rows: original.map(row => ({
          id: row.id, status: index === 0 ? 'added' : 'updated',
          cells: [index === 0 ? { key: 'name', status: 'added' } : { key: 'workspace', status: 'updated', before: null }],
        })),
      });
    }
    const schema = structuredClone(scene.inputs.migrationSchema) as { nodes: { id: string; status?: string }[] };
    for (const node of schema.nodes) node.status = 'success';
    host.setInput('migrationSchema', schema);
    host.setInput('result', { status: 'success', label: 'Workspace links reviewed' });
    host.setInput('progress', 8);
    host.setInput('migrationTabs', {
      detail: 'All supplied assignments reviewed', status: 'success',
      items: names.map(label => ({ label, status: 'success' })),
    });
    host.setInput('migrationSummary', '**2 workspace records** · **6 of 6 assignments reviewed**');

    await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
    await page.goto('/');
    await expect(page.getByRole('alert').filter({ hasText: /plugin/i })).toHaveCount(0);
    expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
    const artifact = page.getByRole('region', { name: 'Add workspace ownership', exact: true });
    const tabs = artifact.getByRole('tablist');
    const graph = artifact.getByRole('figure', { name: 'Workspace links' });
    const source = artifact.getByRole('button', { name: 'Migration evidence', exact: true });
    const sql = artifact.getByRole('button', { name: 'Inspect SQL', exact: true });
    const endpoint = graph.getByRole('button', { name: 'users.workspace_id', exact: true });
    const users = artifact.getByRole('tab', { name: 'users', exact: true });
    const first = artifact.getByRole('tabpanel', { name: 'users' }).locator('tr[data-row-id="users-1"]');
    const position = () => artifact.evaluate(node => ({
      y: node.getBoundingClientRect().top,
      headerBottom: node.querySelector('.artifact-header')!.getBoundingClientRect().bottom,
      tabs: node.querySelector('[role=tablist]')!.getBoundingClientRect().top,
      graph: node.querySelector('.task-graph')!.getBoundingClientRect().top,
      height: node.getBoundingClientRect().height,
      scroll: node.closest('.conversation-scroll')?.scrollTop,
    }));
    const html = page.locator('html');
    const openedHeights = async () => {
      await expect(html).toHaveAttribute('data-migration-opening', /\[/);
      const heights = JSON.parse((await html.getAttribute('data-migration-opening'))!) as number[];
      expect(heights[0]).toBe(0);
      expect(heights.at(-1)).toBeGreaterThan(0);
      return heights;
    };

    await expect(tabs).toBeInViewport({ ratio: 1 });
    await expect(graph).toBeInViewport({ ratio: 1 });
    const initial = await position();
    await source.press('Enter');
    await expect(source).toBeFocused();
    await expect(source).toHaveAttribute('aria-expanded', 'true');
    let heights = await openedHeights();
    const evidenceHeight = heights.at(-1);
    expect(heights.some(height => height > 0 && height < heights.at(-1)!)).toBe(true);
    await endpoint.click();
    await expect(endpoint).toHaveAttribute('aria-pressed', 'true');
    await expect(users).toHaveAttribute('aria-selected', 'true');
    await expect(first).toContainText('workspaces-1');
    const mounted = await first.elementHandle();
    await sql.press('Enter');
    await expect(sql).toBeFocused();
    await expect(sql).toHaveAttribute('aria-expanded', 'true');
    heights = await openedHeights();
    expect(heights.some(height => height > 0 && height < heights.at(-1)!)).toBe(true);
    const sqlSource = artifact.locator('.disclosure-node pre code');
    await expect.poll(() => sqlSource.textContent()).toBe(String(scene.inputs.migrationSql));
    const inspecting = await position();
    await testInfo.attach('migration-layout', {
      body: JSON.stringify({ initial, inspecting, evidenceHeight, sqlHeight: heights.at(-1) }),
      contentType: 'application/json',
    });
    expect(inspecting.tabs, 'record tabs clear the sticky title during evidence and SQL inspection').toBeGreaterThanOrEqual(inspecting.headerBottom);
    await expect(tabs, 'record tabs stay in view while the selected relationship and exact SQL are open').toBeInViewport({ ratio: 1 });
    await expect(first).toBeInViewport({ ratio: .99 });
    const assignedWorkspace = first.locator('td[data-column-key="workspace"] .task-table-value');
    await expect(assignedWorkspace).toBeInViewport({ ratio: 1 });
    const mapping = graph.getByRole('group', { name: 'Selected mapping', exact: true });
    await expect(mapping).toBeInViewport({ ratio: 1 });
    await expect(mapping).toContainText('users.workspace_id');
    await expect(mapping).toContainText('workspaces.id');
    await expect(graph.locator('.task-map-annotations')).toContainText('Columns: id, name');
    await expect(graph.locator('.task-map-annotations').getByText('workspace_id → id', { exact: true })).toBeHidden();
    for (const landmark of ['tabs', 'graph'] as const) {
      const relativeDrift = (inspecting[landmark] - inspecting.y) - (initial[landmark] - initial.y);
      expect(Math.abs(relativeDrift)).toBeLessThanOrEqual(1);
    }

    const supporting = artifact.locator('.disclosure-node').filter({ has: page.getByRole('button', { name: 'Migration evidence', exact: true }) }).locator('.disclosure-branch-region');
    await expect(supporting.getByText('Workspace links reviewed', { exact: true })).toBeVisible();
    await expect(artifact.getByText('All supplied assignments reviewed', { exact: true })).toHaveCount(0);
    const total = supporting.locator('.surface-metric').filter({ hasText: 'Supplied records' });
    await expect(total).toHaveCount(0);
    const progress = supporting.getByRole('progressbar', { name: 'Reviewed records', exact: true });
    await expect(progress).toHaveAttribute('value', '8');
    await expect(progress).toHaveAttribute('max', '8');
    await expect(supporting.getByRole('heading', { name: 'Recorded events', exact: true })).toBeVisible();
    await expect(supporting.locator('.timeline li')).toHaveText([
      /^Review source schema\s*Supplied$/, /^Review workspace links\s*Pending$/,
    ]);
    const counts = supporting.locator('figure.migration-counts');
    await expect(counts.getByRole('heading', { name: 'Rows by table', exact: true })).toBeVisible();
    await expect(counts.getByRole('listitem')).toHaveText(names.map(name => new RegExp('^' + name + '\\s*2$')));
    await expect(supporting.getByRole('img', { name: 'Rows by table', exact: true })).toHaveCount(0);

    host.setInput('count', 10);
    host.setInput('migrationTabs', {
      detail: 'Records reviewed against the supplied branch', status: 'success',
      items: names.map(label => ({ label, status: 'success' })),
    });
    host.setInput('users', [{ id: 'users-1', name: 'Ada', workspace: 'workspaces-2' }, { id: 'users-2', name: 'Lin', workspace: 'workspaces-2' }]);
    host.setInput('usersChanges', {
      revision: 3, activeRowId: 'users-1',
      rows: [{ id: 'users-1', status: 'updated', cells: [{ key: 'workspace', status: 'updated', before: 'workspaces-1' }] }],
    });
    await host.publish();
    await expect(assignedWorkspace).toHaveText('workspaces-2');
    expect(await first.evaluate((node, original) => node === original, mounted)).toBe(true);
    await expect(total.locator('strong')).toHaveText('10');
    await expect(progress).toHaveAttribute('value', '8');
    await expect(supporting.getByText('Pending', { exact: true })).toBeVisible();
    await expect(artifact.getByText('Records reviewed against the supplied branch', { exact: true })).toBeVisible();

    await graph.getByText('Inspect source', { exact: true }).click();
    const graphSource = graph.locator('.task-graph-relationships');
    await expect(graphSource.getByText('workspace_id → id', { exact: true }).first()).toBeVisible();
    await graph.getByText('Inspect source', { exact: true }).click();
    const chartSource = supporting.locator('.migration-chart-source');
    const chartSummary = chartSource.locator('summary');
    await chartSummary.press('Enter');
    await expect(chartSummary).toBeFocused();
    await expect(chartSource.locator('pre')).toBeVisible();
    expect(JSON.parse((await chartSource.locator('pre').textContent())!)).toEqual(scene.inputs.counts);
    await chartSummary.press('Space');
    await expect(chartSource.locator('pre')).toBeHidden();

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await sql.press('Enter');
    await source.press('Enter');
    await expect(sql).toHaveAttribute('aria-expanded', 'false');
    await expect(source).toHaveAttribute('aria-expanded', 'false');
    await source.press('Enter');
    await expect(source).toBeFocused();
    heights = await openedHeights();
    expect(heights.some(height => height > 0 && height < heights.at(-1)!)).toBe(false);
    await sql.press('Enter');
    await expect(sql).toBeFocused();
    heights = await openedHeights();
    expect(heights.some(height => height > 0 && height < heights.at(-1)!)).toBe(false);
    await expect(first).toBeInViewport({ ratio: .99 });
    await expect(assignedWorkspace).toBeInViewport({ ratio: 1 });
    await expect.poll(() => sqlSource.textContent()).toBe(String(scene.inputs.migrationSql));
    await expect(users).toHaveAttribute('aria-selected', 'true');
    expect(host.commands.filter(command => command.type === 'action.submit')).toHaveLength(0);
  });

  test('desktop migration lookalike retains a signed fractional chart and authored instruction', async ({ page }) => {
    const { spec, inputs } = taskDesignScenes().find(scene => scene.id === 'migration')!;
    spec.elements.chart.props.title = 'Latency change (ms)';
    const signed = [{ name: 'Parse', value: -2.5 }, { name: 'Store', value: 1.5 }];
    const snapshot = taskFixture(spec, { ...inputs, counts: signed });
    await serveTaskFixture(page, snapshot);
    await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
    await page.goto('/');
    await expect(page.getByText('Inspect the proposed assignments', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Migration evidence', exact: true }).press('Enter');
    await expect(page.getByRole('img', { name: 'Latency change (ms)', exact: true })).toBeVisible();
    await expect(page.getByText('Supplied records', { exact: true })).toBeVisible();
    await expect(page.locator('figure.migration-counts')).toHaveCount(0);
    const source = page.locator('figure.chart');
    await source.getByText('View chart data', { exact: true }).click();
    await expect.poll(() => source.locator('pre').textContent()).toBe(JSON.stringify(signed, null, 2));
  });

  for (const condition of ['an unresolved binding', 'a default maximum', 'an authored unit'] as const) {
    test(`desktop migration keeps the supplied total with ${condition}`, async ({ page }) => {
      const { spec, inputs } = taskDesignScenes().find(scene => scene.id === 'migration')!;
      const count = spec.elements.count.props;
      const progress = spec.elements.progress.props;
      if (condition === 'an unresolved binding') {
        progress.value = 0;
        inputs.progress = null;
      } else if (condition === 'a default maximum') {
        delete progress.max;
        inputs.count = 100;
      } else {
        count.unit = 'planned';
      }
      const snapshot = taskFixture(spec, inputs);
      snapshot.settings.preferences = { motion: 'reduced' };
      await serveTaskFixture(page, snapshot);
      await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
      await page.goto('/');
      expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);

      const evidence = page.getByRole('button', { name: 'Migration evidence', exact: true });
      await evidence.press('Enter');
      await expect(evidence).toBeFocused();
      await expect(page.getByText(`0 / ${inputs.count}`, { exact: true })).toBeVisible();
      const supplied = page.locator('.migration-evidence .surface-metric').filter({ hasText: 'Supplied records' });
      await expect(supplied.locator('strong')).toHaveText(`${inputs.count}${condition === 'an authored unit' ? ' planned' : ''}`);
    });
  }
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
