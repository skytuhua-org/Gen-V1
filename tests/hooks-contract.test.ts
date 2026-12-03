import {describe, expect, it} from 'vitest';
import {HOOK_EVENTS, hookSchema, hooksDocumentSchema} from '../packages/contracts/hooks.ts';

const hook = {
  id: 'hook_Abcd1234',
  event: 'PreToolUse' as const,
  command: 'echo hook',
};

describe('hookSchema', () => {
  it('accepts a minimal hook and applies the documented defaults', () => {
    expect(hookSchema.parse(hook)).toEqual({
      ...hook,
      name: '',
      matcher: '',
      timeoutSeconds: 30,
      onError: 'continue',
      enabled: true,
    });
  });

  it('accepts boundary-valid IDs, names, matchers, commands and timeout values', () => {
    for (const patch of [
      {id: 'hook_' + 'a'.repeat(8)},
      {id: 'hook_' + 'Z9'.repeat(16)},
      {name: 'x'.repeat(80)},
      {matcher: 'x'.repeat(200)},
      {command: 'x'.repeat(4000)},
      {timeoutSeconds: 1},
      {timeoutSeconds: 120},
      {onError: 'block'},
      {enabled: false},
    ]) expect(hookSchema.safeParse({...hook, ...patch}).success).toBe(true);
  });

  it('rejects malformed IDs, unsupported events and wrong field types', () => {
    for (const bad of [
      {...hook, id: 'hook_' + 'a'.repeat(7)},
      {...hook, id: 'hook_' + 'a'.repeat(33)},
      {...hook, id: 'hook_abcd-123'},
      {...hook, id: 'Abcd1234'},
      {...hook, event: 'SessionStart'},
      {...hook, event: 'posttooluse'},
      {...hook, name: null},
      {...hook, matcher: 42},
      {...hook, command: 42},
      {...hook, timeoutSeconds: '30'},
      {...hook, onError: 'ignore'},
      {...hook, enabled: 'true'},
    ]) expect(hookSchema.safeParse(bad).success).toBe(false);
  });

  it('enforces string bounds, command presence, NUL rejection and strict keys', () => {
    for (const bad of [
      {...hook, name: 'x'.repeat(81)},
      {...hook, matcher: 'x'.repeat(201)},
      {...hook, command: ''},
      {...hook, command: 'x'.repeat(4001)},
      {...hook, command: 'echo one\0two'},
      {...hook, timeoutSeconds: 0},
      {...hook, timeoutSeconds: 121},
      {...hook, timeoutSeconds: 1.5},
      {...hook, extra: true},
    ]) expect(hookSchema.safeParse(bad).success).toBe(false);
  });
});

describe('hooksDocumentSchema', () => {
  const document = {version: 1 as const, revision: 0, enabled: true, hooks: [hookSchema.parse(hook)]};

  it('accepts an empty document and boundary-full document', () => {
    expect(hooksDocumentSchema.safeParse({...document, hooks: []}).success).toBe(true);
    expect(hooksDocumentSchema.safeParse({...document, revision: 99, hooks: Array.from({length: 50}, () => hookSchema.parse(hook))}).success).toBe(true);
  });

  it('rejects malformed revisions, versions, hook arrays and strict keys', () => {
    for (const bad of [
      {...document, version: 2},
      {...document, revision: -1},
      {...document, revision: 1.5},
      {...document, revision: '1'},
      {...document, enabled: 'true'},
      {...document, hooks: null},
      {...document, hooks: Array.from({length: 51}, () => hookSchema.parse(hook))},
      {...document, hooks: [{...hook, id: 'bad'}]},
      {...document, extra: true},
    ]) expect(hooksDocumentSchema.safeParse(bad).success).toBe(false);
  });
});

describe('HOOK_EVENTS', () => {
  it('keeps the wire event names and order stable', () => {
    expect(HOOK_EVENTS).toEqual(['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop']);
  });
});
