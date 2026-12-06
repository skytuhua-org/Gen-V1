import {afterEach,expect,it} from 'vitest';
import type{Thread} from '../packages/contracts/index.ts';
import {mkdir,readdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {Store,withBranchMutationGate} from '../packages/storage/store.ts';
import {HarnessError} from '../packages/contracts/index.ts';
import {ProjectTools,discardUnboundWorktree} from '../packages/workspace/tools.ts';
import {moveToRecycleBin} from '../packages/workspace/recycle-bin.ts';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function fixture(){const root=await mkdtemp(join(tmpdir(),'gen-project-')),path=join(root,'repo'),{mkdir}=await import('node:fs/promises');await mkdir(path);const store=new Store(join(root,'data'));const tools=new ProjectTools(store,{git:'C:/Program Files/Git/cmd/git.exe'});cleanup.push(async()=>{await tools.dispose();store.close();await rm(root,{recursive:true,force:true,maxRetries:5});});const git=(...args:string[])=>execFileSync('git',['-C',path,...args],{windowsHide:true,encoding:'utf8'}).trim();git('init');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');await writeFile(join(path,'one.txt'),'first\n');git('add','.');git('commit','-m','Initial');return{root,path,store,tools,git};}
async function managed(){const f=await fixture(),receipt=await f.tools.connect({id:'project',type:'workspace.project.connect',payload:{name:'Fixture',path:f.path}}),projectId=(receipt.result as {projects:{id:string}[]}).projects[0]!.id;
 const thread={id:'main',title:'Main',projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'ready' as const,epoch:0,runId:null,modelId:null,sessionPath:null,kind:'main' as const};
 f.store.internal('fixture',null,()=>f.store.put('thread',thread.id,thread.id,thread));await f.tools.prepareWorkspace(thread);
 const binding=await f.tools.binding(projectId,thread.id),gitm=(...args:string[])=>execFileSync('git',['-C',binding.path,...args],{windowsHide:true,encoding:'utf8'}).trim();
 return{...f,projectId,thread,binding,gitm};}
it('returns the exact connected project id and reuses a canonical folder',async()=>{
 const {root,tools}=await fixture(),folder=join(root,'plain folder');
 await mkdir(folder);
 const connect=(id:string,path:string)=>tools.connect({id,type:'workspace.project.connect',payload:{name:'Same project',path}});
 const first=await connect('connect-folder',folder);
 expect(first.result).toMatchObject({connectedProjectId:expect.any(String)});
 const connected=first.result as {connectedProjectId:string;projects:{id:string;rootPath?:string}[]};
 expect(connected.projects.find(project=>project.id===connected.connectedProjectId)?.rootPath).toBe(await realpath(folder));
 const repeated=await connect('reconnect-folder',folder);
 expect(repeated.result).toMatchObject({connectedProjectId:connected.connectedProjectId,projects:[{id:connected.connectedProjectId}]});
});
it('enrolls a local project and assigns new agents separate real branches and working copies',async()=>{
 const{path,store,tools}=await fixture();const project=await tools.connect({id:'connect',type:'workspace.project.connect',payload:{name:'Fixture',path}});
 const projectId=(project.result as {projects:{id:string}[]}).projects[0]!.id;
 const thread=(id:string)=>({id,title:id,projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'ready' as const,epoch:0,runId:null,modelId:null,sessionPath:null,kind:'main' as const});
 store.internal('fixture',null,()=>{for(const id of ['first','second'])store.put('thread',id,id,thread(id));});
 await Promise.all(['first','second'].map(id=>tools.prepareWorkspace(thread(id))));
 const one=await tools.binding(projectId,'first'),two=await tools.binding(projectId,'second');
 expect(one.path).not.toBe(two.path);expect(one.path).not.toBe(path);
 await writeFile(join(one.path,'one.txt'),'agent one\n');expect(await readFile(join(two.path,'one.txt'),'utf8')).toBe('first\n');expect(await readFile(join(path,'one.txt'),'utf8')).toBe('first\n');
 await tools.prepareWorkspace(store.get('thread','first')!);expect((await tools.binding(projectId,'first')).path).toBe(one.path);
});
it('reports live managed untracked/staged changes and refuses an action against an old revision',async()=>{
 const{path,tools,store}=await fixture(),receipt=await tools.connect({id:'project',type:'workspace.project.connect',payload:{name:'Fixture',path}}),projectId=(receipt.result as {projects:{id:string}[]}).projects[0]!.id;
 const thread={id:'main',title:'Main',projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'ready' as const,epoch:0,runId:null,modelId:null,sessionPath:null,kind:'main' as const};store.internal('fixture',null,()=>store.put('thread',thread.id,thread.id,thread));await tools.prepareWorkspace(thread);const managed=await tools.binding(projectId,thread.id);
 const before=await tools.gitStatus(projectId,thread.id);await writeFile(join(managed.path,'new.txt'),'new\n');
 const after=await tools.gitStatus(projectId,thread.id);expect(after.files.some(item=>item.path==='new.txt'&&item.untracked)).toBe(true);expect(after.revision).not.toBe(before.revision);
 await expect(tools.gitAction(projectId,thread.id,{type:'stage',paths:['new.txt'],revision:before.revision})).rejects.toThrow(/changed|revision/i);
 await tools.gitAction(projectId,thread.id,{type:'stage',paths:['new.txt'],revision:after.revision});expect((await tools.gitStatus(projectId,thread.id)).files.find(item=>item.path==='new.txt')?.staged).toBe(true);
},60000);
async function managedFixture(){const f=await fixture(),receipt=await f.tools.connect({id:'project',type:'workspace.project.connect',payload:{name:'Fixture',path:f.path}}),projectId=(receipt.result as {projects:{id:string}[]}).projects[0]!.id;
 const thread={id:'main',title:'Main',projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'ready' as const,epoch:0,runId:null,modelId:null,sessionPath:null,kind:'main' as const};f.store.internal('fixture',null,()=>f.store.put('thread',thread.id,thread.id,thread));await f.tools.prepareWorkspace(thread);const managed=await f.tools.binding(projectId,thread.id);
 const mgit=(...args:string[])=>execFileSync('git',['-C',managed.path,...args],{windowsHide:true,encoding:'utf8'}).trim();mgit('config','user.name','Fixture');mgit('config','user.email','fixture@example.invalid');
 return{...f,projectId,thread,managed,mgit};}
it('undoes the tip commit in a managed copy and stages its changes without touching the worktree',async()=>{
 const{tools,managed,mgit,projectId,thread}=await managedFixture();
 await writeFile(join(managed.path,'one.txt'),'second\n');await writeFile(join(managed.path,'added.txt'),'added\n');mgit('add','.');mgit('commit','-m','Second subject\n\nBody paragraph.');
 const tip=mgit('rev-parse','HEAD'),parent=mgit('rev-parse','HEAD^');
 // Pre-existing edits: a staged file, an unstaged edit and an untracked file.
 await writeFile(join(managed.path,'staged.txt'),'staged\n');mgit('add','staged.txt');
 await writeFile(join(managed.path,'unstaged.txt'),'unstaged\n');mgit('add','unstaged.txt');await writeFile(join(managed.path,'unstaged.txt'),'unstaged edit\n');
 await writeFile(join(managed.path,'loose.txt'),'untracked\n');
 const indexTree=mgit('write-tree'),worktreeBefore=mgit('ls-files','-s');
 const before=await tools.gitStatus(projectId,thread.id);
 const result=await tools.gitAction(projectId,thread.id,{type:'undo',revision:before.revision}) as {head:string;undo:{undoneHead:string;head:string;message:string}};
 expect(result.undo).toEqual({undoneHead:tip,head:parent,message:'Second subject\n\nBody paragraph.'});
 expect(mgit('rev-parse','HEAD')).toBe(parent);expect(result.head).toBe(parent);
 expect(mgit('write-tree')).toBe(indexTree);expect(mgit('ls-files','-s')).toBe(worktreeBefore);
 expect(await readFile(join(managed.path,'one.txt'),'utf8')).toBe('second\n');expect(await readFile(join(managed.path,'loose.txt'),'utf8')).toBe('untracked\n');
 const after=await tools.gitStatus(projectId,thread.id);
 expect(after.files.find(item=>item.path==='added.txt')?.staged).toBe(true);expect(after.files.find(item=>item.path==='one.txt')?.staged).toBe(true);expect(after.files.find(item=>item.path==='loose.txt')?.untracked).toBe(true);
},60000);
it('blocks undo for remote-tracked, root, merge and busy-run states',async()=>{
 const{tools,managed,mgit,projectId,thread,store}=await managedFixture();
 // The managed copy starts on the imported tip; make a local second commit first.
 await writeFile(join(managed.path,'one.txt'),'second\n');mgit('add','.');mgit('commit','-qm','Local tip');
 // Remote-tracking ref containing HEAD blocks undo even without an upstream.
 mgit('update-ref','refs/remotes/origin/main','HEAD');
 const tracked=await tools.gitStatus(projectId,thread.id);
 await expect(tools.gitAction(projectId,thread.id,{type:'undo',revision:tracked.revision})).rejects.toThrow(/remote-tracking/i);
 mgit('update-ref','-d','refs/remotes/origin/main');
 // A merge tip is blocked.
 mgit('checkout','-qb','side','HEAD^');await writeFile(join(managed.path,'side.txt'),'side\n');mgit('add','.');mgit('commit','-qm','Side');mgit('checkout','-q','-');
 mgit('merge','--no-ff','-m','Merge side','side');
 const merged=await tools.gitStatus(projectId,thread.id);
 await expect(tools.gitAction(projectId,thread.id,{type:'undo',revision:merged.revision})).rejects.toThrow(/merge/i);
 mgit('reset','--hard','-q','ORIG_HEAD');
 // An admitted run on the owning thread blocks undo.
 const owner=store.get<{runId:string|null}>('thread',thread.id)!;store.internal('fixture',null,()=>store.put('thread',thread.id,thread.id,{...owner,runId:'run-1'}));
 const busy=await tools.gitStatus(projectId,thread.id);
 await expect(tools.gitAction(projectId,thread.id,{type:'undo',revision:busy.revision})).rejects.toThrow(/run/i);
 store.internal('fixture',null,()=>store.put('thread',thread.id,thread.id,{...owner,runId:null}));
 // A root commit is blocked.
 mgit('checkout','-qb','rooted');await writeFile(join(managed.path,'r.txt'),'r\n');mgit('add','.');mgit('commit','-qm','r');mgit('checkout','-q','--orphan','orphan');mgit('reset','-q');mgit('add','one.txt');mgit('commit','-qm','orphan root');
 const rooted=await tools.gitStatus(projectId,thread.id);
 await expect(tools.gitAction(projectId,thread.id,{type:'undo',revision:rooted.revision})).rejects.toThrow(/first commit/i);
},60000);
it('previews undo eligibility through project context',async()=>{
 const{tools,managed,mgit,projectId,thread}=await managedFixture();
 await writeFile(join(managed.path,'one.txt'),'second\n');mgit('add','.');mgit('commit','-qm','Undoable subject');
 const context=await tools.context(projectId,thread.id);
 expect(context.undo).toMatchObject({eligible:true,subject:'Undoable subject',head:mgit('rev-parse','HEAD')});
 mgit('update-ref','refs/remotes/origin/main','HEAD');
 const blocked=await tools.context(projectId,thread.id);
 expect(blocked.undo).toMatchObject({eligible:false,reason:'This commit is on a remote-tracking branch.'});
},60000);
it('rejects a remote company reference and a thread from another project',async()=>{
 const{tools,store}=await fixture();store.internal('fixture',null,()=>{store.put('workspaceProject','remote',null,{id:'remote',name:'Remote',authority:{kind:'company',companyId:'fleet'},rootPath:'C:/',createdAt:new Date().toISOString()});});
 await expect(tools.binding('remote')).rejects.toThrow(/local|authority|company/i);
});
it('keeps Git status inside the enrolled root even when repository config names another worktree',async()=>{
 const{root,path,tools,git}=await fixture(),{mkdir}=await import('node:fs/promises'),other=join(root,'other');await mkdir(other);await writeFile(join(other,'one.txt'),'Other folder contents must not be reviewed.\n');
 const receipt=await tools.connect({id:'scope',type:'workspace.project.connect',payload:{name:'Fixture',path}}),projectId=(receipt.result as {projects:{id:string}[]}).projects[0]!.id;
 git('config','core.worktree',other);const status=await tools.gitStatus(projectId);expect(status.diff).not.toContain('Other folder contents');expect(status.files).toHaveLength(0);
});
it('discards tracked, index-added, renamed and untracked files through the Recycle Bin',async()=>{
 const{tools,projectId,thread,binding,gitm}=await managed(),trashed:string[]=[];
 tools.options.trash=async(target)=>{trashed.push(target);await rm(target,{force:true});};
 await writeFile(join(binding.path,'one.txt'),'changed\n');
 let status=await tools.gitStatus(projectId,thread.id);
 await tools.gitAction(projectId,thread.id,{type:'discard',paths:['one.txt'],revision:status.revision});
 expect(await readFile(join(binding.path,'one.txt'),'utf8')).toBe('first\n');expect(trashed).toHaveLength(0);
 await rm(join(binding.path,'one.txt'));
 status=await tools.gitStatus(projectId,thread.id);
 await tools.gitAction(projectId,thread.id,{type:'discard',paths:['one.txt'],revision:status.revision});
 expect(await readFile(join(binding.path,'one.txt'),'utf8')).toBe('first\n');
 await writeFile(join(binding.path,'new.txt'),'new\n');gitm('add','new.txt');
 status=await tools.gitStatus(projectId,thread.id);
 await tools.gitAction(projectId,thread.id,{type:'discard',paths:['new.txt'],revision:status.revision});
 expect(trashed).toHaveLength(1);await expect(readFile(join(binding.path,'new.txt'),'utf8')).rejects.toThrow();
 gitm('mv','one.txt','renamed.txt');
 status=await tools.gitStatus(projectId,thread.id);
 await tools.gitAction(projectId,thread.id,{type:'discard',paths:['renamed.txt'],revision:status.revision});
 expect(await readFile(join(binding.path,'one.txt'),'utf8')).toBe('first\n');expect(trashed.some(target=>target.endsWith('renamed.txt'))).toBe(true);
 await writeFile(join(binding.path,'scratch.txt'),'scratch\n');
 status=await tools.gitStatus(projectId,thread.id);
 await tools.gitAction(projectId,thread.id,{type:'discard',paths:['scratch.txt'],revision:status.revision});
 expect(trashed.some(target=>target.endsWith('scratch.txt'))).toBe(true);
 expect((await tools.gitStatus(projectId,thread.id)).files).toHaveLength(0);
},60000);
it('refuses discard for active runs, missing or multi paths, conflicts and trash failures',async()=>{
 const{tools,store,projectId,thread,binding,gitm}=await managed();
 tools.options.trash=async(target)=>rm(target,{force:true});
 await writeFile(join(binding.path,'one.txt'),'changed\n');
 let status=await tools.gitStatus(projectId,thread.id);
 // An admitted run owns the working copy until it settles, including startup before runId lands.
 store.internal('fixture',null,()=>store.put('thread',thread.id,thread.id,{...store.get<typeof thread>('thread',thread.id)!,status:'working',runId:'run-1'}));
 await expect(tools.gitAction(projectId,thread.id,{type:'discard',paths:['one.txt'],revision:status.revision})).rejects.toThrow(/run/i);
 expect(await readFile(join(binding.path,'one.txt'),'utf8')).toBe('changed\n');
 store.internal('fixture',null,()=>store.put('thread',thread.id,thread.id,{...store.get<typeof thread>('thread',thread.id)!,status:'working',runId:null}));
 await expect(tools.gitAction(projectId,thread.id,{type:'discard',paths:['one.txt'],revision:status.revision})).rejects.toThrow(/run/i);
 store.internal('fixture',null,()=>store.put('thread',thread.id,thread.id,{...store.get<typeof thread>('thread',thread.id)!,status:'ready',runId:null}));
 await expect(tools.gitAction(projectId,thread.id,{type:'discard',paths:['missing.txt'],revision:status.revision})).rejects.toThrow(/REVISION_CHANGED|Refresh/i);
 await expect(tools.gitAction(projectId,thread.id,{type:'discard',paths:['one.txt','second.txt'],revision:status.revision})).rejects.toThrow(/one file/i);
 // A merge conflict is a real git state; discard must refuse before writing.
 gitm('switch','-c','conflict');await writeFile(join(binding.path,'one.txt'),'other side\n');gitm('commit','-qam','other');gitm('switch','-');
 await writeFile(join(binding.path,'one.txt'),'our side\n');gitm('commit','-qam','ours');
 try{gitm('merge','conflict');}catch{/* the conflict is the fixture */}
 status=await tools.gitStatus(projectId,thread.id);
 expect(status.files.find(file=>file.path==='one.txt')).toMatchObject({index:'U',worktree:'U'});
 await expect(tools.gitAction(projectId,thread.id,{type:'discard',paths:['one.txt'],revision:status.revision})).rejects.toThrow(/conflict/i);
 expect(await readFile(join(binding.path,'one.txt'),'utf8')).toContain('<<<');
 gitm('merge','--abort');
 // A failing Recycle Bin leaves the file in place.
 await writeFile(join(binding.path,'scratch.txt'),'scratch\n');
 tools.options.trash=async()=>{throw new HarnessError('TRASH_FAILED','no bin');};
 status=await tools.gitStatus(projectId,thread.id);
 await expect(tools.gitAction(projectId,thread.id,{type:'discard',paths:['scratch.txt'],revision:status.revision})).rejects.toMatchObject({code:'TRASH_FAILED'});
 expect(await readFile(join(binding.path,'scratch.txt'),'utf8')).toBe('scratch\n');
},60000);
it('refuses to discard a submodule gitlink entry',async()=>{
 const{root,tools,projectId,thread,binding}=await managed(),sub=join(root,'sub');
 await mkdir(sub);const gits=(...args:string[])=>execFileSync('git',['-C',sub,...args],{windowsHide:true,encoding:'utf8'}).trim();
 gits('init');gits('config','user.name','Fixture');gits('config','user.email','fixture@example.invalid');
 await writeFile(join(sub,'lib.txt'),'lib\n');gits('add','.');gits('commit','-qm','lib');
 const gitm=(...args:string[])=>execFileSync('git',['-C',binding.path,'-c','protocol.file.allow=always',...args],{windowsHide:true,encoding:'utf8'}).trim();
 gitm('submodule','add',sub,'vendor/lib');
 const status=await tools.gitStatus(projectId,thread.id);
 expect(status.files.some(file=>file.path==='vendor/lib')).toBe(true);
 await expect(tools.gitAction(projectId,thread.id,{type:'discard',paths:['vendor/lib'],revision:status.revision})).rejects.toThrow(/Submodule|UNSUPPORTED/i);
},60000);
it('snapshots the discarded paths before the write and aborts when the hook fails',async()=>{
 const{tools,projectId,thread,binding}=await managed(),captured:string[][]=[];
 tools.options.trash=async(target)=>rm(target,{force:true});
 await writeFile(join(binding.path,'one.txt'),'changed\n');
 tools.options.beforeDiscard=async input=>{captured.push([...input.paths]);throw new HarnessError('CAPABILITY_DENIED','snapshot refused');};
 const status=await tools.gitStatus(projectId,thread.id);
 await expect(tools.gitAction(projectId,thread.id,{type:'discard',paths:['one.txt'],revision:status.revision})).rejects.toThrow(/snapshot refused/);
 expect(await readFile(join(binding.path,'one.txt'),'utf8')).toBe('changed\n');
 tools.options.beforeDiscard=async input=>{captured.push([...input.paths]);};
 await tools.gitAction(projectId,thread.id,{type:'discard',paths:['one.txt'],revision:status.revision});
 expect(captured).toEqual([['one.txt'],['one.txt']]);
},60000);
it('keeps the file when no Recycle Bin exists on this host',async()=>{
 if(process.platform==='win32')return;
 await expect(moveToRecycleBin(join(tmpdir(),'gen-trash-check.txt'),new AbortController().signal)).rejects.toThrow(/TRASH_UNAVAILABLE|Windows/);
});

it('discards an unbound working copy together with the branch it created',async()=>{
 const root=await mkdtemp(join(tmpdir(),'gen-discard-')),source=join(root,'source'),bare=join(root,'family.git'),worktree=join(root,'staged'),branch='gen/stale-0000';
 const git=(cwd:string,...args:string[])=>execFileSync('git',['-C',cwd,...args],{windowsHide:true,encoding:'utf8'}).trim();
 await mkdir(source);git(source,'init','-q');git(source,'config','user.name','Fixture');git(source,'config','user.email','fixture@example.invalid');
 await writeFile(join(source,'one.txt'),'base\n');git(source,'add','.');git(source,'commit','-qm','base');
 execFileSync('git',['clone','-q','--bare',source,bare],{windowsHide:true});
 execFileSync('git',['--git-dir='+bare,'worktree','add','-b',branch,worktree,'HEAD'],{windowsHide:true});
 expect(execFileSync('git',['--git-dir='+bare,'rev-parse','--verify','refs/heads/'+branch],{windowsHide:true,encoding:'utf8'}).trim()).toMatch(/^[0-9a-f]{40}$/);
 await discardUnboundWorktree('git',bare,worktree,branch);
 expect(await readdir(worktree).catch(()=>[])).toEqual([]);
 expect(()=>execFileSync('git',['--git-dir='+bare,'rev-parse','--verify','refs/heads/'+branch],{windowsHide:true,stdio:'pipe'})).toThrow();
 const listed=execFileSync('git',['--git-dir='+bare,'worktree','list','--porcelain'],{windowsHide:true,encoding:'utf8'});
 expect(listed).not.toContain(worktree);
 await rm(root,{recursive:true,force:true,maxRetries:5});
},60000);

const branchError=async(call:Promise<unknown>)=>{try{await call;}catch(error){return error as {code?:string;message:string};}throw Error('Expected a refusal');};
it('lists local and remote branches with occupancy, dirty counts and caps',async()=>{
 const f=await managedFixture();
 f.mgit('branch','older','HEAD');await writeFile(join(f.managed.path,'b.txt'),'x\n');f.mgit('add','b.txt');f.mgit('commit','-qm','later');
 f.mgit('update-ref','refs/remotes/origin/upstream',f.mgit('rev-parse','older'));
 f.mgit('worktree','add',join(f.root,'second'),'older');
 const list=await f.tools.branches(f.projectId,f.thread.id);
 expect(list.canSwitch).toBe(true);expect(list.reason).toBeNull();expect(list.detached).toBe(false);expect(list.current).toBe(f.managed.workspace!.branch);
 const current=list.local.find(e=>e.current);expect(current?.occupiedBy).toBe('this');
 const other=list.local.find(e=>e.name==='older');expect(other?.occupiedBy).toBe('other');
 expect(list.remote.map(e=>e.name)).toContain('origin/upstream');
 expect(list.local.every(e=>e.head.length===40&&e.committedAt.length>0)).toBe(true);
 await writeFile(join(f.managed.path,'dirty.txt'),'d\n');
 const dirty=await f.tools.branches(f.projectId,f.thread.id);
 expect(dirty.dirty.tracked).toBe(0);expect(dirty.dirty.untracked).toBe(1);
 const cap=await managedFixture();
 execFileSync('git',['-C',cap.managed.path,'update-ref','--stdin'],{windowsHide:true,input:Array.from({length:505},(_,i)=>`create refs/heads/b${i} HEAD`).join('\n')+'\n'});
 const capped=await cap.tools.branches(cap.projectId,cap.thread.id);
 expect(capped.local.length).toBeLessThanOrEqual(500);expect(capped.truncated).toBe(true);
},120000);
it('switches cleanly, carries changes with bringChanges and refuses conflicts byte-identically',async()=>{
 const f=await managedFixture();
 f.mgit('branch','target');
 const status=await f.tools.gitStatus(f.projectId,f.thread.id);
 await f.tools.gitAction(f.projectId,f.thread.id,{type:'switch-branch',revision:status.revision,branch:'target',source:'local',bringChanges:false});
 expect(f.mgit('branch','--show-current')).toBe('target');
 f.mgit('-c','core.autocrlf=false','switch',f.managed.workspace!.branch); // back to the workspace branch
  f.mgit('-c','core.autocrlf=false','switch','target');await writeFile(join(f.managed.path,'one.txt'),'main edit\n');f.mgit('add','one.txt');f.mgit('commit','-qm','main edit');f.mgit('-c','core.autocrlf=false','switch',f.managed.workspace!.branch);
 // dirty non-conflicting edit carries with bringChanges
 await writeFile(join(f.managed.path,'carry.txt'),'carry\n');
 const dirty=await f.tools.gitStatus(f.projectId,f.thread.id);
 const refusal=await branchError(f.tools.gitAction(f.projectId,f.thread.id,{type:'switch-branch',revision:dirty.revision,branch:'target',source:'local',bringChanges:false}));
 expect(refusal.code).toBe('DIRTY_TREE');
 const after=await f.tools.gitStatus(f.projectId,f.thread.id);
 await f.tools.gitAction(f.projectId,f.thread.id,{type:'switch-branch',revision:after.revision,branch:'target',source:'local',bringChanges:true});
 expect(f.mgit('branch','--show-current')).toBe('target');expect(await readFile(join(f.managed.path,'carry.txt'),'utf8')).toBe('carry\n');
 f.mgit('-c','core.autocrlf=false','switch',f.managed.workspace!.branch);
 // conflicting edit -> BRANCH_CONFLICT, status byte-identical
 await writeFile(join(f.managed.path,'one.txt'),'conflicting local edit\n');
 const before=await f.tools.gitStatus(f.projectId,f.thread.id),porcelainBefore=f.mgit('status','--porcelain=v2');
 const conflict=await branchError(f.tools.gitAction(f.projectId,f.thread.id,{type:'switch-branch',revision:before.revision,branch:'target',source:'local',bringChanges:true}));
 expect(conflict.code).toBe('BRANCH_CONFLICT');
 expect(f.mgit('status','--porcelain=v2')).toBe(porcelainBefore);expect(f.mgit('rev-parse','HEAD')).toBe(before.head);
},120000);
it('refuses occupied branches, active runs, bad names, existing names and legacy copies',async()=>{
 const f=await managedFixture();
 f.mgit('branch','held');f.mgit('worktree','add',join(f.root,'second'),'held');
 const s0=await f.tools.gitStatus(f.projectId,f.thread.id);
 expect((await branchError(f.tools.gitAction(f.projectId,f.thread.id,{type:'switch-branch',revision:s0.revision,branch:'held',source:'local',bringChanges:false}))).code).toBe('BRANCH_IN_USE');
 f.store.internal('fixture',null,()=>{const live=f.store.get<Thread>('thread',f.thread.id)!;f.store.put('thread',live.id,live.id,{...live,runId:'run-1'});});
 const s1=await f.tools.gitStatus(f.projectId,f.thread.id);
 expect((await branchError(f.tools.gitAction(f.projectId,f.thread.id,{type:'switch-branch',revision:s1.revision,branch:'held',source:'local',bringChanges:false}))).code).toBe('RUN_ACTIVE');
 f.store.internal('fixture',null,()=>{const live=f.store.get<Thread>('thread',f.thread.id)!;f.store.put('thread',live.id,live.id,{...live,runId:null});});
 for(const name of ['-x','a..b','x.lock','a b','foo/','@{x','@'])
  expect((await branchError(f.tools.gitAction(f.projectId,f.thread.id,{type:'create-branch',revision:s0.revision,name}))).code).toBe('INVALID_BRANCH_NAME');
 expect((await branchError(f.tools.gitAction(f.projectId,f.thread.id,{type:'create-branch',revision:s0.revision,name:'held'}))).code).toBe('BRANCH_EXISTS');
 // create from HEAD carries dirty edits
 await writeFile(join(f.managed.path,'new.txt'),'n\n');
 const s2=await f.tools.gitStatus(f.projectId,f.thread.id);
 await f.tools.gitAction(f.projectId,f.thread.id,{type:'create-branch',revision:s2.revision,name:'feature/new'});
 expect(f.mgit('branch','--show-current')).toBe('feature/new');
 // legacy (non-managed) copy refuses writes
 const receipt=await f.tools.connect({id:'legacy',type:'workspace.project.connect',payload:{name:'Legacy',path:f.path}}),legacyId=(receipt.result as {projects:{id:string}[]}).projects[0]!.id;
 const legacyStatus=await f.tools.gitStatus(legacyId);
 expect((await branchError(f.tools.gitAction(legacyId,undefined,{type:'switch-branch',revision:legacyStatus.revision,branch:'x',source:'local',bringChanges:false}))).code).toBe('CAPABILITY_DENIED');
 // side/delegate threads are rejected
 const side={...f.thread,id:'side',kind:'side' as const,sideParentId:'main',workspaceId:undefined};
 f.store.internal('fixture',null,()=>f.store.put('thread',side.id,side.id,side));
 await expect(f.tools.branches(f.projectId,side.id)).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
},120000);
it('creates a tracking branch from a remote ref and switches to the existing local one',async()=>{
 const f=await managedFixture();
 f.mgit('branch','shared');
 f.mgit('update-ref','refs/remotes/origin/only','HEAD');
 const s=await f.tools.gitStatus(f.projectId,f.thread.id);
 await f.tools.gitAction(f.projectId,f.thread.id,{type:'switch-branch',revision:s.revision,branch:'origin/only',source:'remote',bringChanges:false});
 expect(f.mgit('branch','--show-current')).toBe('only');
 f.mgit('-c','core.autocrlf=false','switch',f.managed.workspace!.branch);
 const s2=await f.tools.gitStatus(f.projectId,f.thread.id);
 await f.tools.gitAction(f.projectId,f.thread.id,{type:'switch-branch',revision:s2.revision,branch:'origin/shared',source:'remote',bringChanges:false});
 expect(f.mgit('branch','--show-current')).toBe('shared');
},120000);
it('preserves ignored files on branch switch conflicts and resolves remote picks from refs/remotes/*',async()=>{
 const f=await managedFixture();
 // Ignored file must not be overwritten when target branch tracks that path.
 await writeFile(join(f.managed.path,'.gitignore'),'secret.txt\n');
 f.mgit('add','.gitignore');f.mgit('commit','-qm','ignore secret');
 f.mgit('switch','-c','tracks-secret');
 await writeFile(join(f.managed.path,'secret.txt'),'tracked\n');
 f.mgit('add','-f','secret.txt');f.mgit('commit','-qm','track secret');
 f.mgit('-c','core.autocrlf=false','switch',f.managed.workspace!.branch);
 await writeFile(join(f.managed.path,'secret.txt'),'local ignored\n');
 const sIgn=await f.tools.gitStatus(f.projectId,f.thread.id);
 const ignErr=await branchError(f.tools.gitAction(f.projectId,f.thread.id,{type:'switch-branch',revision:sIgn.revision,branch:'tracks-secret',source:'local',bringChanges:false}));
 expect(ignErr.code).toBe('BRANCH_CONFLICT');
 expect(f.mgit('branch','--show-current')).toBe(f.managed.workspace!.branch);
 expect(await readFile(join(f.managed.path,'secret.txt'),'utf8')).toBe('local ignored\n');
 await rm(join(f.managed.path,'secret.txt'),{force:true});
 // Remote pick must start from refs/remotes/<name>, not a colliding local tag or branch.
 const baseHead=f.mgit('rev-parse','HEAD');
 const remoteHead=f.mgit('rev-parse','tracks-secret');
 expect(remoteHead).not.toBe(baseHead);
 f.mgit('tag','origin/ambiguous',baseHead);
 f.mgit('update-ref','refs/remotes/origin/ambiguous',remoteHead);
 const sRem=await f.tools.gitStatus(f.projectId,f.thread.id);
 expect((await branchError(f.tools.gitAction(f.projectId,f.thread.id,{type:'switch-branch',revision:sRem.revision,branch:'noslash',source:'remote',bringChanges:false}))).code).toBe('INVALID_BRANCH_NAME');
 await f.tools.gitAction(f.projectId,f.thread.id,{type:'switch-branch',revision:sRem.revision,branch:'origin/ambiguous',source:'remote',bringChanges:false});
 expect(f.mgit('branch','--show-current')).toBe('ambiguous');
 expect(f.mgit('rev-parse','HEAD')).toBe(remoteHead);
},120000);
it('serializes branch mutations against run admission and workspaceBusy status',async()=>{
 const f=await managedFixture();
 // Working status (even without runId) blocks branch listing/switching.
 f.store.internal('fixture',null,()=>{const live=f.store.get<Thread>('thread',f.thread.id)!;f.store.put('thread',live.id,live.id,{...live,status:'working',runId:null});});
 const busyList=await f.tools.branches(f.projectId,f.thread.id);
 expect(busyList.canSwitch).toBe(false);expect(busyList.reason).toBe('run-active');
 const sBusy=await f.tools.gitStatus(f.projectId,f.thread.id);
 expect((await branchError(f.tools.gitAction(f.projectId,f.thread.id,{type:'create-branch',revision:sBusy.revision,name:'blocked-by-working'}))).code).toBe('RUN_ACTIVE');
 f.store.internal('fixture',null,()=>{const live=f.store.get<Thread>('thread',f.thread.id)!;f.store.put('thread',live.id,live.id,{...live,status:'ready',runId:null});});
 // prepareWorkspace waits for an in-flight branch mutation even when workspaceId is already bound.
 let release!:()=>void,prepared=false;
 const liveThread=f.store.get<Thread>('thread',f.thread.id)!;
 const gate=withBranchMutationGate(f.store,liveThread.id,()=>new Promise<void>(resolve=>{release=resolve;}));
 const waiting=f.tools.prepareWorkspace(liveThread).then(()=>{prepared=true;});
 await new Promise(resolve=>setTimeout(resolve,30));
 expect(prepared).toBe(false);
 release();
 await Promise.all([gate,waiting]);
 expect(prepared).toBe(true);
},120000);
