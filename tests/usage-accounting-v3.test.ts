import {createHash} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import type {RuntimeAdapter,RuntimeCallbacks,StartRun} from '../packages/contracts/index.ts';
import {createHermesBroker} from '../packages/runtime-hermes/broker.ts';
import {EMPTY_USAGE} from '../packages/contracts/index.ts';
import {runtimeUsageReport,usageCount,usageCost} from '../apps/web/src/usage-presentation.ts';
import {modelRequestObservationV1Schema} from '../packages/contracts/model-request.ts';

const input:StartRun={threadId:'outer',runId:'run',epoch:1,inputId:'i',inputIds:['i'],modelId:'openai/model',accountId:'acct',prompt:'p',sessionPath:null,resources:[]};
function native(){let callbacks!:RuntimeCallbacks;let started!:StartRun;const runtime:RuntimeAdapter={configure:value=>{callbacks=value;},models:async()=>[],start:vi.fn(async value=>{started=value;}),followUp:async()=>{},cancel:vi.fn(async()=>{}),compact:async()=>{},history:async()=>[],dispose:vi.fn(async()=>{})};return{runtime,get input(){return started;},event(type:string,data:Record<string,unknown>={}){callbacks.onEvent({...started,type,...data});}};}
const post=(broker:{url:string;key:string},body:unknown)=>fetch(broker.url,{method:'POST',headers:{Authorization:'Bearer '+broker.key,'content-type':'application/json'},body:JSON.stringify(body)});
async function roundTrip(usage:Record<string,unknown>|undefined){
 const n=native(),b=await createHermesBroker({input,createRuntime:()=>n.runtime});
 try{
  b.expect({sequence:1,inputIds:['i'],phase:'foreground'});
  const response=post(b,{sessionId:'acp',modelId:input.modelId,prompt:'opaque'});await vi.waitFor(()=>expect(n.runtime.start).toHaveBeenCalled());
  if(usage)n.event('usage',{usage});n.event('settled');
  const result=await(await response).json();return{result,stored:b.usage(1),observation:b.observation(1),input:n.input};
 }finally{await b.close();}
}

