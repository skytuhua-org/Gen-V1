import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {build} from 'esbuild';
import vm from 'node:vm';
import {performance} from 'node:perf_hooks';
import {createServer,type Server} from 'node:http';
import {chromium,expect as browserExpect,type Browser,type Page} from '@playwright/test';
// Issue #1962 T01/T02: bound repeated plug-in verification and widget snapshot
// work. This drives the REAL packages/widgets/worker.ts bundle: every ui.event
// triggers a whole-tree snapshot whose per-node and per-attribute validateRender
// calls rebuilt ~150-entry Set allowlists on every invocation.
const globals=(posts:unknown[],listeners:Map<string,(e:{data:unknown})=>void>)=>({
 postMessage:(m:unknown)=>posts.push(m),
 addEventListener:(t:string,f:(e:{data:unknown})=>void)=>listeners.set(t,f),
 setInterval:()=>0,setTimeout,clearTimeout,clearInterval:()=>{},
 performance,crypto,console,Object,Array,Map,WeakMap,Set,Number,String,RegExp,Promise,Error,JSON,Math,Proxy,Reflect,Symbol,BigInt,Boolean,Date,
});
async function boot(html:string){
 const code=(await build({entryPoints:['packages/widgets/worker.ts'],bundle:true,write:false,format:'iife',platform:'node'})).outputFiles[0]!.text;
 const posts:unknown[]=[],listeners=new Map<string,(e:{data:unknown})=>void>();
 const context=vm.createContext(globals(posts,listeners));
 vm.runInContext(code,context);
 expect(posts).toContainEqual({type:'ready'});
 const send=(data:unknown)=>listeners.get('message')!({data});
 send({type:'start',html,stateSchemaVersion:1});
 send({type:'init',inputs:{},state:{},theme:{},stateRevision:1});
 return {posts,send};
}
const markup=(rows:number)=>{let s='<div>';for(let i=0;i<rows;i++)s+=`<div class="row" title="t${i}" role="listitem"><span class="v" title="c${i}">cell ${i}</span></div>`;return s+'</div>';};
describe('widget render perf (#1962)',()=>{
 it('renders a large tree with bounded repeated snapshot work',async()=>{
  const {posts,send}=await boot(markup(150));
  const renders=()=>posts.filter(m=>(m as {type?:string}).type==='render').length;
  expect(renders()).toBe(1);
  // 20 ordinary update ticks (no DOM change): each pays a snapshot; dedupe keeps
  // render posts at 1. Measure total worker-side CPU for the 20 ticks.
  const t0=performance.now();
  for(let i=0;i<20;i++){await new Promise(r=>setTimeout(r,55));send({type:'ui.event',payload:{id:1,event:'keydown',key:'a'}});}
  const elapsed=performance.now()-t0-20*55;
  expect(renders()).toBe(1);
  console.log(`BASELINE 20 idle snapshots over 150-row tree: ~${elapsed.toFixed(0)}ms net`);
 },60000);
 it('keeps dropping a single invalid attribute while keeping valid ones',async()=>{
  const {posts}=await boot('<div id="a" onclick="x()" title="ok"><p>v</p></div>');
  const render=posts.find(m=>(m as {type?:string}).type==='render') as {payload:{tree:{tag:string;attrs:Record<string,string>}[]}};
  expect(render.payload.tree[0]!.attrs).toEqual({id:'a',title:'ok'});
 },20000);
});

