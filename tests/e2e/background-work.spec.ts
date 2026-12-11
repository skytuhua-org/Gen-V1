import { test, expect, type Page } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';

async function fixture(page: Page) {
  const requests: string[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:5821' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/widget-runtime')) {
      requests.push(url.href); return route.abort();
    }
    return route.continue();
  });
  await page.goto('/tests/e2e/fixtures/background-work.html');
  await expect(page.locator('.background-card')).toHaveCount(19);
  return { requests, errors };
}
const calls = (page: Page) => page.evaluate(() => window.backgroundWork.calls);
const card = (page: Page, workId: string) => page.locator(`.background-card[data-work-id="${workId}"]`);

test('pane toolbar has no nested banner landmark and keeps its visual keyboard contract', async ({ page }) => {
  await fixture(page);
  const toolbar = page.locator('.background-toolbar');
  await expect(toolbar).toHaveJSProperty('tagName', 'DIV');
  await expect(page.getByRole('heading', { name: 'Background work', level: 2, exact: true })).toHaveCount(1);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); document.body.focus(); });
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeFocused();
  const style = await toolbar.evaluate(element => getComputedStyle(element));
  expect({ display: style.display, alignItems: style.alignItems, gap: style.gap, minHeight: style.minHeight, padding: style.padding, position: style.position, top: style.top, zIndex: style.zIndex }).toEqual({ display: 'flex', alignItems: 'center', gap: '8px', minHeight: '46px', padding: '8px 16px', position: 'sticky', top: '0px', zIndex: '1' });
  const results = await new AxeBuilder({ page }).include('.background-work').analyze();
  expect(results.violations.filter(violation => violation.id.startsWith('landmark'))).toEqual([]);
});

test('drawer shows every required state with human metadata, elapsed and Open child task', async ({ page }) => {
  const { requests, errors } = await fixture(page);
  await expect(card(page, 'w-queued').locator('.background-state')).toHaveText('Waiting');
  await expect(card(page, 'w-running').locator('.background-state')).toHaveText('Running');
  await expect(card(page, 'w-human').locator('.background-state').first()).toHaveText('Waiting for you');
  await expect(card(page, 'w-blocked').locator('.background-state')).toHaveText('Blocked');
  await expect(card(page, 'w-blocked')).toContainText('Review capacity is unavailable');
  await expect(card(page, 'w-blocked')).not.toContainText('HOLD_FORK_API');
  await expect(card(page, 'w-ok').locator('.background-state')).toHaveText('Completed');
  await expect(card(page, 'w-ok').locator('.background-outcome')).toHaveText('Succeeded');
  await expect(card(page, 'w-failed').locator('.background-outcome')).toHaveText('Failed');
  await expect(card(page, 'w-cancelled').locator('.background-outcome')).toHaveText('Cancelled');
  await expect(card(page, 'w-unknown').locator('.background-state')).toHaveText('Outcome unknown');
  await expect(card(page, 'w-unknown')).toContainText('exit receipt');
  await expect(card(page, 'w-running')).toContainText('/usr/bin/node -e console.log(1)');
  await expect(card(page, 'w-running')).not.toContainText('thread-b');
  await expect(card(page, 'w-running').locator('.background-meta')).not.toContainText('Owner');
  await expect(card(page, 'w-running')).toContainText('Command · Run');
  await expect(card(page, 'w-event')).toContainText('Maintenance · Approved service');
  await expect(card(page, 'w-human')).toContainText('External task · Run');
  await expect(card(page, 'w-running')).toContainText('pid 4242');
  await expect(card(page, 'w-running')).toContainText('Elapsed');
  await card(page, 'w-running').getByRole('button', { name: 'Open child task' }).click();
  expect(await calls(page)).toContainEqual({ type: 'open', id: 'thread-b' });
  expect(requests).toEqual([]); expect(errors).toEqual([]);
});


test('active work elapsed time ticks once per second without live-region output', async ({ page }) => {
  const { errors } = await fixture(page);
  const elapsedValue = card(page, 'w-running').locator('.background-meta > div').first().locator('dd');
  await expect(elapsedValue).toHaveText(/^\d+s$/);
  await expect(elapsedValue).not.toHaveAttribute('aria-live', /./);
  const initial = await elapsedValue.textContent();
  await expect.poll(async () => elapsedValue.textContent(), { timeout: 3500 }).not.toBe(initial);
  const settledElapsed = card(page, 'w-ok').locator('.background-meta > div').first().locator('dd');
  const settled = await settledElapsed.textContent();
  await page.waitForTimeout(1100);
  await expect(settledElapsed).toHaveText(settled!);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(settledElapsed).toHaveText(settled!);
  expect(errors).toEqual([]);
});

