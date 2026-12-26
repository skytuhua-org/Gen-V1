import {describe,expect,it,vi} from 'vitest';
import {requestNativeClose,type NativeCloseOwner} from '../apps/desktop/layout-transaction.ts';

it('treats a failed native close delivery as a refusal and allows a fresh request',async()=>{
 const owner:NativeCloseOwner={};
 const failed=requestNativeClose(owner,()=>{throw Error('Renderer gone');});
 await expect(failed).resolves.toBe(false);
 expect(owner.closeRequest).toBeUndefined();
 expect(owner.closePromise).toBeUndefined();
 let delivered:string|undefined;
 const next=requestNativeClose(owner,id=>{delivered=id;});
 expect(owner.closeRequest?.id).toBe(delivered);
 expect(requestNativeClose(owner,()=>{throw Error('Do not repeat delivery');})).toBe(next);
 owner.closeRequest!.resolve(true);
 await expect(next).resolves.toBe(true);
 expect(owner.closePromise).toBeUndefined();
});

it('ignores stale close acknowledgments and refuses automatically on timeout',async()=>{
 vi.useFakeTimers();
 try{
  const owner:NativeCloseOwner={};
  const first=requestNativeClose(owner,()=>{});
  const staleResolve=owner.closeRequest!.resolve;
  staleResolve(true);
  await expect(first).resolves.toBe(true);
  const second=requestNativeClose(owner,()=>{});
  // Calling the resolved first request's callback must not settle the newer request.
  staleResolve(true);
  expect(owner.closeRequest).toBeDefined();
  vi.advanceTimersByTime(15000);
  await expect(second).resolves.toBe(false);
  expect(owner.closeRequest).toBeUndefined();
  expect(owner.closePromise).toBeUndefined();
 }finally{
  vi.useRealTimers();
 }
});
