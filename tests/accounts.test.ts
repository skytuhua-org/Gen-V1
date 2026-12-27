import {afterEach,expect,it,vi} from 'vitest';
import {Store} from '../packages/storage/store.ts';
import type {ConnectionAccount} from '../packages/contracts/accounts.ts';
import type {RuntimeAdapter,RuntimeCallbacks,StartRun,Thread} from '../packages/contracts/index.ts';
import {accountResolver,beginAccountLogin,endAccountLogin,resolveLoginAccount} from '../packages/core/accounts.ts';
import {createRuntime} from '../packages/runtime/index.ts';
import {serviceTestFixture} from './fixtures/server-test-app.ts';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
function fixture(routed=false,serviceOptions:NonNullable<Parameters<typeof serviceTestFixture>[1]>['serviceOptions']={}){
 let callbacks!:RuntimeCallbacks;
 const runtime:RuntimeAdapter={configure:value=>{callbacks=value;},models:vi.fn(async()=>[{id:'openai/model',provider:'openai',name:'Model'},{id:'claude-code/opus',provider:'claude-code',name:'Opus'}]),start:vi.fn(async()=>{}),followUp:vi.fn(async()=>{}),cancel:vi.fn(async()=>{}),compact:vi.fn(async()=>{}),history:vi.fn(async()=>[]),dispose:vi.fn(async()=>{})};
 const {store,service}=serviceTestFixture('harness-accounts-',{runtime:({root,store})=>routed?createRuntime({dataDir:root,accounts:accountResolver(store)},{pi:()=>runtime,official:()=>({...runtime,configure:()=>{}})}):runtime,serviceOptions,removeRoot:true,cleanup}),send=(type:string,payload:Record<string,unknown>,threadId?:string,id=crypto.randomUUID())=>service.command({id,type,payload,threadId});
 const account=async(label='Personal',providerId='openai')=>(await send('account.create',{providerId,label})).result as ConnectionAccount;
 const thread=async()=>(await send('thread.create',{})).result as Thread;
 return {store,service,runtime,send,account,thread,event:(type:string,extra:Record<string,unknown>={})=>callbacks.onEvent({...vi.mocked(runtime.start).mock.calls.at(-1)![0],type,...extra})};
}

it('persists bounded local account metadata and receipt identity without credential fields',async()=>{
 const f=fixture(),id=crypto.randomUUID(),command={providerId:'openai',label:'Personal'};
 const first=await f.send('account.create',command,undefined,id);
 expect(await f.send('account.create',command,undefined,id)).toEqual(first);
 await expect(f.send('account.create',{...command,label:'Changed'},undefined,id)).rejects.toMatchObject({code:'DUPLICATE_COMMAND'});
 expect(f.store.snapshot().accounts).toEqual([expect.objectContaining({label:'Personal',providerId:'openai',enabled:true})]);
 for(const payload of [{providerId:'bogus',label:'A'},{providerId:'openai',label:' '},{providerId:'openai',label:'A',token:'secret'}])await expect(f.send('account.create',payload)).rejects.toMatchObject({code:'INVALID_INPUT'});
});

it('soft-removes an account, clears its future default and says why its chat cannot go on until another is chosen',async()=>{
 const f=fixture(),account=await f.account(),thread=await f.thread();
 await f.send('account.select',{providerId:'openai',accountId:account.id});
 await f.send('message.send',{content:'First',modelId:'openai/model'},thread.id);
 expect(f.store.get<Thread>('thread',thread.id)?.accountId).toBe(account.id);
 expect(vi.mocked(f.runtime.start).mock.calls[0][0].accountId).toBe(account.id);
 await f.send('run.stop',{},thread.id);
 await f.send('account.remove',{accountId:account.id});
 expect(f.store.snapshot().settings.selectedAccounts?.openai).toBeNull();
 expect(f.store.get<ConnectionAccount>('account',account.id)?.enabled).toBe(false);
 await expect(f.send('run.resume',{},thread.id)).rejects.toMatchObject({code:'ACCOUNT_DISABLED'});
 await f.send('run.resume',{modelId:'openai/model',accountId:null},thread.id);
 expect(vi.mocked(f.runtime.start).mock.calls.at(-1)?.[0].accountId).toBeNull();
 await expect(f.send('account.select',{providerId:'gemini-cli',accountId:account.id})).rejects.toMatchObject({code:'ACCOUNT_PROVIDER_MISMATCH'});
 await f.send('account.restore',{accountId:account.id});
 await f.send('account.rename',{accountId:account.id,label:'Work'});
 expect(f.store.get<ConnectionAccount>('account',account.id)).toMatchObject({enabled:true,label:'Work'});
});

