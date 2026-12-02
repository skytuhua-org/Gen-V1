import { test, expect, type Page } from '@playwright/test';
import { serveTaskFixture, serveTaskSplitLayout, taskFixture } from './task-interface-fixture';

const models = [
  { id: 'openai/sol', provider: 'openai', name: 'GPT-6.1 Sol', thinkingLevels: ['low', 'high'] },
  { id: 'claude-code/sonnet', provider: 'claude-code', name: 'Claude Sonnet' },
  { id: 'openai/terra', provider: 'openai', name: 'GPT-6.1 Terra' },
];
async function mount(page: Page) {
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Synthetic model selection fixture' } } } });
  snapshot.settings = { theme: 'dark', modelId: 'openai/sol' };
  snapshot.threads[0].modelId = 'openai/sol';
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/models*', route => route.fulfill({ json: { models } }));
  await page.goto('/');
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toContainText('GPT-6.1 Sol');
  return host;
}

async function mountModelState(page: Page, boundModel: string | null, catalog: typeof models | [] = []) {
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Synthetic unavailable-model fixture' } } } });
  snapshot.settings = { theme: 'dark', modelId: boundModel };
  snapshot.threads[0].modelId = boundModel;
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/models*', route => route.fulfill({ json: { models: catalog } }));
  await page.goto('/');
  return host;
}

test('a bound thread with an empty catalog explains the unavailable model and recovers to model settings', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountModelState(page, 'review/local-fixture');
  const caption = page.locator('.composer-caption');
  await expect(caption).toHaveText('The model used by this conversation is unavailable. Connect the original account to reply.');
  const trigger = page.getByRole('combobox', { name: 'Model, review/local-fixture, unavailable', exact: true });
  await expect(trigger).toContainText('review/local-fixture');
  await expect(trigger).toHaveAttribute('data-unavailable', 'true');
  await trigger.click();
  const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
  await expect(search).toBeFocused();
  await expect(page.getByRole('heading', { name: 'No models available', exact: true })).toBeVisible();
  await expect(page.getByText('Connect the original account to use this conversation.', { exact: true })).toBeVisible();
  await expect(page.getByRole('listbox', { name: 'Available models', exact: true })).toHaveCount(0);
  await search.press('ArrowDown'); await expect(search).toBeFocused();
  await search.press('ArrowUp'); await expect(search).toBeFocused();
  await expect(search).not.toHaveAttribute('aria-activedescendant', /./);
  const recovery = page.getByRole('button', { name: 'Open model settings', exact: true });
  await search.press('Tab'); await expect(recovery).toBeFocused();
  await recovery.click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('tab', { name: 'Models & Accounts', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);

  await page.setViewportSize({ width: 430, height: 760 });
  await expect(caption).toBeVisible();
  expect(await caption.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
});

test('a nonempty catalog missing the bound selection uses picker recovery instead of settings copy', async ({ page }) => {
  await mountModelState(page, 'missing/bound-model', models);
  const caption = page.locator('.composer-caption');
  await expect(caption).toHaveText('The selected model is unavailable. Choose another model.');
  await expect(caption.getByRole('button')).toHaveCount(0);
  const trigger = page.getByRole('combobox', { name: 'Model, missing/bound-model, unavailable', exact: true });
  await expect(trigger).toContainText('missing/bound-model');
  await trigger.click();
  await expect(page.getByRole('heading', { name: 'No models available', exact: true })).toHaveCount(0);
  await expect(page.getByRole('listbox', { name: 'Available models', exact: true }).getByRole('option')).toHaveCount(3);
  await page.getByRole('searchbox', { name: 'Search models', exact: true }).press('Escape');
  await expect(trigger).toBeFocused();
});

test('an unbound empty catalog keeps the existing connect-model caption', async ({ page }) => {
  await mountModelState(page, null);
  const caption = page.locator('.composer-caption');
  await expect(caption).toHaveText('Connect a model to reply');
  await expect(caption.getByRole('button', { name: 'Connect a model to reply', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: /unavailable/ })).toHaveCount(0);
});

test('model search groups the advertised catalog and keyboard selection reaches the next message', async ({ page }) => {
  const host = await mount(page), trigger = page.getByRole('combobox', { name: 'Model', exact: true });
  await trigger.focus(); await trigger.press('ArrowDown');
  const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
  await expect(search).toBeFocused();
  const list = page.getByRole('listbox', { name: 'Available models', exact: true });
  await expect(list.getByRole('group', { name: 'ChatGPT / Codex', exact: true }).getByRole('option')).toHaveCount(2);
  await expect(list.getByRole('group', { name: 'Claude', exact: true }).getByRole('option')).toHaveCount(1);
  await expect(list.getByRole('option', { name: 'GPT-6.1 Sol', exact: true })).toHaveAttribute('aria-selected', 'true');
  await search.fill('gpt'); await search.press('ArrowDown'); await search.press('Enter');
  await expect(trigger).toContainText('GPT-6.1 Terra');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');await search.press('Escape');await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Use this model');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => host.commands.find(command => command.type === 'message.send')?.payload.modelId).toBe('openai/terra');
});

