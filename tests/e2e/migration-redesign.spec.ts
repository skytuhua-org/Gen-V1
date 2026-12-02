import { test, expect, type Locator, type Page } from '@playwright/test';
import { taskDesignScenes } from '../../scripts/task-design-scenes';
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

const migrationTables = ['workspaces', 'users', 'projects', 'messages'] as const;
type MigrationTable = typeof migrationTables[number];

async function openStockMigration(page: Page, motion: 'full' | 'reduced' | 'off', {
  layout = 'records-first', projectAssignments = true,
}: { layout?: 'records-first' | 'schema-first'; projectAssignments?: boolean } = {}) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ reducedMotion: motion === 'reduced' ? 'reduce' : 'no-preference' });
  const scene = taskDesignScenes().find(item => item.id === 'migration')!;
  if (layout === 'schema-first') {
    scene.spec.elements[scene.spec.root].children = ['outcome', 'schema', 'reviewSplit', 'summary'];
    scene.spec.elements.reviewSplit = { type: 'Split', props: { ratio: .54 }, children: ['tables', 'sqlDetails'] };
  }
  if (!projectAssignments) {
    const props = scene.spec.elements.projects.props;
    props.columns = (props.columns as { key: string }[]).filter(column => column.key !== 'workspace');
  }
  const snapshot = taskFixture(scene.spec, scene.inputs, { table: 'projects' });
  snapshot.settings.theme = 'dark';
  if (motion === 'off') snapshot.settings.preferences = { motion: 'off' };
  Object.assign(snapshot.artifacts[0], { title: scene.title, actions: {} });
  Object.assign(snapshot.messages[0], { role: 'user', content: scene.request });
  Object.assign(snapshot.threads[0], { title: scene.threadTitle ?? 'Ownership migration', projectName: 'Task-specific interface review' });
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
  await openApp(page);
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
  const artifact = page.getByRole('region', { name: scene.title, exact: true });
  const tab = (name: MigrationTable) => artifact.getByRole('tab', { name, exact: true });
  const panel = (name: MigrationTable) => artifact.getByRole('tabpanel', { name, exact: true });
  const migrationSchema = structuredClone(scene.inputs.migrationSchema) as { nodes: { id: string; status?: string }[] };
  const workspaceIds = (scene.inputs.workspaces as { id: string }[]).map(workspace => workspace.id);
  const publish = async (name: MigrationTable, count: number, detail?: string) => {
    const rows = scene.inputs[name] as { id: string; name: string; workspace: string | null }[];
    const isWorkspace = name === 'workspaces';
    const change = isWorkspace ? 'added' : 'updated';
    host.setInput(name, isWorkspace ? rows : rows.map((row, index) => ({ ...row, workspace: workspaceIds[index] })));
    host.setInput(name + 'Changes', { revision: count + 1, activeRowId: rows[0]!.id,
      rows: rows.map(row => ({ id: row.id, status: change,
        cells: [{ key: isWorkspace ? 'name' : 'workspace', status: change, ...(isWorkspace ? {} : { before: null }) }] })) });
    migrationSchema.nodes.find(node => node.id === name)!.status = 'success';
    host.setInput('migrationSchema', structuredClone(migrationSchema));
    const finished = migrationSchema.nodes.every(node => node.status === 'success');
    host.setInput('migrationTabs', { detail: detail ?? (finished ? 'All supplied assignments reviewed' : 'Inspect the accepted assignments'),
      status: finished ? 'success' : 'running',
      items: migrationTables.map(label => ({ label, status: migrationSchema.nodes.find(node => node.id === label)?.status ?? 'neutral' })) });
    host.setInput('migrationSummary', `**2 workspace records** · **${count} of 6 assignments reviewed**`);
    const workspaceRecords = migrationSchema.nodes.find(node => node.id === 'workspaces')?.status === 'success' ? workspaceIds.length : 0;
    host.setInput('progress', count + workspaceRecords);
    await host.publish();
  };
  return { artifact, tab, panel, publish, host };
}

type ChartSourceFrame = { height: number; contentHeight: number; open: boolean; phase: string };

async function readChartSourceToggle(summary: Locator, page: Page, key: 'Enter' | 'Space', opened: boolean) {
  const probe = await summary.evaluateHandle((node, expectedOpen) => {
    const details = node.closest('details')!, region = node.closest<HTMLElement>('.disclosure-branch-region')!;
    const content = region.querySelector('.task-motion-inner')!;
    const read = (): ChartSourceFrame => ({
      height: region.getBoundingClientRect().height, contentHeight: content.getBoundingClientRect().height,
      open: details.open, phase: region.dataset.motionPhase ?? '',
    });
    const initial = read();
    const samples = { frames: [initial], done: false, timedOut: false };
    const sample = () => {
      const deadline = performance.now() + 2500;
      const measure = () => {
        const frame = read();
        samples.frames.push(frame);
        samples.timedOut = performance.now() >= deadline;
        samples.done = frame.open === expectedOpen && frame.phase === 'open' &&
          Math.abs(frame.contentHeight - initial.contentHeight) > 60 &&
          Math.abs(frame.height - frame.contentHeight) < 1;
        if (!samples.done && !samples.timedOut && region.isConnected) requestAnimationFrame(measure);
      };
      requestAnimationFrame(measure);
    };
    node.addEventListener('keydown', sample, { once: true });
    return samples;
  }, opened);
  try {
    await page.keyboard.press(key);
    await expect.poll(() => probe.evaluate(samples => samples.done || samples.timedOut)).toBe(true);
    const result = await probe.evaluate(samples => samples);
    expect(result.timedOut, `Native chart source ${opened ? 'open' : 'close'} settled`).toBe(false);
    return result.frames;
  } finally {
    await probe.dispose();
  }
}

