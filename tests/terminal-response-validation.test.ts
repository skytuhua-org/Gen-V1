import { describe, expect, it } from 'vitest';
import { terminalReadResponseSchema } from '../packages/contracts/terminal-session.ts';

const result = { id: 'terminal-1', projectId: 'project-1', threadId: 'thread-1', output: 'abc', start: 4, cursor: 7, exited: false, exitCode: null, name: 'Build', nameRevision: 2 };

describe('terminal response validation', () => {
  it('accepts the canonical terminal read/open/command shape', () => {
    expect(terminalReadResponseSchema.safeParse(result).success).toBe(true);
    expect(terminalReadResponseSchema.safeParse({ ...result, threadId: undefined, name: null }).success).toBe(true);
  });

  it('rejects inconsistent cursor windows and malformed terminal evidence', () => {
    expect(terminalReadResponseSchema.safeParse({ ...result, cursor: 8 }).success).toBe(false);
    expect(terminalReadResponseSchema.safeParse({ ...result, start: -1 }).success).toBe(false);
    expect(terminalReadResponseSchema.safeParse({ ...result, output: 'x'.repeat(512 * 1024 + 1), cursor: 4 + 512 * 1024 + 1 }).success).toBe(false);
    expect(terminalReadResponseSchema.safeParse({ ...result, exitCode: 1.5 }).success).toBe(false);
    expect(terminalReadResponseSchema.safeParse({ ...result, exitCode: -1 }).success).toBe(true);
    expect(terminalReadResponseSchema.safeParse({ ...result, exitCode: 4294967295 }).success).toBe(true);
    expect(terminalReadResponseSchema.safeParse({ ...result, exitCode: -2147483649 }).success).toBe(false);
    expect(terminalReadResponseSchema.safeParse({ ...result, exitCode: 4294967296 }).success).toBe(false);
    expect(terminalReadResponseSchema.safeParse({ ...result, name: 'bad\nname' }).success).toBe(false);
  });

  it('rejects foreign host fields before output or terminal state is used', () => {
    expect(terminalReadResponseSchema.safeParse({ ...result, executablePath: 'C:/private/shell.exe' }).success).toBe(false);
    expect(terminalReadResponseSchema.safeParse({ ...result, projectPath: 'C:/private/project' }).success).toBe(false);
  });
});