test('blocked reasons use exact human copy with a guarded fallback', async ({ page }) => {
  await fixture(page);
  const expectations = [
    ['w-blocked', 'HOLD_FORK_API', 'Review capacity is unavailable'],
    ['w-blocked-profile', 'HOLD_EXECUTION_PROFILE', 'No execution profile is available'],
    ['w-blocked-drift', 'HOLD_SOURCE_DRIFT', 'The source task changed'],
    ['w-blocked-supervisor', 'HOLD_SUPERVISOR', 'No service supervisor is available'],
    ['w-blocked-toolchain', 'HOLD_TOOLCHAIN', 'The required toolchain is unavailable'],
    ['w-blocked-worktree', 'HOLD_WORKTREE_OWNER', 'Another worker owns the worktree'],
    ['w-blocked-intake', 'INTAKE_APPROVAL_REQUIRED', 'External task approval is required'],
    ['w-blocked-followup', 'FOLLOW_UP_UNAVAILABLE', 'The owning task cannot receive follow-up input'],
  ] as const;
  for (const [workId, reason, copy] of expectations) {
    await expect(card(page, workId)).toContainText(copy);
    await expect(card(page, workId)).not.toContainText(reason);
  }
  await expect(card(page, 'w-blocked-unlisted')).toContainText('Blocked by host policy');
  await expect(card(page, 'w-blocked-unlisted')).not.toContainText('UNLISTED_HOST_HOLD');
  await expect(card(page, 'w-blocked-sentence')).toContainText('backend supplied detail');
});

test('schedule triggers and states use exact human copy', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    window.backgroundWork.setData?.(current => {
      if (!current) return current;
      const template = current.schedules[0];
      const row = (wakeupId: string, state: typeof template.state, trigger: typeof template.trigger, paused = false) => ({ ...template, wakeupId, state, trigger, paused });
      return { ...current, schedules: [
        row('t-minute', 'PENDING', { kind: 'INTERVAL_UTC', anchorMs: 1, intervalMs: 60_000 }),
        row('t-two-minutes', 'CLAIMED', { kind: 'INTERVAL_UTC', anchorMs: 1, intervalMs: 120_000 }),
        row('t-hour', 'PENDING', { kind: 'INTERVAL_UTC', anchorMs: 1, intervalMs: 3_600_000 }),
        row('t-two-hours', 'CLAIMED', { kind: 'INTERVAL_UTC', anchorMs: 1, intervalMs: 7_200_000 }),
        row('t-day', 'DELIVERED', { kind: 'INTERVAL_UTC', anchorMs: 1, intervalMs: 86_400_000 }),
        row('t-two-days', 'CANCELLED', { kind: 'INTERVAL_UTC', anchorMs: 1, intervalMs: 172_800_000 }),
        row('t-second', 'BLOCKED', { kind: 'INTERVAL_UTC', anchorMs: 1, intervalMs: 1_000 }),
        row('t-two-seconds', 'PENDING', { kind: 'INTERVAL_UTC', anchorMs: 1, intervalMs: 2_000 }),
        row('t-milliseconds', 'PENDING', { kind: 'INTERVAL_UTC', anchorMs: 1, intervalMs: 500 }),
        row('t-runtime', 'PENDING', { kind: 'HOST_EVENT', eventKind: 'runtime.settled', correlationKey: 'nightly' }),
        row('t-human', 'CLAIMED', { kind: 'HOST_EVENT', eventKind: 'humanStep.answered', correlationKey: 'answer' }),
      ] };
    });
  });
  const rows = page.locator('.background-schedule');
  await expect(rows).toHaveCount(11);
  await expect(page.locator('.background-schedules')).not.toContainText('UTC interval');
  const expectations = [
    ['t-minute', 'Every minute', 'Pending', 'pending'],
    ['t-two-minutes', 'Every 2 minutes', 'Claimed', 'claimed'],
    ['t-hour', 'Every hour', 'Pending', 'pending'],
    ['t-two-hours', 'Every 2 hours', 'Claimed', 'claimed'],
    ['t-day', 'Every day', 'Delivered', 'delivered'],
    ['t-two-days', 'Every 2 days', 'Cancelled', 'cancelled'],
    ['t-second', 'Every second', 'Blocked', 'blocked'],
    ['t-two-seconds', 'Every 2 seconds', 'Pending', 'pending'],
    ['t-milliseconds', 'Every 500 milliseconds', 'Pending', 'pending'],
    ['t-runtime', 'When a run settles', 'Pending', 'pending'],
    ['t-human', 'When a human step is answered', 'Claimed', 'claimed'],
  ] as const;
  for (const [id, trigger, state, dataState] of expectations) {
    const row = page.locator(`.background-schedule[data-wakeup-id="${id}"]`);
    await expect(row).toContainText(trigger);
    await expect(row.locator('.background-state')).toHaveText(state);
    await expect(row.locator('.background-state')).toHaveAttribute('data-state', dataState);
  }
});

