import {deferred} from './fixtures/deferred.ts';
import {fakeSecretCodec} from './fixtures/secret-codec.ts';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {syncBuiltinESMExports} from 'node:module';
import {inspect} from 'node:util';
import {lstat,mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {HarnessError} from '../packages/contracts/index.ts';
import {githubAuthCancelResponseSchema,githubAuthPollResponseSchema,githubDeviceFlowResponseSchema} from '../packages/contracts/github-auth.ts';
import {GitHubAuth} from '../packages/workspace/github-auth.ts';
import {GitHubTools} from '../packages/workspace/github.ts';
import {Store} from '../packages/storage/store.ts';
import {runProcess} from '../packages/capabilities/process.ts';
import {ProjectTools} from '../packages/workspace/tools.ts';
import type {TerminalHost} from '../packages/workspace/terminal.ts';
import {gitProjectFixture} from './fixtures/git-project.ts';
import {mkdtempSync,rmSync} from 'node:fs';
import {SecretScanHost} from '../packages/workspace/secret-scan-host.ts';
import {__setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
const cleanup:(()=>Promise<void>)[]=[];afterEach(async()=>{__setCapabilityFlagForTests('workspace.secretScanV1',undefined);vi.restoreAllMocks();syncBuiltinESMExports();for(const close of cleanup.splice(0).reverse())await close();});
vi.mock('../packages/capabilities/process.ts',async original=>{
 const actual=await original<typeof import('../packages/capabilities/process.ts')>();
 return {...actual,runProcess:vi.fn(actual.runProcess)};
});
const codec=fakeSecretCodec();
it.each(['success','unavailable'] as const)('reads legacy GitHub credentials and migrates when storage is %s',async(mode)=>{
 const{root}=await authFixture(),path=join(root,'github','credentials.json');await mkdir(dirname(path));const prior=JSON.stringify({version:1,token:'legacy-profile-token',login:'fixture-user'});await writeFile(path,prior);
 const secrets=mode==='success'?codec:{...codec,protect:async()=>{throw Error('Unavailable');}};
 expect(await new GitHubAuth(root,fetch,secrets).token()).toBe('legacy-profile-token');const bytes=await readFile(path,'utf8');if(mode==='success'){expect(JSON.parse(bytes).version).toBe(2);expect(bytes).not.toContain('legacy-profile-token');expect(await new GitHubAuth(root,fetch,secrets).token()).toBe('legacy-profile-token');}else expect(bytes).toBe(prior);
 expect((await readdir(dirname(path))).filter(name=>name.endsWith('.tmp'))).toEqual([]);
});
it('rejects oversized GitHub credential storage before materializing it',async()=>{
 const{root}=await authFixture(),path=join(root,'github','credentials.json');await mkdir(dirname(path));await writeFile(path,' '.repeat(8193));
 await expect(new GitHubAuth(root,fetch,codec).token()).rejects.toThrow();
});

it.each(['tampered','empty'] as const)('rejects %s GitHub ciphertext',async(protectedValue)=>{
 const{root}=await authFixture(),path=join(root,'github','credentials.json');await mkdir(dirname(path));await writeFile(path,JSON.stringify({version:2,protected:protectedValue==='empty'?'':protectedValue}));await expect(new GitHubAuth(root,fetch,codec).token()).rejects.toThrow();
});
it.each(['clear','sign-in'] as const)('does not undo %s while a legacy GitHub migration temp write is in flight',async(action)=>{
 const{root,auth,advance}=await authFixture(),path=join(root,'github','credentials.json');await mkdir(dirname(path));await writeFile(path,JSON.stringify({version:1,token:'legacy-profile-token',login:'legacy-user'}));
 const entered=deferred<void>(),release=deferred<void>(),disk=(await import('node:fs/promises')).default,original=disk.writeFile;let gated=false;
 vi.spyOn(disk,'writeFile').mockImplementation(async(...args:Parameters<typeof writeFile>)=>{await original(...args);if(!gated&&String(args[0]).endsWith('.tmp')){gated=true;entered.resolve();await release.promise;}});syncBuiltinESMExports();
 const loading=new GitHubAuth(root,fetch,codec).token();await entered.promise;
 try{if(action==='clear')await rm(path);else{const flow=await auth.start();advance(1001);expect(await auth.poll(flow.id)).toEqual({status:'authenticated',login:'fixture-user'});}}finally{release.resolve();}
 expect(await loading).toBe('legacy-profile-token');
 if(action==='clear')await expect(readFile(path)).rejects.toMatchObject({code:'ENOENT'});else{expect(await auth.token()).toBe('new-profile-token');expect(await readFile(path,'utf8')).not.toContain('legacy-profile-token');}
 expect((await readdir(dirname(path))).filter(name=>name.endsWith('.tmp'))).toEqual([]);
});
it('keeps device authorization tokens private and requires a Gen V1 credential before CLI use',async()=>{
 const root=await mkdtemp(join(tmpdir(),'gen-gh-auth-'));cleanup.push(()=>rm(root,{recursive:true,force:true,maxRetries:5}));let now=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>now);
 const request=vi.fn(async(url:unknown)=>new Response(JSON.stringify(String(url).endsWith('/device/code')?{device_code:'private-device-code',user_code:'ABCD-EFGH',verification_uri:'https://github.com/login/device',expires_in:900,interval:5}:String(url).endsWith('/access_token')?{access_token:'private-profile-token'}:{login:'fixture-user'}),{status:200,headers:{'Content-Type':'application/json'}}));
 const auth=new GitHubAuth(root,request as typeof fetch,codec);await expect(auth.token()).rejects.toThrow(/Sign in/);
 const flow=await auth.start();expect(JSON.stringify(flow)).not.toContain('private-device-code');expect(await auth.poll(flow.id)).toEqual({status:'pending'});expect(request).toHaveBeenCalledTimes(1);
 now+=5001;const result=await auth.poll(flow.id);expect(result).toEqual({status:'authenticated',login:'fixture-user'});expect(JSON.stringify(result)).not.toContain('private-profile-token');expect(await readFile(join(root,'github','credentials.json'),'utf8')).not.toContain('private-profile-token');expect(await new GitHubAuth(root,fetch,codec).token()).toBe('private-profile-token');
});
it('refuses to create a PR when the GitHub branch differs from the reviewed local commit',async()=>{
 const{github,run,status}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}));run.mockResolvedValueOnce(JSON.stringify({object:{sha:'b'.repeat(40)}}));
 await expect(github.create('project',undefined,{title:'Review',head:status.head,revision:status.revision,push:false})).rejects.toThrow(/GitHub branch/);expect(run.mock.calls[0]).toBeDefined();expect(run).toHaveBeenCalledTimes(1);
});
async function createdPullRequest(readCreated:()=>Promise<string>,access:{gitWrite?:boolean;mode?:'managed'|'legacy'}={gitWrite:true,mode:'managed'}){
 const root=await mkdtemp(join(tmpdir(),'gen-gh-pr-')),store=new Store(root);cleanup.push(async()=>{store.close();if(!root.startsWith(join(tmpdir(),'gen-gh-pr-')))throw Error('Unexpected PR fixture cleanup path');await rm(root,{recursive:true,force:true,maxRetries:5});});
 const status={head:'a'.repeat(40),branch:'gen/review',revision:'c'.repeat(64),files:[],...access},url='https://github.com/example/fixture/pull/12';
 const payloads:{path:string;bytes:Buffer}[]=[];
 const git=vi.fn(async(_path:string,_args:string[])=>'https://github.com/example/fixture.git'),gitStatus=vi.fn(async()=>status);
 const projects={store,binding:async()=>({path:root}),git,gitStatus} as unknown as ProjectTools;
 const github=new GitHubTools(projects,{} as TerminalHost),run=vi.fn(async(_path:string,args:string[])=>{
  await mkdir(join(root,'github','config'),{recursive:true});
  for(const flag of ['--body-file','--input'])if(args.includes(flag)){const path=args[args.indexOf(flag)+1];payloads.push({path,bytes:await readFile(path)});}
  if(args[0]==='api'&&args.includes('POST'))return JSON.stringify({id:77});
  if(args[0]==='api')return JSON.stringify({object:{sha:status.head}});
  if(args[0]==='pr'&&args[1]==='create')return url+'\n';
  if(args[0]==='pr'&&args[1]==='view'&&args[args.indexOf('--json')+1]==='headRefOid')return readCreated();
  if(args[0]==='pr'&&args[1]==='view')return JSON.stringify({number:12,title:'Review',url,state:'OPEN',headRefOid:status.head,headRefName:status.branch,isDraft:false,baseRefOid:'0'.repeat(40),files:[],reviews:[],statusCheckRollup:[]});
  throw Error('Unexpected GitHub command');
 });(github as unknown as {run:typeof run}).run=run;
 return{github,run,git,gitStatus,status,url,root,payloads,input:{title:'Review',head:status.head,revision:status.revision,push:false}};
}
it('returns a created PR only after its actual head matches the reviewed commit',async()=>{
 const {github,run,status,url,input}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}));
 await expect(github.create('project','thread',input)).resolves.toEqual({url,head:status.head,revision:status.revision,repo:'example/fixture'});
 expect(run.mock.calls.at(-1)?.[1]).toEqual(['pr','view',url,'--repo','example/fixture','--json','headRefOid']);
 expect(run.mock.calls.filter(([,args])=>args[0]==='pr'&&args[1]==='create')).toHaveLength(1);
});
it('retains the created PR URL when its actual head differs from the reviewed commit',async()=>{
 const {github,run,status,url,input}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'b'.repeat(40)}));
 await expect(github.create('project','thread',input)).rejects.toMatchObject({code:'REVISION_CHANGED',message:expect.stringContaining(url),details:{url,head:status.head,revision:status.revision,repo:'example/fixture'}});
 expect(run.mock.calls.filter(([,args])=>args[0]==='pr'&&args[1]==='create')).toHaveLength(1);
});
it.each([
 ['failed read',async():Promise<string>=>{throw Error('CLI unavailable');}],
 ['malformed JSON',async():Promise<string>=>'{'],
 ['missing head',async():Promise<string>=>JSON.stringify({})],
] as const)('retains the already-created PR URL after %s without creating it again',async(_name,readCreated)=>{
 const {github,run,status,url,input}=await createdPullRequest(readCreated);
 await expect(github.create('project','thread',input)).rejects.toMatchObject({code:'PR_VERIFICATION_FAILED',message:expect.stringContaining(url),details:{url,head:status.head,revision:status.revision,repo:'example/fixture'}});
 expect(run.mock.calls.filter(([,args])=>args[0]==='pr'&&args[1]==='create')).toHaveLength(1);
});
it.each(['short','1234567'])('denies an untrackable %s token before credential-bearing push',async token=>{
 const {github,run,git,input}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}));
 vi.spyOn(github.auth,'token').mockResolvedValue(token);
 await expect(github.create('project','thread',{...input,push:true})).rejects.toMatchObject({code:'GITHUB_CLI_TOKEN_REDACTION_UNSUPPORTED'});
 expect(git.mock.calls.some(([,args])=>args.includes('push'))).toBe(false);
 expect(run).not.toHaveBeenCalled();
});
it('redacts supported-token variants from a failed credential-bearing push',async()=>{
 const {github,git,input}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}));
 const token='ghp_fixture/only+synthetic=20261117';
 vi.spyOn(github.auth,'token').mockResolvedValue(token);
 const encoded=encodeURIComponent(token),base64=Buffer.from(token,'utf8').toString('base64');
 git.mockImplementation(async(_path,args)=>{
  if(args.includes('push'))throw new HarnessError('GIT_ERROR','Git operation did not complete.',{status:'failed',exitCode:1,stdout:'stdout '+token,stderr:'stderr '+encoded+'\n'+base64+'\n'+token.slice(0,10)+String.fromCharCode(27)+'[31m'+token.slice(10)});
  return 'https://github.com/example/fixture.git';
 });
 let failure:unknown;
 try{await github.create('project','thread',{...input,push:true});}catch(error){failure=error;}
 if(!(failure instanceof Error))throw Error('Expected push failure');
 const fields=Object.fromEntries(Object.getOwnPropertyNames(failure).map(key=>[key,(failure as unknown as Record<string,unknown>)[key]]));
 const outward=JSON.stringify(fields);
 expect(outward).not.toContain(token);expect(outward).not.toContain(encoded);expect(outward).not.toContain(base64);
 expect(outward).toContain('[REDACTED]');expect(inspect(failure)).not.toContain(token);expect(inspect(failure)).toContain('[REDACTED]');
 expect(failure).toMatchObject({code:'GIT_ERROR'});
});

