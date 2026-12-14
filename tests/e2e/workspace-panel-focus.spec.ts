import {test, expect, type Page} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {taskFixture, serveTaskFixture} from './task-interface-fixture';

// Boots the real shell (DesktopEntry) against the synthetic task fixture with the
// right panel closed. Mirrors the short-tool-overflow harness wiring.
async function fixture(page: Page, width = 1280, height = 800, layoutPatch: Record<string, unknown> = {}) {
  await page.setViewportSize({width, height});
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.addInitScript(layoutPatch => {
    localStorage.setItem('harness:workspace-mode:v3', 'chat');
    localStorage.setItem('harness:selected-thread', 'task-thread');
    if(!localStorage.getItem('harness:shell-layout:v1'))localStorage.setItem('harness:shell-layout:v1', JSON.stringify({sidebarCollapsed: true, rightPanelOpen: false, activeTab: 'artifact', activeArtifactId: null, ...layoutPatch}));
    const context = {windowId: 'main', nativeTitleBar: true, surface: {kind: 'main'}, windows: [{id: 'main', surface: {kind: 'main'}, ready: true, minimized: false}]};
    Object.assign(window, {harnessDesktop: {getContext: async () => context, ready: async () => context, setTheme: async () => {}, onState: () => () => {}, onCloseRequested: () => () => {}, browser: async () => {}, focus: async () => {}, list: async () => context.windows}});
  }, layoutPatch);
  const snapshot = taskFixture({root: 'text', elements: {text: {type: 'Text', props: {text: 'Synthetic panel focus fixture'}}}});
  snapshot.artifacts = []; snapshot.messages = []; snapshot.userStates = []; snapshot.data = [];
  await serveTaskFixture(page, snapshot);
  await page.route('**/api/workspace', route => route.fulfill({json: {projects: [], state: {version: 1, revision: 0, activeCanvasId: 'main', canvases: [{id: 'main', name: 'Workspace', preset: 'workspace', version: 1, panels: [], filter: 'active', projectIds: [], viewport: {x: 0, y: 0, zoom: 1}}], profiles: [], disabledKinds: [], integrations: {}}}}));
  await page.route('**/api/plugins', route => route.fulfill({json: {plugins: []}}));
  const module = '/@fs/' + encodeURI(fileURLToPath(new URL('./workspace-app-fixture.tsx', import.meta.url)).replaceAll('\\', '/'));
  await page.route('**/panel-focus', route => route.fulfill({contentType: 'text/html', body: `<html><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${module}');</script></body></html>`}));
  await page.goto('/panel-focus');
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeVisible();
}

const toggle = (page: Page) => page.getByRole('button', {name: /workspace panel/, exact: false}).first();
const panel = (page: Page) => page.locator('aside.workspace-right');

test('chord delivers focus into the panel landmark and returns it to the toggle', async ({page}) => {
  await fixture(page);
  await toggle(page).focus();
  await page.keyboard.press('Control+Shift+B');
  await expect(panel(page)).toBeVisible();
  // Opening via the chord moves focus onto the panel landmark container itself.
  await expect(panel(page)).toBeFocused();
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Workspace panel');
  // Closing via the chord while focus is inside the panel rescues focus to the toggle.
  await page.keyboard.press('Control+Shift+B');
  await expect(panel(page)).toHaveCount(0);
  await expect(toggle(page)).toBeFocused();
});

test('pointer opening does not steal focus but pointer close still rescues it', async ({page}) => {
  await fixture(page);
  await toggle(page).click();
  await expect(panel(page)).toBeVisible();
  // Pointer path: focus stays on the toggle, no jump into the panel.
  await expect(toggle(page)).toBeFocused();
  // Tabbing into the panel then closing with the chord still rescues focus.
  await panel(page).getByRole('tab').first().focus();
  await page.keyboard.press('Control+Shift+B');
  await expect(panel(page)).toHaveCount(0);
  await expect(toggle(page)).toBeFocused();
});

test('stacked narrow layout delivers and rescues focus identically', async ({page}) => {
  await fixture(page, 480, 700);
  await toggle(page).focus();
  await page.keyboard.press('Control+Shift+B');
  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).toBeFocused();
  await page.keyboard.press('Control+Shift+B');
  await expect(toggle(page)).toBeFocused();
});


