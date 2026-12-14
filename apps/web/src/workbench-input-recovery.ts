import {sameLogicalOwner,workbenchInputRecoveryRequestV1Schema,workbenchInputRecoveryResultV1Schema,type LogicalOwnerV1,type WorkbenchInputRecoveryRequestV1,type WorkbenchInputRecoveryResultV1} from '../../../packages/contracts/source-selection';
import {journalCompareAndSwap,journalEntries,journalFlush,journalReadRecord} from './journal';

type RecoveryReceipt={commandId:string;eventSeq:number;result:WorkbenchInputRecoveryResultV1};
export const recoveryCommandKey=(owner:LogicalOwnerV1,inputId:string)=>`source-input-recovery:${encodeURIComponent(JSON.stringify([owner.threadId,owner.projectId,owner.workspaceId,inputId]))}`;
const recoveryKeyTarget=(key:string):{owner:LogicalOwnerV1;inputId:string}|undefined=>{
 if(!key.startsWith('source-input-recovery:'))return undefined;
 try{
  const decoded=JSON.parse(decodeURIComponent(key.slice('source-input-recovery:'.length))) as unknown;
  if(!Array.isArray(decoded)||decoded.length!==4||decoded.some(value=>value!==null&&typeof value!=='string'))return undefined;
  return {owner:{threadId:decoded[0] as string,projectId:decoded[1] as string|null,workspaceId:decoded[2] as string|null},inputId:decoded[3] as string};
 }catch{return undefined;}
};
const unreadableRecovery=()=>Error('One active recovery command is unreadable. Valid recovery commands were retained; keep this window open and retry after the journal recovers.');
export interface PendingInputRecoveryRead{
 pending:WorkbenchInputRecoveryRequestV1[];
 degraded:boolean;
 error?:Error;
}

/** Reads each recovery row independently so one corrupt journal record cannot erase valid retry custody. */
export async function readPendingInputRecoveries(owner:LogicalOwnerV1):Promise<PendingInputRecoveryRead>{
 const pending:WorkbenchInputRecoveryRequestV1[]=[];
 let degraded=false,error:Error|undefined;
 for(const {key,record} of await journalEntries()){
  const target=recoveryKeyTarget(key);
  if(!target||!sameLogicalOwner(target.owner,owner)||!record.value)continue;
  let value:WorkbenchInputRecoveryRequestV1;
  try{value=workbenchInputRecoveryRequestV1Schema.parse(record.value);}
  catch{degraded=true;error??=unreadableRecovery();continue;}
  if(sameLogicalOwner(value.logicalOwner,owner)&&key===recoveryCommandKey(owner,value.inputId))pending.push(value);
  else{degraded=true;error??=unreadableRecovery();}
 }
 return {pending,degraded,error};
}

// Legacy callers that cannot carry partial degradation still fail closed when every active row is unreadable.
export async function pendingInputRecoveries(owner:LogicalOwnerV1):Promise<WorkbenchInputRecoveryRequestV1[]>{
 const read=await readPendingInputRecoveries(owner);
 if(read.degraded&&!read.pending.length&&read.error)throw read.error;
 return read.pending;
}

/** This local record is retry custody for an existing host input, never a queue
 * or permission to alter task state. A failed acknowledgment freezes the exact
 * command until its matching receipt or a definitive host rejection arrives. */
export async function recoverWorkbenchInput(owner:LogicalOwnerV1,inputId:string,action:WorkbenchInputRecoveryRequestV1['action'],send:(request:WorkbenchInputRecoveryRequestV1)=>Promise<RecoveryReceipt>):Promise<RecoveryReceipt> {
 const key=recoveryCommandKey(owner,inputId);
 await journalFlush();
 for(let attempt=0;attempt<8;attempt++){
  const record=await journalReadRecord<unknown>(key);
  if(!record?.value){
   const request=workbenchInputRecoveryRequestV1Schema.parse({commandId:crypto.randomUUID(),logicalOwner:owner,inputId,action});
   if(!await journalCompareAndSwap(key,record?.generation,request))continue;
   continue;
  }
  let request:WorkbenchInputRecoveryRequestV1;try{request=workbenchInputRecoveryRequestV1Schema.parse(record.value);}catch(cause){throw Error('The active recovery command is unreadable. Keep this window open and retry after the journal recovers.',{cause});}
  if(!sameLogicalOwner(request.logicalOwner,owner)||request.inputId!==inputId)throw Error('The recovery command owner changed.');
  if(request.action!==action)throw Error(`The earlier result is uncertain. Retry ${request.action} before choosing another action.`);
  let receipt:RecoveryReceipt;
  try{receipt=await send(request);}catch(cause){
   if(cause&&typeof cause==='object'&&'details' in cause&&(cause.details as {recoveryAccepted?:boolean}|undefined)?.recoveryAccepted===false)await journalCompareAndSwap(key,record.generation,null);
   throw cause;
  }
  const result=workbenchInputRecoveryResultV1Schema.parse(receipt.result);
  if(receipt.commandId!==request.commandId||result.inputId!==request.inputId||result.action!==request.action)throw Error('The recovery receipt does not match the retained command.');
  await journalCompareAndSwap(key,record.generation,null);
  return {...receipt,result};
 }
 throw Error('The recovery choice changed in another window. No new action was sent.');
}