describe('trusted receiver reconciliation and startup bounds',()=>{
 type Probe={send(type:string,payload:unknown):void;errors:string[]};
 let browser:Browser,server:Server,receiver:string,port=0;
 const text=(id:number,value:string)=>({id,tag:'#text',attrs:{},children:[],text:value});
 const element=(id:number,tag:string,children:unknown[])=>({id,tag,attrs:{},children});
 const render=(page:Page,tree:unknown[])=>page.evaluate(tree=>(window as unknown as Probe).send('render',{tree,css:''}),tree);
 const mounted=(page:Page)=>page.frames().find(frame=>frame!==page.mainFrame())!;
 const html=(page:Page)=>mounted(page).evaluate(()=>document.querySelector('main')!.innerHTML);
 const errors=(page:Page)=>page.evaluate(()=>(window as unknown as Probe).errors);
 beforeAll(async()=>{
  receiver=(await build({entryPoints:['packages/widgets/receiver.ts'],bundle:true,write:false,format:'iife',platform:'browser'})).outputFiles[0]!.text;
  server=createServer((request,response)=>{
   if(request.url?.startsWith('/widget')){response.writeHead(200,{'Content-Type':'text/html'});response.end(`<!doctype html><body data-artifact-id="a"><main id="harness-root"></main><script>${receiver}</`+'script>');}
   else{response.writeHead(200,{'Content-Type':'text/html'});response.end('<!doctype html>receiver host');}
  });
  await new Promise<void>(resolve=>server.listen(0,resolve));port=(server.address() as {port:number}).port;
  browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})});
 });
 afterAll(async()=>{await browser?.close();if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));});
 async function mount(page:Page){
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.evaluate(async port=>{
   const probe=window as unknown as Probe&{ready:boolean};
   const iframe=document.createElement('iframe');iframe.sandbox.add('allow-scripts');iframe.src=`http://127.0.0.1:${port}/widget#token=t&mountId=m`;document.body.append(iframe);
   const identity={channel:'harness-widget',token:'t',mountId:'m',artifactId:'a'};probe.errors=[];probe.ready=false;
   probe.send=(type,payload)=>iframe.contentWindow!.postMessage({...identity,type,payload},'*');
   addEventListener('message',event=>{if(event.source!==iframe.contentWindow)return;if(event.data?.type==='ready')probe.ready=true;if(typeof event.data?.type==='string'&&event.data.type.includes('error'))probe.errors.push(event.data.type);});
   await new Promise<void>(resolve=>{const timer=setInterval(()=>{if(probe.ready){clearInterval(timer);resolve();}},10);});
  },port);
 }
 it('survives keyed reparenting into a preceding nested child and keeps rendering',async()=>{
  const page=await browser.newPage();
  try{
   await mount(page);
   await render(page,[element(1,'section',[element(2,'div',[element(7,'article',[text(8,'X')]),text(5,'M')])])]);
   await browserExpect.poll(()=>html(page)).toBe('<section><div><article>X</article>M</div></section>');
   await render(page,[element(1,'section',[element(2,'div',[element(7,'article',[text(8,'X'),text(5,'M')])])])]);
   await browserExpect.poll(()=>html(page)).toBe('<section><div><article>XM</article></div></section>');
   expect(await errors(page)).toEqual([]);
   await render(page,[element(1,'section',[element(2,'div',[element(7,'article',[text(8,'X'),text(5,'M2')])])])]);
   await browserExpect.poll(()=>html(page)).toBe('<section><div><article>XM2</article></div></section>');
   expect(await errors(page)).toEqual([]);
  }finally{await page.close();}
 },20000);
 it('reconciles ancestor inversion without forming a live DOM cycle',async()=>{
  const page=await browser.newPage();
  try{
   await mount(page);
   await render(page,[element(1,'article',[element(2,'section',[text(3,'X')])])]);
   await browserExpect.poll(()=>html(page)).toBe('<article><section>X</section></article>');
   await render(page,[element(2,'section',[element(1,'article',[text(3,'X')])])]);
   await browserExpect.poll(()=>html(page)).toBe('<section><article>X</article></section>');
   expect(await errors(page)).toEqual([]);
   await render(page,[element(2,'section',[element(1,'article',[text(3,'Y')])])]);
   await browserExpect.poll(()=>html(page)).toBe('<section><article>Y</article></section>');
   expect(await errors(page)).toEqual([]);
  }finally{await page.close();}
 },20000);
 it('measures trusted worker startup source in UTF-8 bytes before data-url expansion',async()=>{
  const page=await browser.newPage();
  try{
   await mount(page);
   await page.evaluate(()=>(window as unknown as Probe).send('worker.start',{source:'//'+String.fromCodePoint(0x1f600).repeat(550_000)}));
   await browserExpect.poll(()=>errors(page)).toContain('receiver.error');
  }finally{await page.close();}
 },20000);
});
