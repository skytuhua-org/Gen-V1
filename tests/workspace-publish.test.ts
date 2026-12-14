import Fastify from 'fastify';
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ZodError} from 'zod';
import {Store} from '../packages/storage/store.ts';
import {HarnessError, type Thread} from '../packages/contracts/index.ts';
import type {Service} from '../packages/core/service.ts';
import type {GitStatus, ProjectTools} from '../packages/workspace/tools.ts';
import type {TerminalHost} from '../packages/workspace/terminal.ts';
import type {GitHubTools} from '../packages/workspace/github.ts';
import type {WorkspaceActionOutcomes} from '../packages/workspace/action-outcomes.ts';
import {PublishService} from '../packages/workspace/publish.ts';
import {publishDraftV1Schema,publishOperationV1Schema,publishRequestV1Schema} from '../packages/contracts/workspace-publish.ts';
import {planDataId} from '../packages/contracts/planning.ts';
import {registerWorkspaceHost} from '../apps/server/workspace-host.ts';
import {registerWorkspaceRoutes} from '../apps/server/workspace-routes.ts';
import {buildServer} from '../apps/server/server.ts';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
const head='a'.repeat(40),revision='c'.repeat(64),next='b'.repeat(40),nextRevision='d'.repeat(64),stagedRevision='f'.repeat(64);
const file=(path:string,extra:Partial<GitStatus['files'][number]>={})=>({path,index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:10,removed:2,...extra});
const status=(overrides:Partial<GitStatus>={}):GitStatus=>({head,branch:'gen/review',revision,files:[file('src/app.ts'),file('notes.txt',{index:'?',untracked:true,added:null,removed:null})],diff:'',stagedDiff:'',truncated:false,mode:'managed',gitWrite:true,untrackedIncluded:true,...overrides});
const validRequest={id:'publish-1',threadId:'thread',head,revision,selectedPaths:['src/app.ts','notes.txt'],commitMessage:'Publish reviewed changes',title:'Publish reviewed changes',body:'Reviewed body',base:'main'};
const confirmedReceipt=(commandId:string,result:unknown={})=>({state:'confirmed' as const,receipt:{commandId,eventSeq:1,result}});
const createdPull={url:'https://github.com/example/fixture/pull/12',head:next,revision:nextRevision,repo:'example/fixture'};

