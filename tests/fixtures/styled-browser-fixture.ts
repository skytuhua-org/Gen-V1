import { build } from 'esbuild';
import { chromium, type Browser, type Page } from '@playwright/test';
import { resolve } from 'node:path';

export type StyledBrowserFixture = { browser: Browser; css: string; javascript: string };

export async function createStyledBrowserFixture(entry: string): Promise<StyledBrowserFixture> {
  const bundle = await build({ stdin: { contents: entry, resolveDir: resolve('.'), loader: 'tsx' }, bundle: true, write: false, outfile: 'fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic', jsxImportSource: 'react', define: { 'process.env.NODE_ENV': '"production"' } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
  const browser = await chromium.launch({ headless: true, ...(process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? { executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE } : {}) });
  return { browser, css, javascript };
}

export async function mountStyledFixture(browser: Browser, fixture: { css: string; javascript: string }, viewport?: { width: number; height: number }): Promise<Page> {
  const page = viewport ? await browser.newPage({ viewport }) : await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addStyleTag({ content: fixture.css });
  await page.addScriptTag({ content: fixture.javascript });
  return page;
}
