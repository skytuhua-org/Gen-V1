import { expect, it, vi } from 'vitest';
import { serverTestApp } from './fixtures/server-test-app.ts';
import * as accountAuth from '../packages/runtime/account-auth.ts';
import {request as httpRequest} from 'node:http';

it('uses existing session/CSRF protection and requires a provider plus explicit legacy or named target', async()=>{
  const {app,headers}=await serverTestApp('account-auth-http-');
  expect((await app.inject({url:'/api/account-auth?providerId=gemini-cli&accountId=',headers:{host:headers.host}})).statusCode).toBe(401);
  for(const url of ['/api/account-auth?providerId=gemini-cli','/api/account-auth?providerId=gemini-cli&accountId=&token=secret','/api/account-auth?providerId=openai&accountId=not-an-account'])expect((await app.inject({url,headers})).statusCode).toBe(400);
  const response=await app.inject({url:'/api/account-auth?providerId=gemini-cli&accountId=',headers});
  expect(response.statusCode).toBe(200);expect(response.headers['cache-control']).toBe('no-store');expect(response.json()).toMatchObject({providerId:'gemini-cli',accountId:null,state:'unknown',identity:{availability:'unavailable'}});
  expect((await app.inject({method:'POST',url:'/api/account-auth/signout',headers:{host:headers.host,cookie:headers.cookie},payload:{providerId:'openai',accountId:null}})).statusCode).toBe(403);
});
it('awaits prediction teardown before exclusive local signout and never accepts credentials',async()=>{
  const {app,service,headers}=await serverTestApp('account-auth-http-');let release!:()=>void;
  const teardown = new Promise<void>(resolve=>{release=resolve;}), cancel=vi.spyOn(service,'cancelComposerPredictions').mockReturnValue(teardown);
  const pending=app.inject({method:'POST',url:'/api/account-auth/signout',headers,payload:{providerId:'openai',accountId:null}});
  let finished=false;void pending.then(()=>{finished=true;});await vi.waitFor(()=>expect(cancel).toHaveBeenCalledOnce());expect(finished).toBe(false);release();
  const response=await pending;expect(response.statusCode).toBe(200);expect(response.json()).toMatchObject({state:'signed-out',accountId:null,message:expect.stringContaining('not revoked')});
  expect((await app.inject({method:'POST',url:'/api/account-auth/signout',headers,payload:{providerId:'openai',accountId:null,accessToken:'must-not-accept'}})).statusCode).toBe(400);
},15000);
it('sign-out invalidates the signed-out account model catalog while leaving the runtime usable (AUD-07)',async()=>{
  const {app,service,headers,runtime}=await serverTestApp('account-auth-http-');
  vi.spyOn(service,'cancelComposerPredictions').mockResolvedValue(undefined);
  const response=await app.inject({method:'POST',url:'/api/account-auth/signout',headers,payload:{providerId:'openai',accountId:null}});
  expect(response.statusCode).toBe(200);expect(response.json()).toMatchObject({state:'signed-out'});
  expect(runtime.invalidateModels).toHaveBeenCalledWith({accountId:null,providerId:'openai'});
});
it('aborts a disconnected readiness response while leaving normally completed responses alone',async()=>{
  const {app,headers}=await serverTestApp('account-auth-http-');
  let observed:AbortSignal|undefined,release!:(value:any)=>void;
  const inspect=vi.spyOn(accountAuth,'readAccountAuth').mockImplementation(async(_store,target,_inspect,signal)=>{
    observed=signal;
    return new Promise(resolve=>{release=resolve;signal?.addEventListener('abort',()=>resolve({...target,state:'unavailable'} as never),{once:true});});
  });
  const origin=await app.listen({port:0,host:'127.0.0.1'});
  const request=httpRequest(origin+'/api/account-auth?providerId=openai&accountId=',{headers});request.on('error',()=>{});request.end();
  try{
    await vi.waitFor(()=>expect(inspect).toHaveBeenCalledOnce());request.destroy();
    await vi.waitFor(()=>expect(observed?.aborted).toBe(true));
    inspect.mockImplementation(async(_store,target,_inspect,signal)=>{observed=signal;return {...target,state:'unknown'} as never;});
    const status=await new Promise<number|undefined>((resolve,reject)=>{const done=httpRequest(origin+'/api/account-auth?providerId=gemini-cli&accountId=',{headers},response=>{response.resume();response.on('end',()=>resolve(response.statusCode));});done.on('error',reject);done.end();});
    expect(status).toBe(200);expect(observed).toBeInstanceOf(AbortSignal);expect(observed!.aborted).toBe(false);
  }finally{request.destroy();release?.({state:'unavailable'});inspect.mockRestore();}
});
