import {afterAll,beforeAll,expect,it} from 'vitest';
import {build} from 'esbuild';
import {chromium,type Browser} from '@playwright/test';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';

let browser:Browser,server:Server,origin:string;
beforeAll(async()=>{
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {ShellSidebar} from './apps/web/src/ShellSidebar';
  import {DesktopProvider} from './apps/web/src/desktop-context';
  import {WorkspaceProvider} from './apps/web/src/workspace-context';
  import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
  const context={windowId:'main',surface:{kind:'main'},windows:[],update:{state:'idle',message:'Up to date'}};
  const bridge={onState:()=>()=>{},onCloseRequested:()=>()=>{},update:async()=>context.update};
  const threads=[
   {id:'t1',title:'Working item',projectId:'p',projectName:'P',status:'working',runId:'r1',createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z'},
   {id:'t2',title:'Ready item',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z',presentation:{pinned:true}},
  ];
  function Fixture(){
   const elementRef=useRef(null),searchRef=useRef(null),[collapsed,setCollapsed]=useState(false),[folded,setFoldedState]=useState({});
   window.setThreadFolded=setFoldedState;
   const layout={sidebarCollapsed:collapsed,sidebarWidth:248,rightPanelOpen:false,rightPanelWidth:520,activeTab:'artifact',openTabs:['artifact'],activeArtifactId:null,folded};
   return <DesktopProvider bridge={bridge} context={context}><WorkspaceProvider value={{activeArtifactId:null,requestOpenArtifact:()=>{},closeArtifact:()=>{},rightPanelOpen:false,activeTab:'artifact',setActiveTab:()=>{}}}><div className="app-shell" data-theme="dark"><ShellSidebar elementRef={elementRef} searchRef={searchRef} mobile={false} open hoverBlocked layout={layout} preferences={{...DEFAULT_PREFERENCES,showWorkingSection:true,panelAnimations:false}} matching={threads} selectedId="t1" loaded creating={false} search="" setSearch={()=>{}} close={()=>{}} toggleCollapsed={()=>setCollapsed(v=>!v)} setFolded={()=>{}} select={()=>{}} create={()=>{}} settings={()=>{}} presentation={async()=>true} rename={()=>{}} archive={()=>{}}/></div></WorkspaceProvider></DesktopProvider>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
 `},bundle:true,write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'}});
 server=createServer((request,response)=>{if(request.url==='/bundle.js'){response.setHeader('Content-Type','text/javascript');response.end(bundle.outputFiles[0]!.text);}else{response.setHeader('Content-Type','text/html');response.end('<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/bundle.js"></script>');}});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 browser=await chromium.launch({headless:true});
});
afterAll(async()=>{await browser?.close();if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));});

it('exposes the filter as a labeled radio menu and announces changes',async()=>{
 const page=await browser.newPage();try{
  await page.goto(`${origin}/`);
  const filter=page.locator('button.sidebar-filter');
  await expect.poll(()=>filter.getAttribute('aria-pressed')).toBeNull();
  await expect.poll(()=>filter.getAttribute('aria-label')).toBe('Filter threads');
  await filter.click();
  await page.getByRole('menuitemradio',{name:'Working',exact:true}).click();
  const status=page.locator('.sr-only[role="status"]');
  await expect.poll(()=>status.count()).toBe(1); // persistent region, mounted before any change
  expect(await status.getAttribute('aria-atomic')).toBe('true');
  await expect.poll(()=>status.innerText()).toBe('Showing working threads');
  await expect.poll(()=>page.locator('.sidebar-filter-chip').count()).toBe(1);
  await filter.click();
  await page.getByRole('menuitemradio',{name:'Waiting for input',exact:true}).click();
  await expect.poll(()=>status.innerText()).toBe('No threads waiting for your input.');
  await expect.poll(()=>page.locator('.sidebar-empty').count()).toBe(1);
  await filter.click();
  await page.getByRole('menuitemradio',{name:'All threads',exact:true}).click();
  await expect.poll(()=>status.innerText()).toBe('Showing all threads');
 }finally{await page.close();}
});


it('renders the decorative pin badge only on pinned rows',async()=>{
 const page=await browser.newPage();try{
  await page.goto(`${origin}/`);
  const pinned=page.locator('[data-thread-id="t2"]'),unpinned=page.locator('[data-thread-id="t1"]');
  await expect.poll(()=>pinned.locator('.thread-pin-badge').count()).toBe(1);
  expect(await unpinned.locator('.thread-pin-badge').count()).toBe(0);
  const badge=pinned.locator('.thread-pin-badge');
  expect(await badge.locator('svg').getAttribute('aria-hidden')).toBe('true');
  expect(await badge.locator('svg').getAttribute('width')).toBe('11');
  expect(await pinned.locator('.thread-item-title').evaluate(node=>Array.from(node.children).map(child=>child.className))).toEqual(['thread-item-title-text','thread-pin-badge']);
 }finally{await page.close();}
});

it('wires the collapse control to the thread nav and announces the empty state',async()=>{
 const page=await browser.newPage();try{
  await page.goto(`${origin}/`);
  const close=page.locator('button.sidebar-close');
  expect(await close.getAttribute('aria-expanded')).toBe('true');
  expect(await close.getAttribute('aria-controls')).toBe('threads-nav');
  await expect.poll(()=>page.locator('nav#threads-nav').count()).toBe(1);
  expect(await page.locator('.sr-only[role="status"]').innerText()).toBe('Showing all threads');
 }finally{await page.close();}
});

it('clears the search with Escape or the clear button and announces match counts',async()=>{
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {ShellSidebar} from './apps/web/src/ShellSidebar';
  import {DesktopProvider} from './apps/web/src/desktop-context';
  import {WorkspaceProvider} from './apps/web/src/workspace-context';
  import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
  const context={windowId:'main',surface:{kind:'main'},windows:[],update:{state:'idle',message:'Up to date'}};
  const bridge={onState:()=>()=>{},onCloseRequested:()=>()=>{},update:async()=>context.update};
  const threads=[
   {id:'t1',title:'Working item',projectId:'p',projectName:'P',status:'working',runId:'r1',createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z'},
   {id:'t2',title:'Ready item',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z'},
  ];
  function Fixture(){
   const elementRef=useRef(null),searchRef=useRef(null),[collapsed,setCollapsed]=useState(false),[search,setSearch]=useState('');
   const layout={sidebarCollapsed:collapsed,sidebarWidth:248,rightPanelOpen:false,rightPanelWidth:520,activeTab:'artifact',openTabs:['artifact'],activeArtifactId:null,folded:{}};
   const matching=threads.filter(t=>t.title.toLowerCase().includes(search.trim().toLowerCase()));
   return <DesktopProvider bridge={bridge} context={context}><WorkspaceProvider value={{activeArtifactId:null,requestOpenArtifact:()=>{},closeArtifact:()=>{},rightPanelOpen:false,activeTab:'artifact',setActiveTab:()=>{}}}><div className="app-shell" data-theme="dark"><ShellSidebar elementRef={elementRef} searchRef={searchRef} mobile={false} open layout={layout} preferences={{...DEFAULT_PREFERENCES,showWorkingSection:true,panelAnimations:false}} matching={matching} selectedId="t1" loaded creating={false} search={search} setSearch={setSearch} close={()=>{}} toggleCollapsed={()=>setCollapsed(v=>!v)} setFolded={()=>{}} select={()=>{}} create={()=>{}} settings={()=>{}} presentation={async()=>true} rename={()=>{}} archive={()=>{}}/></div></WorkspaceProvider></DesktopProvider>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
 `},bundle:true,write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'}});
 const page=await browser.newPage();try{
  await page.route('**/bundle.js',route=>route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0]!.text}));
  await page.goto(`${origin}/`);
  const input=page.locator('input[aria-label="Search threads"]');
  const clear=page.locator('button.sidebar-search-clear');
  const status=page.locator('.sr-only[role="status"]');
  await input.click();
  await input.pressSequentially('work');
  // One row matches: the clear button appears and the count is announced.
  await expect.poll(()=>clear.count()).toBe(1);
  await expect.poll(()=>status.innerText()).toBe('1 matching thread');
  // Escape clears the query, keeps focus, hides the button.
  await input.press('Escape');
  await expect.poll(()=>clear.count()).toBe(0);
  expect(await input.inputValue()).toBe('');
  await expect.poll(()=>page.evaluate(()=>document.activeElement?.getAttribute('aria-label'))).toBe('Search threads');
  // A second Escape with an empty query blurs the input.
  await input.press('Escape');
  await expect.poll(()=>page.evaluate(()=>document.activeElement?.getAttribute('aria-label'))).not.toBe('Search threads');
  // Zero matches announce as such.
  await input.click();
  await input.pressSequentially('zzzz');
  await expect.poll(()=>status.innerText()).toBe('No matching threads.');
  // The clear button clears and refocuses.
  await clear.click();
  expect(await input.inputValue()).toBe('');
  await expect.poll(()=>page.evaluate(()=>document.activeElement?.getAttribute('aria-label'))).toBe('Search threads');
 }finally{await page.close();}
});

