import type {Snapshot} from '../../../packages/contracts';
import {planDataId,PlanRecordSchema,PLANNING_PROVENANCE,type PlanRecord} from '../../../packages/contracts/planning';

export interface SelectedPlan {revision:number;plan:PlanRecord|null}
/** Rendering and presentation share the same trusted, bounded validation path. */
export function selectPlanRecord(snapshot:Pick<Snapshot,'data'>,threadId?:string):SelectedPlan|undefined {
 if(!threadId)return;
 const record=snapshot.data.filter(item=>item.threadId===threadId&&item.id===planDataId(threadId)&&item.provenance===PLANNING_PROVENANCE).sort((left,right)=>right.revision-left.revision)[0];
 if(!record)return;
 const raw=record.value as {steps?:unknown;agents?:unknown}|null;
 const bounded=raw&&typeof raw==='object'&&Array.isArray(raw.steps)&&raw.steps.length<=24&&Array.isArray(raw.agents)&&raw.agents.length<=24;
 const parsed=bounded?PlanRecordSchema.safeParse(raw):null;
 return {revision:record.revision,plan:parsed?.success?parsed.data:null};
}
