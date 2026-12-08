import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeAdapter } from '../packages/contracts/index.ts';
import type { Service } from '../packages/core/service.ts';
import type { createHermesService } from '../apps/server/hermes-service.ts';
import type { EffectKeyCustody, initializeEffectKey, openEffectKey } from '../packages/core/host-effect-authenticator.ts';
import { createProtectedHermesService } from '../apps/server/effect-service.ts';
import { Store } from '../packages/storage/store.ts';

type CreateService = typeof createHermesService;
type InitializeKey = typeof initializeEffectKey;
type OpenKey = typeof openEffectKey;

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'gen-effect-service-'));
  const store = new Store(join(root, 'data'));
  cleanup.push(async () => {
    store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const runtime = {} as RuntimeAdapter;
  const dispose = vi.fn(async () => {});
  const service = { dispose } as unknown as Service;
  return { root, store, runtime, service, dispose };
}

function custody(keyId: string, close = vi.fn(async () => {})): EffectKeyCustody {
  return Object.freeze({
    authenticator: Object.freeze({
      keyId,
      commit: () => 'commitment',
      verify: () => true,
    }),
    close,
  });
}

const marker = (store: Store) => store.get<{ version: 1; keyId: string; state: string }>('effectAuthorityProfile', 'global');
const enabled = { toolEffectFlags: { 'audit.effectsV1': true } };

async function placeProbeKey(root: string, content = 'probe-only'): Promise<void> {
  const directory = join(root, 'data', 'effect-authority');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'key.json'), content);
}

function collectDiagnostic(write: { mock: { calls: unknown[][] } }): string {
  return write.mock.calls.map(call => String(call[0])).join('');
}

