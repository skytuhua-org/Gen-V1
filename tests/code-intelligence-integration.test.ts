import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm, writeFile, readFile, mkdir, lstat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sha256Hex as sha } from '../packages/core/hash.ts';
import Fastify from 'fastify';
import { Store } from '../packages/storage/store.ts';
import { Service } from '../packages/core/service.ts';
import { HarnessError, type Operation, type RuntimeAdapter } from '../packages/contracts/index.ts';
import { registerCodeIntelligenceRoutes } from '../apps/server/code-intelligence-routes.ts';
import type { LanguageServerAdapter, LspDiagnostic, LspDocument } from '../packages/core/code-intelligence.ts';

const runtime:RuntimeAdapter={configure:()=>{},models:vi.fn(async()=>[]),start:vi.fn(async()=>{}),followUp:vi.fn(async()=>{}),cancel:vi.fn(async()=>{}),compact:vi.fn(async()=>{}),history:vi.fn(async()=>[]),dispose:vi.fn(async()=>{})};
class FakeAdapter implements LanguageServerAdapter{
 readonly serverIdentity='integration-fake';encoding:'UTF8'|'UTF16'|'UTF32'='UTF16';diagnostics:LspDiagnostic[]=[];locations:{uri:string;range:{start:{line:number;character:number};end:{line:number;character:number}}}[]=[];
 pullDiagnosticsImplementation?:(signal:AbortSignal)=>Promise<LspDiagnostic[]>;
 async openDocument(_doc:LspDocument){} async changeDocument(_doc:LspDocument){} async closeDocument(){}
 async pullDiagnostics(_doc:LspDocument,signal:AbortSignal){return this.pullDiagnosticsImplementation?this.pullDiagnosticsImplementation(signal):this.diagnostics} async navigate(){return this.locations} async rename(){return{}} async dispose(){}
}
const adapter=new FakeAdapter();
const dirs:string[]=[];const cleanups:Array<()=>Promise<void>>=[];const originalPath=process.env.PATH;
const wait=async(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function fixture(){
 const dir=await mkdtemp(join(tmpdir(),'m07-integration-'));dirs.push(dir);
 const bin=join(dir,'bin');await mkdir(bin);
 await writeFile(join(bin,process.platform==='win32'?'typescript-language-server.cmd':'typescript-language-server'),process.platform==='win32'?'@echo off\n':'#!/bin/sh\nexit 0\n',{mode:0o755});
 process.env.PATH=bin+(process.platform==='win32'?';':':')+(originalPath??'');
 const app=Fastify(),store=new Store(join(dir,'store')),service=new Service(store,runtime);
 app.setErrorHandler((error,_request,reply)=>{const known=error instanceof HarnessError;reply.code(known?400:500).send({error:{code:known?error.code:'HOST_ERROR',message:known?error.message:'The host could not complete this request'}})});
 const root=await realpath(dir),info=await lstat(root,{bigint:true}),stamp=new Date().toISOString(),identity={dev:String(info.dev),ino:String(info.ino)};
 store.internal('fixture.seed',null,()=>{
  store.put('workspaceProject','project-1',null,{id:'project-1',name:'p',rootPath:root,authority:{kind:'local'},createdAt:stamp});
  store.put('workspaceProjectRoot','project-1',null,{path:root,identity});
  store.put('thread','thread-a','thread-a',{id:'thread-a',title:'a',projectName:'p',projectId:'project-1',workspaceId:'workspace-a',kind:'main',status:'idle',epoch:0,runId:null,modelId:null,sessionPath:null,createdAt:stamp,updatedAt:stamp});
  store.put('workspaceBinding','workspace-a','thread-a',{id:'workspace-a',threadId:'thread-a',projectId:'project-1',path:root,branch:'gen/test',gitDirectory:join(root,'.git'),commonDirectory:join(root,'.git'),identity,gitDirectoryIdentity:identity,commonDirectoryIdentity:identity});
 });
 cleanups.push(async()=>{let failure:unknown;try{await app.close()}catch(error){failure??=error}try{await service.dispose()}catch(error){failure??=error}try{store.close()}catch(error){failure??=error}process.env.PATH=originalPath;if(failure)throw failure});
 const env={HARNESS_FLAG_CODING_INTELLIGENCE_V1:'1',HARNESS_FLAG_CODING_RENAME_V1:'1'};
 registerCodeIntelligenceRoutes(app,service,{env,adapterFactory:()=>adapter});
 return{app,service,root,dir,identity,env};
}
afterEach(async()=>{adapter.diagnostics=[];adapter.locations=[];adapter.pullDiagnosticsImplementation=undefined;while(cleanups.length)await cleanups.pop()!();while(dirs.length)await rm(dirs.pop()!,{recursive:true,force:true});process.env.PATH=originalPath});

it('forwards a client disconnect to in-flight diagnostics as one abort',async()=>{
 // Loaded one-worker CI shards can delay real socket dispatch well beyond one second; keep each network step bounded below the case timeout.
 const f=await fixture(),path=join(f.root,'a.ts'),networkStepDeadline=10000;
 let seen:AbortSignal|undefined,abortNotifications=0;
 adapter.pullDiagnosticsImplementation=signal=>new Promise<LspDiagnostic[]>((_resolve,reject)=>{
  seen=signal;signal.addEventListener('abort',()=>{abortNotifications++;},{once:true});
  const timer=setTimeout(()=>reject(new Error('diagnostics did not finish before the fixture deadline')),5000);timer.unref?.();
  signal.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('cancelled'));},{once:true});
 });
 await f.app.listen({host:'127.0.0.1',port:0});
 const port=(f.app.server.address() as AddressInfo).port,payload=JSON.stringify({threadId:'thread-a',language:'typescript',path,text:'const alpha = 1;\n',wait:'inline'});
 const request=httpRequest({host:'127.0.0.1',port,path:'/api/projects/project-1/intelligence/diagnostics',method:'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(payload)}});
 request.on('error',()=>{});
 request.end(payload);
 await vi.waitFor(()=>expect(seen).toBeDefined(),{timeout:networkStepDeadline,interval:25});
 request.destroy();
 await vi.waitFor(()=>expect(seen?.aborted).toBe(true),{timeout:networkStepDeadline,interval:25});
 expect(abortNotifications).toBe(1);
});

