import {build} from 'esbuild';
import {chromium, type Browser, type Page} from '@playwright/test';

export async function createBundledBrowser(fixture: string): Promise<{ browser: Browser; script: string }> {
  const script = (await build({stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'}, loader: {'.css': 'empty'}, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', define: {'process.env.NODE_ENV': '"production"'}})).outputFiles[0]!.text;
  const browser = await chromium.launch({headless: true, ...(process.platform === 'win32' ? {channel: 'msedge'} : {})});
  return {browser, script};
}

export async function openBundledPage(browser: Browser, script: string): Promise<Page> {
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({content: script});
  return page;
}