it('fails closed when account settings custody or shape is invalid',async()=>{
 const foreign=fixture(),foreignAccount=await foreign.account();
 await foreign.send('account.select',{providerId:'openai',accountId:foreignAccount.id});
 foreign.store.db.prepare('UPDATE entities SET thread_id=? WHERE kind=? AND id=?').run('foreign-thread','settings','global');
 await expect(foreign.send('account.select',{providerId:'openai',accountId:null})).rejects.toMatchObject({code:'ACCOUNT_STORE_INVALID'});
 await expect(foreign.send('account.remove',{accountId:foreignAccount.id})).rejects.toMatchObject({code:'ACCOUNT_STORE_INVALID'});
 expect(foreign.store.get<ConnectionAccount>('account',foreignAccount.id)?.enabled).toBe(true);

 const malformed=fixture(),malformedAccount=await malformed.account();
 malformed.store.internal('fixture.malformed-settings',null,()=>malformed.store.put('settings','global',null,{theme:'dark',modelId:null,selectedAccounts:'invalid'}));
 await expect(malformed.send('account.select',{providerId:'openai',accountId:malformedAccount.id})).rejects.toMatchObject({code:'ACCOUNT_STORE_INVALID'});
});

it('pins account discovery before awaits and rejects a default changed before first admission',async()=>{
 const f=fixture(),a=await f.account('A'),b=await f.account('B'),thread=await f.thread();
 await f.send('account.select',{providerId:'openai',accountId:a.id});
 let release!:(models:{id:string;provider:string;name:string}[])=>void;
 vi.mocked(f.runtime.models).mockImplementationOnce(()=>new Promise(done=>{release=done;}));
 const pending=f.send('message.send',{content:'First',modelId:'openai/model'},thread.id);
 await vi.waitFor(()=>expect(f.runtime.models).toHaveBeenLastCalledWith({accountId:a.id}));
 expect(f.store.all('message',thread.id)).toEqual([]);expect(f.store.get<Thread>('thread',thread.id)?.accountId).toBeUndefined();
 await f.send('account.select',{providerId:'openai',accountId:b.id});release([{id:'openai/model',provider:'openai',name:'Model'}]);
 await expect(pending).rejects.toMatchObject({code:'ACCOUNT_SELECTION_CHANGED'});
 expect(f.store.all('message',thread.id)).toEqual([]);
 expect(f.store.get<Thread>('thread',thread.id)?.accountId).toBeUndefined();
});

it('keeps a chat on its account when the default changes, until the person picks another',async()=>{
 const f=fixture(),a=await f.account('A'),b=await f.account('B'),thread=await f.thread();
 await f.send('account.select',{providerId:'openai',accountId:a.id});await f.send('message.send',{content:'First',modelId:'openai/model'},thread.id);await f.send('run.stop',{},thread.id);
 await f.send('account.select',{providerId:'openai',accountId:b.id});await f.send('run.resume',{},thread.id);
 expect(vi.mocked(f.runtime.start).mock.calls.at(-1)?.[0]).toMatchObject({accountId:a.id});
 let release!:()=>void;const cancellation=new Promise<void>(done=>{release=done;});
 vi.mocked(f.runtime.cancel).mockImplementationOnce(()=>cancellation);
 let stopped=false;const stopping=f.send('run.stop',{},thread.id).then(receipt=>{stopped=true;return receipt;});
 const discoveries=vi.mocked(f.runtime.models).mock.calls.length,starts=vi.mocked(f.runtime.start).mock.calls.length;
 try{
  expect(f.service.thread(thread.id)).toMatchObject({status:'stopped',runId:null,accountId:a.id});expect(stopped).toBe(false);
  await expect(f.send('run.resume',{modelId:'gemini-cli/pro'},thread.id)).rejects.toMatchObject({code:'RUN_BUSY'});
  expect(f.runtime.models).toHaveBeenCalledTimes(discoveries);expect(f.runtime.start).toHaveBeenCalledTimes(starts);
 }finally{release();await stopping;}
 expect(stopped).toBe(true);
 await expect(f.send('run.resume',{modelId:'gemini-cli/pro'},thread.id)).rejects.toMatchObject({code:'MODEL_UNAVAILABLE'});
 expect(f.service.thread(thread.id)).toMatchObject({status:'stopped',runId:null,accountId:a.id,modelId:'openai/model'});
 expect(f.runtime.start).toHaveBeenCalledTimes(starts);
});

