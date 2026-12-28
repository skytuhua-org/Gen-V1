import { it } from 'vitest';
import { expect as browserExpect } from '@playwright/test';
import { bundledAssetPageFixture } from './fixtures/bundled-browser.ts';

// Issue #1948: an open ActionMenu must not survive focus leaving it — Tab and
// Shift+Tab close the popup and focus continues in the natural tab order.
const entry = `import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { ActionMenu } from './packages/ui-shell/ActionMenu';
function App() {
  const [open, setOpen] = useState(false);
  const items = [
    { id: 'alpha', label: 'Alpha', onSelect: () => { document.getElementById('picked')!.textContent = 'alpha'; } },
    { id: 'beta', label: 'Beta', onSelect: () => { document.getElementById('picked')!.textContent = 'beta'; } },
  ];
  return <>
    <button id="before">Before</button>
    <ActionMenu label="Add surface" open={open} onOpenChange={setOpen} items={items} />
    <button id="after">After</button>
    <div id="picked"></div>
  </>;
}
createRoot(document.getElementById('root')!).render(<App />);
`;
const openStyled = bundledAssetPageFixture(entry, {launch: process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? {executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE} : {}});

async function mount() {
  const page = await openStyled();
  const trigger = page.getByRole('button', { name: 'Add surface' });
  await trigger.click();
  await page.getByRole('menu').waitFor();
  return { page, trigger };
}

it('closes the open menu on Tab and focus continues to the next control', async () => {
  const { page, trigger } = await mount();
  await browserExpect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await browserExpect(trigger).toHaveAttribute('aria-expanded', 'false');
  await browserExpect(page.getByRole('menu')).toHaveCount(0);
  await browserExpect(page.locator('#after')).toBeFocused();
  await page.close();
});

it('closes the open menu on Shift+Tab and focus moves to the previous control', async () => {
  const { page, trigger } = await mount();
  await page.keyboard.press('Shift+Tab');
  await browserExpect(trigger).toHaveAttribute('aria-expanded', 'false');
  await browserExpect(page.getByRole('menu')).toHaveCount(0);
  await browserExpect(page.locator('#before')).toBeFocused();
  await page.close();
});

it('keeps arrow navigation, Escape dismissal and Enter selection working', async () => {
  const { page, trigger } = await mount();
  const alpha = page.getByRole('menuitem', { name: 'Alpha' });
  await browserExpect(alpha).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await browserExpect(page.getByRole('menuitem', { name: 'Beta' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await browserExpect(alpha).toBeFocused();
  await page.keyboard.press('Escape');
  await browserExpect(page.getByRole('menu')).toHaveCount(0);
  await trigger.click();
  await page.getByRole('menu').waitFor();
  await page.keyboard.press('Enter');
  await browserExpect(page.locator('#picked')).toHaveText('alpha');
  await browserExpect(trigger).toHaveAttribute('aria-expanded', 'false');
  await page.close();
});

const openShared = bundledAssetPageFixture(`import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { ActionMenu } from './packages/ui-shell/ActionMenu';
function App() {
  const [open, setOpen] = useState(false), trigger = useRef(null);
  return <ActionMenu label="File actions" anchorRef={trigger} open={open} onOpenChange={setOpen} items={[{ id: 'a', label: 'Alpha', onSelect: () => { document.title = trigger.current?.tagName; } }]} />;
}
createRoot(document.getElementById('root')!).render(<App />);
`, {launch: process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? {executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE} : {}});

it('opens at its own trigger when that trigger is shared through anchorRef', async () => {
  const page = await openShared();
  await page.getByRole('button', { name: 'File actions' }).click();
  await page.getByRole('menuitem', { name: 'Alpha' }).click();
  await browserExpect(page).toHaveTitle('BUTTON');
  await browserExpect(page.getByRole('button', { name: 'File actions' })).toBeFocused();
  await page.close();
});
