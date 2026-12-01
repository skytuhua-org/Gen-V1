import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ToolResultHandleV1 } from '../packages/contracts/request-context.ts';
import { buildInstructionManifest, type HostAdmittedInstruction } from '../packages/core/instruction-manifest.ts';
import { reuseReadResult, type AdmittedRead } from '../packages/core/read-batch-policy.ts';
import { buildRepoMap, rankRepoMap, readRepoMapSnippet } from '../packages/workspace/repo-map.ts';

const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

describe('host-held project instruction projection', () => {
  const files: HostAdmittedInstruction[] = [
    { path: 'other/GEMINI.md', physicalId: 'other', scope: 'other', precedence: 3 },
    { path: 'packages/CLAUDE.md', physicalId: 'packages-claude', scope: 'packages', precedence: 1 },
    { path: 'AGENTS.md', physicalId: 'global', scope: '', precedence: 0 },
    { path: 'packages/AGENTS.md', physicalId: 'packages-agents', scope: 'packages', precedence: 1 },
    { path: 'leaf/AGENTS.md', physicalId: 'leaf', scope: 'leaf', precedence: 2 },
  ];
  const read = (file: HostAdmittedInstruction) => 'Exact bindings for ' + file.physicalId;
  const rootsByScope = new Map([['packages', 'packages'], ['leaf', 'packages/leaf'], ['other', 'packages-extra']]);
  const scope = { targetPaths: ['packages/leaf/entry.ts'], rootsByScope };

  it('keeps mandatory, ancestor and exact scope rules with their original same-directory precedence', () => {
    const source = buildInstructionManifest(files, read);
    const projected = buildInstructionManifest(files, read, scope);
    expect(projected.entries.map(entry => [entry.path, entry.precedence])).toEqual([
      ['AGENTS.md', 0], ['packages/AGENTS.md', 1], ['packages/CLAUDE.md', 1], ['leaf/AGENTS.md', 2],
    ]);
    expect(projected.entries).toEqual(source.entries.slice(0, 4));
    expect(projected.precedence).toBe(source.precedence);
    expect(projected.entries.reduce((sum, entry) => sum + entry.bytes, 0)).toBeLessThan(
      source.entries.reduce((sum, entry) => sum + entry.bytes, 0),
    );
  });

  it('retains the whole ordered frame when the exact target or a source scope is unknown', () => {
    const complete = buildInstructionManifest(files, read);
    for (const targetPaths of [[], ['../packages/leaf/entry.ts'], ['packages\\leaf/entry.ts']]) {
      expect(buildInstructionManifest(files, read, { targetPaths, rootsByScope })).toEqual(complete);
    }
    expect(buildInstructionManifest(files, read, { ...scope, rootsByScope: new Map([['leaf', 'packages/leaf']]) })).toEqual(complete);
    expect(buildInstructionManifest(files, read, { ...scope, targetPaths: [...scope.targetPaths, 'packages-extra/edit.ts'] })).toEqual(complete);
  });

  it('retains an original physical source and its exact alias when any admitted alias applies', () => {
    const aliased = [...files, { path: 'leaf/GEMINI.md', physicalId: 'other', scope: 'leaf', precedence: 4 }];
    const projected = buildInstructionManifest(aliased, read, scope);
    expect(projected).toEqual(buildInstructionManifest(aliased, read));
    expect(projected.duplicates).toEqual([{ path: 'leaf/GEMINI.md', retainedPath: 'other/GEMINI.md' }]);
  });

  it('treats a verified project root as applicable to every exact file in the same workspace', () => {
    const touch = { ...scope, targetPaths: ['entry.ts'], rootsByScope: new Map([...rootsByScope, ['packages', '']]) };
    expect(buildInstructionManifest(files, read, touch).entries.map(entry => entry.path)).toEqual([
      'AGENTS.md', 'packages/AGENTS.md', 'packages/CLAUDE.md',
    ]);
  });
});

