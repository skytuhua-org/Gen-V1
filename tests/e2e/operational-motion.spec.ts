import { test, expect, type Locator, type Page } from '@playwright/test';
import { graphData, graphSpec, type PRPhase } from '../../scripts/review-pr';
import { taskDesignScenes } from '../../scripts/task-design-scenes';
import { branchGraphData, branchGraphSpec, migrationTableSpec, serveTaskFixture, taskFixture, type TaskSpec } from './task-interface-fixture';

const flushFrames = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

type PrimaryColors = { foreground: string; background: string; opacity: number; contrast: number };
type GraphSummaryCue = { duration: number; frames: Keyframe[] };

function primaryColors(element: Locator, observeHover = false): Promise<PrimaryColors> {
  return element.evaluate((node, watchHover) => {
    const rgba = (color: string) => {
      const [r, g, b, alpha = 1] = color.match(/[\d.]+/g)!.map(Number);
      return { channels: [r, g, b], alpha };
    };
    const over = (front: ReturnType<typeof rgba>, back: number[]) => front.channels.map((channel, i) => channel * front.alpha + back[i] * (1 - front.alpha));
    const luminance = (rgb: number[]) => rgb.map(channel => {
      const value = channel / 255;
      return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
    }).reduce((sum, channel, i) => sum + channel * [.2126, .7152, .0722][i], 0);
    const behind: string[] = [];
    for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) behind.unshift(getComputedStyle(ancestor).backgroundColor);
    const surface = behind.reduce((back, background) => over(rgba(background), back), [255, 255, 255]);
    const read = () => {
      const style = getComputedStyle(node), opacity = Number(style.opacity), foreground = style.color, background = style.backgroundColor;
      const fill = over(rgba(background), surface), ink = over(rgba(foreground), fill);
      const fadedFill = luminance(over({ channels: fill, alpha: opacity }, surface));
      const fadedInk = luminance(over({ channels: ink, alpha: opacity }, surface));
      return { foreground, background, opacity, contrast: (Math.max(fadedInk, fadedFill) + .05) / (Math.min(fadedInk, fadedFill) + .05) };
    };
    if (watchHover) Object.assign(window, { operationHover: new Promise<PrimaryColors[]>(resolve => {
      node.addEventListener('pointerenter', () => {
        const frames: PrimaryColors[] = [];
        let measuring = true;
        const sample = () => {
          if (!measuring) return;
          frames.push(read());
          requestAnimationFrame(sample);
        };
        sample();
        requestAnimationFrame(async () => {
          const transitions = node.getAnimations().filter(animation => animation instanceof CSSTransition && animation.transitionProperty === 'background-color');
          await Promise.allSettled(transitions.map(transition => transition.finished));
          measuring = false;
          resolve([...frames, read()]);
        });
      }, { once: true });
    }) });
    return read();
  }, observeHover);
}

const prAppearances = [
  { name: 'default dark', theme: 'dark', accent: null, motion: 'full', ordinary: ['rgb(255, 255, 255)', 'rgb(49, 81, 214)'] },
  { name: 'bright custom dark', theme: 'dark', accent: '#6B8CD3', motion: 'full', ordinary: ['rgb(0, 0, 0)', 'rgb(107, 140, 211)'] },
  { name: 'dark custom dark', theme: 'dark', accent: '#7C5AC8', motion: 'reduced', ordinary: ['rgb(255, 255, 255)', 'rgb(124, 90, 200)'] },
  { name: 'default light full', theme: 'light', accent: null, motion: 'full', ordinary: ['rgb(255, 255, 255)', 'rgb(49, 81, 214)'] },
  { name: 'bright custom light reduced', theme: 'light', accent: '#6B8CD3', motion: 'reduced', ordinary: ['rgb(0, 0, 0)', 'rgb(107, 140, 211)'] },
  { name: 'bright custom light', theme: 'light', accent: '#6B8CD3', motion: 'off', ordinary: ['rgb(0, 0, 0)', 'rgb(107, 140, 211)'] },
] as const;

function withOrdinaryPrimary(spec: TaskSpec): TaskSpec {
  const root = spec.elements[spec.root];
  root.children = [...(root.children ?? []), 'ordinary'];
  spec.elements.ordinary = { type: 'Button', props: { label: 'Ordinary primary', actionId: 'ordinary', tone: 'primary' } };
  return spec;
}