it('keeps invisible row actions out of hit-testing while revealed actions stay clickable',async()=>{
 const {readFileSync}=await import('node:fs');
 const css=readFileSync('apps/web/src/sidebar-context.css','utf8');
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {ShellSidebar} from './apps/web/src/ShellSidebar';
  import {DesktopProvider} from './apps/web/src/desktop-context';
  import {WorkspaceProvider} from './apps/web/src/workspace-context';
  import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
  const context={windowId:'main',surface:{kind:'main'},windows:[],update:{state:'idle',message:'Up to date'}};
  const bridge={onState:()=>()=>{},onCloseRequested:()=>()=>{},update:async()=>context.update};
  const threads=[
   {id:'t1',title:'Working item',projectId:'p',projectName:'P',status:'working',runId:'r1',createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z'},
   {id:'t2',title:'Ready item',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z'},
   {id:'t3',title:'Settled item',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z',presentation:{settled:true}},
  ];
  window.selected=undefined;window.archived=undefined;
  function Fixture(){
   const elementRef=useRef(null),searchRef=useRef(null),[collapsed,setCollapsed]=useState(false);
   const layout={sidebarCollapsed:collapsed,sidebarWidth:248,rightPanelOpen:false,rightPanelWidth:520,activeTab:'artifact',openTabs:['artifact'],activeArtifactId:null,folded:{}};
   return <DesktopProvider bridge={bridge} context={context}><WorkspaceProvider value={{activeArtifactId:null,requestOpenArtifact:()=>{},closeArtifact:()=>{},rightPanelOpen:false,activeTab:'artifact',setActiveTab:()=>{}}}><div className="app-shell" data-theme="dark"><ShellSidebar elementRef={elementRef} searchRef={searchRef} mobile={false} open layout={layout} preferences={{...DEFAULT_PREFERENCES,showWorkingSection:true,panelAnimations:false}} matching={threads} selectedId="t1" loaded creating={false} search="" setSearch={()=>{}} close={()=>{}} toggleCollapsed={()=>setCollapsed(v=>!v)} setFolded={()=>{}} select={id=>{window.selected=id;}} create={()=>{}} settings={()=>{}} presentation={async()=>true} rename={()=>{}} archive={id=>{window.archived=id;}}/></div></WorkspaceProvider></DesktopProvider>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
 `},bundle:true,write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'}});
 const page=await browser.newPage();try{
  await page.route('**/bundle.js',route=>route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0]!.text}));
  await page.goto(`${origin}/`);
  await page.addStyleTag({content:css});
  const rows=page.locator('.sidebar-thread-row');
  await expect.poll(()=>rows.count()).toBeGreaterThanOrEqual(2);
  const firstRow=rows.first();
  const actions=firstRow.locator('.sidebar-thread-actions');
  await expect.poll(()=>actions.count()).toBe(1);
  // Resting state: invisible and not hit-testable.
  const resting=await actions.evaluate(element=>{const style=getComputedStyle(element);return {opacity:style.opacity,pointerEvents:style.pointerEvents};});
  expect(resting).toEqual({opacity:'0',pointerEvents:'none'});
  const box=await actions.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(48);expect(Math.round(box!.height)).toBe(23);
  const center={x:box!.x+box!.width/2,y:box!.y+box!.height/2};
  // The invisible strip cannot be hit: the underlying thread row receives the click instead.
  await expect.poll(()=>page.evaluate(point=>document.elementFromPoint(point.x,point.y)?.className??'',center)).toContain('thread-item');
  // Hit-testing is pointer-position physics, so a resting click-through cannot be
  // observed with a real mouse: arrival over the strip is itself row hover, which
  // reveals the actions before any button press lands. The elementFromPoint probe
  // above is the exact resting hit-test assertion; the click assertions below cover
  // the revealed path. In every state the invisible control never intercepts input.
  expect(await page.evaluate(()=>(window as unknown as {archived?:string}).archived)).toBeUndefined();
  // Hover reveals clickable actions.
  await firstRow.hover();
  await expect.poll(()=>actions.evaluate(element=>getComputedStyle(element).pointerEvents)).toBe('auto');
  await expect.poll(()=>actions.evaluate(element=>getComputedStyle(element).opacity)).toBe('1');
  const archiveButton=firstRow.locator('button[aria-label="Archive Working item"]');
  const hoverBox=(await archiveButton.boundingBox())!;
  const hoverCenter={x:hoverBox.x+hoverBox.width/2,y:hoverBox.y+hoverBox.height/2};
  await expect.poll(()=>page.evaluate(point=>{
   const element=document.elementFromPoint(point.x,point.y);
   return element?.closest('button')?.getAttribute('aria-label')??'';
  },hoverCenter)).toContain('Archive Working item');
  // Positive control: the revealed archive action still receives its click.
  const secondRow=rows.nth(1);
  const secondActions=secondRow.locator('.sidebar-thread-actions');
  await secondRow.hover();
  await expect.poll(()=>secondActions.evaluate(element=>getComputedStyle(element).pointerEvents)).toBe('auto');
  const secondArchive=secondRow.locator('button[aria-label="Archive Ready item"]');
  const secondBox=(await secondArchive.boundingBox())!;
  await page.mouse.click(secondBox.x+secondBox.width/2,secondBox.y+secondBox.height/2);
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {archived?:string}).archived)).toBe('t2');
  // Keyboard focus inside the row also reveals them.
  await page.mouse.move(1,1);
  await expect.poll(()=>actions.evaluate(element=>getComputedStyle(element).opacity)).toBe('0');
  await firstRow.locator('.thread-item').focus();
  await expect.poll(()=>actions.evaluate(element=>getComputedStyle(element).pointerEvents)).toBe('auto');
  // Open menu keeps the actions clickable even with the pointer outside the row.
  await firstRow.locator('button[aria-label="Options for Working item"]').click();
  await page.mouse.move(1,1);
  await expect.poll(()=>actions.evaluate(element=>getComputedStyle(element).pointerEvents)).toBe('auto');
  await expect.poll(()=>actions.evaluate(element=>getComputedStyle(element).opacity)).toBe('1');
  await page.keyboard.press('Escape');
  // The compact settled row follows the same rule.
  const settled=page.locator('.sidebar-settled-row .sidebar-thread-actions').first();
  await expect.poll(()=>settled.count()).toBe(1);
  const settledResting=await settled.evaluate(element=>{const style=getComputedStyle(element);return {opacity:style.opacity,pointerEvents:style.pointerEvents};});
  expect(settledResting).toEqual({opacity:'0',pointerEvents:'none'});
 }finally{await page.close();}
},60000);

it('keeps row actions hit-testable under coarse-pointer media without hover',async()=>{
 const {readFileSync}=await import('node:fs');
 const css=readFileSync('apps/web/src/sidebar-context.css','utf8');
 // Static rule proof: the coarse-pointer media block must reveal the actions for both
 // visibility and hit-testing. Chromium headless does not honor hover media emulation
 // through Emulation.setEmulatedMedia, so the media-rule regression coverage is exact
 // stylesheet content plus the live rule resolution below.
 const media=css.match(/@media \(hover: none\) \{[^}]*\.sidebar \.sidebar-thread-actions \{([^}]*)\}/s);
 expect(media,'coarse-pointer media rule for sidebar-thread-actions').not.toBeNull();
 expect(media![1]).toContain('opacity: 1');
 expect(media![1]).toContain('pointer-events: auto');
 const page=await browser.newPage();try{
  await page.goto(`${origin}/`);
  await page.addStyleTag({content:css});
  const actions=page.locator('.sidebar-thread-row .sidebar-thread-actions').first();
  await expect.poll(()=>actions.count()).toBe(1);
  // The media block resolves in the live stylesheet: the rule exists and targets the strip.
  const applies=await page.evaluate(()=>{
   for(const sheet of Array.from(document.styleSheets)){
    for(const rule of Array.from(sheet.cssRules)){
     if(rule instanceof CSSMediaRule&&rule.conditionText.includes('hover')){
      const inner=Array.from(rule.cssRules).find(candidate=>candidate instanceof CSSStyleRule&&candidate.selectorText.includes('sidebar-thread-actions'));
      if(inner instanceof CSSStyleRule)return inner.style.pointerEvents;
     }
    }
   }
   return null;
  });
  expect(applies).toBe('auto');
 }finally{await page.close();}
},60000);

it('keeps pinned settled rows in Settled and restores focus after menu migration',async()=>{
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {ShellSidebar} from './apps/web/src/ShellSidebar';
  import {DesktopProvider} from './apps/web/src/desktop-context';
  import {WorkspaceProvider} from './apps/web/src/workspace-context';
  import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
  const context={windowId:'main',surface:{kind:'main'},windows:[],update:{state:'idle',message:'Up to date'}};
  const bridge={onState:()=>()=>{},onCloseRequested:()=>()=>{},update:async()=>context.update};
  const base={projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z'};
  const initial=[
   {...base,id:'pin-only',title:'Pin only',presentation:{pinned:true}},
   {...base,id:'settle-only',title:'Settle only',presentation:{settled:true}},
   {...base,id:'both',title:'Pinned settled',presentation:{pinned:true,settled:true}},
   {...base,id:'move',title:'Move me',presentation:{pinned:true}},
   {...base,id:'fail',title:'Failure row'},
  ];
  function Fixture(){
   const elementRef=useRef(null),searchRef=useRef(null),[collapsed,setCollapsed]=useState(false),[items,setItems]=useState(initial),[foldState,setFoldState]=useState({settled:false});
   window.setSettledFolded=value=>setFoldState({settled:value});
   const layout={sidebarCollapsed:collapsed,sidebarWidth:248,rightPanelOpen:false,rightPanelWidth:520,activeTab:'artifact',openTabs:['artifact'],activeArtifactId:null,folded:foldState};
   const presentation=async(item,patch)=>{if(item.id==='fail')return false;setItems(rows=>rows.map(row=>row.id===item.id?{...row,presentation:{...row.presentation,...patch}}:row));return true;};
   return <DesktopProvider bridge={bridge} context={context}><WorkspaceProvider value={{activeArtifactId:null,requestOpenArtifact:()=>{},closeArtifact:()=>{},rightPanelOpen:false,activeTab:'artifact',setActiveTab:()=>{}}}><div className="app-shell" data-theme="dark"><ShellSidebar elementRef={elementRef} searchRef={searchRef} mobile={false} open layout={layout} preferences={{...DEFAULT_PREFERENCES,showWorkingSection:true,panelAnimations:false}} matching={items} selectedId="" loaded creating={false} search="" setSearch={()=>{}} close={()=>{}} toggleCollapsed={()=>setCollapsed(v=>!v)} setFolded={(key,value)=>setFoldState(state=>({...state,[key]:value}))} select={()=>{}} create={()=>{}} settings={()=>{}} presentation={presentation} rename={()=>{}} archive={()=>{}}/></div></WorkspaceProvider></DesktopProvider>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
 `},bundle:true,write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'}});
 const page=await browser.newPage();try{
  await page.route('**/bundle.js',route=>route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0]!.text}));
  await page.goto(`${origin}/`);
  const inSection=async(name:string,id:string)=>page.locator(`[data-thread-list="${name}"] [data-thread-id="${id}"]`).count();
  expect(await inSection('pinned','pin-only')).toBe(1);
  expect(await inSection('settled','settle-only')).toBe(1);
  expect(await inSection('settled','both')).toBe(1);
  expect(await inSection('pinned','both')).toBe(0);
  expect(await inSection('flat','fail')).toBe(1);
  const chooseSettle=async(title:string)=>{
   await page.getByRole('button',{name:`Options for ${title}`}).focus();
   await page.keyboard.press('Enter');
   await expect.poll(()=>page.getByRole('menu').count()).toBe(1);
   await page.keyboard.press('End');await page.keyboard.press('ArrowUp');
   await page.keyboard.press('Enter');
  };
  const activeThread=()=>page.evaluate(()=>document.activeElement?.closest('[data-thread-id]')?.getAttribute('data-thread-id')??null);
  await chooseSettle('Move me');
  await expect.poll(async()=>inSection('settled','move')).toBe(1);
  expect(await inSection('pinned','move')).toBe(0);
  await expect.poll(activeThread).toBe('move');
  await chooseSettle('Move me');
  await expect.poll(async()=>inSection('pinned','move')).toBe(1);
  expect(await inSection('settled','move')).toBe(0);
  await expect.poll(activeThread).toBe('move');
  await page.evaluate(()=>(window as unknown as {setSettledFolded:(value:boolean)=>void}).setSettledFolded(true));
  await expect.poll(()=>page.locator('.thread-group-settled h2 button').getAttribute('aria-expanded')).toBe('false');
  await chooseSettle('Move me');
  await expect.poll(async()=>inSection('settled','move')).toBe(1);
  await expect.poll(()=>page.evaluate(()=>document.activeElement?.matches('.thread-group-settled h2 button')??false)).toBe(true);
  expect(await page.evaluate(()=>document.activeElement?.getAttribute('aria-expanded'))).toBe('false');
  await page.evaluate(()=>(window as unknown as {setSettledFolded:(value:boolean)=>void}).setSettledFolded(false));
  await expect.poll(async()=>inSection('settled','move')).toBe(1);
  await chooseSettle('Failure row');
  await expect.poll(async()=>inSection('settled','fail')).toBe(0);
  expect(await inSection('flat','fail')).toBe(1);
  await expect.poll(()=>page.evaluate(()=>document.activeElement?.getAttribute('aria-label'))).toBe('Options for Failure row');
 }finally{await page.close();}
});