it('redacts a synthetic token echoed through the real managed-Git/nativeGit boundary',async()=>{
 const executable=process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git';
 const {store,tools,projectId}=await gitProjectFixture('gen-gh-real-push-',{files:{'one.txt':'base\n'},commitMessage:'base',remote:true,connectId:'connect',gitExecutable:executable,quiet:true});
 const now=new Date().toISOString(),thread={id:'thread',title:'Thread',projectId,projectName:'Fixture',createdAt:now,updatedAt:now,status:'ready' as const,epoch:0,runId:null,modelId:null,sessionPath:null,kind:'main' as const};
 store.internal('fixture',null,()=>store.put('thread',thread.id,thread.id,thread));
 await tools.prepareWorkspace(thread);
 const status=await tools.gitStatus(projectId,thread.id);
 const github=new GitHubTools(tools,{} as TerminalHost,process.execPath),token='ghp_fixture/only+synthetic=20261117';
 vi.spyOn(github.auth,'token').mockResolvedValue(token);
 const encoded=encodeURIComponent(token),base64=Buffer.from(token,'utf8').toString('base64');
 for(const child of [
  {name:'failed',code:'GIT_ERROR',result:{status:'failed' as const,exitCode:1,signal:null,cancelled:false,timedOut:false}},
  {name:'cancelled',code:'CANCELLED',result:{status:'cancelled' as const,exitCode:null,signal:'SIGTERM',cancelled:true,timedOut:false}},
  {name:'timed out',code:'GIT_ERROR',result:{status:'failed' as const,exitCode:null,signal:'SIGKILL',cancelled:false,timedOut:true}},
 ]){
  let failure:unknown;
  try{
   await github.create(projectId,thread.id,{title:'Review',head:status.head,revision:status.revision,push:true},()=>vi.mocked(runProcess).mockImplementationOnce(async(_command,args,_cwd,_signal,_progress,_timeout,environment)=>{
    expect(environment?.GH_TOKEN).toBe(token);expect(args).toContain('push');expect(args.join(' ')).toContain('credential.https://github.com.helper=');
    return {...child.result,stdout:'stdout '+token,stderr:'stderr '+encoded+'\n'+base64+'\n'+token.slice(0,10)+String.fromCharCode(27)+'[31m'+token.slice(10),truncated:false,pid:1234};
   }));
  }catch(error){failure=error;}
  if(!(failure instanceof Error))throw Error('Expected the synthetic credential-bearing push to fail');
  const fields=Object.fromEntries(Object.getOwnPropertyNames(failure).map(key=>[key,(failure as unknown as Record<string,unknown>)[key]])),outward=JSON.stringify(fields);
  expect(outward).not.toContain(token);expect(outward).not.toContain(encoded);expect(outward).not.toContain(base64);
  expect(outward).toContain('[REDACTED]');expect(inspect(failure)).not.toContain(token);expect(inspect(failure)).toContain('[REDACTED]');
  expect(failure).toMatchObject({code:child.code});
 }
 // Windows native-guard custody and real managed-Git fixture setup can exceed one minute under full-suite load; keep other platforms strict.
},process.platform==='win32'?180000:60000);

