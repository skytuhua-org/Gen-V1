import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {type Browser} from '@playwright/test';
import {safeExternalHttpsLinkLabel,safeExternalHttpsUrl} from '../apps/web/src/CiFailurePanel.tsx';
import {createBundledBrowser,openBundledPage} from './fixtures/bundled-browser.ts';

const unsafe=['javascript:alert(1)','data:text/html,<script>alert(1)</script>','file:///etc/passwd','http://example.com/log','HtTp://example.com/log','https://user:pass@example.com/log','https://',' https://example.com/log ','https://example.com/white space'];

describe('safe external URL validation',()=>{
 it('preserves exact valid HTTPS strings without embedding credentials',()=>{
  const valid='https://example.com/reports/build-1?x=1#log';
  expect(safeExternalHttpsUrl(valid)).toBe(valid);
  expect(safeExternalHttpsLinkLabel(valid)).toBe('Open external details');
  expect(safeExternalHttpsLinkLabel('https://github.com/example/fixture/pull/1')).toBe('Open on GitHub');
  expect(safeExternalHttpsLinkLabel('https://actions.github.com/example')).toBe('Open on GitHub');
  expect(safeExternalHttpsLinkLabel('https://evilgithub.com/example')).toBe('Open external details');
 });
 it('rejects unsafe, malformed, non-HTTPS, credentialed, and whitespace-bearing strings',()=>{
  for(const value of [...unsafe,''])expect(safeExternalHttpsUrl(value)).toBeUndefined();
 });
});

const fixture=`import React from 'react';import {createRoot} from 'react-dom/client';import {CiCheckLogDisclosure,CiMessageChip} from './apps/web/src/CiFailurePanel';
const valid='https://example.com/reports/build-1?x=1#log';
const githubValid='https://github.com/example/fixture/checks/123?x=1#result';
const unsafe=['javascript:alert(1)','data:text/html,<script>alert(1)</script>','file:///etc/passwd','http://example.com/log','HtTp://example.com/log','https://user:pass@example.com/log','https://',' https://example.com/log ','https://example.com/white space'];
const job=(id,url)=>({id,checkName:'Tests '+id,workflowName:'CI',failedStep:null,conclusion:'FAILURE',url,excerpt:'line',errorLines:[],truncated:false});
const failure={repo:'example/fixture',number:12,headOid:'a',localHead:'b',jobs:[job('safe',valid),job('github',githubValid),...unsafe.map((url,index)=>job('unsafe'+index,url))]};
createRoot(document.getElementById('root')).render(<><CiMessageChip failure={failure}/><section aria-label="External checks">{[valid,githubValid,...unsafe].map((url,index)=><div data-external-row={index} key={index}><CiCheckLogDisclosure checkName="check" checkState="fail" detailsUrl={url} repo="example/fixture" failures={{}}/></div>)}</section></>);`;

describe('rendered external CI links',()=>{
 let browser:Browser,script:string;
 beforeAll(async()=>{({browser,script}=await createBundledBrowser(fixture));});
 afterAll(async()=>{await browser?.close();});
 it('renders only validated HTTPS anchors and preserves their exact href text',async()=>{
  const page=await openBundledPage(browser,script);
  try{
   await page.getByRole('button',{name:/Failing CI/}).click();
   const valid='https://example.com/reports/build-1?x=1#log',githubValid='https://github.com/example/fixture/checks/123?x=1#result';
   await expect.poll(()=>page.locator('a').count()).toBe(4);
   expect(await page.locator('a').evaluateAll(links=>links.map(link=>({href:link.getAttribute('href'),target:link.getAttribute('target'),rel:link.getAttribute('rel'),label:link.textContent})))).toEqual([
    {href:valid,target:'_blank',rel:'noreferrer',label:'Open external details'},
    {href:githubValid,target:'_blank',rel:'noreferrer',label:'Open on GitHub'},
    {href:valid,target:'_blank',rel:'noreferrer',label:'Open external details'},
    {href:githubValid,target:'_blank',rel:'noreferrer',label:'Open on GitHub'},
   ]);
  }finally{await page.close();}
 });
});