const chartSourceCases = [
  { motion: 'full', layout: 'records-first' }, { motion: 'reduced', layout: 'records-first' },
  { motion: 'off', layout: 'records-first' }, { motion: 'full', layout: 'schema-first' },
] as const;
for (const { motion, layout } of chartSourceCases) test(`desktop migration chart source fits the evidence width below its anchored rows (${motion}, ${layout})`, async ({ page }, testInfo) => {
  const { artifact, tab, panel, publish, host } = await openStockMigration(page, motion, { layout });
  const evidence = artifact.locator('.migration-evidence');
  const toggle = evidence.getByRole('button', { name: 'Migration evidence', exact: true });
  const projects = tab('projects');
  const selectedRow = panel('projects').locator('tr[data-row-id=projects-1]');
  const selectedValue = selectedRow.locator('td[data-column-key=workspace] .task-table-value');
  await expect(selectedRow).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const originalRow = await selectedRow.elementHandle();
  await publish('users', 2);
  await expect(tab('users')).toHaveAccessibleDescription('Reviewed');
  await publish('projects', 4);
  await expect(projects).toHaveAccessibleDescription('Reviewed');
  await expect(selectedValue).toHaveText('workspaces-1');
  await toggle.press('Enter');
  const branch = evidence.locator('.disclosure-branch-region');
  await expect(branch).toHaveAttribute('data-motion-phase', 'open');
  const progress = evidence.getByRole('progressbar', { name: 'Reviewed records', exact: true });
  await expect(progress).toHaveJSProperty('value', 4);
  await expect(progress).toHaveJSProperty('max', 8);
  await expect(artifact.getByText('4 of 6 assignments reviewed', { exact: true })).toBeVisible();

  const counts = evidence.locator('.disclosure-children > figure.migration-counts');
  const details = counts.locator('+ details.migration-chart-source');
  const summary = details.locator('summary');
  const code = details.locator('pre');
  await expect(summary).toHaveText('View chart data');
  await expect(evidence.getByText('View chart data', { exact: true })).toHaveCount(1);
  await expect(code).toBeHidden();
  await expect(counts.getByRole('listitem')).toHaveText(migrationTables.map(name => new RegExp('^' + name + '\\s*2$')));
  const geometry = () => evidence.evaluate(node => {
    const rect = (selector: string) => node.querySelector(selector)!.getBoundingClientRect();
    const grid = rect('.disclosure-children');
    const source = rect('.migration-chart-source');
    const code = rect('.migration-chart-source pre');
    const position = (selector: string) => {
      const box = rect(selector);
      return { x: box.x - grid.x, y: box.y - grid.y, width: box.width, height: box.height };
    };
    return {
      gridHeight: grid.height, gridWidth: grid.width,
      codeWidth: code.width, sourceOffset: source.x - grid.x,
      sourceTop: source.top - grid.top,
      progress: position('progress'), events: position('.timeline'), chart: position('.migration-counts'),
      scrollTop: node.closest('.conversation-scroll')!.scrollTop,
    };
  });
  const rowReadability = () => selectedRow.evaluate(node => {
    const box = node.getBoundingClientRect();
    return [.2, .5, .8].map(fraction => node.contains(document.elementFromPoint(
      box.left + Math.min(220, box.width / 2), box.top + box.height * fraction,
    )));
  });

  await summary.focus();
  await expect(summary).toBeFocused();
  const originalSummary = await summary.elementHandle();
  const closed = await geometry();
  const originalBounds = await selectedRow.boundingBox();
  expect(await rowReadability()).toEqual([true, true, true]);
  const opening = await readChartSourceToggle(summary, page, 'Enter', true);
  await expect(summary).toBeFocused();
  expect(await summary.evaluate(node => node.matches(':focus-visible'))).toBe(true);
  await expect(code).toBeVisible();
  const opened = await geometry();
  const stock = host.snapshot.data.find(input => input.id === 'input-counts')!.value as unknown[];
  const text = (await code.textContent())!;
  expect(JSON.parse(text)).toEqual(stock);
  const lines = text.split('\n');
  expect(lines).toHaveLength(stock.length + 2);
  expect([lines[0], lines.at(-1)]).toEqual(['[', ']']);
  expect(await code.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);

  await testInfo.attach('migration chart native geometry', {
    body: JSON.stringify({ closed, opened, logicalLines: lines.length, opening }), contentType: 'application/json',
  });
  expect(opened.codeWidth / opened.gridWidth).toBeGreaterThan(.96);
  expect(opened.sourceOffset).toBe(opened.progress.x);
  expect(opened.sourceTop).toBeGreaterThanOrEqual(Math.max(opened.events.y + opened.events.height, opened.chart.y + opened.chart.height));
  expect(opened.gridHeight - closed.gridHeight).toBeLessThanOrEqual(180);
  expect(opened.progress).toEqual(closed.progress);
  expect(opened.events).toEqual(closed.events);
  expect(opened.chart).toEqual(closed.chart);
  const viewportShift = opened.scrollTop - closed.scrollTop;
  expect(Math.abs(viewportShift)).toBeLessThanOrEqual(48);
  expect(await rowReadability()).toEqual([true, true, true]);
  expect(await selectedRow.boundingBox()).toEqual({ ...originalBounds!, y: originalBounds!.y - viewportShift });
  expect(await selectedRow.evaluate((node, previous) => node === previous, originalRow)).toBe(true);
  await expect(projects).toHaveAttribute('aria-selected', 'true');
  await expect(selectedValue).toBeVisible();

  const closing = await readChartSourceToggle(summary, page, 'Space', false);
  await expect(code).toBeHidden();
  await expect(summary).toBeFocused();
  expect(await summary.evaluate((node, previous) => node === previous, originalSummary)).toBe(true);
  const { codeWidth: _closedCodeWidth, scrollTop: closedScrollTop, ...closedLayout } = closed;
  const { codeWidth: _closingCodeWidth, scrollTop: closingScrollTop, ...closingLayout } = await geometry();
  expect(closingLayout).toEqual(closedLayout);
  expect(Math.abs(closingScrollTop - closedScrollTop)).toBeLessThanOrEqual(48);
  expect(await rowReadability()).toEqual([true, true, true]);
  for (const frames of [opening, closing]) {
    const startsAt = frames[0]!.height, endsAt = frames.at(-1)!.height;
    expect(Math.abs(endsAt - startsAt)).toBeGreaterThan(60);
    const minimum = Math.min(startsAt, endsAt), maximum = Math.max(startsAt, endsAt);
    expect(frames.some(frame => frame.height > minimum + 2 && frame.height < maximum - 2)).toBe(motion === 'full');
  }
  expect(host.commands.filter(command => command.type === 'action.submit' || command.type === 'operation.approve')).toEqual([]);
});

