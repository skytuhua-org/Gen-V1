import {expect,it} from 'vitest';
import {useBundledBrowserServer} from './fixtures/bundled-browser-server.ts';

// Harness: render ComposerAttachments with a controllable resource list so the
// add/remove announcements and sr-only chip metadata can be asserted in a real DOM.
const browserFixture=useBundledBrowserServer(`
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import {ComposerAttachments} from './apps/web/src/ComposerAttachments';
    const grant=(id,label,writable=true)=>({id,threadId:'t1',path:'/tmp/'+label,label,kind:'file',writable,createdAt:'',identity:{dev:'0',ino:'0'}});
    function Host(){
      const [resources,setResources]=useState((window as any).__seedEmpty?[]:[grant('r1','first.pdf')]);
      (window as any).__setResources=setResources;(window as any).__grant=grant;
      return <ComposerAttachments resources={resources} onRemoveResource={async r=>setResources(list=>list.filter(x=>x.id!==r.id))}/>;
    }
    createRoot(document.getElementById('root')).render(<Host/>);
  `);

const status = (page: import('@playwright/test').Page) => page.locator('[role="status"]').first();

it('announces a single attachment add and stays silent on first mount', async () => {
  const page = await browserFixture.browser.newPage(); try {
    await page.goto(`${browserFixture.origin}/`);
    await expect.poll(async () => status(page).textContent()).toBe('');
    await page.evaluate(() => { (window as any).__setResources((list: unknown[]) => [...list, (window as any).__grant('r2', 'second.pdf')]); });
    await expect.poll(async () => status(page).textContent()).toBe('Attached second.pdf');
  } finally { await page.close(); }
});

it('announces multi-adds with the counted format', async () => {
  const page = await browserFixture.browser.newPage(); try {
    await page.goto(`${browserFixture.origin}/`);
    await expect.poll(async () => page.locator('.resource-chip').first().isVisible()).toBe(true);
    await page.evaluate(() => { (window as any).__setResources((list: unknown[]) => [...list, (window as any).__grant('r2', 'alpha.txt'), (window as any).__grant('r3', 'beta.txt')]); });
    await expect.poll(async () => status(page).textContent()).toBe('Attached 2 resources: alpha.txt, beta.txt');
  } finally { await page.close(); }
});

it('exposes path and permission as sr-only chip text matching the title copy', async () => {
  const page = await browserFixture.browser.newPage(); try {
    await page.goto(`${browserFixture.origin}/`);
    const chip = page.locator('.resource-chip').first();
    await expect.poll(async () => chip.locator('.sr-only').textContent()).toBe('/tmp/first.pdf · Approved writes allowed');
    await page.evaluate(() => { (window as any).__setResources((list: unknown[]) => [...list, (window as any).__grant('r9', 'locked.pdf', false)]); });
    const locked = page.locator('.resource-chip', {hasText: 'locked.pdf'}).first();
    await expect.poll(async () => locked.locator('.sr-only').textContent()).toBe('/tmp/locked.pdf · Read only: the agent can view this file but cannot change it');
  } finally { await page.close(); }
});

it('still announces removals after the change', async () => {
  const page = await browserFixture.browser.newPage(); try {
    await page.goto(`${browserFixture.origin}/`);
    await expect.poll(async () => page.locator('.resource-chip-remove').first().isVisible()).toBe(true);
    await page.locator('.resource-chip-remove').first().click();
    await expect.poll(async () => { const text = await status(page).textContent(); return text?.includes('Removed first.pdf') ?? false; }).toBe(true);
  } finally { await page.close(); }
});

it('keeps the live region mounted in an empty composer so the first attachment announces', async () => {
  const page = await browserFixture.browser.newPage(); try {
    await page.addInitScript(() => { (window as any).__seedEmpty = true; });
    await page.goto(`${browserFixture.origin}/`);
    await expect.poll(async () => page.locator('[role="status"]').first().count()).toBe(1);
    await expect.poll(async () => status(page).textContent()).toBe('');
    await page.evaluate(() => { (window as any).__setResources([ (window as any).__grant('r1', 'first.pdf') ]); });
    await expect.poll(async () => status(page).textContent()).toBe('Attached first.pdf');
  } finally { await page.close(); }
});
