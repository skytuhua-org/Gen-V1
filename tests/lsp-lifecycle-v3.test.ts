import {cleanTempDirs, tempDir} from './fixtures/temp-dir.ts';
import {afterEach, describe, expect, it} from 'vitest';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {sha256Hex as sha} from '../packages/core/hash.ts';
import {
  CodeIntelligence,
  type LanguageServerAdapter,
  type LanguageServerDescriptor,
  type LspDiagnostic,
  type LspDocument,
} from '../packages/core/code-intelligence.ts';
import {HOST_FLAG_REGISTRY, hostFlagEnabled} from '../packages/core/host-flags.ts';

const disposables: {dispose(): Promise<void>}[] = [];
afterEach(async () => {
  for (const d of disposables.splice(0)) await d.dispose();
  cleanTempDirs();
});

const tsDescriptor: LanguageServerDescriptor = {
  language: 'typescript',
  executable: '/approved/tsserver',
  argv: ['--stdio'],
  configDigest: 'a'.repeat(64),
};

const pyDescriptor: LanguageServerDescriptor = {
  language: 'python',
  executable: '/approved/pyright-langserver',
  argv: ['--stdio'],
  configDigest: 'b'.repeat(64),
};

class ControlledAdapter implements LanguageServerAdapter {
  readonly serverIdentity: string;
  encoding: 'UTF8' | 'UTF16' | 'UTF32' = 'UTF16';
  diagnostics: LspDiagnostic[] = [];
  locations: {uri: string; range: {start: {line: number; character: number}; end: {line: number; character: number}}}[] = [];
  pullHook?: (doc: LspDocument, signal: AbortSignal) => Promise<LspDiagnostic[]>;
  disposed = 0;

  constructor(serverIdentity = 'controlled-lsp-1') {
    this.serverIdentity = serverIdentity;
  }

  async openDocument() {}
  async changeDocument() {}
  async closeDocument() {}
  async pullDiagnostics(doc: LspDocument, signal: AbortSignal): Promise<LspDiagnostic[]> {
    if (this.pullHook) return this.pullHook(doc, signal);
    return this.diagnostics;
  }
  async navigate() { return this.locations; }
  async rename() { return {}; }
  async dispose() { this.disposed += 1; }
}

const makeObserve = (
  root: string,
  path: string,
  text: string,
  overrides: Record<string, unknown> = {},
) => ({
  workspaceIdentity: 'ws-lifecycle-1',
  root,
  language: 'typescript',
  descriptor: tsDescriptor,
  profileDigest: 'p'.repeat(64),
  path,
  beforeDigest: null as string | null,
  afterDigest: sha(text),
  text,
  editInvocationId: null as string | null,
  wait: 'delayed' as const,
  signal: new AbortController().signal,
  ...overrides,
});

