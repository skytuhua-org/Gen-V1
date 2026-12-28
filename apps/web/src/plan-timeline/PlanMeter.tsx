import { Check, CircleDashed, TriangleAlert, X } from 'lucide-react';
import type { PlanTimelineStep } from '../../../../packages/core/plan-timeline';
import './plan-meter.css';

type State = PlanTimelineStep['status'];
type Steps = readonly { id: string; title: string; status: State }[];

export const stepDone = (status: State) => status === 'completed' || status === 'accepted';
export const planProgress = (steps: Steps) => `${steps.filter(step => stepDone(step.status)).length} of ${steps.length} done`;

/** The mark of a step: its number until it runs, then what became of it. */
export function StepMark({ status, number }: { status: State; number: number }) {
  return <span className="step-mark" data-step={status} aria-hidden="true">
    {stepDone(status) ? <Check size={12} strokeWidth={3} />
      : status === 'failed' ? <X size={12} strokeWidth={3} />
      : status === 'blocked' || status === 'review_required' ? <TriangleAlert size={11} />
      : status === 'cancelled' || status === 'interrupted' ? <CircleDashed size={11} />
      : number}
  </span>;
}

/** One segment per step, so the length of the plan and where it stands show at a glance. */
export function PlanMeter({ steps }: { steps: Steps }) {
  return <span className="plan-meter" role="img" aria-label={planProgress(steps)}>
    {steps.map(step => <i key={step.id} data-step={step.status} title={step.title} />)}
  </span>;
}
