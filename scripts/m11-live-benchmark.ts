import {spawn, type ChildProcess} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {basename,dirname, resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {createHermesBroker} from '../packages/runtime-hermes/broker.ts';
import {RequestScheduler} from '../packages/runtime/request-scheduler.ts';
import {benchmarkRecordSchema, type BenchmarkMeasurement, type BenchmarkRun} from '../packages/contracts/implementation-evidence.ts';
import {EMPTY_USAGE, type RuntimeAdapter, type RuntimeCallbacks, type StartRun} from '../packages/contracts/index.ts';
import {benchmarkReportHtml} from './research-baseline.ts';

interface Args {server:string;model:string;out:string;port:number}
function args(argv:string[]):Args{
 const value:Record<string,string>={};
 for(let index=0;index<argv.length;index+=2)value[argv[index]!.replace(/^--/,'')]=argv[index+1]??'';
 for(const key of ['server','model','out'])if(!value[key])throw new Error('Usage: tsx scripts/m11-live-benchmark.ts --server <llama-server.exe> --model <model.gguf> --out <json> [--port <port>]');
 return{server:resolve(value.server!),model:resolve(value.model!),out:resolve(value.out!),port:Number(value.port??18091)};
}
const sha256=(path:string)=>createHash('sha256').update(readFileSync(path)).digest('hex');
const bytes=(value:string)=>Buffer.byteLength(value);

class LlamaAdapter implements RuntimeAdapter{
 private callbacks!:RuntimeCallbacks;
 constructor(private readonly endpoint:string,private readonly key:string,private readonly model:string){}
 configure(callbacks:RuntimeCallbacks){this.callbacks=callbacks;}
 async models(){return[{id:'local/'+this.model,provider:'local',name:'llama.cpp local GGUF'}];}
 async start(input:StartRun){
  const event=(type:string,value:Record<string,unknown>={})=>this.callbacks.onEvent({type,threadId:input.threadId,runId:input.runId,epoch:input.epoch,...value});
  event('input.processing',{inputIds:[input.inputId]});
  const response=await fetch(this.endpoint+'/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+this.key},body:JSON.stringify({model:this.model,messages:[{role:'user',content:input.prompt}],temperature:0,max_tokens:32,stop:[String.fromCharCode(10)]})});
  if(!response.ok)throw new Error('llama.cpp request failed with HTTP '+response.status);
  const body=await response.json() as {choices?:{message?:{content?:string}}[];usage?:{prompt_tokens?:number;completion_tokens?:number;prompt_tokens_details?:{cached_tokens?:number}};timings?:{cache_n?:number}};
  const content=body.choices?.[0]?.message?.content??'';
  event('assistant.message',{content});
  event('usage',{usage:{...EMPTY_USAGE,inputTokens:body.usage?.prompt_tokens??null,outputTokens:body.usage?.completion_tokens??null,cacheReadTokens:body.usage?.prompt_tokens_details?.cached_tokens??body.timings?.cache_n??null,cacheWriteTokens:null,cost:null}});
  event('settled',{});
 }
 async followUp(){throw new Error('benchmark adapter is single request only');}
 async cancel(){}
 async compact(){throw new Error('benchmark adapter does not compact');}
 async history(){return[];}
 async dispose(){}
}

async function waitHealth(port:number,key:string,child:ChildProcess,timeoutMs=120000){
 const started=performance.now();
 while(performance.now()-started<timeoutMs){
  if(child.exitCode!==null)throw new Error('llama-server exited before health with code '+child.exitCode);
  try{const response=await fetch(`http://127.0.0.1:${port}/health`,{headers:{authorization:'Bearer '+key}});if(response.ok)return performance.now()-started;}catch{}
  await new Promise(done=>setTimeout(done,100));
 }
 throw new Error('llama-server health timeout');
}
async function launch(server:string,model:string,port:number){
 const key=randomBytes(24).toString('base64url');
 const child=spawn(server,['-m',model,'--host','127.0.0.1','--port',String(port),'-c','2048','--parallel','1'],{stdio:['ignore','pipe','pipe'],env:{...process.env,LLAMA_API_KEY:key}});
 let log='';child.stdout?.on('data',chunk=>{log=(log+chunk).slice(-12000)});child.stderr?.on('data',chunk=>{log=(log+chunk).slice(-12000)});
 const started=performance.now();let coldStartMs:number;try{coldStartMs=await waitHealth(port,key,child);}catch(error){await stop(child);throw error;}
 return{child,get log(){return log},coldStartMs,startupWallMs:performance.now()-started,key};
}
async function stop(child:ChildProcess){
 if(child.exitCode!==null)return;
 child.kill();
 await Promise.race([new Promise(done=>child.once('exit',done)),new Promise(done=>setTimeout(done,5000))]);
 if(child.exitCode===null)child.kill('SIGKILL');
}
async function measuredRequest(port:number,key:string,model:string,prompt:string,sequence:number,phase:'cold'|'repeated',serverStartupMs:number|null){
 const modelId='local/'+model;
 const input:StartRun={threadId:'m11-live-benchmark',runId:'benchmark-run',epoch:1,inputId:'benchmark-input-'+phase,inputIds:['benchmark-input-'+phase],modelId,accountId:null,prompt,sessionPath:null,resources:[]};
 const observations:unknown[]=[];
 const broker=await createHermesBroker({input,createRuntime:()=>new LlamaAdapter(`http://127.0.0.1:${port}`,key,model),scheduler:new RequestScheduler(1),onObservation:value=>observations.push(value)});
 const wallStart=performance.now();
 try{
  broker.expect({sequence,inputIds:[input.inputId],phase:'foreground'});
  const response=await fetch(broker.url,{method:'POST',headers:{Authorization:'Bearer '+broker.key,'content-type':'application/json'},body:JSON.stringify({sessionId:'bench',modelId,prompt})});
  if(!response.ok)throw new Error('broker request failed with HTTP '+response.status+': '+await response.text());
  const result=await response.json() as {content:string;usage:{inputTokens:number|null;outputTokens:number|null;cacheReadTokens:number|null;cacheWriteTokens:number|null}};
  const elapsedMs=performance.now()-wallStart+(serverStartupMs??0);
  const observation=broker.observation(sequence);
  if(!observation)throw new Error('missing broker observation');
  const inputBytes=bytes(prompt),outputBytes=bytes(result.content);
  const measurement:BenchmarkMeasurement={
   elapsedMs,coldStartMs:serverStartupMs,firstPublicResponseMs:observation.timings.firstPublicDelta,
   requests:1,inputBytes,outputBytes,
   cacheInputBytes:null,
   cacheOutputBytes:null,
   totalCostBytes:inputBytes+outputBytes,backgroundCostBytes:0,
   completionQuality:result.content.trim()==='M01_BENCHMARK_OK'?1:0,
  };
  return{measurement,result,observation,observations,responseStatus:response.status};
 }finally{await broker.close();}
}

async function main(){
 const options=args(process.argv.slice(2));
 mkdirSync(dirname(options.out),{recursive:true});
 const serverSha=sha256(options.server),modelSha=sha256(options.model);
 const server=await launch(options.server,options.model,options.port);
 try{
  const seed=42;
  const sourceLines=Array.from({length:16},(_,index)=>'seed-42-message-'+index+':'+'é漢字'.repeat(8));
  const prompt='M01 long-session paired fixture excerpt. Retain this exact admitted context:\n'+sourceLines.join('\n')+'\nInstruction: output exactly this token: M01_BENCHMARK_OK';
  const modelName=basename(options.model);
  const cold=await measuredRequest(options.port,server.key,modelName,prompt,1,'cold',server.coldStartMs);
  const repeated=await measuredRequest(options.port,server.key,modelName,prompt,2,'repeated',null);
  const run=(role:BenchmarkRun['role'],value:Awaited<ReturnType<typeof measuredRequest>>):BenchmarkRun=>({role,status:'PASS',measurement:value.measurement});
  const record=benchmarkRecordSchema.parse({
   fixture:'long-session',model:modelName,account:null,seed,
   config:'llama.cpp Windows CPU server identified by sha256 in the outer receipt, one slot, context 2048, temperature 0; cold first request after real server/model startup versus repeated identical admitted context on the same warm slot',
   baseline:run('baseline',cold),candidate:run('candidate',repeated),
   notes:[
    'Real local inference executed through the M11 Hermes broker and a live OpenAI-compatible llama.cpp server; no mock or synthetic inference is used.',
    'Baseline elapsed includes measured server/model cold startup; candidate repeats the byte-identical admitted context on the same warm server slot.',
    'Cost fields are byte budgets, not dollars. Provider dollar cost is unknown and remains null; there were no auxiliary model calls, so background cost bytes are measured zero.',
    'Cache byte input/output are unmeasured and remain null. Separately, the repeated run payload carries the provider-reported cached token count; token counts are never relabelled as bytes.',
    'This is an exploratory small-sample comparison with one execution per arm; percentile columns in the generated report are single-observation point estimates, not stable distribution measurements.',
   ],
  });
  if(cold.measurement.completionQuality!==1||repeated.measurement.completionQuality!==1)throw new Error('benchmark quality sentinel failed');
  const output={schemaVersion:1,status:'PASS',generatedAt:new Date().toISOString(),toolchain:{llamaCppRelease:'unversioned-server-binary',serverSha256:serverSha,modelSha256:modelSha,serverLogTail:server.log.slice(-4000)},record,cold,repeated};
  writeFileSync(options.out,JSON.stringify(output,null,2)+'\n');
  const report=options.out.replace(/\.json$/,'-comparison.html');
  writeFileSync(report,benchmarkReportHtml([record]));
  console.log(JSON.stringify({status:'PASS',out:options.out,report,cold:cold.measurement,repeated:repeated.measurement},null,2));
 }finally{await stop(server.child);}
}
main().catch(error=>{console.error(error instanceof Error?error.message:error);process.exitCode=1;});
