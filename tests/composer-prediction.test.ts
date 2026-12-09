import {deferred} from './fixtures/deferred.ts';
import {afterEach,expect,it,vi} from 'vitest';
import {ComposerPredictions,predictionContext,parsePrediction,PREDICTION_LIMITS,PREDICTION_PROMPT_FRAME,type PredictionBasis} from '../packages/core/composer-prediction.ts';
import type {Message,RuntimeAdapter,RuntimeCallbacks,StartRun} from '../packages/contracts/index.ts';
import type {ReadOptionalInferencePolicy} from '../packages/core/optional-inference-policy.ts';
import {modelOnlyTransportSessionId} from '../packages/runtime/model-only.ts';

const cleanups:(()=>Promise<void>)[]=[];
afterEach(async()=>{vi.useRealTimers();for(const close of cleanups.splice(0).reverse())await close();});
function adapter(){let callbacks!:RuntimeCallbacks;const starts:StartRun[]=[];const runtime:RuntimeAdapter={configure:value=>{callbacks=value;},models:vi.fn(async()=>[]),start:vi.fn(async value=>{starts.push(value);}),followUp:vi.fn(async()=>{}),cancel:vi.fn(async()=>{}),compact:vi.fn(async()=>{}),history:vi.fn(async()=>[]),dispose:vi.fn(async()=>{})};return{runtime,starts,get callbacks(){return callbacks;},settle(text='{"suggestion":"What should I check next?"}'){const run=starts[0];callbacks.onEvent({...run,type:'assistant.message',messageId:'prediction-output',content:text});callbacks.onEvent({...run,type:'settled'});}};}
const basis=(threadId='thread'):PredictionBasis=>({threadId,replyId:'reply',modelId:'openai/model',accountId:null,epoch:2,context:'[{"role":"user","content":"Please check."},{"role":"assistant","content":"Checked."}]'});
function fixture(){let current:PredictionBasis|null=basis();const models:ReturnType<typeof adapter>[]=[];const predictions=new ComposerPredictions({factory:()=>{const next=adapter();models.push(next);return next.runtime;},current:id=>current?.threadId===id?current:null});cleanups.push(()=>predictions.dispose());return{predictions,models,get current(){return current;},set current(value:PredictionBasis|null){current=value;}};}
const request=(x:ReturnType<typeof fixture>,signal?:AbortSignal)=>x.predictions.request({threadId:'thread',replyId:'reply',modelId:'openai/model'},signal);

