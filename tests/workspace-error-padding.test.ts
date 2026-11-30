import {readFileSync} from 'fs';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {chromium,type Browser,type Page} from '@playwright/test';

describe('workspace panel .error-text padding (#1743)',()=>{
 let browser:Browser,page:Page;
 beforeAll(async()=>{
  browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})});
  page=await browser.newPage();
  const css=readFileSync('apps/web/src/styles.css','utf8')+readFileSync('apps/web/src/workspace-tools.css','utf8');
  await page.setContent('<aside class="workspace-right"><p class="error-text" id="panel-err">Failed.</p><div class="workspace-panel-content"><p class="error-text" id="content-err">Failed.</p><div class="live-review"><p class="error-text" id="review-err">Failed.</p></div><div class="inner"><p class="error-text" id="nested-err">Failed.</p></div></div></aside>');
  await page.addStyleTag({content:css});
 });
 afterAll(async()=>{await browser?.close();});

 it('direct panel and content errors get the panel inset',async()=>{
  for(const id of ['panel-err','content-err','review-err']){
   const style=await page.locator('#'+id).evaluate(element=>getComputedStyle(element));
   expect(style.paddingLeft).toBe('12px');
   expect(style.paddingRight).toBe('12px');
   expect(style.paddingTop).toBe('8px');
   expect(style.lineHeight).toBe('18px');
   expect(style.marginLeft).toBe('0px');
  }
 });

 it('nested errors inside unrelated wrappers are unaffected',async()=>{
  const style=await page.locator('#nested-err').evaluate(element=>getComputedStyle(element));
  expect(style.paddingLeft).toBe('0px');
 });
});
