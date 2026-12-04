import {it} from 'vitest';
import {expect as browserExpect} from '@playwright/test';
import {useBundledBrowserServer} from './fixtures/bundled-browser-server.ts';

const browserFixture=useBundledBrowserServer(`
  import React,{startTransition,useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
  import {PluginFloatingWindow} from './apps/web/src/PluginFloatingWindow';
  const held=new Promise(()=>{});function Gate({id,hidden}){if(id==='suspended'||hidden){window.speculativeRendered=true;throw held}return null}
  function App(){const [id,setId]=useState('A'),[hidden,setHidden]=useState(false);window.switchWindow=setId;window.suspendWindow=()=>startTransition(()=>setId('suspended'));window.hideWindow=()=>flushSync(()=>setHidden(true));window.revealWindow=()=>flushSync(()=>setHidden(false));return <React.Suspense fallback={<p>Loading</p>}><span>Owner {id}</span><PluginFloatingWindow id={id} title={id}><p>Content {id}</p></PluginFloatingWindow><Gate id={id} hidden={hidden}/></React.Suspense>}
  createRoot(document.getElementById('root')).render(<App/>);
 `,{scriptPath:null,html:script=>`<div id="root"></div><script>${script}</script>`,timeout:30000,
 plugins:[{name:'synthetic-journal',setup(builder){
  builder.onResolve({filter:/plugin-frame-client$/},args=>args.importer.endsWith('PluginFloatingWindow.tsx')?{path:'journal',namespace:'fixture'}:undefined);
  builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:`
   const intents=new Map();window.fixtureJournal={};
   export const journalRead=async()=>{window.fixtureJournal.reads=(window.fixtureJournal.reads??0)+1;if(location.search.includes('hold-read'))return new Promise((resolve,reject)=>{window.fixtureJournal.resolveRead=()=>resolve({width:320,collapsed:false});window.fixtureJournal.rejectRead=()=>reject(Error('synthetic read failure'));});return {width:320,collapsed:false}};export const journalReadRetainingIntent=journalRead;
   export const journalLocalIntent=key=>intents.get(key);
   export function journalWrite(key,value){let reject;const pending=new Promise((_,fail)=>{reject=fail});const entry={value,pending,identity:{}};intents.set(key,entry);window.fixtureJournal.reject=()=>reject(Error('synthetic failure'));void pending.catch(()=>{if(intents.get(key)===entry)entry.pending=null});return pending;}
   export const registerEditorHandoff=()=>()=>{};export const retryJournalWrites=async()=>{};
  `}));
 }}]});
it('keeps B clean and restores A\'s failed layout after a late write failure',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(browserFixture.origin);await page.getByRole('button',{name:'Minimize A'}).click();await browserExpect(page.getByRole('button',{name:'Expand A'})).toBeVisible();
  await page.evaluate(()=>(window as any).switchWindow('B'));await browserExpect(page.getByRole('button',{name:'Minimize B'})).toBeVisible();
  await page.evaluate(()=>(window as any).fixtureJournal.reject());await browserExpect(page.getByRole('status')).toHaveCount(0);
  await page.evaluate(()=>(window as any).switchWindow('A'));await browserExpect(page.getByRole('button',{name:'Expand A'})).toBeVisible();await browserExpect(page.getByRole('status')).toContainText('could not be saved');
 }finally{await page.close();}
});
it('keeps the committed owner when a replacement render suspends',async()=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(browserFixture.origin);await page.getByRole('button',{name:'Minimize A'}).click();await browserExpect(page.getByRole('button',{name:'Expand A'})).toBeVisible();
  await page.evaluate(()=>(window as any).suspendWindow());await page.waitForFunction(()=>(window as any).speculativeRendered===true);
  await page.evaluate(()=>(window as any).fixtureJournal.reject());await browserExpect(page.getByRole('status')).toContainText('could not be saved');
  await browserExpect(page.getByRole('button',{name:'Expand A'})).toBeVisible();
 }finally{await page.close();}
});

it.each(['success','failure'] as const)('retains pending recovery %s through an urgent Suspense hide and reveal',async outcome=>{
 const page=await browserFixture.browser.newPage();try{
  await page.goto(browserFixture.origin+'?hold-read');await browserExpect(page.getByText('Owner A',{exact:true})).toBeVisible();
  await page.waitForFunction(()=>(window as any).fixtureJournal.reads===1);
  await page.evaluate(()=>(window as any).hideWindow());
  await browserExpect(page.getByText('Loading',{exact:true})).toBeVisible();await browserExpect(page.getByText('Owner A',{exact:true})).toBeHidden();
  await page.evaluate(async outcome=>{const journal=(window as any).fixtureJournal;journal[outcome==='success'?'resolveRead':'rejectRead']();await new Promise(resolve=>setTimeout(resolve,0));},outcome);
  await page.evaluate(()=>(window as any).revealWindow());await browserExpect(page.getByText('Owner A',{exact:true})).toBeVisible();
  await browserExpect.poll(()=>page.evaluate(()=>(window as any).fixtureJournal.reads)).toBe(1);
  if(outcome==='success'){
   await browserExpect(page.getByRole('button',{name:'Minimize A'})).toBeVisible();await browserExpect(page.getByText('Content A',{exact:true})).toBeVisible();
  }else{
   await browserExpect(page.getByRole('status')).toContainText('could not be recovered');await page.getByRole('button',{name:'Retry recovery'}).click();
   await page.waitForFunction(()=>(window as any).fixtureJournal.reads===2);await page.evaluate(()=>(window as any).fixtureJournal.resolveRead());
   await browserExpect(page.getByRole('button',{name:'Minimize A'})).toBeVisible();await browserExpect(page.getByRole('status')).toHaveCount(0);
  }
 }finally{await page.close();}
});
