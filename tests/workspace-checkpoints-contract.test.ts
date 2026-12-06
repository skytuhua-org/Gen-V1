import { describe, expect, it } from 'vitest';
import {
  CHECKPOINT_V1_LIMITS,
  checkpointPathSchema,
  checkpointScopeSchema,
  checkpointV1Schema,
  editReceiptV1Schema,
  provisionManifestV1Schema,
  repositoryGroupV1Schema,
  restorePlanV1Schema,
  selectiveCommitV1Schema,
} from '../packages/contracts/workspace-checkpoints.ts';

const sha = (char: string) => char.repeat(64);
const oid = (char: string) => char.repeat(40);
const time = '2026-01-01T00:00:00.000Z';
const scope = { projectId: 'project', threadId: 'thread', workingCopyId: 'wc-1', binding: sha('a') };
const fileIdentity = { dev: '1', ino: '2' };
const checkpointFile = { path: 'src/app.ts', identity: fileIdentity, digest: sha('b'), blobRef: sha('c') };

describe('checkpointPathSchema', () => {
  it.each([
    'src/app.ts',
    'nested/dir/ünicode file.tsx',
    'a'.repeat(1024),
    `src/${'ü'.repeat(510)}`,
  ])('accepts the safe project-relative path %j', (path) => {
    expect(checkpointPathSchema.parse(path)).toBe(path);
  });

  it.each([
    ['empty', ''],
    ['NUL', 'src/a\0b.ts'],
    ['backslash', 'src\\app.ts'],
    ['drive colon', 'C:/app.ts'],
    ['absolute path', '/src/app.ts'],
    ['dot part', 'src/./app.ts'],
    ['parent traversal', 'src/../secret'],
    ['trailing dot part', 'src./app.ts'],
    ['trailing space part', 'src /app.ts'],
    ['protected git metadata', '.git/config'],
    ['uppercase protected git metadata', 'x/.GIT/config'],
    ['protected harness database', 'x/harness.sqlite'],
    ['protected checkpoint store', 'checkpoints/blob'],
    ['Windows console device', 'CON'],
    ['Windows com device', 'com1'],
    ['Windows superscript com device', 'com¹'],
    ['Windows lpt device', 'dir/lpt9.txt'],
    ['lone surrogate', 'src/\ud800.ts'],
    ['over 1024 bytes', `src/${'ü'.repeat(512)}`],
  ])('rejects %s', (_name, path) => {
    expect(checkpointPathSchema.safeParse(path).success).toBe(false);
  });
});

