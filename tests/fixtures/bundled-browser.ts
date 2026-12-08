import {afterAll, beforeAll, onTestFinished} from 'vitest';
import {build, type Plugin} from 'esbuild';
import {chromium, type Browser, type Page} from '@playwright/test';

type LaunchOptions = NonNullable<Parameters<typeof chromium.launch>[0]>;
type NewPageOptions = NonNullable<Parameters<Browser['newPage']>[0]>;
export type BundledBrowserOptions = {plugins?: Plugin[]; launch?: LaunchOptions};
export type BundledPageOptions = {newPage?: NewPageOptions; html?: string; beforeScript?: (page: Page) => unknown | Promise<unknown>};
type BundledFixturePageOptions = BundledPageOptions & {cleanup?: boolean};

export async function createBundledBrowser(fixture: string, options: BundledBrowserOptions = {}): Promise<{ browser: Browser; script: string }> {
  const script = (await build({stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'}, loader: {'.css': 'empty'}, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', define: {'process.env.NODE_ENV': '"production"'}, ...(options.plugins ? {plugins: options.plugins} : {})})).outputFiles[0]!.text;
  const browser = await chromium.launch({headless: true, ...(process.platform === 'win32' && !options.launch?.executablePath ? {channel: 'msedge'} : {}), ...options.launch});
  return {browser, script};
}

function useBrowserLifecycle(start: () => unknown | Promise<unknown>, stop: () => unknown | Promise<unknown>, timeout = 30_000, closeTimeout?: number) {
  beforeAll(start, timeout);
  afterAll(stop, closeTimeout);
}

export function closePageAfterTest(page: Page): void {
  onTestFinished(async () => { if (!page.isClosed()) await page.close(); });
}

export async function newTestPage(browser: Browser, options?: NewPageOptions): Promise<Page> {
  const page = await browser.newPage(options);
  closePageAfterTest(page);
  return page;
}

export type BundledBrowserFixtureOptions = BundledBrowserOptions & {timeout?: number; closeTimeout?: number};
export type BundledBrowserFixture = {browser: Browser; script: string; open: (options?: BundledFixturePageOptions) => Promise<Page>};

export function bundledBrowserFixture(fixture: string, options: BundledBrowserFixtureOptions = {}): BundledBrowserFixture {
  const bundled = {open: async (pageOptions: BundledFixturePageOptions = {}) => {
    const {cleanup = true, ...openOptions} = pageOptions;
    const page = await openBundledPage(bundled.browser, bundled.script, openOptions);
    if (cleanup) closePageAfterTest(page);
    return page;
  }} as BundledBrowserFixture;
  useBrowserLifecycle(async () => { Object.assign(bundled, await createBundledBrowser(fixture, options)); }, async () => { await bundled.browser?.close(); }, options.timeout, options.closeTimeout);
  return bundled;
}

export type BundledAssetBrowserOptions = {launch?: LaunchOptions};

export async function createBundledAssetBrowser(fixture: string, options: BundledAssetBrowserOptions = {}): Promise<{browser: Browser; javascript: string; css: string}> {
  const bundle = await build({stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'}, bundle: true, write: false, outfile: 'fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic', jsxImportSource: 'react', define: {'process.env.NODE_ENV': '"production"'}});
  const javascript = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
  const browser = await chromium.launch({headless: true, ...options.launch});
  return {browser, javascript, css};
}

export function bundledAssetPageFixture(fixture: string, options: BundledAssetBrowserOptions = {}) {
  let browser: Browser, javascript: string, css: string;
  useBrowserLifecycle(async () => { ({browser, javascript, css} = await createBundledAssetBrowser(fixture, options)); }, async () => { await browser?.close(); });
  return (pageOptions: BundledPageOptions = {}) => openBundledPage(browser, javascript, {...pageOptions, beforeScript: async page => { await page.addStyleTag({content: css}); await pageOptions.beforeScript?.(page); }});
}

export async function openBundledPage(browser: Browser, script: string, options: BundledPageOptions = {}): Promise<Page> {
  const page = await browser.newPage(options.newPage);
  await page.setContent(options.html ?? '<div id="root"></div>');
  await options.beforeScript?.(page);
  await page.addScriptTag({content: script});
  return page;
}
