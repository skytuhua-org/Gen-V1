import { describe, expect, it } from 'vitest';
import { projectPullRequestListResponseSchema } from '../packages/contracts/workspace.ts';
import { workspaceActionSummaryReceiptResponseSchema } from '../packages/contracts/workspace-action-outcomes.ts';

const item = {
  number: 12,
  title: 'Reviewed change',
  url: 'https://github.com/example/fixture/pull/12',
  state: 'OPEN',
};
const list = { repo: 'example/fixture', items: [item] };
const receipt = {
  commandId: 'command-1',
  eventSeq: 7,
  result: { operationId: 'command-1', operation: 'fetch', state: 'confirmed' },
};

describe('remote sync and thread hover response validation', () => {
  it('accepts canonical pull-request list and action receipt responses', () => {
    expect(projectPullRequestListResponseSchema.safeParse(list).success).toBe(true);
    expect(workspaceActionSummaryReceiptResponseSchema.safeParse(receipt).success).toBe(true);
  });

  it.each([
    ['foreign list evidence', {...list, internal: true}],
    ['foreign item evidence', {...list, items: [{...item, token: 'secret'}]}],
    ['a forged item URL', {...list, items: [{...item, url: 'https://evil.example/pull/12'}]}],
    ['an invalid item state', {...list, items: [{...item, state: 'open'}]}],
    ['an invalid repository', {...list, repo: 'not a repo'}],
    ['an overlong repository', {...list, repo: 'a'.repeat(101)+'/'+'b'.repeat(100)}],
    ['a URL outside the response repository', {...list, items: [{...item, url: 'https://github.com/example/other/pull/12'}]}],
    ['a URL numbered differently from its item', {...list, items: [{...item, url: 'https://github.com/example/fixture/pull/13'}]}],
    ['duplicate pull-request numbers', {...list, items: [item, item]}],
  ])('rejects %s', (_name, candidate) => {
    expect(projectPullRequestListResponseSchema.safeParse(candidate).success).toBe(false);
  });

  it.each([
    ['foreign receipt evidence', {...receipt, privateEvidence: 'forged'}],
    ['foreign result evidence', {...receipt, result: {...receipt.result, token: 'secret'}}],
    ['a mismatched receipt command', {...receipt, result: {...receipt.result, operationId: 'other-command'}}],
    ['a non-action operation', {...receipt, result: {...receipt.result, operation: 'shell'}}],
    ['a negative event sequence', {...receipt, eventSeq: -1}],
  ])('rejects %s', (_name, candidate) => {
    expect(workspaceActionSummaryReceiptResponseSchema.safeParse(candidate).success).toBe(false);
  });
});

describe('pull request integer evidence boundaries', () => {
  it('rejects imprecise pull-request numbers while preserving exact safe values', () => {
    const safe = Number.MAX_SAFE_INTEGER, unsafe = safe + 1;
    expect(projectPullRequestListResponseSchema.safeParse({repo:'owner/repo',items:[{...item,number:safe,url:`https://github.com/owner/repo/pull/${safe}`}]}).success).toBe(true);
    expect(projectPullRequestListResponseSchema.safeParse({repo:'owner/repo',items:[{...item,number:unsafe,url:'https://github.com/owner/repo/pull/9007199254740992'}]}).success).toBe(false);
  });
});