function thread(title='Publish reviewed changes'):Thread{return{id:'thread',kind:'main',projectId:'project',title,projectName:'Fixture',createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-01T00:00:00.000Z',status:'ready',epoch:0,runId:null,modelId:null,sessionPath:null};}

async function serviceFixture(options:{enabled?:boolean;status?:GitStatus[]|GitStatus}={}){
 const root=await mkdtemp(join(tmpdir(),'gen-publish-')),store=new Store(join(root,'data'));
 cleanup.push(async()=>{store.close();if(!root.startsWith(join(tmpdir(),'gen-publish-')))throw Error('Unexpected fixture cleanup path');await rm(root,{recursive:true,force:true,maxRetries:5});});
 store.internal('test.seed',null,()=>store.put('thread','thread','thread',thread()));
 const statuses=Array.isArray(options.status)?options.status:options.status?[options.status]:[status()];let index=0;
 const gitStatus=vi.fn(async()=>statuses[Math.min(index++,statuses.length-1)]!),projects={store,binding:vi.fn(async()=>({path:root})),gitStatus} as unknown as ProjectTools;
 const details=vi.fn(async()=>({repo:'example/fixture',item:{number:12,title:'Publish reviewed changes',url:createdPull.url,state:'OPEN'},head:next,revision:nextRevision,canReview:true}));
 const probeRemoteRef=vi.fn(async()=>({state:'unknown' as const})),probePullRequests=vi.fn(async()=>({state:'unknown' as const}));
 const github={defaultBranch:vi.fn(async()=>({base:'main',note:undefined})),details,probeRemoteRef,probePullRequests} as unknown as GitHubTools;
 const outcomes={execute:vi.fn(async()=>confirmedReceipt('outcome')),journaled:vi.fn(()=>null),acquireRecoveryLease:vi.fn(()=>'acquired' as const),releaseRecoveryLease:vi.fn(()=>true)} as unknown as WorkspaceActionOutcomes;
 const enabled=options.enabled??true,publish=new PublishService(projects,github,outcomes,()=>enabled);
 return{store,projects,github,outcomes,publish,gitStatus,details,probeRemoteRef,probePullRequests};
}

// T03 contract shapes
it('accepts valid draft, request and operation values',()=>{
 const draft=publishDraftV1Schema.parse({version:1,projectId:'project',threadId:'thread',branch:'gen/review',head,revision,base:'main',files:[{path:'src/app.ts',added:10,removed:2,untracked:false},{path:'notes.txt',added:null,removed:null,untracked:true}],commitMessage:'Publish change',title:'Publish change',body:'Body'});
 expect(draft.files).toHaveLength(2);
 const request=publishRequestV1Schema.parse(validRequest);expect(request.selectedPaths).toEqual(['src/app.ts','notes.txt']);
 const operation=publishOperationV1Schema.parse({id:'publish-1',owner:{projectId:'project',threadId:'thread'},createdAt:'2026-01-01T00:00:00.000Z',request:validRequest,steps:{commit:{state:'confirmed'},push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'not-started'}},result:{url:createdPull.url,number:12,head:next,repo:'example/fixture'}});
 expect(operation.steps.pr.state).toBe('confirmed');
});
it.each([
 ['commitMessage NUL',{commitMessage:'has\0nul'}],
 ['commitMessage lone surrogate',{commitMessage:'lone\ud800surrogate'}],
 ['title over limit',{title:'x'.repeat(201)}],
 ['body over limit',{body:'x'.repeat(64001)}],
 ['commit message over limit',{commitMessage:'x'.repeat(4001)}],
 ['blank title',{title:'   '}],
])('rejects %s',(_name,change)=>{
 expect(()=>publishRequestV1Schema.parse({...validRequest,...change})).toThrow();
});
it.each([
 ['request id',{id:'bad id!'}],
 ['head',{head:'z'.repeat(40)}],
 ['revision',{revision:'g'.repeat(64)}],
 ['base',{base:'-leading-dash'}],
 ['threadId',{threadId:''}],
])('rejects an invalid %s',(_name,change)=>{
 expect(()=>publishRequestV1Schema.parse({...validRequest,...change})).toThrow();
});

// T04 draft
it('refuses drafts while workspace.publishV1 is off',async()=>{
 const{publish,projects}=await serviceFixture({enabled:false});
 await expect(publish.draft('project','thread')).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
 expect(projects.gitStatus).not.toHaveBeenCalled();
});
it.each([{gitWrite:false},{mode:'legacy' as const,gitWrite:false}] as const)('refuses drafts on a read-only working copy',async(access)=>{
 const{publish}=await serviceFixture({status:status({files:[],...access})});
 await expect(publish.draft('project','thread')).rejects.toMatchObject({code:'PROJECT_READ_ONLY'});
});
it('builds a deterministic draft from status, thread title and plan items',async()=>{
 const{publish,store}=await serviceFixture();
 store.internal('test.plan',null,()=>store.put('data',planDataId('thread'),'thread',{id:planDataId('thread'),threadId:'thread',revision:1,provenance:'plan',createdAt:'2026-01-01T00:00:00.000Z',value:{version:1,title:'Plan',agents:[],steps:[{id:'s1',title:'Implement publish',status:'completed',requirements:[]}]}}));
 const draft=await publish.draft('project','thread');
 expect(draft).toMatchObject({version:1,projectId:'project',threadId:'thread',branch:'gen/review',head,revision,base:'main',commitMessage:'Publish reviewed changes',title:'Publish reviewed changes'});
 expect(draft.files.map(item=>item.path)).toEqual(['src/app.ts','notes.txt']);
 expect(draft.body).toContain('Created from Gen V1 thread Publish reviewed changes');
 expect(draft.body).toContain('`src/app.ts` (+10/-2)');
 expect(draft.body).toContain('completed: Implement publish');
});
it('truncates the subject at 72 characters and surfaces the fallback base note',async()=>{
 const{publish,store,github}=await serviceFixture();
 store.internal('test.title',null,()=>store.put('thread','thread','thread',thread('A very long thread title that keeps going well beyond the seventy two character subject limit')));
 vi.mocked(github.defaultBranch).mockResolvedValueOnce({base:'main',note:'The GitHub default branch could not be read, so the draft uses main as the base.'});
 const result=await publish.draft('project','thread');
 expect(result.commitMessage.length).toBeLessThanOrEqual(72);
 expect(result.title).toBe(result.commitMessage);
 expect(result.base).toBe('main');
 expect(result.baseNote).toContain('could not be read');
});

// T05 execute
async function runFixture(kind:'clean'|'dirty'='dirty'){
 const statuses=kind==='clean'
  ?[status({files:[]}),status({files:[],head:next,revision:nextRevision})]
  :[status(),status({revision:stagedRevision,files:[file('src/app.ts',{index:'M',worktree:' ',staged:true}),file('notes.txt',{index:'A',worktree:' ',staged:true})]}),status({files:[],head:next,revision:nextRevision})];
 const fixture=await serviceFixture({status:statuses});
 const execute=vi.mocked(fixture.outcomes.execute);
 execute.mockImplementation(async(_project:string,input:unknown)=>{
  const id=(input as {id:string}).id;
  return confirmedReceipt(id,id.endsWith(':pr')?createdPull:{});
 });
 return fixture;
}
it('commits, pushes and links a confirmed draft pull request',async()=>{
 const{publish,outcomes,store}=await runFixture();
 const operation=await publish.execute('project',validRequest);
 expect(publishOperationV1Schema.parse(operation).steps).toMatchObject({commit:{state:'confirmed'},push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'confirmed'}});
 expect(operation.result).toMatchObject({url:createdPull.url,number:12,head:next,repo:'example/fixture'});
 expect(vi.mocked(outcomes.execute).mock.calls.map(([,input])=>(input as {id:string}).id)).toEqual(['publish-1:stage','publish-1:commit','publish-1:pr']);
 expect(outcomes.execute).toHaveBeenNthCalledWith(2,'project',expect.objectContaining({type:'commit',payload:expect.objectContaining({expectedHead:head,revision:stagedRevision})}));
 expect(store.get('linkedPullRequest',JSON.stringify(['project','thread','example/fixture',12]))).toMatchObject({threadId:'thread',repo:'example/fixture'});
 expect(await publish.read('project','thread')).toMatchObject({id:'publish-1'});
});
it('skips the commit step on a clean tree and never retries an uncertain outcome',async()=>{
 const{publish,outcomes}=await runFixture('clean');
 const execute=vi.mocked(outcomes.execute);
 execute.mockImplementation(async()=>({state:'uncertain' as const}));
 const operation=await publish.execute('project',validRequest);
 expect(operation.steps).toMatchObject({commit:{state:'not-applied'},push:{state:'uncertain'},pr:{state:'uncertain'},link:{state:'not-started'}});
 // Genuinely ambiguous: the envelope journal says the write began and every
 // external probe is inconclusive, so no proof exists in either direction.
 vi.mocked(outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:pr')return{status:'started' as const,type:'project.create-pr'};
  return null;
 });
 const calls=execute.mock.calls.length;
 expect(await publish.execute('project',validRequest)).toMatchObject({id:'publish-1',steps:{push:{state:'uncertain'}}});
 expect(execute.mock.calls.length).toBe(calls);
});
it('carries the underlying cause class on an uncertain step error',async()=>{
 const{publish,outcomes}=await runFixture();
 // The write died after starting: the outcome is genuinely uncertain, but the
 // dying write recorded the refusal class — the recovery surface must carry it
 // so the user can act, instead of a bare unknown.
 vi.mocked(outcomes.execute).mockImplementation(async(_project:string,input:unknown)=>{
  const id=(input as {id:string}).id;
  if(id==='publish-1:stage')return confirmedReceipt(id);
  if(id==='publish-1:commit')return{state:'uncertain' as const,reason:{code:'GIT_ERROR',message:'The write was interrupted before its outcome could be confirmed. Inspect before retrying.'}};
  return confirmedReceipt(id,id.endsWith(':pr')?createdPull:{});
 });
 const operation=await publish.execute('project',validRequest);
 expect(operation.steps.commit).toMatchObject({state:'uncertain',error:{code:'GIT_ERROR'}});
});
it('rejects a changed revision before any write step or operation record',async()=>{
 const{publish,outcomes,store}=await serviceFixture({status:status({revision:'e'.repeat(64)})});
 await expect(publish.execute('project',validRequest)).rejects.toMatchObject({code:'REVISION_CHANGED'});
 expect(outcomes.execute).not.toHaveBeenCalled();expect(store.all('workspacePublish')).toHaveLength(0);
});
it('refuses a proper subset of the reviewed draft before recording or dispatching publish',async()=>{
 const{publish,outcomes,store}=await serviceFixture();
 const draft=await publish.draft('project','thread');
 expect(draft.files.map(({path})=>path)).toEqual(['src/app.ts','notes.txt']);
 await expect(publish.execute('project',{
  ...validRequest,head:draft.head,revision:draft.revision,selectedPaths:['src/app.ts'],
 })).rejects.toMatchObject({
  code:'REVISION_CHANGED',message:'The reviewed file selection does not match the working copy.',
 });
 expect(outcomes.execute).not.toHaveBeenCalled();
 expect(store.all('workspacePublish')).toHaveLength(0);
 expect(store.all('linkedPullRequest')).toHaveLength(0);
});
it('durably stops before commit when HEAD moves after staging confirms',async()=>{
 const{publish,outcomes,store,details}=await serviceFixture({status:[status(),status({head:next,revision:stagedRevision})]});
 const operation=publishOperationV1Schema.parse(await publish.execute('project',validRequest));
 expect(operation.steps).toMatchObject({
  commit:{state:'not-applied',error:{code:'REVISION_CHANGED'}},
  push:{state:'not-started'},pr:{state:'not-started'},link:{state:'not-started'},
 });
 expect(operation.result).toBeUndefined();
 expect(outcomes.execute).toHaveBeenCalledExactlyOnceWith('project',expect.objectContaining({type:'stage',payload:expect.objectContaining({expectedHead:head,revision})}));
 expect(details).not.toHaveBeenCalled();
 expect(store.get('workspacePublish',validRequest.id)).toEqual(operation);
 // Recovery semantics: re-approving the same request resumes the incomplete
 // operation, but the reviewed working copy moved — continuing would publish
 // content the user never reviewed, so resume refuses and nothing re-executes.
 await expect(publish.execute('project',validRequest)).rejects.toMatchObject({code:'REVISION_CHANGED'});
 expect(outcomes.execute).toHaveBeenCalledTimes(1);
});
it('rejects duplicate request IDs carrying different content',async()=>{
 const{publish}=await runFixture();
 await publish.execute('project',validRequest);
 await expect(publish.execute('project',{...validRequest,title:'Other title'})).rejects.toMatchObject({code:'DUPLICATE_COMMAND'});
});
it('refuses execute while the flag is off and on a read-only working copy',async()=>{
 const{publish}=await serviceFixture({enabled:false});
 await expect(publish.execute('project',validRequest)).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
 const writable=await serviceFixture({status:status({gitWrite:false})});
 await expect(writable.publish.execute('project',validRequest)).rejects.toMatchObject({code:'PROJECT_READ_ONLY'});
});
it('records a failed link step without hiding the confirmed pull request',async()=>{
 const{publish,details}=await runFixture();
 details.mockRejectedValueOnce(new HarnessError('GITHUB_CLI_FAILED','fixture'));
 const operation=await publish.execute('project',validRequest);
 expect(operation.steps).toMatchObject({push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'uncertain'}});
 expect(operation.result?.url).toBe(createdPull.url);
});