it('does not abort diagnostics after a normal completed response',async()=>{
 const f=await fixture(),path=join(f.root,'a.ts');
 let seen:AbortSignal|undefined;
 adapter.pullDiagnosticsImplementation=async signal=>{seen=signal;return []};
 await f.app.listen({host:'127.0.0.1',port:0});
 const port=(f.app.server.address() as AddressInfo).port;
 const response=await fetch(`http://127.0.0.1:${port}/api/projects/project-1/intelligence/diagnostics`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({threadId:'thread-a',language:'typescript',path,text:'const alpha = 1;\n',wait:'inline'})});
 expect(response.status).toBe(200);await response.json();
 expect(seen?.aborted).toBe(false);
});

it('persists revision-bound diagnostics and separates introduced from baseline-existing findings',async()=>{
 const f=await fixture(),path=join(f.root,'a.ts'),first='const alpha = 1;\n',second='const alpha = 1;\nconst beta = missing;\n';
 adapter.diagnostics=[{range:{start:{line:0,character:6},end:{line:0,character:11}},severity:2,message:'existing warning'}];
 const one=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/diagnostics',payload:{threadId:'thread-a',language:'typescript',path,text:first,wait:'delayed'}});
 expect(one.statusCode).toBe(200);
 adapter.diagnostics=[...adapter.diagnostics,{range:{start:{line:1,character:6},end:{line:1,character:10}},severity:1,message:'new error'}];
 const two=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/diagnostics',payload:{threadId:'thread-a',language:'typescript',path,text:second,beforeDigest:sha(first),wait:'delayed'}});
 expect(two.statusCode).toBe(200);
 const listed=(await f.app.inject({method:'GET',url:'/api/projects/project-1/intelligence/problems?threadId=thread-a'})).json();
 expect(listed.problems).toHaveLength(1);
 expect(listed.problems[0].introduced.map((d:{message:string})=>d.message)).toEqual(['new error']);
 expect(listed.problems[0].existing.map((d:{message:string})=>d.message)).toEqual(['existing warning']);
});