describe('protected effect service construction', () => {
  it('passes through without key custody when effect authority flags are disabled', async () => {
    const f = await fixture();
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);
    const initializeKey = vi.fn((async () => { throw new Error('must not initialize'); }) as InitializeKey);
    const openKey = vi.fn((async () => { throw new Error('must not open'); }) as OpenKey);

    const service = await createProtectedHermesService(f.store, f.runtime, {}, { createService, initializeKey, openKey });

    expect(service).toBe(f.service);
    expect(initializeKey).not.toHaveBeenCalled();
    expect(openKey).not.toHaveBeenCalled();
    expect(createService).toHaveBeenCalledOnce();
    expect(createService.mock.calls[0]![2]).toMatchObject({
      toolEffectFlags: { 'audit.effectsV1': false, 'security.authorityV1': false },
      approvedBackendId: null,
      backends: [],
    });
    expect(createService.mock.calls[0]![2]).not.toHaveProperty('toolEffectAuthenticator');
    expect(marker(f.store)).toBeNull();
  });

  it('initializes a fresh key, marks it ready, and passes its authenticator to the service', async () => {
    const f = await fixture();
    const close = vi.fn(async () => {});
    let initializedKeyId = '';
    const initializeKey = vi.fn((async (_dataDir: string, options: { keyId?: string }) => {
      initializedKeyId = options.keyId ?? '';
      return custody(initializedKeyId, close);
    }) as InitializeKey);
    const openKey = vi.fn((async () => { throw new Error('fresh profile must not reopen'); }) as OpenKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);

    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });

    expect(service).toBe(f.service);
    expect(initializedKeyId).toMatch(/^[0-9a-f-]{36}$/);
    expect(openKey).not.toHaveBeenCalled();
    expect(marker(f.store)).toMatchObject({ version: 1, keyId: initializedKeyId, state: 'ready' });
    expect(createService.mock.calls[0]![2]).toMatchObject({
      toolEffectFlags: { 'audit.effectsV1': true, 'security.authorityV1': false },
      toolEffectAuthenticator: expect.objectContaining({ keyId: initializedKeyId }),
    });
  });

  it('reopens an existing ready key without replacing it', async () => {
    const f = await fixture();
    const keyId = randomUUID();
    f.store.internal('test.seed-effect-marker', null, () => {
      f.store.put('effectAuthorityProfile', 'global', null, { version: 1, keyId, state: 'ready' });
    });
    await placeProbeKey(f.root);
    const initializeKey = vi.fn((async () => { throw new Error('existing profile must not initialize'); }) as InitializeKey);
    const openKey = vi.fn((async (_dataDir: string, options: { expectedKeyId?: string }) => {
      expect(options.expectedKeyId).toBe(keyId);
      return custody(keyId);
    }) as OpenKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);

    await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });

    expect(initializeKey).not.toHaveBeenCalled();
    expect(openKey).toHaveBeenCalledOnce();
    expect(marker(f.store)).toMatchObject({ keyId, state: 'ready' });
    expect(createService.mock.calls[0]![2]).toMatchObject({ toolEffectAuthenticator: expect.objectContaining({ keyId }) });
  });

  it('reports missing custody distinctly for a ready marker without opening or replacing it', async () => {
    const f = await fixture();
    const keyId = randomUUID();
    f.store.internal('test.seed-effect-marker', null, () => {
      f.store.put('effectAuthorityProfile', 'global', null, { version: 1, keyId, state: 'ready' });
    });
    const initializeKey = vi.fn((async () => { throw new Error('missing ready custody must not initialize'); }) as InitializeKey);
    const openKey = vi.fn((async () => { throw new Error('missing ready custody must not open'); }) as OpenKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });
    const diagnostic = collectDiagnostic(write);
    write.mockRestore();

    expect(service).toBe(f.service);
    expect(initializeKey).not.toHaveBeenCalled();
    expect(openKey).not.toHaveBeenCalled();
    expect(createService.mock.calls[0]![2]).not.toHaveProperty('toolEffectAuthenticator');
    expect(marker(f.store)).toMatchObject({ keyId, state: 'ready' });
    expect(diagnostic).toContain('category=MISSING_KEY code=EFFECT_KEY_UNAVAILABLE');
  });

  it('degrades without an authenticator when reopened custody belongs to another key', async () => {
    const f = await fixture();
    const markerKeyId = randomUUID();
    const wrongKeyId = randomUUID();
    f.store.internal('test.seed-effect-marker', null, () => {
      f.store.put('effectAuthorityProfile', 'global', null, { version: 1, keyId: markerKeyId, state: 'ready' });
    });
    await placeProbeKey(f.root);
    const close = vi.fn(async () => {});
    const openKey = vi.fn((async () => custody(wrongKeyId, close)) as OpenKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);

    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, openKey });
    const diagnostic = collectDiagnostic(write);
    write.mockRestore();

    expect(service).toBe(f.service);
    expect(close).toHaveBeenCalledOnce();
    expect(createService.mock.calls[0]![2]).not.toHaveProperty('toolEffectAuthenticator');
    expect(marker(f.store)).toMatchObject({ keyId: markerKeyId, state: 'ready' });
    expect(diagnostic).toContain('category=KEY_MISMATCH code=EFFECT_KEY_UNAVAILABLE');
  });

  it('degrades without overwriting a corrupt authority marker', async () => {
    const f = await fixture();
    const corrupt = { version: 1, keyId: 'not-a-uuid', state: 'ready' };
    f.store.internal('test.seed-corrupt-effect-marker', null, () => {
      f.store.put('effectAuthorityProfile', 'global', null, corrupt);
    });
    const initializeKey = vi.fn((async () => { throw new Error('corrupt marker must not initialize'); }) as InitializeKey);
    const openKey = vi.fn((async () => { throw new Error('corrupt marker must not open'); }) as OpenKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);

    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });
    const diagnostic = collectDiagnostic(write);
    write.mockRestore();

    expect(service).toBe(f.service);
    expect(initializeKey).not.toHaveBeenCalled();
    expect(openKey).not.toHaveBeenCalled();
    expect(createService.mock.calls[0]![2]).not.toHaveProperty('toolEffectAuthenticator');
    expect(marker(f.store)).toEqual(corrupt);
    expect(diagnostic).toContain('category=CORRUPT_MARKER code=EFFECT_KEY_UNAVAILABLE');
  });

  it('degrades without opening a foreign-custody authority marker', async () => {
    const f = await fixture();
    const keyId = randomUUID();
    f.store.internal('test.seed-effect-marker', null, () => {
      f.store.put('effectAuthorityProfile', 'global', null, { version: 1, keyId, state: 'ready' });
    });
    f.store.db.prepare('UPDATE entities SET thread_id=? WHERE kind=? AND id=?').run('foreign-thread', 'effectAuthorityProfile', 'global');
    const initializeKey = vi.fn((async () => { throw new Error('foreign-custody marker must not initialize'); }) as InitializeKey);
    const openKey = vi.fn((async () => { throw new Error('foreign-custody marker must not open'); }) as OpenKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);

    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });

    expect(service).toBe(f.service);
    expect(initializeKey).not.toHaveBeenCalled();
    expect(openKey).not.toHaveBeenCalled();
    expect(createService.mock.calls[0]![2]).not.toHaveProperty('toolEffectAuthenticator');
    expect(marker(f.store)).toMatchObject({ keyId, state: 'ready' });
  });

  it('keeps the service available after repeated key initialization failures, then resumes with the reserved key id', async () => {
    const f = await fixture();
    const keyIds: string[] = [];
    const initializeKey = vi.fn((async (_dataDir: string, options: { keyId?: string }) => {
      keyIds.push(options.keyId ?? '');
      if (keyIds.length <= 2) throw new Error('PRIVATE KEY MATERIAL must not be reported');
      return custody(keyIds[2]!);
    }) as InitializeKey);
    const openKey = vi.fn((async () => { throw new Error('missing custody must resume initialization'); }) as OpenKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    const first = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });
    const second = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });
    const third = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });
    const diagnostic = collectDiagnostic(write);
    write.mockRestore();

    expect(first).toBe(f.service);
    expect(second).toBe(f.service);
    expect(third).toBe(f.service);
    expect(initializeKey).toHaveBeenCalledTimes(3);
    expect(keyIds[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keyIds[1]).toBe(keyIds[0]);
    expect(keyIds[2]).toBe(keyIds[0]);
    expect(openKey).not.toHaveBeenCalled();
    expect(createService).toHaveBeenCalledTimes(3);
    expect(createService.mock.calls[0]![2]).not.toHaveProperty('toolEffectAuthenticator');
    expect(createService.mock.calls[1]![2]).not.toHaveProperty('toolEffectAuthenticator');
    expect(createService.mock.calls[2]![2]).toHaveProperty('toolEffectAuthenticator');
    expect(diagnostic).toContain('category=FRESH code=EFFECT_KEY_UNAVAILABLE');
    expect(diagnostic).toContain('category=INITIALIZING_WITHOUT_KEY code=EFFECT_KEY_UNAVAILABLE');
    expect(diagnostic).not.toContain('PRIVATE KEY MATERIAL');
  });

  it('does not initialize over an existing key when reopening fails, and sanitizes the diagnostic', async () => {
    const f = await fixture();
    const keyId = randomUUID();
    f.store.internal('test.seed-effect-marker', null, () => {
      f.store.put('effectAuthorityProfile', 'global', null, { version: 1, keyId, state: 'initializing' });
    });
    await placeProbeKey(f.root, 'PRIVATE KEY MATERIAL');
    const initializeKey = vi.fn((async () => { throw new Error('existing custody must not be replaced'); }) as InitializeKey);
    const openKey = vi.fn((async () => { throw new Error('PRIVATE KEY MATERIAL opener detail'); }) as OpenKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });
    const diagnostic = collectDiagnostic(write);
    write.mockRestore();

    expect(service).toBe(f.service);
    expect(openKey).toHaveBeenCalledOnce();
    expect(initializeKey).not.toHaveBeenCalled();
    expect(createService.mock.calls[0]![2]).not.toHaveProperty('toolEffectAuthenticator');
    expect(marker(f.store)).toMatchObject({ keyId, state: 'initializing' });
    expect(diagnostic).toContain('category=READY code=EFFECT_KEY_UNAVAILABLE');
    expect(diagnostic).not.toContain('PRIVATE KEY MATERIAL');
  });

  it('does not overwrite pre-existing custody while creating a fresh marker', async () => {
    const f = await fixture();
    await placeProbeKey(f.root, 'PRE-EXISTING CUSTODY');
    const initializeKey = vi.fn((async () => { throw new Error('pre-existing custody must not initialize'); }) as InitializeKey);
    const openKey = vi.fn((async () => { throw new Error('fresh profile must not open foreign custody'); }) as OpenKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });
    const diagnostic = collectDiagnostic(write);
    write.mockRestore();

    expect(service).toBe(f.service);
    expect(initializeKey).not.toHaveBeenCalled();
    expect(openKey).not.toHaveBeenCalled();
    expect(marker(f.store)).toBeNull();
    expect(await readFile(join(f.root, 'data', 'effect-authority', 'key.json'), 'utf8')).toBe('PRE-EXISTING CUSTODY');
    expect(diagnostic).toContain('category=FRESH code=EFFECT_KEY_UNAVAILABLE');
  });

  it('reports a distinct store-error diagnostic without exposing the store failure detail', async () => {
    const f = await fixture();
    vi.spyOn(f.store.db, 'prepare').mockImplementation(() => { throw new Error('PRIVATE STORE DETAIL'); });
    const initializeKey = vi.fn((async () => { throw new Error('store failure must not initialize'); }) as InitializeKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey });
    const diagnostic = collectDiagnostic(write);
    write.mockRestore();

    expect(service).toBe(f.service);
    expect(initializeKey).not.toHaveBeenCalled();
    expect(createService.mock.calls[0]![2]).not.toHaveProperty('toolEffectAuthenticator');
    expect(diagnostic).toContain('category=STORE_ERROR code=EFFECT_KEY_UNAVAILABLE');
    expect(diagnostic).not.toContain('PRIVATE STORE DETAIL');
  });

  it('closes custody when service construction fails', async () => {
    const f = await fixture();
    const close = vi.fn(async () => {});
    let keyId = '';
    const initializeKey = vi.fn((async (_dataDir: string, options: { keyId?: string }) => {
      keyId = options.keyId ?? '';
      return custody(keyId, close);
    }) as InitializeKey);
    const failure = new Error('service construction failed');
    const createService = vi.fn((() => { throw failure; }) as CreateService);

    await expect(createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey })).rejects.toBe(failure);
    expect(close).toHaveBeenCalledOnce();
  });

  it('disposes the service and closes key custody exactly once', async () => {
    const f = await fixture();
    const close = vi.fn(async () => {});
    let keyId = '';
    const initializeKey = vi.fn((async (_dataDir: string, options: { keyId?: string }) => {
      keyId = options.keyId ?? '';
      return custody(keyId, close);
    }) as InitializeKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);
    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey });

    await Promise.all([service.dispose(), service.dispose()]);
    await service.dispose();

    expect(f.dispose).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(['missing', 'present'] as const)('resumes an initializing reservation when custody is %s', async state => {
    const f = await fixture();
    const keyId = randomUUID();
    f.store.internal('test.seed-effect-marker', null, () => {
      f.store.put('effectAuthorityProfile', 'global', null, { version: 1, keyId, state: 'initializing' });
    });
    if (state === 'present') await placeProbeKey(f.root);
    const openKey = vi.fn((async (_dataDir: string, options: { expectedKeyId?: string }) => {
      expect(options.expectedKeyId).toBe(keyId);
      if (state === 'missing') throw new Error('key file was never created');
      return custody(keyId);
    }) as OpenKey);
    const initializeKey = vi.fn((async (_dataDir: string, options: { keyId?: string; resumeExistingDirectory?: boolean }) => {
      expect(options).toMatchObject({ keyId, resumeExistingDirectory: true });
      return custody(keyId);
    }) as InitializeKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);

    await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });

    expect(openKey).toHaveBeenCalledTimes(state === 'missing' ? 0 : 1);
    expect(initializeKey).toHaveBeenCalledTimes(state === 'missing' ? 1 : 0);
    expect(marker(f.store)).toMatchObject({ keyId, state: 'ready' });
    expect(createService.mock.calls[0]![2]).toMatchObject({ toolEffectAuthenticator: expect.objectContaining({ keyId }) });
  });

  it('retries failed custody closure without repeating confirmed service disposal', async () => {
    const f = await fixture();
    const close = vi.fn(async () => {});
    close.mockRejectedValueOnce(new Error('custody close failed')).mockResolvedValue(undefined);
    let keyId = '';
    const initializeKey = vi.fn((async (_dataDir: string, options: { keyId?: string }) => {
      keyId = options.keyId ?? '';
      return custody(keyId, close);
    }) as InitializeKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);
    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey });

    await expect(service.dispose()).rejects.toBeInstanceOf(AggregateError);
    expect(f.dispose).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    await service.dispose();
    await service.dispose();

    expect(f.dispose).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('retries failed service disposal without repeating confirmed custody closure', async () => {
    const f = await fixture();
    f.dispose.mockRejectedValueOnce(new Error('service close failed')).mockResolvedValue(undefined);
    const close = vi.fn(async () => {});
    let keyId = '';
    const initializeKey = vi.fn((async (_dataDir: string, options: { keyId?: string }) => {
      keyId = options.keyId ?? '';
      return custody(keyId, close);
    }) as InitializeKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);
    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey });

    await expect(service.dispose()).rejects.toBeInstanceOf(AggregateError);
    expect(f.dispose).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    await service.dispose();
    await service.dispose();

    expect(f.dispose).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledOnce();
  });
});
