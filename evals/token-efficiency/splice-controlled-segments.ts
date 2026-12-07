#!/usr/bin/env tsx
/**
 * splice-controlled-segments.ts — compose one exact controlled-measurement cohort
 * from multiple interrupted segment executions of the same immutable measurement
 * composition, with fully disclosed failure spend.
 *
 * Measurement-theoretic basis (issue #2865): cohort rows are independent
 * experimental units. Nothing statistical requires a single uninterrupted
 * execution; the binding requirements are identical immutable harnessCommit,
 * per-slot fixture digest agreement, per-slot cache-protocol consistency,
 * exact per-row usage coverage, and honest disclosure of every interrupted,
 * superseded or unobservable attempt as failure spend. This tool enforces
 * those requirements fail-closed:
 *
 *  - any cross-segment disagreement about a slot's fixture digest or harness
 *    commit is a hard error, never a silent pick;
 *  - a row is exact only when the driver's own coverage verdict is 'complete'
 *    AND every recorded attempt is individually complete and resolved;
 *  - the first exact execution (in caller-supplied chronological segment
 *    order) wins; later duplicates — even exact ones — are failure spend,
 *    because their provider cost is real but not part of the cohort;
 *  - interrupted, unresolved or otherwise non-exact rows are failure spend
 *    with their exactly-measured portion retained and unresolved counts kept
 *    explicit — never zeroed, never dropped;
 *  - output coverage short of the full slot census is labelled incomplete;
 *    the tool never manufactures coverage.
 *
 * The output rows file is shape-compatible with live-rows.json so downstream
 * consumers (pi-control-driver --gen-v1-rows, replay report, analyzer) need
 * no changes. This tool executes no measurement itself.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

type UsageEntry = {
  outcome?: unknown;
  usageComplete?: unknown;
  attemptScope?: unknown;
  dispatch?: unknown;
  normalized?: { logicalInput?: unknown; totalOutput?: unknown } | null;
  cost?: { derived?: unknown } | null;
  attemptDigest?: unknown;
  phase?: unknown;
};

type Row = {
  slotId?: unknown;
  fixtureDigest?: unknown;
  harnessCommit?: unknown;
  usage?: unknown;
  usageCoverage?: unknown;
  [key: string]: unknown;
};

type SegmentFile = {
  schemaVersion?: unknown;
  manifestDigest?: unknown;
  driver?: unknown;
  modelId?: unknown;
  thinkingLevel?: unknown;
  arms?: unknown;
  rows?: unknown;
  cacheReceipts?: unknown;
  stopped?: unknown;
  cost?: unknown;
  usageTotals?: unknown;
  limitations?: unknown;
};

type Args = {
  segments: string[];
  out: string;
  expectHarnessCommit: string | null;
  expectSlotCount?: number | null;
};

function parseArgs(argv: string[]): Args {
  const args: Args = { segments: [], out: '', expectHarnessCommit: null, expectSlotCount: null };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--segment' && value) { args.segments.push(value); i += 1; }
    else if (flag === '--out' && value) { args.out = value; i += 1; }
    else if (flag === '--expect-harness-commit' && value) { args.expectHarnessCommit = value; i += 1; }
    else if (flag === '--expect-slot-count' && value) { args.expectSlotCount = Number(value); i += 1; }
  }
  if (args.segments.length < 1 || !args.out) {
    throw new Error('usage: splice-controlled-segments.ts --segment <root>... --out <dir> [--expect-harness-commit <sha>]');
  }
  return args;
}

function fail(message: string): never {
  throw new Error(`splice-controlled-segments: ${message}`);
}

async function readSegmentRows(root: string): Promise<{ file: SegmentFile; sourceFile: string }> {
  for (const rel of ['gen-v1/live-rows.json', 'gen-v1/live-rows.partial.json']) {
    try {
      const raw = await readFile(path.join(root, rel), 'utf8');
      return { file: JSON.parse(raw) as SegmentFile, sourceFile: rel };
    } catch { /* try next */ }
  }
  fail(`no live-rows evidence found under ${root}`);
}

function entryExact(entry: UsageEntry): boolean {
  if (entry.usageComplete !== true) return false;
  if (entry.attemptScope === 'unresolved') return false;
  if (entry.dispatch === 'dispatch_uncertain') return false;
  return true;
}

