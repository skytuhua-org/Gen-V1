import path from 'path';

declare global { interface Window { setTab?: (id: string) => void; setThread?: (id: string) => void } }
import {beforeAll, describe, expect, it} from 'vitest';
import {type Page} from '@playwright/test';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';

const fixture = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {WorkspaceProvider} from './apps/web/src/workspace-context';
import {WorkspacePanel} from './apps/web/src/WorkspacePanel';
import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';

const layout = {sidebarCollapsed:false,sidebarWidth:248,rightPanelOpen:true,rightPanelWidth:280,activeTab:'artifact',openTabs:['artifact'],activeArtifactId:null,folded:{}};
function Fixture(){
  const [openTabs,setOpenTabs]=useState(['diff','files','terminal','pull-request','plan','notes','artifact']);
  const [activeTab,setActiveTab]=useState('diff');
  window.setTab=(id)=>setActiveTab(id);
  const [threadId,setThread]=useState('chat');window.setThread=setThread;
  const value={activeArtifactId:null,requestOpenArtifact:()=>{},closeArtifact:()=>{},rightPanelOpen:true,activeTab,setActiveTab,openTabs,openTab:(t)=>setOpenTabs(o=>o.includes(t)?o:[...o,t]),closeTab:(t)=>{const remaining=openTabs.filter(x=>x!==t);setOpenTabs(remaining);setActiveTab(a=>a===t?(remaining[remaining.length-1]??'artifact'):a);}};
  return <div style={{width:280,overflow:'hidden'}}><WorkspaceProvider value={value}><WorkspacePanel threadId={threadId} snapshot={{artifacts:[{id:'old',threadId:'chat',title:'Old view',lifecycle:'archived',updatedAt:''}],threads:[],counts:{}} as never} preferences={DEFAULT_PREFERENCES} layout={layout} setWidth={()=>{}}/></WorkspaceProvider></div>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;

describe('Workspace tab strip (#1741)', () => {
  const browserFixture = bundledBrowserFixture(fixture, {closeTimeout: 45_000, plugins: [{name: 'stub-surface', setup(api) { api.onResolve({filter: /WorkspaceSurfaceBody$/}, () => ({path: path.resolve('tests/workspace-tabstrip-surface-stub.tsx')})); }}]});
  let page: Page;
  beforeAll(async () => {
    page = await browserFixture.open({cleanup: false, newPage: {viewport: {width: 400, height: 800}}, html: '<style>:root{--right-panel-width:280px}.workspace-right-header{display:flex;overflow:hidden}.workspace-tab-item{display:flex;flex:0 0 auto}.workspace-right-header [role=tablist]{display:flex;overflow-x:auto;scrollbar-width:none}.workspace-right-header [role=tab]{white-space:nowrap;flex:0 0 auto}</style><div id="root"></div>', beforeScript: page => page.addScriptTag({content: 'if(!crypto.randomUUID)crypto.randomUUID=()=>"00000000-0000-4000-8000-000000000000";'})});
    await page.locator('role=tab').first().waitFor();
  });
  const strip = () => page.locator('[role=tablist]');
  const active = () => page.locator('[role=tab][aria-selected="true"]');

  it('hides the artifact tab in a chat that has nothing to show there, and brings it back', async () => {
    const names = () => page.locator('[role=tab]').allInnerTexts();
    await page.evaluate(() => window.setTab!('artifact'));
    await expect.poll(async () => active().innerText()).toBe('Archived');
    await page.evaluate(() => window.setThread!('other'));
    await expect.poll(async () => active().innerText()).toBe('Notes');
    expect(await names()).not.toContain('Archived');
    await page.evaluate(() => window.setThread!('chat'));
    await expect.poll(async () => active().innerText()).toBe('Archived');
    await page.evaluate(() => window.setTab!('diff'));
  });

  it('scrolls an activated offscreen tab into view', async () => {
    const smoothScrollTimeout = {timeout: 5000};
    expect(await strip().evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    const before = await strip().evaluate(el => el.scrollLeft);
    await page.evaluate(() => window.setTab!('notes'));
    await expect.poll(async () => {
      const tab = page.locator('#workspace-tab-notes');
      const tr = await tab.evaluate(el => el.getBoundingClientRect());
      const sr = await strip().evaluate(el => el.getBoundingClientRect());
      return tr.right <= sr.right + 1;
    },smoothScrollTimeout).toBe(true);
    await expect.poll(async () => {
      const close = page.getByRole('button', {name: 'Close Notes tab', exact: true});
      const tr = await close.evaluate(el => el.getBoundingClientRect());
      const sr = await strip().evaluate(el => el.getBoundingClientRect());
      return tr.right <= sr.right + 1;
    },smoothScrollTimeout).toBe(true);
    expect(await strip().evaluate(el => el.scrollLeft)).toBeGreaterThan(before);
  });

  it('does not scroll when the active tab is already fully visible', async () => {
    await page.evaluate(() => window.setTab!('diff'));
    await expect.poll(async () => strip().evaluate(el => el.scrollLeft)).toBe(0);
    await page.evaluate(() => window.setTab!('files'));
    await page.waitForTimeout(200);
    expect(await strip().evaluate(el => el.scrollLeft)).toBe(0);
  });

  it('keeps manual strip scrolling while the active tab is unchanged', async () => {
    await page.evaluate(() => window.setTab!('diff'));
    await expect.poll(async () => strip().evaluate(el => el.scrollLeft)).toBe(0);
    await strip().evaluate(el => { el.scrollLeft = el.scrollWidth; el.dispatchEvent(new Event('scroll')); });
    const manual = await strip().evaluate(el => el.scrollLeft);
    expect(manual).toBeGreaterThan(0);
    await page.waitForTimeout(350);
    expect(await strip().evaluate(el => el.scrollLeft)).toBe(manual);
    expect(await active().getAttribute('id')).toBe('workspace-tab-diff');
  });

  it('arrow keys move focus+selection with wrap-around; Tab exits the strip', async () => {
    await page.evaluate(() => window.setTab!('diff'));
    await page.locator('#workspace-tab-diff').focus();
    const activeId = async () => active().getAttribute('id');
    await page.keyboard.press('ArrowRight');
    await expect.poll(activeId).toBe('workspace-tab-files');
    await expect.poll(async () => page.evaluate(() => document.activeElement?.id)).toBe('workspace-tab-files');
    await page.keyboard.press('End');
    await expect.poll(activeId).toBe('workspace-tab-artifact');
    await page.keyboard.press('ArrowRight');
    await expect.poll(activeId).toBe('workspace-tab-diff');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(activeId).toBe('workspace-tab-artifact');
    await page.keyboard.press('Home');
    await expect.poll(activeId).toBe('workspace-tab-diff');
    // Roving tabindex: only the selected tab is tabbable.
    expect(await page.locator('[role=tab][tabindex="0"]').count()).toBe(1);
    expect(await page.locator('[role=tab][tabindex="-1"]').count()).toBe(6);
  });

  it('reveals the replacement active tab after manual scrolling and close handoff', async () => {
    const itemVisible = async (id: string) => {
      const tr = await page.locator(`#workspace-tab-${id}`).evaluate(el => el.closest('.workspace-tab-item')!.getBoundingClientRect());
      const sr = await strip().evaluate(el => el.getBoundingClientRect());
      return tr.left >= sr.left - 1 && tr.right <= sr.right + 1;
    };
    await page.evaluate(() => window.setTab!('diff'));
    await expect.poll(async () => strip().evaluate(el => el.scrollLeft)).toBe(0);
    await strip().evaluate(el => { el.scrollLeft = el.scrollWidth; el.dispatchEvent(new Event('scroll')); });
    expect(await strip().evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    await page.evaluate(() => window.setTab!('artifact'));
    await expect.poll(() => itemVisible('artifact'), {timeout: 5000}).toBe(true);
    await page.getByRole('button', {name: 'Close Archived tab', exact: true}).click();
    await expect.poll(async () => active().getAttribute('id')).toBe('workspace-tab-notes');
    await expect.poll(() => itemVisible('notes'), {timeout: 5000}).toBe(true);
  });
});
