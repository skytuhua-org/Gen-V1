import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {type Browser} from '@playwright/test';
import {createBundledBrowser,openBundledPage} from './fixtures/bundled-browser.ts';

const fixture=`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {CodeIntelligencePanel} from './apps/web/src/CodeIntelligencePanel';
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
window.fetchLog=[];window.fetchMeta=[];window.capabilityResolvers=[];window.failNextCapability=false;
window.resolveCapability=(index,value)=>window.capabilityResolvers[index](json(value));
window.fetch=(input,init)=>{const url=String(input);window.fetchLog.push(url);window.fetchMeta.push({url,hadSignal:!!(init&&init.signal)});if(url.includes('/api/bootstrap'))return Promise.resolve(json({csrfToken:'fixture'}));if(url.includes('/intelligence/capability')){if(window.failNextCapability){window.failNextCapability=false;return Promise.reject(new Error('synthetic refresh failure'));}return new Promise(resolve=>window.capabilityResolvers.push(resolve));}if(url.includes('/intelligence/rename'))return Promise.resolve(json({error:{code:'SYNTHETIC',message:'synthetic action failure'}},500));if(url.includes('/intelligence/problems'))return Promise.resolve(json({problems:[]}));if(url.includes('/previews'))return Promise.resolve(json({previews:[]}));return Promise.resolve(json({},404));};
function Harness(){const [thread,setThread]=useState('thread-a');window.setPanelThread=setThread;return <CodeIntelligencePanel base="/api" query={new URLSearchParams('threadId='+thread)} active={true}/>}
createRoot(document.getElementById('root')).render(<Harness/>);`;
const capability=(intelligence=false)=>({intelligence,rename:true,debugger:false,languageServers:{typescript:true,javascript:true,python:true},executionBackend:'available',debuggerBackend:false});