it('fails closed when durable publish evidence contradicts SQL custody',async()=>{
 const{publish,store}=await runFixture();
 const operation=await publish.execute('project',validRequest);
 store.internal('fixture.foreign-publish-custody','foreign',()=>store.put('workspacePublish',operation.id,'foreign',operation));
 await expect(publish.execute('project',validRequest)).rejects.toMatchObject({code:'WORKSPACE_PUBLISH_STORE_INVALID'});
});
it('fails closed when malformed publish evidence participates in a thread read',async()=>{
 const{publish,store}=await serviceFixture();
 store.internal('fixture.malformed-publish','thread',()=>store.put('workspacePublish','broken','thread',{id:'broken'}));
 await expect(publish.read('project','thread')).rejects.toMatchObject({code:'WORKSPACE_PUBLISH_STORE_INVALID'});
});
it('accepts canonical plan evidence without a legacy timestamp',async()=>{
 const{publish,store}=await serviceFixture();
 const id=planDataId('thread');
 store.internal('fixture.legacy-plan',null,()=>store.put('data',id,'thread',{id,threadId:'thread',revision:1,provenance:'plan',value:{version:1,title:'Plan',agents:[],steps:[{id:'s1',title:'Legacy step',status:'completed',requirements:[]}]}}));
 const draft=await publish.draft('project','thread');
 expect(draft.body).toContain('completed: Legacy step');
});
it('does not incorporate foreign-custody plan evidence into the publish body',async()=>{
 const{publish,store}=await serviceFixture();
 const id=planDataId('thread'),record={id,threadId:'thread',revision:1,provenance:'plan',createdAt:'2026-01-01T00:00:00.000Z',value:{version:1,title:'Plan',agents:[],steps:[{id:'s1',title:'Foreign step',status:'completed',requirements:[]}]}};
 store.internal('fixture.foreign-plan','foreign',()=>store.put('data',id,'foreign',record));
 await expect(publish.draft('project','thread')).rejects.toMatchObject({code:'WORKSPACE_PUBLISH_STORE_INVALID'});
});

