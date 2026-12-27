import { expect, test, type Page } from '@playwright/test';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';

async function fixture(page: Page, path = '/') {
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Ready.' } } } });
  const main = snapshot.threads[0];
  Object.assign(main, { title: 'Main chat', status: 'working', runId: 'run-main', updatedAt: new Date().toISOString() });
  snapshot.threads.push(...['second', 'third', 'fourth'].map(id => ({ ...structuredClone(main), id, title: `The ${id} chat`, status: 'ready' as const, runId: null })));
  const host = await serveTaskFixture(page, snapshot);
  await page.goto(path);
  await expect(message(page).first()).toBeEnabled();
  return { host, snapshot, sent: (type: string) => host.commands.filter(command => command.type === type).map(command => command.threadId) };
}
const message = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const beside = (page: Page) => page.locator('.chat-beside');
const row = (page: Page, title: string) => page.locator('.sidebar-thread-row', { hasText: title });
async function openBeside(page: Page, title: string) {
  await page.getByRole('button', { name: 'Open a chat beside this one', exact: true }).click();
  await page.getByRole('menuitem', { name: title, exact: true }).click();
  await expect(beside(page).filter({ hasText: title })).toBeVisible();
}

test('chats side by side keep their own draft, Send and Stop, and survive a reload', async ({ page }) => {
  const { sent } = await fixture(page);
  await openBeside(page, 'The second chat');
  const second = beside(page).getByRole('textbox', { name: 'Message', exact: true });
  await second.fill('for the second chat');
  await message(page).first().fill('for the main chat');
  await expect(second).toHaveValue('for the second chat');

  await beside(page).locator('.conversation-scroll').focus();
  await page.keyboard.press('Escape');
  await page.locator('.conversation-scroll').first().focus();
  await page.keyboard.press('Escape');
  await expect.poll(() => sent('run.stop')).toEqual(['task-thread']);

  await second.press('Enter');
  await expect.poll(() => sent('message.send')).toEqual(['second']);

  await row(page, 'The second chat').locator('.thread-item').click();
  await expect(second).toBeFocused();
  await expect(page.locator('[data-composer-thread="second"]')).toHaveCount(1);

  await openBeside(page, 'The third chat');
  await expect(page.getByRole('button', { name: 'Open a chat beside this one', exact: true })).toBeDisabled();
  await page.waitForTimeout(300);
  await page.reload();
  await expect(beside(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Close The second chat', exact: true }).click();
  await expect(beside(page)).toHaveCount(1);
});

test('a chat moves to its own window and the list leads back to it', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const seen = { opened: [] as string[], focused: 0 };
    Object.assign(window, { seen, open: (url: string) => { seen.opened.push(url); return { closed: false, focus: () => { seen.focused++; } }; } });
  });
  const seen = () => page.evaluate(() => (window as unknown as { seen: { opened: string[]; focused: number } }).seen);
  await page.getByRole('button', { name: 'Open in new window', exact: true }).click();
  await expect.poll(async () => (await seen()).opened).toEqual(['/?thread=task-thread']);
  await expect(page.getByRole('heading', { name: 'What should we build?' })).toBeVisible();
  await row(page, 'Main chat').locator('.thread-item').click();
  await expect.poll(async () => (await seen()).focused).toBe(1);
  await expect(page.locator('[data-composer-thread="task-thread"]')).toHaveCount(0);
});

test('a chat window shows one chat and leaves the main selection alone', async ({ page }) => {
  const { sent } = await fixture(page, '/?thread=second');
  await expect(page).toHaveTitle('The second chat');
  await expect(page.locator('aside.sidebar')).toHaveCount(0);
  await message(page).fill('from its own window');
  await message(page).press('Enter');
  await expect.poll(() => sent('message.send')).toEqual(['second']);
  expect(await page.evaluate(() => localStorage.getItem('harness:selected-thread'))).toBeNull();
});

test('the list says Needs you while an approval waits, also during a run', async ({ page }) => {
  const { host, snapshot } = await fixture(page);
  await expect(row(page, 'Main chat')).toContainText('Working');
  snapshot.operations = [{ id: 'commit', threadId: 'task-thread', revision: 1, kind: 'repository.commit', description: 'Commit the notes', args: {}, resourceIds: [], preconditions: {}, status: 'prepared', approved: false, createdAt: '2026-11-17T00:00:00.000Z' }];
  await host.publish();
  await expect(row(page, 'Main chat')).toContainText('Needs you');
});

test('an open chat can move to another provider or account, and says which one it uses', async ({ page }) => {
  const work = '13b23643-8c4d-42ac-a5f5-d14823bc4441';
  const { host, snapshot } = await fixture(page);
  Object.assign(snapshot.threads[0], { status: 'ready', runId: null, modelId: 'openai/sol', accountId: null });
  snapshot.accounts = [{ id: work, providerId: 'claude-code', label: 'Work', enabled: true, createdAt: 'now', updatedAt: 'now' }];
  const claude = { id: 'claude-code/opus', provider: 'claude-code', name: 'Opus' };
  await page.route('**/api/models*', route => route.fulfill({ json: { models: [{ id: 'openai/sol', provider: 'openai', name: 'Sol', accountId: null }, { ...claude, accountId: null }, { ...claude, accountId: work }] } }));
  await page.reload();
  const menu = page.getByRole('combobox', { name: 'Model', exact: true });
  await expect(menu).toHaveText('Sol');
  await menu.click();
  await expect(page.getByRole('button', { name: 'Claude · Main', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Claude · Work', exact: true }).click();
  await page.getByRole('option', { name: 'Opus', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(menu).toContainText('Work');
  // A reload while the pick is still being saved would cut the save off.
  await expect.poll(() => host.commands.map(command => command.type)).toContain('settings.update');
  await page.reload();
  await expect(menu).toContainText('Work');
  await message(page).fill('Continue on the other account');
  await message(page).press('Enter');
  await expect.poll(() => host.commands.find(command => command.type === 'message.send')?.payload).toMatchObject({ modelId: 'claude-code/opus', accountId: work });
  expect(host.commands.filter(command => ['account.select', 'settings.update'].includes(command.type)).map(command => command.payload)).toEqual([{ providerId: 'claude-code', accountId: work }, { modelId: 'claude-code/opus' }]);
});
