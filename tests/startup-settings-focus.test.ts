import {describe, it} from 'vitest';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';
import {expect} from '@playwright/test';

// Issue #4558: the "Start hidden in tray" sub-row unmounts when the master
// switch state flips effective off (here: the OS asynchronously rejects the
// enable, so the bridge answers openAtLogin:false). Focus inside the sub-row
// must be restored to the surviving master switch, not collapse to body.
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {StartupSettings} from './apps/web/src/StartupSettings';
import {DesktopProvider} from './apps/web/src/desktop-context';

const state = {available: true, openAtLogin: true, enabledByWindows: true, startHidden: false};
const bridge = {
  loginItem: async () => ({...state}),
  setLoginItem: async (next) => {
    if (!next.openAtLogin) Object.assign(state, next);
    else if (next.openAtLogin !== state.openAtLogin) Object.assign(state, next);
    else state.startHidden = next.startHidden;
    // Simulate Windows asynchronously rejecting the enable: asking for the
    // hidden sub-toggle answers with openAtLogin flipped off.
    if (window.__rejectEnable) { state.openAtLogin = false; }
    return {...state};
  },
  openStartupApps: async () => {},
  onState: () => () => {},
  onClosing: () => () => {},
  onWindowsChanged: () => () => {},
  onContext: () => () => {},
  onCloseRequested: () => () => {},
  detach: async () => {},
  reattach: async () => {},
  ready: async () => {},
};
const context = {windowId: 'w1', surface: {kind: 'main'}, windows: [], nativeTitleBar: false};
createRoot(document.getElementById('root')!).render(
  <DesktopProvider bridge={bridge} context={context}><StartupSettings /></DesktopProvider>
);
`;

describe('StartupSettings focus restoration (#4558)', () => {
  const browserFixture = bundledBrowserFixture(fixture, {closeTimeout: 45_000});
  const open = browserFixture.open;

  it('restores focus to the master switch when the sub-row unmounts', async () => {
    const page = await open();
    const master = page.getByRole('switch', {name: 'Start at sign-in'});
    const hidden = page.getByRole('switch', {name: 'Start hidden in tray'});
    await expect(master).toBeVisible({timeout: 8000});
    await expect(hidden).toBeVisible();
    // Arrange the asynchronous rejection, then operate the hidden switch by keyboard.
    await page.evaluate(() => { (window as any).__rejectEnable = true; });
    await hidden.focus();
    await page.keyboard.press('Space');
    // The bridge answered openAtLogin:false, unmounting the sub-row while focus was inside it.
    await expect(hidden).toHaveCount(0);
    await expect(master).toBeFocused();
    // Negative control: focus must never collapse to the document body.
    const activeTag = await page.evaluate(() => document.activeElement?.tagName);
    expect(activeTag).toBe('BUTTON');
  });

  it('keeps focus on the master switch across a normal keyboard toggle-off', async () => {
    const page = await open();
    const master = page.getByRole('switch', {name: 'Start at sign-in'});
    await expect(master).toBeVisible({timeout: 8000});
    await master.focus();
    await page.keyboard.press('Space');
    await expect(page.getByRole('switch', {name: 'Start hidden in tray'})).toHaveCount(0);
    await expect(master).toBeFocused();
    await expect(master).toHaveAttribute('aria-checked', 'false');
  });

  it('renders the exact plan copy', async ({}) => {
    const page = await open();
    await expect(page.getByText('Open Gen V1 when you sign in to Windows so tasks and paired devices are ready.')).toBeVisible({timeout: 8000});
  });
});