// T05 route plumbing
async function routeFixture(){
 const root=await mkdtemp(join(tmpdir(),'gen-publish-route-')),store=new Store(join(root,'data')),service={store} as Service,app=Fastify();
 cleanup.push(async()=>{await app.close();store.close();if(!root.startsWith(join(tmpdir(),'gen-publish-route-')))throw Error('Unexpected fixture cleanup path');await rm(root,{recursive:true,force:true,maxRetries:5});});
 const projects={store,binding:vi.fn(async()=>({path:root})),gitStatus:vi.fn(async()=>status()),workspace:{migrateProjects:vi.fn()},dispose:async()=>{}} as unknown as ProjectTools;
 const github={auth:{start:vi.fn(),poll:vi.fn(),cancel:vi.fn()},details:vi.fn(),list:vi.fn(),repo:vi.fn(async()=>({path:root,repo:'example/fixture'})),comparison:vi.fn(),comparisonFile:vi.fn(),defaultBranch:vi.fn(async()=>({base:'main',note:undefined}))} as unknown as GitHubTools;
 registerWorkspaceHost(service,{projects,terminals:{dispose:async()=>{}} as TerminalHost,github});
 app.setErrorHandler((error,_request,reply)=>reply.code(error instanceof ZodError?400:error instanceof HarnessError?403:500).send({error:{code:error instanceof HarnessError?error.code:'INVALID_INPUT'}}));
 registerWorkspaceRoutes(app,service);
 return{app,store,service};
}
it('returns CAPABILITY_DENIED on all publish routes while the flag is off',async()=>{
 const{app}=await routeFixture();
 for(const response of [
  await app.inject('/api/projects/project/publish/draft?threadId=thread'),
  await app.inject({method:'POST',url:'/api/projects/project/publish',payload:validRequest}),
  await app.inject('/api/projects/project/publish?threadId=thread'),
 ]){expect(response.statusCode).toBe(403);expect(response.json().error.code).toBe('CAPABILITY_DENIED');expect(response.headers['cache-control']).toBe('no-store');}
});
it('keeps publish routes beneath the real host, origin, cookie and CSRF hooks',async()=>{
 const{service}=await routeFixture(),app=await buildServer(service,{port:4481,dev:true});cleanup.push(()=>app.close());
 const url='/api/projects/project/publish';
 expect((await app.inject({method:'POST',url,headers:{host:'evil.example'},payload:validRequest})).json().error.code).toBe('INVALID_HOST');
 expect((await app.inject({method:'POST',url,headers:{host:'127.0.0.1:4481',origin:'https://foreign.invalid'},payload:validRequest})).json().error.code).toBe('INVALID_ORIGIN');
 expect((await app.inject({method:'POST',url,headers:{host:'127.0.0.1:4481'},payload:validRequest})).json().error.code).toBe('AUTH_REQUIRED');
 const boot=await app.inject({url:'/api/bootstrap',headers:{host:'127.0.0.1:4481'}}),cookie=String(boot.headers['set-cookie']).split(';')[0],headers={host:'127.0.0.1:4481',origin:'http://127.0.0.1:4481',cookie};
 expect((await app.inject({method:'POST',url,headers,payload:validRequest})).json().error.code).toBe('CSRF_REQUIRED');
 expect((await app.inject({method:'POST',url,headers:{...headers,'x-harness-csrf':boot.json().csrfToken},payload:validRequest})).json().error.code).toBe('CAPABILITY_DENIED');
});
// T08 recovery: inspection resolves uncertain steps from the durable journal only
async function uncertainFixture(journal:{status:'prepared'|'started'|'confirmed'|'not-applied';type:string;result?:unknown}|null){
 const fixture=await serviceFixture();
 const execute=vi.mocked(fixture.outcomes.execute);
 execute.mockImplementation(async(_project:string,input:unknown)=>{
  const id=(input as {id:string}).id;
  if(id==='publish-1:stage')return confirmedReceipt(id);
  return{state:'uncertain' as const};
 });
 const operation=await fixture.publish.execute('project',validRequest);
 expect(operation.steps.commit.state).toBe('uncertain');
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:stage')return{status:'confirmed' as const,type:'project.stage'};
  if(id==='publish-1:commit')return journal;
  return null;
 });
 return{...fixture,operation};
}
it('resolves a crash-before-write commit step to not-applied and retries under a fresh generation',async()=>{
 const{publish,outcomes,projects}=await uncertainFixture({status:'prepared',type:'project.commit'});
 const inspected=await publish.inspectOperation('project','thread');
 expect(inspected?.steps.commit.state).toBe('not-applied');
 // A prepared journal proves the write never began, but same-id re-execution
 // replays the sticky record, so the retry must use the next generation.
 const staged=status({revision:stagedRevision,files:[file('src/app.ts',{index:'M',worktree:' ',staged:true}),file('notes.txt',{index:'A',worktree:' ',staged:true})]});
 // After the crash the worktree still holds the confirmed staged index, so
 // every pre-commit status read carries the post-stage revision.
 const statuses=[staged,staged,status({files:[],head:next,revision:nextRevision})];
 let index=0;
 vi.mocked(projects.gitStatus).mockImplementation(async()=>statuses[Math.min(index++,statuses.length-1)]!);
 vi.mocked(outcomes.execute).mockImplementation(async(_project:string,input:unknown)=>{
  const id=(input as {id:string}).id;
  return confirmedReceipt(id,id.endsWith(':pr')?createdPull:{});
 });
 vi.mocked(outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:stage')return{status:'confirmed' as const,type:'project.stage',result:{revision:stagedRevision}};
  if(id==='publish-1:commit')return{status:'prepared' as const,type:'project.commit',revision:stagedRevision};
  return null;
 });
 vi.mocked(outcomes.execute).mockClear();
 const resumed=publishOperationV1Schema.parse(await publish.execute('project',validRequest));
 const ids=vi.mocked(outcomes.execute).mock.calls.map(([,input])=>(input as {id:string}).id);
 expect(ids).toEqual(['publish-1:commit:r2','publish-1:pr']);
 expect(resumed.steps).toMatchObject({commit:{state:'confirmed'},push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'confirmed'}});
 expect(resumed.result).toMatchObject({number:12});
});
it('refuses the generation close-out without a write while another host holds the recovery lease',async()=>{
 const{publish,outcomes,projects}=await uncertainFixture({status:'prepared',type:'project.commit'});
 const inspected=await publish.inspectOperation('project','thread');
 expect(inspected?.steps.commit.state).toBe('not-applied');
 const staged=status({revision:stagedRevision,files:[file('src/app.ts',{index:'M',worktree:' ',staged:true}),file('notes.txt',{index:'A',worktree:' ',staged:true})]});
 const statuses=[staged,staged,status({files:[],head:next,revision:nextRevision})];
 let index=0;
 vi.mocked(projects.gitStatus).mockImplementation(async()=>statuses[Math.min(index++,statuses.length-1)]!);
 vi.mocked(outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:stage')return{status:'confirmed' as const,type:'project.stage',result:{revision:stagedRevision}};
  if(id==='publish-1:commit')return{status:'prepared' as const,type:'project.commit',revision:stagedRevision};
  return null;
 });
 vi.mocked(outcomes.execute).mockClear();
 // A live lease owned by another process: the close-out is refused, no write
 // executes, and the operation is unchanged rather than poisoned.
 vi.mocked(outcomes.acquireRecoveryLease).mockReturnValue('held');
 const refused=await publish.execute('project',validRequest);
 expect(refused.steps.commit.state).toBe('not-applied');
 expect(refused.steps.push.state).toBe('not-started');
 expect(vi.mocked(outcomes.execute)).not.toHaveBeenCalled();
 expect(vi.mocked(outcomes.acquireRecoveryLease)).toHaveBeenCalledWith('project','thread','publish-1:commit');
 // Retry-later, never terminal: once the lease handoff reaches this host the
 // same recovery proceeds under the next generation exactly once.
 vi.mocked(outcomes.acquireRecoveryLease).mockReturnValue('acquired');
 vi.mocked(outcomes.execute).mockImplementation(async(_project:string,input:unknown)=>{
  const id=(input as {id:string}).id;
  return confirmedReceipt(id,id.endsWith(':pr')?createdPull:{});
 });
 let index2=0;
 vi.mocked(projects.gitStatus).mockImplementation(async()=>statuses[Math.min(index2++,statuses.length-1)]!);
 const resumed=publishOperationV1Schema.parse(await publish.execute('project',validRequest));
 const ids=vi.mocked(outcomes.execute).mock.calls.map(([,input])=>(input as {id:string}).id);
 expect(ids).toEqual(['publish-1:commit:r2','publish-1:pr']);
 expect(resumed.steps).toMatchObject({commit:{state:'confirmed'},push:{state:'confirmed'},pr:{state:'confirmed'}});
});
it('keeps a genuinely started outcome uncertain and never retries it',async()=>{
 const{publish,outcomes,projects}=await uncertainFixture({status:'started',type:'project.commit'});
 // Genuinely ambiguous: the journal says the write began and the head moved,
 // so no proof can tell whether the landing commit was ours. Exact-proof
 // resolution must leave the step uncertain forever rather than guess (R9).
 vi.mocked(projects.gitStatus).mockImplementation(async()=>status({head:next,files:[]}));
 const inspected=await publish.inspectOperation('project','thread');
 expect(inspected?.steps.commit.state).toBe('uncertain');
 const replay=await publish.execute('project',validRequest);
 expect(replay.steps.commit.state).toBe('uncertain');
 const calls=vi.mocked(outcomes.execute).mock.calls.map(([,input])=>(input as {id:string}).id);
 expect(calls.filter(id=>id.includes('~'))).toHaveLength(0);
});
it('resolves a started commit journal to not-applied when the head never moved and retries under a fresh generation',async()=>{
 // The T10 verification case: the commit spawn failed pre-write (missing git
 // identity on a standard machine), the journal stuck at started, and the head
 // is byte-identical to the review. A commit is atomic at the ref update, so
 // the write provably never landed — resolution must free the retry.
 const{publish,outcomes,projects}=await uncertainFixture({status:'started',type:'project.commit'});
 const inspected=await publish.inspectOperation('project','thread');
 expect(inspected?.steps.commit.state).toBe('not-applied');
 const staged=status({revision:stagedRevision,files:[file('src/app.ts',{index:'M',worktree:' ',staged:true}),file('notes.txt',{index:'A',worktree:' ',staged:true})]});
 const statuses=[staged,staged,status({files:[],head:next,revision:nextRevision})];
 let index=0;
 vi.mocked(projects.gitStatus).mockImplementation(async()=>statuses[Math.min(index++,statuses.length-1)]!);
 vi.mocked(outcomes.execute).mockImplementation(async(_project:string,input:unknown)=>{
  const id=(input as {id:string}).id;
  return confirmedReceipt(id,id.endsWith(':pr')?createdPull:{});
 });
 vi.mocked(outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:stage')return{status:'confirmed' as const,type:'project.stage',result:{revision:stagedRevision}};
  if(id==='publish-1:commit')return{status:'started' as const,type:'project.commit'};
  return null;
 });
 vi.mocked(outcomes.execute).mockClear();
 const resumed=publishOperationV1Schema.parse(await publish.execute('project',validRequest));
 const ids=vi.mocked(outcomes.execute).mock.calls.map(([,input])=>(input as {id:string}).id);
 expect(ids).toEqual(['publish-1:commit:r2','publish-1:pr']);
 expect(resumed.steps).toMatchObject({commit:{state:'confirmed'},push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'confirmed'}});
});
it('resolves kill-mid-push through provider truth and completes the link without re-pushing content',async()=>{
 // Push landed exactly (remote ref == publish head) but no pull request exists:
 // the push is confirmed by proof, the PR step re-enters creation under a fresh
 // generation, and the already-pushed ref makes the re-push a no-op.
 const fixture=await serviceFixture();
 fixture.store.internal('test.seed',null,()=>fixture.store.put('workspacePublish',validRequest.id,'thread',{
  id:validRequest.id,owner:{projectId:'project',threadId:'thread'},createdAt:'2026-01-01T00:00:00.000Z',request:validRequest,
  steps:{commit:{state:'confirmed',head},push:{state:'uncertain',error:{code:'ACTION_UNCERTAIN',message:'x'}},pr:{state:'uncertain',error:{code:'ACTION_UNCERTAIN',message:'x'}},link:{state:'not-started'}},
 }));
 vi.mocked(fixture.probeRemoteRef).mockImplementation(async()=>({state:'found' as const,sha:head}));
 vi.mocked(fixture.probePullRequests).mockImplementation(async()=>({state:'missing' as const}));
 // The interrupted generation-one envelope sits started in the journal exactly
 // as the kill left it; journal evidence alone can never resolve it.
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:pr')return{status:'started' as const,type:'project.create-pr'};
  return null;
 });
 const inspected=await fixture.publish.inspectOperation('project','thread');
 expect(inspected?.steps).toMatchObject({push:{state:'confirmed'},pr:{state:'not-applied'}});
 // Resume: the create-pr envelope re-executes under generation r2 and completes.
 const execute=vi.mocked(fixture.outcomes.execute);
 execute.mockImplementation(async(_project:string,input:unknown)=>{
  const id=(input as {id:string}).id;
  return confirmedReceipt(id,id.includes(':pr')?createdPull:{});
 });
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>status({files:[],head}));
 execute.mockClear();
 const resumed=publishOperationV1Schema.parse(await fixture.publish.execute('project',validRequest));
 const ids=execute.mock.calls.map(([,input])=>(input as {id:string}).id);
 expect(ids).toEqual(['publish-1:pr:r2']);
 expect(resumed.steps).toMatchObject({push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'confirmed'}});
 expect(resumed.result).toMatchObject({number:12});
});
it('adopts a provider-verified pull request the interrupted operation never recorded',async()=>{
 // Crash after the PR write landed but before the journal confirmed: the API
 // records the exact pull request at the publish head — adopt it with proof.
 const fixture=await serviceFixture();
 fixture.store.internal('test.seed',null,()=>fixture.store.put('workspacePublish',validRequest.id,'thread',{
  id:validRequest.id,owner:{projectId:'project',threadId:'thread'},createdAt:'2026-01-01T00:00:00.000Z',request:validRequest,
  steps:{commit:{state:'confirmed',head},push:{state:'uncertain',error:{code:'ACTION_UNCERTAIN',message:'x'}},pr:{state:'uncertain',error:{code:'ACTION_UNCERTAIN',message:'x'}},link:{state:'not-started'}},
 }));
 vi.mocked(fixture.probeRemoteRef).mockImplementation(async()=>({state:'found' as const,sha:head}));
 vi.mocked(fixture.probePullRequests).mockImplementation(async()=>({state:'found' as const,items:[{number:12,url:createdPull.url,headRefOid:head,state:'OPEN' as const}]}));
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:pr')return{status:'started' as const,type:'project.create-pr'};
  return null;
 });
 const inspected=await fixture.publish.inspectOperation('project','thread');
 expect(inspected?.steps).toMatchObject({push:{state:'confirmed'},pr:{state:'confirmed'}});
 expect(inspected?.result).toMatchObject({url:createdPull.url,number:12,head,repo:'example/fixture'});
});
it('keeps push uncertain when the remote moved after the write',async()=>{
 // The remote ref exists but does not match the publish head: either the push
 // never landed and someone else pushed, or it landed and was overwritten.
 // Genuinely ambiguous — never guess in either direction.
 const fixture=await serviceFixture();
 fixture.store.internal('test.seed',null,()=>fixture.store.put('workspacePublish',validRequest.id,'thread',{
  id:validRequest.id,owner:{projectId:'project',threadId:'thread'},createdAt:'2026-01-01T00:00:00.000Z',request:validRequest,
  steps:{commit:{state:'confirmed',head},push:{state:'uncertain',error:{code:'ACTION_UNCERTAIN',message:'x'}},pr:{state:'uncertain',error:{code:'ACTION_UNCERTAIN',message:'x'}},link:{state:'not-started'}},
 }));
 vi.mocked(fixture.probeRemoteRef).mockImplementation(async()=>({state:'found' as const,sha:next}));
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:pr')return{status:'started' as const,type:'project.create-pr'};
  return null;
 });
 const inspected=await fixture.publish.inspectOperation('project','thread');
 expect(inspected?.steps.push.state).toBe('uncertain');
 expect(inspected?.steps.pr.state).toBe('uncertain');
});
it('recovers a confirmed pull request outcome and result from the journal',async()=>{
 const fixture=await serviceFixture({status:[status({files:[]}),status({files:[],head:next,revision:nextRevision})]});
 const execute=vi.mocked(fixture.outcomes.execute);
 execute.mockImplementation(async(_project:string,input:unknown)=>{
  const id=(input as {id:string}).id;
  if(id==='publish-1:pr')return{state:'uncertain' as const};
  return confirmedReceipt(id);
 });
 const operation=await fixture.publish.execute('project',validRequest);
 expect(operation.steps).toMatchObject({commit:{state:'not-applied'},push:{state:'uncertain'},pr:{state:'uncertain'},link:{state:'not-started'}});
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:pr')return{status:'confirmed' as const,type:'project.create-pr',result:createdPull};
  return null;
 });
 const inspected=await fixture.publish.inspectOperation('project','thread');
 expect(inspected?.steps).toMatchObject({push:{state:'confirmed'},pr:{state:'confirmed'}});
 expect(inspected?.result).toMatchObject({url:createdPull.url,number:12,repo:'example/fixture'});
 // Resume now links the recovered result without re-executing the confirmed envelope.
 // A clean tree never moved: the branch head and revision still match the review.
 const statuses=[status({files:[]})];
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>statuses[0]);
 execute.mockClear();
 const resumed=await fixture.publish.execute('project',validRequest);
 expect(resumed.steps.link.state).toBe('confirmed');
 expect(execute).not.toHaveBeenCalled();
 expect(fixture.store.get('linkedPullRequest',JSON.stringify(['project','thread','example/fixture',12]))).toMatchObject({repo:'example/fixture'});
});
it('resolves the link step by observing the durable linked record',async()=>{
 const fixture=await serviceFixture({status:[status({files:[]}),status({files:[],head:next,revision:nextRevision})]});
 vi.mocked(fixture.outcomes.execute).mockImplementation(async(_project:string,input:unknown)=>{
  const id=(input as {id:string}).id;
  return confirmedReceipt(id,id.endsWith(':pr')?createdPull:{});
 });
 vi.mocked(fixture.github.details).mockRejectedValueOnce(Error('host interrupted after the record write'));
 const operation=await fixture.publish.execute('project',validRequest);
 expect(operation.steps.link.state).toBe('uncertain');
 const inspected=await fixture.publish.inspectOperation('project','thread');
 expect(inspected?.steps.link.state).toBe('not-applied');
});

