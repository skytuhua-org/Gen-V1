import {beforeAll,afterAll,describe,expect,it} from 'vitest';
import {build} from 'esbuild';
import {chromium,expect as browserExpect,type Browser,type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

describe.runIf(process.env.GEN_SPLIT_RENDERER_BROWSER==='1')('split renderer browser interaction',()=>{
let browser:Browser,script:string,css:string;
const fixture=`
import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {WorkspaceSplitLayout} from './apps/web/src/WorkspaceSplitLayout.tsx';
import {ChatView} from './packages/ui-shell/ChatView.tsx';
import {createSplitWorkspaceLayout,applySplitWorkspaceCommand} from './packages/core/split-workspace-layout.ts';
let initial=createSplitWorkspaceLayout('test-layout');
initial=applySplitWorkspaceCommand(initial,'view.open',{view:{id:'one',kind:'thread',binding:{authority:{kind:'local'},threadId:'one'}}});
initial=applySplitWorkspaceCommand(initial,'pane.split',{paneId:'pane-main',newPaneId:'right',splitId:'columns',axis:'horizontal',view:{id:'two',kind:'thread',binding:{authority:{kind:'local'},threadId:'two'}}});
window.mounts={};window.commands=[];window.editorChoices=[];window.dockCalls=[];window.flushRejected=false;window.deferEditorChoice=false;window.failDock=false;
function Editor({id,active}){const[value,setValue]=useState('');useEffect(()=>{window.mounts[id]=(window.mounts[id]||0)+1;},[]);const body=<div><label>{id}<input aria-label={'Draft '+id} value={value} onChange={e=>setValue(e.target.value)}/></label><iframe title={'Frame '+id} srcDoc='<input value="same renderer"/>'/><span>{active?'visible':'hidden'}</span></div>;return window.useChatHeader?<ChatView enabled={false} header={<strong>Thread {id}</strong>} actions={<button aria-label={'Find '+id}>Find</button>}>{body}</ChatView>:body;}
function Fixture({onDrop=true}){const[layout,setLayout]=useState(initial),authoritative=useRef(initial);authoritative.current=layout;window.currentLayout=layout;window.issue=(type,payload)=>setLayout(current=>{const next=applySplitWorkspaceCommand(current,type,payload);authoritative.current=next;return next;});window.replaceLayout=()=>{const next=createSplitWorkspaceLayout('replacement-layout');authoritative.current=next;setLayout(next);};const detach=async(view)=>{window.issue('view.park',{viewId:view.id});};const restore=async(view)=>{window.issue('view.move',{viewId:view.id,paneId:'pane-main'});};return <WorkspaceSplitLayout layout={layout} showHistory={false} floating={window.floatRects??(window.enableFloat?Object.fromEntries(layout.parkedViewIds.map(id=>[id,{x:80,y:80,width:480,height:680}])):undefined)} onDetachView={window.enableFloat?detach:undefined} onReturnFloat={window.enableFloat?restore:undefined} onDockFloat={window.enableFloat?async(view,paneId,edge,outer)=>{window.dockCalls.push({viewId:view.id,paneId,edge,outer});if(window.failDock)throw Error('Dock failed');window.issue('view.move',{viewId:view.id,paneId});}:undefined} onRaiseFloat={viewId=>{window.raiseCalls=(window.raiseCalls||[]).concat(viewId);}} emptyMainPaneId={window.emptyMain?'pane-main':undefined} editorOptions={[{id:'thread',title:'Conversation'},{id:'diff',title:'Diff'}]} onSelectEditor={async(kind,paneId)=>{window.editorChoices.push({kind,paneId});if(window.deferEditorChoice)await new Promise(resolve=>{window.finishEditorChoice=resolve;});if(window.openEditorViews)window.issue('view.open',{paneId,view:{id:'editor:'+kind,kind,binding:{authority:{kind:'local'}}}});}} onDropThread={onDrop?async()=>{window.threadDrops=(window.threadDrops||0)+1;}:undefined} title={view=>view.id} prepare={async()=>{if(window.flushRejected)throw Error('Draft flush failed. Keep this view open.');}} onCommand={async(type,payload)=>{window.commands.push({type,payload});if(window.holdFirstLayoutCommand&&window.commands.length===1)await new Promise(resolve=>{window.finishFirstLayoutCommand=resolve;});if(window.commandFault)throw Error(window.commandFault);const next=applySplitWorkspaceCommand(authoritative.current,type,payload);authoritative.current=next;setLayout(next);return next;}} renderView={(view,active)=><Editor id={view.id} active={active}/>}/>}
const host=createRoot(document.getElementById('root'));window.unmountSplit=()=>host.unmount();window.setDropEnabled=(enabled)=>host.render(<Fixture onDrop={enabled}/>);host.render(<Fixture/>);
`;
beforeAll(async()=>{
 const root=fileURLToPath(new URL('../',import.meta.url));
 const bundled=await build({stdin:{contents:fixture,resolveDir:root,sourcefile:'split-renderer-fixture.tsx',loader:'tsx'},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'},logLevel:'silent'});
 script=bundled.outputFiles[0]!.text;css=(await Promise.all(['packages/ui-shell/tokens.css','packages/ui-shell/controls.css','packages/ui-shell/popover-motion.css','apps/web/src/workspace-split.css','packages/ui-shell/chat-view.css'].map(path=>readFile(new URL('../'+path,import.meta.url),'utf8')))).join('\n').replace("@import './tokens.css';",'');
 browser=await chromium.launch({headless:true,...(process.env.GEN_TEST_BROWSER_CHANNEL?{channel:process.env.GEN_TEST_BROWSER_CHANNEL}:{})});
});
afterAll(async()=>{await browser?.close();});
async function page(headers=false){const page=await browser.newPage({viewport:{width:1440,height:900}});await page.setContent('<html><head></head><body style="margin:0"><div id="root" style="display:flex;height:100vh"></div></body></html>');await page.addStyleTag({content:'*{box-sizing:border-box}'+css});await page.evaluate(headers=>{(window as unknown as {useChatHeader:boolean}).useChatHeader=headers;},headers);await page.addScriptTag({content:'if(typeof crypto!=="undefined"&&!crypto.randomUUID)crypto.randomUUID=()=>"xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,ch=>{const r=Math.random()*16|0;return(ch==="x"?r:(r&0x3|0x8)).toString(16);})'});await page.addScriptTag({content:script});await page.getByRole('textbox',{name:'Draft one'}).waitFor({state:'visible'});return page;}
async function issue(page:Page,type:string,payload:Record<string,unknown>){await page.evaluate(({type,payload})=>(window as unknown as {issue:(type:string,payload:Record<string,unknown>)=>void}).issue(type,payload),{type,payload});}
async function pauseResizeClock(page:Page){
 const time=new Date('2026-01-01T00:00:00Z');
 await page.clock.install({time});await page.clock.pauseAt(new Date(time.getTime()+1000));
}

it('uses the shared area menu for keyboard editor selection, Escape and outside dismissal',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>window.deferEditorChoice=true);
  const trigger=tab.locator('[data-split-pane="right"]').getByLabel('Area actions',{exact:true});await trigger.click();
  expect(await tab.getByRole('menu',{name:'Area actions',exact:true}).count()).toBe(1);
  expect((await trigger.boundingBox())!.width).toBeLessThanOrEqual(34);
  const choice=tab.getByRole('menuitem',{name:'Editor: Diff',exact:true});await choice.focus();await choice.press('Enter');
  await tab.waitForFunction(()=>window.editorChoices.length===1);
  expect(await tab.evaluate(()=>window.editorChoices)).toEqual([{kind:'diff',paneId:'right'}]);
  expect(await tab.getByRole('menu').count()).toBe(0);expect(await trigger.isDisabled()).toBe(true);
  await tab.evaluate(()=>window.finishEditorChoice());
  await expect.poll(()=>trigger.evaluate(node=>node===document.activeElement)).toBe(true);
  expect(await tab.getByRole('menu').count()).toBe(0);expect(await trigger.evaluate(node=>node===document.activeElement)).toBe(true);
  await trigger.press('ArrowDown');await tab.getByRole('menu').waitFor();await tab.keyboard.press('Escape');
  await tab.waitForFunction(()=>!document.querySelector('[role="menu"][data-state="open"]')&&(document.activeElement as HTMLElement)?.getAttribute('aria-label')==='Area actions');
  expect(await tab.getByRole('menu').count()).toBe(0);expect(await trigger.evaluate(node=>node===document.activeElement)).toBe(true);
  await trigger.click();await tab.getByRole('menu').waitFor();await tab.getByRole('textbox',{name:'Draft two'}).click();await tab.waitForFunction(()=>!document.querySelector('[role="menu"][data-state="open"]'));expect(await tab.getByRole('menu').count()).toBe(0);
 }finally{await tab.close();}
});

it('merges single-thread headers, keeps multiple-view tabs, and preserves the editor DOM',async()=>{
 const tab=await page(true);try{
  const pane=tab.locator('[data-split-pane="pane-main"]');
  await browserExpect(pane.locator('.split-thread-header')).toBeVisible();
  await browserExpect(pane.getByRole('tablist')).toBeHidden();
  await browserExpect(pane.getByRole('button',{name:'Find one',exact:true})).toBeVisible();
  expect((await pane.locator('.split-pane-header').boundingBox())!.height).toBe(40);
  await pane.getByRole('button',{name:'Split or open area menu',exact:true}).focus();
  await tab.keyboard.press('Tab');await browserExpect(pane.getByRole('button',{name:'Area actions',exact:true})).toBeFocused();
  await tab.keyboard.press('Tab');await browserExpect(pane.getByRole('button',{name:'Minimize area',exact:true})).toBeFocused();
  await tab.keyboard.press('Tab');await browserExpect(pane.getByRole('button',{name:'Find one',exact:true})).toBeFocused();
  await tab.getByRole('textbox',{name:'Draft one'}).fill('Retain the live editor');
  await tab.evaluate(()=>{(window as any).savedEditor=document.querySelector('[aria-label="Draft one"]');});
  await issue(tab,'view.move',{viewId:'two',paneId:'pane-main'});
  await browserExpect(pane.getByRole('tablist')).toBeVisible();await browserExpect(pane.getByRole('tab')).toHaveCount(2);
  await issue(tab,'pane.focus',{paneId:'pane-main'});
  await tab.setViewportSize({width:500,height:270});
  await browserExpect(pane.getByRole('tablist')).toBeVisible();
  await browserExpect(pane.getByRole('combobox',{name:'Active workspace area',exact:true})).toBeVisible();
  await tab.setViewportSize({width:1440,height:900});
  await pane.getByRole('tab',{name:'one',exact:true}).click();
  await browserExpect(tab.getByRole('textbox',{name:'Draft one'})).toHaveValue('Retain the live editor');
  expect(await tab.evaluate(()=>(window as any).savedEditor===document.querySelector('[aria-label="Draft one"]'))).toBe(true);
  await issue(tab,'view.park',{viewId:'two'});
  await browserExpect(pane.getByRole('tablist')).toBeHidden();
  await pane.getByRole('button',{name:'Minimize area',exact:true}).click();
  await browserExpect(pane.getByRole('button',{name:'Restore area',exact:true})).toBeVisible();
  await pane.getByRole('button',{name:'Restore area',exact:true}).click();
  await browserExpect(pane.getByRole('button',{name:'Find one',exact:true})).toBeVisible();
  expect(await tab.evaluate(()=>(window as any).mounts)).toEqual({one:1,two:1});
 }finally{await tab.close();}
});

it('mounts a tool view opened in the empty main pane',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>window.emptyMain=true);
  await issue(tab,'view.open',{paneId:'pane-main',view:{id:'tool:files',kind:'files',binding:{authority:{kind:'local'},projectId:'p1'}}});
  await tab.locator('[data-split-view="tool:files"] span',{hasText:'visible'}).waitFor();
  expect(await tab.locator('[data-split-view="tool:files"]').evaluate(node=>getComputedStyle(node).display)).not.toBe('none');
  expect(await tab.locator('[data-split-pane="pane-main"] .split-empty').count()).toBe(0);
  await issue(tab,'view.activate',{paneId:'pane-main',viewId:'one'});
  await tab.locator('[data-split-pane="pane-main"] .split-empty').waitFor();
  expect(await tab.locator('[data-split-view="one"]').evaluate(node=>getComputedStyle(node).display)).toBe('none');
 }finally{await tab.close();}
});

