import { randomUUID } from "node:crypto";
import { constants, lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { HarnessError } from "../contracts/index.ts";
import {
  renamePlanIdSchema,
  renamePlanV1Schema,
  renameRecoveryResultSchema,
  renameJournalSchema,
  type RenameJournal,
  type RenamePlanV1,
  type RenameRecoveryEntry,
  type RenameRecoveryResult,
} from "../contracts/code-intelligence.ts";
import { sha256Hex as sha } from "./hash.ts";
import { readBoundFile, replaceOwnedFile } from "./file-access.ts";
import { inside, canonical } from "./security.ts";
import { applyTextEdits } from "./code-intelligence-lsp.ts";

function renameJournalDir(journalRoot: string, planId: string): string {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(planId))
    throw new HarnessError("INVALID_INPUT", "A rename plan ID must be a UUID v4.");
  const renameRoot = resolve(journalRoot, "code-intelligence", "rename");
  const journalDir = resolve(renameRoot, planId);
  if (!journalDir.startsWith(renameRoot + sep))
    throw new HarnessError("CAPABILITY_DENIED", "The rename journal path escapes its recovery root.");
  return journalDir;
}

function invalidRenameJournal(): never {
  throw new HarnessError("RENAME_JOURNAL_INVALID", "The rename recovery journal is invalid.");
}

const RENAME_JOURNAL_MAX_BYTES = 4 * 1024 * 1024;
export async function readRenameJournal(journalDir: string, planId: string): Promise<RenameJournal> {
  const path = join(journalDir, "journal.json");
  let body: string;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) invalidRenameJournal();
    body = (await readBoundFile(path, RENAME_JOURNAL_MAX_BYTES)).toString("utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new HarnessError("NOT_FOUND", "No rename journal exists for this plan.");
    invalidRenameJournal();
  }
  let raw: unknown;
  try { raw = JSON.parse(body); } catch { invalidRenameJournal(); }
  const journal = renameJournalSchema.safeParse(raw);
  if (!journal.success || journal.data.planId !== planId || journal.data.entries.some(record => !inside(journalDir, record.backup))) invalidRenameJournal();
  return journal.data;
}

/** Write-temp-fsync-rename so a torn write never occupies the final path.
 * Recovery journals must survive a crash at any durable boundary. */
async function writeDurable(path: string, data: string | Buffer): Promise<void> {
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, path).finally(() => unlink(temporary).catch(() => {}));
  if (process.platform !== "win32") {
    const directory = await open(dirname(path), constants.O_RDONLY).catch(() => null);
    if (directory) { await directory.sync().catch(() => {}); await directory.close(); }
  }
}

/** Replace one leaf through the platform's owned conditional primitive. The
 * destination digest is verified by the guard at replacement time rather than
 * only by a host-side read/check/write sequence. */
