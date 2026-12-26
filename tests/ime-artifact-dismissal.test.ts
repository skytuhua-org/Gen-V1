import {expect,it} from 'vitest';
import {expect as browserExpect,type Page,type Locator} from '@playwright/test';
import {useBundledBrowserServer} from './fixtures/bundled-browser-server.ts';


const composing=[{name:'native',key:'Escape',isComposing:true,keyCode:27},{name:'legacy',key:'Escape',isComposing:false,keyCode:229}];
const browserFixture=useBundledBrowserServer(`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {useModalRegion} from './apps/web/src/focus.ts';
  import {FloatingWindow} from './apps/web/src/FloatingWindow.tsx';
  const api=window;api.regionCloses=0;api.popupClosed=0;
  const query=new URLSearchParams(location.search),kind=query.get('kind'),mode=query.get('mode');
  function Region(){const ref=useRef(null),[open,setOpen]=useState(true),[popup,setPopup]=useState(true);useModalRegion(ref,open,()=>{api.regionCloses++;setOpen(false)},'#outer-editor');return open?<section ref={ref} className="artifact" id="region"><textarea id="outer-editor" aria-label="Outer editor" defaultValue="Retained draft"/>{kind==='hierarchy'&&popup?<section data-escape-scope id="popup" onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();api.popupClosed++;setPopup(false)}}}><textarea aria-label="Popup editor" defaultValue="Retained draft"/></section>:null}</section>:null}
  function Floating(){const [open,setOpen]=useState(true);return <FloatingWindow id="ime-floating" title="IME floating" open={open} escapeBehavior={mode==='collapse'?'collapse':'close'} minimizeOnly={mode==='minimize'} onClose={()=>{api.regionCloses++;setOpen(false)}}><textarea aria-label="Floating editor" defaultValue="Retained draft"/></FloatingWindow>}
  const root=createRoot(document.getElementById('root'));api.dispose=()=>root.unmount();
  api.mount=()=>root.render(kind==='floating'?<Floating/>:<Region/>);
`,{scriptContentType:'text/javascript',htmlContentType:'text/html',html:'<!doctype html><meta charset="utf-8"><button id="prior">Prior focus</button><aside id="already-inert" inert>Previously inert</aside><div id="root"></div><script src="/bundle.js"></script>',jsx:'transform'});
async function mount(page:Page,kind:string,mode='close'){
 await page.goto(`${browserFixture.origin}/?kind=${kind}&mode=${mode}`);await page.locator('#prior').focus();await page.evaluate(()=>window.mount());
}
async function retain(page:Page,editor:Locator,event:typeof composing[number]){
 await editor.focus();
 await editor.evaluate((element,event)=>{window.retainedEditor=element;element.dispatchEvent(new KeyboardEvent('keydown',{...event,bubbles:true,cancelable:true}));},event);
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())));
 expect(await page.evaluate(()=>window.regionCloses)).toBe(0);
 await browserExpect(editor).toBeVisible();await browserExpect(editor).toHaveValue('Retained draft');
 expect(await editor.evaluate(element=>element===window.retainedEditor&&element===document.activeElement)).toBe(true);
}
for(const event of composing){
 it(`modal capture preserves composing Escape (${event.name})`,async()=>{
  const page=await browserFixture.newPage();await mount(page,'modal');const editor=page.getByRole('textbox',{name:'Outer editor'});await retain(page,editor,event);await browserExpect(page.locator('#region')).toBeVisible();await editor.press('Escape');expect(await page.evaluate(()=>window.regionCloses)).toBe(1);
 });
 for(const mode of ['close','collapse','minimize'])it(`floating owners preserve composing Escape (${event.name}, ${mode})`,async()=>{
  const page=await browserFixture.newPage();
   await mount(page,'floating',mode);const editor=page.getByRole('textbox',{name:'Floating editor'});await retain(page,editor,event);
   const owner=page.locator('[data-floating-id="ime-floating"]');await browserExpect(owner).toHaveAttribute('data-collapsed','false');await editor.press('Escape');
   if(mode==='close'){expect(await page.evaluate(()=>window.regionCloses)).toBe(1);await browserExpect(owner).toBeHidden();}else{
    await browserExpect(owner).toHaveAttribute('data-collapsed','true');expect(await page.evaluate(()=>window.regionCloses)).toBe(0);
    await page.keyboard.press('Escape');expect(await page.evaluate(()=>window.regionCloses)).toBe(mode==='collapse'?1:0);
   }

 });
}
it('hierarchy fixture delegates nested scope and restores focus/inert on region disposal',async()=>{
 const page=await browserFixture.newPage();
  await mount(page,'hierarchy');await browserExpect(page.locator('#region')).toBeVisible();
  expect(await page.locator('#prior').evaluate(element=>(element as HTMLElement).inert)).toBe(true);
  await page.getByRole('textbox',{name:'Popup editor'}).press('Escape');expect(await page.evaluate(()=>window.popupClosed)).toBe(1);expect(await page.evaluate(()=>window.regionCloses)).toBe(0);
  await page.evaluate(()=>window.dispose());await browserExpect(page.locator('#prior')).toBeFocused();
  expect(await page.locator('#prior').evaluate(element=>(element as HTMLElement).inert)).toBe(false);expect(await page.locator('#already-inert').evaluate(element=>(element as HTMLElement).inert)).toBe(true);
  await page.evaluate(()=>{const replacement=document.createElement('textarea');replacement.id='replacement';replacement.value='Retained draft';document.getElementById('root')!.append(replacement);replacement.focus();});await page.locator('#replacement').press('Escape');
  expect(await page.evaluate(()=>window.regionCloses)).toBe(0);await browserExpect(page.locator('#replacement')).toBeFocused();await browserExpect(page.locator('#replacement')).toHaveValue('Retained draft');
});
