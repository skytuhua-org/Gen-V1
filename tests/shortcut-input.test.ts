import {describe, it} from 'vitest';
import {expect} from '@playwright/test';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {ShortcutInput} from './apps/web/src/settings-controls';
import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';

const bindings = {...DEFAULT_PREFERENCES.keybindings, search: 'F2'};
window.saves = [];
createRoot(document.getElementById('root')!).render(
  <ShortcutInput action="threadNextUnread" label="Next unread thread" value={bindings.threadNextUnread} bindings={bindings} busy={false} save={async changes => { window.saves.push(changes); return true; }}/>
);
`;

describe('ShortcutInput', () => {
  const browserFixture = bundledBrowserFixture(fixture);
  it('asks for a modifier before it offers to take a shortcut that is in use', async () => {
    const page = await browserFixture.open();
    await page.getByRole('textbox', {name: 'Next unread thread shortcut'}).focus();
    await page.keyboard.press('F2');
    await expect(page.getByRole('alert')).toHaveText('Add Ctrl, Alt or Meta.');
    await expect(page.getByRole('button', {name: 'Use anyway'})).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as {saves: unknown[]}).saves)).toEqual([]);
  });
});