it.each([
 ['legacy read-only',{gitWrite:false,mode:'legacy'}],
 ['managed read-only',{gitWrite:false,mode:'managed'}],
 ['missing capability',{}],
] as const)('refuses draft creation and push without writable authority: %s',async(_name,access)=>{
 const {github,run,git,input}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}),access);
 const token=vi.spyOn(github.auth,'token').mockResolvedValue('unused-fixture-token');
 await expect(github.create('project','thread',{...input,push:true})).rejects.toMatchObject({code:'PROJECT_READ_ONLY'});
 expect(token).not.toHaveBeenCalled();expect(run).not.toHaveBeenCalled();expect(git.mock.calls.some(([,args])=>args.includes('push'))).toBe(false);
});
it.each([
 ['legacy read-only',{gitWrite:false,mode:'legacy'}],
 ['managed read-only',{gitWrite:false,mode:'managed'}],
 ['missing capability',{}],
] as const)('refuses review writes without writable authority: %s',async(_name,access)=>{
 const {github,run,status}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}),access);
 expect((await github.details('project','thread',12)).canReview).toBe(false);
 await expect(github.review('project','thread',{number:12,event:'APPROVE',head:status.head,revision:status.revision})).rejects.toMatchObject({code:'PROJECT_READ_ONLY'});
 expect(run.mock.calls.some(([,args])=>args.includes('POST'))).toBe(false);
});
it('rechecks writable authority after remote validation before draft creation',async()=>{
 const {github,run,status,gitStatus,input}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}));
 gitStatus.mockResolvedValueOnce(status).mockResolvedValueOnce({...status,gitWrite:false});
 await expect(github.create('project','thread',input)).rejects.toMatchObject({code:'PROJECT_READ_ONLY'});
 expect(run.mock.calls.some(([,args])=>args[0]==='pr'&&args[1]==='create')).toBe(false);
});
it.each(['capability','revision'] as const)('rechecks %s after PR details before review submission',async(change)=>{
 const {github,run,status,gitStatus}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}));
 gitStatus.mockResolvedValueOnce(status).mockResolvedValueOnce({...status,...(change==='capability'?{gitWrite:false}:{revision:'d'.repeat(64)})});
 await expect(github.review('project','thread',{number:12,event:'APPROVE',head:status.head,revision:status.revision})).rejects.toMatchObject({code:change==='capability'?'PROJECT_READ_ONLY':'REVISION_CHANGED'});
 expect(run.mock.calls.some(([,args])=>args.includes('POST'))).toBe(false);
});
it('submits a writable exact-head review against its reviewed commit',async()=>{
 const {github,run,status,payloads}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}));
 expect((await github.details('project','thread',12)).canReview).toBe(true);
 await github.review('project','thread',{number:12,event:'COMMENT',body:'Reviewed fixture',head:status.head,revision:status.revision});
 const args=run.mock.calls.at(-1)?.[1];expect(args?.slice(0,5)).toEqual(['api','--method','POST','repos/example/fixture/pulls/12/reviews','--input']);
 expect(JSON.parse(payloads[0]?.bytes.toString('utf8')??'{}')).toEqual({commit_id:status.head,event:'COMMENT',body:'Reviewed fixture'});
});
const longBody='é🚢\nActual line\\nLiteral\\backslash\r\n'.repeat(1500);
it('writes long Unicode PR text exactly to a private file before push and removes it after success',async()=>{
 const{github,run,git,root,input,payloads}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}));
 expect(longBody.length).toBeGreaterThan(32768);expect(longBody.length).toBeLessThanOrEqual(64000);
 vi.spyOn(github.auth,'token').mockResolvedValue('unused-fixture-token');let readyBeforePush=false;
 git.mockImplementation(async(_path,args)=>{if(args.includes('push')){const parent=join(root,'github','requests'),directories=await readdir(parent);expect(directories).toHaveLength(1);const bytes=await readFile(join(parent,directories[0],'input'));readyBeforePush=bytes.equals(Buffer.from(longBody,'utf8'));}return'https://github.com/example/fixture.git';});
 await expect(github.create('project','thread',{...input,body:longBody,push:true})).resolves.toMatchObject({url:'https://github.com/example/fixture/pull/12'});
 const args=run.mock.calls.find(([,args])=>args[0]==='pr'&&args[1]==='create')?.[1];expect(args).toContain('--body-file');expect(args).not.toContain('--body');expect(args?.join(' ').length).toBeLessThan(4096);expect(readyBeforePush).toBe(true);expect(payloads[0].bytes.equals(Buffer.from(longBody,'utf8'))).toBe(true);
 expect(payloads[0].path.startsWith(join(root,'github','requests')+'\\')).toBe(true);await expect(lstat(payloads[0].path)).rejects.toMatchObject({code:'ENOENT'});await expect(lstat(dirname(payloads[0].path))).rejects.toMatchObject({code:'ENOENT'});
});
it('uses file-backed review JSON without changing newlines, Unicode or literal backslashes',async()=>{
 const{github,run,status,payloads}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}));
 await github.review('project','thread',{number:12,event:'REQUEST_CHANGES',body:longBody,head:status.head,revision:status.revision});
 const args=run.mock.calls.at(-1)?.[1];expect(args).toContain('--input');expect(args).not.toContain('-f');expect(args?.join(' ').length).toBeLessThan(4096);const value=JSON.parse(payloads[0]?.bytes.toString('utf8')??'{}');expect(value.body===longBody).toBe(true);expect(value.commit_id).toBe(status.head);expect(value.event).toBe('REQUEST_CHANGES');
 await expect(lstat(payloads[0].path)).rejects.toMatchObject({code:'ENOENT'});await expect(lstat(dirname(payloads[0].path))).rejects.toMatchObject({code:'ENOENT'});
});
it.each(['capability','head','revision'] as const)('rejects changed %s while preparing a private review input',async(change)=>{
 const{github,run,status}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}));
 const owner=github as unknown as {withInput(text:string,target:unknown,action:(path:string)=>Promise<unknown>):Promise<unknown>},prepare=owner.withInput.bind(owner);
 vi.spyOn(owner,'withInput').mockImplementation((text,target,action)=>prepare(text,target,async path=>{
  if(change==='capability')status.gitWrite=false;else if(change==='head')status.head='b'.repeat(40);else status.revision='d'.repeat(64);
  return action(path);
 }));
 await expect(github.review('project','thread',{number:12,event:'COMMENT',body:'Exact reviewed input',head:status.head,revision:status.revision})).rejects.toMatchObject({code:change==='capability'?'PROJECT_READ_ONLY':'REVISION_CHANGED'});
 expect(run.mock.calls.some(([,args])=>args.includes('POST'))).toBe(false);
});
it.each(['create','review'] as const)('cleans private %s input while preserving a remote failure',async(kind)=>{
 const{github,run,status,input,payloads}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)})),original=run.getMockImplementation()!,failure=Error('Synthetic remote failure');
 run.mockImplementation(async(path,args)=>{const result=await original(path,args);if(args.includes('--body-file')||args.includes('--input'))throw failure;return result;});
 await expect(kind==='create'?github.create('project','thread',{...input,body:longBody}):github.review('project','thread',{number:12,event:'COMMENT',head:status.head,revision:status.revision,body:longBody})).rejects.toBe(failure);
 expect(payloads).toHaveLength(1);await expect(lstat(payloads[0].path)).rejects.toMatchObject({code:'ENOENT'});await expect(lstat(dirname(payloads[0].path))).rejects.toMatchObject({code:'ENOENT'});
});
it('fails private input allocation before acquiring push credentials or mutating the remote',async()=>{
 const{github,run,git,root,input}=await createdPullRequest(async()=>JSON.stringify({headRefOid:'a'.repeat(40)}));await writeFile(join(root,'github'),'Existing ordinary file');const token=vi.spyOn(github.auth,'token').mockResolvedValue('unused-fixture-token');
 await expect(github.create('project','thread',{...input,body:longBody,push:true})).rejects.toBeDefined();expect(token).not.toHaveBeenCalled();expect(run).not.toHaveBeenCalled();expect(git.mock.calls.some(([,args])=>args.includes('push'))).toBe(false);
});
it.each(['success','verification failure'] as const)('retains publication state after %s even when exact directory cleanup is refused',async(outcome)=>{
 const{github,run,input,payloads,url}=await createdPullRequest(async()=>JSON.stringify({headRefOid:(outcome==='success'?'a':'b').repeat(40)})),original=run.getMockImplementation()!;const warn=vi.spyOn(process.stderr,'write').mockImplementation(()=>true);
 run.mockImplementation(async(path,args)=>{const result=await original(path,args);if(args.includes('--body-file'))await writeFile(join(dirname(payloads[0].path),'unowned.txt'),'Keep this unexpected file');return result;});
 if(outcome==='success')await expect(github.create('project','thread',{...input,body:longBody})).resolves.toEqual({url,head:input.head,revision:input.revision,repo:'example/fixture'});else await expect(github.create('project','thread',{...input,body:longBody})).rejects.toMatchObject({code:'REVISION_CHANGED',details:{url},message:expect.stringContaining(url)});
 expect(warn).toHaveBeenCalled();expect(await readFile(join(dirname(payloads[0].path),'unowned.txt'),'utf8')).toBe('Keep this unexpected file');await expect(lstat(payloads[0].path)).rejects.toMatchObject({code:'ENOENT'});
});

