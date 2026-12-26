import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser, type Page } from '@playwright/test';

const fixture = `
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ResizeHandle } from './apps/web/src/WorkspacePanel';
import './apps/web/src/styles.css';
function Fixture() {
  const [width, setWidth] = useState(300);
  return <main style={{ padding: 24 }}>
    <output data-width>{width}</output>
    <div style={{ display: 'flex', height: 200, border: '1px solid #888' }}>
      <div style={{ width, flex: '0 0 auto', background: '#eee' }}>left</div>
      <ResizeHandle label="Resize test panel" value={width} minimum={200} maximum={500} side="left" change={setWidth} />
      <div style={{ flex: 1 }}>right</div>
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
`;

const width = (page: Page) => page.locator('[data-width]').evaluate(node => Number(node.textContent));
const movePointer = (page: Page, pointerId: number, clientX: number) => page.evaluate(({ pointerId, clientX }) => {
  window.dispatchEvent(new PointerEvent('pointermove', { pointerId, clientX, clientY: 100, bubbles: true }));
}, { pointerId, clientX });

let browser: Browser, server: Server, base: string;
describe('gesture cleanup', () => {
  beforeAll(async () => {
    const script = (await build({ stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'tsx' }, loader: { '.css': 'empty' }, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })).outputFiles[0]!.text;
    const cssFiles = ['packages/ui-shell/tokens.css', 'apps/web/src/styles.css', 'apps/web/src/shell.css'];
    const css = (await Promise.all(cssFiles.map(file => readFile(file, 'utf8')))).join('\n');
    server = createServer((_request, response) => { response.setHeader('content-type', 'text/html; charset=utf-8'); response.end(`<style>${css}</style><div id="root"></div><script>${script}</script>`); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    browser = await chromium.launch({ headless: true, ...(process.platform === 'win32' ? { channel: 'msedge' } : {}) });
  }, 120_000);
  afterAll(async () => { await browser?.close(); server?.close(); });

  async function openPage() {
    const page = await browser.newPage();
    await page.route('**/api/**', route => route.fulfill({ status: 404 }));
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.goto(base);
    await page.locator('[data-width]').waitFor();
    return page;
  }
  async function handleCenter(page: Page) {
    const box = (await page.getByRole('separator', { name: 'Resize test panel' }).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  it('AUD-01: a right-button press never starts a resize', async () => {
    const page = await openPage();
    const center = await handleCenter(page);
    await page.mouse.move(center.x, center.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(center.x + 60, center.y, { steps: 3 });
    expect(await width(page), 'right-button drag must not resize').toBe(300);
    expect(await page.evaluate(() => document.documentElement.classList.contains('resizing-panel'))).toBe(false);
    await page.mouse.up({ button: 'right' });
    await page.close();
  });

  it('AUD-01: a foreign pointer cannot drive an active resize', async () => {
    const page = await openPage();
    const center = await handleCenter(page);
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await movePointer(page, 2, center.x + 80);
    expect(await width(page), 'a second pointer must be ignored').toBe(300);
    await page.mouse.move(center.x + 40, center.y);
    expect(await width(page), 'the owning pointer still resizes').toBe(340);
    await page.mouse.up();
    await page.close();
  });

  it('a foreign pointer cannot end or replace an active resize', async () => {
    const page = await openPage();
    const center = await handleCenter(page), handle = page.getByRole('separator', { name: 'Resize test panel' });
    await page.mouse.move(center.x, center.y); await page.mouse.down();
    await handle.dispatchEvent('pointerdown', { pointerId: 77, button: 0, bubbles: true });
    await handle.dispatchEvent('lostpointercapture', { pointerId: 77, bubbles: true });
    await page.evaluate(() => { window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 77 })); window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 77 })); });
    expect(await page.evaluate(() => document.documentElement.classList.contains('resizing-panel'))).toBe(true);
    await page.mouse.move(center.x + 40, center.y); expect(await width(page)).toBe(340);
    await page.mouse.up(); expect(await page.evaluate(() => document.documentElement.classList.contains('resizing-panel'))).toBe(false);
    await page.close();
  });

  it('AUD-01: window blur ends the resize and clears the root class', async () => {
    const page = await openPage();
    const center = await handleCenter(page);
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    expect(await page.evaluate(() => document.documentElement.classList.contains('resizing-panel')), 'blur clears the resizing class').toBe(false);
    await movePointer(page, 1, center.x + 80);
    expect(await width(page), 'no resize after blur').toBe(300);
    await page.mouse.up();
    await page.close();
  });
});
