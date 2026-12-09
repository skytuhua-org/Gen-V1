import type { Operation } from '../../packages/contracts/index.ts';
import { HarnessError } from '../../packages/contracts/index.ts';
import { sha256Hex as sha } from '../../packages/core/hash.ts';
import { readBoundFile } from '../../packages/core/file-access.ts';
import { canonical, inside } from '../../packages/core/security.ts';
import { storedExecutionThread } from '../../packages/core/execution-context-state.ts';
import type { EditPreviewRegistry } from '../../packages/core/edit-preview.ts';
import type { Store } from '../../packages/storage/store.ts';
import { resolve } from 'node:path';
import { fileReplaceSchemaDigest, storedPreviewOperation, storePreviewOperation, type PreviewOperationV1 } from './code-intelligence-durable-state.ts';
import { readResourceGrantAuthority } from './server-durable-state.ts';

type WriteTarget = {
  content: string;
  expectedSha256: string;
  targetPath: string;
  grantedRoot: string | null;
  grantKind: 'file' | 'project' | null;
  grantPath: string | null;
};

/** Host-owned exact-edit preview custody. The registry remains inert: this
 * boundary is the only production path that derives preview owners from the
 * stored thread/project binding, builds previews from authenticated operation
 * arguments, guards approval against the exact preimage, and settles completion
 * from host write evidence. It never writes or approves by itself. */
export class CodeIntelligenceEditPreviewHost {
  private readonly previewBuilds = new Map<string, Promise<boolean>>();

  constructor(
    private readonly store: Store,
    private readonly previews: EditPreviewRegistry,
    private readonly enabled: () => boolean,
  ) {}

  owner(projectId: string, threadId: string): string {
    return sha(`${projectId}:${threadId}`);
  }

  /** Connect the production guarded file-write caller to the inert preview
   * registry. The operation itself remains the sole write path; the preview is
   * created only after final exact arguments are known and can never execute. */
  private writeTargetForOperation(operation: Operation): WriteTarget | null {
    if (operation.kind !== 'file.replace') return null;
    const args = operation.args as { resourceId?: unknown; path?: unknown; content?: unknown; expectedSha256?: unknown };
    if (typeof args.content !== 'string' || typeof args.expectedSha256 !== 'string') return null;
    let targetPath = typeof args.path === 'string' ? args.path : null;
    let grantedRoot: string | null = null;
    let grantKind: 'file' | 'project' | null = null;
    let grantPath: string | null = null;
    if (typeof args.resourceId === 'string') {
      const grant = readResourceGrantAuthority(this.store, args.resourceId);
      if (!grant || grant.threadId !== operation.threadId || (grant.kind !== 'file' && grant.kind !== 'project')) return null;
      grantKind = grant.kind;
      grantPath = grant.path;
      if (grant.kind === 'file') targetPath = grant.path;
      else {
        if (typeof args.path !== 'string') return null;
        grantedRoot = grant.path;
        targetPath = resolve(grant.path, args.path);
      }
    }
    if (!targetPath) return null;
    return { content: args.content, expectedSha256: args.expectedSha256, targetPath, grantedRoot, grantKind, grantPath };
  }

  private async canonicalWriteTarget(target: WriteTarget): Promise<string | null> {
    const canonicalTarget = await canonical(target.targetPath, true).catch(() => null);
    if (!canonicalTarget) return null;
    if (target.grantKind === 'file' && target.grantPath) {
      const canonicalGrant = await canonical(target.grantPath).catch(() => null);
      if (!canonicalGrant || canonicalGrant !== canonicalTarget) return null;
    } else if (target.grantKind === 'project' && target.grantPath) {
      const canonicalRoot = await canonical(target.grantPath).catch(() => null);
      if (!canonicalRoot || !inside(canonicalRoot, canonicalTarget)) return null;
    }
    return canonicalTarget;
  }

  private async buildPreviewForOperation(operation: Operation, expectedPath?: string): Promise<boolean> {
    let owner: string | null = null;
    let previewId: string | null = null;
    try {
      const thread = storedExecutionThread(this.store, operation.threadId);
      if (!thread?.projectId) return false;
      const target = this.writeTargetForOperation(operation);
      if (!target) return false;
      owner = this.owner(thread.projectId, operation.threadId);
      const canonicalTarget = await this.canonicalWriteTarget(target);
      if (!canonicalTarget || (expectedPath && canonicalTarget !== expectedPath)) return false;
      const raw = JSON.stringify({ files: [{ path: canonicalTarget, content: target.content }] });
      const preview = this.previews.begin(owner, fileReplaceSchemaDigest);
      previewId = preview.previewId;
      this.previews.append(preview.previewId, owner, raw);
      await this.previews.seal(preview.previewId, owner, async path => {
        const current = await readBoundFile(path, 32 * 1024 * 1024).catch(() => null);
        return current ? sha(current) : null;
      });
      this.previews.validateFinal(preview.previewId, owner, sha(raw));
      const record: PreviewOperationV1 = {
        version: 1, operationId: operation.id, previewId: preview.previewId,
        projectId: thread.projectId, threadId: operation.threadId, path: canonicalTarget,
        proposedDigest: sha(target.content), createdAt: new Date().toISOString(),
      };
      storePreviewOperation(this.store, record);
      return true;
    } catch {
      if (previewId && owner) try { this.previews.discard(previewId, owner); } catch { /* already terminal or discarded */ }
      return false;
    }
  }

