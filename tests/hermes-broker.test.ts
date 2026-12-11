import {expect,it,vi} from 'vitest';
import type {RuntimeAdapter,RuntimeCallbacks,StartRun} from '../packages/contracts/index.ts';
import {createHermesBroker} from '../packages/runtime-hermes/broker.ts';
import {ModelCapacity} from '../packages/runtime/model-capacity.ts';
import {RequestScheduler} from '../packages/runtime/request-scheduler.ts';
import type {ContextInferenceBudgetV1} from '../packages/contracts/request-context.ts';

const input:StartRun={threadId:'outer',runId:'run',epoch:3,inputId:'input',inputIds:['input'],modelId:'openai/model',accountId:'selected-account',prompt:'user',sessionPath:null,resources:[]};
function native(){let callbacks!:RuntimeCallbacks;let started!:StartRun;const runtime:RuntimeAdapter={configure:value=>{callbacks=value;},models:async()=>[],start:vi.fn(async value=>{started=value;}),followUp:async()=>{},cancel:vi.fn(async()=>{}),compact:async()=>{},history:async()=>[],dispose:vi.fn(async()=>{})};return{runtime,get input(){return started;},event(type:string,data:Record<string,unknown>={}){callbacks.onEvent({...started,type,...data});},tool(){return callbacks.onTool({name:'write',args:{}},started);}};}
const post=(broker:{url:string;key:string},body:unknown,signal?:AbortSignal)=>fetch(broker.url,{method:'POST',headers:{Authorization:'Bearer '+broker.key,'content-type':'application/json'},body:JSON.stringify(body),signal});
it.each([false,true])('blocks the actual next prompt byte limit before native dispatch with measurement enabled=%s',async enabled=>{
 const factory=vi.fn(()=>native().runtime),budgets:ContextInferenceBudgetV1[]=[],onContextRequest=vi.fn();
 const b=await createHermesBroker({input,createRuntime:factory,...(enabled?{contextBudget:{scope:null},onContextBudget:(budget:ContextInferenceBudgetV1)=>{budgets.push(budget);}}:{}),onContextRequest});
 try{b.expect({sequence:1,inputIds:['input'],phase:'foreground'});const response=await post(b,{sessionId:'acp',modelId:input.modelId,prompt:'x'.repeat(16*1024*1024+1)});
  expect(response.status).toBe(413);expect(await response.json()).toMatchObject({code:'HERMES_CONTEXT_BYTE_LIMIT'});
  expect(factory).not.toHaveBeenCalled();expect(onContextRequest).not.toHaveBeenCalled();expect(b.usage(1)).toBeNull();
  expect(budgets).toHaveLength(enabled?1:0);if(enabled)expect(budgets[0]).toMatchObject({byteAdmission:'BLOCKED',promptBytes:16*1024*1024+1,tokenAdmission:'UNAVAILABLE',reservedOutputTokens:null,requiredTokens:null});
 }finally{await b.close();}
});
it('returns a structured 413 before streaming headers for an oversized prompt',async()=>{
 const factory=vi.fn(()=>native().runtime),b=await createHermesBroker({input,createRuntime:factory});
 try{b.expect({sequence:1,inputIds:['input'],phase:'foreground'});const response=await post(b,{sessionId:'acp',modelId:input.modelId,prompt:'x'.repeat(16*1024*1024+1),stream:true});
  expect(response.status).toBe(413);expect(response.headers.get('content-type')).toContain('application/json');expect(await response.json()).toMatchObject({code:'HERMES_CONTEXT_BYTE_LIMIT'});
  expect(factory).not.toHaveBeenCalled();
 }finally{await b.close();}
});
it('records measured prior usage only for the next inference and does not budget a completed turn',async()=>{
 const n=native(),budgets:ContextInferenceBudgetV1[]=[],b=await createHermesBroker({input,createRuntime:()=>n.runtime,contextBudget:{scope:'same-source-owner'},onContextBudget:budget=>{budgets.push(budget);}});
 const cut=(digest:string,previousDigest:string|null,bytes:number)=>({receipt:null,unavailableReason:null,previousDigest,projection:{source:'ORIGINAL_ACP_MESSAGES' as const,measurement:'BYTE_ONLY' as const,generation:1,revisionDigest:digest.repeat(64),change:previousDigest?'APPEND' as const:'RESET' as const,sourceCount:2,sourceBytes:bytes,reusedSources:previousDigest?1:0,compiledSources:previousDigest?1:2,inspectedSources:2,newToolResults:previousDigest?1:null,newToolResultBytes:previousDigest?80:null,sources:[],omittedSources:2}});
 try{b.expect({sequence:1,inputIds:['input'],phase:'foreground',nativeContext:cut('a',null,100)});const first=post(b,{sessionId:'acp',modelId:input.modelId,prompt:'first'});
  await vi.waitFor(()=>expect(n.runtime.start).toHaveBeenCalledTimes(1));n.event('usage',{usage:{inputTokens:12,cacheReadTokens:80,contextTokens:5000,contextWindow:10000}});n.event('settled');expect((await first).status).toBe(200);
  expect(budgets).toHaveLength(1);expect(budgets[0].previousRequest).toBeNull();
  b.expect({sequence:2,inputIds:['input'],phase:'foreground',nativeContext:cut('b','a'.repeat(64),200)});const second=post(b,{sessionId:'acp',modelId:input.modelId,prompt:'second'});
  await vi.waitFor(()=>expect(n.runtime.start).toHaveBeenCalledTimes(2));expect(budgets).toHaveLength(2);
  expect(budgets[1]).toMatchObject({sourceContinuity:'VERIFIED',newSourceBytes:100,newToolResultBytes:80,normalizedInputTokens:null,newUnreportedToolTokens:null,reservedOutputTokens:null,requiredTokens:null,previousRequest:{sequence:1,inputTokens:12,cacheReadTokens:80,reportedContextTokens:5000,contextMeasurement:'UNSPECIFIED'}});
  n.event('settled');expect((await second).status).toBe(200);expect(budgets).toHaveLength(2);
 }finally{await b.close();}
});
it('awaits owned inference admission before constructing or starting a provider runtime',async()=>{
 const n=native(),factory=vi.fn(()=>n.runtime),onContextRequest=vi.fn();let release!:()=>void;
 const beforeInference=vi.fn(()=>new Promise<void>(done=>{release=done;})),b=await createHermesBroker({input,createRuntime:factory,beforeInference,onContextRequest});
 try{b.expect({sequence:1,inputIds:['input'],phase:'foreground'});const response=post(b,{sessionId:'acp',modelId:input.modelId,prompt:'opaque'});
  await vi.waitFor(()=>expect(beforeInference).toHaveBeenCalled());expect(factory).not.toHaveBeenCalled();expect(onContextRequest).not.toHaveBeenCalled();
  expect(beforeInference).toHaveBeenCalledExactlyOnceWith({sequence:1,inputIds:['input'],phase:'foreground',promptBytes:6});
  release();await vi.waitFor(()=>expect(n.runtime.start).toHaveBeenCalled());n.event('settled');expect((await response).status).toBe(200);
 }finally{release?.();await b.close();}
});
it('fails closed when inference admission rejects without spending a native call',async()=>{
 const n=native(),factory=vi.fn(()=>n.runtime),onContextRequest=vi.fn(),b=await createHermesBroker({input,createRuntime:factory,beforeInference:async()=>{throw Error('Owner changed');},onContextRequest});
 const start=n.runtime.start;n.runtime.start=vi.fn(async value=>{await start(value);n.event('settled');});
 try{b.expect({sequence:1,inputIds:['input'],phase:'foreground'});expect((await post(b,{sessionId:'acp',modelId:input.modelId,prompt:'opaque'})).status).toBe(400);
  expect(factory).not.toHaveBeenCalled();expect(onContextRequest).not.toHaveBeenCalled();expect(b.usage(1)).toBeNull();expect(b.observation(1)?.outcome).toBe('failed');
 }finally{await b.close();}
});
it('holds cancellation through a pending inference admission and never dispatches its late result',async()=>{
 const n=native(),factory=vi.fn(()=>n.runtime);let release!:()=>void;
 const beforeInference=vi.fn(()=>new Promise<void>(done=>{release=done;})),b=await createHermesBroker({input,createRuntime:factory,beforeInference});
 try{b.expect({sequence:1,inputIds:['input'],phase:'foreground'});const response=post(b,{sessionId:'acp',modelId:input.modelId,prompt:'opaque'}).catch(()=>null);
  await vi.waitFor(()=>expect(beforeInference).toHaveBeenCalled());let closed=false;const closing=b.close().then(()=>{closed=true;});await Promise.resolve();expect(closed).toBe(false);
  release();await closing;await response;expect(factory).not.toHaveBeenCalled();expect(b.observation(1)?.outcome).toBe('cancelled');
 }finally{release?.();await b.close();}
});
it('authenticates and seals the model/account/context before starting any native runtime',async()=>{
 const n=native(),factory=vi.fn(()=>n.runtime),onContextRequest=vi.fn(),b=await createHermesBroker({input,createRuntime:factory,onContextRequest});try{
 expect((await fetch(b.url,{method:'POST',body:'{}'})).status).toBe(403);b.expect({sequence:1,inputIds:['input'],phase:'foreground'});
 expect((await post(b,{sessionId:'acp',modelId:'other/model',prompt:'opaque'})).status).toBe(400);expect(factory).not.toHaveBeenCalled();expect(onContextRequest).not.toHaveBeenCalled();
 const response=post(b,{sessionId:'acp',modelId:input.modelId,prompt:'opaque'});await vi.waitFor(()=>expect(n.runtime.start).toHaveBeenCalled());
 expect(onContextRequest).toHaveBeenCalledExactlyOnceWith({sequence:1,promptBytes:6,knownInputs:1});
 expect(n.input).toMatchObject({modelId:input.modelId,accountId:input.accountId,prompt:'opaque',resources:[],sessionPath:null});expect(n.input.threadId).not.toBe(input.threadId);await expect(n.tool()).rejects.toMatchObject({code:'MODEL_ONLY_TOOL_DENIED'});
 n.event('settled');expect((await response).status).toBe(200);
 }finally{await b.close();}
});
it('requires real native entry and settled, preserves raw text and returns measured usage',async()=>{
 const n=native(),onInput=vi.fn(async()=>{}),b=await createHermesBroker({input,createRuntime:()=>n.runtime,onInput});try{
 b.expect({sequence:4,inputIds:['input'],phase:'foreground'});let finished=false;const response=post(b,{sessionId:'acp',modelId:input.modelId,prompt:'opaque'}).then(value=>{finished=true;return value;});await vi.waitFor(()=>expect(n.runtime.start).toHaveBeenCalled());
 n.event('agent_end');await Promise.resolve();expect(finished).toBe(false);expect(onInput).not.toHaveBeenCalled();n.event('input.processing',{inputIds:['wrong']});expect(onInput).not.toHaveBeenCalled();
 n.event('input.processing',{inputIds:[n.input.inputId]});n.event('assistant.message',{content:'<tool_call>{"name":"skill_manage"}</tool_call>\n日本語'});n.event('usage',{usage:{inputTokens:123,outputTokens:17,cost:null}});n.event('settled');
 const result=await(await response).json();expect(onInput).toHaveBeenCalledExactlyOnceWith(['input']);expect(result).toMatchObject({content:'<tool_call>{"name":"skill_manage"}</tool_call>\n日本語',usage:{inputTokens:123,outputTokens:17,cost:null}});expect(b.usage(4)).toMatchObject({inputTokens:123,outputTokens:17});expect(n.runtime.dispose).toHaveBeenCalledOnce();
 }finally{await b.close();}
});
it('keeps missing usage unknown and never treats background review as user input entry',async()=>{
 const n=native(),onInput=vi.fn(),b=await createHermesBroker({input,createRuntime:()=>n.runtime,onInput});try{b.expect({sequence:1,inputIds:[],phase:'background_review'});const response=post(b,{sessionId:'acp',modelId:input.modelId,prompt:'review'});await vi.waitFor(()=>expect(n.runtime.start).toHaveBeenCalled());n.event('input.processing',{inputIds:[n.input.inputId]});n.event('settled');expect((await(await response).json()).usage).toMatchObject({inputTokens:null,outputTokens:null,cost:null});expect(onInput).not.toHaveBeenCalled();}finally{await b.close();}
});
it('waits for native cancellation/disposal after an HTTP disconnect',async()=>{
 const n=native();let release!:()=>void;n.runtime.cancel=vi.fn(()=>new Promise<void>(done=>{release=done;}));const b=await createHermesBroker({input,createRuntime:()=>n.runtime});
 try{b.expect({sequence:1,inputIds:['input'],phase:'foreground'});const abort=new AbortController(),response=post(b,{sessionId:'acp',modelId:input.modelId,prompt:'wait'},abort.signal).catch(()=>null);await vi.waitFor(()=>expect(n.runtime.start).toHaveBeenCalled());abort.abort();await vi.waitFor(()=>expect(n.runtime.cancel).toHaveBeenCalled());let closed=false;const closing=b.close().then(()=>{closed=true;});await Promise.resolve();expect(closed).toBe(false);release();await closing;await response;expect(n.runtime.dispose).toHaveBeenCalledOnce();}finally{release?.();await b.close();}
});