describe('exact repository snippets from separately authorized current bytes', () => {
  const path = 'packages/leaf/source.ts';
  const text = 'const untouched = "🙂";\r\nexport function wanted() {\r\n  return "é";\r\n}\r\nexport const sibling = 1;\r\n';
  const bytes = Buffer.from(text);
  const source = { path, sourceRevision: hash('held inode and revision'), sha256: hash(bytes) };
  const current = { ...source, bytes };

  it('returns only the ordered, one-based selected lines and preserves source bytes and identities', () => {
    const selection = { kind: 'lines', startLine: 2, endLine: 4 } as const;
    const exact = 'export function wanted() {\r\n  return "é";\r\n}';
    const startByte = Buffer.byteLength('const untouched = "🙂";\r\n');
    const endByte = startByte + Buffer.byteLength(exact);
    const snippet = readRepoMapSnippet(current, current, selection);
    expect(snippet).toEqual({
      ...source, startLine: 2, endLine: 4, startByte, endByte, text: exact, utf8Bytes: Buffer.byteLength(exact), digest: hash(exact),
    });
    expect(bytes.subarray(snippet!.startByte, snippet!.endByte).equals(Buffer.from(exact))).toBe(true);
  });

  it('uses the same ranked export identity to return only the complete matching declaration', () => {
    const map = buildRepoMap([path, 'elsewhere.ts'], p => p === path ? text : 'export const sibling = 9;');
    const [ranked] = rankRepoMap(map, { paths: [path], symbols: ['wanted'] }).files;
    expect(ranked).toMatchObject({ path, matchedSymbols: ['wanted'] });
    expect(readRepoMapSnippet(source, current, { kind: 'symbol', name: 'wanted' })).toMatchObject({
      path, startLine: 2, endLine: 4, text: 'export function wanted() {\r\n  return "é";\r\n}',
    });
    expect(readRepoMapSnippet(source, current, { kind: 'symbol', name: 'untouched' })).toBeNull();
  });

  it.each([['LF', '\n'], ['CRLF', '\r\n'], ['CR', '\r'], ['LS', '\u2028'], ['PS', '\u2029']])(
    'agrees with parser line numbering, including a known empty %s line', (_name, separator) => {
      const declaration = 'export const wanted = 1;';
      const contents = ['// first', declaration, '', '// last', ''].join(separator);
      const observed = { ...source, bytes: Buffer.from(contents), sha256: hash(contents) };
      expect(readRepoMapSnippet(observed, observed, { kind: 'lines', startLine: 1, endLine: 1 }))
        .toMatchObject({ text: '// first', utf8Bytes: 8 });
      const symbol = readRepoMapSnippet(observed, observed, { kind: 'symbol', name: 'wanted' });
      expect(symbol).toMatchObject({ startLine: 2, endLine: 2, text: declaration });
      expect(readRepoMapSnippet(observed, observed, { kind: 'lines', startLine: 2, endLine: 2 })).toEqual(symbol);
      expect(readRepoMapSnippet(observed, observed, { kind: 'lines', startLine: 3, endLine: 3 }))
        .toMatchObject({ startLine: 3, endLine: 3, text: '', utf8Bytes: 0, digest: hash('') });
      expect(readRepoMapSnippet(observed, observed, { kind: 'lines', startLine: 5, endLine: 5 })).toBeNull();
    },
  );

  it('rejects unavailable, cancelled, moved, edited, stale and mismatched raw source observations', () => {
    const selection = { kind: 'lines', startLine: 2, endLine: 3 } as const;
    expect(readRepoMapSnippet(source, null, selection)).toBeNull();
    expect(readRepoMapSnippet(source, current, selection, AbortSignal.abort())).toBeNull();
    for (const observation of [
      { ...current, path: 'packages/leaf/moved.ts' },
      { ...current, sourceRevision: hash('superseded held source') },
      { ...current, bytes: Buffer.from(text.replace('é', 'e')) },
      { ...current, sha256: hash('wrong digest') },
    ]) expect(readRepoMapSnippet(source, observation, selection)).toBeNull();
  });

  it('keeps escaped/private paths, invalid ranges, binary sources and oversize reads unavailable', () => {
    const selection = { kind: 'lines', startLine: 1, endLine: 1 } as const;
    for (const unsafePath of ['../source.ts', 'project/.env.ts/.env', 'project/.git/source.ts', 'project\\source.ts']) {
      const expected = { ...source, path: unsafePath };
      expect(readRepoMapSnippet(expected, { ...current, path: unsafePath }, selection)).toBeNull();
    }
    expect(readRepoMapSnippet(source, current, { ...selection, endLine: 99 })).toBeNull();
    expect(readRepoMapSnippet(source, current, { ...selection, startLine: 0 })).toBeNull();
    for (const invalid of [Buffer.from([0xff]), Buffer.from('abc\0'), Buffer.alloc(65537, 'a')]) {
      const expected = { ...source, sha256: hash(invalid) };
      expect(readRepoMapSnippet(expected, { ...expected, bytes: invalid }, selection)).toBeNull();
    }
  });

  it('does not guess among duplicate declarations or locate code across a re-export boundary', () => {
    const overloaded = Buffer.from('export function chosen(a: string): string;\nexport function chosen(a: string) { return a; }\n');
    const expected = { ...source, sha256: hash(overloaded) };
    expect(readRepoMapSnippet(expected, { ...expected, bytes: overloaded }, { kind: 'symbol', name: 'chosen' })).toBeNull();
    const reexport = Buffer.from('export * from "./other.ts";\n');
    const linked = { ...source, sha256: hash(reexport) };
    expect(readRepoMapSnippet(linked, { ...linked, bytes: reexport }, { kind: 'symbol', name: 'chosen' })).toBeNull();
  });

  it('reuses an immutable selected result only under exact T16 source, grant and configuration custody', () => {
    const selection = { kind: 'symbol', name: 'wanted' } as const;
    const snippet = readRepoMapSnippet(source, current, selection)!;
    expect(bytes.subarray(snippet.startByte, snippet.endByte).toString()).toBe(snippet.text);
    const owner = { threadId: 'task', runId: 'run', epoch: 4, projectId: 'project', workspaceId: 'workspace', accountBinding: 'account' };
    const authority = { role: 'run', configDigest: 'selected model and configuration', catalogDigest: 'current catalog', grantFingerprint: 'current file grant' } as const;
    const definition = { id: 'repository_map', schemaDigest: 'exact scope fixture schema', risk: 'READ',
      replayClass: 'READ_RETRYABLE', executorBinding: 'read', allowedRoles: ['run'] } as const;
    const admission = (invocationId: string, state: 'PREPARED' | 'SUCCEEDED'): AdmittedRead => ({
      authority, definition, deadlineMs: 110,
      effect: { owner, invocationId, effectId: 'effect-' + invocationId, toolId: definition.id,
        definitionDigest: definition.schemaDigest, privateArgumentCommitment: hash(JSON.stringify([path, selection])), state },
    });
    const locator = { revision: snippet.sourceRevision, sha256: snippet.sha256 };
    const reference: ToolResultHandleV1 = {
      handle: '6b1a3539-a649-48b0-a444-3bc0fab3af03', sourceInvocationId: 'canonical-snippet', digest: snippet.digest,
      bytes: snippet.utf8Bytes, mediaType: 'text/plain', operation: 'read-result-range', expiresAtMs: 120,
      owner: { threadId: owner.threadId, accountId: owner.accountBinding, workspaceId: JSON.stringify([owner.workspaceId, owner.projectId]) },
    };
    const args = {
      prior: { read: admission('original', 'SUCCEEDED'), source: locator, reference,
        custodyLink: { effectId: 'effect-original', effectInvocationId: 'original', source: locator,
          sourceInvocationId: reference.sourceInvocationId, handle: reference.handle, resultDigest: reference.digest } },
      fresh: admission('repeat', 'PREPARED'),
      current: { ...authority, owner, grantFingerprints: new Map([['repeat', authority.grantFingerprint]]) },
      currentSource: locator, authorizedReference: reference, nowMs: 90,
    };
    expect(reuseReadResult(args)).toEqual({
      handle: reference.handle, digest: hash(snippet.text), bytes: Buffer.byteLength(snippet.text), mediaType: 'text/plain',
    });
    expect(reuseReadResult({ ...args, currentSource: { ...locator, revision: hash('moved despite equal bytes') } })).toBeNull();
    expect(reuseReadResult({ ...args, authorizedReference: null })).toBeNull();
    expect(reuseReadResult({ ...args, current: { ...args.current, configDigest: 'another model' } })).toBeNull();
  });
});