it('keeps editor focus when a pending area action completes',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>window.deferEditorChoice=true);
  const trigger=tab.locator('[data-split-pane="right"]').getByLabel('Area actions',{exact:true});await trigger.click();
  await tab.getByRole('menuitem',{name:'Editor: Diff',exact:true}).click();
  await tab.waitForFunction(()=>typeof window.finishEditorChoice==='function');expect(await trigger.isDisabled()).toBe(true);
  const draft=tab.getByRole('textbox',{name:'Draft two'});await draft.fill('Keep typing during the pending action');
  await tab.evaluate(()=>window.finishEditorChoice());await expect.poll(()=>trigger.isDisabled()).toBe(false);
  expect(await draft.evaluate(node=>node===document.activeElement)).toBe(true);expect(await draft.inputValue()).toBe('Keep typing during the pending action');
 }finally{await tab.close();}
});

it('uses a shared narrow-area chooser without remounting either editor',async()=>{
 const tab=await page();try{
  await tab.getByRole('textbox',{name:'Draft one'}).fill('Retained narrow draft');
  await tab.setViewportSize({width:500,height:270});
  const trigger=tab.getByRole('combobox',{name:'Active workspace area',exact:true});await trigger.click();
  expect(await tab.locator('.split-workspace-tools').count()).toBe(0);
  expect(await trigger.locator('xpath=ancestor::*[contains(@class,"split-pane-header")]').count()).toBe(1);
  expect(await tab.getByRole('listbox',{name:'Active workspace area',exact:true}).count()).toBe(1);
  await tab.getByRole('option',{name:'one',exact:true}).click();await tab.getByRole('textbox',{name:'Draft one'}).waitFor({state:'visible'});
  expect(await tab.getByRole('textbox',{name:'Draft one'}).inputValue()).toBe('Retained narrow draft');
  expect(await tab.evaluate(()=>window.mounts)).toEqual({one:1,two:1});
 }finally{await tab.close();}
});

it('does not reopen a menu after responsive layout removes its owning pane',async()=>{
 const tab=await page();try{
  await tab.locator('[data-split-pane="pane-main"]').getByLabel('Area actions',{exact:true}).click();await tab.getByRole('menu').waitFor();
  await tab.setViewportSize({width:500,height:900});await tab.getByRole('menu').waitFor({state:'hidden'});
  await tab.setViewportSize({width:1440,height:900});await tab.waitForFunction(()=>document.querySelectorAll('[data-split-pane]').length===2);
  expect(await tab.getByRole('menu').count()).toBe(0);
 }finally{await tab.close();}
});

it('empty areas expose Choose a view to keyboard users and focus the filled tab',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{(window as unknown as {openEditorViews:boolean}).openEditorViews=true;});
  await issue(tab,'view.park',{viewId:'two'});const empty=tab.locator('[data-split-pane="right"] .split-empty');await empty.waitFor();
  expect(await empty.textContent()).toContain('Empty area');expect(await empty.textContent()).toContain('Drop a thread here, or choose a view:');
  const chooser=empty.getByRole('button',{name:'Choose a view',exact:true});await chooser.focus();expect(await chooser.evaluate(node=>node===document.activeElement)).toBe(true);expect(await chooser.getAttribute('aria-haspopup')).toBe('menu');
  await chooser.press('Enter');const menu=tab.getByRole('menu',{name:'Choose a view',exact:true});await menu.waitFor();await menu.getByRole('menuitem',{name:'Editor: Diff',exact:true}).press('Enter');
  await tab.waitForFunction(()=>(window as unknown as {editorChoices:{kind:string;paneId:string}[]}).editorChoices.some(choice=>choice.kind==='diff'&&choice.paneId==='right'));
  const active=tab.locator('[data-split-pane="right"] [role="tab"][aria-selected="true"]');await active.waitFor();expect(await active.textContent()).toContain('editor:diff');expect(await active.evaluate(node=>node===document.activeElement)).toBe(true);
  expect(await empty.count()).toBe(0);
 }finally{await tab.close();}
});

it('keeps the no-drop empty copy and adds the same chooser',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{(window as unknown as {setDropEnabled:(enabled:boolean)=>void}).setDropEnabled(false)});
  await issue(tab,'view.park',{viewId:'two'});const empty=tab.locator('[data-split-pane="right"] .split-empty');await empty.waitFor();
  expect(await empty.textContent()).toContain('Add a tool');expect(await empty.textContent()).toContain('Choose a tool from Panels or the area menu.');expect(await empty.getByRole('button',{name:'Choose a view',exact:true}).count()).toBe(1);
 }finally{await tab.close();}
});

