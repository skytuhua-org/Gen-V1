import {afterEach,expect,it,vi} from 'vitest';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {localOpenAiBaseUrl,discoverLocalOpenAiModels,openLocalOpenAi} from '../packages/runtime-official/local-openai.ts';
import {deferred} from './fixtures/deferred.ts';
import type {DriverContext} from '../packages/runtime-official/internal.ts';
import {createRuntime} from '../packages/runtime/index.ts';
import {createOfficialRuntime} from '../packages/runtime-official/index.ts';
import {openManifest} from '../packages/runtime-official/manifest.ts';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const servers:Server[]=[];
afterEach(async()=>{await Promise.all(servers.splice(0).map(server=>new Promise<void>(resolve=>server.close(()=>resolve()))));});

async function endpoint(handler:(body:string,path:string|undefined)=>[number,unknown]|[number,unknown,string]){
 const server=createServer((request,response)=>{let body='';request.on('data',chunk=>body+=chunk);request.on('end',()=>{const [status,value,raw]=handler(body,request.url);response.writeHead(status,{'content-type':'application/json'});response.end(raw??JSON.stringify(value));});});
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
 expect(bodies[0]).toMatchObject({model:'model.gguf',stream:false,temperature:0,max_tokens:64,response_format:{json_schema:{schema:{items:{properties:{sourceRefs:{items:{type:'string',maxLength:8}}}}}}}});
 expect(JSON.stringify(bodies[0].response_format)).not.toContain('ownerThreadId');
 expect(bodies[0].messages).toEqual([{role:'system',content:expect.stringContaining('JSON')},{role:'system',content:'wire memory'},{role:'user',content:'extract evidence'}]);
 expect(events.find(([type])=>type==='assistant.message')?.[1]).toMatchObject({content:'{"ok":true}',inputIds:['input-a']});
 expect(events.find(([type])=>type==='usage')?.[1]).toMatchObject({usage:{inputTokens:11,outputTokens:3,contextTokens:14,cost:0,activity:'idle'}});
 await driver.close();
});


it.each([
 { purpose: undefined, configured: undefined, expected: 2048 },
 { purpose: undefined, configured: '16384', expected: 16384 },
 { purpose: 'memory-extraction', configured: '512', expected: 512 },
 { purpose: 'prediction', configured: '512', expected: 64 },
 { purpose: 'prediction', configured: '12', expected: 12 },
] as const)('sends $expected output tokens for purpose=$purpose and limit=$configured', async ({purpose,configured,expected}) => {
 let received: number | undefined;
 const base=await endpoint((body,path)=>{
  if(path==='/v1/models')return [200,{data:[{id:'model.gguf'}]}];
  received=JSON.parse(body).max_tokens;
  return [200,{choices:[{finish_reason:'stop',message:{content:'done'}}]}];
 });
 const events: string[]=[];
 const context:DriverContext={
  dataDir:'data',taskDir:'task',manifest:{} as never,mcp:{} as never,modelOnly:true,purpose,
  current:()=>true,event:type=>events.push(type),observed:async()=>['input-a'],inputIds:()=>['input-a'],own:()=>{},ready:()=>{},
 };
 const driver=await openLocalOpenAi(context,'model.gguf',{GEN_LOCAL_OPENAI_BASE_URL:base,GEN_LOCAL_OPENAI_MAX_TOKENS:configured});
 try {
  await driver.submit({uuid:'wire-1',text:'test input',inputIds:['input-a']});
  await vi.waitFor(()=>expect(events).toContain('settled'));
  expect(received).toBe(expected);
  expect(events).toContain('assistant.message');
  expect(events).not.toContain('error');
 } finally {await driver.close();}
});

it('reports an exhausted provider limit and handles the next completion normally',async()=>{
 let requests=0;
 const base=await endpoint((_body,path)=>{
  if(path==='/v1/models')return [200,{data:[{id:'model.gguf'}]}];
  return [200,{choices:[++requests===1?{finish_reason:'length',message:{content:'unfinished'}}:{finish_reason:'stop',message:{content:'done'}}]}];
 });
 const events:[string,Record<string,unknown>|undefined][]=[];
 const context:DriverContext={
  dataDir:'data',taskDir:'task',manifest:{} as never,mcp:{} as never,current:()=>true,
  event:(type,value)=>events.push([type,value]),observed:async()=>['input-a'],inputIds:()=>['input-a'],own:()=>{},ready:()=>{},
 };
 const env:NodeJS.ProcessEnv={GEN_LOCAL_OPENAI_BASE_URL:base,GEN_LOCAL_OPENAI_MAX_TOKENS:'16385'};
 const driver=await openLocalOpenAi(context,'model.gguf',env);
 const run=async(uuid:string)=>{
  const previous=events.length;
  await driver.submit({uuid,text:'test input',inputIds:['input-a']});
  await vi.waitFor(()=>expect(events.slice(previous).some(([type])=>type==='settled')).toBe(true));
  return events.slice(previous);
 };
 try {
  const invalid=await run('invalid');
  expect(invalid.find(([type])=>type==='error')?.[1]?.message).toMatch(/between 1 and 16384/);
  expect(requests).toBe(0);
  env.GEN_LOCAL_OPENAI_MAX_TOKENS='512';
  const truncated=await run('limited');
  expect(truncated.find(([type])=>type==='error')?.[1]?.message).toMatch(/output token limit/);
  expect(truncated.some(([type])=>type==='assistant.message')).toBe(false);
  const recovered=await run('retry');
  expect(recovered.find(([type])=>type==='assistant.message')?.[1]?.content).toBe('done');
  expect(recovered.some(([type])=>type==='error')).toBe(false);
 } finally {await driver.close();}
});

