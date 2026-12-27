/** Loss-aware and native compaction custody boundary: candidate registry,
 * inflight serialization, native commit admission gates, precompute experiment
 * custody, and model-observation accounting. The host Service wires exact
 * collaborator access; every admission fence, generation compare-and-settle
 * step, and ownership assertion here is behavior-identical to the original
 * inline implementation. */
import { randomUUID } from "node:crypto";
import { HarnessError, EMPTY_USAGE, type HostCommand, type ResourceGrant, type RunContext, type RuntimeAdapter, type RuntimeEvent, type RuntimeUsage, type StartRun, type Thread } from "../contracts/index.ts";
import { Store, digest, compactionOwnerKey, type CompactionAttemptRecord } from "../storage/store.ts";
import { capabilityEnabled } from "./capability-flags.ts";
import { modelProvider } from './accounts.ts';
import { withApprovedProjectContext } from './approved-project-context.ts';
import { createCompactionCandidateRegistry, applyCompactionCandidate, createPrecomputeExperiment } from './context-compaction.ts';
import { readCompactionHostCut, prepareNativeCompaction, nativeCompactionEnvelope, requireNativeCompactionReceipt } from './native-compaction-protection.ts';
import type { NativeCompactionAdmissionV1, NativeCompactionAckV1, NativeCompactionReceiptV1 } from '../contracts/native-compaction.ts';
import { modelRequestObservationV1Schema, type ModelRequestObservationV1 } from "../contracts/model-request.ts";
import type { RequestContextBasis, } from './request-custody.ts';
import { type RequestContextV1 } from '../contracts/request-context.ts';
import type { ContextAuxiliaryCoordinator } from './context-auxiliary.ts';
import type { MemoryCheckpointRequirementV1 } from '../contracts/memory-checkpoint.ts';
import { z } from 'zod';
import { Sha256Hex } from '../contracts/hashing.ts';
import { checkedDurableState, parseDurableStateJson } from '../storage/durable-rows.ts';

const latestRequestContextReceiptSchema = z.looseObject({
  receipt: z.looseObject({
    requestId: z.string().min(1).max(500),
    owner: z.looseObject({threadId: z.string().min(1), workspaceId: z.string().min(1)}),
    contextGeneration: z.number().int().nonnegative(),
    sourceCut: z.looseObject({revisionDigest: Sha256Hex}),
    modelBinding: z.looseObject({modelId: z.string().min(1), accountId: z.string().nullable()}),
    instructionDigest: Sha256Hex,
    toolRegistryDigest: Sha256Hex,
    segments: z.array(z.looseObject({
      category: z.enum(['SYSTEM', 'INSTRUCTION', 'MEMORY', 'USER', 'TOOL', 'REFERENCE']),
      sourceId: z.string().min(1), sourceRevision: z.number().int().nonnegative(),
    })).max(1024),
  }),
});

function invalidRequestReceipt(): never {
  throw new HarnessError('INVALID_REQUEST_CONTEXT', 'The saved request receipt is invalid.');
}

const now = () => new Date().toISOString();

export interface ServiceCompactionCustodyDeps {
  store: Store;
  runtime: RuntimeAdapter;
  contextAuxiliary: ContextAuxiliaryCoordinator;
  aborts: Map<string, AbortController>;
  isClosed(): boolean;
  thread(id: string): Thread;
  assertNoOtherRun(threadId: string): void;
  requestBasis(thread: Thread, modelId: string, thinkingLevel: string | null | undefined): RequestContextBasis;
  binding(thread: Thread, providerId: string): { accountId: string | null };
  memoryRequirement(threadId: string): Promise<MemoryCheckpointRequirementV1 | undefined>;
  retainController(control: AbortController): void;
  releaseController(threadId: string, control: AbortController): void;
  runtimeFailure(ctx: RunContext, error: unknown): void;
  background(promise: Promise<unknown>): void;
  deliverOutbox(threadId: string): Promise<unknown>;
  releaseRequest(requestId: string): void;
  afterMaintenance(threadId: string, previous: Thread['status']): Thread['status'];
}

