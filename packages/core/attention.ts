import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HarnessError, type Snapshot, type Thread, type WorkspaceEvent } from '../contracts/index.ts';
import { attentionCommandSchema, attentionItemSchema, type AttentionCommand, type AttentionDelivery, type AttentionEnvelope, type AttentionItem } from '../contracts/attention.ts';
import { getPreferences } from '../contracts/preferences.ts';
import { Store } from '../storage/store.ts';
import { checkedDurableState, durableStateRow, durableStateRows, parseDurableStateJson } from '../storage/durable-rows.ts';

interface RunFailure {threadId:string;runId:string;epoch:number;projectId:string|null;occurredAt:string}
interface StoredAttention {item:AttentionItem;claimedKey?:string;pending:boolean;queuedAt?:string;epoch?:number}
const storedAttentionSchema=z.strictObject({
 item:attentionItemSchema,
 claimedKey:z.string().min(1).max(1200).optional(),
 pending:z.boolean(),
 queuedAt:z.string().datetime().optional(),
 epoch:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});
const runFailureSchema=z.strictObject({
 threadId:z.string().min(1).max(1000),
 runId:z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/),
 epoch:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
 projectId:z.string().min(1).max(1000).nullable(),
 occurredAt:z.string().datetime(),
});
function invalidAttentionState():never{throw new HarnessError('ATTENTION_STORE_INVALID','Durable attention state is invalid.');}
const word=(value:string,limit:number)=>value.replace(/\s+/g,' ').trim().slice(0,limit);
const runtimeIntentSchema=z.looseObject({kind:z.literal('compaction'),previousStatus:z.enum(['ready','working','awaiting_input','stopped','interrupted','completed','failed'])});
const settingsObjectSchema=z.looseObject({});
function attentionEvidenceError(error:unknown):boolean{
 return error instanceof HarnessError&&error.code==='ATTENTION_STORE_INVALID';
}
function storedAttentionInitialized(store:Store):boolean{
 try{
  const row=durableStateRow(store,'attentionMeta','initialized',invalidAttentionState);
  if(!row)return false;
  const marker=row.value;
  if(row.threadId!==null||typeof marker!=='boolean')invalidAttentionState();
  return marker;
 }catch(error){
  // Initialization is suppression evidence for replaying existing Inbox items.
  // If it cannot be trusted, err toward visibility rather than hiding attention
  // or making host startup depend on a read-only projection row.
  if(attentionEvidenceError(error))return true;
  throw error;
 }
}
function storedGlobalSettings(store:Store):Snapshot["settings"]|null{
 const row=store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get('settings','global') as {threadId:string|null;body:string}|undefined;
 if(!row||row.threadId!==null)return null;
 try{
  const settings=JSON.parse(row.body);
  return settingsObjectSchema.safeParse(settings).success?settings as Snapshot["settings"]:null;
 }catch{return null;}
}

