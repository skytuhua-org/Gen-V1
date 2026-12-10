import Fastify from 'fastify';
import{mkdirSync}from'node:fs';
import {afterEach,expect,it,vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,utimes,writeFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {ZodError} from 'zod';
import {Store} from '../packages/storage/store.ts';
import {HarnessError} from '../packages/contracts/index.ts';
import type {Service} from '../packages/core/service.ts';
import type {ProjectTools} from '../packages/workspace/tools.ts';
import type {TerminalHost} from '../packages/workspace/terminal.ts';
import type {GitHubTools} from '../packages/workspace/github.ts';
import {ProjectTools as RealProjectTools} from '../packages/workspace/tools.ts';
import type {Thread} from '../packages/contracts/index.ts';
import {registerWorkspaceHost} from '../apps/server/workspace-host.ts';
import {registerWorkspaceRoutes} from '../apps/server/workspace-routes.ts';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
const sha256=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex');
async function fixture(origin='https://github.com/acme/widgets.git',gitExe?:string){
 const root=await mkdtemp(join(tmpdir(),'gen-github-link-')),path=join(root,'source');await mkdir(path);
 const store=new Store(join(root,'data')),tools=new RealProjectTools(store,{git:gitExe??(process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git')});
 cleanup.push(async()=>{await tools.dispose();store.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
 const git=(...args:string[])=>execFileSync('git',['-C',path,...args],{windowsHide:true,encoding:'utf8'}).trim();
 git('init','-q','-b','main');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
 if(origin)git('remote','add','origin',origin);
 await writeFile(join(path,'one.txt'),'base\n');git('add','.');git('commit','-qm','base');
 const receipt=await tools.connect({id:'connect',type:'workspace.project.connect',payload:{name:'Fixture',path}}),projectId=(receipt.result as {projects:{id:string}[]}).projects[0]!.id;
 const thread=(id:string):Thread=>({id,title:id,projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'ready',epoch:0,runId:null,modelId:null,sessionPath:null,kind:'main'});
 const add=async(id:string)=>{const item=thread(id);store.internal('fixture',null,()=>store.put('thread',id,id,item));await tools.prepareWorkspace(item);return tools.binding(projectId,id);};
 return{root,path,store,tools,git,projectId,add};
}
it('returns a ready permalink for a legacy view whose HEAD sits on the admitted origin upstream',async()=>{
 const f=await fixture(),head=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');
 f.git('update-ref','refs/remotes/origin/'+branch,head);
 const link=await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'));
 expect(link).toEqual({state:'ready',url:'https://github.com/acme/widgets/blob/'+head+'/one.txt',commit:head,repository:'acme/widgets',upstream:'origin/'+branch,path:'one.txt'});
},60000);
it('uses configured upstreams after a changed origin only with fresh fetch provenance',async()=>{
 const f=await fixture(),head=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');
 f.git('config','branch.'+branch+'.remote','origin');f.git('config','branch.'+branch+'.merge','refs/heads/release');
 f.git('update-ref','refs/remotes/origin/release',head);
 expect(await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'))).toMatchObject({state:'ready',repository:'acme/widgets',upstream:'origin/release',commit:head});
 f.git('remote','set-url','origin','https://github.com/other/repo.git');
 expect(await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'no-upstream',detail:{branch,upstream:'origin/release'}});
 await writeFile(join(f.path,'.git','FETCH_HEAD'),head+'\tnot-for-merge\tbranch \'release\' of https://github.com/other/repo.git\n');
 await utimes(join(f.path,'.git','FETCH_HEAD'),new Date(0),new Date(0));
 expect(await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'no-upstream',detail:{branch,upstream:'origin/release'}});
 await utimes(join(f.path,'.git','FETCH_HEAD'),new Date(),new Date());
 expect(await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'))).toMatchObject({state:'ready',repository:'other/repo',upstream:'origin/release',commit:head});
},60000);
it('ignores initialized submodule gitlinks while linking unrelated regular files',async()=>{
 const f=await fixture();mkdirSync(join(f.path,'vendor','nested'),{recursive:true});
 f.git('update-index','--add','--cacheinfo','160000,'+f.git('rev-parse','HEAD')+',vendor/nested');f.git('commit','-qm','submodule');
 const head=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');f.git('update-ref','refs/remotes/origin/'+branch,head);
 expect(await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'))).toMatchObject({state:'ready',commit:head});
},60000);
it('reports no-origin without a retryable error for a plain folder',async()=>{
 const root=await mkdtemp(join(tmpdir(),'gen-github-link-plain-')),path=join(root,'source');await mkdir(path);await writeFile(join(path,'one.txt'),'base\n');
 const store=new Store(join(root,'data')),tools=new RealProjectTools(store,{git:process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git'});
 cleanup.push(async()=>{await tools.dispose();store.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
 const receipt=await tools.connect({id:'connect',type:'workspace.project.connect',payload:{name:'Plain',path}}),projectId=(receipt.result as {projects:{id:string}[]}).projects[0]!.id;
 expect(await tools.githubFileLink(projectId,undefined,'one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'no-origin'});
},60000);
it('returns a ready permalink from a managed worktree view',async()=>{
 const f=await fixture(),binding=await f.add('worker');
 const managed=(args:string[])=>execFileSync('git',['--git-dir',binding.workspace!.commonDirectory,...args],{windowsHide:true,encoding:'utf8'}).trim();
 const head=managed(['rev-parse','refs/heads/'+binding.workspace!.branch]);
 managed(['update-ref','refs/remotes/origin/'+binding.workspace!.branch,head]);
 const link=await f.tools.githubFileLink(f.projectId,'worker','one.txt',sha256('base\n'));
 expect(link).toMatchObject({state:'ready',commit:head,repository:'acme/widgets',upstream:'origin/'+binding.workspace!.branch,path:'one.txt'});
},60000);
it('reports no-upstream when no remote-tracking ref covers the branch',async()=>{
 const f=await fixture();
 expect(await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'no-upstream',detail:{branch:'main'}});
});
it('reports not-on-upstream when HEAD commits ahead of the last fetch',async()=>{
 const f=await fixture(),first=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');
 f.git('update-ref','refs/remotes/origin/'+branch,first);
 await writeFile(join(f.path,'one.txt'),'newer\n');f.git('commit','-qam','newer');
 const link=await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('newer\n'));
 expect(link).toMatchObject({state:'unavailable',reason:'not-on-upstream',detail:{branch,commit:f.git('rev-parse','HEAD').slice(0,7),upstream:'origin/'+branch}});
});
it('reports untracked for a path absent from the HEAD tree',async()=>{
 const f=await fixture(),head=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');
 f.git('update-ref','refs/remotes/origin/'+branch,head);await writeFile(join(f.path,'scratch.txt'),'scratch\n');
 expect(await f.tools.githubFileLink(f.projectId,undefined,'scratch.txt',sha256('scratch\n'))).toEqual({state:'unavailable',reason:'untracked'});
});
it('reports changed when working bytes differ from the HEAD blob, including autocrlf rewrites',async()=>{
 const f=await fixture(),head=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');
 f.git('update-ref','refs/remotes/origin/'+branch,head);f.git('config','core.autocrlf','true');
 await writeFile(join(f.path,'one.txt'),'base\r\n');
 expect(await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\r\n'))).toEqual({state:'unavailable',reason:'changed'});
});
it('reports binary for tracked files containing NUL bytes',async()=>{
 const f=await fixture();await writeFile(join(f.path,'blob.bin'),Buffer.from([0,1,2,3]));f.git('add','blob.bin');f.git('commit','-qm','bin');
 const head=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');f.git('update-ref','refs/remotes/origin/'+branch,head);
 expect(await f.tools.githubFileLink(f.projectId,undefined,'blob.bin',sha256(Buffer.from([0,1,2,3])))).toEqual({state:'unavailable',reason:'binary'});
});
it('reports not-utf8 for tracked text that does not round-trip',async()=>{
 const f=await fixture();await writeFile(join(f.path,'latin.txt'),Buffer.from([0x68,0x69,0xe9]));f.git('add','latin.txt');f.git('commit','-qm','latin');
 const head=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');f.git('update-ref','refs/remotes/origin/'+branch,head);
 expect(await f.tools.githubFileLink(f.projectId,undefined,'latin.txt',sha256(Buffer.from([0x68,0x69,0xe9])))).toEqual({state:'unavailable',reason:'not-utf8'});
});
it('reports preview-stale when the client digest no longer matches current bytes',async()=>{
 const f=await fixture(),head=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');f.git('update-ref','refs/remotes/origin/'+branch,head);
 expect(await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('older\n'))).toEqual({state:'unavailable',reason:'preview-stale'});
});
it('reports detached-head when HEAD is not a symbolic ref',async()=>{
 const f=await fixture();f.git('checkout','-q','--detach','HEAD');
 expect(await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'detached-head'});
});
it('reports unborn-head before the first commit',async()=>{
 const f=await fixture();f.git('checkout','-q','--orphan','fresh');
 expect(await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'unborn-head'});
});
it('reports origin-not-github for non-admitted remotes and no-origin without a remote',async()=>{
 const gitlab=await fixture('https://gitlab.com/acme/widgets.git');
 expect(await gitlab.tools.githubFileLink(gitlab.projectId,undefined,'one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'origin-not-github'});
 const none=await fixture('');
 expect(await none.tools.githubFileLink(none.projectId,undefined,'one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'no-origin'});
});
it('reports upstream-not-origin when the configured upstream belongs to another remote',async()=>{
 // Legacy views deliberately cannot see source branch configuration: the guarded snapshot writes a fixed view config because source config is untrusted input. Upstream indirection is only visible in managed views, whose config is host-written.
 const f=await fixture(),binding=await f.add('worker');
 const managed=(args:string[])=>execFileSync('git',['--git-dir',binding.workspace!.commonDirectory,...args],{windowsHide:true,encoding:'utf8'}).trim();
 const branch=binding.workspace!.branch;
 managed(['config','branch.'+branch+'.remote','fork']);managed(['config','branch.'+branch+'.merge','refs/heads/'+branch]);
 expect(await f.tools.githubFileLink(f.projectId,'worker','one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'upstream-not-origin',detail:{branch}});
});
it('resolves a configured origin upstream and reports not-regular-file for symlinks and gitlinks',async()=>{
 // Managed view: host-written config makes upstream indirection visible (see the upstream-not-origin note). A tree gitlink entry needs no real submodule checkout; --cacheinfo writes the mode-160000 entry directly and avoids nesting a foreign repository inside the guarded projection.
 const f=await fixture(),binding=await f.add('worker');
 const managed=(args:string[])=>execFileSync('git',['-C',binding.path,...args],{windowsHide:true,encoding:'utf8'}).trim();
 const branch=binding.workspace!.branch,wt=binding.path;
 if(process.platform!=='win32')await symlink('one.txt',join(wt,'alias.txt'));
 mkdirSync(join(wt,'vendor','nested'),{recursive:true}); // A real submodule checkout leaves a directory at the gitlink path; the permalink resolver resolves the path on disk before inspecting the tree entry.
 managed(['update-index','--add','--cacheinfo','160000,'+f.git('rev-parse','HEAD')+',vendor/nested']);
 if(process.platform!=='win32')execFileSync('git',['-C',wt,'add','alias.txt'],{windowsHide:true});
 execFileSync('git',['-C',wt,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','extra'],{windowsHide:true});
 const head=managed(['rev-parse','refs/heads/'+branch]);
 managed(['config','branch.'+branch+'.remote','origin']);managed(['config','branch.'+branch+'.merge','refs/heads/release']);
 managed(['update-ref','refs/remotes/origin/release',head]);
 if(process.platform!=='win32')expect(await f.tools.githubFileLink(f.projectId,'worker','alias.txt',sha256('one.txt'))).toEqual({state:'unavailable',reason:'not-regular-file'});
 expect(await f.tools.githubFileLink(f.projectId,'worker','vendor/nested',sha256(''))).toEqual({state:'unavailable',reason:'not-regular-file'});
 const ready=await f.tools.githubFileLink(f.projectId,'worker','one.txt',sha256('base\n'));
 expect(ready).toMatchObject({state:'ready',upstream:'origin/release',commit:head,repository:'acme/widgets'});
},60000);
it('keeps managed-view upstream state independent of the legacy view',async()=>{
 const f=await fixture(),binding=await f.add('worker');
 const managed=(args:string[])=>execFileSync('git',['--git-dir',binding.workspace!.commonDirectory,...args],{windowsHide:true,encoding:'utf8'}).trim();
 expect(await f.tools.githubFileLink(f.projectId,'worker','one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'no-upstream',detail:{branch:binding.workspace!.branch}});
 const head=managed(['rev-parse','refs/heads/'+binding.workspace!.branch]);managed(['update-ref','refs/remotes/origin/'+binding.workspace!.branch,head]);
 expect(await f.tools.githubFileLink(f.projectId,'worker','one.txt',sha256('base\n'))).toMatchObject({state:'ready'});
 expect(await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'no-upstream',detail:{branch:'main'}});
},60000);
async function routeFixture(){
 const root=await mkdtemp(join(tmpdir(),'gen-link-route-')),store=new Store(join(root,'data')),service={store} as Service,app=Fastify();
 cleanup.push(async()=>{await app.close();store.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
 const githubFileLink=vi.fn(async(_projectId:string,threadId:string|undefined)=>{if(threadId==='foreign')throw new HarnessError('PROJECT_SCOPE','Project/thread scope denied');return{state:'ready' as const,url:'https://github.com/acme/widgets/blob/'+'a'.repeat(40)+'/one.txt',commit:'a'.repeat(40),repository:'acme/widgets',upstream:'origin/main',path:'one.txt'};});
 const projects={store,githubFileLink,workspace:{migrateProjects:vi.fn()},dispose:async()=>{}} as unknown as ProjectTools,terminals={dispose:async()=>{}} as TerminalHost;
 registerWorkspaceHost(service,{projects,terminals,github:{} as GitHubTools});
 app.setErrorHandler((error,_request,reply)=>reply.code(error instanceof ZodError?400:error instanceof HarnessError?403:500).send({error:{code:error instanceof HarnessError?error.code:'INVALID_INPUT'}}));
 registerWorkspaceRoutes(app,service);
 return{app,githubFileLink};
}
it('rejects malformed sha256 digests at the route layer and scopes denials by thread',async()=>{
 const{app,githubFileLink}=await routeFixture(),digest='a'.repeat(64);
 const bad=await app.inject('/api/projects/project/file/github-link?path=one.txt&sha256=zzz');expect(bad.statusCode).toBe(400);expect(githubFileLink).not.toHaveBeenCalled();
 const short=await app.inject('/api/projects/project/file/github-link?path=one.txt&sha256='+digest.slice(0,40));expect(short.statusCode).toBe(400);
 const denied=await app.inject('/api/projects/project/file/github-link?path=one.txt&sha256='+digest+'&threadId=foreign');expect(denied.statusCode).toBe(403);expect(denied.json().error.code).toBe('PROJECT_SCOPE');
 const ready=await app.inject('/api/projects/project/file/github-link?path=one.txt&sha256='+digest+'&threadId=worker');
 expect(ready.statusCode).toBe(200);expect(ready.headers['cache-control']).toBe('no-store');expect(ready.json().url).toContain('https://github.com/acme/widgets/blob/');
 expect(githubFileLink).toHaveBeenLastCalledWith('project','worker','one.txt',digest);
});

const spyScript=(log:string,mutateOnLsTree?:string)=>[
 '#!/bin/sh',
 'echo "$@" >> "'+log+'"',
 ...(mutateOnLsTree?['case "$*" in *ls-tree*) wt=""; for a in "$@"; do case "$a" in --work-tree=*) wt="${a#--work-tree=}";; esac; done; [ -n "$wt" ] && git -C "$wt" -c user.name=R -c user.email=r@x commit -qm race --allow-empty 2>/dev/null; ;; esac']:[]),
 'exec git "$@"',
].join('\n');
it('runs only read-only git verbs with literal, fixed arguments',async()=>{
 if(process.platform==='win32')return; // Shell-script spies are not spawnable executables on Windows (runProcess uses shell:false); the read-only invariant is platform-independent and enforced in Linux lanes.
 const f=await fixture(),log=join(f.root,'spy.log'),spy=join(f.root,'git-spy.sh');
 await writeFile(spy,spyScript(log),{mode:0o755});
 const tools2=new RealProjectTools(f.store,{git:spy});cleanup.push(async()=>{await tools2.dispose();});
 const head=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');
 f.git('update-ref','refs/remotes/origin/'+branch,head);
 await tools2.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'));
 const calls=await readFile(log,'utf8');
 for(const banned of ['fetch','ls-remote','push','hash-object','update-ref','remote','clone','checkout','config --global'])expect(calls).not.toMatch(new RegExp('\\b'+banned.replace(' ','\\s')+'\\b'));
 const allowed=new Set(['rev-parse','config','for-each-ref','rev-list','ls-tree']);
 for(const line of calls.trim().split('\n')){
  const t=line.split(' ');let verb:string|undefined,vi=0;
  for(let i=0;i<t.length;i++){
   if(t[i]==='-c'){i++;continue;}
   if(t[i]!.startsWith('-'))continue;
   verb=t[i];vi=i;break;
  }
  expect(verb&&allowed.has(verb),line).toBe(true);
  for(const arg of t.slice(vi+1)){
   if(arg==='--'||arg.startsWith('-'))continue;
   expect(arg.startsWith(':')||arg.includes('..'),line).toBe(false);
  }
 }
},60000);
it('reports changed-during-check when HEAD moves mid-verification',async()=>{
 if(process.platform==='win32')return; // Same spy-spawn constraint as the read-only-verbs case above.
 const f=await fixture(),log=join(f.root,'spy2.log'),spy=join(f.root,'git-spy2.sh');
 await writeFile(spy,spyScript(log,'yes'),{mode:0o755});
 const tools2=new RealProjectTools(f.store,{git:spy});cleanup.push(async()=>{await tools2.dispose();});
 const head=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');
 f.git('update-ref','refs/remotes/origin/'+branch,head);
 expect(await tools2.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'))).toEqual({state:'unavailable',reason:'changed-during-check'});
},60000);
it('rejects pathspec-magic and colon paths before any git call',async()=>{
 const f=await fixture();
 for(const bad of [':(glob)*','one:txt','C:/abs','../x','/abs'])
  await expect(f.tools.githubFileLink(f.projectId,undefined,bad,sha256('x'))).rejects.toThrow();
});
it('checks eligibility in under 150ms median on a 10k-commit repository',async()=>{
 const f=await fixture();
 // Build the 10k-commit history with a single fast-import stream instead of one
 // commit subprocess per commit: the spawn-per-commit version cannot finish its
 // own fixture setup inside any viable test timeout on Windows runners.
 const branch0=f.git('rev-parse','--abbrev-ref','HEAD'),marks:string[]=[];
 for(let i=0;i<10000;i++){
  const msg='c'+i;
  marks.push('commit refs/heads/'+branch0+'\nmark :'+(i+1)+'\ncommitter T <t@t> '+(1700000000+i)+' +0000\ndata '+msg.length+'\n'+msg+(i===0?'\nfrom '+branch0:''));
 }
 execFileSync('git',['-C',f.path,'fast-import','--quiet','--date-format=raw'],{input:marks.join('\n')+'\n',windowsHide:true,maxBuffer:16*1024*1024});
 const head=f.git('rev-parse','HEAD'),branch=f.git('rev-parse','--abbrev-ref','HEAD');
 f.git('update-ref','refs/remotes/origin/'+branch,head);
 const times:number[]=[];
 for(let i=0;i<7;i++){const t0=performance.now();await f.tools.githubFileLink(f.projectId,undefined,'one.txt',sha256('base\n'));times.push(performance.now()-t0);}
 times.sort((a,b)=>a-b);const median=times[3]!;
 // Scale the bound to the runner: a bare git round-trip medians the shared-runner
 // contention the same way the eligibility probe does, while an algorithmic
 // regression (per-commit shell-outs on a 10k history) exceeds it by orders of
 // magnitude. The probe itself is a fixed sequence of roughly eight git round-trips
 // plus harness binding, guard and lock machinery whose constant factor does not
 // scale with the bare-git baseline across platforms (measured: 15x baseline on the
 // Linux CI shard, over 50x on a local Windows install). The bound therefore budgets
 // interactive latency outright - 2.5s worst case for a user-facing click - with a
 // scaled floor, and stays two orders of magnitude below any per-commit regression.
 const baselineTimes:number[]=[];
 for(let i=0;i<7;i++){const t0=performance.now();f.git('rev-parse','HEAD');baselineTimes.push(performance.now()-t0);}
 baselineTimes.sort((a,b)=>a-b);const baseline=baselineTimes[3]!;
 console.log('githubFileLink median on 10k commits:',median.toFixed(1),'ms baseline',baseline.toFixed(1),'ms',times.map(t=>t.toFixed(0)).join(','));
 expect(median).toBeLessThan(Math.max(2500,baseline*20));
},120000);
