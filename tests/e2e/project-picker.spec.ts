import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';

const fixture = '/@fs/' + resolve('tests/e2e/project-picker-fixture.tsx').replaceAll('\\', '/');
test.beforeEach(async ({ page }) => {
  await page.route(url => url.pathname === '/project-picker', route => route.fulfill({ contentType: 'text/html', body: `<html data-theme="dark" data-native-titlebar="true"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${encodeURI(fixture)}');</script></body></html>` }));
  await page.goto('/project-picker');
});

test('cancel creates no thread, retains draft and restores the opener; Add project delegates once', async ({ page }) => {
  const opener = page.getByRole('button', { name: 'Open project picker', exact: true });
  await opener.click();
  await expect(page.getByRole('combobox', { name: 'Search projects' })).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Switch project', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Alpha', exact: true })).toContainText('Current');
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Change color for Alpha', exact: true })).toContainText('Change color');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(page.getByLabel('Created threads')).toHaveText('0');
  await expect(page.getByLabel('Preserved draft')).toHaveValue('Keep my draft');
  await opener.click(); await page.getByRole('button', { name: 'Add project', exact: true }).click();
  await expect(page.getByLabel('Connection requests')).toHaveText('1');
  await expect(page.getByLabel('Created threads')).toHaveText('0');
});

test('search matches exact supplied location and name, preserves caret keys and IME', async ({ page }) => {
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  const search = page.getByRole('combobox', { name: 'Search projects' });
  await search.fill('Synthetic/Beta');
  await expect(page.getByRole('option', { name: 'Beta', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Alpha', exact: true })).toHaveCount(0);
  await search.press('ArrowLeft');
  expect(await search.evaluate(node => (node as HTMLInputElement).selectionStart)).toBe('Synthetic/Beta'.length - 1);
  await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await search.dispatchEvent('keydown', { key: 'Escape', keyCode: 229 });
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByLabel('Created threads')).toHaveText('0');
  await search.press('Enter');
  await expect(page.getByLabel('Created threads')).toHaveText('1');
});

test('hover does not select; arrows announce an active row and explicit selection commits once', async ({ page }) => {
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  const alpha = page.getByRole('option', { name: 'Alpha', exact: true }), beta = page.getByRole('option', { name: 'Beta', exact: true });
  await expect(alpha).toHaveAttribute('aria-selected', 'true');
  await beta.hover(); await expect(alpha).toHaveAttribute('aria-selected', 'true');
  const search = page.getByRole('combobox', { name: 'Search projects' });
  await search.press('ArrowDown');
  await expect(search).toHaveAttribute('aria-activedescendant', await beta.getAttribute('id') ?? '');
  await search.press('Enter'); await page.keyboard.press('Enter');
  await expect(page.getByLabel('Created threads')).toHaveText('1');
});

test('Home, End and Page keys jump, clamp and scroll the active option', async ({ page }) => {
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  const search = page.getByRole('combobox', { name: 'Search projects' }), options = page.getByRole('option'), count = await options.count();
  await search.press('End');
  await expect(options.nth(count - 1)).toHaveAttribute('data-active', 'true');
  await expect(options.nth(count - 1)).toBeInViewport();
  await search.press('PageUp');
  await expect(options.nth(count - 1 - 10)).toHaveAttribute('data-active', 'true');
  await search.press('Home');
  await expect(options.first()).toHaveAttribute('data-active', 'true');
  await search.press('PageUp');
  await expect(options.first()).toHaveAttribute('data-active', 'true');
  await search.press('PageDown');
  await expect(options.nth(10)).toHaveAttribute('data-active', 'true');
  await search.press('End'); await search.press('PageDown');
  await expect(options.nth(count - 1)).toHaveAttribute('data-active', 'true');
  await search.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Created threads')).toHaveText('1');
});

test('personal No project is explicit and foreign namespaces never enter the list', async ({ page }) => {
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  await expect(page.getByRole('option', { name: 'Foreign', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: 'No project', exact: true }).click();
  await expect(page.getByLabel('Created threads')).toHaveText('1');
  await page.goto('/project-picker?plugin=1');
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  await expect(page.getByRole('option', { name: 'No project', exact: true })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'Alpha', exact: true })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'Foreign', exact: true })).toBeVisible();
});

