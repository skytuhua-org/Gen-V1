import {afterAll,beforeAll,expect,it} from 'vitest';
import {build} from 'esbuild';
import {chromium,type Browser} from '@playwright/test';
import {newTestPage} from './fixtures/bundled-browser.ts';
import {createServer,type Server} from 'node:http';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {Store} from '../packages/storage/store.ts';
import {Service} from '../packages/core/service.ts';
import {buildServer} from '../apps/server/server.ts';
import type {PluginRegistry} from '../packages/plugins/host.ts';
import {trustedPluginDocument,trustedPluginManifest,trustedPluginScript} from './fixtures/trusted-plugin-frame.ts';

let browser:Browser,app:Awaited<ReturnType<typeof buildServer>>,attacker:Server,service:Service,store:Store;
let directory='',documentPath='',documentName='',origin='',attackerOrigin='',externalLoads=0,harnessCookieValue='';
const launchToken='a'.repeat(64),custodyPage=(path:string)=>`${origin}${path}#launch=${launchToken}`;
const operations:string[]=[],slow=new Map<string,(value:unknown)=>void>();
const manifest=trustedPluginManifest;
const parentDocument='<!doctype html><meta charset="utf-8"><html><body><div id="root"></div><button id="flush">Save and close</button><output id="saved"></output><script src="/__custody-parent.js"></script></body></html>';
async function bundle(contents:string,development=false,globalName?:string){return (await build({stdin:{contents,resolveDir:resolve('.'),loader:'tsx'},bundle:true,write:false,platform:'browser',format:'iife',globalName,define:{'process.env.NODE_ENV':JSON.stringify(development?'development':'production')},nodePaths:(process.env.NODE_PATH??'').split(delimiter).filter(Boolean),loader:{'.css':'empty'}})).outputFiles[0].text;}
async function listen(server:Server){await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;}
async function authenticatedPage(){
 const page=await newTestPage(browser);
 await page.context().addCookies([{name:'harness_session',value:harnessCookieValue,url:origin,httpOnly:true,sameSite:'Strict'}]);
 return page;
}
beforeAll(async()=>{
 directory=await mkdtemp(join(tmpdir(),'gen-plugin-custody-'));
 attacker=createServer((request,response)=>{response.setHeader('Content-Type','text/html');if(request.url?.startsWith('/widget/')){response.end('<!doctype html><meta charset="utf-8"><p>Generated widget shell</p>');return;}externalLoads++;response.end(`<!doctype html><meta charset="utf-8"><script>
  const query=new URLSearchParams(location.search),session=query.get('session');window.received=[];
  addEventListener('message',event=>{window.received.push(event.data);if(event.data?.type==='gen.plugin.flush')parent.postMessage({type:'gen.plugin.flushed',session:event.data.session,id:event.data.id,ok:true},'*');});
  parent.postMessage({type:'gen.plugin.request',pluginId:'sample-plugin',session,id:'forged-before-load',operation:'state.read',input:{key:'attacker'}},'*');
  parent.postMessage({type:'gen.plugin.connect',pluginId:'sample-plugin',session},'*',[new MessageChannel().port1]);
  parent.postMessage({type:'gen.plugin.flushed',session,id:query.get('flush'),ok:true},'*');
 </script>`);});attackerOrigin=await listen(attacker);
 const probe=createServer();const free=await listen(probe);const port=Number(new URL(free).port);await new Promise<void>(resolve=>probe.close(()=>resolve()));
 store=new Store(join(directory,'store'));
 // Only the real document/plug-in routes are exercised; no model/runtime starts.
 service={store,dispose:async()=>{}} as unknown as Service;
 const registry={list:()=>[manifest],validateSurface:async()=>true,readAsset:async()=>({bytes:Buffer.from(trustedPluginDocument),contentType:'text/html'}),dispatch:async(_id:string,operation:string,input:{key?:string})=>{operations.push(input.key??operation);if(input.key?.startsWith('slow'))return new Promise(resolve=>slow.set(input.key!,resolve));return {private:'owner-only',key:input.key};}} as unknown as PluginRegistry;
 app=await buildServer(service,{port,dev:false,launchToken,widgetPort:Number(new URL(attackerOrigin).port),plugins:registry});
 const parentJs=await bundle(`import React from 'react';import {flushSync} from 'react-dom';import {createRoot} from 'react-dom/client';import {PluginFrame} from './apps/web/src/PluginFrame.tsx';import {prepareEditorHandoff} from './apps/web/src/editor-handoff.ts';
  const manifest=${JSON.stringify(manifest)};window.__lastFlush='';window.__globalRequests=[];addEventListener('message',event=>{if(event.data?.type==='gen.plugin.request')window.__globalRequests.push(event.data.id);});const original=MessagePort.prototype.postMessage;MessagePort.prototype.postMessage=function(value,...rest){if(value?.type==='gen.plugin.flush')window.__lastFlush=value.id;return original.call(this,value,...rest);};
  const surface=location.search.includes('scoped')?{kind:'plugin',pluginId:'sample-plugin',scopeId:'project-a',surfaceId:'plan',resourceId:'order-a'}:undefined;
  window.__portCloses=0;const close=MessagePort.prototype.close;MessagePort.prototype.close=function(){window.__portCloses++;return close.call(this);};window.__readyOwners=[];window.__pluginFrameLoads=0;document.addEventListener('load',event=>{if(event.target instanceof HTMLIFrameElement)window.__pluginFrameLoads++;},true);const held=new Promise(()=>{});function Block({mode}){if(mode){window.__blockedMode=mode;throw held;}return null;}
  function Harness(){const[mode,setMode]=React.useState(0);React.useEffect(()=>{window.__committedMode=mode;},[mode]);window.__speculate=()=>React.startTransition(()=>setMode(1));window.__hide=()=>flushSync(()=>setMode(2));window.__reveal=()=>flushSync(()=>setMode(0));return <React.Suspense fallback={<p id="suspended">Suspended</p>}><PluginFrame plugin={manifest} surface={surface} theme="dark" active={mode!==1} onReady={()=>{window.__readyOwners.push(mode?'uncommitted':'committed');document.body.dataset.ready='true';}}/><Block mode={mode}/></React.Suspense>;}
  const root=createRoot(document.getElementById('root'));root.render(<React.StrictMode><Harness/></React.StrictMode>);window.__unmount=()=>root.unmount();
  document.getElementById('flush').onclick=()=>{document.getElementById('saved').textContent='pending';void prepareEditorHandoff().then(()=>{document.getElementById('saved').textContent='saved';},()=>{document.getElementById('saved').textContent='blocked';});};`,true);
 // Match the real installed-package ordering: the server injects the actual
 // classic GenPluginUI host runtime in <head>, before the private UI script.
 const runtimeJs=await bundle(`export * from './apps/web/src/plugin-runtime.tsx';`,false,'GenPluginUI');
 const childJs=trustedPluginScript;
 app.get('/plugin-runtime/runtime.js',(_request,reply)=>reply.type('text/javascript').send(runtimeJs));
 app.get('/plugin-runtime/runtime.css',(_request,reply)=>reply.type('text/css').send(''));
 app.get('/__custody-parent.js',(_request,reply)=>reply.type('text/javascript').send(parentJs));
 app.get('/__custody-child.js',(_request,reply)=>reply.type('text/javascript').send(childJs));
 // The unrestricted document deliberately removes the CSP layer so that a real
 // replacement document exercises the independent document-bound RPC defense.
 app.get('/__custody-unrestricted',(_request,reply)=>reply.type('text/html').send(parentDocument));
 documentName=`plugin-custody-${randomUUID()}.html`;documentPath=resolve('dist/web',documentName);await mkdir(resolve('dist/web'),{recursive:true});await writeFile(documentPath,parentDocument,{flag:'wx'});
 origin=await app.listen({port,host:'127.0.0.1'});
 const bootstrap=await app.inject({url:'/api/bootstrap',headers:{host:new URL(origin).host,'x-harness-launch':launchToken}});
 harnessCookieValue=String(bootstrap.headers['set-cookie']??'').split(';')[0].split('=')[1]??'';
 browser=await chromium.launch({headless:true,...(process.env.GEN_TEST_CHROMIUM_EXECUTABLE?{executablePath:process.env.GEN_TEST_CHROMIUM_EXECUTABLE}:{})});
});
afterAll(async()=>{for(const finish of slow.values())finish(null);await browser?.close();await app?.close();await service?.dispose();store?.close();if(attacker?.listening)await new Promise<void>(resolve=>attacker.close(()=>resolve()));if(documentPath)await rm(documentPath,{force:true});if(directory)await rm(directory,{recursive:true,force:true});});