for (const appearance of prAppearances) test(`PR phases retain readable authored operations and merge history (${appearance.name})`, async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ reducedMotion: appearance.motion === 'reduced' ? 'reduce' : 'no-preference' });
  const scene = taskDesignScenes().find(item => item.id === `pr-${appearance.theme}`)!;
  const initial = taskFixture(withOrdinaryPrimary(structuredClone(scene.spec)), structuredClone(scene.inputs));
  initial.artifacts[0].title = scene.title;
  initial.messages[0].content = scene.request;
  initial.messages[0].role = 'user';
  initial.threads[0].title = scene.threadTitle ?? scene.title;
  initial.threads[0].projectName = 'Task-specific interface review';
  initial.settings.theme = appearance.theme;
  initial.settings.preferences = { customAccent: appearance.accent, motion: appearance.motion === 'off' ? 'off' : 'system' };
  initial.artifacts[0].actions = { resolve: { kind: 'agent' }, merge: { kind: 'agent' }, ordinary: { kind: 'agent' } };
  let releaseResolve!: () => void, releaseMerge!: () => void;
  const resolvingHeld = new Promise<void>(resolve => { releaseResolve = resolve; });
  const mergingHeld = new Promise<void>(resolve => { releaseMerge = resolve; });
  const publish = async (phase: PRPhase, checks = 0) => {
    initial.artifacts[0].spec = withOrdinaryPrimary(graphSpec('vertical', phase));
    initial.artifacts[0].revision++;
    fixture.setInput('graph', graphData(phase, checks));
    await fixture.publish();
  };
  const fixture = await serveTaskFixture(page, initial, async ({ payload }) => {
    if (payload.actionId === 'resolve') {
      await publish('resolving', 8);
      await resolvingHeld;
      await publish('ready');
    }
    if (payload.actionId === 'merge') {
      await publish('merging');
      await mergingHeld;
      await publish('merged');
    }
    return { synthetic: true };
  });
  const commands = () => fixture.commands.filter(command => command.type === 'action.submit');
  await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
  await page.addInitScript(() => {
    const cues: GraphSummaryCue[] = [];
    const pulses: Record<string, string> = {};
    Object.assign(window, { graphSummaryCues: cues, graphMergePulses: pulses });
    document.addEventListener('animationstart', event => {
      if (event.animationName !== 'task-merge-pulse' || !(event.target instanceof Element)) return;
      const id = event.target.closest('[data-node-id]')?.getAttribute('data-node-id');
      if (id) pulses[id] = getComputedStyle(event.target).animationDuration;
    });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function(frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches('.task-graph-summary') && Array.isArray(frames)) {
        cues.push({ duration: Number(animation.effect?.getTiming().duration), frames });
      }
      return animation;
    };
  });
  try {
    await page.goto('/');
    expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
    await expect(page.locator('html')).toHaveAttribute('data-theme', appearance.theme);
    const graph = page.locator('.task-graph'), footer = graph.locator('.task-graph-footer-actions');
    const button = (name: string) => footer.getByRole('button', { name, exact: true });
    const ordinary = page.getByRole('button', { name: 'Ordinary primary', exact: true });
    const resolve = button('Resolve conflicts');
    await expect(resolve).toBeEnabled();
    const [foreground, background] = appearance.ordinary;
    expect(await primaryColors(ordinary)).toMatchObject({ foreground, background, opacity: 1 });
    const graphIdentity = await graph.elementHandle(), resolveIdentity = await resolve.elementHandle();
    const assertActive = async (action: Locator) => {
      const colors = await primaryColors(action);
      expect.soft(colors.foreground).toBe('rgb(255, 255, 255)');
      expect.soft(colors.background).toBe(appearance.theme === 'dark' ? 'rgb(31, 31, 31)' : 'rgb(32, 32, 32)');
      expect.soft(colors.contrast).toBeGreaterThanOrEqual(4.5);
    };
    const assertBusy = async (action: Locator, prior: Awaited<ReturnType<Locator['elementHandle']>>) => {
      await expect(action).toBeDisabled();
      expect(await action.evaluate((node, before) => node === before && (node as HTMLButtonElement).disabled, prior)).toBe(true);
      await action.evaluate(async node => {
        void getComputedStyle(node).color;
        const transitions = node.getAnimations().filter(animation => animation instanceof CSSTransition);
        await Promise.allSettled(transitions.map(transition => transition.finished));
      });
      const colors = await primaryColors(action);
      expect.soft(colors.opacity).toBe(1);
      expect.soft(colors.contrast).toBeGreaterThanOrEqual(4.5);
    };
    await assertActive(resolve);
    if (appearance.name === 'bright custom dark') {
      await primaryColors(resolve, true);
      await resolve.hover();
      const hover = await page.evaluate(() => (window as unknown as { operationHover: Promise<PrimaryColors[]> }).operationHover);
      expect(hover.length).toBeGreaterThan(1);
      expect.soft(Math.min(...hover.map(color => color.contrast))).toBeGreaterThanOrEqual(4.5);
      expect.soft(new Set(hover.map(color => color.foreground))).toEqual(new Set(['rgb(255, 255, 255)']));
      expect.soft(hover.at(-1)?.background).toBe('rgb(38, 38, 38)');
      await page.mouse.move(10, 10);
    }
    const existingRow = graph.getByRole('button', { name: 'Handle inactive sessions', exact: true });
    await existingRow.press('Enter');
    const rowIdentity = await existingRow.elementHandle();
    await resolve.press('Enter');
    const resolving = button('Resolving…');
    await assertBusy(resolving, resolveIdentity);
    await expect(graph.locator('.task-graph-summary')).toHaveText('Running checks · 8/42');
    await expect(graph.locator('[data-node-id=resolution]')).toContainText('Resolve overlapping session changes');
    await resolving.press('Enter');
    expect(commands()).toHaveLength(1);
    releaseResolve();
    const merge = button('Merge');
    await expect(merge).toBeEnabled();
    const mergeIdentity = await merge.elementHandle();
    await assertActive(merge);
    await expect(graph.getByLabel('Source check summaries')).toContainText('Preview');
    await merge.press('Enter');
    const merging = button('Merging…');
    await assertBusy(merging, mergeIdentity);
    await expect(graph.locator('.task-graph-summary')).toHaveText('Merging…');
    await merging.press('Enter');
    expect(commands()).toHaveLength(2);
    const summary = graph.locator('.task-graph-summary');
    const summaryIdentity = await summary.elementHandle();
    releaseMerge();
    await expect(graph).toHaveAttribute('data-tone', 'merged');
    await expect(summary).toHaveText('Merged');
    expect(await summary.evaluate((node, before) => node === before, summaryIdentity)).toBe(true);
    await summary.evaluate(async node => {
      void getComputedStyle(node).color;
      await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
    });
    const mergedColors = await primaryColors(summary.locator(':scope > span'));
    expect.soft(mergedColors.foreground).toBe(appearance.theme === 'light' ? 'rgb(109, 62, 162)' : 'rgb(166, 122, 244)');
    expect.soft(mergedColors.contrast).toBeGreaterThanOrEqual(4.5);
    expect(await summary.locator(':scope > svg').evaluate(node => getComputedStyle(node).stroke)).toBe('rgb(166, 122, 244)');
    const mergedEdge = graph.locator('.graph-edge[data-from="resolution"][data-to="merge"]');
    await expect.poll(() => mergedEdge.evaluate(node => getComputedStyle(node).stroke)).toBe('rgb(161, 135, 223)');
    await expect(graph.locator('.task-graph-checks')).toHaveCount(0);
    await expect(footer).toHaveCount(0);
    await expect(graph.locator('[data-node-id=merge]')).toContainText('Merge pull request #128');
    await expect(existingRow).toHaveAttribute('aria-pressed', 'true');
    expect(await graph.evaluate((node, before) => node === before, graphIdentity)).toBe(true);
    expect(await existingRow.evaluate((node, before) => node === before, rowIdentity)).toBe(true);
    await graph.getByText('Inspect source', { exact: true }).press('Enter');
    await expect(graph.getByText('Recorded PR fixture. External GitHub and CI effects are simulated.', { exact: true })).toBeVisible();
    const cues = await page.evaluate(() => (window as unknown as { graphSummaryCues: GraphSummaryCue[] }).graphSummaryCues);
    const full = appearance.motion === 'full';
    const frames = full ? [{ opacity: .5, transform: 'translateY(3px)' }, { opacity: 1, transform: 'translateY(0)' }] : [{ opacity: .5 }, { opacity: 1 }];
    expect(cues).toEqual(appearance.motion === 'off' ? [] : Array.from({ length: 4 }, () => ({ duration: full ? 220 : 80, frames })));
    expect(await page.evaluate(() => (window as unknown as { graphMergePulses: Record<string, string> }).graphMergePulses))
      .toEqual(full ? { local: '0.7s', local2: '0.7s', merge: '0.7s', resolution: '0.7s' } : {});
    expect(await primaryColors(ordinary)).toMatchObject({ foreground, background, opacity: 1 });
    expect(commands().map(({ payload }) => ({ action: payload.actionId, revision: payload.revision, dataRevisions: payload.dataRevisions, payload: payload.payload }))).toEqual([
      { action: 'resolve', revision: 1, dataRevisions: { 'input-graph': 1 }, payload: {} },
      { action: 'merge', revision: 3, dataRevisions: { 'input-graph': 3 }, payload: {} },
    ]);
    if (appearance.theme === 'light' && appearance.motion === 'off') {
      const data = graphData('merged');
      fixture.setInput('graph', { ...data, tone: 'neutral', summary: { ...data.summary, label: 'Integration recorded' } });
      await fixture.publish();
      await expect(graph).toHaveAttribute('data-tone', 'neutral');
      await expect(summary).toHaveText('Integration recorded');
      const authoredColors = await primaryColors(summary.locator(':scope > span'));
      expect(authoredColors.foreground).toBe('rgb(109, 62, 162)');
      expect(authoredColors.contrast).toBeGreaterThanOrEqual(4.5);
      expect(commands()).toHaveLength(2);
    }
  } finally {
    releaseResolve();
    releaseMerge();
  }
});

