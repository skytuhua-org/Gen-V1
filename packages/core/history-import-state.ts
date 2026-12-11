import { z } from 'zod';
import { HarnessError } from '../contracts/index.ts';
import {
  importIndexV1Schema,
  importReceiptV1Schema,
  importStagingV1Schema,
  type ImportIndexV1,
  type ImportReceiptV1,
  type ImportStagingV1,
} from '../contracts/session-branch.ts';
import { digest, type Store } from '../storage/store.ts';
import { checkedDurableState, durableStateRow } from '../storage/durable-rows.ts';

/* Durable import rows decide staging custody, receipt dedupe and commit recovery.
 * Validate exact owner/key custody before imported historical content can be
 * reused or published. */
function invalidImportState(): never { throw new HarnessError('IMPORT_STORE_INVALID', 'Durable import state is invalid.'); }
function checkedImportState<T>(schema: z.ZodType<T>, value: unknown): T {
  return checkedDurableState(schema, value, invalidImportState);
}
function importValue(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  return durableStateRow(store, kind, id, invalidImportState);
}
const legacyStagingSchema = importStagingV1Schema.extend({ scrubbed: z.boolean().optional() });
export type StoredImportStaging = Omit<ImportStagingV1, 'scrubbed'> & { scrubbed?: boolean };
export interface ImportOwner { threadId: string; projectId: string | null }
// The durable owner is the exact destination thread plus its project at
// commit time. Hashing the pair keeps ownerKey bounded for every schema-valid
// thread/project id and prevents same-project threads from observing or
// reusing one another's receipts.
export const importOwnerKey = (owner: ImportOwner): string => digest(['archive-owner-v1', owner.threadId, owner.projectId]);
export const receiptIdFor = (ownerKey: string, contentDigest: string) => `${ownerKey}:${contentDigest}`;
export function storedImportStaging(store: Store, importId: string): StoredImportStaging | null {
  const row = importValue(store, 'importStaging', importId);
  if (!row) return null;
  const staging = checkedImportState(legacyStagingSchema, row.value);
  if (staging.importId !== importId || staging.owner.threadId !== row.threadId || staging.ownerKey !== importOwnerKey(staging.owner)) invalidImportState();
  return staging;
}
export function storedImportReceipt(store: Store, receiptId: string): ImportReceiptV1 | null {
  const row = importValue(store, 'importReceipt', receiptId);
  if (!row) return null;
  const receipt = checkedImportState(importReceiptV1Schema, row.value);
  if (receipt.receiptId !== receiptId || receipt.threadId !== row.threadId || receipt.receiptId !== receiptIdFor(receipt.ownerKey, receipt.digest)) invalidImportState();
  return receipt;
}
export function storedImportIndex(store: Store, importId: string, ownerThreadId: string): ImportIndexV1 | null {
  const row = importValue(store, 'importIndex', importId);
  if (!row) return null;
  const index = checkedImportState(importIndexV1Schema, row.value);
  if (index.importId !== importId || row.threadId !== ownerThreadId) invalidImportState();
  return index;
}
