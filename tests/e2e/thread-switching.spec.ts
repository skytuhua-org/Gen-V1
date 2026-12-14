import {test, expect, type Page} from '@playwright/test';
import {mkdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {serveTaskFixture, taskFixture} from './task-interface-fixture';
import {shellNavigationPage} from './shell-navigation-fixture';
import type {Thread} from '../../packages/contracts';
import type {PreferencePatch} from '../../packages/contracts/preferences';

const outDir = join(process.env.GEN_BROWSER_OUTPUT_DIR ?? join(tmpdir(), 'wo-1598-thread-switching'), 'evidence');
const now = '2026-11-21T00:00:00.000Z';
const extra = (id: string, title: string, presentation?: Thread['presentation']): Thread =>
  ({id, title, projectName: 'Switching fixture', status: 'ready', epoch: 0, runId: null, modelId: 'test/model', sessionPath: 'fixture', createdAt: now, updatedAt: now, presentation});

const switcher = (page: Page) => page.locator('.thread-switcher-dialog');
const activeRow = (page: Page) => page.locator('.sidebar-thread-row.active');
const highlighted = (page: Page) => switcher(page).locator('.thread-switcher-row[data-active]');

async function fixture(page: Page, preferences: PreferencePatch = {}) {
  await page.emulateMedia({reducedMotion: 'no-preference'});
  const snapshot = taskFixture({root: 'text', elements: {text: {type: 'Text', props: {text: 'Thread switching fixture'}}}});
  snapshot.settings = {theme: 'dark', modelId: 'test/model', preferences};
  snapshot.threads.push(
    extra('bravo', 'Bravo thread'),
    extra('charlie', 'Charlie thread', {unread: true}),
    extra('delta', 'Delta thread'),
  );
  const served = await serveTaskFixture(page, snapshot);
  await page.route('**/api/shell/navigation?*', route => route.fulfill({json: shellNavigationPage(snapshot.threads)}));
  await page.route('**/api/plugins', route => route.fulfill({json: {plugins: []}}));
  await page.goto('/');
  await expect(page.getByRole('button', {name: /Bravo thread/}).first()).toBeVisible({timeout: 30_000});
  return served;
}

test('Alt+Shift+ArrowRight opens the switcher, repeats cycle, release commits', async ({page}) => {
  await fixture(page);
  await expect(activeRow(page)).toContainText('Source-bound task fixture');
  await page.keyboard.down('Alt');
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowRight');
  await expect(switcher(page)).toBeVisible();
  await expect(highlighted(page)).toContainText('Bravo thread');
  await page.keyboard.press('ArrowRight');
  await expect(highlighted(page)).toContainText('Charlie thread');
  await switcher(page).screenshot({path: join(outDir, 'switcher-preview-dark.png')});
  await page.keyboard.up('Alt');
  await page.keyboard.up('Shift');
  await expect(switcher(page)).toHaveCount(0);
  await expect(activeRow(page)).toContainText('Charlie thread');
});

test('Alt+Shift+ArrowLeft cycles backward and Escape cancels without switching', async ({page}) => {
  await fixture(page);
  await page.keyboard.down('Alt');
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowLeft');
  await expect(switcher(page)).toBeVisible();
  await expect(highlighted(page)).toContainText('Delta thread');
  // Repeating the modified chord must keep cycling backward rather than being
  // consumed as modal focus traversal at the first control.
  await page.keyboard.press('ArrowLeft');
  await expect(highlighted(page)).toContainText('Charlie thread');
  await page.keyboard.press('Escape');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Alt');
  await expect(switcher(page)).toHaveCount(0);
  await expect(activeRow(page)).toContainText('Source-bound task fixture');
});

test('Alt+Shift+2 opens the second visible sidebar row directly', async ({page}) => {
  await fixture(page);
  // Sidebar rows order by updatedAt desc: bravo, charlie, delta, then the fixture thread.
  await page.keyboard.press('Alt+Shift+2');
  await expect(activeRow(page)).toContainText('Charlie thread');
});

test('Alt+Shift+1 selects the first visible row and Alt+Shift+9 with no row does nothing', async ({page}) => {
  await fixture(page);
  // Shifted digit keys expose symbols through KeyboardEvent.key; positional
  // shortcuts still follow the physical digit row.
  await expect(page.getByRole('button', {name: /Bravo thread/}).first()).toHaveAttribute('aria-keyshortcuts', /Alt\+Shift\+1/);
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', {key: '!', code: 'Digit1', altKey: true, shiftKey: true, bubbles: true, cancelable: true})));
  await expect(activeRow(page)).toContainText('Bravo thread');
  await page.keyboard.press('Alt+Shift+9');
  await expect(activeRow(page)).toContainText('Bravo thread');
});

test('legacy Ctrl+Tab is not an effective browser default after resolution', async ({page}) => {
  await fixture(page);
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'Tab', ctrlKey: true, bubbles: true, cancelable: true})));
  await page.waitForTimeout(100);
  await expect(switcher(page)).toHaveCount(0);
  await expect(activeRow(page)).toContainText('Source-bound task fixture');
});

