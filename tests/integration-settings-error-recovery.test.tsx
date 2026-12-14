import {describe, expect, it} from 'vitest';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';

const enoent="ENOENT: no such file or directory, lstat 'C:/fixture/graphify/bin'";
const fixture=`import React from 'react';import {createRoot} from 'react-dom/client';import {IntegrationSettings} from './apps/web/src/IntegrationSettings';
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const integration={id:'biome',name:'Biome',version:'1.0.0',state:'error',installed:true,enabled:true,error:${JSON.stringify(enoent)},capabilities:{mcp:true,skills:[],commands:[],hooks:[]}};
window.fetch=(input)=>{const url=String(input);if(url.includes('/api/bootstrap'))return Promise.resolve(json({csrfToken:'fixture'}));if(url.includes('/api/integrations'))return Promise.resolve(json({integrations:[integration]}));return Promise.resolve(json({},404));};
function Harness(){return <IntegrationSettings/>}
createRoot(document.getElementById('root')).render(<Harness/>);`;

describe('integration settings error recovery (#1301 UI-003)',()=>{
 const fixturePage=bundledBrowserFixture(fixture);
 it('shows plain-language guidance instead of the raw system error',async()=>{
  const page=await fixturePage.open();
  const guidance=page.locator('.integration-error .error-text');
  await expect.poll(()=>guidance.count()).toBe(1);
  const text=(await guidance.textContent())??'';
  expect(text).toContain('missing');
  expect(text).not.toContain('ENOENT');
 });
 it('keeps the raw diagnostic behind a details disclosure and offers recheck',async()=>{
  const page=await fixturePage.open();
  await expect.poll(()=>page.locator('.integration-error').count()).toBe(1);
  const details=page.locator('.integration-error-details');
  expect(await details.count()).toBe(1);
  expect((await details.textContent())??'').toContain('ENOENT');
  expect(await page.locator('.integration-error-details summary').count()).toBe(1);
  expect(await page.locator('.integration-recheck').count()).toBe(1);
 });
});
