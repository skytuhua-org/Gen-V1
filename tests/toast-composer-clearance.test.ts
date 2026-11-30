import { afterAll, beforeAll, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { resolve } from 'node:path';

// Issue #2329: the toast stack clears the registered docked composer by 12px,
// tracks its height live, and falls back to the bottom edge when the dock is
// absent, hidden or detached.
const entry = `import { createRoot } from 'react-dom/client';
import { useCallback, useState } from 'react';
import { Toaster, toast } from './packages/ui-shell/Toast';
function App() {
  const [dock, setDock] = useState<HTMLElement | null>(null);
  const [height, setHeight] = useState(120);
  const [layoutHeight, setLayoutHeight] = useState(500);
  const [hidden, setHidden] = useState(false);
  const [mounted, setMounted] = useState(true);
  const dockRef = useCallback((el: HTMLElement | null) => setDock(el), []);
  (window as unknown as { fixture: object }).fixture = {
    toast: () => toast('composer clearance probe'),
    grow: () => setHeight(240),
    shrinkLayout: () => setLayoutHeight(300),
    unmount: () => setMounted(false),
    hide: () => setHidden(true),
  };
  return <div data-testid="layout" style={{ position: 'fixed', left: 0, right: 0, top: 0, height: layoutHeight + 'px' }}>
    <Toaster dock={dock} />
    {mounted ? <div ref={dockRef} data-testid="dock" hidden={hidden} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: height + 'px', background: '#222' }} /> : null}
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
`;

let browser: Browser, javascript: string, css: string;
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: entry, resolveDir: resolve('.'), loader: 'tsx' }, bundle: true, write: false, outfile: 'fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic', jsxImportSource: 'react', define: { 'process.env.NODE_ENV': '"production"' } });
  javascript = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
  browser = await chromium.launch({ headless: true, ...(process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? { executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE } : {}) });
}, 30_000);
afterAll(async () => { await browser?.close(); });

async function mount(width = 960, height = 800): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent('<div id="root"></div>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: javascript });
  await page.locator('[data-testid="dock"]').waitFor();
  await page.evaluate(() => (window as unknown as { fixture: { toast: () => void } }).fixture.toast());
  await page.locator('.ui-toast').waitFor();
  await page.waitForTimeout(400);
  return page;
}
const fixture = (page: Page, action: string) => page.evaluate(act => (window as unknown as { fixture: Record<string, () => void> }).fixture[act](), action);
const boxes = async (page: Page) => {
  const measure = async (selector: string) => {
    const box = await page.locator(selector).boundingBox();
    return box ? { ...box, bottom: box.y + box.height } : null;
  };
  return { toast: await measure('.ui-toast'), dock: await measure('[data-testid="dock"]') };
};

for (const width of [1440, 768, 560, 360]) {
  it('keeps the toast above the composer at ' + width + 'px width', async () => {
    const page = await mount(width);
    const { toast, dock } = await boxes(page);
    if (!toast || !dock) throw new Error('missing geometry');
    browserExpect(toast.bottom).toBeLessThanOrEqual(dock.y - 11);
    await page.close();
  });
}

it('tracks the clearance as the composer grows', async () => {
  const page = await mount();
  const before = (await boxes(page)).toast!;
  await fixture(page, 'grow');
  await browserExpect.poll(async () => (await boxes(page)).toast!.bottom).toBeLessThan(before.bottom - 100);
  const { toast, dock } = await boxes(page);
  browserExpect(toast!.bottom).toBeLessThanOrEqual(dock!.y - 11);
  await page.close();
});

it('tracks the clearance when the composer moves with its layout', async () => {
  const page = await mount();
  const before = (await boxes(page)).toast!;
  await fixture(page, 'shrinkLayout');
  await browserExpect.poll(async () => (await boxes(page)).toast!.bottom).toBeLessThan(before.bottom - 100);
  const { toast, dock } = await boxes(page);
  browserExpect(toast!.bottom).toBeLessThanOrEqual(dock!.y - 11);
  await page.close();
});

it('falls back to the bottom edge when the composer unmounts', async () => {
  const page = await mount();
  await fixture(page, 'unmount');
  const probe = async () => page.evaluate(() => {
    const host = document.querySelector<HTMLElement>('.ui-toaster-host')!;
    const toast = document.querySelector('.ui-toast')?.getBoundingClientRect() ?? { y: 0, height: 0 };
    return { inline: host.style.paddingBottom, bottom: toast.y + toast.height, inner: window.innerHeight };
  });
  await browserExpect.poll(async () => (await probe()).inline).toBe('');
  await page.waitForTimeout(300);
  const state = await probe();
  browserExpect(state.bottom).toBeGreaterThan(state.inner - 60);
  await page.close();
});

it('treats a hidden composer as absent', async () => {
  const page = await mount();
  await fixture(page, 'hide');
  const probe = async () => page.evaluate(() => document.querySelector<HTMLElement>('.ui-toaster-host')!.style.paddingBottom);
  await browserExpect.poll(probe).toBe('');
  await page.close();
});
