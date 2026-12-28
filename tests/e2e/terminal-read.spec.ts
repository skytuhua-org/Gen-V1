import {test,expect,type Page,type Route} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import type {TerminalFixture} from './fixtures/terminal-read';

declare global{interface Window{terminalFixture:TerminalFixture}}
type Read={id:string;projectId:string;threadId?:string;output:string;start:number;cursor:number;exited:boolean;exitCode:number|null;name?:string|null;nameRevision?:number};
type RequestRecord={path:string;method:string;body:Record<string,unknown>|null;csrf:string|undefined};
const result=(id='terminal-a',output='before\r\n',extra:Partial<Read>={}):Read=>({id,projectId:'project-a',threadId:'thread-a',output,start:0,cursor:output.length,exited:false,exitCode:null,...extra});
const json=(route:Route,body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
const failure=(route:Route,code='HTTP_ERROR')=>json(route,{error:{code,message:'Synthetic transient read failure'}},503);
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}
// The phase label and the error line both carry role="status"; scope each query.
const phase=(page:Page)=>page.locator('.live-terminal .panel-toolbar').getByRole('status');
const errorText=(page:Page)=>page.locator('.live-terminal .error-text');
// Find, Rename, Save output and Stop live in one menu; open it if needed and return the item.
const moreTrigger=(page:Page)=>page.getByRole('button',{name:'Terminal actions',exact:true});
async function menuAction(page:Page,name:string){if(await moreTrigger(page).getAttribute('aria-expanded')!=='true')await moreTrigger(page).click();return page.getByRole('menuitem',{name,exact:true});}
const findReady=async(page:Page)=>{await expect(await menuAction(page,'Find')).toBeEnabled();await page.keyboard.press('Escape');};
const tick=(page:Page)=>page.evaluate(()=>new Promise(done=>setTimeout(done,0)));
const bootstrapResponse=(page:Page)=>page.waitForResponse(response=>new URL(response.url()).pathname==='/api/bootstrap',{timeout:4000});
const audits=new WeakMap<Page,{blocked:string[];errors:string[]}>();
test.afterEach(async({page})=>{const audit=audits.get(page);if(audit){expect(audit.blocked).toEqual([]);expect(audit.errors).toEqual([]);}});
async function mount(page:Page,options:{unbound?:boolean;bootstrap?:(route:Route,index:number)=>Promise<void>;create?:(route:Route,body:Record<string,unknown>)=>Promise<void>;read?:(route:Route,index:number)=>Promise<void>;command?:(route:Route,body:Record<string,unknown>)=>Promise<void>}={}){
 const requests:RequestRecord[]=[],blocked:string[]=[],errors:string[]=[];let reads=0,bootstraps=0;audits.set(page,{blocked,errors});
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!=='http://127.0.0.1:5814'){blocked.push(request.url());await route.abort();return;}
  if(!url.pathname.startsWith('/api/')){await route.continue();return;}
  const body=request.method()==='POST'?request.postDataJSON() as Record<string,unknown>:null;
  requests.push({path:url.pathname+url.search,method:request.method(),body,csrf:request.headers()['x-harness-csrf']});
  if(url.pathname==='/api/bootstrap'){bootstraps++;if(options.bootstrap)await options.bootstrap(route,bootstraps);else await json(route,{csrfToken:'synthetic-csrf'});return;}
  if(url.pathname==='/api/terminals'&&body){if(options.create)await options.create(route,body);else await json(route,result(String(body.terminalId),'before\r\n',{projectId:String(body.projectId),threadId:body.threadId as string|undefined}));return;}
  if(/^\/api\/terminals\/[^/]+$/.test(url.pathname)&&request.method()==='GET'){reads++;if(options.read)await options.read(route,reads);else await json(route,result(url.pathname.split('/').at(-1),'',{start:Number(url.searchParams.get('cursor')),cursor:Number(url.searchParams.get('cursor'))}));return;}
  if(/^\/api\/terminals\/[^/]+\/commands$/.test(url.pathname)&&body){if(options.command)await options.command(route,body);else await json(route,result(url.pathname.split('/').at(-2),'',{exited:body.type==='stop'}));return;}
  blocked.push(request.url());await route.abort();
 });
 const query=new URLSearchParams();if(options.unbound)query.set('unbound','');
 await page.goto('/tests/e2e/fixtures/terminal-read.html?'+query);
 await expect(page.locator('.xterm')).toHaveCount(1);
 return {requests,blocked,errors,creates:()=>requests.filter(item=>item.path==='/api/terminals'),reads:()=>requests.filter(item=>item.method==='GET'&&item.path.startsWith('/api/terminals/')),stops:()=>requests.filter(item=>item.body?.type==='stop')};
}
const text=(page:Page)=>page.evaluate(()=>window.terminalFixture.text());

test('read Retry resumes the same cursor and real xterm without duplicate or lost output',async({page},info)=>{
 const gate=deferred();
 const api=await mount(page,{read:async(route,index)=>{if(index===1){await failure(route);return;}if(index===2){await gate.promise;await json(route,result('terminal-a','after\r\n',{start:8,cursor:15}));return;}await json(route,result('terminal-a','',{start:15,cursor:15}));}});
 await expect(errorText(page)).toContainText('Synthetic transient');
 const retry=page.getByRole('button',{name:'Retry',exact:true});await expect(retry).toBeVisible();
 await page.evaluate(()=>{Object.assign(window,{originalTerminal:window.terminalFixture.instances[0],originalDom:document.querySelector('.xterm')});});
 await retry.focus();await retry.press('Enter');await expect(retry).toBeDisabled();await expect.poll(()=>api.reads().length).toBe(2);gate.resolve();
 await expect.poll(()=>text(page)).toContain('after');await expect(phase(page)).toHaveText('Running');await expect(errorText(page)).toHaveCount(0);
 const output=await text(page);expect(output.match(/before/g)).toHaveLength(1);expect(output.match(/after/g)).toHaveLength(1);
 expect(api.creates()).toHaveLength(1);expect(api.reads().slice(0,2).map(item=>item.path)).toEqual(['/api/terminals/terminal-a?projectId=project-a&cursor=8&threadId=thread-a','/api/terminals/terminal-a?projectId=project-a&cursor=8&threadId=thread-a']);
 expect(await page.evaluate(()=>{const saved=window as unknown as {originalTerminal:unknown;originalDom:unknown};return window.terminalFixture.instances.length===1&&saved.originalTerminal===window.terminalFixture.instances[0]&&saved.originalDom===document.querySelector('.xterm');})).toBe(true);
 await page.screenshot({path:info.outputPath('02-candidate-recovered.png')});expect(api.blocked).toEqual([]);expect(api.errors).toEqual([]);
});

test('Stop stays disabled until the matching creation acknowledgment',async({page})=>{
 const gate=deferred();const api=await mount(page,{create:async(route,body)=>{await gate.promise;await json(route,result(String(body.terminalId)));}});
 const stop=await menuAction(page,'Stop');await expect(stop).toBeDisabled();await expect(phase(page)).toHaveText('Starting');
 await stop.dispatchEvent('click');expect(api.stops()).toEqual([]);gate.resolve();await expect(stop).toBeEnabled();await stop.click();await expect(phase(page)).toHaveText('Ended');expect(api.stops()).toHaveLength(1);
 expect(api.stops()[0]).toMatchObject({path:'/api/terminals/terminal-a/commands',csrf:'synthetic-csrf',body:{projectId:'project-a',threadId:'thread-a',type:'stop'}});
});

