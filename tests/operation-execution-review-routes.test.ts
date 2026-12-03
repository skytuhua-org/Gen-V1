import Fastify from 'fastify';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {z} from 'zod';
import {registerOperationExecutionReviewRoutes} from '../apps/server/operation-execution-review-routes.ts';

const close:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const action of close.splice(0).reverse())await action();});

const review={
  version:1 as const,
  threadId:'thread-1',
  operationId:'operation-1',
  operationRevision:2,
  current:{
    owner:{threadId:'thread-1',runId:null,epoch:1,projectId:null,workspaceId:null,accountBinding:null},
    operationStatus:'prepared' as const,
    approved:false,
    threadStatus:'idle',
    threadMode:'build' as const,
    archived:false,
    authority:'NOT_EVALUATED' as const,
  },
  execution:{
    mode:'TRUSTED_HOST' as const,
    backendId:'TRUSTED_HOST' as const,
    runner:'repository-test' as const,
    policy:{filesystem:'unrestricted' as const,network:'unrestricted' as const,processes:'unrestricted' as const},
    isolated:{status:'BLOCKED' as const,stage:'ISOLATED_EXECUTION' as const,code:'UNSUPPORTED_BACKEND' as const,reason:'No approved isolated backend is available.',approvedBackendId:null,platformProofRef:null},
  },
  advice:{state:'UNAVAILABLE' as const,reason:'NOT_RECORDED' as const},
};

async function fixture(read=vi.fn(()=>review as object)){
 const app=Fastify();
 app.setErrorHandler((error,_request,reply)=>{
  if(error instanceof z.ZodError)return reply.code(400).send({error:{code:'INVALID_INPUT',message:'Command envelope is invalid.'}});
  return reply.code(500).send({error:{code:'HOST_ERROR',message:'The host could not complete the request.'}});
 });
 registerOperationExecutionReviewRoutes(app,{executionAdvice:{read}} as never);
 close.push(async()=>{await app.close();});
 return {app,read};
}

describe('operation execution review routes',()=>{
 it('passes a parsed numeric target to the service and returns review metadata without caching',async()=>{
  const {app,read}=await fixture();
  const response=await app.inject({url:'/api/operation-execution-review?threadId=thread-1&operationId=operation-1&operationRevision=2'});
  expect(response.statusCode).toBe(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(read).toHaveBeenCalledWith({threadId:'thread-1',operationId:'operation-1',operationRevision:2});
  expect(response.json()).toMatchObject({version:1,threadId:'thread-1',operationId:'operation-1',operationRevision:2,advice:{state:'UNAVAILABLE',reason:'NOT_RECORDED'}});
 });

 it('rejects missing, malformed, extra and boundary-invalid query input before service access',async()=>{
  const {app,read}=await fixture();
  const base='threadId=thread-1&operationId=operation-1&operationRevision=2';
  for(const query of[
   '',
   'threadId=thread-1&operationId=operation-1',
   'threadId=&operationId=operation-1&operationRevision=2',
   'threadId=thread-1&operationId=&operationRevision=2',
   'threadId=thread-1&operationId=operation-1&operationRevision=abc',
   'threadId=thread-1&operationId=operation-1&operationRevision=0',
   'threadId=thread-1&operationId=operation-1&operationRevision=-1',
   'threadId=thread-1&operationId=operation-1&operationRevision=01',
   'threadId=thread-1&operationId=operation-1&operationRevision=1.5',
   'threadId=thread-1&operationId=operation-1&operationRevision=12345678901234567',
   `${base}&extra=1`,
  ]){
   const response=await app.inject({url:`/api/operation-execution-review${query?`?${query}`:''}`});
   expect(response.statusCode,query).toBe(400);
   expect(response.json().error.code,query).toBe('INVALID_INPUT');
  }
  expect(read).not.toHaveBeenCalled();
 });

 it('accepts the documented positive revision boundaries',async()=>{
  const {app,read}=await fixture();
  for(const revision of['1','1234567890123456']){
   const response=await app.inject({url:`/api/operation-execution-review?threadId=thread-1&operationId=operation-1&operationRevision=${revision}`});
   expect(response.statusCode,revision).toBe(200);
  }
  expect(read).toHaveBeenNthCalledWith(1,{threadId:'thread-1',operationId:'operation-1',operationRevision:1});
  expect(read).toHaveBeenNthCalledWith(2,{threadId:'thread-1',operationId:'operation-1',operationRevision:1234567890123456});
 });

 it('rejects malformed service output instead of caching or forwarding it as a valid review',async()=>{
  const malformed=structuredClone(review) as Record<string,unknown>;
  delete malformed.version;
  const {app}=await fixture(vi.fn(()=>malformed));
  const response=await app.inject({url:'/api/operation-execution-review?threadId=thread-1&operationId=operation-1&operationRevision=2'});
  expect(response.statusCode).toBe(400);
  expect(response.json().error.code).toBe('INVALID_INPUT');
 });
});
