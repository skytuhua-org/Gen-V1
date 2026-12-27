import {join} from 'node:path';
import {describe,expect,it,vi} from 'vitest';
import {createHermesTaskPool} from '../packages/runtime-hermes/task-pool.ts';
import type {RuntimeAdapter,RuntimeCallbacks,RuntimeEvent,StartRun} from '../packages/contracts/index.ts';
import type {HermesEngine} from '../packages/runtime-hermes/index.ts';

const input=(extra:Partial<StartRun>={}):StartRun=>({threadId:'thread',runId:'run',epoch:1,inputId:'input',modelId:'openai/model',accountId:null,sessionPath:null,prompt:'prompt',resources:[],...extra});
const local=(runId:string,epoch:number)=>input({runId,epoch,modelId:'local-openai/model.gguf'});

function engineStub(){
 const start=vi.fn(async()=>{}),followUp=vi.fn(async()=>{}),cancel=vi.fn(async()=>{});
 const engine={
  configure:vi.fn(),models:vi.fn(async()=>[]),start,followUp,cancel,
  compact:vi.fn(async()=>{}),history:vi.fn(async()=>[]),dispose:vi.fn(async()=>{}),
  sourceRequest:vi.fn(),cancelBackground:vi.fn(async()=>{}),sourceTool:vi.fn(),refreshIntegrations:vi.fn(async()=>{}),
  sourceBusy:false,reviewBusy:false,
 } as unknown as HermesEngine;
 return {engine,start,followUp,cancel};
}

function fixture(initialHistory?:(input:StartRun)=>Promise<unknown[]>){
 let catalogCallbacks:RuntimeCallbacks|undefined;
 const catalogStart=vi.fn(async()=>{}),catalogFollowUp=vi.fn(async()=>{}),catalogCancel=vi.fn(async()=>{});
 const catalog={
  configure:vi.fn((value:RuntimeCallbacks)=>{catalogCallbacks=value;}),models:vi.fn(async()=>[]),
  start:catalogStart,followUp:catalogFollowUp,cancel:catalogCancel,
  compact:vi.fn(async()=>{}),history:vi.fn(async()=>[]),dispose:vi.fn(async()=>{}),
 } as unknown as RuntimeAdapter;
 const made:ReturnType<typeof engineStub>[]=[];
 const pool=createHermesTaskPool({dataDir:'unused',nativeCatalog:catalog,...(initialHistory?{initialHistory}:{})},{},()=>{const item=engineStub();made.push(item);return item.engine;});
 const events:RuntimeEvent[]=[];
 pool.configure({onEvent:event=>events.push(event),onTool:vi.fn(async()=>({ok:true}))});
 return{pool,catalogStart,catalogFollowUp,catalogCancel,made,events,emit:(event:RuntimeEvent)=>catalogCallbacks?.onEvent(event)};
}

describe('Hermes direct-local routing ownership',()=>{
 it('hands a local model the conversation so far, newest first, when a chat moves to it',async()=>{
  const history=[{role:'user',content:'old '.repeat(6000)},{role:'user',content:'Name the port.'},{role:'assistant',content:'4317'}],f=fixture(async()=>history);
  try{
   await f.pool.start({...local('run-a',1),sessionPath:join('unused','hermes','sessions','thread.json'),prompt:'Which port was it?'});
   expect(f.catalogStart).toHaveBeenCalledWith(expect.objectContaining({sessionPath:null,prompt:['Earlier in this conversation:','User: Name the port.','Assistant: 4317','Now answer this message:','Which port was it?'].join(String.fromCharCode(10,10))}));
  }finally{await f.pool.dispose();}
 });

 it('hands a local model the conversation with a follow-up too, because it remembers nothing',async()=>{
  const f=fixture(async()=>[{role:'user',content:'Name the port.'}]),first=local('run-a',1);
  try{
   await f.pool.start(first);await f.pool.followUp({...first,inputId:'follow',prompt:'And the host?'});
   expect(f.catalogFollowUp).toHaveBeenCalledWith(expect.objectContaining({inputId:'follow',prompt:expect.stringMatching(/User: Name the port\.[^]*And the host\?$/)}));
  }finally{await f.pool.dispose();}
 });

 it('preserves the current direct-local owner when a replacement start fails',async()=>{
  const f=fixture(),first=local('run-a',1),replacement=local('run-b',2);
  try{
   await f.pool.start(first);
   f.catalogStart.mockRejectedValueOnce(Error('synthetic replacement failure'));
   await expect(f.pool.start(replacement)).rejects.toThrow('synthetic replacement failure');
   await f.pool.followUp({...first,inputId:'still-current'});
   expect(f.catalogFollowUp).toHaveBeenCalledWith({...first,inputId:'still-current'});
   expect(f.made[0]?.start).not.toHaveBeenCalled();
  }finally{await f.pool.dispose();}
 });

 it('publishes exact replacement custody only after success and ignores stale terminal evidence',async()=>{
  const f=fixture(),first=local('run-a',1),replacement=local('run-b',2);
  try{
   await f.pool.start(first);
   f.emit({...first,type:'settled'});
   await expect(f.pool.followUp({...first,inputId:'after-settle'})).rejects.toMatchObject({code:'HERMES_STALE_RUN'});
   await f.pool.start(replacement);
   await f.pool.followUp({...replacement,inputId:'replacement-follow'});
   expect(f.catalogFollowUp).toHaveBeenLastCalledWith({...replacement,inputId:'replacement-follow'});
   f.emit({...first,type:'settled'});
   await f.pool.followUp({...replacement,inputId:'still-replacement'});
   expect(f.catalogFollowUp).toHaveBeenLastCalledWith({...replacement,inputId:'still-replacement'});
   f.emit({...replacement,type:'settled'});
   await expect(f.pool.followUp({...replacement,inputId:'after-replacement-settled'})).rejects.toMatchObject({code:'HERMES_STALE_RUN'});
  }finally{await f.pool.dispose();}
 });

 it('routes local-to-Hermes and reverse switches to the admitted owner',async()=>{
  const f=fixture(),first=local('local-one',1),hermes=input({runId:'hermes-run',epoch:2}),reverse=local('local-two',3);
  try{
   await f.pool.start(first);
   await f.pool.followUp({...first,inputId:'local-follow'});
   expect(f.catalogFollowUp).toHaveBeenCalledTimes(1);
   f.emit({...first,type:'settled'});

   await f.pool.start(hermes);
   expect(f.made[0]?.start).toHaveBeenCalledWith(hermes);
   await f.pool.followUp({...hermes,inputId:'hermes-follow'});
   expect(f.made[0]?.followUp).toHaveBeenCalledWith({...hermes,inputId:'hermes-follow'});
   expect(f.catalogFollowUp).toHaveBeenCalledTimes(1);
   await f.pool.cancel(hermes);
   expect(f.made[0]?.cancel).toHaveBeenCalledWith(hermes);

   await f.pool.start(reverse);
   await f.pool.followUp({...reverse,inputId:'reverse-follow'});
   expect(f.catalogFollowUp).toHaveBeenLastCalledWith({...reverse,inputId:'reverse-follow'});
   expect(f.made[0]?.followUp).toHaveBeenCalledTimes(1);
  }finally{await f.pool.dispose();}
 });
});