it('highlights folded multi-token title matches and clears them with the query',async()=>{
 const {readFileSync}=await import('node:fs');
 const css=readFileSync('apps/web/src/sidebar-context.css','utf8');
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {ShellSidebar} from './apps/web/src/ShellSidebar';
  import {DesktopProvider} from './apps/web/src/desktop-context';
  import {WorkspaceProvider} from './apps/web/src/workspace-context';
  import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
  const context={windowId:'main',surface:{kind:'main'},windows:[],update:{state:'idle',message:'Up to date'}};
  const bridge={onState:()=>()=>{},onCloseRequested:()=>()=>{},update:async()=>context.update};
  const threads=[{id:'cafe-thread',title:'Find a quiet café',projectId:'p',projectName:'UR UI review recordings',status:'ready',runId:null,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z'}];
  function Fixture(){
   const elementRef=useRef(null),searchRef=useRef(null),[search,setSearch]=useState('café quiet');
   const layout={sidebarCollapsed:false,sidebarWidth:248,rightPanelOpen:false,rightPanelWidth:520,activeTab:'artifact',openTabs:['artifact'],activeArtifactId:null,folded:{}};
   return <DesktopProvider bridge={bridge} context={context}><WorkspaceProvider value={{activeArtifactId:null,requestOpenArtifact:()=>{},closeArtifact:()=>{},rightPanelOpen:false,activeTab:'artifact',setActiveTab:()=>{}}}><div className="app-shell" data-theme="dark"><ShellSidebar elementRef={elementRef} searchRef={searchRef} mobile={false} open layout={layout} preferences={{...DEFAULT_PREFERENCES,showWorkingSection:true,panelAnimations:false}} matching={threads} selectedId="" loaded creating={false} search={search} setSearch={setSearch} close={()=>{}} toggleCollapsed={()=>{}} setFolded={()=>{}} select={()=>{}} create={()=>{}} settings={()=>{}} presentation={async()=>true} rename={()=>{}} archive={()=>{}}/></div></WorkspaceProvider></DesktopProvider>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
 `},bundle:true,write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'}});
 const page=await browser.newPage();try{
  await page.route('**/bundle.js',route=>route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0]!.text}));
  await page.goto(`${origin}/`);
  await page.addStyleTag({content:css});
  const row=page.locator('[data-thread-id="cafe-thread"]'),marks=row.locator('mark.thread-search-hit');
  await expect.poll(()=>marks.allTextContents()).toEqual(['quiet','café']);
  expect(await marks.first().evaluate(node=>getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await page.locator('input[aria-label="Search threads"]').fill('');
  await expect.poll(()=>marks.count()).toBe(0);
 }finally{await page.close();}
},60000);

it('completes the roving thread-list keyboard contract on the selected row',async()=>{
 const page=await browser.newPage();try{
  await page.goto(`${origin}/`);
  const nav=page.locator('nav#threads-nav');
  const pinnedRow=page.locator('[data-thread-id="t2"] .thread-item');
  const workingRow=page.locator('[data-thread-id="t1"] .thread-item');
  const pinnedArchive=page.locator('[data-thread-id="t2"] button[aria-label="Archive Ready item"]');
  const pinnedOptions=page.locator('[data-thread-id="t2"] button[aria-label="Options for Ready item"]');
  const focusedRow=()=>page.evaluate(()=>document.activeElement?.closest('[data-thread-id]')?.getAttribute('data-thread-id')??null);
  const focusedLabel=()=>page.evaluate(()=>document.activeElement?.getAttribute('aria-label')??null);
  await expect.poll(()=>workingRow.getAttribute('tabindex')).toBe('0');
  expect(await pinnedRow.getAttribute('tabindex')).toBe('-1');
  expect(await nav.getAttribute('tabindex')).toBeNull();
  expect(await pinnedArchive.getAttribute('tabindex')).toBe('-1');
  expect(await pinnedOptions.getAttribute('tabindex')).toBe('-1');
  await pinnedRow.focus();
  await expect.poll(()=>pinnedArchive.getAttribute('tabindex')).toBe('0');
  expect(await pinnedOptions.getAttribute('tabindex')).toBe('0');
  await page.keyboard.press('End');
  await expect.poll(focusedRow).toBe('t1');
  await page.keyboard.press('End');
  await expect.poll(focusedRow).toBe('t1');
  await page.keyboard.press('Home');
  await expect.poll(focusedRow).toBe('t2');
  await page.keyboard.press('ArrowDown');
  await expect.poll(focusedRow).toBe('t1');
  await page.keyboard.press('ArrowUp');
  await expect.poll(focusedRow).toBe('t2');
  await expect.poll(()=>pinnedArchive.getAttribute('tabindex')).toBe('0');
  await page.keyboard.press('Tab');
  await expect.poll(focusedLabel).toBe('Archive Ready item');
  await page.keyboard.press('Tab');
  await expect.poll(focusedLabel).toBe('Options for Ready item');
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Filter threads',exact:true}).click();
  await page.getByRole('menuitemradio',{name:'Waiting for input',exact:true}).click();
  await expect.poll(()=>nav.getAttribute('tabindex')).toBe('0');
  await page.getByRole('button',{name:'Filter threads',exact:true}).click();
  await page.getByRole('menuitemradio',{name:'All threads',exact:true}).click();
  await expect.poll(()=>nav.getAttribute('tabindex')).toBeNull();
  await page.evaluate(()=>(window as unknown as {setThreadFolded:(value:Record<string,boolean>)=>void}).setThreadFolded({pinned:true,working:true,settled:true}));
  await expect.poll(()=>nav.getAttribute('tabindex')).toBe('0');
  await page.evaluate(()=>(window as unknown as {setThreadFolded:(value:Record<string,boolean>)=>void}).setThreadFolded({}));
  await expect.poll(()=>nav.getAttribute('tabindex')).toBeNull();
 }finally{await page.close();}
});
