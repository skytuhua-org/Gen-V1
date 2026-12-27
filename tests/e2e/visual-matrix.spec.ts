import {expect, test, type Locator, type Page} from '@playwright/test';
import {mkdir, readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {normalizePath} from 'vite';
import {serveTaskFixture, taskFixture} from './task-interface-fixture';
import {planDataId, PLANNING_PROVENANCE} from '../../packages/contracts/planning';
import {DEFAULT_PREFERENCES} from '../../packages/contracts/preferences.ts';

const captures = resolve(process.env.GEN_VISUAL_MATRIX_DIR ?? resolve(process.env.GEN_BROWSER_OUTPUT_DIR ?? '.harness-visual-matrix', 'captures'));
const sections = ['General', 'Appearance', 'Chat & Composer', 'Models & Accounts', 'Projects & Working Copies', 'Source Control & Reviews', 'Skills & Integrations', 'Notifications & Usage', 'Browser', 'Keyboard Shortcuts', 'Data & Recovery', 'About & Licenses'];
const surfaces = ['chat', 'overview', 'inbox', ...sections.map(section => `settings-${section}`)];
const viewports = {standard: {width: 1280, height: 800}, large: {width: 1920, height: 1080}, narrow: {width: 700, height: 844}, short: {width: 1280, height: 600}};
const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '');

async function fixtureModule(page: Page, module: string, theme: string) {
  const style = module === 'fixtures/inbox-controls.tsx' ? (await readFile(resolve('tests/e2e/fixtures/inbox-controls.html'), 'utf8')).match(/<style>(.*?)<\/style>/s)?.[0] ?? '' : '';
  await page.route(url => url.pathname === '/visual-matrix', route => route.fulfill({contentType: 'text/html', body: `<html data-theme="${theme}"><meta name="viewport" content="width=device-width, initial-scale=1">${style}<body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('/@fs/${normalizePath(resolve('tests/e2e', module))}');</script></body></html>`}));
  await page.goto('/visual-matrix');
}

async function render(page: Page, surface: string, theme: 'dark' | 'light', captureName: string) {
  const snapshot = taskFixture({root: 'text', elements: {text: {type: 'Text', props: {text: 'Synthetic visual acceptance fixture'}}}});
  snapshot.artifacts = []; snapshot.settings.theme = theme;
  snapshot.settings.preferences = {...DEFAULT_PREFERENCES, showUsageFooter: false};
  snapshot.threads[0].title = 'Workspace acceptance';
  if (surface === 'overview') snapshot.data.push({id: planDataId('task-thread'), threadId: 'task-thread', revision: 1, provenance: PLANNING_PROVENANCE, createdAt: '2026-11-01T00:00:00Z', value: {version: 1, title: 'Validate split workspace', steps: [{id: 'capture', title: 'Capture the workspace matrix', status: 'working', requirements: [{id: 'geometry', label: 'Check first-visible geometry', completed: false}]}], agents: []}});
  await serveTaskFixture(page, snapshot);
  if (surface.startsWith('settings-')) {
    await page.route('**/api/shell/settings', route => route.fulfill({json: {sequence: 1, settings: snapshot.settings, accounts: [], skills: [], skillProposals: [], learning: {supported: true, status: 'idle', lastReview: null}, projects: [], resources: [], resourcePage: {total: 0, nextCursor: null}, counts: {threads: 1, archivedThreads: 0, artifacts: 0, resources: 0, uncertainOperations: 0}}}));
    await page.route('**/api/environment', route => route.fulfill({json: {revision: 0, entries: [], secretStorageAvailable: false, appliesTo: 'new-project-terminals'}}));
    await page.route('**/api/integrations', route => route.fulfill({json: {integrations: []}}));
    await page.route('**/api/shell/archive?*', route => route.fulfill({json: {sequence: 1, total: 0, items: [], nextCursor: null}}));
    await page.goto('/');
    await page.getByRole('button', {name: 'App controls', exact: true}).click();
    await page.getByRole('menuitem', {name: 'Settings', exact: true}).click();
    const dialog = page.getByRole('dialog', {name: 'Settings', exact: true});
    await expect(dialog.locator('.settings-content')).toBeVisible({timeout: 15000});
    const label = surface.slice(9), picker = dialog.locator('.settings-section-select').getByRole('combobox');
    if (await picker.isVisible()) {
      await picker.click();
      await contained(page, page.getByRole('listbox'));
      await page.screenshot({path: resolve(captures, `${captureName}-picker.png`), animations: 'disabled'});
      await page.getByRole('option', {name: label, exact: true}).click();
      await expect(page.getByRole('listbox')).toHaveCount(0);
    } else await dialog.getByRole('tablist', {name: 'Settings sections'}).getByRole('tab', {name: label, exact: true}).click();
    await expect(dialog.getByRole('heading', {name: label, exact: true, level: 1})).toBeVisible();
    return {root: dialog, controls: dialog.locator('.ui-modal-header button, .settings-search, .settings-page-heading'), padding: dialog.locator('.settings-content')};
  }
  if (surface === 'inbox') {
    await fixtureModule(page, 'fixtures/inbox-controls.tsx', theme);
    await expect(page.locator('.ui-list-row')).toHaveCount(5);
    return {root: page.locator('.agent-inbox'), controls: page.locator('.inbox-list-head button, .inbox-search'), padding: page.locator('.inbox-tasks-body')};
  }
  await page.goto('/');
  const chat = page.getByRole('main', {name: 'Conversation workspace', exact: true});
  await expect(chat.getByRole('textbox', {name: 'Message', exact: true})).toBeEnabled();
  if (surface === 'overview') {
    const root = page.getByRole('region', {name: 'Project overview window', exact: true});
    if (await root.getByRole('button', {name: 'Expand Project overview', exact: true}).isVisible()) await root.getByRole('button', {name: 'Expand Project overview', exact: true}).click();
    await expect(root.getByRole('region', {name: 'Plan summary'})).toBeVisible();
    return {root, controls: root.locator('.docked-summary-toggle'), padding: root.locator('.project-context-plan-summary')};
  }
  return {root: chat, controls: chat.locator('.composer, .composer button:visible, .composer textarea'), padding: chat.locator('.conversation-scroll')};
}

