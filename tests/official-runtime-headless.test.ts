import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { RuntimeEvent, StartRun } from '../packages/contracts/index.ts';
import { createOfficialRuntime, officialRuntimeHome } from '../packages/runtime-official/index.ts';
import { encodeInput } from '../packages/runtime-pi/input-envelope.ts';
import { openManifest, saveManifest } from '../packages/runtime-official/manifest.ts';
import { readGeminiNativeHistory } from '../packages/runtime-official/gemini-native-history.ts';
import { geminiHistory } from '../packages/runtime-official/gemini.ts';
import { sha256Hex } from '../packages/core/hash.ts';

vi.mock('node:fs/promises', async importOriginal => ({...await importOriginal<typeof import('node:fs/promises')>()}));


const input = (extra: Partial<StartRun> = {}): StartRun => ({ threadId: 'thread', runId: 'r-new', epoch: 2, modelId: 'gemini-cli/model-from-runtime', inputId: 'input-new', prompt: 'Read no ambient @C:/private/file.txt', resources: [], sessionPath: null, ...extra });
async function fixture() {
  const dataDir = await mkdtemp(join(tmpdir(), 'official-native-'));
  const home = officialRuntimeHome(dataDir, 'gemini-cli'); await mkdir(join(home, '.gemini'), { recursive: true });
  await writeFile(join(home, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }));
  const manifest = await openManifest(dataDir, 'gemini-cli', 'thread', null);
  manifest.value.sessionId = '12345678-abcd-4000-8000-123456789000';
  manifest.value.inputs['old-client-uuid'] = { inputIds: ['old-input'], runId: 'r-old', epoch: 1, observed: false }; await saveManifest(manifest);
  const taskDir = dirname(manifest.path); const registryKey = process.platform === 'win32' ? resolve(taskDir).toLowerCase() : resolve(taskDir);
  const projectDir = join(home, '.gemini', 'tmp', 'task-slug'); await mkdir(join(projectDir, 'chats'), { recursive: true });
  await writeFile(join(home, '.gemini', 'projects.json'), JSON.stringify({ projects: { [registryKey]: 'task-slug' } }));
  await writeFile(join(projectDir, '.project_root'), registryKey);
  const nativeFile = join(projectDir, 'chats', 'session-2026-10-31T00-00-12345678.jsonl');
  const header = { sessionId: manifest.value.sessionId, projectHash: sha256Hex(taskDir), startTime: '2026-10-31' };
  const old = input({ runId: 'r-old', epoch: 1, inputId: 'old-input', prompt: 'old prompt' });
  await writeFile(nativeFile, [JSON.stringify(header), JSON.stringify({ type: 'user', id: 'official-user-id', content: [{ text: encodeInput(old) }] }), JSON.stringify({ type: 'gemini', content: [{ text: 'old assistant' }] })].join('\n') + '\n');
  return { dataDir, manifest, nativeFile, header };
}