it('shares two request slots across same-account brokers and cancels queued work without starting native',async()=>{
 const natives=Array.from({length:3},native),brokers=await Promise.all(natives.map((n,index)=>createHermesBroker({input:{...input,threadId:'parent-'+index,runId:'run-'+index},createRuntime:()=>n.runtime})));
 const requests:Promise<Response|null>[]=[];
 try{
  for(const b of brokers)b.expect({sequence:1,inputIds:['input'],phase:'foreground'});
  for(let i=0;i<3;i++)requests.push(post(brokers[i],{sessionId:'acp',modelId:input.modelId,prompt:'work'}).catch(()=>null));
  await vi.waitFor(()=>expect(natives.filter(n=>vi.mocked(n.runtime.start).mock.calls.length)).toHaveLength(2));
  await brokers[2].close();expect(natives[2].runtime.start).not.toHaveBeenCalled();
  natives[0].event('settled');natives[1].event('settled');await Promise.all(requests);
 }finally{await Promise.all(brokers.map(b=>b.close()));}
});

it('holds shared capacity through confirmed native disposal and yields it between parent and child calls',async()=>{
 const natives=Array.from({length:3},native);let release!:()=>void;
 natives[0].runtime.dispose=vi.fn(()=>new Promise<void>(done=>{release=done;}));
 const brokers=await Promise.all(natives.map((n,index)=>createHermesBroker({input:{...input,threadId:'capacity-'+index},createRuntime:()=>n.runtime})));
 const requests:Promise<Response|null>[]=[];
 try{
  for(const b of brokers)b.expect({sequence:1,inputIds:['input'],phase:'foreground'});
  for(let i=0;i<3;i++)requests.push(post(brokers[i],{sessionId:'acp',modelId:input.modelId,prompt:i===2?'delegated child':'parent'}).catch(()=>null));
  await vi.waitFor(()=>expect(natives[0].runtime.start).toHaveBeenCalled());await vi.waitFor(()=>expect(natives[1].runtime.start).toHaveBeenCalled());
  natives[0].event('settled');await vi.waitFor(()=>expect(natives[0].runtime.dispose).toHaveBeenCalled());
  expect(natives[2].runtime.start).not.toHaveBeenCalled();release();
  await vi.waitFor(()=>expect(natives[2].runtime.start).toHaveBeenCalled());natives[1].event('settled');natives[2].event('settled');await Promise.all(requests);
 }finally{release?.();await Promise.all(brokers.map(b=>b.close()));}
});

