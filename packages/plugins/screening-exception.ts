import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HarnessError } from '../contracts/index.ts';
import { sha256HexSchema } from '../contracts/execution-profile.ts';
import type { EffectAuthenticator } from '../core/host-effect-authenticator.ts';
import type { PackageIdentity, OperatorException } from '../core/package-screening.ts';
import { packageScreeningV1Schema, type PackageScreeningV1 } from '../contracts/execution-profile.ts';
import type { Store } from '../storage/store.ts';

/** Authenticated durable plug-in screening exception authority. A grant is
 * host-signed immutable binding data plus mutable consumption/revocation state
 * in Store. The separate audit rows are written in the same transactions as
 * issue/consume/revoke state changes; a caller-supplied actor/reason alone is
 * never authority. */

const iso = z.string().min(1).max(64).refine(value => Number.isFinite(Date.parse(value)));
const packageIdentitySchema = z.strictObject({
  name: z.string().min(1).max(214),
  version: z.string().min(1).max(100),
  digest: sha256HexSchema,
});
const advisoryBindingSchema = z.strictObject({
  database: z.string().min(1).max(256),
  /** Null means no current database snapshot existed because lookup was unavailable. */
  asOf: iso.nullable(),
  unavailableReason: z.string().trim().min(1).max(1000),
});
const operatorDecisionSchema = z.strictObject({
  actor: z.string().trim().min(1).max(256),
  /** Host OS account name captured inside the signed operator binding. */
  account: z.string().trim().min(1).max(256),
  reason: z.string().trim().min(1).max(2000),
});
const exceptionBindingSchema = z.strictObject({
  version: z.literal(1),
  grantId: z.string().regex(/^pex-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  pkg: packageIdentitySchema,
  advisory: advisoryBindingSchema,
  decision: z.literal('TRUSTED_EXCEPTION'),
  operator: operatorDecisionSchema,
  issuedAt: iso,
  expiresAt: iso,
});
const authenticatorSchema = z.strictObject({
  version: z.literal(1),
  keyId: z.string().uuid(),
  tag: z.string().min(1).max(2048),
});
const exceptionGrantSchema = exceptionBindingSchema.extend({
  state: z.enum(['ACTIVE', 'CONSUMED', 'REVOKED']),
  consumedAt: iso.nullable(),
  revokedAt: iso.nullable(),
  hostAuthenticator: authenticatorSchema,
}).strict();
const auditSchema = z.strictObject({
  version: z.literal(1),
  auditId: z.string().min(1).max(128),
  grantId: exceptionBindingSchema.shape.grantId,
  event: z.enum(['ISSUED', 'CONSUMED', 'REVOKED']),
  at: iso,
  pkg: packageIdentitySchema,
  advisory: advisoryBindingSchema,
  operator: operatorDecisionSchema,
  screeningId: z.string().min(1).max(128).nullable(),
  /** Immutable copy of the original screening record that justified admission. */
  screeningRecord: packageScreeningV1Schema.nullable(),
});

export type PluginScreeningExceptionGrant = z.infer<typeof exceptionGrantSchema>;
export type PluginScreeningExceptionAudit = z.infer<typeof auditSchema>;
type ScreeningExceptionBinding = z.infer<typeof exceptionBindingSchema>;

const GRANT_KIND = 'pluginScreeningExceptionGrant';
const AUDIT_KIND = 'pluginScreeningExceptionAudit';
const MAX_TTL_MS = 15 * 60_000;
const isoAt = (ms: number) => new Date(ms).toISOString();
const denied = (message: string) => new HarnessError('APPROVAL_REQUIRED', message);

/** Screening exception grants and audit rows are global authority evidence.
 * Read raw SQL custody because Store.get/all omit it; a row rewritten into
 * thread-scoped custody can no longer masquerade as global exception proof. */
function globalEvidenceRow(store: Store, kind: string, id: string): unknown | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  if (!row) return null;
  if (row.threadId !== null) throw denied('The screening exception evidence custody is invalid.');
  try { return JSON.parse(row.body); } catch { throw denied('The screening exception evidence is invalid.'); }
}
function globalEvidenceRows(store: Store, kind: string): unknown[] {
  const rows = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind) as { threadId: string | null; body: string }[];
  return rows.map(row => {
    if (row.threadId !== null) throw denied('The screening exception evidence custody is invalid.');
    try { return JSON.parse(row.body); } catch { throw denied('The screening exception evidence is invalid.'); }
  });
}

