import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {createBundledBrowser, openBundledPage} from './fixtures/bundled-browser.ts';
import type {Browser} from '@playwright/test';

const fixture = `
import React, {useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {useTableOverflow} from './apps/web/src/use-table-overflow';

function Fixture() {
  const ref = useRef<HTMLDivElement>(null);
  const overflowing = useTableOverflow(ref);
  const [wide, setWide] = useState(false);
  window.setWide = setWide;
  return <div ref={ref} data-overflowing={String(overflowing)} style={{width: '120px', height: '80px', overflow: 'auto'}}>
    {wide && <table style={{width: '400px'}}><tbody><tr><td>column</td></tr></tbody></table>}
  </div>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
`;

describe('useTableOverflow', () => {
  let browser: Browser, script: string;
  beforeAll(async () => { ({ browser, script } = await createBundledBrowser(fixture)); });
  // Playwright's closeOrKill window is 30 seconds; allow owned cleanup to finish.
  afterAll(async () => { await browser?.close(); }, 45000);
  const open = () => openBundledPage(browser, script);

  it('detects overflow when a wide table mounts after the container', async () => {
    const page = await open();
    const container = page.locator('[data-overflowing]');
    await expect.poll(() => container.getAttribute('data-overflowing')).toBe('false');
    // A table mounted after the effect never resized the observed container,
    // so the hook must re-attach to the late-arriving table.
    await page.evaluate('window.setWide(true)');
    await expect.poll(() => container.getAttribute('data-overflowing')).toBe('true');
    await page.evaluate('window.setWide(false)');
    await expect.poll(() => container.getAttribute('data-overflowing')).toBe('false');
    await page.close();
  });
});
