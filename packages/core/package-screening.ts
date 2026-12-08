import { randomUUID } from 'node:crypto';
import { HarnessError } from '../contracts/index.ts';
import { packageScreeningV1Schema, sha256HexSchema, type PackageScreeningV1 } from '../contracts/execution-profile.ts';

/** Advisory package screening preflight. It matches an exact
 * package/version/digest against a named advisory database snapshot. The four
 * observable states stay distinct: KNOWN_BAD, NO_KNOWN_MATCH, UNAVAILABLE and
 * a stale-cache recheck. A clean lookup is never safe and never grants trust;
 * risk advice is ADVISORY only and cannot authorize activation. Source or
 * secrets are never uploaded to a scanner — queries carry identity only. */

export interface PackageIdentity { name: string; version: string; digest: string }
export interface AdvisoryQueryResult {
  status: 'MATCH' | 'NO_MATCH' | 'UNAVAILABLE';
  /** Advisory identifiers for an exact match; never package source. */
  advisoryIds?: readonly string[];
  /** Snapshot timestamp of the database that answered. */
  asOf?: string;
}
export interface AdvisoryDatabase {
  readonly database: string;
  query(identity: Readonly<PackageIdentity>): Promise<AdvisoryQueryResult>;
}
export interface ScreeningRecordCache {
  get(key: string): PackageScreeningV1 | undefined;
  put(key: string, record: PackageScreeningV1): void;
}
export interface OperatorException { actor: string; reason: string; recordedAt?: string }
export interface ScreenPackageOptions {
  cache?: ScreeningRecordCache;
  /** Cached query older than this is stale and must be re-checked. */
  maxCacheAgeMs?: number;
  now?: () => number;
  exception?: OperatorException;
}
export interface ScreeningComputation {
  /** Retained records keep their original checkedAt; cacheAgeMs reports the current age. */
  record: PackageScreeningV1;
  /** True only when a cached result is reused without an advisory query. */
  cacheHit: boolean;
  staleCache: boolean;
  /** Present only when the operator recorded a documented exception. */
  exception?: OperatorException;
}

const DEFAULT_MAX_CACHE_AGE_MS = 24 * 60 * 60 * 1000;
const ADVISORY_ID_DISPLAY_LIMIT = 4;
const ADVISORY_ID_DISPLAY_CHARS = 80;
const cacheKey = (identity: PackageIdentity) => JSON.stringify([identity.name, identity.version, identity.digest]);

/** Advisory identifiers are diagnostic evidence, not the decision authority.
 * Keep the durable reason inside its 500-character contract even when a
 * database reports many or unusually long identifiers for one exact match. */
function utf16SliceWithoutSurrogateSplit(value: string, end: number): string {
  if (end > 0 && end < value.length) {
    const last = value.charCodeAt(end - 1), next = value.charCodeAt(end);
    if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) return value.slice(0, end - 1);
  }
  return value.slice(0, end);
}
function advisorySummary(input: readonly string[] | undefined): string {
  const values = Array.isArray(input) ? input : [];
  const unique = [...new Set(values.flatMap(value => {
    if (typeof value !== 'string') return [];
    const clean = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?').trim();
    return clean ? [clean] : [];
  }))];
  const shown = unique.slice(0, ADVISORY_ID_DISPLAY_LIMIT).map(value => value.length > ADVISORY_ID_DISPLAY_CHARS ? utf16SliceWithoutSurrogateSplit(value, ADVISORY_ID_DISPLAY_CHARS - 1) + '…' : value);
  const omitted = unique.length - shown.length;
  const summary = shown.join(', ') || 'unidentified';
  return omitted > 0 ? `${summary}, +${omitted} more` : summary;
}
function matchReason(database: string, input: readonly string[] | undefined): string {
  const prefix = `Exact advisory match on ${database}: `;
  const summary = advisorySummary(input);
  const available = 500 - prefix.length - 1;
  const bounded = summary.length > available ? utf16SliceWithoutSurrogateSplit(summary, Math.max(0, available - 1)) + '…' : summary;
  return prefix + bounded + '.';
}
function validateAdvisoryDatabase(advisory: AdvisoryDatabase): void {
  if (typeof advisory.database !== 'string' || !advisory.database || advisory.database.length > 200) {
    throw new HarnessError('INVALID_INPUT', 'Package screening requires a bounded advisory database identifier.');
  }
}
// Historical records used a delimiter key. Read the exact old identity during
// migration but write new records only under the collision-free key.
const legacyCacheKey = (identity: PackageIdentity) => `${identity.name}@${identity.version}#${identity.digest}`;

