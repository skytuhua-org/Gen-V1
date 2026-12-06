import { isDeepStrictEqual } from 'node:util';
import type { Manifest } from './runner.ts';

export type UsageCoverage = 'complete' | 'partial' | 'unknown' | undefined;
export type CacheReceipt = { slotId: string; condition: 'cold' | 'warm'; receipt: string };
export type CacheControl = { mode: 'uncontrolled' | 'controlled'; coldReceipt: string; warmupReceipt: string; maxAgeMs: number };
export const controlledColdReceipt = 'controlled-cold-fresh-session-v1';
export const controlledWarmupReceipt = 'controlled-warm-separate-session-v1';

export function cacheControlFor(manifest: Manifest): CacheControl {
  const protocol = manifest.options.config?.cacheProtocol;
  if (!protocol) throw new Error('Refusing billable dispatch without a frozen cache protocol declaration');
  if (isDeepStrictEqual(protocol, { coldReceipt: 'uncontrolled-smoke', warmupReceipt: 'uncontrolled-smoke', maxAgeMs: 1 }))
    return { mode: 'uncontrolled', ...protocol };
  if (protocol.coldReceipt === controlledColdReceipt && protocol.warmupReceipt === controlledWarmupReceipt)
    return { mode: 'controlled', ...protocol };
  throw new Error('Cache protocol is neither the explicit uncontrolled smoke declaration nor the supported controlled protocol');
}

export function combinedUsageCoverage(first: UsageCoverage, second: UsageCoverage): UsageCoverage {
  if (first === 'unknown' || second === 'unknown') return 'unknown';
  if (first === 'partial' || second === 'partial') return 'partial';
  return first && second ? 'complete' : 'unknown';
}
