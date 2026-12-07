import { afterEach, expect, it } from 'vitest';
import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanTempDirs, tempDir } from './fixtures/temp-dir.ts';
import { sha256Hex as sha } from '../packages/core/hash.ts';
import { CodeIntelligence, type LanguageServerAdapter, type LspDiagnostic, type LspWorkspaceEdit } from '../packages/core/code-intelligence.ts';

const descriptor = { language: 'typescript', executable: '/approved/tsserver', argv: ['--stdio'], configDigest: 'a'.repeat(64) };
const signal = () => new AbortController().signal;
const disposables: { dispose(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of disposables.splice(0)) await item.dispose();
  cleanTempDirs();
});

class Adapter implements LanguageServerAdapter {
  readonly serverIdentity = 'adapter-evidence-test';
  readonly encoding = 'UTF16' as const;
  diagnostics: unknown[] = [];
  locations: unknown[] = [];
  edit: unknown = {};
  async openDocument() {}
  async changeDocument() {}
  async closeDocument() {}
  async pullDiagnostics() { return this.diagnostics as LspDiagnostic[]; }
  async navigate() { return this.locations; }
  async rename() { return this.edit as LspWorkspaceEdit; }
  async dispose() {}
}

const fixture = () => {
  const root = tempDir('adapter-evidence-');
  const adapter = new Adapter();
  const ci = new CodeIntelligence(() => adapter);
  disposables.push(ci);
  return { root, adapter, ci };
};
const text = 'const alpha = 1;\n';
const observeInput = (root: string, path: string) => ({
  workspaceIdentity: 'ws-1', root, language: 'typescript', descriptor, profileDigest: 'p'.repeat(64),
  path, beforeDigest: null, afterDigest: sha(text), text, editInvocationId: null,
  wait: 'inline' as const, signal: signal(),
});
const planInput = (root: string, path: string) => ({
  root, descriptor, profileDigest: 'p'.repeat(64), path, language: 'typescript',
  position: { line: 0, character: 7 }, newName: 'beta2', grantedRoots: [root],
  workspaceIdentity: 'ws-1', approvalId: 'approval-1', signal: signal(), text, afterDigest: sha(text),
});
const editAt = (start: number, end: number) => ({ range: { start: { line: 0, character: start }, end: { line: 0, character: end } }, newText: 'beta2' });

it('rejects malformed diagnostic evidence instead of deriving an observation from it', async () => {
  const { root, adapter, ci } = fixture();
  const path = join(root, 'a.ts');
  adapter.diagnostics = [null];
  await expect(ci.observe(observeInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
  adapter.diagnostics = [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, message: 42 }];
  await expect(ci.observe(observeInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
});

it('rejects diagnostic positions outside the exact synced document', async () => {
  const { root, adapter, ci } = fixture();
  const path = join(root, 'a.ts');
  adapter.diagnostics = [{ range: { start: { line: 99, character: 0 }, end: { line: 99, character: 1 } }, message: 'outside' }];
  await expect(ci.observe(observeInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
  adapter.diagnostics = [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 500 } }, message: 'outside' }];
  await expect(ci.observe(observeInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
});

it('rejects malformed navigation range evidence', async () => {
  const { root, adapter, ci } = fixture();
  const path = join(root, 'a.ts');
  const input = {
    root, path, language: 'typescript', descriptor, profileDigest: 'p'.repeat(64), kind: 'definition' as const,
    position: { line: 0, character: 7 }, grantedRoots: [root], signal: signal(), text, afterDigest: sha(text),
  };
  adapter.locations = [{ uri: pathToFileURL(path).href, range: { start: { line: 0, character: 0 }, end: null } }];
  await expect(ci.navigate(input)).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
  adapter.locations = [null];
  await expect(ci.navigate(input)).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
  adapter.locations = [{ targetUri: pathToFileURL(path).href, targetRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }];
  await expect(ci.navigate(input)).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
});

it('rejects overlapping and ambiguous rename edits before planning', async () => {
  const { root, adapter, ci } = fixture();
  const path = join(root, 'a.ts');
  writeFileSync(path, text);
  const uri = pathToFileURL(path).href;
  adapter.edit = { changes: { [uri]: [editAt(6, 10), editAt(9, 12)] } };
  await expect(ci.planRename(planInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
  adapter.edit = { changes: { [uri]: [editAt(6, 6), editAt(6, 6)] } };
  await expect(ci.planRename(planInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
  adapter.edit = { changes: { [uri]: [editAt(6, 6), editAt(6, 10), editAt(6, 6)] } };
  await expect(ci.planRename(planInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
});

it('rejects malformed or out-of-document rename edit evidence', async () => {
  const { root, adapter, ci } = fixture();
  const path = join(root, 'a.ts');
  writeFileSync(path, text);
  const uri = pathToFileURL(path).href;
  adapter.edit = { changes: { [uri]: [{ range: null, newText: 'beta2' }] } };
  await expect(ci.planRename(planInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
  adapter.edit = { documentChanges: [null] };
  await expect(ci.planRename(planInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
  adapter.edit = { changes: { [uri]: [{ range: { start: { line: 99, character: 0 }, end: { line: 99, character: 1 } }, newText: 'beta2' }] } };
  await expect(ci.planRename(planInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
});

it('rejects rename evidence that repeats one target file', async () => {
  const { root, adapter, ci } = fixture();
  const path = join(root, 'a.ts');
  writeFileSync(path, text);
  const uri = pathToFileURL(path).href;
  adapter.edit = {
    changes: { [uri]: [editAt(6, 11)] },
    documentChanges: [{ textDocument: { uri }, edits: [editAt(6, 11)] }],
  };
  await expect(ci.planRename(planInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
  const alias = join(root, 'link');
  symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const aliasedUri = pathToFileURL(join(alias, 'a.ts')).href;
  adapter.edit = { changes: { [uri]: [editAt(6, 11)], [aliasedUri]: [editAt(6, 11)] } };
  await expect(ci.planRename(planInput(root, path))).rejects.toMatchObject({ code: 'LANGUAGE_SERVER_OUTPUT_INVALID' });
});