it('keeps the empty chooser centered and wrapped in a narrow pane',async()=>{
 const tab=await page();try{
  await issue(tab,'pane.focus',{paneId:'right'});await tab.setViewportSize({width:400,height:600});await issue(tab,'view.park',{viewId:'two'});
  const empty=tab.locator('[data-split-pane="right"] .split-empty');await empty.waitFor();const subtext=empty.locator('span').first(),chooser=empty.getByRole('button',{name:'Choose a view',exact:true});
  expect((await subtext.boundingBox())!.width).toBeLessThanOrEqual(220);await chooser.waitFor();const emptyBox=(await empty.boundingBox())!,chooserBox=(await chooser.boundingBox())!;
  expect(Math.abs((emptyBox.x+emptyBox.width/2)-(chooserBox.x+chooserBox.width/2))).toBeLessThan(3);expect(chooserBox.width).toBeGreaterThan(0);
 }finally{await tab.close();}
});

it('keeps editor DOM, values and iframe instance when moving and parking views',async()=>{
 const tab=await page();try{
  await tab.getByRole('textbox',{name:'Draft one'}).fill('keep this draft');
  await tab.evaluate(()=>{const globals=window as unknown as {savedInput:Element|null;savedFrame:Window|null};globals.savedInput=document.querySelector('[aria-label="Draft one"]');globals.savedFrame=(document.querySelector('[title="Frame one"]') as HTMLIFrameElement).contentWindow;});
  await issue(tab,'view.move',{viewId:'one',paneId:'right'});await tab.getByRole('textbox',{name:'Draft one'}).waitFor({state:'visible'});
  expect(await tab.getByRole('textbox',{name:'Draft one'}).inputValue()).toBe('keep this draft');
  expect(await tab.evaluate(()=>{const globals=window as unknown as {savedInput:Element|null;savedFrame:Window|null;mounts:Record<string,number>};return globals.savedInput===document.querySelector('[aria-label="Draft one"]')&&globals.savedFrame===(document.querySelector('[title="Frame one"]') as HTMLIFrameElement).contentWindow&&globals.mounts.one===1;})).toBe(true);
  await issue(tab,'view.park',{viewId:'one'});await tab.getByRole('textbox',{name:'Draft one'}).waitFor({state:'hidden'});
  await issue(tab,'view.move',{viewId:'one',paneId:'pane-main'});await tab.getByRole('textbox',{name:'Draft one'}).waitFor({state:'visible'});expect(await tab.getByRole('textbox',{name:'Draft one'}).inputValue()).toBe('keep this draft');
 }finally{await tab.close();}
});
it('supports keyboard divider movement and cancels pointer previews without a command',async()=>{
 const tab=await page();try{
  const divider=tab.getByRole('separator',{name:'Resize columns'});await divider.focus();await divider.press('ArrowRight');await tab.waitForFunction(()=>(window as unknown as {currentLayout:{root:{ratio:number}}}).currentLayout.root.ratio>.5);
  const before=await tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length),box=await divider.boundingBox();if(!box)throw Error('Missing divider bounds');
  await tab.mouse.move(box.x+box.width/2,box.y+120);await tab.mouse.down();await tab.mouse.move(box.x+100,box.y+120);await tab.keyboard.press('Escape');await tab.mouse.up();
  expect(await tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length)).toBe(before);
  expect(await divider.getAttribute('aria-valuenow')).toBe('51');
 }finally{await tab.close();}
});
it('accumulates rapid keyboard divider presses into one debounced commit',async()=>{
 const tab=await page();try{
  const divider=tab.getByRole('separator',{name:'Resize columns'});await divider.focus();
  await pauseResizeClock(tab);
  for(let i=0;i<10;i++)await divider.press('ArrowRight');
  // Optimistic: aria-valuenow and the % tooltip already reflect the preview.
  expect(await divider.getAttribute('aria-valuenow')).toBe('60');
  expect(await tab.locator('.split-divider span').innerText()).toMatch(/60% width/);
  await tab.clock.runFor(150);
  await tab.waitForFunction(()=>Math.abs((window as unknown as {currentLayout:{root:{ratio:number}}}).currentLayout.root.ratio-.6)<.001,undefined,{polling:20});
  const resizes=await tab.evaluate(()=>(window as unknown as {commands:{type:string;payload:{ratio:number}}[]}).commands.filter(command=>command.type==='pane.resize'));
  expect(resizes).toHaveLength(1);expect(resizes[0]!.payload.ratio).toBeCloseTo(.6,3);
  expect(await divider.getAttribute('aria-valuenow')).toBe('60');
 }finally{await tab.close();}
});
it('announces measured divider bounds and keeps the current value inside them',async()=>{
 const tab=await page();try{
  const divider=tab.getByRole('separator',{name:'Resize columns'});
  await expect.poll(async()=>divider.getAttribute('aria-valuemin')).not.toBeNull();
  let minimum=Number(await divider.getAttribute('aria-valuemin')),maximum=Number(await divider.getAttribute('aria-valuemax'));
  expect(minimum).toBeGreaterThan(5);expect(maximum).toBeLessThan(95);
  await issue(tab,'pane.resize',{splitId:'columns',ratio:.3,span:1434});
  await tab.waitForFunction(()=>Math.abs((window as unknown as {currentLayout:{root:{ratio:number}}}).currentLayout.root.ratio-.3)<.001);
  await tab.setViewportSize({width:700,height:900});
  await expect.poll(async()=>Number(await divider.getAttribute('aria-valuemin'))).toBeCloseTo(320/694*100,3);
  minimum=Number(await divider.getAttribute('aria-valuemin'));maximum=Number(await divider.getAttribute('aria-valuemax'));
  expect(Number(await divider.getAttribute('aria-valuenow'))).toBeCloseTo(minimum,5);
  const mainBox=await tab.locator('[data-split-pane="pane-main"]').boundingBox(),rightBox=await tab.locator('[data-split-pane="right"]').boundingBox();
  expect(mainBox!.width).toBeGreaterThanOrEqual(319);expect(rightBox!.width).toBeGreaterThanOrEqual(319);
  await divider.focus();await divider.press('ArrowRight');
  await expect.poll(async()=>Number(await divider.getAttribute('aria-valuenow'))).toBeGreaterThan(minimum);
  await divider.press('End');
  await tab.waitForFunction(()=>Math.abs((window as unknown as {currentLayout:{root:{ratio:number}}}).currentLayout.root.ratio-(54/100))<.01);
  expect(Number(await divider.getAttribute('aria-valuenow'))).toBeCloseTo(maximum,5);
  await issue(tab,'pane.join',{paneId:'right'});
  await issue(tab,'pane.split',{paneId:'pane-main',newPaneId:'bottom',splitId:'rows',axis:'vertical',view:{id:'three',kind:'thread',binding:{authority:{kind:'local'},threadId:'three'}}});
  const rows=tab.getByRole('separator',{name:'Resize rows'});
  await expect.poll(async()=>rows.getAttribute('aria-valuemin')).not.toBeNull();
  await tab.setViewportSize({width:1440,height:450});
  await expect.poll(async()=>Number(await rows.getAttribute('aria-valuemax'))).toBeCloseTo((1-220/444)*100,3);
  const low=Number(await rows.getAttribute('aria-valuemin')),high=Number(await rows.getAttribute('aria-valuemax'));
  expect(low).toBeCloseTo(220/444*100,3);expect(high).toBeCloseTo((1-220/444)*100,3);expect(low).not.toBe(high);
  await rows.focus();await rows.press('Home');
  await tab.waitForFunction(()=>Math.abs((window as unknown as {currentLayout:{root:{ratio:number}}}).currentLayout.root.ratio-220/444)<.001);
  const homeValue=Number(await rows.getAttribute('aria-valuenow'));expect(homeValue).toBeCloseTo(low,5);
  await rows.press('End');
  await tab.waitForFunction(()=>Math.abs((window as unknown as {currentLayout:{root:{ratio:number}}}).currentLayout.root.ratio-(1-220/444))<.001);
  expect(Number(await rows.getAttribute('aria-valuenow'))).toBeCloseTo(high,5);expect(Number(await rows.getAttribute('aria-valuenow'))).not.toBe(homeValue);
  await tab.setViewportSize({width:1440,height:430});
  await browserExpect(tab.getByRole('combobox',{name:'Active workspace area',exact:true})).toBeVisible();
  await browserExpect(rows).toHaveCount(0);
 }finally{await tab.close();}
});
it('cancels a pending keyboard resize preview on Escape without a command',async()=>{
 const tab=await page();try{
  const divider=tab.getByRole('separator',{name:'Resize columns'});await divider.focus();
  await pauseResizeClock(tab);
  const before=await tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length);
  await divider.press('ArrowRight');await divider.press('ArrowRight');
  await tab.keyboard.press('Escape');
  expect(await divider.getAttribute('aria-valuenow')).toBe('50');
  await tab.clock.runFor(400);
  expect(await tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length)).toBe(before);
 }finally{await tab.close();}
});
it('cancels unsent keyboard resize when focus leaves the divider',async()=>{
 const tab=await page();try{
  await tab.clock.install();await tab.clock.pauseAt(new Date());
  const divider=tab.getByRole('separator',{name:'Resize columns'});await divider.focus();await divider.press('ArrowRight');
  await tab.getByRole('textbox',{name:'Draft one'}).focus();await tab.clock.runFor(300);
  expect(await tab.evaluate(()=>(window as unknown as {commands:{type:string}[]}).commands.filter(command=>command.type==='pane.resize'))).toEqual([]);
  expect(await divider.getAttribute('aria-valuenow')).toBe('50');
  expect(await divider.getAttribute('class')).not.toContain('is-dragging');
 }finally{await tab.close();}
});
it('cancels unsent keyboard resize when the component unmounts',async()=>{
 const tab=await page();try{
  await tab.clock.install();await tab.clock.pauseAt(new Date());
  const divider=tab.getByRole('separator',{name:'Resize columns'});await divider.focus();await divider.press('ArrowRight');
  await tab.evaluate(()=>(window as unknown as {unmountSplit:()=>void}).unmountSplit());await tab.clock.runFor(300);
  expect(await tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands)).toEqual([]);
 }finally{await tab.close();}
});
it('cancels unsent keyboard resize when its split is removed from the layout',async()=>{
 const tab=await page();try{
  await tab.clock.install();await tab.clock.pauseAt(new Date());
  const divider=tab.getByRole('separator',{name:'Resize columns'});await divider.focus();await divider.press('ArrowRight');
  await issue(tab,'pane.join',{paneId:'right'});
  await expect.poll(()=>divider.count()).toBe(0);await tab.clock.runFor(300);
  expect(await tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands)).toEqual([]);
 }finally{await tab.close();}
});
it('cancels unsent keyboard resize before a pointer resize takes ownership',async()=>{
 const tab=await page();try{
  await tab.clock.install();await tab.clock.pauseAt(new Date());
  const divider=tab.getByRole('separator',{name:'Resize columns'});await divider.focus();
  const beforeBox=(await divider.boundingBox())!;await divider.press('ArrowRight');
  await browserExpect(divider).toHaveClass(/is-dragging/);
  await expect.poll(async()=>Number(await divider.getAttribute('aria-valuenow'))).toBe(51);
  await expect.poll(async()=>(await divider.boundingBox())!.x).toBeGreaterThan(beforeBox.x+1);
  const box=(await divider.boundingBox())!,point={x:box.x+box.width/2,y:box.y+120};
  await expect.poll(async()=>divider.evaluate((node,position)=>document.elementFromPoint(position.x,position.y)?.closest('.split-divider')===node,point)).toBe(true);
  await tab.mouse.move(point.x,point.y);await tab.mouse.down();
  await tab.clock.runFor(300);
  expect(await tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands)).toEqual([]);
  await tab.evaluate(()=>{(window as unknown as {lastPointerMoveAfterDownX:number}).lastPointerMoveAfterDownX=-1;document.addEventListener('pointermove',event=>{(window as unknown as {lastPointerMoveAfterDownX:number}).lastPointerMoveAfterDownX=event.clientX;});});
  await tab.mouse.move(box.x+35,box.y+120,{steps:4});
  await expect.poll(()=>tab.evaluate(()=>(window as unknown as {lastPointerMoveAfterDownX:number}).lastPointerMoveAfterDownX),{timeout:15000}).toBeGreaterThanOrEqual(box.x+34);
  await tab.mouse.up();
  // The pointerup commit rides the real mouse-event path, which is genuinely
  // async and load-sensitive on CI; the fake clock does not cover it.
  await expect.poll(()=>tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length),{timeout:15000}).toBe(1);
 }finally{await tab.close();}
});
it('a settled cancelled keyboard resize cannot clear a newer equal-ratio preview',async()=>{
 const tab=await page();try{
  await tab.clock.install();await tab.clock.pauseAt(new Date());
  await tab.evaluate(()=>(window as unknown as {holdFirstLayoutCommand:boolean}).holdFirstLayoutCommand=true);
  const divider=tab.getByRole('separator',{name:'Resize columns'});await divider.focus();await divider.press('ArrowRight');await tab.clock.runFor(150);
  await expect.poll(()=>tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length)).toBe(1);
  await divider.press('Escape');await divider.press('ArrowRight');
  await tab.evaluate(()=>(window as unknown as {finishFirstLayoutCommand:()=>void}).finishFirstLayoutCommand());
  await expect.poll(()=>tab.evaluate(()=>document.querySelector('.split-workspace')?.getAttribute('aria-busy'))).toBe('false');
  expect(await divider.getAttribute('class')).toContain('is-dragging');
  await divider.press('Escape');await tab.clock.runFor(300);
  expect(await tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length)).toBe(1);
 }finally{await tab.close();}
});
it('opens the area menu from the corner button and marks the focused pane',async()=>{
 const tab=await page();try{
  const main=tab.locator('[data-split-pane="pane-main"]'),right=tab.locator('[data-split-pane="right"]');
  expect(await right.getAttribute('class')).toContain('is-focused');
  const mainShadow=await main.evaluate(el=>getComputedStyle(el).boxShadow),rightShadow=await right.evaluate(el=>getComputedStyle(el).boxShadow);
  expect(rightShadow).not.toBe(mainShadow);
  const corner=main.getByRole('button',{name:'Split or open area menu'});await corner.press('Enter');
  await tab.getByRole('menu').waitFor({state:'visible'});
  await tab.keyboard.press('Escape');await tab.getByRole('menu').waitFor({state:'detached'});
  await tab.waitForFunction(()=>document.activeElement?.classList.contains('split-corner'));
 }finally{await tab.close();}
});
it('does not let a cancelled corner drag swallow fresh click or keyboard activation',async()=>{
 const tab=await page();try{
  const corner=tab.locator('[data-split-pane="pane-main"]').getByRole('button',{name:'Split or open area menu'});
  await tab.evaluate(()=>{const w=window as unknown as {cornerPointerId:number|null};w.cornerPointerId=null;document.addEventListener('pointerdown',event=>{if((event.target as HTMLElement).closest('.split-corner'))w.cornerPointerId=event.pointerId;},true);});
  const cancelDrag=async()=>{
   const box=await corner.boundingBox();if(!box)throw Error('Missing corner');const x=box.x+box.width/2,y=box.y+box.height/2;
   await tab.mouse.move(x,y);await tab.mouse.down();await tab.mouse.move(x+80,y,{steps:5});
   const pointerId=await tab.evaluate(()=>(window as unknown as {cornerPointerId:number|null}).cornerPointerId);if(pointerId===null)throw Error('Missing corner pointer');
   await corner.dispatchEvent('pointercancel',{pointerId,bubbles:true});await tab.mouse.up();await tab.waitForTimeout(30);
  };
  await cancelDrag();expect(await tab.getByRole('menu').count()).toBe(0);
  await corner.click();await tab.getByRole('menu').waitFor({state:'visible'});
  await tab.keyboard.press('Escape');await tab.getByRole('menu').waitFor({state:'detached'});
  await cancelDrag();expect(await tab.getByRole('menu').count()).toBe(0);
  await corner.press('Enter');await tab.getByRole('menu').waitFor({state:'visible'});
 }finally{await tab.close();}
});
it('retains layout when draft flush fails and restores desktop geometry after narrow mode',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>(window as unknown as {flushRejected:boolean}).flushRejected=true);
  await tab.locator('[data-split-pane="right"]').getByLabel('Area actions',{exact:true}).click();await tab.getByRole('menuitem',{name:'Join adjacent area'}).click();
  await tab.getByRole('alert').waitFor({state:'visible'});expect(await tab.locator('[data-split-pane]').count()).toBe(2);
  await tab.setViewportSize({width:500,height:900});await tab.getByRole('combobox',{name:'Active workspace area'}).waitFor({state:'visible'});expect(await tab.locator('[data-split-pane]').count()).toBe(1);
  await tab.setViewportSize({width:1440,height:900});await tab.waitForFunction(()=>document.querySelectorAll('[data-split-pane]').length===2);
  expect(await tab.evaluate(()=>(window as unknown as {mounts:Record<string,number>}).mounts)).toEqual({one:1,two:1});
 }finally{await tab.close();}
});
it('moves a dragged tab to the center target and minimizes to a reachable strip',async()=>{
 const tab=await page();try{
  const dataTransfer=await tab.evaluateHandle(()=>new DataTransfer());
  await tab.locator('[data-split-pane="right"] [role="tab"]').dispatchEvent('dragstart',{dataTransfer});
  const target=await tab.locator('[data-split-pane="pane-main"] .split-pane-slot').boundingBox();if(!target)throw Error('Missing target area');
  await tab.locator('.split-workspace').dispatchEvent('dragover',{dataTransfer,clientX:target.x+target.width/2,clientY:target.y+target.height/2});
  await tab.locator('.split-workspace').dispatchEvent('drop',{dataTransfer,clientX:target.x+target.width/2,clientY:target.y+target.height/2});
  await tab.waitForFunction(()=>(window as unknown as {currentLayout:{panes:Record<string,{activeViewId:string}>}}).currentLayout.panes['pane-main']!.activeViewId==='two');
  expect(await tab.evaluate(()=>(window as unknown as {mounts:Record<string,number>}).mounts)).toEqual({one:1,two:1});
  await tab.locator('[data-split-pane="right"]').getByRole('button',{name:'Minimize area'}).click();
  await tab.waitForFunction(()=>document.querySelector('[data-split-pane="right"]')!.getBoundingClientRect().width<=37);
  const restore=tab.locator('[data-split-pane="right"]').getByRole('button',{name:'Restore area'});expect(await restore.isVisible()).toBe(true);await restore.click();await tab.waitForFunction(()=>document.querySelector('[data-split-pane="right"]')!.getBoundingClientRect().width>100);
 }finally{await tab.close();}
});
it('rejects an incoming conversation that cannot fit its actual minimum',async()=>{
 const tab=await page();try{
  await issue(tab,'pane.join',{paneId:'right'});await tab.setViewportSize({width:600,height:700});await tab.waitForFunction(()=>document.querySelector('.split-workspace.is-narrow')?.getBoundingClientRect().width===600);
  const target=await tab.locator('[data-split-pane="pane-main"] .split-pane-slot').boundingBox();if(!target)throw Error('Missing pane');
  const dataTransfer=await tab.evaluateHandle(()=>{const data=new DataTransfer();data.setData('application/x-gen-thread',JSON.stringify({threadId:'two',binding:{authority:{kind:'local'},threadId:'two'}}));return data;});
  await tab.locator('.split-workspace').dispatchEvent('drop',{dataTransfer,clientX:target.x+target.width-1,clientY:target.y+target.height/2});
  await tab.waitForTimeout(30);expect(await tab.evaluate(()=>(window as unknown as {threadDrops?:number}).threadDrops??0)).toBe(0);
  expect(await tab.getByRole('alert').textContent()).toContain('larger');
 }finally{await tab.close();}
});
it('keeps editor and recovery controls reachable inside a short pane',async()=>{
 const tab=await page();try{
  await issue(tab,'pane.join',{paneId:'right'});await tab.setViewportSize({width:900,height:270});await tab.locator('[data-split-pane="pane-main"]').getByLabel('Area actions',{exact:true}).click();
  const bounds=await tab.getByRole('menu',{name:'Area actions',exact:true}).boundingBox(),pane=await tab.locator('[data-split-pane="pane-main"]').boundingBox();
  expect(bounds).not.toBeNull();expect(pane).not.toBeNull();expect(bounds!.y).toBeGreaterThanOrEqual(0);expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(270);
  const recovery=tab.getByRole('menuitem',{name:'Recover: two',exact:true});await recovery.focus();await recovery.scrollIntoViewIfNeeded();expect(await recovery.isVisible()).toBe(true);await recovery.press('Enter');await tab.getByRole('textbox',{name:'Draft two'}).waitFor({state:'visible'});expect(await tab.evaluate(()=>window.mounts)).toEqual({one:1,two:1});
 }finally{await tab.close();}
});

