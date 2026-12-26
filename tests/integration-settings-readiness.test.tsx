import { describe, expect, it } from 'vitest';
import { bundledBrowserFixture } from './fixtures/bundled-browser.ts';

const fixture = `import React from 'react';import {createRoot} from 'react-dom/client';import {IntegrationSettings} from './apps/web/src/IntegrationSettings';
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const integration={id:'biome',name:'Biome',version:'1.0.0',state:'ready',installed:true,enabled:true,capabilities:{mcp:true,skills:['docs'],commands:[],hooks:[]}};
window.fetch=(input)=>{const url=String(input);if(url.includes('/api/bootstrap'))return Promise.resolve(json({csrfToken:'fixture'}));if(url.includes('/api/integrations'))return Promise.resolve(json({integrations:[integration]}));return Promise.resolve(json({},404));};
createRoot(document.getElementById('root')).render(<IntegrationSettings/>);`;

describe('integration settings plain list', () => {
  const fixturePage = bundledBrowserFixture(fixture);
  it('renders a plain row with name and switch', async () => {
    const page = await fixturePage.open();
    await expect.poll(() => page.getByRole('switch', { name: 'Biome', exact: true }).count()).toBe(1);
    expect(await page.getByRole('switch', { name: 'Biome', exact: true }).getAttribute('aria-checked')).toBe('true');
    expect(await page.locator('.integration-readiness').count()).toBe(0);
    expect(await page.getByText('Version 1.0.0').count()).toBe(0);
  });
});
