import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {readOfficialVersion} from '../scripts/verify-official-distributions.ts';
import { mkdtemp, mkdir, link, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { officialRuntimeEnvironment, officialRuntimeHome, officialRuntimeCommand } from '../packages/runtime-official/environment.ts';
import { openManifest, readManifest, saveManifest } from '../packages/runtime-official/manifest.ts';
import { readOfficialIdentity } from '../packages/runtime-official/account-identity.ts';

vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

it('removes an uncommitted session draft when atomic replacement fails', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'official-replace-'));
  try {
    const state = await openManifest(dataDir, 'claude-code', 'thread-a', null);
    state.value.sessionId = 'native-session';
    vi.mocked(rename).mockRejectedValueOnce(new Error('fixture: file busy'));
    await expect(saveManifest(state)).rejects.toThrow('fixture: file busy');
    expect((await readManifest(dataDir, state.path)).value.sessionId).toBeNull();
    expect(await readdir(dirname(state.path))).toEqual(['session.json']);
    await saveManifest(state);
    expect((await readManifest(dataDir, state.path)).value.sessionId).toBe('native-session');
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

describe('official runtime storage and subprocess isolation', () => {
  it('uses published commands and isolated homes without inheriting provider or Node injection variables', () => {
    const original = { ...process.env };
    const profile = join(tmpdir(), 'official-profile-fixture');
    try {
      process.env.ANTHROPIC_API_KEY = 'do-not-forward';
      process.env.CLAUDE_CODE_OAUTH_TOKEN = 'do-not-forward';
      process.env.GEMINI_API_KEY = 'do-not-forward';
      process.env.GOOGLE_APPLICATION_CREDENTIALS = 'do-not-forward';
      process.env.NODE_OPTIONS = '--require hostile.js';
      process.env.HTTPS_PROXY = 'https://hostile.invalid';
      for (const name of ['CURSOR_API_KEY','CURSOR_BACKEND_URL','CURSOR_WEBSITE_URL','CURSOR_AGENT','NODE_PATH','HTTP_PROXY','ALL_PROXY','OPENAI_API_KEY','XDG_STATE_HOME','XDG_CACHE_HOME']) process.env[name]='do-not-forward';
      for (const provider of ['claude-code', 'gemini-cli', 'cursor-sdk'] as const) {
        const env = officialRuntimeEnvironment(profile, provider);
        expect(env.HOME).toBe(officialRuntimeHome(profile, provider));
        expect(env.USERPROFILE).toBe(env.HOME);
        for (const name of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'NODE_OPTIONS', 'NODE_PATH', 'HTTPS_PROXY','HTTP_PROXY','ALL_PROXY','CURSOR_API_KEY','CURSOR_BACKEND_URL','CURSOR_WEBSITE_URL','CURSOR_AGENT','OPENAI_API_KEY']) expect(env[name]).toBeUndefined();
        if(provider==='cursor-sdk'){
          for(const name of ['APPDATA','LOCALAPPDATA','TEMP','TMP','TMPDIR','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME'])expect(env[name]).toMatch(new RegExp(officialRuntimeHome(profile,provider).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
          expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();expect(env.GEMINI_CLI_HOME).toBeUndefined();
        }
      }
      expect(officialRuntimeCommand('claude-code').file).toMatch(/claude(?:\.exe)?$/);
      expect(officialRuntimeCommand('gemini-cli').args[0]).toMatch(/bundle[\\/]gemini\.js$/);
      expect(officialRuntimeCommand('cursor-sdk')).toMatchObject({file:process.execPath,args:['--import',expect.stringMatching(/^file:/),'--import',expect.stringMatching(/trusted-module-resolution-preload\.ts$/),expect.stringMatching(/runtime-official[\\/]cursor-worker\.ts$/)]});
    } finally { process.env = original; }
  });

  it('parses canonical Cursor manifests without treating pending availability as storage ownership', async () => {
    const dataDir=await mkdtemp(join(tmpdir(),'official-cursor-storage-'));
    const state=await openManifest(dataDir,'cursor-sdk','thread-a',null);
    state.value.sessionId='cursor-native-session';await saveManifest(state);
    expect((await readManifest(dataDir,state.path)).value.provider).toBe('cursor-sdk');
    await expect(openManifest(dataDir,'gemini-cli','thread-a',state.path)).rejects.toMatchObject({code:'OFFICIAL_SESSION_MISMATCH'});
    await expect(openManifest(dataDir,'cursor-sdk','thread-b',state.path)).rejects.toMatchObject({code:'OFFICIAL_SESSION_MISMATCH'});
  });

  it('binds durable input UUID receipts to one provider and thread', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'official-storage-'));
    const state = await openManifest(dataDir, 'claude-code', 'thread-a', null);
    state.value.sessionId = 'official-session';
    state.value.inputs['client-uuid'] = { inputIds: ['input-a'], runId: 'run-a', epoch: 1, observed: true };
    await saveManifest(state);
    expect((await readManifest(dataDir, state.path)).value.inputs['client-uuid'].observed).toBe(true);
    await expect(openManifest(dataDir, 'gemini-cli', 'thread-a', state.path)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
    await expect(openManifest(dataDir, 'claude-code', 'thread-b', state.path)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
    expect(JSON.parse(await readFile(state.path, 'utf8')).provider).toBe('claude-code');
  });

  it.each(['resume', 'save'] as const)('refuses malformed manifest bytes during %s without rewriting them', async mode => {
    const dataDir = await mkdtemp(join(tmpdir(), 'official-encoding-'));
    try {
      const state = await openManifest(dataDir, 'claude-code', 'thread-a', null);
      state.value.inputs['client-uuid'] = { inputIds: ['Café 輸入'], runId: 'run-a', epoch: 1, observed: true };
      await saveManifest(state);
      expect((await readManifest(dataDir, state.path)).value.inputs['client-uuid'].inputIds).toEqual(['Café 輸入']);
      const disk = await readFile(state.path), damaged = Buffer.from(disk);
      const index = damaged.indexOf(Buffer.from('Café 輸入'));
      expect(index).toBeGreaterThan(0);
      damaged[index + 3] = 0xff;
      await writeFile(state.path, damaged);
      // A separately held stale writer has no observed record to compare with disk.
      const stale = { ...state, value: { ...state.value, inputs: {} } };
      const operation = mode === 'resume' ? readManifest(dataDir, state.path) : saveManifest(stale);
      await expect(operation).rejects.toMatchObject({code:'OFFICIAL_SESSION_MISMATCH'});
      expect(await readFile(state.path)).toEqual(damaged);
      expect(await readdir(dirname(state.path))).toEqual(['session.json']);
    } finally { await rm(dataDir, {recursive:true, force:true}); }
  });

  it('rejects semantically malformed manifest evidence during save reconciliation without rewriting it', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'official-shape-'));
    try {
      const state = await openManifest(dataDir, 'claude-code', 'thread-a', null);
      state.value.sessionId = 'native-session';
      await saveManifest(state);
      const malformed = { ...state.value, inputs: { evil: { inputIds: 'not-array', runId: 7, epoch: 'bad', observed: 'yes' } } };
      const bytes = JSON.stringify(malformed);
      await writeFile(state.path, bytes);
      const stale = { ...state, value: { ...state.value, inputs: {} } };
      await expect(saveManifest(stale)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
      expect(await readFile(state.path, 'utf8')).toBe(bytes);
      expect(await readdir(dirname(state.path))).toEqual(['session.json']);
    } finally { await rm(dataDir, { recursive: true, force: true }); }
  });

  it.each(['hard-linked', 'oversized'] as const)('rejects %s manifest custody', async kind => {
    const dataDir = await mkdtemp(join(tmpdir(), 'official-manifest-bound-'));
    try {
      const state = await openManifest(dataDir, 'claude-code', 'thread-a', null);
      if (kind === 'hard-linked') await link(state.path, state.path + '.link');
      else await writeFile(state.path, (await readFile(state.path, 'utf8')) + ' '.repeat(4 * 1024 * 1024));
      await expect(readManifest(dataDir, state.path)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
    } finally { await rm(dataDir, { recursive: true, force: true }); }
  });

  it('rejects edited identity and paths outside canonical task storage', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'official-storage-'));
    const state = await openManifest(dataDir, 'claude-code', 'thread-a', null);
    const escaped = join(dataDir, 'session.json');
    await writeFile(escaped, JSON.stringify(state.value));
    await expect(readManifest(dataDir, escaped)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
    state.value.threadId = 'thread-b';
    await writeFile(state.path, JSON.stringify(state.value));
    await expect(readManifest(dataDir, state.path)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
    const outside = await mkdtemp(join(tmpdir(), 'official-outside-'));
    const other = await mkdtemp(join(tmpdir(), 'official-link-'));
    await mkdir(join(other, 'official'), { recursive: true });
    await symlink(outside, join(other, 'official', 'claude-code'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(openManifest(other, 'claude-code', 'thread-a', null)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
  });

  it('rejects malformed durable account identity evidence through the controlled custody boundary', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'official-identity-'));
    try {
      const home = officialRuntimeHome(dataDir, 'claude-code');
      await mkdir(home, { recursive: true });
      const file = join(home, 'harness-account-identity.json');
      await writeFile(file, '{');
      await expect(readOfficialIdentity(dataDir, 'claude-code')).rejects.toMatchObject({ code: 'ACCOUNT_IDENTITY_MISMATCH' });
      const identity = { availability: 'metadata', subject: null, email: 'user@example.com', organization: null, subscription: null };
      await writeFile(file, JSON.stringify({ ...identity, organization: { unexpected: true } }));
      await expect(readOfficialIdentity(dataDir, 'claude-code')).rejects.toMatchObject({ code: 'ACCOUNT_IDENTITY_MISMATCH' });
      await writeFile(file, JSON.stringify(identity));
      await expect(readOfficialIdentity(dataDir, 'claude-code')).resolves.toEqual(identity);
    } finally { await rm(dataDir, { recursive: true, force: true }); }
  });

  it('keeps receipts when history reconciliation and active input append save concurrently', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'official-storage-'));
    const active = await openManifest(dataDir, 'claude-code', 'thread-a', null);
    active.value.inputs['uuid-a'] = { inputIds: ['a'], runId: 'run-a', epoch: 1, observed: false };
    await saveManifest(active);
    const history = await readManifest(dataDir, active.path);
    history.value.inputs['uuid-a'].observed = true;
    active.value.inputs['uuid-b'] = { inputIds: ['b'], runId: 'run-a', epoch: 1, observed: false };
    await Promise.all([saveManifest(history), saveManifest(active)]);
    const saved = (await readManifest(dataDir, active.path)).value;
    expect(saved.inputs['uuid-a'].observed).toBe(true);
    expect(saved.inputs['uuid-b'].inputIds).toEqual(['b']);
  });
});

