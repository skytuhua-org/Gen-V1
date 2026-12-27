import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, expect, it} from 'vitest';
import {Store} from '../packages/storage/store.ts';
import {readServerDataRecord, readServerWorkspaceBinding, readServerResourceRows, readServerThread, readServerWorkspaceProject} from '../apps/server/server-durable-state.ts';

const roots:string[]=[];
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true,maxRetries:5})));});
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'server-read-evidence-'));roots.push(root);
 return new Store(join(root,'state'));
}
function seed(store:Store){
 store.internal('fixture.write',null,()=>{
  store.put('thread','thread','thread',{id:'thread',title:'Thread',kind:'main',projectId:'project',projectName:null,workspaceId:'binding'});
  store.put('data','data','thread',{id:'data',threadId:'thread',revision:1,value:{ok:true},provenance:'test',createdAt:'2026-01-01T00:00:00Z'});
  store.put('resource','resource','thread',{id:'resource',threadId:'thread',kind:'project',path:'/tmp/project',label:'project',writable:true,createdAt:'2026-01-01T00:00:00Z'});
  store.put('workspaceProject','project',null,{id:'project',name:'project'});
  store.put('workspaceBinding','binding','thread',{id:'binding',threadId:'thread',projectId:'project',path:'/tmp/project',branch:'main'});
 });
}

it('accepts canonical server read evidence and rejects contradictory data custody',async()=>{
 const store=await fixture();
 try{
  seed(store);
  expect(readServerThread(store,'thread')).toMatchObject({id:'thread'});
  expect(readServerDataRecord(store,'data')).toMatchObject({id:'data'});
  expect(readServerResourceRows(store,'thread')).toHaveLength(1);
  expect(readServerWorkspaceBinding(store,'binding')).toMatchObject({id:'binding'});
  expect(readServerWorkspaceProject(store,'project')).toMatchObject({id:'project'});
  expect(readServerWorkspaceProject(store,'missing')).toBeNull();
  store.db.prepare('UPDATE entities SET thread_id=? WHERE kind=? AND id=?').run('foreign','data','data');
  expect(()=>readServerDataRecord(store,'data')).toThrowError(expect.objectContaining({code:'SERVER_STORE_INVALID'}));
 }finally{store.close();}
});

it.each([
 ['thread','thread'],
 ['workspaceProject','project'],
] as const)('fails closed for contradictory %s custody',async(kind,id)=>{
 const store=await fixture();
 try{
  seed(store);
  store.db.prepare('UPDATE entities SET thread_id=? WHERE kind=? AND id=?').run('foreign',kind,id);
  expect(()=>kind==='thread'?readServerThread(store,id):readServerWorkspaceProject(store,id)).toThrowError(expect.objectContaining({code:'SERVER_STORE_INVALID'}));
 }finally{store.close();}
});
