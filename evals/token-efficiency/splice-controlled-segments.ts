#!/usr/bin/env tsx
/**
 * splice-controlled-segments.ts — compose one exact controlled-measurement cohort
 * from multiple interrupted segment executions of the same immutable measurement
 * composition, with fully disclosed failure spend.
 *
 * Measurement-theoretic basis (issue #2865): cohort rows are independent
 * experimental units. Nothing statistical requires a single uninterrupted
 * execution; the binding requirements are identical immutable harnessCommit,
 * per-slot fixture digest agreement with the frozen manifest, per-slot
 * cache-protocol consistency, exact per-row usage coverage, and honest
 * disclosure of every interrupted, superseded or unobservable attempt as
 * failure spend. This tool enforces those requirements fail-closed:
 *
 *  - every segment's frozen manifest must equal the canonical manifest on all
 *    cohort- and configuration-defining fields (slots, digests, arms, cache
 *    protocol, budget, pricing) — only the per-generation authorization
 *    expiry may differ; mixed measurement configurations are a hard error;
 *  - every row's fixture digest must equal the canonical manifest slot's
 *    fixture digest, and all rows must share one immutable harnessCommit;
 *  - a row is exact only when the driver's own coverage verdict is 'complete'
 *    AND every recorded attempt is individually complete and resolved;
 *  - the first exact execution (in caller-supplied chronological segment
 *    order) wins; later duplicates — even exact ones — are failure spend,
 *    because their provider cost is real but not part of the cohort;
 *  - interrupted, unresolved or otherwise non-exact rows are failure spend
 *    with their exactly-measured portion retained and unresolved counts kept
 *    explicit — never zeroed, never dropped;
 *  - output coverage short of the manifest census is labelled incomplete;
 *    the tool never manufactures coverage.
 *
 * The output rows file is shape-compatible with a native live-driver
 * live-rows.json plus one machine-readable splice custody marker; pairing
 * (pi-control-driver) and replay (report.ts) propagate that marker and its
 * failure-spend reference through their own outputs, so no downstream
 * artifact can present spliced rows as ordinary uninterrupted LIVE evidence.
 * evidenceClass stays 'LIVE' (the rows genuinely are live-executed evidence),
 * the embedded free-text limitations string discloses the spliced custody,
 * and full machine-readable provenance accompanies the cohort in
 * splice-provenance.json and failure-spend.json. This tool executes no
 * measurement itself.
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
  evidenceClass?: unknown;
  manifestDigest?: unknown;
  driver?: unknown;
  modelId?: unknown;
  thinkingLevel?: unknown;
  arms?: unknown;
  rows?: unknown;
  cacheReceipts?: unknown;
  stopped?: unknown;
  cost?: { currency?: unknown; derivedTotal?: unknown; cap?: unknown };
  usageTotals?: unknown;
  limitations?: unknown;
};

type Manifest = {
  digest?: unknown;
  slots?: { id?: unknown; arm?: unknown; fixtureDigest?: unknown }[];
  options?: { config?: { authorizationExpiresAt?: unknown } };
  [key: string]: unknown;
};

export type SpliceArgs = {
  segments: string[];
  manifest: string;
  out: string;
  expectHarnessCommit?: string | null;
};

function parseArgs(argv: string[]): SpliceArgs {
  const args: SpliceArgs = { segments: [], manifest: '', out: '', expectHarnessCommit: null };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--segment' && value) { args.segments.push(value); i += 1; }
    else if (flag === '--manifest' && value) { args.manifest = value; i += 1; }
    else if (flag === '--out' && value) { args.out = value; i += 1; }
    else if (flag === '--expect-harness-commit' && value) { args.expectHarnessCommit = value; i += 1; }
  }
  if (args.segments.length < 1 || !args.out || !args.manifest) {
    throw new Error('usage: splice-controlled-segments.ts --segment <root>... --manifest <manifest.json> --out <dir> [--expect-harness-commit <sha>]');
  }
  return args;
}

function fail(message: string): never {
  throw new Error(`splice-controlled-segments: ${message}`);
}

function canonicalize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${canonicalize((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Cohort- and configuration-defining manifest equality: everything except the
 * digest itself (generation-specific because it covers the authorization expiry),
 * the authorization expiry timestamp, which is per-generation bookkeeping, and
 * the per-arm driver argv digest. The argv digest is excluded because the only
 * argv dimension it uniquely captures is `--case-prefix`, which is execution
 * *selection* (which manifest slots execute), not measurement configuration —
 * chunked executions of one frozen cohort select disjoint slot subsets with
 * identical per-row measurement conditions. Every other semantic argv dimension
 * is independently compared through its own config field: the model through
 * `config.model`, the cost cap through `config.budget.costOrAllowance`, the
 * timeout through `config.budget.taskTimeoutMs`, locations are non-semantic by
 * design, and every arm flag is compared in full. Those fields therefore remain
 * part of the canonical comparison here; a manifest lacking them fails the
 * comparison rather than weakening it. */