it('uses only twelve canonical text messages within sixteen KiB and restores their order',()=>{
 const messages=Array.from({length:18},(_,i)=>({id:String(i),threadId:'thread',role:i%2?'assistant':'user',content:(i===17?'😀':'x').repeat(2000),runId:null,createdAt:''} as Message));messages.push({...messages[0],role:'activity',content:'SECRET TOOL LOG'});
 const context=predictionContext(messages),parsed=JSON.parse(context) as {role:string;content:string}[];
 expect(parsed.length).toBeLessThanOrEqual(12);expect(Buffer.byteLength(parsed.map(x=>x.content).join(''))).toBeLessThanOrEqual(16*1024);expect(parsed.at(-1)?.content).toBe('😀'.repeat(2000));expect(context).not.toContain('SECRET TOOL LOG');expect(context).not.toContain('�');
});
it('accepts exactly one JSON key, one paragraph and at most 280 Unicode characters',()=>{
 expect(parsePrediction('{"suggestion":"'+ '😀'.repeat(280)+'"}')).toBe('😀'.repeat(280));
 for(const text of ['{"suggestion":"'+ '😀'.repeat(281)+'"}','{"suggestion":"x","approval":true}','{"suggestion":"x","suggestion":"y"}','```json\n{"suggestion":"x"}\n```','{"suggestion":"x\\ny"}','{"suggestion":"x\\u0085y"}','{"suggestion":"x y"}','{"suggestion":"   "}'])expect(parsePrediction(text)).toBeNull();
 expect(parsePrediction('{"suggestion":null}')).toBeNull();
});
it('never creates eligibility from a request and shares one generation for duplicate callers',async()=>{
 const x=fixture();expect(await request(x)).toMatchObject({suggestion:null});expect(x.models).toEqual([]);
 x.predictions.settled(x.current!);const first=request(x),second=request(x);await vi.waitFor(()=>expect(x.models[0]?.starts).toHaveLength(1));
 expect(x.models[0].runtime.models).not.toHaveBeenCalled();expect(x.models[0].starts[0]).toMatchObject({sessionPath:null,resources:[],accountId:null,modelId:'openai/model',transportSessionId:modelOnlyTransportSessionId('prediction',['thread','openai/model',null])});expect(x.models[0].starts[0].threadId).not.toBe('thread');expect(x.models[0].starts[0].transportSessionId).not.toBe(x.models[0].starts[0].inputId);
 x.models[0].settle();expect(await first).toEqual(await second);expect(await request(x)).toMatchObject({suggestion:'What should I check next?'});expect(x.models).toHaveLength(1);
});
it('keeps cache affinity stable when ephemeral prediction owner IDs change',async()=>{
 const first=fixture(),second=fixture();
 for(const x of [first,second])x.predictions.settled(x.current!);
 const one=request(first),two=request(second);
 await vi.waitFor(()=>{expect(first.models[0]?.starts).toHaveLength(1);expect(second.models[0]?.starts).toHaveLength(1);});
 first.models[0].settle();second.models[0].settle();await Promise.all([one,two]);
 const a=first.models[0].starts[0],b=second.models[0].starts[0];
 expect(a.transportSessionId).toBe(b.transportSessionId);
 expect(a.threadId).not.toBe(b.threadId);expect(a.runId).not.toBe(b.runId);expect(a.inputId).not.toBe(b.inputId);
});
it('sends only the stable data frame in the prediction prompt',async()=>{
 const x=fixture();x.predictions.settled(x.current!);const result=request(x);
 await vi.waitFor(()=>expect(x.models[0]?.starts).toHaveLength(1));
 const prompt=x.models[0].starts[0].prompt;
 expect(prompt).toBe(PREDICTION_PROMPT_FRAME+x.current!.context);
 expect(prompt.startsWith(PREDICTION_PROMPT_FRAME)).toBe(true);
 expect(prompt).not.toContain('Return ONLY strict JSON');
 expect(prompt).not.toContain('Do not invent facts');
 expect(prompt).not.toContain('No tools or actions');
 x.models[0].settle();await result;
});
it('does not cancel another caller when one disappears, but cancels when all disappear',async()=>{
 const x=fixture();x.predictions.settled(x.current!);const gone=new AbortController(),live=new AbortController(),first=request(x,gone.signal),second=request(x,live.signal);await vi.waitFor(()=>expect(x.models[0]?.starts).toHaveLength(1));gone.abort();expect(await first).toMatchObject({suggestion:null});expect(x.models[0].runtime.cancel).not.toHaveBeenCalled();live.abort();expect(await second).toMatchObject({suggestion:null});await vi.waitFor(()=>expect(x.models[0].runtime.dispose).toHaveBeenCalled());expect(await request(x)).toMatchObject({suggestion:null});expect(x.models).toHaveLength(1);
});
it('reserves global ownership before async startup and never queues another thread',async()=>{
 const ready=deferred<RuntimeAdapter>(),native=adapter();let current=basis(),calls=0;const predictions=new ComposerPredictions({factory:()=>{calls++;return ready.promise;},current:()=>current});cleanups.push(()=>predictions.dispose());predictions.settled(current);const one=predictions.request(current);current=basis('other');predictions.settled(current);expect(await predictions.request(current)).toMatchObject({suggestion:null});expect(calls).toBe(1);ready.resolve(native.runtime);await vi.waitFor(()=>expect(native.starts).toHaveLength(0));await predictions.cancel();expect(await one).toMatchObject({suggestion:null});expect(native.runtime.dispose).toHaveBeenCalled();expect(calls).toBe(1);
});
it('discards results after context, model, account or epoch changes',async()=>{
 for(const change of [{context:'changed'},{modelId:'openai/new'},{accountId:'named-account'},{epoch:3}]){const x=fixture();x.predictions.settled(x.current!);const result=request(x);await vi.waitFor(()=>expect(x.models[0]?.starts).toHaveLength(1));x.current={...x.current!,...change};x.models[0].settle();expect(await result).toMatchObject({suggestion:null});}
});
it('rejects mismatched captured models and unsupported providers before factory creation',async()=>{
 const x=fixture();x.predictions.settled(x.current!);expect(await x.predictions.request({...x.current!,modelId:'anthropic/other'})).toMatchObject({suggestion:null});x.current={...x.current!,modelId:'unrecognized/model'};x.predictions.settled(x.current);expect(await x.predictions.request(x.current)).toMatchObject({suggestion:null});expect(x.models).toEqual([]);
});
it('gates optional prediction before the factory and rechecks admitted spend before native dispatch',async()=>{
 const current=basis(), creating=deferred<RuntimeAdapter>(), native=adapter(), skip=vi.fn();
 let remainingTokens:number|null=null;
 const factory=vi.fn(()=>remainingTokens===null?Promise.reject(new Error('Unexpected factory entry')):creating.promise);
 const prediction=new ComposerPredictions({factory,current:()=>current,onOptionalInferenceSkip:skip,
  readOptionalInferencePolicy:source=>({...source,enabled:true,settled:true,foregroundPending:false,processedSourceDigest:null,
   budget:{remainingCalls:1,remainingTokens,reservedTokens:10}})});
 cleanups.push(()=>prediction.dispose());prediction.settled(current);
 expect(await prediction.request(current)).toMatchObject({suggestion:null});expect(factory).not.toHaveBeenCalled();
 expect(skip).toHaveBeenLastCalledWith({phase:'prediction',reason:'BUDGET_UNKNOWN',dispatched:false});
 remainingTokens=10;
 const result=prediction.request(current);
 await vi.waitFor(()=>expect(factory).toHaveBeenCalledOnce());remainingTokens=0;creating.resolve(native.runtime);
 expect(await result).toMatchObject({suggestion:null});expect(native.runtime.start).not.toHaveBeenCalled();
 expect(skip).toHaveBeenLastCalledWith({phase:'prediction',reason:'BUDGET_EXHAUSTED',dispatched:false});
 await vi.waitFor(()=>expect(native.runtime.dispose).toHaveBeenCalledOnce());
});
it('keeps an opted-in prediction blocked if its policy hook is removed during startup',async()=>{
 const current=basis(), creating=deferred<RuntimeAdapter>(), native=adapter(), skip=vi.fn();
 const factory=vi.fn(()=>creating.promise);
 const readPolicy:ReadOptionalInferencePolicy=source=>({...source,enabled:true,settled:true,foregroundPending:false,
  processedSourceDigest:null,budget:{remainingCalls:1,remainingTokens:10,reservedTokens:10}});
 const hooks={factory,current:()=>current,onOptionalInferenceSkip:skip,
  readOptionalInferencePolicy:readPolicy as ReadOptionalInferencePolicy|undefined};
 const prediction=new ComposerPredictions(hooks);
 cleanups.push(()=>prediction.dispose());prediction.settled(current);
 const result=prediction.request(current);
 await vi.waitFor(()=>expect(factory).toHaveBeenCalledOnce());
 hooks.readOptionalInferencePolicy=undefined;creating.resolve(native.runtime);
 await vi.waitFor(()=>expect(native.runtime.dispose).toHaveBeenCalledOnce(),{timeout:300});
 expect(await result).toMatchObject({suggestion:null});expect(native.runtime.start).not.toHaveBeenCalled();
 expect(skip).toHaveBeenLastCalledWith({phase:'prediction',reason:'POLICY_UNAVAILABLE',dispatched:false});
});
it('denies tools, bounds output and exposes only actual reported prediction usage',async()=>{
 const x=fixture();x.predictions.settled(x.current!);const result=request(x);await vi.waitFor(()=>expect(x.models[0]?.starts).toHaveLength(1));const native=x.models[0],run=native.starts[0];native.callbacks.onEvent({...run,type:'usage',usage:{inputTokens:7,outputTokens:2,cacheReadTokens:5,cacheWriteTokens:1,cost:0.01,sessionPercent:NaN,activity:'running'}});native.settle();expect(await result).toMatchObject({usage:{inputTokens:7,outputTokens:2,cacheReadTokens:5,cacheWriteTokens:1,cost:0.01}});expect((await result).usage).not.toHaveProperty('activity');expect((await result).usage).not.toHaveProperty('sessionPercent');
 const y=fixture();y.predictions.settled(y.current!);const denied=request(y);await vi.waitFor(()=>expect(y.models[0]?.starts).toHaveLength(1));await expect(y.models[0].callbacks.onTool({name:'task_finish',args:{}},y.models[0].starts[0])).rejects.toMatchObject({code:'PREDICTION_TOOL_DENIED'});expect(await denied).toMatchObject({suggestion:null});
 const z=fixture();z.predictions.settled(z.current!);const overflow=request(z);await vi.waitFor(()=>expect(z.models[0]?.starts).toHaveLength(1));z.models[0].callbacks.onEvent({...z.models[0].starts[0],type:'assistant.delta',delta:'x'.repeat(4097)});expect(await overflow).toMatchObject({suggestion:null});
});
it('times out once and retains ownership through delayed cleanup',async()=>{
 vi.useFakeTimers();const x=fixture(),cleanup=deferred<void>();x.predictions.settled(x.current!);const result=request(x);await vi.advanceTimersByTimeAsync(0);x.models[0].runtime.dispose=vi.fn(()=>cleanup.promise);await vi.advanceTimersByTimeAsync(PREDICTION_LIMITS.timeoutMs);expect(await result).toMatchObject({suggestion:null});x.current=basis('other');x.predictions.settled(x.current);expect(await x.predictions.request(x.current)).toMatchObject({suggestion:null});expect(x.models).toHaveLength(1);cleanup.resolve();await x.predictions.cancel();
});
it('cancels delayed factory startup without starting a model and retains failed cleanup ownership',async()=>{
 const creating=deferred<RuntimeAdapter>(),native=adapter();let calls=0,current=basis();const predictions=new ComposerPredictions({factory:()=>{calls++;return creating.promise;},current:()=>current});predictions.settled(current);const result=predictions.request(current);await Promise.resolve();const cancel=predictions.cancel();expect(await result).toMatchObject({suggestion:null});creating.resolve(native.runtime);await cancel;expect(native.runtime.start).not.toHaveBeenCalled();expect(native.runtime.cancel).toHaveBeenCalled();expect(native.runtime.dispose).toHaveBeenCalled();
 current=basis('other');predictions.settled(current);native.runtime.dispose=vi.fn(async()=>{throw Error('unconfirmed native close');});const next=predictions.request(current);await vi.waitFor(()=>expect(native.starts).toHaveLength(1));const stop=predictions.cancel();expect(await next).toMatchObject({suggestion:null});await expect(stop).rejects.toMatchObject({code:'PREDICTION_CLEANUP_FAILED'});current=basis('third');predictions.settled(current);expect(await predictions.request(current)).toMatchObject({suggestion:null});expect(calls).toBe(2);await expect(predictions.dispose()).rejects.toMatchObject({code:'PREDICTION_CLEANUP_FAILED'});
});
it('retries transient native cancellation and disposal before releasing ownership',async()=>{
 const x=fixture();x.predictions.settled(x.current!);const result=request(x);await vi.waitFor(()=>expect(x.models[0]?.starts).toHaveLength(1));
 const native=x.models[0];native.runtime.cancel=vi.fn().mockRejectedValueOnce(new Error('transient cancellation failure')).mockResolvedValue(undefined);native.runtime.dispose=vi.fn().mockRejectedValueOnce(new Error('transient disposal failure')).mockResolvedValue(undefined);
 const stop=x.predictions.cancel();expect(await result).toMatchObject({suggestion:null});await stop;
 expect(native.runtime.cancel).toHaveBeenCalledTimes(2);expect(native.runtime.dispose).toHaveBeenCalledTimes(2);expect(x.predictions.busy).toBe(false);
 x.current=basis('other');x.predictions.settled(x.current);const next=x.predictions.request(x.current);await vi.waitFor(()=>expect(x.models).toHaveLength(2));const stopNext=x.predictions.cancel();expect(await next).toMatchObject({suggestion:null});await stopNext;
});
it('evicts old slots and expires them without allowing historical regeneration',async()=>{
 vi.useFakeTimers();const x=fixture();for(let n=0;n<33;n++)x.predictions.settled(basis(String(n)));x.current=basis('0');expect(await x.predictions.request(x.current)).toMatchObject({suggestion:null});x.current=basis('32');await vi.advanceTimersByTimeAsync(10*60*1000);expect(await x.predictions.request(x.current)).toMatchObject({suggestion:null});expect(x.models).toEqual([]);
});

