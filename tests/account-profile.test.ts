import { afterEach,expect, it } from 'vitest';
import { join } from 'node:path';
import {mkdtempSync,mkdirSync,rmSync,symlinkSync,linkSync,unlinkSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import { accountProfileRoot, providerAccountKey,withAccountProfile } from '../packages/runtime/account-profile.ts';
import type { ConnectionAccount } from '../packages/contracts/accounts.ts';
import {withPathGuard} from '../packages/core/file-access.ts';

const account: ConnectionAccount = { id: '8933cc31-976d-4f76-a183-035c4b3263e8', providerId: 'openai', label: 'Personal', enabled: true, createdAt: '', updatedAt: '' };
const temporary:string[]=[];
const directory=()=>{const path=mkdtempSync(join(tmpdir(),'harness-account-profile-'));temporary.push(path);return path;};
afterEach(()=>{for(const path of temporary.splice(0))rmSync(path,{recursive:true,force:true});});
it('preserves T3 credential-binding hashing and unambiguous tuple boundaries', () => {
  expect(providerAccountKey('cursor', '../../personal')).toBe('provider-auth-db3cc9436c8272847fe0c152ba8b0d4695af90acd916f555649e17ba6efe6094');
  expect(providerAccountKey('ab', 'c')).not.toBe(providerAccountKey('a', 'bc'));
});
it('isolates account and provider roots without using the account label', () => {
  const root = accountProfileRoot('workspace', account);
  expect(root).toBe(join('workspace', 'accounts', providerAccountKey('openai', account.id)));
  expect(accountProfileRoot('workspace', { ...account, label: '../../Elsewhere' })).toBe(root);
  expect(accountProfileRoot('workspace', { ...account, providerId: 'claude-code' })).not.toBe(root);
  expect(accountProfileRoot('workspace', { ...account, id: 'a9314811-0937-4f76-b565-445d57504cce' })).not.toBe(root);
});
it('rejects unsaved IDs and unavailable providers before constructing a profile path', () => {
  for (const id of ['../outside', '', 'not-an-id']) expect(() => accountProfileRoot('workspace', { ...account, id })).toThrow();
  expect(() => accountProfileRoot('workspace', { ...account, providerId: 'opencode' as ConnectionAccount['providerId'] })).toThrow();
});
it('creates one private folder per account and refuses one that leads elsewhere',async()=>{
 const root=directory(),outside=directory(),profile=accountProfileRoot(root,account);
 await withAccountProfile(root,account,async path=>{expect(path).toBe(profile);expect(existsSync(join(profile,'pi'))).toBe(true);});
 await withAccountProfile(root,null,async path=>expect(path).toBe(root));
 for(const path of [join(profile,'pi'),profile,join(root,'accounts')]){
  rmSync(path,{recursive:true,force:true});symlinkSync(outside,path,'junction');let entered=false;
  await expect(withAccountProfile(root,account,async()=>{entered=true;})).rejects.toMatchObject({code:'CAPABILITY_DENIED'});expect(entered).toBe(false);
  unlinkSync(path);mkdirSync(path,{recursive:true});
 }
});

it('keeps working when the provider tool leaves links or many files in its own folder',async()=>{
 const root=directory(),outside=directory(),official={...account,providerId:'claude-code' as const},home=join(accountProfileRoot(root,official),'official','claude-code','home');
 mkdirSync(home,{recursive:true});symlinkSync(outside,join(home,'latest'),'junction');writeFileSync(join(outside,'synthetic.json'),'synthetic');linkSync(join(outside,'synthetic.json'),join(home,'shared.json'));
 await expect(withAccountProfile(root,official,async()=>'answered')).resolves.toBe('answered');
});

it('rejects a missing writable account directory before entering native work',async()=>{
 const root=directory();let entered=false;
 await expect(withPathGuard([{path:join(root,'missing'),leaf:false,allowChildWrites:true,childWriteRoot:root}],new AbortController().signal,async()=>{entered=true;})).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
 expect(entered).toBe(false);
});

it('rejects missing and file-valued writable directories without an explicit ancestor scope',async()=>{
 const root=directory(),file=join(root,'file');writeFileSync(file,'synthetic');
 for(const path of [join(root,'missing'),file]){
  let entered=false;
  await expect(withPathGuard([{path,leaf:false,allowChildWrites:true}],new AbortController().signal,async()=>{entered=true;})).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
  expect(entered).toBe(false);
 }
});
