import { expect, test } from '@playwright/test';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';
import type { DesktopContext, DesktopPowerState, DesktopState } from '../../packages/desktop-contract';

async function openSettings(page: import('@playwright/test').Page, theme: 'dark' | 'light' = 'dark') {
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Power settings fixture' } } } });
  snapshot.settings.theme = theme;
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/commands', route => route.fallback());
  await page.route('**/api/workspace', route => route.fulfill({ json: { projects: [], state: { version: 1, revision: 0, activeCanvasId: 'workspace-default', canvases: [{ version: 1, id: 'workspace-default', name: 'Workspace', preset: 'workspace', viewport: { x: 0, y: 0, zoom: 1 }, panels: [], filter: 'active', projectIds: [] }], profiles: [], disabledKinds: [], integrations: {} } } }));
  await page.route('**/api/environment', route => route.fulfill({ json: { revision: 0, entries: [], secretStorageAvailable: false } }));
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(composer).toBeEnabled();
  await page.getByRole('button', { name: /^Settings/ }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  return { ...host, dialog, nav: dialog.getByRole('tablist', { name: 'Settings sections' }), search: dialog.getByRole('searchbox', { name: 'Search all settings' }) };
}

test('keep-awake row stays out of the browser build', async ({ page }) => {
  const { dialog, nav, search } = await openSettings(page);
  await nav.getByRole('tab', { name: 'General', exact: true }).click();
  await expect(dialog.locator('[data-setting-id="keep-awake-tasks"]')).toHaveCount(0);
  await expect(dialog.getByRole('switch', { name: 'Keep the PC awake' })).toHaveCount(0);
  await search.fill('keep the PC awake');
  await expect(dialog.getByText('No matching settings.')).toBeVisible();
});

async function installPowerFixture(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    const context: DesktopContext = { windowId: 'main', surface: { kind: 'main' }, windows: [], power: { state: 'off' } };
    const listeners = new Set<(state: DesktopState) => void>();
    (window as unknown as { setPower: (power: DesktopPowerState) => void }).setPower = power => { context.power = power; for (const listener of listeners) listener({ ...context }); };
    window.harnessDesktop = { getContext: async () => context, ready: async () => context, list: async () => [], reattach: async () => {}, minimize: async () => {}, resetBounds: async () => {}, focus: async () => {}, onState: (listener: (state: DesktopState) => void) => { listeners.add(listener); return () => listeners.delete(listener); }, onCloseRequested: () => () => {}, onWorkspaceChanged: () => () => {} } as unknown as NonNullable<Window['harnessDesktop']>;
  });
}

test('desktop keep-awake switch reflects active power state directly on General', async ({ page }) => {
  await installPowerFixture(page);
  const { dialog, nav } = await openSettings(page);
  await nav.getByRole('tab', { name: 'General', exact: true }).click();
  const tasks = dialog.locator('[data-setting-id="keep-awake-tasks"]');
  const taskSwitch = tasks.getByRole('switch');
  await taskSwitch.click();
  await expect(taskSwitch).toHaveAttribute('aria-checked', 'true');
  await page.evaluate(() => (window as unknown as { setPower: (power: DesktopPowerState) => void }).setPower({ state: 'holding', reason: 'tasks' }));
  await expect(tasks.getByRole('status')).toContainText('A task is keeping this PC awake.');
  await page.evaluate(() => (window as unknown as { setPower: (power: DesktopPowerState) => void }).setPower({ state: 'unavailable' }));
  await expect(tasks.getByRole('status')).toContainText('Power status is unavailable.');
});

test('the volume follows a drag and quiet hours take a typed time', async ({ page }) => {
  await installPowerFixture(page);
  const { dialog, commands } = await openSettings(page);
  const saved = () => commands.filter(command => command.type === 'settings.update').map(command => command.payload.preferences as Record<string, unknown>);
  const volume = dialog.getByRole('slider', { name: 'Sound volume', exact: true }), box = (await volume.boundingBox())!;
  await page.mouse.move(box.x + box.width * .35, box.y + box.height / 2);
  await page.mouse.down();
  for (let step = 1; step <= 20; step++) await page.mouse.move(box.x + box.width * (.35 + .03 * step), box.y + box.height / 2);
  await page.mouse.up();
  await expect.poll(() => Number(saved().at(-1)?.notificationVolume)).toBeGreaterThanOrEqual(.9);
  expect(saved()).toHaveLength(1);
  await dialog.getByRole('switch', { name: 'Quiet hours', exact: true }).click();
  const start = dialog.getByLabel('Quiet hours start', { exact: true });
  await start.click({ position: { x: 14, y: 14 } });
  await page.keyboard.type('1130PM', { delay: 40 });
  await expect(start).toHaveValue('23:30');
  await dialog.getByLabel('Quiet hours end', { exact: true }).focus();
  await expect.poll(() => (saved().at(-1)?.notificationQuietHours as { start?: string } | undefined)?.start).toBe('23:30');
});

for (const way of ['Escape', 'Close dialog', 'another page'] as const) test(`a typed quiet-hours time is saved when Settings is left by ${way}`, async ({ page }) => {
  await installPowerFixture(page);
  const { dialog, nav, commands } = await openSettings(page);
  await dialog.getByRole('switch', { name: 'Quiet hours', exact: true }).click();
  const start = dialog.getByLabel('Quiet hours start', { exact: true });
  await start.click({ position: { x: 14, y: 14 } });
  await page.keyboard.type('1130PM', { delay: 40 });
  if (way === 'Escape') { await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); }
  else if (way === 'Close dialog') await dialog.getByRole('button', { name: way, exact: true }).click();
  else await nav.getByRole('tab', { name: 'Chat', exact: true }).click();
  if (way !== 'another page') await expect(dialog).toHaveCount(0);
  const times = () => commands.flatMap(command => (command.payload.preferences as { notificationQuietHours?: { start: string } } | undefined)?.notificationQuietHours?.start ?? []);
  await expect.poll(() => times().at(-1)).toBe('23:30');
  expect(times().filter(time => time === '23:30')).toHaveLength(1);
});

test('a volume changed by keyboard is saved when Settings closes before the key is let go', async ({ page }) => {
  await installPowerFixture(page);
  const { dialog, commands } = await openSettings(page);
  await dialog.getByRole('slider', { name: 'Sound volume', exact: true }).focus();
  await page.keyboard.down('ArrowRight');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => commands.map(command => (command.payload.preferences as { notificationVolume?: number } | undefined)?.notificationVolume)).toContain(.4);
});
