import { test, expect, type Page } from '@playwright/test';
import { migrationSpec } from '../../scripts/review-fixtures';
import { openApp, reloadApp } from './app-ready';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';

const schema = {
  nodes: [{ id: 'workspaces', label: 'workspaces.id', detail: 'id · name', kind: 'endpoint', column: 2, lane: 1 },
    ...['users', 'projects', 'messages'].map((id, lane) => ({ id, label: `${id}.workspace_id`, detail: 'workspace_id', kind: 'endpoint', column: 0, lane }))],
  edges: ['users', 'projects', 'messages'].map(from => ({ from, to: 'workspaces', label: 'workspace_id → id' })),
  branchLabels: [{ label: 'workspace_id → id', lane: 1, column: 1 }, { label: 'New table · id, name', lane: 1, column: 2 }],
};
const inputs = {
  migrationSchema: schema,
  migrationSummary: '**3 workspaces added** · **6 records linked**',
  migrationSql: 'CREATE TABLE workspaces (id INTEGER, name TEXT);',
  migrationTabs: { detail: 'Inspect committed records', status: 'success', items: ['workspaces', 'users', 'projects', 'messages'].map(label => ({ label, status: 'success' })) },
  workspaces: [{ id: 1, name: 'Studio' }, { id: 2, name: 'Personal' }, { id: 3, name: 'Fieldwork' }], workspacesChanges: { revision: 1, rows: [{ id: '1', status: 'added' }, { id: '2', status: 'added' }, { id: '3', status: 'added' }] },
  users: [{ id: 1, name: 'Ada', workspace: 1 }, { id: 2, name: 'Lin', workspace: 2 }], usersChanges: { revision: 1, rows: [{ id: '1', cells: [{ key: 'workspace', status: 'updated', before: null }] }, { id: '2', cells: [{ key: 'workspace', status: 'updated', before: null }] }] },
  projects: [{ id: 1, name: 'Export', workspace: 1 }], projectsChanges: { rows: [] },
  messages: [{ id: 1, name: 'Review complete', workspace: 1 }], messagesChanges: { rows: [] },
};