it.each([false,true])('moves one chat between providers and accounts and keeps its session (prepared requests=%s)',async requestContextEnabled=>{
 const f=fixture(false,{requestContextEnabled}),work=await f.account('Work'),home=await f.account('Home'),claude=await f.account('Claude','claude-code'),thread=await f.thread();
 await f.send('account.select',{providerId:'claude-code',accountId:claude.id});
 const say=async(payload:Record<string,unknown>)=>{
  await f.send('message.send',{content:'Go on',...payload},thread.id);
  const run=vi.mocked(f.runtime.start).mock.calls.at(-1)![0];
  f.event('session',{sessionPath:'saved-session'});f.event('input.processing',{inputIds:run.inputIds});f.event('assistant.message',{messageId:crypto.randomUUID(),content:'Done.'});f.event('settled');await vi.waitFor(()=>expect(f.service.thread(thread.id).runId).toBeNull());
  return {modelId:run.modelId,accountId:run.accountId,sessionPath:run.sessionPath};
 };
 expect(await say({modelId:'openai/model',accountId:work.id})).toEqual({modelId:'openai/model',accountId:work.id,sessionPath:null});
 // Same model, same chat: it stays on its account without being told.
 expect(await say({modelId:'openai/model'})).toEqual({modelId:'openai/model',accountId:work.id,sessionPath:'saved-session'});
 expect(await say({modelId:'openai/model',accountId:home.id})).toEqual({modelId:'openai/model',accountId:home.id,sessionPath:'saved-session'});
 // Another provider starts on that provider's default account.
 expect(await say({modelId:'claude-code/opus'})).toEqual({modelId:'claude-code/opus',accountId:claude.id,sessionPath:'saved-session'});
 expect(await say({modelId:'openai/model',accountId:null})).toEqual({modelId:'openai/model',accountId:null,sessionPath:'saved-session'});
 await expect(say({modelId:'openai/model',accountId:claude.id})).rejects.toMatchObject({code:'ACCOUNT_PROVIDER_MISMATCH'});
});

it('refuses a switch while the chat is answering and leaves the run alone',async()=>{
 const f=fixture(),work=await f.account('Work'),thread=await f.thread();
 await f.send('message.send',{content:'First',modelId:'openai/model'},thread.id);
 await vi.waitFor(()=>expect(f.runtime.start).toHaveBeenCalledTimes(1));
 for(const payload of [{modelId:'claude-code/opus'},{modelId:'openai/model',accountId:work.id}])await expect(f.send('message.send',{content:'Second',...payload},thread.id)).rejects.toMatchObject({code:'RUN_BUSY'});
 expect(f.service.thread(thread.id)).toMatchObject({modelId:'openai/model',accountId:null});expect(f.runtime.cancel).not.toHaveBeenCalled();
});

