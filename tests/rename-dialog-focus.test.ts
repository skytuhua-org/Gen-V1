import {expect,it} from 'vitest';
import {useBundledBrowserServer} from './fixtures/bundled-browser-server.ts';

const browserFixture=useBundledBrowserServer(`
  import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
  import {Modal} from './packages/ui-shell/Modal.tsx';
  const api=window;const kind=new URLSearchParams(location.search).get('kind');
  function App(){
   const [open,setOpen]=useState(kind!=='closed');
   const input=useRef(null),selected=useRef(false);
   api.openDialog=()=>{selected.current=false;setOpen(true);};
   if(kind==='rename')return <Modal open={open} title="Rename thread" initialFocusRef={input} onClose={()=>setOpen(false)}>
    <label>Thread name<input ref={el=>{input.current=el;if(el&&!selected.current){selected.current=true;el.select();}}} defaultValue="Explore the component catalog"/></label>
    <button>Save name</button>
   </Modal>;
   return <Modal open={open} title="Archive thread" onClose={()=>setOpen(false)}><p>Row title</p><button>Archive</button></Modal>;
  }
  const root=createRoot(document.getElementById('root'));root.render(<App/>);
 `);

it('focuses the rename input with the full name selected on open',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(`${browserFixture.origin}/?kind=rename`);
  const state=await page.evaluate(()=>({tag:document.activeElement?.tagName,label:(document.activeElement as HTMLElement)?.getAttribute('aria-label'),start:(document.activeElement as HTMLInputElement).selectionStart,end:(document.activeElement as HTMLInputElement).selectionEnd}));
  expect(state.tag).toBe('INPUT');
  expect(state.start).toBe(0);
  expect(state.end).toBe('Explore the component catalog'.length);
 }finally{await page.close();}
});

it('keeps first-focusable behavior for dialogs without initialFocusRef',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(`${browserFixture.origin}/?kind=plain`);
  const state=await page.evaluate(()=>({tag:document.activeElement?.tagName,label:(document.activeElement as HTMLElement)?.getAttribute('aria-label')}));
  expect(state).toEqual({tag:'BUTTON',label:'Close dialog'});
 }finally{await page.close();}
});