it('adopts a started journal as uncertain instead of blindly retrying the write',async()=>{
 // Crash mid-push: the journal proves the write began while the operation steps
 // still read not-started. Resume must adopt the uncertainty — retrying under a
 // fresh generation could repeat a write that already reached GitHub.
 const fixture=await serviceFixture();
 fixture.store.internal('test.seed',null,()=>fixture.store.put('workspacePublish',validRequest.id,'thread',{
  id:validRequest.id,owner:{projectId:'project',threadId:'thread'},createdAt:'2026-01-01T00:00:00.000Z',request:validRequest,
  steps:{commit:{state:'confirmed',head},push:{state:'not-started'},pr:{state:'not-started'},link:{state:'not-started'}},
 }));
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:pr')return{status:'started' as const,type:'project.create-pr'};
  return null;
 });
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>status({files:[],head}));
 const execute=vi.mocked(fixture.outcomes.execute);execute.mockClear();
 const operation=publishOperationV1Schema.parse(await fixture.publish.execute('project',validRequest));
 expect(operation.steps).toMatchObject({push:{state:'uncertain'},pr:{state:'uncertain'}});
 expect(execute).not.toHaveBeenCalled();
});

it('adopts a journal-confirmed commit and resumes past the moved head',async()=>{
 // Crash after the commit journal confirmed but before the step write: the head
 // moved because our own commit landed, so validation must adopt the journal
 // truth rather than read the advance as unreviewed drift.
 const fixture=await serviceFixture();
 fixture.store.internal('test.seed',null,()=>fixture.store.put('workspacePublish',validRequest.id,'thread',{
  id:validRequest.id,owner:{projectId:'project',threadId:'thread'},createdAt:'2026-01-01T00:00:00.000Z',request:validRequest,
  steps:{commit:{state:'not-started'},push:{state:'not-started'},pr:{state:'not-started'},link:{state:'not-started'}},
 }));
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:stage')return{status:'confirmed' as const,type:'project.stage'};
  if(id==='publish-1:commit')return{status:'confirmed' as const,type:'project.commit',result:{head:next}};
  return null;
 });
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>status({files:[],head:next,revision:nextRevision}));
 vi.mocked(fixture.outcomes.execute).mockImplementation(async(_project:string,input:unknown)=>{
  const id=(input as {id:string}).id;
  return confirmedReceipt(id,id.endsWith(':pr')?createdPull:{});
 });
 const operation=publishOperationV1Schema.parse(await fixture.publish.execute('project',validRequest));
 expect(operation.steps).toMatchObject({commit:{state:'confirmed'},push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'confirmed'}});
 // The commit envelope never re-executed: only the pull request step ran.
 expect(vi.mocked(fixture.outcomes.execute).mock.calls.map(([,input])=>(input as {id:string}).id)).toEqual(['publish-1:pr']);
});