it('keeps a message on its account while the chat is still being prepared',async()=>{
 let release!:()=>void;const gate=new Promise<void>(done=>{release=done;}),f=fixture(false,{prepareWorkspace:()=>gate}),work=await f.account('Work'),thread=await f.thread();
 await f.send('message.send',{content:'First',modelId:'openai/model',accountId:work.id},thread.id);
 expect(f.service.thread(thread.id).runId).toBeNull();
 await expect(f.send('message.send',{content:'Second',modelId:'openai/model',accountId:null},thread.id)).rejects.toMatchObject({code:'RUN_BUSY'});
 release();await vi.waitFor(()=>expect(f.runtime.start).toHaveBeenCalledTimes(1));
 const run=vi.mocked(f.runtime.start).mock.calls[0]![0];expect(run.accountId).toBe(work.id);expect(run.prompt).toContain('First');expect(run.prompt).not.toContain('Second');
});

it('resumes on another account with the message the closed app may not have saved',async()=>{
 const f=fixture(),work=await f.account('Work'),thread=await f.thread();
 await f.send('message.send',{content:'Rename the port to 4317',modelId:'openai/model'},thread.id);await vi.waitFor(()=>expect(f.runtime.start).toHaveBeenCalledTimes(1));
 const run=vi.mocked(f.runtime.start).mock.calls[0]![0];f.event('session',{sessionPath:'saved-session'});vi.mocked(f.runtime.history).mockResolvedValue([run.inputId]);
 for(const accountId of [work.id,null]){
  await f.send('run.stop',{},thread.id);await f.send('run.resume',{modelId:'openai/model',accountId},thread.id);
  const resumed=vi.mocked(f.runtime.start).mock.calls.at(-1)![0];expect(resumed.accountId).toBe(accountId);
  expect(resumed.prompt.split('Rename the port to 4317')).toHaveLength(2);expect(resumed.prompt.split('Continue the unfinished handling')).toHaveLength(2);
 }
});

it('binds prior-work records without an account field to the legacy profile',async()=>{
 const f=fixture(),account=await f.account(),thread=await f.thread();
 f.store.internal('fixture.prior-work',thread.id,()=>{f.store.put('thread',thread.id,thread.id,{...thread,modelId:'openai/model',status:'interrupted'});f.store.put('message','old',thread.id,{id:'old',threadId:thread.id,role:'user',content:'Old',createdAt:thread.createdAt,runId:null});});
 await f.send('account.select',{providerId:'openai',accountId:account.id});await f.send('run.resume',{},thread.id);
 expect((vi.mocked(f.runtime.start).mock.calls.at(-1)?.[0] as StartRun).accountId).toBeNull();
});

it('reserves login atomically, denies bound active runs and releases only the exact lease',async()=>{
 const f=fixture(),account=await f.account(),thread=await f.thread();await f.send('account.select',{providerId:'openai',accountId:account.id});
 expect(resolveLoginAccount(f.store,'openai')).toBeNull();expect(resolveLoginAccount(f.store,'openai',account.id)?.id).toBe(account.id);
 const lease=beginAccountLogin(f.store,'openai',account.id);
 expect(accountResolver(f.store).isSigningIn?.('openai',account.id)).toBe(true);
 endAccountLogin(f.store,{...lease,nonce:'wrong'});expect(accountResolver(f.store).isSigningIn?.('openai',account.id)).toBe(true);
 await expect(f.send('message.send',{content:'First',modelId:'openai/model'},thread.id)).rejects.toMatchObject({code:'ACCOUNT_SIGNING_IN'});expect(f.store.all('message',thread.id)).toEqual([]);
 endAccountLogin(f.store,lease);await f.send('message.send',{content:'First',modelId:'openai/model'},thread.id);
 expect(()=>beginAccountLogin(f.store,'openai',account.id)).toThrow(expect.objectContaining({code:'ACCOUNT_BUSY'}));
});

it('rechecks the login reservation after asynchronous model discovery before committing a message',async()=>{
 const f=fixture(),account=await f.account(),thread=await f.thread();await f.send('account.select',{providerId:'openai',accountId:account.id});
 let release!:(models:{id:string;provider:string;name:string}[])=>void;vi.mocked(f.runtime.models).mockImplementationOnce(()=>new Promise(done=>{release=done;}));
 const pending=f.send('message.send',{content:'First',modelId:'openai/model'},thread.id);
 await vi.waitFor(()=>expect(f.runtime.models).toHaveBeenLastCalledWith({accountId:account.id}));
 expect(f.store.all('message',thread.id)).toEqual([]);expect(f.store.get<Thread>('thread',thread.id)?.accountId).toBeUndefined();
 const lease=beginAccountLogin(f.store,'openai',account.id);release([{id:'openai/model',provider:'openai',name:'Model'}]);
 await expect(pending).rejects.toMatchObject({code:'ACCOUNT_SIGNING_IN'});expect(f.store.all('message',thread.id)).toEqual([]);endAccountLogin(f.store,lease);
});

