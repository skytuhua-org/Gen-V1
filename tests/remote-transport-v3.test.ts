import { expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, Socket } from 'node:net';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Service } from '../packages/core/service.ts';
import type { StartRun, Thread } from '../packages/contracts/index.ts';
import { testEffectAuthenticator } from './fixtures/effect-authenticator.ts';
import { recordingRuntime } from './fixtures/synthetic-runtime.ts';
import { createM17RemoteFixture, registerM17RemoteCleanup } from './fixtures/m17-remote.ts';
import { ReadSyncHost } from '../packages/core/read-sync.ts';
import { buildRemoteReadSyncServer } from '../apps/server/device-pairing.ts';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';
import { syncPageV1Schema } from '../packages/contracts/paired-device.ts';

/** M17 owned-test transport proof (manager-approved scope): a disposable
 * loopback-only TLS endpoint with ephemeral CA/server certificates exercises
 * the real buildRemoteReadSyncServer lifecycle — TLS identity enforcement,
 * unauthenticated rejection, pairing claim, authenticated bounded read,
 * resnapshot, input-gate denial, revocation and teardown. Private keys are
 * written only to a tmpdir removed in afterEach — never committed. This
 * proves owned-test transport only; deployment and remote-input holds stand. */

const cleanup: (() => Promise<void> | void)[] = [];
registerM17RemoteCleanup(cleanup, false);

const ISO = new Date(1_700_000_000_000).toISOString();
const openssl = (...args: string[]) => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'] });

function makeCertificateAuthority(dir: string, name: string) {
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '1',
    '-subj', `/CN=${name}`, '-keyout', join(dir, `${name}.key`), '-out', join(dir, `${name}.crt`));
}
function makeServerCertificate(dir: string, caName: string) {
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-sha256',
    '-subj', '/CN=localhost', '-keyout', join(dir, 'server.key'), '-out', join(dir, 'server.csr'));
  writeFileSync(join(dir, 'server.ext'), 'subjectAltName=IP:127.0.0.1,DNS:localhost\n');
  openssl('x509', '-req', '-in', join(dir, 'server.csr'),
    '-CA', join(dir, `${caName}.crt`), '-CAkey', join(dir, `${caName}.key`), '-CAcreateserial',
    '-days', '1', '-extfile', join(dir, 'server.ext'), '-out', join(dir, 'server.crt'));
}

function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