it('dedupes identical command errors into one dismissible banner',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{(window as unknown as {commandFault?:string}).commandFault='Synthetic command fault';});
  const divider=tab.getByRole('separator',{name:'Resize columns'});await divider.focus();
  await divider.press('ArrowRight');await tab.getByRole('alert').waitFor({state:'visible'});
  await divider.press('ArrowRight');await tab.waitForFunction(()=>(window as unknown as {commands:unknown[]}).commands.length>=2);
  expect(await tab.getByRole('alert').count()).toBe(1);expect(await tab.getByRole('alert').innerText()).toContain('Synthetic command fault');
  await tab.getByRole('button',{name:'Dismiss'}).click();expect(await tab.getByRole('alert').count()).toBe(0);
 }finally{await tab.close();}
});
it('retries a revision conflict once then shows one friendly banner',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{(window as unknown as {commandFault?:string}).commandFault='The layout revision changed. Refresh before applying this operation.';});
  const divider=tab.getByRole('separator',{name:'Resize columns'});await divider.focus();await divider.press('ArrowRight');
  await tab.getByRole('alert').waitFor({state:'visible'});
  expect(await tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length)).toBe(2);
  expect(await tab.getByRole('alert').count()).toBe(1);
  const text=await tab.getByRole('alert').innerText();expect(text).toContain("Couldn't apply that change");expect(text).not.toContain('revision changed');
 }finally{await tab.close();}
});
it('exposes clipped tabs through scroll controls, an all-tabs menu and arrow-key focus',async()=>{
 const tab=await page();try{
  for(const id of ['t3','t4','t5','t6','t7','t8','t9','t10','t11','t12','t13','t14'])await issue(tab,'view.open',{paneId:'right',view:{id,kind:'thread',binding:{authority:{kind:'local'},threadId:id}}});
  const right=tab.locator('[data-split-pane="right"]'),strip=right.locator('.split-tab-strip');
  await tab.waitForFunction(()=>{const node=document.querySelector('[data-split-pane="right"] .split-tab-strip');return Boolean(node&&node.scrollWidth>node.clientWidth);});
  const scrollRight=right.getByRole('button',{name:'Scroll tabs right'});
  expect(await scrollRight.isVisible()).toBe(true);
  expect(await right.getByRole('button',{name:'Scroll tabs left'}).isVisible()).toBe(true);
  // The last-opened tab starts active and the reveal effect pins the strip at max
  // scroll, so exercise the left direction first: it is the only direction with travel.
  const scrollLeftBtn=right.getByRole('button',{name:'Scroll tabs left'});
  const before=await strip.evaluate(node=>node.scrollLeft);await scrollLeftBtn.click();
  await tab.waitForFunction(start=>document.querySelector('[data-split-pane="right"] .split-tab-strip')!.scrollLeft<(start as number),before,{polling:100});
  expect(await strip.evaluate(node=>node.scrollLeft)).toBeLessThan(before);
  await right.getByRole('button',{name:'All tabs'}).click();
  for(const id of ['two','t3','t4','t5','t6','t7','t8','t9','t10','t11','t12','t13','t14'])await tab.getByRole('menuitemcheckbox',{name:id,exact:true}).waitFor();
  expect(await tab.getByRole('menuitemcheckbox',{name:'t14',exact:true}).getAttribute('aria-checked')).toBe('true');
  await tab.getByRole('menuitemcheckbox',{name:'two',exact:true}).click();
  await tab.waitForFunction(()=>(window as unknown as {currentLayout:{panes:Record<string,{activeViewId:string}>}}).currentLayout.panes['right']!.activeViewId==='two');
  // Activating a clipped tab scrolls it into view.
  await tab.waitForFunction(()=>{const node=document.querySelector('[data-split-pane="right"] [role="tab"][aria-selected="true"]') as HTMLElement;const stripEl=document.querySelector('[data-split-pane="right"] .split-tab-strip') as HTMLElement;return node.offsetLeft+node.offsetWidth>stripEl.scrollLeft&&node.offsetLeft<stripEl.scrollLeft+stripEl.clientWidth;});
  const active=right.locator('[role="tab"][aria-selected="true"]');
  expect(await active.getAttribute('tabindex')).toBe('0');
  expect(await right.locator('[role="tab"][aria-selected="false"]').first().getAttribute('tabindex')).toBe('-1');
  await active.focus();await tab.keyboard.press('ArrowRight');
  await tab.waitForFunction(()=>(document.activeElement as HTMLElement|null)?.getAttribute('aria-selected')==='false');
  // The newly focused tab is revealed even when it started clipped.
  await tab.waitForFunction(()=>{const node=document.activeElement as HTMLElement;const stripEl=document.querySelector('[data-split-pane="right"] .split-tab-strip') as HTMLElement;return node.offsetLeft+node.offsetWidth>stripEl.scrollLeft&&node.offsetLeft<stripEl.scrollLeft+stripEl.clientWidth;});
 }finally{await tab.close();}
});
it('orders floating surfaces by placement key order and captures raise interactions',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{(window as any).floatRects={two:{x:600,y:120,width:420,height:360},one:{x:72,y:72,width:420,height:360}};(window as any).raiseCalls=[];});
  await issue(tab,'view.park',{viewId:'one'});await issue(tab,'view.park',{viewId:'two'});
  await tab.locator('[data-split-view="one"][data-floating="true"]').waitFor();
  await tab.locator('[data-split-view="two"][data-floating="true"]').waitFor();
  expect(await tab.evaluate(()=>Array.from(document.querySelectorAll('.split-surface[data-floating="true"]'),node=>node.getAttribute('data-split-view')))).toEqual(['two','one']);
  await tab.getByRole('textbox',{name:'Draft two'}).click();
  await tab.waitForFunction(()=>((window as any).raiseCalls??[]).includes('two'));
  expect(await tab.evaluate(()=>((window as any).raiseCalls??[]).filter((id:string)=>id==='two').length)).toBeGreaterThan(0);
  await tab.evaluate(()=>{(document.querySelector('[aria-label="Draft one"]') as HTMLElement).focus();(window as any).raiseCalls=[];(document.querySelector('[aria-label="Draft two"]') as HTMLElement).focus();});
  await tab.waitForFunction(()=>((window as any).raiseCalls??[]).length===1);
  expect(await tab.evaluate(()=>(window as any).raiseCalls)).toEqual(['two']);
  await tab.evaluate(()=>{(window as any).raiseCalls=[];(document.querySelector('[aria-label="Draft one"]') as HTMLElement).focus();});
  await tab.waitForFunction(()=>((window as any).raiseCalls??[]).length===0);
 }finally{await tab.close();}
});
it('opens a tool view additively as a tab in an occupied pane and keeps explicit parking intact',async()=>{
 const tab=await page(true);try{
  const pane=tab.locator('[data-split-pane="pane-main"]');
  // Regression for #3856: an ordinary editor open in an occupied pane must add a tab, never park the visible view.
  await issue(tab,'view.open',{paneId:'pane-main',view:{id:'tool:terminal',kind:'terminal',binding:{authority:{kind:'local'},projectId:'p1'}},placement:'tab'});
  await browserExpect(pane.getByRole('tablist')).toBeVisible();
  await browserExpect(pane.getByRole('tab',{name:'one',exact:true})).toBeVisible();
  await browserExpect(pane.getByRole('tab',{name:'tool:terminal',exact:true})).toBeVisible();
  expect(await pane.getByRole('tab',{name:'tool:terminal',exact:true}).getAttribute('aria-selected')).toBe('true');
  expect(await pane.getByRole('tab',{name:'one',exact:true}).getAttribute('aria-selected')).toBe('false');
  expect(await tab.evaluate(()=>(window as unknown as {currentLayout:{parkedViewIds?:string[]}}).currentLayout.parkedViewIds??[])).toEqual([]);
  // Explicit parking still removes the selected view into parked storage.
  await issue(tab,'view.park',{viewId:'tool:terminal'});
  await browserExpect(pane.getByRole('tablist')).toBeHidden();
  expect(await tab.evaluate(()=>(window as unknown as {currentLayout:{parkedViewIds?:string[]}}).currentLayout.parkedViewIds??[])).toContain('tool:terminal');
  // An explicit replace open for conversation return still replaces rather than adding a tab.
  await issue(tab,'view.open',{paneId:'pane-main',view:{id:'one',kind:'thread',binding:{authority:{kind:'local'},threadId:'one'}},placement:'replace'});
  await browserExpect(pane.getByRole('tablist')).toBeHidden();
  await browserExpect(pane.getByRole('button',{name:'Find one',exact:true})).toBeVisible();
 }finally{await tab.close();}
});
it('moves keyboard focus into the new empty pane after a menu split',async()=>{
 const tab=await page();try{
  await tab.locator('[data-split-pane="pane-main"]').getByLabel('Area actions',{exact:true}).click();
  await tab.getByRole('menuitem',{name:'Split left / right',exact:true}).click();
  await tab.waitForFunction(()=>document.querySelectorAll('[data-split-pane]').length>=3);
  // Focus must land on the new empty pane's Choose a view control, never body.
  await tab.waitForFunction(()=>{const el=document.activeElement as HTMLElement|null;return el&&Boolean(el.closest('.split-empty-actions'));});
  expect(await tab.evaluate(()=>(document.activeElement as HTMLElement).tagName)).not.toBe('BODY');
 }finally{await tab.close();}
});

