import { afterEach, expect, it, vi } from 'vitest';
import { resolve } from 'node:path';
import { launchHost, readHostOptions, type HostFactories } from '../apps/server/host.ts';
import { capabilityEnabled, capabilityFlagEnvName, configureHostCapabilityFlags, readCapabilityFlagOverrides, registeredCapabilityFlags } from '../packages/core/capability-flags.ts';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.unstubAllEnvs(); });
const options = { dataDir: resolve('.harness-capability-unit-unused'), port: 4317, widgetPort: 4318, dev: false };
function fixture() {
  const profile = { dataDir: options.dataDir, close: vi.fn() }, store = { dataDir: options.dataDir, close: vi.fn() };
  const runtime = { dispose: vi.fn(async () => {}) }, service = { recover: vi.fn(async () => {}), dispose: vi.fn(async () => {}) };
  const app = { addHook: vi.fn(), listen: vi.fn(async () => {}), close: vi.fn(async () => {}), server: { address: () => ({ port: 4317 }) } };
  const widgets = { ...app, server: { address: () => ({ port: 4318 }) } };
  const factories = { acquireProfile: vi.fn(() => profile), createStore: vi.fn(() => store), createRuntime: vi.fn(() => runtime), createService: vi.fn(() => service),
    buildServer: vi.fn(async () => app), buildWidgetServer: vi.fn(async () => widgets), loadPlugins: vi.fn(async () => { throw Error('No plugins in this composition fixture'); }) } as unknown as HostFactories;
  return { profile, store, runtime, service, app, widgets, factories };
}

it('reads only finite capability environment keys with the existing exact enablement values', () => {
  const configured = readHostOptions({ HARNESS_FLAG_CONTEXT_LOSS_AWARE_COMPACTION_V1: '1', HARNESS_FLAG_CONTEXT_COMPILER_V1: 'true', HARNESS_FLAG_TOOLS_DEFERRED_V1: 'TRUE', HARNESS_FLAG_CONTEXT_PRECOMPUTE_EXPERIMENT_V1: '0', HARNESS_FLAG_WORKSPACE_SECRET_SCAN_V1: '1', HARNESS_FLAG_UNKNOWN: 'true' });
  expect(configured.capabilityFlags).toEqual({ 'context.lossAwareCompactionV1': true, 'context.compilerV1': true, 'tools.deferredV1': false, 'context.precomputeExperimentV1': false, 'workspace.secretScanV1': true });
  expect(Object.isFrozen(configured.capabilityFlags)).toBe(true);
  expect(Object.values(registeredCapabilityFlags()).every(value => value === false)).toBe(true);
});

it('requires explicit environment input and never turns ambient environment into shared module state', () => {
  vi.stubEnv('HARNESS_FLAG_CONTEXT_LOSS_AWARE_COMPACTION_V1', 'true');
  expect(readCapabilityFlagOverrides({})).toEqual({});
  expect(readHostOptions({}).capabilityFlags).toBeUndefined();
  expect(capabilityEnabled('context.lossAwareCompactionV1')).toBe(false);
});

it('applies trusted host capabilities before runtime and Service construction and leaves omitted flags disabled', async () => {
  const f = fixture(), seen: Record<string, boolean>[] = [];
  vi.mocked(f.factories.createRuntime).mockImplementationOnce(() => { seen.push(registeredCapabilityFlags()); return f.runtime as never; });
  vi.mocked(f.factories.createService).mockImplementationOnce(() => { seen.push(registeredCapabilityFlags()); return f.service as never; });
  const host = await launchHost({ ...options, capabilityFlags: { 'context.lossAwareCompactionV1': true, 'context.compilerV1': true } }, f.factories); cleanup.push(() => host.close());
  expect(seen).toHaveLength(2);
  for (const flags of seen) {
    expect(flags['context.lossAwareCompactionV1']).toBe(true); expect(flags['context.compilerV1']).toBe(true);
    expect(Object.entries(flags).filter(([key, value]) => value && !['context.lossAwareCompactionV1', 'context.compilerV1'].includes(key))).toEqual([]);
  }
  await host.close(); expect(Object.values(registeredCapabilityFlags()).every(value => value === false)).toBe(true);
});

it('still releases profile and capability custody when subsystem close fails', async () => {
  const f = fixture();
  f.app.close.mockRejectedValueOnce(Error('app close rejected'));
  f.service.dispose.mockRejectedValueOnce(Error('service dispose rejected'));
  const host = await launchHost({ ...options, capabilityFlags: { 'context.lossAwareCompactionV1': true } }, f.factories);
  const failure = await host.close().then(() => null, (cause: unknown) => cause);
  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors.map(error => error instanceof Error ? error.message : String(error))).toEqual(expect.arrayContaining(['app close rejected', 'service dispose rejected']));
  expect(f.profile.close).toHaveBeenCalledOnce();
  expect(capabilityEnabled('context.lossAwareCompactionV1')).toBe(false);
});

