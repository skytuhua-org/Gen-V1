import {HarnessError, type RunContext} from '../contracts/index.ts';
import {AGENT_WORK_TERMINAL_STATES, type AgentWorkV1} from '../contracts/agent-work.ts';
import type {AgentInbox, AgentInputSpec} from './agent-inbox.ts';

/** Live-dispatch surface over the native runtime adapter. The coordinator
 * owns ordering, dedupe and bookkeeping; the adapter owns model history. */
export interface AgentWorkSend {
  inputId: string;
  kind: string;
  text: string;
  /** Exact child run authority under which the adapter is asked to accept the input. */
  owner: RunContext;
}

export interface AgentWorkSendReceipt {
  inputId: string;
  owner: RunContext;
  /** Stable adapter/native receipt identity; transport success alone is not delivery. */
  receiptId: string;
  entered: true;
}

export interface AgentWorkChild {
  /** True only when the adapter declares a demonstrated live-steer channel. */
  supportsLiveSteer: boolean;
  /** Resolves with an explicit adapter input-entry receipt, rejects on ambiguity or failure. */
  send(input: AgentWorkSend): Promise<AgentWorkSendReceipt>;
  cancel(): Promise<void>;
  /** Resolves once the adapter has released its native resources. */
  dispose(): Promise<void>;
}

export interface AgentWorkInputLive {
  child: AgentWorkChild;
  runId: string;
  delivery: Promise<void>;
}

export function validAgentWorkSendReceipt(receipt: AgentWorkSendReceipt | void, input: AgentWorkSend): receipt is AgentWorkSendReceipt {
  return !!receipt && receipt.entered === true && receipt.inputId === input.inputId && typeof receipt.receiptId === 'string' && receipt.receiptId.length > 0
    && receipt.owner.threadId === input.owner.threadId && receipt.owner.runId === input.owner.runId && receipt.owner.epoch === input.owner.epoch;
}

/** Ordered, deduplicated input delivery to a live child. Host acceptance is
 * only a queue position: native adapter acceptance marks ENTERED_RUNTIME and
 * a native input-processing observation marks HANDLED. Queue mutations are
 * fenced against an authority-bearing adapter dispatch already in flight. */
export class AgentWorkInputDelivery {
  /** Inputs whose native adapter send is in flight. Cancellation/reorder/edit
   * must not race an authority-bearing dispatch after it has begun. */
  private readonly dispatchingInputs = new Map<string, string>();

  constructor(
    private readonly inbox: AgentInbox,
    private readonly deps: {
      isCurrentLive: (workId: string, live: AgentWorkInputLive) => boolean;
    },
  ) {}

  admitInput(spec: Omit<AgentInputSpec, 'targetOwner'>, work: AgentWorkV1, live: AgentWorkInputLive | undefined) {
    const record = this.inbox.admit({...spec, targetOwner: work.childOwner}, {liveSteer: live?.child.supportsLiveSteer === true && work.state === 'RUNNING'});
    if (record.delivery !== 'ACCEPTED') return record;
    if (AGENT_WORK_TERMINAL_STATES.has(work.state)) return this.inbox.rejectQueued(record.inputId, `Work ${work.workId} is ${work.state}; input cannot be delivered`);
    if (!live) return record;
    this.dispatchInput(work, live, record.inputId);
    return record;
  }

  cancelInput(targetThreadId: string, inputId: string): void {
    if (this.dispatchingInputs.has(inputId)) throw new HarnessError('INVALID_AGENT_INPUT', `Input ${inputId} already entered native dispatch`);
    this.inbox.cancel(targetThreadId, inputId);
  }

  editInput(targetThreadId: string, inputId: string, text: string, expectedRevision: number) {
    if (this.dispatchingInputs.has(inputId)) throw new HarnessError('INVALID_AGENT_INPUT', `Input ${inputId} already entered native dispatch`);
    // A command retry after a crash between effect and receipt replays the
    // already-applied exact edit instead of failing on the advanced revision.
    const current = this.inbox.inspect(inputId);
    if (current?.targetOwner.threadId === targetThreadId && current.revision === expectedRevision + 1 && this.inbox.text(inputId) === text) return current;
    return this.inbox.edit(targetThreadId, inputId, text, expectedRevision);
  }

  reorderInputs(targetThreadId: string, orderedIds: string[]): void {
    const dispatching = orderedIds.find(inputId => this.dispatchingInputs.has(inputId));
    if (dispatching) throw new HarnessError('INVALID_AGENT_INPUT', `Input ${dispatching} already entered native dispatch`);
    this.inbox.reorder(targetThreadId, orderedIds);
  }

  /** Attach every durable ACCEPTED input for this exact live owner to the
   * serialized native delivery chain. Requeued/retried identities remain the
   * same records; no prompt is duplicated. */
  pumpInputs(work: AgentWorkV1, live: AgentWorkInputLive): void {
    for (const record of this.inbox.queue(work.childOwner.threadId)) this.dispatchInput(work, live, record.inputId);
  }

  private dispatchInput(work: AgentWorkV1, live: AgentWorkInputLive, inputId: string): void {
    const workId = work.workId;
    live.delivery = live.delivery.then(async () => {
      const current = this.inbox.inspect(inputId);
      if (!current || current.delivery !== 'ACCEPTED') return;
      // Inputs admitted while startup was pending carry runId=null for this
      // same child epoch; the minted run completes that owner. A non-null or
      // older-epoch owner remains fenced and can never ride a later epoch.
      if (!this.deps.isCurrentLive(workId, live) || current.targetOwner.threadId !== work.childOwner.threadId
        || (current.targetOwner.runId !== null && current.targetOwner.runId !== live.runId) || current.targetOwner.epoch !== work.childOwner.epoch) {
        this.inbox.markUnknown(inputId);
        return;
      }
      // Steering without a declared and demonstrated live-steer adapter stays
      // queued after current; it is never relabelled or forced through send().
      if (current.kind === 'STEER' && !live.child.supportsLiveSteer) return;
      const text = this.inbox.text(inputId) ?? '';
      this.dispatchingInputs.set(inputId, workId);
      try {
        const request = {inputId, kind: current.kind, text, owner: {threadId: work.childOwner.threadId, runId: live.runId, epoch: work.childOwner.epoch}};
        const receipt = await live.child.send(request);
        if (!validAgentWorkSendReceipt(receipt, request)) throw new HarnessError('NATIVE_INPUT_ACK_INVALID', 'The adapter did not return the exact input-entry receipt');
        const latest = this.inbox.inspect(inputId);
        if (!latest || latest.delivery !== 'ACCEPTED') return;
        if (this.deps.isCurrentLive(workId, live)) this.inbox.markEntered(inputId);
        else this.inbox.markUnknown(inputId);
      } catch {
        const latest = this.inbox.inspect(inputId);
        if (latest?.delivery === 'ACCEPTED') this.inbox.markUnknown(inputId);
      } finally {
        this.dispatchingInputs.delete(inputId);
      }
    }).catch(() => {});
  }
}