test('desktop migration chart source preserves nested values and contains long source scrolling', async ({ page }) => {
  const { artifact, host } = await openStockMigration(page, 'off');
  const evidence = artifact.locator('.migration-evidence');
  const toggle = evidence.getByRole('button', { name: 'Migration evidence', exact: true });
  await toggle.press('Enter');
  await expect(evidence.locator('.disclosure-branch-region')).toHaveAttribute('data-motion-phase', 'open');
  const details = evidence.locator('details.migration-chart-source');
  const summary = details.locator('summary');
  const code = details.locator('pre');
  await summary.press('Enter');
  await expect(summary).toBeFocused();

  const source = [
    { name: 'messages', value: '0002', metadata: { text: 'line 1\nline "2"', number: -8.5, entries: [null, 2, '2', true, false] } },
    { name: 'workspaces', value: 2, nested: [{ note: 'supplied offset '.repeat(320) }] },
    { name: 'users', value: null, label: 'No number supplied' },
    { name: 'projects', value: 0, verified: false },
  ];
  host.setInput('counts', source);
  await host.publish();
  await expect.poll(async () => JSON.parse((await code.textContent())!)).toEqual(source);
  const counts = evidence.getByRole('list', { name: 'Rows by table', exact: true });
  await expect(counts.locator('li span')).toHaveText(source.map(row => row.name));
  await expect(counts.locator('li strong')).toHaveText(['0002', '2', 'Unavailable', '0']);
  const dimensions = await code.evaluate(node => ({
    width: node.clientWidth, horizontal: node.scrollWidth, height: node.clientHeight, vertical: node.scrollHeight,
  }));
  expect(dimensions.horizontal - dimensions.width).toBeLessThanOrEqual(1);
  expect(dimensions.height).toBeLessThanOrEqual(240);
  expect(dimensions.vertical - dimensions.height).toBeGreaterThan(120);
  await code.hover();
  const conversation = artifact.locator('xpath=ancestor::*[contains(@class, "conversation-scroll")]');
  const scrollTop = await conversation.evaluate(node => node.scrollTop);
  await page.mouse.wheel(0, 100);
  await expect.poll(() => code.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  expect(await conversation.evaluate(node => node.scrollTop)).toBe(scrollTop);
  await expect(summary).toBeFocused();

  const nonarray = { reason: 'No chart rows', revision: 4, details: { validated: false, previous: [null, 1] } };
  host.setInput('counts', nonarray);
  await host.publish();
  await expect(evidence.getByText('Table counts unavailable.', { exact: true })).toBeVisible();
  await expect.poll(() => code.textContent()).toBe(JSON.stringify(nonarray, null, 2));
  host.setInput('counts', []);
  await host.publish();
  await expect(evidence.getByText('No table counts supplied.', { exact: true })).toBeVisible();
  expect(JSON.parse((await code.textContent())!)).toEqual([]);
  await expect(summary).toBeFocused();
  expect(host.commands.filter(command => command.type === 'action.submit' || command.type === 'operation.approve')).toEqual([]);
});

type MigrationSummaryCue = {
  count: string;
  summary: string;
  duration: number;
  opacity: number[];
  hasTransform: boolean;
};
type MigrationSummaryCover = { summary: string; glyphs: string; width: number };

async function watchMigrationSummaryMotion(page: Page) {
  await page.addInitScript(() => {
    const covers: MigrationSummaryCover[] = [];
    const cues: MigrationSummaryCue[] = [];
    Object.assign(window, { migrationSummaryCovers: covers, migrationSummaryCues: cues });
    new MutationObserver(records => {
      for (const { target } of records) {
        if (!(target instanceof HTMLElement)) continue;
        const summary = target.closest('.markdown')?.textContent?.trim();
        const glyphs = target.dataset.glyphs;
        if (!summary?.startsWith('2 workspace records · ') || !glyphs ||
            covers.some(item => item.summary === summary)) continue;
        const width = target.getBoundingClientRect().width;
        if (width > 0 && getComputedStyle(target, '::before').content !== 'none') covers.push({ summary, glyphs, width });
      }
    }).observe(document, { attributes: true, attributeFilter: ['data-glyphs'], subtree: true });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches('[data-migration-assignment-count]') && animation.effect instanceof KeyframeEffect) {
        const keyframes = animation.effect.getKeyframes();
        cues.push({ count: this.textContent ?? '', summary: this.closest('p')?.textContent?.trim() ?? '',
          duration: Number(animation.effect.getTiming().duration),
          opacity: keyframes.map(keyframe => Number(keyframe.opacity)),
          hasTransform: keyframes.some(keyframe => keyframe.transform !== undefined) });
      }
      return animation;
    };
  });
  return {
    covers: () => page.evaluate(() =>
      (window as unknown as { migrationSummaryCovers: MigrationSummaryCover[] }).migrationSummaryCovers),
    cues: () => page.evaluate(() =>
      (window as unknown as { migrationSummaryCues: MigrationSummaryCue[] }).migrationSummaryCues),
  };
}