  private ensurePreviewForOperation(operation: Operation): Promise<boolean> {
    const existingLink = storedPreviewOperation(this.store, operation.id);
    if (existingLink?.threadId === operation.threadId) {
      const owner = this.owner(existingLink.projectId, existingLink.threadId);
      if (this.previews.get(existingLink.previewId, owner)) return Promise.resolve(true);
    }
    const pending = this.previewBuilds.get(operation.id);
    if (pending) return pending;
    const build = this.buildPreviewForOperation(operation, existingLink?.path).finally(() => this.previewBuilds.delete(operation.id));
    this.previewBuilds.set(operation.id, build);
    return build;
  }

  prepare(operation: Operation): void {
    if (!this.enabled() || operation.kind !== 'file.replace') return;
    void this.ensurePreviewForOperation(operation);
  }

  discardTerminal(operation: Operation): void {
    if (operation.kind !== 'file.replace' || operation.status === 'succeeded') return;
    const link = storedPreviewOperation(this.store, operation.id);
    if (!link || link.threadId !== operation.threadId) return;
    const owner = this.owner(link.projectId, link.threadId);
    try { this.previews.discard(link.previewId, owner); } catch { /* already settled or discarded */ }
  }

  /** Approval is available only after the host-created preview has complete
   * validated arguments and every target still carries the exact preimage the
   * preview showed. Retrying after a mutation requires a fresh prepared
   * operation/preview; this guard never writes and never approves by itself. */
  async guardApproval(operation: Operation): Promise<void> {
    if (!this.enabled() || operation.kind !== 'file.replace') return;
    const thread = storedExecutionThread(this.store, operation.threadId);
    // Code-intelligence previews are project/workspace scoped. Legacy edits in
    // threads without a project never entered this surface and remain governed
    // by their ordinary operation approval and execution preconditions.
    if (!thread?.projectId) return;
    if (!(await this.ensurePreviewForOperation(operation)))
      throw new HarnessError('APPROVAL_REQUIRED', 'The exact edit preview is unavailable; prepare the write again.');
    const link = storedPreviewOperation(this.store, operation.id);
    if (!link || link.threadId !== operation.threadId)
      throw new HarnessError('APPROVAL_REQUIRED', 'Wait for the exact edit preview before approving this write.');
    const owner = this.owner(link.projectId, link.threadId);
    const preview = this.previews.get(link.previewId, owner);
    if (!preview || preview.state !== 'READY_UNAPPLIED' || !preview.finalArgumentsDigest)
      throw new HarnessError('APPROVAL_REQUIRED', 'The exact edit preview is not ready; rebuild it before approval.');
    const target = this.writeTargetForOperation(operation);
    if (!target || sha(target.content) !== link.proposedDigest)
      throw new HarnessError('PRECONDITION_FAILED', 'The approved write no longer matches its preview; prepare it again.');
    const canonicalTarget = await this.canonicalWriteTarget(target);
    if (!canonicalTarget)
      throw new HarnessError('CAPABILITY_DENIED', 'The edit preview target no longer resolves inside its grant.');
    const current = await readBoundFile(canonicalTarget, 32 * 1024 * 1024).catch(() => null);
    const previewTarget = preview.targetFiles.find(file => file.path === canonicalTarget);
    if (!current || !previewTarget?.beforeDigest || sha(current) !== previewTarget.beforeDigest || sha(current) !== target.expectedSha256)
      throw new HarnessError('PRECONDITION_FAILED', 'The file changed after preview; prepare a fresh exact edit preview.');
  }

  settleCompletedWrite(operation: Operation, evidence: { path: string; sha256: string; bytes: number }): void {
    const link = storedPreviewOperation(this.store, operation.id);
    if (!link || link.threadId !== operation.threadId) return;
    const owner = this.owner(link.projectId, link.threadId);
    const preview = this.previews.get(link.previewId, owner);
    if (!preview || preview.state !== 'READY_UNAPPLIED') return;
    try { this.previews.settle(link.previewId, owner, evidence.sha256 === link.proposedDigest ? 'APPLIED' : 'CONFLICT'); }
    catch { /* a superseded or invalidated preview remains truthful */ }
  }
}
