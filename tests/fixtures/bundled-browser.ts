import {build} from 'esbuild';
import {chromium, type Browser} from '@playwright/test';

export async function createBundledBrowser(fixture: string): Promise<{ browser: Browser; script: string }> {
  const script = (await build({stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'}, loader: {'.css': 'empty'}, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', define: {'process.env.NODE_ENV': '"production"'}})).outputFiles[0]!.text;
  const browser = await chromium.launch({headless: true, ...(process.platform === 'win32' ? {channel: 'msedge'} : {})});
  return {browser, script};
}
