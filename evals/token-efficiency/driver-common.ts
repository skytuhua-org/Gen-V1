import { scryptSync } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { chmod, rename, writeFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { dirname } from 'node:path';
import { sha256Hex as sha256 } from '../../packages/core/hash.ts';

export type Execution = 'SETUP_FAILED' | 'FAILED' | 'CANCELLED' | 'TIMEOUT' | 'ABANDONED' | 'COMPLETED';
export type Row = {
  slotId: string;
  execution: Execution;
  fixtureDigest: string;
  harnessCommit: string;
  evidence?: { captures: { channel: 'artifact' | 'host' | 'filesystem' | 'test'; key: string; value: unknown }[]; assistantText?: string };
  usage?: unknown[];
  usageCoverage?: 'complete' | 'partial' | 'unknown';
  elapsedMs?: number;
  startedAt?: string;
  firstPublicResponseAt?: string | null;
  settledAt?: string | null;
  stopAction?: { requestedAt: string; accepted: boolean; settledWithinMs: number | null } | null;
  error?: string;
};

export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function argumentValue(args: readonly string[], name: string): string | null {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? null : null;
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
  await chmod(path, 0o600);
}

// Account scope custody uses a computationally expensive KDF rather than a fast password-style hash.
export function accountScopeDigest(key: string): string {
  const cred = (JSON.parse(key) as { openai?: { access?: unknown; type?: unknown; key?: unknown } }).openai;
  if (cred?.type === 'api_key' && typeof cred.key === 'string') {
    return scryptSync('api-key:' + cred.key, 'openai-account-scope-v1', 32, { N: 16384, r: 8, p: 1 }).toString('hex');
  }
  const access = cred?.access;
  if (typeof access !== 'string') throw new Error('OAuth credential lacks an access token');
  const payload = JSON.parse(Buffer.from(access.split('.')[1] ?? '', 'base64url').toString('utf8')) as { iss?: unknown; sub?: unknown; aud?: unknown; client_id?: unknown; scope?: unknown };
  if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('OAuth access token lacks a stable account subject');
  const scope = { iss: payload.iss, sub: payload.sub, aud: payload.aud, clientId: payload.client_id, scope: payload.scope };
  return scryptSync(JSON.stringify(scope), 'openai-account-scope-v1', 32, { N: 16384, r: 8, p: 1 }).toString('hex');
}

export function hardwareDigest(): string {
  return sha256(JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version, cpus: cpus().map(cpu => cpu.model).sort(), memory: totalmem() }));
}

export function terraPricingVersion(): string {
  const inputRate = 1, outputRate = 5, cacheReadRate = 0.05, cacheWriteRate = 1.25;
  return 'pi-openai-cost-' + sha256(JSON.stringify({ inputRate, outputRate, cacheReadRate, cacheWriteRate })).slice(0, 16);
}