describe('Gemini official headless native continuation', () => {
  const scratchFiles = async (manifestPath: string) => (await fs.readdir(dirname(manifestPath))).filter(name => /^(?:runtime-settings|system|headless-settings)-/.test(name));

  it('reconciles receipts from the same native transcript read that established session identity', async () => {
    const {dataDir, manifest, nativeFile, header} = await fixture();
    const transcriptPath = await fs.realpath(nativeFile);
    const originalOpen = fs.open;
    let transcriptOpens = 0;
    const opened = vi.spyOn(fs, 'open').mockImplementation((async (path: unknown, flags?: unknown) => {
      const handle = await (originalOpen as (...args: unknown[]) => Promise<unknown>)(path, flags);
      if (String(path) === transcriptPath) transcriptOpens += 1;
      return handle;
    }) as never);
    const spawn = vi.fn(() => { throw new Error('Native transcript must not require ACP replay.'); });
    try {
      await expect(geminiHistory(dataDir, manifest, spawn)).resolves.toEqual([{uuid: 'old-client-uuid', inputIds: ['old-input']}]);
      expect(transcriptOpens).toBe(1);
      opened.mockRestore();
      await writeFile(nativeFile, JSON.stringify(header) + '\n');
      await expect(geminiHistory(dataDir, manifest, spawn)).resolves.toEqual([]);
      expect(spawn).not.toHaveBeenCalled();
    } finally { opened.mockRestore(); await rm(dataDir, {recursive: true, force: true}); }
  });

  it('reconciles bounded native JSONL only after exact project and session identity checks', async () => {
    const { dataDir, manifest, nativeFile, header } = await fixture();
    expect(await readGeminiNativeHistory(dataDir, manifest)).toEqual([{ uuid: 'old-client-uuid', inputIds: ['old-input'] }]);
    await writeFile(nativeFile, JSON.stringify({ ...header, projectHash: 'foreign-project' }) + '\n' + JSON.stringify({ type: 'user', content: encodeInput(input({ runId: 'r-old', epoch: 1, inputId: 'old-input' })) }));
    await expect(readGeminiNativeHistory(dataDir, manifest)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
  });

  it('rejects an oversized native transcript before parsing or receipt recovery', async () => {
    const { dataDir, manifest, nativeFile } = await fixture();
    try {
      await writeFile(nativeFile, 'x');
      await fs.truncate(nativeFile, 32 * 1024 * 1024 + 1);
      await expect(readGeminiNativeHistory(dataDir, manifest)).rejects.toMatchObject({ code: 'OFFICIAL_HISTORY_LIMIT' });
    } finally { await rm(dataDir, { recursive: true, force: true }); }
  });

  it('keeps history unresolved when a registered project has no chats directory', async () => {
    const { dataDir, manifest, nativeFile } = await fixture();
    try {
      await rm(dirname(nativeFile), { recursive: true });
      await expect(readGeminiNativeHistory(dataDir, manifest)).resolves.toBeNull();
    } finally { await rm(dataDir, { recursive: true, force: true }); }
  });

  it('rejects two native files claiming the same owned session and ignores a valid prefix collision', async () => {
    const { dataDir, manifest, nativeFile, header } = await fixture();
    const backup = join(dirname(nativeFile), 'session-2026-10-30T00-00-12345678.jsonl');
    try {
      await writeFile(backup, JSON.stringify({ ...header, sessionId: '12345678-abcd-4000-8000-123456789001' }) + '\n');
      await expect(readGeminiNativeHistory(dataDir, manifest)).resolves.toEqual([{ uuid: 'old-client-uuid', inputIds: ['old-input'] }]);
      await writeFile(backup, JSON.stringify(header) + '\n');
      await expect(readGeminiNativeHistory(dataDir, manifest)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
    } finally { await rm(dataDir, { recursive: true, force: true }); }
  });

  it('classifies a damaged native history header instead of throwing a raw parsing exception', async () => {
    const { dataDir, manifest, nativeFile } = await fixture();
    await writeFile(nativeFile, 'null\n');
    await expect(readGeminiNativeHistory(dataDir, manifest)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
  });

  it('rejects malformed scratch settings before native resume instead of leaking a parser failure', async () => {
    const { dataDir, manifest } = await fixture();
    const calls: any[] = [];
    const spawn = vi.fn((file: string, args: string[], settings: any) => {
      const child: any = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null; child.signalCode = null;
      child.kill = () => { child.exitCode = 0; child.emit('exit', 0, null); child.emit('close', 0, null); return true; };
      calls.push({ file, args, settings });
      const isAcp = args.includes('--acp');
      child.stdin = new Writable({ write(chunk, _encoding, done) {
        if (isAcp) for (const line of chunk.toString().trim().split(String.fromCharCode(10))) {
          const request = JSON.parse(line); const reply = (result: unknown) => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + String.fromCharCode(10));
          if (request.method === 'initialize') reply({ protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }], agentCapabilities: { mcpCapabilities: { http: true } } });
          else if (request.method === 'authenticate' || request.method === 'session/set_model') reply({});
          else if (request.method === 'session/new') reply({ sessionId: 'preflight-only', models: { availableModels: [{ modelId: 'model-from-runtime', name: 'Official model' }] } });
        }
        done();
      }, final(done) {
        if (isAcp) {
          writeFileSync(settings.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, '[');
          child.exitCode = 0; queueMicrotask(() => { child.emit('exit', 0, null); child.emit('close', 0, null); });
        }
        done();
      } });
      return child;
    });
    const runtime = createOfficialRuntime({ dataDir }, { spawn: spawn as any });
    runtime.configure({ onEvent: () => {}, onTool: async () => null });
    try {
      await expect(runtime.start(input({ sessionPath: manifest.path }))).rejects.toMatchObject({ code: 'OFFICIAL_PROTOCOL_INVALID' });
      expect(calls).toHaveLength(1);
      expect(await scratchFiles(manifest.path)).toEqual([]);
    } finally { await runtime.dispose().catch(() => {}); await rm(dataDir, { recursive: true, force: true }); }
  });

  it.each(['before-exit','after-exit','during-cancel','cancel-timeout','without-final-newline','scalar-frame','malformed-clean-close','malformed-failed-close','receipt-write-failure','throwing-observer'])('handles native resume stream lifecycle %s', async phase => {
    const { dataDir, manifest } = await fixture();
    const children: any[] = []; const calls: any[] = []; const inputs: string[] = [];
    const spawn = vi.fn((file: string, args: string[], settings: any) => {
      const child: any = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null; child.signalCode = null; child.kill = () => { child.exitCode = 0; child.emit('exit', 0, null); return true; };
      calls.push({ file, args, settings });
      const emit = (value: unknown) => child.stdout.write(JSON.stringify(value) + '\n'); child.emitFrame = emit;
      const isAcp = args.includes('--acp');
      child.stdin = new Writable({ write(chunk, _encoding, done) {
        if (isAcp) for (const line of chunk.toString().trim().split('\n')) {
          const request = JSON.parse(line); const reply = (result: unknown) => emit({ jsonrpc: '2.0', id: request.id, result });
          if (request.method === 'initialize') reply({ protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }], agentCapabilities: { mcpCapabilities: { http: true } } });
          else if (request.method === 'authenticate' || request.method === 'session/set_model') reply({});
          else if (request.method === 'session/new') reply({ sessionId: 'preflight-only', models: { availableModels: [{ modelId: 'model-from-runtime', name: 'Official model' }] } });
        } else inputs.push(chunk.toString());
        done();
      }, final(done) {
        if (isAcp) { child.exitCode = 0; queueMicrotask(() => child.emit('exit', 0, null)); }
        else {
          emit({ type: 'init', session_id: manifest.value.sessionId, model: 'model-from-runtime' });
          emit({ type: 'message', role: 'user', content: inputs.at(-1) });
        }
        done();
      } }); children.push(child); return child;
    });
    const runtime = createOfficialRuntime({ dataDir }, { spawn: spawn as any });
    const events: RuntimeEvent[] = []; runtime.configure({ onEvent: event => {
      events.push(event);
      if (phase === 'throwing-observer' && (event.type === 'usage' || event.type === 'error')) throw new Error('Synthetic observer failure');
    }, onTool: async () => null });
    await runtime.start(input({ sessionPath: manifest.path }));
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    const turn = calls.find(call => call.args.includes('--resume'));
    expect(turn.args).toContain(manifest.value.sessionId);
    expect(turn.args).toContain('stream-json');
    expect(turn.args).toContain('model-from-runtime');
    expect(inputs[0]).not.toContain('@'); expect(inputs[0]).toContain('\\u0040');
    expect(events.some(event => event.type === 'input.processing')).toBe(false);
    const child = children[1];
    if (phase === 'cancel-timeout') {
      child.kill = vi.fn(() => true);
      const authorityListeners = child.listenerCount('exit');
      try {
        await runtime.cancel(input());
        expect(child.kill).toHaveBeenCalledWith('SIGINT');
        expect(child.listenerCount('exit')).toBe(authorityListeners);
        expect(events.filter(event => event.type === 'settled')).toEqual([expect.objectContaining({aborted: true})]);
        expect(await scratchFiles(manifest.path)).not.toEqual([]);
      } finally {
        child.exitCode = 0;
        child.emit('exit', 0, null);
        child.stdout.end();
        child.emit('close', 0, null);
        await runtime.dispose();
      }
      return;
    }
    if (phase === 'during-cancel') {
      // The fixture delivers exit synchronously from kill, as with an already
      // completed child. A listener attached afterwards cannot observe it.
      child.kill = vi.fn(() => {
        child.exitCode = 0;
        child.emit('exit', 0, null);
        child.stdout.end();
        child.emit('close', 0, null);
        return true;
      });
      try {
        await runtime.cancel(input());
        expect(child.kill).toHaveBeenCalledWith('SIGINT');
        expect(child.listenerCount('exit')).toBe(0);
        expect(events.filter(event => event.type === 'settled')).toEqual([expect.objectContaining({aborted: true})]);
      } finally { await runtime.dispose(); }
      return;
    }
    if(phase==='after-exit'){child.exitCode=0;child.emit('exit',0,null);await new Promise(done=>setImmediate(done));}
    if (phase === 'scalar-frame') {
      try {
        child.emitFrame(42);
        child.emitFrame({ type: 'message', role: 'assistant', content: 'must not be admitted' });
        child.emitFrame({ type: 'result', status: 'success' });
        child.exitCode = 0;
        child.emit('exit', 0, null);
        child.stdout.end();
        child.emit('close', 0, null);
        await vi.waitFor(() => expect(events.some(event => event.type === 'settled')).toBe(true));
        expect(events.find(event => event.type === 'error')?.message).toContain('non-object JSON frame');
        expect(events.some(event => event.type === 'assistant.message' || event.type === 'input.processing' || event.type === 'usage')).toBe(false);
        expect(await scratchFiles(manifest.path)).toEqual([]);
      } finally { await runtime.dispose(); }
      return;
    }
    if (phase === 'malformed-clean-close' || phase === 'malformed-failed-close') {
      try {
        child.stdout.write('{"type":"result"');
        const exit = phase === 'malformed-clean-close' ? 0 : 2;
        child.exitCode = exit;
        child.emit('exit', exit, null);
        child.stdout.end();
        child.emit('close', exit, null);
        await vi.waitFor(() => expect(events.some(event => event.type === 'settled')).toBe(true));
        const error = events.find(event => event.type === 'error');
        if (exit === 0) expect(error?.message).toMatch(/JSON|Unexpected/i);
        else expect(error?.message).toContain('did not confirm a successful terminal turn');
        expect(events.some(event => event.type === 'assistant.message' || event.type === 'input.processing' || event.type === 'usage')).toBe(false);
        expect(await scratchFiles(manifest.path)).toEqual([]);
      } finally { await runtime.dispose(); }
      return;
    }
    if (phase === 'receipt-write-failure') {
      const original = fs.rename;
      let failedWrite = false;
      const rename = vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
        if (destination === manifest.path) {
          failedWrite = true;
          throw new Error('Synthetic receipt write failed.');
        }
        return original(source, destination);
      });
      try {
        child.emitFrame({ type: 'message', role: 'assistant', content: 'current response', delta: true });
        await vi.waitFor(() => expect(failedWrite).toBe(true));
        expect(events.some(event => event.type === 'input.processing' || event.type === 'assistant.message')).toBe(false);
        child.emitFrame({ type: 'result', status: 'success' });
        child.exitCode = 0;
        child.emit('exit', 0, null);
        child.stdout.end();
        child.emit('close', 0, null);
        await vi.waitFor(() => expect(events.filter(event => event.type === 'error').map(event => event.message)).toEqual([
          'Synthetic receipt write failed.',
          'The official runtime did not close completely. Account sign-in remains blocked.',
        ]));
        expect(events.some(event => event.type === 'input.processing' || event.type === 'assistant.message' || event.type === 'usage' || event.type === 'settled')).toBe(false);
        expect(Object.values(JSON.parse(await readFile(manifest.path, 'utf8')).inputs)).toContainEqual(expect.objectContaining({ inputIds: ['input-new'], observed: false }));
      } finally {
        rename.mockRestore();
        try { await expect(runtime.dispose()).rejects.toMatchObject({ code: 'RUNTIME_TEARDOWN_FAILED' }); }
        finally { await rm(dataDir, { recursive: true, force: true }); }
      }
      return;
    }
    for (const content of ['current ', 'response']) child.emitFrame({ type: 'message', role: 'assistant', content, delta: true });
    const terminal = { type: 'result', status: 'success', stats: { input_tokens: 4, output_tokens: 2 } };
    if (phase === 'without-final-newline') child.stdout.write(JSON.stringify(terminal)); else child.emitFrame(terminal);
    if(phase==='before-exit'||phase==='without-final-newline'||phase==='throwing-observer'){child.exitCode = 0; child.emit('exit', 0, null);}
    child.stdout.end();child.emit('close',0,null);
    await vi.waitFor(() => expect(events.some(event => event.type === 'settled')).toBe(true));
    const answer = events.find(event => event.type === 'assistant.message');
    expect(answer).toMatchObject({ content: 'current response', inputIds: ['input-new'] });
    expect(events.filter(event => event.type === 'assistant.delta').map(event => [event.messageId, event.delta])).toEqual([[answer?.messageId, 'current '], [answer?.messageId, 'response']]);
    expect(events.filter(event => event.type === 'input.processing').flatMap(event => event.inputIds)).toEqual(['input-new']);
    expect(JSON.parse(await readFile(manifest.path, 'utf8')).sessionId).toBe(manifest.value.sessionId);
    expect(await scratchFiles(manifest.path)).toEqual([]);
    if (phase === 'throwing-observer') {
      expect(events.filter(event => event.type === 'settled')).toHaveLength(1);
      expect(events.some(event => event.type === 'error')).toBe(false);
    }
    await runtime.dispose();
  });
});
