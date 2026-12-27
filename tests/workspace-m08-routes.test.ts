import {afterEach,expect,it,vi} from 'vitest';
import Fastify from 'fastify';
import {readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {workspaceOwnerScope} from '../packages/workspace/edit-journal.ts';
import {registerWorkspaceHost} from '../apps/server/workspace-host.ts';
import {registerWorkspaceRoutes} from '../apps/server/workspace-routes.ts';
import type {Service} from '../packages/core/service.ts';
import type {TerminalHost} from '../packages/workspace/terminal.ts';
import type {GitHubTools} from '../packages/workspace/github.ts';
import {execFileSync} from 'node:child_process';
import {gitProjectFixture} from './fixtures/git-project.ts';
import {HarnessError} from '../packages/contracts/index.ts';
import {z} from 'zod';

afterEach(()=>{vi.restoreAllMocks();});

async function fixture(){
 const app=Fastify();
 app.setErrorHandler((error,_request,reply)=>{
  const known=error instanceof HarnessError,malformed=error instanceof z.ZodError;
  const code=known?error.code:malformed?'INVALID_INPUT':'HOST_ERROR';
  const status=code==='NOT_FOUND'?404:['CAPABILITY_DENIED','AUTH_REQUIRED'].includes(code)?403:known||malformed?400:500;
  const details=known?(error as HarnessError).details:undefined;
  reply.code(status).send({error:{code,message:(error as Error).message,...(details?{details}:{})}});
 });
 const {store,tools:projects,projectId}=await gitProjectFixture('gen-m08-routes-',{beforeClose:()=>app.close()});
 const thread={id:'main',title:'Main',projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'ready' as const,epoch:0,runId:null,modelId:null,sessionPath:null,kind:'main' as const};
 store.internal('fixture',null,()=>store.put('thread',thread.id,thread.id,thread));
 await projects.prepareWorkspace(thread);
 const bound=await projects.binding(projectId,thread.id),owner=workspaceOwnerScope(projectId,thread.id,bound.workspace);
 const service={store} as Service;
 registerWorkspaceHost(service,{projects,terminals:{dispose:async()=>{}} as TerminalHost,github:{details:async()=>({}),list:async()=>({}),repo:async()=>({}),auth:{},comparison:async()=>({}),comparisonFile:async()=>({})} as unknown as GitHubTools});
 registerWorkspaceRoutes(app,service);
 return{app,store,projects,projectId,threadId:thread.id,managed:bound.path,owner};
}

it.runIf(process.platform === 'win32')('save route captures current changed files as an explicit user save point and reports truthful coverage',async()=>{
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

it.runIf(process.platform === 'win32')('a panel discard restores the file and leaves its edit in a checkpoint',async()=>{
 const f=await fixture(),original=await readFile(join(f.managed,'one.txt'),'utf8');await writeFile(join(f.managed,'one.txt'),'unsaved work\n');
 const status=await f.projects.gitStatus(f.projectId,f.threadId);
 const response=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/actions',payload:{id:randomUUID(),type:'discard',threadId:f.threadId,payload:{paths:['one.txt'],revision:status.revision,expectedHead:status.head}}});
 expect(response.statusCode).toBe(200);
 expect((await readFile(join(f.managed,'one.txt'),'utf8')).trim()).toBe(original.trim());
 const list=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/checkpoints/list',payload:{owner:f.owner,threadId:f.threadId}});
 expect(list.json().items).toHaveLength(1);
 expect(list.json().items[0]).toMatchObject({provenance:{kind:'discard_backup'},capturedCount:1,retention:'AVAILABLE'});
},60000);

it.runIf(process.platform === 'win32')('a panel discard moves a file no checkpoint can hold to the Recycle Bin first',async()=>{
 const f=await fixture(),original=await readFile(join(f.managed,'one.txt'),'utf8'),edited=Buffer.from([0,1,2]),binned:Buffer[]=[];
 f.projects.options.trash=async path=>{binned.push(await readFile(path));await rm(path);};
 await writeFile(join(f.managed,'one.txt'),edited);await writeFile(join(f.managed,'new.bin'),edited);
 for(const path of ['one.txt','new.bin']){
  const status=await f.projects.gitStatus(f.projectId,f.threadId);
  const response=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/actions',payload:{id:randomUUID(),type:'discard',threadId:f.threadId,payload:{paths:[path],revision:status.revision,expectedHead:status.head}}});
  expect(response.statusCode).toBe(200);
 }
 expect(binned).toEqual([edited,edited]);
 expect((await readFile(join(f.managed,'one.txt'),'utf8')).trim()).toBe(original.trim());
 expect((await f.projects.gitStatus(f.projectId,f.threadId)).files).toEqual([]);
},60000);

it.runIf(process.platform === 'win32')('push-scope preflight route omits commit subjects from the response and persisted record',async()=>{
 const f=await fixture();
 const marker='SECRETSUBJ888',token='ghp_'+'B'.repeat(36);
 await writeFile(join(f.managed,'leak.txt'),'token = "'+token+'"\n');
 const git=(...args:string[])=>execFileSync('git',['-C',f.managed,...args],{encoding:'utf8',windowsHide:true}).trim();
 git('add','leak.txt');
 git('commit','-qm',marker+' sensitive subject');
 const sha=git('rev-parse','HEAD');
 const response=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/secret-scan',payload:{threadId:f.threadId,scope:'push'}});
 expect(response.statusCode).toBe(200);
 const body=response.json();
 expect(body.scanId).toBeTruthy();
 const finding=body.result.findings.find((row:{path:string})=>row.path==='leak.txt');
 expect(finding).toBeTruthy();
 expect(finding.commit.sha).toBe(sha);
 expect(JSON.stringify(body)).not.toContain(marker);
 expect(JSON.stringify(body)).not.toContain(token);
 const records=f.store.all('workspaceSecretScan');
 expect(records.length).toBeGreaterThan(0);
 expect(JSON.stringify(records)).not.toContain(marker);
 expect(JSON.stringify(records)).toContain(sha);
},60000);

it.runIf(process.platform === 'win32')('push-scope preflight scans merge resolutions but not already-inherited content',async()=>{
 const f=await fixture();
 const inherited='ghp_'+'C'.repeat(36),resolution='ghp_'+'D'.repeat(36);
 const git=(...args:string[])=>execFileSync('git',['-C',f.managed,...args],{encoding:'utf8',windowsHide:true}).trim();
 // An outgoing feature commit carries its own secret; it is scanned as itself.
 await writeFile(join(f.managed,'inherited.txt'),'token = "'+inherited+'"'+'\n'+'');
 git('add','inherited.txt');
 git('commit','-qm','feature work');
 // Branch and merge with a conflict resolution that introduces a second secret.
 git('checkout','-qb','scan-merge-side');
 await writeFile(join(f.managed,'conflict.txt'),'side version'+'\n'+'');
 git('add','conflict.txt');
 git('commit','-qm','side work');
 git('checkout','-q','-');
 await writeFile(join(f.managed,'conflict.txt'),'main version'+'\n'+'');
 git('add','conflict.txt');
 git('commit','-qm','main work');
 try{git('merge','--no-ff','scan-merge-side','-m','merge it');}catch{/* conflict expected */}
 await writeFile(join(f.managed,'conflict.txt'),'token = "'+resolution+'"'+'\n'+'');
 git('add','conflict.txt');
 git('commit','-qm','merge it');
 const response=await f.app.inject({method:'POST',url:'/api/projects/'+f.projectId+'/secret-scan',payload:{threadId:f.threadId,scope:'push'}});
 expect(response.statusCode).toBe(200);
 const body=response.json();
 const paths=body.result.findings.map((row:{path:string})=>row.path);
 // The resolution-introduced secret is found (merge evasion stays closed)...
 expect(paths).toContain('conflict.txt');
 // ...and the feature commit's own secret is found through its own commit.
 expect(paths).toContain('inherited.txt');
 // No finding duplicates inherited lines as merge-introduced content: exactly one per file.
 expect(paths.filter((p:string)=>p==='inherited.txt').length).toBe(1);
 expect(paths.filter((p:string)=>p==='conflict.txt').length).toBe(1);
},60000);
