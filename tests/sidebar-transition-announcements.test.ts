import {expect,it} from 'vitest';
import {useBundledBrowserServer} from './fixtures/bundled-browser-server.ts';

// #2201: user-triggered thread state transitions announce in the persistent
// polite status region, and only when the underlying write is accepted.
const browserFixture=useBundledBrowserServer(`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {ShellSidebar} from './apps/web/src/ShellSidebar';
  import {DesktopProvider} from './apps/web/src/desktop-context';
  import {WorkspaceProvider} from './apps/web/src/workspace-context';
  import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
  import {Toaster} from './packages/ui-shell/Toast';
  const context={windowId:'main',surface:{kind:'main'},windows:[],update:{state:'idle',message:'Up to date'}};
  const bridge={onState:()=>()=>{},onCloseRequested:()=>()=>{},update:async()=>context.update};
  const longTitle='A thread with a very long display title that exceeds sixty characters total';
  const initial=[
   {id:'alpha',title:'Alpha',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z',presentation:{order:1}},
   {id:'beta',title:'Beta',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:01:00Z',updatedAt:'2026-11-04T10:01:00Z',presentation:{order:2}},
   {id:'long',title:longTitle,projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:02:00Z',updatedAt:'2026-11-04T10:02:00Z',presentation:{order:3}},
  ];
  function Fixture(){
   const elementRef=useRef(null),searchRef=useRef(null),[search,setSearch]=useState(''),[rows,setRows]=useState(initial);
   const layout={sidebarCollapsed:false,sidebarWidth:248,rightPanelOpen:false,rightPanelWidth:520,activeTab:'artifact',openTabs:['artifact'],activeArtifactId:null,folded:{}};
   const matching=rows.filter(row=>row.title.toLowerCase().includes(search.trim().toLowerCase()));
   const presentation=async(item,patch)=>{
    if(item.id==='beta')return false;
    setRows(current=>current.map(row=>row.id===item.id?{...row,presentation:{...row.presentation,...patch}}:row));
    return true;
   };
   const detachThread=async(item)=>item.id!=='beta';
   return <DesktopProvider bridge={bridge} context={context}><WorkspaceProvider value={{activeArtifactId:null,requestOpenArtifact:()=>{},closeArtifact:()=>{},rightPanelOpen:false,activeTab:'artifact',setActiveTab:()=>{}}}><div className="app-shell" data-theme="dark"><Toaster/><ShellSidebar elementRef={elementRef} searchRef={searchRef} mobile={false} open layout={layout} preferences={{...DEFAULT_PREFERENCES,showWorkingSection:false,projectGrouping:false,projectOrder:'manual',panelAnimations:false}} matching={matching} selectedId="alpha" loaded creating={false} search={search} setSearch={setSearch} close={()=>{}} toggleCollapsed={()=>{}} setFolded={()=>{}} select={()=>{}} create={()=>{}} settings={()=>{}} presentation={presentation} detachThread={detachThread} rename={()=>{}} archive={()=>{}}/></div></WorkspaceProvider></DesktopProvider>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
 `);

const status=(page:import('@playwright/test').Page)=>page.locator('.sr-only[role="status"]');

it('announces an accepted pin in the persistent status region',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(`${browserFixture.origin}/`);
  await page.getByRole('button',{name:'Options for Alpha'}).click();
  await page.getByRole('menuitem',{name:'Pin thread'}).click();
  await expect.poll(()=>status(page).innerText()).toBe('"Alpha" pinned');
 }finally{await page.close();}
});

it('keeps search feedback live after a transition announcement',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(`${browserFixture.origin}/`);
  await page.getByRole('button',{name:'Options for Alpha'}).click();
  await page.getByRole('menuitem',{name:'Pin thread'}).click();
  await expect.poll(()=>status(page).innerText()).toBe('"Alpha" pinned');
  await page.getByLabel('Search threads').fill('Alpha');
  await expect.poll(()=>status(page).innerText()).toBe('1 matching thread');
 }finally{await page.close();}
});

it('stays silent when the write is rejected',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(`${browserFixture.origin}/`);
  const before=await status(page).innerText();
  await page.getByRole('button',{name:'Options for Beta'}).click();
  await page.getByRole('menuitem',{name:'Pin thread'}).click();
  await page.waitForTimeout(150);
  expect(await status(page).innerText()).toBe(before);
  expect(await status(page).innerText()).not.toContain('pinned');
 }finally{await page.close();}
});

it('announces accepted unread, settle and detach transitions with exact copy',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(`${browserFixture.origin}/`);
  await page.getByRole('button',{name:'Options for Alpha'}).click();
  await page.getByRole('menuitem',{name:'Mark as unread'}).click();
  await expect.poll(()=>status(page).innerText()).toBe('"Alpha" marked unread');

  await page.getByRole('button',{name:'Options for Alpha'}).click();
  await page.getByRole('menuitem',{name:'Settle thread'}).click();
  await expect.poll(()=>status(page).innerText()).toBe('"Alpha" settled');
  // The visual settle toast keeps its copy but no longer carries a live role of its own.
  const toast=page.locator('.ui-toast',{hasText:'settled. Find it under Settled'});
  await expect.poll(()=>toast.count()).toBe(1);
  expect(await toast.getAttribute('role')).toBeNull();

  await page.getByRole('button',{name:'Options for Alpha'}).click();
  await page.getByRole('menuitem',{name:'Detach thread'}).click();
  await expect.poll(()=>status(page).innerText()).toBe('"Alpha" detached');
 }finally{await page.close();}
});

it('truncates titles longer than 60 characters to 57 plus an ellipsis',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(`${browserFixture.origin}/`);
  await page.getByRole('button',{name:/^Options for A thread with/}).click();
  await page.getByRole('menuitem',{name:'Pin thread'}).click();
  await expect.poll(()=>status(page).innerText()).toBe('"A thread with a very long display title that exceeds sixt…" pinned');
 }finally{await page.close();}
});
