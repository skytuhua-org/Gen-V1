import { expect, test } from '@playwright/test';
import type { HostCommand, UserStateRecord } from '../../packages/contracts';
import { taskDesignScenes } from '../../scripts/task-design-scenes';
import { holdArtifactJournal, releaseArtifactJournal } from './artifact-settle-host';
import { serveTaskFixture, serveTaskSplitLayout, taskFixture } from './task-interface-fixture';
import { quiescent } from './settle';

test('desktop recovered draft keeps the save control readable and clears a failed attempt after retry', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const scene = taskDesignScenes().find(item => item.id === 'pr-light')!;
  const snapshot = taskFixture(scene.spec, scene.inputs, scene.values);
  snapshot.settings.theme = 'light';
  snapshot.settings.preferences = { motion: 'system' };
  snapshot.artifacts[0].title = scene.title;
  snapshot.artifacts[0].actions.resolve = { kind: 'agent' };
  snapshot.messages[0].role = 'user';
  snapshot.messages[0].content = scene.request;
  snapshot.threads[0].title = scene.threadTitle ?? scene.title;
  snapshot.threads[0].projectName = 'Task-specific interface review';
  const draft = { commit: 'local2' };
  const failure = 'The workspace is temporarily offline. Try saving again after the local host reconnects.';
  const attempts: HostCommand[] = [];
  let failFirst!: () => void, acceptRetry!: () => void;
  const firstHeld = new Promise<void>(resolve => { failFirst = resolve; });
  const retryHeld = new Promise<void>(resolve => { acceptRetry = resolve; });
  await holdArtifactJournal(page, draft);
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: [] } }));
  await page.route('**/api/commands', async route => {
    const command = route.request().postDataJSON() as HostCommand;
    if (command.type !== 'state.save') return route.fallback();
    attempts.push(command);
    if (attempts.length === 1) {
      await firstHeld;
      return route.fulfill({ status: 503, json: { error: { code: 'FIXTURE_OFFLINE', message: failure } } });
    }
    await retryHeld;
    return route.fallback();
  });

  try {
    await page.goto('/');
    expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1920, 1080, 1]);
    const artifact = page.locator('.artifact[data-artifact-id="task-surface"]');
    const header = artifact.locator('.artifact-header'), save = header.locator('.save-state');
    const status = header.locator('.artifact-save-feedback').getByRole('status');
    const alert = artifact.getByRole('alert').filter({ hasText: failure });
    const selected = artifact.getByRole('button', { name: 'Handle inactive sessions', exact: true });
    await expect(artifact).toHaveAttribute('data-artifact-pending', 'true');
    await releaseArtifactJournal(page);
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    await expect(status).toHaveText('Recovered draft · save to sync');
    await expect(header.locator('.artifact-compact-actions')).toHaveCount(0);
    const original = await save.elementHandle();
    const headerHeight = await header.evaluate(node => node.getBoundingClientRect().height);
    const checkControl = async (label: string) => {
      await expect.soft(save).toHaveAccessibleName(label, { timeout: 900 });
      expect(await save.evaluate((node, before) => node === before, original)).toBe(true);
      const rendered = await save.evaluate(node => {
        const label = node.querySelector(':scope > span')!, glyph = node.querySelector(':scope > svg')!;
        const heading = node.closest('.artifact-header')!, toolbar = node.closest('.artifact-tools')!;
        const range = document.createRange(); range.selectNodeContents(label);
        const rect = node.getBoundingClientRect();
        const inner = { left: rect.left + node.clientLeft, top: rect.top + node.clientTop,
          right: rect.left + node.clientLeft + node.clientWidth, bottom: rect.top + node.clientTop + node.clientHeight };
        const fits = (box: DOMRect, area = inner) => box.width > 0 && box.height > 0 && box.left >= area.left - .75 &&
          box.top >= area.top - .75 && box.right <= area.right + .75 && box.bottom <= area.bottom + .75;
        const icon = glyph.getBoundingClientRect(), title = heading.querySelector('.artifact-title')!.getBoundingClientRect();
        return { text: label.textContent?.trim(), glyphWidth: icon.width, textFits: fits(range.getBoundingClientRect()), iconFits: fits(icon),
          controlFits: fits(rect, toolbar.getBoundingClientRect()), headerFits: fits(toolbar.getBoundingClientRect(), heading.getBoundingClientRect()),
          firstControl: toolbar.firstElementChild === node,
          painted: [node, label, glyph].every(part => getComputedStyle(part).visibility === 'visible' && Number(getComputedStyle(part).opacity) > 0),
          titleGap: toolbar.getBoundingClientRect().left - title.right, headerHeight: heading.getBoundingClientRect().height };
      });
      expect.soft(rendered.text).toBe(label);
      expect.soft(rendered.glyphWidth).toBeCloseTo(12, 0);
      expect.soft(rendered, `${label} keeps its icon and text within the visible control`).toMatchObject({
        textFits: true, iconFits: true, controlFits: true, headerFits: true, firstControl: true, painted: true,
      });
      expect(rendered.titleGap).toBeGreaterThanOrEqual(0);
      expect(rendered.headerHeight).toBe(headerHeight);
    };

    expect(attempts).toHaveLength(0);
    await checkControl('Save recovered draft');
    await save.press('Enter');
    await expect.poll(() => attempts.length).toBe(1);
    await expect(status).toHaveText('Saving…');
    await expect(save).toBeFocused();
    await checkControl('Saving…');
    await page.keyboard.press('Enter');
    expect(attempts).toHaveLength(1);
    failFirst();
    await expect(alert).toHaveText(failure);
    await expect(alert).toHaveCount(1);
    await expect(save).toBeFocused();
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    await checkControl('Retry save');
    await page.keyboard.press('Enter');
    await expect.poll(() => attempts.length).toBe(2);
    await expect(status).toHaveText('Saving…');
    await checkControl('Saving…');
    await expect(save).toBeFocused();
    expect(host.snapshot.userStates[0].revision).toBe(0);
    acceptRetry();
    await expect(status).toHaveText('Saved');
    await expect.soft(alert).toHaveCount(0, { timeout: 900 });
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    await expect(save).toBeFocused();
    await checkControl('Saved');
    expect(host.snapshot.userStates[0]).toMatchObject({ revision: 1, values: draft });
    expect(attempts.map(({ payload }) => ({ stateId: payload.stateId, baseRevision: payload.baseRevision, values: payload.values })))
      .toEqual(Array.from({ length: 2 }, () => ({ stateId: 'task-state', baseRevision: 0, values: draft })));
    expect(attempts[0].payload.clientId).toEqual(expect.any(String));
    expect(attempts[1].payload.clientId).toBe(attempts[0].payload.clientId);
    expect(Number(attempts[1].payload.clientSequence)).toBeGreaterThan(Number(attempts[0].payload.clientSequence));
    expect(host.commands.filter(command => command.type === 'state.save')).toHaveLength(1);
  } finally {
    failFirst();
    acceptRetry();
  }
});

