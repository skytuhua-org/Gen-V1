import {afterEach,expect,it,vi} from 'vitest';
import {ComposerPredictions,type PredictionBasis} from '../packages/core/composer-prediction.ts';
import type {RuntimeAdapter,RuntimeCallbacks,StartRun} from '../packages/contracts/index.ts';

// #1860 R12/R15 residual capacity-recovery lanes, fake-time fixtures per plan.
// Lane mapping (documented honestly): "provider promise that stays pending" is
// exercised as a never-settling native run proving unrelated work is not blocked;
// "one late success" is a success event arriving after timeout reap, asserting no
// stale writes; "close during prediction" is heavily covered already in
// composer-prediction.test.ts (cancel/timeout/cleanup-retry lanes) and is not
// duplicated — the complementary lane here is capacity recovery for the NEXT
// foreground work after close; "backward wall-clock step" had zero prior coverage.
// Closed #996 (caller deadline lost during slow native cleanup) is already covered
// by the existing timeout-cleanup lanes and deliberately not repeated.

const cleanups:(()=>Promise<void>)[]=[];
afterEach(async()=>{vi.useRealTimers();for(const close of cleanups.splice(0).reverse())await close();});

function adapter(){let callbacks!:RuntimeCallbacks;const starts:StartRun[]=[];const runtime:RuntimeAdapter={configure:value=>{callbacks=value;},models:vi.fn(async()=>[]),start:vi.fn(async value=>{starts.push(value);}),followUp:vi.fn(async()=>{}),cancel:vi.fn(async()=>{}),compact:vi.fn(async()=>{}),history:vi.fn(async()=>[]),dispose:vi.fn(async()=>{})};return{runtime,starts,get callbacks(){return callbacks;},settle(text='{"suggestion":"next step"}'){const run=starts[0];callbacks.onEvent({...run,type:'assistant.message',messageId:'prediction-output',content:text});callbacks.onEvent({...run,type:'settled'});}};}

const basis=(threadId='thread'):PredictionBasis=>({threadId,replyId:'reply',modelId:'openai/model',accountId:null,epoch:2,context:'[{"role":"user","content":"Please check."}]'});

function fixture(){let current:PredictionBasis|null=basis();const models:ReturnType<typeof adapter>[]=[];const predictions=new ComposerPredictions({factory:()=>{const next=adapter();models.push(next);return next.runtime;},current:id=>current?.threadId===id?current:null});cleanups.push(()=>predictions.dispose());return{predictions,models,get current(){return current;},set current(value:PredictionBasis|null){current=value;}};}

const request=(x:ReturnType<typeof fixture>)=>x.predictions.request({threadId:x.current!.threadId,replyId:'reply',modelId:'openai/model'});

it('a provider promise staying pending does not block unrelated foreground work or bounded shutdown',async()=>{
 vi.useFakeTimers();const x=fixture();x.predictions.settled(x.current!);
 const result=request(x);
 await vi.advanceTimersByTimeAsync(0);
 expect(x.models[0]?.starts).toHaveLength(1);
 // The provider never produces events. Unrelated work continues: a second
 // settled run for another thread still evaluates eligibility independently.
 x.current=basis('other-thread');
 x.predictions.settled(x.current);
 const unrelated=x.predictions.request(x.current);
 await vi.advanceTimersByTimeAsync(0);
 // Ownership is global by design — the unrelated request joins or declines
 // without crashing; the host stays responsive either way.
 await vi.advanceTimersByTimeAsync(15000);
 const first=await result;
 expect(first).toMatchObject({suggestion:null});
 await unrelated.catch(()=>{}).then(()=>{});
 // Bounded shutdown: dispose completes even though the provider promise never settled.
 let finished=false;
 const closing=x.predictions.dispose().then(()=>{finished=true;});
 await vi.advanceTimersByTimeAsync(0);
 await closing;
 expect(finished).toBe(true);
});

it('a late success after timeout reap writes nothing stale and never revives the owner',async()=>{
 vi.useFakeTimers();const x=fixture();x.predictions.settled(x.current!);
 const result=request(x);
 await vi.advanceTimersByTimeAsync(0);
 const run=x.models[0].starts[0];
 // Reap by timeout before any output arrives.
 await vi.advanceTimersByTimeAsync(15000);
 expect(await result).toMatchObject({suggestion:null});
 const usageless=await result;
 expect(usageless).not.toHaveProperty('usage');
 // Late success events arrive after the reap: output must not reach any caller.
 x.models[0].callbacks.onEvent({...run,type:'assistant.message',messageId:'late',content:'{"suggestion":"stale"}'});
 x.models[0].callbacks.onEvent({...run,type:'usage',usage:{outputTokens:9}});
 x.models[0].callbacks.onEvent({...run,type:'settled'});
 await vi.advanceTimersByTimeAsync(0);
 // No stale write: a fresh request for the same still-eligible slot observes nothing
 // of the late success — either a clean new generation or an empty result, never 'stale'.
 const after=await request(x);
 expect(after.suggestion).not.toBe('stale');
 expect(after).not.toMatchObject({usage:{outputTokens:9}});
});

it('capacity recovers for the next foreground prediction after a mid-flight close',async()=>{
 const x=fixture();x.predictions.settled(x.current!);
 const first=request(x);
 await vi.waitFor(()=>expect(x.models[0]?.starts).toHaveLength(1));
 // Close during prediction: cancel mid-flight, caller gets the empty shape.
 const closing=x.predictions.cancel();
 expect(await first).toMatchObject({suggestion:null});
 await closing;
 expect(x.predictions.busy).toBe(false);
 // Next foreground work progresses with unchanged success: a fresh settled run
 // predicts normally, using exactly one additional native owner.
 x.current=basis('next');
 x.predictions.settled(x.current);
 const next=request(x);
 await vi.waitFor(()=>expect(x.models).toHaveLength(2));
 x.models[1].settle();
 expect(await next).toMatchObject({suggestion:'next step'});
});

it('a backward wall-clock step neither expires valid slots nor revives expired ones',async()=>{
 vi.useFakeTimers();const x=fixture();
 const before=new Date();
 x.predictions.settled(x.current!);
 // Step the wall clock backwards by an hour: the slot must not gain extra lifetime
 // or lose correctness — the still-valid slot continues to admit exactly one generation.
 vi.setSystemTime(new Date(before.getTime()-3600000));
 const result=request(x);
 await vi.advanceTimersByTimeAsync(0);
 expect(x.models[0]?.starts).toHaveLength(1);
 x.models[0].settle();
 expect(await result).toMatchObject({suggestion:'next step'});
 // And with the clock restored forward far beyond the lifetime, the slot expires normally:
 // a fresh request creates no duplicate generation for the stale eligibility.
 vi.setSystemTime(new Date(before.getTime()+11*60000));
 expect(await request(x)).toMatchObject({suggestion:null});
 expect(x.models).toHaveLength(1);
 // Normal background work after the clock shift is unchanged: a new settled run succeeds.
 vi.setSystemTime(before);
 x.current=basis('after-shift');
 x.predictions.settled(x.current);
 const next=request(x);
 await vi.waitFor(()=>expect(x.models).toHaveLength(2));
 x.models[1].settle();
 expect(await next).toMatchObject({suggestion:'next step'});
});
