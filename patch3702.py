import io

# --- account-login.ts ---
path = 'apps/desktop/account-login.ts'
s = io.open(path, encoding='utf-8', newline='').read()

old = """export function createAccountLoginFlows(launch: (provider: ConnectionProviderId, accountId: string | null, signal: AbortSignal) => Promise<DesktopSignInHandle>) {
  const history = new Map<string, AccountLoginFlow>();
  type Owner = { flow: AccountLoginFlow; control: AbortController; handle?: DesktopSignInHandle; starting?: Promise<void>;cancelling?:Promise<AccountLoginFlow> };
  let active: Owner | undefined;"""
new = """export function createAccountLoginFlows(launch: (provider: ConnectionProviderId, accountId: string | null, signal: AbortSignal) => Promise<DesktopSignInHandle>) {
  const history = new Map<string, AccountLoginFlow>();
  // A recovered owner re-publishes a hold persisted by a previous process. It
  // has no native custody in this process, so only an explicit user cancel —
  // never application close — may retire it (#3702).
  type Owner = { flow: AccountLoginFlow; control: AbortController; handle?: DesktopSignInHandle; starting?: Promise<void>;cancelling?:Promise<AccountLoginFlow>;recovered?:boolean };
  let active: Owner | undefined;"""
assert old in s; s = s.replace(old, new, 1)

old = """    async cancel(id: string): Promise<AccountLoginFlow> {
      const owner = active;
      if (!owner || owner.flow.id !== id) throw Error('This sign-in flow is no longer active.');
      if(owner.flow.state==='blocked')throw Error('Native shutdown could not be confirmed.');"""
new = """    async cancel(id: string): Promise<AccountLoginFlow> {
      const owner = active;
      if (!owner || owner.flow.id !== id) throw Error('This sign-in flow is no longer active.');
      if(owner.flow.state==='blocked'&&!owner.recovered)throw Error('Native shutdown could not be confirmed.');"""
assert old in s; s = s.replace(old, new, 1)

old = """    async close() { if (active) await this.cancel(active.flow.id); },
  };
}"""
new = """    async close() { if (active && !active.recovered) await this.cancel(active.flow.id); },
    adoptHeld(flow: AccountLoginFlow): AccountLoginFlow {
      if (active) throw Error('A sign-in flow is already active.');
      const owner: Owner = active = { flow: { ...flow, state: 'blocked' }, control: new AbortController(), recovered: true };
      owner.flow = { ...owner.flow, message: 'Native shutdown was not confirmed before the last shutdown. Check connection status, then cancel this sign-in to recover.' };
      history.set(owner.flow.id, owner.flow);
      while (history.size > 100) history.delete(history.keys().next().value!);
      return { ...owner.flow };
    },
  };
}"""
assert old in s; s = s.replace(old, new, 1)

io.open(path, 'w', encoding='utf-8', newline='').write(s)
print('account-login.ts patched')