it('announces structural commands in the live region and clears after one second',async()=>{
 const tab=await page();try{
  await tab.locator('[data-split-pane="pane-main"]').getByLabel('Area actions',{exact:true}).click();
  await tab.getByRole('menuitem',{name:'Split left / right',exact:true}).click();
  await tab.waitForFunction(()=>document.querySelector('.split-workspace [role="status"]')?.textContent==='Split area created.');
  await tab.waitForFunction(()=>document.querySelector('.split-workspace [role="status"]')?.textContent==='',null,{timeout:3000});
 }finally{await tab.close();}
});

it('focuses the surviving pane after a nested join, never the unrelated first pane',async()=>{
 const tab=await page();try{
  // Split the existing right pane vertically, nesting d inside the right column:
  // joining d makes right the survivor while pane-main stays the unrelated first pane.
  await issue(tab,'pane.split',{paneId:'right',newPaneId:'d',splitId:'rows-right',axis:'vertical',view:{id:'three',kind:'thread',binding:{authority:{kind:'local'},threadId:'three'}}});
  await tab.locator('[data-split-pane="d"]').waitFor({state:'visible'});
  await tab.locator('[data-split-pane="d"]').getByLabel('Area actions',{exact:true}).click();
  await tab.getByRole('menuitem',{name:'Join adjacent area',exact:true}).click();
  // The join survivor is right in the nested tree; focus must never land in the unrelated first pane.
  await tab.waitForFunction(()=>{const el=document.activeElement as HTMLElement|null;return el&&(el.closest('[data-split-pane]') as HTMLElement|null)?.dataset.splitPane==='right';});
  expect(await tab.evaluate(()=>(document.querySelector('.split-workspace [role="status"]') as HTMLElement).textContent)).toBe('Area joined.');
 }finally{await tab.close();}
});

