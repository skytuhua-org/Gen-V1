import {afterEach,expect,it,vi} from 'vitest';
import {cancelAccountPredictions,getAccountAuth,signOutAccount} from '../apps/web/src/account-api';
import {accountAuthStatusSchema,accountLoginFlowSchema} from '../packages/contracts/authentication.ts';

vi.mock('../apps/web/src/api',()=>{
 const read=async(response:Response)=>response.json();
 return {
  authenticated:(action:()=>unknown)=>action(),
  read,
  csrfToken:'csrf',
  getJson:(url:string,signal?:AbortSignal)=>fetch(url,{credentials:'same-origin',cache:'no-store',...(signal?{signal}:{})}).then(read),
  postJson:(url:string,body:unknown={},signal?:AbortSignal)=>fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':'csrf'},body:JSON.stringify(body),...(signal?{signal}:{})}).then(read),
 };
});

afterEach(()=>vi.unstubAllGlobals());

const identity={availability:'verified',subject:'123',email:'user@example.com',organization:null,subscription:null};
const status={
 providerId:'openai',accountId:null,state:'authenticated',identity,
 lastCheckedAt:'2026-12-05T22:00:00.000Z',localSignout:true,message:'Authenticated.',
};
const flow={id:'flow-001',providerId:'openai',accountId:null,state:'waiting',startedAt:'2026-12-05T22:00:00.000Z',updatedAt:'2026-12-05T22:00:00.000Z',message:'Complete sign-in.'};
const respond=(value:unknown)=>vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(value))));

it('validates account status reads and sign-out results at the browser boundary',async()=>{
 respond(status);
 await expect(getAccountAuth({providerId:'openai',accountId:null})).resolves.toEqual(status);
 respond(status);
 await expect(signOutAccount({providerId:'openai',accountId:null})).resolves.toEqual(status);
 expect(accountAuthStatusSchema.parse(status)).toEqual(status);
});

it.each(['foreign-shape','bad-provider','control-identity','oversized-message'])('rejects malformed account status responses: %s',async kind=>{
 const value=structuredClone(status) as Record<string,unknown>;
 if(kind==='foreign-shape')value.unexpected=true;
 if(kind==='bad-provider')value.providerId='invented-provider';
 if(kind==='control-identity')value.identity={...identity,email:'bad\nexample'};
 if(kind==='oversized-message')value.message='x'.repeat(2049);
 respond(value);
 await expect(getAccountAuth({providerId:'openai',accountId:null})).rejects.toThrow('account status response is invalid');
});

it('validates prediction cancellation and login-flow evidence shapes',async()=>{
 respond({cancelled:true});
 await expect(cancelAccountPredictions()).resolves.toEqual({cancelled:true});
 respond({cancelled:'yes'});
 await expect(cancelAccountPredictions()).rejects.toThrow('cancellation response is invalid');
 expect(accountLoginFlowSchema.parse(flow)).toEqual(flow);
 expect(accountLoginFlowSchema.safeParse({...flow,unexpected:true}).success).toBe(false);
 expect(accountLoginFlowSchema.safeParse({...flow,providerId:'invented-provider'}).success).toBe(false);
});
