import {test,expect} from '@playwright/test';
const fixtureRoot=encodeURI('/@fs/'+process.cwd().replaceAll('\\','/'));
test.beforeEach(async({page})=>{
 await page.route('**/code-intelligence-check*',route=>route.fulfill({contentType:'text/html',body:`<html><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${fixtureRoot}/tests/e2e/code-intelligence-fixture.tsx');</script></body></html>`}));
 await page.goto('/code-intelligence-check');
});
test('supported code intelligence surface separates problems previews navigation rename recovery and debugger effects',async({page})=>{
 await expect(page.getByRole('region',{name:'Code intelligence'})).toBeVisible();
 await expect(page.getByRole('region',{name:'Problems'})).toContainText('Introduced');await expect(page.getByText('new error')).toBeVisible();await expect(page.getByText('existing warning')).toBeVisible();
 await expect(page.getByRole('region',{name:'Edit previews'})).toContainText('Not applied');
 await page.getByLabel('File',{exact:true}).fill('src/a.ts');await page.getByLabel('Line',{exact:true}).fill('1');await page.getByLabel('Column',{exact:true}).fill('7');await page.getByLabel('New name',{exact:true}).fill('beta');
 await page.getByRole('button',{name:'Review rename'}).click();await expect(page.getByRole('region',{name:'Rename review'})).toContainText('- alpha');await expect(page.getByRole('region',{name:'Rename review'})).toContainText('+ beta');
 await page.getByRole('button',{name:'Prepare one rename approval'}).click();await expect(page.getByText(/Approve operation operation-one/)).toBeVisible();
 await page.getByRole('button',{name:'Navigate using the file and position above'}).click();await expect(page.getByRole('region',{name:'Semantic navigation'}).getByText('/project/a.ts')).toBeVisible();
 await page.getByRole('button',{name:'Inspect journal'}).click();await expect(page.getByRole('list',{name:'Rename journal result'})).toContainText('Unchanged');
 await page.getByRole('button',{name:'Run recovery'}).click();await expect(page.getByRole('list',{name:'Rename journal result'})).toContainText('Conflict');
 await page.getByLabel('Rename plan ID',{exact:true}).fill('00000000-0000-4000-8000-000000000000');await expect(page.getByRole('list',{name:'Rename journal result'})).toBeHidden();
 const debug=page.getByRole('region',{name:'Debugger'});await expect(debug).toContainText('Inspect');await expect(debug).toContainText('Run / Continue / Step');
 await expect(debug.getByRole('button',{name:'Run'})).toBeDisabled();await expect(debug.getByRole('button',{name:'Threads'})).toBeDisabled();
});

test('rejects malformed problem evidence before rendering',async({page})=>{
 await page.goto('/code-intelligence-check?malformedProblems=1');
 await expect(page.getByRole('region',{name:'Code intelligence'})).toContainText('The code intelligence response is invalid.');
});
