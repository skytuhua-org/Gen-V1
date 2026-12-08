import {z} from 'zod';
import {journalReadRecord,journalCompareAndSwap} from './journal.ts';

export type FileReviewIdentity={fingerprint:string}|{unavailable:string};
export type ViewedRowState='viewed'|'changed'|'unviewed'|'unavailable';
export type ViewedView='staged'|'unstaged';
export const VIEWED_CAPACITY=1000;

const pathRule=z.string().min(1).max(1024).refine(value=>!value.includes('\0')&&!value.includes(':')&&!/^[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value),'invalid path');
const entrySchema=z.strictObject({path:pathRule,fingerprint:z.string().regex(/^v1:[0-9a-f]{64}$/),changedSinceViewed:z.boolean(),snapshotRequestedAt:z.number().int().nonnegative().optional()});
export const viewedRecordSchema=z.strictObject({version:z.literal(1),entries:z.array(entrySchema).max(VIEWED_CAPACITY)});
export type ViewedRecord=z.infer<typeof viewedRecordSchema>;
export const emptyViewedRecord=():ViewedRecord=>({version:1,entries:[]});

/** The journal is profile- and origin-local already; the discriminator records that decision. */
export const viewedKey=(owner:string,view:ViewedView)=>'changes-viewed:v1:'+JSON.stringify(['local',owner,view]);
export function parseViewedRecord(raw:unknown):ViewedRecord{return raw===undefined?emptyViewedRecord():viewedRecordSchema.parse(raw);}

/** Reconcile one side's complete snapshot against stored marks: match stays viewed,
 * a fingerprint change becomes a reopen tombstone, absent/unavailable entries drop.
 * Entries based on a causally newer or simultaneous snapshot are preserved rather than
 * rewritten from a panel whose request cannot prove their ordering. */
export function reconcileViewed(record:ViewedRecord,members:ReadonlyMap<string,FileReviewIdentity|undefined>,snapshotRequestedAt?:number,legacySnapshotRequestedAt=0):{record:ViewedRecord;states:Map<string,ViewedRowState>}{
 const states=new Map<string,ViewedRowState>(),saved=new Map(record.entries.map(entry=>[entry.path,entry])),entries:ViewedRecord['entries']=[],preserved=new Set<string>(),currentIsOlder=(mark:ViewedRecord['entries'][number])=>snapshotRequestedAt!==undefined&&(mark.snapshotRequestedAt??legacySnapshotRequestedAt)>=snapshotRequestedAt;
 for(const [path,identity]of members){
  const mark=saved.get(path);
  if(!identity||'unavailable'in identity){
   states.set(path,'unavailable');
   if(mark&&currentIsOlder(mark)){entries.push(mark);preserved.add(path);}
   continue;
  }
  if(!mark){states.set(path,'unviewed');continue;}
  const changed=mark.fingerprint!==identity.fingerprint||mark.changedSinceViewed;
  states.set(path,changed?'changed':'viewed');
  if(currentIsOlder(mark)){entries.push(mark);preserved.add(path);continue;}
  if(!changed){entries.push(mark);continue;}
  entries.push({path,fingerprint:identity.fingerprint,changedSinceViewed:true,...(snapshotRequestedAt===undefined?{}:{snapshotRequestedAt})});
 }
 for(const mark of record.entries)if(!preserved.has(mark.path)&&!members.has(mark.path)&&currentIsOlder(mark))entries.push(mark);
 return{record:{version:1,entries},states};
}

const sameEntry=(a:{fingerprint:string;changedSinceViewed:boolean;snapshotRequestedAt?:number}|undefined,b:{fingerprint:string;changedSinceViewed:boolean;snapshotRequestedAt?:number}|undefined)=>!!a&&!!b&&a.fingerprint===b.fingerprint&&a.changedSinceViewed===b.changedSinceViewed&&a.snapshotRequestedAt===b.snapshotRequestedAt;
const entryKey=(entry:ViewedRecord['entries'][number])=>[entry.path,entry.fingerprint,entry.changedSinceViewed?'1':'0',entry.snapshotRequestedAt??''].join('\0');
/** Order is presentation-local, not viewed-state evidence. Compare entries as a multiset so
 * two panels with different row order do not rewrite each other's equivalent checklist forever. */