it('lists every signed-in account and hides only the ones that fail or were removed',async()=>{
 const f=fixture(),work=await f.account('Work'),broken=await f.account('Broken'),removed=await f.account('Removed');await f.send('account.remove',{accountId:removed.id});
 vi.mocked(f.runtime.models).mockImplementation(async options=>{
  if(options?.accountId===broken.id)throw Error('Signed out');
  return [{id:'openai/model',provider:'openai',name:'Model'}];
 });
 expect(await f.service.models()).toEqual([{id:'openai/model',provider:'openai',name:'Model',accountId:null},{id:'openai/model',provider:'openai',name:'Model',accountId:work.id}]);
 expect(f.runtime.models).toHaveBeenCalledTimes(3);
 vi.mocked(f.runtime.models).mockRejectedValue(Error('Signed out'));await expect(f.service.models()).rejects.toThrow('Signed out');
});

it('frees an abandoned sign-in as soon as its process is gone and ignores its late release',async()=>{
 const f=fixture(),account=await f.account(),first=beginAccountLogin(f.store,'openai',account.id);
 expect(()=>beginAccountLogin(f.store,'openai',account.id)).toThrow(expect.objectContaining({code:'ACCOUNT_SIGNING_IN'}));
 f.store.internal('fixture.dead-login',null,()=>f.store.put('accountLogin',first.id,null,{...f.store.get<Record<string,unknown>>('accountLogin',first.id),ownerPid:2147483647}));
 expect(accountResolver(f.store).isSigningIn?.('openai',account.id)).toBe(false);
 const next=beginAccountLogin(f.store,'openai',account.id);endAccountLogin(f.store,first);
 expect(accountResolver(f.store).isSigningIn?.('openai',account.id)).toBe(true);endAccountLogin(f.store,next);
});

it('keeps expired sign-in reservations while the owning process is alive',async()=>{
 const f=fixture(),clock=vi.spyOn(Date,'now').mockReturnValue(1000);
 try{const lease=beginAccountLogin(f.store,'openai',null);clock.mockReturnValue(1000+16*60*1000);expect(()=>beginAccountLogin(f.store,'openai',null)).toThrow(expect.objectContaining({code:'ACCOUNT_SIGNING_IN'}));endAccountLogin(f.store,lease);}finally{clock.mockRestore();}
});

it('retains account use after Stop clears the thread until native cancellation completes',async()=>{
 const f=fixture(true),thread=await f.thread();await f.send('message.send',{content:'Run',modelId:'openai/model'},thread.id);
 let release!:()=>void;vi.mocked(f.runtime.cancel).mockImplementationOnce(()=>new Promise(done=>{release=done;}));
 let stopped=false;const stopping=f.send('run.stop',{},thread.id).then(receipt=>{stopped=true;return receipt;});
 try{
  expect(f.service.thread(thread.id)).toMatchObject({status:'stopped',runId:null});expect(stopped).toBe(false);
  expect(f.store.all('accountUse')).toHaveLength(1);
  expect(()=>beginAccountLogin(f.store,'openai',null)).toThrow(expect.objectContaining({code:'ACCOUNT_BUSY'}));
  await expect(f.send('run.resume',{},thread.id)).rejects.toMatchObject({code:'RUN_BUSY'});
 }finally{release();await stopping;}
 expect(stopped).toBe(true);expect(f.store.all('accountUse')).toHaveLength(0);
 const lease=beginAccountLogin(f.store,'openai',null);endAccountLogin(f.store,lease);
});

