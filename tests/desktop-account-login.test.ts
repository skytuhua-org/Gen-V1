import {deferred} from './fixtures/deferred.ts';
import { expect, it, vi } from 'vitest';
import { createAccountLoginFlows } from '../apps/desktop/account-login.ts';

const closeMessage = 'The sign-in window did not close. Close it yourself, then try again.';

it('recovers only the active owner as defensive metadata', async () => {
  const completion = deferred(), flows = createAccountLoginFlows(async () => ({ completion: completion.promise, cancel: async () => {} }));
  expect(flows.current()).toBeNull();
  const flow = await flows.start('openai', '8933cc31-976d-4f76-a183-035c4b3263e8');
  await vi.waitFor(() => expect(flows.current()).toMatchObject({id:flow.id,providerId:'openai',accountId:flow.accountId,state:'waiting'}));
  flows.current()!.message = 'changed by renderer';
  expect(flows.current()!.message).not.toBe('changed by renderer');
  await flows.cancel(flow.id); expect(flows.current()).toBeNull();
  const retry = await flows.start('openai', null); completion.resolve();
  await vi.waitFor(() => expect(flows.status(retry.id)?.state).toBe('completed'));
  expect(flows.current()).toBeNull();
});
it('owns completion and cancellation by flow id and permits retry only after cleanup', async () => {
  const first = deferred(), second = deferred(); let count = 0;
  const cancel = vi.fn(async () => { first.reject(Error('cancelled')); });
  const flows = createAccountLoginFlows(async () => ({ completion: ++count === 1 ? first.promise : second.promise, cancel }));
  const flow = await flows.start('openai', null);
  expect(flow.state).toBe('opening');
  await vi.waitFor(() => expect(flows.status(flow.id)?.state).toBe('waiting'));
  expect(await flows.start('openai', null)).toMatchObject({ id: flow.id });
  await expect(flows.cancel('not-owned')).rejects.toThrow();
  await flows.cancel(flow.id);
  expect(flows.status(flow.id)?.state).toBe('cancelled');
  const retry = await flows.start('openai', null);
  expect(retry.id).not.toBe(flow.id);
  first.resolve(); await Promise.resolve();
  expect(flows.status(retry.id)?.state).toBe('waiting');
  second.resolve(); await vi.waitFor(() => expect(flows.status(retry.id)?.state).toBe('completed'));
});
it('releases a failed cancellation and ignores late completion after retry', async () => {
  const complete = deferred();
  const flows = createAccountLoginFlows(async () => ({ completion: complete.promise, cancel: async () => { throw Error('unconfirmed'); } }));
  const flow = await flows.start('cursor-sdk', null);
  await vi.waitFor(() => expect(flows.status(flow.id)?.state).toBe('waiting'));
  await expect(flows.cancel(flow.id)).resolves.toMatchObject({id:flow.id,state:'failed',message:closeMessage});
  expect(flows.current()).toBeNull();
  const retry = await flows.start('openai', null);
  expect(retry.id).not.toBe(flow.id);
  complete.resolve();
  await vi.waitFor(() => expect(flows.status(retry.id)?.state).toBe('completed'));
  expect(flows.status(flow.id)).toMatchObject({state:'failed',message:closeMessage});
});
it('publishes opening ownership before native readiness and can cancel startup', async()=>{
  const flows=createAccountLoginFlows(async(_provider,_account,signal)=>new Promise((_resolve,reject)=>{signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});}));
  const flow=await flows.start('openai',null);expect(flow.state).toBe('opening');
  expect(await flows.cancel(flow.id)).toMatchObject({id:flow.id,state:'cancelled'});
});
it('fails safely on unconfirmed startup and allows retry',async()=>{
  const flows=createAccountLoginFlows(async()=>{throw Object.assign(Error('private-native-error'),{code:'RUNTIME_TEARDOWN_FAILED'});});
  const flow=await flows.start('openai',null);
  await vi.waitFor(()=>expect(flows.status(flow.id)).toMatchObject({state:'failed',message:closeMessage}));
  expect(JSON.stringify(flows.status(flow.id))).not.toContain('private-native-error');
  expect(flows.current()).toBeNull();
  await expect(flows.cancel(flow.id)).rejects.toThrow();
  expect((await flows.start('openai',null)).id).not.toBe(flow.id);
});
it('preserves a teardown failure when cancellation races startup',async()=>{
  const flows=createAccountLoginFlows(async(_provider,_account,signal)=>new Promise((_yes,no)=>signal.addEventListener('abort',()=>no(Object.assign(Error('unconfirmed'),{code:'RUNTIME_TEARDOWN_FAILED'})),{once:true})));
  const flow=await flows.start('openai',null);
  await expect(flows.cancel(flow.id)).resolves.toMatchObject({id:flow.id,state:'failed',message:closeMessage});
  expect(flows.isBusy()).toBe(false);
});
it('reports unconfirmed shutdown during completion and releases ownership',async()=>{
  const completion=deferred(),flows=createAccountLoginFlows(async()=>({completion:completion.promise,cancel:async()=>{}}));
  const flow=await flows.start('openai',null);
  completion.reject(Object.assign(Error('unconfirmed'),{code:'RUNTIME_TEARDOWN_FAILED'}));
  await vi.waitFor(()=>expect(flows.status(flow.id)).toMatchObject({state:'failed',message:closeMessage}));
  expect(flows.isBusy()).toBe(false);
});
it('keeps cancellation custody if native completion resolves before cleanup is confirmed', async () => {
  const completion = deferred(), cleanup = deferred();
  const stop = vi.fn(() => cleanup.promise);
  const flows = createAccountLoginFlows(async () => ({ completion: completion.promise, cancel: stop }));
  const run = await flows.start('openai', null);
  await vi.waitFor(() => expect(flows.status(run.id)?.state).toBe('waiting'));
  const cancelling = flows.cancel(run.id);
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  completion.resolve();
  await Promise.resolve();
  expect(flows.status(run.id)?.state).toBe('cancelling');
  await expect(flows.start('cursor-sdk', null)).rejects.toThrow();
  cleanup.resolve();
  await expect(cancelling).resolves.toMatchObject({id:run.id,state:'cancelled'});
  expect(flows.isBusy()).toBe(false);
});
it('shares native cancellation between a renderer request and concurrent application close',async()=>{
  const completion=deferred(),cleanup=deferred(),cancel=vi.fn(()=>cleanup.promise),flows=createAccountLoginFlows(async()=>({completion:completion.promise,cancel}));
  const flow=await flows.start('openai',null);await vi.waitFor(()=>expect(flows.current()?.state).toBe('waiting'));
  const first=flows.cancel(flow.id),closing=flows.close();
  await vi.waitFor(()=>expect(cancel).toHaveBeenCalled());
  const calls=cancel.mock.calls.length;cleanup.resolve();await Promise.all([first,closing]);
  expect(calls).toBe(1);expect(flows.current()).toBeNull();
});