async function authFixture(){
 const root=await mkdtemp(join(tmpdir(),'gen-gh-auth-'));cleanup.push(()=>rm(root,{recursive:true,force:true,maxRetries:5}));let now=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>now);
 const request=vi.fn(async(url:unknown)=>new Response(JSON.stringify(String(url).endsWith('/device/code')?{device_code:'private-code',user_code:'ABCD-EFGH',verification_uri:'https://github.com/login/device',expires_in:60,interval:1}:String(url).endsWith('/access_token')?{access_token:'new-profile-token'}:{login:'fixture-user'}),{status:200}));
 const auth=new GitHubAuth(root,request as typeof fetch,codec);return{root,auth,request,advance:(ms:number)=>{now+=ms;}};
}
it.each(['cancel','replace','expire'] as const)('fences %s while a token request is in flight',async(change)=>{
 const{root,auth,request,advance}=await authFixture(),flow=await auth.start();expect(githubDeviceFlowResponseSchema.safeParse(flow).success).toBe(true);const pending=deferred<Response>();advance(1001);request.mockImplementationOnce(()=>pending.promise);const poll=auth.poll(flow.id),rejected=expect(poll).rejects.toMatchObject({code:'GITHUB_AUTH_EXPIRED'});
 if(change==='cancel')await auth.cancel(flow.id);else if(change==='replace')await auth.start();else advance(60000);
 pending.resolve(new Response(JSON.stringify({access_token:'stale-profile-token'})));await rejected;await expect(lstat(join(root,'github','credentials.json'))).rejects.toMatchObject({code:'ENOENT'});
});
it('orders starts by invocation and refuses a delayed superseded start',async()=>{
 const{auth,request}=await authFixture(),pending=deferred<Response>();request.mockImplementationOnce(()=>pending.promise);const first=auth.start(),rejected=expect(first).rejects.toMatchObject({code:'GITHUB_AUTH_EXPIRED'}),second=await auth.start();
 pending.resolve(new Response(JSON.stringify({device_code:'old-code',user_code:'OLD-CODE',verification_uri:'https://github.com/login/device',expires_in:60,interval:1})));await rejected;expect(await auth.poll(second.id)).toEqual({status:'pending'});
});
it.each(['cancel','replace','expire'] as const)('fences %s during private credential writing before rename and preserves the prior token',async(change)=>{
 const{auth,root,advance}=await authFixture();await mkdir(join(root,'github'));const prior=JSON.stringify({version:1,token:'prior-profile-token',login:'prior-user'});await writeFile(join(root,'github','credentials.json'),prior);
 const flow=await auth.start();advance(1001);const entered=deferred<void>(),release=deferred<void>();const disk=(await import('node:fs/promises')).default,original=disk.writeFile;
 vi.spyOn(disk,'writeFile').mockImplementation(async(...args:Parameters<typeof writeFile>)=>{await original(...args);if(String(args[0]).endsWith('.tmp')){entered.resolve();await release.promise;}});syncBuiltinESMExports();
 const poll=auth.poll(flow.id),rejected=expect(poll).rejects.toMatchObject({code:'GITHUB_AUTH_EXPIRED'});await entered.promise;
 if(change==='cancel')await auth.cancel(flow.id);else if(change==='replace')await auth.start();else advance(60000);release.resolve();await rejected;
 expect(await readFile(join(root,'github','credentials.json'),'utf8')).toBe(prior);expect((await readdir(join(root,'github'))).filter(name=>name.endsWith('.tmp'))).toEqual([]);
});
it('serializes polling per flow and treats cancellation of an older flow as harmless',async()=>{
 const{auth,request,advance}=await authFixture(),old=await auth.start(),flow=await auth.start();const cancelled=auth.cancel(old.id);expect(githubAuthCancelResponseSchema.safeParse(cancelled).success).toBe(true);expect(cancelled).toEqual({status:'cancelled'});const pending=deferred<Response>();advance(1001);request.mockImplementationOnce(()=>pending.promise);const first=auth.poll(flow.id);advance(1001);expect(await auth.poll(flow.id)).toEqual({status:'pending'});expect(request).toHaveBeenCalledTimes(3);
 pending.resolve(new Response(JSON.stringify({access_token:'current-profile-token'})));const authenticated=await first;expect(githubAuthPollResponseSchema.safeParse(authenticated).success).toBe(true);expect(authenticated).toEqual({status:'authenticated',login:'fixture-user'});
});