export class ServiceCompactionCustody {
  private readonly registry = createCompactionCandidateRegistry();
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly nativeAdmissions = new Map<string, {request: NativeCompactionAdmissionV1; assertCurrent: () => void; attempted: boolean; accepted: boolean}>();
  private readonly modelOwners = new Map<string, {ctx: RunContext; candidateId: string; ownerKey: string; binding: CompactionAttemptRecord['metadata']['binding']}>();
  private readonly precomputeExperiments = new Map<string, ReturnType<typeof createPrecomputeExperiment>>();
  constructor(private readonly deps: ServiceCompactionCustodyDeps) {}

  isInflight(threadId: string): boolean { return this.inflight.has(threadId); }
  clearNativeAdmissions(): void { this.nativeAdmissions.clear(); }
  cancelPrecomputeExperiments(): void { for (const experiment of this.precomputeExperiments.values()) experiment.cancel(); this.precomputeExperiments.clear(); }
  clearModelOwners(): void { this.modelOwners.clear(); }

  /** Mint a deterministic candidate from the latest admitted receipt and record the verdict in usage.
   * Never mutates native history; candidates carry metadata only. */
  private latestRequestReceipt(threadId:string):RequestContextV1|null {
    const row = this.deps.store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind='requestContextReceipt' AND thread_id=? ORDER BY rowid DESC LIMIT 1").get(threadId) as {id: string; threadId: string | null; body: string} | undefined;
    if (!row) return null;
    const record = checkedDurableState(latestRequestContextReceiptSchema, parseDurableStateJson(row.body, invalidRequestReceipt), invalidRequestReceipt);
    const receipt = record.receipt as unknown as RequestContextV1;
    if (receipt.requestId !== row.id || receipt.owner.threadId !== threadId || row.threadId !== threadId) invalidRequestReceipt();
    return receipt;
  }
  private compactionBindingOf(receipt:RequestContextV1){
    return {generation:receipt.contextGeneration,modelId:receipt.modelBinding.modelId,accountId:receipt.modelBinding.accountId,workspaceId:receipt.owner.workspaceId,instructionDigest:receipt.instructionDigest,toolRegistryDigest:receipt.toolRegistryDigest,sourceCut:receipt.sourceCut.revisionDigest};
  }
  private precomputeExperimentFor(thread:Thread):ReturnType<typeof createPrecomputeExperiment>{
    const existing=this.precomputeExperiments.get(thread.id);
    if(existing)return existing;
    const experiment=createPrecomputeExperiment({
      enabled:()=>capabilityEnabled('context.precomputeExperimentV1')&&!this.deps.isClosed(),
      maxRetainedTailBytes:64*1024,
      summarize:async input=>{
        if(input.sourceText===undefined)throw new HarnessError('CONTEXT_AUXILIARY_UNAVAILABLE','The fixed precompute source is no longer in custody.');
        const result=await this.deps.contextAuxiliary.summarizePrecompute({threadId:thread.id,epoch:this.deps.thread(thread.id).epoch,binding:input.binding,prefixDigest:input.prefixDigest,sourceText:input.sourceText});
        if(!result)throw new HarnessError('CONTEXT_AUXILIARY_UNAVAILABLE','No approved auxiliary precompute route is available.');
        return result;
      },
    });
    this.precomputeExperiments.set(thread.id,experiment);
    return experiment;
  }
  prepareContextPrecompute(thread:Thread,receipt:RequestContextV1,sourceText:string):void{
    try{
      if(!capabilityEnabled('context.precomputeExperimentV1')||!thread.modelId)return;
      const binding=this.compactionBindingOf(receipt),prefixDigest=digest([receipt.sourceCut.revisionDigest,receipt.instructionDigest,receipt.toolRegistryDigest]);
      this.precomputeExperimentFor(thread).prepare({binding,prefixDigest,sourceText});
    }catch{/* The optional experiment is accounting-only and cannot block foreground work. */}
  }
  async applyLossAwareCompaction(command:HostCommand,thread:Thread) {
    const prev=this.inflight.get(thread.id)??Promise.resolve();
    const run=prev.then(()=>this.applyLossAwareCompactionInner(command,thread));
    const tail=run.then(()=>undefined,()=>undefined);
    this.inflight.set(thread.id,tail);
    this.deps.background(tail);
    tail.finally(()=>{
      if(this.inflight.get(thread.id)!==tail)return;
      this.inflight.delete(thread.id);
      // Every compaction attempt rotates the thread epoch, which is part of the
      // admission custody basis. Inputs prepared before the attempt can never
      // admit again; release their stale claims exactly like the interrupted-
      // recovery path so redelivery re-prepares the same unchanged content
      // against the current basis instead of stranding the thread.
      if(!this.deps.isClosed())try{
        // An internal transaction records a durable event even when its body
        // writes nothing, so entering it unconditionally would advance the
        // store sequence for compactions that never admitted — breaking the
        // pure-no-op contract of an unsupported or inadmissible rejection.
        // Read first, and only transact when a stale claim actually exists.
        const stale=this.deps.store.all<{id:string;status:string;requestContextId?:string}>('outbox',thread.id).filter(i=>i.status!=='handled'&&i.requestContextId);
        if(stale.length)this.deps.store.internal('context.compaction.reprepare',thread.id,()=>{
          for(const input of this.deps.store.all<{id:string;status:string;requestContextId?:string}>('outbox',thread.id).filter(i=>i.status!=='handled'&&i.requestContextId)){
            this.deps.releaseRequest(input.requestContextId!);
            this.deps.store.put('outbox',input.id,thread.id,{...input,requestContextId:undefined,status:'persisted'});
          }
          return{runId:null};
        });
      }catch{/* Repreparation cleanup is best-effort; redelivery revalidates custody regardless. */}
      if(!this.deps.isClosed())this.deps.background(this.deps.deliverOutbox(thread.id));
    });
    return run;
  }
  commitNativeCompaction(request: NativeCompactionAdmissionV1): NativeCompactionAckV1 {
    const gate = this.nativeAdmissions.get(request.candidateId);
    if (!gate || gate.attempted) throw new HarnessError('HERMES_COMPACTION_OWNER', 'No unused host admission owns this native commit.');
    gate.attempted = true;
    if (digest(request) !== digest(gate.request)) throw new HarnessError('HERMES_COMPACTION_OWNER', 'The native commit differs from its captured host owner.');
    gate.assertCurrent();
    gate.accepted = true;
    return {version: 1, accepted: true, planDigest: gate.request.planDigest};
  }
  recordCompactionModelObservation(event: RuntimeEvent): void {
    if(event.type!=='model.observation'||!capabilityEnabled('models.requestMetricsV1'))return;
    const admitted=this.modelOwners.get(event.runId);
    if(!admitted||event.threadId!==admitted.ctx.threadId||event.epoch!==admitted.ctx.epoch)return;
    const parsed=modelRequestObservationV1Schema.safeParse(event.observation);
    if(!parsed.success)return;
    const value=parsed.data,owner=value.owner,binding=admitted.binding;
    if(owner.threadId!==admitted.ctx.threadId||owner.runId!==admitted.ctx.runId||owner.epoch!==admitted.ctx.epoch||
      value.binding.modelId!==binding.modelId||value.binding.accountId!==binding.accountId||value.binding.providerId!==binding.modelId.split('/')[0])return;
    const attempt=this.deps.store.get<CompactionAttemptRecord>('compactionAttempt',admitted.candidateId);
    if(!attempt||attempt.id!==admitted.candidateId||attempt.threadId!==admitted.ctx.threadId||attempt.ownerKey!==admitted.ownerKey||
      attempt.metadata.candidateId!==admitted.candidateId||digest(attempt.metadata.binding)!==digest(binding))return;
    const id=`compactionModelRequest:${value.requestId}`;
    const old=this.deps.store.get<{candidateId:string;ownerKey:string;ctx:RunContext;value:ModelRequestObservationV1}>('compactionModelRequest',id);
    // The broker may publish firstPublicDelta after its final observation. No
    // repeated request may change identity, usage or outcome, or charge twice.
    const immutable=(observation:ModelRequestObservationV1)=>digest({...observation,timings:{...observation.timings,firstPublicDelta:null}});
    if(old&&(old.candidateId!==admitted.candidateId||old.ownerKey!==admitted.ownerKey||digest(old.ctx)!==digest(admitted.ctx)||immutable(old.value)!==immutable(value)||
      old.value.timings.firstPublicDelta!==null&&old.value.timings.firstPublicDelta!==value.timings.firstPublicDelta))return;
    if(old&&digest(old.value)===digest(value))return;
    // This is a historical observation under the still-owned native call,
    // not permission to update a stopped/new owner or a complete spend total.
    this.deps.store.internal('context.compaction.model_observed',admitted.ctx.threadId,()=>this.deps.store.put('compactionModelRequest',id,admitted.ctx.threadId,
      {id,candidateId:admitted.candidateId,ownerKey:admitted.ownerKey,ctx:admitted.ctx,value}));
  }
  private async applyLossAwareCompactionInner(command:HostCommand,thread:Thread) {
    const duplicate=this.deps.store.receipt(command);if(duplicate)return duplicate;
    const receipt=this.latestRequestReceipt(thread.id);
    if(!receipt||typeof this.deps.runtime.nativeHistoryDigest!=='function'||typeof this.deps.runtime.compactProtected!=='function')
      throw new HarnessError('UNSUPPORTED_COMPACTION','This adapter has no verified protected native compare-and-swap for loss-aware compaction');
    const currentGeneration=()=>this.deps.store.get<{generation:number}>('requestContextGeneration',thread.id)?.generation??receipt.contextGeneration;
    const generation=currentGeneration();
    if(!Number.isSafeInteger(generation)||generation<receipt.contextGeneration||generation>=Number.MAX_SAFE_INTEGER)throw new HarnessError('INVALID_REQUEST_CONTEXT','The context generation counter is unavailable.');
    const captured=this.deps.requestBasis(thread,thread.modelId!,thread.thinkingLevel),receiptDigest=digest(receipt);
    if(receipt.owner.threadId!==thread.id||receipt.owner.workspaceId!==captured.workspaceId||receipt.modelBinding.modelId!==captured.modelId||receipt.modelBinding.accountId!==captured.accountId)
      throw new HarnessError('STALE_REQUEST_CONTEXT','The last request belongs to a different compaction owner.');
    const stable=(basis:RequestContextBasis)=>{const {admissionDigest:_admission,...rest}=basis;return digest(rest);};
    const stableDigest=stable(captured);
    const beforeAdmission=()=>{
      const current=this.deps.thread(thread.id);
      if(!capabilityEnabled('context.lossAwareCompactionV1')||current.epoch!==thread.epoch||current.runId!==thread.runId||current.status!==thread.status||
        digest(this.deps.requestBasis(current,thread.modelId!,thread.thinkingLevel))!==digest(captured)||digest(this.latestRequestReceipt(thread.id))!==receiptDigest||currentGeneration()!==generation)
        throw new HarnessError('CANCELLED_RUN','The compaction owner or source cut changed during admission.');
      this.deps.assertNoOtherRun(thread.id);
    };
    const memoryCheckpoint=capabilityEnabled('memory.projectV1')?await this.deps.memoryRequirement(thread.id):undefined;
    beforeAdmission();
    // This reads the retained source without replacing its conversation owner.
    const inspection={threadId:thread.id,runId:'compaction-inspect:'+randomUUID(),epoch:thread.epoch};
    const snapshot=await this.deps.runtime.nativeHistoryDigest(inspection,thread.sessionPath!,captured.accountId);
    beforeAdmission();
    if(!snapshot)throw new HarnessError('HERMES_COMPACTION_MISMATCH','The retained native history is unavailable.');
    const hostCut=readCompactionHostCut(this.deps.store,thread.id,receipt);
    const prepared=prepareNativeCompaction(snapshot,hostCut.references);
    if (hostCut.sourceRefs.length) throw new HarnessError('STALE_REQUEST_CONTEXT','Legacy selected sources cannot be revalidated for compaction.');
    const assertHostCut=()=>{
      if(readCompactionHostCut(this.deps.store,thread.id,receipt).revisionDigest!==hostCut.revisionDigest)
        throw new HarnessError('STALE_REQUEST_CONTEXT','A protected decision, approval, work item or source choice changed.');
    };
    const requestBinding=this.compactionBindingOf(receipt);
    const precomputeUse=(()=>{
      try{
        const experiment=this.precomputeExperiments.get(thread.id);
        return experiment?.use({current:requestBinding,prefixDigest:digest([receipt.sourceCut.revisionDigest,receipt.instructionDigest,receipt.toolRegistryDigest]),retainedTailBytes:prepared.retainedBytes});
      }catch{return {status:'ERROR' as const,reason:'PRECOMPUTE_USE_FAILED'};}
    })();
    const binding={...requestBinding,generation,sourceCut:digest([receipt.sourceCut.revisionDigest,prepared.sourceSha256,hostCut.revisionDigest])};
    const {metadata,candidate}=this.registry.prepare({binding,unresolvedRefs:prepared.retainedRefs,toolPairs:prepared.toolPairs,sourceInterval:prepared.sourceInterval});
    if(precomputeUse)this.deps.store.internal('context.precompute.use_observed',thread.id,()=>{
      this.deps.store.put('contextPrecomputeUse','precomputeUse:'+metadata.candidateId,thread.id,{id:'precomputeUse:'+metadata.candidateId,compactionCandidateId:metadata.candidateId,threadId:thread.id,status:precomputeUse.status,summaryRef:precomputeUse.status==='READY'?precomputeUse.summaryRef:null,reason:'reason' in precomputeUse?precomputeUse.reason:null,retainedTailBytes:prepared.retainedBytes,createdAt:now()});
      return {compactionCandidateId:metadata.candidateId,status:precomputeUse.status};
    });
    if(candidate.status==='PREPARING')this.registry.markReady(metadata.candidateId);
    const ctx=Object.freeze({threadId:thread.id,runId:`compaction:${metadata.candidateId}`,epoch:thread.epoch+1,accountId:binding.accountId});
    const envelope=nativeCompactionEnvelope(prepared,metadata.candidateId,{threadId:ctx.threadId,runId:ctx.runId,epoch:ctx.epoch,
      workspaceId:binding.workspaceId,modelId:binding.modelId,accountId:binding.accountId,generation,
      instructionDigest:binding.instructionDigest,toolRegistryDigest:binding.toolRegistryDigest});
    const accepted=this.deps.store.command(command,()=>{
      beforeAdmission();assertHostCut();
      this.deps.store.put('runtimeIntent',ctx.runId,thread.id,{kind:'compaction',previousStatus:thread.status});
      this.deps.store.put('thread',thread.id,thread.id,{...thread,runId:ctx.runId,epoch:ctx.epoch,status:'working',error:null,updatedAt:now()});
      const entry=this.registry.get(metadata.candidateId)!;
      const attempt:CompactionAttemptRecord={id:metadata.candidateId,threadId:thread.id,ownerKey:compactionOwnerKey(thread,binding.modelId,binding.accountId),...entry,verdict:null};
      this.deps.store.put('compactionAttempt',attempt.id,thread.id,attempt);
      this.writeCompactionProjection(thread.id);
      return ctx;
    });
    const assertCurrent=()=>{
      const current=this.deps.thread(thread.id);
      if(this.deps.isClosed()||!capabilityEnabled('context.lossAwareCompactionV1')||current.epoch!==ctx.epoch||current.runId!==ctx.runId||
        !['working','awaiting_input'].includes(current.status)||current.sessionPath!==thread.sessionPath||current.modelId!==thread.modelId||
        this.deps.binding(current,modelProvider(thread.modelId!)).accountId!==binding.accountId||
        stable(this.deps.requestBasis(current,thread.modelId!,current.thinkingLevel))!==stableDigest||digest(this.latestRequestReceipt(thread.id))!==receiptDigest||currentGeneration()!==generation)
        throw new HarnessError('CANCELLED_RUN','The compaction owner or source cut changed during native work.');
      assertHostCut();
    };
    let nativeError:unknown;
    const verdict=await applyCompactionCandidate({candidate:this.registry.get(metadata.candidateId)!.candidate,expected:binding,current:binding,cancelled:false,
      retainedTailBytes:prepared.retainedBytes,maxRetainedTailBytes:64*1024,nativeApply:async()=>{
      try{
        assertCurrent();
        let ended=false,settled=false,completionError:unknown;
        const completed:{receipt?:NativeCompactionReceiptV1}={};
        const unsubscribe=this.deps.store.subscribe(event=>{
          const payload=(event.payload as {result?:{runId?:string}}|null)?.result;
          if(event.threadId!==thread.id||payload?.runId!==ctx.runId)return;
          if(event.type==='runtime.compaction.end')ended=true;
          if(event.type==='runtime.settled'&&ended)settled=true;
        });
        const control=this.deps.aborts.get(thread.id)??new AbortController();this.deps.aborts.set(thread.id,control);this.deps.retainController(control);
        try{
          const expected=receipt.segments.find(segment=>segment.sourceId==='approved-project-instructions');
          const compact=async(projectContext:StartRun['approvedProjectContext'],assertProjectCurrent:()=>void)=>{
            const current=projectContext?.instructionText?'sha256:'+projectContext.instructionDigest:null;
            if((expected?.contentRef??null)!==current||expected&&current===null)throw new HarnessError('STALE_REQUEST_CONTEXT','Project instruction sources changed or are unavailable. Start a new turn before compacting.');
            const gate={request:{version:1 as const,candidateId:metadata.candidateId,planDigest:envelope.planDigest,sourceSha256:prepared.sourceSha256,owner:structuredClone(envelope.plan.owner)},
              attempted:false,accepted:false,assertCurrent:()=>{
                if(control.signal.aborted)throw new HarnessError('CANCELLED_RUN','Native compaction was cancelled.');
                assertCurrent();assertProjectCurrent();
              }};
            gate.assertCurrent();
            this.nativeAdmissions.set(metadata.candidateId,gate);
            if(capabilityEnabled('models.requestMetricsV1'))this.modelOwners.set(ctx.runId,{ctx:{threadId:ctx.threadId,runId:ctx.runId,epoch:ctx.epoch},
              candidateId:metadata.candidateId,ownerKey:compactionOwnerKey(thread,binding.modelId,binding.accountId),binding:structuredClone(binding)});
            try{
              const result=await this.deps.runtime.compactProtected!(ctx,thread.sessionPath!,thread.modelId!,binding.accountId,structuredClone(envelope),memoryCheckpoint);
              if(!gate.accepted){const refusal=(result as {protection?:{reason?:unknown}}|null|undefined)?.protection?.reason;throw new HarnessError('HERMES_COMPACTION_UNCONFIRMED','The native source bypassed the host commit gate.'+(typeof refusal==='string'?' Native refusal: '+refusal:''));}
              completed.receipt=requireNativeCompactionReceipt(result,envelope,prepared.toolPairs.length);
            }finally{this.modelOwners.delete(ctx.runId);this.nativeAdmissions.delete(metadata.candidateId);}
          };
          if(expected||capabilityEnabled('context.compilerV1')){
            const nativeInput:StartRun={...ctx,modelId:thread.modelId!,thinkingLevel:thread.thinkingLevel,sessionPath:thread.sessionPath!,inputId:ctx.runId,prompt:'',resources:this.deps.store.all<ResourceGrant>('resource',thread.id)};
            await withApprovedProjectContext(this.deps.store,nativeInput,control.signal,compact);
          }else await compact(undefined,()=>{});
        }catch(cause){
          // A checked native receipt records an applied historical fact. A later
          // guard cleanup failure cannot undo it or authorize another commit.
          if(!completed.receipt)throw cause;
          completionError=cause;
        }finally{unsubscribe();this.deps.releaseController(thread.id,control);}
        if(!completed.receipt)throw new HarnessError('HERMES_COMPACTION_UNCONFIRMED','The protected native source did not confirm application.');
        const proof=completed.receipt,usageObservationRef=`compactionUsage:${metadata.candidateId}`;
        const appliedGeneration=this.deps.store.internal('context.compaction.applied',thread.id,()=>{
          const previous=currentGeneration();
          if(!Number.isSafeInteger(previous)||previous<binding.generation||previous>=Number.MAX_SAFE_INTEGER)throw new HarnessError('INVALID_REQUEST_CONTEXT','The context generation counter is unavailable.');
          this.deps.store.put('requestContextGeneration',thread.id,thread.id,{generation:previous+1});
          this.deps.store.put('compactionUsage',metadata.candidateId,thread.id,{id:metadata.candidateId,threadId:thread.id,
            beforeBytes:proof.beforeBytes,afterBytes:proof.afterBytes,nativeReceipt:proof,settled,
            completionError:completionError instanceof Error?completionError.message:completionError?String(completionError):null});
          // Keep the reference with its checked receipt even if terminal bookkeeping is interrupted.
          const attempt=this.deps.store.get<CompactionAttemptRecord>('compactionAttempt',metadata.candidateId);
          if(attempt)this.deps.store.put('compactionAttempt',attempt.id,thread.id,{...attempt,metadata:{...attempt.metadata,usageObservationRef}});
          return previous+1;
        }) as number;
        // Only clean up this still-owned maintenance run; a newer owner is untouched.
        if(!settled)this.deps.runtimeFailure(ctx,new HarnessError('HERMES_COMPACTION_UNCONFIRMED','Native compaction applied, but maintenance settlement was not confirmed.'));
        return {generation:appliedGeneration,usageObservationRef};
      }catch(cause){nativeError=cause;throw cause;}
    }});
    if(verdict.status==='APPLIED')this.registry.markApplied(metadata.candidateId);
    else if(verdict.status==='FAILED')this.registry.markFailed(metadata.candidateId);
    else this.registry.markDiscarded(metadata.candidateId);
    if(verdict.status!=='APPLIED'){
      // A protected refusal is a verified no-op: the native receipt proves the
      // original transcript is byte-intact, so the conversation continues
      // exactly as if the attempt never happened. Only unconfirmed outcomes
      // are runtime failures.
      const cleanRefusal=nativeError instanceof HarnessError&&nativeError.code==='HERMES_COMPACTION_REFUSED';
      if(cleanRefusal&&!this.deps.isClosed())this.deps.store.internal('context.compaction.refused',thread.id,()=>{
        const current=this.deps.thread(thread.id);
        const intent=this.deps.store.get<{kind:string;previousStatus:Thread['status']}>('runtimeIntent',ctx.runId);
        if(current.epoch===ctx.epoch&&current.runId===ctx.runId)this.deps.store.put('thread',thread.id,thread.id,{...current,runId:null,status:this.deps.afterMaintenance(thread.id,intent?.previousStatus??'ready'),error:null,updatedAt:now()});
        return{runId:null};
      });
      if(!cleanRefusal)this.deps.runtimeFailure(ctx,nativeError??new Error('Native compaction was not applied.'));
    }
    if(!this.deps.isClosed())this.deps.store.internal('context.compaction.observed',thread.id,()=>{
      const attempt=this.deps.store.get<CompactionAttemptRecord>('compactionAttempt',metadata.candidateId);
      if(attempt)this.deps.store.put('compactionAttempt',attempt.id,thread.id,{...attempt,candidate:this.registry.get(attempt.id)!.candidate,verdict:verdict.status,...(nativeError instanceof Error?{error:nativeError.message.slice(0,500)}:{})} as CompactionAttemptRecord);
      this.writeCompactionProjection(thread.id);
      if(this.deps.store.get<Thread>('thread',thread.id)?.runId===null){const usage=this.deps.store.get<{value:RuntimeUsage}>('usage',thread.id)!;this.deps.store.put('usage',thread.id,thread.id,{...usage,value:{...usage.value,activity:'idle'}});}
    });
    if(verdict.status!=='APPLIED')throw new HarnessError('COMPACTION_FAILED',nativeError instanceof Error?nativeError.message:'The verified native compaction apply failed.');
    return accepted;
  }
  private writeCompactionProjection(threadId:string):void {
    const old=this.deps.store.get<{value:RuntimeUsage}>('usage',threadId)?.value??EMPTY_USAGE;
    this.deps.store.put('usage',threadId,threadId,{id:threadId,value:{...old,compaction:this.deps.store.compactionProjection(threadId)}});
  }
}
