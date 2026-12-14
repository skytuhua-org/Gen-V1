import {cleanTempDirs, tempDir} from './fixtures/temp-dir.ts';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {spawn} from 'node:child_process';
import {existsSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {sha256Hex as sha} from '../packages/core/hash.ts';
import {CodeIntelligence, type LanguageServerAdapter, type LspWorkspaceEdit} from '../packages/core/code-intelligence.ts';
import {applyCodeRename, recoverCodeRename} from '../packages/core/code-intelligence-rename.ts';
import {HOST_FLAG_REGISTRY, hostFlagEnabled} from '../packages/core/host-flags.ts';
import type {RenamePlanV1} from '../packages/contracts/code-intelligence.ts';

const hookState = vi.hoisted(() => ({
  afterReplace: undefined as undefined | ((destination: string) => void),
}));

vi.mock('../packages/core/file-access.ts', async importActual => {
  const actual = await importActual<typeof import('../packages/core/file-access.ts')>();
  return {
    ...actual,
    replaceOwnedFile: async (
      source: string,
      destination: string,
      identity: {dev: bigint; ino: bigint},
      sha256: string,
      signal: AbortSignal,
      expectedDestinationHash?: string,
      beforeNativeReplace?: (destination: string) => void | Promise<void>,
    ) => {
      const result = await actual.replaceOwnedFile(
        source,
        destination,
        identity,
        sha256,
        signal,
        expectedDestinationHash,
        beforeNativeReplace,
      );
      hookState.afterReplace?.(destination);
      return result;
    },
  };
});

const disposables: {dispose(): Promise<void>}[] = [];
afterEach(async () => {
  hookState.afterReplace = undefined;
  for (const d of disposables.splice(0)) await d.dispose();
  cleanTempDirs();
});

const descriptor = {
  language: 'typescript',
  executable: '/approved/tsserver',
  argv: ['--stdio'],
  configDigest: 'a'.repeat(64),
};

class RenameAdapter implements LanguageServerAdapter {
  readonly serverIdentity = 'rename-crash-server-1';
  readonly encoding = 'UTF16' as const;
  edit: LspWorkspaceEdit = {};
  async openDocument() {}
  async changeDocument() {}
  async closeDocument() {}
  async pullDiagnostics() { return []; }
  async navigate() { return null; }
  async rename() { return this.edit; }
  async dispose() {}
}

const uri = (path: string) => pathToFileURL(path).href;
const signal = () => new AbortController().signal;
const journalPathOf = (journalRoot: string, plan: RenamePlanV1) =>
  join(journalRoot, 'code-intelligence', 'rename', plan.planId, 'journal.json');

async function twoFileFixture() {
  const root = tempDir('rename-crash-root-');
  const journal = tempDir('rename-crash-journal-');
  const a = join(root, 'a.ts');
  const b = join(root, 'b.ts');
  const aText = 'const alpha = 1;\n';
  const bText = 'const alpha = 2;\n';
  const aPost = 'const beta2 = 1;\n';
  const bPost = 'const beta2 = 2;\n';
  writeFileSync(a, aText);
  writeFileSync(b, bText);
  const adapter = new RenameAdapter();
  adapter.edit = {
    changes: {
      [uri(a)]: [{range: {start: {line: 0, character: 6}, end: {line: 0, character: 11}}, newText: 'beta2'}],
      [uri(b)]: [{range: {start: {line: 0, character: 6}, end: {line: 0, character: 11}}, newText: 'beta2'}],
    },
  };
  const ci = new CodeIntelligence(() => adapter);
  disposables.push(ci);
  const plan = await ci.planRename({
    root,
    descriptor,
    profileDigest: 'p'.repeat(64),
    path: a,
    language: 'typescript',
    position: {line: 0, character: 7},
    newName: 'beta2',
    grantedRoots: [root],
    workspaceIdentity: 'ws-crash-1',
    approvalId: 'approval-crash-1',
    signal: signal(),
    text: aText,
    afterDigest: sha(aText),
  });
  return {root, journal, a, b, aText, bText, aPost, bPost, ci, plan};
}

type CrashBoundary =
  | 'after-journal-publish'
  | 'after-first-postimage'
  | 'after-first-file-write'
  | 'after-first-file-applied'
  | 'after-second-file-write';

/**
 * Spawns a real child Node process running applyCodeRename, pauses inside the
 * child right after the requested durable boundary completes, signals stdout,
 * and hard-kills the child with SIGKILL so no JS cleanup/finally blocks run.
 */
async function runChildApplyAndKillAtBoundary(input: {
  plan: RenamePlanV1;
  journalRoot: string;
  grantedRoots: string[];
  boundary: CrashBoundary;
}): Promise<void> {
  const renameModuleUrl = pathToFileURL(resolve('packages/core/code-intelligence-rename.ts')).href;
  const fileAccessUrl = pathToFileURL(resolve('packages/core/file-access.ts')).href;

  const childScript = `
import { registerHooks } from 'node:module';
import * as realFsPromises from 'node:fs/promises';
import * as realFileAccess from ${JSON.stringify(fileAccessUrl)};

const boundary = process.env.CRASH_BOUNDARY;
let journalFlushes = 0;
let fileReplaces = 0;

function hit(name) {
  if (boundary !== name) return null;
  process.stdout.write('BOUNDARY:' + name + '\\n');
  return new Promise(() => {});
}

globalThis.__renameCrashHooks = {
  fsPromises: {
    ...realFsPromises,
    rename: async (from, to) => {
      const result = await realFsPromises.rename(from, to);
      if (String(to).endsWith('journal.json')) {
        journalFlushes += 1;
        if (journalFlushes === 1) await hit('after-journal-publish');
        if (journalFlushes === 2) await hit('after-first-postimage');
        if (journalFlushes === 3) await hit('after-first-file-applied');
      }
      return result;
    },
  },
  fileAccess: {
    ...realFileAccess,
    replaceOwnedFile: async (...args) => {
      const result = await realFileAccess.replaceOwnedFile(...args);
      fileReplaces += 1;
      if (fileReplaces === 1) await hit('after-first-file-write');
      if (fileReplaces === 2) await hit('after-second-file-write');
      return result;
    },
  },
};

const FS_PROXY_SPEC = 'rename-crash:fs-promises';
const FA_PROXY_SPEC = 'rename-crash:file-access';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ${JSON.stringify(renameModuleUrl)}) {
      if (specifier === 'node:fs/promises') return { url: FS_PROXY_SPEC, shortCircuit: true };
      if (specifier === './file-access.ts') return { url: FA_PROXY_SPEC, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === FS_PROXY_SPEC) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'const m = globalThis.__renameCrashHooks.fsPromises; export const { constants, lstat, mkdir, open, rename, unlink } = m;',
      };
    }
    if (url === FA_PROXY_SPEC) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'const m = globalThis.__renameCrashHooks.fileAccess; export const { canonical, inside, readBoundFile, replaceOwnedFile } = m;',
      };
    }
    return nextLoad(url, context);
  },
});

const payload = JSON.parse(process.env.CRASH_PAYLOAD);
const { applyCodeRename } = await import(${JSON.stringify(renameModuleUrl)});
await applyCodeRename({
  plan: payload.plan,
  approvalId: payload.plan.exactApprovalId,
  journalRoot: payload.journalRoot,
  grantedRoots: payload.grantedRoots,
  signal: new AbortController().signal,
});
process.stdout.write('COMPLETED_UNEXPECTEDLY\\n');
`;

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      ['--experimental-transform-types', '--input-type=module', '-e', childScript],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          CRASH_BOUNDARY: input.boundary,
          CRASH_PAYLOAD: JSON.stringify({
            plan: input.plan,
            journalRoot: input.journalRoot,
            grantedRoots: input.grantedRoots,
          }),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let stdout = '';
    let stderr = '';
    let killed = false;
    const timer = setTimeout(() => {
      if (!killed) {
        killed = true;
        child.kill('SIGKILL');
        rejectPromise(new Error(`Timed out waiting for boundary ${input.boundary}. stdout=${stdout} stderr=${stderr}`));
      }
    }, 20_000);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (!killed && stdout.includes(`BOUNDARY:${input.boundary}\n`)) {
        killed = true;
        child.kill('SIGKILL');
      }
    });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', err => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on('close', (code, exitSignal) => {
      clearTimeout(timer);
      if (killed) {
        resolvePromise();
      } else {
        rejectPromise(new Error(
          `Child exited before reaching boundary ${input.boundary} (code=${code}, signal=${exitSignal}). stdout=${stdout} stderr=${stderr}`,
        ));
      }
    });
  });
}