it('keeps failed cancellation fail-closed until disposal proves native teardown',async()=>{
 const f=fixture(true),thread=await f.thread();await f.send('message.send',{content:'Run',modelId:'openai/model'},thread.id);
 vi.mocked(f.runtime.cancel).mockRejectedValueOnce(Error('Native termination failed'));
 await expect(f.send('run.stop',{},thread.id)).rejects.toThrow('Native termination failed');
 expect(f.service.thread(thread.id)).toMatchObject({status:'stopped',runId:null});expect(f.store.all('accountUse')).toHaveLength(1);
 expect(()=>beginAccountLogin(f.store,'openai',null)).toThrow(expect.objectContaining({code:'ACCOUNT_BUSY'}));
 await expect(f.send('run.resume',{},thread.id)).rejects.toMatchObject({code:'RUN_BUSY'});
 await f.service.dispose();const lease=beginAccountLogin(f.store,'openai',null);endAccountLogin(f.store,lease);
});

it('does not forward natural settlement until the native adapter has stopped using credentials',async()=>{
 const f=fixture(true),thread=await f.thread();await f.send('message.send',{content:'Run',modelId:'openai/model'},thread.id);
 let release!:()=>void;vi.mocked(f.runtime.cancel).mockImplementationOnce(()=>new Promise(done=>{release=done;}));f.event('settled');
 try{expect(f.store.get<Thread>('thread',thread.id)?.runId).not.toBeNull();expect(()=>beginAccountLogin(f.store,'openai',null)).toThrow(expect.objectContaining({code:'ACCOUNT_BUSY'}));}finally{release?.();}
 await vi.waitFor(()=>expect(f.store.get<Thread>('thread',thread.id)?.runId).toBeNull());const lease=beginAccountLogin(f.store,'openai',null);endAccountLogin(f.store,lease);
});

it('retains account use when a native error revokes thread authority before cancellation finishes',async()=>{
 const f=fixture(true),thread=await f.thread();await f.send('message.send',{content:'Run',modelId:'openai/model'},thread.id);
 let release!:()=>void;vi.mocked(f.runtime.cancel).mockImplementationOnce(()=>new Promise(done=>{release=done;}));f.event('error');
 try{expect(f.store.get<Thread>('thread',thread.id)?.runId).toBeNull();expect(()=>beginAccountLogin(f.store,'openai',null)).toThrow(expect.objectContaining({code:'ACCOUNT_BUSY'}));}finally{release();}
 await vi.waitFor(()=>expect(f.store.all('accountUse')).toHaveLength(0));
});

it('holds account use throughout model probes and keeps failed probe teardown fail-closed',async()=>{
 const f=fixture(true);let release!:(models:{id:string;provider:string;name:string}[])=>void;vi.mocked(f.runtime.models).mockImplementationOnce(()=>new Promise(done=>{release=done;}));
 const models=f.service.models();
 try{expect(()=>beginAccountLogin(f.store,'openai',null)).toThrow(expect.objectContaining({code:'ACCOUNT_BUSY'}));}finally{release([{id:'openai/model',provider:'openai',name:'Model'}]);await models;}
 expect(f.store.all('accountUse')).toHaveLength(0);
 vi.mocked(f.runtime.models).mockRejectedValueOnce(Error('Probe failed'));vi.mocked(f.runtime.dispose).mockRejectedValueOnce(Error('Probe cleanup failed'));await f.service.models();
 expect(()=>beginAccountLogin(f.store,'openai',null)).toThrow(expect.objectContaining({code:'ACCOUNT_BUSY'}));await f.service.dispose();expect(f.store.all('accountUse')).toHaveLength(0);
});

it('bounds persisted account records and preserves disabled metadata across store reopen',async()=>{
 const f=fixture(),first=await f.account('First');await f.send('account.remove',{accountId:first.id});
 for(let index=1;index<20;index++)await f.account('Account '+index);
 await expect(f.account('Overflow')).rejects.toMatchObject({code:'ACCOUNT_LIMIT'});
 const reopened=new Store(f.store.dataDir);try{expect(reopened.snapshot().accounts?.find(account=>account.id===first.id)).toMatchObject({label:'First',enabled:false});}finally{reopened.close();}
});