it('keeps focus on the emptied pane Choose a view control after parking',async()=>{
 const tab=await page();try{
  await tab.locator('[data-split-pane="pane-main"]').getByLabel('Area actions',{exact:true}).click();
  await tab.getByRole('menuitem',{name:'Park current view',exact:true}).click();
  await tab.waitForFunction(()=>{const el=document.activeElement as HTMLElement|null;return el&&Boolean(el.closest('.split-empty-actions'))&&(el.closest('[data-split-pane]') as HTMLElement|null)?.dataset.splitPane==='pane-main';});
  expect(await tab.evaluate(()=>(document.querySelector('.split-workspace [role="status"]') as HTMLElement).textContent)).toBe('View parked.');
 }finally{await tab.close();}
});

it('focuses the recovered tab after recovering a parked view',async()=>{
 const tab=await page();try{
  await issue(tab,'view.park',{viewId:'one'});
  await tab.locator('[data-split-pane="pane-main"]').getByLabel('Area actions',{exact:true}).click();
  await tab.getByRole('menuitem',{name:/Recover: one/}).click();
  await tab.waitForFunction(()=>{const el=document.activeElement as HTMLElement|null;return el&&el.getAttribute('role')==='tab'&&el.getAttribute('aria-selected')==='true';});
 }finally{await tab.close();}
});

it('keeps focus on the collapse control after collapsing and the selected tab after expanding',async()=>{
 const tab=await page();try{
  const collapse=tab.locator('[data-split-pane="pane-main"] .split-collapse');
  await collapse.click();
  await tab.waitForFunction(()=>{const el=document.activeElement as HTMLElement|null;return el&&el.classList.contains('split-collapse');});
  expect(await tab.evaluate(()=>(document.querySelector('.split-workspace [role="status"]') as HTMLElement).textContent)).toBe('Area collapsed.');
  await tab.locator('[data-split-pane="pane-main"] .split-collapse').click();
  await tab.waitForFunction(()=>{const el=document.activeElement as HTMLElement|null;return el&&(el.getAttribute('role')==='tab'||el.classList.contains('split-collapse'));});
 }finally{await tab.close();}
});

