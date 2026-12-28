import { describe, expect, it } from 'vitest';
import { bundledBrowserFixture } from './fixtures/bundled-browser.ts';

const enoent = "ENOENT: no such file or directory, lstat 'C:/fixture/graphify/bin'";
const fixture = `import React from 'react';import {createRoot} from 'react-dom/client';import {IntegrationSettings} from './apps/web/src/IntegrationSettings';
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const integration={id:'biome',name:'Biome',version:'1.0.0',state:'error',installed:true,enabled:true,error:${JSON.stringify(enoent)},capabilities:{mcp:true,skills:[],commands:[],hooks:[]}};
window.__failInventory=false;
window.fetch=(input)=>{const url=String(input);if(url.includes('/api/bootstrap'))return Promise.resolve(json({csrfToken:'fixture'}));if(url.includes('/api/integrations'))return window.__failInventory?Promise.resolve(json({error:{message:'Synthetic failure'}},500)):Promise.resolve(json({integrations:[integration]}));return Promise.resolve(json({},404));};
createRoot(document.getElementById('root')).render(<IntegrationSettings/>);`;

describe('integration settings error recovery', () => {
  const fixturePage = bundledBrowserFixture(fixture);
  it('shows plain-language guidance and Try again instead of raw system errors', async () => {
    const page = await fixturePage.open();
    const guidance = page.locator('.settings-row .error-text');
    await expect.poll(() => guidance.count()).toBe(1);
    const text = (await guidance.textContent()) ?? '';
    expect(text).toContain('missing');
    expect(text).not.toContain('ENOENT');
    expect(await page.getByRole('button', { name: 'Try again', exact: true }).count()).toBe(1);
  });
  it('shows an error with Try again when the inventory fails to load and recovers on Try again', async () => {
    const page = await fixturePage.open();
    await page.evaluate(() => { (window as unknown as { __failInventory: boolean }).__failInventory = true; });
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect.poll(() => page.locator('.integration-error').count()).toBe(1);
    await page.evaluate(() => { (window as unknown as { __failInventory: boolean }).__failInventory = false; });
    await page.locator('.integration-error').getByRole('button', { name: 'Try again', exact: true }).click();
    await expect.poll(() => page.locator('.integration-error').count()).toBe(0);
    await expect.poll(() => page.getByRole('switch', { name: 'Biome', exact: true }).count()).toBe(1);
  });
});
