import {describe, expect, it} from 'vitest';
import {
  agentStatuses,
  agentScopeSchema,
  inventoryQuerySchema,
  historyQuerySchema,
  contentQuerySchema,
  updatesQuerySchema,
  inventoryUpdateDisposition,
} from '../packages/contracts/agent-inventory.ts';

describe('agentScopeSchema', () => {
  it('accepts an empty scope and applies the includeArchived default', () => {
    expect(agentScopeSchema.parse({})).toEqual({includeArchived: false});
  });

  it('accepts a fully populated scope with every documented agent status', () => {
    expect(agentScopeSchema.safeParse({
      projectId: 'project-1',
      statuses: [...agentStatuses],
      text: 'find me',
      includeArchived: true,
    }).success).toBe(true);
  });

  it('rejects malformed fields, strict keys, overlong values and oversized status arrays', () => {
    for (const bad of [
      {projectId: ''},
      {projectId: 'x'.repeat(501)},
      {statuses: ['unknown']},
      {statuses: Array.from({length: 11}, () => 'ready')},
      {text: 'x'.repeat(201)},
      {includeArchived: 'yes'},
      {extra: true},
    ]) expect(agentScopeSchema.safeParse(bad).success).toBe(false);
  });
});

describe('inventoryQuerySchema', () => {
  it('applies default limit and includeArchived', () => {
    expect(inventoryQuerySchema.parse({})).toEqual({limit: 40, includeArchived: false});
  });

  it('rejects invalid limits and cursors', () => {
    for (const bad of [
      {limit: 0},
      {limit: 101},
      {limit: 1.5},
      {cursor: ''},
      {cursor: 'x'.repeat(2049)},
    ]) expect(inventoryQuerySchema.safeParse(bad).success).toBe(false);
  });
});

describe('historyQuerySchema', () => {
  const query = {agentId: 'agent-1'};

  it('applies defaults', () => {
    expect(historyQuerySchema.parse(query)).toEqual({agentId: 'agent-1', includeArchived: false, limit: 40});
  });

  it('requires a valid agentId', () => {
    for (const bad of [
      {},
      {agentId: ''},
      {agentId: 'x'.repeat(501)},
    ]) expect(historyQuerySchema.safeParse(bad).success).toBe(false);
  });
});

describe('contentQuerySchema', () => {
  it('requires cursor and applies includeArchived default', () => {
    expect(contentQuerySchema.parse({agentId: 'agent-1', cursor: 'abc'})).toEqual({
      agentId: 'agent-1', cursor: 'abc', includeArchived: false,
    });
  });

  it('rejects a missing cursor', () => {
    expect(contentQuerySchema.safeParse({agentId: 'agent-1'}).success).toBe(false);
  });
});

describe('updatesQuerySchema', () => {
  const query = {after: 3, scopeKey: 'scope-1'};

  it('applies the visibleAgentIds default and accepts boundary values', () => {
    expect(updatesQuerySchema.parse(query)).toEqual({...query, includeArchived: false, visibleAgentIds: []});
    expect(updatesQuerySchema.safeParse({after: 0, scopeKey: 'x'.repeat(64), visibleAgentIds: Array.from({length: 24}, (_, i) => `a${i}`)}).success).toBe(true);
  });

  it('rejects malformed sequences, scope keys and visible-agent arrays', () => {
    for (const bad of [
      {...query, after: -1},
      {...query, after: 1.5},
      {...query, after: Number.MAX_SAFE_INTEGER + 1},
      {...query, scopeKey: ''},
      {...query, scopeKey: 'x'.repeat(65)},
      {...query, visibleAgentIds: Array.from({length: 25}, (_, i) => `a${i}`)},
      {...query, visibleAgentIds: ['']},
    ]) expect(updatesQuerySchema.safeParse(bad).success).toBe(false);
  });
});

describe('inventoryUpdateDisposition', () => {
  const current = {scopeKey: 'scope-1', sequence: 5};
  const update = {
    authority: 'personal' as const,
    scopeKey: 'scope-1',
    fromSequence: 5,
    sequence: 6,
    resync: false,
    upserts: [],
    removed: [],
    ancestors: [],
    transcripts: [],
  };

  it('applies a contiguous advancing update', () => {
    expect(inventoryUpdateDisposition(current, update)).toBe('apply');
  });

  it('returns stale for a different scope, a regressed sequence, or a same-sequence non-resync echo', () => {
    expect(inventoryUpdateDisposition(current, {...update, scopeKey: 'other'})).toBe('stale');
    expect(inventoryUpdateDisposition(current, {...update, sequence: 4})).toBe('stale');
    expect(inventoryUpdateDisposition(current, {...update, sequence: 5})).toBe('stale');
  });

  it('returns resync for a resync flag or a gapped fromSequence', () => {
    expect(inventoryUpdateDisposition(current, {...update, resync: true})).toBe('resync');
    expect(inventoryUpdateDisposition(current, {...update, sequence: 5, resync: true})).toBe('resync');
    expect(inventoryUpdateDisposition(current, {...update, fromSequence: 3})).toBe('resync');
  });

  it('stale takes precedence over resync when the sequence regresses', () => {
    expect(inventoryUpdateDisposition(current, {...update, sequence: 4, resync: true})).toBe('stale');
  });
});
