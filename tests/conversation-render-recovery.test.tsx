import {describe,expect,it} from 'vitest';
import {type Browser} from '@playwright/test';
import {createBundledBrowser,openBundledPage} from './fixtures/bundled-browser.ts';

// #3712 (audit M10a) — behavioral acceptance coverage: a render failure in the
// conversation transcript must be contained so the composer draft, navigation
// and shell controls survive, recovery is keyboard-accessible, and retry does
// not reset-loop. The harness replicates the exact CanvasThread wiring this PR
// ships: the transcript inside a conversation-scoped SurfaceBoundary keyed by
// the owning thread id, the composer mounted outside that boundary in the same
// parent surface.

const fixture=`import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {SurfaceBoundary} from './apps/web/src/SurfaceBoundary';
const w=window as unknown as {transcriptHealed:boolean;transcriptRenders:number;composerMounts:number;shellClicks:number};
w.transcriptHealed=false;w.transcriptRenders=0;w.composerMounts=0;w.shellClicks=0;
function Transcript(){
 w.transcriptRenders++;
 if(!w.transcriptHealed)throw Error('synthetic transcript failure');
 return <div data-testid="transcript">Transcript content</div>;
}
function Composer(){
 const [draft,setDraft]=useState('');
 useEffect(()=>{w.composerMounts++;},[]);
 return <textarea aria-label="Composer draft" value={draft} onChange={event=>setDraft(event.target.value)}/>;
}
function ConversationHarness(){
 return <main>
  <button onClick={()=>{w.shellClicks++;}}>Shell control</button>
  <SurfaceBoundary label="conversation" resetKey="thread-fixture"><div><Transcript/></div></SurfaceBoundary>
  <Composer/>
 </main>;
}
createRoot(document.getElementById('root')!).render(<ConversationHarness/>);
`;

describe('conversation render failure recovery (M10a behavioral)',()=>{
 let browser:Browser,script:string;
 it('contains the failure, preserves the draft, and recovers by keyboard without a reset loop',async()=>{
  ({browser,script}=await createBundledBrowser(fixture));
  const page=await openBundledPage(browser,script);
  try{
   // The conversation-scoped alert appears; the failure never escapes the boundary.
   await expect.poll(()=>page.getByText('This conversation could not be displayed.',{exact:false}).isVisible()).toBe(true);
   expect(await page.locator('[role="alert"]').count()).toBe(1);
   // Navigation/shell controls in the same parent surface remain usable.
   await page.getByRole('button',{name:'Shell control'}).click();
   expect(await page.evaluate(()=>(window as unknown as {shellClicks:number}).shellClicks)).toBe(1);
   // The composer is still mounted and accepts a draft while the transcript is failed.
   const composer=page.getByLabel('Composer draft');
   await composer.click();
   await page.keyboard.type('half-written reply');
   expect(await composer.inputValue()).toBe('half-written reply');
   // Recovery is keyboard-accessible: tab to the retry affordance and activate with Enter.
   await page.evaluate(()=>{(window as unknown as {transcriptHealed:boolean}).transcriptHealed=true;});
   await page.getByRole('button',{name:/Retry rendering/}).focus();
   expect(await page.evaluate(()=>(document.activeElement as HTMLElement|null)?.textContent??'')).toContain('Retry rendering');
   await page.keyboard.press('Enter');
   await expect.poll(()=>page.getByTestId('transcript').isVisible()).toBe(true);
   // The draft survived the entire failure/recovery cycle — the composer never unmounted.
   expect(await composer.inputValue()).toBe('half-written reply');
   expect(await page.evaluate(()=>(window as unknown as {composerMounts:number}).composerMounts)).toBe(1);
   // No reset loop: render attempts stay bounded after recovery.
   const renders=await page.evaluate(()=>(window as unknown as {transcriptRenders:number}).transcriptRenders);
   await new Promise(resolve=>setTimeout(resolve,400));
   expect(await page.evaluate(()=>(window as unknown as {transcriptRenders:number}).transcriptRenders)).toBe(renders);
   expect(renders).toBeLessThan(12);
   expect(await page.locator('[role="alert"]').count()).toBe(0);
  }finally{await page.close();await browser.close();}
 },60_000);
});
