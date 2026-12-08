import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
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

  it('degrades without an authenticator when reopened custody belongs to another key', async () => {
    const f = await fixture();
    const markerKeyId = randomUUID();
    const wrongKeyId = randomUUID();
    f.store.internal('test.seed-effect-marker', null, () => {
      f.store.put('effectAuthorityProfile', 'global', null, { version: 1, keyId: markerKeyId, state: 'ready' });
    });
    const close = vi.fn(async () => {});
    const openKey = vi.fn((async () => custody(wrongKeyId, close)) as OpenKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);

    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, openKey });

    expect(service).toBe(f.service);
    expect(close).toHaveBeenCalledOnce();
    expect(createService.mock.calls[0]![2]).not.toHaveProperty('toolEffectAuthenticator');
    expect(marker(f.store)).toMatchObject({ keyId: markerKeyId, state: 'ready' });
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

    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey, openKey });

    expect(service).toBe(f.service);
    expect(initializeKey).not.toHaveBeenCalled();
    expect(openKey).not.toHaveBeenCalled();
    expect(createService.mock.calls[0]![2]).not.toHaveProperty('toolEffectAuthenticator');
    expect(marker(f.store)).toEqual(corrupt);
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

  it('keeps the service available without an authenticator when key initialization fails', async () => {
    const f = await fixture();
    const initializeKey = vi.fn((async () => { throw new Error('key unavailable'); }) as InitializeKey);
    const createService = vi.fn((..._args: Parameters<CreateService>): ReturnType<CreateService> => f.service);

    const service = await createProtectedHermesService(f.store, f.runtime, enabled, { createService, initializeKey });

    expect(service).toBe(f.service);
    expect(createService).toHaveBeenCalledOnce();
    expect(createService.mock.calls[0]![2]).not.toHaveProperty('toolEffectAuthenticator');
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

    expect(openKey).toHaveBeenCalledOnce();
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