export function sameViewedEntries(a:ViewedRecord['entries'],b:ViewedRecord['entries']):boolean{
 if(a.length!==b.length)return false;
 const counts=new Map<string,number>();
 for(const entry of a)counts.set(entryKey(entry),(counts.get(entryKey(entry))??0)+1);
 for(const entry of b){
  const key=entryKey(entry),count=counts.get(key);
  if(!count)return false;
  if(count===1)counts.delete(key);else counts.set(key,count-1);
 }
 return counts.size===0;
}
/** Three-way merge a snapshot reconciliation into the latest journal value. Rows changed
 * by another writer since this panel read the journal keep that newer state; only rows
 * still at the exact base entry are updated or pruned from the loaded snapshot. */
export function mergeReconciledViewed(base:ViewedRecord,reconciled:ViewedRecord,latest:ViewedRecord):ViewedRecord{
 const before=new Map(base.entries.map(entry=>[entry.path,entry])),current=new Map(latest.entries.map(entry=>[entry.path,entry])),entries:ViewedRecord['entries']=[],handled=new Set<string>();
 for(const row of reconciled.entries){
  const initial=before.get(row.path),now=current.get(row.path);
  if(sameEntry(initial,now))entries.push(row);
  else if(now){
   if(row.fingerprint===now.fingerprint&&row.changedSinceViewed!==now.changedSinceViewed)entries.push(row.changedSinceViewed?now:row);
   else{
    const rowCausal=row.snapshotRequestedAt??-1,nowCausal=now.snapshotRequestedAt??-1;
    entries.push(rowCausal>nowCausal?row:now);
   }
  }
  handled.add(row.path);
 }
 for(const row of latest.entries){
  if(handled.has(row.path))continue;
  const initial=before.get(row.path);
  if(!initial||!sameEntry(initial,row))entries.push(row);
 }
 if(entries.length>VIEWED_CAPACITY)throw new Error('The viewed checklist is full. Clear viewed marks and try again.');
 return{version:1,entries};
}

export function markViewed(record:ViewedRecord,path:string,fingerprint:string,snapshotRequestedAt?:number):ViewedRecord{
 const existing=record.entries.find(entry=>entry.path===path);
 if(existing?.snapshotRequestedAt!==undefined&&snapshotRequestedAt!==undefined&&existing.snapshotRequestedAt>snapshotRequestedAt){
  if(existing.changedSinceViewed)throw new Error('A newer changed state is already saved. Refresh before marking this file viewed.');
  return record;
 }
 const entries=record.entries.filter(entry=>entry.path!==path);
 entries.push({path,fingerprint,changedSinceViewed:false,...(snapshotRequestedAt===undefined?{}:{snapshotRequestedAt})});
 if(entries.length>VIEWED_CAPACITY)throw new Error('The viewed checklist is full. Clear viewed marks and try again.');
 return{version:1,entries};
}
export function unmarkViewed(record:ViewedRecord,path:string):ViewedRecord{return{version:1,entries:record.entries.filter(entry=>entry.path!==path)};}

/** Merge-and-commit one mutation through the durable CAS, bounded to three attempts. */
export async function mutateViewed(key:string,mutate:(record:ViewedRecord)=>ViewedRecord):Promise<boolean>{
 for(let attempt=0;attempt<3;attempt++){
  const record=await journalReadRecord(key),current=parseViewedRecord(record?.value);
  if(await journalCompareAndSwap(key,record?.generation,mutate(current)))return true;
 }
 return false;
}
