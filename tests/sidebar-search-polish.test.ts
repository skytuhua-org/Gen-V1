import {afterAll,beforeAll,expect,it} from 'vitest';
import {build} from 'esbuild';
import {chromium,type Browser,type Page} from '@playwright/test';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {readFileSync} from 'node:fs';

let browser:Browser,server:Server,origin:string,bundle:string;
beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {ShellSidebar} from './apps/web/src/ShellSidebar';
  import {DesktopProvider} from './apps/web/src/desktop-context';
  import {WorkspaceProvider} from './apps/web/src/workspace-context';
  import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
  import {matchingThreads} from './apps/web/src/thread-search';
  const context={windowId:'main',surface:{kind:'main'},windows:[],update:{state:'idle',message:'Up to date'}};
  const bridge={onState:()=>()=>{},onCloseRequested:()=>()=>{},update:async()=>context.update};
  const threads=[
   {id:'t1',title:'Working item',projectId:'p',projectName:'P',status:'working',runId:'r1',createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z'},
   {id:'t2',title:'Ready item',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z'},
  ];
  function Fixture(){
   const elementRef=useRef(null),searchRef=useRef(null),[collapsed,setCollapsed]=useState(false),[search,setSearch]=useState('');
   const layout={sidebarCollapsed:collapsed,sidebarWidth:178,rightPanelOpen:false,rightPanelWidth:520,rightPanelMaximized:false,activeTab:'artifact',openTabs:['artifact'],activeArtifactId:null,folded:{}};
   const matching=matchingThreads(threads,[],search,'recent');
   return <DesktopProvider bridge={bridge} context={context}><WorkspaceProvider value={{activeArtifactId:null,requestOpenArtifact:()=>{},closeArtifact:()=>{},rightPanelOpen:false,activeTab:'artifact',setActiveTab:()=>{}}}><div className="app-shell" data-theme="dark" data-sidebar-collapsed={collapsed}><ShellSidebar elementRef={elementRef} searchRef={searchRef} mobile={false} open layout={layout} preferences={{...DEFAULT_PREFERENCES,showWorkingSection:true,panelAnimations:false}} matching={matching} selectedId="t1" loaded creating={false} search={search} setSearch={setSearch} close={()=>{}} toggleCollapsed={()=>setCollapsed(v=>!v)} setFolded={()=>{}} select={()=>{}} create={()=>{}} settings={()=>{}} presentation={async()=>true} rename={()=>{}} archive={()=>{}}/></div></WorkspaceProvider></DesktopProvider>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
 `},bundle:true,write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'}});
 bundle=result.outputFiles[0]!.text;
 server=createServer((request,response)=>{if(request.url==='/bundle.js'){response.setHeader('Content-Type','text/javascript');response.end(bundle);}else{response.setHeader('Content-Type','text/html');response.end('<!doctype html><div id="root"></div><script src="/bundle.js"></script>');}});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})});
});
afterAll(async()=>{await browser?.close();if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));});
async function openPage():Promise<Page>{
 const page=await browser.newPage();
 await page.goto(`${origin}/`);
 await page.addStyleTag({content:readFileSync('apps/web/src/sidebar-context.css','utf8')});
 await page.addStyleTag({content:readFileSync('apps/web/src/styles.css','utf8')});
 await page.addStyleTag({content:'.sidebar{width:178px!important;flex-basis:178px!important}'});
 return page;
}

it('shows visible search status and empty-state recovery for search and filter',async()=>{
 const page=await openPage();try{
  const input=page.locator('input[aria-label="Search threads"]');
  await input.fill('zzzz');
  const meta=page.locator('.sidebar-search-meta');
  await expect.poll(()=>meta.innerText()).toBe('No matching threads. · Reordering paused');
  await expect.poll(()=>meta.isVisible()).toBe(true);
  await expect.poll(()=>page.locator('.sidebar-empty').innerText()).toContain('No matching threads.');
  await page.locator('.sidebar-empty').getByRole('button',{name:'Clear search',exact:true}).click();
  await expect.poll(()=>input.inputValue()).toBe('');
  expect(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label'))).toBe('Search threads');

  const filter=page.getByRole('button',{name:'Filter threads',exact:true});
  await filter.click();
  await page.getByRole('menuitemradio',{name:'Waiting for input',exact:true}).click();
  await expect.poll(()=>page.locator('.sidebar-search-meta').innerText()).toBe('No threads waiting for your input. · Reordering paused');
  await expect.poll(()=>page.locator('.sidebar-filter-chip').innerText()).toContain('Showing waiting threads');
  await page.getByRole('button',{name:'Clear filter',exact:true}).click();
  expect(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label'))).toBe('Search threads');
  await expect.poll(()=>page.locator('.sidebar-filter-chip').count()).toBe(0);
 }finally{await page.close();}
});

it('uses a keyboard-operable radio filter menu with a visible selected state',async()=>{
 const page=await openPage();try{
  const filter=page.getByRole('button',{name:'Filter threads',exact:true});
  expect(await filter.getAttribute('aria-haspopup')).toBe('menu');
  expect(await filter.getAttribute('aria-expanded')).toBe('false');
  await filter.focus();
  await page.keyboard.press('ArrowDown');
  await expect.poll(()=>filter.getAttribute('aria-expanded')).toBe('true');
  const menu=page.getByRole('menu',{name:'Filter threads',exact:true});
  await expect.poll(()=>menu.isVisible()).toBe(true);
  expect(await page.getByRole('menuitemradio',{name:'All threads',exact:true}).getAttribute('aria-checked')).toBe('true');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(()=>menu.count()).toBe(0);
  await expect.poll(()=>page.locator('.sidebar-filter-chip').innerText()).toContain('Showing working threads');
  expect(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label'))).toBe('Filter threads');
  await filter.press('Enter');
  expect(await page.getByRole('menuitemradio',{name:'Working',exact:true}).getAttribute('aria-checked')).toBe('true');
  await page.keyboard.press('Escape');
  await expect.poll(()=>menu.count()).toBe(0);
  expect(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label'))).toBe('Filter threads');
 }finally{await page.close();}
});

it('keeps the filter chip on one line at narrow width and gates tooltip lifetime on sidebar collapse',async()=>{
 const page=await openPage();try{
  const filter=page.getByRole('button',{name:'Filter threads',exact:true});
  await filter.click();
  await page.getByRole('menuitemradio',{name:'Waiting for input',exact:true}).click();
  const chip=page.locator('.sidebar-filter-chip');
  await expect.poll(()=>chip.isVisible()).toBe(true);
  const metrics=await chip.evaluate(element=>{const label=element.querySelector('span')!;const box=element.getBoundingClientRect();const labelStyle=getComputedStyle(label);return {height:box.height,wrap:getComputedStyle(element).flexWrap,whiteSpace:labelStyle.whiteSpace,overflow:labelStyle.overflow};});
  expect(metrics.wrap).toBe('nowrap');expect(metrics.whiteSpace).toBe('nowrap');expect(metrics.overflow).toBe('hidden');expect(metrics.height).toBeLessThan(40);
 }finally{await page.close();}
 const app=readFileSync('apps/web/src/App.tsx','utf8');
 expect(app).toMatch(/<TooltipLayer key=\{layout\.sidebarCollapsed\?/);
});
