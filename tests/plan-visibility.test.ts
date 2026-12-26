import {describe,expect,it} from 'vitest';
import type {Snapshot,Thread} from '../packages/contracts';
import {PLANNING_PROVENANCE,planDataId} from '../packages/contracts/planning';
import {selectPlanRecord} from '../apps/web/src/plan-visibility';

const thread={id:'thread-a',epoch:1,runId:'run-a'} as Thread;
const value={version:1,title:'Checkout repair',steps:[{id:'tests',title:'Run checkout tests',status:'pending',requirements:[]}],agents:[]};
const row={id:planDataId(thread.id),threadId:thread.id,provenance:PLANNING_PROVENANCE,revision:1,createdAt:'2026-11-01T00:00:00Z',value};
const snapshot=(rows:unknown[])=>({data:rows} as Snapshot);

describe('plan selection',()=>{
 it('selects the newest exact same-thread trusted record and fails closed on invalid latest data',()=>{
  expect(selectPlanRecord(snapshot([{...row,threadId:'other'}, {...row,provenance:'untrusted'}]),thread.id)).toBeUndefined();
  expect(selectPlanRecord(snapshot([row]),thread.id)?.plan?.title).toBe('Checkout repair');
  expect(selectPlanRecord(snapshot([row,{...row,revision:2,value:{...value,steps:[{...value.steps[0],agentIds:['missing']} ]}}]),thread.id)?.plan).toBeNull();
  expect(selectPlanRecord(snapshot([{...row,value:{...value,steps:Array(25).fill(value.steps[0])}}]),thread.id)?.plan).toBeNull();
 });
});