it('refuses to continue when the staged content changed after the review',async()=>{
 // The stage journal explains index drift, but the commit envelope pinned the
 // exact post-staging revision: a later edit or restage must never publish.
 const fixture=await uncertainFixture({status:'prepared',type:'project.commit'});
 await fixture.publish.inspectOperation('project','thread');
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>status({revision:'e'.repeat(64),files:[file('src/app.ts',{index:'M',worktree:' ',staged:true}),file('notes.txt',{index:'A',worktree:' ',staged:true})]}));
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:stage')return{status:'confirmed' as const,type:'project.stage'};
  if(id==='publish-1:commit')return{status:'prepared' as const,type:'project.commit',revision:stagedRevision};
  return null;
 });
 const execute=vi.mocked(fixture.outcomes.execute);execute.mockClear();
 await expect(fixture.publish.execute('project',validRequest)).rejects.toMatchObject({code:'REVISION_CHANGED'});
 expect(execute).not.toHaveBeenCalled();
});

it('refuses crash-before-commit resume when the staged content mutated before any commit envelope exists',async()=>{
 // Crash window: staging journaled confirmed but the host died before the
 // commit envelope was created. The confirmed stage outcome's post-stage
 // revision is the only exact evidence; content mutated after the interruption
 // must never be committed and pushed by the recovery.
 const fixture=await uncertainFixture({status:'prepared',type:'project.commit'});
 await fixture.publish.inspectOperation('project','thread');
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>status({revision:'e'.repeat(64),files:[file('src/app.ts',{index:'M',worktree:' ',staged:true}),file('notes.txt',{index:'A',worktree:' ',staged:true})]}));
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:stage')return{status:'confirmed' as const,type:'project.stage',result:{revision:stagedRevision}};
  return null;
 });
 const execute=vi.mocked(fixture.outcomes.execute);execute.mockClear();
 await expect(fixture.publish.execute('project',validRequest)).rejects.toMatchObject({code:'REVISION_CHANGED'});
 expect(execute).not.toHaveBeenCalled();
});

