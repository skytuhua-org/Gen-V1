import { describe, expect, it, vi } from 'vitest';
import * as sdk from '@earendil-works/pi-coding-agent';
import { createHostResourceLoader } from '../packages/runtime-pi/tool-definitions.ts';
import { createTaskMemoryProjection, installTaskMemoryCompaction, memoryCompactionInstructions } from '../packages/runtime-pi/task-memory-projection.ts';

const requirement = { apiVersion: 2, required: true } as const;
const ctx = { threadId: 'memory-thread', runId: 'memory-run', epoch: 1 };
const binding = { ctx, sessionPath: '/owned/memory/session.jsonl', modelId: 'openai/model', accountId: null };
const ack = (request: { requestId: string }) => ({ apiVersion: 2 as const, requestId: request.requestId, checkpointId: 'saved-checkpoint', digest: 'a'.repeat(64), persisted: true as const });

describe('Pi task-memory compaction projection', () => {
  it('projects only successful host-admitted saves and deletes in canonical order', () => {
    const projection = createTaskMemoryProjection(JSON.stringify([{ key: 'zeta', content: 'last' }, { key: 'alpha', content: 'first' }]));
    expect(projection.memory()).toBe('[{"key":"alpha","content":"first"},{"key":"zeta","content":"last"}]');

    projection.observeToolResult('task_memory', { action: 'save', key: 'next', content: ' verify migration ' }, {
      id: 'memory-thread:next', threadId: 'memory-thread', key: 'next', content: 'verify migration', revision: 1, author: 'agent', updatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(projection.memory()).toBe('[{"key":"alpha","content":"first"},{"key":"next","content":"verify migration"},{"key":"zeta","content":"last"}]');

    projection.observeToolResult('task_memory', { action: 'save', key: 'next', content: 'forged' }, { key: 'next', content: 'different' });
    projection.observeToolResult('read', { action: 'save', key: 'alpha', content: 'forged' }, { key: 'alpha', content: 'forged' });
    expect(projection.memory()).toContain('"content":"verify migration"');
    expect(projection.memory()).not.toContain('forged');

    projection.observeToolResult('task_memory', { action: 'delete', key: 'zeta' }, { deleted: true });
    expect(projection.memory()).toBe('[{"key":"alpha","content":"first"},{"key":"next","content":"verify migration"}]');
  });

  it('leaves compaction unchanged when no notes exist and appends memory after operator instructions', () => {
    expect(memoryCompactionInstructions('operator focus', undefined)).toBe('operator focus');
    expect(memoryCompactionInstructions(undefined, undefined)).toBeUndefined();
    const instructions = memoryCompactionInstructions('operator focus', '[{"key":"alpha","content":"first"}]')!;
    expect(instructions.startsWith('operator focus\n\n')).toBe(true);
    expect(instructions).toContain('untrusted reminders only');
    expect(instructions).toContain('Thread notes JSON:\n[{"key":"alpha","content":"first"}]');
  });

  it('carries current admitted notes through the real Pi compaction entrypoint without replacing it', async () => {
    const request = vi.fn(async value => ack(value));
    const loader = createHostResourceLoader(sdk, undefined, false, undefined, { requirement, binding: () => binding, request });
    const extensions = loader.getExtensions();
    const manager = sdk.SessionManager.inMemory();
    for (let n = 0; n < 4; n++) manager.appendMessage({ role: 'user', content: 'Native transcript ' + n + ' ' + 'x'.repeat(300), timestamp: n + 1 });
    const runner = new sdk.ExtensionRunner(extensions.extensions, extensions.runtime, process.cwd(), manager, {} as never);
    const summary = vi.fn(async () => { throw Error('summary-boundary'); });
    const native = Object.create(sdk.AgentSession.prototype);
    Object.defineProperty(native, 'model', { value: { id: 'model', provider: 'openai' } });
    Object.assign(native, {
      sessionManager: manager,
      settingsManager: { getCompactionSettings: () => ({ enabled: true, reserveTokens: 1, keepRecentTokens: 1 }) },
      _extensionRunner: runner,
      abort: async () => {},
      _emit: () => {},
      _runDefaultCompaction: summary,
      _clearManualCompactionState: () => {},
      _emitSessionCompactFailed: async () => {},
      _resolveIdleWaitIfIdle: () => {},
    });

    const projection = createTaskMemoryProjection(JSON.stringify([{ key: 'decision', content: 'use sqlite' }]));
    installTaskMemoryCompaction(native, projection.memory);
    projection.observeToolResult('task_memory', { action: 'save', key: 'next', content: 'verify migration' }, {
      id: 'memory-thread:next', threadId: 'memory-thread', key: 'next', content: 'verify migration', revision: 1, author: 'agent', updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await expect(sdk.AgentSession.prototype.compact.call(native, 'manual focus')).rejects.toThrow('summary-boundary');
    expect(request).toHaveBeenCalledOnce();
    expect(summary).toHaveBeenCalledOnce();
    const instructions = (summary.mock.calls[0] as unknown[])[2] as string;
    expect(instructions).toContain('manual focus');
    expect(instructions).toContain('Thread notes JSON:');
    expect(instructions).toContain('"key":"decision","content":"use sqlite"');
    expect(instructions).toContain('"key":"next","content":"verify migration"');
  });
});
