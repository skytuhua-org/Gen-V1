import { test, expect, type Page } from '@playwright/test';
import { branchGraphData, branchGraphSpec, growingQaSpec, linkedMapData, linkedMapSpec, migrationTableSpec, serveTaskFixture, taskFixture } from './task-interface-fixture';
import { validateSurface } from '../../packages/ui-catalog';
import { mkdir, writeFile } from 'node:fs/promises';
import { openApp } from './app-ready';
import { taskDesignScenes } from '../../scripts/task-design-scenes';

test('settings writes broadcast a named workspace event and refresh the app', async ({ page }) => {
  const snapshot = taskFixture(branchGraphSpec('vertical'), { graph: branchGraphData });
  snapshot.settings.theme = 'light';
  await serveTaskFixture(page, snapshot);
  await openApp(page);
  await expect(page.locator('.task-graph')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  const frames = await page.evaluateHandle(after => {
    const received: { name: string; lastEventId: string; data: unknown }[] = [];
    const stream = new EventSource(`/api/events?after=${after}`);
    const record = (event: Event) => {
      const frame = event as MessageEvent<string>;
      received.push({ name: frame.type, lastEventId: frame.lastEventId, data: JSON.parse(frame.data) });
    };
    stream.addEventListener('workspace', record);
    stream.onmessage = record;
    return received;
  }, snapshot.seq);
  const receipt = await page.evaluate(async () => {
    const response = await fetch('/api/commands', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'fixture-settings', type: 'settings.update', payload: { theme: 'dark' } }),
    });
    return response.json();
  });
  expect(receipt).toEqual({ commandId: 'fixture-settings', seq: snapshot.seq, result: {} });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await frames.jsonValue()).toEqual([{
    name: 'workspace', lastEventId: String(snapshot.seq),
    data: {
      seq: snapshot.seq, id: expect.any(String), type: 'settings.update', threadId: null,
      payload: { result: snapshot.settings }, occurredAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    },
  }]);
});

test('a workspace stream error refreshes the snapshot and resumes named updates', async ({ page }) => {
  const snapshot = taskFixture(branchGraphSpec('vertical'), { graph: branchGraphData });
  const fixture = await serveTaskFixture(page, snapshot);
  let bootstraps = 0;
  let releaseBootstrap!: () => void;
  const renew = new Promise<void>(resolve => { releaseBootstrap = resolve; });
  await page.route('**/api/bootstrap', async route => {
    if (++bootstraps > 1) await renew;
    await route.fallback();
  });

  await openApp(page);
  const graph = page.locator('.task-graph');
  await expect(graph).toHaveAttribute('data-orientation', 'vertical');
  const reconnecting = page.getByTitle('Reconnecting', { exact: true });
  await expect(reconnecting).toHaveCount(0);
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('task-fixture-disconnect')));
    await expect(reconnecting).toBeVisible();
    snapshot.artifacts[0].spec = branchGraphSpec('horizontal');
    snapshot.artifacts[0].revision++;
    await fixture.publish();
    await expect(graph).toHaveAttribute('data-orientation', 'vertical');
  } finally {
    releaseBootstrap();
  }
  await expect(graph).toHaveAttribute('data-orientation', 'horizontal');
  await expect(reconnecting).toHaveCount(0);
  expect(bootstraps).toBe(2);

  snapshot.artifacts[0].spec = branchGraphSpec('vertical');
  snapshot.artifacts[0].revision++;
  await fixture.publish();
  await expect(graph).toHaveAttribute('data-orientation', 'vertical');
});

test('vertical history and horizontal lanes are distinct accessible source views', async ({ page }) => {
  const fixture = await serveTaskFixture(page, taskFixture(branchGraphSpec('vertical'), { graph: branchGraphData }));
  await page.goto('/');
  await expect(page.locator('.task-graph')).toHaveAttribute('data-orientation', 'vertical');
  await expect(page.locator('.task-node-hash').first()).toHaveText('7fe91ac');
  await page.getByRole('button', { name: /Keep retries ordered/ }).focus();
  await expect(page.getByRole('tooltip').filter({ hasText: 'Current' })).toBeVisible();
  await expect(page.getByRole('tooltip').filter({ hasText: 'Current' })).toContainText('await retry(source)');
  const vertical = await page.locator('.task-graph-dot').evaluateAll(nodes => nodes.map(node => ({ x: node.getBoundingClientRect().x, y: node.getBoundingClientRect().y })));
  expect(vertical[2].y).toBeGreaterThan(vertical[0].y + 40);
  fixture.snapshot.artifacts[0].spec = branchGraphSpec('horizontal'); fixture.snapshot.artifacts[0].revision++; await fixture.publish();
  await expect(page.locator('.task-graph')).toHaveAttribute('data-orientation', 'horizontal');
  await expect.poll(async () => {
    const horizontal = await page.locator('.task-graph-dot').evaluateAll(nodes => nodes.map(node => ({ x: node.getBoundingClientRect().x, y: node.getBoundingClientRect().y })));
    return horizontal[2].x - horizontal[0].x;
  }).toBeGreaterThan(100);
  await page.getByRole('button', { name: /Keep retries ordered/ }).click();
  await expect.poll(() => fixture.snapshot.userStates[0].values.selectedCommit).toBe('topic');
});