it('refuses crash-before-commit resume when no exact post-stage evidence exists',async()=>{
 // A confirmed stage journal without its post-stage status result cannot bind
 // the resume: refuse rather than commit whatever the mutable worktree holds.
 const fixture=await uncertainFixture({status:'prepared',type:'project.commit'});
 await fixture.publish.inspectOperation('project','thread');
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>status({revision:stagedRevision,files:[file('src/app.ts',{index:'M',worktree:' ',staged:true}),file('notes.txt',{index:'A',worktree:' ',staged:true})]}));
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:stage')return{status:'confirmed' as const,type:'project.stage'};
  return null;
 });
 const execute=vi.mocked(fixture.outcomes.execute);execute.mockClear();
 await expect(fixture.publish.execute('project',validRequest)).rejects.toMatchObject({code:'REVISION_CHANGED'});
 expect(execute).not.toHaveBeenCalled();
});

it('resumes the crash-before-commit window bound to the confirmed stage outcome evidence',async()=>{
 // Positive control for the same window: intact staged content matching the
 // stage outcome's post-stage revision resumes and completes normally.
 const fixture=await uncertainFixture({status:'prepared',type:'project.commit'});
 await fixture.publish.inspectOperation('project','thread');
 const staged=status({revision:stagedRevision,files:[file('src/app.ts',{index:'M',worktree:' ',staged:true}),file('notes.txt',{index:'A',worktree:' ',staged:true})]});
 const statuses=[staged,staged,status({files:[],head:next,revision:nextRevision})];
 let index=0;
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>statuses[Math.min(index++,statuses.length-1)]!);
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:stage')return{status:'confirmed' as const,type:'project.stage',result:{revision:stagedRevision}};
  return null;
 });
 vi.mocked(fixture.outcomes.execute).mockImplementation(async(_project:string,input:unknown)=>{
  const id=(input as {id:string}).id;
  return confirmedReceipt(id,id.endsWith(':pr')?createdPull:{});
 });
 vi.mocked(fixture.outcomes.execute).mockClear();
 const resumed=publishOperationV1Schema.parse(await fixture.publish.execute('project',validRequest));
 // No commit envelope ever existed, so the first-generation commit id is used.
 expect(vi.mocked(fixture.outcomes.execute).mock.calls.map(([,input])=>(input as {id:string}).id)).toEqual(['publish-1:commit','publish-1:pr']);
 expect(resumed.steps).toMatchObject({commit:{state:'confirmed'},push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'confirmed'}});
});

