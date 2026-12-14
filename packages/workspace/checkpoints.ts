import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { HarnessError } from "../contracts/index.ts";
import { readBoundFile, withPathGuard } from "../core/file-access.ts";
import type { Store } from "../storage/store.ts";
import {
  CHECKPOINT_V1_LIMITS,
  checkpointPathSchema,
  checkpointScopeSchema,
  checkpointV1Schema,
  provisionManifestV1Schema,
  repositoryGroupV1Schema,
  type CheckpointScope,
  type CheckpointV1,
  type ProvisionManifestV1,
  type RepositoryGroupV1,
} from "../contracts/workspace-checkpoints.ts";
import { sha256hex } from "./edit-journal.ts";
import { CheckpointBlobStore } from "./checkpoint-blobs.ts";
import { unifiedDiff } from "./checkpoint-diff.ts";
import { CheckpointRestoreService } from "./checkpoint-restore.ts";
import { exclusionReason, secretPathName } from "./checkpoint-policy.ts";
export { secretPathName } from "./checkpoint-policy.ts";
import {
  CHECKPOINT_KIND,
  REPOSITORY_RECIPE_KIND,
  checkpointEvidence,
  checkpointEvidenceScan,
  checkpointRow,
  checkedCheckpointEvidence,
  repositoryRecipeEvidenceSchema,
  invalidCheckpointState,
  type StoredCheckpoint,
  type StoredRestorePlan,
} from "./checkpoint-state.ts";

export { unifiedDiff };
export type { StoredCheckpoint, StoredRestorePlan } from "./checkpoint-state.ts";

// M08 file checkpoints and restores. Checkpoints capture exact bytes of
// approved text/code files through the path guard into a private blob store;
// excluded files stay visible as outside coverage. Restore is a separate
// protocol — never a widening of the read-only adapter — that requires the
// exact checkpoint, selected paths, a pre-restore checkpoint and an approval
// id, then writes per-file only when the preimage still matches. A conflict
// rolls back only bytes that still equal the written image; anything else is
// PARTIAL_RECOVERY_REQUIRED. No restore path ever touches Git refs or remotes.

// Adapter-visible cap: the frozen web contract lists at most 100 files.
const ADAPTER_FILE_CAP = 100;
const REVIEW_TTL_MS = 10 * 60 * 1000;

const now = () => new Date().toISOString();

async function digestGuardedFile(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  await withPathGuard([{ path, leaf: true, readOnly: true }], signal, async () => {
    for await (const chunk of createReadStream(path)) hash.update(chunk);
  });
  return hash.digest("hex");
}

export class CheckpointService {
  private readonly blobs: CheckpointBlobStore;
  private readonly restore: CheckpointRestoreService;

  constructor(private readonly store: Store) {
    this.blobs = new CheckpointBlobStore(store.dataDir);
    this.restore = new CheckpointRestoreService({
      store,
      blobs: this.blobs,
      checkpoint: (scope, checkpointId) => this.checkpoint(scope, checkpointId),
      createPreRestore: input => this.create(input),
    });
  }

  private checkpoints(owner: CheckpointScope): StoredCheckpoint[] {
    const scope = checkpointScopeSchema.parse(owner);
    return checkpointEvidenceScan(this.store, scope)
      .filter(
        (entry) =>
          entry.scope.projectId === scope.projectId &&
          entry.scope.threadId === scope.threadId &&
          entry.scope.workingCopyId === scope.workingCopyId &&
          entry.scope.binding === scope.binding,
      );
  }

  private checkpoint(owner: CheckpointScope, checkpointId: string): StoredCheckpoint {
    const entry = checkpointEvidence(this.store, checkpointId);
    if (!entry || entry.scope.projectId !== owner.projectId || entry.scope.threadId !== owner.threadId || entry.scope.workingCopyId !== owner.workingCopyId || entry.scope.binding !== owner.binding)
      throw new HarnessError("NOT_FOUND", "Checkpoint is unavailable for this owner.");
    return entry;
  }

