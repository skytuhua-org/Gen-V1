import {describe, expect, it} from 'vitest';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';

const fixture=`import React from 'react';import {createRoot} from 'react-dom/client';import {TerminalExcerpt} from './apps/web/src/TerminalExcerpt';
const base={version:1,id:'33333333-3333-4333-8333-333333333333',terminalId:'a1b2c3d4-0000-4000-8000-000000000000',projectId:'project',threadId:'thread',capturedAt:new Date().toISOString(),originalText:'output',text:'output',truncated:false,originalBytes:6};
const named={...base,id:'11111111-1111-4111-8111-111111111111',terminalName:'Build server'};
const unnamed={...base,id:'22222222-2222-4222-8222-222222222222'};
const noop=async()=>{};
window.addEventListener('error',e=>{window.dbgError=String(e.error&&e.error.stack||e.message).slice(0,500)});
window.addEventListener('unhandledrejection',e=>{window.dbgRejection=String(e.reason&&e.reason.stack||e.reason).slice(0,500)});
function Harness(){return <div><TerminalExcerpt excerpt={named} onEdit={noop} onRemove={noop}/><TerminalExcerpt excerpt={unnamed} onEdit={noop} onRemove={noop}/></div>}
createRoot(document.getElementById('root')).render(<Harness/>);`;

describe('terminal excerpt chip naming (#1301 UI-004)',()=>{
 const fixturePage=bundledBrowserFixture(fixture);
 it('shows the terminal display name when the capture carries one',async()=>{
  const page=await fixturePage.open();
  await expect.poll(()=>page.locator('.terminal-excerpt-chip').count()).toBe(2);
  const text=await page.locator('.terminal-excerpt-chip').first().textContent();
  expect(text).toContain('Build server');
  expect(text).not.toContain('a1b2c3d4-0000-4000-8000-000000000000');
 });
 it('falls back to the terminal id only for legacy captures without a name',async()=>{
  const page=await fixturePage.open();
  await expect.poll(()=>page.locator('.terminal-excerpt-chip').count()).toBe(2);
  const text=await page.locator('.terminal-excerpt-chip').nth(1).textContent();
  expect(text).toContain('a1b2c3d4-0000-4000-8000-000000000000');
 });
});
