import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { Sha256Hex } from '../contracts/hashing.ts';
import { HarnessError } from "../contracts/index.ts";
import { sha256Hex } from "../core/hash.ts";
import type { Store } from "../storage/store.ts";
import { checkedDurableState, durableStateRow, durableStateRows } from "../storage/durable-rows.ts";
import {
  checkpointScopeSchema,
  editReceiptV1Schema,
  type CheckpointScope,
  type EditReceiptV1,
} from "../contracts/workspace-checkpoints.ts";
import { readEditJournalBlob, writeEditJournalBlob } from "./edit-journal-blobs.ts";
import { editJournalHunkAttribution, type EditJournalAttribution, type StoredEditJournalReceipt } from "./edit-journal-attribution.ts";

// M08 provenance journal. Receipts are append-only Store entities written from
// synchronous Store.internal callbacks — the host stays the sole SQLite writer
// and no receipt writer ever awaits inside a projection callback. A structured
// (approved) edit records a prepared marker before the write and the proven
// receipt only after the write is confirmed. Existing process-window and
// unattributed receipts remain evidence, without proving who authored a line.
// Two agents editing the same path keep independent receipts.


const EDIT_JOURNAL_KIND = "workspaceEditReceipt" as const;
const EDIT_JOURNAL_PREPARED_KIND = "workspaceEditPrepared" as const;

export const sha256hex = sha256Hex;

type StoredReceipt = StoredEditJournalReceipt;

interface PreparedEdit {
  version: 1;
  invocationId: string;
  owner: CheckpointScope;
  repositoryId: string;
  path: string;
  beforeDigest: string | null;
  createdAt: string;
}

const ownerParse = (owner: CheckpointScope) => checkpointScopeSchema.parse(owner);

/** Stable scope binding: digests the exact worktree/family identity a receipt names. */
export function checkpointScope(input: {
  projectId: string;
  threadId: string | null;
  workingCopyId: string | null;
  binding: unknown;
}): CheckpointScope {
  const scope = {
    projectId: input.projectId,
    threadId: input.threadId,
    workingCopyId: input.workingCopyId,
    binding: sha256hex(JSON.stringify(input.binding)),
  };
  return checkpointScopeSchema.parse(scope);
}

/** Host-computed checkpoint owner for a thread's managed binding. Routes and
 *  the operation pipeline must agree on the digested binding material. */
export function workspaceOwnerScope(
  projectId: string,
  threadId: string | undefined,
  workspace: { id: string; path: string; gitDirectory?: string | null; identity?: unknown } | undefined,
): CheckpointScope {
  return checkpointScope({
    projectId,
    threadId: threadId ?? null,
    workingCopyId: workspace?.id ?? null,
    binding: {
      path: workspace?.path ?? null,
      workingCopyId: workspace?.id ?? null,
      gitDirectory: workspace?.gitDirectory ?? null,
      identity: workspace?.identity ?? null,
    },
  });
}

const preparedSchema = z.strictObject({
  version: z.literal(1),
  invocationId: z.string().min(1).max(200),
  owner: checkpointScopeSchema,
  repositoryId: z.string().min(1).max(200),
  path: z.string().min(1).max(1024),
  beforeDigest: Sha256Hex.nullable(),
  createdAt: z.iso.datetime(),
});
const storedPreparedSchema = preparedSchema.extend({ consumed: z.unknown().optional() });
const storedReceiptSchema = editReceiptV1Schema.extend({ journalId: z.string().min(1).max(200) });
const ownedStateSchema = z.looseObject({ owner: z.unknown() });

