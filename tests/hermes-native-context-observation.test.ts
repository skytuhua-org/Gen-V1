import {afterEach,expect,it,vi} from 'vitest';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import {Service} from '../packages/core/service.ts';
import {createHermesEngine} from '../packages/runtime-hermes/index.ts';
import {__setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
import type {Thread} from '../packages/contracts/index.ts';
import type {ContextRequestObservationV1} from '../packages/contracts/request-context.ts';

const servers:Server[]=[];
afterEach(async()=>{await Promise.all(servers.splice(0).map(server=>new Promise<void>(resolve=>server.close(()=>resolve()))));});

async function localOpenAiEndpoint(requests:Record<string,unknown>[]){
 const server=createServer((request,response)=>{
  if(request.method==='GET'&&request.url==='/v1/models'){
   response.writeHead(200,{'content-type':'application/json'});response.end(JSON.stringify({data:[{id:'model.gguf'}]}));return;
  }
  if(request.method==='POST'&&request.url==='/v1/chat/completions'){
   let body='';request.on('data',chunk=>body+=chunk);request.on('end',()=>{
    requests.push(JSON.parse(body));
    response.writeHead(200,{'content-type':'application/json'});
    response.end(JSON.stringify({choices:[{message:{content:'Native observation fixture completed.'}}],usage:{prompt_tokens:17,completion_tokens:5,total_tokens:22}}));
   });return;
  }
  response.writeHead(404,{'content-type':'application/json'});response.end('{}');
 });
 servers.push(server);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

it('projects opaque native context through the real Service, Hermes worker and local-openai native transport',async()=>{
 const requests:Record<string,unknown>[]=[],base=await localOpenAiEndpoint(requests),previous=process.env.GEN_LOCAL_OPENAI_BASE_URL;
 process.env.GEN_LOCAL_OPENAI_BASE_URL=base;
 const directory=await mkdtemp(join(tmpdir(),'m04-native-observation-')),store=new Store(directory);
 __setCapabilityFlagForTests('context.compilerV1',true);
 const sourceEvents:unknown[]=[];const runtime=createHermesEngine({dataDir:directory,systemPrompt:'Stable host-owned system policy.',hostTools:[],skillPolicy:{enabled:false},onSourceEvent:event=>sourceEvents.push(event)});
 const service=new Service(store,runtime);
 try{
  await service.recover();
  const thread=(await service.command({id:crypto.randomUUID(),type:'thread.create',payload:{}})).result as Thread;
  const send=async(id:string,content:string)=>{
   await service.command({id,threadId:thread.id,type:'message.send',payload:{content,modelId:'local-openai/model.gguf'}});
   await vi.waitFor(()=>expect(store.get<{status:string}>('outbox',id)?.status).toBe('handled'),{timeout:60000,interval:100});
   return structuredClone(store.get<{value:{lastRequest:ContextRequestObservationV1}}>('usage',thread.id)!.value.lastRequest);
  };
  const first=await send('native-observation-one','PRIVATE_NATIVE_INPUT_ONE');
  expect(first).toMatchObject({sequence:1,knownInputs:1,visibility:'OPAQUE_NATIVE_CONTEXT',source:'hermes',nativeSources:{source:'ORIGINAL_ACP_MESSAGES',measurement:'BYTE_ONLY',generation:1,change:'RESET',reusedSources:0}});
  expect(first.promptBytes).toBeGreaterThan(0);
  expect(sourceEvents).toEqual(expect.arrayContaining([expect.objectContaining({event:'model_request'})]));
  expect(first.nativeSources!.sourceCount).toBeGreaterThan(0);
  expect(first.nativeSources!.compiledSources).toBe(first.nativeSources!.sourceCount);
  expect(first.nativeSources!.sources.every(source=>source.sha256.length===64&&source.utf8Bytes>0)).toBe(true);

  const second=await send('native-observation-two','PRIVATE_NATIVE_INPUT_TWO');
  expect(second).toMatchObject({sequence:2,knownInputs:1,visibility:'OPAQUE_NATIVE_CONTEXT',source:'hermes',nativeSources:{source:'ORIGINAL_ACP_MESSAGES',measurement:'BYTE_ONLY',generation:1,change:'APPEND'}});
  expect(second.nativeSources!.reusedSources).toBe(first.nativeSources!.sourceCount);
  expect(second.nativeSources!.compiledSources).toBeGreaterThan(0);
  expect(second.nativeSources!.compiledSources).toBeLessThan(second.nativeSources!.sourceCount);
  expect(second.promptBytes).toBeGreaterThan(first.promptBytes);
  expect(requests.length).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify([first,second])).not.toContain('PRIVATE_NATIVE_INPUT_');
 }finally{
  __setCapabilityFlagForTests('context.compilerV1',undefined);
  await service.dispose();store.close();await rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  if(previous===undefined)delete process.env.GEN_LOCAL_OPENAI_BASE_URL;else process.env.GEN_LOCAL_OPENAI_BASE_URL=previous;
 }
},90000);
