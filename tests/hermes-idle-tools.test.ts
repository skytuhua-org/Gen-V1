import {afterEach,expect,it} from 'vitest';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import {Service} from '../packages/core/service.ts';
import type {DataRecord,Message,ResourceGrant,RuntimeAdapter,Thread,ToolOwner} from '../packages/contracts/index.ts';
import type {ToolEffectRecord} from '../packages/contracts/tool-effects.ts';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});

async function fixture() {
 const root=await mkdtemp(join(tmpdir(),'hermes-idle-tools-')),project=join(root,'project');
 await mkdir(project);await writeFile(join(project,'source.txt'),'read-only source');
 const store=new Store(join(root,'storage'));
 const runtime:RuntimeAdapter={configure(){},models:async()=>[],start:async()=>{},followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{}};
 const service=new Service(store,runtime);
 cleanup.push(async()=>{await service.dispose();store.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
 const stamp=new Date().toISOString(),thread:Thread={id:'thread',title:'Idle parent',projectName:null,createdAt:stamp,updatedAt:stamp,status:'ready',epoch:3,runId:null,modelId:'fixture/model',sessionPath:null,accountId:'acct',projectId:'project-id',workspaceId:'workspace-id'};
 const grant:ResourceGrant={id:'grant',threadId:thread.id,kind:'project',path:project,label:'Project',writable:true,createdAt:stamp};
 store.internal('fixture',thread.id,()=>{store.put('thread',thread.id,thread.id,thread);store.put('resource',grant.id,thread.id,grant);});
 const owner:ToolOwner={threadId:thread.id,runId:null,epoch:3,projectId:'project-id',workspaceId:'workspace-id',accountBinding:'acct'};
 return {store,service,thread,grant,owner};
}

it('executes a registered read-only fork tool only under exact current owner custody',async()=>{
 const f=await fixture(),signal=new AbortController().signal;
 const result=await f.service.idleReviewTool({name:'repository_read',args:{resourceId:f.grant.id,path:'source.txt'}},f.owner,signal) as DataRecord;
 expect(result.value).toMatchObject({text:'read-only source',resourceId:f.grant.id,path:'source.txt'});
 const effects=f.store.all<ToolEffectRecord>('toolEffect');
 expect(effects).toHaveLength(1);
 expect(effects[0]).toMatchObject({toolId:'repository_read',state:'SUCCEEDED',owner:f.owner});
 expect(f.store.all<Message>('message',f.thread.id).filter(message=>message.role==='activity')).toHaveLength(0);
});

it('denies writes, stale owners and cancelled fork signals before execution',async()=>{
 const f=await fixture();
 await expect(f.service.idleReviewTool({name:'file_replace_prepare',args:{resourceId:f.grant.id,path:'source.txt',content:'changed',expectedSha256:'0'.repeat(64)}},f.owner,new AbortController().signal)).rejects.toMatchObject({code:'AUTHORITY_DENIED'});
 await expect(f.service.idleReviewTool({name:'repository_read',args:{resourceId:f.grant.id,path:'source.txt'}},{...f.owner,epoch:4},new AbortController().signal)).rejects.toMatchObject({code:'AUTHORITY_DENIED'});
 const cancelled=new AbortController();cancelled.abort();
 await expect(f.service.idleReviewTool({name:'repository_read',args:{resourceId:f.grant.id,path:'source.txt'}},f.owner,cancelled.signal)).rejects.toMatchObject({code:'CANCELLED'});
 const racing=f.service.idleReviewTool({name:'repository_read',args:{resourceId:f.grant.id,path:'source.txt'}},f.owner,new AbortController().signal);
 f.store.internal('fixture.owner-change',f.thread.id,()=>f.store.put('thread',f.thread.id,f.thread.id,{...f.thread,epoch:4}));
 await expect(racing).rejects.toMatchObject({code:'AUTHORITY_DENIED'});
 expect(f.store.all<ToolEffectRecord>('toolEffect').filter(effect=>effect.state==='SUCCEEDED')).toHaveLength(0);
 expect(f.store.all<DataRecord>('data',f.thread.id)).toHaveLength(0);
});