test('Home, End and Page keys move and clamp the active model row', async ({ page }) => {
  await mount(page);
  const trigger = page.getByRole('combobox', { name: 'Model', exact: true });
  await trigger.click();
  const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
  const options = page.getByRole('listbox', { name: 'Available models', exact: true }).getByRole('option');
  await search.press('End');
  await expect(options.last()).toHaveAttribute('data-active', 'true');
  await expect(options.last()).toBeInViewport();
  await search.press('Home');
  await expect(options.first()).toHaveAttribute('data-active', 'true');
  await search.press('End'); await search.press('PageDown');
  await expect(options.last()).toHaveAttribute('data-active', 'true');
  await search.press('PageUp');
  await expect(options.first()).toHaveAttribute('data-active', 'true');
  await search.press('Escape');
  await expect(trigger).toBeFocused();
});

test('model search has an empty state, Escape and outside click dismiss, and Tab stays in the combined dialog', async ({ page }) => {
  const host = await mount(page), trigger = page.getByRole('combobox', { name: 'Model', exact: true });
  await trigger.click(); const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
  await search.fill('no matching model');
  await expect(page.getByRole('listbox', { name: 'Available models', exact: true }).getByRole('option')).toHaveCount(0);
  await expect(page.locator('.model-picker-empty')).toContainText('No matching models');
  await expect(page.locator('.model-picker-empty')).toContainText('No models match “no matching model”.');
  const clear = page.getByRole('button', { name: 'Clear search', exact: true });
  await expect(clear).toBeVisible();
  await search.press('Enter'); await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  for (let index = 0; index < 5; index++) await page.keyboard.press('Tab');
  await expect(clear).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(search).toHaveValue('');
  await expect(page.getByRole('listbox', { name: 'Available models', exact: true }).getByRole('option')).toHaveCount(3);
  await search.press('Escape'); await expect(trigger).toBeFocused();
  await trigger.click(); await expect(search).toHaveValue('');
  await page.getByRole('main', { name: 'Chat', exact: true }).click({ position: { x: 20, y: 20 } });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  const message = page.getByRole('textbox', { name: 'Message', exact: true }); await message.click(); await expect(message).toBeFocused();
  await trigger.click(); await search.press('Tab');
  const dialog=page.getByRole('dialog',{name:'Model and reasoning',exact:true});await expect(dialog).toBeVisible();await expect.poll(()=>dialog.evaluate(node=>node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false'); await expect(search).not.toBeVisible();
  await expect(trigger).toContainText('GPT-6.1 Sol'); expect(host.commands).toHaveLength(0);
});

test('filter rail counts and empty provider states follow the search query', async ({ page }) => {
  await mount(page);
  const trigger = page.getByRole('combobox', { name: 'Model', exact: true });
  await trigger.click();
  const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
  const openai = page.getByRole('button', { name: /^ChatGPT \/ Codex,/ });
  const claude = page.getByRole('button', { name: /^Claude,/ });
  await expect(page.getByRole('button', { name: 'All models, 3 models', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add openai/sol to favorites', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Favorites, 1 model', exact: true })).toBeVisible();
  await search.fill('terra');
  await expect(page.getByRole('button', { name: 'All models, 1 model', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Favorites, 0 models', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'ChatGPT / Codex, 1 model', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Claude, 0 models', exact: true })).toHaveAttribute('data-empty', 'true');
  await expect(openai).not.toHaveAttribute('data-empty', 'true');
  await search.fill('no matching model');
  await expect(page.getByRole('button', { name: 'All models, 0 models', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'ChatGPT / Codex, 0 models', exact: true })).toHaveAttribute('data-empty', 'true');
  await expect(claude).toHaveAttribute('data-empty', 'true');
  await expect(page.locator('.model-picker-empty')).toContainText('No matching models');
  await page.getByRole('button', { name: 'Favorites, 0 models', exact: true }).click();
  await expect(page.locator('.model-picker-empty')).toContainText('No matching models');
  await expect(page.locator('.model-picker-empty')).toContainText('No models match “no matching model”.');
  await expect(page.locator('.model-picker-empty')).not.toContainText('Star a model to pin it here.');
  await page.getByRole('button', { name: 'All models, 0 models', exact: true }).click();
  await search.fill('');
  await expect(page.getByRole('button', { name: 'All models, 3 models', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Favorites, 1 model', exact: true })).toBeVisible();
  await expect(openai).not.toHaveAttribute('data-empty', 'true');
  await expect(claude).not.toHaveAttribute('data-empty', 'true');
  await search.press('Escape');
});

test('model picker empty states render inside the results list before the scope hint and CTA', async ({ page }) => {
  await mount(page);
  const trigger = page.getByRole('combobox', { name: 'Model', exact: true });
  await trigger.click();
  const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
  const list = page.getByRole('listbox', { name: 'Available models', exact: true });
  const checkOrder = () => page.evaluate(() => {
    const empty = document.querySelector('.model-picker-empty'), scope = document.querySelector('.model-picker-scope'), cta = document.querySelector('.model-picker-new-task'), listEl = document.querySelector('.model-picker-list');
    if (!empty || !listEl?.contains(empty)) return 'empty state is not inside the results list';
    for (const [label, node] of [['scope hint', scope], ['new-task CTA', cta]] as const)
      if (node && !(empty.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) return `empty state does not precede the ${label}`;
    return 'ok';
  });
  await search.fill('zz');
  const empty = list.locator('.model-picker-empty');
  await expect(empty).toHaveAttribute('aria-live', 'polite');
  expect(await empty.evaluate(node => node.getAttribute('role'))).toBeNull();
  await expect(empty).toContainText('No matching models');
  await expect(empty).toContainText('No models match “zz”.');
  expect(await checkOrder()).toBe('ok');
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(list.getByRole('option')).toHaveCount(3);
  await page.getByRole('button', { name: 'Favorites, 0 models', exact: true }).click();
  await expect(list.locator('.model-picker-empty')).toContainText('No matching models');
  await expect(list.locator('.model-picker-empty')).toContainText('Star a model to pin it here.');
  expect(await checkOrder()).toBe('ok');
  await page.getByRole('button', { name: 'Show all models', exact: true }).click();
  await expect(list.getByRole('option')).toHaveCount(3);
  await search.press('Escape');
});

test('a first send keeps a usable model when the account pin lands before the bound model id', async ({ page }) => {
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Synthetic model selection fixture' } } } });
  snapshot.settings = { theme: 'dark', modelId: null };
  snapshot.threads[0].modelId = 'openai/sol';
  const created: ReturnType<typeof taskFixture>['threads'][number] = { id: 'sent-thread', title: 'First send', projectName: 'Reusable task surfaces', status: 'ready', epoch: 0, runId: null, modelId: null, sessionPath: null, createdAt: '2026-10-29T23:00:00.000Z', updatedAt: '2026-10-29T23:00:00.000Z' };
  const host = await serveTaskFixture(page, snapshot);
  await serveTaskSplitLayout(page);
  await page.route('**/api/models*', route => route.fulfill({ json: { models } }));
  await page.goto('/');
  const trigger = page.getByRole('combobox', { name: 'Model', exact: true });
  await expect(trigger).toContainText('GPT-6.1 Sol');
  // An unbound thread selected from the sidebar must not wedge the composer
  // once the host binds its account before the bound model id propagates.
  snapshot.threads = [created]; snapshot.activeThreadId = created.id; snapshot.messages = [];
  await host.publish();
  await page.getByRole('button', { name: /First send/ }).first().click();
  await expect(trigger).toContainText('GPT-6.1 Sol');
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('First send');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => host.commands.some(command => command.type === 'message.send')).toBe(true);
  snapshot.messages = [{ id: 'sent', threadId: created.id, role: 'user', content: 'First send', runId: null, createdAt: '2026-10-29T23:00:01.000Z' }];
  await host.publish();
  snapshot.threads = [{ ...created, sessionPath: 'fixture-session' }];
  await host.publish();
  snapshot.threads = [{ ...created, sessionPath: 'fixture-session', modelId: 'openai/sol' }];
  await host.publish();
  await expect(trigger).toContainText('GPT-6.1 Sol');
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).not.toHaveAttribute('title', 'Connect an available model in Settings to send.');
});

test('an active run closes model selection and locks the trigger', async ({ page }) => {
  const host = await mount(page), trigger = page.getByRole('combobox', { name: 'Model', exact: true });
  await trigger.click(); await expect(page.getByRole('searchbox', { name: 'Search models', exact: true })).toBeFocused();
  host.snapshot.threads[0].status = 'working'; host.snapshot.threads[0].runId = 'fixture-run'; await host.publish();
  await expect(trigger).toHaveAttribute('aria-disabled','true'); expect(await trigger.evaluate(node=>node.hasAttribute('disabled'))).toBe(false); await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click({force:true}); await expect(page.getByRole('searchbox', { name: 'Search models', exact: true })).toHaveCount(0);
  await expect(page.getByRole('listbox', { name: 'Available models', exact: true })).not.toBeVisible();
  expect(host.commands).toHaveLength(0);
});

test('a rate-limited active model refresh keeps the advertised model and allows sending', async ({ page }) => {
  const host = await mount(page);
  const activeRefresh = (url: URL) => url.pathname === '/api/models' && url.searchParams.get('refresh') === '1' &&
    url.searchParams.get('threadId') === host.snapshot.threads[0].id && url.searchParams.get('providerId') === 'openai';
  await page.route(activeRefresh, route => route.fulfill({
    status: 429, headers: { 'Retry-After': '55' },
    json: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait before retrying.' } },
  }));
  const [response] = await Promise.all([
    page.waitForResponse(response => activeRefresh(new URL(response.url()))),
    page.evaluate(async () => {
      const entry = '/src/account-api.ts';
      const { notifyAccountCatalogChanged } = await import(entry);
      await notifyAccountCatalogChanged({ providerId: 'openai', accountId: null }, 'reconciled');
    }),
  ]);
  expect(response.status()).toBe(429);
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toHaveText('GPT-6.1 Sol');
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Send with the known model');
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(() => host.commands.find(command => command.type === 'message.send')?.payload.modelId).toBe('openai/sol');
});

test('model selection fits both themes on a phone and removes spatial motion when requested', async ({ page }, testInfo) => {
  const host = await mount(page);
  for (const motion of ['no-preference', 'reduce'] as const) for (const width of [1440, 390]) for (const theme of ['dark', 'light'] as const) {
    await page.emulateMedia({ reducedMotion: motion });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    host.snapshot.settings.theme = theme; await host.publish();
    const trigger = page.getByRole('combobox', { name: 'Model', exact: true }); await trigger.click();
    const popover = page.locator('.model-picker-popover'); await expect(popover).toHaveAttribute('data-state', 'open');
    await popover.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))));
    const bounds = (await popover.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(8); expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 8);
    expect(bounds.y).toBeGreaterThanOrEqual(8); expect(bounds.y + bounds.height).toBeLessThanOrEqual(width === 390 ? 836 : 992);
    const spatial = await popover.evaluate(node => node.getAnimations().some(animation => (animation.effect as KeyframeEffect).getKeyframes().some(frame => frame.transform && frame.transform !== 'none')));
    if (motion === 'reduce') expect(spatial).toBe(false);
    await page.screenshot({ path: testInfo.outputPath(`model-picker-${width}-${theme}-${motion}.png`) });
    await page.getByRole('searchbox', { name: 'Search models', exact: true }).press('Escape');
  }
});

