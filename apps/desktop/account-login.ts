import { randomUUID } from 'node:crypto';
import type { AccountLoginFlow } from '../../packages/contracts/authentication.ts';
import type { ConnectionProviderId } from '../../packages/contracts/connections.ts';
import type { DesktopSignInHandle } from './auth-launcher.ts';

/** Main-process ownership survives renderer navigation. Only an owning flow can cancel. */
export function createAccountLoginFlows(launch: (provider: ConnectionProviderId, accountId: string | null, signal: AbortSignal) => Promise<DesktopSignInHandle>) {
  const closeMessage = 'The sign-in window did not close. Close it yourself, then try again.';
  const history = new Map<string, AccountLoginFlow>();
  type Owner = { flow: AccountLoginFlow; control: AbortController; handle?: DesktopSignInHandle; starting?: Promise<void>;cancelling?:Promise<AccountLoginFlow> };
  let active: Owner | undefined;
  const update = (owner: Owner, state: AccountLoginFlow['state'], message: string) => {
    owner.flow = { ...owner.flow, state, message, updatedAt: new Date().toISOString() }; history.set(owner.flow.id, owner.flow);
  };
  const status = (id: string) => { const flow = history.get(id); return flow ? { ...flow } : null; };
  return {
    isBusy:()=>active!==undefined,
    current:():AccountLoginFlow|null=>active?{...active.flow}:null,
    status,
    async start(providerId: ConnectionProviderId, accountId: string | null): Promise<AccountLoginFlow> {
      if (active) {
        if (active.flow.providerId !== providerId || active.flow.accountId !== accountId) throw Error('Finish the current sign-in before starting another.');
        return { ...active.flow };
      }
      const stamp = new Date().toISOString();
      const owner: Owner = active = { flow: { id: randomUUID(), providerId, accountId, state: 'opening', startedAt: stamp, updatedAt: stamp, message: 'Opening the private connection console.' }, control: new AbortController() };
      history.set(owner.flow.id, owner.flow);
      while (history.size > 100) history.delete(history.keys().next().value!);
      owner.starting = (async () => {
        try {
          owner.handle = await launch(providerId, accountId, owner.control.signal);
          if (active !== owner) return;
          if (owner.flow.state === 'opening') update(owner, 'waiting', 'Complete sign-in in the private native console.');
          void owner.handle.completion.then(() => {
            if (active !== owner || owner.flow.state !== 'waiting') return;
            update(owner, 'completed', 'Console completed. Check connection status to confirm readiness.'); active = undefined;
          }, (error: unknown) => {
            if (active !== owner || owner.flow.state !== 'waiting') return;
            update(owner, 'failed', (error as {code?:unknown})?.code === 'RUNTIME_TEARDOWN_FAILED' ? closeMessage : 'The sign-in console did not complete. Check connection status before retrying.');
            active = undefined;
          });
        } catch (error) {
          if (active === owner) {
            if ((error as {code?:unknown})?.code === 'RUNTIME_TEARDOWN_FAILED') update(owner, 'failed', closeMessage);
            else if (owner.flow.state === 'cancelling') update(owner, 'cancelled', 'Console startup cancelled. Check connection status before retrying.');
            else update(owner, 'failed', 'The sign-in console could not open. Check connection status before retrying.');
            active = undefined;
          }
        }
      })();
      return { ...owner.flow };
    },
    async cancel(id: string): Promise<AccountLoginFlow> {
      const owner = active;
      if (!owner || owner.flow.id !== id) throw Error('This sign-in flow is no longer active.');
      owner.cancelling ??= (async () => {
        update(owner, 'cancelling', 'Closing the owned sign-in console.');
        owner.control.abort();
        await owner.starting;
        if (active === owner) {
          try {
            await owner.handle!.cancel();
            update(owner, 'cancelled', 'Console closed. Check connection status before retrying.');
          } catch {
            update(owner, 'failed', closeMessage);
          }
          active = undefined;
        }
        return { ...owner.flow };
      })();
      return { ...await owner.cancelling };
    },
    async close() { if (active) await this.cancel(active.flow.id); },
  };
}