describe('workspace checkpoint contract schemas', () => {
  it('accepts a valid owner scope and rejects malformed scope identities', () => {
    expect(checkpointScopeSchema.parse({ ...scope, threadId: null, workingCopyId: null })).toMatchObject({ projectId: 'project' });
    expect(checkpointScopeSchema.safeParse({ ...scope, projectId: 'bad id!' }).success).toBe(false);
    expect(checkpointScopeSchema.safeParse({ ...scope, binding: sha('A') }).success).toBe(false);
  });

  it('accepts a proven edit receipt and rejects unbounded or malformed receipt data', () => {
    const receipt = {
      version: 1,
      invocationId: 'inv-1',
      owner: scope,
      workspaceIdentity: sha('d'),
      repositoryId: 'repo',
      path: 'src/app.ts',
      beforeIdentity: fileIdentity,
      beforeDigest: sha('e'),
      afterDigest: sha('f'),
      boundedBlobRefs: [{ ref: sha('0'), bytes: 12, retention: 'AVAILABLE' }],
      attribution: 'STRUCTURED_EDIT_PROVED',
      createdAt: time,
    };
    expect(editReceiptV1Schema.parse(receipt).attribution).toBe('STRUCTURED_EDIT_PROVED');
    expect(editReceiptV1Schema.safeParse({ ...receipt, boundedBlobRefs: Array.from({ length: 5 }, (_, index) => ({ ref: sha(String(index)), bytes: 1, retention: 'AVAILABLE' })) }).success).toBe(false);
    expect(editReceiptV1Schema.safeParse({ ...receipt, attribution: 'GUESSED' }).success).toBe(false);
    expect(editReceiptV1Schema.safeParse({ ...receipt, path: '../outside' }).success).toBe(false);
  });

  it('accepts a checkpoint and enforces its file and exclusion bounds', () => {
    const checkpoint = {
      version: 1,
      id: 'checkpoint-1',
      scope,
      sourceCut: sha('1'),
      createdAt: time,
      files: [checkpointFile],
      exclusions: [{ path: 'secrets.env', reason: 'secret' }],
      retention: 'AVAILABLE',
    };
    expect(checkpointV1Schema.parse(checkpoint).files).toHaveLength(1);
    const files = Array.from({ length: CHECKPOINT_V1_LIMITS.files + 1 }, (_, index) => ({ ...checkpointFile, path: `src/file-${index}.ts` }));
    expect(checkpointV1Schema.safeParse({ ...checkpoint, files }).success).toBe(false);
    const exclusions = Array.from({ length: CHECKPOINT_V1_LIMITS.exclusions + 1 }, (_, index) => ({ path: `x-${index}`, reason: 'binary' }));
    expect(checkpointV1Schema.safeParse({ ...checkpoint, exclusions }).success).toBe(false);
    expect(checkpointV1Schema.safeParse({ ...checkpoint, unexpected: true }).success).toBe(false);
  });

  it('accepts a restore plan and rejects empty selections or unknown restore states', () => {
    const plan = {
      version: 1,
      checkpointId: 'checkpoint-1',
      scope,
      currentRevision: sha('2'),
      selectedPaths: ['src/app.ts'],
      beforeDigests: [{ path: 'src/app.ts', digest: sha('3') }],
      targetDigests: [{ path: 'src/app.ts', digest: sha('4') }],
      preRestoreCheckpointId: null,
      approvalId: 'approval-1',
      state: 'PREVIEW',
    };
    expect(restorePlanV1Schema.parse(plan).state).toBe('PREVIEW');
    expect(restorePlanV1Schema.safeParse({ ...plan, selectedPaths: [] }).success).toBe(false);
    expect(restorePlanV1Schema.safeParse({ ...plan, state: 'DONE' }).success).toBe(false);
    expect(restorePlanV1Schema.safeParse({ ...plan, beforeDigests: [{ path: 'src/app.ts', digest: sha('G') }] }).success).toBe(false);
  });

  it('accepts a selective commit receipt and rejects malformed commit identities', () => {
    const commit = {
      version: 1,
      repositoryIdentity: sha('5'),
      managedWorktreeId: 'worktree-1',
      expectedHead: oid('6'),
      privateIndexDigest: sha('7'),
      selectedHunks: [{ path: 'src/app.ts', index: 0, digest: sha('8') }],
      messageDigest: sha('9'),
      approvalId: 'approval-1',
      observedCommit: oid('b'),
    };
    expect(selectiveCommitV1Schema.parse(commit).observedCommit).toBe(oid('b'));
    expect(selectiveCommitV1Schema.safeParse({ ...commit, expectedHead: oid('G') }).success).toBe(false);
    expect(selectiveCommitV1Schema.safeParse({ ...commit, selectedHunks: [{ path: '../outside', index: 0, digest: sha('8') }] }).success).toBe(false);
  });

  it('accepts a provision manifest and rejects empty, zero-byte, or oversized entries', () => {
    const manifest = { version: 1, id: 'manifest-1', entries: [{ path: 'scripts/tool.sh', digest: sha('c'), bytes: 100 }], approvedBy: 'approver' };
    expect(provisionManifestV1Schema.parse(manifest).entries).toHaveLength(1);
    expect(provisionManifestV1Schema.safeParse({ ...manifest, entries: [] }).success).toBe(false);
    expect(provisionManifestV1Schema.safeParse({ ...manifest, entries: [{ ...manifest.entries[0], bytes: 0 }] }).success).toBe(false);
    expect(provisionManifestV1Schema.safeParse({ ...manifest, entries: [{ ...manifest.entries[0], bytes: 1024 * 1024 + 1 }] }).success).toBe(false);
  });

  it('accepts a repository group and enforces its cardinality and exact identities', () => {
    const repository = { repositoryId: 'repo-1', worktreeBinding: sha('d'), commonDirectoryIdentity: fileIdentity };
    const group = { version: 1, id: 'group-1', repositories: [repository] };
    expect(repositoryGroupV1Schema.parse(group).repositories).toHaveLength(1);
    expect(repositoryGroupV1Schema.safeParse({ ...group, repositories: [] }).success).toBe(false);
    expect(repositoryGroupV1Schema.safeParse({ ...group, repositories: Array.from({ length: 33 }, (_, index) => ({ ...repository, repositoryId: `repo-${index}` })) }).success).toBe(false);
    expect(repositoryGroupV1Schema.safeParse({ ...group, repositories: [{ ...repository, commonDirectoryIdentity: { dev: 'x', ino: '2' } }] }).success).toBe(false);
  });
});