function invalidEditJournalState(): never {
  throw new HarnessError("EDIT_JOURNAL_STORE_INVALID", "Durable edit journal state is invalid.");
}
function checkedEditJournalState<T>(schema: z.ZodType<T>, value: unknown): T {
  return checkedDurableState(schema, value, invalidEditJournalState);
}
function storedPreparedEdit(store: Store, key: string): (PreparedEdit & { consumed?: unknown }) | null {
  const row = durableStateRow(store, EDIT_JOURNAL_PREPARED_KIND, key, invalidEditJournalState);
  if (!row) return null;
  const marker = checkedEditJournalState(storedPreparedSchema, row.value);
  if (marker.invocationId + "|" + marker.path !== key || row.threadId !== marker.owner.threadId) invalidEditJournalState();
  return marker;
}
function storedReceiptRows(store: Store, scope: CheckpointScope): StoredReceipt[] {
  return durableStateRows(store, EDIT_JOURNAL_KIND, invalidEditJournalState).flatMap(row => {
    const parsed = storedReceiptSchema.safeParse(row.value);
    if (!parsed.success) {
      const owned = ownedStateSchema.safeParse(row.value);
      const owner = owned.success ? checkpointScopeSchema.safeParse(owned.data.owner) : null;
      if (row.threadId === scope.threadId || (owner?.success && sameScope(owner.data, scope))) invalidEditJournalState();
      return [];
    }
    const receipt = parsed.data;
    if (!sameScope(receipt.owner, scope) && row.threadId !== scope.threadId) return [];
    if (receipt.journalId !== row.id || row.threadId !== receipt.owner.threadId) invalidEditJournalState();
    return [receipt];
  });
}
function storedPreparedRows(store: Store, scope: CheckpointScope): (PreparedEdit & { consumed?: unknown })[] {
  return durableStateRows(store, EDIT_JOURNAL_PREPARED_KIND, invalidEditJournalState).flatMap(row => {
    const parsed = storedPreparedSchema.safeParse(row.value);
    if (!parsed.success) {
      const owned = ownedStateSchema.safeParse(row.value);
      const owner = owned.success ? checkpointScopeSchema.safeParse(owned.data.owner) : null;
      if (row.threadId === scope.threadId || (owner?.success && sameScope(owner.data, scope))) invalidEditJournalState();
      return [];
    }
    const marker = parsed.data;
    if (!sameScope(marker.owner, scope) && row.threadId !== scope.threadId) return [];
    if (marker.invocationId + "|" + marker.path !== row.id || row.threadId !== marker.owner.threadId) invalidEditJournalState();
    return [marker];
  });
}

const sameScope = (a: CheckpointScope, b: CheckpointScope) =>
  a.projectId === b.projectId && a.threadId === b.threadId && a.workingCopyId === b.workingCopyId && a.binding === b.binding;

export class EditJournal {
  constructor(private readonly store: Store) {}

  private get blobRoot() {
    return join(this.store.dataDir, "journal-blobs");
  }

  writeBlob(data: Buffer): string {
    return writeEditJournalBlob(this.blobRoot, data, (ref) => {
      // Redundant-publication probe for the blob writer's accept path. Mirrors
      // the collector's journal reference shape; malformed rows skip
      // conservatively - a missed reference only fails a redundant write
      // honestly, never corrupts custody.
      for (const row of this.store.all<{ boundedBlobRefs?: unknown; beforeDigest?: unknown; afterDigest?: unknown }>("workspaceEditReceipt")) {
        if (row.beforeDigest === ref || row.afterDigest === ref) return true;
        if (Array.isArray(row.boundedBlobRefs) && row.boundedBlobRefs.some((entry) => (entry as { ref?: unknown }).ref === ref)) return true;
      }
      return false;
    });
  }

  readBlob(ref: string): Buffer | null {
    return readEditJournalBlob(this.blobRoot, ref);
  }

  /** A prepared marker survives a crash between admission and the confirmed write. */
  prepareStructuredEdit(input: {
    invocationId: string;
    owner: CheckpointScope;
    repositoryId: string;
    path: string;
    beforeDigest: string | null;
  }): PreparedEdit {
    const prepared: PreparedEdit = preparedSchema.parse({
      version: 1,
      invocationId: input.invocationId,
      owner: ownerParse(input.owner),
      repositoryId: input.repositoryId,
      path: input.path,
      beforeDigest: input.beforeDigest,
      createdAt: new Date().toISOString(),
    });
    this.store.internal("workspace.edit.prepare", input.owner.threadId, () => {
      this.store.put(EDIT_JOURNAL_PREPARED_KIND, prepared.invocationId + "|" + prepared.path, prepared.owner.threadId, prepared);
    });
    return prepared;
  }

