import {afterEach,expect,it,vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import {HarnessError,type Thread} from '../packages/contracts/index.ts';
import {ProjectTools} from '../packages/workspace/tools.ts';
import {GitHubTools} from '../packages/workspace/github.ts';
import type {TerminalHost} from '../packages/workspace/terminal.ts';
import {WorkspaceActionOutcomes} from '../packages/workspace/action-outcomes.ts';
import type {WorkspaceActionEnvelope,WorkspaceActionOperation} from '../packages/contracts/workspace-action-outcomes.ts';

// Windows native-guard custody and real-git fixture setup can exceed one minute under full-suite load; keep other platforms strict.
const routeTestTimeoutMs = process.platform === 'win32' ? 180000 : 60000;
vi.setConfig({ testTimeout: routeTestTimeoutMs });

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{vi.restoreAllMocks();for(const close of cleanup.splice(0).reverse())await close();});
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'gen-action-outcome-')),path=join(root,'repo'),data=join(root,'data');await mkdir(path);
 const git=(...args:string[])=>execFileSync('git',['-C',path,...args],{windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('init');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');await writeFile(join(path,'one.txt'),'first\n');git('add','.');git('commit','-m','Initial');git('remote','add','origin','https://github.com/example/fixture.git');
 let store=new Store(data),projects=new ProjectTools(store,{git:process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git'});
 const connected=await projects.connect({id:randomUUID(),type:'workspace.project.connect',payload:{name:'Fixture',path}}),projectId=(connected.result as {projects:{id:string}[]}).projects[0]!.id;
 const thread={id:'main',title:'Main',projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'ready' as const,epoch:0,runId:null,modelId:null,sessionPath:null,kind:'main' as const};
 store.internal('fixture',null,()=>store.put('thread',thread.id,thread.id,thread));await projects.prepareWorkspace(thread);
 const binding=await projects.binding(projectId,thread.id);await mkdir(join(data,'github'),{recursive:true});await writeFile(join(data,'github','credentials.json'),JSON.stringify({version:1,token:'synthetic-profile-token',login:'fixture'}));
 let github=new GitHubTools(projects,{} as TerminalHost),outcomes=new WorkspaceActionOutcomes(projects,github);
 cleanup.push(async()=>{await projects.dispose();store.close();if(!root.startsWith(join(tmpdir(),'gen-action-outcome-')))throw Error('Unexpected fixture path');await rm(root,{recursive:true,force:true,maxRetries:5});});
 return{root,path,data,projectId,thread,binding,get store(){return store;},get projects(){return projects;},get github(){return github;},get outcomes(){return outcomes;},
  async restart(){await projects.dispose();store.close();store=new Store(data);projects=new ProjectTools(store,{git:process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git'});github=new GitHubTools(projects,{} as TerminalHost);outcomes=new WorkspaceActionOutcomes(projects,github);},
  async operation(type:WorkspaceActionEnvelope['type']='stage'){
   const status=await projects.gitStatus(projectId,thread.id),comparison=await projects.gitComparison(projectId,thread.id,{scope:type==='commit'?'staged':'worktree'});
   if(comparison.state!=='ready'&&comparison.state!=='empty')throw Error('Fixture comparison failed');
   const payload=type==='review-pr'?{number:12,event:'COMMENT' as const,body:'private review text',head:status.head,revision:status.revision}:type==='commit'?{message:'private commit message',expectedHead:status.head,revision:status.revision}:{paths:['one.txt'],expectedHead:status.head,revision:status.revision};
   const operation:WorkspaceActionOperation={operationId:randomUUID(),operation:type,selection:{owner:{authority:{kind:'local'},projectId,threadId:thread.id},target:type==='review-pr'?{kind:'pull-request',repo:'example/fixture',number:12}:{kind:'local',scope:type==='commit'?'staged':'worktree'}},comparison:type==='review-pr'?{kind:'pull-request',id:'e'.repeat(64),repo:'example/fixture',number:12,pullRequestId:'PR_fixture',baseOid:status.head,headOid:status.head,mergeBaseOid:status.head,baseRef:'main',headRef:status.branch,semantics:'merge-base'}:comparison.value.identity,action:{head:status.head,revision:status.revision,branch:status.branch},payload};
   const input:WorkspaceActionEnvelope={id:operation.operationId,type,payload,threadId:thread.id};
   return{operation,input,status};
  },
 };
}

// Only the external CLI edge is simulated; tool validation and private input handling stay real.
function remote(f:Awaited<ReturnType<typeof fixture>>,post:(body:unknown)=>Promise<unknown>){
 const run=vi.fn(async(_path:string,args:string[])=>{
  if(args.includes('POST'))return JSON.stringify(await post(JSON.parse(await readFile(args[args.indexOf('--input')+1]!, 'utf8'))));
  if(args[0]==='pr'&&args[1]==='view'){const status=await f.projects.gitStatus(f.projectId,f.thread.id);return JSON.stringify({number:12,title:'Change',url:'https://github.com/example/fixture/pull/12',state:'OPEN',headRefOid:status.head,headRefName:status.branch,isDraft:false,baseRefOid:'0'.repeat(40),files:[],reviews:[],statusCheckRollup:[]});}
  throw Error('Unexpected external CLI call');
 });
 (f.github as unknown as {run:typeof run}).run=run;return run;
}


import Fastify from 'fastify';
import {registerWorkspaceRoutes} from '../apps/server/workspace-routes.ts';
import {registerWorkspaceHost} from '../apps/server/workspace-host.ts';
import type {Service} from '../packages/core/service.ts';
it('admits one create-PR effect when the original command is repeated before acknowledgment',async()=>{
 const f=await fixture(),status=await f.projects.gitStatus(f.projectId,f.thread.id),app=Fastify(),service={store:f.store} as Service;
 registerWorkspaceHost(service,{projects:f.projects,github:f.github,terminals:{dispose:async()=>{}} as TerminalHost});registerWorkspaceRoutes(app,service);cleanup.push(()=>app.close());
 let release!:()=>void,entered!:()=>void,writes=0;const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 const result={url:'https://github.com/example/fixture/pull/14',head:status.head,revision:status.revision,repo:'example/fixture'};
 vi.spyOn(f.github,'create').mockImplementation(async(_project,_thread,_input,beforeWrite)=>{beforeWrite?.();writes++;entered();await held;return result;});const bindings=vi.spyOn(f.projects,'binding');
 const input={id:randomUUID(),type:'create-pr',threadId:f.thread.id,payload:{title:'One draft',body:'One submitted description',base:'main',push:false,head:status.head,revision:status.revision}},url='/api/projects/'+f.projectId+'/actions';
 const first=app.inject({method:'POST',url,payload:input});let second:typeof first|undefined;
 try{await started;const count=bindings.mock.calls.length;second=app.inject({method:'POST',url,payload:input});await expect.poll(()=>bindings.mock.calls.length).toBeGreaterThan(count);release();const responses=await Promise.all([first,second]);expect(responses[0].statusCode).toBe(200);expect([200,409]).toContain(responses[1].statusCode);expect(writes).toBe(1);const replay=await app.inject({method:'POST',url,payload:input});expect(replay.json()).toEqual(responses[0].json());expect(replay.json().result).toEqual(result);expect(writes).toBe(1);}
 finally{release();await Promise.allSettled(second?[first,second]:[first]);}
},routeTestTimeoutMs);
it('routes supported writes through durable identity and keeps inspection read-only',async()=>{
 const f=await fixture(),{input,operation}=await f.operation('review-pr'),app=Fastify(),service={store:f.store} as Service;let writes=0;
 remote(f,async()=>{writes++;return{id:77,body:'private remote response'};});
 registerWorkspaceHost(service,{projects:f.projects,github:f.github,terminals:{dispose:async()=>{}} as TerminalHost});
 registerWorkspaceRoutes(app,service);cleanup.push(()=>app.close());
 const url='/api/projects/'+f.projectId+'/actions';
 const first=await app.inject({method:'POST',url,payload:input});expect(first.statusCode).toBe(200);expect(first.headers['cache-control']).toBe('no-store');
 expect(first.json()).toMatchObject({commandId:input.id,result:{state:'confirmed',operation:'review-pr'}});
 const duplicate=await app.inject({method:'POST',url,payload:input});expect(duplicate.json()).toEqual(first.json());expect(writes).toBe(1);
 const seq=f.store.sequence,inspect=await app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/action-outcomes/inspect',payload:operation});
 expect(inspect.statusCode).toBe(200);expect(inspect.headers['cache-control']).toBe('no-store');expect(inspect.json()).toEqual({state:'confirmed'});expect(f.store.sequence).toBe(seq);expect(writes).toBe(1);
 const changed=await app.inject({method:'POST',url,payload:{...input,payload:{...input.payload,body:'changed'}}});expect(changed.statusCode).toBeGreaterThanOrEqual(400);expect(writes).toBe(1);
 expect(JSON.stringify([first.json(),inspect.json()])).not.toContain('private');
},routeTestTimeoutMs);


it.each(['head','worktree'])('an exact local stale-%s preflight is not-applied before entering a mutation',async(change)=>{
 const f=await fixture(),{input,operation}=await f.operation();
 await writeFile(join(f.binding.path,'one.txt'),'advance the managed head\n');
 if(change==='head'){
  let status=await f.projects.gitStatus(f.projectId,f.thread.id);
  await f.projects.gitAction(f.projectId,f.thread.id,{type:'stage',revision:status.revision,paths:['one.txt']});
  status=await f.projects.gitStatus(f.projectId,f.thread.id);
  await f.projects.gitAction(f.projectId,f.thread.id,{type:'commit',revision:status.revision,message:'Advance before stale request'});
 }
 const mutation=vi.spyOn(f.projects,'gitAction');
 expect(await f.outcomes.execute(f.projectId,input)).toEqual({state:'not-applied'});
 expect(mutation).not.toHaveBeenCalled();expect(await f.outcomes.inspect(operation)).toEqual({state:'not-applied'});
},routeTestTimeoutMs);

it('valid Unicode review text fits submission and exact read-only inspection',async()=>{
 const f=await fixture(),{input,operation}=await f.operation('review-pr'),app=Fastify(),service={store:f.store} as Service;
 const body='\u754c'.repeat(45000);expect(Buffer.byteLength(body)).toBe(135000);input.payload={...input.payload,body};operation.payload={...operation.payload,body} as WorkspaceActionOperation['payload'];let writes=0;
 remote(f,async()=>{writes++;return{id:77};});registerWorkspaceHost(service,{projects:f.projects,github:f.github,terminals:{dispose:async()=>{}} as TerminalHost});registerWorkspaceRoutes(app,service);cleanup.push(()=>app.close());
 const response=await app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/actions',payload:input});expect(response.statusCode).toBe(200);
 const inspect=await app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/action-outcomes/inspect',payload:operation});expect(inspect.statusCode).toBe(200);expect(inspect.json()).toEqual({state:'confirmed'});expect(writes).toBe(1);
},routeTestTimeoutMs);

it('routes an undo write through durable identity and confirms the restored message',async()=>{
 const f=await fixture(),managedGit=(...args:string[])=>execFileSync('git',['-C',f.binding.path,...args],{windowsHide:true,encoding:'utf8'}).trim();
 managedGit('config','user.name','Fixture');managedGit('config','user.email','fixture@example.invalid');
 await writeFile(join(f.binding.path,'one.txt'),'second\n');managedGit('add','.');managedGit('commit','-qm','Undoable tip\n\nBody text.');
 const status=await f.projects.gitStatus(f.projectId,f.thread.id),tip=status.head!,parent=managedGit('rev-parse','HEAD^');
 const input={id:randomUUID(),type:'undo',threadId:f.thread.id,payload:{expectedHead:tip,revision:status.revision}};
 const app=Fastify(),service={store:f.store} as Service;registerWorkspaceHost(service,{projects:f.projects,github:f.github,terminals:{dispose:async()=>{}} as TerminalHost});registerWorkspaceRoutes(app,service);cleanup.push(()=>app.close());
 const url='/api/projects/'+f.projectId+'/actions';
 const response=await app.inject({method:'POST',url,payload:input});
 expect(response.statusCode).toBe(200);expect(response.headers['cache-control']).toBe('no-store');
 expect(response.json()).toMatchObject({commandId:input.id,result:{undoneHead:tip,head:parent,message:'Undoable tip\n\nBody text.'}});
 expect(managedGit('rev-parse','HEAD')).toBe(parent);
 // A replayed command must not undo another commit.
 const replay=await app.inject({method:'POST',url,payload:input});expect(replay.json()).toEqual(response.json());expect(managedGit('rev-parse','HEAD')).toBe(parent);
},routeTestTimeoutMs);
it('rejects an over-limit undo message before mutation as not-applied',async()=>{
 const f=await fixture(),managedGit=(...args:string[])=>execFileSync('git',['-C',f.binding.path,...args],{windowsHide:true,encoding:'utf8'}).trim();
 managedGit('config','user.name','Fixture');managedGit('config','user.email','fixture@example.invalid');
 await writeFile(join(f.binding.path,'one.txt'),'second\n');managedGit('add','.');
 const message='Oversize tip\n\n'+'x'.repeat(64001);
 await writeFile(join(f.binding.path,'message.txt'),message);managedGit('commit','-qF','message.txt');await rm(join(f.binding.path,'message.txt'),{force:true});
 const status=await f.projects.gitStatus(f.projectId,f.thread.id),tip=status.head!;
 const input={id:randomUUID(),type:'undo' as const,threadId:f.thread.id,payload:{expectedHead:tip,revision:status.revision}};
 expect(await f.outcomes.execute(f.projectId,input)).toEqual({state:'not-applied'});
 expect(managedGit('rev-parse','HEAD')).toBe(tip);
 expect(f.store.get<{status:string}>('workspaceActionOutcome',input.id)?.status).toBe('not-applied');
 expect(await f.outcomes.execute(f.projectId,input)).toEqual({state:'not-applied'});
 expect(managedGit('rev-parse','HEAD')).toBe(tip);
},routeTestTimeoutMs);
it('returns an unsuccessful response for an unconfirmed action so existing controls retain their draft',async()=>{
 const f=await fixture(),{input}=await f.operation(),app=Fastify(),service={store:f.store} as Service;
 await writeFile(join(f.binding.path,'one.txt'),'changed after the reviewed revision\n');
 registerWorkspaceHost(service,{projects:f.projects,github:f.github,terminals:{dispose:async()=>{}} as TerminalHost});registerWorkspaceRoutes(app,service);cleanup.push(()=>app.close());
 const mutation=vi.spyOn(f.projects,'gitAction'),response=await app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/actions',payload:input});
 expect(response.statusCode).toBe(409);expect(response.json()).toMatchObject({state:'not-applied',error:{code:'REVISION_CHANGED'}});expect(mutation).not.toHaveBeenCalled();
},routeTestTimeoutMs);


it.each(['before write','after write'] as const)('keeps credential-bearing %s failures outside HTTP results and durable events',async(phase)=>{
 const f=await fixture(),status=await f.projects.gitStatus(f.projectId,f.thread.id),app=Fastify(),service={store:f.store} as Service;
 registerWorkspaceHost(service,{projects:f.projects,github:f.github,terminals:{dispose:async()=>{}} as TerminalHost});
 registerWorkspaceRoutes(app,service);cleanup.push(()=>app.close());
 const token=await f.github.auth.token(),encoded=Buffer.from(token).toString('base64');
 // Only the failed external write edge is injected. The real action owner,
 // credential fence, HTTP route and durable intent/event handling remain active.
 const create=vi.spyOn(f.github,'create').mockImplementation(async(_project,_thread,_input,beforeWrite)=>{
  if(phase==='after write')beforeWrite?.();
  throw new HarnessError('GIT_ERROR','Private child diagnostic: '+token,{stdout:token,stderr:encoded,exitCode:17});
 });
 const input={id:randomUUID(),type:'create-pr',threadId:f.thread.id,payload:{
  title:'Owned privacy fixture',body:'Public test body',base:'main',push:true,head:status.head,revision:status.revision,
 }};
 const sequence=f.store.sequence;
 const response=await app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/actions',payload:input});
 expect(create).toHaveBeenCalledTimes(1);
 expect(response.statusCode).toBe(409);
 expect(response.headers['cache-control']).toBe('no-store');
 expect(response.json()).toMatchObject({
  state:phase==='after write'?'uncertain':'not-applied',
  error:{
   code:phase==='after write'?'ACTION_UNCERTAIN':'REVISION_CHANGED',
   details:{state:phase==='after write'?'uncertain':'not-applied',operationId:input.id},
  },
 });
 const publicAndDurable=JSON.stringify([response.json(),f.store.eventsAfter(sequence),f.store.all('workspaceActionOutcome')]);
 expect(publicAndDurable).not.toContain(token);
 expect(publicAndDurable).not.toContain(encoded);
},routeTestTimeoutMs);

it('serves the local-only sync read at /git/sync with no-store, 4xx on unknown project, READ_ONLY on legacy',async()=>{
 const f=await fixture(),app=Fastify(),service={store:f.store} as Service;
 registerWorkspaceHost(service,{projects:f.projects,github:f.github,terminals:{dispose:async()=>{}} as TerminalHost});
 registerWorkspaceRoutes(app,service);cleanup.push(()=>app.close());
 const response=await app.inject({method:'GET',url:'/api/projects/'+f.projectId+'/git/sync?threadId='+f.thread.id});
 expect(response.statusCode).toBe(200);expect(response.headers['cache-control']).toBe('no-store');
 const body=response.json();expect(body).toMatchObject({branch:expect.anything(),head:expect.stringMatching(/^[a-f0-9]{40}$/),revision:expect.stringMatching(/^[a-f0-9]{64}$/),remote:{name:'origin',repo:'example/fixture'}});
 expect(blockersOf(body)).toContain('NO_UPSTREAM');
 expect((await app.inject({method:'GET',url:'/api/projects/00000000-0000-4000-8000-000000000000/git/sync'})).statusCode).toBeGreaterThanOrEqual(400);
 // Legacy project: connected folder without a managed working copy stays read-only.
 const legacyPath=join(f.root,'legacy');await mkdir(legacyPath);
 const connected=await f.projects.connect({id:randomUUID(),type:'workspace.project.connect',payload:{name:'Legacy',path:legacyPath}}),legacyId=(connected.result as {projects:{id:string}[]}).projects[0]!.id;
 const legacy=await app.inject({method:'GET',url:'/api/projects/'+legacyId+'/git/sync'});
 expect(legacy.statusCode).toBe(200);expect(blockersOf(legacy.json())).toContain('READ_ONLY');
},routeTestTimeoutMs);
const blockersOf=(body:unknown)=>(body as {blockers:string[]}).blockers;

it('confirms a discard through the actions route, replays it and rejects it while a run is active',async()=>{
 const f=await fixture(),app=Fastify(),service={store:f.store} as Service;
 const trashed:string[]=[];f.projects.options.trash=async(target)=>{trashed.push(target);await rm(target,{force:true});};
 registerWorkspaceHost(service,{projects:f.projects,github:f.github,terminals:{dispose:async()=>{}} as TerminalHost});
 registerWorkspaceRoutes(app,service);cleanup.push(()=>app.close());
 await writeFile(join(f.binding.path,'one.txt'),'changed\n');
 const status=await f.projects.gitStatus(f.projectId,f.thread.id),url='/api/projects/'+f.projectId+'/actions';
 const input={id:randomUUID(),type:'discard',threadId:f.thread.id,payload:{paths:['one.txt'],revision:status.revision,expectedHead:status.head}};
 const first=await app.inject({method:'POST',url,payload:input});
 expect(first.statusCode).toBe(200);expect(first.json()).toMatchObject({commandId:input.id});
 expect(await readFile(join(f.binding.path,'one.txt'),'utf8')).toBe('first\n');
 const replay=await app.inject({method:'POST',url,payload:input});
 expect(replay.statusCode).toBe(200);expect(replay.json()).toEqual(first.json());
 // A run on the owning thread rejects the discard before any write, mapped to the standard 409.
 f.store.internal('fixture',null,()=>f.store.put('thread',f.thread.id,f.thread.id,{...f.store.get<typeof f.thread>('thread',f.thread.id)!,status:'working',runId:'run-1'}));
 await writeFile(join(f.binding.path,'one.txt'),'changed again\n');
 const next=await f.projects.gitStatus(f.projectId,f.thread.id);
 const blocked=await app.inject({method:'POST',url,payload:{id:randomUUID(),type:'discard',threadId:f.thread.id,payload:{paths:['one.txt'],revision:next.revision,expectedHead:next.head}}});
 expect(blocked.statusCode).toBe(409);
 expect(blocked.json()).toMatchObject({error:{code:'ACTION_UNCERTAIN'}});
 expect(await readFile(join(f.binding.path,'one.txt'),'utf8')).toBe('changed again\n');
 expect(trashed).toHaveLength(0);
},60000);


it('serves the branch list read-only with a validated schema and no-store',async()=>{
 const f=await fixture(),app=Fastify(),service={store:f.store} as Service;
 registerWorkspaceHost(service,{projects:f.projects,github:f.github,terminals:{dispose:async()=>{}} as TerminalHost});registerWorkspaceRoutes(app,service);cleanup.push(()=>app.close());
 const wgit=(...args:string[])=>execFileSync('git',['-C',f.binding.path,...args],{windowsHide:true,encoding:'utf8'}).trim();
 wgit('branch','other');
 const response=await app.inject({method:'GET',url:'/api/projects/'+f.projectId+'/branches?threadId='+f.thread.id});
 expect(response.statusCode).toBe(200);expect(response.headers['cache-control']).toBe('no-store');
 const list=response.json();
 expect(list.current).toBe(f.binding.workspace!.branch);
 expect(list.local.map((e:{name:string})=>e.name)).toEqual(expect.arrayContaining(['other',f.binding.workspace!.branch]));
 expect(list.local.find((e:{name:string})=>e.name===f.binding.workspace!.branch).current).toBe(true);
 expect(list.canSwitch).toBe(true);expect(list.reason).toBeNull();expect(list.truncated).toBe(false);expect(typeof list.revision).toBe('string');
},60000);

it('maps branch-action refusal codes to 409 bodies',async()=>{
 const f=await fixture(),app=Fastify(),service={store:f.store} as Service;
 const wgit=(...args:string[])=>execFileSync('git',['-C',f.binding.path,...args],{windowsHide:true,encoding:'utf8'}).trim();
 wgit('branch','held');wgit('worktree','add',join(f.root,'second'),'held');
 registerWorkspaceHost(service,{projects:f.projects,github:f.github,terminals:{dispose:async()=>{}} as TerminalHost});registerWorkspaceRoutes(app,service);cleanup.push(()=>app.close());
 const status=await f.projects.gitStatus(f.projectId,f.thread.id),url='/api/projects/'+f.projectId+'/actions';
 const post=(payload:Record<string,unknown>)=>app.inject({method:'POST',url,payload:{id:randomUUID(),type:'switch-branch',threadId:f.thread.id,payload:{branch:'held',source:'local',bringChanges:false,expectedHead:status.head,revision:status.revision,...payload}}});
 const inUse=await post({});
 expect(inUse.statusCode).toBe(409);
 expect(inUse.json()).toMatchObject({state:'not-applied',error:{code:'BRANCH_IN_USE',details:{operationId:inUse.json().error.details.operationId,state:'not-applied'}}});
 const bad=await post({branch:'a..b'});
 expect(bad.statusCode).toBe(409);expect(bad.json().error.code).toBe('INVALID_BRANCH_NAME');
 const stale=await post({branch:'held',revision:'0'.repeat(64)});
 expect(stale.statusCode).toBe(409);expect(stale.json().error.code).toBe('REVISION_CHANGED');
 f.store.internal('fixture',null,()=>{const live=f.store.get<Thread>('thread',f.thread.id)!;f.store.put('thread',live.id,live.id,{...live,runId:'run-1'});});
 const busy=await post({branch:'held'});
 expect(busy.statusCode).toBe(409);expect(busy.json().error.code).toBe('RUN_ACTIVE');
},60000);
