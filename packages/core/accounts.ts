import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {HarnessError,type HostCommand,type Snapshot,type Thread} from '../contracts/index.ts';
import {isConnectionProviderId,type ConnectionProviderId} from '../contracts/connections.ts';
import {isAccountId,type AccountUseLease,type ConnectionAccount,type RuntimeAccountResolver} from '../contracts/accounts.ts';
import type {Store} from '../storage/store.ts';

const leaseId=(providerId:ConnectionProviderId,accountId:string|null)=>JSON.stringify([providerId,accountId]);
type LoginLease={id:string;nonce:string;expiresAt:number;ownerPid:number;shutdownUnconfirmed?:boolean};
type AccountUse=AccountUseLease&{providerId:ConnectionProviderId;accountId:string|null;ownerPid:number;shutdownUnconfirmed?:boolean};
const uuid=z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
const providerSchema=z.string().refine(isConnectionProviderId);
const accountSchema=z.strictObject({id:uuid,providerId:providerSchema,label:z.string().min(1).max(80).refine(value=>Buffer.byteLength(value)<=80&&!/[\x00-\x1f\x7f]/.test(value)),enabled:z.boolean(),createdAt:z.string().min(1),updatedAt:z.string().min(1)});
const leaseBase={nonce:uuid,ownerPid:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),shutdownUnconfirmed:z.boolean().optional()};
const loginLeaseSchema=z.strictObject({id:z.string().min(1).max(300),...leaseBase,expiresAt:z.number().int().positive().max(Number.MAX_SAFE_INTEGER)});
const accountUseSchema=z.strictObject({id:uuid,...leaseBase,providerId:providerSchema,accountId:uuid.nullable()});
const accountSettingsSchema=z.looseObject({selectedAccounts:z.record(z.string(),z.string().nullable()).optional()});
function invalidAccountState():never{throw new HarnessError('ACCOUNT_STORE_INVALID','Durable account state is invalid.');}
function checkedAccountState<T>(schema:z.ZodType<T>,value:unknown):T{const parsed=schema.safeParse(value);if(!parsed.success)invalidAccountState();return parsed.data;}
function parseAccountJson(body:string):unknown{try{return JSON.parse(body);}catch{invalidAccountState();}}
function entityRows(store:Store,kind:string):{id:string;threadId:string|null;body:string}[]{
 return store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind) as {id:string;threadId:string|null;body:string}[];
}
function entityRow(store:Store,kind:string,id:string):{id:string;value:unknown}|null{
 const found=store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind,id) as {threadId:string|null;body:string}|undefined;
 if(!found)return null;
 if(found.threadId!==null)invalidAccountState();
 return{id,value:parseAccountJson(found.body)};
}
function checkedAccountRows<T extends {id:string}>(store:Store,kind:string,schema:z.ZodType<T>,tolerant=false):T[]{
 return entityRows(store,kind).flatMap(({id,threadId,body})=>{
  try{
   if(threadId!==null)invalidAccountState();
   const row=checkedAccountState(schema,parseAccountJson(body));
   if(row.id!==id)invalidAccountState();
   return[row];
  }catch(error){
   if(tolerant&&error instanceof HarnessError&&error.code==='ACCOUNT_STORE_INVALID')return[];
   throw error;
  }
 });
}
function accountRows(store:Store):ConnectionAccount[]{
 return checkedAccountRows(store,'account',accountSchema);
}
function loginLeaseRows(store:Store,tolerant=false):LoginLease[]{
 return checkedAccountRows(store,'accountLogin',loginLeaseSchema,tolerant);
}
function accountUseRows(store:Store,tolerant=false):AccountUse[]{
 return checkedAccountRows(store,'accountUse',accountUseSchema,tolerant);
}
function accountRow(store:Store,id:string):ConnectionAccount|null{
 const found=entityRow(store,'account',id);if(!found)return null;const row=checkedAccountState(accountSchema,found.value);if(row.id!==id)invalidAccountState();return row;
}
export function storedAccount(store:Store,id:string):ConnectionAccount|null { return accountRow(store,id); }
function loginLeaseRow(store:Store,id:string):LoginLease|null{
 const found=entityRow(store,'accountLogin',id);if(!found)return null;const row=checkedAccountState(loginLeaseSchema,found.value);if(row.id!==id)invalidAccountState();return row;
}
function accountUseRow(store:Store,id:string):AccountUse|null{
 const found=entityRow(store,'accountUse',id);if(!found)return null;const row=checkedAccountState(accountUseSchema,found.value);if(row.id!==id)invalidAccountState();return row;
}
function storedAccountSettings(store:Store):Snapshot['settings']|null{
 const found=store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get('settings','global') as {threadId:string|null;body:string}|undefined;
 if(!found)return null;
 if(found.threadId!==null)invalidAccountState();
 const settings=parseAccountJson(found.body);
 if(!accountSettingsSchema.safeParse(settings).success)invalidAccountState();
 return settings as Snapshot['settings'];
}
const ownerAlive=(pid:number)=>{try{process.kill(pid,0);return true;}catch{return false;}};
/** A lease still reads as held while its owner lives or its expiry window is
    open; a dead owner past expiry is stale. Admission stays strict — callers
    decide whether a stale lease may be swept. */