test('migration leads with workspace relationships, visible value changes and inspectable SQL', async ({ page }) => {
  const spec=migrationSpec();
  spec.elements.schema.props.highlightSelection=true;
  const snapshot = taskFixture(spec, inputs, { table: 'users' }); snapshot.settings.theme = 'dark';
  await serveTaskFixture(page, snapshot); await openApp(page);
  await expect(page.getByRole('figure', { name: 'Workspace links', exact: true })).toBeVisible();
  await expect(page.getByText('3 workspaces added', { exact: true })).toBeVisible();
  await expect(page.getByText('New table · id, name', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'projects.workspace_id', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'projects', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.task-graph path[data-from="projects"][data-to="workspaces"]')).toHaveAttribute('data-selected','true');
  await expect(page.locator('.task-graph path[data-from="users"][data-to="workspaces"]')).not.toHaveAttribute('data-selected','true');
  await page.getByRole('button', { name: 'users.workspace_id', exact: true }).click();
  const relationshipDetails=page.getByText('Selected relationship details',{exact:true});
  await expect(relationshipDetails).toBeVisible();
  await expect(page.getByRole('region',{name:'users.workspace_id details',exact:true})).not.toBeVisible();
  await relationshipDetails.click();
  await expect(page.getByRole('region',{name:'users.workspace_id details',exact:true})).toContainText('To workspaces.id');
  const table = page.getByRole('tabpanel').filter({ visible: true }).locator('.task-table');
  await expect(table.locator('.task-table-summary')).toContainText('2 updated');
  const changed = table.locator('tr[data-row-id="1"] td[data-column-key="workspace"]');
  await expect(changed.locator('.task-table-before')).toHaveText('NULL');
  await expect(changed.locator('.task-table-value')).toHaveText('1');
  await expect(changed.locator('.task-table-change-arrow')).toBeVisible();
  await expect(page.getByText('CREATE TABLE workspaces (id INTEGER, name TEXT);', { exact: true })).not.toBeVisible();
  await page.getByRole('button', { name: 'Inspect SQL', exact: true }).click();
  await expect(page.getByText('CREATE TABLE workspaces (id INTEGER, name TEXT);', { exact: true })).toBeVisible();
});

test('desktop migration keeps selected workspace links beside the map and retains record navigation', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await serveTaskFixture(page, taskFixture(migrationSpec(), inputs, { table: 'users' }));
  await openApp(page);
  const figure = page.getByRole('figure', { name: 'Workspace links', exact: true });
  const map = figure.locator('.task-graph-viewport');
  const table = page.getByRole('tabpanel', { name: 'users', exact: true }).getByRole('table');
  await expect(table).toBeVisible();
  await expect.poll(async () => (await map.boundingBox())!.width / (await table.boundingBox())!.width).toBeLessThan(.72);
  const evidence = figure.getByRole('complementary', { name: 'Workspace links evidence', exact: true });
  const mapping = evidence.getByRole('group', { name: 'Selected mapping', exact: true });
  await expect(mapping).toContainText('users.workspace_id');
  await expect(mapping).toContainText('workspaces.id');
  expect((await evidence.boundingBox())!.x).toBeGreaterThan((await map.boundingBox())!.x + (await map.boundingBox())!.width);

  const initial = (await map.boundingBox())!;
  const mountedMap = await map.elementHandle();
  const projects = figure.getByRole('button', { name: 'projects.workspace_id', exact: true });
  await projects.press('Enter');
  await expect(projects).toBeFocused();
  await expect(page.getByRole('tab', { name: 'projects', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(mapping).toContainText('projects.workspace_id');
  await expect(mapping).toContainText('workspaces.id');
  await expect(figure.locator('path[data-from="projects"][data-to="workspaces"]')).toHaveAttribute('data-selected', 'true');
  expect(await map.boundingBox()).toMatchObject({ x: initial.x, width: initial.width, height: initial.height });
  expect(await map.evaluate((element, original) => element === original, mountedMap)).toBe(true);
});

test('migration maps occupied rows at desktop and phone widths and retains selected source evidence', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const spec = migrationSpec();
  spec.elements.schema.props.highlightSelection = true;
  const host = await serveTaskFixture(page, taskFixture(spec, inputs, { table: 'workspaces' }));
  await openApp(page);
  const figure = page.getByRole('figure', { name: 'Workspace links', exact: true });
  const canvas = figure.locator('.task-graph-viewport');
  const users = figure.getByRole('button', { name: 'users.workspace_id', exact: true });
  const target = figure.getByRole('button', { name: 'workspaces.id', exact: true });
  const height = () => canvas.evaluate(node => node.clientHeight);
  await expect.poll(height).toBeLessThan(125);
  expect((await users.boundingBox())!.width).toBeGreaterThan(112);
  await expect(figure.getByText('New table · id, name', { exact: true })).toBeVisible();
  await expect(figure.getByText('workspace_id → id', { exact: true }).first()).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(height).toBeLessThan(125);
  await expect.poll(() => canvas.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThan(1);
  const label = figure.getByRole('button', { name: 'messages.workspace_id', exact: true }).locator('.task-node-title');
  expect((await label.boundingBox())!.height).toBeLessThan(18);
  const [sourceBox, targetBox] = await Promise.all([users.boundingBox(), target.boundingBox()]);
  expect(targetBox!.x).toBeGreaterThan(sourceBox!.x + sourceBox!.width);
  expect(Math.abs(targetBox!.y - sourceBox!.y)).toBeLessThan(40);
  await users.focus();
  await users.press('Enter');
  await expect(users).toBeFocused();
  await expect(users).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('tab', { name: 'users', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(figure.locator('path[data-from="users"][data-to="workspaces"]')).toHaveAttribute('data-selected', 'true');

  host.setInput('migrationSchema', {
    ...schema,
    branchLabels: undefined,
    nodes: [...schema.nodes, { id: 'audits', label: 'audits.workspace_id', kind: 'endpoint', column: 0, lane: 7 }],
    edges: [...schema.edges, { from: 'audits', to: 'workspaces', label: 'audit ownership' }],
  });
  await host.publish();
  await expect(figure.getByRole('button', { name: 'audits.workspace_id', exact: true })).toBeVisible();
  await expect.poll(height).toBeLessThan(160);
  await expect(users).toBeFocused();
  await expect(users).toHaveAttribute('aria-pressed', 'true');
  await figure.getByText('Selected relationship details', { exact: true }).click();
  await expect(figure.getByRole('region', { name: 'users.workspace_id details', exact: true })).toContainText('To workspaces.id');
  await figure.getByText('Inspect source', { exact: true }).click();
  await expect(figure.getByText('audit ownership', { exact: true })).toBeVisible();
});

test('completed inspection retains table identity, keyboard navigation and chat-only scrolling', async ({ page }) => {
  const snapshot = taskFixture(migrationSpec(), inputs, { table: 'users' }); snapshot.settings.theme = 'dark';
  const fixture = await serveTaskFixture(page, snapshot); await openApp(page);
  const usersTable = page.getByRole('tabpanel').filter({ visible: true }).locator('table'); await expect(usersTable).toBeVisible();
  const identity = await usersTable.elementHandle();
  await page.getByRole('tab', { name: 'projects', exact: true }).click();
  await page.getByRole('tab', { name: 'users', exact: true }).click();
  expect(await usersTable.evaluate((node, old) => node === old, identity)).toBe(true);
  await page.getByRole('tab', { name: 'users', exact: true }).press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'projects', exact: true })).toHaveAttribute('aria-selected', 'true');
  await fixture.publish();
  for (const scroll of await page.locator('.task-table-scroll').all()) expect(await scroll.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
  await page.setViewportSize({ width: 700, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

async function watchMigrationCellMotion(page: Page) {
  await page.addInitScript(() => {
    const cues: string[] = [];
    Object.assign(window, { migrationCellCues: cues });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const cell = this.closest('td[data-column-key="workspace"][data-change]');
      const row = cell?.closest('tr[data-row-id]')?.getAttribute('data-row-id');
      if (row && Array.isArray(frames)) {
        if (this === cell && frames.some(frame => 'backgroundColor' in frame)) cues.push(row + ':highlight');
        if (this.matches('.task-table-value') && frames.some(frame => 'transform' in frame)) cues.push(row + ':value');
      }
      return animate.call(this, frames, options);
    };
  });
  return () => page.evaluate(() => (window as unknown as { migrationCellCues: string[] }).migrationCellCues);
}

const acceptedUsers = { ...inputs, usersChanges: { ...inputs.usersChanges, revision: 7 } };
const updatedUsers = [{ id: 1, name: 'Ada', workspace: 3 }, inputs.users[1]!];
const updatedUserChanges = { revision: 8, rows: [{ id: '1', cells: [{ key: 'workspace', status: 'updated', before: 1 }] }, inputs.usersChanges.rows[1]!] };
const changedWorkspace = (page: Page) => page.getByRole('tabpanel', { name: 'users', exact: true }).locator('tr[data-row-id="1"] td[data-column-key="workspace"]');

test('migration keeps historical cell evidence settled on first open and reload, then cues a live change once', async ({ page }) => {
  const cues = await watchMigrationCellMotion(page);
  const host = await serveTaskFixture(page, taskFixture(migrationSpec(), acceptedUsers, { table: 'projects' }));
  await openApp(page);
  const users = page.getByRole('tab', { name: 'users', exact: true });
  expect(await cues()).toEqual([]);
  await users.click();
  const changed = changedWorkspace(page);
  await expect(changed.locator('.task-table-before')).toHaveText('NULL');
  await expect(changed.locator('.task-table-value')).toHaveText('1');
  expect.soft(await cues(), 'opening an already accepted revision').toEqual([]);

  const countBeforeUpdate = (await cues()).length;
  host.setInput('users', updatedUsers);
  host.setInput('usersChanges', updatedUserChanges);
  await host.publish();
  await expect(changed.locator('.task-table-before')).toHaveText('1');
  await expect(changed.locator('.task-table-value')).toHaveText('3');
  expect((await cues()).slice(countBeforeUpdate)).toEqual(['1:highlight', '1:value']);

  const countAfterUpdate = (await cues()).length;
  const filter = page.getByRole('tabpanel', { name: 'users', exact: true }).getByRole('textbox', { name: 'Filter rows' });
  await filter.fill('Lin');
  await expect(changed).toHaveCount(0);
  host.setInput('users', [updatedUsers[0], { ...inputs.users[1], name: 'Lina' }]);
  await host.publish();
  await expect(page.getByRole('cell', { name: 'Lina', exact: true })).toBeVisible();
  await filter.clear();
  await expect(changed.locator('.task-table-value')).toHaveText('3');
  host.setInput('users', [updatedUsers[0], { ...inputs.users[1], name: 'Lina Chen' }]);
  await host.publish();
  await expect(page.getByRole('cell', { name: 'Lina Chen', exact: true })).toBeVisible();
  expect.soft((await cues()).slice(countAfterUpdate), 'unchanged accepted evidence after revealing a filtered row').toEqual([]);

  await reloadApp(page);
  await users.click();
  await expect(changed.locator('.task-table-before')).toHaveText('1');
  await expect(changed.locator('.task-table-value')).toHaveText('3');
  expect.soft(await cues(), 'restoring the same accepted revision').toEqual([]);
});

for (const motion of ['reduced', 'off'] as const) {
  test('migration retains accepted cell evidence with ' + motion + ' motion', async ({ page }) => {
    const cues = await watchMigrationCellMotion(page);
    const snapshot = taskFixture(migrationSpec(), acceptedUsers, { table: 'users' });
    snapshot.settings.preferences = { motion };
    const host = await serveTaskFixture(page, snapshot);
    await openApp(page);
    const changed = changedWorkspace(page);
    await expect(changed.locator('.task-table-value')).toHaveText('1');
    host.setInput('users', updatedUsers);
    host.setInput('usersChanges', updatedUserChanges);
    await host.publish();
    await expect(changed.locator('.task-table-before')).toHaveText('1');
    await expect(changed.locator('.task-table-value')).toHaveText('3');
    expect(await cues()).toEqual([]);
  });
}

test('generic tables keep unchanged values plain and reject untrusted change metadata', async ({ page }) => {
  const snapshot = taskFixture({ root: 'table', elements: { table: { type: 'Table', props: { rowsBinding: 'rows', changesBinding: 'changes', rowKey: 'id', columns: [{ key: 'name', label: 'Name' }] } } } }, { rows: [{ id: 'a', name: 'Unchanged' }], changes: { rows: [{ id: 'a', cells: [{ key: 'name', status: 'updated', before: 'Unchanged' }] }] } });
  const fixture = await serveTaskFixture(page, snapshot); await openApp(page);
  await expect(page.locator('.task-table-value')).toHaveText('Unchanged');
  await expect(page.locator('.task-table-before')).toHaveCount(0);
  fixture.setInput('changes', { rows: [{ id: 'a', cells: [{ key: 'name', status: 'added' }] }] }); await fixture.publish();
  await expect(page.locator('.task-table-summary')).toContainText('1 updated');
  await expect(page.locator('.task-table-summary')).not.toContainText('1 added');
  fixture.setInput('changes', { rows: [{ id: 'a', status: 'success' }] }); await fixture.publish();
  await expect(page.getByRole('status').filter({ hasText: 'Change metadata is unavailable' })).toBeVisible();
  await expect(page.locator('td[data-change]')).toHaveCount(0);
});

// The Windows CI signature: one dev-server subresource misses with
// net::ERR_CONNECTION_FAILED during boot. The document itself is excluded — a
// failed navigation rejects goto() before openApp's retry path can run.
test('a simulated dev-server boot miss is recovered with a retry annotation', async ({ page }) => {
  const snapshot = taskFixture(migrationSpec(), inputs, { table: 'users' }); snapshot.settings.theme = 'dark';
  await serveTaskFixture(page, snapshot);
  let missed = false;
  await page.route('**/*', async route => {
    const request = route.request();
    const bootResource = ['script', 'stylesheet'].includes(request.resourceType()) && !new URL(request.url()).pathname.startsWith('/api/');
    if (missed || !bootResource) return route.fallback();
    missed = true; return route.abort('connectionfailed');
  });
  await openApp(page);
  expect(missed).toBe(true);
  expect(test.info().annotations.some(annotation => annotation.type === 'boot-transport-retry')).toBe(true);
  await expect(page.getByText('3 workspaces added', { exact: true })).toBeVisible();
});