  /** Admit one captured file: exclusion policy first, then the cumulative byte
   *  budget, then the blob write. Shared by create() and createFromBytes(). */
  private async admitBytes(
    item: { path: string; data: Buffer; identity: { dev: string; ino: string } | null },
    admission: { total: number; files: CheckpointV1["files"]; exclusions: CheckpointV1["exclusions"] },
    signal: AbortSignal,
  ): Promise<void> {
    const reason = exclusionReason(item.path, item.data, item.data.length);
    if (reason) { admission.exclusions.push({ path: item.path, reason }); return; }
    admission.total += item.data.length;
    if (admission.total > CHECKPOINT_V1_LIMITS.totalBytes) { admission.exclusions.push({ path: item.path, reason: "too_large" }); return; }
    const digest = sha256hex(item.data);
    const blobRef = await this.blobs.write(item.data, signal, async (ref) => {
      // Redundant-publication probe for the blob writer's accept path: true when
      // any stored checkpoint row already references this digest. Malformed rows
      // are skipped conservatively - a missed reference only fails a redundant
      // write honestly, never corrupts custody.
      for (const row of this.store.all<{ retention?: unknown; files?: unknown }>("workspaceCheckpoint")) {
        if (row.retention !== "AVAILABLE" && row.retention !== "MISSING") continue;
        if (Array.isArray(row.files) && row.files.some((file) => (file as { blobRef?: unknown }).blobRef === ref)) return true;
      }
      return false;
    });
    admission.files.push({ path: item.path, identity: item.identity, digest, blobRef });
  }

  /** Assemble the bounded stored record from admitted files and exclusions, then
   *  persist it under the owner's thread. Shared by create() and createFromBytes(). */
  private persistCheckpoint(
    owner: CheckpointScope,
    files: CheckpointV1["files"],
    exclusions: CheckpointV1["exclusions"],
    label: string | undefined,
    provenance: StoredCheckpoint["provenance"] | undefined,
  ): StoredCheckpoint {
    if (files.length + exclusions.length > ADAPTER_FILE_CAP)
      throw new HarnessError("RESOURCE_LIMIT", `Checkpoints list at most ${ADAPTER_FILE_CAP} files for the review surface.`);
    const stored: StoredCheckpoint = {
      ...checkpointV1Schema.parse({
        version: 1,
        id: "chk-" + randomUUID(),
        scope: owner,
        sourceCut: sha256hex(JSON.stringify([owner.binding, files.map((file) => [file.path, file.digest]), exclusions])),
        createdAt: now(),
        files,
        exclusions,
        retention: "AVAILABLE",
      }),
      label: label ?? "Checkpoint",
      provenance: provenance ?? { kind: "guarded_write", operationId: "chk-" + randomUUID() },
      expiresAt: null,
    };
    this.store.internal("workspace.checkpoint.created", owner.threadId, () => {
      this.store.put(CHECKPOINT_KIND, stored.id, owner.threadId, stored);
    });
    return stored;
  }