const summaryCases = [
  { motion: 'full', layout: 'records-first' }, { motion: 'reduced', layout: 'records-first' },
  { motion: 'off', layout: 'records-first' }, { motion: 'full', layout: 'schema-first' },
] as const;
for (const { motion, layout } of summaryCases) test(`desktop migration summary keeps published review numbers readable (${motion}, ${layout})`, async ({ page }) => {
  const capture = await watchMigrationSummaryMotion(page);
  const { artifact, tab, panel, publish, host } = await openStockMigration(page, motion, { layout });
  const projects = tab('projects');
  const table = panel('projects').getByRole('table');
  const tracker = artifact.getByText('2 workspace records', { exact: true }).locator('..');
  const numerator = tracker.locator('[data-migration-assignment-count]');
  const evidence = artifact.locator('.migration-evidence');
  const disclosure = evidence.getByRole('button', { name: 'Migration evidence', exact: true });
  const progress = evidence.getByRole('progressbar', { name: 'Reviewed records', exact: true });
  await expect(tracker).toHaveText('2 workspace records · 6 assignments to review');
  await expect(numerator).toHaveCount(0);
  expect(await capture.cues()).toEqual([]);
  await projects.focus();
  const before = await projects.boundingBox();
  const originalTable = await table.elementHandle();
  const originalTracker = await tracker.elementHandle();
  const expected: MigrationSummaryCue[] = [];
  for (const [tableName, reviewed] of [['users', 2], ['projects', 4], ['workspaces', 4], ['messages', 6]] as const) {
    await publish(tableName, reviewed);
    const summary = `2 workspace records · ${reviewed} of 6 assignments reviewed`;
    await expect(tracker).toHaveText(summary);
    await expect(numerator).toHaveText(String(reviewed));
    await expect(numerator).toBeVisible();
    await expect(tab(tableName)).toHaveAccessibleDescription('Reviewed');
    await expect(projects).toBeFocused();
    expect(await projects.boundingBox()).toEqual(before);
    expect(await table.evaluate((node, prior) => node === prior, originalTable)).toBe(true);
    expect(await tracker.evaluate((node, prior) => node === prior, originalTracker)).toBe(true);
    if (motion !== 'off' && tableName !== 'workspaces') expected.push({
      count: String(reviewed), summary, duration: motion === 'full' ? 140 : 80,
      opacity: [.86, 1], hasTransform: false,
    });
    await expect.poll(capture.cues).toEqual(expected);
  }
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await disclosure.press('Enter');
  await expect(disclosure).toBeFocused();
  await expect(progress).toHaveJSProperty('value', 8);
  await expect(progress).toHaveJSProperty('max', 8);
  await expect(tracker).toHaveText('2 workspace records · 6 of 6 assignments reviewed');

  const originalEvents = host.snapshot.data.find(input => input.id === 'input-events')!.value as { title: string; status: string; time: string }[];
  const sourceEvent = 'Assignment totals confirmed against the published source';
  host.setInput('events', [...originalEvents, { ...originalEvents[0]!, title: sourceEvent }]);
  host.setInput('migrationSummary', '**2 workspace records** · **6 of 6 assignments reviewed**');
  await host.publish();
  await expect(evidence.getByText(sourceEvent, { exact: true })).toBeVisible();
  await expect(disclosure).toBeFocused();
  expect(await capture.cues()).toEqual(expected);
  expect(await capture.covers(), 'Every coherent publication keeps the complete source sentence readable').toEqual([]);

  await reloadApp(page);
  await expect(tracker).toHaveText('2 workspace records · 6 of 6 assignments reviewed');
  await expect(numerator).toHaveText('6');
  await expect(projects).toHaveAttribute('aria-selected', 'true');
  expect(await capture.cues()).toEqual([]);
  expect(await capture.covers()).toEqual([]);
  expect(host.commands.filter(command => command.type === 'action.submit' || command.type === 'operation.approve')).toEqual([]);
});

test('desktop migration summary distinguishes reviewed workspace records from assignment zero', async ({ page }) => {
  const capture = await watchMigrationSummaryMotion(page);
  const { artifact, tab, publish, host } = await openStockMigration(page, 'full');
  const tracker = artifact.getByText('2 workspace records', { exact: true }).locator('..');
  const evidence = artifact.locator('.migration-evidence');
  const disclosure = evidence.getByRole('button', { name: 'Migration evidence', exact: true });
  await disclosure.press('Enter');
  await expect(disclosure).toBeFocused();
  await publish('workspaces', 0);
  await expect(tab('workspaces')).toHaveAccessibleDescription('Reviewed');
  await expect(tracker).toHaveText('2 workspace records · 0 of 6 assignments reviewed');
  await expect(evidence.getByRole('progressbar', { name: 'Reviewed records', exact: true })).toHaveJSProperty('value', 2);
  await expect(disclosure).toBeFocused();
  expect(await capture.cues()).toEqual([]);
  expect(await capture.covers()).toEqual([]);
  expect(host.commands.filter(command => command.type === 'action.submit' || command.type === 'operation.approve')).toEqual([]);
});

test('desktop migration summary preserves authored Markdown when wording or source differs', async ({ page }) => {
  const capture = await watchMigrationSummaryMotion(page);
  const { artifact, tab, publish, host } = await openStockMigration(page, 'full');
  const tracker = artifact.getByText('2 workspace records', { exact: true }).locator('..');
  await expect(tracker).toHaveText('2 workspace records · 6 assignments to review');
  await expect(artifact).not.toHaveAttribute('data-artifact-pending', 'true');
  const projects = tab('projects');
  await projects.focus();
  await expect(projects).toBeFocused();
  await publish('users', 2);
  await expect(tracker.locator('[data-migration-assignment-count]')).toHaveText('2');
  await expect.poll(async () => (await capture.cues()).length).toBe(1);
  host.setInput('progress', 3);
  await host.publish();
  await expect(tracker).toHaveText('2 workspace records · 2 of 6 assignments reviewed');
  await expect(tracker.locator('[data-migration-assignment-count]')).toHaveCount(0);
  expect(await capture.covers(), 'A source-only disagreement cannot obscure unchanged authored text').toEqual([]);
  host.setInput('progress', 2);
  await host.publish();
  await expect(tracker.locator('[data-migration-assignment-count]')).toHaveText('2');
  expect(await capture.covers(), 'Matching source restoration does not reveal the same text again').toEqual([]);
  expect(await capture.cues()).toHaveLength(1);

  const custom = 'Use the accepted tables to review assignment changes';
  const mismatch = '3 of 6 assignments reviewed';
  for (const authored of [custom, mismatch]) {
    host.setInput('migrationSummary', `**2 workspace records** · **${authored}**`);
    await host.publish();
    await expect(tracker).toHaveText(`2 workspace records · ${authored}`);
    await expect(tracker.getByText(authored, { exact: true })).toBeVisible();
    await expect(tracker.locator('[data-migration-assignment-count]')).toHaveCount(0);
    await expect(projects).toBeFocused();
  }
  await expect.poll(async () => (await capture.covers()).map(cover => cover.summary))
    .toContain(`2 workspace records · ${mismatch}`);
  host.setInput('migrationSummary', '**2 workspace records** · **2 of 6 assignments reviewed**');
  await host.publish();
  await expect(tracker.locator('[data-migration-assignment-count]')).toHaveText('2');
  expect(await capture.cues()).toHaveLength(1);
  expect(host.commands.filter(command => command.type === 'action.submit' || command.type === 'operation.approve')).toEqual([]);
});

