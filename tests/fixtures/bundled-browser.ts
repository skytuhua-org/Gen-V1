import {afterAll, beforeAll} from 'vitest';
import {build, type Plugin} from 'esbuild';
import {chromium, type Browser, type Page} from '@playwright/test';

type LaunchOptions = NonNullable<Parameters<typeof chromium.launch>[0]>;
type NewPageOptions = NonNullable<Parameters<Browser['newPage']>[0]>;
export type BundledBrowserOptions = {plugins?: Plugin[]; launch?: LaunchOptions};
export type BundledPageOptions = {newPage?: NewPageOptions; html?: string; beforeScript?: (page: Page) => unknown | Promise<unknown>};

export async function createBundledBrowser(fixture: string, options: BundledBrowserOptions = {}): Promise<{ browser: Browser; script: string }> {
  const script = (await build({stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'}, loader: {'.css': 'empty'}, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', define: {'process.env.NODE_ENV': '"production"'}, ...(options.plugins ? {plugins: options.plugins} : {})})).outputFiles[0]!.text;
  const browser = await chromium.launch({headless: true, ...(process.platform === 'win32' && !options.launch?.executablePath ? {channel: 'msedge'} : {}), ...options.launch});
  return {browser, script};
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
  beforeAll(async () => { ({browser, javascript, css} = await createBundledAssetBrowser(fixture, options)); }, 30_000);
  afterAll(async () => { await browser?.close(); });
  return (pageOptions: BundledPageOptions = {}) => openBundledPage(browser, javascript, {...pageOptions, beforeScript: async page => { await page.addStyleTag({content: css}); await pageOptions.beforeScript?.(page); }});
}

export async function openBundledPage(browser: Browser, script: string, options: BundledPageOptions = {}): Promise<Page> {
  const page = await browser.newPage(options.newPage);
  await page.setContent(options.html ?? '<div id="root"></div>');
  await options.beforeScript?.(page);
  await page.addScriptTag({content: script});
  return page;
}
