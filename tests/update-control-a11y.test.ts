import {expect,it} from 'vitest';
import {useBundledBrowserServer} from './fixtures/bundled-browser-server.ts';

const host=useBundledBrowserServer(`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import {UpdateControl} from './apps/web/src/UpdateControl';
  import {DesktopProvider} from './apps/web/src/desktop-context';
  const context={windowId:'main',surface:{kind:'main'},windows:[],update:{state:'idle',message:'Install Gen to receive automatic updates.'}};
  const bridge={onState:()=>()=>{},onCloseRequested:()=>()=>{}};
  const calls:string[]=[];(window as any).__calls=calls;
  const Fixture=({withUpdate}:{withUpdate:boolean})=><DesktopProvider bridge={withUpdate?{...bridge,update:async(what:string)=>{calls.push(what);return context.update;}}:bridge} context={context}><UpdateControl compact/></DesktopProvider>;
  const kind=new URLSearchParams(location.search).get('kind');
  createRoot(document.getElementById('root')).render(<Fixture withUpdate={kind==='enabled'}/>);
 `);

it('keeps the inert Update button tabbable, described and inert',async()=>{
 const page=await host.browser.newPage();try{
  await page.goto(`${host.origin}/?kind=disabled`);
  const button=page.locator('button');
  await expect.poll(()=>button.getAttribute('disabled')).toBeNull();
  expect(await button.getAttribute('aria-disabled')).toBe('true');
  await button.focus();
  expect(await page.evaluate(()=>(document.activeElement as HTMLElement).innerText)).toContain('Update');
  expect(await button.getAttribute('aria-describedby')).toBe('update-control-reason');
  expect(await page.locator('#update-control-reason').innerText()).toBe('Install Gen to receive automatic updates.');
  await button.click({force:true});
  expect(await page.evaluate(()=>(window as any).__calls.length)).toBe(0);
 }finally{await page.close();}
});

it('activates normally when an updater is available',async()=>{
 const page=await host.browser.newPage();try{
  await page.goto(`${host.origin}/?kind=enabled`);
  const button=page.locator('button');
  expect(await button.getAttribute('aria-disabled')).toBeNull();
  await button.click();
  await expect.poll(()=>page.evaluate(()=>(window as any).__calls)).toEqual(['check']);
 }finally{await page.close();}
});
