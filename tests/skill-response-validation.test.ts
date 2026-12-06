import {describe, expect, it} from 'vitest';
import {skillDetailResponseSchema, skillProposalResponseSchema} from '../packages/contracts/skills.ts';

const iso = '2026-11-01T12:00:00.000Z';
const summary = {
  name: 'verify-release', description: 'Verify a release using receipts.', category: 'development', revision: 1,
  state: 'active', enabled: true, protected: false, origin: 'agent', managed: true, author: 'agent',
  createdAt: iso, updatedAt: iso, lastUsedAt: iso, useCount: 2, patchCount: 0,
};
const detail = {
  skill: summary,
  content: 'Read the receipt. Run the focused checks.',
  document: '---\nname: verify-release\n---\n\nRead the receipt.',
  files: ['references/checks.md'],
  versions: [{revision: 1, at: iso, actor: {kind: 'agent'}, action: 'create'}],
  nextVersionOffset: null,
};
const proposal = {
  id: 'proposal-1', createdAt: iso, status: 'pending', actor: {kind: 'agent', threadId: 'thread-1'}, targets: ['verify-release'],
  operations: [{action: 'patch', name: 'verify-release', baseRevision: 1, oldText: 'checks', newText: 'focused checks'}],
};

describe('skill response validation', () => {
  it('accepts canonical detail and proposal responses including ISO offsets', () => {
    expect(skillDetailResponseSchema.safeParse(detail).success).toBe(true);
    expect(skillDetailResponseSchema.safeParse({...detail, skill: {...summary, createdAt: '2000-01-01T00:00:00+00:00'}}).success).toBe(true);
    expect(skillProposalResponseSchema.safeParse(proposal).success).toBe(true);
    expect(skillProposalResponseSchema.safeParse({...proposal, operations: [{action: 'create', name: 'native-created', baseRevision: 0, content: 'native document'}]}).success).toBe(true);
    expect(skillProposalResponseSchema.safeParse({...proposal, operations: [{action: 'patch', name: 'verify-release', baseRevision: 1, path: 'references/checks.md', content: 'native file patch'}]}).success).toBe(true);
  });

  it('rejects malformed detail shapes, foreign fields, and unbounded collections', () => {
    expect(skillDetailResponseSchema.safeParse({...detail, sessionPath: 'C:/private/session'}).success).toBe(false);
    expect(skillDetailResponseSchema.safeParse({...detail, content: null}).success).toBe(false);
    expect(skillDetailResponseSchema.safeParse({...detail, skill: {...summary, useCount: -1}}).success).toBe(false);
    expect(skillDetailResponseSchema.safeParse({...detail, skill: {...summary, createdAt: 'not-a-date'}}).success).toBe(false);
    expect(skillDetailResponseSchema.safeParse({...detail, files: Array.from({length: 33}, (_, index) => 'references/' + index + '.md')}).success).toBe(true);
    expect(skillDetailResponseSchema.safeParse({...detail, files: Array.from({length: 513}, (_, index) => 'references/' + index + '.md')}).success).toBe(false);
    expect(skillDetailResponseSchema.safeParse({...detail, versions: Array.from({length: 21}, () => detail.versions[0])}).success).toBe(false);
  });

  it('rejects malformed proposal operations and foreign evidence', () => {
    expect(skillProposalResponseSchema.safeParse({...proposal, operations: []}).success).toBe(false);
    expect(skillProposalResponseSchema.safeParse({...proposal, operations: Array.from({length: 33}, () => proposal.operations[0])}).success).toBe(false);
    expect(skillProposalResponseSchema.safeParse({...proposal, operations: [{...proposal.operations[0], prompt: 'private prompt'}]}).success).toBe(false);
    expect(skillProposalResponseSchema.safeParse({...proposal, operations: [{action: 'write_file', name: 'verify-release', baseRevision: 1, content: 'missing path'}]}).success).toBe(false);
    expect(skillProposalResponseSchema.safeParse({...proposal, actor: {...proposal.actor, evidence: Array.from({length: 9}, (_, index) => 'evidence-' + index)}}).success).toBe(false);
  });
});