it('rejects malformed durable diagnostic evidence before serving Problems',async()=>{
 const f=await fixture(),path=join(f.root,'a.ts'),text='const alpha = 1;\n';
 adapter.diagnostics=[{range:{start:{line:0,character:6},end:{line:0,character:11}},severity:2,message:'existing warning'}];
 const created=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/diagnostics',payload:{threadId:'thread-a',language:'typescript',path,text,wait:'delayed'}});
 expect(created.statusCode).toBe(200);
 for(let attempt=0;attempt<40&&!f.service.store.db.prepare("SELECT id FROM entities WHERE kind='codeIntelligenceObservation'").all().length;attempt++)await wait(25);
 const rows=f.service.store.db.prepare("SELECT id FROM entities WHERE kind='codeIntelligenceObservation'").all() as {id:string}[];
 expect(rows).toHaveLength(1);
 f.service.store.db.prepare('UPDATE entities SET body=? WHERE kind=? AND id=?').run(JSON.stringify({version:2,id:rows[0]!.id}),'codeIntelligenceObservation',rows[0]!.id);
 const listed=await f.app.inject({method:'GET',url:'/api/projects/project-1/intelligence/problems?threadId=thread-a'});
 expect(listed.statusCode).toBe(400);
 expect(listed.json().error.code).toBe('CODE_INTELLIGENCE_STORE_INVALID');
 f.service.store.db.prepare('UPDATE entities SET body=? WHERE kind=? AND id=?').run(JSON.stringify({version:1,id:rows[0]!.id,projectId:null}),'codeIntelligenceObservation',rows[0]!.id);
 const unattributed=await f.app.inject({method:'GET',url:'/api/projects/project-1/intelligence/problems?threadId=thread-a'});
 expect(unattributed.statusCode).toBe(400);
 expect(unattributed.json().error.code).toBe('CODE_INTELLIGENCE_STORE_INVALID');
 f.service.store.db.prepare('UPDATE entities SET body=? WHERE kind=? AND id=?').run(JSON.stringify({version:2,id:rows[0]!.id,projectId:'project-unrelated'}),'codeIntelligenceObservation',rows[0]!.id);
 const isolated=await f.app.inject({method:'GET',url:'/api/projects/project-1/intelligence/problems?threadId=thread-a'});
 expect(isolated.statusCode).toBe(200);
 expect(isolated.json().problems).toEqual([]);
});

it('a completed approved file write feeds the same Problems reader without blocking the write',async()=>{
 const f=await fixture(),path=join(f.root,'a.ts'),before='const alpha = 1;\n',after='const alpha = missing;\n';
 await writeFile(path,after);
 adapter.diagnostics=[{range:{start:{line:0,character:6},end:{line:0,character:11}},severity:1,message:'write error'}];
 const operation:Operation={id:randomUUID(),threadId:'thread-a',revision:1,kind:'file.replace',description:'replace',args:{path:'a.ts',content:after,expectedSha256:sha(before)},resourceIds:[],preconditions:{sha256:sha(before)},status:'succeeded',approved:true,createdAt:new Date().toISOString()};
 (f.service as unknown as {publishCompletedWrite(operation:Operation,evidence:{path:string;sha256:string;bytes:number}):void}).publishCompletedWrite(operation,{path,sha256:sha(after),bytes:Buffer.byteLength(after)});
 for(let i=0;i<40;i++){const rows=(await f.app.inject({method:'GET',url:'/api/projects/project-1/intelligence/problems?threadId=thread-a'})).json().problems;if(rows.length)break;await wait(25)}
 const rows=(await f.app.inject({method:'GET',url:'/api/projects/project-1/intelligence/problems?threadId=thread-a'})).json().problems;
 expect(rows).toHaveLength(1);
 expect(rows[0].operationId).toBe(operation.id);
 expect(rows[0].observation.afterDigest).toBe(sha(after));
 expect(rows[0].observation.editInvocationId).toBe(operation.id);
 expect(rows[0].existing.map((d:{message:string})=>d.message)).toEqual(['write error']);
});


