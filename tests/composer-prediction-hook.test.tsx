import {afterEach,expect,it,vi} from 'vitest';
import type {Snapshot,Thread} from '../packages/contracts';

const hooks=vi.hoisted(()=>({
 position:0,
 slots:[] as unknown[],
 effects:[] as (()=>void)[],
 layouts:[] as (()=>void)[],
 getPrediction:vi.fn(),
}));

const sameDeps=(left:unknown[]|undefined,right:unknown[]|undefined)=>Boolean(left&&right&&left.length===right.length&&left.every((value,index)=>Object.is(value,right[index])));

vi.mock('react',()=>{
 function effect(queue:(()=>void)[],run:()=>void|(()=>void),deps:unknown[]=[]){
  const index=hooks.position++;
  const previous=hooks.slots[index] as {deps:unknown[];cleanup?:()=>void}|undefined;
  if(sameDeps(previous?.deps,deps))return;
  queue.push(()=>{previous?.cleanup?.();const cleanup=run();hooks.slots[index]={deps,cleanup};});
 }
 return {
  useState:(initial:unknown)=>{
   const index=hooks.position++;
   if(!(index in hooks.slots))hooks.slots[index]=typeof initial==='function'?initial():initial;
   return [hooks.slots[index],(next:unknown)=>{hooks.slots[index]=typeof next==='function'?(next as (value:unknown)=>unknown)(hooks.slots[index]):next;}];
  },
  useRef:(initial:unknown)=>{
   const index=hooks.position++;
   return hooks.slots[index]??={current:initial};
  },
  useCallback:(fn:unknown,deps:unknown[]=[])=>{
   const index=hooks.position++;
   const previous=hooks.slots[index] as {deps:unknown[];value:unknown}|undefined;
   if(previous&&sameDeps(previous.deps,deps))return previous.value;
   hooks.slots[index]={deps,value:fn};
   return fn;
  },
  useEffect:(run:()=>void|(()=>void),deps:unknown[])=>effect(hooks.effects,run,deps),
  useLayoutEffect:(run:()=>void|(()=>void),deps:unknown[])=>effect(hooks.layouts,run,deps),
 };
});
vi.mock('../apps/web/src/api',()=>({getComposerPrediction:hooks.getPrediction}));

import {useComposerPrediction} from '../apps/web/src/useComposerPrediction';

function browserControl(){
 const inputListeners=new Map<string,(event?:unknown)=>void>();
 const input={
  listeners:inputListeners,
  addEventListener(name:string,listener:(event?:unknown)=>void){inputListeners.set(name,listener);},
  removeEventListener(name:string){inputListeners.delete(name);},
  closest:()=>null,
 } as unknown as HTMLTextAreaElement;
 const documentListeners=new Map<string,(event?:unknown)=>void>();
 const documentControl={
  activeElement:input,
  visibilityState:'visible',
  listeners:documentListeners,
  addEventListener(name:string,listener:(event?:unknown)=>void){documentListeners.set(name,listener);},
  removeEventListener(name:string){documentListeners.delete(name);},
  hasFocus:()=>true,
  querySelector:()=>null,
 };
 vi.stubGlobal('document',documentControl);
 vi.stubGlobal('window',{addEventListener(){},removeEventListener(){}});
 return {input,documentControl};
}

const thread=(runId:string|null):Thread=>({
 id:'thread-1',epoch:7,accountId:'account-1',modelId:'model-a',runId,status:runId?'working':'ready',
} as Thread);
const reply={id:'reply-1',threadId:'thread-1',role:'assistant',content:'completed answer',createdAt:'2026-01-01T00:00:00Z',runId:'run-1'};

function optionsFor(input:HTMLTextAreaElement,phase:'working'|'idle',overrides:Record<string,unknown>={}){
 const idle=phase==='idle';
 return {
  thread:thread(idle?null:'run-1'),
  snapshot:{messages:idle?[reply]:[],requests:[],operations:[]} as unknown as Snapshot,
  modelId:'model-a',enabled:true,ready:true,blocked:false,draft:'',generation:'generation-1',input:{current:input},
  ...overrides,
 } as Parameters<typeof useComposerPrediction>[0];
}