test('custom and palette overrides update the actual sidebar badge, survive reload and reset to fallback', async ({ page }) => {
  const badge = page.locator('.thread-project-badge').first();
  const fallback = await badge.evaluate(node => getComputedStyle(node).color);
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  await page.getByRole('button', { name: 'Change color for Alpha' }).click();
  await page.getByRole('button', { name: 'rose', exact: true }).click();
  await expect(badge).toHaveCSS('color', 'rgb(232, 72, 118)');
  await page.getByRole('button', { name: 'Change color for Alpha' }).click();
  await page.getByRole('textbox', { name: 'Custom color' }).fill('#12ab34');
  await page.getByRole('button', { name: 'Save color', exact: true }).click();
  await expect(badge).toHaveCSS('color', 'rgb(18, 171, 52)');
  await page.keyboard.press('Escape'); await page.reload();
  await expect(badge).toHaveCSS('color', 'rgb(18, 171, 52)');
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  await page.getByRole('button', { name: 'Change color for Alpha' }).click();
  await page.getByRole('button', { name: 'Use automatic color' }).click();
  await expect(badge).toHaveCSS('color', fallback);
  await expect(page.getByLabel('Created threads')).toHaveText('0');
});

test('the color editor distinguishes automatic from a stored override',async({page})=>{
 await page.getByRole('button',{name:'Open project picker',exact:true}).click();
 const color=page.getByRole('button',{name:'Change color for Alpha',exact:true});
 const panel=page.getByRole('group',{name:'Project color',exact:true});
 const input=panel.getByRole('textbox',{name:'Custom color'});
 const save=panel.getByRole('button',{name:'Save color',exact:true});
 const automatic=panel.getByRole('button',{name:'Use automatic color',exact:true});
 await color.press('Enter');
 await expect(panel.getByText(/^Current: Automatic \(#[0-9A-F]{6}\)$/)).toBeVisible();
 await expect(input).toHaveValue('');await expect(input).toHaveAttribute('placeholder','#4F6EFF');
 await expect(automatic).toHaveAttribute('aria-pressed','true');await expect(save).toBeDisabled();
 await input.press('Enter');await expect(panel).toBeVisible();
 expect(await page.evaluate(()=>localStorage.getItem('synthetic-project-colors'))).toBeNull();
 await panel.getByRole('button',{name:'rose',exact:true}).click();
 // A swatch click applies instantly but keeps the popover open, with a persistent selected state.
 await expect(panel).toBeVisible();
 await expect(panel.getByRole('button',{name:'rose',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(panel.getByText('Current: rose',{exact:true})).toBeVisible();
 await expect(panel.locator('.project-picker-swatch-check')).toHaveCount(1);
 await expect(automatic).toHaveAttribute('aria-pressed','false');await expect(save).toBeDisabled();
 await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);await expect(color).toBeFocused();
 await color.press('Enter');
 await expect(panel.getByText('Current: rose',{exact:true})).toBeVisible();
 await expect(panel.getByRole('button',{name:'rose',exact:true})).toHaveAttribute('aria-pressed','true');
 await automatic.click();await expect(color).toBeFocused();await color.press('Enter');
 await expect(automatic).toHaveAttribute('aria-pressed','true');await expect(input).toHaveValue('');
});

test('invalid custom data and host save failure retain the picker and previous badge', async ({ page }) => {
  await page.goto('/project-picker?fail-color=1');
  const badge = page.locator('.thread-project-badge').first(), before = await badge.evaluate(node => getComputedStyle(node).color);
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  await page.getByRole('button', { name: 'Change color for Alpha' }).click();
  await page.getByRole('textbox', { name: 'Custom color' }).fill('url(bad)');
  await expect(page.getByRole('button', { name: 'Save color', exact: true })).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('six-digit');
  await page.getByRole('textbox', { name: 'Custom color' }).fill('#123abc');
  await page.getByRole('button', { name: 'Save color', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Synthetic save failed');
  await expect(badge).toHaveCSS('color', before);
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change color for Alpha' })).toBeFocused();
});

test('color validation error keeps the popover actions inside the fixed bounds', async ({ page }) => {
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  await page.getByRole('button', { name: 'Change color for Alpha' }).click();
  const popover = page.locator('.ui-control-popup.project-picker-colors');
  const grid = popover.locator('.project-picker-color-grid');
  const footer = popover.locator('.project-picker-color-footer');
  const input = page.getByRole('textbox', { name: 'Custom color' });
  expect(await grid.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
  await input.fill('url(bad)');
  await expect(page.getByRole('button', { name: 'Save color', exact: true })).toBeDisabled();
  await expect(page.getByRole('alert')).toHaveText('Choose a six-digit hex color, such as #4F6EFF.');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAttribute('aria-describedby', 'project-picker-color-error');
  await expect(footer).toHaveAttribute('data-has-error', 'true');
  const pop = await popover.boundingBox(), foot = await footer.boundingBox();
  expect(foot!.y).toBeGreaterThanOrEqual(pop!.y);
  expect(foot!.y + foot!.height).toBeLessThanOrEqual(pop!.y + pop!.height);
  expect(await grid.evaluate(node => getComputedStyle(node).overflowY)).toBe('auto');
  await expect(page.getByRole('button', { name: 'Use automatic color', exact: true })).toBeInViewport();
  await input.fill('#123abc');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(input).toHaveAttribute('aria-invalid', 'false');
  await expect(footer).not.toHaveAttribute('data-has-error', 'true');
  await expect.poll(() => grid.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
});

for (const width of [1280, 480]) test(`color popover stays inside the dialog card at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 720 });
  await page.goto('/project-picker?last=1');
  await page.getByRole('button', { name: 'Open project picker', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Change color for Project 59' }).click();
  const dialog = page.locator('.ui-modal.project-picker');
  const popover = page.getByRole('group', { name: 'Project color', exact: true });
  const dialogBox = await dialog.boundingBox(), popoverBox = await popover.boundingBox();
  expect(popoverBox!.x).toBeGreaterThanOrEqual(dialogBox!.x);
  expect(popoverBox!.x + popoverBox!.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width);
  expect(popoverBox!.x).toBeGreaterThanOrEqual(0);
  expect(popoverBox!.x + popoverBox!.width).toBeLessThanOrEqual(width);
  const save = await popover.getByRole('button', { name: 'Save color', exact: true }).boundingBox();
  const automatic = await popover.getByRole('button', { name: 'Use automatic color', exact: true }).boundingBox();
  expect(Math.abs(automatic!.height - save!.height)).toBeLessThan(1);
});

test('creation failure does not dismiss or falsely report success', async ({ page }) => {
  await page.goto('/project-picker?fail=1');
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  await page.getByRole('option', { name: 'Alpha', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Synthetic creation failed');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByLabel('Created threads')).toHaveText('0');
});

for (const theme of ['dark', 'light']) test(`first-open selected row, scrolling and nested color fit a short narrow ${theme} window`, async ({ page }, info) => {
  await page.setViewportSize({ width: 400, height: 340 });
  await page.goto('/project-picker?last=1');
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
  await page.getByRole('button', { name: 'Open project picker', exact: true }).press('Enter');
  const dialog = page.getByRole('dialog'), last = page.getByRole('option', { name: 'Project 59', exact: true });
  await expect(last).toBeInViewport();
  const box = await dialog.boundingBox(); expect(box!.x).toBeGreaterThanOrEqual(8); expect(box!.y).toBeGreaterThanOrEqual(50);
  expect(box!.x + box!.width).toBeLessThanOrEqual(392); expect(box!.y + box!.height).toBeLessThanOrEqual(332);
  await expect(page.getByRole('button', { name: 'Add project', exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath(`project-picker-list-${theme}.png`) });
  await page.getByRole('button', { name: 'Change color for Project 59' }).click();
  const popup = page.getByRole('group', { name: 'Project color' });
  const pop = await popup.boundingBox(); expect(pop!.x).toBeGreaterThanOrEqual(8); expect(pop!.y).toBeGreaterThanOrEqual(50);
  expect(pop!.x + pop!.width).toBeLessThanOrEqual(392); expect(pop!.y + pop!.height).toBeLessThanOrEqual(332);
  expect(await popup.evaluate(node => Boolean(node.closest('dialog:modal')))).toBe(true);
  await page.screenshot({ path: info.outputPath(`project-picker-${theme}.png`) });
});

test('compact rows and actions remain reachable in a 320 by 280 window', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 280 });
  await page.getByRole('button', { name: 'Open project picker', exact: true }).press('Enter');
  const search = page.getByRole('combobox', { name: 'Search projects' });
  await search.fill('No project');
  const row = page.getByRole('option', { name: 'No project', exact: true });
  await page.getByRole('dialog', { name: 'Select project' }).evaluate(dialog => Promise.all(dialog.getAnimations().map(animation => animation.finished)));
  expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(32);
  await expect(page.getByRole('button', { name: 'Add project', exact: true })).toBeInViewport();
  await search.fill('Alpha');
  await expect(page.getByRole('option', { name: 'Alpha', exact: true })).toBeInViewport();
  const color = page.getByRole('button', { name: 'Change color for Alpha', exact: true });
  const box = await color.boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(272);
});

test('catalog replacement cannot commit a removed active project', async ({ page }) => {
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  await page.getByRole('button', { name: 'Update projects' }).dispatchEvent('click');
  await expect(page.getByRole('option', { name: 'Alpha', exact: true })).toHaveCount(0);
  const search = page.getByRole('combobox', { name: 'Search projects' });
  await search.fill('Beta'); await search.press('Enter');
  await expect(page.getByLabel('Created threads')).toHaveText('1');
});

test('supplied recent order is independent of committed selection and four-pixel row spacing', async ({ page }) => {
  await page.goto('/project-picker?recent=1');
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  const rows = page.getByRole('option');
  await expect(rows.nth(0)).toHaveAccessibleName('No project');
  await expect(rows.nth(1)).toHaveAccessibleName('Beta');
  await expect(rows.nth(2)).toHaveAccessibleName('Alpha');
  await expect(rows.nth(2)).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('dialog', { name: 'Select project' }).evaluate(dialog => Promise.all(dialog.getAnimations().map(animation => animation.finished)));
  const first = await rows.nth(1).boundingBox(), second = await rows.nth(2).boundingBox();
  expect(second!.y - first!.y - first!.height).toBe(4);
});

test('unrelated snapshots preserve user scrolling after first-open selected-row reveal', async ({ page }) => {
  await page.goto('/project-picker?last=1');
  await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
  await expect(page.getByRole('option', { name: 'Project 59', exact: true })).toBeInViewport();
  const list = page.getByRole('listbox', { name: 'Projects' });
  await list.evaluate(node => { node.scrollTop = 0; });
  await page.getByRole('button', { name: 'Unrelated update 0' }).dispatchEvent('click');
  await expect.poll(() => list.evaluate(node => node.scrollTop)).toBe(0);
});

test('modal height fits content on short lists and caps at 520px on long lists', async ({ page }) => {
  const modal = () => page.locator('.ui-modal.project-picker');
  const open = async (count: number) => {
    await page.goto(`/project-picker?count=${count}`);
    await page.getByRole('button', { name: 'Open project picker', exact: true }).click();
    await expect(modal()).toBeVisible();
    return modal().evaluate(node => node.clientHeight);
  };
  const empty = await open(0);
  expect(empty).toBeLessThan(400);
  await expect(page.getByRole('option', { name: 'No project', exact: true })).toBeVisible();
  const two = await open(2);
  expect(two).toBeLessThan(400);
  expect(two).toBeGreaterThanOrEqual(32 * 2 + 100);
  expect(await page.getByRole('listbox', { name: 'Projects' }).evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
  const dialogBox = await modal().boundingBox();
  const hintBox = await page.locator('.project-picker-hint').boundingBox();
  expect(dialogBox!.y + dialogBox!.height - (hintBox!.y + hintBox!.height)).toBeLessThanOrEqual(28);
  await page.getByRole('combobox', { name: 'Search projects' }).fill('zzz-no-match');
  await expect(page.locator('.project-picker-empty')).toHaveText('No matching projects.');
  expect(await modal().evaluate(node => node.clientHeight)).toBeLessThan(400);
  const forty = await open(40);
  expect(forty).toBeLessThanOrEqual(520);
  expect(forty).toBeGreaterThan(400);
  const list = page.getByRole('listbox', { name: 'Projects' });
  expect(await list.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
});

test('local project choices exclude legacy projects without a connected root', async ({page},info) => {
  await page.setViewportSize({width:360,height:640});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/project-picker?count=0&legacy=1');
  const opener=page.getByRole('button',{name:'Open project picker',exact:true});
  await opener.press('Enter');
  const dialog=page.getByRole('dialog',{name:'Select project',exact:true});
  const search=dialog.getByRole('combobox',{name:'Search projects'});
  const noProject=dialog.getByRole('option',{name:'No project',exact:true});
  await expect(dialog.getByRole('option')).toHaveText(['No project']);
  await expect(dialog.getByRole('button',{name:/^Change color for /})).toHaveCount(0);
  await search.press('ArrowDown');
  await expect(search).toHaveAttribute('aria-activedescendant',(await noProject.getAttribute('id'))!);
  await page.screenshot({path:info.outputPath('connected-project-picker.png')});
  await search.fill('legacy');
  await expect(dialog.getByText('No matching projects.',{exact:true})).toBeVisible();
  await expect(search).not.toHaveAttribute('aria-activedescendant');
  await search.fill('');
  await search.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(page.getByLabel('Created threads')).toHaveText('1');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

  await page.goto('/project-picker?legacy=1');
  await opener.press('Enter');
  await expect(dialog.getByRole('button',{name:'Change color for Alpha',exact:true})).toBeEnabled();
  await expect(dialog.getByRole('option',{name:'Unconnected legacy project'})).toHaveCount(0);
  await dialog.getByRole('option',{name:'Alpha',exact:true}).click();
  await expect(page.getByLabel('Created threads')).toHaveText('1');

  await page.goto('/project-picker?plugin=1&legacy=1');
  await opener.press('Enter');
  await expect(dialog.getByRole('option',{name:'Foreign',exact:true})).toBeVisible();
  await expect(dialog.getByRole('option',{name:'Unconnected legacy project'})).toHaveCount(0);
});