it.each([false, true])('reads model discovery with split UTF-8 and the exact byte limit (oversize %s)', async oversize => {
 const prefix = Buffer.from('\uFEFF{"data":[{"id":"');
 const suffix = Buffer.from('😀"}]}');
 const chunks = [prefix, suffix.subarray(0, 2), suffix.subarray(2), Buffer.alloc(1024 * 1024 - prefix.length - suffix.length + Number(oversize), 32)];
 const cancel = vi.fn();
 const stream = new ReadableStream<Uint8Array>({
   start(controller) { for (const chunk of chunks) controller.enqueue(chunk); if (!oversize) controller.close(); },
   cancel,
 });
 const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(stream));
 try {
   const models = await discoverLocalOpenAiModels({ GEN_LOCAL_OPENAI_BASE_URL:'http://localhost:8080/v1' } as NodeJS.ProcessEnv);
   expect(models.map(model => model.id)).toEqual(oversize ? [] : ['local-openai/😀']);
   expect(stream.locked).toBe(false);
   expect(cancel).toHaveBeenCalledTimes(Number(oversize));
 } finally { fetch.mockRestore(); }
});

it.each(['oversize', 'deadline', 'stop'] as const)('bounds the local completion stream on %s', async mode => {
 const cancel = vi.fn();
 const stream = new ReadableStream<Uint8Array>({ start(controller) {
   controller.enqueue(new Uint8Array(mode === 'oversize' ? 1024 * 1024 + 1 : 1));
 }, cancel });
 const calls = vi.spyOn(globalThis, 'fetch')
   .mockResolvedValueOnce(Response.json({ data: [{ id: 'model.gguf' }] }))
   .mockResolvedValueOnce(new Response(stream));
 let settled: boolean | undefined;
 const errors: unknown[] = [];
 const context: DriverContext = {
   dataDir:'data',taskDir:'task',manifest:{} as never,mcp:{} as never,memory:'',modelOnly:true,purpose:'memory-extraction',
   current:()=>true, event(type,value) {
     if (type === 'error') errors.push(value?.message);
     if (type === 'settled') settled = Boolean(value?.aborted);
   }, observed:async()=>[], inputIds:()=>[], own:()=>{}, ready:()=>{},
 };
 vi.useFakeTimers();
 try {
   const driver = await openLocalOpenAi(context, 'model.gguf', { GEN_LOCAL_OPENAI_BASE_URL:'http://localhost:8080/v1' } as NodeJS.ProcessEnv);
   await driver.submit({ uuid:'wire', text:'synthetic', inputIds:[] });
   await vi.advanceTimersByTimeAsync(0);
   if (mode === 'deadline') await vi.advanceTimersByTimeAsync(15 * 60_000);
   if (mode === 'stop') await driver.close();
   await vi.advanceTimersByTimeAsync(0);
   expect(cancel).toHaveBeenCalledTimes(1);
   if (mode === 'stop') expect(settled).toBeUndefined(); else expect(settled).toBe(false);
   expect(errors).toEqual(mode === 'stop' ? [] : [mode === 'deadline' ? 'The local model endpoint timed out.' : 'The local model endpoint returned an oversized response.']);
   expect(stream.locked).toBe(false);
   expect(vi.getTimerCount()).toBe(0);
   await driver.close();
 } finally { calls.mockRestore(); vi.useRealTimers(); }
});