async function watchMigrationStatusMotion(page: Page) {
  type Cue = { title: string; outgoing: boolean; duration: number; opacity: number[] };
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    const cues: Cue[] = [];
    Object.assign(window, { migrationResultCues: cues });
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches('.task-status') && this.closest('.migration-evidence') && animation.effect instanceof KeyframeEffect) {
        cues.push({ title: this.textContent ?? '', outgoing: this.classList.contains('task-status-outgoing'),
          duration: Number(animation.effect.getTiming().duration),
          opacity: animation.effect.getKeyframes().map(frame => Number(frame.opacity)) });
      }
      return animation;
    };
  });
  return () => page.evaluate(() => (window as unknown as { migrationResultCues: Cue[] }).migrationResultCues);
}

const migrationReady = 'Workspace assignments ready for review';
const evidenceCases = [
  { motion: 'full', layout: 'records-first' }, { motion: 'reduced', layout: 'records-first' },
  { motion: 'off', layout: 'records-first' }, { motion: 'full', layout: 'schema-first' },
] as const;
for (const { motion, layout } of evidenceCases) test(`desktop compact migration evidence drops the obsolete ready row as assignments are reviewed (${motion}, ${layout})`, async ({ page }) => {
  const cues = await watchMigrationStatusMotion(page);
  const { artifact, tab, panel, publish, host } = await openStockMigration(page, motion, { layout });
  const projects = tab('projects');
  const evidence = artifact.locator('.migration-evidence');
  const disclosure = evidence.getByRole('button', { name: 'Migration evidence', exact: true });
  const ready = evidence.getByText(migrationReady, { exact: true });
  const progress = evidence.getByRole('progressbar', { name: 'Reviewed records', exact: true });
  await disclosure.press('Enter');
  await expect(evidence.locator('.disclosure-branch-region')).toHaveAttribute('data-motion-phase', 'open');
  await expect(disclosure).toBeFocused();
  await expect(ready).toBeVisible();
  await expect(progress).toHaveJSProperty('value', 0);
  await expect(progress).toHaveJSProperty('max', 8);
  const progressOffset = () => progress.evaluate(node => {
    const section = node.closest('.migration-evidence')!.getBoundingClientRect();
    return node.getBoundingClientRect().top - section.top;
  });
  const originalOffset = await progressOffset();
  const readyHeight = (await evidence.locator('.task-status-block').boundingBox())!.height;
  expect(readyHeight).toBeGreaterThan(10);
  const exactProgress = await progress.elementHandle(), exactTrigger = await disclosure.elementHandle();
  const row = panel('projects').locator('tr[data-row-id=projects-1]');
  const originalRow = await row.elementHandle();
  expect(await cues()).toEqual([]);

  await publish('users', 2);
  await expect(artifact.getByText('2 of 6 assignments reviewed', { exact: true })).toBeVisible();
  await expect(progress).toHaveJSProperty('value', 2);
  await expect(ready).toBeHidden();
  await publish('projects', 4);
  await expect(artifact.getByText('4 of 6 assignments reviewed', { exact: true })).toBeVisible();
  await expect(progress).toHaveJSProperty('value', 4);
  await expect(progress).toHaveJSProperty('max', 8);
  await expect(evidence.getByText('4 / 8', { exact: true })).toBeVisible();
  await expect(tab('users')).toHaveAccessibleDescription('Reviewed');
  await expect(projects).toHaveAccessibleDescription('Reviewed');
  await expect(projects).toHaveAttribute('aria-selected', 'true');
  await expect(row.locator('td[data-column-key=workspace] .task-table-value')).toHaveText('workspaces-1');
  await expect(ready).toBeHidden();
  expect(await progressOffset(), 'The removed neutral row no longer reserves space above progress')
    .toBeLessThanOrEqual(originalOffset - readyHeight + 1);
  await expect(disclosure).toBeFocused();
  expect(await progress.evaluate((node, prior) => node === prior, exactProgress)).toBe(true);
  expect(await disclosure.evaluate((node, prior) => node === prior, exactTrigger)).toBe(true);
  expect(await row.evaluate((node, prior) => node === prior, originalRow)).toBe(true);
  expect(await cues()).toEqual([]);

  const result = 'Users and Projects review recorded';
  host.setInput('result', { status: 'success', label: result });
  await host.publish();
  await expect(evidence.getByRole('status')).toHaveText(result);
  await expect(disclosure).toBeFocused();
  const expectedCues = motion === 'off' ? [] : [{ title: result, outgoing: false, duration: motion === 'reduced' ? 80 : 220, opacity: [.65, 1] }];
  await expect.poll(cues).toEqual(expectedCues);
  await expect(evidence.locator('.task-status-outgoing')).toHaveCount(0);
  await expect(ready).toBeHidden();
  expect(await cues()).toEqual(expectedCues);

  const list = evidence.getByRole('list', { name: 'Rows by table', exact: true });
  await expect(list.locator('li span')).toHaveText([...migrationTables]);
  await expect(list.locator('li strong')).toHaveText(['2', '2', '2', '2']);
  await expect(evidence.getByRole('heading', { name: 'Recorded events', exact: true })).toBeVisible();
  await expect(evidence.getByText('Review source schema', { exact: true })).toBeVisible();
  const chartSource = evidence.locator('.migration-chart-source summary');
  await chartSource.press('Enter');
  await expect(chartSource).toBeFocused();
  const countSource = host.snapshot.data.find(input => input.id === 'input-counts')!.value;
  await expect(evidence.locator('.migration-chart-source pre')).toBeVisible();
  expect(JSON.parse(await evidence.locator('.migration-chart-source pre').innerText())).toEqual(countSource);
  const sql = artifact.getByRole('button', { name: 'Inspect SQL', exact: true });
  await sql.press('Enter');
  await expect(sql).toBeFocused();
  const sqlSource = host.snapshot.data.find(input => input.id === 'input-migrationSql')!.value;
  await expect(artifact.locator('.code-block code')).toHaveText(String(sqlSource));
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await expect(projects).toHaveAttribute('aria-selected', 'true');
  expect(host.commands.filter(command => command.type === 'action.submit' || command.type === 'operation.approve')).toEqual([]);
});

