import { isDeepStrictEqual } from 'node:util';

export type TaskProfile = 'everyday' | 'standard' | 'advanced';
type TaskPhase = 'answer' | 'investigate' | 'plan' | 'execute' | 'verify';
type TaskIntent = 'plain_answer' | 'grounded_work' | 'complex_work' | 'ambiguous';
type ModuleKind = 'retrieval' | 'recall' | 'presentation' | 'planning' | 'verification' | 'child' | 'review';

type TaskBinding = Readonly<{
  threadId: string;
  runId: string | null;
  epoch: number;
  kind: 'main' | 'side' | 'delegate';
  mode: 'plan' | 'build';
  workspaceId: string | null;
  projectId: string | null;
  modelId: string;
  accountId: string | null;
  thinkingLevel: string | null;
  grantDigest: string;
  catalogDigest: string;
  configDigest: string;
}>;
type AdmittedModule = Readonly<{ id: string; kind: ModuleKind; phases: readonly TaskPhase[] }>;
type SharedBudget = Readonly<{ remainingCalls: number; remainingTokens: number; remainingMs: number }>;
type ChildBudget = Readonly<{ remainingTokens: number; remainingMs: number; usageComplete: boolean }>;

/** Private, already admitted host facts. Neither model content nor a named
 * profile can supply a grant, an approval or a budget. */
export interface TaskProfileInput {
  readonly optIn?: boolean;
  readonly captured: TaskBinding;
  readonly current: TaskBinding | null;
  readonly lifecycle: 'new' | 'resumed';
  readonly phase: TaskPhase;
  readonly intent: TaskIntent | null;
  readonly override: TaskProfile | null;
  readonly required: readonly string[];
  readonly admitted: readonly AdmittedModule[];
  readonly budget: SharedBudget | null;
  readonly child: ChildBudget | null;
  readonly optionalReviewApproved: boolean;
  readonly pendingApproval: boolean;
  readonly deniedRequired: boolean;
  readonly cancelled: boolean;
}

type HoldReason = 'DISABLED' | 'CANCELLED' | 'STALE_OWNER' | 'RESUMED_TASK' | 'AMBIGUOUS_TASK'
  | 'PENDING_APPROVAL' | 'REQUIRED_AUTHORITY' | 'BUDGET_UNAVAILABLE' | 'INVALID_CONTEXT';

type Advice = {
  readonly apply: 'HOLD_PROFILE_APPLY';
  /** Existing obligations in their original order, never tool grants. */
  readonly required: readonly string[];
  /** Extra guidance candidates for the current phase, never a tool allowlist. */
  readonly optional: readonly string[];
} & ({ readonly status: 'UNCHANGED'; readonly reason: HoldReason }
  | { readonly status: 'PROPOSED'; readonly reason: 'USER_OVERRIDE' | 'TASK_CONTEXT'; readonly profile: TaskProfile });

const profileKinds: Readonly<Record<TaskProfile, readonly ModuleKind[]>> = {
  everyday: [],
  standard: ['retrieval', 'recall', 'presentation'],
  advanced: ['retrieval', 'recall', 'presentation', 'planning', 'verification', 'child', 'review'],
};
const phases: readonly TaskPhase[] = ['answer', 'investigate', 'plan', 'execute', 'verify'];
const intents: readonly TaskIntent[] = ['plain_answer', 'grounded_work', 'complex_work', 'ambiguous'];
const ownerKinds: readonly TaskBinding['kind'][] = ['main', 'side', 'delegate'];
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
const stamp = (value: string) => typeof value === 'string' && value.length > 0;

function sameBinding(captured: TaskBinding, current: TaskBinding | null): boolean {
  return current !== null && ownerKinds.includes(captured.kind)
    && (captured.mode === 'plan' || captured.mode === 'build')
    && stamp(captured.threadId) && stamp(captured.modelId) && stamp(captured.grantDigest)
    && stamp(captured.catalogDigest) && stamp(captured.configDigest) && (captured.runId === null || stamp(captured.runId))
    && Number.isSafeInteger(captured.epoch) && captured.epoch >= 0 && isDeepStrictEqual(captured, current);
}

function hasChildBudget(child: ChildBudget | null, budget: SharedBudget): boolean {
  return child !== null && child.usageComplete === true
    && positive(child.remainingTokens) && positive(child.remainingMs) && child.remainingTokens <= budget.remainingTokens
    && child.remainingMs <= budget.remainingMs;
}

/** Advises one current phase. Existing admission, user settings and scheduling
 * stay authoritative; only a future independently gated host join may apply advice. */
export function proposeTaskProfile(input: TaskProfileInput): Advice {
  const required = [...input.required];
  const unchanged = (reason: HoldReason): Advice => ({
    status: 'UNCHANGED', reason, apply: 'HOLD_PROFILE_APPLY', required, optional: [],
  });
  if (input.optIn !== true) return unchanged('DISABLED');
  if ([input.cancelled, input.pendingApproval, input.deniedRequired].some(value => typeof value !== 'boolean')) {
    return unchanged('INVALID_CONTEXT');
  }
  if (input.cancelled) return unchanged('CANCELLED');
  if (!sameBinding(input.captured, input.current)) return unchanged('STALE_OWNER');
  if (input.lifecycle === 'resumed') return unchanged('RESUMED_TASK');
  if (input.pendingApproval) return unchanged('PENDING_APPROVAL');
  if (input.deniedRequired) return unchanged('REQUIRED_AUTHORITY');

  const { budget, intent, override, phase, admitted } = input;
  if (!budget || !positive(budget.remainingCalls) || !positive(budget.remainingTokens) || !positive(budget.remainingMs)) {
    return unchanged('BUDGET_UNAVAILABLE');
  }
  if (input.lifecycle !== 'new' || !phases.includes(phase)
    || (intent !== null && !intents.includes(intent)) || (override !== null && !Object.hasOwn(profileKinds, override))
    || new Set(admitted.map(module => module.id)).size !== admitted.length
    || admitted.some(module => !stamp(module.id) || !profileKinds.advanced.includes(module.kind)
      || !Array.isArray(module.phases) || module.phases.some(admittedPhase => !phases.includes(admittedPhase)))) {
    return unchanged('INVALID_CONTEXT');
  }
  if (override === null && (intent === null || intent === 'ambiguous')) return unchanged('AMBIGUOUS_TASK');

  const { kind, mode } = input.captured;
  const profile = override ?? (mode === 'plan' || intent === 'complex_work' ? 'advanced'
    : intent === 'grounded_work' ? 'standard' : 'everyday');
  const kinds = profileKinds[profile];
  const allowPaidOptions = kind === 'main' && mode === 'build';
  const suggestChild = allowPaidOptions && hasChildBudget(input.child, budget);
  const suggestReview = allowPaidOptions && input.optionalReviewApproved === true;
  const mandatory = new Set(required);
  const optional = admitted.filter(module => !mandatory.has(module.id) && kinds.includes(module.kind) && module.phases.includes(phase)
    && (module.kind !== 'child' || suggestChild) && (module.kind !== 'review' || suggestReview))
    .map(module => module.id).sort();
  return { status: 'PROPOSED', profile, reason: override === null ? 'TASK_CONTEXT' : 'USER_OVERRIDE',
    apply: 'HOLD_PROFILE_APPLY', required, optional };
}
