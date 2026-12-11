import { z } from 'zod';
import { Sha256Hex } from '../../packages/contracts/hashing.ts';
import type { Service } from '../../packages/core/service.ts';
import { HarnessError } from '../../packages/contracts/index.ts';
import { sha256Hex as sha } from '../../packages/core/hash.ts';
import { approvalSchema, type ApprovalV1 } from '../../packages/contracts/tool-effects.ts';
import { codeIntelligenceProblemRecordSchema, type CodeDiagnostic, type DiagnosticObservationV1 } from '../../packages/contracts/code-intelligence.ts';

export const codeIntelligenceIdentifier = z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/);

export interface DiagnosticRecordV1 {
  version: 1;
  id: string;
  projectId: string;
  threadId: string | null;
  path: string;
  relativePath: string;
  operationId: string | null;
  observation: DiagnosticObservationV1;
  introduced: CodeDiagnostic[];
  existing: CodeDiagnostic[];
  recordedAt: string;
}

export interface PreviewOperationV1 {
  version: 1;
  operationId: string;
  previewId: string;
  projectId: string;
  threadId: string;
  path: string;
  proposedDigest: string;
  createdAt: string;
}

const diagnosticRecordKind = 'codeIntelligenceObservation';
const previewOperationKind = 'codeIntelligencePreviewOperation';
export const fileReplaceSchemaDigest = sha('file_replace_prepare:{files:[{path,content}]}');
const invalidCodeIntelligenceState = (): never => { throw new HarnessError('CODE_INTELLIGENCE_STORE_INVALID', 'Durable code intelligence state is invalid.'); };
function codeIntelligenceRow(store: Service['store'], kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  if (!row) return null;
  try { return { threadId: row.threadId, value: JSON.parse(row.body) }; }
  catch { return invalidCodeIntelligenceState(); }
}
function checkedCodeIntelligenceState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidCodeIntelligenceState();
  return parsed.data as T;
}
const diagnosticRecordEvidenceSchema = codeIntelligenceProblemRecordSchema.extend({
  version: z.literal(1), projectId: codeIntelligenceIdentifier, threadId: codeIntelligenceIdentifier.nullable(), path: z.string().min(1).max(4096),
});
function checkedDiagnosticRecord(value: unknown, id: string, custody: string | null): DiagnosticRecordV1 {
  const record = checkedCodeIntelligenceState(diagnosticRecordEvidenceSchema, value) as unknown as DiagnosticRecordV1;
  if (record.id !== id || record.threadId !== custody) invalidCodeIntelligenceState();
  return record;
}
export function storedDiagnosticRecord(store: Service['store'], id: string): DiagnosticRecordV1 | null {
  const row = codeIntelligenceRow(store, diagnosticRecordKind, id);
  return row ? checkedDiagnosticRecord(row.value, id, row.threadId) : null;
}
export function recordDiagnosticObservation(store: Service['store'], record: DiagnosticRecordV1): void {
  store.internal('code-intelligence.observation.recorded', record.threadId, () => {
    store.put(diagnosticRecordKind, record.id, record.threadId, record);
    const rows = scanDiagnosticRecords(store, record.projectId)
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
    for (const stale of rows.slice(200)) store.remove(diagnosticRecordKind, stale.id);
    return { id: record.id };
  });
}
export function scanDiagnosticRecords(store: Service['store'], projectId: string): DiagnosticRecordV1[] {
  return (store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(diagnosticRecordKind) as { id: string; threadId: string | null; body: string }[]).flatMap(row => {
    let value: unknown;
    try { value = JSON.parse(row.body); }
    catch { invalidCodeIntelligenceState(); }
    // `projectId` is the diagnostic ownership boundary; `threadId` is only
    // attribution. Rows validly owned by another project are outside this scan,
    // while missing/malformed ownership remains fail-closed evidence.
    const attribution = z.looseObject({ projectId: codeIntelligenceIdentifier }).safeParse(value);
    if (attribution.success && attribution.data.projectId !== projectId) return [];
    return [checkedDiagnosticRecord(value, row.id, row.threadId)];
  });
}
const previewOperationEvidenceSchema = z.strictObject({
  version: z.literal(1), operationId: codeIntelligenceIdentifier, previewId: codeIntelligenceIdentifier, projectId: codeIntelligenceIdentifier, threadId: codeIntelligenceIdentifier,
  path: z.string().min(1).max(4096), proposedDigest: Sha256Hex, createdAt: z.string().max(64),
});
function checkedPreviewOperation(value: unknown, operationId: string, custody: string | null): PreviewOperationV1 {
  const link = checkedCodeIntelligenceState(previewOperationEvidenceSchema, value) as PreviewOperationV1;
  if (link.operationId !== operationId || link.threadId !== custody) invalidCodeIntelligenceState();
  return link;
}
export function storePreviewOperation(store: Service['store'], record: PreviewOperationV1): void {
  store.internal('code-intelligence.preview.prepared', record.threadId, () => {
    store.put(previewOperationKind, record.operationId, record.threadId, record);
    return { operationId: record.operationId };
  });
}
export function storedPreviewOperation(store: Service['store'], operationId: string): PreviewOperationV1 | null {
  const row = codeIntelligenceRow(store, previewOperationKind, operationId);
  return row ? checkedPreviewOperation(row.value, operationId, row.threadId) : null;
}
export function storedApproval(store: Service['store'], approvalId: string): ApprovalV1 | null {
  const row = codeIntelligenceRow(store, 'approval', approvalId);
  if (!row) return null;
  const approval = checkedCodeIntelligenceState(approvalSchema, row.value);
  if (approval.approvalId !== approvalId || row.threadId !== approval.owner.threadId) invalidCodeIntelligenceState();
  return approval;
}
