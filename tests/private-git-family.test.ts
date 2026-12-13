import {afterEach,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {link,lstat,mkdir,mkdtemp,open,readdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import {ProjectTools} from '../packages/workspace/tools.ts';
import {assertNotStorage} from '../packages/core/security.ts';
import type {Thread} from '../packages/contracts/index.ts';
import {copyBoundGitMetadata,withPathGuard} from '../packages/core/file-access.ts';
import {directoryIdentity,importGitFamily,withLegacyGitView,type PrivateGitFamily} from '../packages/workspace/git-storage.ts';

// Real Git/import process cases measured below 14s on the Windows shard; 30s keeps margin without a minute-long mask.
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'gen-private-family-')),path=join(root,'source');await mkdir(path);
 const store=new Store(join(root,'data')),tools=new ProjectTools(store,{git:process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git'});
 cleanup.push(async()=>{await tools.dispose();store.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
 const git=(...args:string[])=>execFileSync('git',['-C',path,...args],{windowsHide:true,encoding:'utf8'}).trim();
 git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
 await writeFile(join(path,'.gitignore'),'node_modules/\n');await writeFile(join(path,'one.txt'),'base\n');git('add','.');git('commit','-qm','base');
 const receipt=await tools.connect({id:'connect',type:'workspace.project.connect',payload:{name:'Fixture',path}}),projectId=(receipt.result as {projects:{id:string}[]}).projects[0]!.id;
 const thread=(id:string):Thread=>({id,title:id,projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'ready',epoch:0,runId:null,modelId:null,sessionPath:null,kind:'main'});
 const add=async(id:string)=>{const item=thread(id);store.internal('fixture',null,()=>store.put('thread',id,id,item));await tools.prepareWorkspace(item);return tools.binding(projectId,id);};
 return{root,path,store,tools,git,projectId,add};
}
it('imports once into protected private bare storage and creates three independent native worktrees',async()=>{
 const f=await fixture(),bindings=await Promise.all(['one','two','three'].map(f.add));
 expect(new Set(bindings.map(x=>x.path)).size).toBe(3);
 const family=f.store.get<{commonDirectory:string}>('workspaceGitFamily',f.projectId)!;
 expect(family.commonDirectory).toBe(join(f.store.dataDir,'git',f.projectId,'repository.git'));
 expect(()=>assertNotStorage(family.commonDirectory,f.store.dataDir)).toThrow(/storage/i);
 for(const binding of bindings){expect(binding.workspace?.commonDirectory).toBe(family.commonDirectory);expect(binding.workspace?.familyId).toBe(f.projectId);}
 const one=bindings[0]!;await writeFile(join(one.path,'one.txt'),'staged\n');
 let status=await f.tools.gitStatus(f.projectId,'one');expect(status).toMatchObject({mode:'managed',gitWrite:true,untrackedIncluded:true});
 await f.tools.gitAction(f.projectId,'one',{type:'stage',paths:['one.txt'],revision:status.revision});await writeFile(join(one.path,'one.txt'),'working\n');
 status=await f.tools.gitStatus(f.projectId,'one');expect(status.diff).toContain('+working');expect(status.stagedDiff).toContain('+staged');
 const committed=await f.tools.gitAction(f.projectId,'one',{type:'commit',message:'Managed fixture',revision:status.revision});expect(committed.head).not.toBe(status.head);
 const branched=await f.tools.gitAction(f.projectId,'one',{type:'branch',name:'fixture/independent',revision:committed.revision});expect(branched.branch).toBe('fixture/independent');
 expect((await f.tools.gitStatus(f.projectId,'two')).files).toHaveLength(0);expect((await f.tools.gitStatus(f.projectId,'three')).head).toBe(status.head);expect(await readFile(join(f.path,'one.txt'),'utf8')).toBe('base\n');
},30000);
it('does not consume original metadata after private import and ignores dependency bulk for managed status',async()=>{
 const f=await fixture(),binding=await f.add('one');await rename(join(f.path,'.git'),join(f.path,'original-metadata'));
 await mkdir(join(binding.path,'node_modules'));for(let start=0;start<10010;start+=100)await Promise.all(Array.from({length:Math.min(100,10010-start)},(_,i)=>writeFile(join(binding.path,'node_modules',String(start+i)),'dependency')));
 await writeFile(join(binding.path,'new.bin'),Buffer.from([0,1,2,3]));const status=await f.tools.gitStatus(f.projectId,'one');
 expect(status.files).toEqual([expect.objectContaining({path:'new.bin',untracked:true,binary:true})]);
 await f.tools.gitAction(f.projectId,'one',{type:'stage',paths:['new.bin'],revision:status.revision});await writeFile(join(binding.path,'new.bin'),Buffer.from([0,5,2,3]));const binary=await f.tools.gitStatus(f.projectId,'one');
 expect(binary.files[0]?.binary).toBe(true);expect(binary.diff).toContain('Binary files');expect(binary.diff).toMatch(/index [0-9a-f]{40}\.\.[0-9a-f]{40}/);expect(binary.diff).not.toContain('GIT binary patch');
},30000);
it('keeps original bindings in place, reports tracked-only coverage and rejects legacy mutations',async()=>{
 const f=await fixture();await writeFile(join(f.path,'one.txt'),'legacy change\n');await writeFile(join(f.path,'untracked.txt'),'hidden from tracked projection');
 const status=await f.tools.gitStatus(f.projectId);expect(status).toMatchObject({mode:'legacy',gitWrite:false,untrackedIncluded:false});expect(status.diff).toContain('+legacy change');
 expect((await f.tools.binding(f.projectId)).path).toBe(f.path);expect(status.files.map(x=>x.path)).toEqual(['one.txt']);
 await expect(f.tools.gitAction(f.projectId,undefined,{type:'stage',paths:['one.txt'],revision:status.revision})).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
 f.git('commit','-qam','external');await rm(join(f.path,'one.txt'));expect((await f.tools.gitStatus(f.projectId)).files).toContainEqual(expect.objectContaining({path:'one.txt',worktree:'D'}));
},30000);
it('keeps conflicted regular files readable in a legacy status view',async()=>{
 const f=await fixture(),base=f.git('rev-parse','--abbrev-ref','HEAD');
 f.git('checkout','-qb','side');await writeFile(join(f.path,'one.txt'),'side\n');f.git('commit','-qam','side');
 f.git('checkout','-q',base);await writeFile(join(f.path,'one.txt'),'main\n');f.git('commit','-qam','main');
 try{f.git('merge','side');}catch{/* The fixture intentionally leaves the merge unresolved. */}
 const status=await f.tools.gitStatus(f.projectId);
 expect(status.files).toContainEqual(expect.objectContaining({path:'one.txt'}));
},30000);
it.each(['identity','gitDirectoryIdentity','commonDirectoryIdentity']as const)('refuses stored %s substitution before managed Git starts',async(field)=>{
 const f=await fixture(),binding=await f.add('one'),saved=binding.workspace!;
 f.store.internal('fixture',null,()=>f.store.put('workspaceBinding',saved.id,'one',{...saved,[field]:{dev:'0',ino:'0'}}));
 await expect(f.tools.gitStatus(f.projectId,'one')).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
 expect((await lstat(join(f.path,'.git'))).isDirectory()).toBe(true);
});
it.each(['include','alternates','hardlink']as const)('refuses untrusted metadata %s during import without publishing a usable family',async(kind)=>{
 const f=await fixture();
 if(kind==='include')await writeFile(join(f.path,'.git','config'),'[include]\npath = elsewhere\n');
 if(kind==='alternates'){await mkdir(join(f.path,'.git','objects','info'),{recursive:true});await writeFile(join(f.path,'.git','objects','info','alternates'),'elsewhere\n');}
 if(kind==='hardlink')await link(join(f.path,'.git','HEAD'),join(f.root,'linked-head'));
 await expect(f.add('denied')).rejects.toMatchObject({code:'CAPABILITY_DENIED'});expect(f.store.get('workspaceGitFamily',f.projectId)).toBeNull();expect((await f.tools.binding(f.projectId,'denied')).path).toBe(f.path);
});
it('streams metadata beyond the unchanged ordinary snapshot budget with a bounded buffer',async()=>{
 const f=await fixture(),metadata=join(f.root,'metadata'),destination=join(f.root,'copied');await mkdir(metadata);const large=join(metadata,'pack'),file=await open(large,'wx');try{await file.truncate(65*1024*1024);}finally{await file.close();}
 const signal=new AbortController().signal;
 await expect(withPathGuard([{path:metadata,leaf:false,tree:true,readOnly:true}],signal,async()=>true)).rejects.toMatchObject({code:'RESOURCE_LIMIT'});
 await withPathGuard([{path:metadata,leaf:false,tree:true,readOnly:true,gitMetadataImport:true}],signal,async entries=>{expect(entries).toHaveLength(1);await copyBoundGitMetadata(entries[0]!,destination,signal,()=>{});});
 expect((await lstat(destination)).size).toBe(65*1024*1024);expect((await lstat(destination)).nlink).toBe(1);
},30000);
it('imports safe author and GitHub origin scalars and drops arbitrary source configuration',async()=>{
 const f=await fixture();f.git('remote','add','origin','https://github.com/example/project.git');f.git('config','credential.helper','DO_NOT_EXECUTE');f.git('config','core.worktree',join(f.root,'elsewhere'));f.git('config','maintenance.strategy','DO_NOT_EXECUTE');
 const binding=await f.add('one'),config=await readFile(join(binding.workspace!.commonDirectory,'config'),'utf8');
 expect(config).toContain('fixture@example.invalid');expect(config).toContain('https://github.com/example/project.git');expect(config).not.toMatch(/DO_NOT_EXECUTE|worktree\s*=/);
 expect((await f.tools.git(binding.path,['remote','get-url','origin'])).trim()).toBe('https://github.com/example/project.git');
});
it('keeps a failed import unavailable and supports ordinary non-Git project sessions',async()=>{
 const f=await fixture();await mkdir(join(f.path,'.git','objects','pack'),{recursive:true});await writeFile(join(f.path,'.git','objects','pack','pack-'+ '0'.repeat(40)+'.pack'),'invalid pack');
 await expect(f.add('broken')).rejects.toThrow();expect(f.store.get('workspaceGitFamily',f.projectId)).toBeNull();expect((await lstat(join(f.path,'.git'))).isDirectory()).toBe(true);
 const plain=join(f.root,'plain');await mkdir(plain);const result=await f.tools.connect({id:'plain',type:'workspace.project.connect',payload:{name:'Plain',path:plain}}),project=(result.result as {projects:{id:string;rootPath?:string}[]}).projects.find(p=>p.rootPath===plain)!;
 const thread={id:'plain',title:'Plain',projectId:project.id,projectName:'Plain',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'ready' as const,epoch:0,runId:null,modelId:null,sessionPath:null,kind:'main' as const};f.store.internal('fixture',null,()=>f.store.put('thread',thread.id,thread.id,thread));await expect(f.tools.prepareWorkspace(thread)).resolves.toBeUndefined();expect((await f.tools.binding(project.id,thread.id)).path).toBe(plain);
},30000);
it('refuses a legacy scratch view inside a broad source grant',async()=>{
 const f=await fixture();await f.add('one');const family=f.store.get<PrivateGitFamily>('workspaceGitFamily',f.projectId)!;
 await expect(withLegacyGitView(family,tmpdir(),undefined,'git',new AbortController().signal,async()=>true,await directoryIdentity(tmpdir()))).rejects.toThrow(/outside source grants/);
});
it('keeps incremental legacy objects out of the authoritative managed family',async()=>{
 const f=await fixture(),binding=await f.add('one'),common=binding.workspace!.commonDirectory;
 const wanted='planned fixture content\n',foreign='different fixture content\n';
 const object=(text:string)=>Buffer.concat([Buffer.from('blob '+Buffer.byteLength(text)+'\0'),Buffer.from(text)]),oid=createHash('sha1').update(object(wanted)).digest('hex');
 const sourceObject=join(f.path,'.git','objects',oid.slice(0,2),oid.slice(2));await mkdir(join(f.path,'.git','objects',oid.slice(0,2)),{recursive:true});await writeFile(sourceObject,deflateSync(object(foreign)));
 await f.tools.gitStatus(f.projectId);
 await expect(lstat(join(common,'objects',oid.slice(0,2),oid.slice(2)))).rejects.toMatchObject({code:'ENOENT'});
 await writeFile(join(binding.path,'future.txt'),wanted);const before=await f.tools.gitStatus(f.projectId,'one');
 await f.tools.gitAction(f.projectId,'one',{type:'stage',paths:['future.txt'],revision:before.revision});
 expect(execFileSync('git',['--git-dir='+common,'cat-file','blob',oid],{windowsHide:true,encoding:'utf8'})).toBe(wanted);
 execFileSync('git',['--git-dir='+common,'fsck','--full','--no-reflogs'],{windowsHide:true,stdio:'pipe'});
},30000);

it.each(['side','legacy-side']as const)('rejects %s conversations at the canonical project-tool binding',async(mode)=>{
 const f=await fixture();const now=new Date().toISOString(),thread:Thread={id:'read-only-side',title:'Side',projectId:f.projectId,projectName:'Fixture',createdAt:now,updatedAt:now,status:'ready',epoch:0,runId:null,modelId:null,sessionPath:null,...(mode==='side'?{kind:'side'}:{kind:'main',sideParentId:'parent'})};
 f.store.internal('fixture',null,()=>f.store.put('thread',thread.id,thread.id,thread));
 await expect(f.tools.binding(f.projectId,thread.id)).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
});

it('reports each admitted managed copy rather than the original repository root in hover context',async()=>{
 const f=await fixture(),one=await f.add('hover-one'),two=await f.add('hover-two');
 const a=await f.tools.context(f.projectId,'hover-one'),b=await f.tools.context(f.projectId,'hover-two');
 expect(a).toMatchObject({workingCopy:{id:one.workspace!.id,path:one.path},threadRevision:expect.any(String)});
 expect(b).toMatchObject({workingCopy:{id:two.workspace!.id,path:two.path},threadRevision:expect.any(String)});
 expect(a.project.rootPath).toBe(f.path);expect(a).not.toHaveProperty('workingCopy.path',f.path);
});
it('rejects a context read when the admitted model changes during its Git read',async()=>{
 const f=await fixture();await f.add('hover-race');const read=f.tools.gitStatus.bind(f.tools);
 f.tools.gitStatus=async(...args)=>{const result=await read(...args);f.store.internal('fixture',null,()=>{const thread=f.store.get<Thread>('thread','hover-race')!;f.store.put('thread',thread.id,thread.id,{...thread,modelId:'changed/model'});});return result;};
 await expect(f.tools.context(f.projectId,'hover-race')).rejects.toMatchObject({code:'REVISION_CHANGED'});
});
it('does not turn a rejected side context into project facts after catching Git denial',async()=>{
 const f=await fixture(),now=new Date().toISOString();f.store.internal('fixture',null,()=>{f.store.put('thread','hover-side','hover-side',{id:'hover-side',title:'Side',projectId:f.projectId,createdAt:now,updatedAt:now,status:'ready',epoch:0,runId:null,modelId:null,sessionPath:null,kind:'side'});});
 await expect(f.tools.context(f.projectId,'hover-side')).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
});

it('returns a stable opaque bindingId on folder and file reads per admitted copy',async()=>{
 const f=await fixture(),one=await f.add('bind-one');
 await f.add('bind-two');await mkdir(join(one.path,'sub'));await writeFile(join(one.path,'one.txt'),'data\n');
 const folderA=await f.tools.files(f.projectId,'bind-one'),fileA=await f.tools.file(f.projectId,'bind-one','one.txt');
 expect(folderA.bindingId).toEqual(expect.any(String));expect(fileA.bindingId).toBe(folderA.bindingId);
 const folderB=await f.tools.files(f.projectId,'bind-two');
 expect(folderB.bindingId).not.toBe(folderA.bindingId);
 const legacy=await f.tools.files(f.projectId,undefined);
 expect(legacy.bindingId).toEqual(expect.any(String));expect(legacy.bindingId).not.toBe(folderA.bindingId);
 // Edits, commits and subdirectory browsing do not change the digest.
 f.git('-C',one.path,'add','one.txt');f.git('-C',one.path,'commit','-qm','edit');
 const again=await f.tools.files(f.projectId,'bind-one'),sub=await f.tools.files(f.projectId,'bind-one','sub');
 expect(again.bindingId).toBe(folderA.bindingId);expect(sub.bindingId).toBe(folderA.bindingId);
},30000);

it('retries a recorded interrupted import without requiring or consuming its partial bytes',async()=>{
 const f=await fixture(),parent=join(f.store.dataDir,'git',f.projectId),staged=join(parent,'repository.git');
 await mkdir(staged,{recursive:true});
 await writeFile(join(staged,'incomplete-marker'),'retained partial metadata');
 const identity=await directoryIdentity(staged);
 f.store.internal('fixture.interrupted-import',null,()=>f.store.put('workspaceGitImportStage',f.projectId+':0',null,{projectId:f.projectId,attempt:0,identity}));
 const binding=await f.add('retry').catch(error=>{
  if(process.platform==='win32'||!String((error as Error).message).includes('File access check failed'))throw error;
  return undefined;
 });
 expect(f.store.eventsAfter(0).some(event=>event.type==='workspace.git-family.stage')).toBe(true);
 if(binding){
  expect(binding.workspace?.familyId).toBe(f.projectId);
  expect(binding.workspace?.commonDirectory).toBe(join(parent,'recovery-1.git'));
  expect(await f.tools.gitStatus(f.projectId,'retry')).toMatchObject({mode:'managed'});
  expect((await f.add('retry-again')).workspace?.commonDirectory).toBe(binding.workspace?.commonDirectory);
 }else expect(f.store.get('workspaceGitFamily',f.projectId)).toBeNull();
 expect(await readFile(join(staged,'incomplete-marker'),'utf8')).toBe('retained partial metadata');
 expect(await directoryIdentity(staged)).toEqual(identity);
 expect(await readFile(join(f.path,'one.txt'),'utf8')).toBe('base\n');
},30000);

it('holds an ambiguous legacy import intact without publishing it',async()=>{
 const f=await fixture(),staged=join(f.store.dataDir,'git',f.projectId,'repository.git');
 await mkdir(staged,{recursive:true});
 await writeFile(join(staged,'unknown'),'do not replace');
 await expect(f.add('retry')).rejects.toThrow(/incomplete private Git import/i);
 expect(await readFile(join(staged,'unknown'),'utf8')).toBe('do not replace');
 expect(f.store.get('workspaceGitFamily',f.projectId)).toBeNull();
});


it('bounds retained retries and holds an import whose recorded directory has changed',async()=>{
 const f=await fixture(),parent=join(f.store.dataDir,'git',f.projectId);
 const stages=await Promise.all(['repository.git','recovery-1.git','recovery-2.git','recovery-3.git'].map(async name=>{
  const path=join(parent,name);await mkdir(path,{recursive:true});await writeFile(join(path,'retained'),'incomplete');return {path,identity:await directoryIdentity(path)};
 }));
 const storeStage=(attempt:number,identity:Awaited<ReturnType<typeof directoryIdentity>>)=>f.store.put('workspaceGitImportStage',f.projectId+':'+attempt,null,{projectId:f.projectId,attempt,identity});
 f.store.internal('fixture.changed-stage',null,()=>storeStage(0,stages[1]!.identity));
 await expect(f.add('changed')).rejects.toThrow(/incomplete private Git import/);
 f.store.internal('fixture.retained-stages',null,()=>stages.forEach(({identity},attempt)=>storeStage(attempt,identity)));
 await expect(f.add('limit')).rejects.toThrow(/retry limit/);
 for(const stage of stages)expect(await readFile(join(stage.path,'retained'),'utf8')).toBe('incomplete');
 expect(f.store.get('workspaceGitFamily',f.projectId)).toBeNull();
});

it('declines a noncanonical local project identifier before creating private import state',async()=>{
 const f=await fixture();
 await expect(importGitFamily(f.store,'unbound local project',f.path,undefined,'git',new AbortController().signal))
  .rejects.toMatchObject({code:'CAPABILITY_DENIED'});
 expect(f.store.eventsAfter(0).some(event=>event.type==='workspace.git-family.stage')).toBe(false);
 await expect(lstat(join(f.store.dataDir,'git'))).rejects.toMatchObject({code:'ENOENT'});
});

it('mints stable per-file review identities that change only with their own endpoints',async()=>{
 const f=await fixture(),binding=await f.add('review-one');
 await writeFile(join(binding.path,'one.txt'),'first\n');
 await writeFile(join(binding.path,'two.txt'),'other\n');f.git('-C',binding.path,'add','two.txt');f.git('-C',binding.path,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','seed two');await writeFile(join(binding.path,'two.txt'),'other-revised\n');
 const before=await f.tools.gitStatus(f.projectId,'review-one');
 expect(before.review).toMatchObject({version:1,owner:expect.any(String)});
 const one=before.files.find(file=>file.path==='one.txt')!,two=before.files.find(file=>file.path==='two.txt')!;
 expect(one.review?.unstaged).toEqual({fingerprint:expect.stringMatching(/^v1:[0-9a-f]{64}$/)});
 expect(one.review?.staged).toBeUndefined();expect(two.review?.unstaged).toEqual({fingerprint:expect.any(String)});
 const stale=(one.review!.unstaged as {fingerprint:string}).fingerprint;
 await writeFile(join(binding.path,'one.txt'),'second\n');
 const after=await f.tools.gitStatus(f.projectId,'review-one');
 const oneAfter=after.files.find(file=>file.path==='one.txt')!,twoAfter=after.files.find(file=>file.path==='two.txt')!;
 expect((oneAfter.review!.unstaged as {fingerprint:string}).fingerprint).not.toBe(stale);
 expect((twoAfter.review!.unstaged as {fingerprint:string}).fingerprint).toBe((two.review!.unstaged as {fingerprint:string}).fingerprint);
 expect(after.review?.owner).toBe(before.review?.owner);
 // Staging moves the change into a staged fingerprint; an unrelated HEAD move does not touch it.
 await f.tools.gitAction(f.projectId,'review-one',{type:'stage',paths:['one.txt'],revision:after.revision});
 const staged=await f.tools.gitStatus(f.projectId,'review-one');
 const stagedOne=staged.files.find(file=>file.path==='one.txt')!;
 expect(stagedOne.review?.staged).toEqual({fingerprint:expect.any(String)});
 f.git('-C',binding.path,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','advance');
 const committed=await f.tools.gitStatus(f.projectId,'review-one');
 const committedTwo=committed.files.find(file=>file.path==='two.txt')!;
 expect((committedTwo.review!.unstaged as {fingerprint:string}).fingerprint).toBe((two.review!.unstaged as {fingerprint:string}).fingerprint);
},30000);

it('distinguishes same-size binary edits and gives owners that differ per worktree',async()=>{
 const f=await fixture(),one=await f.add('bin-one'),two=await f.add('bin-two');
 for(const binding of [one,two]){await writeFile(join(binding.path,'blob.bin'),Buffer.from([1,2,3]));f.git('-C',binding.path,'add','blob.bin');f.git('-C',binding.path,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','seed blob');}
 // Identical edits share a fingerprint (it hashes the change, not the worktree); distinct edits differ.
 await writeFile(join(one.path,'blob.bin'),Buffer.from([9,9,9]));await writeFile(join(two.path,'blob.bin'),Buffer.from([9,8,9]));
 const a=await f.tools.gitStatus(f.projectId,'bin-one'),b=await f.tools.gitStatus(f.projectId,'bin-two');
 expect(a.review?.owner).not.toBe(b.review?.owner);
 const first=(a.files[0]!.review!.unstaged as {fingerprint:string}).fingerprint;
 expect((b.files[0]!.review!.unstaged as {fingerprint:string}).fingerprint).not.toBe(first);
 await writeFile(join(one.path,'blob.bin'),Buffer.from([1,9,3]));
 const edited=await f.tools.gitStatus(f.projectId,'bin-one');
 expect((edited.files[0]!.review!.unstaged as {fingerprint:string}).fingerprint).not.toBe(first);
},30000);

it('leaves untracked and deleted-side rows without fingerprints and keeps legacy owners stable',async()=>{
 const f=await fixture(),binding=await f.add('mixed');
 await writeFile(join(binding.path,'new.txt'),'untracked\n');await rm(join(binding.path,'one.txt'));
 const managed=await f.tools.gitStatus(f.projectId,'mixed');
 expect(managed.files.find(file=>file.path==='new.txt')?.review).toBeUndefined();
 const deleted=managed.files.find(file=>file.path==='one.txt')!;
 expect(deleted.review?.unstaged).toEqual({fingerprint:expect.any(String)});
 await writeFile(join(f.path,'one.txt'),'legacy change\n');
 const legacyA=await f.tools.gitStatus(f.projectId),legacyB=await f.tools.gitStatus(f.projectId);
 expect(legacyA.review?.owner).toBe(legacyB.review?.owner);
 expect(legacyA.files[0]?.review?.unstaged).toEqual({fingerprint:expect.any(String)});
},30000);

it('preserves cancellation raised during review identity computation',async()=>{
 const f=await fixture(),binding=await f.add('cancel-review');
 await writeFile(join(binding.path,'one.txt'),'changed\n');
 const controller=new AbortController(),inner=f.tools as any,original=inner.fileReview;
 inner.fileReview=async(...args:unknown[])=>{controller.abort();return original.apply(f.tools,args);};
 try{
  await expect(inner.status(binding.workspace!.gitDirectory,binding.path,controller.signal,true,'owner')).rejects.toMatchObject({code:'CANCELLED'});
 }finally{inner.fileReview=original;}
},30000);

it('avoids projecting tracked files for metadata-only legacy reads, matches managed history, and cleans up on failure (#3719)',async()=>{
 const f=await fixture();
 await mkdir(join(f.path,'nested','deep'),{recursive:true});
 await mkdir(join(f.path,'assets'),{recursive:true});
 await writeFile(join(f.path,'nested','deep','file.txt'),'nested line 1\n');
 await writeFile(join(f.path,'assets','blob.bin'),Buffer.from([0,1,2,3,4,255]));
 f.git('add','.');f.git('commit','-qm','add nested and binary');
 const managedBinding=await f.add('managed-compare');
 // Leave dirty tracked + untracked worktree state in the legacy repo to verify reads never mutate it.
 await writeFile(join(f.path,'one.txt'),'dirty legacy worktree\n');
 await writeFile(join(f.path,'untracked-note.txt'),'keep me untouched\n');
 const indexBefore=f.git('ls-files','--stage'),statusBefore=f.git('status','--porcelain=v1');
 const family=f.store.get<PrivateGitFamily>('workspaceGitFamily',f.projectId)!;
 const rootId=await directoryIdentity(f.path);
 const gitExe=process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git';

 // Metadata-only legacy view must contain only .git (no tracked working-tree copies) and clean up after itself.
 let metaSnapshot='';
 const metaEntries=await withLegacyGitView(family,f.path,undefined,gitExe,new AbortController().signal,async(_metadata,worktree)=>{
  metaSnapshot=worktree;
  return (await readdir(worktree)).sort();
 },rootId,{worktree:false});
 expect(metaEntries).toEqual(['.git']);
 await expect(lstat(metaSnapshot)).rejects.toMatchObject({code:'ENOENT'});

 // Action failure in metadata-only view must still remove the temporary view cleanly.
 let failedSnapshot='';
 await expect(withLegacyGitView(family,f.path,undefined,gitExe,new AbortController().signal,async(_metadata,worktree)=>{
  failedSnapshot=worktree;
  throw new Error('injected metadata read failure');
 },rootId,{worktree:false})).rejects.toThrow('injected metadata read failure');
 await expect(lstat(failedSnapshot)).rejects.toMatchObject({code:'ENOENT'});

 // Repeated metadata-only tool reads (history + commit + file + stash) match managed outputs and leave source untouched.
 const [legacyHistory,managedHistory,legacyHistoryAgain]=await Promise.all([
  f.tools.gitHistory(f.projectId,undefined,{}),
  f.tools.gitHistory(f.projectId,'managed-compare',{}),
  f.tools.gitHistory(f.projectId,undefined,{}),
 ]);
 expect(legacyHistory.commits.map(c=>({oid:c.oid,subject:c.subject}))).toEqual(managedHistory.commits.map(c=>({oid:c.oid,subject:c.subject})));
 expect(legacyHistoryAgain.commits.map(c=>c.oid)).toEqual(legacyHistory.commits.map(c=>c.oid));
 const topOid=legacyHistory.commits[0]!.oid;
 expect(legacyHistory.snapshotId).toBeTruthy();
 expect(managedHistory.snapshotId).toBeTruthy();
 const legacyCommit=await f.tools.gitHistoryCommit(f.projectId,undefined,{snapshotId:legacyHistory.snapshotId!,oid:topOid});
 const managedCommit=await f.tools.gitHistoryCommit(f.projectId,'managed-compare',{snapshotId:managedHistory.snapshotId!,oid:topOid});
 expect(legacyCommit.files.map(file=>file.path).sort()).toEqual(managedCommit.files.map(file=>file.path).sort());
 expect(legacyCommit.files.map(file=>file.path)).toContain('nested/deep/file.txt');
 expect(legacyCommit.files.map(file=>file.path)).toContain('assets/blob.bin');
 const legacyPatch=await f.tools.gitHistoryFile(f.projectId,undefined,{comparisonId:legacyCommit.comparisonId,path:'nested/deep/file.txt'});
 const managedPatch=await f.tools.gitHistoryFile(f.projectId,'managed-compare',{comparisonId:managedCommit.comparisonId,path:'nested/deep/file.txt'});
 expect(legacyPatch.text).toBe(managedPatch.text);
 expect(legacyPatch.text).toContain('+nested line 1');
 const legacyBinPatch=await f.tools.gitHistoryFile(f.projectId,undefined,{comparisonId:legacyCommit.comparisonId,path:'assets/blob.bin'});
 const managedBinPatch=await f.tools.gitHistoryFile(f.projectId,'managed-compare',{comparisonId:managedCommit.comparisonId,path:'assets/blob.bin'});
 expect(legacyBinPatch.state).toBe(managedBinPatch.state);
 const stashes=await f.tools.stashList(f.projectId);
 expect(stashes).toMatchObject({total:0,entries:[],gitWrite:false});
 // Source worktree, untracked file, and Git index remain completely unchanged.
 expect(f.git('ls-files','--stage')).toBe(indexBefore);
 expect(f.git('status','--porcelain=v1')).toBe(statusBefore);
 expect(await readFile(join(f.path,'one.txt'),'utf8')).toBe('dirty legacy worktree\n');
 expect(await readFile(join(f.path,'untracked-note.txt'),'utf8')).toBe('keep me untouched\n');
 expect(managedBinding.path).not.toBe(f.path);
},30000);
