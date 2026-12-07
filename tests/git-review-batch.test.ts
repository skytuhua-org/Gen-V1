import {afterEach,expect,it,vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const acquired=vi.hoisted(()=>({batches:0,sizes:[] as number[],bytes:[] as number[]}));

vi.mock('../packages/core/file-access.ts',async importOriginal=>{
 const actual=await importOriginal<typeof import('../packages/core/file-access.ts')>();
 return{...actual,withPathGuard:async(paths:{path:string;leaf:boolean}[],signal:AbortSignal,action:(manifest:readonly never[])=>Promise<unknown>)=>{
  if(signal.aborted)throw new Error('cancelled');
  acquired.batches++;acquired.sizes.push(paths.length);acquired.bytes.push(Buffer.byteLength(JSON.stringify({command:'acquire',id:'0'.repeat(36),paths})+'\n','utf8'));
  return action([]);
 }};
});

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();acquired.batches=0;acquired.sizes.length=0;acquired.bytes.length=0;});

async function fixture(count:number,name=(i:number)=>'f'+String(i).padStart(4,'0')+'.txt'){
 const parent=await mkdtemp(join(tmpdir(),'git-review-batch-')),root=join(parent,'repo');await mkdir(root);
 cleanup.push(async()=>{await rm(parent,{recursive:true,force:true,maxRetries:5});});
 const git=(...args:string[])=>execFileSync('git',args,{cwd:root,windowsHide:true});
 git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
 await Promise.all(Array.from({length:count},(_,i)=>writeFile(join(root,name(i)),'base'+i+'\n')));
 git('add','.');git('commit','-qm','base');
 await Promise.all(Array.from({length:count},(_,i)=>writeFile(join(root,name(i)),'changed'+i+'\n')));
 return{parent,root};
}

async function status(parent:string,root:string){
 const{Store}=await import('../packages/storage/store.ts'),{ProjectTools}=await import('../packages/workspace/tools.ts');
 const store=new Store(join(parent,'data')),tools=new ProjectTools(store,{git:process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git'}) as any;
 try{return await tools.status(join(root,'.git'),root,new AbortController().signal,true,'owner');}
 finally{await tools.dispose?.();store.close();}
}

it('batches tracked worktree review digests instead of acquiring custody once per row',async()=>{
 const f=await fixture(300),result=await status(f.parent,f.root);
 expect(result.review?.owner).toBe('owner');
 const rows=result.files.filter((file:any)=>!file.untracked);
 expect(rows).toHaveLength(300);
 expect(rows.every((file:any)=>typeof file.review?.unstaged?.fingerprint==='string')).toBe(true);
 expect(acquired.batches).toBe(4);
 expect(acquired.sizes).toEqual([256,44,256,44]);
},60000);

it('keeps one unsupported row unavailable without erasing other row identities',async()=>{
 if(process.platform==='win32')return;
 const f=await fixture(2);
 await rm(join(f.root,'f0000.txt'));await symlink('f0001.txt',join(f.root,'f0000.txt'));
 const result=await status(f.parent,f.root);
 const one=result.files.find((file:any)=>file.path==='f0000.txt'),two=result.files.find((file:any)=>file.path==='f0001.txt');
 expect(one.review?.unstaged?.unavailable).toMatch(/Symlinked entries/);
 expect(two.review?.unstaged?.fingerprint).toEqual(expect.any(String));
},60000);

it('sizes custody batches by serialized UTF-8 bytes for multibyte paths',async()=>{
 const f=await fixture(200,i=>'é'.repeat(100)+String(i).padStart(3,'0')+'.txt'),result=await status(f.parent,f.root);
 const rows=result.files.filter((file:any)=>!file.untracked);
 expect(rows).toHaveLength(200);
 expect(rows.every((file:any)=>typeof file.review?.unstaged?.fingerprint==='string')).toBe(true);
 expect(acquired.batches).toBeGreaterThan(2);
 expect(Math.max(...acquired.bytes)).toBeLessThanOrEqual(48*1024);
},60000);