function binding(grant: PluginScreeningExceptionGrant): ScreeningExceptionBinding {
  return exceptionBindingSchema.parse({
    version: grant.version,
    grantId: grant.grantId,
    pkg: grant.pkg,
    advisory: grant.advisory,
    decision: grant.decision,
    operator: grant.operator,
    issuedAt: grant.issuedAt,
    expiresAt: grant.expiresAt,
  });
}

function samePackage(a: PackageIdentity, b: PackageIdentity): boolean {
  return a.name === b.name && a.version === b.version && a.digest === b.digest;
}

export class PluginScreeningExceptionAuthority {
  constructor(private readonly store: Store, private readonly authenticator: EffectAuthenticator, private readonly deps: { now?: () => number; account?: () => string } = {}) {}
  private now(): number { return (this.deps.now ?? Date.now)(); }

  private audit(grant: PluginScreeningExceptionGrant, event: PluginScreeningExceptionAudit['event'], at: string, screeningId: string | null = null, screeningRecord: PackageScreeningV1 | null = null): PluginScreeningExceptionAudit {
    return auditSchema.parse({
      version: 1,
      auditId: `pea-${randomUUID()}`,
      grantId: grant.grantId,
      event,
      at,
      pkg: grant.pkg,
      advisory: grant.advisory,
      operator: grant.operator,
      screeningId,
      screeningRecord,
    });
  }

  private read(grantId: string): PluginScreeningExceptionGrant {
    const value = globalEvidenceRow(this.store, GRANT_KIND, grantId);
    if (!value) throw denied('The screening exception grant is unavailable.');
    const grant = exceptionGrantSchema.parse(value);
    const signed = binding(grant);
    if (grant.hostAuthenticator.keyId !== this.authenticator.keyId ||
        !this.authenticator.verify('grant', signed, grant.hostAuthenticator.tag)) {
      throw denied('The screening exception grant authenticator is invalid.');
    }
    return grant;
  }

  private assertOwner(grant: PluginScreeningExceptionGrant): void {
    const account = this.deps.account?.();
    if (account !== undefined && grant.operator.account !== account) throw denied('The screening exception grant belongs to a different operator account.');
  }