function render(options:Parameters<typeof useComposerPrediction>[0]){
 hooks.position=0;
 const result=useComposerPrediction(options);
 for(const queue of [hooks.layouts,hooks.effects])for(const run of queue.splice(0))run();
 return result;
}
function prime(input:HTMLTextAreaElement,overrides:Record<string,unknown>={}){
 render(optionsFor(input,'working',overrides));
 const idle=optionsFor(input,'idle',overrides);
 render(idle);
 return (next:Record<string,unknown>={})=>render({...idle,...next} as Parameters<typeof useComposerPrediction>[0]);
}

afterEach(()=>{
 hooks.slots.length=0;hooks.effects.length=0;hooks.layouts.length=0;hooks.getPrediction.mockReset();
 vi.useRealTimers();vi.unstubAllGlobals();
});

it('requests a valid delayed prediction once and exposes it synchronously through take',async()=>{
 vi.useFakeTimers();
 const {input}=browserControl();
 hooks.getPrediction.mockResolvedValue({replyId:'reply-1',modelId:'model-a',suggestion:'next useful prompt'});
 const rerender=prime(input);
 await vi.advanceTimersByTimeAsync(299);
 expect(hooks.getPrediction).not.toHaveBeenCalled();
 await vi.advanceTimersByTimeAsync(1);
 expect(hooks.getPrediction).toHaveBeenCalledTimes(1);
 expect(hooks.getPrediction.mock.calls[0][0]).toEqual({threadId:'thread-1',replyId:'reply-1',modelId:'model-a'});
 expect(hooks.getPrediction.mock.calls[0][1]).toBeInstanceOf(AbortSignal);
 const settled=rerender();
 expect(settled.candidate).toBe('next useful prompt');
 expect(settled.take()).toBe('next useful prompt');
 expect(rerender().candidate).toBe('');
});

it('does not schedule while blocked, behind a draft, or before readiness',async()=>{
 vi.useFakeTimers();
 const {input}=browserControl();
 for(const override of [{blocked:true},{draft:'typed'},{ready:false},{enabled:false}]){
  hooks.slots.length=0;hooks.getPrediction.mockClear();
  prime(input,override);
  await vi.advanceTimersByTimeAsync(1000);
  expect(hooks.getPrediction).not.toHaveBeenCalled();
 }
});

it.each([
 ['empty','   '],
 ['too long','x'.repeat(281)],
 ['control text','first\nsecond'],
 ['wrong reply','next useful prompt','reply-2'],
 ['wrong model','next useful prompt','reply-1','model-b'],
])('suppresses invalid or stale provider output: %s',async(_name,suggestion,replyId='reply-1',modelId='model-a')=>{
 vi.useFakeTimers();
 const {input}=browserControl();
 hooks.getPrediction.mockResolvedValue({replyId,modelId,suggestion});
 const rerender=prime(input);
 await vi.advanceTimersByTimeAsync(300);
 expect(hooks.getPrediction).toHaveBeenCalledTimes(1);
 expect(rerender().candidate).toBe('');
});

it('drops the pending slot when generation or context goes stale before the delay fires',async()=>{
 vi.useFakeTimers();
 const {input}=browserControl();
 const rerender=prime(input);
 rerender({generation:'generation-2'});
 await vi.advanceTimersByTimeAsync(1000);
 expect(hooks.getPrediction).not.toHaveBeenCalled();
});

it('aborts an in-flight prediction when editing becomes ineligible before the response',async()=>{
 vi.useFakeTimers();
 const {input}=browserControl();
 let finish!:(value:{replyId:string;modelId:string;suggestion:string})=>void;
 hooks.getPrediction.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
 const rerender=prime(input);
 await vi.advanceTimersByTimeAsync(300);
 expect(hooks.getPrediction).toHaveBeenCalledTimes(1);
 const signal=hooks.getPrediction.mock.calls[0][1] as AbortSignal;
 rerender({draft:'typed before response'});
 expect(signal.aborted).toBe(true);
 finish({replyId:'reply-1',modelId:'model-a',suggestion:'late answer'});
 await vi.advanceTimersByTimeAsync(0);
 expect(rerender({draft:'typed before response'}).candidate).toBe('');
});