test('proposed intake rows render received time in locale form', async ({ page }) => {
  await fixture(page);
  const expected = await page.evaluate(() => new Date('2026-11-16T00:00:30Z').toLocaleString());
  const row = page.locator('[data-intake-id="i-proposed"]');
  await expect(row).toContainText(expected);
  await expect(row).not.toContainText('2026-11-16T00:00:30Z');
});

test('human card responds with the exact request revision and declines without approval', async ({ page }) => {
  const { requests, errors } = await fixture(page);
  const human = card(page, 'w-human').locator('.background-human');
  await expect(human).toContainText('Action needed');
  await expect(human.locator('strong')).not.toContainText('req-1');
  await expect(human).toContainText('revision 2');
  await human.getByLabel('Answer').fill('proceed carefully');
  await human.getByRole('button', { name: 'Respond' }).click();
  await expect.poll(() => calls(page)).toContainEqual({ type: 'respond', id: 'req-1', revision: 2, response: { answer: 'proceed carefully' } });
  await expect(card(page, 'w-human').locator('.background-state').first()).toHaveText('Waiting');
  await expect(card(page, 'w-human').locator('.background-human')).toHaveCount(0);
  expect(requests).toEqual([]); expect(errors).toEqual([]);
});

test('decline settles the human step as cancelled without an approval', async ({ page }) => {
  const { requests, errors } = await fixture(page);
  const human = card(page, 'w-human').locator('.background-human');
  await human.getByRole('button', { name: 'Decline' }).click();
  await expect.poll(() => calls(page)).toContainEqual({ type: 'decline', id: 'req-1', revision: 2 });
  await expect(card(page, 'w-human').locator('.background-outcome')).toHaveText('Cancelled');
  expect(await calls(page)).not.toContainEqual(expect.objectContaining({ type: 'respond' }));
  expect(requests).toEqual([]); expect(errors).toEqual([]);
});

test('credential steps expose no plaintext entry and point at the secure surface', async ({ page }) => {
  await fixture(page);
  const credential = card(page, 'w-credential').locator('.background-human');
  await expect(credential).toContainText('secure credential surface');
  await expect(credential.locator('input')).toHaveCount(0);
  await expect(credential.getByRole('button', { name: 'Respond' })).toHaveCount(0);
});

test('failed and stale responses surface errors without completing work', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => { window.backgroundWork.respondMode = 'stale'; });
  const human = card(page, 'w-human').locator('.background-human');
  const respond = human.getByRole('button', { name: 'Respond' });
  await human.getByLabel('Answer').fill('late answer');
  await respond.focus();
  await page.keyboard.press('Enter');
  await expect(human.locator('.error-text')).toContainText('no longer pending');
  await expect(card(page, 'w-human').locator('.background-state').first()).toHaveText('Waiting for you');
  await expect(respond).toBeFocused();
  await page.evaluate(() => { window.backgroundWork.respondMode = 'reject'; });
  await page.keyboard.press('Enter');
  await expect(human.locator('.error-text')).toContainText('could not be delivered');
  await expect(respond).toBeFocused();
  expect(await calls(page)).not.toContainEqual(expect.objectContaining({ type: 'decline' }));
});

test('output refresh rereads the complete cursor-zero window and preserves the transcript on failure', async ({ page }) => {
  const { requests, errors } = await fixture(page);
  const running = card(page, 'w-running');
  await running.getByRole('button', { name: 'Output for Owned command', exact: true }).click();
  await expect(running.locator('.background-output pre')).toContainText('transcript line 1');
  await expect(running.locator('.background-output pre')).toContainText('complete window for w-running');
  await expect(running.locator('.background-output .background-muted')).toHaveText('cursor 29 · running');

  await running.getByRole('button', { name: 'Refresh output for Owned command', exact: true }).click();
  await expect(running.locator('.background-output pre')).toContainText('transcript line 1');
  await expect(running.locator('.background-output pre')).not.toContainText('(no output yet)');
  expect((await calls(page)).filter(call => call.type === 'output')).toEqual([
    { type: 'output', id: 'w-running', cursor: 0 },
    { type: 'output', id: 'w-running', cursor: 0 },
  ]);

  const before = await running.locator('.background-output pre').textContent();
  await page.evaluate(() => { window.backgroundWork.outputMode = 'reject'; });
  await running.getByRole('button', { name: 'Refresh output for Owned command', exact: true }).click();
  await expect(running.getByRole('alert')).toContainText('Output could not load');
  await expect(running.getByRole('region', { name: 'Output for Owned command' })).toBeVisible();
  await expect(running.locator('.background-output pre')).toHaveText(before!);
  await expect(running.locator('.background-output .background-muted')).toHaveText('cursor 29 · running');
  expect(requests).toEqual([]); expect(errors).toEqual([]);
});

