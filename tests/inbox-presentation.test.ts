import {expect,it,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {InboxView,inboxFooterHint} from '../apps/web/src/InboxView.tsx';
import {InboxItemRow,InboxPane} from '../third-party/vespin/inbox-presentation.tsx';
import {oneColumn} from '../third-party/vespin/inbox-columns.ts';
import type {AttentionItem} from '../packages/contracts/attention.ts';
it('shares Inbox presentation without invoking a personal host or inventing available private records',()=>{
 const refresh=vi.fn(async()=>{}),mark=vi.fn(async()=>{});
 const html=renderToStaticMarkup(createElement(InboxView,{attention:{items:[],unread:0,error:'',refresh,markRead:mark,markUnread:mark},onOpenThread:()=>{},emptyTitle:'Company inbox is not connected',emptyMessage:'An approved private adapter is required.'}));
 expect(html).toContain('Company inbox is not connected');expect(html).not.toContain('caught up');expect(refresh).not.toHaveBeenCalled();expect(mark).not.toHaveBeenCalled();
});
it('retains the actual Vespin three-line row, unread gutter and above-title metadata arrangement',()=>{
 const onPress=vi.fn(),html=renderToStaticMarkup(createElement(InboxItemRow,{title:'Choose the current project',description:'The current request remains in its canonical conversation.',lead:{icon:createElement('span',null,'A'),label:'Current task'},meta:createElement('time',null,'now'),unread:true,current:true,muted:false,onPress,label:'Choose the current project, unread'}));
 expect(html).toContain('class="ui-list-row"');expect(html).toContain('data-meta="title"');expect(html).toContain('data-lead="above"');expect(html).toContain('ui-list-row-leading');expect(html).toContain('ui-unread-dot');expect(html).toContain('ui-list-row-head');expect(html).toContain('ui-list-row-lead-label');expect(html.indexOf('ui-list-row-lead-label')).toBeLessThan(html.indexOf('ui-list-row-title'));expect(html).toContain('data-current="true"');expect(onPress).not.toHaveBeenCalled();
});
it('announces only the selected inbox row as current without page-navigation semantics',()=>{
 const render=(current:boolean)=>renderToStaticMarkup(createElement(InboxItemRow,{title:'Question',description:'Needs input',lead:{icon:createElement('span',null,'Q'),label:'Request'},meta:createElement('time',null,'now'),unread:true,current,muted:false,onPress:vi.fn(),label:'Question, unread'}));
 const current=render(true),noncurrent=render(false);
 expect(current.match(/aria-current=/g)).toHaveLength(1);
 expect(current).toContain('aria-current="true"');
 expect(current).not.toContain('aria-current="page"');
 expect(current).toContain('data-current="true"');
 expect(current).toContain('Unread. ');
 expect(noncurrent).not.toContain('aria-current=');
 expect(noncurrent).not.toContain('data-current=');
});

it('uses the vendored list and reader presentation for canonical Gen items without adding send authority',()=>{
 const item:AttentionItem={id:'request:a:1',threadId:'thread-a',kind:'request',title:'A real conversation',summary:'Choose a destination',state:'needs-input',createdAt:'2026-11-04T00:00:00.000Z',updatedAt:'2026-11-04T00:00:00.000Z',read:false,popupDismissed:false,actionable:true,notificationKey:'request:a:1:needs-input',destination:{threadId:'thread-a'}},mark=vi.fn(async()=>{}),open=vi.fn();
 const html=renderToStaticMarkup(createElement(InboxView,{attention:{items:[item],unread:1,error:'',refresh:async()=>{},markRead:mark,markUnread:mark},onOpenThread:open}));
 expect(html).toContain('inbox-tasks-body');expect(html).toContain('sidebar-tasks');expect(html).toContain('ui-list-row');expect(html).toContain('inbox-view-items');expect(html).toContain('aria-label="Inbox filter"');expect(html).toContain('aria-label="Refresh inbox"');expect(html).not.toContain('agent-inbox-agent');expect(html).not.toContain('textarea');expect(mark).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled();
});
it('keeps Vespin subject and message structure while the canonical action remains outside vendored code',()=>{
 const html=renderToStaticMarkup(createElement(InboxPane,{title:'Current question',hidden:false,toolbar:createElement('button',null,'Open conversation'),children:createElement('p',null,'Canonical summary')}));
 expect(html).toContain('inbox-subject');expect(html).toContain('data-inbox-title=""');expect(html).toContain('inbox-board');expect(html).toContain('aria-label="Messages"');expect(html).toContain('Canonical summary');
});
it('describes the failure and retry path instead of success copy for failed inbox items',()=>{
 const base:AttentionItem={id:'item',threadId:'thread',kind:'request',title:'A task',summary:'Outcome',state:'completed',createdAt:'2026-11-04T00:00:00.000Z',updatedAt:'2026-11-04T00:00:00.000Z',read:false,popupDismissed:false,actionable:false,notificationKey:'item:completed',destination:{threadId:'thread'}};
 expect(inboxFooterHint({...base,state:'failed'})).toBe('Read what went wrong, then open the conversation to retry.');
 expect(inboxFooterHint({...base,state:'completed'})).toBe('Read the result and its supporting evidence.');
 expect(inboxFooterHint({...base,state:'needs-review'})).toBe('Read the result and its supporting evidence.');
 expect(inboxFooterHint({...base,actionable:true,state:'needs-input'})).toBe('Answer or review the current request there.');
 expect(inboxFooterHint({...base,state:'resolved'})).toBe('This request has already been resolved.');
});
it('marks failed inbox rows with row state and a danger-washed lead mark',()=>{
 const item:AttentionItem={id:'thread-failed:a:1',threadId:'thread-a',kind:'thread-failed',title:'Add workspaces',summary:'The task could not finish.',state:'failed',createdAt:'2026-11-04T00:00:00.000Z',updatedAt:'2026-11-04T00:00:00.000Z',read:false,popupDismissed:false,actionable:false,notificationKey:'thread-failed:a:1:failed',destination:{threadId:'thread-a'}},mark=vi.fn(async()=>{});
 const html=renderToStaticMarkup(createElement(InboxView,{attention:{items:[item],unread:1,error:'',refresh:async()=>{},markRead:mark,markUnread:mark},onOpenThread:()=>{}}));
 expect(html).toContain('data-state="failed"');
 expect(html).toContain('--inbox-project:var(--danger)');
 expect(html).toContain('Task needs attention');
});
it('does not mark non-failed inbox rows with the danger wash',()=>{
 const item:AttentionItem={id:'thread-completed:a:1',threadId:'thread-a',kind:'thread-completed',title:'Add workspaces',summary:'The task finished.',state:'completed',createdAt:'2026-11-04T00:00:00.000Z',updatedAt:'2026-11-04T00:00:00.000Z',read:false,popupDismissed:false,actionable:false,notificationKey:'thread-completed:a:1:completed',destination:{threadId:'thread-a'}},mark=vi.fn(async()=>{});
 const html=renderToStaticMarkup(createElement(InboxView,{attention:{items:[item],unread:1,error:'',refresh:async()=>{},markRead:mark,markUnread:mark},onOpenThread:()=>{}}));
 expect(html).not.toContain('--inbox-project:var(--danger)');
});
it('uses the upstream 860/892 container-width hysteresis instead of a redesigned viewport breakpoint',()=>{
 expect(oneColumn(859,false)).toBe(true);expect(oneColumn(860,false)).toBe(false);expect(oneColumn(880,true)).toBe(true);expect(oneColumn(892,true)).toBe(false);
});


it.each(['mutation','stream','reconnect','busy-stream'] as const)('reconciles %s invalidation after an older Inbox read without overlapping reads',async trigger=>{
 const {build}=await import('esbuild'),{chromium}=await import('@playwright/test');
 const script=(await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import {useAttention} from './apps/web/src/useAttention';
  let hostRead=false;window.gets=0;window.active=0;window.maximum=0;window.mutationDone=false;
  const value=()=>({items:[{id:'item',threadId:'thread',kind:'thread-completed',title:'Completed task',summary:'Synthetic result',state:'completed',read:hostRead,actionable:false,createdAt:'2026-11-06T00:00:00Z',updatedAt:'2026-11-06T00:00:00Z',popupDismissed:false,notificationKey:'item:completed',destination:{threadId:'thread'}}],unread:hostRead?0:1,sequence:hostRead?2:1});
  Object.defineProperty(globalThis,'crypto',{value:{randomUUID:()=> 'synthetic-command'}});
  window.fetch=async(url,options)=>{
   if(options?.method==='POST'){hostRead=true;window.accepted=true;return Response.json({});}
   window.gets++;window.active++;window.maximum=Math.max(window.maximum,window.active);
   const snapshot=value();if(window.hold||window.holdEvery){window.hold=false;await new Promise(resolve=>window.release=resolve);}
   window.active--;return Response.json(snapshot);
  };
  window.changeHost=()=>hostRead=true;
  function App(){const attention=useAttention();return <><output>{attention.unread}</output><button onClick={()=>void attention.refresh()}>Refresh</button><button onClick={()=>void attention.markRead('item').then(()=>window.mutationDone=true)}>Read</button></>;}
  const root=createRoot(document.getElementById('root'));root.render(<App/>);window.hide=()=>root.unmount();
 `},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'attention-transport',setup(plugin){
  plugin.onResolve({filter:/^\.\/api$/},args=>args.importer.endsWith('useAttention.ts')?{path:'attention-api',namespace:'fixture'}:undefined);
  plugin.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:`
   export const csrfToken='synthetic-csrf';export const authenticated=run=>run();export const read=response=>response.json();
   export const subscribe=(sequence,changed,connected,reset)=>{window.subscribed=true;window.stream=changed;window.reconnect=reset;return()=>window.disconnected=(window.disconnected??0)+1};
  `}));
 }}]})).outputFiles[0]!.text;
 const browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})}),page=await browser.newPage();
 type AttentionWindow=Window&{gets:number;maximum:number;active:number;hold:boolean;holdEvery?:boolean;accepted?:boolean;mutationDone:boolean;subscribed?:boolean;disconnected?:number;release:()=>void;changeHost:()=>void;stream:()=>void;reconnect:()=>Promise<void>;hide:()=>void};
 try{
  await page.setContent('<div id="root"></div>');await page.addScriptTag({content:script});
  await expect.poll(()=>page.evaluate(()=>Boolean((window as unknown as AttentionWindow).subscribed)),{timeout:10_000}).toBe(true);
  expect(await page.locator('output').textContent()).toBe('1');
  const before=await page.evaluate(()=>{const state=window as unknown as AttentionWindow;state.hold=true;return state.gets;});
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as unknown as AttentionWindow).gets)).toBe(before+1);
  if(trigger==='mutation'||trigger==='busy-stream'){
   await page.getByRole('button',{name:'Read',exact:true}).click();
   await expect.poll(()=>page.evaluate(()=>Boolean((window as unknown as AttentionWindow).accepted))).toBe(true);
   await page.evaluate(async()=>{(window as unknown as AttentionWindow).stream();await new Promise(resolve=>setTimeout(resolve,80));});
   expect(await page.evaluate(()=>(window as unknown as AttentionWindow).mutationDone)).toBe(false);
  }else await page.evaluate(async trigger=>{const state=window as unknown as AttentionWindow;state.changeHost();if(trigger==='stream'){state.stream();await new Promise(resolve=>setTimeout(resolve,80));}else void state.reconnect();},trigger);
  expect(await page.evaluate(()=>(window as unknown as AttentionWindow).gets)).toBe(before+1);
  if(trigger==='busy-stream')await page.evaluate(()=>(window as unknown as AttentionWindow).holdEvery=true);
  await page.evaluate(()=>(window as unknown as AttentionWindow).release());
  if(trigger==='busy-stream'){
   await expect.poll(()=>page.evaluate(()=>(window as unknown as AttentionWindow).gets)).toBe(before+2);
   await page.evaluate(async()=>{(window as unknown as AttentionWindow).stream();await new Promise(resolve=>setTimeout(resolve,80));});
   await page.evaluate(()=>(window as unknown as AttentionWindow).release());
  }
  await expect.poll(()=>page.locator('output').textContent()).toBe('0');
  expect(await page.evaluate(()=>(window as unknown as AttentionWindow).gets)).toBe(before+(trigger==='busy-stream'?3:2));
  expect(await page.evaluate(()=>(window as unknown as AttentionWindow).maximum)).toBe(1);
  if(trigger==='mutation'||trigger==='busy-stream')expect(await page.evaluate(()=>(window as unknown as AttentionWindow).mutationDone)).toBe(true);
  if(trigger==='busy-stream'){await page.evaluate(()=>{const state=window as unknown as AttentionWindow;state.holdEvery=false;state.release();});await expect.poll(()=>page.evaluate(()=>(window as unknown as AttentionWindow).active)).toBe(0);}
  await page.evaluate(()=>(window as unknown as AttentionWindow).hide());
  expect(await page.evaluate(()=>(window as unknown as AttentionWindow).disconnected)).toBe(1);
 }finally{await browser.close();}
},30000);

it('advances row ages on the mounted tick and clears the interval on unmount',async()=>{
 const {build}=await import('esbuild'),{chromium}=await import('@playwright/test');
 const script=(await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import {InboxView} from './apps/web/src/InboxView';
  window.intervals=new Set();
  const setI=window.setInterval,clearI=window.clearInterval;
  window.setInterval=(...args)=>{const id=setI(...args);window.intervals.add(id);return id;};
  window.clearInterval=id=>{window.intervals.delete(id);clearI(id);};
  const item={id:'item',threadId:'thread',kind:'thread-completed',title:'Completed task',summary:'Synthetic result',state:'completed',read:true,actionable:false,createdAt:new Date(Date.now()-90_000).toISOString(),updatedAt:new Date(Date.now()-90_000).toISOString(),popupDismissed:false,notificationKey:'item:completed',destination:{threadId:'thread'}};
  function App(){return <InboxView attention={{items:[item],unread:0,error:'',refresh:async()=>{},markRead:async()=>{},markUnread:async()=>{}}} onOpenThread={()=>{}}/>;}
  const root=createRoot(document.getElementById('root'));root.render(<App/>);window.hide=()=>root.unmount();
 `},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'stub-css',setup(plugin){plugin.onLoad({filter:/\.css$/},()=>({loader:'js',contents:'export {}'}));}}]})).outputFiles[0]!.text;
 const browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})}),page=await browser.newPage();
 type TickWindow=Window&{intervals:Set<unknown>;hide:()=>void};
 try{
  await page.clock.install();
  await page.setContent('<div id="root"></div>');await page.addScriptTag({content:script});
  await page.waitForFunction(()=>document.querySelector('time')?.textContent==='1m'
    && (window as unknown as TickWindow).intervals.size===1,undefined,{timeout:10_000,polling:50});
  await page.clock.runFor(61_000);
  await page.waitForFunction(()=>document.querySelector('time')?.textContent==='2m',undefined,{timeout:10_000,polling:50});
  await page.evaluate(()=>(window as unknown as TickWindow).hide());
  expect(await page.evaluate(()=>(window as unknown as TickWindow).intervals.size)).toBe(0);
  await page.clock.runFor(60_000);
  expect(await page.evaluate(()=>(window as unknown as TickWindow).intervals.size)).toBe(0);
 }finally{await browser.close();}
},30000);
it('names the unread badge for assistive tech and announces the error strip assertively',()=>{
 const mark=vi.fn(async()=>{});
 const badge=renderToStaticMarkup(createElement(InboxView,{attention:{items:[],unread:2,error:'',refresh:async()=>{},markRead:mark,markUnread:mark},onOpenThread:()=>{}}));
 expect(badge).toContain('aria-label="2 unread"');expect(badge).toContain('aria-live="polite"');
 const strip=renderToStaticMarkup(createElement(InboxView,{attention:{items:[],unread:0,error:'Could not reach the inbox',refresh:async()=>{},markRead:mark,markUnread:mark},onOpenThread:()=>{}}));
 expect(strip).toContain('class="agent-inbox-error"');expect(strip).toContain('data-tone="danger"');expect(strip).toContain('role="alert"');expect(strip).toContain('Could not reach the inbox');
 const reconnect=renderToStaticMarkup(createElement(InboxView,{attention:{items:[],unread:0,error:'Inbox is reconnecting…',refresh:async()=>{},markRead:mark,markUnread:mark},onOpenThread:()=>{}}));
 expect(reconnect).toContain('data-tone="info"');expect(reconnect).toContain('role="status"');
});

