import {describe, expect, it} from 'vitest';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';

const fixture=`import React from 'react';import {createRoot} from 'react-dom/client';import {IntegrationSettings} from './apps/web/src/IntegrationSettings';
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const integration={id:'biome',name:'Biome',version:'1.0.0',state:'ready',installed:true,enabled:true,capabilities:{mcp:true,skills:['docs'],commands:[],hooks:[]}};
window.fetch=(input)=>{const url=String(input);if(url.includes('/api/bootstrap'))return Promise.resolve(json({csrfToken:'fixture'}));if(url.includes('/api/integrations'))return Promise.resolve(json({integrations:[integration]}));return Promise.resolve(json({},404));};
function Harness(){return <IntegrationSettings/>}
createRoot(document.getElementById('root')).render(<Harness/>);`;

describe('integration settings readiness presentation (#1301 UI-005)',()=>{
 const fixturePage=bundledBrowserFixture(fixture);
 it('renders the readiness state outside the integration name heading',async()=>{
  const page=await fixturePage.open();
  const readiness=page.locator('.integration-readiness');
  await expect.poll(()=>readiness.count()).toBe(1);
  await expect.poll(async()=>(await readiness.textContent())??'').toContain('ready');
  const heading=page.locator('.settings-row-copy h2');
  await expect.poll(async()=>(await heading.textContent())??'').toContain('Biome');
  expect(await heading.locator('.integration-readiness').count()).toBe(0);
  expect((await heading.textContent())?.includes('ready')).toBe(false);
 });
 it('does not render the legacy inline availability span inside the heading',async()=>{
  const page=await fixturePage.open();
  await expect.poll(()=>page.locator('.integration-readiness').count()).toBe(1);
  expect(await page.locator('.settings-row-copy h2 .availability').count()).toBe(0);
 });
});