function stripGenerationSpecific(manifest: Manifest): unknown {
  const copy = JSON.parse(JSON.stringify(manifest)) as Manifest;
  delete copy.digest;
  if (copy.options?.config) {
    delete copy.options.config.authorizationExpiresAt;
    const arms = (copy.options.config as { arms?: Record<string, { driver?: { argvDigest?: unknown } }> }).arms;
    if (arms) for (const arm of Object.values(arms)) {
      if (arm?.driver) {
        // Presence and shape stay validated even though the value is redacted:
        // a missing or malformed custody digest is not a generation difference,
        // it is evidence the segment could not have come from the strict frozen
        // driver, and must fail rather than canonicalize equal.
        if (typeof arm.driver.argvDigest !== 'string' || !/^[0-9a-f]{64}$/.test(arm.driver.argvDigest)) {
          throw new Error('splice-controlled-segments: arm driver argvDigest missing or malformed — refusing segment without intact frozen-driver custody');
        }
        delete arm.driver.argvDigest;
      }
    }
  }
  return copy;
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, 'utf8'));
}

async function readSegmentRows(root: string): Promise<{ file: SegmentFile; sourceFile: string }> {
  for (const rel of ['gen-v1/live-rows.json', 'gen-v1/live-rows.partial.json']) {
    try {
      return { file: (await readJson(path.join(root, rel))) as SegmentFile, sourceFile: rel };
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

export async function spliceSegments(args: SpliceArgs): Promise<{ slots: number; exactSlots: number; failureSpendUsd: number; unresolvedAttempts: number; complete: boolean }> {
  const manifest = (await readJson(args.manifest)) as Manifest;
  if (!Array.isArray(manifest.slots) || typeof manifest.digest !== 'string') fail('canonical manifest missing slots or digest');
  const manifestSlots = new Map<string, { arm: string; fixtureDigest: unknown }>();
  for (const slot of manifest.slots) {
    const id = String(slot.id);
    const arm = typeof slot.arm === 'string' ? slot.arm : id.endsWith('-baseline') ? 'baseline' : 'candidate';
    manifestSlots.set(id, { arm, fixtureDigest: slot.fixtureDigest });
  }
  const canonicalStripped = canonicalize(stripGenerationSpecific(manifest));

  const segments: { root: string; file: SegmentFile; sourceFile: string; index: number }[] = [];
  for (const [index, root] of args.segments.entries()) {
    const { file, sourceFile } = await readSegmentRows(root);
    if (file.schemaVersion !== 1) fail(`${root}: unsupported schemaVersion ${String(file.schemaVersion)}`);
    if (file.evidenceClass !== 'LIVE') fail(`${root}: segment evidenceClass is not LIVE — refusing non-live input`);
    if (!Array.isArray(file.rows)) fail(`${root}: rows missing`);
    let segmentManifest: Manifest;
    try {
      segmentManifest = (await readJson(path.join(root, 'manifest/manifest.json'))) as Manifest;
    } catch {
      fail(`${root}: frozen segment manifest missing — cannot validate measurement configuration`);
    }
    if (canonicalize(stripGenerationSpecific(segmentManifest)) !== canonicalStripped) {
      fail(`${root}: segment manifest configuration differs from the canonical manifest — refusing to mix measurement configurations`);
    }
    segments.push({ root, file, sourceFile, index });
  }

  // Driver identity must agree across segments or the rows are not one composition's output.
  const drivers = new Set(segments.map((s) => String(s.file.driver)));
  if (drivers.size !== 1) fail(`distinct driver identities across segments: ${[...drivers].join(', ')}`);
  const driver = [...drivers][0];
  const modelIds = new Set(segments.map((s) => String(s.file.modelId)));
  if (modelIds.size !== 1) fail(`distinct model ids across segments: ${[...modelIds].join(', ')}`);
  const caps = new Set(segments.map((s) => String(s.file.cost?.cap)));
  if (caps.size !== 1) fail(`distinct cost caps across segments: ${[...caps].join(', ')}`);
  const cap = segments[0].file.cost && typeof segments[0].file.cost.cap === 'number' ? segments[0].file.cost.cap : null;
  if (cap === null) fail('segment cost cap missing or non-numeric');

  // Per-slot identity validation against the canonical manifest + one immutable commit.
  // The live driver measures whichever arm it is assigned, so the measured arm is
  // inferred from the rows themselves: every row across every segment must belong
  // to exactly one arm, and the cohort census is every manifest slot of that arm.
  const commits = new Set<string>();
  const armsSeen = new Set<string>();
  let totalRows = 0;
  for (const segment of segments) {
    for (const row of segment.file.rows as Row[]) {
      const slot = String(row.slotId ?? '');
      if (!slot) fail(`${segment.root}: row missing slotId`);
      if (typeof row.harnessCommit !== 'string' || row.harnessCommit.length < 8) {
        fail(`${segment.root}: row slot ${slot} missing harnessCommit provenance`);
      }
      const manifestSlot = manifestSlots.get(slot);
      if (!manifestSlot) fail(`${segment.root}: row slot ${slot} is not a slot of the canonical manifest`);
      if (row.fixtureDigest !== manifestSlot.fixtureDigest) {
        fail(`${segment.root}: row slot ${slot} fixture digest does not match the canonical manifest`);
      }
      armsSeen.add(manifestSlot.arm);
      totalRows += 1;
      commits.add(String(row.harnessCommit));
    }
  }
  if (totalRows === 0) fail('segments contain no rows — cannot infer the measured arm');
  if (armsSeen.size !== 1) fail(`rows span multiple arms (${[...armsSeen].join(', ')}) — refusing to mix measurement assignments`);
  const measuredArm = [...armsSeen][0];
  const candidateSlots = new Map<string, unknown>();
  for (const [id, slot] of manifestSlots) {
    if (slot.arm === measuredArm) candidateSlots.set(id, slot.fixtureDigest);
  }
  if (candidateSlots.size === 0) fail(`canonical manifest contains no ${measuredArm} slots`);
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
      failureSpendUsd += cost.exactUsd;
      unresolvedAttempts += cost.unresolvedAttempts;
      ledger.push({
        segment: segment.root,
        segmentIndex: segment.index,
        slotId: slot,
        disposition: rowExact(row) ? 'superseded_exact_duplicate' : 'interrupted_or_inexact',
        exactMeasuredUsd: cost.exactUsd,
        unresolvedAttempts: cost.unresolvedAttempts,
        usageCoverage: row.usageCoverage ?? null,
      });
    }
  }

  // Cache-protocol consistency: one receipt per slot, conflict is a hard error.
  const receiptBySlot = new Map<string, unknown>();
  for (const segment of segments) {
    for (const receipt of Array.isArray(segment.file.cacheReceipts) ? segment.file.cacheReceipts as { slotId?: unknown }[] : []) {
      const slot = String(receipt.slotId ?? '');
      if (!slot) continue;
      const prior = receiptBySlot.get(slot);
      if (prior !== undefined && JSON.stringify(prior) !== JSON.stringify(receipt)) {
        fail(`cache receipt conflict for slot ${slot} across segments`);
      }
      receiptBySlot.set(slot, receipt);
    }
  }

  // Cohort assembly in canonical manifest slot order. Every chosen slot must
  // carry its cache receipt — a silently incomplete receipt array would
  // downgrade the paired cache-protocol verification without disclosure.
  const rows = [...candidateSlots.keys()]
    .filter((slot) => chosen.has(slot))
    .map((slot) => chosen.get(slot)!.row);
  for (const row of rows) {
    if (!receiptBySlot.has(String(row.slotId))) {
      fail(`chosen slot ${String(row.slotId)} lacks a cache receipt in every segment — refusing incomplete receipt provenance`);
    }
  }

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
  const census = candidateSlots.size;
  const complete = chosen.size === census;
  const spliceDigest = createHash('sha256')
    .update(JSON.stringify({ harnessCommit, manifestDigest: manifest.digest, slots: [...chosen.keys()].sort(), segments: args.segments }))
    .digest('hex');

  const limitations = [
    `SPLICED COHORT: rows originate from ${segments.length} interrupted segment executions of one immutable composition (${harnessCommit}); full machine-readable custody is disclosed in splice-provenance.json and failure-spend.json accompanying this ledger.`,
    typeof reference.limitations === 'string' ? reference.limitations : '',
  ].filter(Boolean).join(' ').slice(0, 4000);

  const outRows = {
    schemaVersion: 1,
    evidenceClass: 'LIVE',
    manifestDigest: manifest.digest,
    driver,
    modelId: reference.modelId,
    thinkingLevel: reference.thinkingLevel,
    arms: reference.arms,
    rows,
    cacheReceipts: rows.map((row) => receiptBySlot.get(String(row.slotId))).filter(Boolean),
    stopped: complete ? null : 'INCOMPLETE_COHORT',
    cost: { currency: 'USD', derivedTotal, cap },
    usageTotals,
    limitations,
    splice: {
      digest: spliceDigest,
      segments: segments.length,
      failureSpendUsd,
      unresolvedAttempts,
    },
  };

  await mkdir(args.out, { recursive: true });
  await writeFile(path.join(args.out, 'live-rows.json'), JSON.stringify(outRows, null, 2));
  await writeFile(path.join(args.out, 'splice-provenance.json'), JSON.stringify({
    schemaVersion: 1,
    digest: spliceDigest,
    harnessCommit,
    manifestDigest: manifest.digest,
    segments: segments.map((s) => ({ root: s.root, sourceFile: s.sourceFile, index: s.index, manifestDigest: s.file.manifestDigest ?? null })),
    slotSources: Object.fromEntries([...chosen.entries()].map(([slot, entry]) => [slot, entry.segment])),
    doctrine: 'first-exact-execution-per-slot under one immutable composition and frozen cohort; every non-selected attempt disclosed as failure spend',
  }, null, 2));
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