describe('code intelligence panel async ownership',()=>{
 let browser:Browser,script:string;
 beforeAll(async()=>{({browser,script}=await createBundledBrowser(fixture));});
 afterAll(async()=>{await browser?.close();});
 it('ignores a stale owner poll instead of fetching or publishing its data',async()=>{
  const page=await openBundledPage(browser,script);
  try{
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {capabilityResolvers:unknown[]}).capabilityResolvers.length)).toBe(1);
   await page.evaluate(()=>(window as unknown as {setPanelThread(id:string):void}).setPanelThread('thread-b'));
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {capabilityResolvers:unknown[]}).capabilityResolvers.length)).toBe(2);
   await page.evaluate(value=>(window as unknown as {resolveCapability(index:number,value:unknown):void}).resolveCapability(0,value),capability(true));await page.waitForTimeout(100);
   expect(await page.evaluate(()=>(window as unknown as {fetchLog:string[]}).fetchLog.filter((url:string)=>url.includes('/intelligence/problems')))).toEqual([]);
   await page.evaluate(value=>(window as unknown as {resolveCapability(index:number,value:unknown):void}).resolveCapability(1,value),capability(false));
   await expect.poll(()=>page.getByRole('heading',{name:'Code intelligence',exact:true}).count()).toBe(1);
  }finally{await page.close();}
 });
 it('does not start a duplicate manual refresh while one poll is in flight',async()=>{
  const page=await openBundledPage(browser,script);
  try{
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {capabilityResolvers:unknown[]}).capabilityResolvers.length)).toBe(1);
   await page.evaluate(value=>(window as unknown as {resolveCapability(index:number,value:unknown):void}).resolveCapability(0,value),capability(false));
   await expect.poll(()=>page.getByRole('button',{name:'Refresh',exact:true}).count()).toBe(1);
   await page.getByRole('button',{name:'Refresh',exact:true}).click();
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {capabilityResolvers:unknown[]}).capabilityResolvers.length)).toBe(2);
   await page.getByRole('button',{name:'Refresh',exact:true}).click();await page.waitForTimeout(100);
   expect(await page.evaluate(()=>(window as unknown as {capabilityResolvers:unknown[]}).capabilityResolvers.length)).toBe(2);
  }finally{await page.close();}
 });
 it('keeps refresh and diagnostics mounted when an action fails',async()=>{
  const page=await openBundledPage(browser,script);
  try{
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {capabilityResolvers:unknown[]}).capabilityResolvers.length)).toBe(1);
   await page.evaluate(value=>(window as unknown as {resolveCapability(index:number,value:unknown):void}).resolveCapability(0,value),capability(false));
   await expect.poll(()=>page.getByLabel('Rename plan ID').count()).toBe(1);
   await page.getByLabel('Rename plan ID').fill('plan-1');await page.getByRole('button',{name:'Inspect journal',exact:true}).click();
   await expect.poll(()=>page.getByText('synthetic action failure',{exact:true}).count()).toBe(1);
   await expect.poll(()=>page.getByRole('button',{name:'Refresh',exact:true}).count()).toBe(1);
   await expect.poll(()=>page.getByRole('heading',{name:'Problems',exact:true}).count()).toBe(1);
  }finally{await page.close();}
 });
 it('signals manual and timer polls as abort-owned requests',async()=>{
  const page=await openBundledPage(browser,script,{beforeScript:async page=>{await page.evaluate(()=>{(window as unknown as {setInterval:(callback:()=>void,ms?:number)=>number}).setInterval=(callback)=>{(window as unknown as {pollCallback:()=>void}).pollCallback=callback;return 1;};});}});
  try{
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {capabilityResolvers:unknown[]}).capabilityResolvers.length)).toBe(1);
   await page.evaluate(value=>(window as unknown as {resolveCapability(index:number,value:unknown):void}).resolveCapability(0,value),capability(false));
   await expect.poll(()=>page.getByRole('button',{name:'Refresh',exact:true}).count()).toBe(1);
   await page.getByRole('button',{name:'Refresh',exact:true}).click();
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {capabilityResolvers:unknown[]}).capabilityResolvers.length)).toBe(2);
   await page.evaluate(value=>(window as unknown as {resolveCapability(index:number,value:unknown):void}).resolveCapability(1,value),capability(false));
   await expect.poll(async()=>await page.evaluate(()=>(window as unknown as {capabilityResolvers:unknown[]}).capabilityResolvers.length)).toBe(2);
   await page.evaluate(()=>(window as unknown as {pollCallback:()=>void}).pollCallback());
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {capabilityResolvers:unknown[]}).capabilityResolvers.length)).toBe(3);
   const meta=await page.evaluate(()=>(window as unknown as {fetchMeta:{url:string;hadSignal:boolean}[]}).fetchMeta.filter(entry=>entry.url.includes('/intelligence/capability')));
   expect(meta.map(entry=>entry.hadSignal)).toEqual([true,true,true]);
  }finally{await page.close();}
 });
 it('preserves the last good panel and refresh control when a reload fails',async()=>{
  const page=await openBundledPage(browser,script);
  try{
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {capabilityResolvers:unknown[]}).capabilityResolvers.length)).toBe(1);
   await page.evaluate(value=>(window as unknown as {resolveCapability(index:number,value:unknown):void}).resolveCapability(0,value),capability(true));
   await expect.poll(()=>page.getByRole('heading',{name:'Problems',exact:true}).count()).toBe(1);
   await page.evaluate(()=>{(window as unknown as {failNextCapability:boolean}).failNextCapability=true;});
   await page.getByRole('button',{name:'Refresh',exact:true}).click();
   await expect.poll(()=>page.getByText('synthetic refresh failure',{exact:true}).count()).toBe(1);
   await expect.poll(()=>page.getByRole('heading',{name:'Problems',exact:true}).count()).toBe(1);
   await expect.poll(()=>page.getByRole('button',{name:'Refresh',exact:true}).count()).toBe(1);
  }finally{await page.close();}
 });

});