test('vertical row dots and existing SVG endpoints remain attached throughout history insertion', async ({ page }) => {
  const fixture = await serveTaskFixture(page, taskFixture(branchGraphSpec('vertical'), { graph: branchGraphData })); await page.goto('/');
  await expect(page.locator('[data-node-id=base]')).toBeVisible();
  await expect.poll(() => page.locator('.task-graph').evaluate(graph => graph.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running' ).length)).toBe(0);
  fixture.setInput('graph', { ...branchGraphData, nodes: [{ id: 'inserted', label: 'Resolved merge', lane: 0, status: 'success' }, ...branchGraphData.nodes] });
  await fixture.publish(); await expect(page.locator('[data-node-id=inserted]')).toBeVisible();
  const samples = await page.locator('.task-graph').evaluate(async graph => {
    const gaps: number[] = [], rowPositions: number[] = [], arrivingOpacity: number[] = [], start = performance.now();
    while (performance.now() - start < 420) {
      const path = graph.querySelector<SVGPathElement>('.graph-edge')!, point = path.getPointAtLength(0), transform = path.getScreenCTM()!;
      const endpoint = new DOMPoint(point.x, point.y).matrixTransform(transform), dot = graph.querySelector('[data-node-id=base] .task-graph-dot')!.getBoundingClientRect();
      gaps.push(Math.hypot(endpoint.x - dot.x - dot.width / 2, endpoint.y - dot.y - dot.height / 2)); rowPositions.push(dot.y); arrivingOpacity.push(Number(getComputedStyle(graph.querySelector('[data-node-id=inserted]')!).opacity));
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    return { gaps, rowPositions, arrivingOpacity };
  });
  expect(Math.max(...samples.gaps)).toBeLessThan(2);
  expect(Math.max(...samples.rowPositions) - Math.min(...samples.rowPositions)).toBeGreaterThan(2);
  expect(Math.min(...samples.arrivingOpacity)).toBeLessThan(.95);
});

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

test('column geometry arrives continuously while the existing header stays mounted', async ({ page }) => {
  const spec = { root: 'table', elements: { table: { type: 'Table', props: { rowsBinding: 'rows', columns: [{ key: 'workspace', label: 'Workspace' }, { key: 'name', label: 'Name' }], rowKey: 'id' } } } };
  const fixture = await serveTaskFixture(page, taskFixture(spec, { rows: [{ id: 'one', name: 'Ada', workspace: 'studio' }] })); await page.goto('/');
  const header = page.getByRole('columnheader', { name: 'Name' }); const identity = await header.elementHandle();
  await header.evaluate(node => {
    const table = node.closest('table')!;
    Object.assign(window, { operationalColumnMotion: new Promise<number[]>(resolve => {
      const observer = new MutationObserver(() => {
        if (table.querySelector('th[data-column-key=workspace]')) return;
        observer.disconnect();
        const values: number[] = [], start = performance.now();
        const sample = () => { const cell = table.querySelector('td[data-column-key=name]'); if (cell) values.push(cell.getBoundingClientRect().x); if (performance.now() - start < 320) requestAnimationFrame(sample); else resolve(values); };
        sample();
      }); observer.observe(table, { childList: true, subtree: true });
    }) });
  });
  fixture.snapshot.artifacts[0].spec!.elements.table.props.columns = [{ key: 'name', label: 'Name' }]; fixture.snapshot.artifacts[0].revision++; await fixture.publish();
  await expect(page.getByRole('columnheader', { name: 'Workspace' })).toHaveCount(0);
  expect(await header.evaluate((node, old) => node === old, identity)).toBe(true);
  const positions = await page.evaluate(() => (window as unknown as { operationalColumnMotion: Promise<number[]> }).operationalColumnMotion);
  expect(Math.max(...positions) - Math.min(...positions)).toBeGreaterThan(10);
});

test('context shell keeps header, body and footer bands and compacting shimmers without predicting token totals', async ({ page }) => {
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
  await page.getByRole('button', { name: 'Inspect context usage' }).click();
  const dialog = page.getByRole('dialog', { name: 'Context inspector' });
  const identity = await dialog.elementHandle();
  const bands = await dialog.evaluate(node => Array.from(node.querySelectorAll(':scope > header,:scope > .context-inspector-body,:scope > footer')).map(band => band.tagName.toLowerCase()));
  expect(bands).toEqual(['header', 'div', 'footer']);
  expect(await dialog.evaluate(node => [getComputedStyle(node).animationName, getComputedStyle(node).animationDuration])).toEqual(['context-shell-enter', '0.18s']);
  const starts = () => dialog.evaluate(() => (window as unknown as { contextShellAnimationStarts: number[] }).contextShellAnimationStarts.length);
  await expect.poll(starts).toBe(1);
  await fixture.publish();
  await flushFrames(page);
  // A finished entrance may drop out of getAnimations(), but a snapshot must never restart it.
  expect(await starts()).toBe(1);
  expect(await dialog.evaluate((node, old) => node === old, identity)).toBe(true);
  fixture.snapshot.usage['task-thread'].activity = 'compacting'; await fixture.publish();
  await expect(dialog.locator('.context-compaction-shimmer')).toBeVisible(); await expect(dialog.locator('header')).toContainText('60%');
  await flushFrames(page); await expect(dialog.locator('header')).toContainText('60%');
  await flushFrames(page); await expect(dialog.locator('header')).toContainText('60%');
});

test('reduced motion skips graph travel and context shimmer while preserving source state', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const initial = taskFixture(branchGraphSpec('vertical'), { graph: branchGraphData });
  initial.usage['task-thread'] = { contextTokens: 600000, contextWindow: 1000000, inputTokens: 1000, outputTokens: 500, cost: null, sessionPercent: null, weeklyPercent: null, activity: 'compacting' };
  const fixture = await serveTaskFixture(page, initial); await page.goto('/');
  fixture.setInput('graph', { ...branchGraphData, nodes: [{ id: 'inserted', label: 'Resolved merge', lane: 0 }, ...branchGraphData.nodes] }); await fixture.publish();
  await expect(page.locator('[data-node-id=inserted]')).toBeVisible();
  expect(await page.locator('.task-graph').evaluate(node => node.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running' && ['transform', 'height', 'd'].some(key => animation.effect instanceof KeyframeEffect && animation.effect.getKeyframes().some(frame => Object.hasOwn(frame, key)))).length)).toBe(0);
  await page.getByRole('button', { name: 'Inspect context usage' }).click();
  await expect(page.locator('.context-compaction-shimmer')).toHaveCount(1);
  await expect(page.locator('.context-compaction-shimmer')).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'Context inspector' }).locator('header')).toContainText('60%');
});
test('a token decrease without a host receipt never claims freed tokens and keeps controls responsive', async ({ page }) => {
  const initial=taskFixture(branchGraphSpec('vertical'),{graph:branchGraphData});
  initial.usage['task-thread']={contextTokens:600000,contextWindow:1000000,inputTokens:1000,outputTokens:500,cost:null,sessionPercent:null,weeklyPercent:null,activity:'idle'};
  const fixture=await serveTaskFixture(page,initial);await page.goto('/');await page.getByRole('button',{name:'Inspect context usage'}).click();
  const dialog=page.getByRole('dialog',{name:'Context inspector'});await dialog.getByRole('button',{name:'Compact now',exact:true}).click();
  initial.usage['task-thread']={...initial.usage['task-thread'],contextTokens:80000};await fixture.publish();
  await flushFrames(page);await expect(dialog.getByRole('status')).not.toContainText('Freed');
  await expect(dialog.getByRole('button',{name:'Compact now',exact:true})).toBeEnabled();
  await expect(dialog.getByRole('status')).toContainText('Result not reported',{timeout:2500});
  await expect(dialog.getByRole('status')).not.toContainText('Freed');
});