/** A durable read projection of the personal Store. No task, approval or scheduler authority. */
export class AttentionRepository {
 constructor(private readonly store:Store,private readonly now:()=>Date=()=>new Date()){}
 private storedAttentionRows():StoredAttention[]{
  return durableStateRows(this.store,'attentionItem',invalidAttentionState).map(({id,threadId,value})=>{
   const saved=checkedDurableState(storedAttentionSchema,value,invalidAttentionState);
   if(saved.item.id!==id||threadId!==saved.item.threadId)invalidAttentionState();
   return saved;
  });
 }
 private storedAttention(id:string):StoredAttention|null{
  const row=durableStateRow(this.store,'attentionItem',id,invalidAttentionState);
  if(!row)return null;
  const saved=checkedDurableState(storedAttentionSchema,row.value,invalidAttentionState);
  if(saved.item.id!==id||row.threadId!==saved.item.threadId)invalidAttentionState();
  return saved;
 }
 /** Bulk-loaded durable evidence for one projection pass. #3738 — ordinary
  * inbox operations previously issued one runFailure query per thread and one
  * runtimeIntent query per failure on every poll; both are batched into one
  * scan per kind here with identical per-row validation. */
 private loadRunFailureEvidence():{failuresFor:(threadId:string)=>RunFailure[];intents:Map<string,{threadId:string|null;kind?:string}>}{
  // runFailure rows are bulk-selected as raw bodies but parsed lazily per
  // consuming thread: exactly the pre-batch semantics, where corruption in an
  // orphaned or unrelated row could never make this thread's projection
  // unreadable, while evidence actually consumed stays fail-closed.
  const rawFailures=new Map<string,{id:string;threadId:string|null;body:string}[]>();
  for(const row of this.store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all('runFailure') as {id:string;threadId:string|null;body:string}[]){
   const key=row.threadId??'';
   const list=rawFailures.get(key)??[];
   list.push(row);
   rawFailures.set(key,list);
  }
  const parsedCache=new Map<string,RunFailure[]>();
  const failuresFor=(threadId:string):RunFailure[]=>{
   const cached=parsedCache.get(threadId);
   if(cached)return cached;
   const rows=(rawFailures.get(threadId)??[]).map(({id,threadId:sqlThreadId,body})=>{
    const value=parseDurableStateJson(body,invalidAttentionState);
    const failure=checkedDurableState(runFailureSchema,value,invalidAttentionState);
    if(failure.runId!==id||sqlThreadId!==threadId||failure.threadId!==threadId)invalidAttentionState();
    return failure;
   });
   parsedCache.set(threadId,rows);
   return rows;
  };
  // Runtime intent rows are loaded with raw bodies and parsed per row: the
  // pre-batch semantics treat malformed JSON or schema-invalid evidence as
  // absent (suppression can never be proven by untrusted evidence), so one
  // corrupt row must never make the whole inbox unreadable. The generic bulk
  // loader parses every row eagerly and cannot express that isolation.
  const intents=new Map<string,{threadId:string|null;kind?:string}>();
  const intentRows=this.store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all('runtimeIntent') as {id:string;threadId:string|null;body:string}[];
  for(const row of intentRows){
   try{
    const value=parseDurableStateJson(row.body,invalidAttentionState);
    const kind=(checkedDurableState(runtimeIntentSchema,value,invalidAttentionState) as {kind?:string}).kind;
    intents.set(row.id,{threadId:row.threadId,kind});
   }catch(error){if(!attentionEvidenceError(error))throw error;}
  }
  return{failuresFor,intents};
 }
 private projectedSync(settled?:WorkspaceEvent):StoredAttention[]{
  const snapshot=this.store.attentionProjection(),threads=new Map(snapshot.threads.map(thread=>[thread.id,thread])),existing=new Map(this.storedAttentionRows().map(value=>[value.item.id,value])),seeded=storedAttentionInitialized(this.store),stamp=this.now().toISOString();
  const evidence=this.loadRunFailureEvidence();
  // Matches storedRuntimeIntent: untrusted evidence (including a threadId
  // mismatch) cannot prove suppression, so it is treated as absent, never fatal.
  const intentFor=(runId:string,threadId:string):{kind?:string}|null=>{
   const row=evidence.intents.get(runId);
   if(!row||row.threadId!==threadId)return null;
   return{kind:row.kind};
  };
  const projected:StoredAttention[]=[];
  const completionKey=(threadId:string,kind:AttentionItem['kind'],epoch:number)=>JSON.stringify([threadId,kind,epoch]);
  const existingCompletions=new Map<string,StoredAttention>();
  for(const saved of existing.values()){
   if((saved.item.kind!=='thread-completed'&&saved.item.kind!=='thread-failed')||saved.epoch===undefined)continue;
   const key=completionKey(saved.item.threadId,saved.item.kind,saved.epoch);
   if(!existingCompletions.has(key))existingCompletions.set(key,saved);
  }
  const add=(thread:Thread,id:string,kind:AttentionItem['kind'],state:AttentionItem['state'],summary:string,destination:AttentionItem['destination'],occurredAt?:string,epoch=thread.epoch)=>{
   const previous=existing.get(id),notificationKey=id+':'+state,newFailure=Boolean(previous&&previous.item.state!==state&&state==='failed');
   if(previous&&(previous.item.threadId!==thread.id||(previous.item.projectId??null)!==(thread.projectId??null)))return;
   const item:AttentionItem={id,kind,threadId:thread.id,...(thread.projectId?{projectId:thread.projectId}:{}),title:word(thread.title,200),summary:word(summary,2000),state,createdAt:previous?.item.createdAt??occurredAt??(seeded?stamp:thread.updatedAt),updatedAt:previous?.item.updatedAt??stamp,read:newFailure?false:previous?.item.read??false,popupDismissed:newFailure?false:previous?.item.popupDismissed??false,actionable:state==='needs-input'||state==='needs-review',notificationKey,destination};
   const comparable=(value:AttentionItem)=>JSON.stringify({...value,updatedAt:''});
   if(previous&&comparable(previous.item)!==comparable(item))item.updatedAt=stamp;
   const pending=state!=='resolved'&&(newFailure?seeded:previous?.pending??seeded)&&!item.read&&!item.popupDismissed;
   projected.push({item:attentionItemSchema.parse(item),...(previous?.claimedKey?{claimedKey:previous.claimedKey}:{}),pending,...(pending?{queuedAt:newFailure?stamp:previous?.queuedAt??(kind==='thread-failed'?item.createdAt:stamp)}:previous?.queuedAt?{queuedAt:previous.queuedAt}:{}),...(kind==='thread-completed'||kind==='thread-failed'?{epoch}:{})});
  };
  for(const request of snapshot.requests){const thread=threads.get(request.threadId);if(!thread)continue;add(thread,'request:'+request.id+':'+request.revision,'request',request.status==='pending'?'needs-input':'resolved',request.prompt||request.title,{threadId:thread.id,...(thread.projectId?{projectId:thread.projectId}:{}),requestId:request.id});}
  for(const operation of snapshot.operations){const thread=threads.get(operation.threadId);if(!thread||operation.approved&&operation.status!=='failed'&&operation.status!=='unknown'&&operation.status!=='succeeded'&&operation.status!=='cancelled')continue;const state=operation.status==='failed'||operation.status==='unknown'?'failed':operation.status==='prepared'&&!operation.approved?'needs-review':'resolved';add(thread,'operation:'+operation.id+':'+operation.revision,'operation',state,operation.description,{threadId:thread.id,...(thread.projectId?{projectId:thread.projectId}:{}),operationId:operation.id},operation.createdAt);}
  const settledRun=(settled?.payload as {result?:{runId?:unknown}}|undefined)?.result?.runId;
  const observedRun=typeof settledRun==='string'&&/^[A-Za-z0-9_.:-]{1,200}$/.test(settledRun)&&intentFor(settledRun,(settled?.threadId??''))?.kind!=='compaction'?settledRun:undefined;
  for(const thread of snapshot.threads){
   let failedEpoch=false;
   for(const failure of evidence.failuresFor(thread.id)){
    if(failure.projectId!==(thread.projectId??null))continue;
    if(typeof failure.runId!=='string'||!/^[A-Za-z0-9_.:-]{1,200}$/.test(failure.runId)||!Number.isSafeInteger(failure.epoch)||failure.epoch<0||failure.epoch>thread.epoch)continue;
    if(!attentionItemSchema.shape.createdAt.safeParse(failure.occurredAt).success||intentFor(failure.runId,thread.id)?.kind==='compaction')continue;
    if(failure.epoch===thread.epoch)failedEpoch=true;
    add(thread,'thread:'+thread.id+':'+failure.runId+':failed','thread-failed','failed','The task could not finish. Open the conversation for details.',{threadId:thread.id,...(thread.projectId?{projectId:thread.projectId}:{})},failure.occurredAt,failure.epoch);
   }
   if(thread.status==='completed'||thread.status==='failed'&&!failedEpoch||thread.status==='ready'&&!thread.runId&&settled?.threadId===thread.id&&observedRun){
    const kind=thread.status==='failed'?'thread-failed':'thread-completed',prior=existingCompletions.get(completionKey(thread.id,kind,thread.epoch)),id=prior?.item.id??'thread:'+thread.id+':'+(settled?.threadId===thread.id&&observedRun?observedRun:thread.epoch)+':'+(kind==='thread-failed'?'failed':'completed');
    add(thread,id,kind,kind==='thread-failed'?'failed':'completed',kind==='thread-failed'?'The task could not finish. Open the conversation for details.':'The response finished. Open the conversation to review its result.',{threadId:thread.id,...(thread.projectId?{projectId:thread.projectId}:{})},settled?.threadId===thread.id?settled.occurredAt:thread.updatedAt);
   }
  }
  // Completed observations remain useful history while a later run is active.
  const projectedIds=new Set(projected.map(value=>value.item.id));
  for(const saved of existing.values())if((saved.item.kind==='thread-completed'||saved.item.kind==='thread-failed')&&!projectedIds.has(saved.item.id)){const owner=threads.get(saved.item.threadId);if(owner&&(owner.projectId??null)===(saved.item.projectId??null))projected.push(saved);}
  // A muted thread's pending completions are consumed silently: history stays, delivery never sees them.
  const mutedOwners=new Set(snapshot.threads.filter(thread=>thread.presentation?.completionAlertsMuted===true).map(thread=>thread.id));
  if(mutedOwners.size)for(const value of projected)if(value.item.kind==='thread-completed'&&value.pending&&mutedOwners.has(value.item.threadId)){value.pending=false;value.claimedKey=value.item.notificationKey;}
  const changed=projected.filter(value=>JSON.stringify(existing.get(value.item.id))!==JSON.stringify(value));
  const persist=()=>{for(const value of changed)this.store.put('attentionItem',value.item.id,value.item.threadId,value);if(!seeded)this.store.put('attentionMeta','initialized',null,true);};
  if(!seeded||changed.length){if(this.store.inTransaction)persist();else this.store.internal('attention.projected',null,persist);}
  return projected.toSorted((a,b)=>b.item.createdAt.localeCompare(a.item.createdAt)||a.item.id.localeCompare(b.item.id)).slice(0,1000);
 }
 private sync(settled?:WorkspaceEvent):AttentionItem[]{
  return this.projectedSync(settled).map(value=>value.item);
 }
 /** Synchronize, then durably consume every persisted pending completion of one thread before its mute state changes. Called inside a command transaction. */
 prepareCompletionMuteChange(threadId:string):void{
  this.sync();
  const pending=this.store.all<StoredAttention>('attentionItem').filter(value=>value.item.threadId===threadId&&value.item.kind==='thread-completed'&&value.pending);
  if(!pending.length)return;
  const write=()=>{for(const saved of pending)this.store.put('attentionItem',saved.item.id,threadId,{...saved,pending:false,claimedKey:saved.item.notificationKey});};
  if(this.store.inTransaction)write();else this.store.internal('attention.mute.consumed',threadId,write);
 }
 read():AttentionEnvelope{const items=this.sync();return{items,unread:items.filter(item=>!item.read).length,sequence:this.store.sequence};}
 watch():()=>void{return this.store.subscribe(event=>{if(event.type==='runtime.settled'||event.type==='run.failed')this.sync(event.type==='runtime.settled'?event:undefined);});}
 destination(eventId:string):AttentionItem['destination']{const item=this.sync().find(value=>value.id===eventId);if(!item)throw new HarnessError('NOT_FOUND','This inbox item is no longer available.');return item.destination;}
 command(input:AttentionCommand){const parsed=attentionCommandSchema.parse(input);this.destination(parsed.eventId);return this.store.command({id:parsed.id,type:'attention.'+parsed.type,payload:{eventId:parsed.eventId}},()=>{const stored=this.storedAttention(parsed.eventId);if(!stored)throw new HarnessError('NOT_FOUND','Inbox item is unavailable.');const item={...stored.item,...(parsed.type==='dismiss-popup'?{popupDismissed:true}:{read:parsed.type==='read'})};this.store.put('attentionItem',item.id,item.threadId,{...stored,item,pending:parsed.type==='unread'?false:stored.pending});return item;});}
 /** Consume a new delivery before presentation: crash/reconnect cannot replay sound. The durable Inbox remains. */
 claimDelivery():AttentionDelivery{
  // #3738 — the projection pass already loaded every durable row in bulk; the
  // delivery claim reuses those rows instead of re-reading each item (N+1).
  const rows=this.projectedSync(),now=this.now().getTime(),fresh:AttentionItem[]=[],consumed:{item:AttentionItem;saved:StoredAttention}[]=[];
  const muted=new Set(this.store.all<Thread>('thread').filter(thread=>thread.presentation?.completionAlertsMuted===true).map(thread=>thread.id));
  for(const saved of rows){
   const item=saved.item;
   if(!saved?.pending||saved.claimedKey===item.notificationKey||item.read||item.popupDismissed||item.state==='resolved')continue;
   // Defense in depth: a muted completion is consumed but never returned, regardless of batch size.
   if(item.kind==='thread-completed'&&muted.has(item.threadId)){consumed.push({item,saved});continue;}
   const isFresh=now-Date.parse(saved.queuedAt??item.createdAt)<=5*60_000;
   if(isFresh){
    // Overflow is still eligible for the next poll, not part of this claim.
    if(fresh.length>=30)continue;
    fresh.push(item);
   }
   consumed.push({item,saved});
  }
  if(consumed.length){const write=()=>{for(const {item,saved} of consumed)this.store.put('attentionItem',item.id,item.threadId,{...saved,pending:false,claimedKey:item.notificationKey});};if(this.store.inTransaction)write();else this.store.internal('attention.delivery.claimed',null,write);}
  const preferences=getPreferences(storedGlobalSettings(this.store)??{});
  return{items:fresh,preferences:{threadNotifications:preferences.threadNotifications,inAppNotifications:preferences.inAppNotifications,volume:preferences.notificationVolume,preview:preferences.notificationPreview,quietHours:preferences.notificationQuietHours}};
 }
 markOpen(eventId:string){const destination=this.destination(eventId);this.command({id:randomUUID(),eventId,type:'read'});return destination;}
}
