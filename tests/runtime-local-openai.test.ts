import {afterEach,expect,it,vi} from 'vitest';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {localOpenAiBaseUrl,discoverLocalOpenAiModels,openLocalOpenAi} from '../packages/runtime-official/local-openai.ts';
import type {DriverContext} from '../packages/runtime-official/internal.ts';

const servers:Server[]=[];
afterEach(async()=>{await Promise.all(servers.splice(0).map(server=>new Promise<void>(resolve=>server.close(()=>resolve()))));});

async function endpoint(handler:(body:string,path:string|undefined)=>[number,unknown]){
 const server=createServer((request,response)=>{let body='';request.on('data',chunk=>body+=chunk);request.on('end',()=>{const [status,value]=handler(body,request.url);response.writeHead(status,{'content-type':'application/json'});response.end(JSON.stringify(value));});});
 servers.push(server);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

it('accepts only unauthenticated loopback HTTP endpoints',async()=>{
 expect(localOpenAiBaseUrl({GEN_LOCAL_OPENAI_BASE_URL:'http://127.0.0.1:8080/v1'})).toBe('http://127.0.0.1:8080/v1');
 expect(localOpenAiBaseUrl({GEN_LOCAL_OPENAI_BASE_URL:'http://localhost:8080/v1/'})).toBe('http://localhost:8080/v1');
 for(const url of ['https://127.0.0.1:8080/v1','http://example.com/v1','http://user@127.0.0.1:8080/v1','http://127.0.0.1:8080/v1?key=x','not a url'])expect(()=>localOpenAiBaseUrl({GEN_LOCAL_OPENAI_BASE_URL:url})).toThrow(expect.objectContaining({code:'LOCAL_OPENAI_URL_INVALID'}));
 await expect(discoverLocalOpenAiModels({GEN_LOCAL_OPENAI_BASE_URL:'http://127.0.0.1:1/v1'})).resolves.toEqual([]);
 await expect(discoverLocalOpenAiModels({})).resolves.toEqual([]);
});

it('discovers loopback models and completes with wire memory and zero monetary cost',async()=>{
 const bodies:Record<string,unknown>[]=[];
 const base=await endpoint((body,path)=>{
  if(path==='/v1/models')return [200,{data:[{id:'model.gguf'},{id:'bad model'},{id:7}]}];
  bodies.push(JSON.parse(body));
  return [200,{choices:[{message:{content:'{"ok":true}'}}],usage:{prompt_tokens:11,completion_tokens:3,total_tokens:14}}];
 });
 const env={GEN_LOCAL_OPENAI_BASE_URL:base,GEN_LOCAL_OPENAI_MAX_TOKENS:'64'} as NodeJS.ProcessEnv;
 await expect(discoverLocalOpenAiModels(env)).resolves.toEqual([{id:'local-openai/model.gguf',provider:'local-openai',name:'Local model.gguf'}]);
 const events:[string,Record<string,unknown>|undefined][]=[];let observedCount=0;
 const context:DriverContext={
  dataDir:'data',taskDir:'task',manifest:{} as never,mcp:{} as never,memory:'context memory',modelOnly:true,purpose:'memory-extraction',
  current:()=>true,event:(type,value)=>events.push([type,value]),observed:async()=>{observedCount++;return ['input-a'];},inputIds:()=>['input-a'],own:()=>{},ready:()=>{},
 };
 const driver=await openLocalOpenAi(context,'model.gguf',env);
 await driver.submit({uuid:'wire-1',text:'extract evidence',inputIds:['input-a'],memory:'wire memory'});
 await vi.waitFor(()=>expect(events.some(([type])=>type==='settled')).toBe(true),{timeout:2000,interval:10});
 expect(observedCount).toBe(1);
 expect(bodies).toHaveLength(1);
 expect(bodies[0]).toMatchObject({model:'model.gguf',stream:false,temperature:0,max_tokens:64});
 expect(bodies[0].messages).toEqual([{role:'system',content:expect.stringContaining('JSON')},{role:'system',content:'wire memory'},{role:'user',content:'extract evidence'}]);
 expect(events.find(([type])=>type==='assistant.message')?.[1]).toMatchObject({content:'{"ok":true}',inputIds:['input-a']});
 expect(events.find(([type])=>type==='usage')?.[1]).toMatchObject({usage:{inputTokens:11,outputTokens:3,contextTokens:14,cost:0,activity:'idle'}});
 await driver.close();
});
