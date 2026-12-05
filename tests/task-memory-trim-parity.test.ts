import {afterAll,beforeAll,expect,it} from 'vitest';
import {build} from 'esbuild';
import {chromium,type Browser} from '@playwright/test';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';

// Harness: render a saved note, emulate /api/bootstrap and /api/commands with
// server-side content normalization (trim) exactly as packages/core/task-memory.ts does.
let browser: Browser, server: Server, origin: string;
beforeAll(async () => {
  const bundle = await build({stdin: {resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {TaskMemory} from './apps/web/src/TaskMemory';
    const note={id:'n1',threadId:'t1',key:'decision',content:'remember this',revision:2,author:'user',updatedAt:new Date().toISOString()};
    const snapshot={memory:[note]};
    createRoot(document.getElementById('root')).render(<TaskMemory snapshot={snapshot} threadId="t1"/>);
  `}, bundle: true, write: false, platform: 'browser', format: 'iife', define: {'process.env.NODE_ENV': '"production"'}, loader: {'.css': 'empty'}});
  server = createServer((request, response) => {
    if (request.url === '/bundle.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(bundle.outputFiles[0]!.text); return; }
    if (request.url === '/api/bootstrap') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({csrfToken: 'test-csrf'})); return; }
    if (request.url === '/api/commands' && request.method === 'POST') {
      let body = ''; request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        const command = JSON.parse(body);
        let result: unknown = null;
        if (command.type === 'memory.save') {
          result = {id: 'n1', threadId: 't1', key: command.payload.key, content: String(command.payload.content).trim(), revision: (command.payload.baseRevision ?? 0) + 1, author: 'user', updatedAt: new Date().toISOString()};
        }
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({commandId: command.id, result, eventSeq: 1}));
      });
      return;
    }
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/bundle.js"></script>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({headless: true});
});
afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(resolve => server.close(() => resolve())); });

const saveButton = (page: import('@playwright/test').Page) => page.getByRole('button', {name: /^(save note|saved)$/i});
const editor = (page: import('@playwright/test').Page) => page.locator('.memory-note textarea');

it('keeps Save disabled for a whitespace-only diff against the trimmed server content', async () => {
  const page = await browser.newPage(); try {
    await page.goto(`${origin}/`);
    const area = editor(page);
    await expect.poll(async () => area.inputValue()).toBe('remember this');
    await area.fill('remember this   ');
    await expect.poll(async () => saveButton(page).first().isDisabled()).toBe(true);
  } finally { await page.close(); }
});

it('adopts the trimmed server content after save and does not re-arm Save for a no-op', async () => {
  const page = await browser.newPage(); try {
    await page.goto(`${origin}/`);
    const area = editor(page);
    await area.fill('remember this plus more   ');
    const save = page.getByRole('button', {name: 'Save note', exact: true});
    await expect.poll(async () => save.isEnabled()).toBe(true);
    await save.click();
    await expect.poll(async () => area.inputValue()).toBe('remember this plus more');
    await expect.poll(async () => page.locator('.memory-note footer button').last().isDisabled()).toBe(true);
  } finally { await page.close(); }
});
