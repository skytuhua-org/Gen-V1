import { describe, expect, it } from 'vitest';
import { agentFilePolicyResponseSchema, agentFilePolicySaveResponseSchema } from '../packages/contracts/agent-file-policy.ts';
import { PROJECT_ENTRY_PATH_MAX, projectFileResponseSchema, projectFolderResponseSchema } from '../packages/contracts/project-files.ts';

const sha = 'a'.repeat(64);

describe('project file and protection response validation', () => {
  it('accepts canonical policy responses and rejects malformed rules or foreign fields', () => {
    expect(agentFilePolicyResponseSchema.safeParse({ revision: 2, rules: ['.env', 'secrets/**'], explicit: true }).success).toBe(true);
    expect(agentFilePolicyResponseSchema.safeParse({ revision: 2, rules: ['../secret'], explicit: true }).success).toBe(false);
    expect(agentFilePolicyResponseSchema.safeParse({ revision: 2, rules: [], explicit: true, secretValues: ['x'] }).success).toBe(false);
    expect(agentFilePolicySaveResponseSchema.safeParse({ scope: 'global', revision: 3 }).success).toBe(true);
    expect(agentFilePolicySaveResponseSchema.safeParse({ scope: 'global', revision: 0 }).success).toBe(false);
  });

  it('accepts canonical folder entries and rejects malformed entry evidence', () => {
    const entry = { name: 'src', path: 'src', kind: 'directory' };
    expect(projectFolderResponseSchema.safeParse({ path: '', bindingId: 'binding-1', entries: [entry] }).success).toBe(true);
    expect(projectFolderResponseSchema.safeParse({ path: '', bindingId: 'binding-1', entries: [{ ...entry, kind: 'symlink' }] }).success).toBe(false);
    expect(projectFolderResponseSchema.safeParse({ path: '', bindingId: 'binding-1', entries: [{ ...entry, hostPath: 'C:/private/src' }] }).success).toBe(false);
    expect(projectFolderResponseSchema.safeParse({ path: '', bindingId: 'binding-1', entries: Array.from({ length: 501 }, () => entry) }).success).toBe(false);
    expect(projectFolderResponseSchema.safeParse({ path: '', entries: [{ ...entry, path: 'x'.repeat(PROJECT_ENTRY_PATH_MAX) }] }).success).toBe(true);
    expect(projectFolderResponseSchema.safeParse({ path: '', entries: [{ ...entry, path: 'x'.repeat(PROJECT_ENTRY_PATH_MAX + 1) }] }).success).toBe(false);
  });

  it('accepts canonical file reads and rejects malformed digest or edit evidence', () => {
    const file = { text: 'content', binary: false, sha256: sha, bindingId: 'binding-1', edit: { editable: true, bom: false, lineSeparator: 'lf' } };
    expect(projectFileResponseSchema.safeParse(file).success).toBe(true);
    expect(projectFileResponseSchema.safeParse({ ...file, sha256: 'not-a-digest' }).success).toBe(false);
    expect(projectFileResponseSchema.safeParse({ ...file, edit: { ...file.edit, lineSeparator: 'host-specific' } }).success).toBe(false);
    expect(projectFileResponseSchema.safeParse({ ...file, executablePath: 'C:/private/tool.exe' }).success).toBe(false);
  });
});