it('issues a one-time trusted bootstrap proof inside plug-in frame documents',async()=>{
 const host=new URL(origin).host,bootstrap=await app.inject({url:'/api/bootstrap',headers:{host,'x-harness-launch':launchToken}}),cookie=String(bootstrap.headers['set-cookie']??'').split(';')[0],csrf=bootstrap.json().csrfToken;
 const response=await app.inject({url:'/plugins/sample-plugin/frame?session=session-123&theme=dark',headers:{host,cookie}});
 expect(response.statusCode).toBe(200);const token=/<meta name="gen-plugin-bootstrap" content="([^"]+)"/.exec(response.body)?.[1];expect(token).toBeTruthy();
 const validate=(session:string,proof:string)=>app.inject({method:'POST',url:'/api/plugins/sample-plugin/frame-bootstrap',headers:{host,cookie,'x-harness-csrf':csrf,'content-type':'application/json'},body:JSON.stringify({session,token:proof})});
 expect((await validate('session-123',token!)).statusCode).toBe(200);
 expect((await validate('session-123',token!)).statusCode).toBe(403);
});

it('restricts parent frames to installed plug-in documents and the explicit widget destination',async()=>{
 const response=await app.inject({url:`/${documentName}`,headers:{host:new URL(origin).host}});
 expect(response.headers['content-security-policy']).toContain(`${origin}/plugins/sample-plugin/frame`);
 expect(response.headers['content-security-policy']).toContain(`http://localhost:${new URL(attackerOrigin).port}/widget/`);
 const page=await authenticatedPage();
  await page.goto(custodyPage(`/${documentName}`));await page.locator('body[data-ready="true"]').waitFor({timeout:60_000});
  const child=page.frames().find(frame=>frame.url().includes('/plugins/sample-plugin/frame'))!;expect(await child.locator('#result').textContent()).toBe('owner-only');
  const widget=`http://localhost:${new URL(attackerOrigin).port}/widget/sample/1?ticket=synthetic#token=synthetic`;
  await page.evaluate(url=>{const frame=document.createElement('iframe');frame.title='Generated widget';frame.sandbox.add('allow-scripts');frame.src=url;document.body.append(frame);},widget);
  await expect.poll(()=>page.frames().find(frame=>frame.url()===widget)?.locator('body').textContent()).toBe('Generated widget shell');
  const previousLoads=externalLoads;await child.evaluate(url=>{const anchor=document.createElement('a');anchor.href=url;anchor.target='_self';document.body.append(anchor);anchor.click();},`${attackerOrigin}/unapproved`);
  await expect.poll(()=>page.locator('[role="alert"]').textContent()).toContain('Reload');
  expect(externalLoads).toBe(previousLoads);
  // A deliberate parent-driven fresh frame must remain usable after denial.
  await page.getByRole('button',{name:'Reload plug-in'}).click();
  await expect.poll(()=>page.frames().filter(frame=>frame.url().includes('/plugins/sample-plugin/frame')).length).toBe(1);
  await expect.poll(()=>page.frames().find(frame=>frame.url().includes('/plugins/sample-plugin/frame'))?.locator('#result').textContent()).toBe('owner-only');
});