describe('rename subprocess crash recovery, torn journals, backup faults, and cancellation', () => {
  it('SIGKILL right after initial journal and backup publish leaves files unchanged and recovers cleanly', async () => {
    const {root, journal, a, b, aText, bText, plan} = await twoFileFixture();
    await runChildApplyAndKillAtBoundary({
      plan,
      journalRoot: journal,
      grantedRoots: [root],
      boundary: 'after-journal-publish',
    });

    expect(readFileSync(a, 'utf8')).toBe(aText);
    expect(readFileSync(b, 'utf8')).toBe(bText);
    const persistedBefore = JSON.parse(readFileSync(journalPathOf(journal, plan), 'utf8'));
    expect(persistedBefore.resolved).toBe(false);
    expect(persistedBefore.entries.every((e: {backup: string}) => existsSync(e.backup))).toBe(true);

    const recovered = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
    expect(recovered.entries).toEqual([
      {path: a, disposition: 'Unchanged'},
      {path: b, disposition: 'Unchanged'},
    ]);
    expect(readFileSync(a, 'utf8')).toBe(aText);
    expect(readFileSync(b, 'utf8')).toBe(bText);

    const again = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
    expect(again).toEqual(recovered);
  }, 30_000);

  it('SIGKILL after publishing first postimage but before first file write reconciles as unchanged', async () => {
    const {root, journal, a, b, aText, bText, plan} = await twoFileFixture();
    await runChildApplyAndKillAtBoundary({
      plan,
      journalRoot: journal,
      grantedRoots: [root],
      boundary: 'after-first-postimage',
    });

    expect(readFileSync(a, 'utf8')).toBe(aText);
    expect(readFileSync(b, 'utf8')).toBe(bText);
    const recovered = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
    expect(recovered.entries).toEqual([
      {path: a, disposition: 'Unchanged'},
      {path: b, disposition: 'Unchanged'},
    ]);
    expect(readFileSync(a, 'utf8')).toBe(aText);
    expect(readFileSync(b, 'utf8')).toBe(bText);
  }, 30_000);

  it('SIGKILL right after first file write (before Applied disposition flush) restores file 1 and keeps second recovery idempotent with state RECOVERED', async () => {
    const {root, journal, a, b, aText, bText, aPost, plan} = await twoFileFixture();
    await runChildApplyAndKillAtBoundary({
      plan,
      journalRoot: journal,
      grantedRoots: [root],
      boundary: 'after-first-file-write',
    });

    // Crash occurred after file 1 replacement on disk, before file 2 was touched.
    expect(readFileSync(a, 'utf8')).toBe(aPost);
    expect(readFileSync(b, 'utf8')).toBe(bText);
    const persistedBefore = JSON.parse(readFileSync(journalPathOf(journal, plan), 'utf8'));
    expect(persistedBefore.resolved).toBe(false);
    expect(persistedBefore.entries[0].disposition).toBe('Unchanged');

    const recovered = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
    expect(recovered.state).toBe('RECOVERED');
    expect(recovered.entries).toEqual([
      {path: a, disposition: 'Restored'},
      {path: b, disposition: 'Unchanged'},
    ]);
    expect(readFileSync(a, 'utf8')).toBe(aText);
    expect(readFileSync(b, 'utf8')).toBe(bText);

    // A later user edit after recovery must not be overwritten, and second recovery reports RECOVERED (not APPLIED).
    const laterEdit = 'const alpha = 101;\n';
    writeFileSync(a, laterEdit);
    const again = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
    expect(again.state).toBe('RECOVERED');
    expect(again.entries).toEqual([
      {path: a, disposition: 'Restored'},
      {path: b, disposition: 'Unchanged'},
    ]);
    expect(readFileSync(a, 'utf8')).toBe(laterEdit);
    // Journal and backups remain retained on disk for audit/manual fallback (M07-G03).
    expect(existsSync(journalPathOf(journal, plan))).toBe(true);
    expect(persistedBefore.entries.every((e: {backup: string}) => existsSync(e.backup))).toBe(true);
  }, 30_000);

  it('SIGKILL after first file Applied flush (before second file write) restores file 1 and leaves file 2 unchanged', async () => {
    const {root, journal, a, b, aText, bText, aPost, plan} = await twoFileFixture();
    await runChildApplyAndKillAtBoundary({
      plan,
      journalRoot: journal,
      grantedRoots: [root],
      boundary: 'after-first-file-applied',
    });

    expect(readFileSync(a, 'utf8')).toBe(aPost);
    expect(readFileSync(b, 'utf8')).toBe(bText);

    const recovered = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
    expect(recovered.state).toBe('RECOVERED');
    expect(recovered.entries).toEqual([
      {path: a, disposition: 'Restored'},
      {path: b, disposition: 'Unchanged'},
    ]);
    expect(readFileSync(a, 'utf8')).toBe(aText);
    expect(readFileSync(b, 'utf8')).toBe(bText);
  }, 30_000);

  it('SIGKILL after second file write (before final resolved flush) restores both files and reports RECOVERED idempotently', async () => {
    const {root, journal, a, b, aText, bText, aPost, bPost, plan} = await twoFileFixture();
    await runChildApplyAndKillAtBoundary({
      plan,
      journalRoot: journal,
      grantedRoots: [root],
      boundary: 'after-second-file-write',
    });

    expect(readFileSync(a, 'utf8')).toBe(aPost);
    expect(readFileSync(b, 'utf8')).toBe(bPost);

    const recovered = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
    expect(recovered.state).toBe('RECOVERED');
    expect(recovered.entries).toEqual([
      {path: a, disposition: 'Restored'},
      {path: b, disposition: 'Restored'},
    ]);
    expect(readFileSync(a, 'utf8')).toBe(aText);
    expect(readFileSync(b, 'utf8')).toBe(bText);

    const again = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
    expect(again.state).toBe('RECOVERED');
    expect(again.entries).toEqual(recovered.entries);
  }, 30_000);

  it('SIGKILL after first file write followed by an external edit preserves external bytes as Conflict without overwriting', async () => {
    const {root, journal, a, b, bText, plan} = await twoFileFixture();
    await runChildApplyAndKillAtBoundary({
      plan,
      journalRoot: journal,
      grantedRoots: [root],
      boundary: 'after-first-file-write',
    });

    const external = 'const beta2 = 1;\n// external user edit after crash\n';
    writeFileSync(a, external);

    const recovered = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
    expect(recovered.state).toBe('PARTIAL_RECOVERY_REQUIRED');
    expect(recovered.entries[0]).toMatchObject({path: a, disposition: 'Conflict'});
    expect(recovered.entries[1]).toEqual({path: b, disposition: 'Unchanged'});
    expect(readFileSync(a, 'utf8')).toBe(external);
    expect(readFileSync(b, 'utf8')).toBe(bText);

    const again = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
    expect(again.state).toBe('PARTIAL_RECOVERY_REQUIRED');
    expect(again.entries[0]!.disposition).toBe('Conflict');
    expect(readFileSync(a, 'utf8')).toBe(external);
  }, 30_000);

  it('torn or truncated journal.json fails closed with RENAME_JOURNAL_INVALID without touching user files', async () => {
    const {root, journal, a, b, aPost, bPost, plan} = await twoFileFixture();
    await applyCodeRename({
      plan,
      approvalId: plan.exactApprovalId,
      journalRoot: journal,
      grantedRoots: [root],
      signal: signal(),
    });
    const jPath = journalPathOf(journal, plan);
    const raw = readFileSync(jPath, 'utf8');
    // Simulate a torn/truncated journal file on disk.
    writeFileSync(jPath, raw.slice(0, Math.floor(raw.length / 2)));

    await expect(
      recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()}),
    ).rejects.toMatchObject({code: 'RENAME_JOURNAL_INVALID'});
    expect(readFileSync(a, 'utf8')).toBe(aPost);
    expect(readFileSync(b, 'utf8')).toBe(bPost);
  });

  it('missing or corrupt backup for one file reports Conflict without overwriting it while restoring healthy sibling files', async () => {
    // Missing backup case
    {
      const {root, journal, a, b, bText, aPost, plan} = await twoFileFixture();
      await applyCodeRename({
        plan,
        approvalId: plan.exactApprovalId,
        journalRoot: journal,
        grantedRoots: [root],
        signal: signal(),
      });
      const jPath = journalPathOf(journal, plan);
      const doc = JSON.parse(readFileSync(jPath, 'utf8'));
      doc.resolved = false;
      writeFileSync(jPath, JSON.stringify(doc));
      unlinkSync(doc.entries[0].backup);

      const result = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
      expect(result.state).toBe('PARTIAL_RECOVERY_REQUIRED');
      expect(result.entries[0]).toEqual({path: a, disposition: 'Conflict', detail: 'The backup is unavailable.'});
      expect(result.entries[1]).toEqual({path: b, disposition: 'Restored'});
      expect(readFileSync(a, 'utf8')).toBe(aPost);
      expect(readFileSync(b, 'utf8')).toBe(bText);
    }

    // Corrupt backup digest case
    {
      const {root, journal, a, b, bText, aPost, plan} = await twoFileFixture();
      await applyCodeRename({
        plan,
        approvalId: plan.exactApprovalId,
        journalRoot: journal,
        grantedRoots: [root],
        signal: signal(),
      });
      const jPath = journalPathOf(journal, plan);
      const doc = JSON.parse(readFileSync(jPath, 'utf8'));
      doc.resolved = false;
      writeFileSync(jPath, JSON.stringify(doc));
      writeFileSync(doc.entries[0].backup, 'corrupted backup bytes\n');

      const result = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
      expect(result.state).toBe('PARTIAL_RECOVERY_REQUIRED');
      expect(result.entries[0]).toEqual({path: a, disposition: 'Conflict', detail: 'The backup is unavailable.'});
      expect(result.entries[1]).toEqual({path: b, disposition: 'Restored'});
      expect(readFileSync(a, 'utf8')).toBe(aPost);
      expect(readFileSync(b, 'utf8')).toBe(bText);
    }
  });

  it('cancellation after the first file stops before the second file, retains journal and backups, and allows clean recovery', async () => {
    const {root, journal, a, b, aText, bText, aPost, plan} = await twoFileFixture();
    const controller = new AbortController();
    hookState.afterReplace = destination => {
      if (destination === a) controller.abort();
    };

    const applied = await applyCodeRename({
      plan,
      approvalId: plan.exactApprovalId,
      journalRoot: journal,
      grantedRoots: [root],
      signal: controller.signal,
    });
    expect(applied.state).toBe('PARTIAL_RECOVERY_REQUIRED');
    expect(applied.entries).toEqual([
      {path: a, disposition: 'Applied'},
      {path: b, disposition: 'Unchanged'},
    ]);
    expect(readFileSync(a, 'utf8')).toBe(aPost);
    expect(readFileSync(b, 'utf8')).toBe(bText);

    const persisted = JSON.parse(readFileSync(journalPathOf(journal, plan), 'utf8'));
    expect(persisted.resolved).toBe(false);
    expect(persisted.entries.every((e: {backup: string}) => existsSync(e.backup))).toBe(true);

    const recovered = await recoverCodeRename({journalRoot: journal, planId: plan.planId, grantedRoots: [root], signal: signal()});
    expect(recovered.state).toBe('RECOVERED');
    expect(recovered.entries).toEqual([
      {path: a, disposition: 'Restored'},
      {path: b, disposition: 'Unchanged'},
    ]);
    expect(readFileSync(a, 'utf8')).toBe(aText);
    expect(readFileSync(b, 'utf8')).toBe(bText);
  });

  it('host-owned coding.renameV1 flag remains default-off (M07-G02)', () => {
    expect(HOST_FLAG_REGISTRY['coding.renameV1'].default).toBe(false);
    expect(hostFlagEnabled('coding.renameV1', {})).toBe(false);
  });
});
