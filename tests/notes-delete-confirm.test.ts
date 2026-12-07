import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {createBundledBrowser} from './fixtures/bundled-browser.ts';
import type {Browser,Page} from '@playwright/test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryNote,TaskMemory} from '../apps/web/src/TaskMemory.tsx';
import type {TaskMemory as Note,Snapshot} from '../packages/contracts';

const note:Note={id:'n1',threadId:'t1',key:'date-format',content:'Use ISO dates.',revision:3,author:'user',updatedAt:''};
const saved=(extra:{confirmingDelete?:boolean;onDisarmDelete?:()=>void}={})=>renderToStaticMarkup(createElement(MemoryNote,{note,threadId:'t1',...extra}));

describe('Notes delete confirmation markup',()=>{
 it('renders the trash icon with the Forget aria-label when not confirming',()=>{
  const html=saved();
  expect(html).toContain('aria-label="Forget date-format"');
  expect(html).toContain('icon-button');
  expect(html).not.toContain('memory-delete-confirm');
 });
 it('swaps in an inline confirm labeled with the note key when armed',()=>{
  const html=saved({confirmingDelete:true,onDisarmDelete:()=>{}});
  expect(html).toContain('class="memory-delete-confirm"');
  expect(html).toContain('aria-label="Confirm forget date-format"');
  expect(html).toContain('Forget “date-format”?');
  expect(html).not.toContain('aria-label="Forget date-format"');
 });
 it('keeps the Save note button unchanged while confirming',()=>{
  expect(saved({confirmingDelete:true})).toContain('Save note');
 });
 it('keeps the trash icon as the delete affordance in the full panel',()=>{
  const snapshot={memory:[note]} as Snapshot;
  const html=renderToStaticMarkup(createElement(TaskMemory,{snapshot,threadId:'t1'}));
  expect(html).toContain('aria-label="Forget date-format"');
 });
});

const fixture=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {TaskMemory} from './apps/web/src/TaskMemory';
const note={id:'n1',threadId:'t1',key:'date-format',content:'Use ISO dates.',revision:3,author:'user',updatedAt:''};
window.__commands=[];
window.fetch=(input,init)=>{
 const url=String(input);
 if(url.startsWith('/api/bootstrap'))return Promise.resolve(new Response(JSON.stringify({csrfToken:'fixture'}),{status:200,headers:{'Content-Type':'application/json'}}));
 if(url.startsWith('/api/commands')){
  const body=JSON.parse(String(init&&init.body||'{}'));window.__commands.push(body);
  return Promise.resolve(new Response(JSON.stringify({commandId:body.id,result:null,seq:1}),{status:200,headers:{'Content-Type':'application/json'}}));
 }
 return Promise.resolve(new Response(JSON.stringify({error:{code:'NOT_FOUND',message:'not found'}}),{status:404,headers:{'Content-Type':'application/json'}}));
};
createRoot(document.getElementById('root')).render(<TaskMemory snapshot={{memory:[note]}} threadId="t1"/>);
`;

describe('Notes delete confirmation interaction',()=>{
 let browser:Browser,script:string;
 beforeAll(async()=>{({browser,script}=await createBundledBrowser(fixture));});
 afterAll(async()=>{await browser?.close();});
 async function openPage():Promise<Page>{
  const page=await browser.newPage();
  await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
  await page.goto('http://localhost/');
  await page.addScriptTag({content:script});
  await page.waitForSelector('button[aria-label="Forget date-format"]:not([disabled])');
  return page;
 }
 const trash='button[aria-label="Forget date-format"]';

 it('requires a second click before any delete command is sent',async()=>{
  const page=await openPage();
  try{
   await page.click(trash);
   await page.waitForSelector('.memory-delete-confirm');
   expect(await page.evaluate(()=>(window as unknown as {__commands:unknown[]}).__commands.length)).toBe(0);
   expect(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label'))).toBe('Confirm forget date-format');
  }finally{await page.close();}
 });
 it('warns that forgetting a dirty note discards unsaved changes',async()=>{
  const page=await openPage();
  try{
   await page.fill('textarea','Unsaved edit.');
   await page.click(trash);
   const confirm=page.locator('.memory-delete-confirm');
   await confirm.waitFor();
   expect(await confirm.textContent()).toBe('Forget “date-format” and discard unsaved changes?');
   expect(await confirm.getAttribute('aria-label')).toBe('Confirm forget date-format and discard unsaved changes');
  }finally{await page.close();}
 });
 it('sends memory.delete only from the confirm step',async()=>{
  const page=await openPage();
  try{
   await page.click(trash);
   await page.click('.memory-delete-confirm');
   await page.waitForFunction(()=>(window as unknown as {__commands:unknown[]}).__commands.length===1);
   const commands=await page.evaluate(()=>(window as unknown as {__commands:{type:string;payload:unknown}[]}).__commands);
   expect(commands[0].type).toBe('memory.delete');
   expect(commands[0].payload).toEqual({key:'date-format',baseRevision:3});
  }finally{await page.close();}
 });
 it('Escape disarms the confirm and returns focus to the trash button',async()=>{
  const page=await openPage();
  try{
   await page.click(trash);
   await page.waitForSelector('.memory-delete-confirm');
   await page.keyboard.press('Escape');
   await page.waitForSelector(trash);
   expect(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label'))).toBe('Forget date-format');
   expect(await page.locator('.memory-delete-confirm').count()).toBe(0);
  }finally{await page.close();}
 });
 it('clicking away disarms the confirm without deleting',async()=>{
  const page=await openPage();
  try{
   await page.click(trash);
   await page.waitForSelector('.memory-delete-confirm');
   await page.click('textarea');
   await page.waitForSelector(trash);
   expect(await page.locator('.memory-delete-confirm').count()).toBe(0);
   expect(await page.evaluate(()=>(window as unknown as {__commands:unknown[]}).__commands.length)).toBe(0);
  }finally{await page.close();}
 });
 it('an abandoned confirm auto-resets',async()=>{
  const page=await openPage();
  try{
   await page.click(trash);
   await page.waitForSelector('.memory-delete-confirm');
   await page.waitForSelector(trash,{timeout:6500});
   expect(await page.locator('.memory-delete-confirm').count()).toBe(0);
   expect(await page.locator('.task-memory > span[role=status]').innerText()).toBe('Forget cancelled; the note is unchanged.');
  }finally{await page.close();}
 });
});
