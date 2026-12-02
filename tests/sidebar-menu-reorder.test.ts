import {afterAll,beforeAll,expect,it} from 'vitest';
import {build} from 'esbuild';
import {chromium,type Browser} from '@playwright/test';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';

let browser:Browser,server:Server,origin:string,bundleText:string;
beforeAll(async()=>{
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {ShellSidebar} from './apps/web/src/ShellSidebar';
  import {DesktopProvider} from './apps/web/src/desktop-context';
  import {WorkspaceProvider} from './apps/web/src/workspace-context';
  import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
  const context={windowId:'main',surface:{kind:'main'},windows:[],update:{state:'idle',message:'Up to date'}};
  const bridge={onState:()=>()=>{},onCloseRequested:()=>()=>{},update:async()=>context.update};
  const initial=[
   {id:'alpha',title:'Alpha',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z',presentation:{order:1}},
   {id:'beta',title:'Beta',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:01:00Z',updatedAt:'2026-11-04T10:01:00Z',presentation:{order:2}},
   {id:'gamma',title:'Gamma',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:02:00Z',updatedAt:'2026-11-04T10:02:00Z',presentation:{order:3}},
  ];
  function Fixture(){
   const elementRef=useRef(null),searchRef=useRef(null),[search,setSearch]=useState(''),[rows,setRows]=useState(initial);
   const layout={sidebarCollapsed:false,sidebarWidth:248,rightPanelOpen:false,rightPanelWidth:520,rightPanelMaximized:false,activeTab:'artifact',openTabs:['artifact'],activeArtifactId:null,folded:{}};
   const matching=rows.filter(row=>row.title.toLowerCase().includes(search.trim().toLowerCase()));
   const presentation=async(item,patch)=>{
    setRows(current=>current.map(row=>row.id===item.id?{...row,presentation:{...row.presentation,...patch}}:row)
     .sort((a,b)=>(a.presentation?.order??0)-(b.presentation?.order??0)));
    return true;
   };
   return <DesktopProvider bridge={bridge} context={context}><WorkspaceProvider value={{activeArtifactId:null,requestOpenArtifact:()=>{},closeArtifact:()=>{},rightPanelOpen:false,activeTab:'artifact',setActiveTab:()=>{}}}><div className="app-shell" data-theme="dark"><ShellSidebar elementRef={elementRef} searchRef={searchRef} mobile={false} open layout={layout} preferences={{...DEFAULT_PREFERENCES,showWorkingSection:false,projectGrouping:false,projectOrder:'manual',panelAnimations:false}} matching={matching} selectedId="alpha" loaded creating={false} search={search} setSearch={setSearch} close={()=>{}} toggleCollapsed={()=>{}} setFolded={()=>{}} select={()=>{}} create={()=>{}} settings={()=>{}} presentation={presentation} rename={()=>{}} archive={()=>{}}/></div></WorkspaceProvider></DesktopProvider>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
 `},bundle:true,write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'}});
 bundleText=bundle.outputFiles[0]!.text;
 server=createServer((request,response)=>{if(request.url==='/bundle.js'){response.setHeader('Content-Type','text/javascript');response.end(bundleText);}else{response.setHeader('Content-Type','text/html');response.end('<!doctype html><div id="root"></div><script src="/bundle.js"></script>');}});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 browser=await chromium.launch({headless:true});
});
afterAll(async()=>{await browser?.close();if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));});

const rowOrder=async(page:import('@playwright/test').Page)=>page.locator('.sidebar-thread-row').evaluateAll(nodes=>nodes.map(node=>(node as HTMLElement).dataset.threadId));

it('moves rows from the options menu with boundary and search disabled states',async()=>{
 const page=await browser.newPage();try{
  await page.goto(`${origin}/`);
  await expect.poll(()=>rowOrder(page)).toEqual(['alpha','beta','gamma']);

  await page.getByRole('button',{name:'Options for Alpha'}).click();
  const alphaMoveUp=page.getByRole('menuitem',{name:'Move up'});
  expect(await alphaMoveUp.getAttribute('aria-disabled')).toBe('true');
  expect(await alphaMoveUp.getAttribute('title')).toBeNull();
  expect(await alphaMoveUp.innerText()).toContain('Alt+↑');
  expect(await page.getByRole('menuitem',{name:'Move down'}).getAttribute('aria-disabled')).toBeNull();
  await page.keyboard.press('Escape');

  await page.getByRole('button',{name:'Options for Beta'}).click();
  await page.getByRole('menuitem',{name:'Move up'}).click();
  await expect.poll(()=>rowOrder(page)).toEqual(['beta','alpha','gamma']);
  await expect.poll(()=>page.locator('.sr-only[role="status"]').innerText()).toBe('Moved “Beta” to position 1 of 3');

  await page.getByRole('button',{name:'Options for Gamma'}).click();
  const gammaMoveDown=page.getByRole('menuitem',{name:'Move down'});
  expect(await gammaMoveDown.getAttribute('aria-disabled')).toBe('true');
  expect(await gammaMoveDown.getAttribute('title')).toBeNull();
  await page.keyboard.press('Escape');

  await page.locator('input[aria-label="Search threads"]').fill('a');
  await page.getByRole('button',{name:'Options for Beta'}).click();
  for(const label of ['Move up','Move down']){
   const item=page.getByRole('menuitem',{name:label});
   expect(await item.getAttribute('aria-disabled')).toBe('true');
   expect(await item.getAttribute('title')).toBe('Reordering is paused while searching');
  }
 }finally{await page.close();}
},30000);