test('desktop compact migration evidence distinguishes conflicting sources from completed review', async ({ page }) => {
  const { artifact, tab, publish, host } = await openStockMigration(page, 'off');
  const evidence = artifact.locator('.migration-evidence');
  const disclosure = evidence.getByRole('button', { name: 'Migration evidence', exact: true });
  const ready = evidence.getByText(migrationReady, { exact: true });
  const progress = evidence.getByRole('progressbar', { name: 'Reviewed records', exact: true });
  await disclosure.press('Enter');
  await expect(ready).toBeVisible();
  await publish('workspaces', 0);
  await expect(tab('workspaces')).toHaveAccessibleDescription('Reviewed');
  await expect(progress).toHaveJSProperty('value', 2);
  await expect(artifact.getByText('0 of 6 assignments reviewed', { exact: true })).toBeVisible();
  await expect(ready).toBeVisible();

  await publish('users', 2);
  await expect(progress).toHaveJSProperty('value', 4);
  await expect(ready).toBeHidden();
  const getInput = (binding: string) => host.snapshot.data.find(input => input.id === `input-${binding}`)!.value;
  const tabs = getInput('migrationTabs') as { status: string; detail: string; items: { label: string; status: string }[] };
  const disagree = [
    ['count', 9],
    ['progress', 3],
    ['counts', migrationTables.map(name => ({ name, value: name === 'users' ? 1 : name === 'messages' ? 3 : 2 }))],
    ['migrationTabs', { ...tabs, items: tabs.items.map(item => item.label === 'projects' ? { ...item, label: 'different projects' } : item) }],
    ['migrationTabs', { ...tabs, detail: 'Compare reviewed assignments with the supplied source' }],
  ] as const;
  for (const [binding, value] of disagree) {
    const valid = getInput(binding);
    host.setInput(binding, value);
    await host.publish();
    await expect(ready, `Retain supplied status when ${binding} differs`).toBeVisible();
    host.setInput(binding, valid);
    await host.publish();
    await expect(ready, `Reapply the compact evidence when ${binding} matches`).toBeHidden();
  }
  const neutral = getInput('result');
  const customDetail = 'Check the published review before relying on assignment totals.';
  host.setInput('result', { status: 'neutral', label: migrationReady, detail: customDetail });
  await host.publish();
  await expect(ready).toBeVisible();
  await expect(evidence.getByText(customDetail, { exact: true })).toBeVisible();
  const operation = { operationId: 'recorded-local-review', status: 'succeeded', description: 'Supplied operation receipt', result: { reviewed: 4 } };
  host.setInput('result', operation);
  await host.publish();
  await expect(evidence.getByRole('status')).toHaveText(operation.description);
  const receipt = evidence.locator('.task-status-receipt summary');
  await receipt.press('Enter');
  await expect(receipt).toBeFocused();
  expect(JSON.parse(await evidence.locator('.task-status-receipt pre').innerText())).toEqual(operation);
  await receipt.press('Enter');
  await disclosure.focus();
  host.setInput('result', neutral);
  await host.publish();
  await expect(ready).toBeHidden();

  await publish('projects', 4);
  await expect(progress).toHaveJSProperty('value', 6);
  await expect(ready).toBeHidden();
  await publish('messages', 6);
  await expect(progress).toHaveJSProperty('value', 8);
  await expect(artifact.getByText('6 of 6 assignments reviewed', { exact: true })).toBeVisible();
  for (const name of migrationTables) await expect(tab(name)).toHaveAccessibleDescription('Reviewed');
  await expect(ready, 'The obsolete ready message must not reappear at coherent completion').toBeHidden({ timeout: 1500 });
  await expect(disclosure).toBeFocused();

  host.setInput('progress', 7);
  await host.publish();
  await expect(evidence.getByText('7 / 8', { exact: true })).toBeVisible();
  await expect(ready).toBeVisible();
  host.setInput('progress', 8);
  await host.publish();
  await expect(evidence.getByText('8 / 8', { exact: true })).toBeVisible();
  await expect(ready).toBeHidden();
  const completed = 'Workspace assignment review recorded as complete';
  host.setInput('result', { status: 'success', label: completed });
  await host.publish();
  await expect(evidence.getByRole('status')).toHaveText(completed);
  await expect(ready).toBeHidden();
  await expect(disclosure).toBeFocused();
  expect(host.commands.filter(command => command.type === 'action.submit' || command.type === 'operation.approve')).toEqual([]);
});