interface RemoteReply { status: number; authorized: boolean; body: string }
function remote(port: number, caPath: string, path: string, options: { method?: string; token?: string; body?: unknown; ca?: string } = {}): Promise<RemoteReply> {
  const opts: RequestOptions = {
    host: '127.0.0.1', port, path, method: options.method ?? 'GET',
    ca: readFileSync(options.ca ?? caPath, 'utf8'), rejectUnauthorized: true,
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
  };
  return new Promise((resolve, reject) => {
    const req = httpsRequest(opts, res => {
      const authorized = (res.socket as { authorized?: boolean } | null)?.authorized === true;
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, authorized, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.once('error', reject);
    if (options.body !== undefined) req.write(JSON.stringify(options.body));
    req.end();
  });
}

function fixture(options: { submitInputAvailable?: () => boolean } = {}) {
  return createM17RemoteFixture({ cleanup, prefix: 'm17-transport-', seedThreads: true, submitInputAvailable: options.submitInputAvailable });
}

it('rejects oversized TLS identity material before opening a remote listener', async () => {
  const { pairing, sync } = fixture();
  const certs = mkdtempSync(join(tmpdir(), 'm17-oversized-certs-'));
  cleanup.push(() => rmSync(certs, { recursive: true, force: true }));
  writeFileSync(join(certs, 'server.crt'), Buffer.alloc(64 * 1024 + 1));
  writeFileSync(join(certs, 'server.key'), 'key');
  const port = await freeLoopbackPort();
  await expect(buildRemoteReadSyncServer(pairing, sync, { host: '127.0.0.1', port, tls: { certPath: join(certs, 'server.crt'), keyPath: join(certs, 'server.key') }, clientAuth: true })).rejects.toMatchObject({ code: 'REMOTE_TRANSPORT_DISABLED' });
});

it('M17-S01 owned-test TLS transport: identity enforcement, auth gate, bounded read, revocation and teardown', async () => {
  const { store, pairing, sync } = fixture();
  const certs = mkdtempSync(join(tmpdir(), 'm17-certs-'));
  cleanup.push(() => rmSync(certs, { recursive: true, force: true }));
  makeCertificateAuthority(certs, 'm17-test-ca');
  makeCertificateAuthority(certs, 'm17-wrong-ca');
  makeServerCertificate(certs, 'm17-test-ca');

  const port = await freeLoopbackPort();
  const config = { host: '127.0.0.1', port, tls: { certPath: join(certs, 'server.crt'), keyPath: join(certs, 'server.key') }, clientAuth: true as const };
  const app = await buildRemoteReadSyncServer(pairing, sync, config);
  await app.listen({ host: config.host, port });
  cleanup.push(() => app.close());
  const caPath = join(certs, 'm17-test-ca.crt');

  // 1. TLS identity: a client trusting a different CA never reaches HTTP.
  await expect(remote(port, caPath, '/remote/sync/snapshot', { ca: join(certs, 'm17-wrong-ca.crt') })).rejects.toThrow();

  // 2. No insecure fallback: raw HTTP bytes on the TLS port get no HTTP reply.
  const plain = await new Promise<string>(resolve => {
    const s = new Socket();
    let data = '';
    s.setTimeout(3000);
    s.connect(port, '127.0.0.1', () => s.write('GET /remote/sync/snapshot HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n'));
    s.on('data', chunk => { data += chunk.toString('utf8'); });
    s.on('timeout', () => { s.destroy(); resolve(data); });
    s.on('error', () => resolve(data));
    s.on('close', () => resolve(data));
  });
  expect(plain).not.toContain('HTTP/');

  // 3. Bearer credential required before any route work.
  expect((await remote(port, caPath, '/remote/sync/snapshot')).status).toBe(401);
  expect((await remote(port, caPath, '/remote/sync/snapshot', { token: 'not-hex' })).status).toBe(401);
  expect((await remote(port, caPath, '/remote/sync/snapshot', { token: '0'.repeat(64) })).status).toBe(401);

  // 4. The only unauthenticated remote route is the pairing claim.
  const issued = pairing.issueChallenge('transport-test');
  const claim = await remote(port, caPath, '/remote/pair/claim', {
    method: 'POST',
    body: { challenge: issued.challenge, deviceIdentity: { deviceId: 'test-device', label: 'Test Phone', fingerprint: 'fp:test' }, scopes: ['VIEW_TASKS'], projects: ['p1'] },
  });
  expect(claim.status).toBe(200);
  const claimed = JSON.parse(claim.body) as { state: string; deviceIdentity: { deviceId: string } | null };
  expect(claimed.state).toBe('PENDING_APPROVAL');
  expect(claimed.deviceIdentity?.deviceId).toBe('test-device');

  // 5. Host-side authenticated approval produces the bearer credential.
  const { grant, deviceToken } = pairing.confirmChallenge(issued.pairingId, { scopes: ['VIEW_TASKS'], projects: ['p1'] }, 'session-transport-test');
  expect(grant.deviceId).toBe('test-device');

  // 6. Authenticated bounded read: TLS verified, public projection only.
  const snapshot = await remote(port, caPath, '/remote/sync/snapshot', { token: deviceToken });
  expect(snapshot.status).toBe(200);
  expect(snapshot.authorized).toBe(true);
  const page = syncPageV1Schema.parse(JSON.parse(snapshot.body));
  expect(page.authority).toBe('personal');
  expect(page.deltas.map(d => d.threadId)).toEqual(['t1', 't2']);
  expect(page.deltas.every(d => d.kind === 'task' && d.task !== null)).toBe(true);
  expect(page.deltas.length).toBeLessThanOrEqual(1000);
  expect(page.nextCursor).not.toBeNull();
  expect(page.complete).toBe(true);

  // 7. Reconnect/resnapshot is idempotent; completed cursor replays the same cut.
  const again = await remote(port, caPath, '/remote/sync/snapshot', { token: deviceToken });
  expect(again.status).toBe(200);
  const replay = await remote(port, caPath, `/remote/sync/page?cursor=${encodeURIComponent(page.nextCursor!)}`, { token: deviceToken });
  expect(replay.status).toBe(200);
  const remainder = syncPageV1Schema.parse(JSON.parse(replay.body));
  expect(remainder.complete).toBe(true);
  expect(remainder.deltas).toEqual([]);
  const advanced = await remote(port, caPath, `/remote/sync/page?cursor=${encodeURIComponent(page.nextCursor!)}&advance=1`, { token: deviceToken });
  expect(advanced.status).toBe(200);

  // 8. Remote input and operation approval stay denied over a live transport.
  const submit = await remote(port, caPath, '/remote/input/submit', { method: 'POST', token: deviceToken, body: { text: 'do not run' } });
  expect(submit.status).toBe(403);
  expect(submit.body).toContain('REMOTE_INPUT_DISABLED');
  const approve = await remote(port, caPath, '/remote/operations/approve', { method: 'POST', token: deviceToken, body: { operationId: 'op-1' } });
  expect(approve.status).toBe(403);
  expect(approve.body).toContain('REMOTE_INPUT_DISABLED');

  // 9. Revocation kills the credential immediately.
  pairing.revokeGrant(grant.grantId);
  const revoked = await remote(port, caPath, '/remote/sync/snapshot', { token: deviceToken });
  expect(revoked.status).toBe(403);
  expect(revoked.body).toContain('DEVICE_GRANT_REVOKED');

  // 10. Teardown: the listener closes; nothing else was bound.
  await app.close();
  await expect(new Promise<void>((resolve, reject) => {
    const s = new Socket();
    s.setTimeout(2000);
    s.once('error', () => resolve());
    s.once('timeout', () => { s.destroy(); resolve(); });
    s.connect(port, '127.0.0.1', () => { s.destroy(); reject(new Error('listener still open')); });
  })).resolves.toBeUndefined();
  void store;
});



it('M17-S08/T02/T04 owned-test TLS remote input: durable idempotent admission and exact M02 operation approval', async () => {
  let service!: Service;
  const { store, pairing } = fixture({ submitInputAvailable: () => service?.remoteDurableInputAvailable() === true && service.remoteExactOperationApprovalAvailable() });
  const now = { value: 1_700_000_000_000 };
  const queuedDispatch: Record<string, unknown>[] = [];
  let providerNetworkCalls = 0;
  const runtimeEntry = (input: StartRun, calls: StartRun[]) => {
    const queued = store.get<Record<string, unknown>>('outbox', input.inputId);
    expect(queued).toMatchObject({ id: input.inputId, threadId: input.threadId, status: 'processing' });
    expect(queued?.runId).toBe(input.runId);
    queuedDispatch.push({ inputId: input.inputId, status: queued?.status, runId: queued?.runId, persistedBeforeRuntimeEntry: true });
    providerNetworkCalls += 1;
    calls.push(input);
  };
  const { runtime, starts } = recordingRuntime({ modelName: 'Test Model' });
  runtime.start = async input => runtimeEntry(input, starts);
  runtime.followUp = async input => runtimeEntry(input, []);
  service = new Service(store, runtime, {
    toolEffectFlags: { 'audit.effectsV1': true, 'security.authorityV1': true },
    toolEffectAuthenticator: testEffectAuthenticator(),
    hostOperationExecutors: { 'integration.noop': async () => ({ ok: true }) },
  });
  cleanup.push(async () => { await service.dispose().catch(() => {}); });
  const remoteCommands = {
    command: (command: import('../packages/contracts/index.ts').HostCommand) => service.command(command),
    durableInputAvailable: () => service.remoteDurableInputAvailable(),
    exactOperationApprovalAvailable: () => service.remoteExactOperationApprovalAvailable(),
  };
  const sync = new ReadSyncHost(store, { now: () => now.value }, remoteCommands);
  const created = await service.command({ id: '33333333-4444-4555-8666-777777777777', type: 'thread.create', payload: { title: 'remote input integration', projectId: 'p1' } });
  const thread = created.result as Thread;
  __setCapabilityFlagForTests('remote.submitInputV1', true);

  const certs = mkdtempSync(join(tmpdir(), 'm17-input-certs-'));
  cleanup.push(() => rmSync(certs, { recursive: true, force: true }));
  makeCertificateAuthority(certs, 'm17-input-ca');
  makeServerCertificate(certs, 'm17-input-ca');
  const port = await freeLoopbackPort();
  const app = await buildRemoteReadSyncServer(pairing, sync, { host: '127.0.0.1', port, tls: { certPath: join(certs, 'server.crt'), keyPath: join(certs, 'server.key') }, clientAuth: true });
  await app.listen({ host: '127.0.0.1', port });
  cleanup.push(() => app.close());
  const caPath = join(certs, 'm17-input-ca.crt');

  const identity = { deviceId: 'input-device', label: 'Input Phone', fingerprint: 'fp:input' };
  const access = { scopes: ['VIEW_TASKS' as const, 'SUBMIT_INPUT' as const], projects: ['p1'] };
  const issued = pairing.issueChallenge('transport-input-test');
  pairing.claimChallenge(issued.challenge, identity, access, 'remote:fixture');
  const { deviceToken } = pairing.confirmChallenge(issued.pairingId, access, 'session-transport-input-test');

  const inputId = '11111111-2222-4333-8444-777777777777';
  const payload = { inputId, threadId: thread.id, content: 'continue from the paired device', modelId: 'test/model', sendMode: 'NOW' };
  const first = await remote(port, caPath, '/remote/input/submit', { method: 'POST', token: deviceToken, body: payload });
  expect(first.status).toBe(200);
  const firstReceipt = JSON.parse(first.body) as { commandId: string; eventSeq: number; result: { inputId: string } };
  expect(firstReceipt.commandId).toBe(inputId);
  expect(firstReceipt.result.inputId).toBe(inputId);

  // Offline/transport retry with the same immutable inputId replays the stored
  // host receipt. It never writes or dispatches a second input.
  const retry = await remote(port, caPath, '/remote/input/submit', { method: 'POST', token: deviceToken, body: payload });
  expect(retry.status).toBe(200);
  const retryReceipt = JSON.parse(retry.body) as { commandId: string; eventSeq: number };
  expect(retryReceipt).toMatchObject({ commandId: firstReceipt.commandId, eventSeq: firstReceipt.eventSeq });
  expect(store.all<Record<string, unknown>>('outbox', thread.id).filter(input => input.id === inputId)).toHaveLength(1);
  await vi.waitFor(() => expect(starts).toHaveLength(1), { timeout: 5000, interval: 10 });
  expect(starts[0]).toMatchObject({ inputId, threadId: thread.id, modelId: payload.modelId });
  expect(starts[0]!.prompt).toContain(payload.content);
  expect(providerNetworkCalls).toBe(1);
  expect(queuedDispatch[0]).toMatchObject({ inputId, status: 'processing', runId: starts[0]!.runId, persistedBeforeRuntimeEntry: true });

  const active = store.get<Thread>('thread', thread.id)!;
  store.internal('fixture.remote-operation', thread.id, () => store.put('operation', 'op-remote-1', thread.id, {
    id: 'op-remote-1', threadId: thread.id, revision: 2, kind: 'integration.noop', description: 'Exact remote no-op', args: { marker: 'remote' }, resourceIds: [], preconditions: { exact: 'op-remote-1@2' }, status: 'prepared', approved: false, createdAt: ISO,
  }));
  void active;

  const wrongRevision = await remote(port, caPath, '/remote/operations/approve', { method: 'POST', token: deviceToken, body: { inputId: '11111111-2222-4333-8444-888888888888', threadId: thread.id, operationId: 'op-remote-1', revision: 1 } });
  expect(wrongRevision.status).not.toBe(200);
  expect(store.get<{ approved: boolean }>('operation', 'op-remote-1')?.approved).toBe(false);

  const approvalInputId = '11111111-2222-4333-8444-999999999999';
  const approved = await remote(port, caPath, '/remote/operations/approve', { method: 'POST', token: deviceToken, body: { inputId: approvalInputId, threadId: thread.id, operationId: 'op-remote-1', revision: 2 } });
  expect(approved.status).toBe(200);
  const approvedResult = (JSON.parse(approved.body) as { result: { id: string; revision: number; approved: boolean } }).result;
  expect(approvedResult).toMatchObject({ id: 'op-remote-1', revision: 2, approved: true });

  await vi.waitFor(() => expect(store.get<{ status: string }>('operation', 'op-remote-1')?.status).toBe('succeeded'), { timeout: 5000, interval: 10 });
  const approvals = store.all<Record<string, unknown>>('approval', thread.id).filter(item => item.operationId === 'op-remote-1');
  expect(approvals).toHaveLength(1);
  expect(approvals[0]).toMatchObject({ operationId: 'op-remote-1', remainingUses: 0, issuer: 'authenticated_user' });
  expect(approvals[0].hostAuthenticator).toBeTruthy();

  const foreign = await remote(port, caPath, '/remote/input/submit', { method: 'POST', token: deviceToken, body: { inputId: '11111111-2222-4333-8444-aaaaaaaaaaaa', threadId: 't3', content: 'outside project', modelId: 'test/model' } });
  expect(foreign.status).toBe(403);
  expect(foreign.body).toContain('CAPABILITY_DENIED');
});

it('keeps rejected admission, pairing, and each granted device independent and expires their budgets', async () => {
  const { pairing, sync } = fixture();
  const certs = mkdtempSync(join(tmpdir(), 'm17-rate-limit-certs-'));
  cleanup.push(() => rmSync(certs, { recursive: true, force: true }));
  makeCertificateAuthority(certs, 'm17-rate-limit-ca');
  makeServerCertificate(certs, 'm17-rate-limit-ca');
  const identity = { deviceId: 'test-device', label: 'Test Phone', fingerprint: 'fp:test' };
  const access = { scopes: ['VIEW_TASKS' as const], projects: ['p1'] };
  const issue = () => pairing.issueChallenge('transport-test');
  const approve = (deviceId: string) => {
    const issued = issue();
    pairing.claimChallenge(issued.challenge, { ...identity, deviceId }, access, 'remote:fixture');
    return pairing.confirmChallenge(issued.pairingId, access, 'session-transport-test');
  };
  const first = approve('first'), second = approve('second');
  const pending = issue();
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
  try {
    const app = await buildRemoteReadSyncServer(pairing, sync, {
      host: '127.0.0.1', port: 9443, tls: { certPath: join(certs, 'server.crt'), keyPath: join(certs, 'server.key') }, clientAuth: true,
    });
    cleanup.push(() => app.close());
    const authenticated = vi.spyOn(pairing, 'authenticateDevice');
    const snapshots = vi.spyOn(sync, 'snapshot');
    const claim = vi.spyOn(pairing, 'claimChallenge');
    const direct = '192.0.2.10';
    const snapshot = (authorization?: string, remoteAddress = direct, forwarded = '192.0.2.20') =>
      app.inject({ url: '/remote/sync/snapshot', remoteAddress, headers: { ...(authorization ? { authorization } : {}), 'x-forwarded-for': forwarded } });
    const pair = (payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/remote/pair/claim', remoteAddress: direct, payload });
    const expectLimited = (response: Awaited<ReturnType<typeof snapshot>>) => {
      expect(response.statusCode).toBe(429);
      expect(response.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
      expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(response.headers['retry-after'])).toBeLessThanOrEqual(60);
      expect(response.headers['cache-control']).toBe('no-store');
    };

    for (let count = 0; count < 30; count++)
      expect((await snapshot(count % 2 ? 'Bearer malformed' : undefined)).statusCode).toBe(401);
    expectLimited(await snapshot(undefined, direct, '192.0.2.21'));
    expect((await snapshot(undefined, '192.0.2.11')).statusCode).toBe(401);
    expect(authenticated).not.toHaveBeenCalled();

    for (let count = 0; count < 30; count++)
      expect((await pair({})).statusCode).toBe(400);
    expectLimited(await pair({ challenge: pending.challenge, deviceIdentity: identity, ...access }));
    expect(claim).not.toHaveBeenCalled();

    for (let count = 0; count < 120; count++)
      expect((await snapshot(`Bearer ${first.deviceToken}`)).statusCode).toBe(200);
    expectLimited(await snapshot(`Bearer ${first.deviceToken}`));
    expect(snapshots).toHaveBeenCalledTimes(120);
    expect((await snapshot(`Bearer ${second.deviceToken}`)).statusCode).toBe(200);
    expect(snapshots).toHaveBeenCalledTimes(121);

    vi.advanceTimersByTime(60_001);
    expect((await snapshot()).statusCode).toBe(401);
    expect((await pair({ challenge: pending.challenge, deviceIdentity: identity, ...access })).statusCode).toBe(200);
    expect(claim).toHaveBeenCalledTimes(1);
    expect((await snapshot(`Bearer ${first.deviceToken}`)).statusCode).toBe(200);

    pairing.revokeGrant(first.grant.grantId);
    for (let count = 1; count < 300; count++)
      expect((await snapshot(`Bearer ${first.deviceToken}`)).statusCode).toBe(403);
    const lookupsBeforeLimit = authenticated.mock.calls.length;
    expectLimited(await snapshot(`Bearer ${first.deviceToken}`));
    expect(authenticated).toHaveBeenCalledTimes(lookupsBeforeLimit);
    vi.advanceTimersByTime(60_001);
    expect((await snapshot(`Bearer ${first.deviceToken}`)).statusCode).toBe(403);
    expect((await snapshot(`Bearer ${second.deviceToken}`)).statusCode).toBe(200);

    // Stricter failed-lookup budget (30/min per IP) throttles unknown-token brute force
    // without blocking independent IPs or exhausting the 300/min shared-NAT lookup ceiling.
    const attackerIp = '192.0.2.30';
    const otherIp = '192.0.2.31';
    for (let count = 0; count < 30; count++) {
      const bogus = count.toString(16).padStart(64, '0');
      expect((await snapshot(`Bearer ${bogus}`, attackerIp)).statusCode).toBe(401);
    }
    const authCallsBeforeFailedLimit = authenticated.mock.calls.length;
    expectLimited(await snapshot(`Bearer ${'f'.repeat(64)}`, attackerIp));
    expect(authenticated).toHaveBeenCalledTimes(authCallsBeforeFailedLimit);
    expect((await snapshot(`Bearer ${second.deviceToken}`, otherIp)).statusCode).toBe(200);
    vi.advanceTimersByTime(60_001);
    expect((await snapshot(`Bearer ${second.deviceToken}`, attackerIp)).statusCode).toBe(200);
  } finally {
    vi.useRealTimers();
  }
});