it('does not move focus for preserveFocus commands',async()=>{
 const tab=await page();try{
  const corner=tab.locator('[data-split-pane="right"] .split-corner');
  await corner.focus();
  const before=await tab.evaluate(()=>(document.activeElement as HTMLElement).className);
  await issue(tab,'view.activate',{paneId:'right',viewId:'two',preserveFocus:true});
  await tab.waitForTimeout(300);
  expect(await tab.evaluate(()=>(document.activeElement as HTMLElement).className)).toBe(before);
 }finally{await tab.close();}
});

it('exposes directional floating dock actions with keyboard menu behavior and exact dock arguments',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{(window as unknown as {enableFloat:boolean}).enableFloat=true;});
  await issue(tab,'view.activate',{paneId:'pane-main',viewId:'one'});
  await tab.locator('[data-split-pane="pane-main"] .split-view-grip').click();
  await tab.getByRole('menuitem',{name:'Detach conversation',exact:true}).click();
  const grip=tab.locator('[data-split-view="one"] .split-float-grip');await grip.waitFor();
  await issue(tab,'pane.focus',{paneId:'right'});
  await grip.click();
  const menu=tab.getByRole('menu',{name:'Placement for one',exact:true});await menu.waitFor();
  await expect.poll(()=>menu.evaluate(node=>getComputedStyle(node).width)).toBe('260px');
  expect(await menu.getByRole('menuitem').allTextContents()).toEqual(['Return to main','Dock left of focused area','Dock right of focused area','Dock above focused area','Dock below focused area']);
  expect(await menu.locator('.split-float-menu-separator').count()).toBe(1);
  expect(await menu.getByRole('menuitem',{name:'Dock right of focused area',exact:true}).evaluate(node=>getComputedStyle(node).height)).toBe('36px');
  await tab.keyboard.press('Escape');
  await expect.poll(()=>grip.evaluate(node=>node===document.activeElement)).toBe(true);
  await grip.click();await menu.waitFor();
  await menu.getByRole('menuitem',{name:'Dock right of focused area',exact:true}).click();
  await browserExpect(tab.locator('.split-drop-preview')).toContainText('Dock right');
  await tab.waitForFunction(()=>(window as unknown as {dockCalls:unknown[]}).dockCalls.length===1);
  expect(await tab.evaluate(()=>(window as unknown as {dockCalls:{viewId:string;paneId:string;edge:string;outer:boolean}[]}).dockCalls[0])).toEqual({viewId:'one',paneId:'right',edge:'right',outer:false});
  await grip.waitFor({state:'hidden'});
  await browserExpect(tab.locator('.split-workspace>[role="status"]')).toHaveText('Conversation docked.');
  await expect.poll(()=>tab.evaluate(()=>(document.activeElement as HTMLElement|null)?.getAttribute('role'))).toBe('tab');
  expect(await tab.evaluate(()=>(document.activeElement as HTMLElement).getAttribute('aria-selected'))).toBe('true');
  expect(await tab.evaluate(()=>(document.activeElement as HTMLElement).textContent)).toBe('one');
 }finally{await tab.close();}
});

it('cancels a pending keyboard dock with Escape before commit',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{(window as unknown as {enableFloat:boolean}).enableFloat=true;});
  await issue(tab,'view.activate',{paneId:'pane-main',viewId:'one'});
  await tab.locator('[data-split-pane="pane-main"] .split-view-grip').click();
  await tab.getByRole('menuitem',{name:'Detach conversation',exact:true}).click();
  const grip=tab.locator('[data-split-view="one"] .split-float-grip');await grip.waitFor();
  await issue(tab,'pane.focus',{paneId:'right'});
  await grip.click();
  const menu=tab.getByRole('menu',{name:'Placement for one',exact:true});await menu.waitFor();
  await tab.keyboard.press('ArrowDown');
  await tab.keyboard.press('Enter');
  await browserExpect(tab.locator('.split-drop-preview')).toContainText('Dock left');
  await tab.keyboard.press('Escape');
  await tab.waitForTimeout(300);
  expect(await tab.evaluate(()=>(window as unknown as {dockCalls:unknown[]}).dockCalls.length)).toBe(0);
  await browserExpect(tab.locator('.split-drop-preview')).toHaveCount(0);
  await browserExpect(tab.locator('[data-split-view="one"]')).toBeVisible();
 }finally{await tab.close();}
});

it('announces exact keyboard movement and resize geometry with a 24px resize target',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{(window as unknown as {enableFloat:boolean}).enableFloat=true;});
  await issue(tab,'view.activate',{paneId:'pane-main',viewId:'one'});
  await tab.locator('[data-split-pane="pane-main"] .split-view-grip').click();
  await tab.getByRole('menuitem',{name:'Detach conversation',exact:true}).click();
  const grip=tab.locator('[data-split-view="one"] .split-float-grip'),status=tab.locator('[data-split-view="one"]>[role="status"]'),resize=tab.locator('[data-split-view="one"] .split-float-resize');await grip.waitFor();
  expect((await resize.boundingBox())!.width).toBe(24);expect((await resize.boundingBox())!.height).toBe(24);
  expect(await grip.getAttribute('aria-keyshortcuts')).toBe('ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Home');
  expect(await resize.getAttribute('aria-keyshortcuts')).toBe('ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight');
  await grip.focus();await tab.keyboard.press('ArrowRight');
  await browserExpect(status).toHaveText('Window position 88 across, 80 down.');
  await tab.keyboard.press('Shift+ArrowRight');
  await browserExpect(status).toHaveText('Window position 120 across, 80 down.');
  await resize.focus();await tab.keyboard.press('ArrowRight');
  await browserExpect(status).toHaveText('Window size 488 by 680 pixels.');
  await tab.keyboard.press('Shift+ArrowDown');
  await browserExpect(status).toHaveText('Window size 488 by 712 pixels.');
  await grip.focus();await tab.keyboard.press('Home');
  await browserExpect(status).toHaveText('Window position 932 across, 168 down.');
  await tab.waitForTimeout(1100);await browserExpect(status).toHaveText('');
 }finally{await tab.close();}
});

it('marks impossible directional docks disabled and restores grip focus after a failed dock',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{(window as unknown as {enableFloat:boolean;failDock:boolean}).enableFloat=true;(window as unknown as {failDock:boolean}).failDock=true;});
  await issue(tab,'view.activate',{paneId:'pane-main',viewId:'one'});
  await tab.locator('[data-split-pane="pane-main"] .split-view-grip').click();
  await tab.getByRole('menuitem',{name:'Detach conversation',exact:true}).click();
  const grip=tab.locator('[data-split-view="one"] .split-float-grip');await grip.waitFor();
  await tab.setViewportSize({width:1440,height:360});
  await issue(tab,'pane.resize',{splitId:'columns',ratio:.92,span:1434});
  await issue(tab,'pane.focus',{paneId:'right'});
  await grip.click();
  const menu=tab.getByRole('menu',{name:'Placement for one',exact:true});await menu.waitFor();
  for(const name of ['Dock left of focused area','Dock right of focused area','Dock above focused area','Dock below focused area']){
   const item=menu.getByRole('menuitem',{name,exact:true});await browserExpect(item).toHaveAttribute('aria-disabled','true');await browserExpect(item).toHaveAttribute('title','Make the focused area larger before docking.');
  }
  await tab.keyboard.press('ArrowDown');
  await browserExpect(menu.getByRole('menuitem',{name:'Dock left of focused area',exact:true})).toBeFocused();
  await tab.keyboard.press('End');
  await browserExpect(menu.getByRole('menuitem',{name:'Return to main',exact:true})).toBeFocused();
  await tab.keyboard.press('Escape');
  await tab.setViewportSize({width:1440,height:900});
  await issue(tab,'pane.resize',{splitId:'columns',ratio:.5,span:1434});
  await grip.click();
  await menu.getByRole('menuitem',{name:'Dock left of focused area',exact:true}).click();
  await browserExpect(tab.getByRole('alert').filter({hasText:'Dock failed'}).first()).toBeVisible();
  await browserExpect(tab.locator('[data-split-view="one"]')).toBeVisible();
  await expect.poll(()=>grip.evaluate(node=>node===document.activeElement)).toBe(true);
 }finally{await tab.close();}
});