test('an older snapshot cannot replace a newer acknowledged selection', async ({ page }) => {
  const snapshot = taskFixture({ root: 'records', elements: {
    records: { type: 'Table', props: { rowsBinding: 'rows', stateKey: 'selection', rowKey: 'id', caption: 'Review records', columns: [{ key: 'name', label: 'Name' }] } },
  } }, { rows: [{ id: 'row-0', name: 'First record' }] }, { selection: ['row-0'] });
  snapshot.userStates[0].revision = 1;
  const host = await serveTaskFixture(page, snapshot);
  await serveTaskSplitLayout(page, snapshot);
  const saves: UserStateRecord[] = [];
  let visibleState = structuredClone(snapshot.userStates[0]), endHeld = false;
  let releaseFirst!: () => void, releaseEnd!: () => void;
  const firstReceipt = new Promise<void>(resolve => { releaseFirst = resolve; });
  const finalEnd = new Promise<void>(resolve => { releaseEnd = resolve; });
  await page.route('**/api/snapshot', route => route.fulfill({ json: { ...snapshot, userStates: [visibleState] } }));
  await page.route('**/api/commands', async route => {
    const command = route.request().postDataJSON() as HostCommand;
    if (command.type === 'state.save') {
      const accepted = { ...snapshot.userStates[0], revision: snapshot.userStates[0].revision + 1, values: command.payload.values as Record<string, unknown> };
      snapshot.userStates[0] = accepted; snapshot.seq++; saves.push(accepted);
      if (saves.length === 1) await firstReceipt;
      return route.fulfill({ json: { commandId: command.id, eventSeq: snapshot.seq, result: accepted } });
    }
    if (command.type === 'edit.end' && saves.length === 2) { endHeld = true; await finalEnd; }
    await route.fallback();
  });
  try {
    await page.goto('/');
    // Cold Vite loading and canonical pane mounting precede this save-order
    // regression. No user action or host mutation occurs before the first check.
    await page.locator('[data-split-view="thread:task-thread"]').getByRole('table', { name: 'Review records', exact: true }).waitFor({ state: 'visible' });
    const selected = page.getByRole('checkbox', { name: 'Select row 1', exact: true });
    // The shell bootstraps through a dynamic import after the load event.
    // Bound initial readiness separately from the selection assertions below.
    await expect(selected).toBeVisible({ timeout: 15_000 });
    await expect(selected).toBeChecked();
    await selected.click();
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toMatchObject({ revision: 2, values: { selection: [] } });
    await selected.click(); await expect(selected).toBeChecked();
    // Revision 2 reaches the renderer while the newer local edit is still dirty.
    visibleState = structuredClone(saves[0]); snapshot.messages[0].content = 'Earlier projection received';
    await host.publish(); await expect(page.getByText('Earlier projection received', { exact: true })).toBeVisible();
    await expect(selected).toBeChecked(); releaseFirst();
    await expect.poll(() => endHeld).toBe(true);
    expect(saves[1]).toMatchObject({ revision: 3, values: { selection: ['row-0'] } });
    // The save receipt is authoritative before the next full snapshot arrives.
    snapshot.messages[0].content = 'Newer save acknowledged';
    await host.publish(); await expect(page.getByText('Newer save acknowledged', { exact: true })).toBeVisible();
    await expect(selected).toBeChecked(); expect(saves).toHaveLength(2);
    releaseEnd(); visibleState = structuredClone(saves[1]); await host.publish();
    await expect(page.locator('.save-state')).toHaveText('Saved');
    // A genuinely later host edit must still be applied.
    visibleState = { ...visibleState, revision: 4, values: { selection: [] } };
    snapshot.userStates[0] = visibleState; await host.publish();
    await expect(selected).not.toBeChecked();
    // Observe beyond the 500 ms autosave debounce: host updates must stay clean.
    expect(await quiescent(page, 650, async () => [saves.length, await page.locator('.save-state').textContent()])).toHaveLength(1);
    await expect(page.locator('.save-state')).toHaveText('Saved'); expect(saves).toHaveLength(2);
  } finally { releaseFirst(); releaseEnd(); }
});
