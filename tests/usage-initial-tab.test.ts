import {describe,expect,it} from 'vitest';
import {initialUsageTab} from '../apps/web/src/UsageDialog.tsx';
import type {UsageProviderReport} from '../apps/web/src/usage-presentation';

const base=(extra:Partial<UsageProviderReport>={}):UsageProviderReport=>({id:'r1',scopeId:'s1',scopeLabel:'Scope',providerId:'p1',providerLabel:'Provider',...extra});

describe('initialUsageTab precedence (issue #4129 T01)',()=>{
 it('returns Cost when any report has positive finite cost',()=>{
  expect(initialUsageTab([base({cost:{amount:0.5}})])).toBe('Cost');
  expect(initialUsageTab([base(),base({cost:{amount:2}})])).toBe('Cost');
 });
 it('returns Tokens when cost is absent but token measurements are positive',()=>{
  expect(initialUsageTab([base({inputTokens:10})])).toBe('Tokens');
  expect(initialUsageTab([base({outputTokens:5})])).toBe('Tokens');
  expect(initialUsageTab([base({cacheReadTokens:3})])).toBe('Tokens');
  expect(initialUsageTab([base({cacheWriteTokens:1})])).toBe('Tokens');
  expect(initialUsageTab([base({cost:null,inputTokens:7})])).toBe('Tokens');
 });
 it('selects Tokens for positive defensive totalTokens or contextTokens shapes',()=>{
  expect(initialUsageTab([base({totalTokens:5})])).toBe('Tokens');
  expect(initialUsageTab([base({contextTokens:5})])).toBe('Tokens');
  expect(initialUsageTab([base({totalTokens:0})])).toBe('Cost');
  expect(initialUsageTab([base({contextTokens:-1})])).toBe('Cost');
  expect(initialUsageTab([base({totalTokens:NaN})])).toBe('Cost');
 });
 it('cost precedence beats tokens',()=>{
  expect(initialUsageTab([base({cost:{amount:0.01},inputTokens:99})])).toBe('Cost');
 });
 it('returns Limits when only limit percents are positive',()=>{
  expect(initialUsageTab([base({limits:[{id:'session',label:'Session limit',usedPercent:12}]})])).toBe('Limits');
  expect(initialUsageTab([base({limits:[{id:'weekly',label:'Weekly limit',usedPercent:0},{id:'activity',label:'Activity',usedPercent:4}]})])).toBe('Limits');
 });
 it('tokens precedence beats limits',()=>{
  expect(initialUsageTab([base({outputTokens:1,limits:[{id:'session',label:'Session limit',usedPercent:50}]})])).toBe('Tokens');
 });
 it('returns the deterministic Cost empty state when nothing is measured',()=>{
  expect(initialUsageTab([])).toBe('Cost');
  expect(initialUsageTab([base()])).toBe('Cost');
  expect(initialUsageTab([base({cost:null,inputTokens:null,outputTokens:undefined})])).toBe('Cost');
 });
 it('treats zero, negative, NaN and Infinity as unavailable',()=>{
  expect(initialUsageTab([base({cost:{amount:0}})])).toBe('Cost');
  expect(initialUsageTab([base({cost:{amount:-3}})])).toBe('Cost');
  expect(initialUsageTab([base({cost:{amount:NaN}})])).toBe('Cost');
  expect(initialUsageTab([base({cost:{amount:Infinity}})])).toBe('Cost');
  expect(initialUsageTab([base({inputTokens:0,outputTokens:-2})])).toBe('Cost');
  expect(initialUsageTab([base({limits:[{id:'session',label:'Session limit',usedPercent:0}]})])).toBe('Cost');
 });
 it('uses positive evidence across multiple reports regardless of which report carries it',()=>{
  expect(initialUsageTab([base({id:'a'}),base({id:'b',inputTokens:5})])).toBe('Tokens');
  expect(initialUsageTab([base({id:'a',inputTokens:0}),base({id:'b',limits:[{id:'session',label:'Session limit',usedPercent:9}]})])).toBe('Limits');
 });
 it('never returns Requests',()=>{
  const outcomes=new Set([[],[base()],[base({inputTokens:1})],[base({cost:{amount:1}})],[base({limits:[{id:'x',label:'x',usedPercent:1}]})]].map(initialUsageTab));
  expect(outcomes.has('Requests')).toBe(false);
 });
 it('does not mutate or sort the reports array',()=>{
  const reports=[base({id:'z'}),base({id:'a',inputTokens:5})];
  const snapshot=JSON.stringify(reports);
  initialUsageTab(reports);
  expect(JSON.stringify(reports)).toBe(snapshot);
  expect(reports[0]!.id).toBe('z');
 });
});

describe('runtimeUsageReport producer propagation (issue #4129 review)',()=>{
 it('propagates contextTokens from the real runtime usage path so Tokens precedence can observe it',async()=>{
  const {runtimeUsageReport}=await import('../apps/web/src/usage-presentation.ts');
  const {EMPTY_USAGE}=await import('../packages/contracts/index.ts');
  const report=runtimeUsageReport({id:'t',title:'T',modelId:'p/m'},{...EMPTY_USAGE,contextTokens:5000});
  expect(report?.contextTokens).toBe(5000);
  expect(initialUsageTab([report!])).toBe('Tokens');
 });
 it('propagates null contextTokens as unavailable, keeping the deterministic Cost empty state',async()=>{
  const {runtimeUsageReport}=await import('../apps/web/src/usage-presentation.ts');
  const {EMPTY_USAGE}=await import('../packages/contracts/index.ts');
  const report=runtimeUsageReport({id:'t',title:'T',modelId:'p/m'},EMPTY_USAGE);
  expect(report?.contextTokens).toBeNull();
  expect(initialUsageTab([report!])).toBe('Cost');
 });
});