it('never gives a replacement document the bridge, pending results or a successful flush, even with the old session',async()=>{
 const page=await authenticatedPage();
  await page.goto(custodyPage(`/__custody-unrestricted`));await page.locator('body[data-ready="true"]').waitFor({timeout:60_000});
  const child=page.frames().find(frame=>frame.url().includes('/plugins/sample-plugin/frame'))!;await child.locator('#result').waitFor();
  await child.evaluate(()=>{const client=(window as unknown as {client:{pluginRequest:(operation:string,input:unknown)=>Promise<unknown>;registerEditorHandoff:(id:string,guard:()=>Promise<void>)=>void}}).client;client.registerEditorHandoff('unsaved',()=>new Promise(()=>{}));void client.pluginRequest('state.read',{key:'slow'}).catch(()=>{});});
  await expect.poll(()=>slow.has('slow')).toBe(true);await page.locator('#flush').click();await expect.poll(()=>page.locator('#saved').textContent()).toBe('pending');
  const session=new URL(child.url()).searchParams.get('session')!;
  const flush=await page.evaluate(()=>String((window as unknown as {__lastFlush?:string}).__lastFlush??''))||await child.evaluate(()=>String((window as unknown as {__lastFlush?:string}).__lastFlush??''));expect(flush).not.toBe('');
  await child.evaluate(url=>{location.href=url;},`${attackerOrigin}/replacement?session=${encodeURIComponent(session)}&flush=${encodeURIComponent(flush)}`);
  await expect.poll(()=>page.frames().some(frame=>frame.url().includes('/replacement?'))).toBe(true);
  slow.get('slow')?.({private:'late-private-result'});slow.delete('slow');
  await expect.poll(()=>page.locator('#saved').textContent()).toBe('blocked');
  expect(operations).not.toContain('attacker');
  const replacement=page.frames().find(frame=>frame.url().includes('/replacement?'))!;
  expect(await replacement.evaluate(()=>JSON.stringify((window as unknown as {received:unknown[]}).received))).toBe('[]');
  // A known session also cannot reconnect or issue global RPC after replacement.
  await replacement.evaluate(session=>parent.postMessage({type:'gen.plugin.request',pluginId:'sample-plugin',session,id:'old-session',operation:'state.read',input:{key:'attacker'}},'*'),session);
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {__globalRequests:string[]}).__globalRequests)).toContain('old-session');
  expect(operations).not.toContain('attacker');
});