  private assertTiming(grant: PluginScreeningExceptionGrant): void {
    const now = this.now(), issued = Date.parse(grant.issuedAt), expires = Date.parse(grant.expiresAt);
    if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) || issued > now || expires <= issued || expires - issued > MAX_TTL_MS) {
      throw denied('The screening exception grant has invalid authenticated timing.');
    }
    if (expires <= now) throw denied('The screening exception grant has expired.');
  }

  private assertActive(grant: PluginScreeningExceptionGrant, pkg: PackageIdentity): void {
    if (!samePackage(grant.pkg, pkg)) throw denied('The screening exception grant binds a different package.');
    if (grant.state !== 'ACTIVE') throw denied('The screening exception grant is expired, revoked or already consumed.');
    this.assertOwner(grant);
    this.assertTiming(grant);
  }

  /** Issue a signed single-use exception and its separate durable audit row in
   * one transaction. The caller is the existing host-authenticated operator
   * facility; the exact package, unavailable reason and database-time binding
   * are immutable signed fields. */
  issueException(input: {
    pkg: PackageIdentity;
    advisory: z.input<typeof advisoryBindingSchema>;
    operator: z.input<typeof operatorDecisionSchema>;
    ttlMs?: number;
  }): PluginScreeningExceptionGrant {
    const ttlMs = input.ttlMs ?? MAX_TTL_MS;
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_TTL_MS) throw denied('The screening exception lifetime is invalid.');
    const issued = this.now();
    const unsigned = exceptionBindingSchema.parse({
      version: 1,
      grantId: `pex-${randomUUID()}`,
      pkg: packageIdentitySchema.parse(input.pkg),
      advisory: advisoryBindingSchema.parse(input.advisory),
      decision: 'TRUSTED_EXCEPTION',
      operator: operatorDecisionSchema.parse(input.operator),
      issuedAt: isoAt(issued),
      expiresAt: isoAt(issued + ttlMs),
    });
    const grant = exceptionGrantSchema.parse({
      ...unsigned,
      state: 'ACTIVE',
      consumedAt: null,
      revokedAt: null,
      hostAuthenticator: {
        version: 1,
        keyId: this.authenticator.keyId,
        tag: this.authenticator.commit('grant', unsigned),
      },
    });
    this.assertOwner(grant);
    const audit = this.audit(grant, 'ISSUED', grant.issuedAt);
    this.store.internal('pluginScreeningException.issued', null, () => {
      if (this.store.get(GRANT_KIND, grant.grantId)) throw denied('The screening exception grant identifier collided.');
      this.store.put(GRANT_KIND, grant.grantId, null, grant);
      this.store.put(AUDIT_KIND, audit.auditId, null, audit);
    });
    return grant;
  }

  /** Verify without consuming. The returned operator fields are provenance for
   * the pure screening computation, not authority by themselves. */
  verifyException(grantId: string, pkg: PackageIdentity): OperatorException {
    const grant = this.read(grantId);
    this.assertActive(grant, pkg);
    return { actor: grant.operator.actor, reason: grant.operator.reason, recordedAt: grant.issuedAt };
  }

  /** Consume exactly once and write the distinct exception admission audit in
   * the same transaction. Replay or concurrent reuse fails closed. */
  consumeException(grantId: string, pkg: PackageIdentity, screening: PackageScreeningV1): void {
    this.store.internal('pluginScreeningException.consumed', null, () => {
      const grant = this.read(grantId);
      this.assertActive(grant, pkg);
      if (screening.pkg.name !== pkg.name || screening.pkg.version !== pkg.version || screening.pkg.digest !== pkg.digest ||
          screening.status !== 'UNAVAILABLE' || screening.decision !== 'OPERATOR_EXCEPTION') {
        throw denied('The screening exception does not match the current unavailable screening record.');
      }
      const consumedAt = isoAt(this.now());
      const consumed = exceptionGrantSchema.parse({ ...grant, state: 'CONSUMED', consumedAt });
      if (grant.advisory.database !== screening.advisory.database || grant.advisory.database !== screening.source.locator) throw denied('The screening exception binds a different advisory database.');
      const audit = this.audit(grant, 'CONSUMED', consumedAt, screening.screeningId, screening);
      this.store.put(GRANT_KIND, grant.grantId, null, consumed);
      this.store.put(AUDIT_KIND, audit.auditId, null, audit);
    });
  }

  /** Recheck after asynchronous installer work and immediately before index
   * mutation. Revocation, expiry, altered package binding or missing durable
   * consumption state fails closed. */
  assertConsumedExceptionCurrent(grantId: string, pkg: PackageIdentity): void {
    const grant = this.read(grantId);
    if (!samePackage(grant.pkg, pkg) || grant.state !== 'CONSUMED' || !grant.consumedAt) {
      throw denied('The screening exception was not durably consumed for this package.');
    }
    this.assertOwner(grant);
    this.assertTiming(grant);
  }

  revokeException(grantId: string): void {
    this.store.internal('pluginScreeningException.revoked', null, () => {
      const grant = this.read(grantId);
      if (grant.state === 'REVOKED') return;
      const revokedAt = isoAt(this.now());
      const revoked = exceptionGrantSchema.parse({ ...grant, state: 'REVOKED', revokedAt });
      const audit = this.audit(grant, 'REVOKED', revokedAt);
      this.store.put(GRANT_KIND, grant.grantId, null, revoked);
      this.store.put(AUDIT_KIND, audit.auditId, null, audit);
    });
  }

  audits(): PluginScreeningExceptionAudit[] {
    return globalEvidenceRows(this.store, AUDIT_KIND).map(row => auditSchema.parse(row));
  }
}