function rowExact(row: Row): boolean {
  if (row.usageCoverage !== 'complete') return false;
  const usage = Array.isArray(row.usage) ? (row.usage as UsageEntry[]) : null;
  if (!usage || usage.length === 0) return false;
  return usage.every(entryExact);
}

function measuredCost(row: Row): { exactUsd: number; unresolvedAttempts: number } {
  const usage = Array.isArray(row.usage) ? (row.usage as UsageEntry[]) : [];
  let exactUsd = 0;
  let unresolvedAttempts = 0;
  for (const entry of usage) {
    const derived = entry.cost && typeof entry.cost.derived === 'number' ? entry.cost.derived : 0;
    if (entryExact(entry)) exactUsd += derived;
    else unresolvedAttempts += 1;
  }
  return { exactUsd, unresolvedAttempts };
}

export async function spliceSegments(args: Args): Promise<{ slots: number; exactSlots: number; failureSpendUsd: number; unresolvedAttempts: number; complete: boolean }> {
  const segments: { root: string; file: SegmentFile; sourceFile: string; index: number }[] = [];
  for (const [index, root] of args.segments.entries()) {
    const { file, sourceFile } = await readSegmentRows(root);
    if (file.schemaVersion !== 1) fail(`${root}: unsupported schemaVersion ${String(file.schemaVersion)}`);
    if (!Array.isArray(file.rows)) fail(`${root}: rows missing`);
    segments.push({ root, file, sourceFile, index });
  }

  // Fail-closed cross-segment compatibility validation.
  const slotIdentity = new Map<string, { fixtureDigest: unknown; harnessCommit: unknown }>();
  for (const segment of segments) {
    for (const row of segment.file.rows as Row[]) {
      const slot = String(row.slotId ?? '');
      if (!slot) fail(`${segment.root}: row missing slotId`);
      const identity = { fixtureDigest: row.fixtureDigest, harnessCommit: row.harnessCommit };
      const prior = slotIdentity.get(slot);
      if (prior && (prior.fixtureDigest !== identity.fixtureDigest || prior.harnessCommit !== identity.harnessCommit)) {
        fail(`slot ${slot} identity disagreement across segments (fixtureDigest/harnessCommit) — refusing to mix compositions`);
      }
      slotIdentity.set(slot, identity);
    }
  }
  const commits = new Set([...slotIdentity.values()].map((v) => String(v.harnessCommit)));
  if (commits.size !== 1) fail(`distinct harness commits present: ${[...commits].join(', ')}`);
  const harnessCommit = [...commits][0];
  if (args.expectHarnessCommit && harnessCommit !== args.expectHarnessCommit) {
    fail(`harness commit ${harnessCommit} does not match expected ${args.expectHarnessCommit}`);
  }

  // First exact execution per slot, chronological by caller-supplied segment order.
  const chosen = new Map<string, { row: Row; segment: number }>();
  const ledger: {
    segment: string;
    segmentIndex: number;
    slotId: string;
    disposition: 'superseded_exact_duplicate' | 'interrupted_or_inexact';
    exactMeasuredUsd: number;
    unresolvedAttempts: number;
    usageCoverage: unknown;
  }[] = [];
  let failureSpendUsd = 0;
  let unresolvedAttempts = 0;

  for (const segment of segments) {
    for (const row of segment.file.rows as Row[]) {
      const slot = String(row.slotId);
      const cost = measuredCost(row);
      if (rowExact(row) && !chosen.has(slot)) {
        chosen.set(slot, { row, segment: segment.index });
        continue;
      }
      // Everything not selected is disclosed failure spend:
      //  - exact but superseded duplicates carry their full measured cost;
      //  - interrupted/inexact rows carry their exactly-measured portion with
      //    unresolved counts explicit (never zeroed, never dropped).
      const spend = rowExact(row) ? cost.exactUsd : cost.exactUsd;
      failureSpendUsd += spend;
      unresolvedAttempts += cost.unresolvedAttempts;
      ledger.push({
        segment: segment.root,
        segmentIndex: segment.index,
        slotId: slot,
        disposition: rowExact(row) ? 'superseded_exact_duplicate' : 'interrupted_or_inexact',
        exactMeasuredUsd: spend,
        unresolvedAttempts: cost.unresolvedAttempts,
        usageCoverage: row.usageCoverage ?? null,
      });
    }
  }

  // Cache-protocol consistency: receipts for a chosen slot must agree with the
  // segment the row came from; every receipt carries its own slotId so a union
  // keyed by slot is unambiguous — conflicting receipts for one slot are a hard error.
  const receiptBySlot = new Map<string, unknown>();
  for (const segment of segments) {
    for (const receipt of Array.isArray(segment.file.cacheReceipts) ? segment.file.cacheReceipts as { slotId?: unknown }[] : []) {
      const slot = String(receipt.slotId ?? '');
      if (!slot) continue;
      const key = JSON.stringify(receipt);
      const prior = receiptBySlot.get(slot);
      if (prior !== undefined && JSON.stringify(prior) !== key) {
        fail(`cache receipt conflict for slot ${slot} across segments`);
      }
      receiptBySlot.set(slot, receipt);
    }
  }

  // Cohort assembly in deterministic slot order (lexicographic-stable, matching
  // the manifest ordering invariant downstream consumers rely on for pairing).
  const rows = [...chosen.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, entry]) => entry.row);

  const usageTotals = { attempts: 0, inputTokens: 0, outputTokens: 0, unresolvedCoverage: 0, unknown: false };
  let derivedTotal = 0;
  for (const row of rows) {
    for (const entry of (row.usage as UsageEntry[])) {
      usageTotals.attempts += 1;
      const normalized = entry.normalized ?? {};
      usageTotals.inputTokens += typeof normalized.logicalInput === 'number' ? normalized.logicalInput : 0;
      usageTotals.outputTokens += typeof normalized.totalOutput === 'number' ? normalized.totalOutput : 0;
      derivedTotal += entry.cost && typeof entry.cost.derived === 'number' ? entry.cost.derived : 0;
    }
  }

  const reference = segments[segments.length - 1].file;
  const census = args.expectSlotCount ?? slotIdentity.size;
  const complete = chosen.size === census && census > 0;
  const spliceDigest = createHash('sha256')
    .update(JSON.stringify({ harnessCommit, slots: [...chosen.keys()].sort(), segments: args.segments }))
    .digest('hex');

  const outRows = {
    schemaVersion: 1,
    evidenceClass: 'spliced-controlled-cohort',
    spliceProvenance: {
      digest: spliceDigest,
      segments: segments.map((s) => ({ root: s.root, sourceFile: s.sourceFile, index: s.index })),
      slotSources: Object.fromEntries([...chosen.entries()].map(([slot, entry]) => [slot, entry.segment])),
      doctrine: 'first-exact-execution-per-slot; every non-selected attempt disclosed as failure spend',
    },
    manifestDigest: reference.manifestDigest ?? null,
    manifestDigestsBySegment: segments.map((s) => s.file.manifestDigest ?? null),
    driver: reference.driver ?? null,
    modelId: reference.modelId ?? null,
    thinkingLevel: reference.thinkingLevel ?? null,
    arms: reference.arms ?? null,
    rows,
    cacheReceipts: rows.map((row) => receiptBySlot.get(String(row.slotId))).filter(Boolean),
    stopped: complete ? null : 'INCOMPLETE_COHORT',
    cost: { currency: 'USD', derivedTotal, cap: null },
    usageTotals,
    limitations: [
      'spliced cohort: rows originate from interrupted segment executions of one immutable composition',
      'failure spend is disclosed separately in failure-spend.json and is never part of cohort totals',
    ],
  };

  await mkdir(args.out, { recursive: true });
  await writeFile(path.join(args.out, 'live-rows.json'), JSON.stringify(outRows, null, 2));
  await writeFile(path.join(args.out, 'failure-spend.json'), JSON.stringify({
    schemaVersion: 1,
    spliceDigest,
    failureSpendUsd,
    unresolvedAttempts,
    entries: ledger,
  }, null, 2));

  return { slots: census, exactSlots: chosen.size, failureSpendUsd, unresolvedAttempts, complete };
}

const invokedDirectly = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]).replace(/\.ts$/, '.ts'));
if (invokedDirectly) {
  const args = parseArgs(process.argv);
  spliceSegments(args)
    .then((summary) => {
      console.log(JSON.stringify({ ok: true, ...summary }));
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    });
}