it('reports denial without mislabelling it as a cancelled sign-in',async()=>{
 const{auth,request,advance}=await authFixture(),flow=await auth.start();advance(1001);request.mockImplementationOnce(async()=>new Response(JSON.stringify({error:'access_denied'})));await expect(auth.poll(flow.id)).rejects.toMatchObject({code:'GITHUB_AUTH_FAILED',message:expect.stringContaining('denied')});
});

it('reports a completed sign-in when credential commit wins the cancellation race',async()=>{
 const{auth,advance}=await authFixture(),flow=await auth.start();advance(1001);const authenticated=await auth.poll(flow.id);expect(githubAuthPollResponseSchema.safeParse(authenticated).success).toBe(true);expect(authenticated).toEqual({status:'authenticated',login:'fixture-user'});const cancelled=auth.cancel(flow.id);expect(githubAuthCancelResponseSchema.safeParse(cancelled).success).toBe(true);expect(cancelled).toEqual({status:'authenticated',login:'fixture-user'});expect(await auth.token()).toBe('new-profile-token');
});


// Secret-scan push-path end-to-end wiring (canonical #1331 T05 matrix). These tests
// drive the platform file-access broker through the real create() flow, so they live
// in this Windows-harness suite (Linux-excluded) rather than the platform-independent
// host suite. Runtime-generated fixture values only — no realistic token literal.
const SCAN_POOL='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const scanGen=(n:number,off=0)=>Array.from({length:n},(_,i)=>SCAN_POOL[(i*37+off)%SCAN_POOL.length]).join('');
const SCAN_TOKEN='gh'+'p_'+scanGen(36);
function scanDiffWithToken(path='src/config.ts'):string{
 return `diff --git a/${path} b/${path}
index 1111111..2222222 100644
--- a/${path}
+++ b/${path}
@@ -0,0 +1,1 @@
+token = "${SCAN_TOKEN}"
`;
}

