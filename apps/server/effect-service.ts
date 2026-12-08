import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { RuntimeAdapter } from '../../packages/contracts/index.ts';
import type { Service, ServiceOptions } from '../../packages/core/service.ts';
import { createToolEffectFlags } from '../../packages/core/tool-effects.ts';
import { effectKeyFailureCategory, initializeEffectKey, openEffectKey, type EffectAuthenticator, type EffectKeyCustody } from '../../packages/core/host-effect-authenticator.ts';
import type { Store } from '../../packages/storage/store.ts';
import { createHermesService } from './hermes-service.ts';

export type EffectServiceOptions = Pick<ServiceOptions, 'toolEffectFlags' | 'captureModelAttemptUsage' | 'verificationExecutor' | 'verificationQaRuntimeFactory'> & { approvedBackendId?: string | null; backends?: readonly import('../../packages/core/execution-policy.ts').ExecutionBackend[]; promptModules?: boolean; progressiveSchemaCandidate?: boolean; retryDisabled?: boolean };
interface EffectServiceFactories {
  initializeKey: typeof initializeEffectKey;
  openKey: typeof openEffectKey;
  createService: typeof createHermesService;
}
const markerKind = 'effectAuthorityProfile', markerId = 'global';
const markerSchema = z.strictObject({ version: z.literal(1), keyId: z.string().uuid(), state: z.enum(['initializing', 'ready']) });
type EffectStartupCategory = 'FRESH' | 'INITIALIZING_WITHOUT_KEY' | 'READY';
type EffectSetupCategory = EffectStartupCategory | 'CORRUPT_MARKER' | 'FOREIGN_MARKER' | 'MISSING_KEY' | 'KEY_MISMATCH' | 'CUSTODY_UNSUPPORTED' | 'STORE_ERROR' | 'RESERVATION_CHANGED';
class EffectSetupError extends Error {
  readonly category: EffectSetupCategory;
  constructor(category: EffectSetupCategory) {
    super('Protected effect authority setup failed.');
    this.category = category;
  }
}
const setupError = (category: EffectSetupCategory) => new EffectSetupError(category);
type KeyPresence = 'present' | 'missing' | 'unknown';
const classifyStartup = (fresh: boolean, markerState: 'initializing' | 'ready', keyPresence: KeyPresence): EffectStartupCategory =>
  fresh ? 'FRESH' : markerState === 'initializing' && keyPresence === 'missing' ? 'INITIALIZING_WITHOUT_KEY' : 'READY';
const probeKeyPresence = async (dataDir: string): Promise<KeyPresence> => {
  try {
    await lstat(join(dataDir, 'effect-authority', 'key.json'));
    return 'present';
  } catch (error) {
    return (error as { code?: unknown })?.code === 'ENOENT' ? 'missing' : 'unknown';
  }
};
const emitEffectSetupDiagnostic = (category: EffectSetupCategory): void => {
  try { process.stderr.write(`Protected effect authority unavailable: category=${category} code=EFFECT_KEY_UNAVAILABLE\n`); }
  catch { /* Startup diagnostics must never change fail-closed custody behavior. */ }
};
const retryAfterFailure = (operation: () => Promise<void>): (() => Promise<void>) => {
  let current: Promise<void> | undefined;
  return () => {
    if (!current) {
      let attempt: Promise<void>;
      try { attempt = Promise.resolve(operation()); }
      catch (error) { attempt = Promise.reject(error); }
      current = attempt;
      void attempt.catch(() => { if (current === attempt) current = undefined; });
    }
    return current;
  };
};

/** The caller owns the profile lease before constructing this production host.
 * A persisted reservation is never interpreted as permission to replace a key. */
