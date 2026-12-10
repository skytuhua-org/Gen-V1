import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { HarnessError } from "../contracts/index.ts";
import { readBoundFile, replaceOwnedFile, withPathGuard } from "../core/file-access.ts";
import type { Store } from "../storage/store.ts";
import {
  CHECKPOINT_V1_LIMITS,
  checkpointScopeSchema,
  restorePlanV1Schema,
  type CheckpointScope,
} from "../contracts/workspace-checkpoints.ts";
import { sha256hex } from "./edit-journal.ts";
import { exclusionReason } from "./checkpoint-policy.ts";
import { syncDirectoryAndAncestors, type CheckpointBlobStore } from "./checkpoint-blobs.ts";
import {
  RESTORE_PLAN_KIND,
  restorePlanEvidence,
  type RestorePathResult,
  type StoredCheckpoint,
  type StoredRestorePlan,
} from "./checkpoint-state.ts";

// Own temp files left behind by a killed writeRestored; see sweepRestoreTemps.
const RESTORE_TEMP_NAME = /^\.gen-restore-[0-9a-f-]{36}\.tmp$/;
const now = () => new Date().toISOString();

export interface CheckpointRestoreBackupInput {
  owner: CheckpointScope;
  root: string;
  paths: string[];
  label?: string;
  provenance?: StoredCheckpoint["provenance"];
  signal?: AbortSignal;
}

export interface CheckpointRestoreOptions {
  store: Store;
  blobs: CheckpointBlobStore;
  checkpoint(scope: CheckpointScope, checkpointId: string): StoredCheckpoint;
  createPreRestore(input: CheckpointRestoreBackupInput): Promise<StoredCheckpoint>;
}

/** Owns restore plan admission, interrupted-apply reconciliation, temporary-file
 * custody, and the exact atomic write protocol for checkpoint bytes. */
export class CheckpointRestoreService {
  constructor(private readonly options: CheckpointRestoreOptions) {}