describe('push-path end-to-end wiring (canonical T05 matrix)', () => {
  const SHA1 = 'a'.repeat(40), SHA2 = 'b'.repeat(40);
  function pushFixture(diffText: string, shas: string[] = [SHA1]) {
    const dir = mkdtempSync(join(tmpdir(), 'secret-scan-push-')), store = new Store(dir);
    cleanup.push(async () => { store.close(); rmSync(dir, { recursive: true, force: true }); });
    const status = { head: SHA2, branch: 'gen/review', revision: 'c'.repeat(64), files: [], gitWrite: true, mode: 'managed' };
    const url = 'https://github.com/example/fixture/pull/12';
    const gitCalls: string[][] = [];
    const git = vi.fn(async (_path: string, args: string[]) => {
      gitCalls.push(args);
      if (args[0] === 'rev-list') return shas.join('\n') + '\n';
      if (args[0] === 'log') return 'SECRETSUBJ999 fixture subject\n';
      if (args[0] === 'show') return diffText;
      if (args.includes('push')) return '';
      return 'https://github.com/example/fixture.git';
    });
    const projects = { store, binding: async () => ({ path: dir }), git, gitStatus: vi.fn(async () => status) } as unknown as ProjectTools;
    const github = new GitHubTools(projects, {} as TerminalHost);
    (github as unknown as { environment: () => Record<string, string> }).environment = () => ({});
    const run = vi.fn(async (_path: string, args: string[]) => {
      if (args[0] === 'api' && args.includes('POST')) return JSON.stringify({ id: 77 });
      if (args[0] === 'api') return JSON.stringify({ object: { sha: SHA2 } });
      if (args[0] === 'pr' && args[1] === 'create') return url + '\n';
      if (args[0] === 'pr' && args[1] === 'view' && args[args.indexOf('--json') + 1] === 'headRefOid') return JSON.stringify({ headRefOid: SHA2 });
      if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ number: 12, title: 'Review', url, state: 'OPEN', headRefOid: SHA2, headRefName: status.branch, isDraft: false, baseRefOid: '0'.repeat(40), files: [], reviews: [], statusCheckRollup: [] });
      throw Error('Unexpected GitHub command: ' + args.join(' '));
    });
    (github as unknown as { run: typeof run }).run = run;
    vi.spyOn(github.auth, 'token').mockResolvedValue('gho_' + scanGen(20, 5));
    return { github, git, gitCalls, store, input: { title: 'Review', head: SHA2, revision: 'c'.repeat(64), push: true } };
  }

  it('refuses a token-bearing outgoing commit before any git push and stores no raw secret', async () => {
    __setCapabilityFlagForTests('workspace.secretScanV1', true as never);
    const { github, gitCalls, store, input } = pushFixture(scanDiffWithToken());
    let failure: { code?: string; message?: string } = {};
    try { await github.create('project', 'thread', input); } catch (error) { failure = error as { code: string }; }
    expect(failure.code).toBe('SECRET_DETECTED');
    expect(gitCalls.some((args) => args.includes('push'))).toBe(false);
    const scans = store.all('workspaceSecretScan');
    expect(scans.length).toBe(1);
    expect(JSON.stringify(scans)).not.toContain(SCAN_TOKEN);
    expect(JSON.stringify(scans)).not.toContain(scanGen(36));
    expect(JSON.stringify(failure)).not.toContain(SCAN_TOKEN);
  });

  it('never persists or returns raw commit subjects from push scans (maintainer review finding)', async () => {
    __setCapabilityFlagForTests('workspace.secretScanV1', true as never);
    const { github, store, input } = pushFixture(scanDiffWithToken());
    let failure: { code?: string; details?: unknown } = {};
    try { await github.create('project', 'thread', input); } catch (error) { failure = error as { code: string }; }
    expect(failure.code).toBe('SECRET_DETECTED');
    // The fixture's git log output carries the synthetic marker; scan metadata
    // must not pick it up in the refusal payload or the persisted record.
    expect(JSON.stringify(failure)).not.toContain('SECRETSUBJ999');
    const scans = store.all('workspaceSecretScan');
    expect(scans.length).toBe(1);
    expect(JSON.stringify(scans)).not.toContain('SECRETSUBJ999');
    expect(JSON.stringify(scans)).not.toContain('subject');
  });

  it('approve then retry with the approval id pushes successfully (single round trip)', async () => {
    __setCapabilityFlagForTests('workspace.secretScanV1', true as never);
    const { github, gitCalls, store, input } = pushFixture(scanDiffWithToken());
    let scanId = '';
    try { await github.create('project', 'thread', input); } catch (error) { scanId = (error as { details: { scanId: string } }).details.scanId; }
    expect(scanId).toBeTruthy();
    const host = new SecretScanHost(store);
    const scan = host.readScan(scanId);
    expect(scan).toBeTruthy();
    const fingerprints = scan!.result.findings.map((finding: { fingerprint: string }) => finding.fingerprint);
    const approval = host.approve({ projectId: 'project', threadId: 'thread', scanId, fingerprints, acknowledgedHigh: true });
    const result = await github.create('project', 'thread', { ...input, secretApprovalId: approval.approvalId });
    expect(result.url).toContain('pull/12');
    expect(gitCalls.some((args) => args.includes('push'))).toBe(true);
  });

  it('blocks an incomplete push scan (commit cap) and the incomplete scan is approvable', async () => {
    __setCapabilityFlagForTests('workspace.secretScanV1', true as never);
    const manyShas = Array.from({ length: 201 }, (_, i) => (i + 1).toString(16).padStart(40, '0'));
    const cleanDiff = scanDiffWithToken().replace(SCAN_TOKEN, 'plain-string-value');
    const { github, store, input } = pushFixture(cleanDiff, manyShas);
    let scanId = '', code = '';
    try { await github.create('project', 'thread', input); } catch (error) { code = (error as { code: string }).code; scanId = (error as { details: { scanId: string } }).details.scanId; }
    expect(code).toBe('SECRET_DETECTED');
    const scan = new SecretScanHost(store).readScan(scanId);
    expect(scan!.result.incomplete).not.toBe(false);
    expect(scan!.result.findings).toEqual([]);
    const approval = new SecretScanHost(store).approve({ projectId: 'project', threadId: 'thread', scanId, fingerprints: [], acknowledgedHigh: false });
    const result = await github.create('project', 'thread', { ...input, secretApprovalId: approval.approvalId });
    expect(result.url).toContain('pull/12');
  });

  it('rejects secretApprovalId with CAPABILITY_DENIED when the capability flag is off', async () => {
    const { github, input } = pushFixture(scanDiffWithToken());
    let code = '';
    try { await github.create('project', 'thread', { ...input, secretApprovalId: 'scan-approval:whatever' }); } catch (error) { code = (error as { code: string }).code; }
    expect(code).toBe('CAPABILITY_DENIED');
  });

  it('leaves the push path untouched when the flag is off (baseline)', async () => {
    const { github, gitCalls, input } = pushFixture(scanDiffWithToken());
    const result = await github.create('project', 'thread', input);
    expect(result.url).toContain('pull/12');
    expect(gitCalls.some((args) => args.includes('push'))).toBe(true);
    expect(gitCalls.some((args) => args[0] === 'rev-list')).toBe(false);
  });
});