it('bounds the actual serialized prediction context for JSON-heavy chat text',()=>{
 const text=('"'+String.fromCharCode(92)+String.fromCharCode(1)+'😀').repeat(4000);
 const m=(id:string,role:Message['role'],content:string):Message=>({id,threadId:'thread',role,content,runId:null,createdAt:''});
 const latest=m('reply','assistant','The file is ready.');
 const context=predictionContext([m('previous','user',text),latest]);
 const parsed=JSON.parse(context);
 expect(Buffer.byteLength(context)).toBeLessThanOrEqual(PREDICTION_LIMITS.contextBytes);
 expect(parsed.at(-1)).toEqual({role:'assistant',content:latest.content});
 expect(parsed[0].content.length).toBeGreaterThan(1000);
 expect(text.startsWith(parsed[0].content)).toBe(true);
 expect(parsed[0].content).not.toMatch(/[\uD800-\uDBFF]$/u);
});

it('times out a settled prediction while cleanup is still pending',async()=>{
 vi.useFakeTimers();const x=fixture(),cleanup=deferred<void>();x.predictions.settled(x.current!);
 let received:null|string|undefined;
 const result=request(x).then(value=>{received=value.suggestion;return value;});
 try {
  await vi.advanceTimersByTimeAsync(0);
  x.models[0].runtime.dispose=vi.fn(()=>cleanup.promise);
  const run=x.models[0].starts[0];x.models[0].callbacks.onEvent({...run,type:'usage',usage:{outputTokens:3}});
  x.models[0].settle();
  await vi.advanceTimersByTimeAsync(PREDICTION_LIMITS.timeoutMs);
  expect(received).toBeNull();
  expect(await result).toMatchObject({suggestion:null,usage:{outputTokens:3}});
  expect(x.predictions.busy).toBe(true);
 } finally {cleanup.resolve();await result;}
 await vi.advanceTimersByTimeAsync(0);
 expect(x.predictions.busy).toBe(false);
 expect(await request(x)).toMatchObject({suggestion:null});
});

it('times out an unsettled prediction without reporting partial usage',async()=>{
 vi.useFakeTimers();const x=fixture();x.predictions.settled(x.current!);
 const result=request(x);
 await vi.advanceTimersByTimeAsync(0);
 const run=x.models[0].starts[0];x.models[0].callbacks.onEvent({...run,type:'usage',usage:{outputTokens:3}});
 await vi.advanceTimersByTimeAsync(PREDICTION_LIMITS.timeoutMs);
 const value=await result;
 expect(value).toMatchObject({suggestion:null});
 expect(value).not.toHaveProperty('usage');
 expect(x.models[0].runtime.cancel).toHaveBeenCalled();
});