  /** Append after a confirmed write. before/after bytes are captured only through approved file access upstream. */
  recordProvenEdit(input: {
    invocationId: string;
    owner: CheckpointScope;
    workspaceIdentity: string;
    repositoryId: string;
    path: string;
    beforeIdentity: { dev: string; ino: string } | null;
    beforeDigest: string | null;
    afterDigest: string;
    boundedBlobRefs?: EditReceiptV1["boundedBlobRefs"];
  }): EditReceiptV1 {
    const receipt = this.append({
      version: 1,
      invocationId: input.invocationId,
      owner: ownerParse(input.owner),
      workspaceIdentity: input.workspaceIdentity,
      repositoryId: input.repositoryId,
      path: input.path,
      beforeIdentity: input.beforeIdentity,
      beforeDigest: input.beforeDigest,
      afterDigest: input.afterDigest,
      boundedBlobRefs: input.boundedBlobRefs ?? [],
      attribution: "STRUCTURED_EDIT_PROVED",
      createdAt: new Date().toISOString(),
    });
    this.store.internal("workspace.edit.prepared.consumed", input.owner.threadId, () => {
      const marker = storedPreparedEdit(this.store, input.invocationId + "|" + input.path);
      if (marker && marker.invocationId === input.invocationId && marker.path === input.path)
        this.store.put(EDIT_JOURNAL_PREPARED_KIND, marker.invocationId + "|" + marker.path, marker.owner.threadId, { ...marker, consumed: receipt });
    });
    return receipt;
  }

  private append(receipt: EditReceiptV1): EditReceiptV1 {
    const stored: StoredReceipt = { ...editReceiptV1Schema.parse(receipt), journalId: "receipt-" + randomUUID() };
    this.store.internal("workspace.edit.receipt", receipt.owner.threadId, () => {
      this.store.put(EDIT_JOURNAL_KIND, stored.journalId, stored.owner.threadId, stored);
    });
    const { journalId: _internal, ...external } = stored;
    void _internal;
    return external;
  }

  /** Conflicting receipts from different invocations stay independent and in order. */
  receipts(owner: CheckpointScope, filter?: { path?: string; repositoryId?: string }): StoredReceipt[] {
    const scope = ownerParse(owner);
    return storedReceiptRows(this.store, scope)
      .filter(
        (entry) =>
          sameScope(entry.owner, scope) &&
          (!filter?.path || entry.path === filter.path) &&
          (!filter?.repositoryId || entry.repositoryId === filter.repositoryId),
      );
  }

  /** Prepared markers never consumed by a confirmed write are recovery evidence. */
  pendingPrepared(owner: CheckpointScope): PreparedEdit[] {
    const scope = ownerParse(owner);
    return storedPreparedRows(this.store, scope)
      .filter((entry) => sameScope(entry.owner, scope) && entry.consumed === undefined);
  }

  /** Best-effort attribution of a path for review: the newest receipt decides. */
  attribution(owner: CheckpointScope, path: string): "proven" | "process-window" | "unattributed" {
    const entries = this.receipts(owner, { path });
    if (!entries.length) return "unattributed";
    const last = entries[entries.length - 1];
    if (last.attribution === "STRUCTURED_EDIT_PROVED") return "proven";
    if (last.attribution === "PROCESS_WINDOW_ONLY") return "process-window";
    return "unattributed";
  }

  hunkAttribution(owner: CheckpointScope, path: string, liveBytes: Buffer | null, headBytes: Buffer | null, change: { removed: Map<number, string>; added: Set<number> } | null = null, claims: Map<string, Set<number>> = new Map<string, Set<number>>(), reservedRemoved: Set<number> = new Set<number>()): EditJournalAttribution {
    return editJournalHunkAttribution(this.receipts(owner, { path }), liveBytes, headBytes, (ref) => this.readBlob(ref), change, claims, reservedRemoved);
  }

  requireOwned(owner: CheckpointScope, scope: CheckpointScope): void {
    if (!sameScope(owner, scope)) throw new HarnessError("CAPABILITY_DENIED", "The journal scope does not match the admitted owner.");
  }
}