it.each([undefined,null,false])('records a failed native start with an empty rejection reason (%s)',async reason=>{
 const n=native();n.runtime.start=vi.fn(async()=>{throw reason;});
 const b=await createHermesBroker({input,createRuntime:()=>n.runtime});
 try{
  b.expect({sequence:1,inputIds:['input'],phase:'foreground'});
  expect((await post(b,{sessionId:'acp',modelId:input.modelId,prompt:'fixture'})).status).toBe(400);
  expect(b.observation(1)).toMatchObject({outcome:'failed',error:'The owned model request failed.'});
  expect(n.runtime.dispose).toHaveBeenCalledOnce();
 }finally{await b.close();}
});

it('settles rejected teardown custody without wedging or re-admitting the account',async()=>{
 const scheduler=new RequestScheduler(1),first=native(),queued=native(),other=native();
 first.runtime.dispose=vi.fn().mockRejectedValueOnce(new Error('teardown rejected')).mockRejectedValueOnce(new Error('teardown still rejected')).mockResolvedValue(undefined);
 const one=await createHermesBroker({input,createRuntime:()=>first.runtime,scheduler});
 const two=await createHermesBroker({input:{...input,threadId:'queued-same'},createRuntime:()=>queued.runtime,scheduler});
 const unrelated=await createHermesBroker({input:{...input,threadId:'other-account',accountId:'other-account'},createRuntime:()=>other.runtime,scheduler});
 try{
  one.expect({sequence:1,inputIds:['input'],phase:'foreground'});const firstResponse=post(one,{sessionId:'acp',modelId:input.modelId,prompt:'first'});
  await vi.waitFor(()=>expect(first.runtime.start).toHaveBeenCalledTimes(1));
  two.expect({sequence:1,inputIds:['input'],phase:'foreground'});let queuedSettled=false;const queuedResponse=post(two,{sessionId:'acp',modelId:input.modelId,prompt:'queued'}).then(value=>{queuedSettled=true;return value;});
  unrelated.expect({sequence:1,inputIds:['input'],phase:'foreground'});const otherResponse=post(unrelated,{sessionId:'acp',modelId:input.modelId,prompt:'other'});
  first.event('settled');
  await vi.waitFor(()=>expect(first.runtime.dispose).toHaveBeenCalledTimes(1));
  expect((await firstResponse).status).toBe(400);
  await vi.waitFor(()=>expect(other.runtime.start).toHaveBeenCalledTimes(1));
  other.event('settled');expect((await otherResponse).status).toBe(200);
  await vi.waitFor(()=>expect(queuedSettled).toBe(true));
  expect((await queuedResponse).status).toBe(400);
  expect(queued.runtime.start).not.toHaveBeenCalled();
  await expect(one.close()).rejects.toThrow('teardown still rejected');
  await expect(one.close()).resolves.toBeUndefined();
  expect(first.runtime.dispose).toHaveBeenCalledTimes(3);
  two.expect({sequence:2,inputIds:['input'],phase:'foreground'});const recoveredResponse=post(two,{sessionId:'acp',modelId:input.modelId,prompt:'recovered'});
  await vi.waitFor(()=>expect(queued.runtime.start).toHaveBeenCalledTimes(1));
  queued.event('settled');expect((await recoveredResponse).status).toBe(200);
 }finally{await Promise.allSettled([one.close(),two.close(),unrelated.close()]);}
});