test('desktop compact migration evidence keeps ready when a reviewed table has no assignment column', async ({ page }) => {
  const { artifact, tab, panel, publish, host } = await openStockMigration(page, 'off', { projectAssignments: false });
  const evidence = artifact.locator('.migration-evidence');
  const disclosure = evidence.getByRole('button', { name: 'Migration evidence', exact: true });
  const ready = evidence.getByText(migrationReady, { exact: true });
  const progress = evidence.getByRole('progressbar', { name: 'Reviewed records', exact: true });
  await expect(panel('projects').getByRole('columnheader')).toHaveText(['id', 'name']);
  await disclosure.press('Enter');
  await expect(ready).toBeVisible();
  await publish('projects', 2);
  await expect(tab('projects')).toHaveAccessibleDescription('Reviewed');
  await expect(progress).toHaveJSProperty('value', 2);
  await expect(progress).toHaveJSProperty('max', 8);
  await expect(evidence.getByText('2 / 8', { exact: true })).toBeVisible();
  await expect(ready, 'A reviewed table without an authored workspace relationship is insufficient').toBeVisible({ timeout: 1500 });
  await expect(disclosure).toBeFocused();

  await publish('users', 4);
  await expect(tab('users')).toHaveAccessibleDescription('Reviewed');
  await expect(evidence.getByText('4 / 8', { exact: true })).toBeVisible();
  await expect(ready).toBeHidden();
  await expect(disclosure).toBeFocused();
  expect(host.commands.filter(command => command.type === 'action.submit' || command.type === 'operation.approve')).toEqual([]);
});

async function watchMigrationTabMotion(page: Page) {
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    const cues: { name: string; opacity: number[]; duration: number }[] = [];
    Object.assign(window, { migrationTabCues: cues });
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches('.task-tab-panel') && animation.effect instanceof KeyframeEffect) {
        const tab = document.getElementById(this.getAttribute('aria-labelledby') ?? '');
        cues.push({ name: tab?.querySelector('.task-tab-label')?.textContent ?? '',
          opacity: animation.effect.getKeyframes().map(frame => Number(frame.opacity)),
          duration: Number(animation.effect.getTiming().duration) });
      }
      return animation;
    };
  });
  return () => page.evaluate(() =>
    (window as unknown as { migrationTabCues: { name: string; opacity: number[]; duration: number }[] }).migrationTabCues);
}

