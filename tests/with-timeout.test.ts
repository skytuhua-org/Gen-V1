import {describe,expect,it,vi} from 'vitest';
import {withTimeout} from '../apps/web/src/with-timeout';

describe('withTimeout',()=>{
 it.each(['resolve', 'reject', 'abort', 'timeout'] as const)('releases the listener and timer after %s', async outcome => {
  vi.useFakeTimers();
  try {
   const controller = new AbortController();
   const added = vi.spyOn(controller.signal, 'addEventListener');
   const removed = vi.spyOn(controller.signal, 'removeEventListener');
   let resolve!: (value: string) => void;
   let reject!: (cause: Error) => void;
   const source = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
   const result = withTimeout(source, 100, controller.signal);
   expect(added).toHaveBeenCalledTimes(1);

   if (outcome === 'resolve') {
    resolve('ok');
    await expect(result).resolves.toBe('ok');
   } else {
    const errors = { reject: 'load broke', abort: 'settings-load-cancelled', timeout: 'settings-load-timeout' };
    const assertion = expect(result).rejects.toThrow(errors[outcome]);
    if (outcome === 'reject') reject(new Error('load broke'));
    if (outcome === 'abort') controller.abort();
    if (outcome === 'timeout') vi.advanceTimersByTime(100);
    await assertion;
   }

   expect(vi.getTimerCount()).toBe(0);
   expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0][1]);
   reject(new Error('late failure'));
   controller.abort();
   await Promise.resolve();
   expect(removed).toHaveBeenCalledTimes(1);
  } finally {
   vi.useRealTimers();
  }
 });
 it('preserves a settled result when the signal was aborted before subscription', async () => {
  await expect(withTimeout(Promise.resolve('ok'), 50, AbortSignal.abort())).resolves.toBe('ok');
 });
 it('resolves with the wrapped value',async()=>{
  await expect(withTimeout(Promise.resolve('ok'),50)).resolves.toBe('ok');
 });
 it('rejects with the wrapped failure before the deadline',async()=>{
  await expect(withTimeout(Promise.reject(new Error('load broke')),50)).rejects.toThrow('load broke');
 });
});

describe('settings load state machine',()=>{
 // Mirrors ScopedSettings.refresh + the three lazy-import sites: load -> timeout error -> retry -> outcome.
 const refresh=async(load:()=>Promise<unknown>)=>{
  try{return{data:await withTimeout(load(),30),error:''};}
  catch(cause){return{data:undefined,error:cause instanceof Error?cause.message:'Settings could not load.'};}
 };
 it('load -> error -> retry -> success',async()=>{
  const hung=()=>new Promise(()=>{});
  const first=await refresh(hung);
  expect(first.error).toBe('settings-load-timeout');expect(first.data).toBeUndefined();
  const second=await refresh(()=>Promise.resolve({settings:{}}));
  expect(second.error).toBe('');expect(second.data).toEqual({settings:{}});
 });
 it('load -> error -> retry -> error returns the identical state',async()=>{
  const first=await refresh(()=>new Promise(()=>{}));
  const second=await refresh(()=>new Promise(()=>{}));
  expect(second).toEqual(first);
 });
});