test('workspace tab context menu pins, bulk closes, and persists view state', async ({page}) => {
  await fixture(page, 1280, 800, {rightPanelOpen: true, activeTab: 'plan', openTabs: ['artifact', 'plan', 'files', 'diff', 'notes'], pinnedTabs: ['artifact']});
  const files = panel(page).locator('#workspace-tab-files');
  await files.click({button: 'right'});
  const menu = page.getByRole('menu', {name: 'Files view actions', exact: true});
  await expect(menu.getByRole('menuitem', {name: 'Close', exact: true})).toBeVisible();
  await expect(menu.getByRole('menuitem', {name: 'Close other views', exact: true})).toBeVisible();
  await expect(menu.getByRole('menuitem', {name: 'Close views to the right', exact: true})).toBeVisible();
  await menu.getByRole('menuitem', {name: 'Pin view', exact: true}).click();
  await expect(files).toHaveAttribute('aria-description', 'Pinned workspace tab');
  await expect(panel(page).getByRole('button', {name: 'Close Files tab', exact: true})).toHaveCount(0);
  expect(await panel(page).getByRole('tab').evaluateAll(nodes => nodes.map(node => node.textContent))).toEqual(['Artifact', 'Files', 'Plan', 'Diff', 'Memory']);
  await files.click({button: 'middle'});
  expect(await panel(page).getByRole('tab').evaluateAll(nodes => nodes.map(node => node.textContent))).toEqual(['Artifact', 'Files', 'Plan', 'Diff', 'Memory']);
  await files.press('Delete');
  expect(await panel(page).getByRole('tab').evaluateAll(nodes => nodes.map(node => node.textContent))).toEqual(['Artifact', 'Files', 'Plan', 'Diff', 'Memory']);

  await files.click({button: 'right'});
  await page.getByRole('menuitem', {name: 'Close views to the right', exact: true}).click();
  expect(await panel(page).getByRole('tab').evaluateAll(nodes => nodes.map(node => node.textContent))).toEqual(['Artifact', 'Files']);
  await expect(files).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', {name: 'Add surface', exact: true}).click();
  await page.getByRole('menuitemcheckbox', {name: 'Plan', exact: true}).click();
  expect(await panel(page).getByRole('tab').evaluateAll(nodes => nodes.map(node => node.textContent))).toEqual(['Artifact', 'Files', 'Plan']);
  await files.click({button: 'right'});
  await page.getByRole('menuitem', {name: 'Close other views', exact: true}).click();
  expect(await panel(page).getByRole('tab').evaluateAll(nodes => nodes.map(node => node.textContent))).toEqual(['Artifact', 'Files']);
  await files.click({button: 'right'});
  await expect(page.getByRole('menuitem', {name: 'Close other views', exact: true})).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('harness:shell-layout:v1') ?? '{}'));
  expect(saved.pinnedTabs).toEqual(['artifact', 'files']);
  expect(saved.openTabs).toEqual(['artifact', 'files']);
  await page.reload();
  await expect(panel(page).locator('#workspace-tab-files')).toHaveAttribute('aria-description', 'Pinned workspace tab');
  expect(await panel(page).getByRole('tab').evaluateAll(nodes => nodes.map(node => node.textContent))).toEqual(['Artifact', 'Files']);
});

test('workspace tab menu is keyboard reachable and pinned close actions are disabled', async ({page}) => {
  await fixture(page, 480, 700, {rightPanelOpen: true, activeTab: 'artifact', openTabs: ['artifact', 'plan', 'files'], pinnedTabs: ['artifact']});
  const artifact = panel(page).locator('#workspace-tab-artifact');
  await artifact.click({button: 'right'});
  await expect(page.getByRole('menuitem', {name: 'Close', exact: true})).toHaveAttribute('aria-disabled', 'true');
  const box = await page.getByRole('menu', {name: 'Artifact view actions', exact: true}).boundingBox();
  expect(box).toBeTruthy();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(480);
  await page.getByRole('menuitem', {name: 'Unpin view', exact: true}).click();
  await expect(artifact).not.toHaveAttribute('aria-description', 'Pinned workspace tab');
  await expect(panel(page).getByRole('button', {name: 'Close Artifact tab', exact: true})).toBeVisible();

  const plan = panel(page).locator('#workspace-tab-plan');
  await plan.focus();
  await plan.press('Shift+F10');
  await expect(page.getByRole('menu', {name: 'Plan view actions', exact: true})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(plan).toBeFocused();
});

test('closing the final unpinned workspace tab closes the panel', async ({page}) => {
  await fixture(page, 1280, 800, {rightPanelOpen: true, activeTab: 'artifact', openTabs: ['artifact'], pinnedTabs: []});
  await panel(page).locator('#workspace-tab-artifact').click({button: 'right'});
  await page.getByRole('menuitem', {name: 'Close', exact: true}).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(toggle(page)).toBeVisible();
});
