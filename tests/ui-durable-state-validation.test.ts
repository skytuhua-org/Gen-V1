import {afterEach, expect, it} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../packages/storage/store.ts';
import {changeTaskMemory, taskMemories} from '../packages/core/task-memory.ts';
import {SessionCredentials} from '../packages/core/credential-slots.ts';
import {admitArtifactContents, threadData} from '../packages/core/ui-admission.ts';
import {WorkspaceRepository} from '../packages/core/workspace-layout.ts';

const cleanup:(()=>void)[]=[];
afterEach(()=>{for(const dispose of cleanup.splice(0).reverse())dispose();});
function storeFixture(){
 const path=mkdtempSync(join(tmpdir(),'ui-durable-state-')),store=new Store(path);
 cleanup.push(()=>{store.close();rmSync(path,{recursive:true,force:true});});
 return store;
}

it('fails closed for malformed or miscustodied task-memory rows',()=>{
 const store=storeFixture();
 store.internal('fixture',null,()=>store.put('taskMemory','thread:key','thread',{id:'thread:key',threadId:'thread',key:'key',content:'remember',revision:1,author:'user',updatedAt:new Date().toISOString()}));
 expect(taskMemories(store,'thread')).toHaveLength(1);
 store.internal('corrupt',null,()=>store.put('taskMemory','thread:key','thread',{id:'thread:key',threadId:'other',key:'key',content:'remember',revision:1,author:'user',updatedAt:new Date().toISOString()}));
 expect(()=>taskMemories(store,'thread')).toThrowError(expect.objectContaining({code:'MEMORY_STORE_INVALID'}));
 expect(()=>changeTaskMemory(store,'thread','save',{key:'key',baseRevision:1,content:'replacement'},'user')).toThrowError(expect.objectContaining({code:'MEMORY_STORE_INVALID'}));
});

it('fails closed for malformed credential artifact custody or shape',()=>{
 const store=storeFixture(),artifact={id:'artifact',threadId:'thread',revision:1,lifecycle:'active',kind:'structured',spec:{root:'slot',elements:{slot:{type:'CredentialEntry',props:{slotKey:'token',label:'Token',service:'Example'},children:[]}}}};
 store.internal('fixture',null,()=>{store.put('thread','thread','thread',{id:'thread'});store.put('artifact','artifact','thread',artifact);});
 const vault=new SessionCredentials(store);cleanup.push(()=>vault.dispose());
 expect(vault.status({artifactId:'artifact',threadId:'thread',revision:1},'token').present).toBe(false);
 store.internal('corrupt',null,()=>store.put('artifact','artifact','other',artifact));
 expect(()=>vault.status({artifactId:'artifact',threadId:'thread',revision:1},'token')).toThrowError(expect.objectContaining({code:'CREDENTIAL_STORE_INVALID'}));
});

it('fails closed for malformed data and resource authority during UI admission',()=>{
 const store=storeFixture(),spec={root:'node',elements:{node:{type:'File',props:{resourceId:'resource'},children:[]}}};
 store.internal('fixture',null,()=>{
  store.put('data','data','thread',{id:'data',threadId:'thread',revision:1,value:{x:1},provenance:'test',createdAt:new Date().toISOString()});
  store.put('dataVersion','data@1','thread',{id:'data',threadId:'thread',revision:1,value:{x:1},provenance:'test',createdAt:new Date().toISOString()});
  store.put('resource','resource','thread',{id:'resource',threadId:'thread',kind:'file',path:'/tmp/example',label:'Example',writable:false,createdAt:new Date().toISOString()});
 });
 expect(threadData(store,'thread','data',1)).toMatchObject({id:'data'});
 expect(admitArtifactContents(store,'thread',{},spec,null)).toBeDefined();
 store.internal('corrupt-data',null,()=>store.put('dataVersion','data@1','other',{id:'data',threadId:'thread',revision:1,value:{x:1},provenance:'test',createdAt:new Date().toISOString()}));
 expect(()=>threadData(store,'thread','data',1)).toThrowError(expect.objectContaining({code:'UI_STORE_INVALID'}));
 store.internal('corrupt-resource',null,()=>store.put('resource','resource','other',{id:'resource',threadId:'thread',kind:'file',path:'/tmp/example',label:'Example',writable:false,createdAt:new Date().toISOString()}));
 expect(()=>admitArtifactContents(store,'thread',{},spec,null)).toThrowError(expect.objectContaining({code:'UI_STORE_INVALID'}));
});

it('fails closed for malformed workspace state and project custody',()=>{
 const store=storeFixture(),workspace=new WorkspaceRepository(store);
 expect(workspace.read().state.revision).toBe(0);
 store.internal('project',null,()=>store.put('workspaceProject','project',null,{id:'project',name:'Project',authority:{kind:'local'},createdAt:new Date().toISOString()}));
 expect(workspace.read().projects).toHaveLength(1);
 store.internal('corrupt-project',null,()=>store.put('workspaceProject','project','thread',{id:'project',name:'Project',authority:{kind:'local'},createdAt:new Date().toISOString()}));
 expect(()=>workspace.read()).toThrowError(expect.objectContaining({code:'WORKSPACE_STORE_INVALID'}));
});
