import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {type Browser,type Page} from '@playwright/test';
import {createBundledBrowser,openBundledPage} from './fixtures/bundled-browser.ts';
const fixture=`import React from 'react';import {createRoot} from 'react-dom/client';import {SideChat} from './apps/web/src/SideChat';const parent={id:'parent',status:'ready'};const side={id:'side-b',sideParentId:'parent',title:'Side B',status:window.fixtureSideStatus??'ready',runId:window.fixtureSideRunId??null,createdAt:'2026-01-01'};const handle={current:null};window.askSide=content=>handle.current.ask(content);createRoot(document.getElementById('root')).render(<SideChat ref={instance=>{handle.current=instance;}} parent={parent} snapshot={{threads:[side],messages:[],settings:{theme:'dark',modelId:'model',preferences:{}}}} modelId={window.fixtureModelId??'model'} open onClose={()=>{}} refresh={async()=>{}}/>);`;
const stubs:Record<string,string>={
 journal:`const records=new Map(),listeners=new Map();let calls=0;const event=value=>window.sideEvents?.push(value),notify=(key,value)=>listeners.get(key)?.forEach(listener=>listener(value));export const journalRead=async key=>{event('read:'+key);if(window.holdJournalRead)return new Promise(()=>{});return records.get(key)?.value??'';};export const journalSubscribe=(key,listener)=>{let items=listeners.get(key);if(!items)listeners.set(key,items=new Set());items.add(listener);return()=>{items.delete(listener);};};export const journalGeneration=key=>window.instantJournal?records.get(key)?.generation:'';export const journalReadRecord=async key=>window.instantJournal?records.get(key):{generation:'g',value:'old draft'};export const journalCompareAndSwap=async(key,generation,value)=>{event('cas:'+key+':'+generation+':'+value);if(window.failJournalCas)throw Error('journal clear failed');if(!window.instantJournal)return true;const current=records.get(key);if(current?.generation!==generation)return false;records.set(key,{value,generation:generation+'-cleared'});notify(key,value);return true;};export const journalWrite=(key,value)=>new Promise((resolve,reject)=>{calls++;window.journalWriteCalls=calls;event('write:'+key+':'+value);if(window.instantJournal){const generation='w'+calls;records.set(key,{value,generation});notify(key,value);resolve(generation);return;}if(calls===1)window.rejectOld=()=>reject(Error('old draft failed'));else if(calls===2)window.releaseMigration=()=>resolve('g2');else window.rejectTransfer=()=>reject(Error('destination draft failed'));});`,
 float:`import React from 'react';export function FloatingWindow({children}){return <section>{children}</section>}`,
 select:`import React from 'react';export function Select({options,onValueChange,...props}){return <select {...props} onChange={event=>onValueChange(event.target.value)}>{options.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select>}`,
 api:`export const command=async(type)=>{window.sideEvents?.push('command:'+type);if(window.holdCommand===type)return new Promise((resolve,reject)=>{window.releaseCommand=()=>resolve({result:type==='thread.create'?{id:'side-b'}:{}});window.rejectCommand=cause=>reject(cause);});if(window.failCommand===type)throw Error('command failed');return type==='thread.create'?{result:{id:'side-b'}}:{result:{}};};`,
 localstore:`export const storageKeyFor={sideSelected:id=>'side-selected:'+id,journalPending:key=>'journal-pending:'+key};export const readString=()=>window.initialSelectedSide??null;export const writeString=()=>true;export const writeJson=()=>true;export const readJson=(key,fallback)=>fallback;export const remove=()=>true;`,
 messages:`export const useThreadMessages=()=>({messages:[]});`,
 markdown:`import React from 'react';export const Markdown=()=>null;`,
};
describe('side draft error ownership',()=>{
 let browser:Browser,script:string;
 beforeAll(async()=>{({browser,script}=await createBundledBrowser(fixture,{plugins:[{name:'side-fixture',setup(b){b.onResolve({filter:/^(\.\/api|\.\/journal|\.\/local-store|\.\/FloatingWindow|\.\/thread-messages|\.\/Markdown|\.\.\/\.\.\/\.\.\/packages\/ui-shell\/Select)$/},args=>({path:args.path.endsWith('/api')?'api':args.path.endsWith('Select')?'select':args.path.endsWith('journal')?'journal':args.path.endsWith('local-store')?'localstore':args.path.endsWith('FloatingWindow')?'float':args.path.endsWith('thread-messages')?'messages':'markdown',namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},args=>({contents:stubs[args.path],loader:'tsx',resolveDir:process.cwd()}));}}]}));});
 afterAll(async()=>{await browser?.close();});
 it('keeps errors from typing during migration with the destination owner',async()=>{const page=await openBundledPage(browser,script);try{const input=page.getByRole('textbox',{name:'Side question'});await expect.poll(()=>input.isEnabled()).toBe(true);await input.fill('first question');await input.press('Enter');await expect.poll(()=>page.evaluate(()=>typeof window.releaseMigration)).toBe('function');await input.fill('newer destination draft');await page.evaluate(()=>{window.releaseMigration();});await expect.poll(()=>page.getByLabel('Side conversation history').inputValue()).toBe('side-b');await page.evaluate(()=>{window.rejectTransfer();});await expect.poll(()=>page.getByText('destination draft failed',{exact:true}).count()).toBe(1);}finally{await page.close();}});

 it('does not write the imperative draft when send preconditions fail',async()=>{const page=await openBundledPage(browser,script,{beforeScript:async target=>{await target.evaluate(()=>{(window as unknown as {fixtureModelId?:string}).fixtureModelId='';});}});try{const input=page.getByRole('textbox',{name:'Side question'});await expect.poll(()=>input.isEnabled()).toBe(true);await expect(page.evaluate(()=>(window as unknown as {askSide(content:string):Promise<void>}).askSide('question'))).rejects.toThrow('Choose an available model');expect(await input.inputValue()).toBe('');expect(await page.evaluate(()=>(window as unknown as {journalWriteCalls?:number}).journalWriteCalls??0)).toBe(0);}finally{await page.close();}});
 it('still reports a failure for the current draft owner',async()=>{const page=await openBundledPage(browser,script);try{const input=page.getByRole('textbox',{name:'Side question'});await expect.poll(()=>input.isEnabled()).toBe(true);await input.fill('current draft');await page.evaluate(()=>{window.rejectOld();});await expect.poll(()=>page.getByText('old draft failed',{exact:true}).count()).toBe(1);}finally{await page.close();}});
 for(const backToA of [false,true])it(`does not show an old draft error after ${backToA?'A to B to A':'A to B'}`,async()=>{const page=await openBundledPage(browser,script);try{const input=page.getByRole('textbox',{name:'Side question'});await expect.poll(()=>input.isEnabled()).toBe(true);await input.fill('old draft');await page.getByLabel('Side conversation history').selectOption('side-b');await expect.poll(()=>input.inputValue()).toBe('');if(backToA){await page.getByLabel('Side conversation history').selectOption('');await expect.poll(()=>input.inputValue()).toBe('');}await page.evaluate(()=>{window.rejectOld();});await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));expect(await page.getByText('old draft failed',{exact:true}).count()).toBe(0);}finally{await page.close();}});
 const openInstant=(setup='')=>openBundledPage(browser,script,{beforeScript:async target=>{await target.evaluate("window.instantJournal=true;window.sideEvents=[]");if(setup)await target.evaluate(setup);}});
 const eventsIn=async(page:Page)=>page.evaluate(()=>(window as unknown as {sideEvents?:string[]}).sideEvents??[]);
 it('writes a valid selected-side draft before exactly one successful clear',async()=>{
  const page=await openInstant("window.initialSelectedSide='side-b'");
  try{
   const input=page.getByRole('textbox',{name:'Side question'});await expect.poll(()=>input.isEnabled()).toBe(true);await input.fill('valid question');await input.press('Enter');
   await expect.poll(()=>input.inputValue()).toBe('');
   const events=await eventsIn(page),write=events.indexOf('write:side-draft:parent:side-b:valid question'),send=events.indexOf('command:message.send'),clear=events.findIndex(event=>event.startsWith('cas:side-draft:parent:side-b:w1:'));
   expect(write).toBeGreaterThanOrEqual(0);expect(send).toBeGreaterThan(write);expect(clear).toBeGreaterThan(send);expect(events.filter(event=>event==='command:message.send')).toHaveLength(1);expect(events.filter(event=>event.startsWith('cas:side-draft:parent:side-b:'))).toHaveLength(1);
  }finally{await page.close();}
 });
 it('does not write or send before the saved draft is ready',async()=>{
  const page=await openInstant("window.holdJournalRead=true");
  try{
   const input=page.getByRole('textbox',{name:'Side question'});await expect.poll(()=>input.isDisabled()).toBe(true);
   await expect(page.evaluate(()=>(window as unknown as {askSide(content:string):Promise<void>}).askSide('question'))).rejects.toThrow('saved side draft is still opening');
   const events=await eventsIn(page);expect(events.some(event=>event.startsWith('write:')||event.startsWith('command:')||event.startsWith('cas:'))).toBe(false);
  }finally{await page.close();}
 });
 it('does not overwrite the current draft while the side response is busy',async()=>{
  const page=await openInstant("window.initialSelectedSide='side-b';window.fixtureSideStatus='working';window.fixtureSideRunId='run'");
  try{
   const input=page.getByRole('textbox',{name:'Side question'});await expect.poll(()=>input.isEnabled()).toBe(true);await input.fill('saved draft');
   await expect(page.evaluate(()=>(window as unknown as {askSide(content:string):Promise<void>}).askSide('question'))).rejects.toThrow('Wait for this side response');
   expect(await input.inputValue()).toBe('saved draft');const events=await eventsIn(page);expect(events.filter(event=>event.startsWith('write:'))).toHaveLength(1);expect(events.some(event=>event.startsWith('command:')||event.startsWith('cas:'))).toBe(false);
  }finally{await page.close();}
 });
 it('keeps the draft intact when the final journal clear fails',async()=>{
  const page=await openInstant("window.initialSelectedSide='side-b';window.failJournalCas=true");
  try{
   const input=page.getByRole('textbox',{name:'Side question'});await expect.poll(()=>input.isEnabled()).toBe(true);await input.fill('valid question');await input.press('Enter');
   await expect.poll(async()=>page.getByText('journal clear failed',{exact:true}).count()).toBe(1);expect(await input.inputValue()).toBe('valid question');
   const events=await eventsIn(page);expect(events.indexOf('write:side-draft:parent:side-b:valid question')).toBeGreaterThanOrEqual(0);expect(events.indexOf('command:message.send')).toBeGreaterThanOrEqual(0);expect(events.some(event=>event.startsWith('cas:side-draft:parent:side-b:w1:'))).toBe(true);
  }finally{await page.close();}
 });
 it('does not clear a newer draft written while sending is in flight',async()=>{
  const page=await openInstant("window.initialSelectedSide='side-b';window.holdCommand='message.send'");
  try{
   const input=page.getByRole('textbox',{name:'Side question'});await expect.poll(()=>input.isEnabled()).toBe(true);await input.fill('first');await input.press('Enter');
   await expect.poll(async()=>(await eventsIn(page)).includes('command:message.send')).toBe(true);await input.fill('first newer');await page.evaluate(()=>(window as unknown as {releaseCommand():void}).releaseCommand());
   await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));expect(await input.inputValue()).toBe('first newer');
   const events=await eventsIn(page);expect(events.filter(event=>event.startsWith('write:side-draft:parent:side-b:'))).toHaveLength(2);expect(events.some(event=>event.startsWith('cas:side-draft:parent:side-b:w1:'))).toBe(true);expect(events.some(event=>event.startsWith('cas:side-draft:parent:side-b:w2:'))).toBe(false);
  }finally{await page.close();}
 });

});