it('keeps the open unread-filter row pinned after auto-mark-read until it is dismissed',async()=>{
 const {build}=await import('esbuild'),{chromium}=await import('@playwright/test');
 const script=(await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
  import {InboxView} from './apps/web/src/InboxView';
  function App(){
   const [read,setRead]=useState(false);
   const item={id:'item',threadId:'thread',kind:'thread-completed',title:'Completed task',summary:'Synthetic result',state:'completed',read,actionable:false,createdAt:'2026-11-06T00:00:00Z',updatedAt:'2026-11-06T00:00:00Z',popupDismissed:false,notificationKey:'item:completed',destination:{threadId:'thread'}};
   return <InboxView attention={{items:[item],unread:read?0:1,error:'',refresh:async()=>{},markRead:async()=>setRead(true),markUnread:async()=>setRead(false)}} onOpenThread={()=>{}}/>;
  }
  createRoot(document.getElementById('root')).render(<App/>);
 `},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'stub-css',setup(plugin){plugin.onLoad({filter:/\.css$/},()=>({loader:'js',contents:'export {}'}));}}]})).outputFiles[0]!.text;
 const browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})}),page=await browser.newPage();
 try{
  await page.clock.install();
  await page.setContent('<div id="root"></div>');await page.addScriptTag({content:script});
  await page.getByRole('combobox',{name:'Inbox filter'}).click();
  await page.getByRole('option',{name:'Unread'}).click();
  const row=page.getByRole('button',{name:'Completed task, Finished, unread'});
  await row.click();
  await page.clock.runFor(700);
  expect(await page.getByRole('button',{name:'Completed task, Finished'}).count()).toBe(1);
  expect(await page.locator('.inbox-subject-title').textContent()).toBe('Completed task');
  expect(await page.getByText('Select an item').count()).toBe(0);
  await page.keyboard.press('Escape');
  expect(await page.getByRole('button',{name:'Completed task, Finished'}).count()).toBe(0);
  expect(await page.getByText('Nothing matches').count()).toBe(1);
 }finally{await browser.close();}
},30000);