test('the popover stays mounted through the exit animation and rapid cycles do not stick it', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-26T00:00:00Z') });
  await mount(page);
  const trigger = page.getByRole('combobox', { name: 'Model', exact: true }), popover = page.locator('.model-picker-popover');
  await trigger.click();
  const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
  await expect(search).toBeFocused();
  // Measure the component's timer, independent of protocol round-trip latency.
  await page.clock.pauseAt(new Date('2026-11-26T00:10:00Z'));
  await search.press('Escape');
  await expect(popover).toHaveAttribute('data-state', 'closed');
  await expect(popover).toHaveAttribute('aria-hidden', 'true');
  await page.clock.runFor(139);
  await expect(popover).toHaveCount(1);
  await page.clock.runFor(1);
  await expect(popover).toHaveCount(0);
  for (let cycle = 0; cycle < 3; cycle++) {
    await trigger.click();
    await expect(search).toBeVisible();
    await search.press('Escape');
    await expect(popover).toHaveAttribute('data-state', 'closed');
    await page.clock.runFor(60);
    await trigger.click();
    await page.clock.runFor(200);
    await expect(search).toBeVisible();
    await search.press('Escape');
    await page.clock.runFor(140);
    await expect(popover).toHaveCount(0);
  }
});

test('an unnamed provider renders a title-cased label in the rail and group header', async ({ page }) => {
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Synthetic model selection fixture' } } } });
  snapshot.settings = { theme: 'dark', modelId: 'recording-fixture/alpha' };
  snapshot.threads[0].modelId = 'recording-fixture/alpha';
  await serveTaskFixture(page, snapshot);
  await page.route('**/api/models*', route => route.fulfill({ json: { models: [{ id: 'recording-fixture/alpha', provider: 'recording-fixture', name: 'Alpha' }] } }));
  await page.goto('/');
  const trigger = page.getByRole('combobox', { name: 'Model', exact: true });
  await trigger.click();
  await expect(page.getByRole('button', { name: /Recording Fixture/ })).toBeVisible();
  await expect(page.getByRole('listbox', { name: 'Available models', exact: true }).getByRole('group', { name: 'Recording Fixture', exact: true })).toBeVisible();
});

