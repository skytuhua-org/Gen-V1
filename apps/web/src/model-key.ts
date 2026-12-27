import {isAccountId} from '../../../packages/contracts/accounts';
import type {ModelInfo,Snapshot,Thread} from '../../../packages/contracts';

/** One menu entry is a model on one account. The provider's main sign-in keeps the plain model id. */
export const modelKey=(modelId:string,accountId?:string|null)=>accountId?`${modelId}#${accountId}`:modelId;
export function splitModelKey(key:string):{modelId:string;accountId:string|null}{
  const at=key.lastIndexOf('#'),accountId=key.slice(at+1);
  return at>0&&isAccountId(accountId)?{modelId:key.slice(0,at),accountId}:{modelId:key,accountId:null};
}
export const threadModelKey=(thread:Pick<Thread,'modelId'|'accountId'>|undefined)=>thread?.modelId?modelKey(thread.modelId,thread.accountId):null;
/** The model a new chat starts with: the last picked model on its provider's default account. */
export const defaultModelKey=({modelId,selectedAccounts}:Pick<Snapshot['settings'],'modelId'|'selectedAccounts'>)=>modelId?modelKey(modelId,(selectedAccounts as Record<string,string|null>|undefined)?.[modelId.split('/')[0]]):null;
/** Menu entries carry their key as id, so every lookup by id already tells accounts apart. */
export const keyedModels=(models:ModelInfo[]):ModelInfo[]=>models.map(model=>({...model,id:modelKey(model.id,model.accountId)}));
