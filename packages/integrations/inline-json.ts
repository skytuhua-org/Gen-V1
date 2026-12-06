const JSON_LIMITS={entries:10000,depth:20,stringBytes:128*1024,totalBytes:1024*1024} as const;
function copyJson(value:unknown,label:string,rejectExternalLoaders:boolean,maxBytes=JSON_LIMITS.totalBytes):unknown {
 let entries=0;
 const copy=(item:unknown,depth:number):unknown=>{
  if(++entries>JSON_LIMITS.entries||depth>JSON_LIMITS.depth)throw Error(label+' exceeds its bound');
  if(item===null||typeof item==='boolean'||typeof item==='number'&&Number.isFinite(item))return item;
  if(typeof item==='string'){
   if(rejectExternalLoaders&&(Buffer.byteLength(item)>JSON_LIMITS.stringBytes||/^\s*(?:file:|package:)/i.test(item)))throw Error('Evaluation requires inline JSON without external loaders');
   return item;
  }
  if(Array.isArray(item))return item.map(value=>copy(value,depth+1));
  if(item&&typeof item==='object'){
   const prototype=Object.getPrototypeOf(item);
   if(prototype===Object.prototype||prototype===null)return Object.fromEntries(Object.entries(item).map(([key,value])=>[key,copy(value,depth+1)]));
  }
  throw Error(label+' requires inline JSON values');
 };
 const result=copy(value,0);if(Buffer.byteLength(JSON.stringify(result))>maxBytes)throw Error(label+' exceeds its bound');return result;
}
/** General integration arguments are data only. Unlike evaluator configuration,
 * their strings are ordinary data and may mention file: or package: text. */
export function boundedIntegrationJson(value:unknown):unknown {
 return copyJson(value,'Integration arguments',false);
}
/** The evaluator accepts data only; upstream file/package loader syntax is not data. */
export function inlineJson(value:unknown):unknown {
 return copyJson(value,'Evaluation inline JSON',true);
}