test('reopening resets a picked type filter back to All', async ({ page }) => {
  await mount(page);
  const trigger = page.getByRole('combobox', { name: 'Model', exact: true });
  const listbox = page.getByRole('listbox', { name: 'Available models', exact: true });
  await trigger.click();
  await page.locator('.model-picker-rail-item', { hasText: 'ChatGPT / Codex' }).click();
  await expect(listbox.getByRole('option')).toHaveCount(2);
  await page.getByRole('searchbox', { name: 'Search models', exact: true }).press('Escape');
  await trigger.click();
  await expect(listbox.getByRole('option')).toHaveCount(3);
  await expect(page.getByRole('button', { name: /All models/ })).toHaveAttribute('aria-pressed', 'true');
});

test('an empty catalog disables the chip with a stated reason', async ({ page }) => {
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Synthetic model selection fixture' } } } });
  snapshot.settings = { theme: 'dark', modelId: null };
  snapshot.threads[0].modelId = '';
  await serveTaskFixture(page, snapshot);
  await page.route('**/api/models*', route => route.fulfill({ json: { models: [] } }));
  await page.goto('/');
  const trigger = page.getByRole('combobox', { name: 'No model connected. Open Settings › Models to connect one', exact: true });
  await expect(trigger).toHaveAttribute('aria-disabled','true');
  expect(await trigger.evaluate(node=>node.hasAttribute('disabled'))).toBe(false);
  await expect(trigger).toHaveAttribute('title', 'No model connected. Open Settings › Models to connect one');
  await expect(trigger).toContainText('No model');
});