describe('LSP lifecycle invalidation, cancellation, debounce isolation, and UTF-16 navigation (#2020)', () => {
  it('marks an in-flight observation STALE when its server is invalidated mid-pull and does not pollute the new server baseline', async () => {
    const root = tempDir('lsp-inv-');
    const file = join(root, 'a.ts');
    const text = 'const alpha = 1;\n';
    writeFileSync(file, text);

    let releasePull!: (diags: LspDiagnostic[]) => void;
    let pullStarted = false;
    let instance = 0;
    const adapters: ControlledAdapter[] = [];
    const ci = new CodeIntelligence(() => {
      const adapter = new ControlledAdapter(`server-${++instance}`);
      if (instance === 1) {
        adapter.pullHook = () => {
          pullStarted = true;
          return new Promise<LspDiagnostic[]>(resolve => { releasePull = resolve; });
        };
      } else {
        adapter.diagnostics = [{range: {start: {line: 0, character: 0}, end: {line: 0, character: 5}}, severity: 1, message: 'fresh'}];
      }
      adapters.push(adapter);
      return adapter;
    });
    disposables.push(ci);

    const inFlight = ci.observe(makeObserve(root, file, text));
    await expect.poll(() => pullStarted, {timeout: 10_000}).toBe(true);

    // Owner/profile revocation invalidates the pooled server while pullDiagnostics is pending.
    const dropped = await ci.pool.invalidate(() => true);
    expect(dropped).toBe(1);
    expect(adapters[0]!.disposed).toBe(1);

    // The revoked server finally resolves: it must return STALE and must not seed baselines.
    releasePull([{range: {start: {line: 0, character: 0}, end: {line: 0, character: 5}}, severity: 1, message: 'revoked'}]);
    const staleObs = await inFlight;
    expect(staleObs.state).toBe('STALE');
    expect(staleObs.serverIdentity).toBe('server-1');

    // A subsequent observation on the fresh server has no baseline from the revoked instance.
    const freshObs = await ci.observe(makeObserve(root, file, text, {beforeDigest: sha(text)}));
    expect(freshObs.state).toBe('CURRENT');
    expect(freshObs.serverIdentity).toBe('server-2');
    expect(freshObs.baselineStatus).toBe('UNAVAILABLE');
  });

  it('aborts promptly with CANCELLED during debounce or in-flight pullDiagnostics without retiring a healthy server', async () => {
    const root = tempDir('lsp-cancel-');
    const file = join(root, 'a.ts');
    const text = 'const alpha = 1;\n';
    writeFileSync(file, text);

    const adapter = new ControlledAdapter('cancel-server');
    let pullStarted = false;
    adapter.pullHook = () => {
      pullStarted = true;
      return new Promise<LspDiagnostic[]>(() => {}); // never resolves
    };
    const ci = new CodeIntelligence(() => adapter);
    disposables.push(ci);

    // 1. Pre-aborted signal rejects immediately during debounce.
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      ci.observe(makeObserve(root, file, text, {signal: preAborted.signal})),
    ).rejects.toMatchObject({code: 'CANCELLED'});

    // 2. Abort during in-flight delayed pullDiagnostics rejects promptly (well under 5s budget).
    const controller = new AbortController();
    const startedAt = Date.now();
    const pending = ci.observe(makeObserve(root, file, text, {signal: controller.signal, wait: 'delayed'}));
    await expect.poll(() => pullStarted, {timeout: 10_000}).toBe(true);
    controller.abort();
    await expect(pending).rejects.toMatchObject({code: 'CANCELLED'});
    expect(Date.now() - startedAt).toBeLessThan(2000);
    // Healthy pooled server is retained (not retired as UNAVAILABLE).
    expect(ci.pool.size).toBe(1);
    expect(adapter.disposed).toBe(0);
  });

  it('scopes debounce timers by pool key and workspace identity rather than path alone', async () => {
    const root = tempDir('lsp-debounce-');
    const file = join(root, 'a.ts');
    const text = 'const alpha = 1;\n';
    writeFileSync(file, text);

    const ci = new CodeIntelligence(() => new ControlledAdapter());
    disposables.push(ci);

    const t0 = Date.now();
    const first = ci.observe(makeObserve(root, file, text, {workspaceIdentity: 'ws-A'}));
    // A second workspace observing the same path must not prematurely wake ws-A's debounce timer.
    const second = ci.observe(makeObserve(root, file, text, {workspaceIdentity: 'ws-B'}));
    const [obsA, obsB] = await Promise.all([first, second]);
    expect(obsA.state).toBe('CURRENT');
    expect(obsB.state).toBe('CURRENT');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(80);
  });

  it('normalizes UTF-8 and UTF-32 navigation ranges to canonical UTF-16 for both same-file and cross-file targets and rejects out-of-bounds ranges', async () => {
    const root = tempDir('lsp-nav-utf16-');
    const mainFile = join(root, 'main.ts');
    const targetFile = join(root, 'target.ts');
    // Line 0: 'const aé😀z = 1;'
    // UTF-8 byte offsets: 'const ' (6) + 'a' (1) + 'é' (2) + '😀' (4) + 'z' (1) -> 'z' is byte 13..14, UTF-16 offset 10..11.
    // UTF-32 code-point offsets: 'const ' (6) + 'a' (1) + 'é' (1) + '😀' (1) -> 'z' is cp 9..10, UTF-16 offset 10..11.
    const mainText = 'const aé😀z = 1;\n';
    const targetText = 'export const aé😀z = 2;\n';
    // In targetText: 'export const ' (13) + 'a' (1) + 'é' (2 UTF-8 / 1 UTF-32) + '😀' (4 UTF-8 / 1 UTF-32)
    // -> 'z' is UTF-8 byte 20..21, UTF-32 cp 16..17, UTF-16 offset 17..18.
    writeFileSync(mainFile, mainText);
    writeFileSync(targetFile, targetText);

    // UTF-8 server normalization (same-file + cross-file)
    {
      const adapter = new ControlledAdapter('utf8-server');
      adapter.encoding = 'UTF8';
      adapter.locations = [
        {uri: pathToFileURL(mainFile).href, range: {start: {line: 0, character: 13}, end: {line: 0, character: 14}}},
        {uri: pathToFileURL(targetFile).href, range: {start: {line: 0, character: 20}, end: {line: 0, character: 21}}},
      ];
      const ci = new CodeIntelligence(() => adapter);
      disposables.push(ci);
      const res = await ci.navigate({
        root, path: mainFile, language: 'typescript', descriptor: tsDescriptor,
        profileDigest: 'p'.repeat(64), kind: 'references', position: {line: 0, character: 10},
        grantedRoots: [root], signal: new AbortController().signal, text: mainText, afterDigest: sha(mainText),
      });
      expect(res.locations).toHaveLength(2);
      expect(res.locations[0]!.range).toEqual({start: {line: 0, character: 10}, end: {line: 0, character: 11}});
      expect(res.locations[1]!.range).toEqual({start: {line: 0, character: 17}, end: {line: 0, character: 18}});

      // Malicious out-of-bounds UTF-8 character offset is rejected with LANGUAGE_SERVER_OUTPUT_INVALID.
      adapter.locations = [
        {uri: pathToFileURL(mainFile).href, range: {start: {line: 0, character: 0}, end: {line: 0, character: 999}}},
      ];
      await expect(ci.navigate({
        root, path: mainFile, language: 'typescript', descriptor: tsDescriptor,
        profileDigest: 'p'.repeat(64), kind: 'definition', position: {line: 0, character: 0},
        grantedRoots: [root], signal: new AbortController().signal, text: mainText, afterDigest: sha(mainText),
      })).rejects.toMatchObject({code: 'LANGUAGE_SERVER_OUTPUT_INVALID'});
    }

    // UTF-32 server normalization
    {
      const adapter = new ControlledAdapter('utf32-server');
      adapter.encoding = 'UTF32';
      adapter.locations = [
        {uri: pathToFileURL(mainFile).href, range: {start: {line: 0, character: 9}, end: {line: 0, character: 10}}},
        {uri: pathToFileURL(targetFile).href, range: {start: {line: 0, character: 16}, end: {line: 0, character: 17}}},
      ];
      const ci = new CodeIntelligence(() => adapter);
      disposables.push(ci);
      const res = await ci.navigate({
        root, path: mainFile, language: 'typescript', descriptor: tsDescriptor,
        profileDigest: 'p'.repeat(64), kind: 'definition', position: {line: 0, character: 10},
        grantedRoots: [root], signal: new AbortController().signal, text: mainText, afterDigest: sha(mainText),
      });
      expect(res.locations).toHaveLength(2);
      expect(res.locations[0]!.range).toEqual({start: {line: 0, character: 10}, end: {line: 0, character: 11}});
      expect(res.locations[1]!.range).toEqual({start: {line: 0, character: 17}, end: {line: 0, character: 18}});
    }
  });

  it('tracks TS and Python diagnostic provenance across old error, introduced error, delayed edit, and config change (M07-T01)', async () => {
    const root = tempDir('lsp-t01-');
    const tsFile = join(root, 'app.ts');
    const pyFile = join(root, 'app.py');
    const tsV1 = 'const x: number = "old";\n';
    const tsV2 = 'const x: number = "old";\nconst y: number = "new";\n';
    const pyV1 = 'x: int = "old"\n';
    const pyV2 = 'x: int = "old"\ny: int = "new"\n';
    writeFileSync(tsFile, tsV1);
    writeFileSync(pyFile, pyV1);

    const byKey = new Map<string, ControlledAdapter>();
    const ci = new CodeIntelligence(desc => {
      const key = `${desc.language}:${desc.configDigest.slice(0, 8)}`;
      const adapter = new ControlledAdapter(`lsp-${key}`);
      byKey.set(key, adapter);
      return adapter;
    });
    disposables.push(ci);

    // 1. TS baseline with old error
    const tsOldDiag: LspDiagnostic = {range: {start: {line: 0, character: 6}, end: {line: 0, character: 7}}, severity: 1, message: 'ts-old'};
    const tsNewDiag: LspDiagnostic = {range: {start: {line: 1, character: 6}, end: {line: 1, character: 7}}, severity: 1, message: 'ts-new'};
    const tsObs1 = await ci.observe(makeObserve(root, tsFile, tsV1));
    const tsAdapter = byKey.get(`typescript:${tsDescriptor.configDigest.slice(0, 8)}`)!;
    tsAdapter.diagnostics = [tsOldDiag];
    const tsBase = await ci.observe(makeObserve(root, tsFile, tsV1, {beforeDigest: tsObs1.afterDigest}));
    expect(tsBase.baselineStatus).toBe('AVAILABLE');

    // 2. TS second edit introduces a new error; diff classifies old vs introduced accurately
    tsAdapter.diagnostics = [tsOldDiag, tsNewDiag];
    const tsAfter = await ci.observe(makeObserve(root, tsFile, tsV2, {beforeDigest: tsBase.afterDigest}));
    const tsDiff = ci.diffDiagnostics(tsBase, tsAfter);
    expect(tsDiff.baselineStatus).toBe('AVAILABLE');
    expect(tsDiff.existing.map(d => d.message)).toEqual(['ts-old']);
    expect(tsDiff.introduced.map(d => d.message)).toEqual(['ts-new']);

    // 3. Python pooled independently with its own provenance
    const pyObs1 = await ci.observe(makeObserve(root, pyFile, pyV1, {language: 'python', descriptor: pyDescriptor}));
    expect(pyObs1.language).toBe('python');
    expect(pyObs1.serverIdentity).toContain('python:');
    const pyAdapter = byKey.get(`python:${pyDescriptor.configDigest.slice(0, 8)}`)!;
    pyAdapter.diagnostics = [{range: {start: {line: 1, character: 0}, end: {line: 1, character: 1}}, severity: 1, message: 'py-new'}];
    const pyObs2 = await ci.observe(makeObserve(root, pyFile, pyV2, {language: 'python', descriptor: pyDescriptor, beforeDigest: pyObs1.afterDigest}));
    const pyDiff = ci.diffDiagnostics(pyObs1, pyObs2);
    expect(pyDiff.baselineStatus).toBe('AVAILABLE');
    expect(pyDiff.introduced.map(d => d.message)).toEqual(['py-new']);

    // 4. Changing TS configDigest creates a new server with UNAVAILABLE baseline (never inherits old config's baseline)
    const tsDescriptorV2: LanguageServerDescriptor = {...tsDescriptor, configDigest: 'e'.repeat(64)};
    const tsReconfig = await ci.observe(makeObserve(root, tsFile, tsV2, {descriptor: tsDescriptorV2, beforeDigest: tsAfter.afterDigest}));
    expect(tsReconfig.serverIdentity).toContain('typescript:eeeeeeee');
    expect(tsReconfig.baselineStatus).toBe('UNAVAILABLE');
  });

  it('host-owned coding.intelligenceV1 flag remains default-off (M07-G02)', () => {
    expect(HOST_FLAG_REGISTRY['coding.intelligenceV1'].default).toBe(false);
    expect(hostFlagEnabled('coding.intelligenceV1', {})).toBe(false);
  });
});
