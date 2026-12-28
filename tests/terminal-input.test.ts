import {beforeAll,describe,expect,it,vi} from 'vitest';
import type {Page} from '@playwright/test';
import {sendTerminalInput,type TerminalInputTarget} from '../apps/web/src/terminal-input.ts';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';

function view(){
 const calls:{data:string;resolve:()=>void;reject:(error:unknown)=>void}[]=[],onSent=vi.fn(),onError=vi.fn();let ended=false;
 const target:TerminalInputTarget={send:data=>new Promise<void>((resolve,reject)=>{calls.push({data,resolve,reject});}),onSent,onError,ended:()=>ended};
 return {target,calls,onSent,onError,end:()=>{ended=true;}};
}
const settled=()=>new Promise(done=>setTimeout(done,0));

it('sends one request at a time and joins the keys that wait',async()=>{
 const {target,calls,onSent}=view();
 for(const key of 'enough')sendTerminalInput('order',key,target);
 expect(calls.map(call=>call.data)).toEqual(['e']);
 calls[0]!.resolve();await settled();
 expect(calls.map(call=>call.data)).toEqual(['e','nough']);
 calls[1]!.resolve();await settled();
 expect(calls).toHaveLength(2);expect(onSent).toHaveBeenCalledTimes(2);
});

it('drops what waits after a failure so half a command never runs, then accepts new keys',async()=>{
 const {target,calls,onError}=view();
 sendTerminalInput('failure','del ',target);sendTerminalInput('failure','old.txt\r',target);
 calls[0]!.reject(new Error('gone'));await settled();
 expect(calls).toHaveLength(1);expect(onError).toHaveBeenCalledOnce();
 sendTerminalInput('failure','x',target);expect(calls[1]!.data).toBe('x');calls[1]!.resolve();await settled();
});

it('drops what waits once the terminal has ended',async()=>{
 const {target,calls,onError,end}=view();
 sendTerminalInput('ended','a',target);sendTerminalInput('ended','b\r',target);end();
 calls[0]!.resolve();await settled();expect(calls).toHaveLength(1);expect(onError).not.toHaveBeenCalled();
});

it('keeps the order when a new view of the same terminal types behind the old one',async()=>{
 const first=view(),second=view();
 sendTerminalInput('views','g',first.target);sendTerminalInput('views','it ',first.target);sendTerminalInput('views','status\r',second.target);
 expect(second.calls).toHaveLength(0);first.calls[0]!.resolve();await settled();
 expect(second.calls.map(call=>call.data)).toEqual(['it status\r']);second.calls[0]!.resolve();await settled();
});

it('splits a large paste without cutting a character',async()=>{
 const {target,calls}=view(),text='a'+'🙂'.repeat(20_000);
 sendTerminalInput('paste',text,target);
 for(let index=0;index<calls.length;index++){expect(calls[index]!.data).not.toMatch(/[\ud800-\udbff]$/);calls[index]!.resolve();await settled();}
 expect(calls.length).toBeGreaterThan(1);expect(calls.map(call=>call.data).join('')).toBe(text);
 // Every character can grow to six bytes in JSON; the host reads at most 128 KB.
 expect(Math.max(...calls.map(call=>call.data.length))*6).toBeLessThan(128*1024);
});

const fixture=`
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {WorkspaceSurfaceBody} from './apps/web/src/WorkspaceSurfaceBody';
import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
const w=window;w.inputs=[];w.owners=[];w.added=[];
const json=body=>new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json'}});
w.fetch=async(url,init)=>{
 const path=String(url),body=init&&init.body?JSON.parse(init.body):null;
 if(path.includes('/bootstrap'))return json({csrfToken:'t'});
 if(!path.includes('/api/terminals'))return json({});
 if(path.endsWith('/api/terminals'))w.owners.push(body.threadId);
 if(body&&body.type==='input'){w.inputs.push(body.data);if(w.inputs.length===1)await new Promise(done=>{w.release=done;});}
 const id=body&&body.terminalId||decodeURIComponent(path.split('/terminals/')[1].split(/[/?]/)[0]),text='hello from the shell';
 return json({id,projectId:'p',threadId:'parent',output:path.includes('cursor=')?'':text,start:path.includes('cursor=')?text.length:0,cursor:text.length,exited:false,exitCode:null});
};
const snapshot={threads:[{id:'parent',title:'Main chat',projectId:'p'},{id:'side',title:'Side',projectId:'p',sideParentId:'parent'}],artifacts:[],data:[],resources:[],operations:[],settings:{},activeThreadId:'side'};
function Fixture(){const [shown,setShown]=useState(true);w.show=setShown;return shown&&<WorkspaceSurfaceBody kind="terminal" binding={{authority:{kind:'local'},threadId:'side'}} snapshot={snapshot} preferences={DEFAULT_PREFERENCES} refresh={async()=>{}} excerptComposer={{projectId:'p',threadId:'side',addExcerpt:async excerpt=>{w.added.push(excerpt.threadId);}}}/>;}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;
interface Probe{inputs:string[];owners:string[];added:string[];release():void;show(shown:boolean):void}
const probe=<T,>(page:Page,read:(value:Probe)=>T)=>page.evaluate(`(${read.toString()})(window)`) as Promise<T>;

describe('the terminal of a side chat',()=>{
 const browser=bundledBrowserFixture(fixture,{closeTimeout:45_000});let page:Page;
 // The terminal keeps its id in localStorage, which a blank page does not have.
 beforeAll(async()=>{
  page=await browser.browser.newPage();
  await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<style>.xterm-host{width:600px;height:300px}</style><div id="root"></div>'}));
  await page.goto('http://localhost/');await page.addScriptTag({content:browser.script});
  await page.locator('.xterm-rows').getByText('hello').waitFor();
 },60_000);

 it('is the one of its parent, says so, and gives a selection to the side chat',async()=>{
  expect(await probe(page,value=>value.owners)).toEqual(['parent']);
  expect(await page.getByText('Shared with “Main chat”').count()).toBe(1);
  await page.locator('.xterm-helper-textarea').focus();await page.keyboard.press('Control+Shift+A');
  await page.getByRole('button',{name:'Add selection to prompt'}).click();
  await expect.poll(()=>probe(page,value=>value.added)).toEqual(['side']);
 });

 it('sends the whole typed line when the view closes during the first request',async()=>{
  await page.locator('.xterm-helper-textarea').focus();await page.keyboard.type('git status');await page.keyboard.press('Enter');
  await expect.poll(()=>probe(page,value=>value.inputs)).toEqual(['g']);
  await probe(page,value=>value.show(false));await expect.poll(()=>page.locator('.xterm').count()).toBe(0);
  await probe(page,value=>value.release());
  await expect.poll(()=>probe(page,value=>value.inputs.join(''))).toBe('git status\r');
 });
});
