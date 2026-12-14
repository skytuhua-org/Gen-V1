import {describe, expect, it} from 'vitest';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';

const fixture=`import React from 'react';import {createRoot} from 'react-dom/client';import {ComposerToolbar} from './apps/web/src/ComposerToolbar';
function Harness(){return <div>
 <ComposerToolbar models={[]} modelId="" onModelChange={()=>{}} thinkingLevel="" onThinkingChange={()=>{}} projectLabel="Gen-V1" onProject={()=>{}} disabled={false} working={false}/>
 <ComposerToolbar models={[]} modelId="" onModelChange={()=>{}} thinkingLevel="" onThinkingChange={()=>{}} onProject={()=>{}} disabled={false} working={false}/>
</div>}
createRoot(document.getElementById('root')).render(<Harness/>);`;

describe('composer project control label-in-name (#1301 UI-002)',()=>{
 const fixturePage=bundledBrowserFixture(fixture);
 it('accessible name contains the visible project label when a project is selected',async()=>{
  const page=await fixturePage.open();
  const button=page.locator('.composer-project').first();
  await expect.poll(()=>button.count()).toBe(1);
  const name=await button.getAttribute('aria-label');
  const visible=await button.locator('span').textContent();
  expect(visible).toBe('Gen-V1');
  expect(name).toContain('Gen-V1');
  expect(name).toContain('Select project');
 });
 it('falls back to the plain name when no project is selected',async()=>{
  const page=await fixturePage.open();
  const button=page.locator('.composer-project').nth(1);
  await expect.poll(()=>button.count()).toBe(1);
  expect(await button.getAttribute('aria-label')).toBe('Select project');
 });
});
