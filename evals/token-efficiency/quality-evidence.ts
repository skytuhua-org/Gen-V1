import { createHash } from 'node:crypto';
import { z } from 'zod';
import { artifactClarifiedTurn } from './answer-artifact.ts';
import {
  qualityCaseSchema, sealedArmMappingSchema, qualityExecutionSchema,
  type QualityBatchInput, type QualityCase, type QualityExecution, type SealedArmMapping,
} from './quality.ts';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const jsonValue: z.ZodType<unknown> = z.json();
const sha256 = (content: string) => createHash('sha256').update(content).digest('hex');

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value) {
    return `{${Object.keys(value as Record<string, unknown>).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  throw new Error('Evidence contains a non-JSON value');
}

const checkSchema = z.strictObject({
  channel: z.enum(['artifact', 'filesystem', 'host', 'test', 'browser', 'review']),
  key: z.string().min(1).max(200),
  expected: jsonValue,
  critical: z.boolean(),
});
export const qualityEvidenceCaseSchema = z.strictObject({
  id: z.string().min(1).max(200),
  category: z.string().min(1).max(100),
  split: z.enum(['development', 'screening']),
  turns: z.array(z.string()).min(1),
  fixtures: z.record(z.string(), z.string()),
  setup: jsonValue,
  checks: z.array(checkSchema).min(1),
});
export type QualityEvidenceCase = z.infer<typeof qualityEvidenceCaseSchema>;

export const qualityEvidenceSlotSchema = z.strictObject({
  id: z.string().min(1).max(240),
  pairId: z.string().min(1).max(200),
  caseId: z.string().min(1).max(200),
  repetition: z.number().int().min(1),
  arm: z.enum(['baseline', 'candidate']),
  cache: z.enum(['cold', 'warm']),
  fixtureDigest: digest,
  status: z.string().optional(),
});
export type QualityEvidenceSlot = z.infer<typeof qualityEvidenceSlotSchema>;

const captureSchema = z.strictObject({ channel: checkSchema.shape.channel, key: z.string().min(1).max(200), value: jsonValue });
const evidenceSchema = z.strictObject({
  captures: z.array(captureSchema),
  assistantText: z.string().optional(),
});
const usageSchema = z.strictObject({
  normalized: z.strictObject({
    logicalInput: z.number().int().nonnegative().nullable(),
    totalOutput: z.number().int().nonnegative().nullable(),
  }).passthrough(),
  cost: z.strictObject({
    reported: z.number().nonnegative().nullable().optional(),
    reportedCurrency: z.string().nullable().optional(),
    derived: z.number().nonnegative().nullable().optional(),
    derivedCurrency: z.string().nullable().optional(),
    pricingVersion: z.string().nullable().optional(),
  }).passthrough().optional(),
}).passthrough();
export const qualityEvidenceRowSchema = z.strictObject({
  slotId: z.string().min(1).max(240),
  fixtureDigest: digest.optional(),
  harnessCommit: z.string().regex(/^[a-f0-9]{40}$/).optional(),
  execution: z.enum(['SETUP_FAILED', 'FAILED', 'CANCELLED', 'TIMEOUT', 'COMPLETED']),
  evidence: evidenceSchema.optional(),
  usage: z.array(usageSchema).optional(),
  usageCoverage: z.enum(['complete', 'partial', 'unknown']).optional(),
  elapsedMs: z.number().nonnegative().optional(),
}).passthrough();
export type QualityEvidenceRow = z.infer<typeof qualityEvidenceRowSchema>;

export interface QualityEvidencePackagingInput {
  manifestDigest: string;
  rowsManifestDigest: string;
  armCommits: { baseline: string; candidate: string };
  cases: readonly QualityEvidenceCase[];
  slots: readonly QualityEvidenceSlot[];
  rows: readonly QualityEvidenceRow[];
  blindingKey: string;
  largerTaskCategories: readonly string[];
  taskRetries: number;
  /** Final owned workspace text for changed files, keyed by slot then canonical
   * forward-slash relative path. A null file means the path is absent in the
   * final workspace. Text is bounded inside the blind package; the digest and
   * byte count always describe the complete supplied file. */
  artifactFiles?: Readonly<Record<string, Readonly<Record<string, string | null>>>>;
}

const identityReplacements = [
  /\bGen-V1\b/gi,
  /\bstandalone\s+Pi\b/gi,
  /\bcandidate\s+harness\b/gi,
  /\bbaseline\s+harness\b/gi,
] as const;

function sanitizeEvidence(value: unknown, redactions: string[]): unknown {
  if (typeof value === 'string') {
    let text = value;
    for (const pattern of identityReplacements) {
      text = text.replace(pattern, match => {
        redactions.push(match);
        return '[harness]';
      });
    }
    return text;
  }
  if (Array.isArray(value)) return value.map(item => sanitizeEvidence(item, redactions));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, sanitizeEvidence(item, redactions)]));
  }
  return value;
}

function usageTotals(row: QualityEvidenceRow | undefined) {
  if (!row?.usage?.length || row.usageCoverage !== 'complete') return { grossTokens: null, costUsd: null };
  let grossTokens = 0;
  let costUsd = 0;
  let costKnown = true;
  let currency: string | null = null;
  let pricingVersion: string | null = null;
  for (const usage of row.usage) {
    const input = usage.normalized.logicalInput;
    const output = usage.normalized.totalOutput;
    if (input === null || output === null) return { grossTokens: null, costUsd: null };
    grossTokens += input + output;
    const cost = usage.cost;
    if (!cost || cost.derived === null || cost.derived === undefined || !cost.derivedCurrency || !cost.pricingVersion) costKnown = false;
    else {
      if (currency !== null && currency !== cost.derivedCurrency) costKnown = false;
      if (pricingVersion !== null && pricingVersion !== cost.pricingVersion) costKnown = false;
      currency = cost.derivedCurrency;
      pricingVersion = cost.pricingVersion;
      costUsd += cost.derived;
    }
  }
  return { grossTokens, costUsd: costKnown && currency === 'USD' ? costUsd : null };
}

function executionFor(slot: QualityEvidenceSlot, row: QualityEvidenceRow | undefined, taskRetries: number): QualityExecution {
  const totals = usageTotals(row);
  return {
    caseId: slot.caseId,
    pairId: slot.pairId,
    repetition: slot.repetition,
    arm: slot.arm === 'candidate' ? 'candidate' : 'control',
    execution: row?.execution ?? 'NOT_RUN',
    elapsedMs: row?.elapsedMs ?? null,
    grossTokens: totals.grossTokens,
    costUsd: totals.costUsd,
    taskRetries,
    artifactDigest: null,
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function exactTestDescription(check: z.infer<typeof checkSchema>) {
  const text = `Expect ${check.channel}.${check.key} to equal ${canonicalJson(check.expected)}`;
  return text.length <= 500 ? text : `Expect ${check.channel}.${check.key} to equal evidence digest ${sha256(text)}`;
}

function assertArtifactPath(path: string): void {
  const parts = path.split('/');
  if (!path || path.length > 240 || path.includes('\\') || path.startsWith('/') || parts.some(part => !part || part === '.' || part === '..')) {
    throw new Error(`Invalid artifact file path ${path}`);
  }
}

function changedPaths(row: QualityEvidenceRow): string[] {
  const capture = row.evidence?.captures.find(item => item.channel === 'filesystem' && item.key === 'changedPaths');
  if (!capture) return [];
  if (!Array.isArray(capture.value) || capture.value.some(path => typeof path !== 'string')) throw new Error(`Invalid changedPaths capture for ${row.slotId}`);
  return capture.value as string[];
}

function boundedUtf8(text: string, byteLimit: number) {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= byteLimit) return { text, bytes, sha256: sha256(text), truncated: false, omittedUtf8Bytes: 0 };
  let used = 0;
  let end = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8');
    if (used + size > byteLimit) break;
    used += size;
    end += char.length;
  }
  return { text: text.slice(0, end), bytes, sha256: sha256(text), truncated: true, omittedUtf8Bytes: bytes - used };
}

function fileEvidenceSide(text: string | null) {
  if (text === null) return null;
  return boundedUtf8(text, 4000);
}

function artifactFileEvidence(task: QualityEvidenceCase, files: Readonly<Record<string, string | null>>) {
  return Object.entries(files).sort(([left], [right]) => compareText(left, right)).map(([path, finalText]) => {
    assertArtifactPath(path);
    const initialText = Object.prototype.hasOwnProperty.call(task.fixtures, path) ? task.fixtures[path]! : null;
    return { path, initial: fileEvidenceSide(initialText), final: fileEvidenceSide(finalText) };
  });
}

export function packageQualityEvidence(input: QualityEvidencePackagingInput) {
  const tasks = z.array(qualityEvidenceCaseSchema).parse(input.cases);
  const slots = z.array(qualityEvidenceSlotSchema).parse(input.slots);
  const rows = z.array(qualityEvidenceRowSchema).parse(input.rows);
  if (input.manifestDigest !== input.rowsManifestDigest) throw new Error('Live rows do not match the selected manifest digest');
  for (const [arm, commit] of Object.entries(input.armCommits)) if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error(`Invalid ${arm} commit`);
  if (!input.blindingKey) throw new Error('A non-empty blinding key is required');
  if (!Number.isInteger(input.taskRetries) || input.taskRetries < 0) throw new Error('taskRetries must be a nonnegative integer');

  const tasksById = new Map(tasks.map(task => [task.id, task]));
  if (tasksById.size !== tasks.length) throw new Error('Duplicate quality evidence case id');
  const slotIds = new Set<string>();
  const slotsByPair = new Map<string, QualityEvidenceSlot[]>();
  for (const slot of slots) {
    if (slotIds.has(slot.id)) throw new Error(`Duplicate slot id ${slot.id}`);
    slotIds.add(slot.id);
    if (!tasksById.has(slot.caseId)) throw new Error(`Slot references unknown case ${slot.caseId}`);
    slotsByPair.set(slot.pairId, [...slotsByPair.get(slot.pairId) ?? [], slot]);
  }
  const rowsBySlot = new Map<string, QualityEvidenceRow>();
  for (const row of rows) {
    if (!slotIds.has(row.slotId)) throw new Error(`Live row references unknown slot ${row.slotId}`);
    if (rowsBySlot.has(row.slotId)) throw new Error(`Duplicate live row for ${row.slotId}`);
    rowsBySlot.set(row.slotId, row);
  }
  const artifactFiles = input.artifactFiles ?? {};
  for (const [slotId, files] of Object.entries(artifactFiles)) {
    if (!slotIds.has(slotId)) throw new Error(`Artifact files reference unknown slot ${slotId}`);
    for (const path of Object.keys(files)) assertArtifactPath(path);
  }

  const batchCases: QualityCase[] = [];
  const mappings: SealedArmMapping[] = [];
  const executions: QualityExecution[] = [];
  const blindPackages: Record<string, unknown> = {};
  const redactions: { key: string; blindLabel: 'A' | 'B'; matches: string[] }[] = [];
  const largerCategories = new Set(input.largerTaskCategories);

  for (const [pairId, pairSlots] of [...slotsByPair.entries()].sort()) {
    if (pairSlots.length !== 2 || new Set(pairSlots.map(slot => slot.arm)).size !== 2) throw new Error(`Pair ${pairId} does not have exactly one baseline and one candidate slot`);
    const first = pairSlots[0]!;
    if (!pairSlots.every(slot => slot.caseId === first.caseId && slot.repetition === first.repetition)) throw new Error(`Pair ${pairId} mixes cases or repetitions`);
    const task = tasksById.get(first.caseId)!;
    const key = `${first.caseId}/${pairId}/${first.repetition}`;
    batchCases.push({
      caseId: first.caseId,
      clusterId: first.caseId,
      pairId,
      repetition: first.repetition,
      largerTask: largerCategories.has(task.category),
      exactTests: task.checks.map((check, index) => ({
        id: `${index + 1}:${check.channel}.${check.key}`,
        description: exactTestDescription(check),
        critical: check.critical,
      })),
    });

    const assignmentSeed = sha256(`assign:${input.blindingKey}:${key}`);
    const candidateLabel = parseInt(assignmentSeed.slice(0, 2), 16) % 2 === 0 ? 'A' : 'B';
    const controlLabel = candidateLabel === 'A' ? 'B' : 'A';
    const labelForArm = { candidate: candidateLabel, control: controlLabel } as const;
    const packages = {} as SealedArmMapping['packages'];

    for (const slot of pairSlots) {
      const arm = slot.arm === 'candidate' ? 'candidate' : 'control';
      const label = labelForArm[arm];
      const row = rowsBySlot.get(slot.id);
      if (row && row.fixtureDigest && row.fixtureDigest !== slot.fixtureDigest) throw new Error(`Fixture digest mismatch for ${slot.id}`);
      if (row?.harnessCommit && row.harnessCommit !== input.armCommits[slot.arm]) throw new Error(`Harness commit mismatch for ${slot.id}`);
      const execution = executionFor(slot, row, input.taskRetries);
      const redacted: string[] = [];
      let artifact: unknown = null;
      let evidencePackage: unknown = null;
      let artifactDigest: string | null = null;
      let evidenceDigest: string | null = null;
      if (row?.execution === 'COMPLETED' && row.evidence) {
        const sortedCaptures = [...row.evidence.captures].sort((left, right) =>
          compareText(left.channel, right.channel) || compareText(left.key, right.key));
        const suppliedFiles = artifactFiles[slot.id] ?? {};
        const missingFileEvidence = changedPaths(row).filter(path => !Object.prototype.hasOwnProperty.call(suppliedFiles, path));
        if (missingFileEvidence.length) throw new Error(`Missing final artifact file evidence for ${slot.id}: ${missingFileEvidence.join(', ')}`);
        artifact = sanitizeEvidence({
          assistantText: row.evidence.assistantText ?? null,
          captures: sortedCaptures,
          changedFiles: artifactFileEvidence(task, suppliedFiles),
        }, redacted);
        artifactDigest = sha256(canonicalJson(artifact));
        evidencePackage = {
          version: 'gen-v1-blind-quality-evidence-v1',
          caseId: slot.caseId,
          pairId,
          repetition: slot.repetition,
          blindLabel: label,
          task: {
            category: task.category,
            split: task.split,
            turns: task.turns.map((turn, index) => artifactClarifiedTurn(task, turn, index)),
            exactTests: task.checks,
          },
          artifactDigest,
          artifact,
        };
        evidenceDigest = sha256(canonicalJson(evidencePackage));
        blindPackages[`${key}/${label}`] = evidencePackage;
      }
      execution.artifactDigest = artifactDigest;
      executions.push(execution);
      packages[label] = { artifactDigest, evidenceDigest };
      if (redacted.length) redactions.push({ key, blindLabel: label, matches: redacted });
    }

    const mapping = { A: labelForArm.candidate === 'A' ? 'candidate' as const : 'control' as const, B: labelForArm.candidate === 'B' ? 'candidate' as const : 'control' as const };
    mappings.push({
      caseId: first.caseId,
      pairId,
      repetition: first.repetition,
      mapping,
      packages,
      sealDigest: sha256(`seal:${input.blindingKey}:${canonicalJson({ key, mapping, packages })}`),
    });
  }

  const batch: QualityBatchInput = {
    cases: z.array(qualityCaseSchema).parse(batchCases),
    scores: [],
    mappings: z.array(sealedArmMappingSchema).parse(mappings),
    executions: z.array(qualityExecutionSchema).parse(executions),
  };
  return {
    batch,
    blindPackages: Object.fromEntries(Object.entries(blindPackages).sort(([left], [right]) => compareText(left, right))),
    redactions,
    summary: {
      pairs: batchCases.length,
      executions: executions.length,
      completedExecutions: executions.filter(row => row.execution === 'COMPLETED').length,
      notRunExecutions: executions.filter(row => row.execution === 'NOT_RUN').length,
      missingArtifacts: executions.filter(row => row.execution === 'COMPLETED' && row.artifactDigest === null).length,
      redactedEvidenceRows: redactions.length,
    },
  };
}
