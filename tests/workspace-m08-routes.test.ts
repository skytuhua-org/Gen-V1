import {afterEach,expect,it,vi} from 'vitest';
import Fastify from 'fastify';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../packages/storage/store.ts';
import {ProjectTools} from '../packages/workspace/tools.ts';
import {workspaceOwnerScope} from '../packages/workspace/edit-journal.ts';
import {registerWorkspaceHost} from '../apps/server/workspace-host.ts';
import {registerWorkspaceRoutes} from '../apps/server/workspace-routes.ts';
import {__setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
import type {Service} from '../packages/core/service.ts';
import type {TerminalHost} from '../packages/workspace/terminal.ts';
import type {GitHubTools} from '../packages/workspace/github.ts';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{vi.restoreAllMocks();__setCapabilityFlagForTests('workspace.checkpointsV1',undefined);__setCapabilityFlagForTests('workspace.restoreV1',undefined);__setCapabilityFlagForTests('workspace.provenanceV1',undefined);for(const close of cleanup.splice(0).reverse())await close();});

async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'gen-m08-routes-')),source=join(root,'source');await mkdir(source);
 const git=(...args:string[])=>execFileSync('git',['-C',source,...args],{windowsHide:true,encoding:'utf8'}).trim();
 git('init');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
 await writeFile(join(source,'one.txt'),'one\n');git('add','.');git('commit','-m','Initial');
 const store=new Store(join(root,'data')),projects=new ProjectTools(store);
 const connected=await projects.connect({id:randomUUID(),type:'workspace.project.connect',payload:{name:'Fixture',path:source}}),projectId=(connected.result as {projects:{id:string}[]}).projects[0]!.id;
 const thread={id:'main',title:'Main',projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'ready' as const,epoch:0,runId:null,modelId:null,sessionPath:null,kind:'main' as const};
 store.internal('fixture',null,()=>store.put('thread',thread.id,thread.id,thread));
 await projects.prepareWorkspace(thread);
 const bound=await projects.binding(projectId,thread.id),owner=workspaceOwnerScope(projectId,thread.id,bound.workspace);
 const app=Fastify(),service={store} as Service;
 registerWorkspaceHost(service,{projects,terminals:{dispose:async()=>{}} as TerminalHost,github:{details:async()=>({}),list:async()=>({}),repo:async()=>({}),auth:{},comparison:async()=>({}),comparisonFile:async()=>({})} as unknown as GitHubTools});
 registerWorkspaceRoutes(app,service);
 cleanup.push(async()=>{await app.close();await projects.dispose();store.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
 return{app,store,projects,projectId,threadId:thread.id,managed:bound.path,owner};
}

it.runIf(process.platform === 'win32')('save route captures current changed files as an explicit user save point and reports truthful coverage',async()=>{
 __setCapabilityFlagForTests('workspace.checkpointsV1',true);
 const f=await fixture();await writeFile(join(f.managed,'one.txt'),'changed\n');await writeFile(join(f.managed,'binary.dat'),Buffer.from([0,1]));
 const response=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/checkpoints/save',payload:{owner:f.owner,threadId:f.threadId,label:'My save point'}});
 expect(response.statusCode).toBe(200);
 expect(response.headers['cache-control']).toBe('no-store');
 const saved=response.json();
 expect(saved).toMatchObject({label:'My save point',provenance:{kind:'user_savepoint'},retention:'AVAILABLE'});
 expect(saved.files.map((file:{path:string})=>file.path)).toEqual(['one.txt']);
 expect(saved.exclusions).toEqual([{path:'binary.dat',reason:'binary'}]);
 const list=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/checkpoints/list',payload:{owner:f.owner,threadId:f.threadId}});
 expect(list.statusCode).toBe(200);
 expect(list.json().items[0]).toMatchObject({fileCount:2,capturedCount:1,excludedCount:1,retention:'AVAILABLE',sourceCut:saved.sourceCut,revision:saved.sourceCut});
 const foreign=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/checkpoints/save',payload:{owner:{...f.owner,binding:'0'.repeat(64)},threadId:f.threadId}});
 expect(foreign.statusCode).not.toBe(200);
},60000);

it.runIf(process.platform === 'win32')('selective preview and commit routes connect exact hunk selection to the managed worktree',async()=>{
 __setCapabilityFlagForTests('workspace.provenanceV1',true);
 const f=await fixture();await writeFile(join(f.managed,'one.txt'),'one\ntwo\n');
 const previewResponse=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/selective/preview',payload:{owner:f.owner,threadId:f.threadId}});
 expect(previewResponse.statusCode).toBe(200);
 const preview=previewResponse.json();
 expect(preview).toMatchObject({managedWorktreeId:f.owner.workingCopyId,branch:expect.any(String),expectedHead:expect.stringMatching(/^[a-f0-9]{40}$/)});
 expect(preview.candidates).toHaveLength(1);
 expect(preview.candidates[0]).toMatchObject({path:'one.txt',index:0,attribution:'unattributed',requiresExplicitSelection:true});
 const selection=[{path:preview.candidates[0].path,index:0,digest:preview.candidates[0].digest}];
 const unapproved=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/selective/commit',payload:{owner:f.owner,threadId:f.threadId,expectedHead:preview.expectedHead,selectedHunks:selection,message:'Select one hunk',approvalId:randomUUID()}});
 expect(unapproved.statusCode).not.toBe(200);
 const approval=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/selective/approve',payload:{owner:f.owner,threadId:f.threadId,expectedHead:preview.expectedHead,branch:preview.branch,selectedHunks:selection,message:'Select one hunk'}});
 expect(approval.statusCode).toBe(200);
 const wrongMessage=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/selective/commit',payload:{owner:f.owner,threadId:f.threadId,expectedHead:preview.expectedHead,selectedHunks:selection,message:'Changed after approval',approvalId:approval.json().approvalId}});
 expect(wrongMessage.statusCode).not.toBe(200);
 const commit=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/selective/commit',payload:{owner:f.owner,threadId:f.threadId,expectedHead:preview.expectedHead,selectedHunks:selection,message:'Select one hunk',approvalId:approval.json().approvalId}});
 expect(commit.statusCode).toBe(200);
 expect(commit.json()).toMatchObject({applied:true,head:expect.stringMatching(/^[a-f0-9]{40}$/)});
 expect(commit.json().head).not.toBe(preview.expectedHead);
 expect(await readFile(join(f.managed,'one.txt'),'utf8')).toBe('one\ntwo\n');
 const stale=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/selective/commit',payload:{owner:f.owner,threadId:f.threadId,expectedHead:preview.expectedHead,selectedHunks:[{path:preview.candidates[0].path,index:0,digest:preview.candidates[0].digest}],message:'Retry stale selection',approvalId:randomUUID()}});
 expect(stale.statusCode).not.toBe(200);
},60000);
