import { packageScreeningV1Schema, type PackageScreeningV1 } from '../contracts/execution-profile.ts';
import type { ScreeningRecordCache } from '../core/package-screening.ts';
import { Store } from '../storage/store.ts';

function preserveKnownBad(current: PackageScreeningV1, next: PackageScreeningV1): boolean {
  if (current.pkg.name !== next.pkg.name || current.pkg.version !== next.pkg.version ||
      current.pkg.digest !== next.pkg.digest || current.advisory.database !== next.advisory.database ||
      current.status !== 'KNOWN_BAD' || current.decision !== 'DENY') return false;
  const currentSnapshot = Date.parse(current.advisory.asOf);
  const nextSnapshot = Date.parse(next.advisory.asOf);
  if (next.status === 'KNOWN_BAD' && next.decision === 'DENY' && nextSnapshot >= currentSnapshot) return false;
  if (next.status === 'NO_KNOWN_MATCH' && next.decision === 'ALLOW' && nextSnapshot > currentSnapshot) return false;
  return true;
}

export interface StoreScreeningCache extends ScreeningRecordCache {
  close(): void;
}

/** SQLite-backed host cache for screening records. Writes are committed in
 * Store transactions; a racing writer cannot silently replace a known-bad
 * denial with an unavailable/older or not-strictly-newer clean record. */
export function createStoreScreeningCache(dataDir: string): StoreScreeningCache {
  const store = new Store(dataDir);
  return {
    get(key) {
      const record = store.get<PackageScreeningV1>('packageScreening', key);
      return record ? packageScreeningV1Schema.parse(record) : undefined;
    },
    put(key, record) {
      const next = packageScreeningV1Schema.parse(record);
      store.privateDiagnosticTransaction(() => {
        const current = store.get<PackageScreeningV1>('packageScreening', key);
        if (current) {
          const parsed = packageScreeningV1Schema.parse(current);
          if (preserveKnownBad(parsed, next)) return;
        }
        store.put('packageScreening', key, null, next);
      });
    },
    close() { store.close(); },
  };
}
