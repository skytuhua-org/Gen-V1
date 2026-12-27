// Adapted from T3 Code ProviderCredentialStore.ts, MIT, Copyright (c) 2026 T3 Tools Inc.
// Source and full license: third-party/t3code/README.md and LICENSE.
import { sha256Hex } from '../core/hash.ts';
import { join,resolve } from 'node:path';
import {lstat,mkdir} from 'node:fs/promises';
import { HarnessError } from '../contracts/index.ts';
import { isConnectionProviderId,isOfficialRuntimeProviderId } from '../contracts/connections.ts';
import { isAccountId, type ConnectionAccount } from '../contracts/accounts.ts';

export function providerAccountKey(driver: string, bindingId: string): string {
  // Hash the tuple so arbitrary bindings cannot escape or exceed a filename.
  const bindingHash = sha256Hex(new TextEncoder().encode(`${driver.length}:${driver}${bindingId}`));
  return `provider-auth-${bindingHash}`;
}
export function accountProfileRoot(dataDir: string, account: ConnectionAccount): string {
  if (!isConnectionProviderId(account.providerId) || !isAccountId(account.id)) throw new HarnessError('ACCOUNT_INVALID', 'Choose a saved subscription account.');
  return join(dataDir, 'accounts', providerAccountKey(account.providerId, account.id));
}

async function ordinaryDirectory(path:string):Promise<void> {
  await mkdir(path,{mode:0o700,recursive:true});
  const info=await lstat(path);if(!info.isDirectory()||info.isSymbolicLink())throw new HarnessError('CAPABILITY_DENIED','The account folder must be an ordinary local folder.');
}

/** Runs with the private folder of one account. The main sign-in uses the data folder itself. */
export async function withAccountProfile<T>(dataDir:string,account:ConnectionAccount|null,action:(root:string)=>Promise<T>):Promise<T> {
  const root=resolve(dataDir);if(!account)return action(root);
  const profile=accountProfileRoot(root,account);
  for(const path of [join(root,'accounts'),profile,join(profile,isOfficialRuntimeProviderId(account.providerId)?'official':'pi')])await ordinaryDirectory(path);
  return action(profile);
}