it('sends pane focus once when keyboard focus enters a pane control',async()=>{
 const tab=await page();try{
  await issue(tab,'pane.focus',{paneId:'pane-main'});
  await tab.evaluate(()=>{(window as unknown as {commands:unknown[]}).commands.length=0;});
  for(let step=0;step<20;step++){await tab.keyboard.press('Tab');if(await tab.evaluate(()=>Boolean((document.activeElement as HTMLElement|null)?.closest('[data-split-pane="right"],[data-split-view="two"]'))))break;}
  await tab.waitForFunction(()=>(window as unknown as {commands:{type:string;payload:{paneId?:string}}[]}).commands.filter(command=>command.type==='pane.focus'&&command.payload.paneId==='right').length===1);
  await tab.locator('[data-split-pane="right"]').getByLabel('Area actions',{exact:true}).focus();
  await tab.waitForTimeout(300);
  expect(await tab.evaluate(()=>(window as unknown as {commands:{type:string;payload:{paneId?:string}}[]}).commands.filter(command=>command.type==='pane.focus'&&command.payload.paneId==='right').length)).toBe(1);
 }finally{await tab.close();}
});

it('moves focus to the floating grip after detaching and to the restored tab after return to main',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{(window as unknown as {enableFloat:boolean}).enableFloat=true;});
  await issue(tab,'view.activate',{paneId:'pane-main',viewId:'one'});
  await tab.locator('[data-split-pane="pane-main"] .split-view-grip').click();
  await tab.getByRole('menuitem',{name:'Detach conversation',exact:true}).click();
  await tab.waitForFunction(()=>{const el=document.activeElement as HTMLElement|null;return el&&el.classList.contains('split-float-grip');});
  expect(await tab.evaluate(()=>(document.activeElement as HTMLElement).getAttribute('aria-label')??'')).toContain('Placement and move for');
  await tab.keyboard.press('Enter');
  await tab.getByRole('menuitem',{name:'Return to main',exact:true}).click();
  await tab.waitForFunction(()=>{const el=document.activeElement as HTMLElement|null;return el&&el.getAttribute('role')==='tab'&&el.getAttribute('aria-selected')==='true';});
  expect(await tab.evaluate(()=>(document.querySelector('.split-workspace [role="status"]') as HTMLElement).textContent)).toBe('Conversation returned to main.');
 }finally{await tab.close();}
});

it('falls back to the first visible pane when the recorded destination no longer exists',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{(window as unknown as {commandFault:string}).commandFault='injected fault';});
  await tab.locator('[data-split-pane="pane-main"]').getByLabel('Area actions',{exact:true}).click();
  await tab.getByRole('menuitem',{name:'Split left / right',exact:true}).click();
  await tab.waitForTimeout(400);
  await tab.evaluate(()=>{(window as unknown as {commandFault:string|null}).commandFault=null;});
  // An unrelated successful command re-renders; the stale split record must not throw or strand focus on body permanently.
  await issue(tab,'view.activate',{paneId:'pane-main',viewId:'one'});
  await tab.waitForTimeout(300);
  expect(await tab.evaluate(()=>document.activeElement instanceof HTMLElement&&document.activeElement.isConnected)).toBe(true);
 }finally{await tab.close();}
});


it('preserves three rapid structural operations in FIFO order with fresh serialized revisions',async()=>{
 const tab=await page();try{
  await issue(tab,'view.open',{paneId:'pane-main',view:{id:'three',kind:'thread',binding:{authority:{kind:'local'},threadId:'three'}}});
  await issue(tab,'view.open',{paneId:'pane-main',view:{id:'four',kind:'thread',binding:{authority:{kind:'local'},threadId:'four'}}});
  const startRevision=await tab.evaluate(()=>(window as unknown as {currentLayout:{revision:number}}).currentLayout.revision);
  await tab.evaluate(()=>{
   const globals=window as unknown as {commands:unknown[];holdFirstLayoutCommand:boolean};
   globals.commands=[];globals.holdFirstLayoutCommand=true;
   for(const name of ['one','two','three'])document.querySelector(`[role="tab"][title="${name}"]`)?.dispatchEvent(new MouseEvent('click',{bubbles:true}));
  });
  await expect.poll(()=>tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length)).toBe(1);
  await tab.evaluate(()=>(window as unknown as {finishFirstLayoutCommand:()=>void}).finishFirstLayoutCommand());
  await tab.waitForFunction(()=>(window as unknown as {commands:unknown[]}).commands.length===3);
  const commands=await tab.evaluate(()=>(window as unknown as {commands:{type:string;payload:{viewId:string;baseRevision:number}}[]}).commands);
  expect(commands.map(command=>command.type)).toEqual(['view.activate','view.activate','view.activate']);
  expect(commands.map(command=>command.payload.viewId)).toEqual(['one','two','three']);
  expect(commands.map(command=>command.payload.baseRevision)).toEqual([startRevision,startRevision+1,startRevision+2]);
 }finally{await tab.close();}
});

it('coalesces only adjacent queued resize commits behind a structural operation',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{
   const globals=window as unknown as {commands:unknown[];holdFirstLayoutCommand:boolean};
   globals.commands=[];globals.holdFirstLayoutCommand=true;
   document.querySelector('[role="tab"][title="two"]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));
   const divider=document.querySelector('[role="separator"][aria-label="Resize columns"]');
   divider?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
   divider?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  });
  await expect.poll(()=>tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length)).toBe(1);
  await tab.evaluate(()=>(window as unknown as {finishFirstLayoutCommand:()=>void}).finishFirstLayoutCommand());
  await tab.waitForFunction(()=>(window as unknown as {commands:unknown[]}).commands.length===2);
  expect(await tab.evaluate(()=>(window as unknown as {commands:{type:string}[]}).commands.map(command=>command.type))).toEqual(['view.activate','pane.resize']);
 }finally{await tab.close();}
});


it('does not retry a revision conflict after the layout owner switches',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{
   const globals=window as unknown as {commands:unknown[];holdFirstLayoutCommand:boolean;commandFault:string};
   globals.commands=[];globals.holdFirstLayoutCommand=true;globals.commandFault='revision conflict';
   document.querySelector('[role="tab"][title="two"]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));
  });
  await expect.poll(()=>tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length)).toBe(1);
  await tab.evaluate(()=>(window as unknown as {replaceLayout:()=>void}).replaceLayout());
  await tab.waitForFunction(()=>(window as unknown as {currentLayout:{id:string}}).currentLayout.id==='replacement-layout');
  await tab.evaluate(()=>(window as unknown as {finishFirstLayoutCommand:()=>void}).finishFirstLayoutCommand());
  await tab.waitForTimeout(400);
  expect(await tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length)).toBe(1);
  await browserExpect(tab.locator('[role="alert"]').filter({hasText:"Couldn't apply that change because the layout changed. Try again."})).toBeVisible();
 }finally{await tab.close();}
});

it('clears queued operations when a resize preview is canceled',async()=>{
 const tab=await page();try{
  await tab.evaluate(()=>{
   const globals=window as unknown as {commands:unknown[];holdFirstLayoutCommand:boolean};
   globals.commands=[];globals.holdFirstLayoutCommand=true;
   document.querySelector('[role="tab"][title="one"]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));
   const divider=document.querySelector<HTMLElement>('[role="separator"][aria-label="Resize columns"]');
   divider?.focus();divider?.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
   document.querySelector('[role="tab"][title="two"]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));
  });
  await expect.poll(()=>tab.evaluate(()=>(window as unknown as {commands:unknown[]}).commands.length)).toBe(1);
  await tab.keyboard.press('Escape');
  await tab.evaluate(()=>(window as unknown as {finishFirstLayoutCommand:()=>void}).finishFirstLayoutCommand());
  await tab.waitForTimeout(400);
  expect(await tab.evaluate(()=>(window as unknown as {commands:{type:string}[]}).commands.map(command=>command.type))).toEqual(['view.activate']);
 }finally{await tab.close();}
});

it('does not move focus during initial layout restoration',async()=>{
 const tab=await browser.newPage({viewport:{width:1440,height:900}});try{
  await tab.setContent('<html><head></head><body style="margin:0"><div id="root" style="display:flex;height:100vh"></div></body></html>');
  await tab.addStyleTag({content:'*{box-sizing:border-box}'+css});
  await tab.addScriptTag({content:script});
  await tab.waitForTimeout(400);
  expect(await tab.evaluate(()=>(document.activeElement as HTMLElement).tagName)).toBe('BODY');
 }finally{await tab.close();}
});
});