  /** Capture the listed project-relative paths under root through a read-only guard. */
  async create(input: {
    owner: CheckpointScope;
    root: string;
    paths: string[];
    label?: string;
    provenance?: StoredCheckpoint["provenance"];
    signal?: AbortSignal;
  }): Promise<StoredCheckpoint> {
    const owner = checkpointScopeSchema.parse(input.owner);
    const signal = input.signal ?? new AbortController().signal;
    const admission = { total: 0, files: [] as CheckpointV1["files"], exclusions: [] as CheckpointV1["exclusions"] };
    const paths = [...new Set(input.paths)];
    if (paths.length > CHECKPOINT_V1_LIMITS.files) throw new HarnessError("RESOURCE_LIMIT", `Checkpoints capture at most ${CHECKPOINT_V1_LIMITS.files} files.`);
    await withPathGuard([{ path: input.root, leaf: false }], signal, async () => {
      for (const path of paths) {
        if (admission.exclusions.length >= CHECKPOINT_V1_LIMITS.exclusions) break;
        const target = join(input.root, ...path.split("/"));
        let data: Buffer | null = null;
        let size = 0;
        let dev: string | null = null;
        let ino: string | null = null;
        try {
          const info = await lstat(target, { bigint: true });
          if (info.isSymbolicLink() || !info.isFile()) {
            admission.exclusions.push({ path, reason: "unsupported" });
            continue;
          }
          size = Number(info.size);
          dev = String(info.dev);
          ino = String(info.ino);
          const reason = exclusionReason(path, null, size);
          if (reason) {
            admission.exclusions.push({ path, reason });
            continue;
          }
          data = await readBoundFile(target, CHECKPOINT_V1_LIMITS.fileBytes + 1, { dev: String(info.dev), ino: String(info.ino), size: Number(info.size) });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            admission.exclusions.push({ path, reason: "unsupported" });
            continue;
          }
          throw error;
        }
        await this.admitBytes({ path, data, identity: dev && ino ? { dev, ino } : null }, admission, signal);
      }
    });
    return this.persistCheckpoint(owner, admission.files, admission.exclusions, input.label, input.provenance);
  }

  /** Record a checkpoint from bytes the caller already bound (e.g. a preimage
   *  captured inside an approved write, where the file is about to change).
   *  Same limits and exclusion rules as create(); no filesystem read. */
  async createFromBytes(input: {
    owner: CheckpointScope;
    files: { path: string; data: Buffer; identity?: { dev: string; ino: string } | null }[];
    label?: string;
    provenance?: StoredCheckpoint["provenance"];
    signal?: AbortSignal;
  }): Promise<StoredCheckpoint> {
    const owner = checkpointScopeSchema.parse(input.owner);
    const signal = input.signal ?? new AbortController().signal;
    if (input.files.length > CHECKPOINT_V1_LIMITS.files) throw new HarnessError("RESOURCE_LIMIT", `Checkpoints capture at most ${CHECKPOINT_V1_LIMITS.files} files.`);
    const admission = { total: 0, files: [] as CheckpointV1["files"], exclusions: [] as CheckpointV1["exclusions"] };
    for (const item of input.files) {
      checkpointPathSchema.parse(item.path);
      await this.admitBytes({ path: item.path, data: item.data, identity: item.identity ?? null }, admission, signal);
    }
    return this.persistCheckpoint(owner, admission.files, admission.exclusions, input.label, input.provenance);
  }

  private adapterCheckpoint(entry: StoredCheckpoint, signal: AbortSignal) {
    void signal;
    return {
      id: entry.id,
      createdAt: entry.createdAt,
      label: entry.label,
      provenance: entry.provenance,
      fileCount: entry.files.length + entry.exclusions.length,
      capturedCount: entry.files.length,
      excludedCount: entry.exclusions.length,
      retention: entry.retention,
      sourceCut: entry.sourceCut,
      revision: entry.sourceCut,
      expiresAt: entry.expiresAt,
    };
  }

  async list(owner: CheckpointScope, options: { cursor?: string; signal?: AbortSignal } = {}) {
    const signal = options.signal ?? new AbortController().signal;
    const entries = this.checkpoints(owner).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    let start = 0;
    if (options.cursor) {
      // The cursor is bound to the exact owner and the snapshot it pages: it
      // carries the resume position plus the id of the newest entry when it
      // was issued. Anything else — invented, malformed, foreign or stale —
      // fails closed instead of serving a shifted page.
      const match = /^(\d+):(.+)$/.exec(options.cursor);
      const position = match ? Number(match[1]) : NaN;
      const head = match?.[2];
      if (!match || !Number.isSafeInteger(position) || entries[0]?.id !== head || position > entries.length)
        throw new HarnessError("REVISION_CHANGED", "Checkpoint listing changed; restart pagination from the first page.");
      start = position;
    }
    const page = entries.slice(start, start + 50);
    // Refresh retention for the page: a missing blob demotes the checkpoint.
    for (const entry of page) {
      if (entry.retention === "AVAILABLE" && (entry.expiresAt ? Date.parse(entry.expiresAt) <= Date.now() : false)) this.demote(entry, "EXPIRED");
    }
    return {
      owner,
      items: page.map((entry) => this.adapterCheckpoint(entry, signal)),
      nextCursor: start + 50 < entries.length ? `${start + 50}:${entries[0]!.id}` : null,
    };
  }

  private demote(entry: StoredCheckpoint, retention: StoredCheckpoint["retention"]) {
    if (entry.retention === retention) return;
    this.store.internal("workspace.checkpoint.retention", entry.scope.threadId, () => {
      const latest = checkpointEvidence(this.store, entry.id);
      if (latest && latest.retention !== retention) this.store.put(CHECKPOINT_KIND, entry.id, entry.scope.threadId, { ...latest, retention });
    });
  }

  async detail(owner: CheckpointScope, checkpointId: string, options: { signal?: AbortSignal } = {}) {
    const signal = options.signal ?? new AbortController().signal;
    const entry = this.checkpoint(owner, checkpointId);
    const files = [
      ...entry.files.map((file) => ({
        path: file.path,
        targetHash: file.digest,
        bytes: 0,
        restorable: entry.retention === "AVAILABLE",
        reason: null as "binary" | "too_large" | "unsupported" | null,
      })),
      ...entry.exclusions.map((exclusion) => ({
        path: exclusion.path,
        targetHash: null,
        bytes: 0,
        restorable: false,
        reason: (exclusion.reason === "secret" ? "unsupported" : exclusion.reason) as "binary" | "too_large" | "unsupported",
      })),
    ];
    // Load blob sizes for real bytes where cheap.
    for (const row of files) {
      const file = entry.files.find((candidate) => candidate.path === row.path);
      if (!file) continue;
      const blob = await this.blobs.read(file.blobRef, signal);
      row.bytes = blob?.length ?? 0;
      if (blob === null) this.demote(entry, "MISSING");
    }
    return { owner, checkpoint: this.adapterCheckpoint(entry, signal), files };
  }

  async review(owner: CheckpointScope, checkpointId: string, input: { paths: string[]; root: string; signal?: AbortSignal }) {
    const signal = input.signal ?? new AbortController().signal;
    const entry = this.checkpoint(owner, checkpointId);
    const files: { path: string; currentHash: string | null; targetHash: string | null; diff: string | null; diffTruncated: boolean; status: "ready" | "missing" | "binary" | "too_large" | "unreadable" | "unsupported" }[] = [];
    for (const path of input.paths) {
      const file = entry.files.find((candidate) => candidate.path === path);
      const exclusion = entry.exclusions.find((candidate) => candidate.path === path);
      if (exclusion) {
        files.push({ path, currentHash: null, targetHash: null, diff: null, diffTruncated: false, status: "unsupported" });
        continue;
      }
      if (!file) throw new HarnessError("NOT_FOUND", `The checkpoint has no file at ${path}.`);
      const target = await this.blobs.read(file.blobRef, signal);
      const absolute = join(input.root, ...path.split("/"));
      let current: Buffer | null = null;
      try {
        current = await this.restore.readOptional(absolute, signal);
      } catch (error) {
        const code = error instanceof HarnessError ? error.code : null;
        if (code === "RESOURCE_LIMIT" || code === "CAPABILITY_DENIED") {
          files.push({ path, currentHash: null, targetHash: file.digest, diff: null, diffTruncated: false, status: code === "RESOURCE_LIMIT" ? "too_large" : "unreadable" });
          continue;
        }
        throw error;
      }
      if (target === null) {
        files.push({ path, currentHash: current ? sha256hex(current) : null, targetHash: null, diff: null, diffTruncated: false, status: "missing" });
        continue;
      }
      if (current === null) {
        const { diff, truncated } = unifiedDiff(path, null, target);
        files.push({ path, currentHash: null, targetHash: file.digest, diff, diffTruncated: truncated, status: "missing" });
        continue;
      }
      const { diff, truncated } = unifiedDiff(path, current, target);
      files.push({ path, currentHash: sha256hex(current), targetHash: file.digest, diff, diffTruncated: truncated, status: "ready" });
    }
    return { owner, reviewId: "rev-" + randomUUID(), checkpointRevision: entry.sourceCut, files, expiresAt: new Date(Date.now() + REVIEW_TTL_MS).toISOString() };
  }

  /** PREVIEW: a plan binds checkpoint, selected paths, preimages and approval. */
  async planRestore(owner: CheckpointScope, input: { checkpointId: string; root: string; selectedPaths: string[]; approvalId: string; signal?: AbortSignal }): Promise<StoredRestorePlan> {
    return this.restore.planRestore(owner, input);
  }

  async applyRestore(owner: CheckpointScope, input: { planId: string; approvalId: string; root: string; signal?: AbortSignal }): Promise<StoredRestorePlan> {
    return this.restore.applyRestore(owner, input);
  }

  async reconcileRestore(owner: CheckpointScope, input: { planId: string; root: string; signal?: AbortSignal }): Promise<StoredRestorePlan> {
    return this.restore.reconcileRestore(owner, input);
  }

  /** Remove blobs no checkpoint or receipt still references; demote broken ones. */
  async collectGarbage(): Promise<{ removed: number }> {
    const referenced = new Set<string>();
    for (const entry of checkpointEvidenceScan(this.store)) for (const file of entry.files) referenced.add(file.blobRef);
    return this.blobs.collectGarbage(referenced);
  }

  /**
   * Copy an explicitly allowlisted non-secret manifest into a worktree. Every
   * entry is digest- and size-pinned; .env material, keys, credentials,
   * session files and symlinks are refused before a single byte is copied.
   */
  async provisionManifest(manifest: ProvisionManifestV1, sourceRoot: string, targetRoot: string, signal = new AbortController().signal): Promise<{ copied: string[]; entries: { path: string; copied: boolean; error?: string }[] }> {
    const reviewed = provisionManifestV1Schema.parse(manifest);
    // Validate the whole manifest before any copy: every entry must name a
    // non-secret regular file inside both roots and still match its pinned
    // size and digest, so a denied or stale entry leaves zero effects.
    const staged: { path: string; destination: string; data: Buffer }[] = [];
    for (const entry of reviewed.entries) {
      if (secretPathName(entry.path)) throw new HarnessError("CAPABILITY_DENIED", `Provisioning refuses secret material at ${entry.path}.`);
      const source = resolve(sourceRoot, ...entry.path.split("/"));
      const destination = resolve(targetRoot, ...entry.path.split("/"));
      if (!source.startsWith(resolve(sourceRoot) + sep) || !destination.startsWith(resolve(targetRoot) + sep))
        throw new HarnessError("CAPABILITY_DENIED", "Provisioned files stay inside the source and target roots.");
      const info = await lstat(source);
      if (info.isSymbolicLink() || !info.isFile()) throw new HarnessError("CAPABILITY_DENIED", `Provisioned file ${entry.path} must be a regular file.`);
      const data = await withPathGuard([{ path: source, leaf: true, readOnly: true }], signal, async () => readBoundFile(source, 1024 * 1024));
      if (data.length !== entry.bytes || sha256hex(data) !== entry.digest)
        throw new HarnessError("REVISION_CHANGED", `Provisioned file ${entry.path} no longer matches the reviewed manifest.`);
      staged.push({ path: entry.path, destination, data });
    }
    const copied: string[] = [];
    const entries: { path: string; copied: boolean; error?: string }[] = [];
    for (const item of staged) {
      try {
        // A freshly allocated child may already contain the approved path as a
        // tracked repository file. Provisioning may replace that exact observed
        // image, but never a symlink, directory or racing edit.
        let before: string | null = null;
        try {
          const targetInfo = await lstat(item.destination);
          if (targetInfo.isSymbolicLink() || !targetInfo.isFile()) throw new HarnessError("CAPABILITY_DENIED", `Provisioned target ${item.path} must be a regular file when it exists.`);
          before = await digestGuardedFile(item.destination, signal);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        await this.restore.writeRestored(item.destination, item.data, before, signal, targetRoot);
        copied.push(item.path);
        entries.push({ path: item.path, copied: true });
      } catch (error) {
        entries.push({ path: item.path, copied: false, error: error instanceof HarnessError ? error.code : "FAILED" });
      }
    }
    return { copied, entries };
  }

  /** One repository per operation, or an approved multi-root recipe. */
  selectRepository(group: RepositoryGroupV1, request: { repositoryId?: string; recipeId?: string }): RepositoryGroupV1["repositories"] {
    const parsed = repositoryGroupV1Schema.parse(group);
    if (request.recipeId) {
      const recipeRow = checkpointRow(this.store, REPOSITORY_RECIPE_KIND, request.recipeId);
      if (!recipeRow) throw new HarnessError("NOT_FOUND", "The multi-repository recipe is unavailable.");
      const recipe = checkedCheckpointEvidence(repositoryRecipeEvidenceSchema, recipeRow.value);
      if (recipe.id !== request.recipeId || recipeRow.threadId !== null) invalidCheckpointState();
      const allowed = new Set(recipe.repositories);
      const selected = parsed.repositories.filter((entry) => allowed.has(entry.repositoryId));
      if (!selected.length || selected.length !== recipe.repositories.length) throw new HarnessError("CAPABILITY_DENIED", "The recipe does not cover this repository group.");
      return selected;
    }
    const selected = parsed.repositories.find((entry) => entry.repositoryId === request.repositoryId);
    if (!selected) throw new HarnessError("CAPABILITY_DENIED", "Choose exactly one repository from the group, or name an approved recipe.");
    return [selected];
  }
}