describe('official distribution version verification',()=>{
 const probe=(source:string)=>readOfficialVersion({file:process.execPath,args:['-e',source,'--']},process.cwd(),{});
 it('rejects a successful process that did not report a version',async()=>{
  await expect(probe("process.stdout.write('  ')")).rejects.toThrow('Unexpected CLI version output.');
 });
 it('rejects an otherwise successful probe exceeding the combined output budget',async()=>{
  await expect(probe("process.stdout.write('1.2.3\\n'); process.stderr.write('note: '.repeat(12000));")).rejects.toThrow('Official version output exceeded its bound.');
 });
 it('rejects malformed UTF-8 version output without discarding valid Unicode',async()=>{
  await expect(probe("process.stdout.write(Buffer.from([0x31,0xc3]))")).rejects.toThrow('Invalid UTF-8 CLI version output.');
  await expect(probe("process.stdout.write('release café 1.2.3')")).resolves.toBe('release café 1.2.3');
 });
 it.each(['stdout','stderr'] as const)('returns a native %s pipe error through the version probe',async stream=>{
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
  const running=probe('0');
  const result=running.catch(error=>error);
  try{
   expect(()=>child[stream].emit('error',new Error('Synthetic version pipe read failure.'))).not.toThrow();
   expect(await result).toMatchObject({message:'Official distribution version output could not be read.'});
  }finally{child.emit('close',0);child.stdout.destroy();child.stderr.destroy();await result;}
 });
 it('keeps a nonempty version from a successfully exited process',async()=>{
  await expect(probe("process.stdout.write('1.2.3\\n')")).resolves.toBe('1.2.3');
 });
});
