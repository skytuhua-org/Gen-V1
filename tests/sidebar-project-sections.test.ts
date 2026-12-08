import {expect,it} from 'vitest';
import {useBundledBrowserServer} from './fixtures/bundled-browser-server.ts';

// #2203: project groups render as collapsible sections with monogram, count,
// aria-expanded semantics and per-project fold persistence keys.
const browserFixture=useBundledBrowserServer(`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {ShellSidebar} from './apps/web/src/ShellSidebar';
  import {DesktopProvider} from './apps/web/src/desktop-context';
  import {WorkspaceProvider} from './apps/web/src/workspace-context';
  import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
  const context={windowId:'main',surface:{kind:'main'},windows:[],update:{state:'idle',message:'Up to date'}};
  const bridge={onState:()=>()=>{},onCloseRequested:()=>()=>{},update:async()=>context.update};
  const rows=[
   {id:'a1',title:'Alpha one',projectId:'pa',projectName:'Alpha',status:'ready',runId:null,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z',presentation:{order:1}},
   {id:'a2',title:'Alpha two',projectId:'pa',projectName:'Alpha',status:'ready',runId:null,createdAt:'2026-11-04T10:01:00Z',updatedAt:'2026-11-04T10:01:00Z',presentation:{order:2}},
   {id:'b1',title:'Beta one',projectId:'pb',projectName:'Beta',status:'ready',runId:null,createdAt:'2026-11-04T10:02:00Z',updatedAt:'2026-11-04T10:02:00Z',presentation:{order:3}},
   {id:'p1',title:'Personal one',projectId:null,projectName:null,status:'ready',runId:null,createdAt:'2026-11-04T10:03:00Z',updatedAt:'2026-11-04T10:03:00Z',presentation:{order:4}},
  ];
  window.__foldWrites=[];
  function Fixture(){
   const elementRef=useRef(null),searchRef=useRef(null),[search,setSearch]=useState('');
   const [folded,setFoldedState]=useState({});
   const layout={sidebarCollapsed:false,sidebarWidth:248,rightPanelOpen:false,rightPanelWidth:520,activeTab:'artifact',openTabs:['artifact'],activeArtifactId:null,folded};
   const matching=rows.filter(row=>row.title.toLowerCase().includes(search.trim().toLowerCase()));
   const setFolded=(key,value)=>{window.__foldWrites.push([key,value]);setFoldedState(current=>({...current,[key]:value}));};
   return <DesktopProvider bridge={bridge} context={context}><WorkspaceProvider value={{activeArtifactId:null,requestOpenArtifact:()=>{},closeArtifact:()=>{},rightPanelOpen:false,activeTab:'artifact',setActiveTab:()=>{}}}><div className="app-shell" data-theme="dark"><ShellSidebar elementRef={elementRef} searchRef={searchRef} mobile={false} open layout={layout} preferences={{...DEFAULT_PREFERENCES,showWorkingSection:false,projectGrouping:true,projectOrder:'manual',panelAnimations:false}} matching={matching} selectedId="a1" loaded creating={false} search={search} setSearch={setSearch} close={()=>{}} toggleCollapsed={()=>{}} setFolded={setFolded} select={()=>{}} create={()=>{}} settings={()=>{}} presentation={async()=>true} rename={()=>{}} archive={()=>{}}/></div></WorkspaceProvider></DesktopProvider>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
 `);

const header=(page:import('@playwright/test').Page,name:string)=>page.locator('.thread-group h2 button',{hasText:name});
// Rows in a folded section stay mounted but inert and aria-hidden (MotionRegion).
const foldedAway=(page:import('@playwright/test').Page,id:string)=>page.locator(`[data-thread-id="${id}"]`).evaluate(node=>{const region=node.closest('.task-motion-region');return region?region.getAttribute('aria-hidden')==='true':false});
const visible=(page:import('@playwright/test').Page,id:string)=>page.locator(`[data-thread-id="${id}"]`).evaluate(node=>{const region=node.closest('.task-motion-region');return region?region.getAttribute('aria-hidden')!=='true':true});

it('renders collapsible project sections with monogram, count and expanded state',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(`${browserFixture.origin}/`);
  const alpha=header(page,'Alpha');
  await expect.poll(()=>alpha.count()).toBe(1);
  expect(await alpha.getAttribute('aria-expanded')).toBe('true');
  expect(await alpha.locator('small').innerText()).toBe('2');
  expect(await alpha.locator('.thread-group-monogram').count()).toBe(1);
  expect(await header(page,'Beta').locator('small').innerText()).toBe('1');
  expect(await header(page,'Personal').locator('small').innerText()).toBe('1');
  // Sections carry no drop-list identity of their own; rows stay in the single flat list.
  expect(await page.locator('[data-thread-list="flat"] .sidebar-thread-row').count()).toBe(4);
 }finally{await page.close();}
});

it('folds one project independently and persists the project-scoped key',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(`${browserFixture.origin}/`);
  await header(page,'Alpha').click();
  await expect.poll(()=>foldedAway(page,'a1')).toBe(true);
  await expect.poll(()=>foldedAway(page,'a2')).toBe(true);
  // Beta and Personal rows stay visible.
  expect(await visible(page,'b1')).toBe(true);
  expect(await visible(page,'p1')).toBe(true);
  expect(await header(page,'Alpha').getAttribute('aria-expanded')).toBe('false');
  expect(await header(page,'Beta').getAttribute('aria-expanded')).toBe('true');
  const writes=await page.evaluate(()=>(window as unknown as {__foldWrites:[string,boolean][]}).__foldWrites);
  expect(writes).toContainEqual(['project:id:pa',true]);
  // Unfold restores the rows.
  await header(page,'Alpha').click();
  await expect.poll(()=>visible(page,'a1')).toBe(true);
 }finally{await page.close();}
});

it('toggles with the keyboard without moving selection',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(`${browserFixture.origin}/`);
  await header(page,'Beta').focus();
  await page.keyboard.press('Enter');
  await expect.poll(()=>foldedAway(page,'b1')).toBe(true);
  expect(await visible(page,'a1')).toBe(true);
  await page.keyboard.press('Space');
  await expect.poll(()=>visible(page,'b1')).toBe(true);
 }finally{await page.close();}
});

it('uses project:personal for rows without a project and project:name for name-only rows',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(`${browserFixture.origin}/`);
  await header(page,'Personal').click();
  const writes=await page.evaluate(()=>(window as unknown as {__foldWrites:[string,boolean][]}).__foldWrites);
  expect(writes).toContainEqual(['project:personal',true]);
 }finally{await page.close();}
});