it('contains malformed durable grant evidence during asynchronous preview preparation',async()=>{
 const f=await fixture(),before='const alpha = 1;\n',after='const alpha = 2;\n';
 const operation:Operation={id:randomUUID(),threadId:'thread-a',revision:1,kind:'file.replace',description:'replace',args:{resourceId:'grant-malformed',path:'a.ts',content:after,expectedSha256:sha(before)},resourceIds:['grant-malformed'],preconditions:{sha256:sha(before)},status:'prepared',approved:false,createdAt:new Date().toISOString()};
 f.service.store.internal('fixture.malformed-grant','thread-a',()=>{f.service.store.put('resource','grant-malformed','thread-a',{id:'grant-malformed',threadId:'thread-a',kind:'file',path:join(f.root,'a.ts'),writable:true,createdAt:new Date().toISOString()});return operation.id});
 (f.service as unknown as {publishPreparedOperation(operation:Operation):void}).publishPreparedOperation(operation);
 await wait(50);
 expect(f.service.store.db.prepare("SELECT id FROM entities WHERE kind='codeIntelligencePreviewOperation'").all()).toEqual([]);
});

it('a prepared guarded file replacement appears as an inert preview and settles only through its completed write',async()=>{
 const f=await fixture(),before='const alpha = 1;\n',after='const alpha = 2;\n',path=join(f.root,'a.ts');
 await writeFile(path,before);
 const grant=(await f.service.command({id:randomUUID(),type:'resource.grant',threadId:'thread-a',payload:{path:f.root,kind:'project',writable:true}})).result as {id:string};
 const operation:Operation={id:randomUUID(),threadId:'thread-a',revision:1,kind:'file.replace',description:'replace',args:{resourceId:grant.id,path:'a.ts',content:after,expectedSha256:sha(before)},resourceIds:[grant.id],preconditions:{sha256:sha(before)},status:'prepared',approved:false,createdAt:new Date().toISOString()};
 (f.service as unknown as {publishPreparedOperation(operation:Operation):void}).publishPreparedOperation(operation);
 for(let i=0;i<40;i++){const previews=(await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews;if(previews[0]?.state==='READY_UNAPPLIED')break;await wait(25)}
 let previews=(await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews;
 expect(previews).toHaveLength(1);
 expect(previews[0].state).toBe('READY_UNAPPLIED');
 expect(previews[0].finalArgumentsDigest).toMatch(/^[a-f0-9]{64}$/);
 (f.service as unknown as {publishCompletedWrite(operation:Operation,evidence:{path:string;sha256:string;bytes:number}):void}).publishCompletedWrite({...operation,status:'succeeded',approved:true},{path:join(f.root,'a.ts'),sha256:sha(after),bytes:Buffer.byteLength(after)});
 previews=(await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews;
 expect(previews[0].state).toBe('APPLIED');
});


it('a rebuilt preview cannot redirect approval through a retargeted in-grant symlink',async()=>{
 const f=await fixture(),before='const same = 1;\n',after='const same = 2;\n',path=join(f.root,'a.ts'),other=join(f.root,'other.ts');
 await writeFile(path,before);await writeFile(other,before);
 const grant=(await f.service.command({id:randomUUID(),type:'resource.grant',threadId:'thread-a',payload:{path:f.root,kind:'project',writable:true}})).result as {id:string};
 const operation:Operation={id:randomUUID(),threadId:'thread-a',revision:1,kind:'file.replace',description:'replace',args:{resourceId:grant.id,path:'a.ts',content:after,expectedSha256:sha(before)},resourceIds:[grant.id],preconditions:{sha256:sha(before)},status:'prepared',approved:false,createdAt:new Date().toISOString()};
 f.service.store.internal('fixture.operation','thread-a',()=>{f.service.store.put('operation',operation.id,'thread-a',operation);return operation.id});
 (f.service as unknown as {publishPreparedOperation(operation:Operation):void}).publishPreparedOperation(operation);
 let previewId='';
 for(let attempt=0;attempt<40;attempt++){
  const listed=(await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews;
  if(listed[0]?.state==='READY_UNAPPLIED'){previewId=listed[0].previewId;break}await wait(25);
 }
 expect(previewId).not.toBe('');
 await rm(path);await symlink(other,path);
 await f.app.inject({method:'POST',url:'/api/projects/project-1/previews',payload:{command:'discard',threadId:'thread-a',previewId}});
 await expect(f.service.command({id:randomUUID(),type:'operation.approve',threadId:'thread-a',payload:{operationId:operation.id,revision:1}}))
  .rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 expect(await readFile(other,'utf8')).toBe(before);
});

it('a reviewed rename prepares one ordinary operation approval and approval applies the exact plan',async()=>{
 const f=await fixture(),path=join(f.root,'a.ts'),before='const alpha = 1;\n';
 await writeFile(path,before);
 const workspaceIdentity=sha(f.identity.dev+':'+f.identity.ino);
 const plan={version:1 as const,planId:randomUUID(),workspaceIdentity,serverVersion:'integration-fake',
  sourceVersions:[{path,documentVersion:1,digest:sha(before)}],
  textEdits:[{path,edits:[{range:{start:{line:0,character:6},end:{line:0,character:11}},newText:'beta'}]}],
  expectedBeforeDigests:[{path,digest:sha(before)}],exactApprovalId:randomUUID()};
 const prepared=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',plan,command:'prepare'}});
 expect(prepared.statusCode).toBe(200);
 const operation=prepared.json() as Operation;
 expect(operation.kind).toBe('code-intelligence.rename.apply');
 expect(operation.approved).toBe(false);
 expect(await readFile(path,'utf8')).toBe(before);
 await f.service.command({id:randomUUID(),type:'operation.approve',threadId:'thread-a',payload:{operationId:operation.id,revision:operation.revision}});
 let current:Operation|null|undefined;
 // Execution latency is environment-dependent: under the coverage-instrumented
 // single-worker shard, module loading and event-loop starvation can stretch
 // real time well beyond the nominal poll interval, so wait on a generous
 // wall-clock deadline instead of a fixed iteration count.
 const settleDeadline=Date.now()+30000;
 for(;;){current=f.service.store.get<Operation>('operation',operation.id);if(current&&['succeeded','failed','unknown'].includes(current.status))break;if(Date.now()>=settleDeadline)break;await wait(25)}
 expect(current?.status,current?.error ?? '').toBe('succeeded');
 expect((current?.result as {state?:string}|undefined)?.state).toBe('APPLIED');
 expect(await readFile(path,'utf8')).toBe('const beta = 1;\n');
 f.env.HARNESS_FLAG_CODING_RENAME_V1='0';
 f.env.HARNESS_FLAG_CODING_INTELLIGENCE_V1='0';
 const inspected=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',planId:plan.planId,command:'inspect'}});
 expect(inspected.statusCode).toBe(200);
 expect(inspected.json().entries).toEqual([{path,disposition:'Applied'}]);
 const journalPath=join(f.dir,'store','code-intelligence','rename',plan.planId,'journal.json');
 const journal=JSON.parse(await readFile(journalPath,'utf8'));
 journal.resolved=false;journal.entries[0].disposition='Unchanged';
 await writeFile(journalPath,JSON.stringify(journal));
 const interrupted=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',planId:plan.planId,command:'inspect'}});
 expect(interrupted.statusCode).toBe(200);
 expect(interrupted.json().state).toBe('PARTIAL_RECOVERY_REQUIRED');
 expect(interrupted.json().entries[0].disposition).toBe('Conflict');
 expect(interrupted.json().entries[0].detail).toContain('did not record completion');
 journal.resolved=true;journal.entries[0].disposition='Restored';
 await writeFile(journalPath,JSON.stringify(journal));
 const restored=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',planId:plan.planId,command:'inspect'}});
 expect(restored.json().state).toBe('RECOVERED');
 journal.entries[0].disposition='Unchanged';
 await writeFile(journalPath,JSON.stringify(journal));
 await writeFile(path,'const externalEdit = 1;\n');
 const finalReceipt=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',planId:plan.planId,command:'inspect'}});
 expect(finalReceipt.json().state).toBe('APPLIED');
 expect(finalReceipt.json().entries).toEqual([{path,disposition:'Unchanged'}]);
 const originalBackup=journal.entries[0].backup;
 journal.planId=randomUUID();await writeFile(journalPath,JSON.stringify(journal));
 const invalidIdentity=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',planId:plan.planId,command:'inspect'}});
 expect(invalidIdentity.json().error.code).toBe('RENAME_JOURNAL_INVALID');
 journal.planId=plan.planId;journal.entries[0].backup=join(f.dir,'outside-backup');await writeFile(journalPath,JSON.stringify(journal));
 const invalidBackup=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',planId:plan.planId,command:'inspect'}});
 expect(invalidBackup.json().error.code).toBe('RENAME_JOURNAL_INVALID');
 journal.entries[0].backup=originalBackup;journal.entries[0].postimage=7;await writeFile(journalPath,JSON.stringify(journal));
 const invalidShape=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',planId:plan.planId,command:'inspect'}});
 expect(invalidShape.json().error.code).toBe('RENAME_JOURNAL_INVALID');
 await writeFile(journalPath,'{"planId":');
 const malformedJson=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',planId:plan.planId,command:'inspect'}});
 expect(malformedJson.json().error.code).toBe('RENAME_JOURNAL_INVALID');
 journal.entries[0].postimage=null;
 await writeFile(journalPath,JSON.stringify(journal)+' '.repeat(4*1024*1024));
 const oversized=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',planId:plan.planId,command:'inspect'}});
 expect(oversized.json().error.code).toBe('RENAME_JOURNAL_INVALID');
 await rm(journalPath);
 const outsideJournal=join(f.dir,'outside-journal.json');
 await writeFile(outsideJournal,JSON.stringify(journal));
 await symlink(outsideJournal,journalPath);
 const symlinked=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',planId:plan.planId,command:'inspect'}});
 expect(symlinked.json().error.code).toBe('RENAME_JOURNAL_INVALID');
 const controlled=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/rename',payload:{threadId:'thread-a',language:'typescript',path:'a.ts',position:{line:0,character:6},newName:'gamma',command:'plan'}});
 expect(controlled.statusCode).not.toBe(200);
});


it('navigation reads the host file revision and returns only granted-root locations',async()=>{
 const f=await fixture(),path=join(f.root,'a.ts'),outsideDir=await mkdtemp(join(tmpdir(),'m07-outside-')),outside=join(outsideDir,'outside.ts');
 dirs.push(outsideDir);await writeFile(path,'const alpha = 1;\n');await writeFile(outside,'const nope = 1;\n');
 adapter.locations=[
  {uri:pathToFileURL(path).href,range:{start:{line:0,character:6},end:{line:0,character:11}}},
  {uri:pathToFileURL(outside).href,range:{start:{line:0,character:6},end:{line:0,character:10}}},
 ];
 const response=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/navigate',payload:{threadId:'thread-a',language:'typescript',path:'a.ts',position:{line:0,character:7},kind:'definition'}});
 expect(response.statusCode).toBe(200);
 expect(response.json().locations).toHaveLength(1);
 expect(response.json().locations[0].path).toBe(path);
 expect(response.json().truncated).toBe(false);
});

it('declining a prepared replacement discards its inert preview slot',async()=>{
 const f=await fixture(),before='before\n',after='after\n';
 const operation:Operation={id:randomUUID(),threadId:'thread-a',revision:1,kind:'file.replace',description:'replace',args:{path:'a.ts',content:after,expectedSha256:sha(before)},resourceIds:[],preconditions:{sha256:sha(before)},status:'prepared',approved:false,createdAt:new Date().toISOString()};
 f.service.store.internal('fixture.operation','thread-a',()=>{f.service.store.put('operation',operation.id,'thread-a',operation);return operation.id});
 (f.service as unknown as {publishPreparedOperation(operation:Operation):void}).publishPreparedOperation(operation);
 for(let attempt=0;attempt<40;attempt++){
  const listed=await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'});
  if(listed.json().previews[0]?.state==='READY_UNAPPLIED')break;await wait(25);
 }
 expect((await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews).toHaveLength(1);
 await f.service.command({id:randomUUID(),type:'operation.reject',threadId:'thread-a',payload:{operationId:operation.id,revision:1}});
 expect((await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews).toHaveLength(0);
});

it('an approved completed replacement reaches Problems with the succeeded operation identity',async()=>{
 const f=await fixture(),path=join(f.root,'a.ts'),before='const alpha = 1;\n',after='const beta = 1;\n';
 await writeFile(path,before);
 const baseline=await f.app.inject({method:'POST',url:'/api/projects/project-1/intelligence/diagnostics',payload:{threadId:'thread-a',language:'typescript',path:'a.ts',text:before,beforeDigest:null,wait:'inline'}});
 expect(baseline.statusCode).toBe(200);
 adapter.diagnostics=[{range:{start:{line:0,character:6},end:{line:0,character:10}},severity:1,message:'new error'}];
 const grant=(await f.service.command({id:randomUUID(),type:'resource.grant',threadId:'thread-a',payload:{path,kind:'file',writable:true}})).result as {id:string};
 const operation:Operation={id:randomUUID(),threadId:'thread-a',revision:1,kind:'file.replace',description:'replace',args:{resourceId:grant.id,content:after,expectedSha256:sha(before)},resourceIds:[grant.id],preconditions:{sha256:sha(before)},status:'prepared',approved:false,createdAt:new Date().toISOString()};
 f.service.store.internal('fixture.operation','thread-a',()=>{f.service.store.put('operation',operation.id,'thread-a',operation);return operation.id});
 (f.service as unknown as {publishPreparedOperation(operation:Operation):void}).publishPreparedOperation(operation);
 for(let attempt=0;attempt<40;attempt++){
  const listed=await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'});
  if(listed.json().previews[0]?.state==='READY_UNAPPLIED')break;await wait(25);
 }
 expect((await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews[0]?.state).toBe('READY_UNAPPLIED');
 await writeFile(path,'const drift = 1;\n');
 await expect(f.service.command({id:randomUUID(),type:'operation.approve',threadId:'thread-a',payload:{operationId:operation.id,revision:1}}))
  .rejects.toMatchObject({code:'PRECONDITION_FAILED'});
 await writeFile(path,before);
 await f.service.command({id:randomUUID(),type:'operation.approve',threadId:'thread-a',payload:{operationId:operation.id,revision:1}});
 for(let attempt=0;attempt<120;attempt++){
  if(f.service.store.get<Operation>('operation',operation.id)?.status==='succeeded')break;await wait(25);
 }
 const terminal=f.service.store.get<Operation>('operation',operation.id);expect(terminal?.status,terminal?.error ?? '').toBe('succeeded');
 for(let attempt=0;attempt<120;attempt++){
  const problems=(await f.app.inject({method:'GET',url:'/api/projects/project-1/intelligence/problems?threadId=thread-a'})).json().problems;
  if(problems[0]?.operationId===operation.id)break;await wait(25);
 }
 const problems=(await f.app.inject({method:'GET',url:'/api/projects/project-1/intelligence/problems?threadId=thread-a'})).json().problems;
 expect(problems).toHaveLength(1);expect(problems[0].operationId).toBe(operation.id);expect(problems[0].introduced[0].message).toBe('new error');
});

it('a prepared anchored file_patch_prepare operation builds an exact preview, approves, writes, and settles APPLIED',async()=>{
 const f=await fixture(),path=join(f.root,'patch.ts'),before='const alpha = 1;\nconst keep = 2;\n',after='const beta = 1;\nconst keep = 2;\n';
 await writeFile(path,before);
 const grant=(await f.service.command({id:randomUUID(),type:'resource.grant',threadId:'thread-a',payload:{path:f.root,kind:'project',writable:true}})).result as {id:string};
 const operation:Operation={
  id:randomUUID(),threadId:'thread-a',revision:1,kind:'file.replace',description:'patch patch.ts',
  args:{resourceId:grant.id,path:'patch.ts',edits:[{find:'const alpha = 1;',replace:'const beta = 1;'}],expectedSha256:sha(before)},
  resourceIds:[grant.id],preconditions:{sha256:sha(before),outputSha256:sha(after)},status:'prepared',approved:false,createdAt:new Date().toISOString(),
 };
 f.service.store.internal('fixture.patch-op','thread-a',()=>{f.service.store.put('operation',operation.id,'thread-a',operation);return operation.id});
 (f.service as unknown as {publishPreparedOperation(operation:Operation):void}).publishPreparedOperation(operation);
 for(let attempt=0;attempt<40;attempt++){
  const listed=(await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews;
  if(listed[0]?.state==='READY_UNAPPLIED')break;await wait(25);
 }
 let previews=(await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews;
 expect(previews).toHaveLength(1);
 expect(previews[0].state).toBe('READY_UNAPPLIED');
 expect(previews[0].targetFiles[0].beforeDigest).toBe(sha(before));
 expect(previews[0].targetFiles[0].proposedDigest).toBe(sha(after));
 await f.service.command({id:randomUUID(),type:'operation.approve',threadId:'thread-a',payload:{operationId:operation.id,revision:1}});
 for(let attempt=0;attempt<120;attempt++){
  if(f.service.store.get<Operation>('operation',operation.id)?.status==='succeeded')break;await wait(25);
 }
 const terminal=f.service.store.get<Operation>('operation',operation.id);
 expect(terminal?.status,terminal?.error ?? '').toBe('succeeded');
 expect(await readFile(path,'utf8')).toBe(after);
 for(let attempt=0;attempt<40;attempt++){
  previews=(await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews;
  if(previews[0]?.state==='APPLIED')break;await wait(25);
 }
 expect(previews[0]?.state).toBe('APPLIED');
});

it('rejects ambiguous anchor edits and pre-drifted targets before sealing or approving a write',async()=>{
 const f=await fixture(),path=join(f.root,'ambig.ts'),before='dup\ndup\n';
 await writeFile(path,before);
 const grant=(await f.service.command({id:randomUUID(),type:'resource.grant',threadId:'thread-a',payload:{path:f.root,kind:'project',writable:true}})).result as {id:string};
 const ambiguous:Operation={
  id:randomUUID(),threadId:'thread-a',revision:1,kind:'file.replace',description:'ambiguous patch',
  args:{resourceId:grant.id,path:'ambig.ts',edits:[{find:'dup',replace:'once'}],expectedSha256:sha(before)},
  resourceIds:[grant.id],preconditions:{sha256:sha(before)},status:'prepared',approved:false,createdAt:new Date().toISOString(),
 };
 f.service.store.internal('fixture.ambig-op','thread-a',()=>{f.service.store.put('operation',ambiguous.id,'thread-a',ambiguous);return ambiguous.id});
 (f.service as unknown as {publishPreparedOperation(operation:Operation):void}).publishPreparedOperation(ambiguous);
 await wait(50);
 expect((await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews).toHaveLength(0);
 await expect(f.service.command({id:randomUUID(),type:'operation.approve',threadId:'thread-a',payload:{operationId:ambiguous.id,revision:1}}))
  .rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 expect(await readFile(path,'utf8')).toBe(before);

 const drifted:Operation={
  id:randomUUID(),threadId:'thread-a',revision:1,kind:'file.replace',description:'stale replace',
  args:{resourceId:grant.id,path:'ambig.ts',content:'fresh\n',expectedSha256:sha('different-baseline\n')},
  resourceIds:[grant.id],preconditions:{sha256:sha('different-baseline\n')},status:'prepared',approved:false,createdAt:new Date().toISOString(),
 };
 f.service.store.internal('fixture.drifted-op','thread-a',()=>{f.service.store.put('operation',drifted.id,'thread-a',drifted);return drifted.id});
 (f.service as unknown as {publishPreparedOperation(operation:Operation):void}).publishPreparedOperation(drifted);
 await wait(50);
 expect((await f.app.inject({method:'GET',url:'/api/projects/project-1/previews?threadId=thread-a'})).json().previews).toHaveLength(0);
 await expect(f.service.command({id:randomUUID(),type:'operation.approve',threadId:'thread-a',payload:{operationId:drifted.id,revision:1}}))
  .rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 expect(await readFile(path,'utf8')).toBe(before);
});