function validateIdentity(identity: PackageIdentity): PackageIdentity {
  if (!identity || typeof identity.name !== 'string' || !identity.name || identity.name.length > 214) {
    throw new HarnessError('INVALID_INPUT', 'Package screening requires an exact package name.');
  }
  if (typeof identity.version !== 'string' || !identity.version || identity.version.length > 100) {
    throw new HarnessError('INVALID_INPUT', 'Package screening requires an exact package version.');
  }
  return { name: identity.name, version: identity.version, digest: sha256HexSchema.parse(identity.digest) };
}

/** Run (or reuse a fresh cached) advisory check. UNAVAILABLE and stale cache
 * stay distinct from a clean lookup; KNOWN_BAD is exact-match only. */
export async function screenPackage(identity: PackageIdentity, advisory: AdvisoryDatabase, options: ScreenPackageOptions = {}): Promise<ScreeningComputation> {
  validateAdvisoryDatabase(advisory);
  const pkg = validateIdentity(identity);
  const now = options.now ?? Date.now;
  const maxAge = options.maxCacheAgeMs ?? DEFAULT_MAX_CACHE_AGE_MS;
  // A caller-supplied unbounded TTL must not keep a clean advisory result
  // reusable indefinitely after the advisory database becomes unavailable.
  if (!Number.isSafeInteger(maxAge) || maxAge < 0 || maxAge > DEFAULT_MAX_CACHE_AGE_MS) {
    throw new HarnessError('INVALID_INPUT', 'Package screening cache lifetime must be a finite integer between 0 and 24 hours.');
  }
  const key = cacheKey(pkg);
  const cached = options.cache?.get(key) ?? options.cache?.get(legacyCacheKey(pkg));
  let staleCache = false;
  let previousCacheAgeMs = 0;
  let previousKnownBad: PackageScreeningV1 | undefined;
  if (cached) {
    const parsed = packageScreeningV1Schema.parse(cached);
    const age = now() - Date.parse(parsed.checkedAt);
    const validAge = Number.isSafeInteger(age) && age >= 0;
    // Fresh query time is not proof that the advisory database snapshot is fresh.
    const snapshotAge = now() - Date.parse(parsed.advisory.asOf);
    const freshSnapshot = Number.isSafeInteger(snapshotAge) && snapshotAge >= 0 &&
      snapshotAge <= DEFAULT_MAX_CACHE_AGE_MS;
    const sameIdentity = parsed.pkg.name === pkg.name && parsed.pkg.version === pkg.version &&
      parsed.pkg.digest === pkg.digest && parsed.advisory.database === advisory.database;
    if (sameIdentity && parsed.status === 'KNOWN_BAD' && parsed.decision === 'DENY') previousKnownBad = parsed;
    // Cached screening facts cannot carry an operator's earlier authority.
    // Unavailable results are rechecked and use only this request's exception.
    const reusableDecision = parsed.status === 'NO_KNOWN_MATCH' && parsed.decision === 'ALLOW' ||
      parsed.status === 'KNOWN_BAD' && parsed.decision === 'DENY';
    if (sameIdentity && reusableDecision && parsed.cacheAgeMs !== null && validAge && freshSnapshot && maxAge > 0 && age <= maxAge) {
      return { record: { ...parsed, cacheAgeMs: age }, cacheHit: true, staleCache: false };
    }
    staleCache = true;
    if (validAge) previousCacheAgeMs = age;
  }
  let result: AdvisoryQueryResult;
  try { result = await advisory.query(Object.freeze({ ...pkg })); }
  catch { result = { status: 'UNAVAILABLE' }; }
  // Capture the completed query time: its snapshot may advance while awaiting.
  const checkedAt = new Date(now()).toISOString();
  // A returned NO_MATCH without an attested database snapshot cannot
  // borrow the local query timestamp as evidence of a fresh advisory DB.
  if (result.status === 'NO_MATCH' &&
      (typeof result.asOf !== 'string' || !Number.isFinite(Date.parse(result.asOf)))) {
    throw new HarnessError('INVALID_INPUT', 'A clean advisory result requires an explicit, valid database snapshot time.');
  }
  const asOf = typeof result.asOf === 'string' && Number.isFinite(Date.parse(result.asOf)) ? result.asOf : checkedAt;
  const snapshotTime = Date.parse(asOf);
  const snapshotAge = Date.parse(checkedAt) - snapshotTime;
  const freshSnapshot = Number.isSafeInteger(snapshotAge) && snapshotAge >= 0 &&
    snapshotAge <= DEFAULT_MAX_CACHE_AGE_MS;
  // A concurrent refresh may have published a newer denial while this query
  // was awaiting the provider. Re-read the same cache before deciding or
  // writing; only a strictly newer fresh clean snapshot may clear a denial.
  const latest = options.cache?.get(key) ?? options.cache?.get(legacyCacheKey(pkg));
  if (latest) {
    const parsed = packageScreeningV1Schema.parse(latest);
    const sameIdentity = parsed.pkg.name === pkg.name && parsed.pkg.version === pkg.version &&
      parsed.pkg.digest === pkg.digest && parsed.advisory.database === advisory.database;
    if (sameIdentity && parsed.status === 'KNOWN_BAD' && parsed.decision === 'DENY' &&
        (!previousKnownBad || Date.parse(parsed.advisory.asOf) > Date.parse(previousKnownBad.advisory.asOf))) {
      previousKnownBad = parsed;
      const age = Date.parse(checkedAt) - Date.parse(parsed.checkedAt);
      previousCacheAgeMs = Number.isSafeInteger(age) && age >= 0 ? age : 0;
    }
  }
  if (previousKnownBad) {
    const previousSnapshotTime = Date.parse(previousKnownBad.advisory.asOf);
    // Only a fresh, strictly newer snapshot can clear a denial. An older
    // match must not roll back the timestamp used for that comparison.
    const supersedesKnownBad = result.status === 'MATCH'
      ? snapshotTime >= previousSnapshotTime
      : result.status === 'NO_MATCH' && freshSnapshot && snapshotTime > previousSnapshotTime;
    if (!supersedesKnownBad) {
      return {
        record: { ...previousKnownBad, cacheAgeMs: previousCacheAgeMs },
        cacheHit: false, staleCache: true,
      };
    }
  }
  let status: PackageScreeningV1['status'];
  let decision: PackageScreeningV1['decision'];
  let reason: string;
  if (result.status === 'MATCH') {
    status = 'KNOWN_BAD'; decision = 'DENY';
    reason = matchReason(advisory.database, result.advisoryIds);
  } else if (result.status === 'NO_MATCH' && freshSnapshot) {
    status = 'NO_KNOWN_MATCH'; decision = 'ALLOW';
    reason = `No exact advisory match in ${advisory.database} as of ${asOf}. A clean lookup is not evidence of safety and does not grant trust.`;
  } else {
    status = 'UNAVAILABLE'; decision = options.exception ? 'OPERATOR_EXCEPTION' : 'DENY';
    reason = options.exception
      ? `Advisory database ${advisory.database} was unavailable or stale; the operator recorded a documented exception.`
      : `Advisory database ${advisory.database} was unavailable or stale; untrusted activation stays blocked.`;
  }
  if (options.exception && status !== 'NO_KNOWN_MATCH') {
    // An operator exception is recorded separately and never converts a
    // KNOWN_BAD result into anything but a denial.
    if (status === 'KNOWN_BAD') { decision = 'DENY'; reason = `Exact advisory match on ${advisory.database}; operator exceptions cannot override a known-bad package.`; }
  }
  const record = packageScreeningV1Schema.parse({
    version: 1, screeningId: `screen-${randomUUID()}`,
    pkg: { name: pkg.name, version: pkg.version, digest: pkg.digest },
    source: { kind: 'registry', locator: advisory.database },
    advisory: { database: advisory.database, asOf },
    status, decision, reason, checkedAt,
    cacheAgeMs: previousCacheAgeMs,
  });
  options.cache?.put(key, record);
  const exception = options.exception && decision === 'OPERATOR_EXCEPTION'
    ? { ...options.exception, recordedAt: options.exception.recordedAt ?? checkedAt }
    : undefined;
  return { record, cacheHit: false, staleCache, exception };
}

/** What a consumer may do with a screening record. Screening is an input to a
 * separate trust decision — it can block or stay neutral, never authorize. */
export function screeningGate(record: PackageScreeningV1): 'BLOCK' | 'NEUTRAL' | 'EXCEPTION_RECORDED' {
  const parsed = packageScreeningV1Schema.parse(record);
  // Status and decision must agree: a forged or corrupted persisted record
  // must not turn UNAVAILABLE into a neutral result or grant an exception.
  if (parsed.status === 'KNOWN_BAD') return 'BLOCK';
  if (parsed.status === 'UNAVAILABLE')
    return parsed.decision === 'OPERATOR_EXCEPTION' ? 'EXCEPTION_RECORDED' : 'BLOCK';
  return parsed.decision === 'ALLOW' ? 'NEUTRAL' : 'BLOCK';
}