it('aggregates native disposal and capacity release failures',async()=>{
 const n=native();n.runtime.dispose=vi.fn(async()=>{throw Error('dispose rejected');});
 const capacity=new ModelCapacity(1),acquire=capacity.acquire.bind(capacity);
 capacity.acquire=vi.fn(async(provider,account,signal)=>{
  await acquire(provider,account,signal);
  return()=>{throw Error('release rejected');};
 });
 const b=await createHermesBroker({input,createRuntime:()=>n.runtime,capacity});
 try{
  b.expect({sequence:1,inputIds:['input'],phase:'foreground'});const response=post(b,{sessionId:'acp',modelId:input.modelId,prompt:'fixture'});
  await vi.waitFor(()=>expect(n.runtime.start).toHaveBeenCalled());n.event('settled');expect((await response).status).toBe(400);
  expect(n.runtime.dispose).toHaveBeenCalledOnce();
  const closeError=await b.close().then(()=>null,(cause:unknown)=>cause);
  expect(closeError).toBeInstanceOf(AggregateError);
  expect((closeError as AggregateError).errors.map(error=>error instanceof Error?error.message:String(error))).toEqual(expect.arrayContaining(['dispose rejected','release rejected']));
 }finally{await b.close().catch(()=>{});}
});

it('settles rejected input bookkeeping when native start fails after input entry',async()=>{
 const n=native(),start=n.runtime.start;
 n.runtime.start=vi.fn(async value=>{
  await start(value);n.event('input.processing',{inputIds:[value.inputId]});throw Error('start rejected');
 });
 const onInput=vi.fn(async()=>{throw Error('input bookkeeping rejected');});
 const b=await createHermesBroker({input,createRuntime:()=>n.runtime,onInput});
 try{
  b.expect({sequence:1,inputIds:['input'],phase:'foreground'});
  expect((await post(b,{sessionId:'acp',modelId:input.modelId,prompt:'fixture'})).status).toBe(400);
  expect(onInput).toHaveBeenCalledOnce();expect(n.runtime.dispose).toHaveBeenCalledOnce();
 }finally{await b.close();}
});