it('classifies malformed completion JSON instead of leaking a raw parser failure',async()=>{
 const base=await endpoint((_body,path)=>path==='/v1/models'?[200,{data:[{id:'model.gguf'}]}]:[200,null,'{']);
 const env={GEN_LOCAL_OPENAI_BASE_URL:base} as NodeJS.ProcessEnv;
 const events:[string,Record<string,unknown>|undefined][]=[];let observedCount=0;
 const context:DriverContext={
  dataDir:'data',taskDir:'task',manifest:{} as never,mcp:{} as never,memory:'',modelOnly:true,purpose:'memory-extraction',
  current:()=>true,event:(type,value)=>events.push([type,value]),observed:async()=>{observedCount++;return ['input-a'];},inputIds:()=>['input-a'],own:()=>{},ready:()=>{},
 };
 const driver=await openLocalOpenAi(context,'model.gguf',env);
 await driver.submit({uuid:'wire-1',text:'extract evidence',inputIds:['input-a']});
 await vi.waitFor(()=>expect(events.some(([type])=>type==='settled')).toBe(true),{timeout:2000,interval:10});
 expect(observedCount).toBe(0);
 expect(events.find(([type])=>type==='error')?.[1]?.message).toBe('The local model endpoint returned unreadable JSON.');
 expect(events.some(([,value])=>String(value?.message??'').includes('Unexpected token'))).toBe(false);
 await driver.close();
});

it('persists the required host checkpoint before the stateless local compaction boundary',async()=>{
 const base=await endpoint(()=>[200,{data:[{id:'model.gguf'}]}]),previous=process.env.GEN_LOCAL_OPENAI_BASE_URL;process.env.GEN_LOCAL_OPENAI_BASE_URL=base;
 const dataDir=await mkdtemp(join(tmpdir(),'official-local-checkpoint-')),events:[string,unknown][]=[],requests:unknown[]=[];
 const runtime=createRuntime({dataDir});
 runtime.configure({onEvent:event=>events.push([event.type,event]),onTool:async()=>null,onMemoryCheckpoint:async request=>{requests.push(request);return {apiVersion:2,requestId:request.requestId,checkpointId:'checkpoint',digest:'a'.repeat(64),persisted:true};}});
 const requirement={apiVersion:2 as const,required:true as const},input={threadId:'thread',runId:'run',epoch:1,modelId:'local-openai/model.gguf',inputId:'',prompt:'',resources:[],sessionPath:null,memoryCheckpoint:requirement},sessionPath=(await openManifest(dataDir,'local-openai','thread',null)).path;
 try{
  await runtime.compact(input,sessionPath,input.modelId,null,requirement);
  expect(requests).toEqual([expect.objectContaining({apiVersion:2,adapterId:'local-openai',ctx:{threadId:'thread',runId:'run',epoch:1},sessionPath:expect.stringContaining('session.json'),modelId:input.modelId,accountId:null,reason:'manual'})]);
  await vi.waitFor(()=>expect(events.map(([type])=>type)).toEqual(expect.arrayContaining(['compaction.start','compaction.end','settled'])),{timeout:5000,interval:10});
  expect(events.find(([type])=>type==='compaction.start')?.[1]).toMatchObject({runId:'run'});
 }finally{await runtime.dispose();await rm(dataDir,{recursive:true,force:true});if(previous===undefined)delete process.env.GEN_LOCAL_OPENAI_BASE_URL;else process.env.GEN_LOCAL_OPENAI_BASE_URL=previous;}
});

