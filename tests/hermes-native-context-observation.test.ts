import {afterEach,expect,it,vi} from 'vitest';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {serviceTestFixture} from './fixtures/server-test-app.ts';
import {createHermesEngine} from '../packages/runtime-hermes/index.ts';
import {__setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
import type {RuntimeAdapter,RuntimeCallbacks,RuntimeEvent,Thread} from '../packages/contracts/index.ts';
import type {ContextRequestObservationV1} from '../packages/contracts/request-context.ts';

const servers:Server[]=[];
// Three real native-transport turns measured ~24s on Windows; 60s keeps headroom on loaded CI shards.

afterEach(async()=>{await Promise.all(servers.splice(0).map(server=>new Promise<void>(resolve=>server.close(()=>resolve()))));});

function wirePromptText(request:Record<string,unknown>):string{
 const messages=Array.isArray(request.messages)?request.messages as Array<{role?:unknown;content?:unknown}>:[];
 const userMessages=messages.filter(message=>message.role==='user').map(message=>typeof message.content==='string'?message.content:JSON.stringify(message.content??''));
 return userMessages.at(-1)??'';
}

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

it.skipIf(process.platform!=='win32')('projects opaque native context through the real Service, Hermes worker and local-openai native transport and rejects stale or changed-owner observations',async()=>{
 const requests:Record<string,unknown>[]=[],base=await localOpenAiEndpoint(requests),previous=process.env.GEN_LOCAL_OPENAI_BASE_URL;
 process.env.GEN_LOCAL_OPENAI_BASE_URL=base;
 __setCapabilityFlagForTests('context.compilerV1',true);
 const sourceEvents:unknown[]=[],contextEvents:RuntimeEvent[]=[];
 let serviceCallbacks!:RuntimeCallbacks;
 const {store,service,close}=serviceTestFixture('m04-native-observation-',{runtime:({root})=>{
  const engine=createHermesEngine({dataDir:root,systemPrompt:'Stable host-owned system policy.',hostTools:[],skillPolicy:{enabled:false},onSourceEvent:event=>sourceEvents.push(event)});
  const observedRuntime:RuntimeAdapter={
   configure(callbacks){
    serviceCallbacks=callbacks;
    engine.configure({...callbacks,onEvent(event){if(event.type==='context.request')contextEvents.push(structuredClone(event));callbacks.onEvent(event);}});
   },
   models:query=>engine.models(query),
   invalidateModels:query=>engine.invalidateModels?.(query)??Promise.resolve(),
   start:input=>engine.start(input),
   followUp:input=>engine.followUp(input),
   cancel:ctx=>engine.cancel(ctx),
   compact:(ctx,path,modelId,accountId,checkpoint,expected)=>engine.compact(ctx,path,modelId,accountId,checkpoint,expected),
   history:(path,account)=>engine.history(path,account),
   dispose:()=>engine.dispose(),
  };
  return observedRuntime;
 },removeRoot:true,removeRootRetries:10,removeRootRetryDelay:100});
 try{
  await service.recover();
  const thread=(await service.command({id:crypto.randomUUID(),type:'thread.create',payload:{}})).result as Thread;
  const send=async(target:Thread,id:string,content:string)=>{
   await service.command({id,threadId:target.id,type:'message.send',payload:{content,modelId:'local-openai/model.gguf'}});
   await vi.waitFor(()=>expect(store.get<{status:string}>('outbox',id)?.status).toBe('handled'),{timeout:180000,interval:250});
   return structuredClone(store.get<{value:{lastRequest:ContextRequestObservationV1}}>('usage',target.id)!.value.lastRequest);
  };
  const assertMetadataOnly=(observation:ContextRequestObservationV1,capturedWire:Record<string,unknown>,marker:string)=>{
   const wirePrompt=wirePromptText(capturedWire);
   expect(wirePrompt).toContain(marker);
   expect(observation.promptBytes).toBe(Buffer.byteLength(wirePrompt));
   expect(observation.visibility).toBe('OPAQUE_NATIVE_CONTEXT');
   expect(observation).not.toHaveProperty('messages');
   expect(observation).not.toHaveProperty('roles');
   const sources=observation.nativeSources!;
   expect(sources.sourceBytes).toBe(sources.sources.reduce((sum,source)=>sum+source.utf8Bytes,0));
   expect(sources.sources.every(source=>Object.keys(source).sort().join(',')==='category,sha256,sourceId,sourceRevision,utf8Bytes'&&source.sha256.length===64&&source.utf8Bytes>0)).toBe(true);
  };

  const first=await send(thread,'native-observation-one','PRIVATE_NATIVE_INPUT_ONE');
  expect(first).toMatchObject({threadId:thread.id,sequence:1,knownInputs:1,visibility:'OPAQUE_NATIVE_CONTEXT',source:'hermes',nativeSources:{source:'ORIGINAL_ACP_MESSAGES',measurement:'BYTE_ONLY',generation:1,change:'RESET',reusedSources:0}});
  expect(sourceEvents).toEqual(expect.arrayContaining([expect.objectContaining({event:'model_request'})]));
  expect(first.nativeSources!.sourceCount).toBeGreaterThan(0);
  expect(first.nativeSources!.compiledSources).toBe(first.nativeSources!.sourceCount);
  assertMetadataOnly(first,requests[0]!,'PRIVATE_NATIVE_INPUT_ONE');

  const second=await send(thread,'native-observation-two','PRIVATE_NATIVE_INPUT_TWO');
  expect(second).toMatchObject({threadId:thread.id,sequence:2,knownInputs:1,visibility:'OPAQUE_NATIVE_CONTEXT',source:'hermes',nativeSources:{source:'ORIGINAL_ACP_MESSAGES',measurement:'BYTE_ONLY',generation:1,change:'APPEND'}});
  expect(second.nativeSources!.reusedSources).toBe(first.nativeSources!.sourceCount);
  expect(second.nativeSources!.compiledSources).toBeGreaterThan(0);
  expect(second.nativeSources!.compiledSources).toBeLessThan(second.nativeSources!.sourceCount);
  expect(second.promptBytes).toBeGreaterThan(first.promptBytes);
  assertMetadataOnly(second,requests[1]!,'PRIVATE_NATIVE_INPUT_TWO');

  // Negative: stale sequence and prior-owner observations cannot overwrite the current view.
  const firstEvent=contextEvents.find(event=>event.threadId===thread.id&&event.sequence===1)!;
  expect(firstEvent).toBeDefined();
  serviceCallbacks.onEvent({...firstEvent,promptBytes:1});
  serviceCallbacks.onEvent({...firstEvent,epoch:second.epoch,runId:second.runId,sequence:1,promptBytes:1});
  serviceCallbacks.onEvent({...firstEvent,epoch:second.epoch-1,runId:'stale-prior-run',sequence:99,promptBytes:1});
  expect(store.get<{value:{lastRequest:ContextRequestObservationV1}}>('usage',thread.id)!.value.lastRequest).toEqual(second);

  // Negative: a changed owner (second thread) on the same real native runtime cannot overwrite the first thread's view.
  const other=(await service.command({id:crypto.randomUUID(),type:'thread.create',payload:{}})).result as Thread;
  const otherObs=await send(other,'native-observation-other','PRIVATE_NATIVE_INPUT_OTHER');
  expect(otherObs).toMatchObject({threadId:other.id,knownInputs:1,visibility:'OPAQUE_NATIVE_CONTEXT',source:'hermes',nativeSources:{source:'ORIGINAL_ACP_MESSAGES',measurement:'BYTE_ONLY',change:'RESET',reusedSources:0}});
  expect(otherObs.sequence).toBeGreaterThan(second.sequence);
  assertMetadataOnly(otherObs,requests[2]!,'PRIVATE_NATIVE_INPUT_OTHER');
  serviceCallbacks.onEvent({...contextEvents.find(event=>event.threadId===other.id)!,threadId:thread.id,sequence:99,promptBytes:1});
  expect(store.get<{value:{lastRequest:ContextRequestObservationV1}}>('usage',thread.id)!.value.lastRequest).toEqual(second);

  expect(requests.length).toBeGreaterThanOrEqual(3);
  expect(JSON.stringify([first,second,otherObs])).not.toContain('PRIVATE_NATIVE_INPUT_');
  const usageSnapshots=[store.get('usage',thread.id),store.get('usage',other.id)];
  expect(JSON.stringify(usageSnapshots)).not.toContain('PRIVATE_NATIVE_INPUT_');
 }finally{
  __setCapabilityFlagForTests('context.compilerV1',undefined);
  await close();
  if(previous===undefined)delete process.env.GEN_LOCAL_OPENAI_BASE_URL;else process.env.GEN_LOCAL_OPENAI_BASE_URL=previous;
 }
},60000);