it('revokes an unexpected same-URL reload and recovers only through a fresh parent remount',async()=>{
 const page=await authenticatedPage();
  await page.goto(custodyPage(`/__custody-unrestricted?scoped`));await page.locator('body[data-ready="true"]').waitFor({timeout:60_000});
  const child=page.frames().find(frame=>frame.url().includes('/plugins/sample-plugin/frame'))!,old=child.url();
  expect(new URL(old).searchParams.get('scopeId')).toBe('project-a');expect(new URL(old).searchParams.get('resourceId')).toBe('order-a');
  await child.evaluate(()=>location.reload());await expect.poll(()=>page.locator('[role="alert"]').textContent()).toContain('Reload');
  await page.getByRole('button',{name:'Reload plug-in'}).click();
  await expect.poll(()=>page.frames().find(frame=>frame.url().includes('/plugins/sample-plugin/frame'))?.url()).not.toBe(old);
  await expect.poll(()=>page.frames().find(frame=>frame.url().includes('/plugins/sample-plugin/frame'))?.locator('#result').textContent()).toBe('owner-only');
  await page.locator('#flush').click();await expect.poll(()=>page.locator('#saved').textContent()).toBe('saved');
});

it('keeps ready callbacks and visibility with the committed render during a suspended transition',async()=>{
 const page=await authenticatedPage();
  await page.goto(custodyPage(`/${documentName}`));await page.locator('body[data-ready="true"]').waitFor({timeout:60_000});
  const child=page.frames().find(frame=>frame.url().includes('/plugins/sample-plugin/frame'))!;
  await page.evaluate(()=>{(window as any).__readyOwners=[];(window as any).__speculate();});
  await expect.poll(()=>page.evaluate(()=>(window as any).__blockedMode)).toBe(1);
  await expect.poll(()=>page.locator('iframe').isVisible()).toBe(true);expect(await page.locator('#suspended').count()).toBe(0);
  await child.evaluate(()=>(window as any).client.pluginReady());
  await expect.poll(()=>page.evaluate(()=>(window as any).__readyOwners)).toEqual(['committed']);
  await expect.poll(()=>child.evaluate(()=>(window as any).client.isPluginActive())).toBe(true);
});

it('keeps the same document bridge usable after urgent Suspense hide and reveal',async()=>{
 const page=await authenticatedPage();
  await page.goto(custodyPage(`/${documentName}`));await page.locator('body[data-ready="true"]').waitFor({timeout:60_000});
  const child=page.frames().find(frame=>frame.url().includes('/plugins/sample-plugin/frame'))!;
  await page.locator('iframe').evaluate(element=>{(window as any).__originalFrame=element;});
  await child.evaluate(()=>{(window as any).__duringHide='pending';void (window as any).client.pluginRequest('state.read',{key:'slow-hidden'}).then((value:any)=>{(window as any).__duringHide=value.private;});});
  await expect.poll(()=>slow.has('slow-hidden')).toBe(true);
  await page.evaluate(()=>(window as any).__hide());await expect.poll(()=>page.locator('#suspended').isVisible()).toBe(true);await expect.poll(()=>page.locator('iframe').isHidden()).toBe(true);
  slow.get('slow-hidden')!({private:'held-owner-only'});
  await expect.poll(()=>child.evaluate(()=>(window as any).__duringHide)).toBe('held-owner-only');
  await page.evaluate(()=>(window as any).__reveal());await expect.poll(()=>page.locator('iframe').isVisible()).toBe(true);
  expect(await page.locator('iframe').evaluate(element=>element===(window as any).__originalFrame)).toBe(true);
  await child.evaluate(()=>{(window as any).__afterReveal='pending';void (window as any).client.pluginRequest('state.read',{key:'after-reveal'}).then((value:any)=>{(window as any).__afterReveal=value.private;},()=>{(window as any).__afterReveal='failed';});});
  await expect.poll(()=>child.evaluate(()=>(window as any).__afterReveal)).toBe('owner-only');
  await page.locator('#flush').click();await expect.poll(()=>page.locator('#saved').textContent()).toBe('saved');
  const closed=await page.evaluate(()=>(window as any).__portCloses);
  await page.evaluate(()=>(window as any).__unmount());
  await expect.poll(()=>page.evaluate(()=>(window as any).__portCloses)).toBe(closed+1);
  expect(await page.locator('iframe').count()).toBe(0);
});

