import {afterAll,beforeAll,expect,it} from 'vitest';
import {build} from 'esbuild';
import {chromium,type Browser,type Page} from '@playwright/test';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';

let browser:Browser,server:Server,origin:string;
beforeAll(async()=>{
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {useModalRegion} from './apps/web/src/focus.ts';
  const api=window;
  function Modal({id,invoker,onClose}:{id:string;invoker?:boolean;onClose?:()=>void}){
   const ref=useRef(null),[open,setOpen]=useState(true);
   api[id+'Close']=()=>{onClose?.();setOpen(false)};
   useModalRegion(ref,open,()=>setOpen(false),'#first-'+id);
   return open?<div ref={ref} className="modal-region" id={'region-'+id} style={{position:'fixed',inset:'20%',background:'canvas'}}><button id={'first-'+id} type="button">Inside {id}</button></div>:null;
  }
  function Fixture(){
   return <>
    <button id="sibling-control" type="button">Background control</button>
    <div className="ui-toaster-host"><button id="toast-action" type="button">Toast action</button></div>
    <div id="stream-host"><span id="stream-content">streaming</span></div>
    <Modal id="outer"/><Modal id="inner"/>
   </>;
  }
  const root=createRoot(document.getElementById('root'));api.mount=()=>root.render(<Fixture/>);
 `},bundle:true,write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'}});
 server=createServer((request,response)=>{if(request.url==='/bundle.js'){response.setHeader('Content-Type','text/javascript');response.end(bundle.outputFiles[0]!.text);}else{response.setHeader('Content-Type','text/html');response.end('<!doctype html><meta charset="utf-8"><button id="invoker" type="button">Invoker</button><div id="root"></div><script src="/bundle.js"></script>');}});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 browser=await chromium.launch({headless:true});
});
afterAll(async()=>{await browser?.close();if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));});

async function mount(page:Page){
 await page.goto(origin);await page.evaluate(()=>window.mount());
 await page.waitForSelector('#region-inner');
}
const inert=(page:Page,selector:string)=>page.evaluate(sel=>{const el=document.querySelector(sel);return el?(el as HTMLElement).inert:null;},selector);

it('overlapping modals keep the background inert until the final lock releases, in either close order',async()=>{
 const page=await browser.newPage();try{
  await mount(page);
  expect(await inert(page,'#sibling-control')).toBe(true);
  // Close the outer modal first: the inner modal still owns the background.
  await page.evaluate(()=>window.outerClose());
  expect(await inert(page,'#sibling-control')).toBe(true);
  await page.evaluate(()=>window.innerClose());
  expect(await inert(page,'#sibling-control')).toBe(false);
 }finally{await page.close();}
});

it('closing the inner modal first cannot un-inert the sibling while the outer modal lives',async()=>{
 const page=await browser.newPage();try{
  await mount(page);
  await page.evaluate(()=>window.innerClose());
  expect(await inert(page,'#sibling-control')).toBe(true);
  await page.evaluate(()=>window.outerClose());
  expect(await inert(page,'#sibling-control')).toBe(false);
 }finally{await page.close();}
});

it('a pre-inerted sibling keeps its original inert state after all modals close',async()=>{
 const page=await browser.newPage();try{
  await page.goto(origin);
  await page.evaluate(()=>{
   const extra=document.createElement('aside');extra.id='pre-inert';extra.inert=true;document.body.prepend(extra);
   window.mount();
  });
  await page.waitForSelector('#region-inner');
  await page.evaluate(()=>{window.innerClose();window.outerClose();});
  expect(await inert(page,'#pre-inert')).toBe(true);
  expect(await inert(page,'#sibling-control')).toBe(false);
 }finally{await page.close();}
});

it('the toaster host stays interactive while modals are open',async()=>{
 const page=await browser.newPage();try{
  await mount(page);
  expect(await inert(page,'.ui-toaster-host')).toBe(false);
  // The action is operable: it can receive focus and activation while the
  // modals are open, and focus containment does not yank it back.
  await page.evaluate(()=>{(document.getElementById('toast-action') as HTMLElement).focus();});
  await page.waitForTimeout(50);
  expect(await page.evaluate(()=>document.activeElement?.id)).toBe('toast-action');
  const clicked=await page.evaluate(()=>{let n=0;const b=document.getElementById('toast-action')!;b.addEventListener('click',()=>n++);b.click();return n;});
  expect(clicked).toBe(1);
 }finally{await page.close();}
});

it('a hidden invoker is skipped in favor of the safe shell fallback on close',async()=>{
 const page=await browser.newPage();try{
  await page.goto(origin);
  await page.locator('#invoker').focus();
  await page.evaluate(()=>window.mount());
  await page.waitForSelector('#region-inner');
  // Hide the invoker while both modals are open, then close everything.
  await page.evaluate(()=>{(document.getElementById('invoker') as HTMLElement).style.display='none';window.innerClose();window.outerClose();});
  await page.waitForTimeout(50);
  const active=await page.evaluate(()=>({id:document.activeElement?.id??'',tag:document.activeElement?.tagName??''}));
  expect(active.id).not.toBe('invoker');
 }finally{await page.close();}
});

it('new direct-child siblings added after opening become inert; deep streaming mutations do not disturb the locks',async()=>{
 const page=await browser.newPage();try{
  await mount(page);
  // Deep mutation inside the streaming host: locks must survive untouched.
  await page.evaluate(()=>{for(let i=0;i<20;i++){const s=document.createElement('span');s.textContent='token';document.getElementById('stream-content')!.append(s);}});
  await page.waitForTimeout(80);
  expect(await inert(page,'#sibling-control')).toBe(true);
  // A new top-level sibling appearing after the initial walk is still covered.
  await page.evaluate(()=>{const late=document.createElement('div');late.id='late-sibling';document.body.append(late);});
  await page.waitForTimeout(80);
  expect(await inert(page,'#late-sibling')).toBe(true);
  expect(await inert(page,'.ui-toaster-host')).toBe(false);
 }finally{await page.close();}
});
