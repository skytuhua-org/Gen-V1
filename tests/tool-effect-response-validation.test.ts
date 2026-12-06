import {describe, expect, it} from 'vitest';
import {toolEffectContextResponseSchema, toolEffectObservationResponseSchema} from '../packages/contracts/tool-effects.ts';

const iso='2026-11-17T00:00:00.000Z';
const owner={threadId:'thread-1',runId:null,epoch:0,projectId:null,workspaceId:null,accountBinding:null};
const effect={effectId:'effect-1',invocationId:'invoke-1',attemptId:1,parentInvocationId:null,threadId:'thread-1',owner,toolId:'operation:file.replace',publicRedactedSummary:'Replace one file.',targetPreconditions:['file:approved'],approvalId:null,state:'DISPATCHED',providerReceiptRef:null,createdAt:iso,updatedAt:iso,transitions:[{from:null,to:'DISPATCHED',at:iso}],outcome:{value:{bytes:3}}};
const context={authority:'personal',threadId:'thread-1',scopeKey:'a'.repeat(64),sequence:7,coverage:['Coverage note.'],freshness:'CURRENT'};
const observation={effect,approval:null,freshness:'CURRENT'};

describe('tool-effect response validation',()=>{
 it('accepts canonical context and observation responses',()=>{
  expect(toolEffectContextResponseSchema.safeParse(context).success).toBe(true);
  expect(toolEffectObservationResponseSchema.safeParse(observation).success).toBe(true);
 });
 it('rejects foreign fields, malformed custody, and unbounded histories',()=>{
  expect(toolEffectContextResponseSchema.safeParse({...context,secret:'private'}).success).toBe(false);
  expect(toolEffectContextResponseSchema.safeParse({...context,scopeKey:'not-a-scope'}).success).toBe(false);
  expect(toolEffectObservationResponseSchema.safeParse({...observation,prompt:'private'}).success).toBe(false);
  expect(toolEffectObservationResponseSchema.safeParse({...observation,effect:{...effect,owner:{...owner,threadId:null}}}).success).toBe(false);
  expect(toolEffectObservationResponseSchema.safeParse({...observation,effect:{...effect,transitions:Array.from({length:201},()=>effect.transitions[0])}}).success).toBe(false);
 });
 it('rejects foreign outcome evidence after server projection',()=>{
  expect(toolEffectObservationResponseSchema.safeParse({...observation,effect:{...effect,outcome:{...effect.outcome,secret:'private'}}}).success).toBe(false);
 });
});
