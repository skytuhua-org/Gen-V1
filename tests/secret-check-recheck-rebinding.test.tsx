import {describe,expect,it} from 'vitest';
import {type Browser} from '@playwright/test';
import {createBundledBrowser,openBundledPage} from './fixtures/bundled-browser.ts';

// #4136 item 2 — re-check revision rebinding: when a re-scan is requested after
// edits, the sheet must rebind to the current revision rather than the
// render-time one. The stale fence dead-ends on REVISION_CHANGED server-side;
// the rebound scan provably reflects current content while keeping the race
// fence intact.

const fixture=`import React from 'react';
import {createRoot} from 'react-dom/client';
import {SecretCheckSheet} from './apps/web/src/SecretCheckSheet';
const w=window as unknown as {calls:{method:string;url:string;body?:string}[]};
w.calls=[];
const originalFetch=window.fetch.bind(window);
window.fetch=(input:RequestInfo|URL,init?:RequestInit)=>{
 const url=String(input);
 w.calls.push({method:init?.method??'GET',url,body:typeof init?.body==='string'?init.body:undefined});
 if(url.includes('/api/bootstrap')){
  return Promise.resolve(new Response(JSON.stringify({csrfToken:'test-csrf'}),{status:200,headers:{'content-type':'application/json'}}));
 }
 if(url.includes('/api/projects/p1/git?')){
  return Promise.resolve(new Response(JSON.stringify({revision:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',head:'head2-fresh',branch:'main',files:[],gitWrite:true}),{status:200,headers:{'content-type':'application/json'}}));
 }
 if(url.includes('/secret-scan')&&!url.includes('approve')){
  return Promise.resolve(new Response(JSON.stringify({scanId:'scan-fresh',result:{version:1,rulesVersion:2,scope:'commit',findings:[],skipped:[],incomplete:false}}),{status:200,headers:{'content-type':'application/json'}}));
 }
 return originalFetch(input,init);
};
const scan={
 scanId:'scan-stale',
 result:{
  findings:[{id:'f1',path:'src/alpha.ts',line:12,ruleLabel:'Generic API key',confidence:'high',preview:'const key = "aa…"',fingerprint:'fp1'}],
  skipped:[],
  incomplete:false,
 },
};
createRoot(document.getElementById('root')!).render(<SecretCheckSheet
 open={true}
 onClose={()=>{}}
 projectId="p1"
 threadId="t1"
 scope="commit"
 action="commit"
 initialScan={scan}
 preflightInput={{revision:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'}}
 onRetry={async(...args)=>{(window as unknown as {retry:unknown}).retry=args;}}
/>);
`;

describe('secret-check re-check revision rebinding (#4136 item 2)',()=>{
 let browser:Browser,script:string;
 it('re-check fetches fresh git status and preflights with the current revision, not the render-time one',async()=>{
  ({browser,script}=await createBundledBrowser(fixture));
  const page=await openBundledPage(browser,script);
  try{
   const recheckButton=page.getByRole('button',{name:/Re-check/});
   await expect.poll(()=>recheckButton.count()).toBe(1);
   await recheckButton.click();
   // Wait for the scan POST to complete.
   await expect.poll(async()=>page.evaluate(()=>(window as unknown as {calls:{method:string;url:string;body?:string}[]}).calls.filter(c=>c.url.includes('/secret-scan')).length)).toBe(1);
   const calls=await page.evaluate(()=>(window as unknown as {calls:{method:string;url:string;body?:string}[]}).calls);
   // Positive: the fresh git status was consulted before scanning.
   const gitIndex=calls.findIndex(c=>c.method==='GET'&&c.url.includes('/api/projects/p1/git'));
   const scanIndex=calls.findIndex(c=>c.url.includes('/secret-scan'));
   expect(gitIndex).toBeGreaterThanOrEqual(0);
   expect(scanIndex).toBeGreaterThan(gitIndex);
   // Positive: the preflight carries the fresh revision.
   const scanBody=JSON.parse(calls[scanIndex]!.body??'{}') as {revision?:string};
   expect(scanBody.revision).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
   // Negative: the stale render-time revision is never sent.
   expect(scanBody.revision).not.toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
   // Positive: a clean fresh scan advances the sheet to the clean phase.
   await expect.poll(async()=>page.getByText('No secrets found').count()).toBe(1);
   // The commit names the version that was just checked, not the refused one.
   await page.getByRole('button',{name:'Commit',exact:true}).click();
   await expect.poll(async()=>page.evaluate(()=>(window as unknown as {retry?:unknown[]}).retry)).toEqual([undefined,{revision:'b'.repeat(64),head:'head2-fresh'}]);
  }finally{
   await browser.close();
  }
 },120000);
});