test('output refresh exposes scoped busy copy and replaces the transcript only after growth', async ({ page }) => {
  await fixture(page);
  const running = card(page, 'w-running');
  await running.getByRole('button', { name: 'Output for Owned command', exact: true }).click();
  const refresh = running.locator('.background-output button');
  await expect(refresh).toHaveText('Refresh output');
  await expect(running.getByRole('button', { name: 'Refresh output for Owned command', exact: true })).toBeEnabled();

  await page.evaluate(() => {
    window.backgroundWork.outputExtra = '\ngrown output line';
    window.backgroundWork.holdOutput = new Promise(resolve => { window.backgroundWork.resolveOutput = resolve; });
  });
  await refresh.click();
  await expect(refresh).toHaveText('Refreshing…');
  await expect(refresh).toBeDisabled();
  await expect(running.getByRole('button', { name: 'Refreshing… for Owned command', exact: true })).toBeVisible();
  await expect(running.getByRole('button', { name: 'Output for Owned command', exact: true })).toBeEnabled();
  await expect(running.getByRole('button', { name: 'Cancel Owned command', exact: true })).toBeEnabled();
  await expect(running.locator('.background-output pre')).not.toContainText('grown output line');

  await page.evaluate(() => {
    window.backgroundWork.holdOutput = undefined;
    window.backgroundWork.resolveOutput?.();
  });
  await expect(refresh).toHaveText('Refresh output');
  await expect(refresh).toBeEnabled();
  await expect(running.locator('.background-output pre')).toContainText('transcript line 1');
  await expect(running.locator('.background-output pre')).toContainText('grown output line');
});