test('the model picker never paints over the sidebar at supported widths', async ({ page }, testInfo) => {
  await mount(page);
  for (const width of [1280, 900, 700, 500]) {
    await page.setViewportSize({ width, height: 1000 });
    const trigger = page.getByRole('combobox', { name: 'Model', exact: true }); await trigger.click();
    const popover = page.locator('.model-picker-popover'); await expect(popover).toHaveAttribute('data-state', 'open');
    await popover.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))));
    const bounds = (await popover.boundingBox())!;
    const column = await trigger.evaluate(el => el.closest('.workspace-layout-workarea')?.getBoundingClientRect().toJSON() ?? null);
    if (column) {
      expect(bounds.x).toBeGreaterThanOrEqual(column.x + 8 - 0.5);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(column.x + column.width - 8 + 0.5);
    }
    const sidebar = await page.locator('.sidebar:visible').first().boundingBox();
    if (sidebar) {
      const overlap = Math.max(0, Math.min(bounds.x + bounds.width, sidebar.x + sidebar.width) - Math.max(bounds.x, sidebar.x));
      expect(overlap).toBe(0);
    }
    await page.screenshot({ path: testInfo.outputPath(`model-picker-column-${width}.png`) });
    await page.getByRole('searchbox', { name: 'Search models', exact: true }).press('Escape');
  }
});
