import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serviceTestFixture } from './fixtures/server-test-app.ts';
import { acquireProfileLease } from '../apps/server/profile-lease.ts';
import { registerWorkspaceHost, workspaceHost } from '../apps/server/workspace-host.ts';
import { HarnessError } from '../packages/contracts/index.ts';
import { TerminalHost } from '../packages/workspace/terminal.ts';
import { ProjectTools } from '../packages/workspace/tools.ts';
import type { Service } from '../packages/core/service.ts';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });
function fixture() { const root = mkdtempSync(join(tmpdir(), 'server-lease-')); roots.push(root); return root; }
const runtime = { configure() {}, async models() { return []; }, async history() { return []; }, async followUp() { throw new Error('unused'); }, async compact() { throw new Error('unused'); }, async cancel() {}, async dispose() {}, async start() {} };

it('rejects an empty profile directory before touching the filesystem', () => {
  for (const value of ['', '   ']) expect(() => acquireProfileLease(value)).toThrowError(HarnessError);
});

it('leases a profile exactly once and releases it for a later owner', () => {
  const root = fixture(), directory = join(root, 'profile'), first = acquireProfileLease(directory);
  expect(first.dataDir).toBe(realpathSync(directory));
  expect(() => acquireProfileLease(directory)).toThrowError(expect.objectContaining({code:'PROFILE_IN_USE'}));
  first.close();
  const second = acquireProfileLease(directory);
  second.close();
  acquireProfileLease(directory).close();
});

it('refuses a planted ownership file that is not an ordinary private file', () => {
  const root = fixture(), directory = join(root, 'profile'), marker = join(directory, '.host-lease.sqlite');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'real'), 'planted');
  symlinkSync('real', marker);
  expect(() => acquireProfileLease(directory)).toThrowError(HarnessError);
});

it('registers a workspace host once per service and rejects a second registration', async () => {
  const { service, close } = serviceTestFixture('server-lease-', { runtime, storePath: root => join(root, 'state'), removeRoot: true });
  try {
    const dispose = service.dispose, host = { projects: null!, terminals: null! };
    registerWorkspaceHost(service, host);
    expect(workspaceHost(service)).toBe(host);
    expect(service.dispose).toBe(dispose);
    expect(() => registerWorkspaceHost(service, host)).toThrowError('already registered');
  } finally { await close(); }
});

it('creates a lazy workspace host for an unregistered service', async () => {
  const { service, close } = serviceTestFixture('server-lease-', { runtime, storePath: root => join(root, 'state2'), removeRoot: true });
  try {
    const host = workspaceHost(service);
    expect(host.projects).toBeDefined();
    expect(host.terminals).toBeDefined();
    expect(workspaceHost(service)).toBe(host);
  } finally { await close(); }
});

it('creates a lazy workspace host for a partial route test service without dispose', async () => {
  const { store, close } = serviceTestFixture('server-lease-', { runtime, storePath: root => join(root, 'state-partial'), removeRoot: true, disposeService: false });
  try {
    const partial = { store } as Service;
    const host = workspaceHost(partial);
    expect(host.projects).toBeDefined();
    expect(host.terminals).toBeDefined();
    expect(workspaceHost(partial)).toBe(host);
  } finally { await close(); }
});

it('disposes a lazy workspace host with its owning service exactly once', async () => {
  const { service, close } = serviceTestFixture('server-lease-', { runtime, storePath: root => join(root, 'state3'), removeRoot: true, disposeService: false });
  try {
    const terminals = vi.spyOn(TerminalHost.prototype, 'dispose'), projects = vi.spyOn(ProjectTools.prototype, 'dispose');
    workspaceHost(service);
    await Promise.all([service.dispose(), service.dispose()]);
    await service.dispose();
    expect(terminals).toHaveBeenCalledTimes(1);
    expect(projects).toHaveBeenCalledTimes(1);
  } finally { await close(); }
});

it('shares direct and service fallback workspace host disposal', async () => {
  const { service, close } = serviceTestFixture('server-lease-', { runtime, storePath: root => join(root, 'state5'), removeRoot: true, disposeService: false });
  try {
    const terminals = vi.spyOn(TerminalHost.prototype, 'dispose'), projects = vi.spyOn(ProjectTools.prototype, 'dispose');
    const host = workspaceHost(service);
    await Promise.all([host.terminals.dispose(), service.dispose()]);
    expect(terminals).toHaveBeenCalledTimes(1);
    expect(projects).toHaveBeenCalledTimes(1);
  } finally { await close(); }
});

it('retries fallback workspace host disposal after a rejected close', async () => {
  const { service, close } = serviceTestFixture('server-lease-', { runtime, storePath: root => join(root, 'state4'), removeRoot: true, disposeService: false });
  try {
    const terminals = vi.spyOn(TerminalHost.prototype, 'dispose'), projects = vi.spyOn(ProjectTools.prototype, 'dispose');
    workspaceHost(service);
    terminals.mockRejectedValueOnce(new Error('terminal shutdown failed')).mockResolvedValue(undefined);
    await expect(service.dispose()).rejects.toBeInstanceOf(AggregateError);
    expect(terminals).toHaveBeenCalledTimes(1);
    expect(projects).toHaveBeenCalledTimes(1);
    await service.dispose();
    expect(terminals).toHaveBeenCalledTimes(2);
    expect(projects).toHaveBeenCalledTimes(1);
  } finally { await close(); }
});
