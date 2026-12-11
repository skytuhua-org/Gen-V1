import { it } from 'vitest';
import { expect } from '@playwright/test';
import { bundledAssetPageFixture } from './fixtures/bundled-browser.ts';

const fixture = `import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FilesPinControl, FilesPreviewStrip } from './apps/web/src/files/pinned-preview-ui.tsx';
import { emptySlots, transitionSlots, PIN_LIMIT } from './apps/web/src/files/pinned-previews.ts';
import './apps/web/src/files/files.css';

const entry = (path) => ({ name: path.split('/').pop(), path, kind: 'file' });
const initial = () => {
  let state = emptySlots();
  for (const path of ['src/a.ts', 'lib/b.ts']) {
    state = transitionSlots(state, { kind: 'open', entry: entry(path) }).state;
    state = transitionSlots(state, { kind: 'pin', entry: entry(path) }).state;
  }
  return transitionSlots(state, { kind: 'open', entry: entry('scratch.ts') }).state;
};

function Fixture() {
  const [slots, setSlots] = useState(initial);
  const emptyFocusRef = useRef(null);
  window.actions ??= [];
  const record = (action, path) => { window.actions.push(action + ':' + path); };
  const act = (action, entry) => {
    record(action, entry.path);
    const result = transitionSlots(slots, { kind: action, entry, path: entry.path });
    setSlots(result.state);
    return result;
  };
  const previews = {
    slots,
    busy: false,
    failed: false,
    status: '3 open previews',
    capped: slots.pins.length >= PIN_LIMIT,
    capLimit: PIN_LIMIT,
    onActivate: entry => { act('open', entry); window.openPreviewCount = (window.openPreviewCount || 0) + 1; },
    onPinActive: entry => { act('pin', entry); },
    onUnpinActive: entry => { act('unpin', entry); },
    onClose: entry => act('close', entry).focus,
  };
  window.fillPins = () => setSlots(current => {
    let next = current;
    for (let index = next.pins.length; index < PIN_LIMIT; index += 1) {
      const item = entry('extra-' + index + '.ts');
      next = transitionSlots(next, { kind: 'open', entry: item }).state;
      next = transitionSlots(next, { kind: 'pin', entry: item }).state;
    }
    return transitionSlots(next, { kind: 'open', entry: entry('scratch.ts') }).state;
  });
  const active = slots.pins.find(item => item.path === slots.activePath) ||
    (slots.transient?.path === slots.activePath ? slots.transient : slots.pins[0]);
  return <>
    <FilesPreviewStrip projectPreviews={previews} openPreview={() => { window.stripOpenPreview = true; }} emptyFocusRef={emptyFocusRef} />
    {active && <FilesPinControl selected={active} projectPreviews={previews} />}
    {!active && <div ref={emptyFocusRef} tabIndex={-1}>Empty preview</div>}
    <output>{window.actions.join(',')}</output>
  </>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
`;

const openFixture = bundledAssetPageFixture(fixture, {launch: process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? {executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE} : {}});

it('renders pinned and transient slots, activation, pin control and cap evidence', async () => {
  const page = await openFixture();
  const strip = page.getByRole('toolbar', { name: 'Open project file previews' });
  await expect(strip).toBeVisible();
  await expect(strip.getByRole('button', { name: 'Open src/a.ts, pinned' })).toBeVisible();
  await expect(strip.getByRole('button', { name: 'Open lib/b.ts, pinned' })).toBeVisible();
  await expect(strip.getByRole('button', { name: 'Open scratch.ts, preview' })).toHaveAttribute('aria-current', 'true');
  await expect(strip.getByRole('status')).toHaveText('3 open previews');

  await strip.getByRole('button', { name: 'Open lib/b.ts, pinned' }).click();
  expect(await page.evaluate(() => (window as unknown as {actions:string[]}).actions)).toEqual(['open:lib/b.ts']);
  expect(await page.evaluate(() => (window as unknown as {stripOpenPreview?:boolean}).stripOpenPreview)).toBe(true);

  await page.close();

  const cappedPage = await openFixture();
  const pin = cappedPage.getByRole('button', { name: 'Pin scratch.ts' });
  await expect(pin).toHaveText(/^Pin$/);
  await expect(cappedPage.locator('.files-pin-count')).toHaveText('2/6 pinned');
  await cappedPage.evaluate(() => (window as unknown as {fillPins():void}).fillPins());
  await expect(cappedPage.locator('.files-pin-count')).toHaveText('6/6 pinned');
  await expect(pin).toHaveAttribute('aria-disabled', 'true');
  await expect(pin).toHaveAttribute('aria-describedby', 'files-pin-cap');
  await expect(cappedPage.locator('#files-pin-cap')).toContainText('Six files are pinned');
});

it('keeps roving keyboard focus and close/delete focus custody intact', async () => {
  const page = await openFixture();
  const first = page.getByRole('button', { name: 'Open src/a.ts, pinned' });
  const second = page.getByRole('button', { name: 'Open lib/b.ts, pinned' });
  const transient = page.getByRole('button', { name: 'Open scratch.ts, preview' });
  await first.focus();
  await page.keyboard.press('ArrowRight');
  await expect(second).toBeFocused();
  await page.keyboard.press('End');
  await expect(transient).toBeFocused();
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(transient).toBeFocused();

  await page.keyboard.press('Delete');
  await expect(page.getByRole('button', { name: 'Open scratch.ts, preview' })).toHaveCount(0);
  await expect(second).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as {actions:string[]}).actions)).toEqual(['close:scratch.ts']);

  await page.keyboard.press('Delete');
  await expect(first).toBeFocused();
  await page.keyboard.press('Delete');
  await expect(page.getByText('Empty preview')).toBeFocused();
  await expect(page.getByRole('toolbar', { name: 'Open project file previews' })).toHaveCount(0);
});