test('editable targets and IME composition events suppress browser thread switching', async ({page}) => {
  await fixture(page);
  const composer = page.getByRole('textbox', {name: 'Message', exact: true});
  await composer.focus();
  await composer.dispatchEvent('keydown', {key: 'ArrowRight', altKey: true, shiftKey: true});
  await expect(switcher(page)).toHaveCount(0);
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', altKey: true, shiftKey: true, isComposing: true, bubbles: true, cancelable: true})));
  await page.waitForTimeout(100);
  await expect(switcher(page)).toHaveCount(0);
  await expect(activeRow(page)).toContainText('Source-bound task fixture');
});

test('Alt+Shift+U opens the next unread thread', async ({page}) => {
  await fixture(page);
  await page.keyboard.press('Alt+Shift+U');
  await expect(activeRow(page)).toContainText('Charlie thread');
});

test('a rebound non-digit sidebar shortcut opens its visible row', async ({page}) => {
  await fixture(page, {keybindings: {threadSidebar2: 'Ctrl+K'}});
  await page.keyboard.press('Control+K');
  await expect(activeRow(page)).toContainText('Charlie thread');
});

test('next unread stays within rows visible after search filtering', async ({page}) => {
  await fixture(page);
  const search = page.getByLabel('Search threads');
  await search.fill('Bravo');
  await expect(page.getByRole('button', {name: /Charlie thread/})).toHaveCount(0);
  await search.evaluate(element => element.blur());
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'U', code: 'KeyU', altKey: true, shiftKey: true, bubbles: true, cancelable: true})));
  await expect(page.getByText('No other unread threads.')).toBeVisible();
});

test('Enter inside the preview commits the highlighted thread', async ({page}) => {
  await fixture(page);
  await page.keyboard.down('Alt');
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowRight');
  await expect(switcher(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.up('Alt');
  await page.keyboard.up('Shift');
  await expect(switcher(page)).toHaveCount(0);
  await expect(activeRow(page)).toContainText('Bravo thread');
});

test('arrow keys move the preview highlight', async ({page}) => {
  await fixture(page);
  await page.keyboard.down('Alt');
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowRight');
  await expect(highlighted(page)).toContainText('Bravo thread');
  await page.keyboard.press('ArrowDown');
  await expect(highlighted(page)).toContainText('Charlie thread');
  await page.keyboard.press('ArrowUp');
  await expect(highlighted(page)).toContainText('Bravo thread');
  await page.keyboard.up('Alt');
  await page.keyboard.up('Shift');
  await expect(activeRow(page)).toContainText('Bravo thread');
});

test('switcher evidence in light theme and reduced motion', async ({page}) => {
  await page.emulateMedia({reducedMotion: 'reduce'});
  const snapshot = taskFixture({root: 'text', elements: {text: {type: 'Text', props: {text: 'Thread switching fixture'}}}});
  snapshot.settings = {theme: 'light', modelId: 'test/model', preferences: {}};
  snapshot.threads.push(extra('bravo', 'Bravo thread'), extra('charlie', 'Charlie thread', {unread: true}));
  await serveTaskFixture(page, snapshot);
  await page.route('**/api/shell/navigation?*', route => route.fulfill({json: shellNavigationPage(snapshot.threads)}));
  await page.route('**/api/plugins', route => route.fulfill({json: {plugins: []}}));
  await page.goto('/');
  await expect(page.getByRole('button', {name: /Bravo thread/}).first()).toBeVisible({timeout: 30_000});
  mkdirSync(outDir, {recursive: true});
  await page.keyboard.down('Alt');
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowRight');
  await expect(switcher(page)).toBeVisible();
  await switcher(page).screenshot({path: join(outDir, 'switcher-preview-light-reduced.png')});
  await page.keyboard.up('Alt');
  await page.keyboard.up('Shift');
});

test.beforeAll(() => mkdirSync(outDir, {recursive: true}));
test.afterAll(() => writeFileSync(join(outDir, 'meta.json'), JSON.stringify({head: process.env.GITHUB_SHA ?? 'local', suite: 'thread-switching'}, null, 2)));