async function changedMarkerPixels(page: Page, idle: Buffer, running: Buffer) {
  return page.evaluate(async screenshots => {
    const pixels = async (encoded: string) => {
      const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const [before, after] = await Promise.all(screenshots.map(pixels));
    let changed = 0;
    for (let index = 0; index < before.length; index += 4) {
      const delta = Math.max(...[0, 1, 2].map(channel => Math.abs(before[index + channel]! - after[index + channel]!)));
      if (delta > 8) changed++;
    }
    return changed;
  }, [idle.toString('base64'), running.toString('base64')]);
}

for (const motion of ['full', 'reduced', 'off'] as const) {
  test(`desktop stock migration anchors Projects while another table accepts (${motion})`, async ({ page }) => {
    const cellCues = await watchMigrationCellMotion(page);
    const tabCues = await watchMigrationTabMotion(page);
    const { artifact, tab, panel, publish, host } = await openStockMigration(page, motion);
    const projects = tab('projects');
    const table = panel('projects').getByRole('table');
    const row = table.locator('tr[data-row-id="projects-1"]');
    const map = artifact.locator('.task-map-layout');
    const marker = artifact.locator('.migration-running-status[role=status]');
    const slots = migrationTables.map(name => tab(name).locator('.task-tab-status-slot'));
    const geometry = () => Promise.all([projects, table, row, map, ...slots].map(target => target.boundingBox()));
    await expect(row).toContainText('NULL');
    await expect(marker).toHaveText('');
    await expect(projects).toHaveAccessibleDescription('Awaiting review');
    await page.evaluate(() => document.fonts.ready);
    await projects.focus();
    const mounted = await Promise.all([projects, table, row, map, marker, ...slots].map(target => target.elementHandle()));
    const before = await geometry();
    expect(before.slice(4).map(box => box?.width)).toEqual([14, 14, 14, 14]);
    const markerBox = (await marker.boundingBox())!;
    const idleMarker = await page.screenshot({ clip: markerBox });

    await publish('users', 2);
    await expect(artifact.getByText('2 of 6 assignments reviewed', { exact: true })).toBeVisible();
    await expect(tab('users')).toHaveAccessibleDescription('Reviewed');
    await expect(projects).toHaveAccessibleDescription('Awaiting review');
    await expect(projects).toHaveAttribute('aria-selected', 'true');
    await expect(projects).toBeFocused();
    await expect(row).toContainText('NULL');
    expect(await geometry()).toEqual(before);
    await expect(artifact.getByText('Inspect the accepted assignments', { exact: true })).toHaveCount(0);
    await expect(marker).toHaveText('Review in progress');
    const spinner = marker.locator('svg');
    await expect(spinner).toBeVisible();
    const spinnerBox = (await spinner.boundingBox())!;
    const projectsBox = before[0]!;
    expect(spinnerBox.y).toBeGreaterThanOrEqual(projectsBox.y);
    expect(spinnerBox.y + spinnerBox.height).toBeLessThanOrEqual(projectsBox.y + projectsBox.height);
    expect(await spinner.evaluate(node => node.getAnimations().some(animation => animation.playState === 'running'))).toBe(motion === 'full');
    expect(await marker.boundingBox()).toEqual(markerBox);
    const runningMarker = await page.screenshot({ clip: markerBox });
    expect(await changedMarkerPixels(page, idleMarker, runningMarker), 'The live icon visibly paints in the same tab-line region').toBeGreaterThanOrEqual(12);
    expect(await cellCues()).toEqual([]);
    expect(await tabCues()).toEqual([]);

    await publish('projects', 4);
    const workspace = row.locator('td[data-column-key="workspace"]');
    await expect(workspace.locator('.task-table-before')).toHaveText('NULL');
    await expect(workspace.locator('.task-table-value')).toHaveText('workspaces-1');
    await expect(tab('projects')).toHaveAccessibleDescription('Reviewed');
    await expect(projects).toBeFocused();
    expect(await projects.boundingBox()).toEqual(projectsBox);
    const expectedCells = motion === 'full'
      ? ['projects-1:highlight', 'projects-1:value', 'projects-2:highlight', 'projects-2:value']
      : [];
    expect((await cellCues()).sort()).toEqual(expectedCells.sort());
    expect(await tabCues()).toEqual([]);

    await publish('workspaces', 4);
    await expect(tab('workspaces')).toHaveAccessibleDescription('Reviewed');
    await publish('messages', 6);
    await expect(artifact.getByText('6 of 6 assignments reviewed', { exact: true })).toBeVisible();
    await expect(marker).toHaveText('');
    await expect(spinner).toHaveCount(0);
    await expect(artifact.getByText('All supplied assignments reviewed', { exact: true })).toHaveCount(0);
    await expect(projects).toBeFocused();
    for (const name of migrationTables) await expect(tab(name)).toHaveAccessibleDescription('Reviewed');
    const final = await geometry();
    expect(final[0]).toEqual(projectsBox);
    expect(final.slice(4)).toEqual(before.slice(4));
    const persisted = await Promise.all([projects, table, row, map, marker, ...slots].map((target, index) =>
      target.evaluate((node, previous) => node === previous, mounted[index])));
    expect(persisted).toEqual(mounted.map(() => true));
    expect((await cellCues()).sort()).toEqual(expectedCells);

    await projects.press('ArrowRight');
    await expect(tab('messages')).toBeFocused();
    await expect(tab('messages')).toHaveAttribute('aria-selected', 'true');
    await expect(panel('messages').locator('tr[data-row-id="messages-1"] td[data-column-key="workspace"] .task-table-value')).toHaveText('workspaces-1');
    expect(await tabCues()).toEqual(motion === 'full' ? [{ name: 'messages', opacity: [.84, 1], duration: 140 }] : []);
    expect((await cellCues()).sort()).toEqual(expectedCells);
    expect(host.commands.filter(command => command.type === 'action.submit' || command.type === 'operation.approve')).toEqual([]);
  });
}

test('desktop migration retains the authored status header for custom running copy', async ({ page }) => {
  const { artifact, tab, panel, publish, host } = await openStockMigration(page, 'off');
  const projects = tab('projects');
  await projects.focus();
  await publish('users', 2, 'Compare the accepted figures with the supplied source.');
  await expect(artifact.locator('.task-tabs-operation-header')).toContainText('Compare the accepted figures with the supplied source.');
  await expect(artifact.getByText('Review in progress', { exact: true })).toHaveCount(0);
  await expect(projects).toBeFocused();
  await expect(projects).toHaveAttribute('aria-selected', 'true');
  await expect(panel('projects').getByRole('cell', { name: 'NULL', exact: true }).first()).toBeVisible();
  expect(host.commands.filter(command => command.type === 'action.submit' || command.type === 'operation.approve')).toEqual([]);
});

test('desktop migration keeps the painted progress icon on its pinned tab row', async ({ page }) => {
  const { artifact, tab, publish, host } = await openStockMigration(page, 'off');
  const firstMessage = host.snapshot.messages[0]!;
  const created = Date.parse(firstMessage.createdAt);
  for (let index = 1; index <= 14; index++) {
    host.snapshot.messages.push({ ...firstMessage, id: `migration-context-${index}`, role: 'assistant',
      content: `Migration review context ${index}. Keep the supplied workspace records available for inspection.`,
      createdAt: new Date(created + index * 1000).toISOString() });
  }
  await host.publish();
  await expect(page.locator('[data-message-id="migration-context-14"]')).toBeAttached();

  const row = artifact.locator('.migration-record-tabs');
  const header = artifact.locator(':scope > .artifact-header');
  const marker = row.locator('.migration-running-status[role=status]');
  const scroll = page.locator('.conversation-scroll').filter({ has: artifact });
  await expect(row).toBeAttached();
  const pinnedTop = await scroll.evaluate(node => {
    node.scrollTo({ top: 0, behavior: 'instant' });
    const row = node.querySelector('.migration-record-tabs')!;
    const header = row.closest('.artifact')!.querySelector(':scope > .artifact-header')!;
    const start = row.getBoundingClientRect().top - node.getBoundingClientRect().top
      - header.getBoundingClientRect().height;
    node.scrollTo({ top: start + 32, behavior: 'instant' });
    return node.scrollTop;
  });
  expect(pinnedTop).toBeGreaterThan(0);
  const align = async () => {
    const sticky = (await row.boundingBox())!;
    const title = (await header.boundingBox())!;
    return Math.abs(sticky.y - title.y - title.height);
  };
  await expect.poll(align).toBeLessThanOrEqual(2);
  const pinned = (await row.boundingBox())!;
  await scroll.evaluate(node => node.scrollTo({ top: node.scrollTop + 20, behavior: 'instant' }));
  await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBeGreaterThan(pinnedTop + 10);
  await expect.poll(async () => (await row.boundingBox())!.y).toBeCloseTo(pinned.y, 0);

  await tab('projects').evaluate(node => (node as HTMLButtonElement).focus({ preventScroll: true }));
  const markerBox = (await marker.boundingBox())!;
  const idleMarker = await page.screenshot({ clip: markerBox });
  await publish('users', 2);
  await expect(marker).toHaveText('Review in progress');
  await expect(tab('projects')).toBeFocused();
  expect(await row.boundingBox()).toEqual(pinned);
  expect(await marker.boundingBox()).toEqual(markerBox);
  const spinner = (await marker.locator('svg').boundingBox())!;
  expect(spinner.y).toBeGreaterThanOrEqual(pinned.y);
  expect(spinner.y + spinner.height).toBeLessThanOrEqual(pinned.y + pinned.height);
  const runningMarker = await page.screenshot({ clip: markerBox });
  expect(await changedMarkerPixels(page, idleMarker, runningMarker)).toBeGreaterThanOrEqual(12);
  expect(host.commands.filter(command => command.type === 'action.submit' || command.type === 'operation.approve')).toEqual([]);
});