  /** Read a file that may be absent, returning null instead of failing the guard. */
  async readOptional(absolute: string, signal: AbortSignal): Promise<Buffer | null> {
    try {
      const info = await lstat(absolute);
      if (!info.isFile() || info.isSymbolicLink()) return null;
      return await withPathGuard([{ path: absolute, leaf: true, readOnly: true }], signal, async () => readBoundFile(absolute, CHECKPOINT_V1_LIMITS.fileBytes + 1));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** PREVIEW: a plan binds checkpoint, selected paths, preimages and approval. */
  async planRestore(owner: CheckpointScope, input: { checkpointId: string; root: string; selectedPaths: string[]; approvalId: string; signal?: AbortSignal }): Promise<StoredRestorePlan> {
    const scope = checkpointScopeSchema.parse(owner);
    const signal = input.signal ?? new AbortController().signal;
    const entry = this.options.checkpoint(scope, input.checkpointId);
    if (entry.retention !== "AVAILABLE") throw new HarnessError("CAPABILITY_DENIED", "This checkpoint's blobs are no longer retained.");
    const selectedPaths = restorePlanV1Schema.shape.selectedPaths.parse(input.selectedPaths);
    const beforeDigests: { path: string; digest: string | null }[] = [];
    const targetDigests: { path: string; digest: string | null }[] = [];
    for (const path of selectedPaths) {
      const file = entry.files.find((candidate) => candidate.path === path);
      if (!file) throw new HarnessError("NOT_FOUND", `The checkpoint has no restorable file at ${path}.`);
      const absolute = join(input.root, ...path.split("/"));
      const current = await this.readOptional(absolute, signal);
      beforeDigests.push({ path, digest: current ? sha256hex(current) : null });
      targetDigests.push({ path, digest: file.digest });
    }
    const plan: StoredRestorePlan = {
      ...restorePlanV1Schema.parse({
        version: 1,
        checkpointId: entry.id,
        scope,
        currentRevision: sha256hex(JSON.stringify(beforeDigests)),
        selectedPaths,
        beforeDigests,
        targetDigests,
        preRestoreCheckpointId: null,
        approvalId: input.approvalId,
        state: "PREVIEW",
      }),
      id: "rst-" + randomUUID(),
      conflicts: [],
      // The preview digests were taken under this root — apply must use it too.
      root: resolve(input.root),
      results: [],
      createdAt: now(),
    };
    this.options.store.internal("workspace.restore.planned", scope.threadId, () => {
      this.options.store.put(RESTORE_PLAN_KIND, plan.id, scope.threadId, plan);
    });
    return plan;
  }

  async applyRestore(owner: CheckpointScope, input: { planId: string; approvalId: string; root: string; signal?: AbortSignal }): Promise<StoredRestorePlan> {
    const scope = checkpointScopeSchema.parse(owner);
    const signal = input.signal ?? new AbortController().signal;
    const plan = restorePlanEvidence(this.options.store, input.planId);
    if (!plan || plan.scope.projectId !== scope.projectId || plan.scope.threadId !== scope.threadId || plan.scope.workingCopyId !== scope.workingCopyId || plan.scope.binding !== scope.binding)
      throw new HarnessError("NOT_FOUND", "Restore plan is unavailable for this owner.");
    if (plan.approvalId !== input.approvalId) throw new HarnessError("CAPABILITY_DENIED", "Restore needs the exact approval for this plan.");
    if (plan.state !== "PREVIEW") throw new HarnessError("REVISION_CHANGED", "This restore plan was already applied or superseded.");
    if (plan.root && resolve(plan.root) !== resolve(input.root)) throw new HarnessError("CAPABILITY_DENIED", "This restore plan is bound to a different workspace root.");
    const checkpoint = this.options.checkpoint(scope, plan.checkpointId);

    // The exact pre-restore checkpoint is the recovery anchor. It must exist
    // before the plan leaves PREVIEW — a failure here keeps the plan usable.
    const preRestore = await this.options.createPreRestore({
      owner: scope,
      root: input.root,
      paths: plan.selectedPaths,
      label: `Before restore of ${checkpoint.id}`,
      provenance: { kind: "restore_backup", operationId: plan.id },
      signal,
    });
    // Claim the plan: only the caller whose PREVIEW→APPLYING write won may
    // enter the write loop; a concurrent apply that already passed the state
    // check above must not double-apply.
    if (!this.transition(plan, "APPLYING")) throw new HarnessError("REVISION_CHANGED", "This restore plan was already applied or superseded.");
    this.options.store.internal("workspace.restore.pre-checkpoint", scope.threadId, () => {
      const latest = restorePlanEvidence(this.options.store, plan.id);
      if (latest) this.options.store.put(RESTORE_PLAN_KIND, plan.id, scope.threadId, { ...latest, preRestoreCheckpointId: preRestore.id });
    });

    await this.sweepRestoreTemps(input.root, plan.selectedPaths, signal);

    const written: { path: string; before: Buffer | null }[] = [];
    const conflicts: string[] = [];
    const results = new Map<string, RestorePathResult["status"]>(plan.targetDigests.map((target) => [target.path, "skipped"]));
    let partialRecovery = false;
    let applyError: unknown;
    try {
      for (const target of plan.targetDigests) {
        const before = plan.beforeDigests.find((entry) => entry.path === target.path)!;
        const blob = await this.options.blobs.read(checkpoint.files.find((file) => file.path === target.path)!.blobRef, signal);
        if (blob === null || sha256hex(blob) !== target.digest) {
          conflicts.push(target.path);
          results.set(target.path, "conflict");
          continue;
        }
        const absolute = join(input.root, ...target.path.split("/"));
        // Preimage must still match; otherwise the path conflicts.
        const current = await this.readOptional(absolute, signal);
        const currentDigest = current ? sha256hex(current) : null;
        if (currentDigest !== before.digest) {
          conflicts.push(target.path);
          results.set(target.path, "conflict");
          continue;
        }
        // The recovery checkpoint cannot hold excluded content; never
        // overwrite bytes there is no recovery copy of.
        if (current !== null && exclusionReason(target.path, current) !== null) {
          conflicts.push(target.path);
          results.set(target.path, "conflict");
          continue;
        }
        try {
          await this.writeRestored(absolute, blob, current, signal, input.root);
        } catch (error) {
          // The destination appeared between preview and apply.
          if (error instanceof HarnessError && error.code === "REVISION_CHANGED") {
            conflicts.push(target.path);
            results.set(target.path, "conflict");
            continue;
          }
          throw error;
        }
        written.push({ path: target.path, before: current });
        results.set(target.path, "applied");
        // Postimage must equal the checkpoint digest.
        const after = await this.readOptional(absolute, signal);
        if (after === null) {
          partialRecovery = true;
          results.set(target.path, "uncertain");
          continue;
        }
        if (sha256hex(after) !== target.digest) {
          partialRecovery = true;
          results.set(target.path, "uncertain");
        }
      }
    } catch (error) {
      applyError = error;
    }

    if (conflicts.length || applyError) {
      // Roll back only writes whose bytes still equal the written image.
      for (const entry of written) {
        try {
          const absolute = join(input.root, ...entry.path.split("/"));
          const nowBytes = await this.readOptional(absolute, signal);
          const targetDigest = plan.targetDigests.find((item) => item.path === entry.path)!.digest;
          if (!nowBytes || sha256hex(nowBytes) !== targetDigest) {
            partialRecovery = true;
            results.set(entry.path, "left_written");
            continue;
          }
          if (entry.before === null) {
            await rm(absolute, { force: true });
            await syncDirectoryAndAncestors(dirname(absolute), input.root);
          } else {
            await this.writeRestored(absolute, entry.before, nowBytes, signal, input.root);
          }
          results.set(entry.path, "rolled_back");
        } catch {
          partialRecovery = true;
          results.set(entry.path, "left_written");
        }
      }
    }
    const state = partialRecovery ? "PARTIAL_RECOVERY_REQUIRED" : conflicts.length || applyError ? "CONFLICT" : "APPLIED";
    const pathResults = plan.targetDigests.map((target) => ({ path: target.path, status: results.get(target.path)! }));
    this.options.store.internal("workspace.restore.finished", scope.threadId, () => {
      const latest = restorePlanEvidence(this.options.store, plan.id);
      if (latest) this.options.store.put(RESTORE_PLAN_KIND, plan.id, scope.threadId, { ...latest, state, conflicts, results: pathResults });
    });
    // The plan is terminal before the failure surfaces — it never stays APPLYING.
    if (applyError) throw applyError;
    return { ...plan, state, conflicts, results: pathResults, preRestoreCheckpointId: preRestore.id };
  }

  /**
   * Reconcile a plan left APPLYING by a killed or crashed apply. No bytes are
   * written: each selected path is compared against the plan's before/target
   * digests and reported in the receipt, then the plan moves to a terminal
   * state — APPLIED when every path holds the target, CONFLICT when nothing
   * was applied, PARTIAL_RECOVERY_REQUIRED for mixed or uncertain outcomes.
   */
  async reconcileRestore(owner: CheckpointScope, input: { planId: string; root: string; signal?: AbortSignal }): Promise<StoredRestorePlan> {
    const scope = checkpointScopeSchema.parse(owner);
    const signal = input.signal ?? new AbortController().signal;
    const plan = restorePlanEvidence(this.options.store, input.planId);
    if (!plan || plan.scope.projectId !== scope.projectId || plan.scope.threadId !== scope.threadId || plan.scope.workingCopyId !== scope.workingCopyId || plan.scope.binding !== scope.binding)
      throw new HarnessError("NOT_FOUND", "Restore plan is unavailable for this owner.");
    if (plan.state !== "APPLYING") throw new HarnessError("REVISION_CHANGED", "Only a plan interrupted during apply can be reconciled.");
    if (plan.root && resolve(plan.root) !== resolve(input.root)) throw new HarnessError("CAPABILITY_DENIED", "This restore plan is bound to a different workspace root.");

    await this.sweepRestoreTemps(input.root, plan.selectedPaths, signal);

    let anyApplied = false;
    let anyUncertain = false;
    const pathResults: RestorePathResult[] = [];
    for (const target of plan.targetDigests) {
      const before = plan.beforeDigests.find((entry) => entry.path === target.path)!;
      const absolute = join(input.root, ...target.path.split("/"));
      const current = await this.readOptional(absolute, signal);
      const currentDigest = current ? sha256hex(current) : null;
      let status: RestorePathResult["status"];
      if (currentDigest === target.digest) {
        // The written image is on disk — the interrupted apply landed here.
        status = "applied";
        anyApplied = true;
      } else if (current === null) {
        // Nothing on disk: with no preimage nothing was written, with a
        // preimage the bytes are gone either way and cannot be attributed.
        status = before.digest === null ? "not_applied" : "uncertain";
      } else if (currentDigest === before.digest) {
        status = "not_applied";
      } else {
        // Neither before nor target: another writer touched the path.
        status = "uncertain";
      }
      if (status === "uncertain") anyUncertain = true;
      pathResults.push({ path: target.path, status });
    }
    const state = anyUncertain || (anyApplied && pathResults.some((entry) => entry.status !== "applied"))
      ? "PARTIAL_RECOVERY_REQUIRED"
      : anyApplied
        ? "APPLIED"
        : "CONFLICT";
    const conflicts = pathResults.filter((entry) => entry.status !== "applied").map((entry) => entry.path);
    this.options.store.internal("workspace.restore.reconciled", scope.threadId, () => {
      const latest = restorePlanEvidence(this.options.store, plan.id);
      if (latest && latest.state === "APPLYING") this.options.store.put(RESTORE_PLAN_KIND, plan.id, scope.threadId, { ...latest, state, conflicts, results: pathResults });
    });
    return { ...plan, state, conflicts, results: pathResults };
  }

  /** Remove stale `.gen-restore-*.tmp` files a killed apply left behind.
   *  Only files older than a minute are touched — a temp created this second
   *  may belong to a concurrent restore. Best-effort, never throws. */
  private async sweepRestoreTemps(root: string, paths: string[], signal: AbortSignal): Promise<void> {
    const staleBeforeMs = Date.now() - 60_000;
    const directories = new Set(paths.map((path) => dirname(join(root, ...path.split("/")))));
    for (const directory of directories) {
      try {
        await withPathGuard([{ path: directory, leaf: false, allowChildWrites: true }], signal, async () => {
          let names: string[];
          try {
            names = await readdir(directory);
          } catch {
            names = [];
          }
          for (const name of names) {
            if (!RESTORE_TEMP_NAME.test(name)) continue;
            const target = join(directory, name);
            try {
              const info = await lstat(target);
              if (!info.isFile() || info.mtimeMs > staleBeforeMs) continue;
              await rm(target, { force: true });
            } catch {
              /* another writer raced us — leave it */
            }
          }
        });
      } catch {
        /* directory gone or unguarded — nothing to sweep */
      }
    }
  }

  async writeRestored(absolute: string, bytes: Buffer, before: Buffer | string | null, signal: AbortSignal, syncBoundary: string): Promise<void> {
    const directory = dirname(absolute);
    const temp = join(directory, `.gen-restore-${randomUUID()}.tmp`);
    await mkdir(directory, { recursive: true });
    // Guard the directory only — pinning the destination as a leaf would hold
    // a deny-delete handle that blocks the verified atomic rename.
    await withPathGuard(
      [{ path: directory, leaf: false, allowChildWrites: true }],
      signal,
      async () => {
        try {
          const file = await open(temp, "wx", 0o600);
          let tempIdentity: { dev: bigint; ino: bigint };
          try {
            await file.writeFile(bytes);
            await file.sync();
            const info = await file.stat({ bigint: true });
            tempIdentity = { dev: info.dev, ino: info.ino };
          } finally {
            await file.close();
          }
          if (before === null) {
            // New file: hard-link the temp into place. EEXIST means another
            // writer created the destination between preview and apply — those
            // bytes have no recovery backup, so the rename must never clobber.
            try {
              await link(temp, absolute);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new HarnessError("REVISION_CHANGED", `The destination ${absolute} appeared during restore.`);
              throw error;
            }
            return;
          }
          // identity names the verified temp source; the destination preimage is
          // re-verified against the preview digest on a single opened handle.
          await replaceOwnedFile(temp, absolute, tempIdentity, sha256hex(bytes), signal, typeof before === "string" ? before : sha256hex(before));
        } finally {
          // A successful link leaves the temp name as a second hardlink, and a
          // successful replace consumes it via rename — rm covers both plus
          // every failure path.
          await rm(temp, { force: true }).catch(() => {});
        }
      },
    );
    await syncDirectoryAndAncestors(directory, syncBoundary);
  }

  /** Atomically move the plan out of PREVIEW; returns whether this call won. */
  private transition(plan: StoredRestorePlan, state: StoredRestorePlan["state"]): boolean {
    let won = false;
    this.options.store.internal("workspace.restore.transition", plan.scope.threadId, () => {
      const latest = restorePlanEvidence(this.options.store, plan.id);
      if (latest && latest.state === "PREVIEW") {
        this.options.store.put(RESTORE_PLAN_KIND, plan.id, plan.scope.threadId, { ...latest, state });
        won = true;
      }
    });
    return won;
  }
}