test('progressive Q&A keeps branches, edit identity and focus while deduplicating pending actions', async ({ page }) => {
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const snapshot = taskFixture(structuredClone(growingQaSpec), { answer: { status: 'idle' } });
  const fixture = await serveTaskFixture(page, snapshot, async command => {
    if (command.payload.actionId === 'expand') await gate;
    if (command.payload.actionId === 'ask') {
      const question = (command.payload.payload as { question: string }).question;
      const spec = structuredClone(snapshot.artifacts[0].spec!);
      spec.elements.history.children!.push('newRoot');
      spec.elements.newRoot = { type: 'Disclosure', props: { title: question, stateKey: 'newQuestionOpen', defaultOpen: true, text: 'Choose Friday while reviewing the destination, before confirming.' } };
      snapshot.artifacts[0].spec = spec; snapshot.artifacts[0].revision++;
    }
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Can delivery be split?', exact: true }).click();
  await expect(page.locator('.disclosure-pending')).toBeVisible();
  await page.getByRole('button', { name: 'Can delivery be split?', exact: true }).click();
  await page.getByRole('button', { name: 'Can delivery be split?', exact: true }).click();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'action.submit').length).toBe(1);
  await page.getByRole('textbox', { name: 'Destination note' }).fill('Keep the labels separate');
  await page.getByRole('textbox', { name: 'Destination note' }).focus();
  const identity = await page.getByRole('textbox', { name: 'Destination note' }).evaluate(node => { (node as HTMLInputElement).dataset.identity = 'retained'; return node.dataset.identity; });
  fixture.setInput('answer', { status: 'pending', answer: 'Yes. Choose a destination' }); await fixture.publish();
  await expect(page.getByText('Yes. Choose a destination', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Destination note' })).toBeFocused();
  fixture.setInput('answer', { status: 'ready', answer: 'Yes. Choose a destination for each package before confirming.' }); await fixture.publish(); release();
  await expect(page.getByText('Yes. Choose a destination for each package before confirming.', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Destination note' })).toHaveAttribute('data-identity', identity!);
  await expect(page.getByRole('textbox', { name: 'Destination note' })).toHaveValue('Keep the labels separate');
  await page.getByRole('button', { name: 'Can each destination use a different date?' }).click();
  await page.getByRole('button', { name: 'Where can I see the final fee?' }).click();
  await expect(page.getByText('Yes, choose a date for each destination before confirming.')).toBeVisible();
  await expect(page.getByText('Your confirmation shows the fee before you submit.')).toBeVisible();
  const question = page.getByRole('textbox', { name: 'Ask another question' });
  // Measure both controls in the same frame while the answer-region height
  // is animating; separate protocol calls observe different layout positions.
  const { fieldBox, submitBox } = await question.evaluate(input => {
    const field = input.getBoundingClientRect(), submit = input.closest('form')!.querySelector('button[type=submit]')!.getBoundingClientRect();
    return { fieldBox: { y: field.y, height: field.height }, submitBox: { y: submit.y, height: submit.height, width: submit.width } };
  });
  expect(submitBox!.y + submitBox!.height).toBeLessThanOrEqual(fieldBox!.y + fieldBox!.height);
  expect(submitBox!.width).toBeLessThan(45);
  await question.fill('Could the package wait until Friday?');
  await question.dispatchEvent('compositionstart');
  await question.press('Enter');
  expect(fixture.commands.filter(command => command.type === 'action.submit' && command.payload.actionId === 'ask')).toHaveLength(0);
  await question.dispatchEvent('compositionend');
  await question.press('Enter');
  await expect.poll(() => fixture.commands.filter(command => command.type === 'action.submit' && command.payload.actionId === 'ask').length).toBe(1);
  await expect(question).toBeFocused(); await expect(question).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Could the package wait until Friday?' })).toBeVisible();
  await expect(page.getByText('Choose Friday while reviewing the destination, before confirming.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Destination note' })).toHaveValue('Keep the labels separate');
});

test('a pending question cannot duplicate or erase a newer draft and source errors can retry', async ({ page }) => {
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const snapshot = taskFixture(growingQaSpec, { answer: { status: 'error', error: 'The delivery source needs another attempt.' } });
  const fixture = await serveTaskFixture(page, snapshot, async command => {
    if (command.payload.actionId === 'ask') await gate;
    if (command.payload.actionId === 'expand') { snapshot.data[0].value = { status: 'ready', answer: 'Use a separate destination for each package.' }; snapshot.data[0].revision++; }
  });
  await page.goto('/'); await page.getByRole('button', { name: 'Can delivery be split?', exact: true }).click();
  await expect(page.getByRole('status').filter({hasText:'The delivery source needs another attempt.'})).toContainText('The delivery source needs another attempt.');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Use a separate destination for each package.')).toBeVisible();
  const question = page.getByRole('textbox', { name: 'Ask another question' });
  await question.fill('Can I change the date?'); await question.press('Enter');
  await expect(page.locator('.surface-form button[type=submit]')).toBeDisabled();
  await expect(page.locator('.surface-form button[type=submit]')).toContainText('Saving…');
  // Busy feedback precedes draft flush and HTTP delivery. The pending input is
  // disabled, so it cannot duplicate the action or accrue a conflicting draft.
  await expect.poll(() => fixture.commands.filter(command => command.type === 'action.submit' && command.payload.actionId === 'ask').length).toBe(1);
  await expect(question).toBeDisabled();
  expect(fixture.commands.filter(command => command.type === 'action.submit' && command.payload.actionId === 'ask')).toHaveLength(1);
  release(); await expect(page.getByRole('button', { name: 'Ask question', exact: true })).toBeDisabled();
  await expect(question).toBeEnabled(); await expect(question).toHaveValue(''); await expect(question).toBeFocused();
  await question.fill('A newer question I am still writing');
  await expect(question).toHaveValue('A newer question I am still writing');
  await expect(page.getByRole('button', { name: 'Ask question', exact: true })).toBeEnabled();
});

test('a differently worded nested composition uses the same registry without scenario routing', async ({ page }) => {
  const novel = { root: 'review', elements: {
    review: { type: 'Stack', props: { gap: 'md' }, children: ['intro', 'views'] },
    intro: { type: 'Text', props: { text: 'Choose a studio visit, then inspect the related release.', size: 'sm' } },
    views: { type: 'Tabs', props: { labels: ['Visit plan', 'Release notes'], stateKey: 'novelTab' }, children: ['place', 'notes'] },
    place: { type: 'MapView', props: { dataBinding: 'destinations', stateKey: 'placeChoice', label: 'A different visit plan' } },
    notes: { type: 'Stack', props: { gap: 'sm' }, children: ['network', 'explanation'] },
    network: { type: 'RelationshipGraph', props: { dataBinding: 'releases', orientation: 'horizontal', label: 'Collection dependencies' } },
    explanation: { type: 'Disclosure', props: { stateKey: 'whyOpen', title: 'Why visit the print room first?', text: 'Its samples inform the later ceramics discussion.' }, children: ['nested'] },
    nested: { type: 'Disclosure', props: { stateKey: 'bringOpen', title: 'What should I bring?', text: 'Bring the accepted sample list.' } },
  } };
  expect(() => validateSurface(novel)).not.toThrow();
  await serveTaskFixture(page, taskFixture(novel, { destinations: linkedMapData, releases: branchGraphData })); await page.goto('/');
  await page.getByRole('button', { name: 'Next place' }).click(); await expect(page.getByRole('region', { name: 'Selected place' })).toContainText('Ceramics room');
  await page.getByRole('tab', { name: 'Release notes' }).click(); await expect(page.locator('.task-graph')).toHaveAttribute('data-orientation', 'horizontal');
  await page.getByRole('button', { name: 'Why visit the print room first?' }).click(); await page.getByRole('button', { name: 'What should I bring?' }).click(); await expect(page.getByText('Bring the accepted sample list.')).toBeVisible();
  await page.getByRole('tab', { name: 'Visit plan' }).click(); await expect(page.getByRole('region', { name: 'Selected place' })).toContainText('Ceramics room');
});

test('a linked map retains selected source identity through themes and sends a scoped feedback action', async ({ page }) => {
  const fixture = await serveTaskFixture(page, taskFixture(linkedMapSpec, { places: linkedMapData })); await page.goto('/');
  await expect(page.locator('.task-map')).toBeVisible();
  await page.getByRole('button', { name: 'Select Ceramics room', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Selected place' })).toContainText('3 Garden Lane');
  await page.getByRole('button', { name: 'Night', exact: true }).click();
  await expect(page.locator('.task-map')).toHaveAttribute('data-map-theme', 'night');
  await expect(page.getByRole('button', { name: 'Select Ceramics room', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Next place' }).click();
  await expect(page.getByRole('region', { name: 'Selected place' })).toContainText('Garden cafe');
  await page.getByRole('button', { name: 'Send feedback request' }).click();
  await expect.poll(() => fixture.commands.find(command => command.type === 'action.submit')?.payload.payload).toEqual({ scope: 'walking-plan', pointId: 'cafe' });
  await page.reload(); await expect(page.locator('.task-map')).toHaveAttribute('data-map-theme', 'night');
  await expect(page.getByRole('region', { name: 'Selected place' })).toContainText('Garden cafe');
  const carousel = page.locator('.task-map-carousel');
  await carousel.dispatchEvent('pointerdown', { pointerId: 9, pointerType: 'mouse' });
  await carousel.evaluate(node => { node.scrollLeft = node.clientWidth; });
  await expect(page.getByRole('region', { name: 'Selected place' })).toContainText('Ceramics room');
  await carousel.dispatchEvent('pointerup', { pointerId: 9, pointerType: 'mouse' });
  await expect(page.getByRole('button', { name: 'Select Ceramics room', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('an explicitly expanded table follows accepted changes locally until the user takes over', async ({ page }) => {
  const rows = Array.from({ length: 40 }, (_, index) => ({ id: `row-${index}`, name: `Person ${index + 1}`, workspace_id: index ? null : 'studio' }));
  const snapshot=taskFixture(migrationTableSpec, { rows, projects: [{ name: 'New collection' }], changes: { revision: 1, activeRowId: 'row-0', rows: [{ id: 'row-0', cells: [{ key: 'workspace_id', status: 'updated', before: null }] }] } });
  snapshot.artifacts[0].placement='expanded';
  const fixture = await serveTaskFixture(page, snapshot); await page.goto('/');
  await expect(page.locator('td[data-change="updated"]')).toHaveAttribute('data-before', 'null');
  const pageScroll = await page.locator('.conversation-scroll').evaluate(node => node.scrollTop);
  fixture.setInput('changes', { revision: 2, activeRowId: 'row-35', rows: [{ id: 'row-35', cells: [{ key: 'workspace_id', status: 'updated', before: null }] }] }); await fixture.publish();
  await expect.poll(() => page.locator('.task-table-scroll').first().evaluate(node => node.scrollTop)).toBeGreaterThan(200);
  expect(await page.locator('.conversation-scroll').evaluate(node => node.scrollTop)).toBe(pageScroll);
  await page.locator('.task-table-scroll').first().evaluate(node => { node.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true })); node.scrollTop = 0; });
  fixture.setInput('changes', { revision: 3, activeRowId: 'row-39', rows: [{ id: 'row-39', status: 'updated' }] }); await fixture.publish();
  await expect(page.locator('.task-table-scroll').first()).toHaveAttribute('data-following', 'false');
  await expect.poll(() => page.locator('.task-table-scroll').first().evaluate(node => node.scrollTop)).toBe(0);
  await page.getByRole('tab', { name: 'Projects', exact: true }).click(); await expect(page.getByText('New collection', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'People', exact: true }).click(); await expect(page.locator('.task-table-scroll').first()).toHaveAttribute('data-following', 'false');
});

test('capture one batched desktop, narrow and theme inspection of reusable task surfaces', async ({ page }) => {
  test.skip(process.env.HARNESS_CAPTURE_TASK_INTERFACES !== '1', 'Opt-in single batched visual inspection.');
  const correction = process.env.HARNESS_TASK_CAPTURE_CORRECTION === '1';
  const path = `.harness-task-interface-results/${correction ? 'visual-correction' : 'visual'}`; await mkdir(path, { recursive: true });
  const dense = { ...branchGraphData, nodes: Array.from({ length: 9 }, (_, index) => ({ id: `commit-${index}`, label: ['Merge into main', 'Keep retries ordered', 'Read current retry key', 'Rotate retry keys', 'Refresh work queue', 'Add consent state', 'Read queue expiry', 'Track completion events', 'Bump next version'][index], hash: ['7fe91ac', 'bf2c00d', 'a405ac3'][index % 3], author: ['Sam', 'Mira', 'Jules'][index % 3], time: `${index * 4}m`, lane: index > 4 ? 2 : index === 0 || index === 8 ? 0 : 1, status: index < 3 ? 'pending' : 'neutral', branch: index === 1 ? 'ordered-retries' : index === 5 ? 'consent-state' : undefined, dimmed: index === 8 })), edges: Array.from({ length: 8 }, (_, index) => ({ from: `commit-${index}`, to: `commit-${index + 1}`, status: index < 2 ? 'pending' : 'neutral' })) };
  const rows = Array.from({ length: 14 }, (_, index) => ({ id: `person-${index}`, name: ['Zoe Park', 'Omar Haddad', 'Ella Brooks', 'Kai Tanaka'][index % 4], workspace_id: index < 8 ? 'studio-collection' : null }));
  const scenarios = [
    { name: 'vertical', spec: branchGraphSpec('vertical'), inputs: { graph: dense }, values: {} },
    { name: 'horizontal', spec: branchGraphSpec('horizontal'), inputs: { graph: branchGraphData }, values: {} },
    { name: 'migration', spec: migrationTableSpec, inputs: { rows, projects: [{ name: 'New collection' }], changes: { revision: 1, activeRowId: 'person-5', rows: [{ id: 'person-5', cells: [{ key: 'workspace_id', status: 'updated', before: null }] }] } }, values: {} },
    { name: 'questions', spec: growingQaSpec, inputs: { answer: { status: 'ready', answer: 'Yes. Choose a destination for each package before confirming. Each destination can use its own delivery date.' } }, values: { deliveryOpen: true, datesOpen: true, costOpen: true } },
    { name: 'map', spec: linkedMapSpec, inputs: { places: linkedMapData }, values: { selectedPlace: 'ceramic' } },
  ];
  const metrics = [];
  for (const scenario of correction ? scenarios.filter(scenario => scenario.name === 'horizontal') : scenarios) {
    await page.unrouteAll({ behavior: 'wait' }); const snapshot = taskFixture(scenario.spec, scenario.inputs, scenario.values); await serveTaskFixture(page, snapshot);
    for (const variant of [{ width: 1536, height: 1000, theme: 'light' }, { width: 1280, height: 900, theme: 'dark' }, { width: 840, height: 900, theme: 'light' }, { width: 390, height: 844, theme: 'light' }] as const) {
      await page.setViewportSize({ width: variant.width, height: variant.height }); await page.emulateMedia({ colorScheme: variant.theme, reducedMotion: 'reduce' }); await page.goto('/');
      await expect(page.locator('.artifact-content')).toBeVisible(); await expect(page.locator('.save-state')).toHaveText('Saved'); await page.mouse.move(0, 0);
      const bounds = await page.evaluate(() => ({ pageOverflow: document.documentElement.scrollWidth > innerWidth, artifactWidth: document.querySelector('.artifact')!.getBoundingClientRect().width, proseWidth: document.querySelector('.message-content')!.getBoundingClientRect().width }));
      expect(bounds.pageOverflow).toBe(false);
      await page.screenshot({ path: `${path}/${scenario.name}-${variant.width}-${variant.theme}.png`, fullPage: true }); metrics.push({ scenario: scenario.name, ...variant, ...bounds });
    }
  }
  await writeFile(`${path}/manifest.json`, JSON.stringify({ provenance: 'Authored synthetic local renderer fixtures. No live model, GitHub, database, geographic provider, or external feedback delivery.', reducedMotion: true, references: ['merge-16.png', 'graph-14.png', 'migration-16.png', 'faq-24.png'], metrics }, null, 2));
});

test('map source disclosure hides blank source', async ({ page }) => {
  await serveTaskFixture(page, taskFixture(linkedMapSpec, { places: { ...linkedMapData, source: '   ' } }));
  await page.goto('/');
  await expect(page.locator('.task-map')).toBeVisible();
  await expect(page.locator('.task-map-source')).toHaveCount(0);
});

test('map source disclosure renders URL source as a link', async ({ page }) => {
  await serveTaskFixture(page, taskFixture(linkedMapSpec, { places: { ...linkedMapData, source: '  https://example.com/places ' } }));
  await page.goto('/');
  const details = page.locator('.task-map-source');
  await expect(details).toHaveCount(1);
  await details.locator('summary').click();
  const link = details.locator('a.task-map-source-link');
  await expect(link).toHaveText('https://example.com/places');
  await expect(link).toHaveAttribute('href', 'https://example.com/places');
  await expect(link).toHaveAttribute('target', '_blank');
});

test('map feedback confirmation follows the selected place and prevents repeat sends', async ({ page }) => {
  const fixture = await serveTaskFixture(page, taskFixture(linkedMapSpec, { places: linkedMapData })); await page.goto('/');
  await expect(page.locator('.task-map')).toBeVisible();
  const send = page.getByRole('button', { name: 'Send feedback request', exact: true });
  await send.click();
  await expect(page.locator('.task-map-feedback')).toHaveText('Feedback requested for Print studio.');
  await expect(page.getByRole('button', { name: 'Request sent', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Next place' }).click();
  await expect(page.getByRole('region', { name: 'Selected place' })).toContainText('Ceramics room');
  await expect(page.locator('.task-map-feedback')).toHaveCount(0);
  await expect(send).toBeEnabled();
  await page.getByRole('button', { name: 'Previous place' }).click();
  await expect(page.getByRole('region', { name: 'Selected place' })).toContainText('Print studio');
  await expect(page.locator('.task-map-feedback')).toHaveText('Feedback requested for Print studio.');
  await expect(page.getByRole('button', { name: 'Request sent', exact: true })).toBeDisabled();
  expect(fixture.commands.filter(command => command.type === 'action.submit')).toHaveLength(1);
});

async function openDesktopQuestions(page: Page) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  expect(await page.evaluate(() => devicePixelRatio)).toBe(1);
  await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
  await openApp(page);
}

test('the authored questions keep the root controls and use the full row for the answer', async ({ page }) => {
  const scene = taskDesignScenes().find(item => item.id === 'questions')!;
  const snapshot = taskFixture(scene.spec, scene.inputs, scene.values);
  const artifact = snapshot.artifacts[0];
  artifact.title = scene.title;
  artifact.actions.answer = { kind: 'agent' };
  const host = await serveTaskFixture(page, snapshot);
  await openDesktopQuestions(page);
  const nav = page.getByRole('navigation', { name: 'Questions', exact: true });
  const root = nav.getByRole('button', { name: 'How should retries work?', exact: true });
  const conflict = nav.getByRole('button', { name: 'What happens when a request conflicts?', exact: true });
  const followup = nav.getByRole('button', { name: 'When should the key change?', exact: true });
  const answer = page.getByRole('region', { name: 'Selected answer', exact: true });
  const code = answer.locator('.code-block code');
  await expect(root).toBeVisible();
  await expect(answer).toBeHidden();
  await expect(page.getByText('Select a question to read its answer.', { exact: true })).toHaveCount(0);
  const indexBefore = (await nav.boundingBox())!;
  const rootBefore = (await root.boundingBox())!;
  const conflictBefore = (await conflict.boundingBox())!;
  await root.press('Enter');
  await expect(root).toBeFocused();
  await expect(answer).toHaveAccessibleDescription('How should retries work?');
  const prose = 'Reuse the same idempotency key when retrying the same order. Inspect the recorded result before starting a different order.';
  host.setInput('retry', { status: 'ready', answer: prose, followupsPending: true });
  await host.publish();
  await expect(answer.getByText(prose, { exact: true })).toBeVisible();
  await expect(answer.getByRole('status', { name: 'Preparing related questions', exact: true })).toBeVisible();
  await expect(followup).toHaveCount(0);
  await expect(code).toBeVisible();
  expect(await code.textContent()).toBe('POST /orders\nIdempotency-Key: order-17');
  const codeNode = await code.elementHandle();
  const answerBox = (await answer.boundingBox())!;
  expect(await root.boundingBox()).toEqual(rootBefore);
  expect(await conflict.boundingBox()).toEqual(conflictBefore);
  expect(answerBox.x).toBeCloseTo(indexBefore.x, 0);
  expect(answerBox.width).toBeCloseTo(indexBefore.width, 0);
  expect(answerBox.y).toBeGreaterThanOrEqual(indexBefore.y + indexBefore.height);
  await expect(answer.getByRole('heading', { name: 'How should retries work?', exact: true })).toHaveCount(0);

  const followupText = 'Use a new key for a different order, not for another delivery attempt of the same order.';
  artifact.spec!.elements.followup = { type: 'Disclosure', props: { title: 'When should the key change?', stateKey: 'keyOpen', text: followupText } };
  artifact.spec!.elements.retry.children!.push('followup');
  artifact.revision++;
  host.setInput('retry', { status: 'ready', answer: prose });
  await host.publish();
  await expect(followup).toBeVisible();
  await expect(answer.getByRole('status', { name: 'Preparing related questions', exact: true })).toHaveCount(0);
  await expect(root).toBeFocused();
  expect((await followup.boundingBox())!.x).toBeGreaterThan(rootBefore.x);
  expect(await code.evaluate((node, previous) => node === previous, codeNode)).toBe(true);
  await page.keyboard.press('Tab');
  await expect(followup).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(followup).toBeFocused();
  await expect(followup).toHaveAttribute('aria-current', 'true');
  await expect(answer).toHaveAccessibleDescription('When should the key change? Follow-up to How should retries work?');
  await expect(answer.getByText(followupText, { exact: true })).toBeVisible();
  await expect(answer.getByText('Follow-up to How should retries work?', { exact: true })).toHaveCount(0);
  await expect(code).toBeHidden();
  await root.press('Enter');
  await expect(code).toBeVisible();
  expect(await code.evaluate((node, previous) => node === previous, codeNode)).toBe(true);
});

test('operation redesign keeps source question branches and the active answer after switching and reloading', async ({ page }) => {
  const spec = {root:'questions',elements:{
    questions:{type:'Stack',props:{presentation:'question-navigation',stateKey:'activeQuestion'},children:['retry','conflict']},
    retry:{type:'Disclosure',props:{title:'How do retries work?',stateKey:'retryOpen',dataBinding:'retry'},children:['followup']},
    followup:{type:'Disclosure',props:{title:'When should the key change?',stateKey:'keyOpen',text:'Use a new key for another order.'}},
    conflict:{type:'Disclosure',props:{title:'What causes a conflict?',stateKey:'conflictOpen',text:'A reused key can conflict.'}},
  }};
  const snapshot = taskFixture(spec,{retry:{status:'ready',answer:'Reuse the key for the same order.'}});
  const fixture = await serveTaskFixture(page,snapshot);
  await openDesktopQuestions(page);
  const questions = page.getByRole('navigation',{name:'Questions',exact:true});
  await expect(questions).toBeVisible();
  await questions.getByRole('button',{name:'When should the key change?',exact:true}).click();
  const answer=page.getByRole('region',{name:'Selected answer',exact:true});
  await expect(answer).toHaveAccessibleDescription('When should the key change? Follow-up to How do retries work?');
  await expect(answer.getByText('Follow-up to How do retries work?', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Reuse the key for the same order.',{exact:true})).toBeHidden();
  await expect(page.getByText('Use a new key for another order.',{exact:true})).toBeVisible();
  await questions.getByRole('button',{name:'What causes a conflict?',exact:true}).click();
  await expect(page.getByText('A reused key can conflict.',{exact:true})).toBeVisible();
  await expect(page.getByText('Reuse the key for the same order.',{exact:true})).toBeHidden();
  await expect.poll(()=>fixture.snapshot.userStates[0].values).toMatchObject({activeQuestion:'conflict',retryOpen:true,keyOpen:true});
  await page.reload();
  await expect(page.getByText('A reused key can conflict.',{exact:true})).toBeVisible();
  await expect(answer).toHaveAccessibleDescription('What causes a conflict?');
  const composer=page.getByRole('textbox',{name:'Message',exact:true});
  await composer.focus();
  const artifact=fixture.snapshot.artifacts[0];
  artifact.spec!.elements.latest={type:'Disclosure',props:{title:'Where is the original order?',stateKey:'latestOpen',defaultOpen:true,text:'Inspect the saved order before retrying.'}};
  artifact.spec!.elements.questions.children!.push('latest');
  artifact.revision++;
  await fixture.publish();
  await expect(page.getByText('Inspect the saved order before retrying.',{exact:true})).toBeVisible({timeout:6000});
  await expect(composer).toBeFocused();
  await expect(answer).toHaveAccessibleDescription('Where is the original order?');
  await questions.getByRole('button',{name:'How do retries work?',exact:true}).click();
  await expect(page.getByText('Reuse the key for the same order.',{exact:true})).toBeVisible();
  await expect(page.getByText('Use a new key for another order.',{exact:true})).toBeHidden();
  await questions.getByRole('button',{name:'When should the key change?',exact:true}).click();
  await expect(page.getByText('Use a new key for another order.',{exact:true})).toBeVisible();
});

async function watchQuestionAnswerCues(page: Page) {
  await page.addInitScript(() => {
    const answerCues: { duration: number; properties: string[] }[] = [];
    Object.assign(window, { answerCues });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches('.question-navigation-answer .disclosure-body') && Array.isArray(frames)) {
        answerCues.push({ duration: Number(animation.effect?.getTiming().duration), properties: [...new Set(frames.flatMap(frame => Object.keys(frame)))] });
      }
      return animation;
    };
  });
  return () => page.evaluate(() => (window as unknown as { answerCues: { duration: number; properties: string[] }[] }).answerCues);
}

for (const motion of ['full', 'reduced'] as const) {
  test(`desktop questions keep one pending request and cue only a new source answer with ${motion} motion`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion === 'reduced' ? 'reduce' : 'no-preference' });
    const cues = await watchQuestionAnswerCues(page);
    const snapshot = taskFixture({ root: 'questions', elements: {
      questions: { type: 'Stack', props: { presentation: 'question-navigation', stateKey: 'activeQuestion' }, children: ['retry', 'conflict'] },
      retry: { type: 'Disclosure', props: { title: 'How should retries work?', stateKey: 'retryOpen', dataBinding: 'retry', onOpenActionId: 'answer', payload: { questionId: 'retry' } } },
      conflict: { type: 'Disclosure', props: { title: 'What happens when a request conflicts?', stateKey: 'conflictOpen', text: 'Inspect the existing request first.' } },
    } }, { retry: { status: 'idle' } });
    snapshot.artifacts[0].actions.answer = { kind: 'agent' };
    let release!: () => void;
    const request = new Promise<void>(resolve => { release = resolve; });
    const fixture = await serveTaskFixture(page, snapshot, async () => { await request; return { accepted: true }; });
    await openDesktopQuestions(page);
    const nav = page.getByRole('navigation', { name: 'Questions', exact: true });
    const retry = nav.getByRole('button', { name: 'How should retries work?', exact: true });
    const conflict = nav.getByRole('button', { name: 'What happens when a request conflicts?', exact: true });
    const answer = page.getByRole('region', { name: 'Selected answer', exact: true });
    const prep = answer.getByText('Preparing an answer…', { exact: true });
    const ready = answer.getByText('Reuse the key for the same order.', { exact: true });
    const submissions = () => fixture.commands.filter(command => command.type === 'action.submit').map(({ payload }) => ({ actionId: payload.actionId, data: payload.payload }));
    await expect(nav).toBeVisible();
    await expect(answer).toBeHidden();
    expect((await retry.boundingBox())?.y).toBe((await conflict.boundingBox())?.y);
    expect(submissions()).toHaveLength(0);
    try {
      await retry.press('Enter');
      await expect(prep).toBeVisible();
      await expect(retry).toBeFocused();
      await expect.poll(submissions).toEqual([{ actionId: 'answer', data: { questionId: 'retry' } }]);
      await conflict.press('Enter');
      await expect(answer.getByText('Inspect the existing request first.', { exact: true })).toBeVisible();
      await retry.press('Enter');
      await expect(prep).toBeVisible();
      await expect(retry).toBeFocused();
      expect(submissions()).toHaveLength(1);
      expect(await cues()).toEqual([]);
      fixture.setInput('retry', { status: 'ready', answer: 'Reuse the key for the same order.' });
      await fixture.publish();
      await expect(ready).toBeVisible();
    } finally { release(); }
    expect(await cues()).toEqual([{ duration: motion === 'reduced' ? 80 : 140, properties: ['opacity'] }]);
    await conflict.press('Enter');
    await retry.press('Enter');
    await expect(ready).toBeVisible();
    expect(await cues()).toHaveLength(1);
    expect(submissions()).toHaveLength(1);
    await expect.poll(() => fixture.snapshot.userStates[0].values.activeQuestion).toBe('retry');
    await page.reload();
    await expect(ready).toBeVisible();
    await expect(retry).toHaveAttribute('aria-current', 'true');
    expect(await cues()).toEqual([]);
    expect(submissions()).toHaveLength(1);
  });
}

for (const shape of ['larger', 'deeper', 'ambiguous'] as const) {
  test(`desktop questions retain the established answer view for ${shape} branches`, async ({ page }) => {
    const { spec } = taskDesignScenes().find(item => item.id === 'questions')!;
    const elements = spec.elements;
    const append = (parent: string, id: string, title: string) => {
      (elements[parent].children ??= []).push(id);
      elements[id] = { type: 'Disclosure', props: { title, stateKey: `${id}Open`, text: 'Separate source detail.' } };
    };
    if (shape === 'larger') {
      append('questions', 'shipment', 'What happens when a shipment changes?');
      append('retry', 'cancel', 'When can the order be cancelled?');
      append('retry', 'confirm', 'When is the order confirmed?');
    } else if (shape === 'deeper') {
      append('retry', 'shipment', 'What happens when a shipment changes?');
      append('shipment', 'timing', 'When can delivery be rescheduled?');
    } else {
      append('retry', 'shipment', 'What happens when a request conflicts?');
    }
    await serveTaskFixture(page, taskFixture(spec, { retry: { status: 'ready', answer: 'Read the original order before retrying.' } }));
    await openDesktopQuestions(page);
    const nav = page.getByRole('navigation', { name: 'Questions', exact: true });
    await nav.getByRole('button', { name: 'How should retries work?', exact: true }).press('Enter');
    const answer = page.getByRole('region', { name: 'Selected answer', exact: true });
    await expect(answer.getByText('Read the original order before retrying.', { exact: true })).toBeVisible();
    await expect(answer.getByRole('heading', { name: 'How should retries work?', exact: true })).toBeVisible();
    const indexBox = (await nav.boundingBox())!;
    const answerBox = (await answer.boundingBox())!;
    expect(answerBox.y).toBeCloseTo(indexBox.y, 0);
    expect(answerBox.x).toBeGreaterThan(indexBox.x + indexBox.width);
    expect(await answer.locator('code').textContent()).toBe('POST /orders\nIdempotency-Key: order-17');
  });
}

test('operation redesign keeps the authored handoff in one editor through dock, float and local restoration', async ({ page }) => {
  const snapshot = taskFixture({root:'handoff',elements:{
    handoff:{type:'Document',props:{title:'Delivery handoff',presentation:'embedded',dataBinding:'handoff',editableStateKey:'handoffDraft'}},
  }},{handoff:'Review the supplied agreement.'});
  const fixture = await serveTaskFixture(page,snapshot);
  await openApp(page);
  const editor = page.getByRole('textbox',{name:'Document text',exact:true});
  await expect(editor).toHaveCount(0);
  await expect(page.locator('.document-window-prose').getByText('Review the supplied agreement.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Edit draft',exact:true}).click();
  await expect(editor).toBeEditable();
  await editor.fill('Keep the source with the agreement.');
  await expect.poll(()=>fixture.snapshot.userStates[0].values.handoffDraft).toMatchObject({text:'Keep the source with the agreement.'});
  const initial = await editor.elementHandle();
  await page.getByRole('button',{name:'Dock document',exact:true}).click();
  const panel = page.getByRole('region',{name:'Delivery handoff document window',exact:true});
  await expect(panel).toHaveAttribute('data-placement','docked');
  await panel.getByRole('button',{name:'Float document',exact:true}).click();
  await expect(panel).toHaveAttribute('data-placement','floating');
  await panel.getByRole('button',{name:'Return to handoff',exact:true}).click();
  await expect(panel).toHaveAttribute('data-placement','embedded');
  expect(await editor.evaluate((element,original)=>element===original,initial)).toBe(true);
  await expect(editor).toHaveValue('Keep the source with the agreement.');
  await page.getByRole('button',{name:'Preview draft',exact:true}).click();
  await expect(page.locator('.document-window-prose').getByText('Keep the source with the agreement.',{exact:true})).toBeVisible();
  await page.reload();
  await page.getByRole('button',{name:'Edit draft',exact:true}).click();
  await expect(editor).toHaveValue('Keep the source with the agreement.');
  expect(fixture.commands.some(command=>command.type==='action.submit')).toBe(false);
});

test('operation redesign keeps the lane move evidence beside its selected card', async ({ page }) => {
  const data={revision:'board-review-2',lanes:[{id:'ready',label:'Ready'},{id:'review',label:'In review'}],cards:[{id:'retry',laneId:'ready',title:'Keep retries ordered'}]};
  const fixture=await serveTaskFixture(page,taskFixture({root:'board',elements:{board:{type:'WorkflowBoard',props:{dataBinding:'work',stateKey:'board',actionId:'ask'}}}},{work:data}));
  await openApp(page);
  const selected=page.getByRole('button',{name:'Keep retries ordered',exact:true});
  await selected.click();
  await selected.press('Alt+ArrowRight');
  const proposal=page.getByRole('region',{name:'Proposed lane changes'});
  await expect(proposal).toContainText('Keep retries ordered');
  await expect(proposal).toContainText('Ready → In review');
  await expect(page.getByRole('region',{name:'In review',exact:true})).toContainText('Keep retries ordered');
  await page.getByRole('button',{name:'Send move proposal',exact:true}).click();
  await expect.poll(()=>fixture.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({sourceRevision:'board-review-2',moves:[{cardId:'retry',fromLaneId:'ready',toLaneId:'review'}]});
});

test('operation redesign reviews exact edited record values and reverts only the selected row', async ({ page }) => {
  const rows={columns:[{id:'quantity',label:'Quantity',type:'number'}],rows:[
    {id:'prints',label:'Prints',values:{quantity:4}},
    {id:'frames',label:'Frames',values:{quantity:2}},
  ]};
  const fixture=await serveTaskFixture(page,taskFixture({root:'records',elements:{records:{type:'EditableTable',props:{dataBinding:'data',stateKey:'edits',actionId:'ask'}}}},{data:rows}));
  await openApp(page);
  await page.getByRole('spinbutton',{name:'Prints · Quantity',exact:true}).fill('6');
  await page.getByRole('spinbutton',{name:'Frames · Quantity',exact:true}).fill('3');
  const table=page.locator('.editable-table');
  const proposal=table.getByRole('region',{name:'Proposed record changes'});
  const prints=proposal.getByRole('group',{name:'Prints'});
  const send=table.getByRole('button',{name:'Send changes for review',exact:true});
  await expect(prints).toContainText('4');
  await expect(prints).toContainText('6');
  const sendNode=await send.elementHandle();
  await prints.getByRole('button',{name:'Revert changes to Prints',exact:true}).click();
  await expect(page.getByRole('spinbutton',{name:'Prints · Quantity',exact:true})).toHaveValue('4');
  await expect(page.getByRole('spinbutton',{name:'Frames · Quantity',exact:true})).toHaveValue('3');
  await send.click();
  await expect.poll(()=>fixture.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({changes:[{rowId:'frames',columnId:'quantity',value:3}]});
  const receipt=table.getByRole('button',{name:'Sent for review',exact:true});
  await expect(receipt).toBeVisible();
  expect(await receipt.evaluate((node,original)=>node===original,sendNode)).toBe(true);
  await expect(table.getByRole('status')).toHaveText('1 change sent for review');
});

test('operation redesign selects only revision-matched architecture and trace evidence supplied for the card', async ({ page }) => {
  const spec={root:'work',elements:{
    work:{type:'Stack',props:{gap:'sm'},children:['board','inspector']},
    board:{type:'WorkflowBoard',props:{dataBinding:'board',stateKey:'board',related:{
      inspectorStateKey:'inspector',
      architecture:{dataBinding:'architecture',stateKey:'architecture',tabLabel:'Architecture'},
      trace:{dataBinding:'trace',stateKey:'trace',tabLabel:'Trace'},
    }}},
    inspector:{type:'Tabs',props:{labels:['Architecture','Trace'],stateKey:'inspector'},children:['graph','waterfall']},
    graph:{type:'ArchitectureCanvas',props:{dataBinding:'architecture',stateKey:'architecture',presentation:'compact'}},
    waterfall:{type:'TraceWaterfall',props:{dataBinding:'trace',stateKey:'trace'}},
  }};
  const fixture=await serveTaskFixture(page,taskFixture(spec,{
    board:{revision:'board-2',lanes:[{id:'ready',label:'Ready'}],cards:[
      {id:'grant',laneId:'ready',title:'Bound document grants',evidence:{architecture:{revision:'arch-2',nodeId:'parser'},trace:{revision:'trace-2',spanId:'validate'}}},
      {id:'unmapped',laneId:'ready',title:'Inspect retry ordering'},
    ]},
    architecture:{revision:'arch-2',layers:[{id:'boundary',label:'Boundary'}],nodes:[{id:'parser',layerId:'boundary',kind:'service',label:'Bounded parser'}],edges:[]},
    trace:{revision:'trace-2',spans:[{id:'request',name:'Import request',status:'ok',startMs:0,durationMs:100},{id:'validate',parentId:'request',name:'Validate grant',status:'ok',startMs:10,durationMs:20}]},
  },{trace:{query:'unrelated filter',status:'error',collapsedIds:['request'],zoom:2}}));
  await openApp(page);
  const card=page.getByRole('button',{name:'Bound document grants',exact:true});
  await card.click({timeout:6000});
  await page.getByRole('button',{name:'Inspect architecture: Bounded parser',exact:true}).click({timeout:6000});
  await expect(page.getByRole('button',{name:'Bounded parser',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'Inspect trace: Validate grant',exact:true}).click();
  await expect(page.getByRole('tab',{name:'Trace',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.getByRole('treeitem',{name:'Validate grant',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(card).toHaveAttribute('aria-pressed','true');
  await expect.poll(()=>fixture.snapshot.userStates[0].values.trace).toMatchObject({selectedId:'validate',sourceRevision:'trace-2',zoom:2});
  fixture.setInput('trace',{revision:'trace-3',spans:[{id:'validate',name:'Different source',status:'ok'}]});
  await fixture.publish();
  await expect(page.getByRole('button',{name:/Inspect trace:/})).toHaveCount(0);
  await page.getByRole('button',{name:'Inspect retry ordering',exact:true}).click();
  await expect(page.getByRole('button',{name:/Inspect architecture:/})).toHaveCount(0);
  expect(fixture.commands.some(command=>command.type==='action.submit')).toBe(false);
});

test('operation redesign submits the exact authored handoff when the user keeps it unedited', async ({ page }) => {
  const spec={root:'delivery',elements:{
    delivery:{type:'Split',props:{ratio:.58},children:['handoff','form']},
    handoff:{type:'Document',props:{title:'Delivery handoff',presentation:'embedded',dataBinding:'handoff',editableStateKey:'handoffDraft'}},
    form:{type:'Form',props:{actionId:'ask',submitLabel:'Review bundle',payloadFromState:{document:'handoffDraft',format:'format'},documentDraft:{dataBinding:'handoff',payloadKey:'document'}}},
  }};
  const host=await serveTaskFixture(page,taskFixture(spec,{handoff:'Review the supplied agreement.'},{format:'pdf'}));
  await openApp(page);
  await expect(page.locator('.document-window-prose').getByText('Review the supplied agreement.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Review bundle',exact:true}).click();
  await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({
    format:'pdf',document:{text:'Review the supplied agreement.'},
  });
  expect(host.snapshot.userStates[0].values.handoffDraft).toBeUndefined();
});

const requiredChoiceSpec = { root: 'form', elements: {
  form: { type: 'Form', props: { actionId: 'ask', submitLabel: 'Continue', payloadFromState: { choice: 'delivery' } }, children: ['choice'] },
  choice: { type: 'ChoiceList', props: { stateKey: 'delivery', label: 'Choose delivery', required: true, options: [{ value: 'download', label: 'Prepare a local export' }, { value: 'review', label: 'Review first' }] } },
} };

test('a required choice blocks dispatch with an exact inline error and correction clears it', async ({ page }) => {
  const fixture = await serveTaskFixture(page, taskFixture(requiredChoiceSpec));
  await openApp(page);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  expect(fixture.commands.filter(command => command.type === 'action.submit')).toHaveLength(0);
  await expect(page.getByText('Pick an option first.', { exact: true })).toBeVisible();
  await expect(page.locator('.task-choices')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.task-choices input[aria-invalid="true"]').first()).toBeFocused();
  await page.getByRole('radio', { name: 'Prepare a local export' }).click();
  await expect(page.getByText('Pick an option first.', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'action.submit').length).toBe(1);
  expect(fixture.commands.find(command => command.type === 'action.submit')?.payload.payload).toEqual({ choice: 'download' });
});

test('an inactive required choice neither blocks nor loses its retained selection', async ({ page }) => {
  const spec = { root: 'form', elements: {
    form: { type: 'Form', props: { actionId: 'ask', submitLabel: 'Send', payloadFromState: { choice: 'delivery' } }, children: ['steps'] },
    steps: { type: 'Steps', props: { stateKey: 'choiceStep', steps: [{ key: 'start', label: 'Start' }, { key: 'choice', label: 'Choice' }] }, children: ['note', 'choice'] },
    note: { type: 'Input', props: { stateKey: 'note', label: 'Optional note' } },
    choice: { type: 'ChoiceList', props: { stateKey: 'delivery', label: 'Choose delivery', required: true, options: [{ value: 'download', label: 'Prepare a local export' }, { value: 'review', label: 'Review first' }] } },
  } };
  const fixture = await serveTaskFixture(page, taskFixture(spec));
  await openApp(page);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'action.submit').length).toBe(1);
  await expect(page.getByText('Pick an option first.', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Next step', exact: true }).click();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Pick an option first.', { exact: true })).toBeVisible();
  expect(fixture.commands.filter(command => command.type === 'action.submit')).toHaveLength(1);
  await page.getByRole('radio', { name: 'Review first' }).click();
  await page.getByRole('button', { name: 'Previous step', exact: true }).click();
  await page.getByRole('button', { name: 'Next step', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Review first' })).toBeChecked();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'action.submit').length).toBe(2);
});


test('a required custom choice uses native text validity without weakening optional or unrelated fields', async ({ page }) => {
  const spec = { root: 'form', elements: {
    form: { type: 'Form', props: { actionId: 'ask', submitLabel: 'Continue', payloadFromState: { choice: 'delivery' } }, children: ['choice', 'optional'] },
    choice: { type: 'ChoiceList', props: { stateKey: 'delivery', label: 'Choose delivery', required: true, options: [{ value: 'download', label: 'Prepare a local export' }], custom: { label: 'Another arrangement', placeholder: 'Describe it' } } },
    optional: { type: 'ChoiceList', props: { stateKey: 'witness', label: 'Optional witness', options: [{ value: 'yes', label: 'Include a witness' }] } },
  } };
  const fixture = await serveTaskFixture(page, taskFixture(spec));
  await openApp(page);
  await page.getByRole('radio', { name: 'Another arrangement' }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  expect(fixture.commands.filter(command => command.type === 'action.submit')).toHaveLength(0);
  await expect(page.getByText('Pick an option first.', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Another arrangement — custom answer' }).fill('Pick up in person');
  await expect(page.getByText('Pick an option first.', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'action.submit').length).toBe(1);
  expect(fixture.commands.find(command => command.type === 'action.submit')?.payload.payload).toEqual({ choice: 'Pick up in person' });
});


test('a disabled required choice does not block submission', async ({ page }) => {
  const spec = { root: 'form', elements: {
    form: { type: 'Form', props: { actionId: 'ask', submitLabel: 'Continue', payloadFromState: { choice: 'delivery' } }, children: ['choice'] },
    choice: { type: 'ChoiceList', props: { stateKey: 'delivery', label: 'Choose delivery', required: true, disabled: true, options: [{ value: 'download', label: 'Prepare a local export' }] } },
  } };
  const fixture = await serveTaskFixture(page, taskFixture(spec));
  await openApp(page);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'action.submit').length).toBe(1);
  await expect(page.getByText('Pick an option first.', { exact: true })).toHaveCount(0);
});

test('a standalone button validates only its keyed associated choice', async ({ page }) => {
  const spec = { root: 'stack', elements: {
    stack: { type: 'Stack', props: {}, children: ['choice', 'unrelated', 'action'] },
    choice: { type: 'ChoiceList', props: { stateKey: 'delivery', label: 'Choose delivery', required: true, options: [{ value: 'download', label: 'Prepare a local export' }] } },
    unrelated: { type: 'ChoiceList', props: { stateKey: 'witness', label: 'Optional witness', required: true, options: [{ value: 'yes', label: 'Include a witness' }] } },
    action: { type: 'Button', props: { label: 'Continue', actionId: 'ask', payloadFromState: { choice: 'delivery' } } },
  } };
  const fixture = await serveTaskFixture(page, taskFixture(spec));
  await openApp(page);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  expect(fixture.commands.filter(command => command.type === 'action.submit')).toHaveLength(0);
  await expect(page.locator('fieldset', { hasText: 'Choose delivery' }).getByText('Pick an option first.', { exact: true })).toBeVisible();
  await expect(page.locator('fieldset', { hasText: 'Optional witness' }).getByText('Pick an option first.', { exact: true })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Prepare a local export' }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'action.submit').length).toBe(1);
});

async function openQuestionRetry(page: Page, motion: 'full' | 'reduced' | 'off') {
  await page.emulateMedia({ reducedMotion: motion === 'reduced' ? 'reduce' : 'no-preference' });
  const scene = taskDesignScenes().find(item => item.id === 'questions')!;
  const snapshot = taskFixture(scene.spec, scene.inputs, scene.values);
  Object.assign(snapshot.artifacts[0], { title: scene.title, actions: { answer: { kind: 'agent' } } });
  Object.assign(snapshot.messages[0], { role: 'user', content: scene.request });
  snapshot.settings.theme = 'dark';
  if (motion === 'off') snapshot.settings.preferences = { motion: 'off' };
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let attempts = 0;
  const host = await serveTaskFixture(page, snapshot, async () => {
    attempts++;
    if (attempts === 1) throw new Error('The answer could not be prepared.');
    await held;
    return { accepted: true };
  });
  await openDesktopQuestions(page);
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
  const artifact = page.getByRole('region', { name: scene.title, exact: true });
  const navigation = artifact.getByRole('navigation', { name: 'Questions', exact: true });
  const question = navigation.getByRole('button', { name: 'How should retries work?', exact: true });
  const answer = artifact.getByRole('region', { name: 'Selected answer', exact: true });
  const retry = answer.getByRole('button', { name: 'Try again', exact: true });
  const submissions = () => host.commands.filter(command => command.type === 'action.submit')
    .map(command => ({ actionId: command.payload.actionId, payload: command.payload.payload }));
  return { host, navigation, question, answer, retry, submissions, release };
}

const retryQuestion = { actionId: 'answer', payload: { questionId: 'retry' } };

for (const motion of ['full', 'reduced', 'off'] as const) {
  test(`desktop stock Questions returns keyboard focus after retry (${motion})`, async ({ page }) => {
    const cues = await watchQuestionAnswerCues(page);
    const { host, navigation, question, answer, retry, submissions, release } = await openQuestionRetry(page, motion);
    const other = navigation.getByRole('button', { name: 'What happens when a request conflicts?', exact: true });
    try {
      await question.press('Enter');
      await expect(answer.getByText('The answer could not be prepared.', { exact: true })).toBeVisible();
      await expect(retry).toBeVisible();
      await expect(question).toHaveAttribute('aria-current', 'true');
      await expect.poll(submissions).toEqual([retryQuestion]);
      await page.evaluate(() => document.fonts.ready);
      const originalQuestion = await question.elementHandle();
      const originalAnswer = await answer.elementHandle();
      const questionBox = await question.boundingBox();
      const answerAnchor = async () => {
        const { x, y, width } = (await answer.boundingBox())!;
        return { x, y, width };
      };
      const originalAnchor = await answerAnchor();
      await retry.focus();
      await expect(retry).toBeFocused();
      await page.keyboard.press('Enter');
      await expect.poll(submissions).toEqual([retryQuestion, retryQuestion]);
      await expect(answer.getByText('Preparing an answer…', { exact: true })).toBeVisible();
      await expect(retry).toHaveCount(0);
      await expect(question).toBeFocused();
      await expect(question).toHaveAttribute('aria-current', 'true');
      expect(await question.boundingBox()).toEqual(questionBox);
      expect(await answerAnchor()).toEqual(originalAnchor);
      expect(await question.evaluate((node, previous) => node === previous, originalQuestion)).toBe(true);
      expect(await cues()).toEqual([]);

      await page.keyboard.press('Enter');
      await expect(question).toBeFocused();
      expect(submissions()).toEqual([retryQuestion, retryQuestion]);
      if (motion === 'off') {
        await page.keyboard.press('Tab');
        await expect(other).toBeFocused();
        await expect(question).toHaveAttribute('aria-current', 'true');
      }

      const ready = 'Reuse the idempotency key when retrying the same order.';
      host.setInput('retry', { status: 'ready', answer: ready });
      await host.publish();
      await expect(answer.getByText(ready, { exact: true })).toBeVisible();
      const retainedFocus = motion === 'off' ? other : question;
      await expect(retainedFocus).toBeFocused();
      release();
      await expect(answer.getByText('Updating answer…', { exact: true })).toHaveCount(0);
      await expect(retainedFocus).toBeFocused();
      expect(await question.boundingBox()).toEqual(questionBox);
      expect(await answerAnchor()).toEqual(originalAnchor);
      expect(await answer.evaluate((node, previous) => node === previous, originalAnswer)).toBe(true);
      const expectedCues = motion === 'off' ? [] : [{ duration: motion === 'reduced' ? 80 : 140, properties: ['opacity'] }];
      expect(await cues()).toEqual(expectedCues);

      await other.press('Enter');
      await expect(other).toHaveAttribute('aria-current', 'true');
      await question.press('Enter');
      await expect(answer.getByText(ready, { exact: true })).toBeVisible();
      await expect(question).toBeFocused();
      expect(await cues()).toEqual(expectedCues);
      expect(submissions()).toEqual([retryQuestion, retryQuestion]);
    } finally {
      release();
    }
  });
}