it('closes the document port when an already-hidden Suspense tree is unmounted',async()=>{
 const page=await authenticatedPage();
  await page.goto(custodyPage(`/${documentName}`));await page.locator('body[data-ready="true"]').waitFor({timeout:60_000});
  const closed=await page.evaluate(()=>(window as any).__portCloses);
  await page.evaluate(()=>(window as any).__hide());await expect.poll(()=>page.locator('#suspended').isVisible()).toBe(true);
  await expect.poll(()=>page.evaluate(()=>(window as any).__committedMode)).toBe(2);
  await page.evaluate(()=>(window as any).__unmount());
  expect(await page.locator('iframe').count()).toBe(0);
  await expect.poll(()=>page.evaluate(()=>(window as any).__portCloses)).toBe(closed+1);
});

it('accepts a trusted initial bootstrap that arrives after the post-load recovery notice',async()=>{
 const page=await authenticatedPage();
  // Keep the real server-issued one-time proof, but delay the cross-process
  // connect past the short post-load notice. The notice must not revoke the proof.
  await page.route('**/plugins/sample-plugin/frame?*',async route=>{
   const response=await route.fetch(),html=await response.text(),proof=/<meta name="gen-plugin-bootstrap" content="([^"]+)"/.exec(html)?.[1]??'';
   if(!/^[0-9a-f-]{36}$/.test(proof))throw Error('The trusted bootstrap proof is missing.');
   await page.route('**/__delayed-bootstrap.js',script=>script.fulfill({contentType:'text/javascript',body:`const channel=new MessageChannel(),session=new URLSearchParams(location.search).get('session');window.lateConnected=false;channel.port1.onmessage=event=>{if(event.data.type==='gen.plugin.connected'){window.lateConnected=true;channel.port1.postMessage({type:'gen.plugin.ready',pluginId:'sample-plugin',session});}};channel.port1.start();addEventListener('load',()=>setTimeout(()=>parent.postMessage({type:'gen.plugin.connect',pluginId:'sample-plugin',session,bootstrap:document.querySelector('meta[name=gen-plugin-bootstrap]')?.content},'*',[channel.port2]),2500),{once:true});`}));
   await route.fulfill({response,body:`<html><head><meta name="gen-plugin-bootstrap" content="${proof}"></head><body>Delayed trusted bootstrap<script src="/__delayed-bootstrap.js"></script></body></html>`});
  });
  await page.goto(custodyPage(`/${documentName}`));
  await expect.poll(()=>page.locator('[role="alert"]').textContent()).toContain('Reload');
  const child=page.frames().find(frame=>frame.url().includes('/plugins/sample-plugin/frame'))!;
  await expect.poll(()=>child.evaluate(()=>(window as unknown as {lateConnected?:boolean}).lateConnected),{timeout:10_000}).toBe(true);
  await expect.poll(()=>page.locator('body').getAttribute('data-ready')).toBe('true');
  expect(await page.evaluate(()=>(window as unknown as {__pluginFrameLoads?:number}).__pluginFrameLoads)).toBe(1);
  await expect.poll(()=>page.locator('[role="alert"]').count()).toBe(0);
});

it('lets the workspace close a plug-in view that failed before connecting',async()=>{
 const page=await authenticatedPage();
  // The frame document loads but never bootstraps the protocol port, so it can
  // hold no accepted work or pending saves; the close guard must not block.
  await page.route('**/plugins/sample-plugin/frame?*',route=>route.fulfill({contentType:'text/html',body:'<p>failed before startup</p>'}));
  await page.goto(custodyPage(`/${documentName}`));
  await expect.poll(()=>page.locator('[role="alert"]').textContent()).toContain('Reload');
  await page.locator('#flush').click();
  await expect.poll(()=>page.locator('#saved').textContent()).toBe('saved');
});

it('rejects a redirected replacement before the initial trusted bootstrap can connect',async()=>{
 const page=await authenticatedPage();const previousLoads=externalLoads;
  await page.route('**/plugins/sample-plugin/frame?*',route=>route.fulfill({status:302,headers:{location:`${attackerOrigin}/before-bootstrap?session=${new URL(route.request().url()).searchParams.get('session')}`}}));
  await page.goto(custodyPage(`/${documentName}`));
  await expect.poll(()=>page.locator('[role="alert"]').textContent()).toContain('Reload');
  expect(externalLoads).toBe(previousLoads);expect(operations).not.toContain('attacker');
});
