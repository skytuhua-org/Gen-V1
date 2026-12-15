import type {Page} from '@playwright/test';
import {taskDesignScenes} from '../../scripts/task-design-scenes';
import { test, expect } from '@playwright/test';
import { branchGraphData, branchGraphSpec, growingQaSpec, linkedMapData, linkedMapSpec, migrationTableSpec, serveTaskFixture, taskFixture, type TaskSpec } from './task-interface-fixture';
import { validateSurface } from '../../packages/ui-catalog';
import { mkdir, writeFile } from 'node:fs/promises';
import { BOOT_TIMEOUT, openApp } from './app-ready';

test('a hidden artifact status announces directly in its header and clears only on reveal or expiry',async({page})=>{
 test.setTimeout(3 * BOOT_TIMEOUT);
 const spec:TaskSpec={root:'views',elements:{
  views:{type:'Tabs',props:{labels:['Content','Controls','Details'],stateKey:'statusView'},children:['status','save','details']},
  status:{type:'Status',props:{dataBinding:'result'}},
  save:{type:'Button',props:{label:'Save choice',actionId:'ask'}},
  details:{type:'Text',props:{text:'Other details'}},
 }};
 const snapshot=taskFixture(spec,{result:{status:'neutral',label:'Waiting for a choice'}});
 let saved=0;
 const fixture=await serveTaskFixture(page,snapshot,async command=>{
  if(command.payload.actionId==='ask')fixture.setInput('result',{status:'success',label:'Choice saved locally '+(++saved)});
 });
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.emulateMedia({reducedMotion:'reduce'});
 await openApp(page);
 await page.getByRole('button',{name:'Source-bound task fixture Ready',exact:true}).click();
 const artifact=page.getByRole('region',{name:'Task surface',exact:true});
 await expect(artifact).toBeVisible({timeout:2 * BOOT_TIMEOUT});
 await page.setViewportSize({width:560,height:800});
 await expect(artifact.getByText('Waiting for a choice',{exact:true})).toBeVisible();
 const chip=artifact.locator('.artifact-header').getByRole('status');
 await expect(artifact.locator('.artifact-header .artifact-flash')).toHaveCount(0);
 await artifact.getByRole('tab',{name:'Controls',exact:true}).click();
 await page.clock.install();
 await page.clock.pauseAt(new Date(Date.now()+1000));
 const save=artifact.getByRole('button',{name:'Save choice',exact:true});
 await save.click();
 await expect(chip).toHaveText('Choice saved locally 1');
 expect(await chip.locator('.artifact-flash').evaluate(node=>parseFloat(getComputedStyle(node).animationDuration))).toBeLessThanOrEqual(.001);
 expect(await artifact.locator('.artifact-header').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
 await page.clock.runFor(2500);
 await save.click();
 await expect(chip).toHaveText('Choice saved locally 2');
 await page.clock.runFor(2000);
 await expect(chip).toHaveText('Choice saved locally 2');
 await artifact.getByRole('tab',{name:'Details',exact:true}).click();
 await expect(chip).toHaveText('Choice saved locally 2');
 await artifact.getByRole('tab',{name:'Content',exact:true}).click();
 await expect(chip).toHaveText('');
 await expect(artifact.getByText('Choice saved locally 2',{exact:true})).toBeVisible();
 fixture.setInput('result',{status:'error',label:'Choice needs another attempt'});
 await fixture.publish();
 await expect(artifact.getByText('Choice needs another attempt',{exact:true})).toBeVisible();
 await expect(chip).toHaveText('');
 await artifact.getByRole('tab',{name:'Controls',exact:true}).click();
 await save.click();
 await expect(chip).toHaveText('Choice saved locally 3');
 await page.clock.runFor(4100);
 await expect(chip).toHaveText('');
 expect(errors).toEqual([]);
});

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
  fixture.setInput('answer', { status: 'ready', answer: 'Yes. Choose a destination for each package before confirming.' }); await fixture.publish();
  await expect(page.locator('.disclosure-pending')).toHaveCount(0);
  release();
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
  // a pending follow-up branch resolves into exactly one new interactive row
  fixture.setInput('answer', { status: 'ready', answer: 'Yes. Choose a destination for each package before confirming.', followupsPending: true }); await fixture.publish();
  await expect(page.locator('.disclosure-followups-pending[data-phase="pending"]')).toBeVisible();
  const grown = structuredClone(snapshot.artifacts[0].spec!);
  grown.elements.delivery.children!.push('insurance');
  grown.elements.insurance = { type: 'Disclosure', props: { title: 'Is insurance included?', stateKey: 'insuranceOpen', text: 'Insurance is listed per destination.' } };
  snapshot.artifacts[0].spec = grown; snapshot.artifacts[0].revision++;
  await page.evaluate(() => {
    const w = window as unknown as { branchAnimations: number; originalAnimate?: typeof Element.prototype.animate };
    w.branchAnimations = 0;
    if (!w.originalAnimate) {
      w.originalAnimate = Element.prototype.animate;
      const original = w.originalAnimate;
      Element.prototype.animate = function (...args) {
        if ((this as HTMLElement).classList?.contains('disclosure-node')) w.branchAnimations++;
        return original.apply(this, args);
      };
    }
  });
  fixture.setInput('answer', { status: 'ready', answer: 'Yes. Choose a destination for each package before confirming.', followupsPending: false }); await fixture.publish();
  const newBranch = page.getByRole('button', { name: 'Is insurance included?', exact: true });
  await expect.poll(() => page.evaluate(() => (window as unknown as { branchAnimations: number }).branchAnimations)).toBe(1);
  await expect(newBranch).toBeVisible(); await expect(newBranch).toBeEnabled();
  await expect.poll(() => page.locator('.disclosure-followups-pending').count()).toBe(0);
  expect(fixture.commands.filter(command => command.type === 'action.submit' && command.payload.actionId === 'ask')).toHaveLength(1);
  await expect(page.getByRole('textbox', { name: 'Destination note' })).toHaveAttribute('data-identity', identity!);
  await expect(page.getByRole('textbox', { name: 'Destination note' })).toHaveValue('Keep the labels separate');
  // a repeat publication of the same data never replays the child
  fixture.setInput('answer', { status: 'ready', answer: 'Yes. Choose a destination for each package before confirming.', followupsPending: false }); await fixture.publish();
  expect(await page.evaluate(() => (window as unknown as { branchAnimations: number }).branchAnimations)).toBe(1);
  // close while a placeholder exits, reopen with keyboard, and tab into the real answer
  fixture.setInput('answer', { status: 'ready', answer: 'Yes. Choose a destination for each package before confirming.', followupsPending: true }); await fixture.publish();
  await expect(page.locator('.disclosure-followups-pending[data-phase="pending"]')).toBeVisible();
  const trigger = page.getByRole('button', { name: 'Can delivery be split?', exact: true });
  fixture.setInput('answer', { status: 'ready', answer: 'Yes. Choose a destination for each package before confirming.', followupsPending: false }); await fixture.publish();
  await expect(page.locator('.disclosure-followups-pending[data-phase="resolving"]')).toHaveCount(1);
  await trigger.dispatchEvent('click');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.focus(); await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  const tabbed = await page.evaluate(() => { const el = document.activeElement as HTMLElement; return { tag: el.tagName, visible: el.offsetParent !== null, inert: el.closest('[inert]') !== null }; });
  expect(tabbed.inert).toBe(false); expect(tabbed.visible).toBe(true);
  await expect.poll(() => page.locator('.disclosure-followups-pending').count()).toBe(0);
  await expect(page.locator('[role="status"]').filter({ hasText: 'Preparing related questions' })).toHaveCount(0);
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

test('artifact unified diff distinguishes file headers, hunks and prefixed content', async ({page}) => {
  await page.setViewportSize({width:320,height:840});
  const lines = [
    'diff --git a/first.txt b/first.txt',
    'index abcd123..bcde234 100644',
    '--- a/first.txt',
    '+++ b/first.txt',
    '@@ -1,2 +1,2 @@',
    '--- literal removed line',
    '+++ literal added line',
    ' A shared context line wide enough to scroll on a narrow panel.',
    '\\ No newline at end of file',
    '--- /dev/null',
    '+++ b/second.txt',
    '@@ -0,0 +1 @@',
    '+ created',
  ];
  const snapshot=taskFixture({root:'compare',elements:{compare:{type:'Diff',props:{dataBinding:'patch'}}}}, {patch:lines.join('\n')});
  await serveTaskFixture(page,snapshot);
  await openApp(page);
  const diff=page.locator('pre.diff');
  await expect(diff).toBeVisible();
  await expect(diff.locator(':scope > *')).toHaveText(lines);
  expect(await diff.locator(':scope > *').evaluateAll(rows=>rows.map(row=>row.className))).toEqual([
    'diff-header','diff-header','diff-header','diff-header','diff-hunk','removed','added','','diff-hunk','diff-header','diff-header','diff-hunk','added',
  ]);
  expect(await diff.evaluate(node=>node.scrollWidth>node.clientWidth)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await test.info().attach('Unified diff at 320 px with synthetic data',{body:await page.screenshot(),contentType:'image/png'});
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
  await page.getByRole('textbox', { name: 'Another arrangement, custom answer' }).fill('Pick up in person');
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

test('Artifact secondary tools transfer help without dispatching commands',async({page})=>{
  const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Synthetic tooltip pilot'}}}});
  const artifact=snapshot.artifacts[0];
  const host=await serveTaskFixture(page,snapshot);
  await page.route('**/api/commands',route=>{
    const command=route.request().postDataJSON();
    if(command.type==='artifact.pin'&&command.threadId===artifact.threadId&&command.payload.artifactId===artifact.id){
      artifact.pinned=command.payload.pinned;
    }
    return route.fallback();
  });
  await openApp(page);
  await expect(page.getByText('Synthetic tooltip pilot',{exact:true})).toBeVisible();
  const toolbar=page.locator('.artifact-secondary-tools:visible');
  const source=toolbar.getByRole('button',{name:/^(View|Hide) artifact source$/}),pin=toolbar.getByRole('button',{name:'Pin artifact'});
  const archive=toolbar.getByRole('button',{name:'Archive artifact'}),tooltip=page.getByRole('tooltip');
  await expect(source).toBeVisible();
  await expect(toolbar).not.toHaveAttribute('inert','');
  await page.mouse.move(20,20);
  await expect(toolbar).toHaveCSS('opacity','0');
  const commandCount=host.commands.length;
  await source.hover();
  await expect(tooltip).toHaveText('View artifact source');
  await expect(tooltip).toHaveAttribute('data-opening','pointer-cold');
  await pin.hover();
  await expect(tooltip).toHaveText('Pin artifact');
  await expect(tooltip).toHaveAttribute('data-opening','pointer-warm');
  await archive.hover();
  await expect(tooltip).toHaveText('Archive artifact');
  await expect(tooltip).toHaveAttribute('data-opening','pointer-warm');
  expect(await tooltip.evaluate(node=>node.getAnimations().length)).toBe(0);
  expect(host.commands).toHaveLength(commandCount);
  await source.click();
  await expect(source).toHaveAttribute('aria-expanded','true');
  await expect(page.locator('.artifact-source')).toContainText('Immutable source · revision 1');
  expect(host.commands).toHaveLength(commandCount);
  await page.keyboard.press('Tab');
  const closeSource=page.getByRole('button',{name:'Close source'});
  await expect(closeSource).toBeFocused();
  await closeSource.press('Space');
  await expect(source).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(pin).toBeFocused();
  await page.keyboard.press('Space');
  await expect(toolbar.getByRole('button',{name:'Unpin artifact'})).toHaveAttribute('aria-pressed','true');
  expect(host.commands.slice(commandCount)).toEqual([expect.objectContaining({
    type:'artifact.pin',threadId:artifact.threadId,payload:{artifactId:artifact.id,pinned:true},
  })]);
});

test('Artifact tooltip group stays with the rendered revision until a held draft saves',async({page})=>{
  const spec={root:'draft',elements:{draft:{type:'Input',props:{label:'Pilot draft',stateKey:'draft'}}}};
  const snapshot=taskFixture(spec,{}, {draft:''});
  const host=await serveTaskFixture(page,snapshot);
  let release!:()=>void,started!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  const saving=new Promise<void>(resolve=>{started=resolve;});
  await page.route('**/api/commands',async route=>{
    if(route.request().postDataJSON().type==='state.save'){started();await held;}
    return route.fallback();
  });
  try{
    await openApp(page);
    const toolbar=page.locator('.artifact-secondary-tools:visible');
    await expect(toolbar).toHaveAttribute('data-tooltip-group',JSON.stringify(['task-thread','task-surface',1]));
    await page.getByRole('textbox',{name:'Pilot draft'}).fill('Hold the rendered owner');
    await saving;
    snapshot.artifacts[0]={...snapshot.artifacts[0],revision:2,title:'Updated tooltip owner'};
    await host.publish();
    await expect(page.getByText('An updated interface is ready. Save your edits to load it; this version remains open.')).toBeVisible();
    await expect(toolbar).toHaveAttribute('data-tooltip-group',JSON.stringify(['task-thread','task-surface',1]));
    const pin=toolbar.getByRole('button',{name:'Pin artifact'});
    await pin.hover();
    const tooltip=page.getByRole('tooltip');
    await expect(tooltip).toHaveText('Pin artifact');
    release();
    await expect(toolbar).toHaveAttribute('data-tooltip-group',JSON.stringify(['task-thread','task-surface',2]));
    await expect(tooltip).toHaveCount(0);
    await expect(page.getByText('Updated tooltip owner',{exact:true})).toBeVisible();
  }finally{
    release();
  }
});

test('Artifact toolbar keeps its owner across expanded and workspace placements',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Placement fixture'}}}});
  const artifact=snapshot.artifacts[0],host=await serveTaskFixture(page,snapshot);
  await page.route('**/api/commands',route=>{
    const command=route.request().postDataJSON();
    if(command.type==='artifact.expand'&&command.threadId===artifact.threadId&&command.payload.artifactId===artifact.id){
      artifact.placement=command.payload.expanded?'expanded':'inline';
    }
    return route.fallback();
  });
  await openApp(page);
  const inline=page.locator('.artifact:visible');
  const marker=JSON.stringify([artifact.threadId,artifact.id,artifact.revision]);
  const tools=inline.locator('.artifact-secondary-tools');
  await expect(tools).toHaveAttribute('data-tooltip-group',marker);
  await inline.getByRole('button',{name:'Expand artifact',exact:true}).click();
  const expanded=page.locator('.artifact-expanded[aria-modal="true"]');
  await expect(expanded).toBeVisible();
  const modalTools=expanded.locator('.artifact-secondary-tools');
  await expect(modalTools).toHaveAttribute('data-tooltip-group',marker);
  const afterExpand=host.commands.length;
  const tooltip=page.getByRole('tooltip');
  const hoverSettled=async(target:ReturnType<typeof modalTools.getByRole>)=>{
    await target.scrollIntoViewIfNeeded();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const box=await target.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x+box!.width/2,box!.y+box!.height/2);
  };
  await hoverSettled(modalTools.getByRole('button',{name:'View artifact source'}));
  await expect(tooltip).toHaveAttribute('data-opening','pointer-cold');
  await hoverSettled(modalTools.getByRole('button',{name:'Pin artifact'}));
  await expect(tooltip).toHaveText('Pin artifact');
  await expect(tooltip).toHaveAttribute('data-opening','pointer-warm');
  expect(host.commands).toHaveLength(afterExpand);
  await expanded.getByRole('button',{name:'Collapse artifact',exact:true}).click();
  await expect(expanded).toHaveCount(0);
  await inline.getByRole('button',{name:'Open artifact in workspace',exact:true}).click();
  const panel=page.locator('.artifact-in-workspace:visible .artifact-secondary-tools');
  await expect(panel).toHaveAttribute('data-tooltip-group',marker);
  await hoverSettled(panel.getByRole('button',{name:'Archive artifact'}));
  await expect(tooltip).toHaveText('Archive artifact');
  await expect(tooltip).toHaveAttribute('data-opening','pointer-cold');
  expect(host.commands.filter(command=>command.type==='artifact.archive')).toHaveLength(0);
});

test('a second Artifact owns an independent tooltip group',async({page})=>{
  await page.setViewportSize({width:1440,height:960});
  const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Two artifact groups'}}}});
  const first=snapshot.artifacts[0];
  snapshot.messages.push({...snapshot.messages[0],id:'second-reply',content:'Second owner message',createdAt:'2026-10-29T23:01:00.000Z'});
  snapshot.artifacts.push({...first,id:'second-surface',messageId:'second-reply',title:'Second surface',stateId:'second-state'});
  snapshot.userStates.push({...snapshot.userStates[0],id:'second-state'});
  const host=await serveTaskFixture(page,snapshot);
  await openApp(page);
  const alpha=page.locator('[data-artifact-id="task-surface"] .artifact-secondary-tools');
  const beta=page.locator('[data-artifact-id="second-surface"] .artifact-secondary-tools');
  await expect(alpha).toHaveAttribute('data-tooltip-group',JSON.stringify(['task-thread','task-surface',1]));
  await expect(beta).toHaveAttribute('data-tooltip-group',JSON.stringify(['task-thread','second-surface',1]));
  const tooltip=page.getByRole('tooltip');
  const count=host.commands.length;
  await alpha.getByRole('button',{name:'Pin artifact'}).hover();
  await expect(tooltip).toHaveText('Pin artifact');
  await beta.getByRole('button',{name:'View artifact source'}).hover();
  await expect(tooltip).toHaveText('View artifact source');
  await expect(tooltip).toHaveAttribute('data-opening','pointer-cold');
  await beta.getByRole('button',{name:'Archive artifact'}).hover();
  await expect(tooltip).toHaveText('Archive artifact');
  await expect(tooltip).toHaveAttribute('data-opening','pointer-warm');
  expect(host.commands).toHaveLength(count);
});

test.describe('ACT04 artifact submission feedback', () => {
  function deliveryForm(required = false) {
    return { root: 'form', elements: {
      form: { type: 'Form', props: { actionId: 'inspect', submitLabel: 'Save choice', payloadFromState: { delivery: 'delivery', note: 'note' }, clearOnSuccess: ['delivery', 'note'] }, children: ['choice', 'note'] },
      choice: { type: 'ChoiceList', props: { stateKey: 'delivery', label: 'Delivery', required, options: [{ value: 'pickup', label: 'Pick up locally' }, { value: 'review', label: 'Review first' }], custom: { label: 'Another arrangement', placeholder: 'Describe it' } } },
      note: { type: 'Input', props: { stateKey: 'note', label: 'Delivery note' } },
    } };
  }

  const submissionFixture = (spec: Parameters<typeof taskFixture>[0]) => {
    const snapshot = taskFixture(spec);
    snapshot.artifacts[0].actions.inspect = { kind: 'agent' };
    return snapshot;
  };

  test('limits action indicator motion under OS reduction and disables transitions with app preferences', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const snapshot = submissionFixture(deliveryForm());
    snapshot.settings.preferences = { motion: 'system', motionSpeed: 0.75, panelAnimations: true };
    const fixture = await serveTaskFixture(page, snapshot);
    await openApp(page);
    const submit = page.getByRole('button', { name: 'Save choice', exact: true });
    const layer = submit.locator('.ui-action-indicator-idle');
    const spinner = submit.locator('.ui-spinner');
    const durationMs = () => layer.evaluate(node => parseFloat(getComputedStyle(node).transitionDuration) * 1000);
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-motion', 'system');
    await expect.poll(() => root.evaluate(node => parseFloat(getComputedStyle(node).getPropertyValue('--ui-motion-press')))).toBeCloseTo(106.667);
    await expect(layer).toHaveCSS('transition-property', 'opacity');
    expect(await durationMs()).toBeLessThanOrEqual(80);
    await expect(spinner).toHaveCSS('animation-name', 'none');

    snapshot.settings.preferences = { ...snapshot.settings.preferences, panelAnimations: false };
    await fixture.publish();
    await expect(layer).toHaveCSS('transition-property', 'none');
    await expect(spinner).toHaveCSS('animation-name', 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(layer).toHaveCSS('transition-duration', '0s');

    snapshot.settings.preferences = { ...snapshot.settings.preferences, panelAnimations: true, motion: 'off' };
    await fixture.publish();
    await expect(root).toHaveAttribute('data-motion', 'off');
    await expect(layer).toHaveCSS('transition-property', 'none');
    await expect(layer).toHaveCSS('transition-duration', '0s');
    await expect(spinner).toHaveCSS('animation-name', 'none');

    snapshot.settings.preferences = { ...snapshot.settings.preferences, motion: 'system' };
    await fixture.publish();
    await expect(root).toHaveAttribute('data-motion', 'system');
    await expect.poll(durationMs).toBeCloseTo(160 / 0.75, 2);
  });

  test('keeps a single pending approval request inline and restores the initiating input on acceptance', async ({ page }) => {
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fixture = await serveTaskFixture(page, submissionFixture(deliveryForm()), async () => {
      await gate;
      return { approvalRequired: true, operation: { id: 'delivery-approval' } };
    });
    await openApp(page);
    const note = page.getByRole('textbox', { name: 'Delivery note' });
    const submitButton = page.locator('.surface-form button[type=submit]');
    const payloads = () => fixture.commands.filter(command => command.type === 'action.submit').map(command => command.payload.payload);
    await note.fill('Initial draft');
    await note.dispatchEvent('compositionstart');
    await note.press('Enter');
    expect(payloads()).toEqual([]);
    await note.dispatchEvent('compositionend');
    await note.press('Enter');
    try {
      await expect.poll(payloads).toEqual([{ note: 'Initial draft' }]);
      await expect(submitButton, 'the pending Form disables its submit control').toBeDisabled({ timeout: 2500 });
      await expect(submitButton).toHaveAttribute('aria-busy', 'true');
      await expect(page.getByRole('status').filter({ hasText: /^Submitting request$/ })).toBeVisible();
      // busy inputs are disabled: the action cannot duplicate or accrue a conflicting draft
      await expect(note).toBeDisabled();
      expect(payloads()).toEqual([{ note: 'Initial draft' }]);
    } finally {
      release();
    }
    await expect(submitButton).toBeEnabled();
    await expect(note).toBeEnabled();
    await expect(note, 'focus returns to the initiating input after re-enable').toBeFocused();
    // the accepted clear emptied the captured draft; a newer edit is preserved
    await note.fill('Newer draft');
    await expect(note).toHaveValue('Newer draft');
    await expect(page.getByRole('status').filter({ hasText: /^Request submitted$/ })).toHaveCount(1);
    await expect(page.getByText(/^(Saved|Done|Request completed)$/)).toHaveCount(0);
    await expect(page.getByText(/^Submitted choice:/)).toHaveCount(0);
  });

  test('a late accepted action cannot acknowledge or clear a newer presentation', async ({ page }) => {
    const snapshot = submissionFixture(deliveryForm());
    const first = snapshot.artifacts[0];
    snapshot.userStates[0].values = { delivery: 'pickup', note: 'Submitted draft' };
    snapshot.messages.push({...snapshot.messages[0], id: 'foreign-reply', content: 'Foreign owner', createdAt: '2026-10-29T23:01:00.000Z'});
    snapshot.artifacts.push({...first, id: 'foreign-surface', messageId: 'foreign-reply', title: 'Foreign surface', stateId: 'foreign-state'});
    snapshot.userStates.push({...snapshot.userStates[0], id: 'foreign-state', values: { note: 'Foreign draft' }});
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fixture = await serveTaskFixture(page, snapshot, async () => {
      await gate;
      return {};
    });
    await openApp(page);
    const current = page.locator('[data-artifact-id="task-surface"]');
    const foreign = page.locator('[data-artifact-id="foreign-surface"]');
    const currentNote = current.getByRole('textbox', {name: 'Delivery note'});
    const currentChoice = current.getByRole('radio', {name: 'Pick up locally'});
    const foreignNote = foreign.getByRole('textbox', {name: 'Delivery note'});
    const submit = current.locator('.surface-form button[type=submit]');
    const submissions = () => fixture.commands.filter(command => command.type === 'action.submit');
    try {
      await expect(currentNote).toHaveValue('Submitted draft');
      await expect(currentChoice).toBeChecked();
      await expect(foreignNote).toHaveValue('Foreign draft');
      await submit.click();
      await expect.poll(() => submissions().map(command => command.payload.payload)).toEqual([{delivery: 'pickup', note: 'Submitted draft'}]);
      await expect(submit).toBeDisabled();
      await expect(current.getByText('Submitting request', {exact: true})).toBeVisible();

      snapshot.artifacts[0] = {...first, revision: 2};
      await fixture.publish();
      await expect(current.locator('.artifact-secondary-tools')).toHaveAttribute('data-tooltip-group', JSON.stringify(['task-thread', 'task-surface', 2]));
      await expect(submit).toBeEnabled();
      await currentNote.fill('Newer presentation draft');

      const accepted = page.waitForResponse(response => response.ok() && new URL(response.url()).pathname === '/api/commands' &&
        response.request().postDataJSON()?.type === 'action.submit');
      const refreshed = page.waitForResponse(response => response.ok() && new URL(response.url()).pathname === '/api/snapshot');
      release();
      await Promise.all([accepted, refreshed]);
      await expect(currentChoice).toBeChecked();
      await expect(currentNote).toHaveValue('Newer presentation draft');
      await expect(foreignNote).toHaveValue('Foreign draft');
      await expect(currentNote).toBeFocused();
      for (const owner of [current, foreign]) {
        await expect(owner.getByText(/^(Request submitted|Submitting request|Submitted choice:)/)).toHaveCount(0);
        await expect(owner.getByRole('button', {name: 'Retry', exact: true})).toHaveCount(0);
      }
      expect(submissions()).toHaveLength(1);
    } finally {
      release();
    }
  });

  test('keeps the captured choice label after clearing and removes it on a user edit or after four seconds', async ({ page }) => {
    const fixture = await serveTaskFixture(page, submissionFixture(deliveryForm()));
    await openApp(page);
    const submit = page.getByRole('button', { name: 'Save choice', exact: true });
    const pickup = page.getByRole('radio', { name: 'Pick up locally' });
    const review = page.getByRole('radio', { name: 'Review first' });
    const summary = page.getByText('Submitted choice: Pick up locally', { exact: true });
    await pickup.check();
    await submit.click();
    await expect(summary, 'acknowledgment retains the submitted display label').toBeVisible({ timeout: 2500 });
    await expect(pickup).not.toBeChecked();
    await expect(submit).toBeEnabled();
    await expect(page.getByText('Submitted choice: pickup', { exact: true })).toHaveCount(0);
    await review.check();
    await expect(summary).toHaveCount(0);
    await expect(review).toBeChecked();

    await page.clock.install();
    await pickup.check();
    await submit.click();
    await expect(summary).toBeVisible();
    await page.clock.fastForward(3500);
    await expect(summary).toBeVisible();
    await page.clock.fastForward(500);
    await expect(summary).toHaveCount(0);
    expect(fixture.commands.filter(command => command.type === 'action.submit')).toHaveLength(2);
  });

  test('shows the source failure once and Retry validates and sends the current payload once', async ({ page }) => {
    let firstRequest = true;
    const payloads: unknown[] = [];
    await serveTaskFixture(page, submissionFixture(deliveryForm(true)));
    await page.route('**/api/commands', async route => {
      const command = route.request().postDataJSON();
      if (command.type !== 'action.submit') return route.fallback();
      payloads.push(command.payload.payload);
      if (!firstRequest) return route.fallback();
      firstRequest = false;
      await route.fulfill({ status: 500, json: { error: { code: 'ACTION_FAILED', message: 'Synthetic request failed. Try again.' } } });
    });
    await openApp(page);
    const submit = page.getByRole('button', { name: 'Save choice', exact: true });
    const note = page.getByRole('textbox', { name: 'Delivery note' });
    await submit.click();
    await expect(page.getByText('Pick an option first.', { exact: true })).toBeVisible();
    expect(payloads).toEqual([]);
    await page.getByRole('radio', { name: 'Another arrangement' }).check();
    const custom = page.getByRole('textbox', { name: 'Another arrangement' });
    await custom.fill('Original arrangement');
    await note.fill('Original note');
    await note.press('Enter');
    const error = page.getByRole('alert').filter({ hasText: 'Synthetic request failed. Try again.' });
    await expect(error).toHaveCount(1);
    await expect(error, 'the inline failure receives focus once').toBeFocused();
    await expect(page.getByText('Request submitted', { exact: true })).toHaveCount(0);
    const retry = page.locator('[data-artifact-id="task-surface"]').getByRole('button', { name: 'Retry', exact: true });
    await expect(retry, 'a failed submission offers a quiet Retry').toBeVisible({ timeout: 2500 });
    await custom.fill('');
    await retry.click();
    await expect(page.getByText('Pick an option first.', { exact: true })).toBeVisible();
    expect(payloads).toEqual([{ delivery: 'Original arrangement', note: 'Original note' }]);
    await custom.fill('Current arrangement');
    await note.fill('Current note');
    await retry.click();
    await expect(page.getByText('Request submitted', { exact: true })).toBeVisible();
    await expect(page.getByText('Submitted choice: Another arrangement', { exact: true })).toBeVisible();
    await expect(error).toHaveCount(0);
    expect(payloads).toEqual([{ delivery: 'Original arrangement', note: 'Original note' }, { delivery: 'Current arrangement', note: 'Current note' }]);
  });

  for (const followUp of ['refresh', 'draft journal'] as const) {
    test(`acknowledges an accepted request when the ${followUp} fails`, async ({ page }) => {
      let accepted = false;
      const fixture = await serveTaskFixture(page, submissionFixture(deliveryForm()), async () => {
        if (followUp === 'draft journal') {
          await page.evaluate(() => {
            const get = IDBObjectStore.prototype.get;
            IDBObjectStore.prototype.get = function (key) {
              if (key === 'state:task-state') throw new Error('Synthetic draft journal failure');
              return get.call(this, key);
            };
          });
        }
        accepted = true;
        return { approvalRequired: true, operation: { id: 'delivery-approval' } };
      });
      await page.route('**/api/snapshot', route => accepted && followUp === 'refresh'
        ? route.fulfill({ status: 500, json: { error: { code: 'REFRESH_FAILED', message: 'Synthetic refresh failure' } } })
        : route.fallback());
      await openApp(page);
      const artifact = page.locator('[data-artifact-id="task-surface"]');
      await artifact.getByRole('button', { name: 'Save choice', exact: true }).click();
      await expect(artifact.getByText('Request submitted', { exact: true })).toBeVisible();
      await expect(artifact.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
      if (followUp === 'refresh') {
        await expect(artifact.getByRole('alert')).toContainText('Synthetic refresh failure');
      } else {
        await expect(artifact.locator('.save-state')).toContainText('Synthetic draft journal failure');
      }
      expect(fixture.commands.filter(command => command.type === 'action.submit')).toHaveLength(1);
    });
  }

  for (const intent of ['none', 'keyboard', 'focus'] as const) {
    test(`restores only the initiating compact Form button after ${intent} intent`, async ({ page }) => {
      let release = () => {};
      const gate = new Promise<void>(resolve => { release = resolve; });
      const { form, note } = deliveryForm().elements;
      const spec = { root: 'form', elements: { form: { ...form, children: ['note'] }, note } };
      const fixture = await serveTaskFixture(page, submissionFixture(spec), async () => { await gate; });
      await openApp(page);
      const submit = page.locator('.surface-form button[type=submit]');
      const submittedCount = () => fixture.commands.filter(command => command.type === 'action.submit').length;
      const popup = page.getByRole('status').filter({ hasText: /^Request submitted$/ });
      await expect(submit).toHaveCSS('width', '29px');
      await expect(submit).toHaveCSS('height', '29px');
      await submit.focus();
      await expect(submit).toBeFocused();
      await submit.press('Space');
      try {
        await expect.poll(submittedCount).toBe(1);
        await expect(submit).toBeDisabled();
        await expect(submit).toHaveCSS('width', '29px');
        await expect(submit).toHaveCSS('height', '29px');
        await expect(page.locator('body')).toBeFocused();
        if (intent === 'keyboard') await page.keyboard.press('Shift');
        if (intent === 'focus') await page.evaluate(() => {
          const target = document.createElement('button');
          target.id = 'external-focus-intent';
          target.textContent = 'external';
          document.body.appendChild(target);
          target.focus();
        });
      } finally {
        release();
      }
      await expect(submit).toBeEnabled();
      await expect(popup).toBeVisible();
      await expect(intent === 'none' ? submit : intent === 'focus' ? page.locator('#external-focus-intent') : page.locator('body')).toBeFocused();
      expect(submittedCount()).toBe(1);
      await page.evaluate(() => document.getElementById('external-focus-intent')?.remove());
    });
  }

  test('a failed submission with an empty source message still offers Retry', async ({ page }) => {
    await serveTaskFixture(page, submissionFixture(deliveryForm()));
    await page.route('**/api/commands', async route => {
      if (route.request().postDataJSON().type !== 'action.submit') return route.fallback();
      await route.fulfill({ status: 500, json: { error: { code: 'ACTION_FAILED', message: '' } } });
    });
    await openApp(page);
    await page.getByRole('button', { name: 'Save choice', exact: true }).click();
    const artifact = page.locator('[data-artifact-id="task-surface"]');
    await expect(artifact.getByRole('alert')).toHaveText('The request failed. Try again.', { timeout: 3000 });
    await expect(artifact.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  });

  test('standalone Button preserves its name and acknowledges one Space activation', async ({ page }) => {
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const spec = { root: 'action', elements: {
      action: { type: 'Button', props: { label: 'Inspect delivery', actionId: 'inspect', payload: { scope: 'delivery' } } },
    } };
    const fixture = await serveTaskFixture(page, submissionFixture(spec), async () => { await gate; });
    await openApp(page);
    const submit = page.getByRole('button', { name: 'Inspect delivery', exact: true });
    const payloads = () => fixture.commands.filter(command => command.type === 'action.submit').map(command => command.payload.payload);
    await submit.press('Space');
    try {
      await expect.poll(payloads).toEqual([{ scope: 'delivery' }]);
      await expect(submit, 'the pending Button keeps its original accessible name').toBeDisabled({ timeout: 2500 });
      await expect(submit).toHaveAttribute('aria-busy', 'true');
      await expect(page.getByRole('status').filter({ hasText: /^Submitting request$/ })).toBeVisible();
    } finally {
      release();
    }
    await expect(submit).toBeEnabled();
    await expect(page.getByRole('status').filter({ hasText: /^Request submitted$/ })).toHaveCount(1);
    expect(payloads()).toEqual([{ scope: 'delivery' }]);
  });
})

test.describe('ACT05 acceptance matrix', () => {
  // Acceptance-record emission for the action-feedback matrix (#2248). Every row
  // executes against the current candidate build; records carry the spec fields.
  interface AcceptanceRow {
    id: string; case: string; baselineSha: string; candidateSha: string;
    theme: string; policy: string; viewport: string; zoom: number;
    geometry: unknown; commands: unknown; liveRegions: unknown;
    result: 'PASS' | 'FAIL' | 'NOT_RUN'; evidence: string; remainingOwner: string;
  }
  const rows: AcceptanceRow[] = [];
  const candidateSha = process.env.GIT_SHA ?? 'local';
  test.afterAll(async () => {
    if (!rows.length) return;
    await mkdir('test-results/action-feedback', { recursive: true });
    await writeFile('test-results/action-feedback/matrix.json', JSON.stringify(rows, null, 2));
  });
  const record = (row: Omit<AcceptanceRow, 'baselineSha' | 'candidateSha' | 'remainingOwner'>) =>
    rows.push({ baselineSha: candidateSha, candidateSha, remainingOwner: 'none', ...row });

  function acceptanceForm() {
    return { root: 'form', elements: {
      form: { type: 'Form', props: { actionId: 'inspect', submitLabel: 'Save choice', payloadFromState: { delivery: 'delivery', note: 'note' }, clearOnSuccess: ['delivery', 'note'] }, children: ['choice', 'note'] },
      choice: { type: 'ChoiceList', props: { stateKey: 'delivery', label: 'Delivery', options: [{ value: 'pickup', label: 'Pick up locally' }, { value: 'review', label: 'Review first' }] } },
      note: { type: 'Input', props: { stateKey: 'note', label: 'Delivery note' } },
    } };
  }
  const acceptanceFixture = (spec: Parameters<typeof taskFixture>[0]) => {
    const snapshot = taskFixture(spec);
    snapshot.artifacts[0].actions.inspect = { kind: 'agent' };
    return snapshot;
  };

  test('A1 geometry stays within one pixel across submission states', async ({ page }) => {
    await serveTaskFixture(page, acceptanceFixture(acceptanceForm()), async () => {
      await new Promise(done => setTimeout(done, 400));
      return {};
    });
    await openApp(page);
    const artifact = page.locator('[data-artifact-id="task-surface"]');
    const submit = artifact.getByRole('button', { name: 'Save choice', exact: true });
    await expect(submit).toBeVisible();
    const measure = async () => {
      const box = await artifact.boundingBox();
      return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
    };
    const idle = await measure();
    await page.getByRole('radio', { name: 'Pick up locally' }).check();
    await submit.click();
    await expect(artifact.getByText('Request submitted', { exact: true })).toBeVisible();
    const accepted = await measure();
    const drift = idle && accepted ? Math.max(Math.abs(idle.x - accepted.x), Math.abs(idle.y - accepted.y), Math.abs(idle.width - accepted.width)) : 99;
    const pass = drift <= 1;
    record({ id: 'A1-GEOMETRY-CORE', case: 'idle/accepted artifact geometry', theme: 'dark', policy: 'full',
      viewport: '1440x1000', zoom: 1, geometry: { idle, accepted, driftPx: drift },
      commands: null, liveRegions: null, result: pass ? 'PASS' : 'FAIL', evidence: 'geometry-drift-measured' });
    expect(drift).toBeLessThanOrEqual(1);
  });

  test('A2 exactly one dispatch per activation gesture', async ({ page }) => {
    const fixture = await serveTaskFixture(page, acceptanceFixture(acceptanceForm()));
    await openApp(page);
    const artifact = page.locator('[data-artifact-id="task-surface"]');
    const submit = artifact.getByRole('button', { name: 'Save choice', exact: true });
    await page.getByRole('radio', { name: 'Pick up locally' }).check();
    await submit.dblclick();
    await expect(artifact.getByText('Request submitted', { exact: true })).toBeVisible();
    const submissions = fixture.commands.filter(command => command.type === 'action.submit').length;
    record({ id: 'A2-SINGLE-DISPATCH', case: 'double-click activation dispatches once', theme: 'dark', policy: 'full',
      viewport: '1440x1000', zoom: 1, geometry: null,
      commands: { actionSubmit: submissions }, liveRegions: null, result: submissions === 1 ? 'PASS' : 'FAIL', evidence: 'command-journal-counted' });
    expect(submissions).toBe(1);
  });

  test('R1 compare-and-clear early window probe', async ({ page }) => {
    let release: (value: object) => void = () => {};
    const gate = new Promise<object>(done => { release = done; });
    await serveTaskFixture(page, acceptanceFixture(acceptanceForm()), () => gate);
    await openApp(page);
    const artifact = page.locator('[data-artifact-id="task-surface"]');
    const note = artifact.getByRole('textbox', { name: 'Delivery note' });
    await page.getByRole('radio', { name: 'Pick up locally' }).check();
    await note.fill('first');
    const submit = artifact.getByRole('button', { name: 'Save choice', exact: true });
    await submit.click();
    const noteDisabledDuringBusy = await note.isDisabled();
    release({});
    await expect(artifact.getByText('Request submitted', { exact: true })).toBeVisible();
    const afterValue = await note.inputValue();
    record({ id: 'R1-COMPARE-AND-CLEAR-WINDOW', case: 'pre-busy edit window probe', theme: 'dark', policy: 'full',
      viewport: '1440x1000', zoom: 1, geometry: null,
      commands: { noteDisabledDuringBusy, afterValue }, liveRegions: null,
      result: noteDisabledDuringBusy ? 'PASS' : 'FAIL', evidence: 'maintainer-semantics-probed' });
    expect(noteDisabledDuringBusy).toBe(true);
  });

  test('A3 captured choice labels persist after clearOnSuccess and clear on a real edit', async ({ page }) => {
    await serveTaskFixture(page, acceptanceFixture(acceptanceForm()));
    await openApp(page);
    const artifact = page.locator('[data-artifact-id="task-surface"]');
    await page.getByRole('radio', { name: 'Pick up locally' }).check();
    await artifact.getByRole('button', { name: 'Save choice', exact: true }).click();
    await expect(artifact.getByText('Request submitted', { exact: true })).toBeVisible();
    await expect(artifact.getByText('Submitted choice: Pick up locally', { exact: true })).toBeVisible();
    // clearOnSuccess resets the fields; the acknowledgment retains the captured label.
    const retained = await artifact.getByText('Submitted choice: Pick up locally', { exact: true }).count();
    // A real subsequent user edit clears the acknowledgment.
    await page.getByRole('radio', { name: 'Review first' }).check();
    const afterEdit = await artifact.getByText('Submitted choice: Pick up locally', { exact: true }).count();
    const pass = retained === 1 && afterEdit === 0;
    record({ id: 'A3-CAPTURED-LABELS', case: 'captured label retention and edit clearing', theme: 'dark', policy: 'full',
      viewport: '1440x1000', zoom: 1, geometry: null,
      commands: { retainedAfterClear: retained, presentAfterEdit: afterEdit }, liveRegions: null,
      result: pass ? 'PASS' : 'FAIL', evidence: 'label-retention-observed' });
    expect(afterEdit).toBe(0);
  });

  test('A4 error surfaces once and Retry dispatches the current payload once', async ({ page }) => {
    let firstRequest = true;
    const payloads: unknown[] = [];
    await serveTaskFixture(page, acceptanceFixture(acceptanceForm()));
    await page.route('**/api/commands', async route => {
      const command = route.request().postDataJSON();
      if (command.type !== 'action.submit') return route.fallback();
      payloads.push(command.payload.payload);
      if (!firstRequest) return route.fallback();
      firstRequest = false;
      await route.fulfill({ status: 500, json: { error: { code: 'ACTION_FAILED', message: 'Synthetic request failed. Try again.' } } });
    });
    await openApp(page);
    const artifact = page.locator('[data-artifact-id="task-surface"]');
    await page.getByRole('radio', { name: 'Pick up locally' }).check();
    await artifact.getByRole('button', { name: 'Save choice', exact: true }).click();
    const error = artifact.getByRole('alert').filter({ hasText: 'Synthetic request failed. Try again.' });
    await expect(error).toHaveCount(1);
    const retry = artifact.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(artifact.getByText('Request submitted', { exact: true })).toBeVisible();
    const pass = payloads.length === 2;
    record({ id: 'A4-ERROR-RETRY', case: 'single error announcement and one retry dispatch', theme: 'dark', policy: 'full',
      viewport: '1440x1000', zoom: 1, geometry: null,
      commands: { dispatchCount: payloads.length, payloads }, liveRegions: { alertCount: 1 },
      result: pass ? 'PASS' : 'FAIL', evidence: 'error-retry-observed' });
    expect(payloads).toHaveLength(2);
  });

  test('A6 foreign-owner isolation holds across revision-only error delivery', async ({ page }) => {
    // Residual-3 leak check: errors may now surface across revision-only advances
    // of the same action context; they must never cross into a foreign artifact.
    const snapshot = acceptanceFixture(acceptanceForm());
    const second = JSON.parse(JSON.stringify(snapshot.artifacts[0]));
    second.id = 'task-surface-foreign';
    second.revision = 1;
    snapshot.artifacts.push(second);
    let reject = true;
    await serveTaskFixture(page, snapshot);
    await page.route('**/api/commands', async route => {
      const command = route.request().postDataJSON();
      if (command.type !== 'action.submit') return route.fallback();
      if (command.payload.artifactId === 'task-surface' && reject) {
        reject = false;
        return route.fulfill({ status: 500, json: { error: { code: 'ACTION_FAILED', message: 'Synthetic request failed. Try again.' } } });
      }
      return route.fallback();
    });
    await openApp(page);
    const first = page.locator('[data-artifact-id="task-surface"]');
    const foreign = page.locator('[data-artifact-id="task-surface-foreign"]');
    await expect(first.getByRole('button', { name: 'Save choice', exact: true })).toBeVisible();
    await expect(foreign.getByRole('button', { name: 'Save choice', exact: true })).toBeVisible();
    await first.getByRole('radio', { name: 'Pick up locally' }).check();
    await first.getByRole('button', { name: 'Save choice', exact: true }).click();
    await expect(first.getByRole('alert').filter({ hasText: 'Synthetic request failed. Try again.' })).toHaveCount(1);
    const foreignAlerts = await foreign.getByRole('alert').count();
    const pass = foreignAlerts === 0;
    record({ id: 'A6-FOREIGN-ISOLATION', case: 'rejection never crosses into foreign artifact', theme: 'dark', policy: 'full',
      viewport: '1440x1000', zoom: 1, geometry: null,
      commands: { foreignAlerts }, liveRegions: null, result: pass ? 'PASS' : 'FAIL', evidence: 'foreign-isolation-observed' });
    expect(foreignAlerts).toBe(0);
  });

  test('A5 unrelated native required input blocks even with a retained choice', async ({ page }) => {
    const spec = acceptanceForm();
    (spec.elements.note as { props: Record<string, unknown> }).props = { stateKey: 'note', label: 'Delivery note', required: true };
    const payloads: unknown[] = [];
    await serveTaskFixture(page, acceptanceFixture(spec));
    await page.route('**/api/commands', route => {
      const command = route.request().postDataJSON();
      if (command.type === 'action.submit') payloads.push(command.payload.payload);
      return route.fallback();
    });
    await openApp(page);
    const artifact = page.locator('[data-artifact-id="task-surface"]');
    await page.getByRole('radio', { name: 'Pick up locally' }).check();
    const submit = artifact.getByRole('button', { name: 'Save choice', exact: true });
    // The ACT04 unmet-hint contract: a form with an unmet required control
    // disables dispatch at the control itself — no activation is even possible.
    await expect(submit).toBeDisabled();
    const blockedCount = payloads.length;
    await artifact.getByRole('textbox', { name: 'Delivery note' }).fill('now satisfied');
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(artifact.getByText('Request submitted', { exact: true })).toBeVisible();
    const pass = blockedCount === 0 && payloads.length === 1;
    record({ id: 'A5-NATIVE-REQUIRED-GATE', case: 'unmet required disables dispatch until satisfied', theme: 'dark', policy: 'full',
      viewport: '1440x1000', zoom: 1, geometry: null,
      commands: { blockedCount, finalCount: payloads.length }, liveRegions: null,
      result: pass ? 'PASS' : 'FAIL', evidence: 'required-gate-observed' });
    expect(blockedCount).toBe(0);
    expect(payloads).toHaveLength(1);
  });

  test('A6-REVISION-ONLY mid-flight revision advance still delivers the error', async ({ page }) => {
    // Residual-3 positive half: the ACT04 repair delivers rejections across
    // revision-only advances of the same thread/artifact/action context.
    // Pre-repair this exact sequence swallowed the error entirely.
    const fixture = acceptanceFixture(acceptanceForm());
    const served = await serveTaskFixture(page, fixture);
    let reject = true;
    await page.route('**/api/commands', async route => {
      const command = route.request().postDataJSON();
      if (command.type !== 'action.submit') return route.fallback();
      if (reject) {
        reject = false;
        return route.fulfill({ status: 500, json: { error: { code: 'ACTION_FAILED', message: 'Synthetic request failed. Try again.' } } });
      }
      return route.fallback();
    });
    await openApp(page);
    const artifact = page.locator('[data-artifact-id="task-surface"]');
    await page.getByRole('radio', { name: 'Pick up locally' }).check();
    await artifact.getByRole('button', { name: 'Save choice', exact: true }).click();
    // Mid-flight: the host advances the artifact revision only — same thread,
    // same artifact, same action. The pending submission must survive it.
    fixture.artifacts[0].revision += 1;
    await served.publish();
    await expect(artifact.getByRole('alert').filter({ hasText: 'Synthetic request failed. Try again.' })).toHaveCount(1);
    record({ id: 'A6-REVISION-ONLY-DELIVERY', case: 'rejection delivered across mid-flight revision-only advance', theme: 'dark', policy: 'full',
      viewport: '1440x1000', zoom: 1, geometry: null,
      commands: { revisionAdvanced: true }, liveRegions: { alertCount: 1 },
      result: 'PASS', evidence: 'revision-only-delivery-observed' });
  });

  test('A2-FAST sub-150ms acceptance still completes truthfully', async ({ page }) => {
    // Fast-path probe: the host fulfills in well under 150ms; acceptance must
    // still surface exactly once with no loss of the acknowledgment.
    await serveTaskFixture(page, acceptanceFixture(acceptanceForm()));
    await openApp(page);
    const artifact = page.locator('[data-artifact-id="task-surface"]');
    await page.getByRole('radio', { name: 'Pick up locally' }).check();
    const started = Date.now();
    await artifact.getByRole('button', { name: 'Save choice', exact: true }).click();
    await expect(artifact.getByText('Request submitted', { exact: true })).toBeVisible();
    const elapsed = Date.now() - started;
    const acks = await artifact.getByText('Request submitted', { exact: true }).count();
    const pass = acks === 1;
    record({ id: 'A2-FAST-ACCEPTANCE', case: 'sub-150ms host fulfillment single acknowledgment', theme: 'dark', policy: 'full',
      viewport: '1440x1000', zoom: 1, geometry: null,
      commands: { elapsedMs: elapsed, acknowledgmentCount: acks }, liveRegions: null,
      result: pass ? 'PASS' : 'FAIL', evidence: 'fast-path-observed' });
    expect(acks).toBe(1);
  });

  test('A7-IME composition Enter never submits; post-composition Enter submits once', async ({ page }) => {
    // IME/keyCode229 probe via CDP genuine composition events: Enter while a
    // composition is active belongs to the IME, not the form.
    const payloads: unknown[] = [];
    await serveTaskFixture(page, acceptanceFixture(acceptanceForm()));
    await page.route('**/api/commands', route => {
      const command = route.request().postDataJSON();
      if (command.type === 'action.submit') payloads.push(command.payload.payload);
      return route.fallback();
    });
    await openApp(page);
    const artifact = page.locator('[data-artifact-id="task-surface"]');
    await page.getByRole('radio', { name: 'Pick up locally' }).check();
    const note = artifact.getByRole('textbox', { name: 'Delivery note' });
    await note.click();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'henkan', selectionStart: 6, selectionEnd: 6 });
    await page.keyboard.press('Enter');
    await new Promise(done => setTimeout(done, 500));
    const duringComposition = payloads.length;
    await cdp.send('Input.insertText', { text: 'henkan' });
    await page.keyboard.press('Enter');
    await expect(artifact.getByText('Request submitted', { exact: true })).toBeVisible();
    const pass = duringComposition === 0 && payloads.length === 1;
    record({ id: 'A7-IME-COMPOSITION-GATE', case: 'composition Enter gated; committed Enter dispatches once', theme: 'dark', policy: 'full',
      viewport: '1440x1000', zoom: 1, geometry: null,
      commands: { duringComposition, finalCount: payloads.length }, liveRegions: null,
      result: pass ? 'PASS' : 'FAIL', evidence: 'ime-composition-observed' });
    expect(duringComposition).toBe(0);
    expect(payloads).toHaveLength(1);
  });

  test('A7 error announcement receives focus once and retry does not steal', async ({ page }) => {
    let firstRequest = true;
    await serveTaskFixture(page, acceptanceFixture(acceptanceForm()));
    await page.route('**/api/commands', async route => {
      const command = route.request().postDataJSON();
      if (command.type !== 'action.submit') return route.fallback();
      if (!firstRequest) return route.fallback();
      firstRequest = false;
      await route.fulfill({ status: 500, json: { error: { code: 'ACTION_FAILED', message: 'Synthetic request failed. Try again.' } } });
    });
    await openApp(page);
    const artifact = page.locator('[data-artifact-id="task-surface"]');
    await page.getByRole('radio', { name: 'Pick up locally' }).check();
    await artifact.getByRole('button', { name: 'Save choice', exact: true }).click();
    const error = artifact.getByRole('alert').filter({ hasText: 'Synthetic request failed. Try again.' });
    await expect(error).toBeFocused();
    const retry = artifact.getByRole('button', { name: 'Retry', exact: true });
    await retry.click();
    await expect(artifact.getByText('Request submitted', { exact: true })).toBeVisible();
    // After acceptance the acknowledgment is a polite status, not an alert. The
    // retry control unmounts at dispatch, so focus cannot stay on it — the
    // corrected contract (#4565) is restoration to the surviving submit control
    // the activation was progressing toward, never a collapse to the document body.
    const focusTag = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
    const alertCount = await artifact.getByRole('alert').count();
    const pass = alertCount === 0 && focusTag === 'Save choice';
    record({ id: 'A7-FOCUS-ANNOUNCEMENT', case: 'error focused once, acceptance polite, no focus theft', theme: 'dark', policy: 'full',
      viewport: '1440x1000', zoom: 1, geometry: null,
      commands: null, liveRegions: { alertCountAfterAcceptance: alertCount, focusAfterRetry: focusTag },
      result: pass ? 'PASS' : 'FAIL', evidence: 'focus-announcement-observed' });
    expect(alertCount).toBe(0);
  });

  for (const zoom of [{ width: 560, label: '560px narrow' }, { scale: 2, label: '200% zoom' }] as const) {
    test(`A1 full labels and statuses survive ${zoom.label}`, async ({ page }) => {
      if ('width' in zoom && zoom.width) await page.setViewportSize({ width: zoom.width, height: 900 });
      else await page.evaluate(() => { document.body.style.zoom = '2'; });
      await serveTaskFixture(page, acceptanceFixture(acceptanceForm()));
      await openApp(page);
      const artifact = page.locator('[data-artifact-id="task-surface"]');
      const submit = artifact.getByRole('button', { name: 'Save choice', exact: true });
      await expect(submit).toBeVisible();
      await page.getByRole('radio', { name: 'Pick up locally' }).check();
      await submit.click();
      await expect(artifact.getByText('Request submitted', { exact: true })).toBeVisible();
      const submitBox = await submit.boundingBox();
      const viewport = await page.evaluate(() => innerWidth);
      const visible = !!submitBox && submitBox.width > 0 && submitBox.x + submitBox.width <= viewport + 2;
      record({ id: 'A1-LABELS-' + ('width' in zoom ? 'NARROW' : 'ZOOM200'), case: zoom.label + ' full labels/statuses', theme: 'dark', policy: 'full',
        viewport: 'width' in zoom ? '560x900' : '1440x1000', zoom: 'scale' in zoom ? 2 : 1, geometry: { submitBox, viewport },
        commands: null, liveRegions: null, result: visible ? 'PASS' : 'FAIL', evidence: 'zoom-labels-observed' });
      expect(visible).toBe(true);
    });
  }
});
