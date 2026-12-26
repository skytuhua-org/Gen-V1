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
  await panel(page).getByRole('button', {name: 'Files', exact: true}).focus();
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