test('output transcript keeps its keyboard and visual contract across widths, themes, and reduced motion', async ({ page }) => {
  await fixture(page);
  const running = card(page, 'w-running');
  const toggle = running.getByRole('button', { name: 'Output for Owned command', exact: true });
  await toggle.click();
  const pre = running.locator('.background-output pre');
  const refresh = running.getByRole('button', { name: 'Refresh output for Owned command', exact: true });

  const metrics = await pre.evaluate(element => {
    const style = getComputedStyle(element);
    return {
      padding: style.padding, borderTopWidth: style.borderTopWidth, borderTopStyle: style.borderTopStyle,
      borderRadius: style.borderRadius, fontSize: style.fontSize, lineHeight: style.lineHeight,
      maxHeight: style.maxHeight, overflowY: style.overflowY, whiteSpace: style.whiteSpace,
      overflowWrap: style.overflowWrap, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
    };
  });
  expect(metrics).toMatchObject({
    padding: '8px', borderTopWidth: '1px', borderTopStyle: 'solid', borderRadius: '6px',
    fontSize: '11px', lineHeight: '15px', maxHeight: '220px', overflowY: 'auto',
    whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
  });
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
  const actionStyle = await running.locator('.background-output .background-actions').evaluate(element => {
    const style = getComputedStyle(element);
    return { display: style.display, alignItems: style.alignItems, gap: style.gap, flexWrap: style.flexWrap };
  });
  expect(actionStyle).toEqual({ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' });

  await toggle.focus();
  await page.keyboard.press('Tab');
  await expect(pre).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(refresh).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(refresh).toHaveText('Refresh output');

  for (const width of [1600, 1272, 1000, 800, 600, 420]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  for (const theme of ['dark', 'light']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await expect(pre).toBeVisible();
    await expect(running.locator('.background-output .background-muted')).toHaveText('cursor 29 · running');
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => { document.documentElement.dataset.motion = 'off'; });
  await expect(pre).toBeVisible();
  const axe = await new AxeBuilder({ page }).include('.background-output').analyze();
  expect(axe.violations).toEqual([]);
  await toggle.click();
  await expect(running.locator('.background-output')).toHaveCount(0);
});

test('empty output copy appears only for an empty complete response', async ({ page }) => {
  await fixture(page);
  const running = card(page, 'w-running');
  await running.getByRole('button', { name: 'Output for Owned command', exact: true }).click();
  await expect(running.locator('.background-output pre')).not.toHaveText('(no output yet)');
  await page.evaluate(() => { window.backgroundWork.outputMode = 'empty'; });
  await running.getByRole('button', { name: 'Refresh output for Owned command', exact: true }).click();
  await expect(running.locator('.background-output pre')).toHaveText('(no output yet)');
});

test('output status copy follows work state and exact exit results', async ({ page }) => {
  await fixture(page);
  const expectations = [
    ['w-queued', 'cursor 29 · waiting to run'],
    ['w-event', 'cursor 29 · waiting to run'],
    ['w-running', 'cursor 29 · running'],
    ['w-human', 'cursor 29 · waiting for your response'],
    ['w-blocked', 'cursor 29 · blocked'],
    ['w-ok', 'cursor 29 · exited 0'],
    ['w-failed', 'cursor 29 · exited 2'],
    ['w-cancelled', 'cursor 29 · exited unknown'],
    ['w-unknown', 'cursor 29 · outcome unknown'],
  ] as const;
  for (const [workId, expected] of expectations) {
    const item = card(page, workId);
    await item.getByRole('button', { name: /^Output for / }).click();
    await expect(item.locator('.background-output .background-muted')).toHaveText(expected);
    await expect(item.locator('.background-output .background-muted')).toHaveAttribute('aria-live', 'polite');
    await expect(item.locator('.background-output .background-muted')).toHaveAttribute('aria-atomic', 'true');
  }
});

test('schedules expose next occurrence, display timezone, last run and pause custody', async ({ page }) => {
  const { requests, errors } = await fixture(page);
  const row = page.locator('.background-schedule[data-wakeup-id="s-interval"]');
  await expect(row).toContainText('Every hour');
  await expect(row).toContainText('timezone Europe/Berlin (display only)');
  await expect(row).toContainText('last run');
  await expect(row).toContainText('skipped 4');
  await row.getByRole('button', { name: 'Pause' }).click();
  await expect.poll(() => calls(page)).toContainEqual({ type: 'pause', id: 's-interval' });
  await expect(row.getByRole('button', { name: 'Resume' })).toBeVisible();
  await row.getByRole('button', { name: 'Resume' }).click();
  await expect.poll(() => calls(page)).toContainEqual({ type: 'resume', id: 's-interval' });
  expect(requests).toEqual([]); expect(errors).toEqual([]);
});

test('repeated actions expose row-specific accessible names without changing visible copy', async ({ page }) => {
  const { requests, errors } = await fixture(page);
  const interval = page.locator('.background-schedule[data-wakeup-id="s-interval"]');
  const event = page.locator('.background-schedule[data-wakeup-id="s-event"]');
  const once = page.locator('.background-schedule[data-wakeup-id="s-once"]');
  const intervalPause = interval.getByRole('button', { name: /^Pause schedule: Every hour, next .+/ });
  const eventPause = event.getByRole('button', { name: 'Pause schedule: When a run settles, next —', exact: true });
  const onceResume = once.getByRole('button', { name: /^Resume schedule: One-shot at .+, next —$/ });
  await expect(intervalPause).toHaveText('Pause');
  await expect(eventPause).toHaveText('Pause');
  await expect(onceResume).toHaveText('Resume');
  const scheduleNames = await page.locator('.background-schedule button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
  expect(new Set(scheduleNames).size).toBe(scheduleNames.length);

  const human = card(page, 'w-human').locator('.background-human');
  const respond = human.getByRole('button', { name: 'Respond to human step for Blocked external step', exact: true });
  await expect(respond).toHaveText('Respond');
  await expect(human.getByRole('button', { name: 'Decline response for Blocked external step', exact: true })).toHaveText('Decline');

  const first = page.locator('[data-intake-id="i-proposed"]');
  const second = page.locator('[data-intake-id="i-proposed-second"]');
  await expect(first.getByRole('button', { name: 'Reject external task: Repair the export path', exact: true })).toHaveText('Reject');
  await expect(first.getByRole('button', { name: 'Approve external task: Repair the export path', exact: true })).toHaveText('Approve');
  await expect(first.getByRole('combobox', { name: 'Model for approved task: Repair the export path', exact: true })).toBeVisible();
  const spacedTitle = 'Triage  spaced   intake title';
  await expect(second.locator('button').filter({ hasText: 'Reject' })).toHaveAttribute('aria-label', `Reject external task: ${spacedTitle}`);
  await expect(second.locator('button').filter({ hasText: 'Approve' })).toHaveAttribute('aria-label', `Approve external task: ${spacedTitle}`);
  await expect(second.getByRole('button', { name: `Approve external task: ${spacedTitle}` })).toBeDisabled();
  const intakeNames = await page.locator('[data-intake-list="proposed"] .background-intake-row > .background-actions > button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
  expect(new Set(intakeNames).size).toBe(intakeNames.length);
  const axe = await new AxeBuilder({ page }).include('.background-work').withRules(['label-content-name-mismatch']).analyze();
  expect(axe.violations).toEqual([]);

  await human.getByLabel('Answer').fill('named response');
  await page.evaluate(() => {
    window.backgroundWork.holdRespond = new Promise(resolve => window.addEventListener('finish-human-response', () => resolve(), { once: true }));
  });
  await respond.focus();
  await page.keyboard.press('Enter');
  const busyRespond = human.getByRole('button', { name: 'Submit response to human step for Blocked external step', exact: true });
  await expect(busyRespond).toHaveText('Submitting…');
  await expect(busyRespond).toBeDisabled();
  await page.evaluate(() => {
    window.backgroundWork.holdRespond = undefined;
    window.dispatchEvent(new Event('finish-human-response'));
  });
  await expect(card(page, 'w-human').locator('.background-human')).toHaveCount(0);
  expect((await calls(page)).filter(call => call.type === 'respond')).toHaveLength(1);
  expect(requests).toEqual([]); expect(errors).toEqual([]);
});

test('external inbox separates proposed from approved and gates approval on a model', async ({ page }) => {
  const { requests, errors } = await fixture(page);
  const inbox = page.locator('.background-intake');
  await expect(inbox).toContainText('repository 1442565952');
  await expect(inbox).toContainText('source octocat');
  const proposed = inbox.locator('.background-intake-row[data-intake-id="i-proposed"]');
  await expect(proposed).toContainText('Repair the export path');
  await expect(proposed.getByRole('button', { name: 'Approve' })).toBeDisabled();
  await proposed.getByRole('combobox', { name: 'Model for approved task: Repair the export path', exact: true }).click();
  await page.getByRole('option', { name: 'Test model', exact: true }).click();
  await expect(proposed.getByRole('button', { name: 'Approve' })).toBeEnabled();
  await proposed.getByRole('button', { name: 'Approve' }).click();
  await expect.poll(() => calls(page)).toContainEqual({ type: 'approve', id: 'i-proposed', modelId: 'test/model' });
  await expect(inbox.locator('[data-intake-list="proposed"] .background-intake-row[data-intake-id="i-proposed"]')).toHaveCount(0);
  await expect(inbox.locator('[data-intake-list="approved"] .background-intake-row[data-intake-id="i-proposed"]')).toHaveCount(1);
  await inbox.locator('.background-intake-row[data-intake-id="i-approved"]').getByRole('button', { name: 'Open child task' }).click();
  expect(await calls(page)).toContainEqual({ type: 'open', id: 'thread-approved' });
  await expect(inbox).toContainText('Rejected or duplicate deliveries: 1 (WRONG_REPOSITORY)');
  expect(requests).toEqual([]); expect(errors).toEqual([]);
});

test('external intake model selection stays independent and is pruned with the row', async ({ page }) => {
  const { requests, errors } = await fixture(page);
  const inbox = page.locator('.background-intake');
  const first = inbox.locator('.background-intake-row[data-intake-id="i-proposed"]');
  const second = inbox.locator('.background-intake-row[data-intake-id="i-proposed-2"]');
  const firstSelect = first.getByRole('combobox', { name: 'Model for approved task: Repair the export path', exact: true });
  const secondSelect = second.getByRole('combobox', { name: 'Model for approved task: Triage the import regression', exact: true });
  await expect(firstSelect).toContainText('Choose a model');
  await expect(secondSelect).toContainText('Choose a model');
  await expect(first.getByRole('button', { name: 'Approve' })).toBeDisabled();
  await expect(second.getByRole('button', { name: 'Approve' })).toBeDisabled();

  await firstSelect.click();
  await page.getByRole('option', { name: 'Test model', exact: true }).click();
  await expect(firstSelect).toContainText('Test model');
  await expect(secondSelect).toContainText('Choose a model');
  await expect(second.getByRole('button', { name: 'Approve' })).toBeDisabled();

  await secondSelect.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('listbox', { name: 'Model for approved task: Triage the import regression', exact: true })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(secondSelect).toContainText('Second test model');
  await expect(firstSelect).toContainText('Test model');
  expect((await new AxeBuilder({ page }).include('.background-intake').analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(firstSelect).toContainText('Test model');
  await expect(secondSelect).toContainText('Second test model');

  await page.evaluate(() => { window.backgroundWork.approveMode = 'reject'; });
  await first.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('alert')).toContainText('The decision could not be recorded.');
  await expect(firstSelect).toContainText('Test model');
  await expect(secondSelect).toContainText('Second test model');
  expect(await calls(page)).toContainEqual({ type: 'approve', id: 'i-proposed', modelId: 'test/model' });

  await page.evaluate(() => { window.backgroundWork.approveMode = 'success'; });
  await second.getByRole('button', { name: 'Approve' }).click();
  expect(await calls(page)).toContainEqual({ type: 'approve', id: 'i-proposed-2', modelId: 'test/model-two' });
  await expect(inbox.locator('[data-intake-list="proposed"] .background-intake-row[data-intake-id="i-proposed-2"]')).toHaveCount(0);
  await expect(firstSelect).toContainText('Test model');

  await page.evaluate(() => window.backgroundWork.setData?.(current => {
    if (!current) return current;
    window.backgroundWork.removedIntake = current.intake.records.find(record => record.intakeId === 'i-proposed-2');
    return { ...current, intake: { ...current.intake, records: current.intake.records.filter(record => record.intakeId !== 'i-proposed-2') } };
  }));
  await expect(inbox.locator('.background-intake-row[data-intake-id="i-proposed-2"]')).toHaveCount(0);
  await page.evaluate(() => window.backgroundWork.setData?.(current => {
    if (!current || !window.backgroundWork.removedIntake) return current;
    const restored = { ...window.backgroundWork.removedIntake, disposition: 'PROPOSED' as const, decision: null };
    return { ...current, intake: { ...current.intake, records: [...current.intake.records, restored] } };
  }));
  const readded = inbox.locator('[data-intake-list="proposed"] .background-intake-row[data-intake-id="i-proposed-2"]');
  await expect(readded).toHaveCount(1);
  await expect(readded.getByRole('combobox', { name: 'Model for approved task: Triage the import regression', exact: true })).toContainText('Choose a model');
  await expect(readded.getByRole('button', { name: 'Approve' })).toBeDisabled();
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});

test('close warning never promises sleep execution and quarantine stays visible', async ({ page }) => {
  await fixture(page);
  const warning = page.locator('.background-close-warning');
  await expect(warning).toContainText('Background work stops when Gen closes');
  await expect(warning).toContainText('laptop sleep never runs work');
  await expect(warning).toContainText('1 uncertain outcome(s) remain quarantined');
});

test('loading, empty, offline and retry states stay distinct from success', async ({ page }) => {
  const { requests, errors } = await fixture(page);
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  await page.evaluate(() => { window.backgroundWork.refreshMode = 'loading'; });
  await refresh.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').and(page.locator('.background-work .background-muted'))).toContainText('Loading background work');
  await expect(refresh).toBeFocused();
  await page.evaluate(() => { window.backgroundWork.refreshMode = 'empty'; });
  await page.keyboard.press('Enter');
  await expect(page.locator('.background-empty')).toContainText('No background work yet');
  await expect(refresh).toBeFocused();
  await page.evaluate(() => { window.backgroundWork.refreshMode = 'error'; });
  await page.keyboard.press('Enter');
  const retry = page.getByRole('alert').getByRole('button', { name: 'Retry' });
  await expect(page.getByRole('alert')).toContainText('reconnecting');
  await page.evaluate(() => { window.backgroundWork.refreshMode = 'success'; });
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.background-card')).toHaveCount(19);
  await expect(refresh).toBeFocused();
  expect(requests).toEqual([]); expect(errors).toEqual([]);
});

test('announces an identical successful refresh again without removing the work cards', async ({ page }) => {
  const { requests, errors } = await fixture(page);
  const summary = page.locator('.background-work [aria-live="polite"]');
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  await expect(summary).toContainText('Background work updated:');
  const original = await summary.textContent();

  await page.evaluate(() => {
    window.backgroundWork.holdRefresh = new Promise(resolve => window.addEventListener('finish-fixture-refresh', () => resolve(), { once: true }));
  });
  await refresh.focus();
  await page.keyboard.press('Enter');
  await expect(summary).toBeEmpty();
  await expect(card(page, 'w-running')).toBeVisible();
  await expect(page.locator('.background-card')).toHaveCount(19);
  await page.evaluate(() => {
    window.backgroundWork.holdRefresh = undefined;
    window.dispatchEvent(new Event('finish-fixture-refresh'));
  });
  await expect(summary).toHaveText(original!);
  await expect(refresh).toBeFocused();

  await page.evaluate(() => { window.backgroundWork.refreshMode = 'error'; });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('reconnecting');
  await expect(summary).toBeEmpty();
  await expect(card(page, 'w-running')).toBeVisible();

  await page.evaluate(() => { window.backgroundWork.refreshMode = 'success'; });
  const retry = page.getByRole('alert').getByRole('button', { name: 'Retry' });
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(summary).toHaveText(original!);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});

test('cancel is offered only for live work and records the owned stop', async ({ page }) => {
  await fixture(page);
  await expect(card(page, 'w-ok').getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await expect(card(page, 'w-unknown').getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await card(page, 'w-queued').getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => calls(page)).toContainEqual({ type: 'cancel', id: 'w-queued' });
  await expect(card(page, 'w-queued').locator('.background-outcome')).toHaveText('Cancelled');
});

const actedOn = (page: Page) => page.evaluate(() => {
  const element = document.activeElement as HTMLElement | null;
  return element?.closest('.background-card')?.getAttribute('data-work-id')
    ?? element?.closest('.background-schedule')?.getAttribute('data-wakeup-id')
    ?? element?.closest('.background-intake')?.getAttribute('aria-label')
    ?? element?.tagName ?? null;
});

test('keyboard actions keep focus in the acted-on unit and the output disclosure names its region', async ({ page }) => {
  const { requests, errors } = await fixture(page);
  const human = card(page, 'w-human');
  await human.getByLabel('Answer').fill('proceed carefully');
  await human.getByRole('button', { name: 'Respond' }).focus();
  await page.keyboard.press('Enter');
  await expect(human.locator('.background-human')).toHaveCount(0);
  await expect.poll(() => actedOn(page)).toBe('w-human');

  await card(page, 'w-running').getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('Enter');
  await expect(card(page, 'w-running').getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await expect.poll(() => actedOn(page)).toBe('w-running');

  const row = page.locator('.background-schedule[data-wakeup-id="s-interval"]');
  await row.getByRole('button', { name: 'Pause' }).focus();
  await page.keyboard.press('Enter');
  await expect(row.getByRole('button', { name: 'Resume' })).toBeVisible();
  await expect.poll(() => actedOn(page)).toBe('s-interval');

  const proposed = page.locator('[data-intake-id="i-proposed"]');
  await proposed.getByRole('combobox', { name: 'Model for approved task: Repair the export path', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await proposed.getByRole('button', { name: 'Approve' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-intake-list="approved"]')).toContainText('Repair the export path');
  await expect.poll(() => actedOn(page)).toBe('External task inbox');

  const queued = card(page, 'w-queued'), toggle = queued.getByRole('button', { name: 'Output for Nightly verification', exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.focus();
  await page.keyboard.press('Enter');
  const region = queued.getByRole('region', { name: 'Output for Nightly verification' });
  await expect(region).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(await region.getAttribute('id')).toBe(await toggle.getAttribute('aria-controls'));
  expect(requests).toEqual([]); expect(errors).toEqual([]);
});

test('R10-M10-05 composition keys never submit before composition end', async ({ page }) => {
  await fixture(page);
  const human = card(page, 'w-human').locator('.background-human');
  const answer = human.getByLabel('Answer');
  await answer.fill('committed ');
  await answer.focus();
  await answer.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true })));
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  expect((await calls(page)).filter(call => call.type === 'respond')).toEqual([]);
  await expect(answer).toHaveValue('committed ');
  await answer.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend', { data: 'committed ', bubbles: true })));
  await page.keyboard.press('Enter');
  await expect.poll(() => calls(page)).toContainEqual({ type: 'respond', id: 'req-1', revision: 2, response: { answer: 'committed ' } });
  expect((await calls(page)).filter(call => call.type === 'respond')).toHaveLength(1);
});

test('R10-M10-04/06 same-owner refresh retains drafts but revision or owner change clears them', async ({ page }) => {
  await fixture(page);
  const human = card(page, 'w-human').locator('.background-human');
  const answer = human.getByLabel('Answer');
  await answer.fill('keep this same-owner draft');
  await answer.focus();
  await page.evaluate(() => window.backgroundWork.setData?.(current => current && ({ ...current, works: [...current.works].reverse() })));
  await expect(answer).toBeFocused();
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(card(page, 'w-human').locator('.background-human').getByLabel('Answer')).toHaveValue('keep this same-owner draft');
  expect((await calls(page)).filter(call => call.type === 'respond')).toEqual([]);

  await page.evaluate(() => window.backgroundWork.setData?.(current => current && ({
    ...current,
    humanSteps: current.humanSteps.map(step => step.requestId === 'req-1' ? { ...step, questionRevision: 3 } : step),
  })));
  await expect(card(page, 'w-human').locator('.background-human')).toContainText('revision 3');
  await expect(card(page, 'w-human').locator('.background-human').getByLabel('Answer')).toHaveValue('');

  await card(page, 'w-human').locator('.background-human').getByLabel('Answer').fill('owner-specific draft');
  await page.evaluate(() => window.backgroundWork.setData?.(current => current && ({
    ...current,
    humanSteps: current.humanSteps.map(step => step.requestId === 'req-1' ? { ...step, owner: { ...step.owner, epoch: 9 } } : step),
  })));
  await expect(card(page, 'w-human').locator('.background-human').getByLabel('Answer')).toHaveValue('');
  expect((await calls(page)).filter(call => call.type === 'respond')).toEqual([]);
});