export async function createProtectedHermesService(store: Store, native: RuntimeAdapter, options: EffectServiceOptions = {},
  overrides: Partial<EffectServiceFactories> = {}): Promise<Service> {
  const make = { initializeKey: initializeEffectKey, openKey: openEffectKey, createService: createHermesService, ...overrides };
  const flags = createToolEffectFlags(options.toolEffectFlags), toolEffectFlags = flags.snapshot();
  if (!flags.enabled('audit.effectsV1') && !flags.enabled('security.authorityV1')) return make.createService(store, native, { toolEffectFlags, ...(options.captureModelAttemptUsage===true?{captureModelAttemptUsage:true}:{}),approvedBackendId: options.approvedBackendId ?? null, backends: options.backends ?? [], ...(options.verificationExecutor?{verificationExecutor:options.verificationExecutor}:{}), ...(options.verificationQaRuntimeFactory?{verificationQaRuntimeFactory:options.verificationQaRuntimeFactory}:{}),...(options.promptModules===true?{promptModules:true}:{}),...(options.progressiveSchemaCandidate===true?{progressiveSchemaCandidate:true}:{}),...(options.retryDisabled===true?{retryDisabled:true}:{}) });

  let custody: EffectKeyCustody | undefined, authenticator: EffectAuthenticator | undefined, setupCategory: EffectSetupCategory = 'STORE_ERROR';
  const closeCustody = retryAfterFailure(async () => { await custody?.close(); });
  try {
    // Inspect row presence separately: a retained JSON null is corrupt state,
    // not a new profile for which another signing key may be generated.
    let query: ReturnType<Store['db']['prepare']>;
    try { query = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?'); }
    catch { throw setupError('STORE_ERROR'); }
    const read = () => {
      try { return query.get(markerKind, markerId) as { threadId: string | null; body: string } | undefined; }
      catch { throw setupError('STORE_ERROR'); }
    };
    const row = read(), fresh = row === undefined;
    if (row !== undefined && row.threadId !== null) throw setupError('FOREIGN_MARKER');
    let marker: { version: 1; keyId: string; state: 'initializing' | 'ready' };
    if (fresh) marker = { version: 1, keyId: randomUUID(), state: 'initializing' };
    else {
      try { marker = markerSchema.parse(JSON.parse(row.body)); }
      catch { throw setupError('CORRUPT_MARKER'); }
    }
    const keyPresence = await probeKeyPresence(store.dataDir);
    if (fresh && keyPresence !== 'missing') throw setupError('FRESH');
    setupCategory = classifyStartup(fresh, marker.state, keyPresence);
    const startupCategory = setupCategory;
    let expectedBody = fresh ? JSON.stringify(marker) : row.body;
    const assertReserved = () => { const current = read(); if (current?.body !== expectedBody || (current?.threadId ?? null) !== (row?.threadId ?? null)) throw setupError('RESERVATION_CHANGED'); };
    try {
      if (fresh) store.internal('effectAuthority.reserved', null, () => {
        if (read() !== undefined) throw setupError('RESERVATION_CHANGED');
        store.put(markerKind, markerId, null, marker);
      });
    } catch (error) {
      if (error instanceof EffectSetupError) throw error;
      throw setupError('STORE_ERROR');
    }
    assertReserved();
    if (startupCategory !== 'READY') {
      // A crash can persist the reservation before the first exclusive key
      // file exists. Retrying creation with the same reserved id is safe
      // because initialization uses exclusive create and never overwrites
      // existing or partially initialized custody. When the existence probe is
      // unknown or says a key is present, remain on the reopen/fail-closed path.
      try {
        custody = await make.initializeKey(store.dataDir, { keyId: marker.keyId, ...(startupCategory === 'FRESH' ? {} : { resumeExistingDirectory: true }) });
      } catch (error) {
        throw setupError(effectKeyFailureCategory(error) ?? startupCategory);
      }
    } else {
      if (keyPresence === 'missing') throw setupError('MISSING_KEY');
      try { custody = await make.openKey(store.dataDir, { expectedKeyId: marker.keyId }); }
      catch (error) { throw setupError(effectKeyFailureCategory(error) ?? startupCategory); }
    }
    if (custody.authenticator.keyId !== marker.keyId) throw setupError('KEY_MISMATCH');
    assertReserved();
    if (marker.state === 'initializing') {
      const ready = { ...marker, state: 'ready' as const };
      try { store.internal('effectAuthority.ready', null, () => { assertReserved(); store.put(markerKind, markerId, null, ready); }); }
      catch (error) {
        if (error instanceof EffectSetupError) throw error;
        throw setupError('STORE_ERROR');
      }
      expectedBody = JSON.stringify(ready); assertReserved();
    }
    authenticator = custody.authenticator;
  } catch (error) {
    // History remains available. The enabled ledger rejects all new signing
    // and admission without a provider. Report only the fixed category/code;
    // raw filesystem, store, key or native error bytes never enter stderr.
    emitEffectSetupDiagnostic(error instanceof EffectSetupError ? error.category : setupCategory);
    await closeCustody().catch(() => {});
  }

  let service: Service;
  try { service = make.createService(store, native, { toolEffectFlags, ...(options.captureModelAttemptUsage===true?{captureModelAttemptUsage:true}:{}),approvedBackendId: options.approvedBackendId ?? null, backends: options.backends ?? [], ...(options.verificationExecutor?{verificationExecutor:options.verificationExecutor}:{}), ...(options.verificationQaRuntimeFactory?{verificationQaRuntimeFactory:options.verificationQaRuntimeFactory}:{}),...(options.promptModules===true?{promptModules:true}:{}),...(options.progressiveSchemaCandidate===true?{progressiveSchemaCandidate:true}:{}),...(options.retryDisabled===true?{retryDisabled:true}:{}), ...(authenticator ? { toolEffectAuthenticator: authenticator } : {}) }); }
  catch (error) {
    try { await closeCustody(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Product Service setup and key cleanup failed.'); }
    throw error;
  }
  const dispose = service.dispose.bind(service);
  let serviceDisposeConfirmed = false;
  service.dispose = retryAfterFailure(async () => {
    const failures: unknown[] = [];
    if (!serviceDisposeConfirmed) {
      try { await dispose(); serviceDisposeConfirmed = true; }
      catch (error) { failures.push(error); }
    }
    try { await closeCustody(); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, 'Product Service and protected key cleanup could not be confirmed.');
  });
  return service;
}