async function contained(page: Page, locator: Locator) {
  const viewport = page.viewportSize()!;
  for (const node of await locator.all()) {
    await expect(node).toBeVisible();
    const box = (await node.boundingBox())!;
    expect(box.x, 'left edge').toBeGreaterThanOrEqual(-1);
    expect(box.y, 'top edge').toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width, 'right edge').toBeLessThanOrEqual(viewport.width + 1);
    expect(box.y + box.height, 'bottom edge').toBeLessThanOrEqual(viewport.height + 1);
  }
}

for (const theme of ['dark', 'light'] as const) for (const [viewportName, physical] of Object.entries(viewports)) for (const zoom of [100, 125, 150, ...(viewportName === 'standard' ? [200] : [])]) {
  test.describe(`${theme}-${viewportName}-${zoom}`, () => {
    // Browser zoom reduces the CSS viewport and increases raster density together.
    // DPR alone would not exercise responsive layout or clipping at enlarged text.
    test.use({viewport: {width: Math.floor(physical.width * 100 / zoom), height: Math.floor(physical.height * 100 / zoom)}, deviceScaleFactor: zoom / 100, contextOptions: {reducedMotion: zoom === 200 ? 'reduce' : 'no-preference'}, colorScheme: theme});
    for (const surface of surfaces) test(`${slug(surface)} first-visible and keyboard`, async ({page}) => {
      const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
      await mkdir(captures, {recursive: true});
      const name = `${slug(surface)}-${theme}-${viewportName}-${zoom}`;
      const {root, controls, padding} = await render(page, surface, theme, name);
      await page.screenshot({path: resolve(captures, `${name}.png`), animations: 'disabled'});
      await contained(page, root); await contained(page, controls);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (padding) {
        const inset = await padding.evaluate(node => parseFloat(getComputedStyle(node).paddingLeft));
        const width = page.viewportSize()!.width;
        // The current chat uses the compact workspace density and a 16px mobile scrollbar strip.
        const expectedInset = surface.startsWith('settings-') ? width <= 460 ? 12 : width <= 700 ? 16 : 20 : surface === 'overview' ? 12 : surface === 'inbox' ? 16 : width <= 700 ? 16 : width <= 1000 ? 20 : 22;
        expect.soft(inset, 'surface inset at the effective viewport width').toBe(expectedInset);
      }
      let focused = false;
      for (let i = 0; i < 80; i++) {
        await page.keyboard.press('Tab');
        focused = await root.evaluate(node => node.contains(document.activeElement) && document.activeElement?.matches(':focus-visible') === true);
        if (focused) break;
      }
      expect(focused, 'Tab reaches a focus-visible control in the surface').toBe(true);
      await contained(page, page.locator(':focus-visible'));
      if (zoom === 200) {
        expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
        for (const button of await root.getByRole('button').all()) {
          if (!(await button.isVisible()) || !(await button.isEnabled())) continue;
          await button.scrollIntoViewIfNeeded();
          await contained(page, button);
          await expect(button).toBeInViewport();
          await button.focus();
          await page.keyboard.press('Tab');
          await page.keyboard.press('Shift+Tab');
          await expect(button).toBeFocused();
        }
      }
      // Active navigation stays theme-readable: repaired tokens never fall back to the dark-only #242424 surface.
      for (const active of await page.locator('[aria-current="page"]:visible, [aria-current="true"]:visible').all()) {
        expect(await active.evaluate(node => getComputedStyle(node).backgroundColor), 'active navigation never uses the dark-only fallback').not.toBe('rgb(36, 36, 36)');
      }
      await page.screenshot({path: resolve(captures, `${name}-keyboard.png`), animations: 'disabled'});
      expect(errors).toEqual([]);
    });
  });
}