it('fences recovered commits: an inspect-resolved commit refuses later unreviewed heads',async()=>{
 // Recovery adoption must carry the produced head, or resume would push commits
 // the approval never covered.
 const fixture=await uncertainFixture({status:'confirmed',type:'project.commit',result:{head:next}});
 const inspected=await fixture.publish.inspectOperation('project','thread');
 expect(inspected?.steps.commit).toMatchObject({state:'confirmed',head:next});
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>status({files:[],head:'f'.repeat(40),revision:nextRevision}));
 const execute=vi.mocked(fixture.outcomes.execute);execute.mockClear();
 await expect(fixture.publish.execute('project',validRequest)).rejects.toMatchObject({code:'REVISION_CHANGED'});
 expect(execute).not.toHaveBeenCalled();
});

it('fences recovered commits: crash adoption refuses later unreviewed heads before any pull request write',async()=>{
 const fixture=await serviceFixture();
 fixture.store.internal('test.seed',null,()=>fixture.store.put('workspacePublish',validRequest.id,'thread',{
  id:validRequest.id,owner:{projectId:'project',threadId:'thread'},createdAt:'2026-01-01T00:00:00.000Z',request:validRequest,
  steps:{commit:{state:'not-started'},push:{state:'not-started'},pr:{state:'not-started'},link:{state:'not-started'}},
 }));
 vi.mocked(fixture.outcomes.journaled).mockImplementation((_project:string,_thread:string,id:string)=>{
  if(id==='publish-1:stage')return{status:'confirmed' as const,type:'project.stage'};
  if(id==='publish-1:commit')return{status:'confirmed' as const,type:'project.commit',result:{head:next}};
  return null;
 });
 // The branch advanced beyond the recovered publish commit.
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>status({files:[],head:'f'.repeat(40),revision:nextRevision}));
 const execute=vi.mocked(fixture.outcomes.execute);execute.mockClear();
 await expect(fixture.publish.execute('project',validRequest)).rejects.toMatchObject({code:'REVISION_CHANGED'});
 expect(execute).not.toHaveBeenCalled();
});

it('completes the metadata-only link after legitimate later branch movement once push and PR are confirmed',async()=>{
 // With commit, push and PR all confirmed, no content write remains: the
 // produced-head fence must not block the link record after the user advances
 // the branch, while the pull request identity validation still binds.
 const fixture=await serviceFixture();
 fixture.store.internal('test.seed',null,()=>fixture.store.put('workspacePublish',validRequest.id,'thread',{
  id:validRequest.id,owner:{projectId:'project',threadId:'thread'},createdAt:'2026-01-01T00:00:00.000Z',request:validRequest,
  steps:{commit:{state:'confirmed',head:next},push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'not-started'}},
  result:{url:createdPull.url,number:12,head:next,repo:'example/fixture'},
 }));
 // The branch advanced beyond the recovered publish commit after the draft PR existed.
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>status({files:[],head:'f'.repeat(40),revision:nextRevision}));
 const execute=vi.mocked(fixture.outcomes.execute);execute.mockClear();
 const operation=await fixture.publish.execute('project',validRequest);
 expect(operation.steps.link.state).toBe('confirmed');
 expect(execute).not.toHaveBeenCalled();
 expect(fixture.github.details).toHaveBeenCalled();
 expect(fixture.store.get('linkedPullRequest',JSON.stringify(['project','thread','example/fixture',12]))).toMatchObject({repo:'example/fixture'});
});

it('still fences branch advancement while a content write remains unfinished',async()=>{
 // Same shape as the link-only case, but with push/pr unfinished: the resume
 // could still push, so the produced-head fence must refuse the moved branch.
 const fixture=await serviceFixture();
 fixture.store.internal('test.seed',null,()=>fixture.store.put('workspacePublish',validRequest.id,'thread',{
  id:validRequest.id,owner:{projectId:'project',threadId:'thread'},createdAt:'2026-01-01T00:00:00.000Z',request:validRequest,
  steps:{commit:{state:'confirmed',head:next},push:{state:'not-started'},pr:{state:'not-started'},link:{state:'not-started'}},
 }));
 vi.mocked(fixture.projects.gitStatus).mockImplementation(async()=>status({files:[],head:'f'.repeat(40),revision:nextRevision}));
 const execute=vi.mocked(fixture.outcomes.execute);execute.mockClear();
 await expect(fixture.publish.execute('project',validRequest)).rejects.toMatchObject({code:'REVISION_CHANGED'});
 expect(execute).not.toHaveBeenCalled();
});

it('keeps a journal-confirmed commit uncertain when the produced-head evidence is missing',async()=>{
 const fixture=await uncertainFixture({status:'confirmed',type:'project.commit'});
 const inspected=await fixture.publish.inspectOperation('project','thread');
 expect(inspected?.steps.commit.state).toBe('uncertain');
});
