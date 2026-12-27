import { Store } from '../storage/store.ts';
import { withAccountProfile } from '../runtime/account-profile.ts';
import { beginAccountLogin, endAccountLogin, resolveLoginAccount } from '../core/accounts.ts';
import type { ConnectionProviderId } from '../contracts/connections.ts';

/** Hold a metadata lease; native runtimes exclusively own the credential bytes. */
export async function withAccountLogin(request: { dataDir: string; provider: ConnectionProviderId; accountId?: string }, run: (dataDir: string) => Promise<void>): Promise<void> {
  const store = new Store(request.dataDir);
  let lease: ReturnType<typeof beginAccountLogin> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const accountId = request.accountId ?? null;
    const account = resolveLoginAccount(store, request.provider, accountId);
    lease = beginAccountLogin(store, request.provider, accountId);
    // Native login handlers abort on SIGTERM, which bounds an abandoned sign-in.
    deadline = setTimeout(() => process.emit('SIGTERM'), 14 * 60 * 1000); deadline.unref();
    await withAccountProfile(store.dataDir, account, run);
  } finally {
    clearTimeout(deadline);
    try { if (lease) endAccountLogin(store, lease); } finally { store.close(); }
  }
}