async function replaceVerifiedFile(path: string, data: Buffer, expectedDigest: string, signal: AbortSignal): Promise<void> {
  const temporary = join(dirname(path), `.gen-rename-${randomUUID()}.tmp`);
  await writeDurable(temporary, data);
  try {
    const identity = await lstat(temporary, { bigint: true });
    await replaceOwnedFile(temporary, path, { dev: identity.dev, ino: identity.ino }, sha(data), signal, expectedDigest);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

const renameMutationLocks = new Map<string, Promise<unknown>>();

function underLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const tail = renameMutationLocks.get(key) ?? Promise.resolve();
  const next = tail.then(action, action);
  const stored = next.then(
    () => { if (renameMutationLocks.get(key) === stored) renameMutationLocks.delete(key); },
    () => { if (renameMutationLocks.get(key) === stored) renameMutationLocks.delete(key); },
  );
  renameMutationLocks.set(key, stored);
  return next;
}

/** Guarded apply: validate every target/preimage while holding the workspace
 * mutation lock; write the durable recovery journal and backups before the
 * first change. */
export async function applyCodeRename(input: {
  plan: RenamePlanV1; approvalId: string; journalRoot: string;
  grantedRoots: readonly string[]; signal: AbortSignal;
}): Promise<RenameRecoveryResult> {
  const plan = renamePlanV1Schema.parse(input.plan);
  if (plan.exactApprovalId !== input.approvalId)
    throw new HarnessError("CAPABILITY_DENIED", "The rename approval does not match this plan.");
  return underLock(plan.workspaceIdentity, async () => {
    // Grants are re-validated at apply: a revoked root or redirected parent
    // between plan and apply must produce no write.
    const canonicalRoots = await Promise.all(input.grantedRoots.map(root => canonical(root)));
    for (const target of plan.textEdits) {
      if (!input.grantedRoots.some(root => inside(root, target.path)))
        throw new HarnessError("CAPABILITY_DENIED", "A rename target is outside the granted roots.");
      let resolvedTarget: string;
      try { resolvedTarget = await canonical(target.path); }
      catch (error) {
        if (error instanceof HarnessError && error.code === "INVALID_RESOURCE")
          throw new HarnessError("PRECONDITION_FAILED", "A rename target is missing.");
        throw error;
      }
      if (!canonicalRoots.some(root => inside(root, resolvedTarget)))
        throw new HarnessError("CAPABILITY_DENIED", "A rename target resolves outside the granted roots.");
    }
    // Validate every target's preimage before the first change.
    const preimages = new Map<string, Buffer>();
    for (const expected of plan.expectedBeforeDigests) {
      const bytes = await readBoundFile(expected.path, 32 * 1024 * 1024).catch(() => { throw new HarnessError("PRECONDITION_FAILED", "A rename target is missing."); });
      if (sha(bytes) !== expected.digest)
        throw new HarnessError("PRECONDITION_FAILED", "A rename target changed before apply.");
      preimages.set(expected.path, bytes);
    }
    // Durable journal + backups BEFORE the first change.
    const journalDir = renameJournalDir(input.journalRoot, plan.planId);
    await mkdir(journalDir, { recursive: true });
    const journal: RenameJournal = {
      planId: plan.planId, workspaceIdentity: plan.workspaceIdentity, entries: [], resolved: false,
    };
    const flush = () => writeDurable(join(journalDir, "journal.json"), JSON.stringify(journal));
    for (const target of plan.textEdits) {
      const preimage = preimages.get(target.path)!;
      const backup = join(journalDir, "backup-" + sha(target.path).slice(0, 16));
      await writeDurable(backup, preimage);
      journal.entries.push({ path: target.path, preimage: sha(preimage), postimage: null, backup, disposition: "Unchanged" });
    }
    await flush();
    const entries: RenameRecoveryEntry[] = [];
    try {
      for (const [index, target] of plan.textEdits.entries()) {
        const record = journal.entries[index]!;
        const current = await readBoundFile(target.path, 32 * 1024 * 1024).catch(() => null);
        if (!current || sha(current) !== record.preimage) {
          record.disposition = "Conflict";
          entries.push({ path: target.path, disposition: "Conflict", detail: "The file changed before its rename edits were applied." });
          await flush();
          continue;
        }
        const postimage = applyTextEdits(current.toString("utf8"), target.edits, "UTF16");
        // The postimage is durable BEFORE the write: a crash after writeFile
        // still leaves a complete recovery record for this path.
        record.postimage = sha(Buffer.from(postimage, "utf8"));
        await flush();
        try {
          await replaceVerifiedFile(target.path, Buffer.from(postimage, "utf8"), record.preimage, input.signal);
        } catch (error) {
          if (!(error instanceof HarnessError && error.code === "PRECONDITION_FAILED")) throw error;
          record.disposition = "Conflict";
          entries.push({ path: target.path, disposition: "Conflict", detail: "The file changed while its rename edits were being written." });
          await flush();
          continue;
        }
        // A writer that raced the digest check is caught before the apply
        // is recorded: the leaf must still carry the postimage digest.
        const written = await readBoundFile(target.path, 32 * 1024 * 1024).catch(() => null);
        if (!written || sha(written) !== record.postimage) {
          record.disposition = "Conflict";
          entries.push({ path: target.path, disposition: "Conflict", detail: "The file changed while its rename edits were being written." });
          await flush();
          continue;
        }
        record.disposition = "Applied";
        entries.push({ path: target.path, disposition: "Applied" });
        await flush();
      }
    } catch (error) {
      journal.resolved = false; await flush();
      return reconcile(plan, journal, "PARTIAL_RECOVERY_REQUIRED", entries);
    }
    journal.resolved = true; await flush();
    // A rename that left any target conflicted is not a success.
    const partial = journal.entries.some(record => record.disposition === "Conflict");
    return renameRecoveryResultSchema.parse({ planId: plan.planId, state: partial ? "PARTIAL_RECOVERY_REQUIRED" : "APPLIED", entries });
  });
}

/** Post-crash reconcile: each path independently. Restores a path only when
 * its current bytes match the bundle's written postimage; an external edit
 * stops recovery with PARTIAL_RECOVERY_REQUIRED — never a silent overwrite. */
export async function recoverCodeRename(input: { journalRoot: string; planId: string; grantedRoots: readonly string[]; signal: AbortSignal }): Promise<RenameRecoveryResult> {
  const parsedPlanId = renamePlanIdSchema.safeParse(input.planId);
  const planIdText = parsedPlanId.success ? parsedPlanId.data : '';
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(planIdText))
    throw new HarnessError("INVALID_INPUT", "A rename plan ID must be a UUID v4.");
  const journalDir = renameJournalDir(input.journalRoot, planIdText);
  const journal = await readRenameJournal(journalDir, planIdText);
  // Recovery never writes outside the current project's granted roots.
  for (const record of journal.entries)
    if (!input.grantedRoots.some(root => inside(root, record.path)))
      throw new HarnessError("CAPABILITY_DENIED", "The recovery journal targets a file outside the granted roots.");
  // A resolved journal recorded a completed apply or recovery; reconciliation reports it.
  if (journal.resolved)
    return renameRecoveryResultSchema.parse({
      planId: journal.planId,
      state: resolvedRenameState(journal.entries),
      entries: journal.entries.map(record => ({ path: record.path, disposition: record.disposition })),
    });
  // Recovery shares the workspace mutation lock with apply: a restore and
  // a live rename must never interleave on the same paths. Journals written
  // before workspaceIdentity was recorded lock on the plan id instead.
  return underLock(journal.workspaceIdentity ?? planIdText, async () => {
    // The journal may have been resolved while this call waited on the
    // lock; reconcile the durable record, not a stale snapshot.
    const live = await readRenameJournal(journalDir, planIdText);
    // The durable record read under the lock is what recovery acts on; its
    // targets must re-pass the granted-roots check the unlocked read ran.
    for (const record of live.entries)
      if (!input.grantedRoots.some(root => inside(root, record.path)))
        throw new HarnessError("CAPABILITY_DENIED", "The recovery journal targets a file outside the granted roots.");
    if (live.resolved)
      return renameRecoveryResultSchema.parse({
        planId: live.planId,
        state: resolvedRenameState(live.entries),
        entries: live.entries.map(record => ({ path: record.path, disposition: record.disposition })),
      });
    // Canonical write authority is required only once an unresolved journal
    // can actually restore bytes; resolved journals remain readable receipts.
    const canonicalRoots = await Promise.all(input.grantedRoots.map(root => canonical(root)));
    const entries: RenameRecoveryEntry[] = [];
    let conflict = false;
    let incomplete = false;
    for (const [index, record] of live.entries.entries()) {
      if (record.disposition === "Restored") {
        entries.push({ path: record.path, disposition: "Restored" });
        continue;
      }
      const current = await readBoundFile(record.path, 32 * 1024 * 1024).catch(() => null);
      const currentDigest = current ? sha(current) : null;
      if (record.postimage !== null && currentDigest === record.postimage) {
        let resolvedTarget: string | undefined;
        try { resolvedTarget = await canonical(record.path); }
        catch (error) {
          if (!(error instanceof HarnessError && error.code === "INVALID_RESOURCE")) throw error;
        }
        if (!resolvedTarget || !canonicalRoots.some(root => inside(root, resolvedTarget))) {
          conflict = true;
          live.entries[index]!.disposition = "Conflict";
          entries.push({ path: record.path, disposition: "Conflict", detail: "The file resolves outside the granted roots; manual recovery is required." });
          continue;
        }
        // Restore only when current bytes still match the written postimage.
        const backup = await readBoundFile(record.backup, 32 * 1024 * 1024).catch(() => null);
        if (!backup || sha(backup) !== record.preimage) {
          conflict = true;
          live.entries[index]!.disposition = "Conflict";
          entries.push({ path: record.path, disposition: "Conflict", detail: "The backup is unavailable." });
          continue;
        }
        try {
          await replaceVerifiedFile(record.path, backup, record.postimage!, input.signal);
        } catch (error) {
          if (error instanceof HarnessError && error.code === "CANCELLED") throw error;
          if (error instanceof HarnessError && error.code === "PRECONDITION_FAILED") {
            conflict = true;
            live.entries[index]!.disposition = "Conflict";
            entries.push({ path: record.path, disposition: "Conflict", detail: "The file changed while its recovery was being written." });
            continue;
          }
          incomplete = true;
          entries.push({ path: record.path, disposition: live.entries[index]!.disposition, detail: "The recovery write did not finish; retry recovery." });
          continue;
        }
        // A writer that raced the postimage check is caught before the
        // restore is recorded: the leaf must still carry the preimage.
        const restored = await readBoundFile(record.path, 32 * 1024 * 1024).catch(() => null);
        if (!restored || sha(restored) !== record.preimage) {
          conflict = true;
          live.entries[index]!.disposition = "Conflict";
          entries.push({ path: record.path, disposition: "Conflict", detail: "The file changed while its recovery was being written." });
          continue;
        }
        live.entries[index]!.disposition = "Restored";
        entries.push({ path: record.path, disposition: "Restored" });
      } else if (currentDigest === record.preimage) {
        live.entries[index]!.disposition = "Unchanged";
        entries.push({ path: record.path, disposition: "Unchanged" });
      } else if (currentDigest === null) {
        conflict = true;
        live.entries[index]!.disposition = "Conflict";
        entries.push({ path: record.path, disposition: "Conflict", detail: "The file is missing." });
      } else {
        // An external editor changed it — stop, do not overwrite that edit.
        conflict = true;
        live.entries[index]!.disposition = "Conflict";
        entries.push({ path: record.path, disposition: "Conflict", detail: "The file changed outside the rename; manual recovery is required." });
      }
    }
    // Persist reached dispositions before the result; operational faults stay
    // unresolved so retry reconciles current bytes instead of sealing them as drift.
    live.resolved = !incomplete;
    await writeDurable(join(journalDir, "journal.json"), JSON.stringify(live));
    return renameRecoveryResultSchema.parse({
      planId: live.planId,
      state: conflict || incomplete ? "PARTIAL_RECOVERY_REQUIRED" : entries.some(e => e.disposition === "Restored") ? "RECOVERED" : "APPLIED",
      entries,
    });
  });
}

function resolvedRenameState(entries: readonly { disposition: RenameRecoveryEntry["disposition"] }[]): RenameRecoveryResult["state"] {
  if (entries.some(record => record.disposition === "Conflict")) return "PARTIAL_RECOVERY_REQUIRED";
  if (entries.some(record => record.disposition === "Restored")) return "RECOVERED";
  return "APPLIED";
}

function reconcile(plan: RenamePlanV1, journal: { entries: { path: string; preimage: string; postimage: string | null; backup: string; disposition: RenameRecoveryEntry["disposition"] }[] }, state: "PARTIAL_RECOVERY_REQUIRED", entries: RenameRecoveryEntry[]): RenameRecoveryResult {
  return renameRecoveryResultSchema.parse({
    planId: plan.planId,
    state,
    entries: journal.entries.map((record, index) => entries[index] ?? { path: record.path, disposition: record.disposition === "Applied" ? "Applied" : "Unchanged" }),
  });
}
