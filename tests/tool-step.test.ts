import { expect, it } from 'vitest';
import { groupWorkActivity, readSteps, stepCounts, stepRows } from '../apps/web/src/WorkActivity';
import type { Message, MessageStep } from '../packages/contracts';
import { savedStep } from '../packages/core/saved-step';
import { endedStep, toolFailed, toolSteps } from '../packages/runtime-hermes/steps';

const words = (args: unknown[], state: MessageStep['state'] = 'done') => toolSteps(args).map(step => savedStep(state === 'running' ? step : endedStep(step, state === 'failed'))!.content);

it('says what a tool does, also behind the engine bridge', () => {
  expect(words(['1', 'repository_read', { path: 'src/app.ts' }], 'running')).toEqual(['Reading src/app.ts']);
  expect(words(['1', 'repository_read', { path: 'src/app.ts' }])).toEqual(['Read src/app.ts']);
  // Arguments arrive as an object or as JSON text, one call or several.
  expect(words(['1', 'tool_call', { calls: [{ name: 'repository_search', arguments: { query: 'port' } }, { name: 'plan_update', arguments: '{"title":"x"}' }] }])).toEqual(['Searched for port', 'Updated the plan']);
  expect(words(['1', 'tool_call', '{"name":"task_delegate","arguments":{"tasks":[{"name":"Read the server"},{"name":"Look for tests"}]}}'], 'running')).toEqual(['Subagents are working Read the server, Look for tests']);
  expect(words(['1', 'my_plugin_tool', {}])).toEqual(['Used my plugin tool']);
  for (const args of [['1', 'constructor', {}], ['1', 'tool_call', 'not json'], ['1', 'repository_read', null]]) expect(words(args)).toHaveLength(1);
  expect([toolSteps(undefined), savedStep(undefined)]).toEqual([[], undefined]);
});

it('keeps a target to one short line without secrets', () => {
  const [text] = words(['1', 'repository_search', { query: `a\nb ${'x'.repeat(400)}` }]);
  expect(text).toMatch(/^Searched for a b x+…$/);
  expect(text!.length).toBeLessThan(180);
  for (const query of ['DB_PASSWORD=hunter2hunter2', 'const apiKey = "abcdefghij"']) expect(words(['1', 'repository_search', { query }])[0]).not.toMatch(/hunter2|abcdefghij/);
  expect(words(['1', 'repository_search', { query: 'token = ghp_abcdefghijklmnopqrstuvwxyz0123456789' }])[0]).not.toContain('ghp_');
});

it('tells a refused call from a finished one', () => {
  expect([toolFailed('{"error":"No such file"}'), toolFailed({ error: { message: 'Denied' } }), toolFailed('{"isError":true}')]).toEqual([true, true, true]);
  expect([toolFailed('{"value":1}'), toolFailed('plain text'), toolFailed('{"error":null}'), toolFailed(undefined)]).toEqual([false, false, false, false]);
});

const update = (id: string, content: string, step?: MessageStep): Message => ({ id, threadId: 't', role: 'activity', content, createdAt: '2026-12-28T10:00:00.000Z', runId: 'r', ...(step ? { step } : {}) });

it('shortens the steps of older chats and counts equal steps', () => {
  const old = ['Using a tool.', 'Using a tool.', 'Reading the result.', 'Reading the result.', 'Using a tool.', 'Reading the result.'].map((text, index) => update(String(index), text));
  expect(stepRows(old).map(row => [row.update.id, row.count])).toEqual([['0', 3]]);
  // Even older chats name the tool and its state.
  const named = ['plan_update: running', 'plan_update: finished', 'repository_read: running', 'repository_read: finished', 'repository_read: running', 'repository_read: failed', 'ui_present: running'].map((text, index) => update(String(index), text));
  expect(stepRows(named).map(row => [row.update.content, row.update.step?.state])).toEqual([['Updated the plan', 'done'], ['Used repository read', 'done'], ['Used repository read', 'failed'], ['Used ui present', 'running']]);
  expect(stepCounts(readSteps(named))).toBe('2 reads, 1 view');
  const read = (id: string, target: string, state: MessageStep['state'] = 'done') => update(id, `Read ${target}`, { kind: 'read', label: 'Read', target, state });
  expect(stepRows([read('a', 'x.ts'), read('b', 'x.ts'), read('c', 'y.ts'), read('d', 'y.ts', 'running')]).map(row => [row.update.id, row.count])).toEqual([['a', 2], ['c', 1], ['d', 1]]);
  // A step that failed never hides behind one that worked.
  expect(stepRows([read('a', 'x.ts'), read('b', 'x.ts', 'failed')])).toHaveLength(2);
  expect(stepCounts([read('a', 'x.ts'), read('b', 'y.ts'), update('c', 'Searched', { kind: 'search', label: 'Searched', state: 'done' })])).toBe('2 reads, 1 search');
  expect(stepCounts(old)).toBe('');
  expect(groupWorkActivity(old, new Set())).toHaveLength(1);
});