it('absent cache fields stay unknown — never reported as zero or folded into input tokens',async()=>{
 const {result,stored,observation}=await roundTrip({inputTokens:11,outputTokens:3,cost:null});
 expect(result.usage).toMatchObject({inputTokens:11,outputTokens:3,cacheReadTokens:null,cacheWriteTokens:null});
 expect(stored).toMatchObject({cacheReadTokens:null,cacheWriteTokens:null});
 expect(observation!.usage.cacheReadTokens).toBeNull();
 // Provider convention is kept: cacheRead is a reported breakdown, never
 // added on top of inputTokens.
 expect(result.usage.inputTokens).toBe(11);
});
it('zero and nonzero cache counts are distinct from absent and each other',async()=>{
 const zero=await roundTrip({inputTokens:11,outputTokens:3,cacheReadTokens:0,cacheWriteTokens:0});
 expect(zero.result.usage).toMatchObject({cacheReadTokens:0,cacheWriteTokens:0});
 expect(zero.result.usage.cacheReadTokens).not.toBeNull();
 const hit=await roundTrip({inputTokens:11,outputTokens:3,cacheReadTokens:42,cacheWriteTokens:9});
 expect(hit.result.usage).toMatchObject({cacheReadTokens:42,cacheWriteTokens:9});
 expect(hit.observation!.usage).toMatchObject({cacheReadTokens:42,cacheWriteTokens:9});
});
it('missing usage publishes as unreported, not zero-filled',async()=>{
 const {result,observation}=await roundTrip(undefined);
 expect(result.usage).toMatchObject({inputTokens:null,outputTokens:null,cacheReadTokens:null,cacheWriteTokens:null,cost:null});
 expect(observation!.usageConvention).toBe('unreported');
});
it('keeps native cache affinity stable when short-lived ACP session IDs change across sequential requests',async()=>{
 const first=native(),second=native(),natives=[first,second];
 let index=0;
 const b=await createHermesBroker({input,createRuntime:()=>natives[index++]!.runtime});
 try{
  for(const [offset,n] of natives.entries()){
   b.expect({sequence:offset+1,inputIds:['i'],phase:'foreground'});
   const response=post(b,{sessionId:'acp-'+(offset+1),modelId:input.modelId,prompt:'opaque'});
   await vi.waitFor(()=>expect(n.runtime.start).toHaveBeenCalled());
   n.event('settled');
   await (await response).json();
  }
  const digest=createHash('sha256').update(input.threadId,'utf8').digest('hex');
  expect(first.input.threadId).toBe('hermes-model-'+digest);
  expect(second.input.threadId).toBe(first.input.threadId);
  const cacheDigest=createHash('sha256').update(JSON.stringify([input.modelId,input.accountId??null,input.thinkingLevel??null]),'utf8').digest('hex');
  expect(first.input.transportSessionId).toBe('hermes-transport-'+cacheDigest.slice(0,40));
  expect(second.input.transportSessionId).toBe(first.input.transportSessionId);
  expect(second.input.runId).not.toBe(first.input.runId);
 }finally{await b.close();}
});
it('shares OpenAI transport cache affinity across fresh outer threads without sharing custody identity',async()=>{
 const first=native(),second=native(),firstInput={...input,threadId:'outer-one'},secondInput={...input,threadId:'outer-two'};
 const firstBroker=await createHermesBroker({input:firstInput,createRuntime:()=>first.runtime}),secondBroker=await createHermesBroker({input:secondInput,createRuntime:()=>second.runtime});
 try{
  firstBroker.expect({sequence:1,inputIds:['i'],phase:'foreground'});secondBroker.expect({sequence:1,inputIds:['i'],phase:'foreground'});
  const firstResponse=post(firstBroker,{sessionId:'acp-one',modelId:input.modelId,prompt:'opaque'}),secondResponse=post(secondBroker,{sessionId:'acp-two',modelId:input.modelId,prompt:'opaque'});
  await vi.waitFor(()=>expect(first.runtime.start).toHaveBeenCalled());await vi.waitFor(()=>expect(second.runtime.start).toHaveBeenCalled());
  first.event('settled');second.event('settled');await (await firstResponse).json();await (await secondResponse).json();
  expect(first.input.threadId).not.toBe(second.input.threadId);
  expect(first.input.transportSessionId).toBe(second.input.transportSessionId);
  expect(first.input.transportSessionId).toMatch(/^hermes-transport-[a-f0-9]{40}$/);
 }finally{await Promise.all([firstBroker.close(),secondBroker.close()]);}
});
it('runtimeUsageReport carries measured cache counts and unknowns stay Not reported',()=>{
 const thread={id:'t1',title:'Task',modelId:'openai/model'};
 const report=runtimeUsageReport(thread,{...EMPTY_USAGE,inputTokens:5,outputTokens:2,cacheReadTokens:0,cacheWriteTokens:7});
 expect(report).toMatchObject({inputTokens:5,outputTokens:2,cacheReadTokens:0,cacheWriteTokens:7});
 expect(usageCount(report!.cacheReadTokens)).toBe('0');
 expect(usageCount(report!.cacheWriteTokens)).toBe('7');
 const unknown=runtimeUsageReport(thread,{...EMPTY_USAGE});
 expect(unknown!.cacheReadTokens).toBeNull();expect(usageCount(unknown!.cacheReadTokens)).toBe('Not reported');
 expect(usageCost(null)).toBe('Not reported');
});
it('observation schema rejects fabricated or unbounded records',()=>{
 const base={version:1 as const,requestId:'r',owner:{threadId:'t',runId:'r',epoch:1,sequence:1,inputIds:['i'],phase:'foreground' as const},binding:{providerId:'p',modelId:'m',accountId:null},timings:{queued:1,acquired:2,runtimeReady:3,requestSent:4,firstProviderDelta:5,firstPublicDelta:6,settled:7,teardownConfirmed:8},usage:{inputTokens:null,outputTokens:null,cacheReadTokens:null,cacheWriteTokens:null,cost:null},usageConvention:'unreported' as const,measurementSource:'test',outcome:'completed' as const};
 expect(modelRequestObservationV1Schema.parse(base)).toBeTruthy();
 const admittedBatch=Array.from({length:4096},(_,index)=>'input-'+index);
 expect(modelRequestObservationV1Schema.safeParse({...base,owner:{...base.owner,inputIds:admittedBatch}}).success).toBe(true);
 expect(modelRequestObservationV1Schema.safeParse({...base,owner:{...base.owner,inputIds:[...admittedBatch,'overflow']}}).success).toBe(false);
 // Extra prompt/content fields are rejected: observations carry no payload.
 expect(modelRequestObservationV1Schema.safeParse({...base,prompt:'secret'}).success).toBe(false);
 expect(modelRequestObservationV1Schema.safeParse({...base,usage:{...base.usage,cacheReadTokens:-1}}).success).toBe(false);
 expect(modelRequestObservationV1Schema.safeParse({...base,outcome:'partial'}).success).toBe(false);
 expect(modelRequestObservationV1Schema.safeParse({...base,owner:{...base.owner,phase:'interactive'}}).success).toBe(false);
});