it('settles stateless local compaction after a prior settled foreground run',async()=>{
 const base=await endpoint((_body,path)=>path==='/v1/models'?[200,{data:[{id:'model.gguf'}]}]:[200,{choices:[{message:{content:'OK'}}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}]),previous=process.env.GEN_LOCAL_OPENAI_BASE_URL;process.env.GEN_LOCAL_OPENAI_BASE_URL=base;
 const dataDir=await mkdtemp(join(tmpdir(),'official-local-followup-')),events:[string,unknown][]=[];
 const runtime=createRuntime({dataDir});runtime.configure({onEvent:event=>events.push([event.type,event]),onTool:async()=>null});
 const input={threadId:'thread',runId:'run-1',epoch:1,modelId:'local-openai/model.gguf',inputId:'input-1',prompt:'Say OK',resources:[],sessionPath:null,accountId:null};
 try{
  await runtime.start(input);
  await vi.waitFor(()=>expect(events.some(([type,event])=>type==='settled'&&(event as {runId?:string}).runId==='run-1')).toBe(true),{timeout:5000,interval:10});
  const sessionPath=(events.find(([type])=>type==='session')?.[1] as {sessionPath?:string}).sessionPath!;
  await runtime.compact({threadId:'thread',runId:'run-2',epoch:2},sessionPath,input.modelId,null);
  await vi.waitFor(()=>expect(events.some(([type,event])=>type==='settled'&&(event as {runId?:string}).runId==='run-2')).toBe(true),{timeout:5000,interval:10});
 }finally{await runtime.dispose();await rm(dataDir,{recursive:true,force:true});if(previous===undefined)delete process.env.GEN_LOCAL_OPENAI_BASE_URL;else process.env.GEN_LOCAL_OPENAI_BASE_URL=previous;}
});

it('does not enter the local compaction boundary when checkpoint persistence rejects',async()=>{
 const base=await endpoint(()=>[200,{data:[{id:'model.gguf'}]}]),previous=process.env.GEN_LOCAL_OPENAI_BASE_URL;process.env.GEN_LOCAL_OPENAI_BASE_URL=base;
 const dataDir=await mkdtemp(join(tmpdir(),'official-local-checkpoint-failure-')),events:string[]=[];
 const runtime=createRuntime({dataDir});
 runtime.configure({onEvent:event=>events.push(event.type),onTool:async()=>null,onMemoryCheckpoint:async()=>{throw Error('Synthetic persistence rejection');}});
 const requirement={apiVersion:2 as const,required:true as const},input={threadId:'thread',runId:'run',epoch:1,modelId:'local-openai/model.gguf',inputId:'',prompt:'',resources:[],sessionPath:null,memoryCheckpoint:requirement};
 try{
  await expect(runtime.compact(input,(await openManifest(dataDir,'local-openai','thread',null)).path,input.modelId,null,requirement)).rejects.toThrow('Synthetic persistence rejection');
  expect(events).not.toContain('compaction.start');expect(events).not.toContain('compaction.end');
 }finally{await runtime.dispose();await rm(dataDir,{recursive:true,force:true});if(previous===undefined)delete process.env.GEN_LOCAL_OPENAI_BASE_URL;else process.env.GEN_LOCAL_OPENAI_BASE_URL=previous;}
});

it.each(['resolve after stop', 'reject after stop', 'observation failure'])('settles in-flight observation: %s', async mode => {
 const observed = deferred<string[]>(), entered = deferred();
 const events: string[] = [];
 let completions = 0, current = true;
 const base = await endpoint((_body,path) => {
  if (path === '/v1/models') return [200, {data: [{id: 'model.gguf'}]}];
  completions++;
  return [200, {choices: [{message: {content: 'fixture'}}]}];
 });
 const context: DriverContext = {
  dataDir:'data',taskDir:'task',manifest:{} as never,mcp:{} as never,memory:'',
  current:()=>current, event:type=>events.push(type), observed:()=>{ entered.resolve(); return observed.promise; },
  inputIds:()=>[], own:()=>{}, ready:()=>{},
 };
 const driver = await openLocalOpenAi(context, 'model.gguf', {GEN_LOCAL_OPENAI_BASE_URL:base});
 try {
  await driver.submit({uuid:'wire-1',text:'first',inputIds:['one']});
  await entered.promise;
  await driver.submit({uuid:'wire-2',text:'queued',inputIds:['two']});
  if (mode !== 'observation failure') {
   current = false;
   await driver.close();
  }
  if (mode === 'resolve after stop') observed.resolve(['one']);
  else observed.reject(new Error('observation failed'));
  await new Promise(resolve=>setImmediate(resolve));
  expect(completions).toBe(1);
  expect(events).toEqual(mode === 'observation failure' ? ['error', 'settled'] : []);
 } finally { await driver.close(); }
});

it('emits one official adapter cancellation settlement when a local completion arrives after Stop', async () => {
 const base = await endpoint(()=>[200, {data:[{id:'model.gguf'}]}]);
 const entered = deferred(), completion = deferred<Response>(), originalFetch = globalThis.fetch;
 const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, options) => {
  if (String(input) !== base + '/chat/completions') return originalFetch(input, options);
  entered.resolve();
  return completion.promise;
 });
 const previous = process.env.GEN_LOCAL_OPENAI_BASE_URL;
 process.env.GEN_LOCAL_OPENAI_BASE_URL = base;
 const dataDir = await mkdtemp(join(tmpdir(), 'local-cancel-'));
 const runtime = createOfficialRuntime({dataDir});
 const events: {type:string; aborted?:boolean}[] = [];
 runtime.configure({onEvent:event=>events.push(event),onTool:async()=>null});
 const input = {threadId:'thread',runId:'run',epoch:1,modelId:'local-openai/model.gguf',inputId:'one',prompt:'first',resources:[],sessionPath:null,accountId:null};
 try {
  await runtime.start(input);
  await entered.promise;
  await runtime.cancel(input);
  const count = events.length;
  completion.resolve(Response.json({choices:[{message:{content:'late'}}]}));
  await new Promise(resolve=>setImmediate(resolve));
  expect(events).toHaveLength(count);
  expect(events.filter(event=>event.type==='settled')).toEqual([expect.objectContaining({aborted:true})]);
  expect(events.some(event=>event.type==='assistant.message')).toBe(false);
 } finally {
  fetchSpy.mockRestore();
  if (previous === undefined) delete process.env.GEN_LOCAL_OPENAI_BASE_URL;
  else process.env.GEN_LOCAL_OPENAI_BASE_URL = previous;
  await runtime.dispose();
  await rm(dataDir, {recursive:true,force:true});
 }
});
