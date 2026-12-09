import {afterEach,describe,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import Fastify from 'fastify';
import {IsolatedExtensionHost} from '../packages/plugins/isolated-host.ts';
import {registerPluginRoutes} from '../apps/server/plugin-routes.ts';
import type {PluginRegistry} from '../packages/plugins/host.ts';
import {request as httpRequest} from 'node:http';

const apps:ReturnType<typeof Fastify>[]=[];
afterEach(async()=>{await Promise.all(apps.splice(0).map(app=>app.close()));});
function setup(){
  const app=Fastify();apps.push(app);
  const seen:string[]=[];
  const registry={list:()=>[{id:'sample-plugin',name:'Sample',version:'1.0.0',apiVersion:1,compatibleGenVersions:'^0.6.3',frontendEntry:'frontend/index.html',hostEntry:'host/main.mjs'}],
    validateSurface:async()=>false,
    readAsset:async(_id:string,path:string)=>{seen.push(path);return {bytes:Buffer.from('<html><head></head><body>Private UI</body></html>'),contentType:'text/html'};},
    dispatch:async(_id:string,operation:string)=>{seen.push(operation);if(operation!=='read'&&operation!=='state_read')throw Error('private secret');return {available:false};},
  } as unknown as PluginRegistry;
  registerPluginRoutes(app,registry,'http://127.0.0.1:4317',undefined,undefined,undefined,undefined,()=>true);return {app,seen};
}
describe('installed plugin routes',()=>{
  it('bounds startup error evidence in the plug-in catalog response',async()=>{
    const app=Fastify();apps.push(app);
    const detail='x'.repeat(2048);
    registerPluginRoutes(app,undefined,'http://127.0.0.1:4317',undefined,detail);
    const body=(await app.inject('/api/plugins')).json();
    expect(body.error).toHaveLength(1024);
    expect(body.error).toBe(detail.slice(0,1024));
  });
  it('omits the Extensions rows from the catalog while the isolated flag is off and keeps trusted plugins',async()=>{
    const app=Fastify();apps.push(app);
    const trusted={id:'sample-plugin',name:'Sample',version:'1.0.0',apiVersion:1,compatibleGenVersions:'^0.6.3',frontendEntry:'frontend/index.html',hostEntry:'host/main.mjs'};
    const registry={list:()=>[trusted]} as unknown as PluginRegistry;
    const host=new IsolatedExtensionHost({enabled:()=>false,approvedBackendId:()=>null,backends:()=>[],launcher:{async launch(){throw new Error('must not launch');}}});
    registerPluginRoutes(app,registry,'http://127.0.0.1:4317',undefined,undefined,()=>true,host);
    const body=(await app.inject('/api/plugins')).json();
    expect(body.plugins).toEqual([trusted]);
    expect(body).not.toHaveProperty('extensions');
  });
  it.each(['Recovered owner notes','',42,false,null,['draft'],{draft:'saved'}])('round-trips a JSON recovery value without converting strings to plain text: %j',async value=>{
    const app=Fastify();apps.push(app);
    const registry={dispatch:async()=>value} as unknown as PluginRegistry;
    registerPluginRoutes(app,registry,'http://127.0.0.1:4317');
    const response=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/rpc',payload:{operation:'state.read',input:{key:'company:owner-notes'}}});
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.json()).toEqual(value);
  });
  it('fails closed without an authentication callback before reading plug-in assets',async()=>{
    const app=Fastify();apps.push(app);const seen:string[]=[];
    const registry={list:()=>[{id:'sample-plugin',frontendEntry:'frontend/index.html'}],readAsset:async(_id:string,path:string)=>{seen.push(path);return {bytes:Buffer.from('private'),contentType:'text/plain'};}} as unknown as PluginRegistry;
    registerPluginRoutes(app,registry,'http://127.0.0.1:4317');
    for(const url of ['/plugins/sample-plugin/frame','/plugins/sample-plugin/app.js','/plugin-runtime/runtime.js'])expect((await app.inject(url)).statusCode).toBe(401);
    expect(seen).toEqual([]);
  });
  it('refuses protected frame bytes until the host validates the complete current surface',async()=>{
    const {app,seen}=setup();
    const denied=await app.inject('/plugins/sample-plugin/frame?scopeId=project&surfaceId=plan&resourceId=order');
    expect(denied.statusCode).toBe(403);expect(seen).toEqual([]);
    const incomplete=await app.inject('/plugins/sample-plugin/frame?scopeId=project');
    expect(incomplete.statusCode).toBe(400);expect(seen).toEqual([]);
  });
  it('revokes the operation signal when a client disconnects after sending its body',async()=>{
    const app=Fastify();apps.push(app);let started!:()=>void;const running=new Promise<void>(resolve=>{started=resolve;});let cancelled!:()=>void;const revoked=new Promise<void>(resolve=>{cancelled=resolve;});
    const registry={dispatch:async(_id:string,_operation:string,_input:unknown,signal:AbortSignal)=>{started();await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{cancelled();resolve();},{once:true}));return null;}} as unknown as PluginRegistry;
    registerPluginRoutes(app,registry,'http://127.0.0.1:4317');const origin=await app.listen({port:0,host:'127.0.0.1'});
    const request=httpRequest(origin+'/api/plugins/sample-plugin/rpc',{method:'POST',headers:{'content-type':'application/json'}},response=>response.resume());request.on('error',()=>{});request.end(JSON.stringify({operation:'read',input:null}));await running;request.destroy();
    await Promise.race([revoked,new Promise<never>((_resolve,reject)=>setTimeout(()=>reject(Error('The operation signal remained live after disconnect.')),500))]);
  });
  it('keeps the frame opaque and prevents network, forms and nested frames',async()=>{
    const {app,seen}=setup();const response=await app.inject('/plugins/sample-plugin/frame');
    expect(response.statusCode).toBe(200);expect(response.headers['content-security-policy']).toContain('sandbox allow-scripts');
    expect(response.headers['content-security-policy']).toContain("connect-src 'none'");
    expect(response.headers['content-security-policy']).toContain("form-action 'none'");
    expect(response.body).toContain('gen-plugin-id');expect(response.body).toContain('<base href="/plugin-assets/sample-plugin/');expect(response.body).toContain('/runtime.js');expect(response.body).not.toContain('src="/plugin-runtime/runtime.js"');
    expect(response.headers['content-security-policy']).toContain('base-uri http://127.0.0.1:4317');
    expect(seen).toEqual(['frontend/index.html']);
  });
  it('uses a bounded frame capability for opaque-frame assets without weakening direct route authentication',async()=>{
    const app=Fastify();apps.push(app);const seen:string[]=[];
    const registry={list:()=>[{id:'sample-plugin',frontendEntry:'frontend/index.html'}],readAsset:async(_id:string,path:string)=>{seen.push(path);return {bytes:Buffer.from(path==='frontend/index.html'?'<html><head></head><body><script src="./main.js"></script></body></html>':'private asset'),contentType:path.endsWith('.js')?'text/javascript':'text/html'};}} as unknown as PluginRegistry;
    registerPluginRoutes(app,registry,'http://127.0.0.1:4317',undefined,undefined,undefined,undefined,request=>request.headers.cookie==='harness_session=valid');
    expect((await app.inject('/plugins/sample-plugin/main.js')).statusCode).toBe(401);
    const frame=await app.inject({url:'/plugins/sample-plugin/frame?session=frame-session',headers:{cookie:'harness_session=valid'}});
    expect(frame.statusCode).toBe(200);
    const base=/<base href="([^"]+)"/.exec(frame.body)?.[1],token=/^\/plugin-assets\/sample-plugin\/([^/]+)\/$/.exec(base??'')?.[1];
    expect(base).toBeTruthy();expect(token).toBeTruthy();
    const asset=await app.inject(`/plugin-assets/sample-plugin/${token}/main.js`);
    expect(asset.statusCode).toBe(200);expect(asset.body).toBe('private asset');
    expect((await app.inject(`/plugin-assets/sample-plugin/${token}/host/main.mjs`)).statusCode).toBe(404);
    expect((await app.inject(`/plugin-assets/other-plugin/${token}/main.js`)).statusCode).toBe(401);
    expect((await app.inject(`/plugin-assets/sample-plugin/${crypto.randomUUID()}/main.js`)).statusCode).toBe(401);
    const script=/<script src="([^"]+)"><\/script>/.exec(frame.body)?.[1];expect(script).toBe(`/plugin-runtime/${token}/runtime.js`);
    const originalOpen=fs.open,content=Buffer.from('trusted runtime'),fake={
      stat:async()=>({size:content.length,nlink:1,isFile:()=>true}),
      read:async(buffer:Buffer,offset:number,length:number,position:number)=>{
       if(position>=content.length)return{bytesRead:0,buffer};const count=Math.min(length,content.length-position);content.copy(buffer,offset,position,position+count);return{bytesRead:count,buffer};
      },
      close:async()=>{},
    },opened=vi.spyOn(fs,'open').mockImplementation((async(path:string)=>{
     if(String(path).replace(/\\/g,'/').endsWith('/dist/plugin-runtime/runtime.js'))return fake;
     return originalOpen(path,'r');
    }) as never);syncBuiltinESMExports();
    try{
      const runtime=await app.inject(script!);expect(runtime.statusCode).toBe(200);expect(runtime.body).toBe('trusted runtime');
    }finally{opened.mockRestore();syncBuiltinESMExports();}
    vi.useFakeTimers({toFake:['Date']});
    try{
      vi.setSystemTime(Date.now()+24*60*60*1000+1);
      expect((await app.inject(`/plugin-assets/sample-plugin/${token}/main.js`)).statusCode).toBe(401);
    }finally{vi.useRealTimers();}
    expect(seen).toEqual(['frontend/index.html','frontend/main.js']);
  });
  it('dispatches only plugin operations and sanitizes failures',async()=>{
    const {app,seen}=setup();const response=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/rpc',payload:{operation:'read',input:null}});
    expect(response.json()).toEqual({available:false});
    const underscore=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/rpc',payload:{operation:'state_read',input:null}});
    expect(underscore.statusCode).toBe(200);expect(underscore.json()).toEqual({available:false});
    const colon=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/rpc',payload:{operation:'state:read',input:null}});
    expect(colon.statusCode).toBe(400);
    const overlong=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/rpc',payload:{operation:'a'.repeat(81),input:null}});
    expect(overlong.statusCode).toBe(400);
    const reserved=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/rpc',payload:{operation:'constructor',input:null}});
    expect(reserved.statusCode).toBe(400);
    const denied=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/rpc',payload:{operation:'message.send',input:{}}});
    expect(denied.statusCode).toBe(503);expect(denied.body).not.toContain('private secret');expect(seen).toEqual(['read','state_read','message.send']);
    const invalid=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/rpc',payload:{operation:'read',input:null,url:'/api/commands'}});
    expect(invalid.statusCode).toBe(400);
  });
  it('returns a correlated typed error for an valid unknown operation without leaking host detail',async()=>{
    const app=Fastify();apps.push(app);
    const registry={dispatch:async()=>{throw Error('This plug-in operation is unavailable.');}} as unknown as PluginRegistry;
    registerPluginRoutes(app,registry,'http://127.0.0.1:4317');
    const response=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/rpc',payload:{operation:'state_read',input:null}});
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({error:{code:'INVALID_INPUT',message:'This plug-in is unavailable. Your saved work is retained.'}});
  });
  it('bounds trusted plug-in runtime asset reads before serving them',async()=>{
    const {app}=setup(),originalOpen=fs.open;
    const fake=(size:number,bytes=Buffer.alloc(0))=>({
      stat:async()=>({size,nlink:1,isFile:()=>true}),
      read:async(buffer:Buffer,offset:number,length:number,position:number)=>{
       if(position>=bytes.length)return{bytesRead:0,buffer};
       const count=Math.min(length,bytes.length-position);bytes.copy(buffer,offset,position,position+count);return{bytesRead:count,buffer};
      },
      close:async()=>{},
    });
    for(const mode of ['valid','oversized'] as const){
     const content=Buffer.from('trusted runtime');const opened=vi.spyOn(fs,'open').mockImplementation((async(path:string)=>{
      if(String(path).replace(/\\/g,'/').endsWith('/dist/plugin-runtime/runtime.js'))return mode==='valid'?fake(content.length,content):fake(8*1024*1024+1);
      return originalOpen(path,'r');
     }) as never);syncBuiltinESMExports();
     try{
      const response=await app.inject('/plugin-runtime/runtime.js');
      if(mode==='valid'){expect(response.statusCode).toBe(200);expect(response.body).toBe('trusted runtime');}
      else expect(response.statusCode).toBe(503);
     }finally{opened.mockRestore();syncBuiltinESMExports();}
    }
  });
  it('boots with no installed plugin and never serves host files',async()=>{
    const app=Fastify();apps.push(app);registerPluginRoutes(app,undefined,'http://127.0.0.1:4317',undefined,undefined,undefined,undefined,()=>true);
    expect((await app.inject('/api/plugins')).json()).toEqual({plugins:[]});
    expect((await app.inject('/plugins/absent/frame')).statusCode).toBe(404);
    const {app:installed}=setup();expect((await installed.inject('/plugins/sample-plugin/host/main.mjs')).statusCode).toBe(404);
    expect((await installed.inject('/plugins/sample-plugin/index.html')).statusCode).toBe(404);
    expect((await installed.inject('/plugins/sample-plugin/logo.svg')).statusCode).toBe(404);
  });
});