for(const width of [1024,380])test(`terminal lifecycle keyboard focus moves from Stop to New terminal to input at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:700});
 const api=await mount(page,{unbound:true});
 await expect(phase(page)).toHaveText('Running');
 const stop=await menuAction(page,'Stop');
 const key=width===1024?'Enter':'Space';
 await stop.focus();await stop.press(key);await expect(phase(page)).toHaveText('Ended');
 const replacement=page.getByRole('button',{name:'New terminal',exact:true});
 await expect(replacement).toBeFocused();expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(false);
 await replacement.press(key);await expect.poll(()=>api.creates().length).toBe(2);await expect(phase(page)).toHaveText('Running');
 const input=page.getByRole('textbox',{name:'Terminal input',exact:true});
 await expect(input).toBeFocused();expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(false);
 await page.keyboard.type('echo focus-ok');await expect.poll(()=>api.requests.filter(item=>item.body?.type==='input').map(item=>String(item.body?.data)).join('')).toContain('echo focus-ok');
});

test('terminal lifecycle mouse activation moves focus to the same destinations',async({page})=>{
 const api=await mount(page,{unbound:true});
 await expect(phase(page)).toHaveText('Running');
 await (await menuAction(page,'Stop')).click();await expect(phase(page)).toHaveText('Ended');
 const replacement=page.getByRole('button',{name:'New terminal',exact:true});await expect(replacement).toBeFocused();
 await replacement.click();await expect.poll(()=>api.creates().length).toBe(2);await expect(page.getByRole('textbox',{name:'Terminal input',exact:true})).toBeFocused();
});

test('a passive terminal exit does not move existing outside focus',async({page})=>{
 await mount(page,{unbound:true,read:route=>{const url=new URL(route.request().url());return json(route,result(url.pathname.split('/').at(-1),'done\r\n',{start:8,cursor:14,exited:true,exitCode:0}));}});
 const toggle=page.getByRole('button',{name:'Toggle view',exact:true});await toggle.focus();await expect(toggle).toBeFocused();
 await expect(phase(page)).toHaveText('Ended');await expect(toggle).toBeFocused();
});

test('unmounting cancels a pending lifecycle focus movement',async({page})=>{
 const gate=deferred();
 await mount(page,{unbound:true,command:async(route,body)=>{if(body.type==='stop'){await gate.promise;const id=new URL(route.request().url()).pathname.split('/').at(-2);await json(route,result(id,'before\r\ndone\r\n',{cursor:14,exited:true}));return;}await json(route,result());}});
 const stop=await menuAction(page,'Stop');await stop.focus();await stop.press('Enter');
 await page.evaluate(()=>window.terminalFixture.show(false));await expect(page.locator('.xterm')).toHaveCount(0);gate.resolve();await page.evaluate(()=>window.terminalFixture.show(true));
 await expect(phase(page)).toHaveText('Running');const toggle=page.getByRole('button',{name:'Toggle view',exact:true});await toggle.focus();await tick(page);await expect(toggle).toBeFocused();
 await expect(page.getByRole('button',{name:'New terminal',exact:true})).toHaveCount(0);await expect(page.getByRole('textbox',{name:'Terminal input',exact:true})).not.toBeFocused();
});

test('moving focus outside before Stop settles cancels the lifecycle focus movement',async({page})=>{
 const gate=deferred();
 await mount(page,{unbound:true,command:async(route,body)=>{if(body.type==='stop'){await gate.promise;const id=new URL(route.request().url()).pathname.split('/').at(-2);await json(route,result(id,'before\r\ndone\r\n',{cursor:14,exited:true}));return;}await json(route,result());}});
 const stop=await menuAction(page,'Stop');await stop.focus();await stop.press('Enter');
 const toggle=page.getByRole('button',{name:'Toggle view',exact:true});await toggle.focus();gate.resolve();
 await expect(phase(page)).toHaveText('Ended');await expect(toggle).toBeFocused();await expect(page.getByRole('button',{name:'New terminal',exact:true})).not.toBeFocused();
});

for(const mismatch of [{id:'terminal-other'},{projectId:'project-other'},{threadId:'thread-other'}])test(`creation acknowledgment rejects the wrong ${Object.keys(mismatch)[0]}`,async({page})=>{
 const api=await mount(page,{create:route=>json(route,result('terminal-a','foreign output',mismatch))});
 await expect(errorText(page)).toContainText('does not match');await expect(await menuAction(page,'Stop')).toBeDisabled();
 expect(api.reads()).toEqual([]);expect(api.stops()).toEqual([]);expect(await text(page)).not.toContain('foreign');
 expect(await page.evaluate(()=>localStorage.getItem('gen-terminal:project-a:thread-a:terminal-a'))).toBeNull();
});

test('hide pauses reads, fences late failure and reattaches the acknowledged session without stopping it',async({page})=>{
 const gate=deferred();const api=await mount(page,{read:async(route,index)=>{if(index===1){await gate.promise;await failure(route);return;}await json(route,result('terminal-a','',{start:8,cursor:8}));}});
 await expect.poll(()=>api.reads().length).toBe(1);await page.evaluate(()=>window.terminalFixture.update({active:false}));await expect(page.locator('.xterm')).toHaveCount(0);
 gate.resolve();await page.waitForTimeout(650);await expect(errorText(page)).toHaveCount(0);expect(api.reads()).toHaveLength(1);expect(api.stops()).toEqual([]);
 await page.evaluate(()=>window.terminalFixture.update({active:true}));await expect(phase(page)).toHaveText('Running');await expect.poll(()=>api.creates().length).toBe(2);
 expect(api.creates().map(item=>item.body?.terminalId)).toEqual(['terminal-a','terminal-a']);expect(await text(page)).toContain('before');expect(api.stops()).toEqual([]);
});

for(const change of [{projectId:'project-b'},{threadId:'thread-b'},{terminalId:'terminal-b'}])test(`a late read cannot cross a changed ${Object.keys(change)[0]}`,async({page})=>{
 const gate=deferred();const api=await mount(page,{read:async(route,index)=>{if(index===1){await gate.promise;await json(route,result('terminal-a','obsolete output',{start:8,cursor:23,exited:true}));return;}const url=new URL(route.request().url());await json(route,result(url.pathname.split('/').at(-1),'',{projectId:url.searchParams.get('projectId')!,threadId:url.searchParams.get('threadId')??undefined,start:8,cursor:8}));}});
 await expect.poll(()=>api.reads().length).toBe(1);await page.evaluate(change=>window.terminalFixture.update(change),change);await expect.poll(()=>api.creates().length).toBe(2);await expect(phase(page)).toHaveText('Running');
 gate.resolve();await page.waitForTimeout(650);expect(await text(page)).not.toContain('obsolete');await expect(phase(page)).toHaveText('Running');await expect(errorText(page)).toHaveCount(0);expect(api.stops()).toEqual([]);
});

test('revoked ownership fences a pending create, keyboard input, reads and Stop',async({page})=>{
 const gate=deferred();const api=await mount(page,{create:async route=>{await gate.promise;await json(route,result());}});
 await expect.poll(()=>api.creates().length).toBe(1);await page.evaluate(()=>window.terminalFixture.revoke());gate.resolve();await page.waitForTimeout(650);
 await (await menuAction(page,'Stop')).dispatchEvent('click');expect(api.reads()).toEqual([]);expect(api.stops()).toEqual([]);expect(await text(page)).not.toContain('before');
});

test('disposed creation acknowledgment cannot write output, storage or commands',async({page})=>{
 const gate=deferred();const api=await mount(page,{create:async route=>{await gate.promise;await json(route,result());}});
 await expect.poll(()=>api.creates().length).toBe(1);await page.evaluate(()=>window.terminalFixture.show(false));await expect(page.locator('.xterm')).toHaveCount(0);gate.resolve();await page.waitForTimeout(650);
 expect(api.reads()).toEqual([]);expect(api.stops()).toEqual([]);expect(await page.evaluate(()=>localStorage.getItem('gen-terminal:project-a:thread-a:terminal-a'))).toBeNull();expect(api.errors).toEqual([]);
});

test('a restored unbound session survives remount and explicit New alone chooses another ID',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('gen-terminal:project-a:thread-a:default','restored-terminal'));
 const api=await mount(page,{unbound:true,create:(route,body)=>json(route,result(String(body.terminalId),'restored output',{cursor:15,exited:true}))});
 await expect(phase(page)).toHaveText('Ended');expect(api.creates()[0].body?.terminalId).toBe('restored-terminal');await page.evaluate(()=>window.terminalFixture.show(false));await expect(page.locator('.xterm')).toHaveCount(0);await page.evaluate(()=>window.terminalFixture.show(true));await expect.poll(()=>api.creates().length).toBe(2);
 expect(api.creates()[1].body?.terminalId).toBe('restored-terminal');await page.getByRole('button',{name:'New terminal',exact:true}).click();await expect.poll(()=>api.creates().length).toBe(3);
 expect(api.creates()[2].body?.terminalId).not.toBe('restored-terminal');expect(api.stops()).toEqual([]);
});

test('bound New uses openAnother and never recreates the owned terminal in place',async({page})=>{
 const api=await mount(page,{create:route=>json(route,result('terminal-a','done',{cursor:4,exited:true}))});
 await expect(phase(page)).toHaveText('Ended');await expect(page.getByRole('button',{name:'New terminal',exact:true})).toHaveCount(0);
 await page.evaluate(()=>window.terminalFixture.allowAnother());await page.getByRole('button',{name:'New terminal',exact:true}).click();expect(await page.evaluate(()=>window.terminalFixture.anotherCount())).toBe(1);expect(api.creates()).toHaveLength(1);expect(api.stops()).toEqual([]);
});

test('retrying an unconfirmed create reuses its ID and never offers a fresh one',async({page})=>{
 const api=await mount(page,{create:route=>failure(route)});await expect(phase(page)).toHaveText('Could not start');await expect(await menuAction(page,'Stop')).toBeDisabled();await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'New terminal'})).toHaveCount(0);
 expect(api.creates()).toHaveLength(1);await page.getByRole('button',{name:'Retry',exact:true}).click();await expect.poll(()=>api.creates().length).toBe(2);
 expect(api.creates().map(item=>item.body?.terminalId)).toEqual(['terminal-a','terminal-a']);expect(api.reads()).toEqual([]);
});

test('bounded host output warns before appending and a reported end stops polling',async({page})=>{
 const api=await mount(page,{read:route=>json(route,result('terminal-a','tail\r\n',{start:100,cursor:106,exited:true,exitCode:0}))});
 await expect(phase(page)).toHaveText('Ended');await expect.poll(()=>text(page)).toContain('[Earlier output expired from the bounded host buffer]');expect(await text(page)).toContain('tail');expect(api.reads()).toHaveLength(1);await expect(await menuAction(page,'Stop')).toBeDisabled();
});

test('Stop is single flight and a late read cannot undo its confirmed end',async({page})=>{
 const readGate=deferred(),stopGate=deferred();const api=await mount(page,{read:async route=>{await readGate.promise;await json(route,result('terminal-a','late',{start:8,cursor:12}));},command:async(route,body)=>{if(body.type==='stop'){await stopGate.promise;await json(route,result('terminal-a','before\r\nfinal\r\n',{cursor:15,exited:true}));}else await json(route,result());}});
 await expect.poll(()=>api.reads().length).toBe(1);const stop=await menuAction(page,'Stop');await stop.click();const again=await menuAction(page,'Stop');await expect(again).toBeDisabled();await again.dispatchEvent('click');expect(api.stops()).toHaveLength(1);stopGate.resolve();await expect(phase(page)).toHaveText('Ended');readGate.resolve();await page.waitForTimeout(650);await expect(phase(page)).toHaveText('Ended');expect(await text(page)).not.toContain('late');await expect.poll(()=>text(page)).toContain('final');
});

test('a late failed Stop cannot replace a different terminal owner state',async({page})=>{
 const gate=deferred();const api=await mount(page,{command:async(route,body)=>{if(body.type==='stop'){await gate.promise;await failure(route);}else await json(route,result());}});
 await expect(phase(page)).toHaveText('Running');await (await menuAction(page,'Stop')).click();await page.evaluate(()=>window.terminalFixture.update({terminalId:'terminal-b'}));await expect.poll(()=>api.creates().length).toBe(2);gate.resolve();await page.waitForTimeout(650);await expect(errorText(page)).toHaveCount(0);await expect(phase(page)).toHaveText('Running');
});

test('real scrollback, viewport and input/fit bindings survive read Retry',async({page})=>{
 const output=Array.from({length:2050},(_,index)=>`line-${index}\r\n`).join('');let cursor=output.length;
 const api=await mount(page,{create:route=>json(route,result('terminal-a',output,{cursor})),read:async(route,index)=>{if(index===1){await failure(route);return;}const start=cursor;cursor+=6;await json(route,result('terminal-a','tail\r\n',{start,cursor}));}});
 await expect(page.getByRole('button',{name:'Retry',exact:true})).toBeVisible();await expect.poll(()=>text(page)).toContain('line-2049');await page.evaluate(()=>window.terminalFixture.instances[0].scrollToTop());const before=await page.evaluate(()=>{const terminal=window.terminalFixture.instances[0];return {length:terminal.buffer.active.length,viewport:terminal.buffer.active.viewportY,first:terminal.buffer.active.getLine(0)?.translateToString(),scrollback:terminal.options.scrollback};});
 expect(before.scrollback).toBe(2000);expect(before.length).toBeLessThanOrEqual(2000+100);await page.getByRole('button',{name:'Retry',exact:true}).click();await expect.poll(()=>text(page)).toContain('tail');expect(await page.evaluate(()=>window.terminalFixture.instances.length)).toBe(1);expect(await page.evaluate(()=>window.terminalFixture.instances[0].buffer.active.viewportY)).toBe(before.viewport);
 await page.locator('.xterm-helper-textarea').press('x');await expect.poll(()=>api.requests.some(item=>item.body?.type==='input'&&item.body.data==='x')).toBe(true);await page.setViewportSize({width:700,height:620});await expect.poll(()=>api.requests.filter(item=>item.body?.type==='resize').length).toBeGreaterThan(1);
 await page.evaluate(()=>window.terminalFixture.revoke());const count=api.requests.length;await page.locator('.xterm-helper-textarea').press('y');await page.setViewportSize({width:680,height:600});await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(done,0)))));expect(api.requests).toHaveLength(count);
});

test('retained output review freezes exact text and browser download matches byte-for-byte',async({page})=>{
 const api=await mount(page);await expect(phase(page)).toHaveText('Running');
 const save=await menuAction(page,'Save output');await expect(save).toBeEnabled();await save.click();
 const review=page.getByRole('dialog',{name:'Save terminal output'});const preview=review.getByLabel('Terminal output');
 await expect(preview).toBeFocused();const captured=await preview.inputValue();expect(captured).toContain('before');
 await page.evaluate(()=>window.terminalFixture.instances[0].write('late\r\n'));await expect.poll(()=>text(page)).toContain('late');expect(await preview.inputValue()).toBe(captured);
 const downloadPromise=page.waitForEvent('download');await review.getByRole('button',{name:'Download text',exact:true}).click();const download=await downloadPromise;
 expect(download.suggestedFilename()).toMatch(/^terminal-output-\d{8}-\d{6}Z\.txt$/);
 const path=await download.path();expect(path).toBeTruthy();expect(await readFile(path!,'utf8')).toBe(captured);
 expect(api.requests.some(item=>item.path.includes('export'))).toBe(false);expect(api.errors).toEqual([]);
});

test('ended terminal output remains exportable through the mocked native chooser',async({page})=>{
 await page.addInitScript(()=>{Object.assign(window,{terminalOutputSaves:[],harnessDesktop:{saveTerminalOutput:async(payload:{text:string;filename:string})=>{(window as unknown as {terminalOutputSaves:unknown[]}).terminalOutputSaves.push(payload);return {status:'saved',bytes:new TextEncoder().encode(payload.text).length};}}});});
 await mount(page,{create:route=>json(route,result('terminal-a','done\r\n',{cursor:6,exited:true,exitCode:0}))});await expect(phase(page)).toHaveText('Ended');
 let downloads=0;page.on('download',()=>downloads++);
 await (await menuAction(page,'Save output')).click();const review=page.getByRole('dialog',{name:'Save terminal output'});const captured=await review.getByLabel('Terminal output').inputValue();
 await review.getByRole('button',{name:'Save text…',exact:true}).click();await expect(review).toHaveCount(0);
 const saved=await page.evaluate(()=>(window as unknown as {terminalOutputSaves:{text:string;filename:string}[]}).terminalOutputSaves);expect(saved).toHaveLength(1);expect(saved[0].text).toBe(captured);expect(saved[0].filename).toMatch(/^terminal-output-/);expect(downloads).toBe(0);
});

test('alternate-buffer capture is disabled with an explicit helper until normal buffer returns',async({page})=>{
 await mount(page);const save=await menuAction(page,'Save output');await expect(save).toBeEnabled();
 await page.evaluate(()=>window.terminalFixture.instances[0].write('\x1b[?1049h'));await expect(save).toBeDisabled();await expect(page.getByText('Leave the full-screen terminal application to save primary-buffer output.')).toBeVisible();
 await page.evaluate(()=>window.terminalFixture.instances[0].write('\x1b[?1049l'));await expect(save).toBeEnabled();await expect(page.getByText('Leave the full-screen terminal application to save primary-buffer output.')).toHaveCount(0);
});


for(const theme of ['dark','light'])test(`${theme} narrow keyboard recovery respects reduced motion`,async({page},info)=>{
 await page.setViewportSize({width:320,height:600});await page.emulateMedia({reducedMotion:'reduce'});const api=await mount(page,{read:async(route,index)=>index===1?failure(route):json(route,result('terminal-a','after\r\n',{start:8,cursor:15}))});
 await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);const retry=page.getByRole('button',{name:'Retry',exact:true});await expect(retry).toBeVisible();await retry.focus();await expect(retry).toBeFocused();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);for(const button of await page.locator('.live-terminal button').all()){const box=(await button.boundingBox())!;expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(320);}
 await expect.poll(async()=>page.locator('.live-terminal').evaluate(element=>element.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length)).toBe(0);await page.screenshot({path:info.outputPath(`03-${theme}-narrow-interrupted.png`)});await retry.press('Enter');await expect(phase(page)).toHaveText('Running');expect(api.creates()).toHaveLength(1);expect(api.blocked).toEqual([]);expect(api.errors).toEqual([]);
});

test('unconfirmed unbound creation retains its caller ID across a view remount',async({page})=>{
 let count=0;const api=await mount(page,{unbound:true,create:async(route,body)=>{count++;if(count===1){await failure(route);return;}await json(route,result(String(body.terminalId)));}});
 await expect(phase(page)).toHaveText('Could not start');const requested=api.creates()[0].body?.terminalId;
 await page.evaluate(()=>window.terminalFixture.show(false));await expect(page.locator('.xterm')).toHaveCount(0);await page.evaluate(()=>window.terminalFixture.show(true));await expect(phase(page)).toHaveText('Running');
 expect(api.creates().map(item=>item.body?.terminalId)).toEqual([requested,requested]);expect(api.stops()).toEqual([]);
});

test('authenticated creation renewal reuses its caller ID and renewed CSRF',async({page})=>{
 let count=0;const api=await mount(page,{unbound:true,bootstrap:(route,index)=>json(route,{csrfToken:index===1?'synthetic-old':'synthetic-new'}),create:async(route,body)=>{count++;if(count===1){await json(route,{error:{code:'CSRF_REQUIRED',message:'Synthetic expired session'}},403);return;}await json(route,result(String(body.terminalId)));}});
 await expect(phase(page)).toHaveText('Running');expect(api.creates()).toHaveLength(2);expect(api.creates()[0].body).toEqual(api.creates()[1].body);expect(api.creates().map(item=>item.csrf)).toEqual(['synthetic-old','synthetic-new']);
});

test('a read Retry keeps its cursor through authenticated session renewal',async({page})=>{
 const api=await mount(page,{read:async(route,index)=>{if(index===1){await failure(route);return;}if(index===2){await json(route,{error:{code:'AUTH_REQUIRED',message:'Synthetic expired session'}},401);return;}await json(route,result('terminal-a','after\r\n',{start:8,cursor:15}));}});
 await page.getByRole('button',{name:'Retry',exact:true}).click();await expect.poll(()=>text(page)).toContain('after');await expect(phase(page)).toHaveText('Running');expect(api.creates()).toHaveLength(1);expect(api.reads().slice(0,3).map(item=>new URL(item.path,'http://fixture').searchParams.get('cursor'))).toEqual(['8','8','8']);
});

test('ownership revocation during authentication renewal cannot resend a creation POST',async({page})=>{
 const gate=deferred();const api=await mount(page,{bootstrap:async(route,index)=>{if(index>1)await gate.promise;await json(route,{csrfToken:'synthetic-csrf'});},create:route=>json(route,{error:{code:'CSRF_REQUIRED',message:'Synthetic expired session'}},403)});
 await expect.poll(()=>api.requests.filter(item=>item.path==='/api/bootstrap').length).toBe(2);await page.evaluate(()=>window.terminalFixture.revoke());const renewed=bootstrapResponse(page);gate.resolve();await renewed;await tick(page);expect(api.creates()).toHaveLength(1);expect(api.stops()).toEqual([]);expect(api.reads()).toEqual([]);
});

test('an old creation cannot borrow a replacement guard during an uncommitted owner handoff',async({page})=>{
 const gate=deferred();const api=await mount(page,{bootstrap:async(route,index)=>{if(index>1)await gate.promise;await json(route,{csrfToken:'synthetic-csrf'});},create:route=>json(route,{error:{code:'CSRF_REQUIRED',message:'Synthetic expired session'}},403)});
 await expect.poll(()=>api.requests.filter(item=>item.path==='/api/bootstrap').length).toBe(2);
 await page.evaluate(()=>window.terminalFixture.replaceGuard());
 await expect.poll(()=>page.evaluate(()=>window.terminalFixture.handoffRenders())).toBeGreaterThan(0);
 const renewed=bootstrapResponse(page);gate.resolve();await renewed;await tick(page);
 expect(api.creates()).toHaveLength(1);expect(api.stops()).toEqual([]);expect(api.reads()).toEqual([]);
});

test('an unbound start fails closed when its pending caller ID cannot be retained',async({page})=>{
 await page.addInitScript(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.endsWith(':pending'))throw new DOMException('Synthetic storage unavailable','QuotaExceededError');return original.call(this,key,value);};});
 const api=await mount(page,{unbound:true});await expect(phase(page)).toHaveText('Could not start');await expect(errorText(page)).toContainText('retain');await expect(await menuAction(page,'Stop')).toBeDisabled();
 expect(api.creates()).toEqual([]);await page.evaluate(()=>window.terminalFixture.show(false));await expect(page.locator('.xterm')).toHaveCount(0);await page.evaluate(()=>window.terminalFixture.show(true));await expect(phase(page)).toHaveText('Could not start');expect(api.creates()).toEqual([]);
});


test.describe('terminal rename (#1640)',()=>{
 const named=(name:string|null,rev:number,extra:Partial<Read>={})=>result('terminal-a','',{name,nameRevision:rev,...extra});
 const heading=(page:Page)=>page.locator('.terminal-name-heading');

 test('save posts a rename command and updates the acknowledged heading',async({page})=>{
  let name:string|null=null,rev=0;
  const api=await mount(page,{
   create:async(route,body)=>json(route,result(String(body.terminalId),'before\r\n',{name,nameRevision:rev})),
   read:async(route)=>json(route,named(name,rev,{start:8,cursor:8})),
   command:async(route,body)=>{if(body.type==='rename'){name=String(body.name).trim()||null;rev+=1;await json(route,named(name,rev,{start:8,cursor:8}));return;}await json(route,named(name,rev,{exited:body.type==='stop'}));},
  });
  await expect(phase(page)).toHaveText('Running');await expect(heading(page)).toHaveCount(0);
  await (await menuAction(page,'Rename')).click();
  const input=page.locator('#terminal-name-input');
  await expect(input).toBeFocused();await expect(input).toHaveValue('');
  await input.fill('API');await input.press('Enter');
  await expect(heading(page)).toHaveText('API');await expect(moreTrigger(page)).toBeFocused();
  const calls=api.requests.filter(item=>item.body?.type==='rename');
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({path:'/api/terminals/terminal-a/commands',csrf:'synthetic-csrf',body:{projectId:'project-a',threadId:'thread-a',type:'rename',name:'API'}});
  expect(api.requests.filter(item=>item.body?.type==='input')).toEqual([]);
 });

 test('blank save resets the name and Escape cancels without a request',async({page})=>{
  let name:string|null='API',rev=3;
  const api=await mount(page,{
   create:async(route,body)=>json(route,result(String(body.terminalId),'before\r\n',{name,nameRevision:rev})),
   read:async(route)=>json(route,named(name,rev,{start:8,cursor:8})),
   command:async(route,body)=>{if(body.type==='rename'){name=String(body.name).trim()||null;rev+=1;await json(route,named(name,rev,{start:8,cursor:8}));return;}await json(route,named(name,rev,{exited:body.type==='stop'}));},
  });
  await expect(heading(page)).toHaveText('API');
  await (await menuAction(page,'Rename')).click();
  const input=page.locator('#terminal-name-input');
  await expect(input).toHaveValue('API');
  await expect(page.getByRole('button',{name:'Reset',exact:true})).toBeVisible();
  await input.fill('   ');await page.getByRole('button',{name:'Save',exact:true}).click();
  await expect(heading(page)).toHaveCount(0);
  expect(api.requests.filter(item=>item.body?.type==='rename').map(item=>item.body?.name)).toEqual(['   ']);
  // Escape cancels: reopen, type, Escape, assert no second rename call.
  await (await menuAction(page,'Rename')).click();await input.fill('Other');await input.press('Escape');
  await expect(page.locator('#terminal-name-input')).toHaveCount(0);
  await tick(page);
  expect(api.requests.filter(item=>item.body?.type==='rename')).toHaveLength(1);
 });

 for(const raw of ['  '+'🙂'.repeat(64)+'  ',' '.repeat(100)])test(`rename validates the normalized length ${raw.trim()?'at the limit':'for a blank reset'}`,async({page})=>{
  let name:string|null='Original',revision=3;
  const api=await mount(page,{
   create:async(route,body)=>json(route,result(String(body.terminalId),'before\r\n',{name,nameRevision:revision})),
   read:async route=>json(route,named(name,revision,{start:8,cursor:8})),
   command:async(route,body)=>{name=String(body.name).trim()||null;revision++;await json(route,named(name,revision,{start:8,cursor:8}));},
  });
  await (await menuAction(page,'Rename')).click();const input=page.getByRole('textbox',{name:'Terminal name',exact:true});await input.fill(raw);
  await expect(page.getByRole('button',{name:'Save',exact:true})).toBeEnabled();await input.press('Enter');
  if(raw.trim())await expect(heading(page)).toHaveText(raw.trim());else await expect(heading(page)).toHaveCount(0);
  expect(api.requests.filter(item=>item.body?.type==='rename').map(item=>item.body?.name)).toEqual([raw]);
  expect(api.requests.filter(item=>item.body?.type==='input')).toEqual([]);
 });

 for(const dismiss of ['Escape','Cancel'])test(`rename ${dismiss} restores focus to the menu button`,async({page})=>{
  const api=await mount(page);await (await menuAction(page,'Rename')).click();const input=page.getByRole('textbox',{name:'Terminal name',exact:true});await input.fill('Discard me');
  if(dismiss==='Escape')await input.press('Escape');else await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(input).toHaveCount(0);await expect(moreTrigger(page)).toBeFocused();
  expect(api.requests.filter(item=>item.body?.type==='rename'||item.body?.type==='input')).toEqual([]);
 });

 test('rename cancellation does not restore focus after the owner becomes inactive',async({page})=>{
  const api=await mount(page);await (await menuAction(page,'Rename')).click();
  await page.evaluate(()=>{document.querySelector('input[aria-label="Terminal name"],#terminal-name-input')!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));window.terminalFixture.update({active:false});document.querySelector<HTMLButtonElement>('main>button')!.focus();});
  await expect(page.getByRole('button',{name:'Toggle view',exact:true})).toBeFocused();await expect(await menuAction(page,'Rename')).toBeDisabled();
  expect(api.requests.filter(item=>item.body?.type==='rename'||item.body?.type==='input')).toEqual([]);
 });

 test('client validation blocks overlong and control names without a request',async({page})=>{
  const api=await mount(page,{});
  await (await menuAction(page,'Rename')).click();
  const input=page.locator('#terminal-name-input');
  await input.fill('x'.repeat(65));
  await expect(page.getByRole('button',{name:'Save',exact:true})).toBeDisabled();
  await expect(errorText(page)).toContainText('64 characters');
  await input.fill('line1\u0007line2');
  await expect(errorText(page)).toContainText('control characters');
  await input.fill('Valid');
  await expect(errorText(page)).toHaveCount(0);
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await tick(page);
  expect(api.requests.filter(item=>item.body?.type==='rename')).toEqual([]);
 });

 test('failed save keeps the draft and old heading; retry via Save succeeds',async({page})=>{
  let name:string|null=null,rev=0,failOnce=true;
  await mount(page,{
   create:async(route,body)=>json(route,result(String(body.terminalId),'before\r\n',{name,nameRevision:rev})),
   read:async(route)=>json(route,named(name,rev,{start:8,cursor:8})),
   command:async(route,body)=>{if(body.type==='rename'&&failOnce){failOnce=false;await failure(route);return;}if(body.type==='rename'){name=String(body.name).trim()||null;rev+=1;await json(route,named(name,rev,{start:8,cursor:8}));return;}await json(route,named(name,rev,{exited:body.type==='stop'}));},
  });
  await (await menuAction(page,'Rename')).click();
  const input=page.locator('#terminal-name-input');
  await input.fill('Tests');await input.press('Enter');
  await expect(input).toBeVisible();await expect(input).toHaveValue('Tests');
  await expect(errorText(page)).toContainText('Synthetic transient read failure');
  await expect(heading(page)).toHaveCount(0);
  await page.getByRole('button',{name:'Save',exact:true}).click();
  await expect(heading(page)).toHaveText('Tests');
 });

 test('polls converge other views and stale revisions are ignored',async({page})=>{
  let name:string|null=null,rev=0,reads=0;
  await mount(page,{read:async(route)=>{reads++;if(reads===1){name='Remote';rev=1;}await json(route,named(name,rev,{start:8,cursor:8}));}});
  await expect(heading(page)).toHaveText('Remote');
 });

 test('rename is unavailable until the session is acknowledged and running',async({page})=>{
  const gate=deferred();
  await mount(page,{create:async(route,body)=>{await gate.promise;await json(route,result(String(body.terminalId),'',{name:null,nameRevision:0}));}});
  const button=await menuAction(page,'Rename');
  await expect(button).toBeDisabled();
  gate.resolve();
  await expect(phase(page)).toHaveText('Running');
  await expect(button).toBeEnabled();
 });
});

test('find searches the retained buffer, moves between matches and sends nothing to the shell',async({page})=>{
 const output=Array.from({length:2050},(_,index)=>`line-${index}\r\n`).join('');
 const api=await mount(page,{create:route=>json(route,result('terminal-a',output,{cursor:output.length}))});
 await findReady(page);
 await page.locator('.xterm-helper-textarea').focus();await page.locator('.xterm-helper-textarea').press('Control+f');
 const input=page.locator('.terminal-find input');await expect(input).toBeFocused();
 await input.fill('line-204');
 const expected=await page.evaluate(()=>{const buffer=window.terminalFixture.instances[0].buffer.active;let count=0;for(let row=0;row<buffer.length;row++){if(buffer.getLine(row)?.translateToString().includes('line-204'))count++;}return count;});
 expect(expected).toBeGreaterThan(1);
 const counter=page.locator('.terminal-find .terminal-find-counter');
 await expect(counter).toHaveText(`1 of ${expected}`);
 await input.press('Enter');await expect(counter).toHaveText(`2 of ${expected}`);
 await input.press('Shift+Enter');await expect(counter).toHaveText(`1 of ${expected}`);
 expect(await page.evaluate(()=>{const terminal=window.terminalFixture.instances[0];const selection=terminal.getSelectionPosition();return !!selection&&selection.start.y>=terminal.buffer.active.viewportY&&selection.start.y<terminal.buffer.active.viewportY+terminal.rows;})).toBe(true);
 const before=api.requests.filter(item=>item.body?.type==='input').length;
 await input.press('Escape');await expect(page.locator('.terminal-find')).toHaveCount(0);await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
 await page.locator('.xterm-helper-textarea').press('x');await expect.poll(()=>api.requests.filter(item=>item.body?.type==='input').length).toBe(before+1);
 expect(api.blocked).toEqual([]);expect(api.errors).toEqual([]);
});

for(const modifier of ['Control','Meta'])test(`${modifier}+F opens and refocuses terminal find without reaching the document or the shell`,async({page})=>{
 const api=await mount(page);
 await findReady(page);
 await page.evaluate(()=>{(window as unknown as {findKeys:boolean[]}).findKeys=[];document.addEventListener('keydown',event=>{if(event.key.toLowerCase()==='f'&&(event.ctrlKey||event.metaKey))(window as unknown as {findKeys:boolean[]}).findKeys.push(event.defaultPrevented);});});
 await page.locator('.xterm-helper-textarea').focus();await page.locator('.xterm-helper-textarea').press(`${modifier}+f`);
 const input=page.locator('.terminal-find input');await expect(input).toBeFocused();
 await input.fill('before');await input.evaluate(node=>(node as HTMLInputElement).setSelectionRange(3,3));
 await input.press(`${modifier}+f`);
 await expect(input).toBeFocused();
 expect(await input.evaluate(node=>[(node as HTMLInputElement).selectionStart,(node as HTMLInputElement).selectionEnd])).toEqual([0,6]);
 await input.evaluate(node=>(node as HTMLInputElement).setSelectionRange(3,3));
 await page.getByRole('button',{name:'Match case',exact:true}).focus();
 await page.getByRole('button',{name:'Match case',exact:true}).press(`${modifier}+f`);
 await expect(input).toBeFocused();
 expect(await input.evaluate(node=>[(node as HTMLInputElement).selectionStart,(node as HTMLInputElement).selectionEnd])).toEqual([0,6]);
 expect(await page.evaluate(()=>(window as unknown as {findKeys:boolean[]}).findKeys)).toEqual([]);
 expect(api.requests.filter(item=>item.body?.type==='input')).toEqual([]);
});

test('adding a Find match to the prompt stays available after search refresh and requires a click',async({page})=>{
 const api=await mount(page);
 const excerpts=await page.evaluateHandle(()=>{
  const recorded:string[]=[];
  window.terminalFixture.update({excerptComposer:{projectId:'project-a',threadId:'thread-a',addExcerpt:async excerpt=>{recorded.push(excerpt.text);}}});
  return recorded;
 });
 await (await menuAction(page,'Find')).click();
 await page.locator('.terminal-find input').fill('before');
 await expect(page.locator('.terminal-find-counter')).toHaveText('1 of 1');
 // A write refreshes the active match even when its range does not move.
 await page.evaluate(()=>new Promise<void>(resolve=>{
  const terminal=window.terminalFixture.instances[0];
  const listener=terminal.onSelectionChange(()=>{listener.dispose();resolve();});
  terminal.write('unrelated output\r\n');
 }));
 expect(await page.evaluate(()=>window.terminalFixture.instances[0].getSelection())).toBe('before');
 expect(await excerpts.jsonValue()).toEqual([]);
 const add=page.getByRole('button',{name:'Add selection to prompt'});
 await expect(add).toBeEnabled();
 await add.click();
 await expect.poll(()=>excerpts.jsonValue()).toEqual(['before']);
 expect(api.requests.filter(item=>item.body?.type==='input')).toEqual([]);
});

test('terminal find leaves composing and extra-modifier find keys unhandled',async({page})=>{
 const api=await mount(page);
 await (await menuAction(page,'Find')).click();
 const input=page.locator('.terminal-find input');await expect(input).toBeFocused();await input.fill('before');
 const observed=await input.evaluate(node=>{
  const input=node as HTMLInputElement;
  return [{ctrlKey:true,isComposing:true},{ctrlKey:true,keyCode:229},{ctrlKey:true,shiftKey:true},{ctrlKey:true,altKey:true},{ctrlKey:true,metaKey:true}].map(modifiers=>{
   input.setSelectionRange(3,3);
   const event=new KeyboardEvent('keydown',{key:'f',bubbles:true,cancelable:true,...modifiers});input.dispatchEvent(event);
   return {prevented:event.defaultPrevented,selection:[input.selectionStart,input.selectionEnd]};
  });
 });
 expect(observed).toEqual(Array.from({length:5},()=>({prevented:false,selection:[3,3]})));
 expect(api.requests.filter(item=>item.body?.type==='input')).toEqual([]);
});

test('find reports no results and disables match navigation',async({page})=>{
 const api=await mount(page,{create:route=>json(route,result('terminal-a','before\r\n'))});
 await findReady(page);
 await page.locator('.xterm-helper-textarea').focus();await page.locator('.xterm-helper-textarea').press('Control+f');
 const input=page.locator('.terminal-find input');await input.fill('zzz');
 await expect(page.locator('.terminal-find .terminal-find-counter')).toHaveText('No results');
 await expect(page.getByRole('button',{name:'Previous match',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Next match',exact:true})).toBeDisabled();
 expect(api.errors).toEqual([]);
});

test('match case narrows a literal find',async({page})=>{
 const api=await mount(page,{create:route=>json(route,result('terminal-a','Error error ERROR\r\n',{cursor:19}))});
 await findReady(page);
 await page.locator('.xterm-helper-textarea').focus();await page.locator('.xterm-helper-textarea').press('Control+f');
 const input=page.locator('.terminal-find input');await input.fill('error');
 const counter=page.locator('.terminal-find .terminal-find-counter');
 await expect(counter).toHaveText('1 of 3');
 await page.getByRole('button',{name:'Match case',exact:true}).click();
 await expect(counter).toHaveText('1 of 1');
 expect(api.requests.filter(item=>item.body?.type==='input')).toEqual([]);
});

test('find works on an ended terminal over its retained output',async({page})=>{
 const api=await mount(page,{create:route=>json(route,result('terminal-a','done tail\r\n',{cursor:11,exited:true,exitCode:0}))});
 await expect(phase(page)).toHaveText('Ended');
 await findReady(page);
 await page.locator('.xterm-helper-textarea').focus();await page.locator('.xterm-helper-textarea').press('Control+f');
 const input=page.locator('.terminal-find input');await input.fill('tail');
 await expect(page.locator('.terminal-find .terminal-find-counter')).toHaveText('1 of 1');
 expect(api.requests.filter(item=>item.body?.type==='input')).toEqual([]);
});

test('new output refreshes the find counter without moving the active match',async({page})=>{
 const gate=deferred();
 const api=await mount(page,{create:route=>json(route,result('terminal-a','ready\r\n',{cursor:7})),read:async route=>{await gate.promise;await json(route,result('terminal-a','ready\r\n',{start:7,cursor:14}));}});
 await findReady(page);
 await page.locator('.xterm-helper-textarea').focus();await page.locator('.xterm-helper-textarea').press('Control+f');
 const input=page.locator('.terminal-find input');await input.fill('ready');
 const counter=page.locator('.terminal-find .terminal-find-counter');
 await expect(counter).toHaveText('1 of 1');
 const selected=await page.evaluate(()=>window.terminalFixture.instances[0].getSelectionPosition());expect(selected).toBeTruthy();
 await expect.poll(()=>api.reads().length).toBe(1);gate.resolve();
 await expect(counter).toHaveText('1 of 2',{timeout:3000});
 expect(await page.evaluate(()=>window.terminalFixture.instances[0].getSelectionPosition())).toEqual(selected);
 expect(api.requests.filter(item=>item.body?.type==='input')).toEqual([]);
});

test('the menu opens the row and closing it returns focus to the terminal',async({page})=>{
 const api=await mount(page);
 await (await menuAction(page,'Find')).click();
 await expect(page.locator('.terminal-find input')).toBeFocused();
 await page.getByRole('button',{name:'Close find',exact:true}).click();
 await expect(page.locator('.terminal-find')).toHaveCount(0);await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
 expect(api.requests.filter(item=>item.body?.type==='input')).toEqual([]);
});

test('malformed initial terminal evidence fails closed before output is written',async({page})=>{
 await mount(page,{create:route=>json(route,result('terminal-a','before\r\n',{cursor:9}))});
 await expect(errorText(page)).toContainText('The terminal response is invalid.');
 await expect(phase(page)).toHaveText('Could not start');
 expect(await text(page)).not.toContain('before');
});

test('Escape inside the find row does not reach the window stop shortcut',async({page})=>{
 await mount(page);
 await findReady(page);
 await page.locator('.xterm-helper-textarea').focus();await page.locator('.xterm-helper-textarea').press('Control+f');
 await page.evaluate(()=>{(window as unknown as {escapes:number}).escapes=0;window.addEventListener('keydown',event=>{if(event.key==='Escape')(window as unknown as {escapes:number}).escapes++;});});
 const input=page.locator('.terminal-find input');await expect(input).toBeFocused();await input.press('Escape');
 await expect(page.locator('.terminal-find')).toHaveCount(0);
 expect(await page.evaluate(()=>(window as unknown as {escapes:number}).escapes)).toBe(0);
});

for(const theme of ['dark','light'])test(`${theme} narrow find row stays inside 320px with no running animations`,async({page},info)=>{
 await page.setViewportSize({width:320,height:600});await page.emulateMedia({reducedMotion:'reduce'});
 const api=await mount(page);
 await page.evaluate(value=>{document.documentElement.dataset.theme=value;},theme);
 await (await menuAction(page,'Find')).click();
 const input=page.locator('.terminal-find input');await input.fill('before');await page.waitForTimeout(200);
 for(const button of await page.locator('.live-terminal button').all()){const box=(await button.boundingBox())!;expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(320);}
 await expect.poll(async()=>page.locator('.live-terminal').evaluate(element=>element.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length)).toBe(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:info.outputPath(`04-${theme}-narrow-find.png`)});
 await page.setViewportSize({width:1000,height:760});await page.screenshot({path:info.outputPath(`05-${theme}-find.png`)});
 expect(api.blocked).toEqual([]);expect(api.errors).toEqual([]);
});

test('find highlight colors keep 4.5:1 contrast on the dark terminal',()=>{
 const luminance=(hex:string)=>{const channel=[1,3,5].map(index=>parseInt(hex.slice(index,index+2),16)/255).map(value=>value<=0.03928?value/12.92:Math.pow((value+0.055)/1.055,2.4));return 0.2126*channel[0]+0.7152*channel[1]+0.0722*channel[2];};
 const ratio=(a:string,b:string)=>{const[light,dark]=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (light+0.05)/(dark+0.05);};
 expect(ratio('#dedede','#4a3b12')).toBeGreaterThanOrEqual(4.5);
 expect(ratio('#dedede','#7a5000')).toBeGreaterThanOrEqual(4.5);
});

// --- #1536 clickable terminal links (Ctrl/⌘+click http(s) URLs) ---
async function linkCell(page:Page,needle:string,{col=0,rowSkip=0,offset=0}:{col?:number;rowSkip?:number;offset?:number}={}){
 const handle=await page.waitForFunction(({needle,col,rowSkip,offset})=>{
  const rows=[...document.querySelectorAll<HTMLElement>('.xterm-rows > div')];
  let matched=-1;
  for(let index=0;index<rows.length;index++)if((rows[index]!.textContent??'').includes(needle)){matched=index;break;}
  if(matched<0)return null;
  const row=rows[matched+rowSkip];if(!row)return null;
  const screen=document.querySelector<HTMLElement>('.xterm-screen')!.getBoundingClientRect();
  const cw=screen.width/window.terminalFixture.instances[0]!.cols;
  const text=row.textContent??'';
  const at=col>0?col:Math.max(0,(matched+rowSkip===matched?text.indexOf(needle)+offset:Math.floor(window.terminalFixture.instances[0]!.cols/2)));
  const box=row.getBoundingClientRect();
  return {x:screen.x+(at+0.5)*cw,y:box.y+box.height/2};
 },{needle,col,rowSkip,offset});
 const point=await handle.jsonValue();
 return point as {x:number;y:number};
}
const stubDesktop=async(page:Page,fail=false)=>page.addInitScript(bad=>{
 const opened:string[]=[];Object.assign(window,{opened,harnessDesktop:{openExternal:async(url:string)=>{if(bad)throw new Error('Synthetic open failure');opened.push(url);}}});
},fail);
const stubWindowOpen=async(page:Page)=>page.addInitScript(()=>{
 const opened:unknown[][]=[];Object.assign(window,{opened,open:(url:string,target:string,features:string)=>{opened.push([url,target,features]);return null;}});
});
const noInput=(api:{requests:RequestRecord[]})=>api.requests.filter(item=>item.body?.type==='input');

test('Ctrl+click a printed http(s) URL opens it once via the desktop bridge and shows the hover hint',async({page})=>{
 await stubDesktop(page);
 const api=await mount(page,{create:async(route,body)=>json(route,result(String(body.terminalId),'see https://example.com/docs?a=1 for details\r\n'))});
 await expect.poll(()=>text(page)).toContain('https://example.com/docs?a=1');
 const hint=page.locator('.terminal-link-hint');
 const point=await linkCell(page,'https://example.com/docs?a=1');
 await page.mouse.move(point.x,point.y);await expect(hint).toHaveText('Ctrl+click to open');
 await page.keyboard.down('Control');await page.mouse.click(point.x,point.y);await page.keyboard.up('Control');
 await expect.poll(()=>page.evaluate(()=>(window as unknown as {opened:string[]}).opened)).toEqual(['https://example.com/docs?a=1']);
 await page.evaluate(()=>window.terminalFixture.revoke());
 await page.keyboard.down('Control');await page.mouse.click(point.x,point.y);await page.keyboard.up('Control');
 expect(await page.evaluate(()=>(window as unknown as {opened:string[]}).opened)).toHaveLength(1);
 expect(noInput(api)).toEqual([]);expect(api.blocked).toEqual([]);expect(api.errors).toEqual([]);
});

test('plain click and drag over a URL keep selection and open nothing',async({page})=>{
 await stubDesktop(page);
 const api=await mount(page,{create:async(route,body)=>json(route,result(String(body.terminalId),'see https://example.com/docs?a=1 for details\r\n'))});
 await expect.poll(()=>text(page)).toContain('https://example.com/docs?a=1');
 const point=await linkCell(page,'https://example.com/docs?a=1');
 await page.mouse.click(point.x,point.y);
 const start=await linkCell(page,'https://example.com',{col:0});
 const end=await linkCell(page,'https://example.com',{col:30});
 await page.mouse.move(start.x,start.y);await page.mouse.down();await page.mouse.move(end.x,end.y,{steps:5});await page.mouse.up();
 expect(await page.evaluate(()=>(window as unknown as {opened:string[]}).opened)).toEqual([]);
 expect(await page.evaluate(()=>window.terminalFixture.instances[0]!.getSelection())).toContain('example.com');
 expect(noInput(api)).toEqual([]);expect(api.errors).toEqual([]);
});

test('unsafe schemes in output never hint or open',async({page})=>{
 await stubDesktop(page);
 const api=await mount(page,{create:async(route,body)=>json(route,result(String(body.terminalId),'javascript:alert(1) file:///etc/passwd ftp://x.example\r\n'))});
 await expect.poll(()=>text(page)).toContain('file:///etc/passwd');
 for(const needle of ['alert','passwd','x.example']){
  const point=await linkCell(page,needle);
  await page.mouse.move(point.x,point.y);await page.waitForTimeout(60);
  await page.keyboard.down('Control');await page.mouse.click(point.x,point.y);await page.keyboard.up('Control');
 }
 expect(await page.locator('.terminal-link-hint').count()).toBe(0);
 expect(await page.evaluate(()=>(window as unknown as {opened:string[]}).opened)).toEqual([]);
 expect(noInput(api)).toEqual([]);expect(api.errors).toEqual([]);
});

test('a URL wrapped across rows opens whole from the second row',async({page})=>{
 await stubDesktop(page);
 const url='https://example.com/'+'segment-'.repeat(20)+'end';
 const api=await mount(page,{create:async(route,body)=>json(route,result(String(body.terminalId),url+'\r\n'))});
 await expect.poll(()=>text(page)).toContain('end');
 const point=await linkCell(page,url.slice(0,16),{rowSkip:1,col:10});
 await page.keyboard.down('Control');await page.mouse.click(point.x,point.y);await page.keyboard.up('Control');
 await expect.poll(()=>page.evaluate(()=>(window as unknown as {opened:string[]}).opened)).toEqual([url]);
 expect(noInput(api)).toEqual([]);expect(api.errors).toEqual([]);
});

test('Ctrl+click in mouse reporting mode opens the link without forwarding mouse input',async({page})=>{
 await stubDesktop(page);
 const api=await mount(page,{create:async(route,body)=>json(route,result(String(body.terminalId),'\x1b[?1000h\x1b[?1006hsee https://example.com/docs?a=1 for details\r\n'))});
 await expect.poll(()=>text(page)).toContain('https://example.com/docs?a=1');
 const point=await linkCell(page,'https://example.com/docs?a=1');
 await page.mouse.move(point.x,point.y);await expect(page.locator('.terminal-link-hint')).toHaveText('Ctrl+click to open');
 await page.keyboard.down('Control');await page.mouse.click(point.x,point.y);await page.keyboard.up('Control');
 await expect.poll(()=>page.evaluate(()=>(window as unknown as {opened:string[]}).opened)).toEqual(['https://example.com/docs?a=1']);
 expect(noInput(api)).toEqual([]);expect(api.errors).toEqual([]);
});

test('OSC 8 links use the same modifier rule and never show a dialog',async({page})=>{
 await stubDesktop(page);
 let dialogs=0;page.on('dialog',dialog=>{dialogs++;void dialog.dismiss();});
 const api=await mount(page,{create:async(route,body)=>json(route,result(String(body.terminalId),'\x1b]8;;https://example.com/osc\x1b\\label\x1b]8;;\x1b\\\r\n'))});
 await expect.poll(()=>text(page)).toContain('label');
 const point=await linkCell(page,'label');
 await page.mouse.move(point.x,point.y);await expect(page.locator('.terminal-link-hint')).toHaveText('Ctrl+click to open');
 await page.mouse.click(point.x,point.y);await page.waitForTimeout(120);
 expect(dialogs).toBe(0);
 await page.keyboard.down('Control');await page.mouse.click(point.x,point.y);await page.keyboard.up('Control');
 await expect.poll(()=>page.evaluate(()=>(window as unknown as {opened:string[]}).opened)).toEqual(['https://example.com/osc']);
 expect(noInput(api)).toEqual([]);expect(api.errors).toEqual([]);
});

test('browser host opens links with target _blank and noopener,noreferrer',async({page})=>{
 await stubWindowOpen(page);
 const api=await mount(page,{create:async(route,body)=>json(route,result(String(body.terminalId),'see https://example.com/docs?a=1 for details\r\n'))});
 await expect.poll(()=>text(page)).toContain('https://example.com/docs?a=1');
 const point=await linkCell(page,'https://example.com/docs?a=1');
 await page.keyboard.down('Control');await page.mouse.click(point.x,point.y);await page.keyboard.up('Control');
 await expect.poll(()=>page.evaluate(()=>(window as unknown as {opened:unknown[][]}).opened)).toEqual([['https://example.com/docs?a=1','_blank','noopener,noreferrer']]);
 expect(noInput(api)).toEqual([]);expect(api.errors).toEqual([]);
});

test('a rejected open shows a transient failure hint without the New terminal button',async({page})=>{
 await stubDesktop(page,true);
 const api=await mount(page,{create:async(route,body)=>json(route,result(String(body.terminalId),'see https://example.com/docs?a=1 for details\r\n'))});
 await expect.poll(()=>text(page)).toContain('https://example.com/docs?a=1');
 const hint=page.locator('.terminal-link-hint');
 const point=await linkCell(page,'https://example.com/docs?a=1');
 await page.mouse.move(point.x,point.y);await expect(hint).toHaveText('Ctrl+click to open');
 await page.keyboard.down('Control');await page.mouse.click(point.x,point.y);await page.keyboard.up('Control');
 await expect(hint).toHaveText('Could not open link');await expect(hint).toHaveAttribute('data-state','failed');
 expect(await page.getByRole('button',{name:'New terminal',exact:true}).count()).toBe(0);
 await expect(hint).toHaveCount(0,{timeout:6000});
 expect(api.errors).toEqual([]);
});

test('links keep working after the terminal ends',async({page})=>{
 await stubDesktop(page);
 const api=await mount(page,{create:async(route,body)=>json(route,result(String(body.terminalId),'see https://example.com/docs?a=1 for details\r\n',{exited:true,exitCode:0}))});
 await expect(phase(page)).toHaveText('Ended');await expect.poll(()=>text(page)).toContain('https://example.com/docs?a=1');
 const point=await linkCell(page,'https://example.com/docs?a=1');
 await page.mouse.move(point.x,point.y);await expect(page.locator('.terminal-link-hint')).toHaveText('Ctrl+click to open');
 await page.keyboard.down('Control');await page.mouse.click(point.x,point.y);await page.keyboard.up('Control');
 await expect.poll(()=>page.evaluate(()=>(window as unknown as {opened:string[]}).opened)).toEqual(['https://example.com/docs?a=1']);
 expect(noInput(api)).toEqual([]);expect(api.errors).toEqual([]);
});

for(const theme of ['dark','light'])test(`${theme} link hint fits narrow and wide layouts without motion`,async({page},info)=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 await stubDesktop(page);
 const api=await mount(page,{create:async(route,body)=>json(route,result(String(body.terminalId),'see https://example.com/docs?a=1 for details\r\n'))});
 await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
 await expect.poll(()=>text(page)).toContain('https://example.com/docs?a=1');
 const point=await linkCell(page,'https://example.com/docs?a=1');
 await page.mouse.move(point.x,point.y);await expect(page.locator('.terminal-link-hint')).toHaveText('Ctrl+click to open');
 await page.screenshot({path:info.outputPath(`06-${theme}-link-hint.png`)});
 const wideCols=await page.evaluate(()=>window.terminalFixture.instances[0]!.cols),rowLayout=()=>page.evaluate(()=>[...document.querySelectorAll<HTMLElement>('.xterm-rows > div')].map(row=>row.textContent??'').join('\n'));
 const wideLayout=await rowLayout();
 await page.setViewportSize({width:320,height:600});
 await expect.poll(async()=>page.evaluate(()=>window.terminalFixture.instances[0]!.cols)).not.toBe(wideCols);
 await expect.poll(rowLayout).not.toBe(wideLayout);
 await expect.poll(async()=>{const before=await rowLayout();await page.evaluate(()=>new Promise(requestAnimationFrame));return (await rowLayout())===before;}).toBe(true);
 await page.mouse.move(8,8);
 const point2=await linkCell(page,'example.com',{offset:5});
 await page.mouse.move(point2.x,point2.y,{steps:3});await expect(page.locator('.terminal-link-hint')).toHaveText('Ctrl+click to open');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 for(const button of await page.locator('.live-terminal button').all()){const box=(await button.boundingBox())!;expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(320);}
 await expect.poll(async()=>page.locator('.live-terminal').evaluate(element=>element.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length)).toBe(0);
 await page.screenshot({path:info.outputPath(`05-${theme}-narrow-link-hint.png`)});
 expect(api.blocked).toEqual([]);expect(api.errors).toEqual([]);
});

const inputs=(api:{requests:RequestRecord[]})=>api.requests.filter(item=>item.body?.type==='input').map(item=>String(item.body?.data));
test('typed keys wait for the request before them and arrive in order',async({page})=>{
 const gate=deferred();let first=true;
 const api=await mount(page,{command:async(route,body)=>{if(body.type==='input'&&first){first=false;await gate.promise;}await json(route,result('terminal-a',''));}});
 await expect(phase(page)).toHaveText('Running');await page.locator('.xterm-helper-textarea').focus();
 await page.keyboard.type('enough');await expect.poll(()=>inputs(api)).toEqual(['e']);
 gate.resolve();await expect.poll(()=>inputs(api)).toEqual(['e','nough']);
});

test('Ctrl+C copies a selection and interrupts without one; Ctrl+V pastes',async({page,context})=>{
 await context.grantPermissions(['clipboard-read','clipboard-write']);
 const api=await mount(page);await expect(phase(page)).toHaveText('Running');await expect.poll(()=>text(page)).toContain('before');
 await page.locator('.xterm-helper-textarea').focus();await page.evaluate(()=>window.terminalFixture.instances[0].select(0,0,6));
 await page.keyboard.press('Control+c');
 await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe('before');
 await expect.poll(()=>page.evaluate(()=>window.terminalFixture.instances[0].hasSelection())).toBe(false);expect(inputs(api)).toEqual([]);
 await page.keyboard.press('Control+c');await expect.poll(()=>inputs(api)).toEqual(['\x03']);
 await page.keyboard.press('Control+v');await expect.poll(()=>inputs(api).join('')).toBe('\x03before');
});

test('a shell that ended with the last app start is replaced once by a new one',async({page})=>{
 let creates=0;
 const api=await mount(page,{unbound:true,create:async(route,body)=>{creates++;if(creates===2)await json(route,{error:{code:'TERMINAL_ENDED',message:'The host restarted.'}},400);else await json(route,result(String(body.terminalId),'ready\r\n'));}});
 await expect(phase(page)).toHaveText('Running');
 await page.evaluate(()=>window.terminalFixture.show(false));await expect(page.locator('.xterm')).toHaveCount(0);await page.evaluate(()=>window.terminalFixture.show(true));
 await expect.poll(()=>api.creates().length).toBe(3);await expect(phase(page)).toHaveText('Running');await expect(errorText(page)).toHaveCount(0);
 const ids=api.creates().map(item=>item.body?.terminalId);expect(ids[1]).toBe(ids[0]);expect(ids[2]).not.toBe(ids[0]);
});
