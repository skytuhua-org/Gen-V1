import {test,expect} from '@playwright/test';
import {BOOT_TIMEOUT,warmApp} from './app-ready';
const fixture='/@fs/'+process.cwd().replaceAll('\\','/')+'/tests/e2e/frontend-refinement-fixture.tsx';
test.beforeAll(async({browser,baseURL})=>{await warmApp(browser,baseURL);});
test.beforeEach(async({page})=>{
 await page.route('**/frontend-refinement-check',route=>route.fulfill({contentType:'text/html',body:`<html data-theme="dark"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${encodeURI(fixture)}');</script></body></html>`}));
 await page.goto('/frontend-refinement-check');await expect(page.getByLabel('Fixture conversation')).toBeVisible({timeout:BOOT_TIMEOUT});
});
test('native conversation scrollbar preserves scroll position and outside draft during updates',async({page})=>{
 const scroll=page.getByLabel('Fixture conversation');
 expect(await scroll.evaluate(node=>getComputedStyle(node).scrollbarWidth)).toBe('thin');
 await expect(page.locator('.chat-scroll-indicator')).toHaveCount(0);
 await scroll.evaluate(node=>{node.scrollTop=120;});
 const saved=await scroll.evaluate(node=>node.scrollTop);
 await page.getByRole('button',{name:'Grow transcript'}).click();
 await expect.poll(()=>scroll.evaluate(node=>node.scrollTop)).toBe(saved);
 await page.getByRole('textbox',{name:'Outside draft'}).fill('Keep this draft');
 await page.getByRole('button',{name:'Grow transcript'}).click();
 await expect(page.getByRole('textbox',{name:'Outside draft'})).toHaveValue('Keep this draft');
});
