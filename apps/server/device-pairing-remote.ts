import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyRateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import { HarnessError } from '../../packages/contracts/index.ts';
import { readBoundFile } from '../../packages/core/file-access.ts';
import { RequestRateLimit } from './request-rate-limit.ts';
import {
  REMOTE_TRANSPORT_DISABLED,
  deviceIdentityV1Schema,
  deviceScopeSchema,
  remoteTransportConfigV1Schema,
  type DeviceGrantV1,
} from '../../packages/contracts/paired-device.ts';
import type { ReadSyncHost } from '../../packages/core/read-sync.ts';
import type { DevicePairingHost } from './device-pairing.ts';

const TLS_IDENTITY_MAX_BYTES = 64 * 1024;

/** S01/D07: the remote transport exists only when an explicit authenticated
 * TLS configuration is supplied. Missing or malformed configuration is a
 * typed DISABLED decision — never a fallback listener. */
export function remoteTransportDecision(config: unknown): { state: 'ENABLED' | 'DISABLED'; reason: string | null } {
  const parsed = remoteTransportConfigV1Schema.safeParse(config);
  if (!parsed.success) return { state: 'DISABLED', reason: REMOTE_TRANSPORT_DISABLED };
  return { state: 'ENABLED', reason: null };
}

/** Builds — but does not listen — the device-facing remote surface. Requires
 * the configured TLS identity and client authentication; the certificate and
 * key are read from the supplied deployment paths and no other origin is
 * trusted. Submission/approval routes fail closed unless the explicitly granted
 * durable-input/M02 authority adapter is present (S08). */
export async function buildRemoteReadSyncServer(pairing: DevicePairingHost, sync: ReadSyncHost, config: unknown): Promise<FastifyInstance> {
  const decision = remoteTransportDecision(config);
  if (decision.state !== 'ENABLED') throw new HarnessError(REMOTE_TRANSPORT_DISABLED, 'A remote listener requires the configured TLS identity and client authentication; it is not available.');
  const parsed = remoteTransportConfigV1Schema.parse(config);
  let cert: Buffer, key: Buffer;
  try {
    [cert, key] = await Promise.all([readBoundFile(parsed.tls.certPath, TLS_IDENTITY_MAX_BYTES), readBoundFile(parsed.tls.keyPath, TLS_IDENTITY_MAX_BYTES)]);
  } catch {
    throw new HarnessError(REMOTE_TRANSPORT_DISABLED, 'The configured TLS certificate or key is unreadable; remote access stays disabled.');
  }
  const app = Fastify({ https: { cert, key }, logger: false, bodyLimit: 64 * 1024 });
  // Typed denials only: a HarnessError surfaces its code without any internal
  // detail; everything else collapses to a generic failure.
  app.setErrorHandler((error, _request, reply) => {
    const known = error instanceof HarnessError, malformed = error instanceof z.ZodError;
    const rateLimited = (error as { statusCode?: unknown }).statusCode === 429;
    const code = rateLimited ? 'RATE_LIMITED' : known ? error.code : malformed ? 'INVALID_INPUT' : 'HOST_ERROR';
    const status = rateLimited ? 429 : code === 'NOT_FOUND' ? 404
      : code === 'REMOTE_INPUT_DISABLED' || code === 'CAPABILITY_DENIED' || code === 'DEVICE_GRANT_REVOKED' ? 403
      : known || malformed ? 400 : 500;
    reply.code(status).send({ error: { code, message: rateLimited ? 'Too many remote requests. Wait before retrying.' : known || malformed ? error.message : 'The remote host could not complete this request' } });
  });
  // Precise pairing, credential and grant budgets below remain authoritative; this is a coarse per-socket ceiling.
  await app.register(fastifyRateLimit, { max: 5000, timeWindow: '1 minute' });
  const rateWindowMs = 60_000;
  const pairingRate = new RequestRateLimit(rateWindowMs);
  const missingCredentialRate = new RequestRateLimit(rateWindowMs);
  const failedLookupRate = new RequestRateLimit(rateWindowMs);
  const lookupRate = new RequestRateLimit(rateWindowMs);
  const grantRate = new RequestRateLimit(rateWindowMs);
  const limited = (reply: FastifyReply) => reply.header('Retry-After', Math.ceil(rateWindowMs / 1000)).code(429)
    .send({ error: { code: 'RATE_LIMITED', message: 'Too many remote requests. Wait before retrying.' } });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (request.url === '/remote/pair/claim') {
      if (!pairingRate.consume(request.ip, 30)) return limited(reply);
      return;
    }
    const token = /^Bearer ([a-f0-9]{64})$/.exec(String(request.headers.authorization ?? ''))?.[1];
    if (!token) {
      if (!missingCredentialRate.consume(request.ip, 30)) return limited(reply);
      return reply.code(401).send({ error: { code: 'AUTH_REQUIRED', message: 'A device credential is required.' } });
    }
    // Bound credential lookups before reading the Store. Failed unknown-token
    // lookups have a stricter budget than shared-NAT active device traffic.
    if (failedLookupRate.isLimited(request.ip, 30)) return limited(reply);
    if (!lookupRate.consume(request.ip, 300)) return limited(reply);
    let grant: DeviceGrantV1;
    try { grant = pairing.authenticateDevice(token); }
    catch (error) {
      const code = error instanceof HarnessError ? error.code : 'CAPABILITY_DENIED';
      if (code !== 'DEVICE_GRANT_REVOKED' && !failedLookupRate.consume(request.ip, 30)) return limited(reply);
      return reply.code(code === 'DEVICE_GRANT_REVOKED' ? 403 : 401).send({ error: { code, message: error instanceof Error ? error.message : 'The device credential was rejected.' } });
    }
    if (!grantRate.consume(grant.grantId, 120)) return limited(reply);
    (request as FastifyRequest & { deviceGrant?: DeviceGrantV1 }).deviceGrant = grant;
  });
  const grantOf = (request: FastifyRequest) => (request as FastifyRequest & { deviceGrant?: DeviceGrantV1 }).deviceGrant!;
  const claimSchema = z.strictObject({
    challenge: z.string().min(1).max(200),
    deviceIdentity: deviceIdentityV1Schema,
    scopes: z.array(deviceScopeSchema),
    projects: z.array(z.string().min(1)),
  });
  app.post('/remote/pair/claim', { bodyLimit: 8192 }, async request => {
    const body = claimSchema.parse(request.body ?? {});
    return pairing.claimChallenge(body.challenge, body.deviceIdentity, { scopes: body.scopes, projects: body.projects }, `remote:${request.ip}`);
  });
  app.get('/remote/sync/snapshot', async request => sync.snapshot(grantOf(request)));
  app.get<{ Querystring: { cursor?: string; advance?: string } }>('/remote/sync/page', async request => {
    const cursor = String(request.query.cursor ?? '');
    const advance = request.query.advance === '1';
    return advance ? sync.advance(grantOf(request), cursor) : sync.page(grantOf(request), cursor);
  });
  app.post('/remote/input/submit', { bodyLimit: 66 * 1024 }, async request =>
    sync.submitInput(grantOf(request), request.body ?? {}));
  app.post('/remote/operations/approve', { bodyLimit: 2048 }, async request =>
    sync.approveOperation(grantOf(request), request.body ?? {}));
  return app;
}