export const liveAccountLease=(record:{expiresAt:number;ownerPid:number}|null|undefined)=>!!record&&(ownerAlive(record.ownerPid)||record.expiresAt>Date.now());
/** Boot-time sweep: leases whose owner process is gone can never be released by
    their owner. shutdownUnconfirmed rows stay blocked until explicitly resolved. */
export function sweepStaleAccountLeases(store:Store):void {
 const now=Date.now(),logins=loginLeaseRows(store,true).filter(login=>!login.shutdownUnconfirmed&&!ownerAlive(login.ownerPid)&&login.expiresAt<=now),uses=accountUseRows(store,true).filter(use=>!use.shutdownUnconfirmed&&!ownerAlive(use.ownerPid));
 if(logins.length||uses.length)store.internal('account.leases.swept',null,()=>{
  for(const login of logins)store.remove('accountLogin',login.id);
  for(const use of uses)store.remove('accountUse',use.id);
 });
}
/** Only a row visibly keyed by or claiming the requested login lease can
 * contribute positive sign-in authority. Unrelated malformed leases must not
 * block healthy providers, while candidate rows remain strictly validated. */
function hasLoginLease(store:Store,targetId:string):boolean{
 return entityRows(store,'accountLogin').some(({id,threadId,body})=>{
  let value:unknown;
  try{value=parseAccountJson(body);}catch(error){
   if(id===targetId)throw error;
   return false;
  }
  const claimsTarget=id===targetId||(!!value&&typeof value==='object'&&!Array.isArray(value)&&(value as {id?:unknown}).id===targetId);
  if(!claimsTarget)return false;
  if(threadId!==null)invalidAccountState();
  const row=checkedAccountState(loginLeaseSchema,value);
  if(row.id!==id)invalidAccountState();
  return true;
 });
}
export const modelProvider=(modelId:string)=>modelId.split('/')[0];
export function accountResolver(store:Store):RuntimeAccountResolver {
 return {
  get:id=>isAccountId(id)?accountRow(store,id):null,
  // A dead/expired console is not proof that all of its native children stopped.
  isSigningIn:(providerId,accountId)=>hasLoginLease(store,leaseId(providerId,accountId)),
  claimUse:(providerId,accountId)=>store.internal('account.use.started',null,()=>{
   assertAccountAvailable(store,providerId,accountId);
   const use:AccountUse={id:randomUUID(),nonce:randomUUID(),providerId,accountId,ownerPid:process.pid};store.put('accountUse',use.id,null,use);return {id:use.id,nonce:use.nonce};
  }) as AccountUseLease,
  releaseUse:lease=>{store.internal('account.use.ended',null,()=>{const use=accountUseRow(store,lease.id);if(use?.nonce===lease.nonce)store.remove('accountUse',lease.id);return {released:use?.nonce===lease.nonce};});},
 };
}
function account(store:Store,id:unknown):ConnectionAccount {
 if(!isAccountId(id))throw new HarnessError('ACCOUNT_NOT_FOUND','Choose a saved subscription account.');
 const saved=accountRow(store,id);if(!saved||!isConnectionProviderId(saved.providerId))throw new HarnessError('ACCOUNT_NOT_FOUND','Choose a saved subscription account.');return saved;
}
export function assertAccountAvailable(store:Store,providerId:string,accountId:string|null,allowDisabled=true):void {
 if(accountId!==null){const saved=account(store,accountId);if(saved.providerId!==providerId)throw new HarnessError('ACCOUNT_PROVIDER_MISMATCH','This account belongs to another provider.');if(!allowDisabled&&!saved.enabled)throw new HarnessError('ACCOUNT_DISABLED','This account was removed. Pick another one from the model menu, or restore it in Settings.');}
 if(isConnectionProviderId(providerId)&&accountResolver(store).isSigningIn?.(providerId,accountId))throw new HarnessError('ACCOUNT_SIGNING_IN','Wait for account sign-in to finish before starting work.');
 if(accountUseRows(store).some(use=>use.providerId===providerId&&use.accountId===accountId&&use.shutdownUnconfirmed))throw new HarnessError('ACCOUNT_CLEANUP_UNCONFIRMED','Native account cleanup is unconfirmed. This account remains blocked.');
}
export function holdAccountUse(store:Store,lease:AccountUseLease):void {
 store.internal('account.use.shutdown_unconfirmed',null,()=>{const use=accountUseRow(store,lease.id);if(use?.nonce===lease.nonce)store.put('accountUse',lease.id,null,{...use,shutdownUnconfirmed:true});return {held:use?.nonce===lease.nonce};});
}
/** Login targets are explicit; omitted targets preserve the original legacy profile. */
export function resolveLoginAccount(store:Store,providerId:ConnectionProviderId,accountId?:string|null):ConnectionAccount|null {
 if(!isConnectionProviderId(providerId))throw new HarnessError('INVALID_INPUT','Choose an available subscription provider.');
 const id=accountId??null;
 if(id===null)return null;const saved=account(store,id);if(saved.providerId!==providerId)throw new HarnessError('ACCOUNT_PROVIDER_MISMATCH','This account belongs to another provider.');if(!saved.enabled)throw new HarnessError('ACCOUNT_DISABLED','Restore this account before signing in.');return saved;
}
export function beginAccountLogin(store:Store,providerId:ConnectionProviderId,accountId?:string|null):{id:string;nonce:string} {
 return store.internal('account.login.started',null,()=>{
  const saved=resolveLoginAccount(store,providerId,accountId),selected=saved?.id??null;
  // Check durable run authority before reserving credential mutation, including side sessions.
  if(accountUseRows(store).some(use=>use.providerId===providerId&&use.accountId===selected)||store.all<Thread>('thread').some(thread=>thread.runId&&thread.modelId&&modelProvider(thread.modelId)===providerId&&(thread.accountId??null)===selected))throw new HarnessError('ACCOUNT_BUSY','This account is still in use. Wait for its native runtime to close before signing in.');
  assertAccountAvailable(store,providerId,selected);
  const lease:LoginLease={id:leaseId(providerId,selected),nonce:randomUUID(),expiresAt:Date.now()+15*60*1000,ownerPid:process.pid};store.put('accountLogin',lease.id,null,lease);return {id:lease.id,nonce:lease.nonce};
 }) as {id:string;nonce:string};
}
export function endAccountLogin(store:Store,lease:{id:string;nonce:string}):void {
 store.internal('account.login.ended',null,()=>{const current=loginLeaseRow(store,lease.id),released=current?.nonce===lease.nonce&&!current.shutdownUnconfirmed;if(released)store.remove('accountLogin',lease.id);return {released};});
}
/** Expiry or a dead console cannot prove that its native children have stopped. */
export function holdAccountLogin(store:Store,lease:{id:string;nonce:string}):void {
 store.internal('account.login.shutdown_unconfirmed',null,()=>{const current=loginLeaseRow(store,lease.id);if(current?.nonce===lease.nonce)store.put('accountLogin',lease.id,null,{...current,shutdownUnconfirmed:true});return {held:current?.nonce===lease.nonce};});
}
function strict(payload:Record<string,unknown>,keys:string[]):void {if(Object.keys(payload).some(key=>!keys.includes(key))||keys.some(key=>!Object.hasOwn(payload,key)))throw new HarnessError('INVALID_INPUT','Invalid account fields.');}
function label(value:unknown):string {if(typeof value!=='string'||!value.trim()||Buffer.byteLength(value)>80||/[\x00-\x1f\x7f]/.test(value))throw new HarnessError('INVALID_INPUT','Use a local account label of 1 to 80 bytes.');return value.trim();}
/** Runs only inside the existing durable command transaction. Profiles are never removed. */
export function changeAccount(store:Store,command:HostCommand):unknown {
 const p=command.payload;
 if(command.threadId!==undefined)throw new HarnessError('INVALID_INPUT','Account commands are workspace settings.');
 if(command.type==='account.create'){
  strict(p,['providerId','label']);if(!isConnectionProviderId(p.providerId))throw new HarnessError('INVALID_INPUT','Choose an available subscription provider.');
  const name=label(p.label),all=accountRows(store);if(all.length>=100||all.filter(saved=>saved.providerId===p.providerId).length>=20)throw new HarnessError('ACCOUNT_LIMIT','This provider has reached its saved account limit.');
  const stamp=new Date().toISOString(),saved:ConnectionAccount={id:randomUUID(),providerId:p.providerId,label:name,enabled:true,createdAt:stamp,updatedAt:stamp};store.put('account',saved.id,null,saved);return saved;
 }
 if(command.type==='account.select'){
  strict(p,['providerId','accountId']);if(!isConnectionProviderId(p.providerId)||(p.accountId!==null&&typeof p.accountId!=='string'))throw new HarnessError('INVALID_INPUT','Choose an available subscription provider and account.');
  assertAccountAvailable(store,p.providerId,p.accountId,false);
  const settings=storedAccountSettings(store)??{theme:'dark',modelId:null},next={...settings,selectedAccounts:{...settings.selectedAccounts,[p.providerId]:p.accountId}};store.put('settings','global',null,next);return next;
 }
 strict(p,command.type==='account.rename'?['accountId','label']:['accountId']);
 if(!['account.rename','account.remove','account.restore'].includes(command.type))throw new HarnessError('INVALID_INPUT','Unknown account command.');
 const saved=account(store,p.accountId),settings=command.type==='account.remove'?storedAccountSettings(store):null,next={...saved,updatedAt:new Date().toISOString(),...(command.type==='account.rename'?{label:label(p.label)}:{enabled:command.type==='account.restore'})};store.put('account',saved.id,null,next);
 if(command.type==='account.remove'&&settings?.selectedAccounts?.[saved.providerId]===saved.id)store.put('settings','global',null,{...settings,selectedAccounts:{...settings.selectedAccounts,[saved.providerId]:null}});
 return next;
}
