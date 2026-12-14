import {describe,expect,it} from 'vitest';
import {type Browser} from '@playwright/test';
import {createBundledBrowser,openBundledPage} from './fixtures/bundled-browser.ts';

// #4136 item 3 — keyboard row activation: each finding row must be focusable
// and activatable with Enter/Space (and pointer activation on the row surface)
// so keyboard users can jump to the offending file/line without a pointer.
// Nested action buttons keep their own behavior and never double-trigger the
// row jump.

const fixture=`import React from 'react';
import {createRoot} from 'react-dom/client';
import {SecretCheckSheet} from './apps/web/src/SecretCheckSheet';
const w=window as unknown as {jumps:{path:string;line:number}[];copies:number};
w.jumps=[];w.copies=0;
const scan={
 scanId:'scan-fixture',
 result:{
  findings:[
   {id:'f1',path:'src/alpha.ts',line:12,ruleLabel:'Generic API key',confidence:'high',preview:'const key = "aa…"',fingerprint:'fp1'},
   {id:'f2',path:'src/beta.ts',line:77,ruleLabel:'Private key block',confidence:'medium',preview:'-----BEGIN…',fingerprint:'fp2'},
  ],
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
 preflightInput={{revision:'rev1'}}
 onRetry={async()=>{}}
 onShowChanges={location=>{w.jumps.push(location??{path:'',line:0});}}
/>);
`;

describe('secret-check finding row keyboard activation (#4136 item 3)',()=>{
 let browser:Browser,script:string;
 it('rows are focusable and activatable with Enter and Space, passing the finding location',async()=>{
  ({browser,script}=await createBundledBrowser(fixture));
  const page=await openBundledPage(browser,script);
  try{
   const row1=page.getByRole('listitem',{name:/Generic API key in src\/alpha\.ts line 12/});
   const row2=page.getByRole('listitem',{name:/Private key block in src\/beta\.ts line 77/});
   await expect.poll(()=>row1.count()).toBe(1);
   // Rows are in the tab order.
   expect(await row1.getAttribute('tabindex')).toBe('0');
   expect(await row2.getAttribute('tabindex')).toBe('0');
   // Enter activates with the exact finding location.
   await row1.focus();
   await page.keyboard.press('Enter');
   // Space activates the other row.
   await row2.focus();
   await page.keyboard.press(' ');
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {jumps:{path:string;line:number}[]}).jumps.length)).toBe(2);
   const jumps=await page.evaluate(()=>(window as unknown as {jumps:{path:string;line:number}[]}).jumps);
   expect(jumps).toEqual([{path:'src/alpha.ts',line:12},{path:'src/beta.ts',line:77}]);
   // Pointer activation on the row surface jumps too.
   await row1.click({position:{x:4,y:4}});
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {jumps:unknown[]}).jumps.length)).toBe(3);
   // The copy-location nested button must not double-trigger the row jump.
   await page.getByRole('button',{name:'Copy location src/alpha.ts line 12'}).click();
   await new Promise(resolve=>setTimeout(resolve,200));
   expect(await page.evaluate(()=>(window as unknown as {jumps:unknown[]}).jumps.length)).toBe(3);
   // The open-location nested button passes the same location as the row.
   await page.getByRole('button',{name:'Open location src/beta.ts line 77'}).click();
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {jumps:unknown[]}).jumps.length)).toBe(4);
   const last=(await page.evaluate(()=>(window as unknown as {jumps:{path:string;line:number}[]}).jumps))[3];
   expect(last).toEqual({path:'src/beta.ts',line:77});
  }finally{await page.close();await browser.close();}
 },60_000);

 it('rows are not focusable or activatable when no jump target exists',async()=>{
  const noJumpFixture=fixture.replace(/^ onShowChanges=.*$/m,'');
  expect(noJumpFixture).not.toContain('onShowChanges');
  ({browser,script}=await createBundledBrowser(noJumpFixture));
  const page=await openBundledPage(browser,script);
  try{
   const row1=page.getByRole('listitem',{name:/Generic API key/});
   await expect.poll(()=>row1.count()).toBe(1);
   expect(await row1.getAttribute('tabindex')).toBeNull();
  }finally{await page.close();await browser.close();}
 },60_000);
});