it('still releases profile and capability custody when store close fails', async () => {
  const f = fixture();
  f.store.close.mockImplementation(() => { throw Error('store close rejected'); });
  const host = await launchHost({ ...options, capabilityFlags: { 'context.lossAwareCompactionV1': true } }, f.factories);
  const failure = await host.close().then(() => null, (cause: unknown) => cause);
  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors.map(error => error instanceof Error ? error.message : String(error))).toContain('store close rejected');
  expect(f.profile.close).toHaveBeenCalledOnce();
  expect(capabilityEnabled('context.lossAwareCompactionV1')).toBe(false);
});

it('releases capability custody even when profile close fails', async () => {
  const f = fixture();
  f.profile.close.mockImplementation(() => { throw Error('profile close rejected'); });
  const host = await launchHost({ ...options, capabilityFlags: { 'context.lossAwareCompactionV1': true } }, f.factories);
  const failure = await host.close().then(() => null, (cause: unknown) => cause);
  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors.map(error => error instanceof Error ? error.message : String(error))).toContain('profile close rejected');
  expect(capabilityEnabled('context.lossAwareCompactionV1')).toBe(false);
});

it('registers workspace.manualEditV1 disabled by default and enables it via trusted overrides', () => {
  expect(registeredCapabilityFlags()['workspace.manualEditV1']).toBe(false);
  expect(capabilityEnabled('workspace.manualEditV1')).toBe(false);
  const flags = readCapabilityFlagOverrides({ HARNESS_FLAG_WORKSPACE_MANUAL_EDIT_V1: 'true' });
  expect(flags['workspace.manualEditV1']).toBe(true);
});

it('rejects unknown host capability overrides atomically before creating runtime or Store', async () => {
  cleanup.push(configureHostCapabilityFlags({ 'context.lossAwareCompactionV1': true }));
  const f = fixture();
  await expect(launchHost({ ...options, capabilityFlags: { 'context.lossAwareCompactionV1': false, 'unknown.capability': true } as never }, f.factories)).rejects.toMatchObject({ code: 'UNKNOWN_CAPABILITY_FLAG' });
  expect(capabilityEnabled('context.lossAwareCompactionV1')).toBe(true);
  expect(f.factories.createStore).not.toHaveBeenCalled(); expect(f.factories.createRuntime).not.toHaveBeenCalled();
});

it('rejects nonboolean host overrides before changing the current configuration', () => {
  const before = registeredCapabilityFlags();
  expect(() => configureHostCapabilityFlags({ 'context.lossAwareCompactionV1': 'true' } as never)).toThrowError('Capability flag must be boolean');
  expect(registeredCapabilityFlags()).toEqual(before);
});

it('keeps workspace.publishV1 registered and off by default, enabled only by an explicit host override', () => {
  expect(registeredCapabilityFlags()).toHaveProperty('workspace.publishV1', false);
  expect(capabilityEnabled('workspace.publishV1')).toBe(false);
  expect(capabilityFlagEnvName('workspace.publishV1')).toBe('HARNESS_FLAG_WORKSPACE_PUBLISH_V1');
  expect(readCapabilityFlagOverrides({ HARNESS_FLAG_WORKSPACE_PUBLISH_V1: 'true' })).toEqual({ 'workspace.publishV1': true });
  expect(readCapabilityFlagOverrides({ HARNESS_FLAG_WORKSPACE_PUBLISH_V1: '1' })).toEqual({ 'workspace.publishV1': true });
  expect(readCapabilityFlagOverrides({ HARNESS_FLAG_WORKSPACE_PUBLISH_V1: '0' })).toEqual({ 'workspace.publishV1': false });
  cleanup.push(configureHostCapabilityFlags({ 'workspace.publishV1': true }));
  expect(capabilityEnabled('workspace.publishV1')).toBe(true);
});

it('prevents a competing host from changing live flags and retains an identical shared configuration until both owners close', () => {
  const first = configureHostCapabilityFlags({ 'context.lossAwareCompactionV1': true }); cleanup.push(first);
  expect(() => configureHostCapabilityFlags({})).toThrowError('Another host owns a different capability configuration');
  const second = configureHostCapabilityFlags({ 'context.lossAwareCompactionV1': true }); cleanup.push(second);
  first(); first(); expect(capabilityEnabled('context.lossAwareCompactionV1')).toBe(true);
  second(); expect(Object.values(registeredCapabilityFlags()).every(value => value === false)).toBe(true);
});

it('registers the data.databaseBrowserV1 flag disabled by default behind the finite env channel', () => {
  expect(capabilityFlagEnvName('data.databaseBrowserV1')).toBe('HARNESS_FLAG_DATA_DATABASE_BROWSER_V1');
  expect(capabilityEnabled('data.databaseBrowserV1')).toBe(false);
  expect(readCapabilityFlagOverrides({ HARNESS_FLAG_DATA_DATABASE_BROWSER_V1: 'true' })).toEqual({ 'data.databaseBrowserV1': true });
});
